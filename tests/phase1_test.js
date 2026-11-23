const assert = require('assert');
const fs = require('fs');
const os = require('os');
const http = require('http');
const zlib = require('zlib');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'egx-phase1-'));
process.env.EGX_DATA_DIR = TMP_DATA_DIR;
process.env.EGX_DRY_RUN = '1';

const {
  MemoryRingBuffer,
  SessionRamStore,
  OrderFlowAnalyzer
} = require('../engine/infra');

function runUnitTests() {
  console.log('--- 1. Testing MemoryRingBuffer ---');
  const rb = new MemoryRingBuffer(100);
  for (let i = 1; i <= 125; i++) rb.push(i);
  assert.strictEqual(rb.length, 100, 'RingBuffer must cap at 100 items');
  assert.strictEqual(rb.getAll()[0], 26, 'Oldest item should be 26');
  assert.strictEqual(rb.getAll()[99], 125, 'Newest item should be 125');
  console.log('PASS: MemoryRingBuffer capped at 100.');

  console.log('--- 2. Testing OrderFlowAnalyzer ---');
  const sampleOrders = [
    { orderAction: 'matched', orderType: 'buy', originalVolume: 15000, volumeTraded: 15000 },
    { orderAction: 'matched', orderType: 'sell', originalVolume: 5000, volumeTraded: 5000 },
    // Partial fill: 10,000 placed, 4,000 traded, 6,000 withdrawn
    { orderAction: 'withdrawn', orderType: 'buy', originalVolume: 10000, volumeTraded: 4000 },
    // Spoofed large ask: 20,000 placed, 0 traded, withdrawn
    { orderAction: 'withdrawn', orderType: 'sell', originalVolume: 20000, volumeTraded: 0 },
    { orderAction: 'open', orderType: 'buy', originalVolume: 3000, volumeTraded: 0 }
  ];
  const stats = OrderFlowAnalyzer.analyze(sampleOrders, 10000);
  assert.strictEqual(stats.matchedQty, 20000);
  assert.strictEqual(stats.partialFillQty, 4000);
  assert.strictEqual(stats.withdrawnQty, 26000);
  assert.strictEqual(stats.openQty, 3000);
  // Total executed = 24,000, total cancelled = 26,000 -> fillRate = 24000/50000 = 48%
  assert.strictEqual(stats.fillRatePct, 48);
  // Large orders: 15k matched (exec), 10k withdrawn w/ 4k traded (6k cancel > 4k exec -> pulled), 20k withdrawn (pulled) -> 2/3 = 66.67%
  assert.strictEqual(stats.spoofIndexPct, 66.67);
  console.log('PASS: OrderFlowAnalyzer exact Fill Rate (48%) & Spoof Index (66.67%).');

  console.log('--- 3. Testing SessionRamStore Pruning & Restore ---');
  SessionRamStore.stocks.clear();
  for (let i = 1; i <= 40; i++) {
    SessionRamStore.recordOrderFlow(`SYM${i}`, { fillRatePct: i });
  }
  assert.strictEqual(SessionRamStore.stocks.size, 35, 'SessionRamStore must prune to maxTrackedStocks (35)');
  const exported = SessionRamStore.getExportSummary();
  SessionRamStore.stocks.clear();
  const restored = SessionRamStore.restoreFromSummary(exported);
  assert.strictEqual(restored, true);
  assert.strictEqual(SessionRamStore.stocks.size, 35);
  console.log('PASS: SessionRamStore pruning & export/restore.');
}

function httpGet(port, urlPath, useGzip = false) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method: 'GET',
      headers: useGzip ? { 'Accept-Encoding': 'gzip' } : {}
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (res.headers['content-encoding'] === 'gzip') {
          zlib.gunzip(buf, (err, dec) => {
            if (err) return reject(err);
            resolve({ status: res.statusCode, headers: res.headers, body: dec.toString('utf8') });
          });
        } else {
          resolve({ status: res.statusCode, headers: res.headers, body: buf.toString('utf8') });
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('Request timeout')));
    req.end();
  });
}

async function runIntegrationTests() {
  console.log('--- 4. Starting server.js on port 3456 for isolated HTTP integration tests ---');
  const serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: '3456',
      EGX_DATA_DIR: TMP_DATA_DIR,
      EGX_DRY_RUN: '1',
      APP_PIN: '2210',
      NO_OPEN_BROWSER: '1',
      RENDER: 'true'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server start timeout')), 15000);
    serverProc.stdout.on('data', (d) => {
      if (d.toString().includes('EGX PRO')) {
        clearTimeout(timeout);
        resolve();
      }
    });
    serverProc.stderr.on('data', () => {});
  });

  try {
    const health = await httpGet(3456, '/api/health', true);
    assert.strictEqual(health.status, 200);
    const healthJson = JSON.parse(health.body);
    assert.strictEqual(healthJson.ok, true);
    assert.strictEqual(healthJson.phase, 'phase1-ready');
    console.log('PASS: /api/health ->', JSON.stringify(healthJson));

    const summary = await httpGet(3456, '/api/market-summary');
    assert.strictEqual(summary.status, 200);
    const sumJson = JSON.parse(summary.body);
    assert.strictEqual(sumJson.success, true);
    console.log('PASS: /api/market-summary -> 200 OK');

    const flow = await httpGet(3456, '/api/ai/order-flow?symbol=COMI');
    assert.strictEqual(flow.status, 200);
    const flowJson = JSON.parse(flow.body);
    assert.strictEqual(flowJson.symbol, 'COMI');
    console.log('PASS: /api/ai/order-flow -> 200 OK');

    const preInit = await httpGet(3456, '/api/ai/pre-session-init');
    assert.strictEqual(preInit.status, 200);
    assert.strictEqual(JSON.parse(preInit.body).action, 'pre-session-init');
    console.log('PASS: /api/ai/pre-session-init -> 200 OK');

    const archive = await httpGet(3456, '/api/ai/post-session-archive');
    assert.strictEqual(archive.status, 200);
    assert.strictEqual(JSON.parse(archive.body).action, 'post-session-archive');
    console.log('PASS: /api/ai/post-session-archive -> 200 OK');

    const home = await httpGet(3456, '/');
    assert.strictEqual(home.status, 200);
    assert.ok(home.body.includes('EGX'), 'Home page HTML should load');
    console.log('PASS: GET / -> 200 OK (index.html served)');
  } finally {
    try {
      if (process.platform === 'win32' && serverProc.pid) execSync(`taskkill /F /T /PID ${serverProc.pid}`, { stdio: 'ignore' });
      else serverProc.kill('SIGKILL');
    } catch (_) {}
  }
}

(async () => {
  try {
    runUnitTests();
    await runIntegrationTests();
    console.log('\nALL PHASE 1 TESTS PASSED!');
  } finally {
    try { fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true }); } catch (_) {}
  }
})().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
