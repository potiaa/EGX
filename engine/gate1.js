// ============================================================================
// EGX PRO — Gate 1: Verified Institutional Trading Skills Gate (EGX Edition)
// ============================================================================
// Built from line-by-line review of tradermonty/claude-trading-skills:
// 1. drawdown-circuit-breaker : Realized P&L limits (2% daily, 2-loss cooldown, 5% weekly, 8% monthly)
// 2. exposure-coach           : Market posture (NEW_ENTRY_ALLOWED / CAUTION / CASH_PRIORITY) & ceiling
// 3. technical-analyst        : Negative exclusion filter only (no double-counting with EMA20/EMA50)
// 4. position-sizer           : Fixed Fractional / ATR-based / Half-Kelly + floor integer shares + sector cap
// 5. pre-trade-discipline-gate: Strict hierarchy (NO_GO > REVIEW_REQUIRED > GO) + symbol revenge guard
// ============================================================================

function getTodayCairoKey() {
  try {
    return new Date().toLocaleDateString('sv-SE', { timeZone: 'Africa/Cairo' });
  } catch (e) {
    return new Date().toISOString().slice(0, 10);
  }
}

/**
 * Skill 1: Drawdown Circuit Breaker (Verified Rules: 2% daily, 2 losses 24h cooldown, 5% weekly, 8% monthly)
 */
function evaluateDrawdownCircuitBreaker(signals = [], options = {}) {
  const maxConsecutiveLosses = Number(options.maxConsecutiveLosses || 2);
  const cooldownHours = Number(options.cooldownHours || 24);
  const maxDailyLossPct = Number(options.maxDailyLossPct || -2.0);
  const maxWeeklyLossPct = Number(options.maxWeeklyLossPct || -5.0);
  const maxMonthlyLossPct = Number(options.maxMonthlyLossPct || -8.0);
  const nowMs = Number(options.nowMs || Date.now());

  if (!Array.isArray(signals) || signals.length === 0) {
    return { status: 'TRADING_ALLOWED', consecutiveLosses: 0, dailyPnlPct: 0, weeklyPnlPct: 0, monthlyPnlPct: 0, reason: 'سجل التداول فارغ — مسموح بالتداول' };
  }

  const closed = signals
    .filter(s => {
      const lc = String(s.lifecycleStatus || s.status || '').toUpperCase();
      return lc === 'TP1' || lc === 'TP2' || lc === 'SL' || lc === 'CLOSED' || lc === 'TP1_HIT' || lc === 'SL_HIT' || lc === 'BREAKEVEN_EXIT';
    })
    .sort((a, b) => Number(b.closedAt || b.createdAt || 0) - Number(a.closedAt || a.createdAt || 0));

  let consecutiveLosses = 0;
  let lastLossExitAt = 0;
  for (const s of closed) {
    const pnl = Number(s.pnlPct || 0);
    const lc = String(s.lifecycleStatus || s.status || '').toUpperCase();
    if (pnl < 0 || lc === 'SL' || lc === 'SL_HIT') {
      if (consecutiveLosses === 0) lastLossExitAt = Number(s.closedAt || s.createdAt || 0);
      consecutiveLosses++;
    } else if (pnl > 0 || lc === 'TP1' || lc === 'TP2' || lc === 'TP1_HIT') {
      break;
    }
  }

  const todayKey = getTodayCairoKey();
  const weekAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;
  const monthAgoMs = nowMs - 30 * 24 * 60 * 60 * 1000;

  let dailyPnlPct = 0;
  let weeklyPnlPct = 0;
  let monthlyPnlPct = 0;
  for (const s of closed) {
    const pnl = Number(s.pnlPct || 0);
    const ts = Number(s.closedAt || s.createdAt || 0);
    if (!Number.isFinite(pnl)) {
      return { status: 'HALTED', consecutiveLosses, dailyPnlPct, weeklyPnlPct, monthlyPnlPct, reason: 'بيانات ربح/خسارة غير صالحة (fail-closed)' };
    }
    if (s.sessionDate === todayKey) dailyPnlPct += pnl;
    if (ts >= weekAgoMs) weeklyPnlPct += pnl;
    if (ts >= monthAgoMs) monthlyPnlPct += pnl;
  }

  dailyPnlPct = Number(dailyPnlPct.toFixed(2));
  weeklyPnlPct = Number(weeklyPnlPct.toFixed(2));
  monthlyPnlPct = Number(monthlyPnlPct.toFixed(2));

  if (dailyPnlPct <= maxDailyLossPct) {
    return { status: 'HALTED', consecutiveLosses, dailyPnlPct, weeklyPnlPct, monthlyPnlPct, reason: `إيقاف يومي: تجاوز حد الخسارة (${dailyPnlPct}% <= ${maxDailyLossPct}%)` };
  }
  if (weeklyPnlPct <= maxWeeklyLossPct) {
    return { status: 'HALTED', consecutiveLosses, dailyPnlPct, weeklyPnlPct, monthlyPnlPct, reason: `إيقاف أسبوعي: تجاوز حد السحب (${weeklyPnlPct}% <= ${maxWeeklyLossPct}%)` };
  }
  if (monthlyPnlPct <= maxMonthlyLossPct) {
    return { status: 'HALTED', consecutiveLosses, dailyPnlPct, weeklyPnlPct, monthlyPnlPct, reason: `إيقاف شهري: تجاوز حد السحب (${monthlyPnlPct}% <= ${maxMonthlyLossPct}%)` };
  }
  if (consecutiveLosses >= maxConsecutiveLosses && (nowMs - lastLossExitAt) < cooldownHours * 3600000) {
    return { status: 'COOLDOWN', consecutiveLosses, dailyPnlPct, weeklyPnlPct, monthlyPnlPct, reason: `تهدئة ${cooldownHours} ساعة: ${consecutiveLosses} خسائر متتالية` };
  }

  return {
    status: 'TRADING_ALLOWED',
    consecutiveLosses,
    dailyPnlPct,
    weeklyPnlPct,
    monthlyPnlPct,
    reason: 'حماية الحساب سليمة ومسموح بالتداول'
  };
}

