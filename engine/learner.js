// ============================================================================
// EGX PRO — Institutional Self-Learning & Factor Attribution Store
// ============================================================================
// Learns safely from real closed trades:
// - Attribution report starts at >= 10 closed trades
// - Weight tuning [0.5x .. 1.5x] activates at >= 15 closed trades
// - Exponential decay favors recent sessions
// - Auto-rollback to 1.0x defaults if rolling win rate drops > 15% vs baseline
// ============================================================================

const fs = require('fs');
const path = require('path');
const { getDataDir } = require('./infra');

const DEFAULT_WEIGHTS = {
  nearBid: 1.0,
  tapeBuy: 1.0,
  cvdDiv: 1.0,
  sweeps: 1.0,
  splits: 1.0,
  vwap: 1.0,
  wallConsumption: 1.0,
  liquidityVacuum: 1.0,
  rvol: 1.0,
  rs: 1.0,
  smc: 1.0,
  fillRate: 1.0,
  shakeout: 1.0,
  trend: 1.0,
  dnaWindow: 1.0,
  preCloseDna: 1.0,
  icebergBuy: 1.0
};

function getLearnerFile() {
  return path.join(getDataDir(), 'learned_weights.json');
}

function clampWeight(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 1.0;
  return Number(Math.max(0.5, Math.min(1.5, n)).toFixed(2));
}

function isClosedOutcome(sig) {
  if (!sig || !sig.symbol) return false;
  if (/_TEST_|^TEST_|_TEST$/i.test(String(sig.symbol || sig.id || ''))) return false;
  const lc = String(sig.lifecycleStatus || sig.status || '').toUpperCase();
  return lc === 'TP2' || lc === 'TP2_HIT' || lc === 'SL' || lc === 'SL_HIT' || lc === 'CLOSED' || lc === 'BREAKEVEN_EXIT' || lc === 'TIME_STOP';
}

function extractFactorsFromSignal(sig) {
  if (Array.isArray(sig.matchedFactors) && sig.matchedFactors.length > 0) {
    return Array.from(new Set(sig.matchedFactors));
  }
  const factors = [];
  const snap = sig.metricsSnapshot || {};
  if (Number(snap.nearBidRatio || 0) >= 62) factors.push('nearBid');
  if (Number(snap.buyPct || 0) >= 58) factors.push('tapeBuy');
  if (Number(snap.rvol || 0) >= 1.8) factors.push('rvol');
  if (sig.trendRegime === 'UPTREND') factors.push('trend');
  const rText = Array.isArray(sig.reasons) ? sig.reasons.join(' | ') : '';
  if (rText.includes('CVD')) factors.push('cvdDiv');
  if (rText.includes('كسح')) factors.push('sweeps');
  if (rText.includes('مقسمة')) factors.push('splits');
  if (rText.includes('VWAP')) factors.push('vwap');
  if (rText.includes('التهام')) factors.push('wallConsumption');
  if (rText.includes('فراغ')) factors.push('liquidityVacuum');
  if (rText.includes('EGX30')) factors.push('rs');
  if (rText.includes('النفضة')) factors.push('shakeout');
  if (rText.includes('SMC') || rText.includes('هيكل') || rText.includes('اختراق')) factors.push('smc');
  if (rText.includes('تنفيذ حقيقي') || Number(snap.fillRatePct || 0) >= 65) factors.push('fillRate');
  return Array.from(new Set(factors));
}

