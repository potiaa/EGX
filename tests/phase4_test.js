const assert = require('assert');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'egx-phase4-'));
process.env.EGX_DATA_DIR = TMP_DATA_DIR;
process.env.EGX_DRY_RUN = '1';

const { TrackRecordStore } = require('../engine/aiAnalyst');
const { TelegramBot } = require('../engine/telegram');

function runUnitTests() {
  console.log('--- 1. Testing TrackRecordStore & Dynamic Trade Manager ---');
  const sessionMs = new Date('2026-11-22T09:00:00Z').getTime(); // 11:00 Cairo continuous session
  TrackRecordStore.signals = [];
  const sig = TrackRecordStore.recordSignal({
    symbol: 'FWRY',
    grade: 'A+',
    score: 91,
    tradeSetup: { entry: 10.0, tp1: 10.4, tp2: 10.8, sl: 9.8, netTp1Pct: 3.45 }
  }, '2026-11-22', { nowMs: sessionMs });
  assert.ok(sig && sig.status === 'OPEN');

  // Price moves halfway to TP1 (10.22) -> SL stays at original sl (no premature 50% TRAILING_BE)
  TrackRecordStore.manageActiveTrades('FWRY', 10.22, null, { nowMs: sessionMs + 60000 });
  assert.strictEqual(sig.status, 'OPEN');
  assert.strictEqual(sig.trailingSl, 9.8);

  // Price hits TP1 (10.42) -> TP1_HIT & trailingSl moves to commission-inclusive breakeven (>= 10.05)
  TrackRecordStore.manageActiveTrades('FWRY', 10.42, null, { nowMs: sessionMs + 120000 });
  assert.strictEqual(sig.status, 'TP1_HIT');
  assert.strictEqual(sig.lifecycleStatus, 'TP1');
  assert.ok(sig.trailingSl >= 10.05, `Expected commission-inclusive BE >= 10.05, got ${sig.trailingSl}`);
  const stats = TrackRecordStore.getStats();
  assert.strictEqual(stats.winRatePct, 100);
  assert.ok(stats.profitFactor > 0);
  TrackRecordStore.signals = [];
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
  for (const id of ['aiCopilotModal', 'copilotChatLog', 'copilotInput', 'trackRecordModal', 'trackRecordBody', 'younitTokenModal', 'halanTokenInput']) {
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
    req.setTimeout(45000, () => req.destroy(new Error('Timeout')));
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function runHttpTests() {
  console.log('--- 4. Starting server.js on port 3458 for isolated Phase 4 HTTP tests ---');
  const serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: '3458', EGX_DATA_DIR: TMP_DATA_DIR, EGX_DRY_RUN: '1', NO_OPEN_BROWSER: '1', RENDER: 'true', APP_PIN: '2210' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Start timeout')), 15000);
    serverProc.stdout.on('data', d => {
      if (d.toString().includes('EGX PRO')) { clearTimeout(t); resolve(); }
    });
  });

  try {
    const unauthChat = await httpReq(3458, 'POST', '/api/ai/chat', { symbol: 'COMI', message: 'ملخص سريع' });
    assert.strictEqual(unauthChat.status, 401, 'POST /api/ai/chat without auth must return 401');

    const loginRes = await httpReq(3458, 'POST', '/api/verify-pin', { pin: '2210' });
    assert.strictEqual(loginRes.status, 200);
    const token = JSON.parse(loginRes.body).token;
    assert.ok(token, 'verify-pin must return token');

    const chatRes = await httpReq(3458, 'POST', '/api/ai/chat', { symbol: 'COMI', message: 'ملخص سريع' }, { Authorization: `Bearer ${token}` });
    assert.strictEqual(chatRes.status, 200);
    const chatJson = JSON.parse(chatRes.body);
    assert.strictEqual(chatJson.success, true);
    assert.ok(chatJson.answer && chatJson.answer.includes('COMI'));
    console.log('PASS: POST /api/ai/chat (401 unauth + 200 auth) -> verified');

    const trRes = await httpReq(3458, 'GET', '/api/ai/track-record');
    assert.strictEqual(trRes.status, 200);
    assert.strictEqual(JSON.parse(trRes.body).success, true);
    console.log('PASS: GET /api/ai/track-record -> 200 OK');

    const unauth = await httpReq(3458, 'POST', '/api/ai/update-halan-token', { accessToken: '12345678901234567890123' });
    assert.strictEqual(unauth.status, 401);
    const authRes = await httpReq(3458, 'POST', '/api/ai/update-halan-token', { accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.testtoken' }, { Authorization: `Bearer ${token}` });
    assert.strictEqual(authRes.status, 200);
    console.log('PASS: POST /api/ai/update-halan-token (401 unauth + 200 auth) verified.');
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
    await runHttpTests();
    console.log('\nALL PHASE 4 TESTS PASSED!');
  } finally {
    try { fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true }); } catch (_) {}
  }
})().catch(err => {
  console.error('PHASE 4 TEST FAILED:', err);
  process.exit(1);
});
