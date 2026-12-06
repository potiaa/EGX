'use strict';

/**
 * Dynamic Audit Regression Test Suite (Reusable across current & future releases)
 * Strictly isolated: uses EGX_DRY_RUN=1 and a temporary EGX_DATA_DIR (auto-cleaned).
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'egx-dynamic-reg-'));
process.env.EGX_DRY_RUN = '1';
process.env.EGX_DATA_DIR = TMP_DIR;

const ROOT = path.resolve(__dirname, '..');

function cleanup() {
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch (_) {}
}

function makeCandles(count = 60, basePrice = 20, stepSec = 300, startTs = 1775000000) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 5) * 0.8;
    const open = +(basePrice + wave).toFixed(2);
    const close = +(open + (i % 2 === 0 ? 0.25 : -0.18)).toFixed(2);
    const high = +(Math.max(open, close) + 0.35).toFixed(2);
    const low = +(Math.min(open, close) - 0.35).toFixed(2);
    out.push({
      time: startTs + i * stepSec,
      open,
      high,
      low,
      close,
      volume: 50000 + (i % 5) * 10000
    });
  }
  return out;
}

function createChartSandbox(viewportWidth = 427) {
  const chartSrc = fs.readFileSync(path.join(ROOT, 'public', 'chart-engine.js'), 'utf8');
  const startIdx = chartSrc.indexOf('const CustomChartEngine = {');
  const endMarker = '\nwindow.CustomChartEngine = CustomChartEngine;';
  const endIdx = chartSrc.indexOf(endMarker);
  const bodySrc = chartSrc.slice(startIdx, endIdx !== -1 ? endIdx : chartSrc.length) + '\nthis.CustomChartEngine = CustomChartEngine;';

  const storage = new Map();
  const createdPriceLines = [];
  let lastLogicalRange = { from: 0, to: 50 };

  function makeSeries(name) {
    return {
      _name: name,
      _data: [],
      _lastUpdate: null,
      _opts: { visible: true },
      _priceLines: [],
      applyOptions(o) { Object.assign(this._opts, o || {}); },
      setData(d) { this._data = Array.isArray(d) ? d.slice() : []; },
      update(pt) {
        if (this._data.length > 0 && Number(pt.time) < Number(this._data[this._data.length - 1].time)) {
          throw new Error('Cannot update oldest data');
        }
        this._lastUpdate = pt;
        if (this._data.length && Number(this._data[this._data.length - 1].time) === Number(pt.time)) {
          this._data[this._data.length - 1] = pt;
        } else {
          this._data.push(pt);
        }
      },
      priceScale() { return { applyOptions() {}, options() { return { autoScale: true }; } }; },
      createPriceLine(o) {
        const pl = { ...o, _owner: name };
        this._priceLines.push(pl);
        createdPriceLines.push(pl);
        return pl;
      },
      removePriceLine(pl) {
        this._priceLines = this._priceLines.filter(x => x !== pl);
      },
      priceToCoordinate(p) { return 300 - Number(p || 0) * 5; },
      coordinateToPrice(y) { return (300 - Number(y || 0)) / 5; }
    };
  }

  const candleSeries = makeSeries('candleSeries');
  const sessionLineSeries = makeSeries('sessionLineSeries');
  const volumeSeries = makeSeries('volumeSeries');
  const workerMsgs = [];
  const mockWorker = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(msg) { workerMsgs.push(msg); }
  };

  const elements = new Map();
  const mockCtx = new Proxy({ measureText: (t) => ({ width: String(t || '').length * 6 }) }, {
    get(target, prop) { return (prop in target) ? target[prop] : () => {}; }
  });
  const makeEl = (id) => ({
    id,
    width: viewportWidth,
    height: 380,
    innerHTML: '',
    innerText: '',
    clientWidth: viewportWidth,
    clientHeight: 380,
    parentElement: null,
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, f) { if (f) this._set.add(c); else this._set.delete(c); },
      contains(c) { return this._set.has(c); }
    },
    style: { setProperty() {} },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    addEventListener() {},
    removeEventListener() {},
    appendChild(child) { if (child) child.parentElement = this; },
    getContext() { return mockCtx; },
    getBoundingClientRect() { return { left: 0, top: 80, right: viewportWidth, width: viewportWidth, height: 380 }; }
  });

  ['lwMainChart', 'lwSubChart', 'customChartWrapper', 'lwOhlcBar', 'chartBgWatermark', 'livePriceScaleBadge', 'livePriceScaleVal', 'livePriceScaleIcon', 'tvCurrentTfLabel', 'btnScrollToRealTime', 'chartDrawingCanvas', 'chartFloatToolbar', 'tvAlertQuickBubble', 'tvAlertDeleteBubble'].forEach(id => {
    elements.set(id, makeEl(id));
  });

  const sandbox = {
    console, Math, Date, Number, String, Boolean, Array, Object, Map, Set, JSON, Intl, Float64Array,
    devicePixelRatio: 1,
    requestAnimationFrame: (fn) => { if (typeof fn === 'function') fn(); return 1; },
    cancelAnimationFrame: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v))
    },
    window: {
      innerWidth: viewportWidth,
      devicePixelRatio: 1,
      addEventListener() {},
      removeEventListener() {}
    },
    document: {
      getElementById: (id) => elements.get(id) || null,
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {},
      body: makeEl('body'),
      createElement: (tag) => makeEl(tag || 'div')
    },
    ResizeObserver: function ResizeObserver() { this.observe = () => {}; },
    Worker: function MockWorker() { return mockWorker; },
    LightweightCharts: {
      CrosshairMode: { Normal: 0 },
      LineStyle: { Dashed: 2, Dotted: 3 },
      createChart: () => ({
        addCandlestickSeries: () => candleSeries,
        addAreaSeries: () => sessionLineSeries,
        addHistogramSeries: () => volumeSeries,
        addLineSeries: () => makeSeries('line'),
        removeSeries: () => {},
        applyOptions: () => {},
        resize: () => {},
        subscribeCrosshairMove: () => {},
        subscribeClick: () => {},
        priceScale: () => ({ applyOptions() {}, options() { return { autoScale: true }; } }),
        timeScale: () => ({
          applyOptions() {},
          options() { return { barSpacing: 10, rightOffset: 10 }; },
          scrollPosition() { return 0; },
          scrollToPosition() {},
          scrollToRealTime() {},
          getVisibleLogicalRange() { return { ...lastLogicalRange }; },
          setVisibleLogicalRange(r) { lastLogicalRange = { ...r }; },
          subscribeVisibleLogicalRangeChange() {},
          subscribeVisibleTimeRangeChange() {},
          logicalToCoordinate: (idx) => idx * 10,
          timeToCoordinate: (t) => 100 + ((Number(t) % 10000) / 10),
          coordinateToTime: (x) => 1775000000 + Math.round(x) * 300,
          coordinateToLogical: (x) => Math.round(x / 10)
        })
      })
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(bodySrc, sandbox);
  const engine = sandbox.CustomChartEngine;
  engine.quantWorker = mockWorker;
  engine.init();
  return {
    engine,
    candleSeries,
    sessionLineSeries,
    volumeSeries,
    mockWorker,
    workerMsgs,
    getLastLogicalRange: () => lastLogicalRange
  };
}

async function run() {
  console.log('=== Dynamic Audit Regression Suite ===');

  // 1. Engine Infra: Cairo DST hour-key cache & fastCairoParts NaN/0 safety & OrderFlowAnalyzer.totalPlacedQty
  {
    const { getCairoOffsetSec, fastCairoParts, OrderFlowAnalyzer } = require('../engine/infra');
    // Egypt DST transition evening/morning check on same UTC day (2026-04-23/24 transition or 2026-10-29)
    const beforeDst = Math.floor(Date.UTC(2026, 3, 23, 21, 0, 0) / 1000); // 23:00 UTC+2
    const afterDst = Math.floor(Date.UTC(2026, 3, 23, 22, 30, 0) / 1000); // 01:30 UTC+3
    const offBefore = getCairoOffsetSec(beforeDst);
    const offAfter = getCairoOffsetSec(afterDst);
    assert.strictEqual(offBefore, 7200, 'Before DST midnight must be UTC+2 (7200)');
    assert.strictEqual(offAfter, 10800, 'After DST midnight on same UTC day must be UTC+3 (10800)');

    const safeZero = fastCairoParts(0);
    const safeNaN = fastCairoParts(NaN);
    assert.ok(!safeZero.dateStr.includes('NaN'), 'fastCairoParts(0) must never produce NaN');
    assert.ok(!safeNaN.dateStr.includes('NaN'), 'fastCairoParts(NaN) must never produce NaN');

    const flow = OrderFlowAnalyzer.analyze([
      { orderAction: 'matched', orderType: 'buy', originalVolume: 1000, volumeTraded: 1000 },
      { orderAction: 'withdrawn', orderType: 'sell', originalVolume: 500, volumeTraded: 0 },
      { orderAction: 'open', orderType: 'buy', originalVolume: 300, volumeTraded: 0 }
    ]);
    assert.strictEqual(flow.totalPlacedQty, 1800, 'OrderFlowAnalyzer must emit totalPlacedQty');
    console.log('PASS [1]: Cairo DST hour cache, fastCairoParts guard & OrderFlowAnalyzer.totalPlacedQty');
  }

  // 2. Quant Cache Immutability + Halan non-double-subtraction + Gate1 Kelly/NaN + Learner cooldown + TrackRecord status precedence
  {
    const { runQuantAnalysis } = require('../engine/quant');
    const { calculatePositionSize } = require('../engine/gate1');
    const { LearnerStore } = require('../engine/learner');
    const { TrackRecordStore } = require('../engine/aiAnalyst');
    const { YounitEngine } = require('../engine/younit');

    const cIntraday = makeCandles(40, 25, 300);
    const cDaily = makeCandles(30, 24, 86400);
    const first = runQuantAnalysis({
      symbol: 'DYNTEST',
      stockMeta: { price: 26, volume: 200000, change: 2.5, maxPrice: 28.5 },
      candlesIntraday: cIntraday,
      candlesDaily: cDaily
    });
    const origScore = first.score;
    first.tradeSetup = null;
    first.score = -999;

    const second = runQuantAnalysis({
      symbol: 'DYNTEST',
      stockMeta: { price: 26, volume: 200000, change: 2.5, maxPrice: 28.5 },
      candlesIntraday: cIntraday,
      candlesDaily: cDaily
    });
    assert.strictEqual(second.score, origScore, 'QUANT_MEMO_CACHE must not be poisoned by in-place caller mutation');

    const negKelly = calculatePositionSize(20, 19, 100000, 1, 20, { closedCount: 20, winRate: 0.2, avgWin: 1, avgLoss: 2 }, { maxSectorPct: NaN, currentSectorExposurePct: 10 });
    assert.strictEqual(negKelly.shares, 0, 'Negative/zero Half-Kelly expectancy must cap shares at 0, not Infinity');

    // TrackRecord status rank precedence
    TrackRecordStore.signals = [{ id: 'SIG_1', symbol: 'COMI', lifecycleStatus: 'TP2', createdAt: 1000, closedAt: 2000 }];
    TrackRecordStore.importAll({ signals: [{ id: 'SIG_1', symbol: 'COMI', lifecycleStatus: 'Active', createdAt: 1000 }] });
    assert.strictEqual(TrackRecordStore.signals[0].lifecycleStatus, 'TP2', 'Remote stale Active must not overwrite local TP2');

    // LearnerStore rollback cooldown prevents flip-flop
    LearnerStore.importAll({
      weights: { vwap: 1.4, tape: 1.4, smc: 1.0, rvol: 1.0, squeeze: 1.0, book: 1.0, dna: 1.0 },
      baselineWinRatePct: 80,
      recentWinRatePct: 40
    }, true);
    const badSignals = Array.from({ length: 16 }, (_, i) => ({
      id: `L_${i}`,
      symbol: 'COMI',
      lifecycleStatus: 'SL',
      pnlPct: i < 12 ? -2 : 2,
      factors: ['vwap', 'tape']
    }));
    const r1 = LearnerStore.evaluateAndUpdate(badSignals);
    assert.strictEqual(r1.rolledBack, true, 'First evaluation must trigger rollback');
    const r2 = LearnerStore.evaluateAndUpdate(badSignals);
    assert.strictEqual(r2.mutatedWeights, false, 'Immediate next evaluation during cooldown must NOT re-tune');

    // Younit Halan time normalization (earlier session trade still gets _timeNormalized = true)
    YounitEngine.lsConnected = false;
    YounitEngine.tradesBySymbol.clear();
    const morningFakeUtc = Date.now() - 2 * 3600 * 1000; // earlier in day
    const fb = await YounitEngine.getTradesWithFailover('COMI', 'EGS123', async () => ([
      { orderNumber: 'T1', time: morningFakeUtc, price: 80, qty: 100, source: 'HALAN_V39' }
    ]));
    assert.strictEqual(fb.trades[0]._timeNormalized, true, 'Earlier session Halan trade must be normalized and flagged');
    assert.ok(fb.trades[0].time < morningFakeUtc, 'Normalized Halan timestamp must have Cairo offset subtracted');
    console.log('PASS [2]: Quant cache isolation, Kelly=0, TrackRecord rank, Learner cooldown & Halan normalization');
  }

  // 3. Chart Engine & Quant Worker Dynamic Contracts
  {
    const { engine, candleSeries, sessionLineSeries, mockWorker, workerMsgs, getLastLogicalRange } = createChartSandbox(427);
    const alignedEnd = Math.floor(Date.now() / 60000) * 60;
    const candles = makeCandles(60, 30, 60, alignedEnd - 3600);
    engine.activeIndicators.ichimoku = true;
    engine.setData(candles, false, 'SESSION', 'COMI');
    engine.isMarketSessionNow = () => true;

    // SESSION mode alerts + trade setup must attach to sessionLineSeries (getActiveMainSeries)
    engine.syncSymbolAlerts([{ id: 'A1', target: 31.5, triggered: false }]);
    engine.setTradeSetupOverlay({ entry: 30, tp1: 31, tp2: 32, sl: 29, netTp1Pct: 2.5, rrRatio: 2, riskPct: 1 });
    assert.ok(sessionLineSeries._priceLines.length >= 5, 'Alerts and trade lines must render on sessionLineSeries in SESSION mode');
    assert.strictEqual(candleSeries._priceLines.length, 0, 'Hidden candleSeries must not hold SESSION price lines');

    // syncIntradayWicksFromTrades touching candles[n-2] must NOT crash or abort latest bar update
    const barPrev = candles[candles.length - 2];
    const barLast = candles[candles.length - 1];
    const okWick = engine.syncIntradayWicksFromTrades([
      { time: barPrev.time + 10, price: barPrev.high + 0.5, qty: 500, source: 'YOUNIT_LIVE' },
      { time: barLast.time + 10, price: barLast.close + 0.4, qty: 700, source: 'YOUNIT_LIVE' }
    ], 'COMI', 'YOUNIT_LIVE');
    assert.strictEqual(okWick, true);
    assert.strictEqual(sessionLineSeries._data[sessionLineSeries._data.length - 1].value, barLast.close + 0.4, 'Latest SESSION bar must still update after n-2 wick edit');

    // Stale worker rejection across symbol switch
    engine.activeIndicators.vip_cvd = true;
    engine.setData(candles, false, '5', 'COMI');
    const sentReq = workerMsgs[workerMsgs.length - 1];
    engine.clearForLoading('ETEL');
    mockWorker.onmessage({ data: { id: sentReq.id, type: 'CALC_VIP_SERIES', result: { cvd: [{ time: 1, value: 999 }] } } });
    assert.notStrictEqual(engine._workerPendingKey, `${'COMI'}_`, 'Cleared pending key must ignore stale COMI worker reply');

    // Drawing handles & reversed ray & visibility key normalization
    const visDraw = {
      tool: 'ray',
      p1: { x: 200, y: 150, time: candles[30].time, price: 30 },
      p2: { x: 100, y: 150, time: candles[20].time, price: 30 },
      visibility: { '5m': false }
    };
    engine.activeInterval = '5';
    assert.strictEqual(engine._isDrawingVisible(visDraw), false, 'Visibility key "5m" must hide on activeInterval "5"');
    visDraw.visibility = { '5m': true };
    assert.strictEqual(engine._isDrawingVisible(visDraw), true);
    assert.strictEqual(engine.hitTestHandles(40, 150, visDraw), 'body', 'Left-pointing ray must hit-test along left extension');

    const circleDraw = {
      tool: 'circle',
      p1: { x: 50, y: 100 },
      p2: { x: 150, y: 200 }
    };
    engine.getDrawingCoordinates = (d) => ({ x1: d.p1.x, y1: d.p1.y, x2: d.p2.x, y2: d.p2.y });
    assert.strictEqual(engine.hitTestHandles(100, 100, circleDraw), 'ct', 'Circle top handle must be grabbable');
    assert.strictEqual(engine.hitTestHandles(150, 150, circleDraw), 'cr', 'Circle right handle must be grabbable');

    const chanDraw = {
      tool: 'channel',
      channelOffset: 40,
      p1: { x: 50, y: 100 },
      p2: { x: 150, y: 120 }
    };
    assert.strictEqual(engine.hitTestHandles(100, 150, chanDraw), 'ch_off', 'Channel width offset handle must be grabbable');

    // Mobile Ichimoku framing keeps real candles visible inside 427px viewport
    const r = getLastLogicalRange();
    assert.ok(r.to >= candles.length - 1, 'Mobile Ichimoku logical range must frame latest real candles');
    assert.ok(r.to <= candles.length + 15, 'Mobile Ichimoku logical range must not push real candles off-screen for +26 future bars');

    // Execute quant-worker.js in Worker sandbox to verify RVOL exclusion + RS prior close
    const workerSrc = fs.readFileSync(path.join(ROOT, 'public', 'quant-worker.js'), 'utf8');
    const wPosted = [];
    const wSandbox = {
      console, Math, Date, Number, String, Array, Object, Map, Set, Intl,
      self: { postMessage: (m) => wPosted.push(m), onmessage: null }
    };
    vm.createContext(wSandbox);
    vm.runInContext(workerSrc, wSandbox);
    const twoDayCandles = [];
    const day1Start = Math.floor(Date.UTC(2026, 11, 2, 10, 0, 0) / 1000);
    const day2Start = Math.floor(Date.UTC(2026, 11, 3, 10, 0, 0) / 1000);
    for (let i = 0; i < 20; i++) {
      twoDayCandles.push({ time: day1Start + i * 300, open: 10, high: 10.1, low: 9.9, close: 10, volume: 1000 });
    }
    // Gap up at open of day 2 (prev close 10 -> open 10.5, close 10.5) with 2.05x spike
    twoDayCandles.push({ time: day2Start, open: 10.5, high: 10.6, low: 10.4, close: 10.5, volume: 2050 });
    wSandbox.self.onmessage({ data: { id: 42, type: 'CALC_VIP_SERIES', payload: { candles: twoDayCandles, egx30ReturnPct: 1.0, colors: { rvolSpikeColor: '#123456' } } } });
    const wOut = wPosted[0].result;
    assert.strictEqual(wOut.rvol[wOut.rvol.length - 1].value, 2.05, 'RVOL must exclude current bar from rolling baseline');
    assert.strictEqual(wOut.rvol[wOut.rvol.length - 1].color, '#123456', 'Worker must honor custom user colors');
    assert.strictEqual(wOut.rs[wOut.rs.length - 1].value, 4, 'RS vs EGX30 must reflect 5% gap-up from prior close minus 1% EGX30');
    console.log('PASS [3]: Chart Engine & Quant Worker dynamic regression checks');
  }

  // 4. Frontend app.js Top-Level Scope & Stock Selection Runtime Test
  {
    const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
    const storageMap = new Map();
    const sessMap = new Map();
    const domNodes = new Map();
    const mkDomNode = (id) => ({
      id,
      innerText: '',
      innerHTML: '',
      value: '',
      className: '',
      style: {},
      classList: {
        _s: new Set(),
        add(c) { this._s.add(c); },
        remove(c) { this._s.delete(c); },
        toggle(c, f) { if (f) this._s.add(c); else this._s.delete(c); },
        contains(c) { return this._s.has(c); }
      },
      setAttribute() {},
      scrollIntoView() {},
      addEventListener() {},
      querySelectorAll() { return []; },
      querySelector() { return null; }
    });
    ['spoofMeterCard', 'spoofFillVal', 'spoofPullVal', 'spoofFillBar', 'spoofPullBar', 'spoofTrapAlert', 'aiSignalText', 'aiGradeBadge', 'tradesGridBody', 'tradesBadgeCount', 'depthGridBody', 'totalBidsCount', 'totalAsksCount', 'depthSpreadLabel', 'powerBidBar', 'powerAskBar', 'proPaceBadge'].forEach(id => domNodes.set(id, mkDomNode(id)));

    const fetchUrls = [];
    const appSandbox = {
      console, Math, Date, Number, String, Boolean, Array, Object, Map, Set, JSON, Intl, URL, AbortController,
      setTimeout: () => 0,
      clearTimeout: () => {},
      setInterval: () => 0,
      clearInterval: () => {},
      localStorage: {
        getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
        setItem: (k, v) => storageMap.set(k, String(v)),
        removeItem: (k) => storageMap.delete(k)
      },
      sessionStorage: {
        getItem: (k) => (sessMap.has(k) ? sessMap.get(k) : null),
        setItem: (k, v) => sessMap.set(k, String(v)),
        removeItem: (k) => sessMap.delete(k)
      },
      fetch: async (url) => {
        fetchUrls.push(String(url));
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ success: true, candles: [], trades: [] }) };
      },
      document: {
        hidden: false,
        getElementById: (id) => domNodes.get(id) || null,
        querySelectorAll: () => [],
        querySelector: () => null,
        addEventListener() {},
        createElement: (t) => mkDomNode(t)
      },
      window: { innerWidth: 1280, addEventListener() {}, IntersectionObserver: null },
      CustomChartEngine: {
        currentSymbol: 'COMI',
        isReadyForTicks: false,
        clearForLoading() {},
        updateWatermark() {},
        renderOhlc() {},
        setData() {}
      }
    };
    appSandbox.globalThis = appSandbox;
    vm.createContext(appSandbox);
    vm.runInContext(appSrc + '\nthis.__testExports = { hideSpoofMeterCard, clearIndexDepthAndTrades, selectStockForChart, setAllStocks: (arr) => { allStocks = arr; } };', appSandbox);
    assert.strictEqual(typeof appSandbox.__testExports.hideSpoofMeterCard, 'function', 'hideSpoofMeterCard must be a top-level function');
    appSandbox.__testExports.setAllStocks([{ symbol: 'ETEL', cleanSymbol: 'ETEL', price: 38.5, change: 1.5, open: 38, high: 39, low: 37.9, volume: 100000 }]);
    appSandbox.__testExports.hideSpoofMeterCard();
    appSandbox.__testExports.clearIndexDepthAndTrades();
    appSandbox.__testExports.selectStockForChart('egx:etel');
    assert.strictEqual(storageMap.get('egx_last_symbol'), 'ETEL', 'selectStockForChart must normalize and store selected stock symbol');
    assert.ok(fetchUrls.some(u => u.includes('/api/candles') && u.includes('ETEL')), 'selectStockForChart must trigger candles fetch for selected stock');
    console.log('PASS [4]: Frontend app.js top-level hideSpoofMeterCard & selectStockForChart verified');
  }

  // 5. Batch 4 Contracts: RSI flat=50, side:'BUY' TWAP/Sweeps, Younit failover source attribution
  {
    const { calcRSIValue, analyzeTapeMicrostructure } = require('../engine/quant');
    const { YounitEngine } = require('../engine/younit');

    const flatRsi = calcRSIValue(Array(20).fill(15.5), 14);
    assert.strictEqual(flatRsi, 50, 'calcRSIValue must return 50 on completely flat closes');

    const now = Date.now();
    const sideOnlyTrades = [
      { time: now - 3000, price: 10.0, qty: 6000, side: 'BUY' },
      { time: now - 2500, price: 10.1, qty: 6000, side: 'BUY' },
      { time: now - 2000, price: 10.2, qty: 6000, side: 'BUY' },
      { time: now - 1500, price: 10.3, qty: 6000, side: 'BUY' }
    ];
    const tape = analyzeTapeMicrostructure(sideOnlyTrades);
    assert.ok(tape.splitClusters.some(s => s.side === 'BUY'), 'analyzeTapeMicrostructure must read t.side in TWAP split detection');
    assert.ok(tape.sweeps.some(s => s.side === 'BUY'), 'analyzeTapeMicrostructure must read t.side in multi-level sweeps');

    YounitEngine.lsConnected = true;
    YounitEngine.accessToken = 'x.y.z';
    YounitEngine.expiresAtMs = Date.now() + 3600000;
    YounitEngine.tradesBySymbol.clear();
    const halanOnlyRes = await YounitEngine.getTradesWithFailover('ABUK', 'EGS38191C010', async () => ([
      { orderNumber: 'H1', time: now, price: 50, qty: 200, source: 'HALAN_V39' }
    ]));
    assert.strictEqual(halanOnlyRes.source, 'HALAN_V39', 'Failover buffer without YOUNIT_LIVE ticks must report HALAN_V39 source');
    console.log('PASS [5]: Batch 4 RSI flat=50, tape side attribution & Younit source accuracy');
  }

  console.log('\n🎉 ALL DYNAMIC AUDIT REGRESSION TESTS PASSED!');
}

run()
  .finally(cleanup)
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ DYNAMIC TEST FAILED:', err);
    process.exit(1);
  });