const LearnerStore = {
  _loadedPath: null,
  state: {
    updatedAt: null,
    closedEvaluatedCount: 0,
    baselineWinRatePct: null,
    recentWinRatePct: null,
    factorStats: {},
    weights: { ...DEFAULT_WEIGHTS },
    rolledBackAt: null,
    rollbackReason: null
  },

  resetState() {
    this.state = {
      updatedAt: null,
      closedEvaluatedCount: 0,
      baselineWinRatePct: null,
      recentWinRatePct: null,
      factorStats: {},
      weights: { ...DEFAULT_WEIGHTS },
      rolledBackAt: null,
      rollbackReason: null
    };
  },

  loadFromDisk() {
    const filePath = getLearnerFile();
    if (this._loadedPath === filePath && this.state.updatedAt !== undefined) return;
    this._loadedPath = filePath;
    this.resetState();
    if (fs.existsSync(filePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (raw && typeof raw === 'object') {
          this.importAll(raw, false);
        }
      } catch (e) {}
    }
  },

  saveToDisk() {
    const filePath = getLearnerFile();
    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(this.exportAll(), null, 2), 'utf8');
    } catch (e) {}
  },

  exportAll() {
    return {
      updatedAt: this.state.updatedAt || new Date().toISOString(),
      closedEvaluatedCount: this.state.closedEvaluatedCount || 0,
      baselineWinRatePct: this.state.baselineWinRatePct,
      recentWinRatePct: this.state.recentWinRatePct,
      factorStats: this.state.factorStats || {},
      weights: { ...DEFAULT_WEIGHTS, ...(this.state.weights || {}) },
      rolledBackAt: this.state.rolledBackAt || null,
      rollbackReason: this.state.rollbackReason || null
    };
  },

  importAll(payload, persist = true) {
    if (!payload || typeof payload !== 'object') return false;
    const sanitizedWeights = { ...DEFAULT_WEIGHTS };
    if (payload.weights && typeof payload.weights === 'object') {
      for (const k of Object.keys(DEFAULT_WEIGHTS)) {
        if (payload.weights[k] != null) sanitizedWeights[k] = clampWeight(payload.weights[k]);
      }
    }
    this.state = {
      updatedAt: payload.updatedAt || new Date().toISOString(),
      closedEvaluatedCount: Number(payload.closedEvaluatedCount || 0),
      baselineWinRatePct: payload.baselineWinRatePct != null ? Number(payload.baselineWinRatePct) : null,
      recentWinRatePct: payload.recentWinRatePct != null ? Number(payload.recentWinRatePct) : null,
      factorStats: (payload.factorStats && typeof payload.factorStats === 'object') ? payload.factorStats : {},
      weights: sanitizedWeights,
      rolledBackAt: payload.rolledBackAt || null,
      rollbackReason: payload.rollbackReason || null
    };
    if (persist) this.saveToDisk();
    return true;
  },

  getWeights() {
    this.loadFromDisk();
    return { ...DEFAULT_WEIGHTS, ...(this.state.weights || {}) };
  },

  evaluateAndUpdate(signals = []) {
    this.loadFromDisk();
    const closed = (Array.isArray(signals) ? signals : [])
      .filter(isClosedOutcome)
      .sort((a, b) => Number(a.closedAt || a.createdAt || 0) - Number(b.closedAt || b.createdAt || 0));

    const closedCount = closed.length;
    this.state.closedEvaluatedCount = closedCount;
    this.state.updatedAt = new Date().toISOString();

    if (closedCount < 10) {
      this.saveToDisk();
      return { closedCount, mutatedWeights: false, rolledBack: false, reason: 'insufficient_closed_trades', state: this.exportAll() };
    }

    // Factor Attribution with exponential decay favoring newer trades
    const factorBuckets = {};
    for (const k of Object.keys(DEFAULT_WEIGHTS)) {
      factorBuckets[k] = { trades: 0, wins: 0, wTotal: 0, wWins: 0, pnlSum: 0 };
    }

    closed.forEach((sig, idx) => {
      const ageFromNewest = closedCount - 1 - idx;
      const decayWeight = Math.pow(0.95, ageFromNewest);
      const pnl = Number(sig.pnlPct || 0);
      const isWin = pnl > 0;
      const factors = extractFactorsFromSignal(sig);
      for (const f of factors) {
        if (!factorBuckets[f]) continue;
        const b = factorBuckets[f];
        b.trades += 1;
        if (isWin) b.wins += 1;
        b.wTotal += decayWeight;
        if (isWin) b.wWins += decayWeight;
        b.pnlSum += pnl;
      }
    });

    const factorStats = {};
    for (const [k, b] of Object.entries(factorBuckets)) {
      if (b.trades > 0) {
        factorStats[k] = {
          trades: b.trades,
          wins: b.wins,
          winRatePct: Number(((b.wWins / Math.max(1e-6, b.wTotal)) * 100).toFixed(1)),
          avgPnlPct: Number((b.pnlSum / b.trades).toFixed(2))
        };
      }
    }
    this.state.factorStats = factorStats;

    // Rolling Recent 15 vs Baseline Win Rate Guard
    const totalWins = closed.filter(s => Number(s.pnlPct || 0) > 0).length;
    const overallWinRate = Number(((totalWins / closedCount) * 100).toFixed(1));
    const recentSlice = closed.slice(-15);
    const recentWins = recentSlice.filter(s => Number(s.pnlPct || 0) > 0).length;
    const recentWinRate = Number(((recentWins / recentSlice.length) * 100).toFixed(1));
    this.state.recentWinRatePct = recentWinRate;

    if (this.state.baselineWinRatePct == null && closedCount >= 15) {
      this.state.baselineWinRatePct = overallWinRate;
    }

    // Check auto-rollback if previously adapted and performance drops > 15% below baseline
    const hasTunedWeights = Object.values(this.state.weights || {}).some(w => Math.abs(Number(w) - 1.0) >= 0.05);
    if (
      closedCount >= 15 &&
      hasTunedWeights &&
      this.state.baselineWinRatePct != null &&
      (this.state.baselineWinRatePct - recentWinRate) > 15
    ) {
      this.state.weights = { ...DEFAULT_WEIGHTS };
      this.state.rolledBackAt = new Date().toISOString();
      this.state.rollbackClosedCount = closedCount;
      this.state.rollbackReason = `تراجع دقة آخر 15 صفقة (${recentWinRate}%) بأكثر من 15% عن الأساس (${this.state.baselineWinRatePct}%) — العودة التلقائية للأوزان الافتراضية`;
      this.saveToDisk();
      return { closedCount, mutatedWeights: false, rolledBack: true, state: this.exportAll() };
    }

    const inRollbackCooldown = Boolean(this.state.rolledBackAt) && (
      closedCount < (Number(this.state.rollbackClosedCount || 0) + 5) ||
      (this.state.baselineWinRatePct != null && (this.state.baselineWinRatePct - recentWinRate) > 15)
    );
    if (inRollbackCooldown) {
      this.state.weights = { ...DEFAULT_WEIGHTS };
      this.saveToDisk();
      return { closedCount, mutatedWeights: false, rolledBack: false, state: this.exportAll() };
    }
    if (this.state.rolledBackAt) {
      this.state.rolledBackAt = null;
      this.state.rollbackReason = null;
      this.state.rollbackClosedCount = null;
    }

    let mutatedWeights = false;
    if (closedCount >= 15) {
      const nextWeights = { ...DEFAULT_WEIGHTS };
      for (const [k, st] of Object.entries(factorStats)) {
        if (st.trades >= 5) {
          const edgeScore = ((st.winRatePct - 50) / 100) * 0.7 + (st.avgPnlPct / 6) * 0.3;
          nextWeights[k] = clampWeight(1.0 + edgeScore);
          if (nextWeights[k] !== 1.0) mutatedWeights = true;
        }
      }
      this.state.weights = nextWeights;
      if (this.state.baselineWinRatePct != null && recentWinRate > this.state.baselineWinRatePct) {
        this.state.baselineWinRatePct = Number(((this.state.baselineWinRatePct * 0.7) + (recentWinRate * 0.3)).toFixed(1));
      }
    }

    this.saveToDisk();
    return { closedCount, mutatedWeights, rolledBack: false, state: this.exportAll() };
  }
};

module.exports = {
  LearnerStore,
  DEFAULT_WEIGHTS,
  clampWeight
};