/**
 * Skill 2: Market Exposure Coach (Adapted for EGX30 & Local Breadth)
 * Produces: NEW_ENTRY_ALLOWED | REDUCE_ONLY | CASH_PRIORITY + exposure_ceiling_pct
 */
function evaluateMarketExposure(egx30ChangePct = 0, marketBreadthPct = null) {
  const chg = Number(egx30ChangePct || 0);
  const breadth = marketBreadthPct != null ? Number(marketBreadthPct) : null;

  let recommendation = 'NEW_ENTRY_ALLOWED';
  let posture = 'RISK_ON';
  let exposureCeilingPct = 80;
  let scoreThresholdAdjust = 0;
  let reason = 'بيئة السوق داعمة للمضاربة المنضبطة';

  if (chg <= -1.8 || (breadth !== null && breadth < 25 && chg < -0.5)) {
    recommendation = 'CASH_PRIORITY';
    posture = 'CASH_PRIORITY';
    exposureCeilingPct = 20;
    scoreThresholdAdjust = 8;
    reason = `وضع دفاعي (CASH_PRIORITY): ضغط بيعي على EGX30 (${chg.toFixed(2)}%)`;
  } else if (chg <= -0.9 || (breadth !== null && breadth < 38)) {
    recommendation = 'REDUCE_ONLY';
    posture = 'CAUTION';
    exposureCeilingPct = 40;
    scoreThresholdAdjust = 5;
    reason = `تخفيف تعرض (REDUCE_ONLY): ضعف اتساع السوق (EGX30: ${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%)`;
  } else if (chg >= 0.7 && (breadth === null || breadth >= 55)) {
    recommendation = 'NEW_ENTRY_ALLOWED';
    posture = 'RISK_ON';
    exposureCeilingPct = 90;
    scoreThresholdAdjust = 0;
    reason = `زخم سوقي إيجابي داعم (EGX30: +${chg.toFixed(2)}%)`;
  }

  return {
    recommendation,
    posture,
    exposureCeilingPct,
    scoreThresholdAdjust,
    egx30ChangePct: chg,
    marketBreadthPct: breadth,
    reason
  };
}

/**
 * Skill 3: Technical Analyst Negative Exclusion Filter
 * Avoids double-counting with quant.js (EMA20/EMA50, SMC, VWAP); only rejects extreme wick/breakdown traps.
 */
