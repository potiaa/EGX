const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'egx-stability-'));
process.env.EGX_DATA_DIR = TMP_DIR;
process.env.EGX_DRY_RUN = '1';

const { runQuantAnalysis } = require('../engine/quant');
const { SessionRamStore, OrderFlowAnalyzer, getCairoNow, getDataDir } = require('../engine/infra');

function httpGet(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${port}${urlPath}`, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, json: JSON.parse(raw) });
        } catch (e) {
          resolve({ status: res.statusCode, raw });
        }
      });
    });
    req.on('error', reject);
  });
}

async function waitForServer(port, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await httpGet(port, '/api/health');
      if (r.status === 200) return r;
    } catch (_) {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('Server failed to start within timeout');
}

async function runTests() {
  console.log('=== Starting Render Stability & High-Volume Regression Suite ===');

  // 1. High-Volume Quant Analysis (20,000 trades) + QUANT_MEMO_CACHE activation
  const candles = [];
  const baseTs = Math.floor(Date.now() / 1000) - 60 * 900;
  for (let i = 0; i < 60; i++) {
    const p = 18 + Math.sin(i / 5) * 0.4;
    candles.push({ time: baseTs + i * 900, open: p, high: p + 0.12, low: p - 0.1, close: p + 0.05, volume: 250000 });
  }
  const massiveTrades = [];
  const nowMs = Date.now();
  for (let i = 0; i < 20000; i++) {
    massiveTrades.push({
      orderNumber: `T_${i}`,
      time: nowMs - i * 150,
      price: 18.1 + ((i % 7) * 0.02),
      qty: 500 + (i % 5) * 200,
      type: i % 2 === 0 ? 'BUY' : 'SELL'
    });
  }
  const t0 = Date.now();
  const q1 = runQuantAnalysis({
    symbol: 'HV_TEST',
    stockMeta: { price: 18.2, volume: 12000000, change: 1.5, settlement: 'T0' },
    candlesIntraday: candles,
    candlesDaily: candles,
    trades: massiveTrades,
    nowMs
  });
  const dt1 = Date.now() - t0;
  assert.ok(q1 && typeof q1.score === 'number', 'Quant analysis must return numeric score');
  assert.ok(dt1 < 500, `20,000-trade quant analysis too slow: ${dt1}ms`);

  const t1 = Date.now();
  const q2 = runQuantAnalysis({
    symbol: 'HV_TEST',
    stockMeta: { price: 18.2, volume: 12000000, change: 1.5, settlement: 'T0' },
    candlesIntraday: candles,
    candlesDaily: candles,
    trades: massiveTrades,
    nowMs
  });
  const dt2 = Date.now() - t1;
  assert.strictEqual(q2.fromIncrementalCache, true, 'Second identical call with current nowMs must hit QUANT_MEMO_CACHE');
  assert.ok(dt2 < 25, `Cached quant call too slow: ${dt2}ms`);
  console.log(`PASS: 20k-trade Quant completed in ${dt1}ms, cached hit in ${dt2}ms`);

  // 2. High-Volume V39 Order-Book Reconstruction (12,000 orders) -> must not freeze Event Loop
  const serverCode = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const getTradesBodyMatch = serverCode.match(/async getTrades\(isin, symbol\)\s*\{([\s\S]*?)\r?\n  \}\r?\n\};/);
  assert.ok(getTradesBodyMatch, 'Could not locate getTrades method body');
  const syntheticOrders = [];
  const baseOrderTs = new Date('2026-11-14T10:15:00.000Z').getTime();
  for (let i = 1; i <= 12000; i++) {
    const secOffset = Math.floor(i / 4) * 1000;
    const isBuy = i % 2 === 1;
    syntheticOrders.push({
      orderNumber: `O_${i}`,
      recSerial: i,
      orderAction: i % 3 === 0 ? 'open' : 'matched',
      orderType: isBuy ? 'buy' : 'sell',
      orderPrice: 18.0 + ((i % 10) * 0.02),
      originalVolume: 1000,
      volumeTraded: i % 3 === 0 ? 400 : 0,
      regTime: baseOrderTs + secOffset,
      execTime: baseOrderTs + secOffset,
      orderDate: baseOrderTs
    });
  }
  const mockBroker = {
    tradesCache: {},
    pruneMemoryCaches() {},
    async callTool(name) {
      if (name === 'get_order_book_history') return { orders: syntheticOrders, nextRecSerial: 12000 };
      if (name === 'get_stock_quote') return { quote: { refPrice: 17.8, openPrice: 18.0, lastTradePrice: 18.18, lowPrice: 17.9, highPrice: 18.5 } };
      return null;
    }
  };
  const getTradesFn = new Function(
    'getCairoNow', 'OrderFlowAnalyzer', 'SessionRamStore', 'getDataDir', 'fs', 'path', '__dirname',
    `return (async function(isin, symbol) { ${getTradesBodyMatch[1]} });`
  )(getCairoNow, OrderFlowAnalyzer, SessionRamStore, getDataDir, fs, path, path.join(__dirname, '..')).bind(mockBroker);

  const m0 = Date.now();
  const matched = await getTradesFn('EGS999999999', 'HV_MATCH');
  const mDt = Date.now() - m0;
  assert.ok(Array.isArray(matched) && matched.length > 0, 'High-volume getTrades must produce matched trades');
  assert.ok(mDt < 1500, `12,000-order V39 matching froze too long: ${mDt}ms`);
  console.log(`PASS: 12,000-order V39 matching completed in ${mDt}ms (${matched.length} fills)`);

  // 3. Spawn isolated server on port 3459 to verify /api/ready, /api/health, /api/halan/trades?limit=50, /api/ai/post-session-archive coalescing
  const PORT = 3459;
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), EGX_DATA_DIR: TMP_DIR, EGX_DRY_RUN: '1', NO_OPEN_BROWSER: '1', CRON_SECRET: '' },
    stdio: 'ignore'
  });

  try {
    const healthRes = await waitForServer(PORT);
    assert.strictEqual(typeof healthRes.json.tvWsActive, 'number');
    assert.strictEqual(typeof healthRes.json.stabilityMetrics.eventLoopLagMs, 'number');

    const readyRes = await httpGet(PORT, '/api/ready');
    assert.strictEqual(readyRes.status, 200, '/api/ready must return 200');
    assert.strictEqual(readyRes.json.ready, true, '/api/ready must report ready=true');
    assert.strictEqual(typeof readyRes.json.eventLoopLagMs, 'number');

    const tradesRes = await httpGet(PORT, '/api/halan/trades?symbol=COMI&limit=50');
    assert.strictEqual(tradesRes.status, 200);
    assert.ok(tradesRes.json.dataFreshness && typeof tradesRes.json.dataFreshness.isStale === 'boolean', 'dataFreshness must exist on /api/halan/trades');

    // Concurrent + duplicate post-session-archive calls
    const [a1, a2] = await Promise.all([
      httpGet(PORT, '/api/ai/post-session-archive'),
      httpGet(PORT, '/api/ai/post-session-archive')
    ]);
    assert.strictEqual(a1.status, 200);
    assert.strictEqual(a2.status, 200);
    assert.strictEqual(a1.json.action, 'post-session-archive');
    assert.strictEqual(a2.json.action, 'post-session-archive');
    const a3 = await httpGet(PORT, '/api/ai/post-session-archive');
    assert.strictEqual(a3.status, 200);
    assert.strictEqual(a3.json.skippedDuplicate, true, 'Repeated same-day post-session-archive must short-circuit');

    console.log('PASS: /api/ready, /api/health, trades freshness/limit, and archive coalescing verified!');
    console.log('ALL RENDER STABILITY & HIGH-VOLUME TESTS PASSED!');
  } finally {
    try { proc.kill('SIGTERM'); } catch (_) {}
    try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch (_) {}
  }
}

runTests().then(() => process.exit(0)).catch((err) => {
  console.error('STABILITY TEST FAILED:', err);
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch (_) {}
  process.exit(1);
});
