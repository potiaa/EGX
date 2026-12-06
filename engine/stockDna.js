// ============================================================================
// EGX PRO — Phase 2 Stock DNA Profiler (Multi-Timeframe + Time-Bucket DNA)
// ============================================================================
// Extracts per-stock market-maker behavior from historical intraday/daily
// candles and daily archived order-flow stats, including:
// - Time-of-Day Minute/Window Surges (e.g., 14:14 last-minute aggressive buy)
// - Morning Shakeout %, Scalp Range (ATR %), VWAP Respect, RVOL baseline
// - AI Self-Scoring Win Rate %
// ============================================================================

const fs = require('fs');
const path = require('path');
const { calcATR } = require('./quant');
const { fastCairoParts, getDataDir, cleanEgxSymbol } = require('./infra');

function getDnaFile() {
  return path.join(getDataDir(), 'stock_dna.json');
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

        const mergedProf = {
          ...prev,
          ...incoming,
          symbol: sym,
          sessionsAnalyzed: Math.max(Number(prev.sessionsAnalyzed || 0), Number(incoming.sessionsAnalyzed || 0), mergedFlow.length),
          avgSessionVolume: Number(incoming.avgSessionVolume || 0) > 0 ? Number(incoming.avgSessionVolume) : Number(prev.avgSessionVolume || 0),
          dailyAtrPct: Number(incoming.dailyAtrPct || 0) > 0 ? Number(incoming.dailyAtrPct) : Number(prev.dailyAtrPct || 2.0),
          morningShakeoutRatePct: (incoming.topTimeWindows && incoming.topTimeWindows.length) ? incoming.morningShakeoutRatePct : Math.max(Number(prev.morningShakeoutRatePct || 0), Number(incoming.morningShakeoutRatePct || 0)),
          preCloseSurgeRatePct: (incoming.topTimeWindows && incoming.topTimeWindows.length) ? incoming.preCloseSurgeRatePct : Math.max(Number(prev.preCloseSurgeRatePct || 0), Number(incoming.preCloseSurgeRatePct || 0)),
          topTimeWindows: (incoming.topTimeWindows && incoming.topTimeWindows.length) ? incoming.topTimeWindows : (prev.topTimeWindows || []),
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

  // Build historical Stock DNA from multi-timeframe candles
  buildFromCandles(symbol, candlesIntraday = [], candlesDaily = [], existingProfile = null) {
    const clean = cleanEgxSymbol(symbol);
    const prevProf = existingProfile || this.getProfile(clean);

    // 1. Daily ATR % & Average Session Volume
    let avgSessionVolume = 0;
    let dailyAtrPct = prevProf?.dailyAtrPct || 2.0;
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
    const bucketStats = new Map();

    const lastIntraTime = candlesIntraday.length ? candlesIntraday[candlesIntraday.length - 1].time : 0;
    const lastDailyTime = candlesDaily.length ? candlesDaily[candlesDaily.length - 1].time : 0;
    const cacheSig = `${clean}_${candlesIntraday.length}_${lastIntraTime}_${candlesDaily.length}_${lastDailyTime}`;
    const cachedProf = this.profiles.get(clean);
    if (cachedProf && cachedProf._cacheSig === cacheSig && !existingProfile) {
      return cachedProf;
    }

    for (const c of candlesIntraday) {
      const fp = fastCairoParts(Number(c.time));
      const cairoDate = fp.dateStr;
      const timeStr = fp.timeStr;
      if (!byDay.has(cairoDate)) byDay.set(cairoDate, []);
      byDay.get(cairoDate).push({ ...c, timeStr });

      // Strictly within continuous trading hours (10:00 to 14:15 Cairo)
      const hh = fp.hh, mm = fp.mi;
      if (hh < 10 || hh > 14 || (hh === 14 && mm >= 15)) {
        continue;
      }

      const bucketMin = Math.floor(mm / 15) * 15;
      const bucketKey = `${String(hh).padStart(2, '0')}:${String(bucketMin).padStart(2, '0')}`;
      const b = bucketStats.get(bucketKey) || { bucket: bucketKey, volSum: 0, moveSum: 0, bullBars: 0, totalBars: 0, avgMovePct: 0 };
      const movePct = c.open > 0 ? ((c.close - c.open) / c.open) * 100 : 0;
      b.volSum += Number(c.volume || 0);
      b.moveSum += movePct;
      b.totalBars++;
      if (movePct >= 0.4) b.bullBars++;
      b.avgMovePct = Number((b.moveSum / b.totalBars).toFixed(3));
      bucketStats.set(bucketKey, b);
    }

    // Morning Shakeout Analysis & Pre-Close Surge Analysis (13:45 - 14:15)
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

      // Check pre-closing aggressive surge across last 30 min before auction (13:45 - 14:15)
      const preCloseBars = dayCandles.filter(x => x.timeStr >= '13:45' && x.timeStr <= '14:15');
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
        return h >= 10 && (h < 14 || (h === 14 && m <= 14));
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
      sessionsAnalyzed: Math.max(prevProf?.sessionsAnalyzed || 0, totalDays, candlesDaily.length),
      avgSessionVolume: avgSessionVolume || prevProf?.avgSessionVolume || 0,
      dailyAtrPct,
      morningShakeoutRatePct: totalDays > 0 ? Math.round((shakeoutDays / totalDays) * 100) : (prevProf?.morningShakeoutRatePct || 0),
      avgShakeoutDipPct: shakeoutDays > 0 ? Number((shakeoutDipSum / shakeoutDays).toFixed(2)) : (prevProf?.avgShakeoutDipPct || 0),
      preCloseSurgeRatePct: totalDays > 0 ? Math.round((preCloseSurgeDays / totalDays) * 100) : (prevProf?.preCloseSurgeRatePct || 0),
      topTimeWindows: topTimeWindows.length ? topTimeWindows : (prevProf?.topTimeWindows || []),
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
      prof.orderFlowHistory = filtered.slice(-30);
      prof.sessionsAnalyzed = Math.max(prof.sessionsAnalyzed, prof.orderFlowHistory.length);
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
        sessionsAnalyzed: 0,
        avgSessionVolume: 0,
        dailyAtrPct: 2.0,
        morningShakeoutRatePct: 0,
        avgShakeoutDipPct: 0,
        preCloseSurgeRatePct: 0,
        topTimeWindows: [],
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