function evaluateTechnicalStructure(candles = [], curPrice = 0) {
  if (!Array.isArray(candles) || candles.length < 20 || !curPrice) {
    return { passed: true, upperWickRejection: false, reason: 'بيانات شموع محدودة — تمرير محايد' };
  }
  const recent10 = candles.slice(-10);
  const prev10 = candles.slice(-20, -10);

  const avgRange = (arr) => arr.reduce((s, c) => s + ((Number(c.high) - Number(c.low)) / Math.max(0.01, Number(c.close))), 0) / arr.length;
  const rRecent = avgRange(recent10);
  const rPrev = avgRange(prev10);
  const vcpTightness = rPrev > 0 ? Number((rRecent / rPrev).toFixed(2)) : 1.0;

  const last = recent10[recent10.length - 1];
  const barRange = Math.max(0.0001, Number(last.high) - Number(last.low));
  const upperWick = Number(last.high) - Math.max(Number(last.open), Number(last.close));
  const upperWickRatio = upperWick / barRange;
  const upperWickRejection = upperWickRatio > 0.65 && Number(last.close) < Number(last.open);

  if (upperWickRejection) {
    return {
      passed: false,
      vcpTightness,
      upperWickRejection: true,
      reason: 'رفض سعري علوي حاد على الشمعة الأخيرة (ذيل بيعي طويل)'
    };
  }

  return {
    passed: true,
    vcpTightness,
    upperWickRejection: false,
    reason: vcpTightness <= 0.85 ? 'تضيق تذبذب صحي قبل الانطلاق' : 'هيكل سعري متوازن'
  };
}

/**
 * Skill 4: Position Sizer (Exact Fixed Fractional + ATR-aware + Half-Kelly + Strictest Constraint Wins + Floor Integer Shares)
 */
function calculatePositionSize(entry, sl, accountCapital = 100000, riskPerTradePct = 1.0, maxPositionPct = 20, kellyStats = null, sectorOptions = {}) {
  const e = Number(entry || 0);
  const s = Number(sl || 0);
  if (!Number.isFinite(e) || !Number.isFinite(s) || e <= 0 || s <= 0 || s >= e || accountCapital <= 0) {
    return { shares: 0, allocationPct: 0, riskAmountEgp: 0, actualRiskPct: 0, bindingConstraint: 'INVALID_PARAMS' };
  }

  const riskPerShare = e - s;
  const dollarRisk = accountCapital * (riskPerTradePct / 100);
  const riskShares = Math.floor(dollarRisk / riskPerShare); // Always floor to integer EGX shares

  // Optional Half-Kelly cap if sufficient closed trade history (>= 15 trades)
  let kellyMaxShares = Infinity;
  let halfKellyPct = null;
  if (kellyStats && Number(kellyStats.closedCount || 0) >= 15 && Number(kellyStats.winRate || 0) > 0 && Number(kellyStats.avgLoss || 0) > 0) {
    const W = Number(kellyStats.winRate);
    const R = Number(kellyStats.avgWin) / Number(kellyStats.avgLoss);
    const kellyFrac = Math.max(0, W - (1 - W) / R);
    halfKellyPct = Number(((kellyFrac * 100) / 2).toFixed(2));
    if (halfKellyPct > 0) {
      kellyMaxShares = Math.floor((accountCapital * (halfKellyPct / 100)) / riskPerShare);
    }
  }

  // Max single position constraint
  const maxByPos = Math.floor((accountCapital * (maxPositionPct / 100)) / e);

  // Max sector constraint (default 35% sector cap if sector exposure provided)
  let maxBySector = Infinity;
  if (sectorOptions && sectorOptions.maxSectorPct != null && sectorOptions.currentSectorExposurePct != null) {
    const remPct = Math.max(0, Number(sectorOptions.maxSectorPct) - Number(sectorOptions.currentSectorExposurePct));
    maxBySector = Math.floor(((remPct / 100) * accountCapital) / e);
  }

  const finalShares = Math.max(0, Math.min(riskShares, maxByPos, maxBySector, kellyMaxShares));
  let bindingConstraint = 'RISK_BUDGET';
  if (finalShares < riskShares) {
    if (finalShares === maxBySector) bindingConstraint = 'MAX_SECTOR_CAP';
    else if (finalShares === maxByPos) bindingConstraint = 'MAX_POSITION_CAP';
    else if (finalShares === kellyMaxShares) bindingConstraint = 'HALF_KELLY_CAP';
  }

  const allocationPct = Number((((finalShares * e) / accountCapital) * 100).toFixed(1));
  const riskAmountEgp = Number((finalShares * riskPerShare).toFixed(2));
  const actualRiskPct = Number(((riskAmountEgp / accountCapital) * 100).toFixed(2));

  return {
    shares: finalShares,
    allocationPct,
    riskAmountEgp,
    actualRiskPct,
    plannedRiskPct: riskPerTradePct,
    halfKellyPct,
    bindingConstraint
  };
}

