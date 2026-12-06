// ============================================================================
// EGX PRO — Phase 2 Stock DNA Profiler (Multi-Timeframe + Time-Bucket DNA)
// ============================================================================
// Extracts per-stock market-maker behavior from multi-timeframe candles
// (Daily D + Intraday 15m + Scalp 5m) and daily archived order-flow stats:
// - Time-of-Day Minute/Window Surges (15m maker windows & 5m scalp windows)
// - Time-of-Day Cumulative Volume Curve (for RVOL normalization)
// - Morning Shakeout %, Pre-Close Surge %, VWAP Respect %, Opening 15m Breakout
// - Scalp Range (ATR % & avg 5m range %), Average Daily Value EGP
// - AI Self-Scoring Win Rate %
// ============================================================================

const fs = require('fs');
const path = require('path');
const { calcATR } = require('./quant');
const { fastCairoParts, getDataDir, cleanEgxSymbol } = require('./infra');

const VOLUME_CHECKPOINTS = ['10:30', '11:00', '11:30', '12:00', '12:30', '13:00', '13:30', '14:00', '14:15'];

function getDnaFile() {
  return path.join(getDataDir(), 'stock_dna.json');
}

function groupCandlesByCairoDay(candles = []) {
  const byDay = new Map();
  let maxDateStr = '';
  for (const c of (Array.isArray(candles) ? candles : [])) {
    if (!c) continue;
    const t = Number(c.time || 0);
    if (!Number.isFinite(t) || t <= 0) continue;
    const fp = fastCairoParts(t);
    const cairoDate = fp.dateStr;
    if (cairoDate > maxDateStr) maxDateStr = cairoDate;
    if (!byDay.has(cairoDate)) byDay.set(cairoDate, []);
    byDay.get(cairoDate).push({
      time: t,
      open: Number(c.open || c.close || 0),
      high: Number(c.high || c.close || 0),
      low: Number(c.low || c.close || 0),
      close: Number(c.close || 0),
      volume: Number(c.volume || 0),
      timeStr: fp.timeStr,
      hh: fp.hh,
      mm: fp.mi
    });
  }
  for (const list of byDay.values()) {
    list.sort((a, b) => a.time - b.time);
  }
  return { byDay, maxDateStr };
}

function buildTopTimeWindows(candles = [], bucketSizeMin = 15, minSamples = 3, moveThresholdPct = 0.4, endMinuteOfDay = 14 * 60 + 14) {
  const bucketStats = new Map();
  for (const c of (Array.isArray(candles) ? candles : [])) {
    if (!c || Number(c.open) <= 0) continue;
    const t = Number(c.time || 0);
    if (!Number.isFinite(t) || t <= 0) continue;
    const fp = fastCairoParts(t);
    const minuteOfDay = fp.hh * 60 + fp.mi;
    if (minuteOfDay < 10 * 60 || minuteOfDay > endMinuteOfDay) continue;

    const bucketMin = Math.floor(fp.mi / bucketSizeMin) * bucketSizeMin;
    const bucketKey = `${String(fp.hh).padStart(2, '0')}:${String(bucketMin).padStart(2, '0')}`;
    const b = bucketStats.get(bucketKey) || { bucket: bucketKey, moveSum: 0, bullBars: 0, totalBars: 0, avgMovePct: 0 };
    const open = Number(c.open);
    const close = Number(c.close || open);
    const movePct = ((close - open) / open) * 100;
    b.moveSum += movePct;
    b.totalBars++;
    if (movePct >= moveThresholdPct) b.bullBars++;
    b.avgMovePct = Number((b.moveSum / b.totalBars).toFixed(3));
    bucketStats.set(bucketKey, b);
  }

  return Array.from(bucketStats.values())
    .filter(b => b.totalBars >= minSamples)
    .sort((a, b) => {
      const rateDiff = (b.bullBars / b.totalBars) - (a.bullBars / a.totalBars);
      return rateDiff !== 0 ? rateDiff : (b.avgMovePct - a.avgMovePct);
    })
    .slice(0, 3)
    .map(b => ({
      window: b.bucket,
      bullishPct: Math.round((b.bullBars / b.totalBars) * 100),
      avgMovePct: b.avgMovePct
    }));
}

