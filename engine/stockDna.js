// ============================================================================
// EGX PRO — Phase 2 Stock DNA Profiler (Multi-Timeframe + Time-Bucket DNA)
// ============================================================================
// Extracts per-stock market-maker behavior from historical intraday/daily
// candles and daily archived order-flow stats, including:
// - Time-of-Day Minute/Window Surges (e.g., 14:14 last-minute aggressive buy)
// - Morning Shakeout %, Scalp Range (ATR %), VWAP Respect, RVOL baseline
// - AI Self-Scoring Win Rate %
// ============================================================================

const { calcATR } = require('./quant');
const { fastCairoParts } = require('./infra');

const StockDnaStore = {
  profiles: new Map(), // symbol -> profile

  getProfile(symbol) {
    const clean = String(symbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').toUpperCase();
    return this.profiles.get(clean) || null;
  },

  setProfile(symbol, profile) {
    const clean = String(symbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').toUpperCase();
    this.profiles.set(clean, profile);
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

  importAll(payload) {
    if (!payload || !payload.profiles) return 0;
    let count = 0;
    for (const [sym, prof] of Object.entries(payload.profiles)) {
      this.profiles.set(sym.toUpperCase(), prof);
      count++;
    }
    return count;
  },

  // Build historical Stock DNA from multi-timeframe candles
  buildFromCandles(symbol, candlesIntraday = [], candlesDaily = [], existingProfile = null) {
    const clean = String(symbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').toUpperCase();

    // 1. Daily ATR % & Average Session Volume
    let avgSessionVolume = 0;
    let dailyAtrPct = 2.0;
    if (candlesDaily.length >= 15) {
      const recentD = candlesDaily.slice(-20);
      avgSessionVolume = Math.round(recentD.reduce((s, c) => s + Number(c.volume || 0), 0) / recentD.length);
      const lastClose = Number(recentD[recentD.length - 1].close || 1);
      const atrVal = calcATR(recentD, 14);
      if (lastClose > 0 && atrVal > 0) {
        dailyAtrPct = Number(((atrVal / lastClose) * 100).toFixed(2));
      }
    }

    // 2. Group Intraday Candles by Cairo Trading Day for Morning Shakeout & Time-Buckets
    const byDay = new Map();
    const bucketStats = new Map(); // "HH:MM" (5-min or 15-min bucket) -> { volSum, bullSurgeCount, totalBars }

    const lastIntraTime = candlesIntraday.length ? candlesIntraday[candlesIntraday.length - 1].time : 0;
    const lastDailyTime = candlesDaily.length ? candlesDaily[candlesDaily.length - 1].time : 0;
    const cacheSig = `${clean}_${candlesIntraday.length}_${lastIntraTime}_${candlesDaily.length}_${lastDailyTime}`;
    const cachedProf = this.profiles.get(clean);
    if (cachedProf && cachedProf._cacheSig === cacheSig) {
      return cachedProf;
    }

    for (const c of candlesIntraday) {
      const fp = fastCairoParts(Number(c.time));
      const cairoDate = fp.dateStr;
      const timeStr = fp.timeStr;
      if (!byDay.has(cairoDate)) byDay.set(cairoDate, []);
      byDay.get(cairoDate).push({ ...c, timeStr });

      // 15-minute bucket strictly within continuous trading hours (10:00 to 14:00)
      const hh = fp.hh, mm = fp.mi;
      // الجلسة الفعلية للبورصة المصرية تبدأ من 10:00 ص حتى 02:00 م (14:00)
      if (hh < 10 || hh > 14 || (hh === 14 && mm > 0)) {
        continue;
      }

      const bucketMin = Math.floor(mm / 15) * 15;
      const bucketKey = `${String(hh).padStart(2, '0')}:${String(bucketMin).padStart(2, '0')}`;
      const b = bucketStats.get(bucketKey) || { bucket: bucketKey, volSum: 0, bullBars: 0, totalBars: 0, avgMovePct: 0 };
      const movePct = c.open > 0 ? ((c.close - c.open) / c.open) * 100 : 0;
      b.volSum += Number(c.volume || 0);
      b.totalBars++;
      if (movePct >= 0.4) b.bullBars++;
      b.avgMovePct = Number((((b.avgMovePct * (b.totalBars - 1)) + movePct) / b.totalBars).toFixed(3));
      bucketStats.set(bucketKey, b);
    }

    // Morning Shakeout Analysis (First hour 10:00 - 11:00 dip below open followed by positive close)
    let shakeoutDays = 0;
    let totalDays = 0;
    let shakeoutDipSum = 0;
    let preCloseSurgeDays = 0;

    for (const dayCandles of byDay.values()) {
      if (dayCandles.length < 4) continue;
      totalDays++;
      const dayOpen = Number(dayCandles[0].open);
      const dayClose = Number(dayCandles[dayCandles.length - 1].close);
      const firstHour = dayCandles.filter(x => x.timeStr >= '10:00' && x.timeStr <= '11:00');
      const minFirstHour = firstHour.length ? Math.min(...firstHour.map(x => Number(x.low))) : dayOpen;

      if (dayOpen > 0 && minFirstHour < dayOpen * 0.993 && dayClose > dayOpen) {
        shakeoutDays++;
        shakeoutDipSum += ((dayOpen - minFirstHour) / dayOpen) * 100;
      }

      // Check pre-closing aggressive surge (13:45 - 14:00)
      const preCloseBars = dayCandles.filter(x => x.timeStr >= '13:45' && x.timeStr <= '14:00');
      if (preCloseBars.length) {
        const preOpen = Number(preCloseBars[0].open);
        const preClose = Number(preCloseBars[preCloseBars.length - 1].close);
        if (preOpen > 0 && ((preClose - preOpen) / preOpen) * 100 >= 0.5) {
          preCloseSurgeDays++;
        }
      }
    }

    const topTimeWindows = Array.from(bucketStats.values())
      .filter(b => {
        if (b.totalBars < 3) return false;
        const [h, m] = b.bucket.split(':').map(Number);
        return h >= 10 && (h < 14 || (h === 14 && m === 0));
      })
      .sort((a, b) => (b.bullBars / b.totalBars) - (a.bullBars / a.totalBars))
      .slice(0, 3)
      .map(b => ({
        window: b.bucket,
        bullishPct: Math.round((b.bullBars / b.totalBars) * 100),
        avgMovePct: b.avgMovePct
      }));

    const profile = {
      symbol: clean,
      updatedAt: new Date().toISOString(),
      sessionsAnalyzed: Math.max(existingProfile?.sessionsAnalyzed || 0, totalDays, candlesDaily.length),
      avgSessionVolume: avgSessionVolume || existingProfile?.avgSessionVolume || 0,
      dailyAtrPct,
      morningShakeoutRatePct: totalDays > 0 ? Math.round((shakeoutDays / totalDays) * 100) : (existingProfile?.morningShakeoutRatePct || 0),
      avgShakeoutDipPct: shakeoutDays > 0 ? Number((shakeoutDipSum / shakeoutDays).toFixed(2)) : (existingProfile?.avgShakeoutDipPct || 0),
      preCloseSurgeRatePct: totalDays > 0 ? Math.round((preCloseSurgeDays / totalDays) * 100) : (existingProfile?.preCloseSurgeRatePct || 0),
      topTimeWindows,
      orderFlowHistory: existingProfile?.orderFlowHistory || [],
      aiScoreStats: existingProfile?.aiScoreStats || { totalSignals: 0, wins: 0, losses: 0, winRatePct: 0 },
      _cacheSig: cacheSig
    };

    this.setProfile(clean, profile);
    return profile;
  },

  appendSessionOrderFlow(symbol, sessionDate, orderFlowStats) {
    const clean = String(symbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').toUpperCase();
    const prof = this.getProfile(clean) || {
      symbol: clean,
      updatedAt: new Date().toISOString(),
      sessionsAnalyzed: 0,
      avgSessionVolume: 0,
      dailyAtrPct: 2.0,
      morningShakeoutRatePct: 0,
      avgShakeoutDipPct: 0,
      preCloseSurgeRatePct: 0,
      topTimeWindows: [],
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
      prof.orderFlowHistory = filtered.slice(-30); // Keep last 30 sessions
      prof.sessionsAnalyzed = Math.max(prof.sessionsAnalyzed, prof.orderFlowHistory.length);
    }
    prof.updatedAt = new Date().toISOString();
    this.setProfile(clean, prof);
    return prof;
  }
};

module.exports = { StockDnaStore };