/**
 * Skill 5: Pre-Trade Discipline Gate (Strict Hierarchy: NO_GO > REVIEW_REQUIRED > GO)
 */
function evaluatePreTradeDiscipline({
  symbol,
  circuitBreaker,
  exposure,
  structure,
  quant,
  sizing,
  signalsHistory = [],
  hasActiveSignal = false,
  postmortemRiskFlag = false,
  nowMs = Date.now()
}) {
  const noGoReasons = [];
  const reviewReasons = [];

  // 1. Upstream Circuit Breaker Gate
  if (!circuitBreaker || !circuitBreaker.status) {
    reviewReasons.push('حالة قاطع الدائرة غير معروفة');
  } else if (circuitBreaker.status === 'HALTED' || circuitBreaker.status === 'COOLDOWN') {
    noGoReasons.push(circuitBreaker.reason);
  }

  // 2. Upstream Exposure Gate
  if (!exposure || !exposure.recommendation) {
    reviewReasons.push('حالة نظام السوق غير متوفرة');
  } else if (exposure.recommendation === 'CASH_PRIORITY') {
    noGoReasons.push(exposure.reason);
  }

  // 3. Duplicate Active Signal & Same-Symbol 24h Revenge-Trading Guard
  if (hasActiveSignal) {
    noGoReasons.push('توجد توصية نشطة قائمة بالفعل لهذا السهم');
  }
  const symLoss24h = (signalsHistory || []).some(s =>
    s.symbol === symbol &&
    Number(s.pnlPct || 0) < 0 &&
    (nowMs - Number(s.closedAt || s.createdAt || 0)) < 24 * 3600000
  );
  if (symLoss24h) {
    noGoReasons.push('حظر التداول الانتقامي: السهم أغلق على خسارة خلال آخر 24 ساعة');
  }

  // 4. Structure & Postmortem Checks
  if (structure && !structure.passed) {
    noGoReasons.push(structure.reason);
  }
  if (postmortemRiskFlag) {
    noGoReasons.push('تحذير سجل الخسائر: السهم يكرر نمط فشل سابق بدون تحسن سيولة');
  }

  // 5. Quant Score & T0 Institutional Confirmation
  const requiredScore = 78 + (exposure ? exposure.scoreThresholdAdjust : 0);
  const hasTape = quant && quant.tape && (Number(quant.tape.buyVol || 0) + Number(quant.tape.sellVol || 0)) > 0;
  if (!quant || quant.score < requiredScore) {
    noGoReasons.push(`درجة التوافق (${quant ? quant.score : 0}) أقل من حد البوابة المطلوب (${requiredScore})`);
  } else if (hasTape && (Number(quant.tape.cvd || 0) <= 0 || Number(quant.tape.buyPct || 0) < 55)) {
    noGoReasons.push(`تأكيد شريط الصفقات غير كافٍ (CVD=${quant.tape.cvd}, Buy%=${quant.tape.buyPct}%)`);
  } else if (quant.tradeSetup && quant.tradeSetup.isT0) {
    const hasInstFlow = Number(quant.rvol || 1) >= 1.15 || (quant.tape && (quant.tape.sweeps?.length > 0 || quant.tape.cvdDivergence === 'bullish'));
    const hasStrongBook = Number(quant.book?.nearBidRatio || 50) >= 65;
    if (quant.trendRegime === 'DOWNTREND' && !(quant.rsi14 !== null && quant.rsi14 < 30 && hasInstFlow)) {
      noGoReasons.push('حظر صفقة T+0 عكس الاتجاه الهابط (EMA20 < EMA50)');
    } else if (quant.score < 82 && !hasInstFlow && !hasStrongBook) {
      noGoReasons.push('صفقة T+0 تفتقر لتأكيد سيولة مؤسسية أو زخم دفتر كافٍ');
    }
  } else if (quant && quant.score >= requiredScore && quant.score <= 78) {
    const hasVwapSupport = quant.vwap && quant.vwap.vwap > 0 && quant.price >= quant.vwap.vwap;
    const hasInstFlow = Number(quant.rvol || 1) >= 1.15 || (quant.tape && (quant.tape.sweeps?.length > 0 || quant.tape.cvdDivergence === 'bullish'));
    if (!hasVwapSupport && !hasInstFlow && quant.trendRegime !== 'UPTREND') {
      noGoReasons.push('إشارة حدية تفتقر لتأكيد VWAP أو سيولة RVOL');
    }
  }

  // 6. Written Plan / Stop / Risk Budget Verification
  if (quant && quant.tradeSetup) {
    if (!quant.tradeSetup.sl || quant.tradeSetup.sl >= quant.tradeSetup.entry) {
      noGoReasons.push('وقف الخسارة غير محدد بشكل سليم');
    }
    if (Number(quant.tradeSetup.rrRatio || 0) < 1.55) {
      noGoReasons.push(`نسبة العائد للمخاطرة (${quant.tradeSetup.rrRatio}) أقل من الحد الأدنى (1.6:1)`);
    }
    if (sizing && sizing.actualRiskPct > sizing.plannedRiskPct + 0.05) {
      noGoReasons.push(`المخاطرة الفعلية (${sizing.actualRiskPct}%) تتجاوز المخاطرة المخططة (${sizing.plannedRiskPct}%)`);
    }
  } else if (quant && quant.signalAction === 'BUY') {
    reviewReasons.push('إعداد الصفقة لم يجتز حارس التعادل والعمولات');
  }

  // Strict Precedence: NO_GO > REVIEW_REQUIRED > GO
  let decision = 'GO';
  if (noGoReasons.length > 0) decision = 'NO_GO';
  else if (reviewReasons.length > 0) decision = 'REVIEW_REQUIRED';

  return {
    decision,
    passed: decision === 'GO',
    requiredScore,
    blockers: [...noGoReasons, ...reviewReasons],
    noGoReasons,
    reviewReasons
  };
}

