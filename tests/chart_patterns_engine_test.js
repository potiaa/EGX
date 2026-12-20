const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const PatternEngine = require(path.join(ROOT, 'public', 'chart-patterns.js'));

function makeFlatBars(count, basePrice = 50, startSec = 1764000000, stepSec = 86400, vol = 100000) {
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push({
      time: startSec + i * stepSec,
      open: basePrice,
      high: Number((basePrice + 0.4).toFixed(2)),
      low: Number((basePrice - 0.4).toFixed(2)),
      close: basePrice,
      volume: vol
    });
  }
  return out;
}

function testPriceActionPatterns() {
  // 1. ابتلاعية شرائية + مطرقة + نجمة الصباح بعد اتجاه هابط
  const bullCandles = [];
  const t0 = 1760000000;
  for (let i = 0; i < 20; i++) {
    const p = 60 - i * 0.6;
    bullCandles.push({ time: t0 + i * 300, open: p + 0.4, high: p + 0.6, low: p - 0.2, close: p, volume: 120000 });
  }
  // مطرقة عند 20
  bullCandles.push({ time: t0 + 20 * 300, open: 48.1, high: 48.2, low: 45.0, close: 48.0, volume: 220000 });
  // هبوط خفيف ثم ابتلاعية شرائية
  bullCandles.push({ time: t0 + 21 * 300, open: 48.2, high: 48.3, low: 47.4, close: 47.5, volume: 110000 });
  bullCandles.push({ time: t0 + 22 * 300, open: 47.4, high: 49.4, low: 47.3, close: 49.2, volume: 280000 });

  const bullFound = PatternEngine.detectPriceActionPatterns(bullCandles, { sensitivity: 'balanced', maxPatterns: 15, requireContext: true });
  const codesBull = bullFound.map(p => p.code);
  assert.ok(codesBull.includes('HAMMER'), `Expected HAMMER in ${JSON.stringify(codesBull)}`);
  assert.ok(codesBull.includes('BULLISH_ENGULFING'), `Expected BULLISH_ENGULFING in ${JSON.stringify(codesBull)}`);

  // 2. نجمة الصباح
  const mStarCandles = [];
  for (let i = 0; i < 18; i++) {
    const p = 40 - i * 0.5;
    mStarCandles.push({ time: t0 + i * 900, open: p + 0.35, high: p + 0.5, low: p - 0.15, close: p, volume: 100000 });
  }
  mStarCandles.push({ time: t0 + 18 * 900, open: 31.2, high: 31.3, low: 29.1, close: 29.2, volume: 180000 });
  mStarCandles.push({ time: t0 + 19 * 900, open: 29.0, high: 29.3, low: 28.8, close: 29.1, volume: 90000 });
  mStarCandles.push({ time: t0 + 20 * 900, open: 29.2, high: 31.5, low: 29.1, close: 31.3, volume: 260000 });
  const mStarRes = PatternEngine.detectPriceActionPatterns(mStarCandles, { sensitivity: 'balanced' });
  assert.ok(mStarRes.some(p => p.code === 'MORNING_STAR'), 'Expected MORNING_STAR detection');

  // 3. نجمة المساء + شهاب + ابتلاعية بيعية بعد اتجاه صاعد
  const bearCandles = [];
  for (let i = 0; i < 20; i++) {
    const p = 30 + i * 0.6;
    bearCandles.push({ time: t0 + i * 300, open: p - 0.4, high: p + 0.2, low: p - 0.6, close: p, volume: 110000 });
  }
  bearCandles.push({ time: t0 + 20 * 300, open: 42.1, high: 45.4, low: 41.9, close: 42.0, volume: 210000 }); // شهاب
  bearCandles.push({ time: t0 + 21 * 300, open: 41.8, high: 42.8, low: 41.7, close: 42.7, volume: 100000 });
  bearCandles.push({ time: t0 + 22 * 300, open: 42.9, high: 43.0, low: 40.7, close: 40.9, volume: 290000 }); // ابتلاعية بيعية
  const bearFound = PatternEngine.detectPriceActionPatterns(bearCandles, { sensitivity: 'balanced', sideMode: 'Bear' });
  assert.ok(bearFound.every(p => p.dir === 'bear'), 'sideMode=Bear must only return bearish patterns');
  assert.ok(bearFound.some(p => p.code === 'SHOOTING_STAR'), 'Expected SHOOTING_STAR');
  assert.ok(bearFound.some(p => p.code === 'BEARISH_ENGULFING'), 'Expected BEARISH_ENGULFING');

  // 4. نجمة المساء + الجنود الثلاثة
  const eStarCandles = [];
  for (let i = 0; i < 18; i++) {
    const p = 20 + i * 0.5;
    eStarCandles.push({ time: t0 + i * 86400, open: p - 0.35, high: p + 0.15, low: p - 0.45, close: p, volume: 100000 });
  }
  eStarCandles.push({ time: t0 + 18 * 86400, open: 29.0, high: 31.2, low: 28.9, close: 31.0, volume: 150000 });
  eStarCandles.push({ time: t0 + 19 * 86400, open: 31.1, high: 31.4, low: 30.9, close: 31.2, volume: 90000 });
  eStarCandles.push({ time: t0 + 20 * 86400, open: 31.0, high: 31.1, low: 28.6, close: 28.8, volume: 250000 });
  const eStarRes = PatternEngine.detectPriceActionPatterns(eStarCandles, { sensitivity: 'balanced' });
  assert.ok(eStarRes.some(p => p.code === 'EVENING_STAR'), 'Expected EVENING_STAR detection');

  const soldiers = makeFlatBars(15, 25);
  soldiers.push({ time: soldiers[14].time + 86400, open: 25.0, high: 26.6, low: 24.9, close: 26.4, volume: 180000 });
  soldiers.push({ time: soldiers[14].time + 2 * 86400, open: 26.0, high: 28.0, low: 25.9, close: 27.8, volume: 210000 });
  soldiers.push({ time: soldiers[14].time + 3 * 86400, open: 27.4, high: 29.6, low: 27.3, close: 29.4, volume: 260000 });
  const solRes = PatternEngine.detectPriceActionPatterns(soldiers, { sensitivity: 'wide', requireContext: false });
  assert.ok(solRes.some(p => p.code === 'THREE_WHITE_SOLDIERS'), 'Expected THREE_WHITE_SOLDIERS');
}

