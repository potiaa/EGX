const assert = require('assert');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const { TrackRecordStore } = require('../engine/aiAnalyst');
const { TelegramBot } = require('../engine/telegram');

function runUnitTests() {
  console.log('--- 1. Testing TrackRecordStore & Dynamic Trade Manager ---');
  TrackRecordStore.signals = [];
  const sig = TrackRecordStore.recordSignal({
    symbol: 'FWRY',
    grade: 'A+',
    score: 91,
    tradeSetup: { entry: 10.0, tp1: 10.4, tp2: 10.8, sl: 9.8, netTp1Pct: 3.45 }
  }, '2026-11-14');
  assert.ok(sig && sig.status === 'OPEN');

  // Price moves halfway to TP1 (10.20) -> SL should trail to Breakeven (10.0)
  TrackRecordStore.manageActiveTrades('FWRY', 10.22);
  assert.strictEqual(sig.status, 'TRAILING_BE');
  assert.strictEqual(sig.trailingSl, 10.0);

  // Price hits TP1 (10.42) -> TP1_HIT
  TrackRecordStore.manageActiveTrades('FWRY', 10.42);
  assert.strictEqual(sig.status, 'TP1_HIT');
  const stats = TrackRecordStore.getStats();
  assert.strictEqual(stats.winRatePct, 100);
  assert.ok(stats.profitFactor > 0);
  console.log(`PASS: Dynamic Trade Manager & Self-Scoring (WinRate=${stats.winRatePct}%, PF=${stats.profitFactor}).`);

  console.log('--- 2. Testing TelegramBot Formatting ---');
  const txt = TelegramBot.formatSignalMessage({
    symbol: 'COMI',
    grade: 'A+',
    score: 88,
    price: 85.5,
    rvol: 2.4,
    tape: { cvd: 45000 },
    tradeSetup: { entry: 85.5, tp1: 87.0, tp2: 88.5, sl: 84.5, netTp1Pct: 1.2, rrRatio: 1.5, t0Note: 'مؤهل T+0' }
  }, 'تجميع قوي');
  assert.ok(txt.includes('COMI') && txt.includes('85.5') && txt.includes('87'));
  console.log('PASS: TelegramBot formatting verified.');

  console.log('--- 3. Verifying Phase 4 DOM IDs in index.html ---');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  for (const id of ['aiCopilotModal', 'copilotChatLog', 'copilotInput', 'trackRecordModal', 'trackRecordBody', 'halanTokenModal', 'halanTokenInput']) {
    assert.ok(html.includes(`id="${id}"`), `Missing id="${id}"`);
  }
  console.log('PASS: All Phase 4 DOM IDs present.');
}

function httpReq(port, method, urlPath, bodyObj = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const bodyStr = bodyObj ? JSON.stringify(bodyObj) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        ...(bodyStr ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr) } : {}),
        ...headers
      }
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('Timeout')));
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function runHttpTests() {
  console.log('--- 4. Starting server.js on port 3458 for Phase 4 HTTP tests ---');
  const serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: '3458', NO_OPEN_BROWSER: '1', RENDER: 'true', APP_PIN: '2210' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Start timeout')), 15000);
    serverProc.stdout.on('data', d => {
      if (d.toString().includes('EGX PRO')) { clearTimeout(t); resolve(); }
    });
  });

  try {
    const chatRes = await httpReq(3458, 'POST', '/api/ai/chat', { symbol: 'COMI', message: 'ملخص سريع' });
    assert.strictEqual(chatRes.status, 200);
    const chatJson = JSON.parse(chatRes.body);
    assert.strictEqual(chatJson.success, true);
    assert.ok(chatJson.answer && chatJson.answer.includes('COMI'));
    console.log('PASS: POST /api/ai/chat -> 200 OK');

    const trRes = await httpReq(3458, 'GET', '/api/ai/track-record');
    assert.strictEqual(trRes.status, 200);
    assert.strictEqual(JSON.parse(trRes.body).success, true);
    console.log('PASS: GET /api/ai/track-record -> 200 OK');

    const unauth = await httpReq(3458, 'POST', '/api/ai/update-halan-token', { accessToken: '12345678901234567890123' });
    assert.strictEqual(unauth.status, 401);
    const validAuth = 'auth_' + Buffer.from('2210').toString('base64');
    const authRes = await httpReq(3458, 'POST', '/api/ai/update-halan-token', { accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.testtoken' }, { Authorization: `Bearer ${validAuth}` });
    assert.strictEqual(authRes.status, 200);
    console.log('PASS: POST /api/ai/update-halan-token (401 unauth + 200 auth) verified.');
  } finally {
    serverProc.kill('SIGTERM');
  }
}

(async () => {
  runUnitTests();
  await runHttpTests();
  console.log('\nALL PHASE 4 TESTS PASSED!');
})().catch(err => {
  console.error('PHASE 4 TEST FAILED:', err);
  process.exit(1);
});
