// ============================================================================
// EGX PRO — Comprehensive Test Suite for v2_ultimate Engine, L2 V2,
// Dynamic Trade Manager, Enhanced Telegram Cards, and Chart Overlay Contract
// ============================================================================
process.env.EGX_DRY_RUN = '1';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'egx-v2-ult-'));
process.env.EGX_DATA_DIR = TMP_DATA_DIR;

const {
  calcVolumeProfile,
  calcKaufmanER,
  analyzeOrderBookL2V2,
  runQuantAnalysis
} = require('../engine/quant');
const { TrackRecordStore } = require('../engine/aiAnalyst');
const { evaluateDrawdownCircuitBreaker } = require('../engine/gate1');
const { TelegramBot, NotificationLedger } = require('../engine/telegram');
const { LearnerStore, DEFAULT_WEIGHTS, isClosedOutcome } = require('../engine/learner');

async function runTests() {
  console.log('--- 1. Testing Quant v2_ultimate Helpers (Volume Profile, ER20, L2 V2) ---');
  const trendingCandles = Array.from({ length: 65 }, (_, i) => {
    const base = 20 + i * 0.18;
    return {
      time: 1700000000 + i * 86400,
      open: Number((base - 0.1).toFixed(2)),
      high: Number((base + 0.35).toFixed(2)),
      low: Number((base - 0.25).toFixed(2)),
      close: Number((base + 0.15).toFixed(2)),
      volume: 100000 + i * 2500
    };
  });
  const vp = calcVolumeProfile(trendingCandles.slice(-60));
  assert.ok(vp && vp.valPrice < vp.pocPrice && vp.pocPrice < vp.vahPrice, 'Volume Profile must order VAL < POC < VAH');

  const erTrend = calcKaufmanER(trendingCandles, 20);
  assert.ok(erTrend >= 0.70, `Smooth uptrend ER20 should be >= 0.70, got ${erTrend}`);

  const choppyCandles = Array.from({ length: 30 }, (_, i) => ({
    time: 1700000000 + i * 86400,
    open: 20,
    high: 20.4,
    low: 19.6,
    close: i % 2 === 0 ? 20.3 : 19.7,
    volume: 50000
  }));
  const erChop = calcKaufmanER(choppyCandles, 20);
  assert.ok(erChop < 0.20, `Alternating chop ER20 must be < 0.20, got ${erChop}`);

  // Test L2 V2 Stoikov Microprice + OFI + Bookmap Iceberg + VPIN
  const depthBuyIce = {
    bestBid: 25.00,
    bestAsk: 25.10,
    totalBidQty: 90000,
    totalAskQty: 30000,
    aggBids: [
      { price: 25.00, qty: 50000 },
      { price: 24.96, qty: 25000 },
      { price: 24.92, qty: 15000 }
    ],
    aggAsks: [
      { price: 25.10, qty: 10000 },
      { price: 25.14, qty: 12000 },
      { price: 25.18, qty: 8000 }
    ]
  };
  const snaps = [
    { bestBid: 24.98, bestAsk: 25.10, totalBidQty: 60000, totalAskQty: 40000, topBids: [{ price: 25.00, qty: 20000 }], topAsks: [{ price: 25.10, qty: 25000 }] },
    { bestBid: 25.00, bestAsk: 25.10, totalBidQty: 90000, totalAskQty: 30000, topBids: [{ price: 25.00, qty: 50000 }], topAsks: [{ price: 25.10, qty: 10000 }] }
  ];
  const baseMs = Date.now();
  const buyIceTrades = [
    ...Array.from({ length: 6 }, (_, i) => ({ time: baseMs - i * 1000, price: 25.00, qty: 7000, type: 'SELL' })),
    ...Array.from({ length: 6 }, (_, i) => ({ time: baseMs - 10000 - i * 1000, price: 25.08, qty: 2000, type: 'BUY' }))
  ];
  const l2Res = analyzeOrderBookL2V2(depthBuyIce, snaps, buyIceTrades);
  assert.ok(l2Res.microSkewPct > 20, `Bullish bid imbalance must produce positive microSkewPct, got ${l2Res.microSkewPct}`);
  assert.ok(l2Res.ofi > 0, `Expanding bid depth must yield positive OFI, got ${l2Res.ofi}`);
  assert.strictEqual(l2Res.iceberg, 'BUY_ICE', 'Absorbed 42k sells at 25.00 while 50k remains on 20k prev bid must flag BUY_ICE');

  // Test LearnerStore includes new keys
  assert.strictEqual(DEFAULT_WEIGHTS.dnaWindow, 1.0);
  assert.strictEqual(DEFAULT_WEIGHTS.preCloseDna, 1.0);
  assert.strictEqual(DEFAULT_WEIGHTS.icebergBuy, 1.0);
  console.log('PASS [1]: Volume Profile, Kaufman ER20, L2 V2 & Learner keys verified.');

  console.log('--- 2. Testing Dynamic Lifecycle Events (PROFIT_SAVE, TP1, TRAILING_UP, EARLY_EXIT_LOCK, LIVE_UPDATE, TIME_STOP) ---');
  const events = [];
  const prevCb = TrackRecordStore.onLifecycleChange;
  TrackRecordStore.onLifecycleChange = (sig, ev, price) => {
    events.push({ id: sig.id, ev, price, trailingSl: sig.trailingSl });
  };

  try {
    TrackRecordStore.signals = [];
    NotificationLedger.sentMap.clear();
    TelegramBot.dryRunLog = [];

    const day0Ms = new Date('2026-11-01T09:00:00Z').getTime(); // 11:00 Cairo Sun
    const sig = TrackRecordStore.recordSignal({
      symbol: 'COMI',
      grade: 'A+',
      score: 90,
      price: 100,
      rvol: 2.1,
      reasons: ['انطلاق سيولة'],
      book: { nearBidRatio: 68, l2v2: { microprice: 100.06, microSkewPct: 18, ofi: 12000, iceberg: 'BUY_ICE', vpin: 0.35 } },
      tape: { cvd: 50000, buyPct: 64 },
      tradeSetup: {
        entry: 100,
        suggestedLimitEntry: 99.9,
        dailyAtrPct: 2.2,
        tp1: 104,
        tp2: 108,
        sl: 98,
        netTp1Pct: 3.45,
        netTp2Pct: 7.45,
        riskPct: 2.0,
        rrRatio: 1.4,
        settlement: 'T0',
        isT0: true
      }
    }, '2026-11-01', { nowMs: day0Ms });
    assert.ok(sig && sig.suggestedLimitEntry === 99.9);

    // Send initial Telegram signal card
    const sigRes = await TelegramBot.sendSignalAlert({
      symbol: 'COMI', grade: 'A+', score: 90, price: 100, rvol: 2.1,
      reasons: ['انطلاق سيولة'],
      tape: { buyPct: 64, cvd: 50000 },
      book: { nearBidRatio: 68, l2v2: { iceberg: 'BUY_ICE', microSkewPct: 18, ofi: 12000 } },
      tradeSetup: sig
    }, 'زخم مؤسسي قوي', sig);
    assert.strictEqual(sigRes.dryRun, true);

    // Move to 102.30 (57.5% of 4% -> triggers Holly AI PROFIT_SAVE >= 1.60 & 0.56*4=2.24)
    TrackRecordStore.manageActiveTrades('COMI', 102.30, null, { nowMs: day0Ms + 60000 });
    assert.strictEqual(sig.profitSaveLocked, true, 'Profit-Save should activate above 56% toward TP1');
    assert.ok(sig.trailingSl > 100.55, `Profit-Save trailingSl must exceed commission BE, got ${sig.trailingSl}`);

    // Toxic sell flow at +2.6% -> triggers EARLY_EXIT_LOCK
    TrackRecordStore.manageActiveTrades('COMI', 103.20, {
      tape: { cvdDivergence: 'bearish' },
      book: { l2v2: { toxicSellFlow: true, ofi: -5000 } },
      stockChgPct: 3.2
    }, { nowMs: day0Ms + 120000 });
    assert.strictEqual(sig.earlyExitLocked, true, 'Toxic VPIN/CVD in >=+1.25% profit must trigger EARLY_EXIT_LOCK');
    assert.ok(sig.trailingSl >= 102.0, `Expected 65% profit lock near ~102.27, got ${sig.trailingSl}`);

    // Hit TP1 (104.2) -> TP1 transition
    TrackRecordStore.manageActiveTrades('COMI', 104.2, null, { nowMs: day0Ms + 180000 });
    assert.strictEqual(sig.lifecycleStatus, 'TP1');

    // Rally toward TP2 (107.2 = 80% between TP1 104 & TP2 108) -> TRAILING_UP + LIVE_UPDATE
    TrackRecordStore.manageActiveTrades('COMI', 107.2, null, { nowMs: day0Ms + 240000 });
    assert.ok(sig.trailingSl >= 104.0, 'Post-TP1 midpoint must ratchet stop to at least TP1');
    assert.strictEqual(sig.nearTp2Notified, true, '75%+ between TP1 & TP2 must trigger LIVE_UPDATE');

    // Deliver all captured events through TelegramBot
    for (const ev of events) {
      const r = await TelegramBot.sendLifecycleAlert(sig, ev.ev, ev.price);
      assert.ok(r.dryRun || r.skipped, `Event ${ev.ev} must send or dedup cleanly`);
    }

    // Active Pulse digest test
    const pulseRes = await TelegramBot.sendActiveTradesPulse(TrackRecordStore.getAllActiveSignals());
    assert.strictEqual(pulseRes.dryRun, true);
    const pulseDup = await TelegramBot.sendActiveTradesPulse(TrackRecordStore.getAllActiveSignals());
    assert.strictEqual(pulseDup.skipped, true);

    // Chart overlay payload contract test (must start at same signalTime candle)
    const chartPayload = TrackRecordStore.toTradeSetupPayload(sig);
    assert.strictEqual(chartPayload.signalTime, sig.signalTime);
    assert.strictEqual(chartPayload.entry, sig.entry);
    assert.strictEqual(chartPayload.tp1, sig.tp1);
    assert.strictEqual(chartPayload.tp2, sig.tp2);
    assert.strictEqual(chartPayload.trailingSl, sig.trailingSl);

    // Verify legacy open trade hydration + takeover + resetClosedSignals + re-arming Circuit Breaker!
    TrackRecordStore.signals = [
      {
        id: 'SIG_OLD_CLOSED_1',
        symbol: 'MFPC',
        sessionDate: '2026-12-03',
        entry: 38.91,
        sl: 37.81,
        trailingSl: 37.81,
        tp1: 44.87,
        tp2: 48.45,
        status: 'SL_HIT',
        lifecycleStatus: 'SL',
        pnlPct: -9.5,
        createdAt: day0Ms - 86400000,
        closedAt: day0Ms - 1000
      },
      {
        id: 'SIG_LEGACY_OPEN_1',
        symbol: 'ISPH',
        sessionDate: '2026-12-03',
        settlement: 'T0',
        isT0: true,
        entry: 10.0,
        lastPrice: 10.60,
        sl: 9.75,
        trailingSl: 9.75,
        tp1: 11.0,
        tp2: 11.6,
        netTp1Pct: 9.45,
        status: 'OPEN',
        lifecycleStatus: 'Active',
        tp1Reached: false,
        createdAt: day0Ms - 86400000
      }
    ];
    assert.strictEqual(evaluateDrawdownCircuitBreaker(TrackRecordStore.signals, { nowMs: day0Ms }).status, 'HALTED');
    const rst = TrackRecordStore.resetClosedSignals(day0Ms);
    assert.strictEqual(rst.removedClosedCount, 1);
    assert.strictEqual(rst.remainingActiveCount, 1);
    assert.strictEqual(evaluateDrawdownCircuitBreaker(TrackRecordStore.signals, { nowMs: day0Ms + 1000 }).status, 'TRADING_ALLOWED');

    // Old stale closed trade in importAll must NOT revive past resetClosedBeforeMs!
    TrackRecordStore.importAll({
      signals: [{
        id: 'SIG_OLD_CLOSED_1',
        symbol: 'MFPC',
        sessionDate: '2026-12-03',
        status: 'SL_HIT',
        lifecycleStatus: 'SL',
        pnlPct: -9.5,
        createdAt: day0Ms - 86400000,
        closedAt: day0Ms - 1000
      }]
    });
    assert.strictEqual(TrackRecordStore.signals.length, 1, 'Stale closed signal before reset must NOT come back on GitHub sync');

    // Hydrated legacy open trade must automatically obey v2_ultimate PROFIT_SAVE silently
    const legOpen = TrackRecordStore.getActiveSignalForSymbol('ISPH');
    assert.strictEqual(legOpen.v2Managed, true);
    assert.strictEqual(legOpen.maxPriceSeen, 10.60);
    TrackRecordStore.manageActiveTrades('ISPH', 10.60, null, { nowMs: day0Ms + 2000, silent: true });
    assert.strictEqual(legOpen.profitSaveLocked, true, 'Legacy open trade must enter v2 PROFIT_SAVE control');
    assert.ok(legOpen.trailingSl > 10.055, 'Legacy open trade trailingSl must lock commission-inclusive gain');

    // Circuit Breaker MUST re-halt automatically if NEW monthly/daily losses happen after reset!
    TrackRecordStore.signals.push({
      id: 'SIG_NEW_LOSS_AFTER_RESET',
      symbol: 'ORWE',
      sessionDate: '2026-11-01',
      status: 'TIME_STOP',
      lifecycleStatus: 'Closed',
      pnlPct: -8.5,
      createdAt: day0Ms + 5000,
      closedAt: day0Ms + 6000
    });
    const reHaltedCb = evaluateDrawdownCircuitBreaker(TrackRecordStore.signals, { nowMs: day0Ms + 7000 });
    assert.strictEqual(reHaltedCb.status, 'HALTED', 'Circuit Breaker must remain active and re-halt on new losses including TIME_STOP');

    // TIME_STOP in gate1 & learner + context prompt check
    const staleForBreaker = evaluateDrawdownCircuitBreaker([{
      symbol: 'ABUK',
      lifecycleStatus: 'Closed',
      status: 'TIME_STOP',
      pnlPct: -3.0,
      closedAt: day0Ms + 1000
    }], { nowMs: day0Ms + 2000 });
    assert.strictEqual(staleForBreaker.status, 'HALTED');
    TrackRecordStore.resetClosedBeforeMs = null;

    // TIME_STOP after 20+ EGX business days stagnant
    const sigStale = TrackRecordStore.recordSignal({
      symbol: 'TMGH', grade: 'A', score: 80, price: 50,
      tradeSetup: { entry: 50, tp1: 53, tp2: 56, sl: 48, netTp1Pct: 5.45, settlement: 'T0', isT0: true }
    }, '2026-10-01', { nowMs: new Date('2026-10-01T09:00:00Z').getTime() });
    const laterMs = new Date('2026-11-05T10:00:00Z').getTime(); // >= 20 business days later
    TrackRecordStore.manageActiveTrades('TMGH', 50.10, null, { nowMs: laterMs });
    assert.strictEqual(sigStale.status, 'TIME_STOP', '20-session flat trade must exit via TIME_STOP');

    // Assert zero NaN / undefined across all sent Telegram messages
    assert.ok(TelegramBot.dryRunLog.length >= 4, 'Expected multiple Telegram cards in dryRunLog');
    for (const item of TelegramBot.dryRunLog) {
      assert.ok(!item.text.includes('undefined') && !item.text.includes('NaN'), `Invalid text in Telegram alert: ${item.text}`);
    }

    console.log('--- Preview: Upgraded Signal Card ---\n' + TelegramBot.dryRunLog[0].text);
    console.log('\n--- Preview: Active Trades Pulse ---\n' + TelegramBot.formatActiveTradesPulse([sig]));
  } finally {
    TrackRecordStore.onLifecycleChange = prevCb;
    TrackRecordStore.signals = [];
    try { fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true }); } catch (_) {}
  }
  console.log('\nALL v2_ultimate UPGRADE & TELEGRAM VERIFICATION TESTS PASSED!');
}

runTests().catch(err => {
  console.error('v2_ultimate UPGRADE TEST FAILED:', err);
  process.exit(1);
});