function buildPatternFromAnchors(anchors, totalBars, stepSec = 86400) {
  const out = [];
  const t0 = 1760000000;
  for (let i = 0; i < totalBars; i++) {
    let price = anchors[0].price;
    for (let k = 0; k < anchors.length - 1; k++) {
      const a = anchors[k];
      const b = anchors[k + 1];
      if (i >= a.idx && i <= b.idx) {
        const frac = (b.idx === a.idx) ? 1 : (i - a.idx) / (b.idx - a.idx);
        price = a.price + (b.price - a.price) * frac;
        break;
      } else if (i > b.idx) {
        price = b.price;
      }
    }
    const prev = i > 0 ? out[i - 1].close : price;
    out.push({
      time: t0 + i * stepSec,
      open: Number(prev.toFixed(2)),
      high: Number((Math.max(prev, price) + 0.35).toFixed(2)),
      low: Number((Math.min(prev, price) - 0.35).toFixed(2)),
      close: Number(price.toFixed(2)),
      volume: 150000
    });
  }
  return out;
}

function testClassicalPatterns() {
  // 1. رأس وكتفين هابط + اختراق خط العنق + التحقق من المستهدف
  const hsBars = buildPatternFromAnchors([
    { idx: 0, price: 42 },
    { idx: 8, price: 54 },   // LS
    { idx: 16, price: 46 },  // N1
    { idx: 25, price: 62 },  // Head
    { idx: 34, price: 46 },  // N2
    { idx: 42, price: 54.5 },// RS
    { idx: 49, price: 44.0 } // Breakout below neckline 46 -> target ~ 46 - (62 - 46) = 30
  ], 50);
  const hsRes = PatternEngine.detectClassicalPatterns(hsBars, { sensitivity: 'balanced', maxPatterns: 3 });
  const hs = hsRes.find(p => p.code === 'HEAD_AND_SHOULDERS');
  assert.ok(hs, `Expected HEAD_AND_SHOULDERS, got ${JSON.stringify(hsRes.map(x => x.code))}`);
  assert.strictEqual(hs.dir, 'bear');
  assert.strictEqual(hs.status, 'BREAKOUT');
  assert.ok(hs.targetPrice < hs.breakoutPrice && hs.targetPrice <= 33 && hs.targetPrice >= 27, `Unexpected H&S targetPrice ${hs.targetPrice}`);

  // 2. رأس وكتفين مقلوب صاعد
  const ihsBars = buildPatternFromAnchors([
    { idx: 0, price: 60 },
    { idx: 8, price: 48 },   // LS
    { idx: 16, price: 56 },  // N1
    { idx: 25, price: 40 },  // Head
    { idx: 34, price: 56 },  // N2
    { idx: 42, price: 47.5 },// RS
    { idx: 48, price: 58.0 } // Breakout above 56 -> target ~ 56 + 16 = 72
  ], 49);
  const ihsRes = PatternEngine.detectClassicalPatterns(ihsBars, { sensitivity: 'balanced', maxPatterns: 3 });
  const ihs = ihsRes.find(p => p.code === 'INVERSE_HEAD_AND_SHOULDERS');
  assert.ok(ihs, `Expected INVERSE_HEAD_AND_SHOULDERS, got ${JSON.stringify(ihsRes.map(x => x.code))}`);
  assert.strictEqual(ihs.dir, 'bull');
  assert.ok(ihs.targetPrice > ihs.breakoutPrice && ihs.targetPrice >= 69, `Unexpected Inv H&S targetPrice ${ihs.targetPrice}`);

  // 3. كوب وعروة (Cup & Handle) + المستهدف الدقيق
  const cupBars = buildPatternFromAnchors([
    { idx: 0, price: 45 },
    { idx: 8, price: 60 },   // Left Rim
    { idx: 16, price: 52 },
    { idx: 24, price: 48 },  // Cup Bottom (depth = 12)
    { idx: 32, price: 52 },
    { idx: 40, price: 60 },  // Right Rim
    { idx: 44, price: 56.5 },// Handle Low
    { idx: 48, price: 61.5 } // Breakout above 60 -> target ~ 72
  ], 49);
  const cupRes = PatternEngine.detectClassicalPatterns(cupBars, { sensitivity: 'balanced', maxPatterns: 3 });
  const cup = cupRes.find(p => p.code === 'CUP_AND_HANDLE');
  assert.ok(cup, `Expected CUP_AND_HANDLE, got ${JSON.stringify(cupRes.map(x => x.code))}`);
  assert.strictEqual(cup.dir, 'bull');
  assert.ok(cup.targetPrice >= 70 && cup.targetPrice <= 75, `Unexpected Cup targetPrice ${cup.targetPrice}`);

  // 4. قاع مزدوج + مثلث صاعد + علم صاعد
  const dblBotBars = buildPatternFromAnchors([
    { idx: 0, price: 55 },
    { idx: 8, price: 42 },
    { idx: 16, price: 51 },
    { idx: 24, price: 42.2 },
    { idx: 30, price: 53 }
  ], 31, 900); // فريم 15 دقيقة
  const dblRes = PatternEngine.detectClassicalPatterns(dblBotBars, { sensitivity: 'balanced', maxPatterns: 3 });
  const dbl = dblRes.find(p => p.code === 'DOUBLE_BOTTOM');
  assert.ok(dbl, `Expected DOUBLE_BOTTOM on 15m timeframe, got ${JSON.stringify(dblRes.map(x => x.code))}`);
  assert.ok(dbl.targetPrice >= 58, `Unexpected Double Bottom target ${dbl.targetPrice}`);

  const ascTriBars = buildPatternFromAnchors([
    { idx: 0, price: 45 },
    { idx: 7, price: 60 },   // H1
    { idx: 14, price: 50 },  // L1
    { idx: 21, price: 60 },  // H2
    { idx: 28, price: 55 },  // L2
    { idx: 33, price: 62 }   // Breakout
  ], 34, 300); // فريم 5 دقائق
  const triRes = PatternEngine.detectClassicalPatterns(ascTriBars, { sensitivity: 'wide', maxPatterns: 3 });
  assert.ok(triRes.some(p => p.code === 'ASCENDING_TRIANGLE' || p.code === 'SYMMETRICAL_TRIANGLE'), `Expected Triangle on 5m, got ${JSON.stringify(triRes.map(x => x.code))}`);

  const bullFlagBars = buildPatternFromAnchors([
    { idx: 0, price: 40 },
    { idx: 2, price: 40 },
    { idx: 8, price: 54 },   // Pole (+14)
    { idx: 12, price: 50.5 },// Flag pullback
    { idx: 15, price: 49.5 },
    { idx: 17, price: 55.2 } // Breakout
  ], 18, 60); // فريم الدقيقة / SESSION
  const flagRes = PatternEngine.detectClassicalPatterns(bullFlagBars, { sensitivity: 'balanced', maxPatterns: 3 });
  const bFlag = flagRes.find(p => p.code === 'BULL_FLAG');
  assert.ok(bFlag, `Expected BULL_FLAG on 1m/SESSION, got ${JSON.stringify(flagRes.map(x => x.code))}`);
  assert.ok(bFlag.targetPrice >= 62, `Unexpected Bull Flag target ${bFlag.targetPrice}`);
}

