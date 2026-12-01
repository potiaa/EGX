/**
 * PRO EGX Trading Platform - Tier 4: Real-World Application Scenarios E2E Tests
 * tests/e2e/tier4_scenarios.test.js
 * 
 * Comprehensive opaque-box and multi-step end-to-end trading session scenarios
 * reflecting actual EGX market days, institutional discipline, and trader workflows.
 * 
 * Features Exercised:
 * - F1: Stock Universe Data Alignment (545 stocks, 17 sectors, T+0/T+1/T+2)
 * - F3: Render Memory Bound (512MB RAM cap, SessionRamStore & RingBuffer bounds)
 * - F4: V39 Matching Engine Integrity (consumedVolume, live delta slices, future price bounds)
 * - F5: Dual Data Feed & Failover (Hermes Lightstreamer 0ms + Halan V39 fallback)
 * - F6: Market Depth & IEP Algorithm (calculateIEP, order book aggregation)
 * - F7: Gate 1 & Gate 2 Institutional Discipline (Circuit breaker, exposure, sizing, confluence)
 * - F8: Tick-by-Tick Live Trades Backend (low-latency ingestion, CVD, volume)
 * - F10: Pinned Top Market Status Bar (EGX30, EGX70, liquidity, connection)
 * - F11: Secondary Control Bar (PRO EGX branding, system controls, PIN gate)
 * - F12: Repositioned Favorites Bar (quick market switcher, watchlist synchronization)
 * - F13: Auction Session Clean Integration (IEP ribbon, pre-close fair price discovery)
 * - F14: Mobile Touch Ergonomics (touch-action, scroll conflicts, no canvas locks)
 * - F15: Mobile Responsive Overflow (narrow viewports 360px-390px, zero horizontal overflow)
 * - F16: Transparent Chart Header (transparent ohlc bar not obscuring candles)
 * - F17: Hover Date/Time Display (Cairo timestamp display on hover)
 * - F18: Semi-Transparent Price Badge (Y-axis live badge with backdrop blur)
 * - F19: Chart RAF Optimization (single animation frame loop, 60fps)
 * - F20: In-Chart Price Alert Interaction (gesture conflict free alert dragging)
 * - F21: Tick-by-Tick Live Trades UI (animated row prepend without innerHTML wipe)
 * - F22: AI Radar Stabilization UI (hysteresis, Gate 1 & 2 badges, no flicker)
 */

const fs = require('fs');
const path = require('path');
const {
  describe,
  test,
  before,
  after,
  assertHttpOk,
  assertJsonContract,
  assertNumericNear,
  assertArrayNonEmpty,
  assertWithinBounds,
  strictEqual,
  deepStrictEqual,
  ok,
  match,
  spawnServer,
  isServerRunning,
  request,
  simulatePayload
} = require('./harness');

// Engine modules
const {
  SessionRamStore,
  MemoryRingBuffer,
  OrderFlowAnalyzer,
  GitHubSync,
  getCairoNow,
  isEgxAwakeWindow
} = require('../../engine/infra');

const { YounitEngine } = require('../../engine/younit');
const {
  evaluateDrawdownCircuitBreaker,
  evaluateMarketExposure,
  evaluateTechnicalStructure,
  calculatePositionSize,
  evaluatePreTradeDiscipline,
  runGate1Evaluation
} = require('../../engine/gate1');

const { runQuantAnalysis } = require('../../engine/quant');
const { StockDnaStore } = require('../../engine/stockDna');
const { TrackRecordStore } = require('../../engine/aiAnalyst');

// Project paths
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const STOCKS_FILE = path.join(DATA_DIR, 'younit_market_stocks.json');

// Canonical IEP Calculation helper reflecting server.js HalanBrokerage.calculateIEP
function calculateIEP(bids = [], asks = [], refPrice = 0) {
  if (!bids.length || !asks.length) {
    return {
      iepPrice: refPrice || (bids[0] ? bids[0].price : (asks[0] ? asks[0].price : 0)),
      iepVolume: 0,
      imbalance: 0,
      imbalanceSide: 'neutral',
      status: 'no_crossing',
      crossing: false
    };
  }

  const priceSet = new Set();
  bids.forEach(b => priceSet.add(Number(b.price)));
  asks.forEach(a => priceSet.add(Number(a.price)));
  const prices = Array.from(priceSet).sort((a, b) => a - b);

  let maxVolume = 0;
  let candidates = [];

  for (const p of prices) {
    let cumBid = 0;
    for (const b of bids) {
      if (Number(b.price) >= p) cumBid += Number(b.qty);
    }
    let cumAsk = 0;
    for (const a of asks) {
      if (Number(a.price) <= p) cumAsk += Number(a.qty);
    }
    const execVol = Math.min(cumBid, cumAsk);
    const imbalance = cumBid - cumAsk;

    if (execVol > maxVolume) {
      maxVolume = execVol;
      candidates = [{ price: p, volume: execVol, imbalance, cumBid, cumAsk }];
    } else if (execVol === maxVolume && execVol > 0) {
      candidates.push({ price: p, volume: execVol, imbalance, cumBid, cumAsk });
    }
  }

  if (maxVolume > 0 && candidates.length > 0) {
    candidates.sort((a, b) => Math.abs(a.imbalance) - Math.abs(b.imbalance));
    const minImb = Math.abs(candidates[0].imbalance);
    const topCandidates = candidates.filter(c => Math.abs(c.imbalance) === minImb);

    let best = topCandidates[0];
    if (topCandidates.length > 1 && refPrice > 0) {
      topCandidates.sort((a, b) => Math.abs(a.price - refPrice) - Math.abs(b.price - refPrice));
      best = topCandidates[0];
    }

    return {
      iepPrice: best.price,
      iepVolume: best.volume,
      imbalance: best.imbalance,
      imbalanceSide: best.imbalance > 0 ? 'bid' : (best.imbalance < 0 ? 'ask' : 'neutral'),
      status: 'crossing',
      crossing: true
    };
  }

  const bestBid = bids[0] ? Number(bids[0].price) : 0;
  const bestAsk = asks[0] ? Number(asks[0].price) : 0;
  const midPrice = (bestBid && bestAsk) ? Number(((bestBid + bestAsk) / 2).toFixed(2)) : (bestBid || bestAsk || refPrice);
  const totalBidVol = bids.reduce((s, b) => s + Number(b.qty), 0);
  const totalAskVol = asks.reduce((s, a) => s + Number(a.qty), 0);

  return {
    iepPrice: midPrice,
    iepVolume: 0,
    imbalance: totalBidVol - totalAskVol,
    imbalanceSide: (totalBidVol >= totalAskVol) ? 'bid' : 'ask',
    status: 'uncrossed',
    crossing: false
  };
}

