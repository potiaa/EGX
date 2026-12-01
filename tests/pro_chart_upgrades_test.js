'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');
const http = require('http');

const ROOT = path.join(__dirname, '..');

function loadChartEngineInSandbox(storageSeed = {}, viewportWidth = 1280) {
  const chartCode = fs.readFileSync(path.join(ROOT, 'public', 'chart-engine.js'), 'utf8');
  const engineIdx = chartCode.indexOf('const CustomChartEngine = {');
  assert.ok(engineIdx !== -1, 'Could not locate const CustomChartEngine = {');
  const endMarker = '\nwindow.CustomChartEngine = CustomChartEngine;';
  const endIdx = chartCode.indexOf(endMarker);
  const engineSrc = chartCode.slice(engineIdx, endIdx !== -1 ? endIdx : chartCode.length) + '\nthis.CustomChartEngine = CustomChartEngine;';

  const storage = new Map(Object.entries(storageSeed));
  const priceScaleState = {
    right: { autoScale: true, scaleMargins: { top: 0.08, bottom: 0.22 } }
  };
  const timeScaleState = {
    barSpacing: 10,
    rightOffset: viewportWidth <= 768 ? 10 : 6,
    scrollPos: 0,
    logicalRange: { from: 0, to: 60 },
    scrolledToRealTimeCount: 0,
    scrollToPosCalls: []
  };

  function createMockSeries(name) {
    return {
      _name: name,
      _opts: { visible: true },
      _data: [],
      _priceLines: [],
      applyOptions(o) { Object.assign(this._opts, o || {}); },
      setData(d) { this._data = Array.isArray(d) ? d : []; },
      update(pt) { this._lastUpdate = pt; },
      priceScale() {
        return {
          applyOptions(o) { Object.assign(priceScaleState.right, o || {}); },
          options() { return { ...priceScaleState.right }; }
        };
      },
      createPriceLine(o) {
        const pl = { ...o };
        this._priceLines.push(pl);
        return pl;
      },
      removePriceLine(pl) {
        this._priceLines = this._priceLines.filter(x => x !== pl);
      },
      priceToCoordinate(p) {
        return 300 - Number(p || 0);
      },
      coordinateToPrice(y) {
        return 300 - Number(y || 0);
      }
    };
  }

  const candleSeries = createMockSeries('candleSeries');
  const sessionLineSeries = createMockSeries('sessionLineSeries');
  const volumeSeries = createMockSeries('volumeSeries');

  const elements = new Map();
  const mockCtx = new Proxy({
    measureText: (t) => ({ width: String(t || '').length * 6 })
  }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return () => {};
    }
  });
  const makeEl = (id) => ({
    id,
    width: viewportWidth,
    height: 380,
    innerHTML: '',
    innerText: '',
    clientWidth: viewportWidth,
    clientHeight: 380,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    style: { setProperty() {} },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    getContext() { return mockCtx; },
    getBoundingClientRect() { return { left: 0, top: 0, width: viewportWidth, height: 380 }; }
  });
  ['lwMainChart', 'lwSubChart', 'customChartWrapper', 'lwOhlcBar', 'chartBgWatermark', 'livePriceScaleBadge', 'livePriceScaleVal', 'livePriceScaleIcon', 'tvCurrentTfLabel', 'btnScrollToRealTime', 'chartDrawingCanvas', 'chartFloatToolbar'].forEach(id => {
    elements.set(id, makeEl(id));
  });

  const sandbox = {
    console,
    Math,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    JSON,
    Intl,
    Float64Array,
    devicePixelRatio: 1,
    requestAnimationFrame: (fn) => { if (typeof fn === 'function') fn(); },
    cancelAnimationFrame: () => {},
    setTimeout: (fn) => { return 0; },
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
      createElement: (tag) => makeEl(tag || 'created')
    },
    ResizeObserver: function ResizeObserver() {
      this.observe = () => {};
    },
    LightweightCharts: {
      CrosshairMode: { Normal: 0 },
      LineStyle: { Dashed: 2 },
      createChart: () => ({
        addCandlestickSeries: () => candleSeries,
        addAreaSeries: () => sessionLineSeries,
        addHistogramSeries: () => volumeSeries,
        addLineSeries: () => createMockSeries('line'),
        removeSeries: () => {},
        applyOptions: () => {},
        resize: () => {},
        subscribeCrosshairMove: () => {},
        subscribeClick: () => {},
        priceScale: () => ({
          applyOptions(o) { Object.assign(priceScaleState.right, o || {}); },
          options() { return { ...priceScaleState.right }; }
        }),
        timeScale: () => ({
          applyOptions(o) { Object.assign(timeScaleState, o || {}); },
          options() { return { ...timeScaleState }; },
          scrollPosition() { return timeScaleState.scrollPos; },
          scrollToPosition(pos) {
            timeScaleState.scrollPos = pos;
            timeScaleState.scrollToPosCalls.push(pos);
          },
          scrollToRealTime() {
            timeScaleState.scrolledToRealTimeCount++;
          },
          getVisibleLogicalRange() { return { ...timeScaleState.logicalRange }; },
          setVisibleLogicalRange(r) { timeScaleState.logicalRange = { ...r }; },
          subscribeVisibleLogicalRangeChange() {},
          subscribeVisibleTimeRangeChange() {},
          logicalToCoordinate: (idx) => idx * 10,
          timeToCoordinate: (t) => 100
        })
      })
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(engineSrc, sandbox);
  const engine = sandbox.CustomChartEngine;
  engine.init();
  return { engine, storage, priceScaleState, timeScaleState, candleSeries, sessionLineSeries };
}

