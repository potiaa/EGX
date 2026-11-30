const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

console.log('=== Testing Mobile 2-Row OHLC Bar CSS & Touch/Volume Inspection ===');

const ROOT = path.join(__dirname, '..');
const cssCode = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');
const chartCode = fs.readFileSync(path.join(ROOT, 'public', 'chart-engine.js'), 'utf8');

// 1. Verify Mobile CSS Rules (2-row layout, transparent bg, Row 1 + V visible)
const mobileStart = cssCode.indexOf('/* 2-Row Desktop-Matching Transparent OHLC Bar');
assert.ok(mobileStart !== -1, 'Missing mobile 2-row OHLC CSS section in style.css');
const mobileSection = cssCode.slice(mobileStart, mobileStart + 4200);

assert.ok(mobileSection.includes('flex-direction: column !important'), 'Mobile .ohlc-items-wrap must stack Row 1 & Row 2 vertically');
assert.ok(mobileSection.includes('background: transparent !important'), 'Mobile .lw-ohlc-bar must have transparent background');
assert.ok(mobileSection.includes('html body .ohlc-sym-title') && mobileSection.includes('display: inline-block !important'), 'Mobile .ohlc-sym-title must be visible');
assert.ok(mobileSection.includes('html body .ohlc-sym-tf') && mobileSection.includes('display: inline !important'), 'Mobile .ohlc-sym-tf must be visible');
assert.ok(mobileSection.includes('html body .ohlc-sym-market') && mobileSection.includes('display: inline !important'), 'Mobile .ohlc-sym-market must be visible');
assert.ok(mobileSection.includes('html body .ohlc-pill-v') && mobileSection.includes('display: inline-flex !important'), 'Mobile .ohlc-pill-v (V volume) must stay visible');
assert.ok(!/ohlc-sym-title,\s*html body \.ohlc-sym-dot[\s\S]{0,120}display:\s*none/i.test(mobileSection), 'Mobile must NOT hide Row 1 stock title/tf/market');
assert.ok(cssCode.includes('@media (max-width: 384px)'), 'Compact 384px fallback rule must exist so Row 2 never overflows narrow phones');
console.log('PASS: Mobile 2-row CSS layout & visibility rules verified.');

// 2. Verify ProChart touchstart, click, crosshair, setData & live tick intraday volume delta in isolated VM
const barEl = { id: 'lwOhlcBar', className: 'lw-ohlc-bar', innerHTML: '' };
const touchHandlers = {};
const mainEl = {
  clientWidth: 378,
  clientHeight: 400,
  firstChild: null,
  insertBefore() {},
  getBoundingClientRect: () => ({ left: 6, top: 100 }),
  addEventListener: (ev, fn) => { touchHandlers[ev] = fn; }
};

let crosshairCb = null;
let clickCb = null;
let setCrosshairCalls = 0;
let clearCrosshairCalls = 0;
let volumeSeriesUpdates = [];

const sandbox = {
  window: { innerWidth: 390, addEventListener() {} },
  document: {
    getElementById: (id) => {
      if (id === 'lwOhlcBar') return barEl;
      if (id === 'tvCanvasOverlay') return mainEl;
      if (id === 'lwMainChart') return mainEl;
      return null;
    },
    createElement: () => ({ id: '', className: '', innerHTML: '', style: {} })
  },
  navigator: {},
  localStorage: { getItem: () => null, setItem: () => {} },
  requestAnimationFrame: (fn) => 0,
  cancelAnimationFrame: () => {},
  allStocks: [{ symbol: 'ETEL', nameAr: 'المصرية للاتصالات', logoUrl: 'https://s3-symbol-logo.tradingview.com/telecom-egypt.svg' }],
  findStockMetaClient: () => ({ symbol: 'ETEL', nameAr: 'المصرية للاتصالات', logoUrl: 'https://s3-symbol-logo.tradingview.com/telecom-egypt.svg' }),
  console,
  Math,
  Date,
  Intl,
  Map,
  Set,
  Number,
  String,
  Boolean,
  Array,
  Object,
  JSON
};
vm.createContext(sandbox);
// Extract CustomChartEngine object definition cleanly before trailing window binding
const engineIdx = chartCode.indexOf('const CustomChartEngine = {');
assert.ok(engineIdx !== -1, 'Could not locate const CustomChartEngine = {');
const endMarker = '\nwindow.CustomChartEngine = CustomChartEngine;';
const endIdx = chartCode.indexOf(endMarker, engineIdx);
const engineSrc = chartCode.slice(engineIdx, endIdx !== -1 ? endIdx : chartCode.length) + '\nthis.CustomChartEngine = CustomChartEngine;';
vm.runInContext(engineSrc, sandbox);

const chart = sandbox.CustomChartEngine;
assert.ok(typeof chart.resolveCandleAtTouchOrCrosshair === 'function', 'CustomChartEngine must expose resolveCandleAtTouchOrCrosshair');