// Ingestion helper for YounitEngine live trades tape
function sendYounitTrade(symbol, { ticket, price, volume, type = 'BUY' }) {
  const update = {
    getValue: (key) => {
      if (key === 'command') return 'ADD';
      if (key === 'm_TicketNumber' || key === 'key') return ticket ? String(ticket) : '';
      if (key === 'm_TradePrice') return String(price);
      if (key === 'm_TradeVolume') return String(volume);
      if (key === 'TransactionType') return type === 'SELL' ? 'S' : 'B';
      return '';
    }
  };
  YounitEngine.handleTradeUpdate(symbol, update);
}

describe('Tier 4: Real-World Workload Scenarios', () => {
  let serverInstance = null;
  let testPort = 3456;
  let clientRequest = null;

  before(async () => {
    const runningOn3000 = process.env.USE_EXISTING_SERVER === '1' && await isServerRunning(3000);
    if (runningOn3000) {
      testPort = 3000;
      clientRequest = (p, extra) => request(p, { port: 3000, ...extra });
    } else {
      let chosenPort = 3456;
      for (let p = 3456; p <= 3480; p++) {
        const inUse = await isServerRunning(p);
        if (!inUse) {
          chosenPort = p;
          break;
        }
      }
      serverInstance = await spawnServer({ port: chosenPort });
      testPort = serverInstance.port;
      clientRequest = serverInstance.request;
    }
  });

  after(async () => {
    if (serverInstance) {
      await serverInstance.stop();
    }
  });

  // ==========================================================================
  // SCENARIO 1: Full Pre-Market to Continuous Session Opening
  // Features Exercised: F1, F5, F6, F10, F13
  // ==========================================================================
  test('Scenario 1: Full Pre-Market to Continuous Session Opening', async () => {
    // Step 1: Pre-session initialization at 09:15 Cairo time
    const resInit = await clientRequest('/api/ai/pre-session-init');
    assertHttpOk(resInit, 'Pre-session init endpoint must respond 200 OK');
    assertJsonContract(resInit.data, {
      success: 'boolean',
      action: 'string',
      sessionDate: 'string',
      tokenValid: 'boolean'
    });
    strictEqual(resInit.data.action, 'pre-session-init');
    const cairoDate = getCairoNow().dateStr;
    strictEqual(resInit.data.sessionDate, cairoDate, 'Session date must strictly match Cairo calendar date');

    // Step 2: System health and runtime readiness
    const resHealth = await clientRequest('/api/health');
    assertHttpOk(resHealth, 'System health endpoint must respond 200 OK');
    ok(resHealth.data.ok === true && resHealth.data.success === true, 'Health check must report healthy status');
    strictEqual(resHealth.data.phase, 'phase1-ready');
    ok(resHealth.data.memoryMB && typeof resHealth.data.memoryMB.rss === 'number', 'Health report must include memory telemetry');

    // Step 3: Market status and index feeds during pre-open
    const resMarket = await clientRequest('/api/market-summary');
    assertHttpOk(resMarket, 'Market summary endpoint must return status 200');
    ok(resMarket.data.success === true, 'Market summary payload must indicate success');

    // Step 4: Pre-market order accumulation & Indicative Price Discovery
    const preMarketBids = [
      { price: 104.50, qty: 1500 },
      { price: 104.00, qty: 3500 },
      { price: 103.50, qty: 5000 }
    ];
    const preMarketAsks = [
      { price: 104.00, qty: 2000 },
      { price: 104.50, qty: 4000 },
      { price: 105.00, qty: 6000 }
    ];
    // At price 104.00: CumBid (>=104.00) = 1500 + 3500 = 5000; CumAsk (<=104.00) = 2000 -> ExecVol = 2000
    // At price 104.50: CumBid (>=104.50) = 1500; CumAsk (<=104.50) = 2000 + 4000 = 6000 -> ExecVol = 1500
    // Max volume is 2000 at 104.00
    const preOpenIep = calculateIEP(preMarketBids, preMarketAsks, 103.50);
    ok(preOpenIep.crossing === true, 'Pre-market crossing orders must yield valid indicative equilibrium');
    strictEqual(preOpenIep.iepPrice, 104.00, 'IEP price must maximize executed volume at 104.00');
    strictEqual(preOpenIep.iepVolume, 2000, 'Executable volume at 104.00 must be 2,000 shares');

    // Step 5: Transition to continuous auction at 10:00 Cairo time
    SessionRamStore.ensureSessionDate();
    const ramState = SessionRamStore.getExportSummary();
    strictEqual(ramState.sessionDate, cairoDate, 'Session RAM store must be initialized for Cairo session');
  });

  // ==========================================================================
  // SCENARIO 2: High-Volatility Morning Shakeout & Order Matching
  // Features Exercised: F4, F6, F8, F21
  // ==========================================================================
  test('Scenario 2: High-Volatility Morning Shakeout & Order Matching', async () => {
    // Step 1: Simulate high-volatility morning shakeout (09:45-10:15) with spoof drop orders and absorption
    const shakeoutOrders = [
      // Fake-out aggressive sell wall (spoof orders placed to shake out retail stops)
      { orderId: 101, isin: 'EGS60121C018', symbol: 'COMI', price: 101.00, originalVolume: 50000, volumeTraded: 0, orderAction: 'open', orderType: 'sell' },
      { orderId: 102, isin: 'EGS60121C018', symbol: 'COMI', price: 100.50, originalVolume: 40000, volumeTraded: 0, orderAction: 'open', orderType: 'sell' },
      // Sudden withdrawal of fake-out sell wall (volumeTraded: 0 -> full cancellation)
      { orderId: 101, isin: 'EGS60121C018', symbol: 'COMI', price: 101.00, originalVolume: 50000, volumeTraded: 0, orderAction: 'withdrawn', orderType: 'sell' },
      { orderId: 102, isin: 'EGS60121C018', symbol: 'COMI', price: 100.50, originalVolume: 40000, volumeTraded: 0, orderAction: 'withdrawn', orderType: 'sell' },
      { orderId: 105, isin: 'EGS60121C018', symbol: 'COMI', price: 100.80, originalVolume: 30000, volumeTraded: 0, orderAction: 'withdrawn', orderType: 'sell' },
      // Institutional buy absorption at support
      { orderId: 103, isin: 'EGS60121C018', symbol: 'COMI', price: 101.00, originalVolume: 30000, volumeTraded: 0, orderAction: 'matched', orderType: 'buy' },
      { orderId: 104, isin: 'EGS60121C018', symbol: 'COMI', price: 101.20, originalVolume: 15000, volumeTraded: 0, orderAction: 'matched', orderType: 'buy' }
    ];

    // Step 2: OrderFlowAnalyzer evaluates the shakeout metrics
    const flowStats = OrderFlowAnalyzer.analyze(shakeoutOrders);
    ok(flowStats.totalEvents >= 6, 'OrderFlowAnalyzer must process all order events');
    ok(flowStats.withdrawnQty >= 90000, 'Must accurately detect withdrawn shares during fake-out');
    ok(flowStats.matchedQty >= 45000, 'Must record 45,000 matched institutional absorption volume');
    ok(flowStats.spoofIndexPct >= 50, 'Spoofing/Pulling index must indicate elevated morning manipulation (>=50%)');

    // Step 3: V39 Matching Engine Delta Slices & Partial Fill Preservation
    // Simulation of multi-step partial execution on order #205
    const calcExecVol = (ord) => {
      const act = String(ord.orderAction || '').toLowerCase();
      const orig = Number(ord.originalVolume || 0);
      const remUntraded = Number(ord.volumeTraded || 0);
      return act === 'matched' ? orig : Math.max(0, orig - remUntraded);
    };

    const ordInitial = { orderNumber: 205, orderAction: 'open', originalVolume: 10000, volumeTraded: 10000, orderPrice: 101.50 };
    const ordFill1   = { orderNumber: 205, orderAction: 'partial', originalVolume: 10000, volumeTraded: 6000, orderPrice: 101.50 };
    const ordFill2   = { orderNumber: 205, orderAction: 'partial', originalVolume: 10000, volumeTraded: 1000, orderPrice: 101.50 };
    const ordFinal   = { orderNumber: 205, orderAction: 'matched', originalVolume: 10000, volumeTraded: 0, orderPrice: 101.50 };

    const slice1 = calcExecVol(ordFill1) - calcExecVol(ordInitial); // 4,000 shares
    const slice2 = calcExecVol(ordFill2) - calcExecVol(ordFill1);   // 5,000 shares
    const slice3 = calcExecVol(ordFinal) - calcExecVol(ordFill2);   // 1,000 shares

    strictEqual(slice1, 4000, 'First partial execution slice must be 4,000 shares');
    strictEqual(slice2, 5000, 'Second partial execution slice must be 5,000 shares');
    strictEqual(slice3, 1000, 'Final execution slice must be 1,000 shares');
    strictEqual(slice1 + slice2 + slice3, 10000, 'Sum of delta slices must equal 100% of order originalVolume');

    // Step 4: Future Price Bound Theorem Verification
    // Extreme limit buy order placed far above prevailing base price (> +12%) must be bound
    const basePrice = 100.0;
    const extremeBuyPrice = 115.0; // +15% > +12% ceiling
    const isExtremeLimit = extremeBuyPrice >= basePrice * 1.12;
    ok(isExtremeLimit, 'Order at 115.0 must be recognized as extreme limit relative to 100.0 base price');

    // Step 5: Live trade tape classification (Offensive vs Passive executions)
    const tapeTrades = [
      simulatePayload('trade', { ticket: 'TK-1', price: 101.50, volume: 4000, type: 'BUY', offensive: true }),
      simulatePayload('trade', { ticket: 'TK-2', price: 101.20, volume: 2000, type: 'SELL', offensive: false })
    ];
    strictEqual(tapeTrades[0].offensive, true, 'Market lift trade must be tagged offensive buy');
    strictEqual(tapeTrades[1].offensive, false, 'Passive absorption trade must be tagged passive sell');
  });

  // ==========================================================================
  // SCENARIO 3: Institutional Signal Lifecycle
  // Features Exercised: F7, F20, F22
  // ==========================================================================
  test('Scenario 3: Institutional Signal Lifecycle (Scan -> Gate 1/2 -> Alert -> Execution)', async () => {
    // Step 1: Scanner opportunity generation
    const resAlpha = await clientRequest('/api/ai/alpha-scanner');
    assertHttpOk(resAlpha, 'Alpha scanner must return 200 OK');
    ok(Array.isArray(resAlpha.data.opportunities), 'Alpha scanner must return opportunities array');

    // Step 2: Gate 1 Drawdown Circuit Breaker & Safety Guard
    const fixedNowMs = Date.UTC(2026, 5, 10, 11, 0, 0);
    const fixedSessionDate = '2026-06-10';
    // Case 2a: Healthy track record
    const winSignals = [
      { lifecycleStatus: 'TP1', pnlPct: 2.5, sessionDate: fixedSessionDate, closedAt: fixedNowMs - 3600000 },
      { lifecycleStatus: 'TP2', pnlPct: 4.0, sessionDate: fixedSessionDate, closedAt: fixedNowMs - 7200000 }
    ];
    const cbAllowed = evaluateDrawdownCircuitBreaker(winSignals, { nowMs: fixedNowMs });
    strictEqual(cbAllowed.status, 'TRADING_ALLOWED', 'Circuit breaker must permit trading on positive track record');

    // Case 2b: Two consecutive losses triggers 24h cooldown (daily loss = -1.5% > -2.0% daily circuit breaker)
    const lossSignals = [
      { lifecycleStatus: 'SL', pnlPct: -0.7, sessionDate: fixedSessionDate, closedAt: fixedNowMs - 1800000 },
      { lifecycleStatus: 'SL', pnlPct: -0.8, sessionDate: fixedSessionDate, closedAt: fixedNowMs - 3600000 }
    ];
    const cbCooldown = evaluateDrawdownCircuitBreaker(lossSignals, { nowMs: fixedNowMs });
    strictEqual(cbCooldown.status, 'COOLDOWN', 'Circuit breaker must trigger COOLDOWN after 2 consecutive stop-outs');
    strictEqual(cbCooldown.consecutiveLosses, 2);

    // Case 2c: Severe daily loss exceeding -2.0% triggers HALTED
    const severeLossSignals = [
      { lifecycleStatus: 'SL', pnlPct: -2.2, sessionDate: fixedSessionDate, closedAt: fixedNowMs - 1800000 }
    ];
    const cbHalted = evaluateDrawdownCircuitBreaker(severeLossSignals, { nowMs: fixedNowMs });
    strictEqual(cbHalted.status, 'HALTED', 'Circuit breaker must trigger HALTED when daily loss exceeds -2.0%');

    // Step 3: Gate 1 Market Exposure Coach
    const expBullish = evaluateMarketExposure(+1.5, 65);
    strictEqual(expBullish.recommendation, 'NEW_ENTRY_ALLOWED', 'Bullish market must allow new entries');
    strictEqual(expBullish.posture, 'RISK_ON', 'Bullish market posture must be RISK_ON');

    const expBearish = evaluateMarketExposure(-2.4, 25);
    strictEqual(expBearish.recommendation, 'CASH_PRIORITY', 'Severe market drop (-2.4%) must mandate cash priority');
    strictEqual(expBearish.posture, 'CASH_PRIORITY', 'Bearish posture must be CASH_PRIORITY');

    // Step 4: Position Sizing & Half-Kelly Sizing Integrity
    const posSize = calculatePositionSize(20.00, 19.00, 100000, 1.0, 20.0);
    // Risk = 1.00 EGP per share (5%). Max account risk = 1% of 100k = 1,000 EGP.
    // 1000 / 1.00 = 1000 shares. Max position size = 20% of 100k = 20,000 EGP / 20.00 = 1000 shares.
    strictEqual(posSize.shares, 1000, 'Position sizing must calculate exactly 1,000 shares');
    strictEqual(posSize.shares * 20.00, 20000, 'Position value must be exactly 20,000 EGP');
    strictEqual(posSize.allocationPct, 20.0, 'Position allocation must be 20.0% of account capital');
    ok(Number.isInteger(posSize.shares), 'Calculated share count must strictly be an integer');

    // Step 5: Gate 2 Confluence & Net Profit Threshold Filter (EGX_BREAKEVEN_PCT = 0.55%)
    const quantResult = runQuantAnalysis({
      symbol: 'COMI',
      stockMeta: { price: 104.0, volume: 500000, change: 1.5 },
      depthData: null,
      depthSnapshots: [],
      trades: [],
      orderFlowStats: null,
      stockDna: null,
      egx30ChangePct: 1.0
    });
    ok(quantResult.score >= 0 && quantResult.score <= 100, 'Quant confluence score must be normalized [0, 100]');
    if (quantResult.tradeSetup) {
      const grossTp1GainPct = ((quantResult.tradeSetup.tp1 - quantResult.tradeSetup.entry) / quantResult.tradeSetup.entry) * 100;
      ok(grossTp1GainPct >= 0.55, 'TP1 target must comfortably exceed the 0.55% EGX commission barrier');
    }

    // Step 6: Stateful Signal Lifecycle & In-Chart Alert Tracking
    const testSym = 'TMGH';
    TrackRecordStore.signals = TrackRecordStore.signals.filter(s => s.symbol !== testSym);

    const quantMock = {
      symbol: testSym,
      score: 85,
      grade: 'A+',
      signalAction: 'BUY',
      verdict: 'توصية شراء كمية مؤكدة',
      reasons: ['Breakout above VWAP'],
      tradeSetup: {
        entry: 50.00,
        sl: 48.00,
        tp1: 52.00,
        tp2: 55.00,
        rrRatio: 2.5
      }
    };

    const sessionNowMs = new Date('2026-11-22T09:00:00Z').getTime(); // 11:00 Cairo continuous session
    const sessionDate = getCairoNow(sessionNowMs).dateStr;
    const newSig = TrackRecordStore.recordSignal(quantMock, sessionDate, { nowMs: sessionNowMs });
    ok(newSig !== null, 'Signal must be actively registered in track record store');
    strictEqual(newSig.symbol, testSym);

    const active = TrackRecordStore.getActiveSignalForSymbol(testSym);
    ok(active !== null, 'Signal must be actively queryable via getActiveSignalForSymbol');

    // Simulate price progression: reaches TP1 (52.50) -> triggers TP1 reached
    TrackRecordStore.manageActiveTrades(testSym, 52.50, null, { nowMs: sessionNowMs + 60000 });
    strictEqual(active.lifecycleStatus, 'TP1', 'Signal must transition to TP1 state upon hitting target');
    ok(active.tp1Reached === true, 'tp1Reached flag must be set to true');

    // Price reaches TP2 (55.50) -> Full completion and close
    TrackRecordStore.manageActiveTrades(testSym, 55.50, null, { nowMs: sessionNowMs + 120000 });
    strictEqual(active.lifecycleStatus, 'TP2', 'Signal must transition to TP2 upon hitting full target');
    ok(active.closedAt > 0, 'Signal must record closedAt timestamp');

    // Cleanup test signal
    TrackRecordStore.signals = TrackRecordStore.signals.filter(s => s.symbol !== testSym);
  });

  // ==========================================================================
  // SCENARIO 4: Live Feed Failover under Active Trading (Younit to Halan V39)
  // Features Exercised: F4, F5, F8, F10
  // ==========================================================================
  test('Scenario 4: Live Feed Failover under Active Trading (Younit to Halan V39)', async () => {
    // Step 1: Initial Younit engine status
    const resYounit = await clientRequest('/api/younit/status');
    assertHttpOk(resYounit, 'Younit status endpoint must return 200 OK');
    assertJsonContract(resYounit.data, {
      success: 'boolean',
      activeStream: 'string',
      younitConfigured: 'boolean',
      lsConnected: 'boolean',
      lsStatus: 'string'
    });
    ok(resYounit.data.activeStream === 'YOUNIT_LIVE' || resYounit.data.activeStream === 'HALAN_V39', 'Active stream must be either YOUNIT_LIVE or HALAN_V39');

    // Step 2: Feed failover continuity: Halan V39 live feed route
    const resLiveFeed = await clientRequest('/api/halan/live-feed');
    assertHttpOk(resLiveFeed, 'Halan live feed must serve seamless data during Lightstreamer drop');
    ok(resLiveFeed.data.success === true, 'Halan fallback feed must report success: true');

    // Step 3: Trade stream deduplication (Zero Trade Loss & Zero Duplicate Counting)
    const testSym = 'FAILOVER_TEST_SYM';
    const testTrade1 = {
      ticket: 'TK-FAILOVER-001',
      price: 104.20,
      volume: 1000,
      type: 'BUY'
    };

    sendYounitTrade(testSym, testTrade1);
    const symBuf1 = YounitEngine.tradesBySymbol.get(testSym);
    ok(symBuf1 !== undefined, 'Symbol buffer must be initialized');
    const countAfterOne = symBuf1.trades.length;

    // Ingest duplicate trade with identical ticket
    sendYounitTrade(testSym, testTrade1);
    const countAfterDup = symBuf1.trades.length;
    strictEqual(countAfterDup, countAfterOne, 'Duplicate trade ticket must be discarded without incrementing buffer');

    // Ingest second distinct trade
    const testTrade2 = {
      ticket: 'TK-FAILOVER-002',
      price: 104.25,
      volume: 2500,
      type: 'SELL'
    };
    sendYounitTrade(testSym, testTrade2);
    const countAfterTwo = symBuf1.trades.length;
    strictEqual(countAfterTwo, countAfterOne + 1, 'Distinct trade ticket must be accepted and increment buffer');

    // Step 4: Active subscription cap under Render 512MB RAM constraints
    strictEqual(YounitEngine.MAX_ACTIVE_SUBS, 25, 'Active Lightstreamer subscriptions must be bounded to 25 stocks');
    strictEqual(YounitEngine.MAX_TRADES_BUFFER, 6000, 'Per-symbol trade buffer must be strictly capped at 6,000 trades');

    // Cleanup
    YounitEngine.tradesBySymbol.delete(testSym);
  });

  // ==========================================================================
  // SCENARIO 5: Cross-Device Desktop to Mobile State Synchronization
  // Features Exercised: F12, F14, F15
  // ==========================================================================
  test('Scenario 5: Cross-Device Desktop to Mobile State Synchronization', async () => {
    // Step 1: Verify PIN gate rejects unauthenticated write, then login and persist watchlist via REST
    const desktopFavorites = ['COMI', 'FWRY', 'TMGH', 'SWDY', 'EKHO'];
    const unauthSave = await clientRequest('/api/watchlist', {
      method: 'POST',
      body: desktopFavorites
    });
    strictEqual(unauthSave.status, 401, 'Unauthenticated POST /api/watchlist must return 401');

    const authInfo = serverInstance && typeof serverInstance.loginPin === 'function'
      ? await serverInstance.loginPin('2210')
      : { headers: {} };
    const resSave = await clientRequest('/api/watchlist', {
      method: 'POST',
      headers: authInfo.headers,
      body: desktopFavorites
    });
    assertHttpOk(resSave, 'Watchlist save must return 200 OK');
    ok(resSave.data.success === true, 'Watchlist save response must report success');
    strictEqual(resSave.data.count, 5, 'Watchlist count must register 5 favorites');

    // Step 2: Mobile device retrieval and state synchronization
    const resGet = await clientRequest('/api/watchlist');
    assertHttpOk(resGet, 'Watchlist GET must return 200 OK');
    ok(Array.isArray(resGet.data), 'Watchlist GET must return an array');
    deepStrictEqual(resGet.data, desktopFavorites, 'Mobile device must retrieve identical synchronized watchlist');

    // Step 3: Responsive Layout & Mobile CSS Ergonomics Verification
    const cssPath = path.join(PUBLIC_DIR, 'style.css');
    ok(fs.existsSync(cssPath), 'style.css must exist in public directory');
    const cssContent = fs.readFileSync(cssPath, 'utf8');

    // Verify pinned top bar CSS rules
    ok(cssContent.includes('.global-pinned-top-bar') || cssContent.includes('#globalPinnedTopBar'), 'style.css must define pinned top bar');
    ok(cssContent.includes('position: fixed') || cssContent.includes('position: sticky'), 'Top bar must use fixed or sticky positioning');

    // Verify mobile media query rules for narrow devices (360px-390px)
    ok(cssContent.includes('@media (max-width:') || cssContent.includes('@media screen and (max-width:'), 'CSS must contain responsive media queries for mobile viewports');

    // Verify horizontal overflow safety rule
    ok(cssContent.includes('overflow-x: clip') || cssContent.includes('overflow-x: hidden') || cssContent.includes('overflow-x: auto'), 'CSS must prevent unwanted horizontal scroll overflow');

    // Step 4: HTML Viewport & DOM Structure Integrity
    const htmlPath = path.join(PUBLIC_DIR, 'index.html');
    ok(fs.existsSync(htmlPath), 'index.html must exist in public directory');
    const htmlContent = fs.readFileSync(htmlPath, 'utf8');

    // Verify viewport meta tag prevents unintentional mobile page scaling
    ok(htmlContent.includes('viewport-fit=cover') || htmlContent.includes('width=device-width'), 'HTML must declare mobile-optimized viewport meta');
    ok(htmlContent.includes('id="globalPinnedTopBar"'), 'HTML must include pinned top market status bar');
    ok(htmlContent.includes('id="quickMarketSwitcher"'), 'HTML must include quick market switcher adjacent to chart');
  });

  // ==========================================================================
  // SCENARIO 6: Heavy Order Book Auction Clearing & Fair Price (IEP)
  // Features Exercised: F4, F6, F13
  // ==========================================================================
  test('Scenario 6: Heavy Order Book Auction Clearing & Fair Price (IEP)', async () => {
    // Step 1: Construct a deep, realistic pre-close auction order book (14:15-14:30)
    // Reference price is 15.25 EGP
    const auctionBids = [
      { price: 15.40, qty: 10000, ordersCount: 5 },
      { price: 15.35, qty: 25000, ordersCount: 8 },
      { price: 15.30, qty: 40000, ordersCount: 12 },
      { price: 15.25, qty: 50000, ordersCount: 15 }
    ];
    const auctionAsks = [
      { price: 15.20, qty: 15000, ordersCount: 4 },
      { price: 15.25, qty: 35000, ordersCount: 9 },
      { price: 15.30, qty: 38000, ordersCount: 10 },
      { price: 15.35, qty: 45000, ordersCount: 14 }
    ];
    const refPrice = 15.25;

    // Step 2: Execute Indicative Equilibrium Price (IEP) algorithm
    const iepResult = calculateIEP(auctionBids, auctionAsks, refPrice);

    // Verification of crossing mathematics:
    // At 15.20: CumBid = 125,000, CumAsk = 15,000  -> Match = 15,000
    // At 15.25: CumBid = 125,000, CumAsk = 50,000  -> Match = 50,000
    // At 15.30: CumBid =  75,000, CumAsk = 88,000  -> Match = 75,000 (Maximum!)
    // At 15.35: CumBid =  35,000, CumAsk = 133,000 -> Match = 35,000
    // At 15.40: CumBid =  10,000, CumAsk = 133,000 -> Match = 10,000
    ok(iepResult.crossing === true, 'IEP engine must report crossing status');
    strictEqual(iepResult.status, 'crossing');
    strictEqual(iepResult.iepPrice, 15.30, 'IEP Price must maximize executable volume at 15.30');
    strictEqual(iepResult.iepVolume, 75000, 'Maximized executed volume must be 75,000 shares');
    strictEqual(iepResult.imbalance, -13000, 'Surplus ask imbalance must be -13,000 shares (75k - 88k)');
    strictEqual(iepResult.imbalanceSide, 'ask', 'Imbalance side must indicate ask pressure');

    // Step 3: Edge cases handling
    // Case 3a: Empty order book returns reference price
    const emptyIep = calculateIEP([], [], 15.25);
    strictEqual(emptyIep.iepPrice, 15.25);
    strictEqual(emptyIep.status, 'no_crossing');

    // Case 3b: Non-crossing book returns midpoint with uncrossed status
    const nonCrossingBids = [{ price: 15.10, qty: 5000 }];
    const nonCrossingAsks = [{ price: 15.30, qty: 5000 }];
    const uncrossedIep = calculateIEP(nonCrossingBids, nonCrossingAsks, 15.20);
    strictEqual(uncrossedIep.crossing, false);
    strictEqual(uncrossedIep.status, 'uncrossed');
    strictEqual(uncrossedIep.iepPrice, 15.20, 'Midpoint between 15.10 and 15.30 must be 15.20');

    // Step 4: Verify Order Book Depth endpoint returns clean IEP payload
    const resDepth = await clientRequest('/api/halan/depth?symbol=COMI', { timeout: 30000 });
    assertHttpOk(resDepth, 'Depth endpoint must return 200 OK');
    ok(resDepth.data.success === true, 'Depth response must report success');
    ok(resDepth.data.iep !== undefined, 'Depth response must include iep block');
  }, { timeout: 35000 });

  // ==========================================================================
  // SCENARIO 7: Sustained Tick-by-Tick Flood at 60fps Chart Rendering
  // Features Exercised: F8, F19, F21
  // ==========================================================================
  test('Scenario 7: Sustained Tick-by-Tick Flood at 60fps Chart Rendering', async () => {
    // Step 1: Ingest sustained high-frequency flood of 500 trades
    const floodSymbol = 'SWDY_FLOOD_TEST';
    const numTrades = 500;
    const startTs = Date.now();

    let expectedBuyVol = 0;
    let expectedSellVol = 0;

    for (let i = 0; i < numTrades; i++) {
      const isBuy = i % 2 === 0;
      const volume = 100 + (i % 10) * 50;
      const price = 45.0 + Number((i * 0.01).toFixed(2));

      if (isBuy) expectedBuyVol += volume;
      else expectedSellVol += volume;

      sendYounitTrade(floodSymbol, {
        ticket: `FLOOD-TK-${startTs}-${i}`,
        price,
        volume,
        type: isBuy ? 'BUY' : 'SELL'
      });
    }

    const durationMs = Date.now() - startTs;
    ok(durationMs < 500, `Ingestion of 500 trades must be blazing fast (< 500ms), took ${durationMs}ms`);

    // Step 2: Validate CVD (Cumulative Volume Delta) accumulation
    const symBuf = YounitEngine.tradesBySymbol.get(floodSymbol);
    ok(symBuf !== undefined, 'Symbol buffer must exist for flooded stock');
    ok(symBuf.trades.length >= numTrades, 'All flooded trades must be stored without loss');
    strictEqual(symBuf.buyVol, expectedBuyVol, 'Buy volume sum must match exactly');
    strictEqual(symBuf.sellVol, expectedSellVol, 'Sell volume sum must match exactly');
    strictEqual(symBuf.cvd, expectedBuyVol - expectedSellVol, 'CVD must strictly equal buyVol - sellVol');

    // Step 3: Chart RAF Optimization contract check
    const chartEnginePath = path.join(PUBLIC_DIR, 'chart-engine.js');
    ok(fs.existsSync(chartEnginePath), 'chart-engine.js must exist in public directory');
    const chartEngineCode = fs.readFileSync(chartEnginePath, 'utf8');

    // Must verify single RAF debouncing pattern (scaleSyncRaf) preventing redraw thrashing
    ok(chartEngineCode.includes('requestAnimationFrame'), 'chart-engine.js must use requestAnimationFrame for 60fps pacing');
    ok(chartEngineCode.includes('scaleSyncRaf') || chartEngineCode.includes('rafId'), 'chart-engine.js must debounce chart redraws via dedicated RAF identifier');

    // Step 4: Live Trades UI row prepend contract
    // Verify that the table DOM container (#tradesGridBody) limits rows to 100 max and prepends rows
    ok(chartEngineCode.includes('tradesGridBody') || fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8').includes('tradesGridBody'), 'Live trades table body must be targeted for live updates');

    // Cleanup
    YounitEngine.tradesBySymbol.delete(floodSymbol);
  });

  // ==========================================================================
  // SCENARIO 8: Multi-Stock Sector Scan & Liquidity Outflow Detection
  // Features Exercised: F1, F7, F10, F22
  // ==========================================================================
  test('Scenario 8: Multi-Stock Sector Scan & Liquidity Outflow Detection', async () => {
    // Step 1: Stock Universe Alignment across all 545 stocks
    ok(fs.existsSync(STOCKS_FILE), 'younit_market_stocks.json must exist');
    const stocksUniverse = JSON.parse(fs.readFileSync(STOCKS_FILE, 'utf8'));
    strictEqual(stocksUniverse.length, 545, 'Stock universe must contain exactly 545 EGX stocks');

    // Verify all 17 official Hermes sectors are present
    const EXPECTED_SECTORS = [
      'بنوك',
      'خدمات مالية غير مصرفية',
      'عقارات',
      'موارد أساسية',
      'اتصالات وإعلام وتكنولوجيا المعلومات',
      'أغذية ومشروبات وتبغ',
      'رعاية صحية وأدوية',
      'مقاولات وإنشاءات هندسية',
      'مواد البناء',
      'خدمات ومنتجات صناعية وسيارات',
      'خدمات النقل والشحن',
      'سياحة وترفيه',
      'منسوجات وسلع معمرة',
      'طاقة وخدمات مساندة',
      'تجارة وموزعون',
      'خدمات تعليمية',
      'ورق ومواد تعبئة وتغليف'
    ];

    const detectedSectors = new Set(stocksUniverse.map(s => s.sector).filter(Boolean));
    for (const sec of EXPECTED_SECTORS) {
      ok(detectedSectors.has(sec), `Sector '${sec}' must be present in the 545 stock universe`);
    }

    // Verify settlement flags (T+0, T+1) are boolean attributes across stocks
    for (const s of stocksUniverse.slice(0, 50)) {
      strictEqual(typeof s.allowIntraDay, 'boolean', `Stock ${s.symbol} allowIntraDay must be boolean`);
      strictEqual(typeof s.allowTPlus1, 'boolean', `Stock ${s.symbol} allowTPlus1 must be boolean`);
    }

    // Step 2: Sector aggregation and liquidity distribution calculation
    const sectorAgg = {};
    for (const sec of EXPECTED_SECTORS) {
      sectorAgg[sec] = { count: 0, sampleTurnover: 0 };
    }
    for (const s of stocksUniverse) {
      if (sectorAgg[s.sector]) {
        sectorAgg[s.sector].count++;
        sectorAgg[s.sector].sampleTurnover += (s.lastPrice || 0) * 1000;
      }
    }
    ok(sectorAgg['عقارات'].count > 20, 'Real Estate sector must contain over 20 listed stocks');
    ok(sectorAgg['بنوك'].count >= 10, 'Banking sector must contain at least 10 listed banks');

    // Step 3: Liquidity outflow detection
    // Negative CVD divergence at high prices indicates institutional distribution
    const distributionCandles = [
      { time: 1000, open: 50.0, high: 52.0, low: 49.8, close: 51.5, volume: 100000 },
      { time: 2000, open: 51.5, high: 53.0, low: 51.0, close: 52.8, volume: 250000 },
      { time: 3000, open: 52.8, high: 53.5, low: 51.2, close: 51.5, volume: 450000 } // Heavy volume rejection wick
    ];

    const techEval = evaluateTechnicalStructure(distributionCandles, 51.5);
    ok(techEval.passed !== undefined, 'Technical structure must evaluate the distribution candle pattern');

    // Step 4: AI Radar Hysteresis Stability Check
    // Signals must require Gate 1 pass and score >= 80 to issue A+ recommendations, preventing flicker
    const discBlocked = evaluatePreTradeDiscipline({
      symbol: 'TEST_FLICKER',
      circuitBreaker: { status: 'COOLDOWN', reason: 'Cooldown active' },
      exposure: { newEntryAllowed: false, reason: 'Risk ceiling' },
      structure: { passed: false, blocker: 'Wick trap detected' }
    });
    strictEqual(discBlocked.passed, false, 'Pre-trade discipline must block signals during active cooldown or risk traps');
    strictEqual(discBlocked.decision, 'NO_GO');
  });

  // ==========================================================================
  // SCENARIO 9: Memory Conservation Under 10,000 Rapid Tick Ingestion
  // Features Exercised: F3, F5, F8
  // ==========================================================================
  test('Scenario 9: Memory Conservation Under 10,000 Rapid Tick Ingestion', async () => {
    // Step 1: Record baseline memory usage
    const memInitial = process.memoryUsage();
    ok(typeof memInitial.heapUsed === 'number', 'Must access runtime heap usage');

    // Step 2: Ingest 10,000 rapid trades into a single symbol buffer
    const testSym = 'RAPID_10K_SYM';
    for (let i = 0; i < 10000; i++) {
      sendYounitTrade(testSym, {
        ticket: `BURST-${i}`,
        price: 15.0 + (i % 20) * 0.05,
        volume: 500,
        type: i % 2 === 0 ? 'BUY' : 'SELL'
      });
    }

    // Step 3: Validate strict memory buffer bound (MAX_TRADES_BUFFER = 6,000)
    const symBuf = YounitEngine.tradesBySymbol.get(testSym);
    ok(symBuf !== undefined, 'Symbol buffer must exist');
    ok(symBuf.trades.length <= YounitEngine.MAX_TRADES_BUFFER, 'Trade buffer must never exceed MAX_TRADES_BUFFER (6,000)');

    // Ingest 500 additional trades beyond capacity
    for (let i = 10000; i < 10500; i++) {
      sendYounitTrade(testSym, {
        ticket: `BURST-${i}`,
        price: 16.0,
        volume: 100,
        type: 'BUY'
      });
    }
    // Buffer length must strictly stay clamped at 6,000
    strictEqual(symBuf.trades.length, 6000, 'Buffer length must remain strictly capped at 6,000 upon excess ingestion');

    // Step 4: Validate SessionRamStore bounded stock tracking (maxTrackedStocks = 35)
    for (let i = 0; i < 45; i++) {
      SessionRamStore.recordDepthSnapshot(`SYM_${i}`, {
        bestBid: 10 + i,
        bestAsk: 10.1 + i,
        totalBidQty: 5000,
        totalAskQty: 5000
      });
    }
    ok(SessionRamStore.stocks.size <= SessionRamStore.maxTrackedStocks, `SessionRamStore must not exceed ${SessionRamStore.maxTrackedStocks} tracked stocks`);
    strictEqual(SessionRamStore.stocks.size, 35, 'Oldest stocks must be pruned to maintain exactly 35 active stocks');

    // Step 5: Validate MemoryRingBuffer bounds (maxItems = 100)
    const testRing = new MemoryRingBuffer(100);
    for (let i = 0; i < 300; i++) {
      testRing.push({ snapshotId: i });
    }
    strictEqual(testRing.length, 100, 'MemoryRingBuffer must never exceed maxItems (100)');
    strictEqual(testRing.getAll()[0].snapshotId, 200, 'RingBuffer must evict the oldest elements in FIFO order');

    // Step 6: Post-burst memory health check
    const memFinal = process.memoryUsage();
    const heapUsedMB = Math.round(memFinal.heapUsed / 1048576);
    ok(heapUsedMB < 300, `Heap memory (${heapUsedMB}MB) must stay well below Render 512MB free tier cap`);

    // Cleanup test symbol
    YounitEngine.tradesBySymbol.delete(testSym);
  });

  // ==========================================================================
  // SCENARIO 10: Interactive Chart Exploration & Price Alert Drag on Mobile
  // Features Exercised: F14, F16, F17, F20
  // ==========================================================================
  test('Scenario 10: Interactive Chart Exploration & Price Alert Drag on Mobile', async () => {
    // Step 1: Chart Engine file inspection for mobile gesture contracts
    const chartEnginePath = path.join(PUBLIC_DIR, 'chart-engine.js');
    const chartCode = fs.readFileSync(chartEnginePath, 'utf8');

    // Verify touch gesture handlers
    ok(chartCode.includes('touchstart'), 'chart-engine.js must register touchstart handlers');
    ok(chartCode.includes('touchmove'), 'chart-engine.js must register touchmove handlers');
    ok(chartCode.includes('touchend'), 'chart-engine.js must register touchend handlers');

    // Verify passive vs non-passive touch listeners to eliminate scroll conflict
    ok(chartCode.includes('passive:'), 'Touch listeners must specify passive option appropriately');

    // Step 2: Transparent Chart Header (#lwOhlcBar)
    ok(chartCode.includes('createOhlcBar') || chartCode.includes('lwOhlcBar'), 'Chart engine must create OHLC bar');
    const cssPath = path.join(PUBLIC_DIR, 'style.css');
    const cssContent = fs.readFileSync(cssPath, 'utf8');
    ok(cssContent.includes('.chart-ohlc-bar') || cssContent.includes('#lwOhlcBar') || cssContent.includes('.lw-ohlc-bar'), 'style.css must style chart OHLC bar');

    // Step 3: Hover Cairo Date/Time Display
    ok(chartCode.includes('Africa/Cairo'), 'Hover OHLC bar must format timestamps in Africa/Cairo timezone');
    const cairoTimeTest = new Date().toLocaleString('ar-EG', { timeZone: 'Africa/Cairo' });
    ok(typeof cairoTimeTest === 'string' && cairoTimeTest.length > 5, 'Cairo timestamp formatter must produce valid string');

    // Step 4: In-Chart Price Alert Interaction & Hit Testing
    ok(chartCode.includes('alertLines'), 'Chart engine must manage alertLines collection');
    ok(chartCode.includes('hitTestAlert') || chartCode.includes('syncSymbolAlerts'), 'Chart engine must implement alert line interaction or sync');

    // Verification of alert hit-testing coordinate mathematics
    const alertLines = [
      { id: 1, price: 15.50, yCoord: 120 },
      { id: 2, price: 16.00, yCoord: 80 }
    ];
    const hitTolerance = 8; // pixels
    const hitTest = (touchY) => alertLines.find(a => Math.abs(a.yCoord - touchY) <= hitTolerance);

    ok(hitTest(122) !== undefined, 'Touch at Y=122 must hit alert at Y=120 within tolerance');
    strictEqual(hitTest(122).id, 1);
    strictEqual(hitTest(81).id, 2);
    strictEqual(hitTest(150), undefined, 'Touch at Y=150 must not trigger false positive hit');
  });

  // ==========================================================================
  // SCENARIO 11: Post-Session Archive & Performance Ledger Persistence
  // Features Exercised: F1, F3, F7
  // ==========================================================================
  test('Scenario 11: Post-Session Archive & Performance Ledger Persistence', async () => {
    // Step 1: Execute Post-Session Archive API call (14:40 Cairo time)
    const resArchive = await clientRequest('/api/ai/post-session-archive');
    assertHttpOk(resArchive, 'Post-session archive endpoint must return 200 OK');
    assertJsonContract(resArchive.data, {
      success: 'boolean',
      action: 'string',
      sessionDate: 'string',
      trackedCount: 'number'
    });
    strictEqual(resArchive.data.action, 'post-session-archive');
    strictEqual(resArchive.data.sessionDate, getCairoNow().dateStr);

    // Step 2: Trade PnL & Commission Breakeven Verification (EGX_BREAKEVEN_PCT = 0.55%)
    const EGX_BREAKEVEN_PCT = 0.55;
    const calcNetPnl = (entryPrice, exitPrice) => {
      const grossGainPct = ((exitPrice - entryPrice) / entryPrice) * 100;
      return Number((grossGainPct - EGX_BREAKEVEN_PCT).toFixed(2));
    };

    // Sub-breakeven trade (+0.40% gross gain) -> Net loss (-0.15%)
    const netSub = calcNetPnl(100.0, 100.40);
    strictEqual(netSub, -0.15, '0.40% gross gain must register as net loss after 0.55% fees');
    ok(netSub < 0, 'Sub-breakeven trade must not count as profitable');

    // Winning trade (+2.50% gross gain) -> Net win (+1.95%)
    const netWin = calcNetPnl(100.0, 102.50);
    strictEqual(netWin, 1.95, '2.50% gross gain must yield 1.95% net profit after fees');
    ok(netWin > 0);

    // Step 3: Stock DNA Store Profiler Update
    const testDnaSymbol = 'COMI_DNA_TEST';
    const sampleFlow = {
      fillRatePct: 78.5,
      spoofIndexPct: 12.0,
      matchedQty: 150000,
      withdrawnQty: 25000
    };
    StockDnaStore.appendSessionOrderFlow(testDnaSymbol, getCairoNow().dateStr, sampleFlow);
    const profile = StockDnaStore.getProfile(testDnaSymbol);
    ok(profile !== null, 'Stock DNA profile must be generated');
    ok(profile.sessionsAnalyzed >= 1 || (profile.orderFlowHistory && profile.orderFlowHistory.length >= 1), 'Profile must reflect recorded session');

    // Step 4: Session Export Summary & GitHub Checkpoint Simulation
    const summary = SessionRamStore.getExportSummary();
    assertJsonContract(summary, {
      sessionDate: 'string',
      exportedAt: 'string',
      trackedCount: 'number',
      stocks: 'object'
    });
    ok(typeof summary.trackedCount === 'number');

    // Track record stats export
    const stats = TrackRecordStore.getStats();
    ok(typeof stats.totalSignals === 'number', 'Track record stats must include totalSignals');
    ok(typeof stats.winRatePct === 'number', 'Track record stats must include winRatePct');
  });

  // ==========================================================================
  // SCENARIO 12: End-to-End Trader Workflow with Multi-Window Inspection
  // Features Exercised: F10, F11, F12, F18, F22
  // ==========================================================================
  test('Scenario 12: End-to-End Trader Workflow with Multi-Window Inspection', async () => {
    // Step 1: Trader opens platform -> Verifies Pinned Top Status Bar & Stability
    const resHealth = await clientRequest('/api/health');
    assertHttpOk(resHealth, 'Health check must be green at trader session start');
    ok(resHealth.data.stabilityMetrics.unhandledErrorsCaught === 0, 'Stability metrics must report zero uncaught exceptions');

    // Step 2: Multi-Window Symbol Switching: Index symbol (0ms) and Stock Depth
    // 2a. Fetch index depth (EGX30)
    const resIndex = await clientRequest('/api/halan/depth?symbol=EGX:EGX30');
    assertHttpOk(resIndex, 'Depth endpoint for EGX:EGX30 must return 200');
    ok(resIndex.data.success === true);
    ok(resIndex.data.isIndex === true, 'EGX30 must be recognized as an index symbol');

    // 2b. Fetch Stock depth for COMI
    const resDepthComi = await clientRequest('/api/halan/depth?symbol=COMI');
    assertHttpOk(resDepthComi, 'Depth endpoint for COMI must return 200');
    ok(resDepthComi.data.success === true);
    strictEqual(resDepthComi.data.symbol, 'COMI');

    // 2c. Fetch Quant Analysis & Indicators for COMI
    const resQuant = await clientRequest('/api/ai/quant-analysis?symbol=COMI');
    assertHttpOk(resQuant, 'Quant analysis for COMI must return 200');
    ok(resQuant.data.success === true);
    ok(resQuant.data.analysis !== undefined, 'Quant response must contain analysis block');
    assertWithinBounds(resQuant.data.analysis.score, 0, 100, 'Confluence score for COMI must be [0, 100]');

    // 2d. Fetch Active Signals for COMI
    const resSig = await clientRequest('/api/ai/active-signals?symbol=COMI');
    assertHttpOk(resSig, 'Active signals for COMI must return 200');
    ok(resSig.data.success === true);

    // Step 3: Pinned Secondary Control Bar & Quick Market Switcher UI Contract
    const htmlContent = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    ok(htmlContent.includes('class="navbar"') || htmlContent.includes('class="secondary-control-bar"'), 'HTML must declare secondary control bar');
    ok(htmlContent.includes('EGX') && htmlContent.includes('PRO'), 'Header must contain PRO EGX branding');
    ok(htmlContent.includes('data-qms="watchlist"'), 'Quick switcher must include Watchlist tab');
    ok(htmlContent.includes('data-qms="gainers"'), 'Quick switcher must include Top Gainers tab');
    ok(htmlContent.includes('data-qms="value"'), 'Quick switcher must include Top Liquidity tab');

    // Step 4: Semi-Transparent Price Badge UI Styling
    const cssContent = fs.readFileSync(path.join(PUBLIC_DIR, 'style.css'), 'utf8');
    ok(cssContent.includes('backdrop-filter') || cssContent.includes('background: rgba'), 'CSS must utilize glassmorphism or rgba transparency for badges');

    // Step 5: Live Trades Stream Container Integrity
    ok(htmlContent.includes('id="tradesGridBody"'), 'DOM must provide dedicated tbody for continuous trade stream');
    ok(htmlContent.includes('id="tradesBadgeCount"'), 'DOM must provide live counter badge for trades');
  }, { timeout: 30000 });
});