function testChartEngineIntegration() {
  const storage = { egx_active_indicators: JSON.stringify({ rsi: true, volume: true }) };
  const fakeWindow = {
    innerWidth: 427,
    innerHeight: 933,
    EGXPatternEngine: PatternEngine,
    addEventListener: () => {}
  };
  const fakeHudEl = {
    innerHTML: '',
    _cls: new Set(['hidden']),
    classList: {
      add: (c) => fakeHudEl._cls.add(c),
      remove: (c) => fakeHudEl._cls.delete(c),
      toggle: (c, f) => { if (f) fakeHudEl._cls.add(c); else fakeHudEl._cls.delete(c); },
      contains: (c) => fakeHudEl._cls.has(c)
    },
    querySelectorAll: () => []
  };
  const fakeElements = {
    ind_m_vip_price_action: { checked: false },
    ind_m_vip_chart_patterns: { checked: false },
    btnMoreTogglePriceAction: { classList: { toggle: () => {} } },
    btnMoreToggleChartPatterns: { classList: { toggle: () => {} } },
    chartOverlaysHud: fakeHudEl
  };
  const ctx = {
    window: fakeWindow,
    globalThis: fakeWindow,
    EGXPatternEngine: PatternEngine,
    localStorage: {
      getItem: (k) => (k in storage ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
      removeItem: (k) => { delete storage[k]; }
    },
    document: {
      getElementById: (id) => fakeElements[id] || null,
      createElement: () => ({ getContext: () => null }),
      addEventListener: () => {}
    },
    Intl, Date, Math, Number, String, Array, Object, Set, Map, JSON,
    Float64Array, Int32Array,
    requestAnimationFrame: (fn) => fn(),
    cancelAnimationFrame: () => {},
    console
  };
  vm.createContext(ctx);
  const src = fs.readFileSync(path.join(ROOT, 'public', 'chart-engine.js'), 'utf8');
  vm.runInContext(src, ctx);

  const engine = ctx.window.CustomChartEngine;
  assert.ok(engine, 'CustomChartEngine must load');

  // التأكد من إضافة المؤشرين مع بقاء الحالة الافتراضية مخفية (false)
  assert.strictEqual(engine.activeIndicators.vip_price_action, false);
  assert.strictEqual(engine.activeIndicators.vip_chart_patterns, false);
  const cat = engine.getAllIndicatorsCatalog();
  assert.ok(cat.some(x => x.key === 'vip_price_action' && x.isVip), 'Catalog must include vip_price_action');
  assert.ok(cat.some(x => x.key === 'vip_chart_patterns' && x.isVip), 'Catalog must include vip_chart_patterns');

  // تفعيل المؤشرين والتحقق من حفظ الحالة ورسمها على الطبقة الخلفية بدون fillRect على الأمامية
  const cupBars = buildPatternFromAnchors([
    { idx: 0, price: 45 },
    { idx: 8, price: 60 },
    { idx: 16, price: 52 },
    { idx: 24, price: 48 },
    { idx: 32, price: 52 },
    { idx: 40, price: 60 },
    { idx: 44, price: 56.5 },
    { idx: 48, price: 61.5 }
  ], 49);
  // إضافة مطرقة واضحة في نهاية الشموع
  cupBars.push({ time: cupBars[cupBars.length - 1].time + 86400, open: 61.2, high: 61.3, low: 59.0, close: 61.15, volume: 320000 });

  engine.activeInterval = 'D';
  engine.currentSymbol = 'COMI';
  engine.candlesData = cupBars;
  const mkDummySeries = () => ({ setData: () => {}, update: () => {}, applyOptions: () => {}, createPriceLine: () => ({}), removePriceLine: () => {} });
  engine.candleSeries = Object.assign(mkDummySeries(), {
    priceToCoordinate: (p) => 380 - ((Number(p) - 42) / 36) * 320,
    coordinateToPrice: (y) => 42 + ((380 - y) / 320) * 36
  });
  engine.volumeSeries = mkDummySeries();
  engine.mainChart = {
    priceScale: () => ({ width: () => 56 }),
    addLineSeries: () => mkDummySeries(),
    addHistogramSeries: () => mkDummySeries(),
    removeSeries: () => {},
    timeScale: () => ({
      logicalToCoordinate: (idx) => 30 + idx * 14,
      timeToCoordinate: (t) => 30,
      getVisibleLogicalRange: () => ({ from: 0, to: cupBars.length - 1 })
    })
  };
  engine.subChart = {
    addLineSeries: () => mkDummySeries(),
    addHistogramSeries: () => mkDummySeries(),
    removeSeries: () => {}
  };
  engine.setIndicatorState('vip_price_action', true);
  engine.setIndicatorState('vip_chart_patterns', true);
  assert.strictEqual(fakeElements.ind_m_vip_price_action.checked, true);
  assert.strictEqual(fakeElements.ind_m_vip_chart_patterns.checked, true);

  let bgFills = 0;
  let fgFillRects = 0;
  let fgStrokeRects = 0;
  const fgTexts = [];
  const mkSpy = (onFillRect, onStrokeRect, onText) => new Proxy({
    measureText: (t) => ({ width: String(t || '').length * 6 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    fillRect: onFillRect || (() => {}),
    strokeRect: onStrokeRect || (() => {}),
    fillText: onText || (() => {})
  }, {
    get(target, prop) { return (prop in target) ? target[prop] : () => {}; }
  });

  const bgSpy = mkSpy(() => { bgFills++; }, () => {});
  const fgSpy = mkSpy(() => { fgFillRects++; }, () => { fgStrokeRects++; }, (txt) => fgTexts.push(String(txt)));
  engine.activeTradeSetup = null;
  engine.showTradeSetupOverlay = false;
  engine.drawVipOverlays(fgSpy, 415, 420, bgSpy);

  assert.ok(bgFills > 0, 'Classical pattern target/shading must draw on behind-candles bgCtx');
  assert.strictEqual(fgFillRects, 0, 'Patterns overlay must NOT call fillRect on foreground ctx');
  assert.strictEqual(fgStrokeRects, 0, 'Patterns overlay must NOT call strokeRect on foreground ctx');
  assert.ok(fgTexts.some(t => t.includes('🎯')), 'Classical pattern target capsule must render on fgCtx');
  assert.ok(!fakeHudEl.classList.contains('hidden'), 'chartOverlaysHud must become visible when overlays are active');
  assert.ok(fakeHudEl.innerHTML.includes('P1') && fakeHudEl.innerHTML.includes('كسر'), 'chartOverlaysHud must keep full classical pattern info');

  // التحقق من منع تداخل الكبسولات مع الشموع ومع بعضها البعض عند تفعيل السيولة والنماذج وأنماط الشموع معاً
  const env = engine._buildCandleObstacleMap(cupBars, engine.mainChart.timeScale(), engine.candleSeries, 415, 420, 353);
  assert.strictEqual(env.hasCandles, true, 'Obstacle map must detect visible candles');
  const blockedRect = { x1: 100, y1: 240, x2: 180, y2: 310 };
  assert.strictEqual(engine._rectHitsCandles(blockedRect, env, 1), true, 'Rect over candle body must register collision');
  const skyRect = { x1: 100, y1: 90, x2: 180, y2: 112 };
  assert.strictEqual(engine._rectHitsCandles(skyRect, env, 1), false, 'Rect in empty sky must NOT register collision');

  // تفعيل السيولة مع النماذج وأنماط الشموع معاً والتأكد من حفظ كل المعلومات في الشريط السفلي بدون تغطية
  const prevLogToCoord = engine.mainChart.timeScale;
  engine.mainChart.timeScale = () => ({
    logicalToCoordinate: (idx) => 10 + idx * 6.5,
    timeToCoordinate: () => 10,
    getVisibleLogicalRange: () => ({ from: 0, to: cupBars.length - 1 })
  });
  engine.setIndicatorState('vip_liquidity', true);
  fgTexts.length = 0;
  engine.drawVipOverlays(fgSpy, 415, 420, bgSpy);
  assert.ok(fakeHudEl.innerHTML.includes('L1') && fakeHudEl.innerHTML.includes('Δ'), 'chartOverlaysHud must display Liquidity Zone delta & ratio even when canvas is crowded');
  assert.ok(fakeHudEl.innerHTML.includes('PA1'), 'chartOverlaysHud must preserve Price Action pattern info');
  engine.setIndicatorState('vip_liquidity', false);
  engine.mainChart.timeScale = prevLogToCoord;

  // إخفاء المؤشرين وتأكيد توقف الرسم وإخفاء الشريط السفلي تماماً (صفر ارتفاع)
  engine.setIndicatorState('vip_chart_patterns', false);
  engine.setIndicatorState('vip_price_action', false);
  bgFills = 0;
  fgTexts.length = 0;
  engine.drawVipOverlays(fgSpy, 415, 420, bgSpy);
  assert.strictEqual(bgFills, 0, 'Disabled pattern indicators must draw nothing');
  assert.strictEqual(fgTexts.length, 0, 'Disabled pattern indicators must emit zero labels');
  assert.ok(fakeHudEl.classList.contains('hidden'), 'chartOverlaysHud must hide when all overlays are disabled');
}

try {
  testPriceActionPatterns();
  testClassicalPatterns();
  testChartEngineIntegration();
  console.log('ALL_CHART_PATTERNS_TESTS_PASSED (3/3 groups)');
} catch (err) {
  console.error('CHART_PATTERNS_TEST_FAILED:', err);
  process.exit(1);
}