// Wire minimal chart mocks matching LightweightCharts API
chart.isInitialized = true;
chart.activeIndicators = { volume: false }; // Verify volume still appears even if histogram overlay is OFF!
chart.candleSeries = { update() {}, setData() {}, priceScale() { return { applyOptions() {} }; }, coordinateToPrice: () => 92.5 };
chart.volumeSeries = {
  update: (v) => volumeSeriesUpdates.push(v),
  setData() {},
  priceScale() { return { applyOptions() {} }; }
};
chart.subAnchorSeries = { setData() {}, update() {} };
chart.mainChart = {
  timeScale: () => ({
    options: () => ({ barSpacing: 10 }),
    applyOptions() {},
    coordinateToLogical: (x) => {
      if (x < 100) return 0;
      if (x < 200) return 1;
      if (x < 280) return 2;
      return 3; // beyond length -> empty rightOffset space
    }
  }),
  priceScale: () => ({ applyOptions() {} }),
  setCrosshairPosition: () => { setCrosshairCalls++; },
  clearCrosshairPosition: () => { clearCrosshairCalls++; },
  subscribeCrosshairMove: (fn) => { crosshairCb = fn; },
  subscribeClick: (fn) => { clickCb = fn; }
};
chart.resize = () => {};
chart.renderAllIndicators = () => {};
chart.updateWatermark = () => {};
chart.loadDrawings = () => {};
chart.updateIndicatorsLegend = () => {};
chart.updateIndicatorsForLiveTick = () => {};
chart.redrawCanvas = () => {};
chart.hidePriceScalePlus = () => {};
chart.updatePriceScalePlus = () => {};
chart.handleChartClick = () => {};
chart.isMarketSessionNow = () => true;
chart.getCairoPartsFrontend = () => ({ dateStr: '2026-11-30', hh: 12, mi: 10, minutesOfDay: 730 });
chart._setStatusOverlay = () => {};

const nowSec = Math.floor(Date.now() / 1000);
const bucketStart = Math.floor(nowSec / 300) * 300;
const sampleCandles = [
  { time: bucketStart - 600, open: 91.0, high: 91.8, low: 90.9, close: 91.5, volume: 125400 },
  { time: bucketStart - 300, open: 91.5, high: 92.4, low: 91.2, close: 92.2, volume: 48200 },
  { time: bucketStart, open: 92.2, high: 93.0, low: 92.0, close: 92.8, volume: 0 }
];
chart.setData(sampleCandles, true, '5', 'ETEL');
chart.renderLatestOhlc();

// Latest candle even with volume=0 on EGX stock must display V 0 and 5د timeframe + name
assert.ok(barEl.innerHTML.includes('المصرية للاتصالات'), 'Row 1 must include Arabic company name');
assert.ok(barEl.innerHTML.includes('5د'), 'Row 1 must include timeframe 5د');
assert.ok(barEl.innerHTML.includes('EGX'), 'Row 1 must include EGX');
assert.ok(barEl.innerHTML.includes('ohlc-pill-v') && barEl.innerHTML.includes('>0<'), 'Latest intraday 0-vol candle must render V 0');

// Simulate mobile touch on candle #0 (125.4K volume) & candle #1 (48.2K volume)
const hit0 = chart.resolveCandleAtTouchOrCrosshair(60, null, null);
assert.ok(hit0 && hit0.candle && hit0.volume === 125400, 'Touching x=60 must resolve candle #0 with volume=125400');
chart.isHoveringCandle = true;
chart.renderOhlc(hit0.candle, hit0.volume, hit0.time);
assert.ok(barEl.innerHTML.includes('125.4K'), 'OHLC bar must display 125.4K for touched candle #0');
assert.ok(barEl.innerHTML.includes('91.50'), 'OHLC bar must display close=91.50 for touched candle #0');

const hit1 = chart.resolveCandleAtTouchOrCrosshair(150, null, null);
assert.ok(hit1 && hit1.candle && hit1.volume === 48200, 'Touching x=150 must resolve candle #1 with volume=48200');
chart.renderOhlc(hit1.candle, hit1.volume, hit1.time);
assert.ok(barEl.innerHTML.includes('48.2K'), 'OHLC bar must display 48.2K for touched candle #1');

// Tapping empty space beyond latest candle resets back to latest
const hitEmpty = chart.resolveCandleAtTouchOrCrosshair(300, null, null);
assert.ok(hitEmpty && hitEmpty.resetToLatest === true, 'Tapping empty space past last candle must trigger resetToLatest');
chart.isHoveringCandle = false;
chart.renderLatestOhlc();

// Intraday live tick volume delta accumulation (signature: price, volume, high, low, symbol)
chart.activeIndicators.volume = true;
chart.updateLiveTick(92.85, 200000, null, null, 'ETEL');
chart.updateLiveTick(92.95, 203500, null, null, 'ETEL');
const updatedLast = chart.candlesData[chart.candlesData.length - 1];
assert.strictEqual(updatedLast.volume, 3500, 'Intraday live tick delta (203500 - 200000) must accumulate into current candle volume');
chart.renderLatestOhlc();
assert.ok(barEl.innerHTML.includes('3.5K'), 'Rendered latest intraday candle must show accumulated 3.5K volume');

console.log('PASS: ProChart candle touch/click volume lookup & intraday delta verified 100%!');
console.log('ALL MOBILE OHLC & TOUCH VOLUME TESTS PASSED!');
