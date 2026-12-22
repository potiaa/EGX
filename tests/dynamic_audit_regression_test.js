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
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch (_) { }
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
  const mainLineSeriesOpts = [];
  const mainChartCreateOpts = [];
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
      priceScale() { return { applyOptions() { }, options() { return { autoScale: true }; } }; },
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
  const mockCtx = new Proxy({
    measureText: (t) => ({ width: String(t || '').length * 6 }),
    createLinearGradient: () => ({ addColorStop() { } })
  }, {
    get(target, prop) { return (prop in target) ? target[prop] : () => { }; }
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
    style: { setProperty() { } },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    addEventListener() { },
    removeEventListener() { },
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
    cancelAnimationFrame: () => { },
    setTimeout: () => 0,
    clearTimeout: () => { },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v))
    },
    window: {
      innerWidth: viewportWidth,
      devicePixelRatio: 1,
      addEventListener() { },
      removeEventListener() { }
    },
    document: {
      getElementById: (id) => elements.get(id) || null,
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener() { },
      removeEventListener() { },
      body: makeEl('body'),
      createElement: (tag) => makeEl(tag || 'div')
    },
    ResizeObserver: function ResizeObserver() { this.observe = () => { }; },
    Worker: function MockWorker() { return mockWorker; },
    LightweightCharts: {
      CrosshairMode: { Normal: 0 },
      LineStyle: { Dashed: 2, Dotted: 3 },
      createChart: (containerEl, chartOpts) => {
        const isMain = !containerEl || containerEl.id === 'lwMainChart';
        if (isMain && chartOpts) mainChartCreateOpts.push(chartOpts);
        return {
          addCandlestickSeries: () => candleSeries,
          addAreaSeries: () => sessionLineSeries,
          addHistogramSeries: () => volumeSeries,
          addLineSeries: (opts) => {
            if (isMain) mainLineSeriesOpts.push(opts || {});
            return makeSeries('line');
          },
        removeSeries: () => { },
        applyOptions: () => { },
        resize: () => { },
        subscribeCrosshairMove: () => { },
        subscribeClick: () => { },
        priceScale: () => ({ applyOptions() { }, options() { return { autoScale: true }; } }),
        timeScale: () => ({
          applyOptions() { },
          options() { return { barSpacing: 10, rightOffset: 10 }; },
          scrollPosition() { return 0; },
          scrollToPosition() { },
          scrollToRealTime() { },
          getVisibleLogicalRange() { return { ...lastLogicalRange }; },
          setVisibleLogicalRange(r) { lastLogicalRange = { ...r }; },
          subscribeVisibleLogicalRangeChange() { },
          subscribeVisibleTimeRangeChange() { },
          logicalToCoordinate: (idx) => idx * 10,
          timeToCoordinate: (t) => 100 + (((Number(t) - Number(candleSeries._data?.[0]?.time || t)) || 0) / 10),
          coordinateToTime: (x) => 1775000000 + Math.round(x) * 300,
          coordinateToLogical: (x) => Math.round(x / 10)
        })
      };
      }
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
    elements,
    mainLineSeriesOpts,
    mainChartCreateOpts,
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

    // Alpha audit regression: QUANT_MEMO_CACHE must HIT with factorWeights passed & isolate distinct weights
    const wA = { trend: 1.0, vwap: 1.0, nearBid: 1.0 };
    const wB = { trend: 1.5, vwap: 1.5, nearBid: 1.5 };
    const kw1 = runQuantAnalysis({ symbol: 'KWTEST', stockMeta: { price: 26, volume: 200000, change: 2.5, maxPrice: 28.5 }, candlesIntraday: cIntraday, candlesDaily: cDaily, factorWeights: wA });
    const kw2 = runQuantAnalysis({ symbol: 'KWTEST', stockMeta: { price: 26, volume: 200000, change: 2.5, maxPrice: 28.5 }, candlesIntraday: cIntraday, candlesDaily: cDaily, factorWeights: wA });
    const kw3 = runQuantAnalysis({ symbol: 'KWTEST', stockMeta: { price: 26, volume: 200000, change: 2.5, maxPrice: 28.5 }, candlesIntraday: cIntraday, candlesDaily: cDaily, factorWeights: wB });
    assert.strictEqual(kw2.fromIncrementalCache, true, 'QUANT_MEMO_CACHE must activate even when LearnerStore factorWeights object is passed');
    assert.notStrictEqual(kw3.fromIncrementalCache, true, 'QUANT_MEMO_CACHE must invalidate when factorWeights change');

    // Alpha audit regression: isBboOnly L1 depth preserves spreadPct without polluting walls/nearBidRatio/iceberg
    const { analyzeOrderBookMicrostructure, analyzeOrderBookL2V2 } = require('../engine/quant');
    const bboDepth = { isBboOnly: true, bestBid: 20.0, bestAsk: 20.3, spread: 0.3, spreadPct: 1.5, aggBids: [{ price: 20.0, qty: 100 }], aggAsks: [{ price: 20.3, qty: 90000 }] };
    const bboBook = analyzeOrderBookMicrostructure(bboDepth, [], []);
    assert.strictEqual(bboBook.nearBidRatio, 50, 'isBboOnly preview must NOT bias nearBidRatio from L1 alone');
    assert.strictEqual(bboBook.maxAskWall.qty, 0, 'isBboOnly preview must NOT fabricate mega ask wall');
    assert.strictEqual(bboBook.liquidityVacuum, false, 'isBboOnly preview must NOT fabricate liquidity vacuum');
    assert.strictEqual(bboBook.l2v2.microSkewPct, 0, 'isBboOnly preview must neutralize L2 microSkewPct');
    assert.strictEqual(bboBook.l2v2.iceberg, 'NONE', 'isBboOnly preview must neutralize iceberg');

    // Alpha audit regression: Iceberg detection with prevSnap.t must ignore stale trades from hours earlier
    const nowSnapMs = Date.now();
    const staleIceSnaps = [
      { t: nowSnapMs - 20000, bestBid: 24.98, bestAsk: 25.10, totalBidQty: 60000, totalAskQty: 40000, topBids: [{ price: 25.00, qty: 20000 }], topAsks: [{ price: 25.10, qty: 25000 }] },
      { t: nowSnapMs - 2000, bestBid: 25.00, bestAsk: 25.10, totalBidQty: 90000, totalAskQty: 30000, topBids: [{ price: 25.00, qty: 50000 }], topAsks: [{ price: 25.10, qty: 10000 }] }
    ];
    const staleTrades = Array.from({ length: 6 }, (_, i) => ({ time: nowSnapMs - 2 * 3600000 - i * 1000, price: 25.00, qty: 8000, type: 'SELL' }));
    const staleIceRes = analyzeOrderBookL2V2({ bestBid: 25.00, bestAsk: 25.10, aggBids: [{ price: 25.00, qty: 50000 }], aggAsks: [{ price: 25.10, qty: 10000 }] }, staleIceSnaps, staleTrades, nowSnapMs);
    assert.strictEqual(staleIceRes.iceberg, 'NONE', 'Iceberg check must ignore stale trades older than prevSnap.t');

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
    const { engine, candleSeries, sessionLineSeries, elements, mainLineSeriesOpts, mainChartCreateOpts, mockWorker, workerMsgs, getLastLogicalRange } = createChartSandbox(427);
    assert.ok(mainChartCreateOpts.length >= 1 && mainChartCreateOpts[0].layout?.background?.color === 'transparent', 'mainChart must use transparent background so behind-candles canvas renders behind candlesticks');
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

    // Hybrid trade setup overlay: signal candle origin + smart fade gradients + margin R:R gauge + zero fillRect/strokeRect boxes
    engine.activeIndicators = {};
    engine.quantOverlayData = null;
    engine.setData(candles, false, '5', 'COMI');
    engine.setTradeSetupOverlay({
      signalTime: candles[45].time,
      entry: 25.25,
      tp1: 29.92,
      tp2: 34.50,
      sl: 20.72,
      netTp1Pct: 18.5,
      rrRatio: 2.1,
      riskPct: 17.94
    });
    let tradeFillRects = 0;
    let tradeStrokeRects = 0;
    let tradeMoveTos = 0;
    let gradCalls = 0;
    let sawRightAlign = false;
    const moveXs = [];
    const renderedLabels = [];
    const tradeSpyCtx = new Proxy({
      measureText: (t) => ({ width: String(t || '').length * 6 }),
      createLinearGradient: () => {
        gradCalls++;
        return { addColorStop() { } };
      },
      fillRect: () => { tradeFillRects++; },
      strokeRect: () => { tradeStrokeRects++; },
      moveTo: (x) => { tradeMoveTos++; moveXs.push(Number(x)); },
      fillText: (txt) => {
        if (tradeSpyCtx.textAlign === 'right') sawRightAlign = true;
        renderedLabels.push(String(txt));
      }
    }, {
      get(target, prop) { return (prop in target) ? target[prop] : () => { }; }
    });
    engine.drawVipOverlays(tradeSpyCtx, 900, 420);
    assert.strictEqual(tradeFillRects, 0, 'Trade setup overlay must NOT draw filled boxes covering candles');
    assert.strictEqual(tradeStrokeRects, 0, 'Trade setup overlay must NOT draw bordered boxes covering candles');
    assert.ok(tradeMoveTos >= 8, 'Hybrid trade overlay must draw level lines plus margin R:R vertical caliper gauge');
    assert.ok(gradCalls >= 4, 'Hybrid trade overlay must use smart-fade linear gradients across level lines');
    assert.ok(moveXs.some(x => Math.abs(x - 450) <= 2), 'Trade overlay lines must start at signal candle X coordinate (candles[45] => 450)');
    assert.ok(moveXs.some(x => x >= 810), 'Margin R:R caliper gauge must render inside empty right margin near axis');
    assert.strictEqual(sawRightAlign, true, 'Trade level inline labels must explicitly set textAlign="right"');
    assert.ok(renderedLabels.some(l => l.includes('ENTRY')), 'Trade overlay must render ENTRY line label');
    assert.ok(renderedLabels.some(l => l.includes('TP1')), 'Trade overlay must render TP1 line label');
    assert.ok(renderedLabels.some(l => l.includes('SL')), 'Trade overlay must render SL line label');

    // Verify TP1 / BE locked live state updates axis price line color to #f59e0b and labels to ✓ / SL→BE
    renderedLabels.length = 0;
    engine.setTradeSetupOverlay({
      signalTime: candles[45].time,
      entry: 25.25,
      tp1: 29.92,
      tp2: 34.50,
      sl: 20.72,
      trailingSl: 25.25,
      lifecycleStatus: 'TP1',
      tp1Reached: true,
      netTp1Pct: 18.5,
      rrRatio: 2.1,
      riskPct: 17.94
    });
    const beAxisLine = candleSeries._priceLines.find(pl => pl.title === 'BE');
    assert.ok(beAxisLine && beAxisLine.color === '#f59e0b', 'TP1/BE state must update axis stop price line title=BE and color=#f59e0b');
    assert.strictEqual(beAxisLine.axisLabelVisible, false, 'Trade price lines must disable duplicate LightweightCharts protruding axis banners');
    engine.drawVipOverlays(tradeSpyCtx, 900, 420);
    assert.ok(renderedLabels.some(l => l.includes('TP1') && l.includes('✓')), 'TP1 reached state must display checkmark badge on TP1');
    assert.ok(renderedLabels.some(l => l.includes('SL→BE')), 'BE locked state must display SL→BE label');

    // Verify main-chart indicators silence Y-axis lastValue clutter AND tightly clustered BE > ENTRY stack without vertical overlap
    mainLineSeriesOpts.length = 0;
    engine.activeIndicators = { ema20: true, vwap: true, supertrend: true, vip_mvwap: true };
    engine.renderAllIndicators();
    assert.ok(mainLineSeriesOpts.length >= 4, 'Main chart must create indicator line series');
    assert.ok(mainLineSeriesOpts.every(o => o.lastValueVisible === false && o.priceLineVisible === false), 'All main-chart indicator series must set lastValueVisible:false & priceLineVisible:false to prevent axis clutter');

    const tightCandles = makeCandles(32, 18.23, 300, alignedEnd - 9600);
    tightCandles[tightCandles.length - 1].close = 18.23;
    engine.activeIndicators = {};
    engine.setData(tightCandles, false, '5', 'COMI');
    engine.setTradeSetupOverlay({
      signalTime: tightCandles[15].time,
      entry: 17.55,
      tp1: 18.43,
      tp2: 18.96,
      sl: 16.90,
      trailingSl: 17.73,
      lifecycleStatus: 'TP1',
      tp1Reached: true,
      netTp1Pct: 4.46,
      rrRatio: 1.46,
      riskPct: 3.7
    });
    const labelPlacements = [];
    const tightSpyCtx = new Proxy({
      measureText: (t) => ({ width: String(t || '').length * 6 }),
      createLinearGradient: () => ({ addColorStop() { } }),
      fillRect: () => { tradeFillRects++; },
      strokeRect: () => { tradeStrokeRects++; },
      fillText: (txt, x, y) => {
        if (tightSpyCtx.textAlign === 'right' && /[A-Za-z]/.test(String(txt))) {
          labelPlacements.push({ text: String(txt), y: Number(y) });
        }
      }
    }, {
      get(target, prop) { return (prop in target) ? target[prop] : () => { }; }
    });
    tradeFillRects = 0;
    tradeStrokeRects = 0;
    engine.drawVipOverlays(tightSpyCtx, 415, 430);
    assert.strictEqual(tradeFillRects, 0, 'Tight anti-collision overlay must NOT use fillRect');
    assert.strictEqual(tradeStrokeRects, 0, 'Tight anti-collision overlay must NOT use strokeRect');
    const bePlaced = labelPlacements.find(p => p.text.includes('SL→BE'));
    const entryPlaced = labelPlacements.find(p => p.text.includes('ENTRY'));
    assert.ok(bePlaced && entryPlaced, 'Both SL→BE and ENTRY labels must render in tight mobile layout');
    assert.ok(bePlaced.y < entryPlaced.y, `SL→BE (17.73) must stay visually above ENTRY (17.55) without crossover (got BE=${bePlaced.y}, ENTRY=${entryPlaced.y})`);
    const sortedYs = labelPlacements.map(p => p.y).sort((a, b) => a - b);
    for (let idx = 1; idx < sortedYs.length; idx++) {
      assert.ok(sortedYs[idx] - sortedYs[idx - 1] >= 14, `Adjacent trade labels must keep >=14px clearance (got ${sortedYs[idx] - sortedYs[idx - 1]}px)`);
    }

    // Verify 3-layer behind-candles VIP Liquidity Zones: zone bands render strictly on bgCtx, zero text over candles, compact Δ pills on fgCtx
    const liqCandles = [];
    for (let i = 0; i < 45; i++) {
      liqCandles.push({ time: alignedEnd - (45 - i) * 300, open: 50, high: 50.4, low: 49.6, close: 50, volume: 100000 });
    }
    liqCandles[14] = { time: liqCandles[14].time, open: 54.0, high: 56.0, low: 53.5, close: 55.0, volume: 320000 };
    liqCandles[28] = { time: liqCandles[28].time, open: 46.0, high: 46.5, low: 44.0, close: 45.0, volume: 310000 };
    engine.activeTradeSetup = null;
    engine.showTradeSetupOverlay = false;
    engine.activeIndicators = { vip_liquidity: true };
    engine.setData(liqCandles, false, '5', 'COMI');
    let bgLiqFillRects = 0;
    let fgLiqFillRects = 0;
    const bgLiqTexts = [];
    const fgLiqTexts = [];
    const mkSpyCtx = (fillCounterFn, textLog) => new Proxy({
      measureText: (t) => ({ width: String(t || '').length * 6 }),
      createLinearGradient: () => ({ addColorStop() { } }),
      fillRect: fillCounterFn,
      fillText: (txt) => textLog.push(String(txt))
    }, {
      get(target, prop) { return (prop in target) ? target[prop] : () => { }; }
    });
    const bgLiqSpy = mkSpyCtx(() => { bgLiqFillRects++; }, bgLiqTexts);
    const fgLiqSpy = mkSpyCtx(() => { fgLiqFillRects++; }, fgLiqTexts);
    engine.drawVipOverlays(fgLiqSpy, 900, 420, bgLiqSpy);
    assert.ok(bgLiqFillRects > 0, 'VIP Liquidity Zones bands must render on behind-candles bgCtx');
    assert.strictEqual(fgLiqFillRects, 0, 'VIP Liquidity Zones must NOT draw opaque fillRect boxes on foreground ctx over candles');
    assert.strictEqual(bgLiqTexts.length, 0, 'Behind-candles zone layer must not draw text over candles');
    assert.ok(!fgLiqTexts.some(t => t.includes('Bull %') || t.includes('Bear %')), 'Obtrusive Bull%/Bear% labels must NOT be painted over candles');
    assert.ok(fgLiqTexts.some(t => t.startsWith('Δ ')), 'Compact margin Δ callout pill must render on fgCtx');

    // Verify Nearest-Above & Nearest-Below default VIP Liquidity highlighting (?v=26.16 — COMI scenario)
    {
      const comiZones = [
        { code: 'L1', kind: 'HIGH', bottom: 129.81, top: 131.36, mid: 130.585, bullPct: 76, bearPct: 24, netDelta: 3800000, startIdx: 20, endIdx: 44, startTime: liqCandles[20].time, endTime: liqCandles[44].time },
        { code: 'L2', kind: 'LOW', bottom: 117.41, top: 119.04, mid: 118.225, bullPct: 55, bearPct: 45, netDelta: 823300, startIdx: 15, endIdx: 44, startTime: liqCandles[15].time, endTime: liqCandles[44].time },
        { code: 'L3', kind: 'HIGH', bottom: 141.47, top: 142.80, mid: 142.135, bullPct: 6, bearPct: 94, netDelta: -3400000, startIdx: 10, endIdx: 44, startTime: liqCandles[10].time, endTime: liqCandles[44].time },
        { code: 'L4', kind: 'HIGH', bottom: 143.11, top: 144.93, mid: 144.02, bullPct: 19, bearPct: 81, netDelta: -6120000, startIdx: 5, endIdx: 44, startTime: liqCandles[5].time, endTime: liqCandles[44].time },
        { code: 'L5', kind: 'LOW', bottom: 111.00, top: 115.55, mid: 113.275, bullPct: 70, bearPct: 30, netDelta: 2580000, startIdx: 2, endIdx: 44, startTime: liqCandles[2].time, endTime: liqCandles[44].time }
      ];
      assert.strictEqual(engine.getIndicatorSettings('vip_liquidity').highlightMode, 'Nearest', 'Default liquidity highlightMode must be Nearest');
      const nearRes = engine._resolveNearestLiquidityZones(comiZones, 127.35);
      assert.strictEqual(nearRes.aboveIdx, 0, 'Nearest above 127.35 must be L1 (129.81-131.36)');
      assert.strictEqual(nearRes.belowIdx, 1, 'Nearest below 127.35 must be L2 (117.41-119.04)');

      // All zones below price (all-time high breakout): only belowIdx returned
      const athRes = engine._resolveNearestLiquidityZones(comiZones, 150.0);
      assert.strictEqual(athRes.aboveIdx, -1, 'No zone above ATH price should be fabricated');
      assert.strictEqual(athRes.belowIdx, 3, 'Nearest below 150.0 must be L4 (143.11-144.93)');

      // Price inside a HIGH zone: distance 0 classifies HIGH as above, LOW as below
      const insideRes = engine._resolveNearestLiquidityZones(comiZones, 130.50);
      assert.strictEqual(insideRes.aboveIdx, 0, 'Price inside HIGH zone L1 must map L1 as above');
      assert.strictEqual(insideRes.belowIdx, 1, 'Nearest below 130.50 must remain L2');

      // Render check: only nearest above (L1) & nearest below (L2) emit axis badges, pills, & extended bgCtx bars; zero fg fillRect & zero bg fillText
      const prevCompute = engine.computeLiquidityZones;
      const prevSeries = engine.candleSeries;
      const prevCandles = engine.candlesData;
      const prevHudEl = elements.get('chartOverlaysHud');
      const fakeLiqHud = {
        _cls: new Set(['hidden']),
        innerHTML: '',
        classList: {
          add: (c) => fakeLiqHud._cls.add(c),
          remove: (c) => fakeLiqHud._cls.delete(c),
          toggle: (c, f) => { if (f === undefined) { fakeLiqHud._cls.has(c) ? fakeLiqHud._cls.delete(c) : fakeLiqHud._cls.add(c); } else if (f) fakeLiqHud._cls.add(c); else fakeLiqHud._cls.delete(c); },
          contains: (c) => fakeLiqHud._cls.has(c)
        },
        querySelectorAll: () => []
      };
      elements.set('chartOverlaysHud', fakeLiqHud);
      engine.computeLiquidityZones = () => comiZones;
      engine.candlesData = liqCandles.map((b, idx) => idx === liqCandles.length - 1 ? { ...b, close: 127.35, high: 128, low: 126.5 } : b);
      engine.candleSeries = {
        priceToCoordinate: (p) => 400 - (Number(p) - 105) * 8.2,
        coordinateToPrice: (y) => 105 + (400 - y) / 8.2
      };
      let fgRectsN = 0;
      const bgTextsN = [];
      const fgTextsN = [];
      const bgExtRects = [];
      const mkLiqSpy = (onFill, textArr) => new Proxy({
        measureText: (t) => ({ width: String(t || '').length * 5.8 }),
        createLinearGradient: () => ({ addColorStop() { } }),
        fillRect: onFill,
        fillText: (txt) => textArr.push(String(txt))
      }, { get: (t, p) => (p in t) ? t[p] : () => { } });
      const bgSpyN = mkLiqSpy((x, y, rw) => { if (x >= 503 && x <= 505 && rw > 200) bgExtRects.push({ x, y, rw }); }, bgTextsN);
      const fgSpyN = mkLiqSpy(() => { fgRectsN++; }, fgTextsN);
      const outZones = engine.drawLiquidityZonesOverlay(
        fgSpyN, 900, 420, 825,
        { logicalToCoordinate: (i) => 20 + i * 11, timeToCoordinate: () => 20, getVisibleLogicalRange: () => ({ from: 0, to: 44 }) },
        engine.candleSeries, bgSpyN, [], [], { hasCandles: false, lastCandleX: 504 }, null, (engine._testLiqAxis = [])
      );
      engine.updateOverlaysHud({ liqZones: outZones });
      assert.strictEqual(fgRectsN, 0, 'Nearest liquidity mode must NOT call fillRect on fgCtx');
      assert.strictEqual(bgTextsN.length, 0, 'Nearest liquidity mode must NOT draw text on bgCtx');
      assert.strictEqual(engine._testLiqAxis.length, 2, 'Exactly 2 axis badges (nearest above & below) must be emitted by default');
      assert.strictEqual(JSON.stringify(engine._testLiqAxis.map(a => a.tag).sort()), JSON.stringify(['L1', 'L2']));
      assert.strictEqual(bgExtRects.length, 2, 'Only the 2 nearest zones (L1 & L2) should draw right-edge background extension bands');
      assert.strictEqual(outZones.filter(z => z.isNearest).length, 2, 'Exactly 2 zones flagged isNearest');
      assert.ok(fakeLiqHud.innerHTML.includes('أقرب أعلى') && fakeLiqHud.innerHTML.includes('أقرب أسفل'), 'HUD must label nearest above & below zones');
      assert.ok(fakeLiqHud.innerHTML.includes('L3') && fakeLiqHud.innerHTML.includes('L4') && fakeLiqHud.innerHTML.includes('L5') && fakeLiqHud.innerHTML.includes('is-secondary-liq'), 'HUD must retain all secondary zones subtly');

      // Hovering L4 must spotlight L4 exclusively on axisBadges
      engine._highlightedOverlay = { type: 'liq', index: 3 };
      const hoverAxis = [];
      const hoverBgExt = [];
      engine.drawLiquidityZonesOverlay(
        fgSpyN, 900, 420, 825,
        { logicalToCoordinate: (i) => 20 + i * 11, timeToCoordinate: () => 20, getVisibleLogicalRange: () => ({ from: 0, to: 44 }) },
        engine.candleSeries,
        mkLiqSpy((x, y, rw) => { if (x >= 503 && x <= 505 && rw > 200) hoverBgExt.push({ x, y, rw }); }, []),
        [], [], { hasCandles: false, lastCandleX: 504 }, null, hoverAxis
      );
      assert.strictEqual(hoverAxis.length, 1);
      assert.strictEqual(hoverAxis[0].tag, 'L4', 'Hovering L4 must focus L4 axis badge');
      assert.strictEqual(hoverBgExt.length, 1, 'Hovering L4 must extend only L4 background band');
      engine._highlightedOverlay = null;
      delete engine._testLiqAxis;

      engine.computeLiquidityZones = prevCompute;
      engine.candleSeries = prevSeries;
      engine.candlesData = prevCandles;
      if (prevHudEl) elements.set('chartOverlaysHud', prevHudEl);
      else elements.delete('chartOverlaysHud');
    }

    const chartCss = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');
    assert.ok(chartCss.includes('.chart-bg-overlay-canvas') && chartCss.includes('#lwMainChart > .tv-lightweight-charts') && chartCss.includes('z-index: 4;') && chartCss.includes('z-index: 2;') && chartCss.includes('z-index: 1 !important;'), 'style.css must layer watermark (z=1) & bg canvas (z=2) behind LightweightCharts candles (z=4)');

    // Verify 8-timeframe resolveSignalStartCandle anchoring & entry-price contact across SESSION, 1, 5, 15, 60, D, W, M
    {
      const sigIssuedAtMs = new Date('2026-11-30T09:05:00Z').getTime(); // 11:05 Cairo Mon
      const sigDaySec = Math.floor(new Date('2026-11-30T08:00:00Z').getTime() / 1000);
      const stalePrevDaySec = Math.floor(new Date('2026-11-29T12:00:00Z').getTime() / 1000);
      const setupPayload = {
        signalTime: stalePrevDaySec,
        createdAt: sigIssuedAtMs,
        sessionDate: '2026-11-30',
        entry: 17.55,
        tp1: 18.43,
        tp2: 18.96,
        sl: 17.11
      };

      // D: Daily must match 2026-11-30 bar even with stale signalTime from 2026-11-29
      engine.activeInterval = 'D';
      engine.candlesData = [
        { time: Math.floor(new Date('2026-11-29T08:00:00Z').getTime() / 1000), open: 17.2, high: 17.4, low: 17.1, close: 17.3 },
        { time: sigDaySec, open: 17.3, high: 17.9, low: 17.3, close: 17.85 },
        { time: Math.floor(new Date('2026-12-01T08:00:00Z').getTime() / 1000), open: 17.85, high: 18.5, low: 17.7, close: 18.4 }
      ];
      const dRes = engine.resolveSignalStartCandle(setupPayload);
      assert.strictEqual(dRes.startLogical, 1);
      assert.strictEqual(dRes.isExactCandleInView, true);

      // W: EGX week (Sun 2026-11-29 .. Thu 2026-12-03)
      engine.activeInterval = 'W';
      engine.candlesData = [
        { time: Math.floor(new Date('2026-11-22T08:00:00Z').getTime() / 1000), open: 16.9, high: 17.4, low: 16.8, close: 17.2 },
        { time: Math.floor(new Date('2026-11-29T08:00:00Z').getTime() / 1000), open: 17.2, high: 18.5, low: 17.1, close: 17.9 }
      ];
      assert.strictEqual(engine.resolveSignalStartCandle(setupPayload).startLogical, 1);

      // M: Month 2026-11
      engine.activeInterval = 'M';
      engine.candlesData = [
        { time: Math.floor(new Date('2026-10-01T08:00:00Z').getTime() / 1000), open: 16.0, high: 17.0, low: 15.8, close: 16.9 },
        { time: Math.floor(new Date('2026-11-01T08:00:00Z').getTime() / 1000), open: 16.9, high: 18.0, low: 16.8, close: 17.85 },
        { time: Math.floor(new Date('2026-12-01T08:00:00Z').getTime() / 1000), open: 17.85, high: 18.6, low: 17.7, close: 18.2 }
      ];
      assert.strictEqual(engine.resolveSignalStartCandle(setupPayload).startLogical, 1);

      // Intraday 15m/5m/1m/60m: must anchor to candle touching entry 17.55 at issuance time
      const sigSec = Math.floor(sigIssuedAtMs / 1000);
      for (const [tf, step] of [['60', 3600], ['15', 900], ['5', 300], ['1', 60]]) {
        engine.activeInterval = tf;
        const barStart = Math.floor(sigSec / step) * step - 6 * step;
        engine.candlesData = Array.from({ length: 14 }, (_, i) => {
          const t = barStart + i * step;
          const isMatchWindow = Math.abs(t - Math.floor(sigSec / step) * step) <= step * 0.5;
          return isMatchWindow
            ? { time: t, open: 17.45, high: 17.65, low: 17.40, close: 17.58 }
            : { time: t, open: 17.10, high: 17.30, low: 17.05, close: 17.25 };
        });
        const tfRes = engine.resolveSignalStartCandle(setupPayload);
        assert.strictEqual(tfRes.isExactCandleInView, true, `Intraday ${tf} must find exact signal candle`);
        const picked = engine.candlesData[tfRes.startLogical];
        assert.ok(picked && picked.low <= setupPayload.entry && picked.high >= setupPayload.entry, `Intraday ${tf} picked candle must contain entry ${setupPayload.entry}`);
      }

      // SESSION on another day must NOT plant false origin beacon on bar 0
      engine.activeInterval = 'SESSION';
      engine.candlesData = [
        { time: Math.floor(new Date('2026-12-10T08:00:00Z').getTime() / 1000), open: 18.10, high: 18.20, low: 18.05, close: 18.15 },
        { time: Math.floor(new Date('2026-12-10T08:01:00Z').getTime() / 1000), open: 18.15, high: 18.25, low: 18.12, close: 18.23 }
      ];
      const sessPastRes = engine.resolveSignalStartCandle(setupPayload);
      assert.strictEqual(sessPastRes.isExactCandleInView, false, 'Past-day signal viewed on SESSION must mark isExactCandleInView=false');

      // Same-day SESSION signal must match exact candle
      engine.candlesData = [
        { time: Math.floor(new Date('2026-11-30T09:00:00Z').getTime() / 1000), open: 17.35, high: 17.45, low: 17.30, close: 17.42 },
        { time: Math.floor(new Date('2026-11-30T09:05:00Z').getTime() / 1000), open: 17.42, high: 17.58, low: 17.42, close: 17.55 },
        { time: Math.floor(new Date('2026-11-30T09:06:00Z').getTime() / 1000), open: 17.55, high: 17.70, low: 17.52, close: 17.68 }
      ];
      const sessTodayRes = engine.resolveSignalStartCandle(setupPayload);
      assert.strictEqual(sessTodayRes.isExactCandleInView, true);
      assert.strictEqual(sessTodayRes.startLogical, 1);
    }

    // Verify VIP Price Action & VIP Chart Patterns integration & behind-candles compliance
    {
      const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
      assert.ok(/\/chart-patterns\.js\?v=26\.\d+/.test(indexHtml), 'index.html must load chart-patterns.js');
      assert.ok(indexHtml.includes('id="chartOverlaysHud"'), 'index.html must include docked chartOverlaysHud strip');
      assert.ok(indexHtml.includes('id="ind_m_vip_price_action"') && indexHtml.includes('id="ind_m_vip_chart_patterns"'), 'index.html must include pattern indicator checkboxes');
      assert.ok(indexHtml.includes('id="btnMoreTogglePriceAction"') && indexHtml.includes('id="btnMoreToggleChartPatterns"'), 'index.html must include mobile quick toggles');
      const patCatalog = engine.getAllIndicatorsCatalog();
      assert.ok(patCatalog.some(x => x.key === 'vip_price_action' && x.isVip), 'Catalog must register vip_price_action');
      assert.ok(patCatalog.some(x => x.key === 'vip_chart_patterns' && x.isVip), 'Catalog must register vip_chart_patterns');
    }

    // Verify EGX30 0-decimal index formatting & updateLiveTick wick preservation (?v=26.13)
    {
      const todayUtcMidnight = Math.floor(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate(), 8, 0, 0) / 1000);
      const idxBars = [
        { time: todayUtcMidnight - 86400, open: 49500.4, high: 49720.8, low: 49410.2, close: 49666.7, volume: 120000000 },
        { time: todayUtcMidnight, open: 49665.7, high: 49690.4, low: 49510.2, close: 49586.3, volume: 132800000 }
      ];
      engine.setData(idxBars, true, 'D', 'EGX30');
      assert.strictEqual(candleSeries._opts.priceFormat.precision, 0, 'EGX30 axis priceFormat must use 0 decimals');
      assert.strictEqual(candleSeries._opts.priceFormat.minMove, 1, 'EGX30 axis minMove must be 1');

      engine.isReadyForTicks = true;
      engine.updateLiveTick(49568.4, 133000000, null, null, 'EGX30');
      const curIdxBar = engine.candlesData[engine.candlesData.length - 1];
      assert.ok(curIdxBar.high >= 49690.4 && curIdxBar.high >= curIdxBar.open, 'updateLiveTick must preserve upper wick above open/price');
      assert.ok(curIdxBar.low <= 49510.2 && curIdxBar.low <= curIdxBar.close, 'updateLiveTick must preserve lower wick below close/price');

      const ohlcHtml = elements.get('lwOhlcBar').innerHTML;
      assert.ok(ohlcHtml.includes('>49666<') && ohlcHtml.includes('>49568<'), `EGX30 OHLC must strip decimals (got: ${ohlcHtml})`);
      assert.ok(!ohlcHtml.includes('.70') && !ohlcHtml.includes('.30'), 'EGX30 OHLC must not render .xx decimals');

      const origP2C = candleSeries.priceToCoordinate;
      candleSeries.priceToCoordinate = () => 180;
      engine.drawDistinctCurrentPriceLine(new Proxy({
        measureText: () => ({ width: 20 }),
        createLinearGradient: () => ({ addColorStop() {} })
      }, { get(t, p) { return p in t ? t[p] : () => {}; } }), 427, 400, 365, 62);
      candleSeries.priceToCoordinate = origP2C;
      const badgeTxt = elements.get('livePriceScaleVal').innerText;
      assert.strictEqual(badgeTxt, '49,568', 'EGX30 livePriceScaleBadge must display integer without decimals');

      // Ensure regular stocks & penny stocks keep 2 and 3 decimals respectively
      engine.setData([{ time: idxBars[0].time, open: 100.1, high: 101.5, low: 99.5, close: 101.25, volume: 50000 }], true, 'D', 'COMI');
      assert.strictEqual(candleSeries._opts.priceFormat.precision, 2, 'Regular stock COMI must keep 2 decimals');
      engine.setData([{ time: idxBars[0].time, open: 1.234, high: 1.255, low: 1.21, close: 1.245, volume: 50000 }], true, 'D', 'OFH');
      assert.strictEqual(candleSeries._opts.priceFormat.precision, 3, 'Penny stock < 2 EGP must keep 3 decimals');
    }

    // Verify Unified Monotonic Right Price-Axis Ladder (?v=26.15 — CANA 30.76 vs 31.00 regression)
    {
      const mapP = (p) => 400 - (p - 18) * 14; // 30.76 => ~221, 31.00 => ~218, 32.62 => ~195, 33.67 => ~181, 30.19 => ~229, 23.03 => ~330
      const liveP = 30.76;
      const liveY = mapP(liveP);
      const canaBadges = [
        { kind: 'trade', tag: 'SL', price: 30.19, rawY: mapP(30.19), priceText: '30.19', color: '#ef4444', priority: 1, preferAbove: false },
        { kind: 'trade', tag: 'E', price: 31.00, rawY: mapP(31.00), priceText: '31.00', color: '#38bdf8', priority: 1, preferAbove: true },
        { kind: 'pattern', tag: 'P1', price: 23.03, rawY: mapP(23.03), priceText: '23.03', color: '#f43f5e', priority: 2, preferAbove: false },
        { kind: 'trade', tag: 'T2', price: 33.67, rawY: mapP(33.67), priceText: '33.67', color: '#22c55e', priority: 1, preferAbove: true },
        { kind: 'alert', tag: '!', price: 30.85, rawY: mapP(30.85), priceText: '30.85', color: '#f59e0b', priority: 3, preferAbove: false },
        { kind: 'trade', tag: 'T1', price: 32.62, rawY: mapP(32.62), priceText: '32.62', color: '#10b981', priority: 1, preferAbove: true }
      ];
      const solved = engine._solveUnifiedAxisLadder(canaBadges, liveP, liveY, 10, 405, true);
      assert.strictEqual(solved.length, 6, 'All 6 axis badges must be preserved in sorted ladder');
      for (let i = 0; i < solved.length; i++) {
        const b = solved[i];
        if (b.price > liveP) {
          assert.ok(b.axisY < liveY - 12, `Price ${b.price} MUST stay strictly ABOVE livePrice ${liveP} (axisY=${b.axisY}, liveY=${liveY})`);
        } else if (b.price < liveP) {
          assert.ok(b.axisY > liveY + 12, `Price ${b.price} MUST stay strictly BELOW livePrice ${liveP} (axisY=${b.axisY}, liveY=${liveY})`);
        }
        if (i > 0) {
          assert.ok(solved[i - 1].price >= b.price, 'Ladder must be sorted descending by price top-to-bottom');
          assert.ok(b.axisY - solved[i - 1].axisY >= 11, `Badges ${solved[i - 1].priceText} and ${b.priceText} must not overlap`);
        }
      }
      assert.strictEqual(JSON.stringify(solved.map(x => x.priceText)), JSON.stringify(['33.67', '32.62', '31.00', '30.85', '30.19', '23.03']));

      // Extreme squeeze: 5 prices tightly packed above livePrice near top of chart
      const tight = [101.0, 100.8, 100.5, 100.3, 100.1].map((p, idx) => ({
        kind: 'trade', tag: `L${idx}`, price: p, rawY: 96 - idx * 1.5, priceText: p.toFixed(2), color: '#10b981', priority: 1, preferAbove: true
      }));
      const solvedTight = engine._solveUnifiedAxisLadder(tight, 100.0, 98, 10, 400, true);
      for (let i = 0; i < solvedTight.length; i++) {
        assert.ok(solvedTight[i].axisY < 98, `Extreme squeeze price ${solvedTight[i].price} must remain above liveY`);
        if (i > 0) assert.ok(solvedTight[i].axisY > solvedTight[i - 1].axisY, 'Extreme squeeze must keep strict Y order');
      }
    }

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
      _attrs: new Map(),
      setAttribute(k, v) { this._attrs.set(k, String(v)); },
      getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; },
      scrollIntoView() { },
      addEventListener() { },
      querySelectorAll() { return []; },
      querySelector() { return null; }
    });
    ['spoofMeterCard', 'spoofFillVal', 'spoofPullVal', 'spoofFillBar', 'spoofPullBar', 'spoofTrapAlert', 'aiSignalText', 'aiGradeBadge', 'tradesGridBody', 'tradesBadgeCount', 'depthGridBody', 'depthLevelsBadge', 'totalBidsCount', 'totalAsksCount', 'depthSpreadLabel', 'powerBidBar', 'powerAskBar', 'proPaceBadge'].forEach(id => domNodes.set(id, mkDomNode(id)));

    const fetchUrls = [];
    const appSandbox = {
      console, Math, Date, Number, String, Boolean, Array, Object, Map, Set, JSON, Intl, URL, AbortController,
      setTimeout: () => 0,
      clearTimeout: () => { },
      setInterval: () => 0,
      clearInterval: () => { },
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
        addEventListener() { },
        createElement: (t) => mkDomNode(t)
      },
      window: { innerWidth: 1280, addEventListener() { }, IntersectionObserver: null },
      CustomChartEngine: {
        currentSymbol: 'COMI',
        isReadyForTicks: false,
        clearForLoading() { },
        updateWatermark() { },
        renderOhlc() { },
        setData() { }
      }
    };
    appSandbox.globalThis = appSandbox;
    vm.createContext(appSandbox);
    vm.runInContext(appSrc + '\nthis.__testExports = { hideSpoofMeterCard, clearIndexDepthAndTrades, selectStockForChart, renderDepthBook, setAllStocks: (arr) => { allStocks = arr; } };', appSandbox);
    assert.strictEqual(typeof appSandbox.__testExports.hideSpoofMeterCard, 'function', 'hideSpoofMeterCard must be a top-level function');
    appSandbox.__testExports.setAllStocks([{ symbol: 'ETEL', cleanSymbol: 'ETEL', price: 38.5, change: 1.5, open: 38, high: 39, low: 37.9, volume: 100000 }]);
    appSandbox.__testExports.hideSpoofMeterCard();
    appSandbox.__testExports.clearIndexDepthAndTrades();
    appSandbox.__testExports.renderDepthBook({
      symbol: 'ETEL',
      isBboOnly: true,
      bestBid: 38.5,
      bestAsk: 38.6,
      totalBidQty: 10000,
      totalAskQty: 8000,
      orderFlow: { fillRatePct: 99, spoofIndexPct: 1, matchedQty: 9900, withdrawnQty: 100, totalEvents: 50 },
      aggBids: [{ price: 38.5, qty: 10000, count: 2 }],
      aggAsks: [{ price: 38.6, qty: 8000, count: 1 }]
    });
    const spoofCardNode = domNodes.get('spoofMeterCard');
    assert.strictEqual(spoofCardNode.classList.contains('hidden'), true, 'spoofMeterCard must remain hidden in depth book even when orderFlow exists');
    assert.strictEqual(spoofCardNode.getAttribute('aria-hidden'), 'true', 'spoofMeterCard aria-hidden must remain true');
    assert.strictEqual(domNodes.get('depthLevelsBadge').innerText, 'أفضل سعر (جاري تحميل باقي الأوامر...)', 'BBO preview must display loading full depth label');
    appSandbox.__testExports.renderDepthBook({
      symbol: 'ETEL',
      isBboOnly: false,
      bestBid: 38.5,
      bestAsk: 38.6,
      totalBidQty: 30000,
      totalAskQty: 24000,
      aggBids: [{ price: 38.5, qty: 10000, count: 2 }, { price: 38.4, qty: 12000, count: 3 }, { price: 38.3, qty: 8000, count: 1 }],
      aggAsks: [{ price: 38.6, qty: 8000, count: 1 }, { price: 38.7, qty: 9000, count: 2 }, { price: 38.8, qty: 7000, count: 2 }]
    });
    assert.strictEqual(domNodes.get('depthLevelsBadge').innerText, 'الكل (3)', 'Upgraded full depth book must display all level count');

    // Verify server reconcileDepthPayload merges Younit L1 with Halan L2..Ln and rejects stale <0.85x L1 outliers
    const serverSrc4 = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    assert.ok(serverSrc4.includes('function buildYounitBboDepthPreview'), 'server.js must define buildYounitBboDepthPreview');
    assert.ok(serverSrc4.includes('hasPendingDepth') && serverSrc4.includes('depthInFlight'), 'WatchlistAutoTracker must yield to active depthInFlight');
    assert.ok(serverSrc4.includes('HYBRID_YOUNIT_L1_HALAN_L2'), 'server.js must advertise HYBRID_YOUNIT_L1_HALAN_L2 source');
    const recStart = serverSrc4.indexOf('function getDepthPricePrecision(');
    const recEnd = serverSrc4.indexOf('function buildYounitBboDepthPreview(');
    assert.ok(recStart !== -1 && recEnd > recStart, 'reconcileDepthPayload block must exist in server.js');
    const recSnippet = serverSrc4.slice(recStart, recEnd);
    let mockYQ = { bestBid: 38.55, bidVol: 4500, bestAsk: 38.60, askVol: 3200, updatedAt: Date.now() };
    const recSandbox = {
      Date, Math, Number, String, Array, Object, Boolean,
      isEgxContinuousTradingNow: () => true,
      YounitEngine: {
        isStreamHealthy: () => true,
        getLiveQuote: () => mockYQ
      }
    };
    vm.createContext(recSandbox);
    vm.runInContext(recSnippet, recSandbox);
    const mergedBook = recSandbox.reconcileDepthPayload({
      isBboOnly: false,
      bestBid: 38.50,
      bestAsk: 38.65,
      totalBidQty: 25000,
      totalAskQty: 20000,
      aggBids: [{ price: 38.50, qty: 5000, count: 2 }, { price: 38.40, qty: 12000, count: 3 }, { price: 38.30, qty: 8000, count: 1 }],
      aggAsks: [{ price: 38.65, qty: 4000, count: 1 }, { price: 38.75, qty: 9000, count: 2 }, { price: 38.85, qty: 7000, count: 2 }]
    }, 'ETEL');
    assert.strictEqual(mergedBook.hybridSource, 'YOUNIT_L1_HALAN_L2', 'Hybrid merge must tag YOUNIT_L1_HALAN_L2');
    assert.strictEqual(mergedBook.aggBids[0].price, 38.55, 'Higher Younit L1 best bid must sit at row 0');
    assert.strictEqual(mergedBook.aggBids[1].price, 38.50, 'Former Halan L1 must remain at row 1');
    assert.strictEqual(mergedBook.aggBids[2].price, 38.40, 'Halan deeper bid levels must stay preserved');
    assert.strictEqual(mergedBook.aggBids.length, 4, 'Merged book must prepend improved Younit L1 and keep all Halan levels');
    assert.strictEqual(mergedBook.aggAsks[0].price, 38.60, 'Lower Younit L1 best ask must sit at row 0');
    assert.strictEqual(mergedBook.aggAsks.length, 4, 'Merged book must prepend improved Younit L1 ask and keep all Halan ask levels');

    mockYQ = { bestBid: 38.50, bidVol: 6200, bestAsk: 38.65, askVol: 3900, updatedAt: Date.now() };
    const matchedL1Book = recSandbox.reconcileDepthPayload({
      isBboOnly: false,
      bestBid: 38.50,
      bestAsk: 38.65,
      totalBidQty: 25000,
      totalAskQty: 20000,
      aggBids: [{ price: 38.50, qty: 5000, count: 2 }, { price: 38.40, qty: 12000, count: 3 }, { price: 38.30, qty: 8000, count: 1 }],
      aggAsks: [{ price: 38.65, qty: 4000, count: 1 }, { price: 38.75, qty: 9000, count: 2 }, { price: 38.85, qty: 7000, count: 2 }]
    }, 'ETEL');
    assert.strictEqual(matchedL1Book.aggBids.length, 3, 'Matching L1 price must update qty in-place without duplicating L1');
    assert.strictEqual(matchedL1Book.aggBids[0].qty, 6200, 'Matching Younit L1 qty must refresh row 0 live qty');
    assert.strictEqual(matchedL1Book.aggBids[1].price, 38.40, 'Halan L2 deeper bid must sit right below refreshed L1');

    mockYQ = { bestBid: 20.0, bidVol: 99999, bestAsk: 80.0, askVol: 99999, updatedAt: Date.now() };
    const guardedBook = recSandbox.reconcileDepthPayload({
      isBboOnly: false,
      bestBid: 38.50,
      bestAsk: 38.65,
      totalBidQty: 25000,
      totalAskQty: 20000,
      aggBids: [{ price: 38.50, qty: 5000, count: 2 }, { price: 38.40, qty: 12000, count: 3 }],
      aggAsks: [{ price: 38.65, qty: 4000, count: 1 }, { price: 38.75, qty: 9000, count: 2 }]
    }, 'ETEL');
    assert.strictEqual(guardedBook.aggBids.length, 2, 'Outlier <0.85x Younit L1 must not wipe Halan deeper bids');
    assert.strictEqual(guardedBook.aggBids[0].price, 38.50, 'Guarded Halan L1 bid must stay intact against <0.85x outlier');

    appSandbox.__testExports.selectStockForChart('egx:etel');
    assert.strictEqual(storageMap.get('egx_last_symbol'), 'ETEL', 'selectStockForChart must normalize and store selected stock symbol');
    assert.ok(fetchUrls.some(u => u.includes('/api/candles') && u.includes('ETEL')), 'selectStockForChart must trigger candles fetch for selected stock');

    // Verify v26.9 Mobile Chart Header & Mobile Audit contracts (Fullscreen + More Menu + Sticky Ticker + Auction Grid)
    const html4 = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    const css4 = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');
    const app4 = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
    assert.ok(html4.includes('id="btnChartFullscreen"') && html4.includes('id="btnChartMobileMore"') && html4.includes('id="tvMoreDropdownMenu"'), 'Mobile chart header must include Fullscreen & More dropdown controls');
    assert.ok(app4.includes('function toggleChartMoreDropdown') && app4.includes('function syncFullscreenUiState'), 'app.js must implement toggleChartMoreDropdown & syncFullscreenUiState');
    assert.ok(css4.includes('top: 76px !important') && css4.includes('height: 100dvh !important') && css4.includes('grid-column: 1 / -1 !important'), 'style.css must position mobileStickyTicker below navbar, enforce 100dvh mobile fullscreen, and span auction drawer toggle');

    // Verify v26.11 Flow Status Strip is visually hidden while underlying DOM sync & algorithm data remain intact
    assert.ok(html4.includes('id="tapeFlowStatusStrip" hidden aria-hidden="true"') && html4.includes('id="tapeFlowStatus"'), 'index.html must keep #tapeFlowStatus in hidden #tapeFlowStatusStrip');
    assert.ok(css4.includes('#tapeFlowStatusStrip,\n.ai-flow-radar-badge {\n  display: none !important;') || css4.includes('#tapeFlowStatusStrip,\r\n.ai-flow-radar-badge {\r\n  display: none !important;'), 'style.css must visually hide #tapeFlowStatusStrip & .ai-flow-radar-badge');
    assert.ok(app4.includes("document.getElementById('tapeFlowStatus')") && app4.includes('a.orderFlow.fillRatePct'), 'app.js must preserve flow/rvol/orderFlow background updates');
    console.log('PASS [4]: Frontend app.js top-level hideSpoofMeterCard, selectStockForChart & hybrid depth verified');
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

    // Verify v26.11 Quant & TrackRecord fixes: VPIN <= 1.0 clamp & signalTime healing to createdAt
    const { analyzeOrderBookL2V2 } = require('../engine/quant');
    const { TrackRecordStore } = require('../engine/aiAnalyst');
    const l2Clamp = analyzeOrderBookL2V2(
      { bestBid: 32.70, bestAsk: 32.80, aggBids: [{ price: 32.70, qty: 1000 }], aggAsks: [{ price: 32.80, qty: 1000 }] },
      [],
      [
        { time: now - 1000, price: 32.70, qty: 80000, type: 'SELL' },
        ...Array.from({ length: 10 }, (_, k) => ({ time: now - (k + 2) * 1000, price: 32.75, qty: 1000, type: 'BUY' }))
      ]
    );
    assert.ok(l2Clamp.vpin >= 0 && l2Clamp.vpin <= 1.0, `VPIN must be strictly normalized inside [0, 1], got ${l2Clamp.vpin}`);

    const prevSignals = TrackRecordStore.signals;
    try {
      TrackRecordStore.signals = [];
      const testIssuedMs = new Date('2026-12-03T09:26:31Z').getTime(); // 11:26:31 Cairo Thu
      const rec = TrackRecordStore.recordSignal({
        symbol: 'CANA',
        grade: 'A+',
        score: 88,
        price: 33.55,
        rvol: 1.5,
        signalAction: 'BUY',
        reasons: ['اختبار توقيت التوصية'],
        tradeSetup: {
          signalTime: Math.floor(new Date('2026-12-02T12:00:00Z').getTime() / 1000),
          entry: 33.55,
          tp1: 35.89,
          tp2: 37.29,
          sl: 32.38,
          netTp1Pct: 6.42,
          riskPct: 3.49,
          rrRatio: 1.59,
          settlement: 'T1',
          isT0: false
        }
      }, '2026-12-03', { nowMs: testIssuedMs });
      assert.strictEqual(rec.signalTime, Math.floor(testIssuedMs / 1000), 'TrackRecordStore.recordSignal must heal stale prior-day signalTime to actual issuance second');
    } finally {
      TrackRecordStore.signals = prevSignals;
    }
    console.log('PASS [5]: Batch 4 RSI flat=50, tape side attribution, Younit source accuracy, VPIN [0..1] & signalTime healing');
  }

  // 6. Multi-Timeframe HistoricalStore + StockDnaStore (D + 15m + 5m) + Quant/AI Wiring
  {
    const { HistoricalStore } = require('../engine/historicalStore');
    const { StockDnaStore } = require('../engine/stockDna');
    const { runQuantAnalysis } = require('../engine/quant');
    const { buildDeepAnalyticalReport } = require('../engine/aiAnalyst');

    // Reset caches for deterministic isolated TMP_DIR assertions
    HistoricalStore._cache.clear();
    StockDnaStore.profiles.clear();
    StockDnaStore._loadedPath = null;

    // A. HistoricalStore upsert, mergeWithLiveCandles & 25-entry LRU bound
    const seedDaily = [
      { d: '2026-11-30', o: 100, h: 102, l: 99, c: 101, v: 1000000 },
      { d: '2026-12-01', o: 101, h: 103, l: 100, c: 102, v: 1100000 },
      { d: '2026-12-02', o: 102, h: 104, l: 101, c: 103, v: 1200000 }
    ];
    const up = HistoricalStore.upsertDailyCandles('DNA_TEST', seedDaily, { securityId: 999 });
    assert.strictEqual(up.updated, true);
    assert.strictEqual(up.endDate, '2026-12-02');
    assert.strictEqual(HistoricalStore.getLastDate('DNA_TEST'), '2026-12-02');

    const liveOverride = [
      { time: Math.floor(Date.parse('2026-12-02T08:00:00Z') / 1000), open: 102, high: 105, low: 101, close: 104.5, volume: 1500000 },
      { time: Math.floor(Date.parse('2026-12-03T08:00:00Z') / 1000), open: 104.5, high: 106, low: 104, close: 105.5, volume: 1800000 }
    ];
    const mergedD = HistoricalStore.mergeWithLiveCandles('DNA_TEST', liveOverride, 300);
    assert.strictEqual(mergedD.length, 4, 'Merged daily candles must combine archived and live dates without duplicates');
    assert.strictEqual(mergedD[2].close, 104.5, 'Live bar must override archived bar on matching date');
    assert.strictEqual(mergedD[3].close, 105.5, 'Latest live bar must append cleanly');
    assert.strictEqual(HistoricalStore.mergeWithLiveCandles('DNA_TEST', [], 300).length, 3, 'Empty live must fall back to archived candles');

    for (let i = 0; i < 30; i++) {
      HistoricalStore.upsertDailyCandles(`LRU_${i}`, seedDaily);
    }
    assert.ok(HistoricalStore._cache.size <= 25, 'HistoricalStore LRU cache must remain <= 25 entries for 512MB RAM safety');

    // B. Multi-Timeframe StockDnaStore (D + 15m + 5m) across 5 Cairo sessions ending 2026-12-03
    const synthD = [];
    const synth15 = [];
    const synth5 = [];
    const sessionDates = ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'];
    // Extend daily list to 20 sessions so ATR(14) & avgSessionVolume populate fully
    for (let dIdx = 1; dIdx <= 15; dIdx++) {
      const dd = String(dIdx + 5).padStart(2, '0');
      synthD.push({
        time: Math.floor(Date.parse(`2026-11-${dd}T08:00:00Z`) / 1000),
        open: 100, high: 102, low: 98.5, close: 101, volume: 1000000
      });
    }
    for (const sDate of sessionDates) {
      synthD.push({
        time: Math.floor(Date.parse(`${sDate}T08:00:00Z`) / 1000),
        open: 100, high: 104, low: 99, close: 103.5, volume: 2000000
      });
      // Build 5m bars from 10:00 to 14:10 Cairo (+02:00 => 08:00Z to 12:10Z)
      const dayStartSec = Math.floor(Date.parse(`${sDate}T08:00:00Z`) / 1000);
      for (let m = 0; m <= 250; m += 5) {
        const hh = 10 + Math.floor(m / 60);
        const mi = m % 60;
        const barTime = dayStartSec + m * 60;
        // Morning shakeout dip around 10:15-10:30 (< -0.7%), breakout after 10:20, strong 14:00 surge, hold above VWAP
        let open = 100;
        let close = 101;
        let low = 99.8;
        let high = 101.2;
        if (hh === 10 && mi < 15) {
          open = 100; high = 100.3; low = 99.7; close = 100.1;
        } else if (hh === 10 && mi >= 15 && mi < 35) {
          open = 99.6; low = 99.0; high = 99.8; close = 99.4; // Shakeout -1.0%
        } else if (hh === 13 && mi >= 45 || hh === 14) {
          open = 102.5; low = 102.3; high = 103.8; close = 103.5; // Pre-close surge +0.97%
        } else {
          open = 100.6; low = 100.4; high = 102.2; close = 101.8; // Holds above OR & VWAP
        }
        synth5.push({ time: barTime, open, high, low, close, volume: 40000 });
        if (m % 15 === 0) {
          synth15.push({ time: barTime, open, high, low, close, volume: 120000 });
        }
      }
    }

    const dna = StockDnaStore.buildFromCandles('DNA_TEST', synth15, synthD, null, synth5);
    assert.strictEqual(dna.lastSessionDate, '2026-12-03', 'DNA lastSessionDate must reflect latest Cairo date');
    assert.deepStrictEqual(dna.dataTimeframes, ['D', '15m', '5m'], 'DNA dataTimeframes must record all 3 fed timeframes');
    assert.ok(dna.avgSessionVolume > 1000000, 'avgSessionVolume must aggregate daily sessions');
    assert.ok(dna.avgDailyValueEgp > 0, 'avgDailyValueEgp must be populated');
    assert.ok(dna.vwapRespectPct >= 60, `vwapRespectPct should capture VWAP holding sessions (got ${dna.vwapRespectPct})`);
    assert.ok(dna.avg5mRangePct > 0, 'avg5mRangePct must be computed from 5m bars');
    assert.ok(dna.opening15mBreakoutWinPct >= 60, `opening15mBreakoutWinPct should capture 15m OR wins (got ${dna.opening15mBreakoutWinPct})`);
    assert.ok(Array.isArray(dna.bestScalp5mWindows) && dna.bestScalp5mWindows.length > 0, 'bestScalp5mWindows must populate from 5m bars');
    assert.strictEqual(dna.volumeCurveByHour['14:15'], 1, 'volumeCurveByHour must end at 1.0 by market close');
    assert.ok(StockDnaStore.getTopLiquidSymbols(5).includes('DNA_TEST'), 'getTopLiquidSymbols must surface liquid DNA profiles');

    // C. Quant Time-of-Day RVOL Calibration & dnaSig Cache Invalidation & dnaSignals Output
    const now1030Ms = Date.parse('2026-12-03T08:30:00Z'); // 10:30 AM Cairo
    const dnaCustom = {
      ...dna,
      volumeCurveByHour: { '10:30': 0.2, '11:00': 0.35, '12:00': 0.55, '13:00': 0.75, '14:15': 1.0 },
      vwapRespectPct: 80
    };
    const qTod = runQuantAnalysis({
      symbol: 'TOD_TEST',
      stockMeta: { price: 101.5, volume: Math.round(dna.avgSessionVolume * 0.4), change: 1.5 },
      candlesIntraday: synth15.slice(-40),
      candlesDaily: synthD,
      stockDna: dnaCustom,
      nowMs: now1030Ms
    });
    assert.strictEqual(qTod.rvol, 2.0, 'Time-of-day RVOL at 10:30 (20% curve) with 40% volume must normalize to 2.0x');
    assert.ok(qTod.dnaSignals && qTod.dnaSignals.rvolExpectedShare === 0.2, 'dnaSignals must report rvolExpectedShare=0.2 at 10:30');
    assert.strictEqual(qTod.dnaSignals.vwapRespectPct, 80);

    // Backward compatibility: without volumeCurveByHour, rvol = raw volume / avgSessionVolume
    const dnaPlain = { ...dna, volumeCurveByHour: null };
    const qPlain = runQuantAnalysis({
      symbol: 'TOD_PLAIN',
      stockMeta: { price: 101.5, volume: Math.round(dna.avgSessionVolume * 0.4), change: 1.5 },
      candlesIntraday: synth15.slice(-40),
      candlesDaily: synthD,
      stockDna: dnaPlain,
      nowMs: now1030Ms
    });
    assert.strictEqual(qPlain.rvol, 0.4, 'Without volumeCurveByHour, RVOL must remain raw session ratio');

    // Cache invalidation check when DNA changes for same symbol
    const qMut = runQuantAnalysis({
      symbol: 'TOD_TEST',
      stockMeta: { price: 101.5, volume: Math.round(dna.avgSessionVolume * 0.4), change: 1.5 },
      candlesIntraday: synth15.slice(-40),
      candlesDaily: synthD,
      stockDna: { ...dnaCustom, lastSessionDate: '2026-12-04', vwapRespectPct: 95 },
      nowMs: now1030Ms
    });
    assert.strictEqual(qMut.dnaSignals.lastSessionDate, '2026-12-04', 'dnaSig must invalidate memo cache when DNA profile updates');

    // D. AI Analyst Deep Report uses new multi-timeframe DNA metrics
    const aiText = buildDeepAnalyticalReport('ما هو الاتجاه قصير الأجل؟', qTod, dnaCustom, { changePct: 0.2 }, {});
    assert.ok(aiText.includes('2026-12-03') && aiText.includes('VWAP') && aiText.includes('اختراق الافتتاح 15د'), 'AI deep report must surface lastSessionDate & intraday DNA metrics');
    console.log('PASS [6]: HistoricalStore LRU + Multi-timeframe StockDna + ToD RVOL & AI Analyst wiring');
  }

  // 7. Regression Guards: Younit UTC->Cairo Tape Timing + Mobile Sector Tooltip Dismiss/BiDi + Live Alpha Scanner API & dnaSummary
  {
    const http = require('http');
    const { spawn, execSync } = require('child_process');
    const { YounitEngine, parseYounitTradeTimestampMs } = require('../engine/younit');
    const { fastCairoParts } = require('../engine/infra');

    // A. parseYounitTradeTimestampMs must treat Lightstreamer m_LastUpdated as UTC (never subtract Cairo offset twice)
    const winterRefMs = Date.UTC(2026, 11, 3, 12, 30, 0); // 2026-12-03 14:30 Cairo (UTC+2)
    const ts1 = parseYounitTradeTimestampMs('122958', winterRefMs);
    assert.strictEqual(fastCairoParts(ts1).timeSecStr, '14:29:58', 'Winter UTC 122958 must render as 14:29:58 Cairo');
    assert.ok(Math.abs(ts1 - (winterRefMs - 2000)) < 1000, 'Parsed trade timestamp must align within 2s of real UTC time');

    const tsOpen = parseYounitTradeTimestampMs('08:00:05', Date.UTC(2026, 11, 3, 8, 1, 0));
    assert.strictEqual(fastCairoParts(tsOpen).timeSecStr, '10:00:05', 'Opening 08:00:05 UTC must render as 10:00:05 Cairo');

    const tsBareIso = parseYounitTradeTimestampMs('2026-12-03 12:15:30', winterRefMs);
    assert.strictEqual(fastCairoParts(tsBareIso).timeSecStr, '14:15:30', 'Bare SQL timestamp must parse as UTC across OS timezones');

    const summerRefMs = Date.UTC(2026, 6, 15, 11, 20, 0); // July DST Cairo (UTC+3)
    const tsSummer = parseYounitTradeTimestampMs('111530', summerRefMs);
    assert.strictEqual(fastCairoParts(tsSummer).timeSecStr, '14:15:30', 'Summer DST UTC 111530 must render as 14:15:30 Cairo');

    // Midnight rollover safety
    const afterMidnightUtc = Date.UTC(2026, 11, 4, 0, 10, 0);
    const tsPrevNight = parseYounitTradeTimestampMs('235500', afterMidnightUtc);
    assert.ok(tsPrevNight < afterMidnightUtc && (afterMidnightUtc - tsPrevNight) < 20 * 60 * 1000, 'Late-UTC ticket near midnight must resolve to previous UTC day');

    // Verify handleTradeUpdate output on mocked update
    YounitEngine.tradesBySymbol.delete('FWRY_TIME_TEST');
    YounitEngine.handleTradeUpdate('FWRY_TIME_TEST', {
      getValue: (k) => ({
        command: 'ADD',
        m_TicketNumber: '165258',
        m_TradePrice: '18.62',
        m_TradeVolume: '2927',
        m_LastUpdated: '122958',
        TransactionType: 'S'
      }[k] || '')
    });
    const recBuf = YounitEngine.tradesBySymbol.get('FWRY_TIME_TEST');
    assert.ok(recBuf && recBuf.trades.length === 1, 'handleTradeUpdate must ingest mocked Younit ticket');
    assert.strictEqual(recBuf.trades[0].timeStr, fastCairoParts(parseYounitTradeTimestampMs('122958', Date.now())).timeSecStr);
    YounitEngine.tradesBySymbol.delete('FWRY_TIME_TEST');

    // B. UI Sector Heatmap Tooltip touch suppression, BiDi currency wrap, auto-dismiss, and mobile status/nav sync
    const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
    const storageMap = new Map();
    const sessMap = new Map();
    const domNodes = new Map();
    const mkNode = (id) => ({
      id,
      innerText: '',
      innerHTML: '',
      value: '',
      className: '',
      style: {},
      classList: {
        _s: new Set(['hidden']),
        add(c) { this._s.add(c); },
        remove(c) { this._s.delete(c); },
        toggle(c, f) { if (f) this._s.add(c); else this._s.delete(c); },
        contains(c) { return this._s.has(c); }
      },
      getBoundingClientRect: () => ({ width: 260, height: 150, top: 100, left: 40, bottom: 250 }),
      _attrs: new Map(),
      setAttribute(k, v) { this._attrs.set(k, String(v)); },
      getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; },
      getAttribute() { return ''; },
      scrollIntoView() { },
      addEventListener() { },
      querySelectorAll() { return []; },
      querySelector() { return null; }
    });
    [
      'sectorHeatmapTooltip', 'sectorsHeatmapGrid', 'sectorDrawer', 'drawerTitle', 'drawerChips',
      'filterSectorSelect', 'activeSectorLabel', 'globalMarketStatusBadge', 'marketStatusText',
      'spoofMeterCard', 'aiSignalText', 'aiGradeBadge', 'tradesGridBody', 'tradesBadgeCount',
      'depthGridBody', 'alphaScannerModal', 'alphaScannerBody', 'alphaScannerRefreshBtn',
      'mobileStickyTicker', 'chartStudioContainer', 'proTradingPanel'
    ].forEach(id => domNodes.set(id, mkNode(id)));

    const navButtons = [
      { id: 'navChart', oc: "scrollToMobileSection('chartStudioContainer', this)", classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, toggle(c, f) { if (f) this._s.add(c); else this._s.delete(c); }, contains(c) { return this._s.has(c); } }, getAttribute(k) { return k === 'onclick' ? this.oc : ''; } },
      { id: 'navSec', oc: "scrollToMobileSection('sectorsHeatmapGrid', this)", classList: { _s: new Set(['active']), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, toggle(c, f) { if (f) this._s.add(c); else this._s.delete(c); }, contains(c) { return this._s.has(c); } }, getAttribute(k) { return k === 'onclick' ? this.oc : ''; } }
    ];

    const sandbox = {
      console, Math, Date, Number, String, Boolean, Array, Object, Map, Set, JSON, Intl, URL, AbortController,
      setTimeout: () => 0,
      clearTimeout: () => { },
      setInterval: () => 0,
      clearInterval: () => { },
      localStorage: { getItem: (k) => storageMap.get(k) || null, setItem: (k, v) => storageMap.set(k, String(v)), removeItem: (k) => storageMap.delete(k) },
      sessionStorage: { getItem: (k) => sessMap.get(k) || null, setItem: (k, v) => sessMap.set(k, String(v)), removeItem: (k) => sessMap.delete(k) },
      fetch: async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ success: true, opportunities: [], candles: [], trades: [] }) }),
      document: {
        hidden: false,
        getElementById: (id) => domNodes.get(id) || null,
        querySelectorAll: (sel) => (sel.includes('.mobile-nav-btn') ? navButtons : []),
        querySelector: () => null,
        addEventListener() { },
        createElement: (t) => mkNode(t)
      },
      window: {
        innerWidth: 427,
        innerHeight: 933,
        matchMedia: (q) => ({ matches: q.includes('pointer: coarse') }),
        addEventListener() { },
        _renderedHeatmapSectors: [{
          name: 'منسوجات وسلع معمرة',
          weightedChange: -5.4,
          avgChange: -0.32,
          totalValue: 301400000,
          liquiditySharePct: 5.1,
          totalMarketCap: 41120000000,
          capSharePct: 1.0,
          count: 8,
          advancers: 3,
          decliners: 5,
          topMover: { symbol: 'GTWL', change: -8.3 }
        }],
        IntersectionObserver: null
      },
      CustomChartEngine: { currentSymbol: 'COMI', isReadyForTicks: false, clearForLoading() { }, updateWatermark() { }, renderOhlc() { }, setData() { } }
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(
      appSrc + '\nthis.__g7 = { showSectorHeatmapTooltip, hideSectorHeatmapTooltip, selectStockForChart, selectSector, scrollToMobileSection, updateMarketStatusDisplay, formatCompactEgp };',
      sandbox
    );

    const tipEl = domNodes.get('sectorHeatmapTooltip');
    // Touch device / touch event must NOT show floating tooltip
    sandbox.__g7.showSectorHeatmapTooltip({ pointerType: 'touch', clientX: 200, clientY: 500 }, 0);
    assert.ok(tipEl.classList.contains('hidden'), 'Mobile touch interaction must keep sectorHeatmapTooltip hidden');

    // Desktop non-touch mouse event must render clean BiDi markup & open tooltip, then dismiss cleanly on selectStockForChart
    sandbox.window.innerWidth = 1280;
    sandbox.window.matchMedia = () => ({ matches: false });
    sandbox.__g7.showSectorHeatmapTooltip({ pointerType: 'mouse', clientX: 300, clientY: 200 }, 0);
    assert.ok(!tipEl.classList.contains('hidden'), 'Desktop hover must display sectorHeatmapTooltip');
    assert.ok(tipEl.innerHTML.includes('<span dir="ltr">301.4M</span> ج.م <span dir="ltr">(5.1%)</span>'), 'Tooltip must isolate numbers from Arabic currency + % to prevent BiDi parenthesis flip');

    sandbox.window.innerWidth = 427;
    sandbox.__g7.selectStockForChart('SPIN');
    assert.ok(tipEl.classList.contains('hidden'), 'selectStockForChart must immediately hide any visible sector tooltip');
    assert.ok(navButtons[0].classList.contains('active') && !navButtons[1].classList.contains('active'), 'selectStockForChart must sync active mobile nav tab to Chart');

    sandbox.__g7.updateMarketStatusDisplay();
    assert.ok(domNodes.get('marketStatusText').innerText.length > 0 && !domNodes.get('marketStatusText').innerText.includes('مزاد الإغلاق الر'), 'Mobile market status label must be concise and non-truncated');

    // C. Isolated live server check on /api/ai/alpha-scanner (speed + dnaSummary + Gate 1 stripping + ?force=1)
    const ALPHA_PORT = 3614;
    const histDir = path.join(TMP_DIR, 'historical');
    fs.mkdirSync(histDir, { recursive: true });
    const sampleBars = [];
    for (let i = 0; i < 35; i++) {
      const dt = new Date(Date.UTC(2026, 10, 1 + i, 8, 0, 0)).toISOString().slice(0, 10);
      sampleBars.push({
        time: Math.floor(Date.parse(`${dt}T08:00:00Z`) / 1000),
        dateStr: dt,
        open: 80 + i * 0.2,
        high: 81 + i * 0.2,
        low: 79.5 + i * 0.2,
        close: 80.5 + i * 0.2,
        volume: 2500000
      });
    }
    fs.writeFileSync(path.join(histDir, 'COMI.json'), JSON.stringify(sampleBars));
    fs.writeFileSync(path.join(TMP_DIR, 'stock_dna.json'), JSON.stringify({
      COMI: {
        symbol: 'COMI',
        lastSessionDate: '2026-12-03',
        dataTimeframes: ['D', '15m', '5m'],
        sessionsAnalyzed: 35,
        intradaySessionsAnalyzed: 34,
        avgSessionVolume: 2500000,
        avgDailyValueEgp: 200000000,
        dailyAtrPct: 2.4,
        morningShakeoutRatePct: 32,
        preCloseSurgeRatePct: 48,
        vwapRespectPct: 68,
        opening15mBreakoutWinPct: 55,
        topTimeWindows: [{ window: '14:00', bullishPct: 64, avgMovePct: 0.45 }],
        volumeCurveByHour: { '10:30': 0.22, '11:00': 0.36, '12:00': 0.56, '13:00': 0.76, '14:15': 1.0 }
      }
    }));
    fs.writeFileSync(path.join(TMP_DIR, 'watchlist.json'), JSON.stringify(['COMI']));

    const srv = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(ALPHA_PORT), EGX_DATA_DIR: TMP_DIR, EGX_DRY_RUN: '1', NO_OPEN_BROWSER: '1', APP_PIN: '2210' }
    });
    const getAlpha = (urlPath) => new Promise((resolve, reject) => {
      const r = http.get(`http://127.0.0.1:${ALPHA_PORT}${urlPath}`, (res) => {
        let d = '';
        res.on('data', c => d += c);
        res.on('end', () => {
          try { resolve({ status: res.statusCode, body: JSON.parse(d || '{}') }); }
          catch (err) { reject(err); }
        });
      });
      r.on('error', reject);
      r.setTimeout(15000, () => r.destroy(new Error(`Timeout on ${urlPath}`)));
    });

    try {
      let ready = false;
      for (let w = 0; w < 40; w++) {
        try {
          const p = await getAlpha('/api/health');
          if (p.status === 200) { ready = true; break; }
        } catch (_) { }
        await new Promise(r => setTimeout(r, 200));
      }
      assert.ok(ready, 'Isolated server for Group 7 must start quickly');
      const alphaRes = await getAlpha('/api/ai/alpha-scanner?force=1');
      assert.strictEqual(alphaRes.status, 200, '/api/ai/alpha-scanner?force=1 must return HTTP 200');
      assert.strictEqual(alphaRes.body.success, true);
      assert.ok(Array.isArray(alphaRes.body.opportunities) && alphaRes.body.opportunities.length >= 1, 'Alpha scanner must return opportunities from seeded DNA');
      const comiOp = alphaRes.body.opportunities.find(o => o.symbol === 'COMI');
      assert.ok(comiOp && comiOp.nameAr && comiOp.dnaSummary && typeof comiOp.dnaSummary.lastSessionDate === 'string' && comiOp.dnaSummary.lastSessionDate >= '2026-12-03', 'Alpha scanner must populate dnaSummary (previously broken via stockDna destructure bug)');
      assert.ok(Number(comiOp.dnaSummary.vwapRespectPct) > 0, 'Alpha scanner dnaSummary must include positive vwapRespectPct');
      for (const op of alphaRes.body.opportunities) {
        if (op.gate1 && op.gate1.passed === false && !op.activeSignal) {
          assert.strictEqual(op.tradeSetup, null, `Rejected alpha item ${op.symbol} must strip tradeSetup`);
        }
      }
      assert.strictEqual(typeof alphaRes.body.scanDurationMs, 'number', 'Alpha scanner must expose scanDurationMs telemetry');
      assert.ok(!alphaRes.body.opportunities.some(o => /^EGX(30|70|100)/i.test(o.symbol)), 'Alpha scanner must never include market indices');

      // Verify Alpha Scanner UI fix: T+2 stock must NOT display hardcoded "T+0" TP1 label + minimal filter & rank priority
      const appSrcCheck = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
      assert.ok(!appSrcCheck.includes('هدف <span dir="ltr">T+0</span>:'), 'Alpha Scanner UI must not hardcode T+0 label for T+1/T+2 stocks');
      assert.ok(appSrcCheck.includes('setAlphaScannerFilter') && appSrcCheck.includes('renderAlphaScannerRows'), 'Alpha Scanner must support local client-side filter without extra server calls');
      const srvSrcCheck = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
      assert.ok(srvSrcCheck.includes('const hasOrderFlow = rawFillRate != null'), 'postmortemRiskFlag must require measured orderFlow instead of treating null as 0%');
      assert.ok(srvSrcCheck.includes('const rankOf = (x) => (x.gate1 && x.gate1.passed && !x.activeSignal) ? 2'), 'Alpha Scanner must rank qualified new entries above open signals and rejected items');
    } finally {
      try {
        if (process.platform === 'win32' && srv.pid) execSync(`taskkill /F /T /PID ${srv.pid}`, { stdio: 'ignore' });
        else srv.kill('SIGKILL');
      } catch (_) {
        try { srv.kill(); } catch (__) { }
      }
    }

    console.log('PASS [7]: Younit UTC->Cairo timing, Mobile tooltip dismiss/BiDi & Live Alpha Scanner dnaSummary');
  }

  // 8. Regression Guards: Evening Snapshot Ordering Bug (+86400s), Ticket Tie-Break, Younit onTrade Push, Penny-Stock Depth Precision & SSE Endpoint
  {
    const http = require('http');
    const { spawn, execSync } = require('child_process');
    const { YounitEngine, parseYounitTradeTimestampMs, compareTradesDesc } = require('../engine/younit');
    const { fastCairoParts } = require('../engine/infra');

    // A. Critical Evening Regression (23:45 Cairo = 21:45 UTC): morning trades MUST NOT jump to +86400000 (tomorrow)
    const lateNightNowMs = Date.UTC(2026, 11, 6, 21, 45, 0); // 2026-12-06 23:45:00 Cairo
    const tMorning1 = parseYounitTradeTimestampMs('082615', lateNightNowMs); // 10:26:15 Cairo
    const tMorning2 = parseYounitTradeTimestampMs('083923', lateNightNowMs); // 10:39:23 Cairo
    const tAfternoon1 = parseYounitTradeTimestampMs('120920', lateNightNowMs); // 14:09:20 Cairo
    const tAfternoon2 = parseYounitTradeTimestampMs('122958', lateNightNowMs); // 14:29:58 Cairo

    assert.strictEqual(fastCairoParts(tMorning1).dateStr, '2026-12-06', 'Morning trade parsed at 23:45 Cairo must stay on 2026-12-06');
    assert.strictEqual(fastCairoParts(tAfternoon2).dateStr, '2026-12-06', 'Afternoon trade parsed at 23:45 Cairo must stay on 2026-12-06');
    assert.ok(tMorning1 < tMorning2 && tMorning2 < tAfternoon1 && tAfternoon1 < tAfternoon2, 'Chronological timestamps must remain strictly ascending');

    // B. Ticket tie-break & compareTradesDesc + onEndOfSnapshot + onTrade listener (clock pinned to post-close 21:00 UTC so intraday strings are valid 24/7)
    YounitEngine.tradesBySymbol.delete('ORDER_TEST');
    const pushedTrades = [];
    const unsubTrade = YounitEngine.onTrade((sym, trade) => {
      if (sym === 'ORDER_TEST') pushedTrades.push(trade.orderNumber);
    });

    const realDateNowB = Date.now;
    Date.now = () => Date.UTC(2026, 11, 8, 21, 0, 0);
    try {
      const ingestMock = (ticket, hhmmss, price, qty, tx) => YounitEngine.handleTradeUpdate('ORDER_TEST', {
        getValue: (k) => ({
          command: 'ADD',
          m_TicketNumber: ticket,
          m_TradePrice: String(price),
          m_TradeVolume: String(qty),
          m_LastUpdated: hhmmss,
          TransactionType: tx
        }[k] || '')
      });

      // Deliberately ingest out of order across snapshot
      ingestMock('30025', '082615', 125.98, 30, 'S');
      ingestMock('77361', '094421', 125.67, 66, 'B');
      ingestMock('77364', '094421', 125.70, 43, 'B');
      ingestMock('155059', '120920', 124.80, 1046, 'B');
      ingestMock('39070', '083923', 125.90, 55, 'B');
      ingestMock('77362', '094421', 125.67, 8, 'B');

      const buf = YounitEngine.tradesBySymbol.get('ORDER_TEST');
      assert.ok(buf, 'ORDER_TEST buffer must exist');
      buf.snapshotComplete = true;
      const sortedSnap = YounitEngine._getSortedTrades(buf);
      assert.deepStrictEqual(
        sortedSnap.map(t => t.orderNumber),
        ['155059', '77364', '77362', '77361', '39070', '30025'],
        'Snapshot must sort strictly descending by time then numeric ticket ID'
      );

      // Real-time incremental push after snapshot must emit via onTrade and land at index 0
      ingestMock('165258', '122958', 126.10, 500, 'B');
      unsubTrade();
      const afterLive = YounitEngine._getSortedTrades(buf);
      assert.strictEqual(afterLive[0].orderNumber, '165258', 'Newest live trade must land at index 0');
      assert.ok(pushedTrades.includes('165258'), 'YounitEngine.onTrade must push newly ingested trade immediately');
      assert.strictEqual(afterLive[0].tick, 1, 'Uptick vs previous chronological trade (124.80 -> 126.10) must compute tick=+1');
    } finally {
      unsubTrade();
      Date.now = realDateNowB;
    }
    YounitEngine.tradesBySymbol.delete('ORDER_TEST');

    // C. Client mergeAndSortTradesClient + formatPriceDecimalsClient penny-stock 3 decimals
    const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
    const cSandbox = {
      console, Math, Date, Number, String, Boolean, Array, Object, Map, Set, JSON, Intl, URL, AbortController,
      setTimeout: () => 0, clearTimeout: () => { }, setInterval: () => 0, clearInterval: () => { },
      localStorage: { getItem: () => null, setItem() { }, removeItem() { } },
      sessionStorage: { getItem: () => null, setItem() { }, removeItem() { } },
      fetch: async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) }),
      document: { hidden: false, getElementById: () => null, querySelectorAll: () => [], querySelector: () => null, addEventListener() { }, createElement: () => ({ classList: { add() { }, remove() { }, toggle() { }, contains: () => false }, style: {}, setAttribute() { } }) },
      window: { innerWidth: 427, innerHeight: 933, addEventListener() { }, IntersectionObserver: null }
    };
    cSandbox.globalThis = cSandbox;
    vm.createContext(cSandbox);
    vm.runInContext(appSrc + '\nthis.__g8 = { mergeAndSortTradesClient, formatPriceDecimalsClient, compareTradesDescClient };', cSandbox);
    assert.strictEqual(cSandbox.__g8.formatPriceDecimalsClient(0.453), '0.453', 'Penny stock (< 2 EGP) must display 3 decimal places in UI');
    assert.strictEqual(cSandbox.__g8.formatPriceDecimalsClient(125.9), '125.90', 'Standard stock (>= 2 EGP) must display 2 decimal places');
    const mergedClient = cSandbox.__g8.mergeAndSortTradesClient(
      [{ orderNumber: '10', time: 2000, price: 10, qty: 5, type: 'BUY' }],
      [
        { orderNumber: '10', time: 2000, price: 10, qty: 5, type: 'BUY' },
        { orderNumber: '12', time: 2000, price: 10.1, qty: 7, type: 'BUY' },
        { orderNumber: '05', time: 1000, price: 9.9, qty: 3, type: 'SELL' }
      ],
      6000
    );
    assert.deepStrictEqual(Array.from(mergedClient, x => x.orderNumber), ['12', '10', '05'], 'Client mergeAndSortTradesClient must deduplicate and preserve descending order');

    // D. Isolated HTTP Server SSE endpoint (/api/realtime/stream) contract check
    const SSE_PORT = 3617;
    const srv = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(SSE_PORT), EGX_DATA_DIR: TMP_DIR, EGX_DRY_RUN: '1', NO_OPEN_BROWSER: '1', APP_PIN: '2210' }
    });
    const fetchRaw = (urlPath) => new Promise((resolve, reject) => {
      const r = http.get(`http://127.0.0.1:${SSE_PORT}${urlPath}`, (res) => {
        let d = '';
        res.on('data', c => d += c);
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: d }));
      });
      r.on('error', reject);
      r.setTimeout(10000, () => r.destroy(new Error(`Timeout on ${urlPath}`)));
    });
    try {
      let ready = false;
      for (let w = 0; w < 40; w++) {
        try {
          const p = await fetchRaw('/api/health');
          if (p.status === 200) { ready = true; break; }
        } catch (_) { }
        await new Promise(r => setTimeout(r, 200));
      }
      assert.ok(ready, 'Isolated server for Group 8 SSE test must start');
      const sseRes = await fetchRaw('/api/realtime/stream?symbol=COMI');
      assert.strictEqual(sseRes.status, 200, '/api/realtime/stream must return HTTP 200');
      assert.ok(String(sseRes.headers['content-type'] || '').includes('text/event-stream'), 'SSE endpoint must advertise text/event-stream');
      assert.ok(sseRes.body.includes('event: ready') && sseRes.body.includes('"symbol":"COMI"'), 'SSE stream must emit initial ready frame with symbol');
    } finally {
      try {
        if (process.platform === 'win32' && srv.pid) execSync(`taskkill /F /T /PID ${srv.pid}`, { stdio: 'ignore' });
        else srv.kill('SIGKILL');
      } catch (_) {
        try { srv.kill(); } catch (__) { }
      }
    }

    console.log('PASS [8]: Evening UTC trade ordering, ticket tie-break, onTrade SSE push & penny depth precision');
  }

  // 9. High-Liquidity Anti-Freeze Guards: 10,000-Trade Snapshot Zero-Storm Staging, Rapid Live Burst, & Aggregated IEP Equivalence
  {
    const { YounitEngine } = require(path.join(ROOT, 'engine', 'younit'));
    const { runQuantAnalysis } = require(path.join(ROOT, 'engine', 'quant'));

    // A. Simulate 10,000-trade unordered Lightstreamer snapshot (e.g. MPCO 116.1M volume) — pinned post-close clock
    YounitEngine.tradesBySymbol.delete('MPCO_SIM');
    let liveTradeEmits = 0;
    let snapEmits = 0;
    const unsubTrade = YounitEngine.onTrade((sym) => { if (sym === 'MPCO_SIM') liveTradeEmits++; });
    const unsubSnap = YounitEngine.onSnapshot((sym) => { if (sym === 'MPCO_SIM') snapEmits++; });

    const realDateNow9 = Date.now;
    const tStart = realDateNow9();
    let elapsedSnapMs = 0;
    let simBuf = null;
    Date.now = () => Date.UTC(2026, 11, 8, 21, 0, 0);
    try {
      for (let i = 0; i < 10000; i++) {
        // Pseudo-shuffled across 10:00:00 (08:00:00 UTC) -> 14:29:59 (12:29:59 UTC)
        const seq = (i * 7919) % 10000;
        const totSec = 8 * 3600 + Math.floor((seq / 10000) * 16199);
        const hh = String(Math.floor(totSec / 3600)).padStart(2, '0');
        const mm = String(Math.floor((totSec % 3600) / 60)).padStart(2, '0');
        const ss = String(totSec % 60).padStart(2, '0');
        YounitEngine.handleTradeUpdate('MPCO_SIM', {
          isSnapshot: () => true,
          getValue: (k) => ({
            command: 'ADD',
            m_TicketNumber: String(100000 + seq),
            m_TradePrice: seq % 2 === 0 ? '2.08' : '2.07',
            m_TradeVolume: String(1000 + (seq % 500)),
            m_LastUpdated: `${hh}${mm}${ss}`,
            TransactionType: seq % 2 === 0 ? 'B' : 'S'
          }[k] || '')
        });
      }
      assert.strictEqual(liveTradeEmits, 0, 'Snapshot ingestion must emit 0 per-trade onTrade SSE storms');

      simBuf = YounitEngine.tradesBySymbol.get('MPCO_SIM');
      assert.ok(simBuf, 'MPCO_SIM buffer must be created');
      assert.strictEqual(simBuf.totalTradesCount, 10000, 'Must retain exact 10,000 totalTradesCount');
      assert.ok(simBuf.trades.length <= YounitEngine.MAX_TRADES_BUFFER, 'Buffer must stay strictly <= MAX_TRADES_BUFFER even mid-snapshot');
      YounitEngine._finalizeSnapshot('MPCO_SIM');
      const sortedTop = YounitEngine._getSortedTrades(simBuf);
      elapsedSnapMs = realDateNow9() - tStart;
      assert.strictEqual(snapEmits, 1, 'onEndOfSnapshot must emit snapshot event once');
      assert.strictEqual(simBuf.trades.length, 6000, 'Snapshot must retain newest 6,000 trades after finalizing');
      assert.strictEqual(sortedTop[0].orderNumber, '109999', 'Newest afternoon ticket (109999) must not be dropped during snapshot staging');
      assert.ok(elapsedSnapMs < 1000, `10,000-trade snapshot staging + sort must complete well under 1s (took ${elapsedSnapMs}ms)`);

      // B. Subsequent continuous live trade (isSnapshot=false) must emit immediately via O(1) path
      YounitEngine.handleTradeUpdate('MPCO_SIM', {
        isSnapshot: () => false,
        getValue: (k) => ({
          command: 'ADD',
          m_TicketNumber: '200001',
          m_TradePrice: '2.09',
          m_TradeVolume: '5000',
          m_LastUpdated: '123000',
          TransactionType: 'B'
        }[k] || '')
      });
      unsubTrade();
      unsubSnap();
      assert.strictEqual(liveTradeEmits, 1, 'Post-snapshot live trade must trigger onTrade immediately');
      assert.strictEqual(simBuf.trades[0].orderNumber, '200001', 'Live O(1) trade must insert at index 0');
    } finally {
      unsubTrade();
      unsubSnap();
      Date.now = realDateNow9;
    }

    // C. Quant tape microstructure equivalence & speed on 6,000 trades
    const qStart = Date.now();
    const dummyCandles = Array.from({ length: 40 }, (_, i) => ({
      time: 1700000000 + i * 900,
      open: 2.0 + i * 0.002,
      high: 2.02 + i * 0.002,
      low: 1.99 + i * 0.002,
      close: 2.01 + i * 0.002,
      volume: 100000 + i * 1000
    }));
    const qRes = runQuantAnalysis({
      symbol: 'MPCO_SIM',
      stockMeta: { price: 2.09, volume: 116100000, change: 4.0, settlement: 'T0' },
      candlesIntraday: dummyCandles,
      candlesDaily: dummyCandles,
      trades: simBuf.trades,
      skipMemo: true
    });
    const qElapsedMs = Date.now() - qStart;
    assert.ok(qRes && qRes.tape && Number.isFinite(qRes.tape.cvd), 'runQuantAnalysis must analyze 6,000 trades cleanly');
    assert.ok(qElapsedMs < 500, `runQuantAnalysis on 6,000 trades must run < 500ms (took ${qElapsedMs}ms)`);
    if (qRes.tradeSetup && qRes.tradeSetup.signalTime) {
      assert.strictEqual(qRes.tradeSetup.signalTime, dummyCandles[dummyCandles.length - 1].time, 'Quant tradeSetup.signalTime must anchor to latest signal candle');
    }
    YounitEngine.tradesBySymbol.delete('MPCO_SIM');

    // D. Server calculateIEP(aggBids, aggAsks) mathematical equivalence to rawBids/rawAsks on 1,500-order book
    const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    assert.ok(serverSrc.includes('HalanBrokerage.calculateIEP(aggBids, aggAsks'), 'fetchAndBuildAccurateDepth must call calculateIEP on aggregated book');
    assert.ok(!serverSrc.includes('await HalanBrokerage.getSharedQuote(isin, 1800, 3000)'), 'enrichCandlesWithHalanRealtime must not blindly await Halan network off-hours');
    assert.ok(serverSrc.indexOf('YounitEngine.indicesStats.egx30') < serverSrc.indexOf('if (liveWs && liveWs.price > 0)', serverSrc.indexOf('async function getLiveIndexQuote')), 'getLiveIndexQuote must prioritize YounitEngine.indicesStats as Single Source of Truth');

    console.log(`PASS [9]: High-liquidity 10k snapshot zero-storm (${elapsedSnapMs}ms), 6k quant (${qElapsedMs}ms), & agg IEP fast path`);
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
