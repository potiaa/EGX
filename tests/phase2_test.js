const assert = require('assert');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'egx-phase2-'));
process.env.EGX_DATA_DIR = TMP_DATA_DIR;
process.env.EGX_DRY_RUN = '1';

const {
  calcVWAPAndBands,
  calcTTMSqueeze,
  calcSMC,
  analyzeTapeMicrostructure,
  runQuantAnalysis
} = require('../engine/quant');
const { StockDnaStore } = require('../engine/stockDna');

function generateReplayCandles(count = 50, startPrice = 10.0) {
  const candles = [];
  const baseTs = Math.floor(new Date('2026-11-12T08:00:00Z').getTime() / 1000); // 10:00 Cairo
  let p = startPrice;
  for (let i = 0; i < count; i++) {
    const move = (i % 5 === 0) ? 0.08 : ((i % 3 === 0) ? -0.03 : 0.02);
    const open = p;
    const close = Number((p + move).toFixed(2));
    const high = Number((Math.max(open, close) + 0.04).toFixed(2));
    const low = Number((Math.min(open, close) - 0.03).toFixed(2));
    candles.push({
      time: baseTs + i * 900,
      open,
      high,
      low,
      close,
      volume: 50000 + (i * 1500)
    });
    p = close;
  }
  return candles;
}

function runReplayUnitTests() {
  console.log('--- 1. Replay Test: VWAP Bands, TTM Squeeze & SMC ---');
  const candles = generateReplayCandles(50, 10.0);
  const vwap = calcVWAPAndBands(candles);
  assert.ok(vwap.vwap > 0 && vwap.upper1 > vwap.vwap && vwap.lower1 < vwap.vwap, 'VWAP bands must bracket VWAP');
  const sqz = calcTTMSqueeze(candles);
  assert.strictEqual(typeof sqz.isSqueezed, 'boolean');
  const smc = calcSMC(candles);
  assert.ok(['bullish', 'bearish', 'neutral'].includes(smc.trend));
  console.log('PASS: VWAP Bands, TTM Squeeze, SMC.');

  console.log('--- 2. Replay Test: CVD Divergence, Order Splitting & Multi-Level Sweep ---');
  const baseMs = Date.now() - 60000;
  // Build newest-first trades array (as server.js produces)
  const chronoTrades = [];
  // First half: price drops 10.20 -> 10.00 on small sells
  for (let i = 0; i < 10; i++) {
    chronoTrades.push({ time: baseMs + i * 2000, price: 10.20 - i * 0.02, qty: 1000, type: 'SELL', value: 10100 });
  }
  // Second half: aggressive buy burst (Order Splitting + Sweep across 3 ask levels in 2 seconds!)
  chronoTrades.push({ time: baseMs + 25000, price: 10.02, qty: 8000, type: 'BUY', value: 80160 });
  chronoTrades.push({ time: baseMs + 25500, price: 10.05, qty: 9000, type: 'BUY', value: 90450 });
  chronoTrades.push({ time: baseMs + 26000, price: 10.08, qty: 10000, type: 'BUY', value: 100800 });
  chronoTrades.push({ time: baseMs + 26500, price: 10.10, qty: 12000, type: 'BUY', value: 121200 });
  for (let i = 0; i < 6; i++) {
    chronoTrades.push({ time: baseMs + 30000 + i * 2000, price: 10.12 + i * 0.02, qty: 4000, type: 'BUY', value: 40500 });
  }

  const newestFirst = [...chronoTrades].reverse();
  const tape = analyzeTapeMicrostructure(newestFirst);
  assert.ok(tape.cvd > 0, 'CVD must be positive after aggressive buy burst');
  assert.ok(tape.splitClusters.length >= 1, 'Should detect Order Splitting cluster');
  assert.ok(tape.sweeps.length >= 1, 'Should detect Multi-Level Ask Sweep within 3.5s');
  console.log(`PASS: Tape Microstructure (CVD=${tape.cvd}, Splits=${tape.splitClusters.length}, Sweeps=${tape.sweeps.length}).`);

  console.log('--- 3. Replay Test: Stock DNA Time-Bucket & Pre-Close Surge ---');
  const dna = StockDnaStore.buildFromCandles('FWRY', candles, candles, null);
  assert.strictEqual(dna.symbol, 'FWRY');
  assert.ok(dna.dailyAtrPct > 0);
  assert.ok(dna.avgSessionVolume > 0);
  const updatedDna = StockDnaStore.appendSessionOrderFlow('FWRY', '2026-11-14', {
    fillRatePct: 72.5, spoofIndexPct: 12.0, matchedQty: 150000, withdrawnQty: 56000
  });
  assert.strictEqual(updatedDna.orderFlowHistory.length, 1);
  console.log('PASS: StockDnaStore buildFromCandles & appendSessionOrderFlow.');

  console.log('--- 4. Replay Test: Confluence Score + Entry/SL/TP + Breakeven Guard ---');
  const depthData = {
    bestBid: 10.22,
    bestAsk: 10.24,
    totalBidQty: 180000,
    totalAskQty: 45000,
    aggBids: [
      { price: 10.22, qty: 60000 },
      { price: 10.18, qty: 80000 },
      { price: 10.10, qty: 40000 }
    ],
    aggAsks: [
      { price: 10.24, qty: 5000 },
      { price: 10.28, qty: 6000 },
      { price: 10.48, qty: 40000 }
    ]
  };
  const q = runQuantAnalysis({
    symbol: 'FWRY',
    stockMeta: { price: 10.24, change: 2.1, volume: 1500000, settlement: 'T0' },
    candlesIntraday: candles,
    candlesDaily: candles,
    depthData,
    depthSnapshots: [],
    trades: newestFirst,
    orderFlowStats: { fillRatePct: 75, spoofIndexPct: 10 },
    stockDna: updatedDna,
    egx30ChangePct: 0.2
  });
  assert.ok(q.score >= 75, `Expected high confluence score >= 75, got ${q.score}`);
  assert.strictEqual(q.signalAction, 'BUY');
  assert.ok(q.tradeSetup && q.tradeSetup.entry > 0 && q.tradeSetup.tp1 > q.tradeSetup.entry && q.tradeSetup.sl < q.tradeSetup.entry);
  assert.ok(q.tradeSetup.netTp1Pct >= 0.4, 'Net TP1 after EGX breakeven must be >= 0.4%');
  console.log(`PASS: Quant Analysis Score=${q.score} (${q.grade}), Entry=${q.tradeSetup.entry}, TP1=${q.tradeSetup.tp1} (+${q.tradeSetup.netTp1Pct}% net), SL=${q.tradeSetup.sl}`);
}

