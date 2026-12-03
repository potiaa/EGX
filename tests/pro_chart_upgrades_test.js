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

  // 3. Test Institutional VIP Liquidity Zones Algorithm, Mitigation & Recency
  {
    const { engine } = loadChartEngineInSandbox();
    const defaultCfg = engine.getIndicatorSettings('vip_liquidity');
    assert.strictEqual(defaultCfg.mitigationMode, 'Wick', 'Default mitigationMode must be Wick so breached zones vanish automatically');

    // Verify stale saved 'Off' without mitigationUserSet migrates cleanly to 'Wick'
    const { engine: migEngine } = loadChartEngineInSandbox({
      egx_ind_settings: JSON.stringify({ vip_liquidity: { swingLen: 8, mitigationMode: 'Off' } })
    });
    assert.strictEqual(migEngine.getIndicatorSettings('vip_liquidity').mitigationMode, 'Wick', 'Unconfirmed saved Off setting should migrate to Wick');

    const candles = makeSampleCandles(110, 42, 1764000000);
    const cfgDefault = { swingLen: 6, maxZones: 5, zoneMult: 1.0, mitigationMode: 'Wick', sideMode: 'Both' };
    const zonesDefault = engine.computeLiquidityZones(candles, cfgDefault);
    const zonesCached = engine.computeLiquidityZones(candles, cfgDefault);
    assert.strictEqual(zonesDefault, zonesCached, 'Memoized computeLiquidityZones cache should return identical instance when unchanged');

    // Verify invariant: under Wick mode, NO later bar breaches HIGH (high > top) or LOW (low < bottom), and newest-first order
    for (let zIdx = 0; zIdx < zonesDefault.length; zIdx++) {
      const z = zonesDefault[zIdx];
      assert.ok(Math.abs((z.bullPct + z.bearPct) - 100) < 0.01, 'Bull% + Bear% must sum to 100%');
      assert.ok(z.top > z.bottom, 'Zone top must exceed bottom');
      assert.ok(Math.abs((z.bullVol - z.bearVol) - z.netDelta) < 1e-6, 'netDelta must match bullVol - bearVol');
      if (zIdx > 0) {
        assert.ok(zonesDefault[zIdx - 1].startIdx >= z.startIdx, 'Surviving zones must be ordered newest-first');
      }
      for (let j = z.startIdx + 1; j < candles.length; j++) {
        if (z.kind === 'HIGH') assert.ok(candles[j].high <= z.top, `Mitigated HIGH zone at ${z.startIdx} must disappear after wick high at ${j}`);
        if (z.kind === 'LOW') assert.ok(candles[j].low >= z.bottom, `Mitigated LOW zone at ${z.startIdx} must disappear after wick low at ${j}`);
      }
    }

    // Explicit deterministic pivot + wick vs close mitigation & cache invalidation check
    const flatBars = [];
    for (let i = 0; i < 45; i++) {
      flatBars.push({
        time: 1764100000 + i * 300,
        open: 50,
        high: 50.4,
        low: 49.6,
        close: 50,
        volume: 100000
      });
    }
    // Pivot High at index 14 (top = 56.0)
    flatBars[14] = { time: flatBars[14].time, open: 54.0, high: 56.0, low: 53.5, close: 55.0, volume: 300000 };
    // Pivot Low at index 28 (bottom = 44.0)
    flatBars[28] = { time: flatBars[28].time, open: 46.0, high: 46.5, low: 44.0, close: 45.0, volume: 300000 };

    const activeBefore = engine.computeLiquidityZones(flatBars, { swingLen: 5, maxZones: 5, mitigationMode: 'Wick', sideMode: 'Both' });
    assert.ok(activeBefore.some(z => z.kind === 'HIGH' && z.startIdx === 14), 'Active unmitigated Swing High (idx 14) must appear');
    assert.ok(activeBefore.some(z => z.kind === 'LOW' && z.startIdx === 28), 'Active unmitigated Swing Low (idx 28) must appear');
    assert.strictEqual(activeBefore[0].startIdx, 28, 'Newest unmitigated zone (idx 28) must be ordered first');

    // Live wick on last bar pierces Pivot High 56.0 (high=56.4) while keeping close=50.0 identical
    const wickBars = flatBars.map(b => ({ ...b }));
    wickBars[44] = { ...wickBars[44], high: 56.4, close: 50.0 };

    const afterWickMode = engine.computeLiquidityZones(wickBars, { swingLen: 5, maxZones: 5, mitigationMode: 'Wick', sideMode: 'Both' });
    assert.ok(!afterWickMode.some(z => z.kind === 'HIGH' && z.startIdx === 14), 'Wick piercing top must eliminate Swing High immediately in Wick mode');
    assert.ok(afterWickMode.some(z => z.kind === 'LOW' && z.startIdx === 28), 'Unbreached Swing Low must remain visible');

    const afterCloseMode = engine.computeLiquidityZones(wickBars, { swingLen: 5, maxZones: 5, mitigationMode: 'Close', sideMode: 'Both' });
    assert.ok(afterCloseMode.some(z => z.kind === 'HIGH' && z.startIdx === 14), 'Close mode must preserve Swing High when only wick pierced without closing above');

    // Now break Swing Low by close on last bar -> Close mode also eliminates it
    const closeBreakBars = wickBars.map(b => ({ ...b }));
    closeBreakBars[44] = { ...closeBreakBars[44], low: 43.2, close: 43.5 };
    const afterCloseBreak = engine.computeLiquidityZones(closeBreakBars, { swingLen: 5, maxZones: 5, mitigationMode: 'Close', sideMode: 'Both' });
    assert.ok(!afterCloseBreak.some(z => z.kind === 'LOW' && z.startIdx === 28), 'Close below bottom must eliminate Swing Low immediately in Close mode');

    // Off mode keeps mitigated zones when explicitly chosen
    const offAll = engine.computeLiquidityZones(candles, { swingLen: 6, maxZones: 5, mitigationMode: 'Off', sideMode: 'Both' });
    assert.ok(offAll.length >= 1, 'Explicit Off mode must still return zones');

    const bullOnly = engine.computeLiquidityZones(candles, { ...cfgDefault, mitigationMode: 'Off', sideMode: 'Bull' });
    assert.ok(bullOnly.every(z => z.netDelta >= 0), 'sideMode Bull must only return net positive delta zones');

    const bearOnly = engine.computeLiquidityZones(candles, { ...cfgDefault, mitigationMode: 'Off', sideMode: 'Bear' });
    assert.ok(bearOnly.every(z => z.netDelta < 0), 'sideMode Bear must only return net negative delta zones');
    console.log('✅ Test 3 passed: Liquidity Zones Wick/Close mitigation, cache invalidation, recency order, and side filters verified');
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

      // Verify auction enrichment logic + Younit array unwrapping inside server.js for 1m/5m/15m
      const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
      assert.ok(serverSrc.includes('isAuctionTrade') && serverSrc.includes('09:59:50') && serverSrc.includes('14:15:00') && serverSrc.includes('14:32:00'), 'server.js must include opening/closing auction merging');
      assert.ok(serverSrc.includes('isAuction: true'), 'server.js must tag synthetic auction execution candles cleanly');
      assert.ok(serverSrc.includes('Array.isArray(fetchedTrades.trades)'), 'server.js must unwrap fetchedTrades.trades object cleanly');
      assert.ok(serverSrc.includes('tSec >= (baseLastTime - stepSec)'), 'server.js must widen intraday merge window to capture previous/current bar wicks');
      console.log('✅ Test 4 passed: Live server /api/candles SESSION single-day filter + auction candle logic verified');
    } finally {
      proc.kill();
      try { fs.rmSync(tmpDataDir, { recursive: true, force: true }); } catch (e) {}
    }
  }

  // 5. Test Intraday Upper & Lower Wicks Sync from Executed Trades on Small Frames (1m/5m/15m)
  {
    const nowSec = Math.floor(Date.now() / 1000);
    for (const [tf, stepSec] of [['1', 60], ['5', 300], ['15', 900]]) {
      const { engine, candleSeries } = loadChartEngineInSandbox();
      engine.isMarketSessionNow = () => true;
      const lastBucket = Math.floor(nowSec / stepSec) * stepSec - stepSec;
      const bars = [];
      for (let k = 10; k >= 0; k--) {
        const t = lastBucket - k * stepSec;
        bars.push({ time: t, open: 50.0, high: 50.2, low: 49.9, close: 50.1, volume: 10000 });
      }
      engine.setData(bars, true, tf, 'COMI');
      const nextBucket = lastBucket + stepSec;
      const trades = [
        { orderNumber: 1, time: (lastBucket + 5) * 1000, price: 51.4, qty: 2000, source: 'YOUNIT_LIVE' }, // Upper wick spike inside existing bucket
        { orderNumber: 2, time: (lastBucket + 12) * 1000, price: 48.6, qty: 2500, source: 'YOUNIT_LIVE' }, // Lower wick dip inside existing bucket
        { orderNumber: 3, time: (nextBucket + 3) * 1000, price: 50.0, qty: 1000, source: 'YOUNIT_LIVE' },
        { orderNumber: 4, time: (nextBucket + 10) * 1000, price: 52.1, qty: 1500, source: 'YOUNIT_LIVE' }, // Upper wick in forming candle
        { orderNumber: 5, time: (nextBucket + 18) * 1000, price: 49.2, qty: 1200, source: 'YOUNIT_LIVE' }, // Lower wick in forming candle
        { orderNumber: 6, time: (nextBucket + 25) * 1000, price: 50.4, qty: 800, source: 'YOUNIT_LIVE' }
      ];
      const mutated = engine.syncIntradayWicksFromTrades(trades, 'COMI', 'YOUNIT_LIVE');
      assert.strictEqual(mutated, true, `syncIntradayWicksFromTrades must update ${tf}m candle wicks`);
      const prevBar = engine.candleByTimeMap.get(lastBucket);
      const newBar = engine.candleByTimeMap.get(nextBucket);
      assert.strictEqual(prevBar.high, 51.4, `${tf}m existing bar must capture upper wick 51.4`);
      assert.strictEqual(prevBar.low, 48.6, `${tf}m existing bar must capture lower wick 48.6`);
      assert.ok(newBar && newBar.high === 52.1 && newBar.low === 49.2 && newBar.close === 50.4 && newBar.open === 50.0, `${tf}m forming bar must keep exact O/H/L/C wicks from trades`);
      assert.strictEqual(candleSeries._lastUpdate.time, nextBucket, `${tf}m series must receive latest bar update`);
    }
    console.log('✅ Test 5 passed: Upper & lower intraday wicks form accurately across 1m/5m/15m frames');
  }

  // 6. Test UI Hygiene (Depth & Trades limit buttons removed cleanly, Mobile Delete Alert has Cancel, zero orphans)
  {
    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
    assert.ok(!html.includes('dmode-btn') && !html.includes('btn-limit'), 'Obsolete (5/10/All) and (50/100/All) filter buttons must be removed from index.html');
    assert.ok(!appJs.includes('setDepthViewMode') && !appJs.includes('setTradesDisplayLimit'), 'Obsolete limit setter functions must be removed from app.js');
    assert.ok(html.includes('depthLevelsBadge') && html.includes('closeAlertDeleteBubble'), 'index.html must include depthLevelsBadge and Cancel button in delete alert popup');
    console.log('✅ Test 6 passed: Depth/Trades UI simplified & alert delete cancel + zero dead handlers verified');
  }

  console.log('🎉 All 6 Pro Chart Upgrade suites PASSED!');
}

runTests().catch(err => {
  console.error('❌ pro_chart_upgrades_test.js FAILED:', err);
  process.exit(1);
});