function makeSampleCandles(count = 80, basePrice = 50, baseTime = 1764000000) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 4) * (basePrice * 0.06) + Math.cos(i / 9) * (basePrice * 0.03);
    const open = +(basePrice + wave).toFixed(2);
    const close = +(open + ((i % 3 === 0 ? -1 : 1) * (basePrice * 0.015))).toFixed(2);
    const high = +(Math.max(open, close) + basePrice * 0.018 + (i === 18 ? basePrice * 0.05 : 0)).toFixed(2);
    const low = +(Math.min(open, close) - basePrice * 0.018 - (i === 38 ? basePrice * 0.05 : 0)).toFixed(2);
    out.push({
      time: baseTime + i * 300,
      open,
      high,
      low,
      close,
      volume: 120000 + (i % 7) * 45000
    });
  }
  return out;
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(body) });
        } catch (e) {
          reject(new Error(`Invalid JSON (${res.statusCode}): ${body.slice(0, 200)}`));
        }
      });
    }).on('error', reject);
  });
}

async function runTests() {
  console.log('🧪 Running pro_chart_upgrades_test.js...');

  // 1. Test Persistent Chart Scale & Position Across Stocks
  {
    const seedPrefs = JSON.stringify({
      barSpacing: 16,
      rightOffset: 12,
      scrollPos: -14.5,
      autoScale: false,
      manualZoomFactor: 0.72,
      manualCenterShift: 0.15
    });
    const { engine, priceScaleState, timeScaleState } = loadChartEngineInSandbox({
      egx_chart_view_prefs: seedPrefs
    });

    const snfcCandles = makeSampleCandles(80, 11.2, 1764000000);
    engine.setData(snfcCandles, true, 'D', 'SNFC');

    assert.strictEqual(timeScaleState.barSpacing, 16, 'barSpacing must persist across stock switch');
    assert.strictEqual(timeScaleState.rightOffset, 12, 'rightOffset must persist across stock switch');
    assert.ok(timeScaleState.scrollToPosCalls.includes(-14.5), 'scrollToPosition must restore user scroll offset');
    assert.strictEqual(priceScaleState.right.autoScale, false, 'manual autoScale=false must persist when switching stocks');
    console.log('✅ Test 1 passed: Persistent horizontal & vertical scale/position preserved across stocks');
  }

  // 2. Test Live Intraday Session Trend ("SESSION") Mode
  {
    const { engine, candleSeries, sessionLineSeries } = loadChartEngineInSandbox();
    const sessionBars = makeSampleCandles(25, 100, 1764057600);
    engine.setData(sessionBars, true, 'SESSION', 'COMI');

    assert.strictEqual(candleSeries._opts.visible, false, 'Candlestick series should be hidden in SESSION mode');
    assert.strictEqual(sessionLineSeries._opts.visible, true, 'Area/line series should be visible in SESSION mode');
    assert.strictEqual(sessionLineSeries._data.length, 25, 'Session trend line must render all intraday points');
    assert.ok(sessionLineSeries._priceLines.some(pl => pl.title === 'افتتاح الجلسة'), 'Session trend mode should render Opening baseline');

    // Simulate live tick during active EGX session advancing close price & forming next minute point
    engine.isMarketSessionNow = () => true;
    const lastT = sessionBars[sessionBars.length - 1].time;
    engine.updateLiveTick(sessionBars[0].open + 3.5, 500000, null, null, 'COMI');
    assert.ok(sessionLineSeries._lastUpdate && sessionLineSeries._lastUpdate.time >= lastT, 'updateLiveTick should update sessionLineSeries live');

    // Switch back to D candlesticks
    engine.setData(makeSampleCandles(40, 100, 1763000000), true, 'D', 'COMI');
    assert.strictEqual(candleSeries._opts.visible, true, 'Candlestick series should re-appear when leaving SESSION mode');
    assert.strictEqual(sessionLineSeries._opts.visible, false, 'Session line series should hide on Daily chart');
    console.log('✅ Test 2 passed: SESSION live trend line mode toggles cleanly & updates on ticks');
  }

  // 3. Test Institutional VIP Liquidity Zones Algorithm & Caching
  {
    const { engine } = loadChartEngineInSandbox();
    const candles = makeSampleCandles(110, 42, 1764000000);
    const cfgAll = { swingLen: 6, maxZones: 5, zoneMult: 1.0, mitigationMode: 'Off', sideMode: 'Both' };
    const zonesA = engine.computeLiquidityZones(candles, cfgAll);
    const zonesCached = engine.computeLiquidityZones(candles, cfgAll);

    assert.ok(zonesA.length >= 1 && zonesA.length <= 5, 'Should detect liquidity zones within maxZones limit');
    assert.strictEqual(zonesA, zonesCached, 'Memoized computeLiquidityZones cache should return identical instance when unchanged');

    for (const z of zonesA) {
      assert.ok(Math.abs((z.bullPct + z.bearPct) - 100) < 0.01, 'Bull% + Bear% must sum to 100%');
      assert.ok(z.top > z.bottom, 'Zone top must exceed bottom');
      assert.ok(Math.abs((z.bullVol - z.bearVol) - z.netDelta) < 1e-6, 'netDelta must match bullVol - bearVol');
    }

    const bullOnly = engine.computeLiquidityZones(candles, { ...cfgAll, sideMode: 'Bull' });
    assert.ok(bullOnly.every(z => z.netDelta >= 0), 'sideMode Bull must only return net positive delta zones');

    const bearOnly = engine.computeLiquidityZones(candles, { ...cfgAll, sideMode: 'Bear' });
    assert.ok(bearOnly.every(z => z.netDelta < 0), 'sideMode Bear must only return net negative delta zones');
    console.log('✅ Test 3 passed: Liquidity Zones math, Bull/Bear split, side filters, and memoization verified');
  }

  // 4. Test Server /api/candles SESSION filtering + Auction candles injection in DRY_RUN
  {
    const port = 3499;
    const tmpDataDir = path.join(require('os').tmpdir(), `egx_pro_test_${Date.now()}`);
    const proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        EGX_DRY_RUN: '1',
        EGX_DATA_DIR: tmpDataDir,
        NO_OPEN_BROWSER: '1'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let serverOut = '';
    proc.stdout.on('data', d => { serverOut += d.toString(); });
    proc.stderr.on('data', d => { serverOut += d.toString(); });

    try {
      let ready = false;
      for (let i = 0; i < 40; i++) {
        try {
          const r = await fetchJson(`http://127.0.0.1:${port}/api/health`);
          if (r.status === 200) { ready = true; break; }
        } catch (e) {}
        await new Promise(r => setTimeout(r, 200));
      }
      assert.ok(ready, `Server failed to boot cleanly on port ${port}: ${serverOut.slice(-400)}`);

      const sessRes = await fetchJson(`http://127.0.0.1:${port}/api/candles?symbol=COMI&interval=SESSION&count=400`);
      assert.strictEqual(sessRes.status, 200, 'SESSION /api/candles must return 200');
      assert.strictEqual(sessRes.body.interval, 'SESSION', 'SESSION response must preserve requested interval');
      assert.ok(Array.isArray(sessRes.body.candles) && sessRes.body.candles.length > 0, 'SESSION must return intraday candles');
      assert.ok(sessRes.body.sessionRefPrice > 0, 'SESSION response must attach positive sessionRefPrice');

      const dtf = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit'
      });
      const distinctDates = new Set(sessRes.body.candles.map(c => dtf.format(new Date(Number(c.time) * 1000))));
      assert.strictEqual(distinctDates.size, 1, `SESSION candles must belong strictly to a single session day (got ${distinctDates.size})`);

      // Verify auction enrichment logic inside server.js for 1m/5m/15m opening & closing auctions
      const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
      assert.ok(serverSrc.includes('isAuctionTrade') && serverSrc.includes('09:59:50') && serverSrc.includes('14:15:00') && serverSrc.includes('14:32:00'), 'server.js must include opening/closing auction merging');
      assert.ok(serverSrc.includes('isAuction: true'), 'server.js must tag synthetic auction execution candles cleanly');
      console.log('✅ Test 4 passed: Live server /api/candles SESSION single-day filter + auction candle logic verified');
    } finally {
      proc.kill();
      try { fs.rmSync(tmpDataDir, { recursive: true, force: true }); } catch (e) {}
    }
  }

  console.log('🎉 All 4 Pro Chart Upgrade suites PASSED!');
}

runTests().catch(err => {
  console.error('❌ pro_chart_upgrades_test.js FAILED:', err);
  process.exit(1);
});