function computeVolumeCurve(byDay) {
  const cpSums = {};
  for (const cp of VOLUME_CHECKPOINTS) cpSums[cp] = 0;
  let validDays = 0;

  for (const dayCandles of byDay.values()) {
    const contBars = dayCandles.filter(x => x.timeStr >= '10:00' && x.timeStr <= '14:15');
    if (contBars.length < 3) continue;
    const totalVol = contBars.reduce((s, x) => s + Number(x.volume || 0), 0);
    if (totalVol <= 0) continue;
    validDays++;

    for (const cp of VOLUME_CHECKPOINTS) {
      const cumVol = cp === '14:15'
        ? totalVol
        : contBars.filter(x => x.timeStr < cp).reduce((s, x) => s + Number(x.volume || 0), 0);
      cpSums[cp] += cumVol / totalVol;
    }
  }

  if (validDays < 3) return null;
  const curve = {};
  let prev = 0;
  for (const cp of VOLUME_CHECKPOINTS) {
    let share = cp === '14:15' ? 1.0 : Number((cpSums[cp] / validDays).toFixed(2));
    share = Math.max(prev, Math.min(1.0, share));
    curve[cp] = share;
    prev = share;
  }
  curve['14:15'] = 1.0;
  return curve;
}

const StockDnaStore = {
  profiles: new Map(), // symbol -> profile
  _loadedPath: null,

  loadFromDisk() {
    const file = getDnaFile();
    if (this._loadedPath === file && this.profiles.size > 0) return this.profiles.size;
    this._loadedPath = file;
    if (fs.existsSync(file)) {
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        return this.importAll(raw, false);
      } catch (e) {}
    }
    return this.profiles.size;
  },

  saveToDisk() {
    const file = getDnaFile();
    try {
      const dir = path.dirname(file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(this.exportAll(), null, 2), 'utf8');
    } catch (e) {}
  },

  getProfile(symbol) {
    this.loadFromDisk();
    const clean = cleanEgxSymbol(symbol);
    return this.profiles.get(clean) || null;
  },

  setProfile(symbol, profile) {
    const clean = cleanEgxSymbol(symbol);
    if (clean) this.profiles.set(clean, profile);
  },

  getTopLiquidSymbols(limit = 25) {
    this.loadFromDisk();
    const maxItems = Math.max(1, Number(limit) || 25);
    return Array.from(this.profiles.values())
      .filter(p => p && p.symbol && (Number(p.avgDailyValueEgp || 0) > 0 || Number(p.avgSessionVolume || 0) > 0))
      .sort((a, b) => {
        const valDiff = Number(b.avgDailyValueEgp || 0) - Number(a.avgDailyValueEgp || 0);
        return valDiff !== 0 ? valDiff : (Number(b.avgSessionVolume || 0) - Number(a.avgSessionVolume || 0));
      })
      .slice(0, maxItems)
      .map(p => p.symbol);
  },

  exportAll() {
    const obj = {};
    for (const [sym, prof] of this.profiles.entries()) {
      obj[sym] = prof;
    }
    return {
      updatedAt: new Date().toISOString(),
      count: this.profiles.size,
      profiles: obj
    };
  },

  importAll(payload, persist = false) {
    if (!payload || !payload.profiles) return 0;
    let count = 0;
    for (const [rawSym, incoming] of Object.entries(payload.profiles)) {
      const sym = cleanEgxSymbol(rawSym);
      if (!sym || !incoming) continue;
      const prev = this.profiles.get(sym);
      if (!prev) {
        this.profiles.set(sym, { ...incoming, symbol: sym });
      } else {
        // Merge safely without letting empty/zero profiles overwrite non-zero historical metrics
        const flowByDate = new Map();
        for (const item of [...(prev.orderFlowHistory || []), ...(incoming.orderFlowHistory || [])]) {
          if (item && item.date) flowByDate.set(item.date, item);
        }
        const mergedFlow = Array.from(flowByDate.values())
          .sort((a, b) => String(a.date).localeCompare(String(b.date)))
          .slice(-30);

        const prevLastDate = String(prev.lastSessionDate || '');
        const incLastDate = String(incoming.lastSessionDate || '');
        const lastSessionDate = incLastDate >= prevLastDate ? (incLastDate || null) : (prevLastDate || null);

        const tfSet = new Set([
          ...(Array.isArray(prev.dataTimeframes) ? prev.dataTimeframes : []),
          ...(Array.isArray(incoming.dataTimeframes) ? incoming.dataTimeframes : [])
        ]);

        const hasIncIntra = Array.isArray(incoming.topTimeWindows) && incoming.topTimeWindows.length > 0;
        const hasInc5m = Array.isArray(incoming.bestScalp5mWindows) && incoming.bestScalp5mWindows.length > 0;

        const mergedProf = {
          ...prev,
          ...incoming,
          symbol: sym,
          lastSessionDate,
          dataTimeframes: Array.from(tfSet),
          sessionsAnalyzed: Math.max(Number(prev.sessionsAnalyzed || 0), Number(incoming.sessionsAnalyzed || 0), mergedFlow.length),
          intradaySessionsAnalyzed: Math.max(Number(prev.intradaySessionsAnalyzed || 0), Number(incoming.intradaySessionsAnalyzed || 0)),
          avgSessionVolume: Number(incoming.avgSessionVolume || 0) > 0 ? Number(incoming.avgSessionVolume) : Number(prev.avgSessionVolume || 0),
          avgDailyValueEgp: Number(incoming.avgDailyValueEgp || 0) > 0 ? Number(incoming.avgDailyValueEgp) : Number(prev.avgDailyValueEgp || 0),
          dailyAtrPct: Number(incoming.dailyAtrPct || 0) > 0 ? Number(incoming.dailyAtrPct) : Number(prev.dailyAtrPct || 2.0),
          morningShakeoutRatePct: hasIncIntra ? Number(incoming.morningShakeoutRatePct || 0) : Math.max(Number(prev.morningShakeoutRatePct || 0), Number(incoming.morningShakeoutRatePct || 0)),
          preCloseSurgeRatePct: hasIncIntra ? Number(incoming.preCloseSurgeRatePct || 0) : Math.max(Number(prev.preCloseSurgeRatePct || 0), Number(incoming.preCloseSurgeRatePct || 0)),
          vwapRespectPct: Number(incoming.vwapRespectPct || 0) > 0 ? Number(incoming.vwapRespectPct) : Number(prev.vwapRespectPct || 0),
          avg5mRangePct: Number(incoming.avg5mRangePct || 0) > 0 ? Number(incoming.avg5mRangePct) : Number(prev.avg5mRangePct || 0),
          opening15mBreakoutWinPct: Number(incoming.opening15mBreakoutWinPct || 0) > 0 ? Number(incoming.opening15mBreakoutWinPct) : Number(prev.opening15mBreakoutWinPct || 0),
          topTimeWindows: hasIncIntra ? incoming.topTimeWindows : (prev.topTimeWindows || []),
          bestScalp5mWindows: hasInc5m ? incoming.bestScalp5mWindows : (prev.bestScalp5mWindows || []),
          volumeCurveByHour: (incoming.volumeCurveByHour && Object.keys(incoming.volumeCurveByHour).length)
            ? incoming.volumeCurveByHour
            : (prev.volumeCurveByHour || null),
          orderFlowHistory: mergedFlow,
          aiScoreStats: (incoming.aiScoreStats && Number(incoming.aiScoreStats.totalSignals || 0) >= Number(prev.aiScoreStats?.totalSignals || 0))
            ? incoming.aiScoreStats
            : (prev.aiScoreStats || { totalSignals: 0, wins: 0, losses: 0, winRatePct: 0 })
        };
        this.profiles.set(sym, mergedProf);
      }
      count++;
    }
    if (persist) this.saveToDisk();
    return count;
  },

  // Build historical Stock DNA from multi-timeframe candles (D + 15m + 5m)
  buildFromCandles(symbol, candlesIntraday = [], candlesDaily = [], existingProfile = null, candles5m = []) {
    const clean = cleanEgxSymbol(symbol);
    const prevProf = existingProfile || this.getProfile(clean);

    const safe15 = Array.isArray(candlesIntraday) ? candlesIntraday : [];
    const safeD = Array.isArray(candlesDaily) ? candlesDaily : [];
    const safe5 = Array.isArray(candles5m) ? candles5m : [];

    const lastIntraTime = safe15.length ? safe15[safe15.length - 1].time : 0;
    const lastDailyTime = safeD.length ? safeD[safeD.length - 1].time : 0;
    const last5mTime = safe5.length ? safe5[safe5.length - 1].time : 0;
    const cacheSig = `${clean}_${safe15.length}_${lastIntraTime}_${safeD.length}_${lastDailyTime}_${safe5.length}_${last5mTime}`;
    const cachedProf = this.profiles.get(clean);
    if (cachedProf && cachedProf._cacheSig === cacheSig && !existingProfile) {
      return cachedProf;
    }

    // 1. Daily ATR %, Average Session Volume & Average Daily Value EGP
    let avgSessionVolume = 0;
    let avgDailyValueEgp = prevProf?.avgDailyValueEgp || 0;
    let dailyAtrPct = prevProf?.dailyAtrPct || 2.0;
    let lastDailyDate = '';
    if (safeD.length > 0) {
      const lastDT = Number(safeD[safeD.length - 1].time || 0);
      if (lastDT > 0) lastDailyDate = fastCairoParts(lastDT).dateStr;
      if (safeD.length >= 5) {
        const recentD = safeD.slice(-20);
        avgSessionVolume = Math.round(recentD.reduce((s, c) => s + Number(c.volume || 0), 0) / recentD.length);
        avgDailyValueEgp = Math.round(recentD.reduce((s, c) => s + (Number(c.close || 0) * Number(c.volume || 0)), 0) / recentD.length);
      }
      if (safeD.length >= 15) {
        const recentD = safeD.slice(-20);
        const lastClose = Number(recentD[recentD.length - 1].close || 1);
        const atrVal = calcATR(recentD, 14);
        if (lastClose > 0 && atrVal > 0) {
          dailyAtrPct = Number(((atrVal / lastClose) * 100).toFixed(2));
        }
      }
    }

    // 2. Group Intraday 15m and Scalp 5m Candles by Cairo Trading Day
    const { byDay: byDay15, maxDateStr: last15Date } = groupCandlesByCairoDay(safe15);
    const { byDay: byDay5, maxDateStr: last5Date } = groupCandlesByCairoDay(safe5);

    const valid5Days = Array.from(byDay5.values()).filter(list => list.length >= 10).length;
    const primaryByDay = valid5Days >= 3 ? byDay5 : byDay15;
    const minDayBars = valid5Days >= 3 ? 10 : 4;

    // Morning Shakeout, Pre-Close Surge, VWAP Respect, and Opening 15m Breakout
    let shakeoutDays = 0;
    let totalDays = 0;
    let shakeoutDipSum = 0;
    let preCloseSurgeDays = 0;
    let vwapAboveDays = 0;
    let vwapHeldDays = 0;
    let breakoutAttemptDays = 0;
    let breakoutWinDays = 0;

    for (const dayCandles of primaryByDay.values()) {
      const contBars = dayCandles.filter(x => x.timeStr >= '10:00' && x.timeStr <= '14:15');
      if (contBars.length < minDayBars && dayCandles.length < minDayBars) continue;
      const sessionBars = contBars.length >= 4 ? contBars : dayCandles;
      totalDays++;

      const dayOpen = Number(sessionBars[0].open || sessionBars[0].close || 0);
      const dayClose = Number(sessionBars[sessionBars.length - 1].close || 0);
      const firstHour = sessionBars.filter(x => x.timeStr >= '10:00' && x.timeStr <= '11:00');
      const minFirstHour = firstHour.length ? Math.min(...firstHour.map(x => Number(x.low || x.close))) : dayOpen;

      if (dayOpen > 0 && minFirstHour < dayOpen * 0.993 && dayClose > dayOpen) {
        shakeoutDays++;
        shakeoutDipSum += ((dayOpen - minFirstHour) / dayOpen) * 100;
      }

      // Pre-closing aggressive surge across last 30 min before auction (13:45 - 14:15)
      const preCloseBars = sessionBars.filter(x => x.timeStr >= '13:45' && x.timeStr <= '14:15');
      if (preCloseBars.length) {
        const preOpen = Number(preCloseBars[0].open);
        const preClose = Number(preCloseBars[preCloseBars.length - 1].close);
        if (preOpen > 0 && ((preClose - preOpen) / preOpen) * 100 >= 0.5) {
          preCloseSurgeDays++;
        }
      }

      // Session VWAP Respect %
      let cumPV = 0;
      let cumVol = 0;
      let tradedAboveVwapAfter11 = false;
      for (const bar of sessionBars) {
        const v = Number(bar.volume || 0);
        const typical = (Number(bar.high) + Number(bar.low) + Number(bar.close)) / 3;
        cumPV += typical * v;
        cumVol += v;
        if (cumVol > 0 && bar.timeStr >= '11:00') {
          const vwapNow = cumPV / cumVol;
          if (Number(bar.close) > vwapNow * 1.001) tradedAboveVwapAfter11 = true;
        }
      }
      if (cumVol > 0 && tradedAboveVwapAfter11) {
        vwapAboveDays++;
        const finalVwap = cumPV / cumVol;
        if (dayClose >= finalVwap * 0.998) vwapHeldDays++;
      }

      // Opening 15-minute Range Breakout Win % (10:00-10:15 High)
      const orBars = sessionBars.filter(x => x.hh === 10 && x.mm < 15);
      const postOrBars = sessionBars.filter(x => x.hh > 10 || (x.hh === 10 && x.mm >= 15));
      if (orBars.length && postOrBars.length) {
        const orHigh = Math.max(...orBars.map(x => Number(x.high || x.close)));
        if (orHigh > 0 && postOrBars.some(x => Number(x.high || x.close) > orHigh * 1.001)) {
          breakoutAttemptDays++;
          if (dayClose > orHigh) breakoutWinDays++;
        }
      }
    }

    // 3. 15-min Maker Time Windows & 5-min Scalp Metrics
    const source15ForWin = safe15.length ? safe15 : safe5;
    const topTimeWindows = buildTopTimeWindows(source15ForWin, 15, 3, 0.4, 14 * 60 + 14);
    const bestScalp5mWindows = safe5.length ? buildTopTimeWindows(safe5, 5, 4, 0.25, 14 * 60 + 10) : [];

    let avg5mRangePct = prevProf?.avg5mRangePct || 0;
    if (safe5.length > 0) {
      let rangeSum = 0;
      let rangeCnt = 0;
      for (const c of safe5) {
        const fp = fastCairoParts(Number(c.time || 0));
        if (fp.hh < 10 || fp.hh > 14 || (fp.hh === 14 && fp.mi >= 15)) continue;
        const o = Number(c.open || 0);
        const h = Number(c.high || 0);
        const l = Number(c.low || 0);
        if (o > 0 && h >= l) {
          rangeSum += ((h - l) / o) * 100;
          rangeCnt++;
        }
      }
      if (rangeCnt > 0) avg5mRangePct = Number((rangeSum / rangeCnt).toFixed(2));
    }

    // 4. Time-of-Day Cumulative Volume Curve (prefers 15m longer history for stability)
    const volumeCurveByHour = computeVolumeCurve(byDay15.size >= 3 ? byDay15 : byDay5) || prevProf?.volumeCurveByHour || null;

    // 5. Freshness Date & Data Timeframes Attribution
    const dateCandidates = [lastDailyDate, last15Date, last5Date, String(prevProf?.lastSessionDate || '')].filter(Boolean);
    const lastSessionDate = dateCandidates.length ? dateCandidates.sort().slice(-1)[0] : null;

    const tfOrder = ['D', '15m', '5m'];
    const tfSet = new Set(Array.isArray(prevProf?.dataTimeframes) && (!safe15.length && !safe5.length) ? prevProf.dataTimeframes : []);
    if (safeD.length) tfSet.add('D');
    if (safe15.length) tfSet.add('15m');
    if (safe5.length) tfSet.add('5m');
    const dataTimeframes = tfOrder.filter(tf => tfSet.has(tf));

    const intradaySessionsAnalyzed = Math.max(
      prevProf?.intradaySessionsAnalyzed || 0,
      Array.from(byDay15.values()).filter(l => l.length >= 4).length,
      valid5Days,
      totalDays
    );

    const profile = {
      symbol: clean,
      updatedAt: new Date().toISOString(),
      lastSessionDate,
      dataTimeframes,
      sessionsAnalyzed: Math.max(prevProf?.sessionsAnalyzed || 0, totalDays, safeD.length),
      intradaySessionsAnalyzed,
      avgSessionVolume: avgSessionVolume || prevProf?.avgSessionVolume || 0,
      avgDailyValueEgp: avgDailyValueEgp || prevProf?.avgDailyValueEgp || 0,
      dailyAtrPct,
      morningShakeoutRatePct: totalDays > 0 ? Math.round((shakeoutDays / totalDays) * 100) : (prevProf?.morningShakeoutRatePct || 0),
      avgShakeoutDipPct: shakeoutDays > 0 ? Number((shakeoutDipSum / shakeoutDays).toFixed(2)) : (prevProf?.avgShakeoutDipPct || 0),
      preCloseSurgeRatePct: totalDays > 0 ? Math.round((preCloseSurgeDays / totalDays) * 100) : (prevProf?.preCloseSurgeRatePct || 0),
      vwapRespectPct: vwapAboveDays > 0 ? Math.round((vwapHeldDays / vwapAboveDays) * 100) : (prevProf?.vwapRespectPct || 0),
      avg5mRangePct,
      opening15mBreakoutWinPct: breakoutAttemptDays > 0 ? Math.round((breakoutWinDays / breakoutAttemptDays) * 100) : (prevProf?.opening15mBreakoutWinPct || 0),
      topTimeWindows: topTimeWindows.length ? topTimeWindows : (prevProf?.topTimeWindows || []),
      bestScalp5mWindows: bestScalp5mWindows.length ? bestScalp5mWindows : (prevProf?.bestScalp5mWindows || []),
      volumeCurveByHour,
      orderFlowHistory: prevProf?.orderFlowHistory || [],
      aiScoreStats: prevProf?.aiScoreStats || { totalSignals: 0, wins: 0, losses: 0, winRatePct: 0 },
      _cacheSig: cacheSig
    };

    this.setProfile(clean, profile);
    return profile;
  },

  appendSessionOrderFlow(symbol, sessionDate, orderFlowStats) {
    this.loadFromDisk();
    const clean = cleanEgxSymbol(symbol);
    const prof = this.getProfile(clean) || {
      symbol: clean,
      updatedAt: new Date().toISOString(),
      lastSessionDate: sessionDate || null,
      dataTimeframes: [],
      sessionsAnalyzed: 0,
      intradaySessionsAnalyzed: 0,
      avgSessionVolume: 0,
      avgDailyValueEgp: 0,
      dailyAtrPct: 2.0,
      morningShakeoutRatePct: 0,
      avgShakeoutDipPct: 0,
      preCloseSurgeRatePct: 0,
      vwapRespectPct: 0,
      avg5mRangePct: 0,
      opening15mBreakoutWinPct: 0,
      topTimeWindows: [],
      bestScalp5mWindows: [],
      volumeCurveByHour: null,
      orderFlowHistory: [],
      aiScoreStats: { totalSignals: 0, wins: 0, losses: 0, winRatePct: 0 }
    };

    if (orderFlowStats) {
      const filtered = (prof.orderFlowHistory || []).filter(x => x.date !== sessionDate);
      filtered.push({
        date: sessionDate,
        fillRatePct: orderFlowStats.fillRatePct,
        spoofIndexPct: orderFlowStats.spoofIndexPct,
        matchedQty: orderFlowStats.matchedQty,
        withdrawnQty: orderFlowStats.withdrawnQty
      });
      prof.orderFlowHistory = filtered.slice(-30);
      prof.sessionsAnalyzed = Math.max(prof.sessionsAnalyzed, prof.orderFlowHistory.length);
      if (sessionDate && (!prof.lastSessionDate || sessionDate > prof.lastSessionDate)) {
        prof.lastSessionDate = sessionDate;
      }
    }
    prof.updatedAt = new Date().toISOString();
    this.setProfile(clean, prof);
    return prof;
  },

  updateAiScoreStats(signals = []) {
    this.loadFromDisk();
    const bySym = new Map();
    for (const sig of (Array.isArray(signals) ? signals : [])) {
      if (!sig || !sig.symbol || /_TEST_|^TEST_|_TEST$/i.test(String(sig.symbol || sig.id || ''))) continue;
      const sym = cleanEgxSymbol(sig.symbol);
      if (!bySym.has(sym)) bySym.set(sym, { totalSignals: 0, tp1Hits: 0, wins: 0, losses: 0, pnlSum: 0, closed: 0 });
      const st = bySym.get(sym);
      st.totalSignals += 1;
      const lc = String(sig.lifecycleStatus || sig.status || '').toUpperCase();
      if (lc === 'TP1' || lc === 'TP1_HIT') st.tp1Hits += 1;
      const isClosedEval = lc === 'TP2' || lc === 'SL' || lc === 'CLOSED' || lc === 'TP2_HIT' || lc === 'SL_HIT' || lc === 'BREAKEVEN_EXIT';
      if (isClosedEval) {
        st.closed += 1;
        const pnl = Number(sig.pnlPct || 0);
        st.pnlSum += pnl;
        if (pnl > 0 || lc === 'TP2' || lc === 'TP2_HIT') st.wins += 1;
        else if (pnl < 0) st.losses += 1;
      }
    }

    for (const [sym, st] of bySym.entries()) {
      const prof = this.getProfile(sym) || {
        symbol: sym,
        updatedAt: new Date().toISOString(),
        lastSessionDate: null,
        dataTimeframes: [],
        sessionsAnalyzed: 0,
        intradaySessionsAnalyzed: 0,
        avgSessionVolume: 0,
        avgDailyValueEgp: 0,
        dailyAtrPct: 2.0,
        morningShakeoutRatePct: 0,
        avgShakeoutDipPct: 0,
        preCloseSurgeRatePct: 0,
        vwapRespectPct: 0,
        avg5mRangePct: 0,
        opening15mBreakoutWinPct: 0,
        topTimeWindows: [],
        bestScalp5mWindows: [],
        volumeCurveByHour: null,
        orderFlowHistory: [],
        aiScoreStats: {}
      };
      prof.aiScoreStats = {
        totalSignals: st.totalSignals,
        closedSignals: st.closed,
        tp1Hits: st.tp1Hits,
        wins: st.wins,
        losses: st.losses,
        winRatePct: st.closed > 0 ? Number(((st.wins / st.closed) * 100).toFixed(1)) : 0,
        avgPnlPct: st.closed > 0 ? Number((st.pnlSum / st.closed).toFixed(2)) : 0
      };
      prof.updatedAt = new Date().toISOString();
      this.setProfile(sym, prof);
    }
    this.saveToDisk();
    return bySym.size;
  }
};

module.exports = { StockDnaStore };