function httpGet(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method: 'GET' }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('Timeout')));
    req.end();
  });
}

async function runHttpTests() {
  console.log('--- 5. Starting server.js on port 3457 for isolated Phase 2 HTTP tests ---');
  const serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: '3457', EGX_DATA_DIR: TMP_DATA_DIR, EGX_DRY_RUN: '1', APP_PIN: '2210', NO_OPEN_BROWSER: '1', RENDER: 'true' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Start timeout')), 15000);
    serverProc.stdout.on('data', d => {
      if (d.toString().includes('EGX PRO')) { clearTimeout(t); resolve(); }
    });
  });

  try {
    const qRes = await httpGet(3457, '/api/ai/quant-analysis?symbol=COMI');
    assert.strictEqual(qRes.status, 200);
    const qJson = JSON.parse(qRes.body);
    assert.strictEqual(qJson.success, true);
    assert.strictEqual(qJson.analysis.symbol, 'COMI');
    console.log('PASS: GET /api/ai/quant-analysis?symbol=COMI -> 200 OK');

    const dRes = await httpGet(3457, '/api/ai/stock-dna?symbol=COMI');
    assert.strictEqual(dRes.status, 200);
    assert.strictEqual(JSON.parse(dRes.body).success, true);
    console.log('PASS: GET /api/ai/stock-dna?symbol=COMI -> 200 OK');

    const sRes = await httpGet(3457, '/api/ai/alpha-scanner');
    assert.strictEqual(sRes.status, 200);
    assert.strictEqual(JSON.parse(sRes.body).success, true);
    console.log('PASS: GET /api/ai/alpha-scanner -> 200 OK');
  } finally {
    try {
      if (process.platform === 'win32' && serverProc.pid) execSync(`taskkill /F /T /PID ${serverProc.pid}`, { stdio: 'ignore' });
      else serverProc.kill('SIGKILL');
    } catch (_) {}
  }
}

(async () => {
  try {
    runReplayUnitTests();
    await runHttpTests();
    console.log('\nALL PHASE 2 TESTS PASSED!');
  } finally {
    try { fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true }); } catch (_) {}
  }
})().catch(err => {
  console.error('PHASE 2 TEST FAILED:', err);
  process.exit(1);
});