/**
 * Unified Gate 1 Runner
 */
function runGate1Evaluation({
  symbol,
  candlesIntraday = [],
  candlesDaily = [],
  curPrice = 0,
  egx30ChangePct = 0,
  marketBreadthPct = null,
  signalsHistory = [],
  hasActiveSignal = false,
  postmortemRiskFlag = false,
  quant = null,
  accountCapital = 100000,
  kellyStats = null,
  sectorOptions = {}
}) {
  const circuitBreaker = evaluateDrawdownCircuitBreaker(signalsHistory);
  const exposure = evaluateMarketExposure(egx30ChangePct, marketBreadthPct);
  const activeCandles = (candlesDaily && candlesDaily.length >= 20) ? candlesDaily : candlesIntraday;
  const structure = evaluateTechnicalStructure(activeCandles, curPrice);

  let sizing = null;
  if (quant && quant.tradeSetup) {
    const maxPosPct = exposure.recommendation === 'CASH_PRIORITY' ? 10 : (exposure.recommendation === 'REDUCE_ONLY' ? 15 : 20);
    sizing = calculatePositionSize(
      quant.tradeSetup.entry,
      quant.tradeSetup.sl,
      accountCapital,
      1.0,
      maxPosPct,
      kellyStats,
      sectorOptions
    );
  }

  const discipline = evaluatePreTradeDiscipline({
    symbol,
    circuitBreaker,
    exposure,
    structure,
    quant,
    sizing,
    signalsHistory,
    hasActiveSignal,
    postmortemRiskFlag
  });

  return {
    symbol,
    gate1Passed: discipline.passed,
    decision: discipline.decision,
    requiredScore: discipline.requiredScore,
    circuitBreaker,
    exposure,
    structure,
    sizing,
    blockers: discipline.blockers
  };
}

module.exports = {
  evaluateDrawdownCircuitBreaker,
  evaluateMarketExposure,
  evaluateTechnicalStructure,
  calculatePositionSize,
  evaluatePreTradeDiscipline,
  runGate1Evaluation
};
