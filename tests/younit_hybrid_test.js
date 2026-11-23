const assert = require('assert');
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const { spawn, execSync } = require('child_process');

const TMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'egx-younit-test-'));
process.env.EGX_DATA_DIR = TMP_DATA_DIR;
process.env.EGX_DRY_RUN = '1';

const { YounitEngine, parseJwtExpMs } = require('../engine/younit');

function makeFakeJwt(expSec) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: 'test', exp: expSec })).toString('base64url');
  return `${header}.${payload}.sig`;
}

async function runTests() {
  console.log('=== 1. Testing Bounded Ring Buffer (12,000 High-Frequency Trades capped at MAX_TRADES_BUFFER=6,000) ===');
  YounitEngine.tradesBySymbol.clear();
  for (let i = 1; i <= 12000; i++) {
    YounitEngine.handleTradeUpdate('ETEL', {
      getValue: (k) => {
        if (k === 'm_TicketNumber') return `T_${i}`;
        if (k === 'm_TradePrice') return 38.50 + (i % 5) * 0.05;
        if (k === 'm_TradeVolume') return 1000;
        if (k === 'm_LastUpdated') return new Date().toISOString();
        if (k === 'TransactionType') return i % 2 === 0 ? 'BUY' : 'SELL';
        return '';
      }
    });
  }
  const etelBuf = YounitEngine.tradesBySymbol.get('ETEL');
  assert.strictEqual(etelBuf.trades.length, YounitEngine.MAX_TRADES_BUFFER, 'Buffer must match YounitEngine.MAX_TRADES_BUFFER');
  assert.strictEqual(YounitEngine.MAX_TRADES_BUFFER, 6000, 'Buffer cap must be 6,000 for Render 512MB RAM safety');
  assert.strictEqual(etelBuf.totalTradesCount, 12000, 'Total trade count must still track all 12,000 executions');
  assert.strictEqual(etelBuf.buyVol, 6000000);
  assert.strictEqual(etelBuf.sellVol, 6000000);
  console.log('PASS: 12,000 trades processed & capped at 6,000 with Zero Memory Leak.');

  console.log('=== 2. Testing Seamless Failover (YOUNIT_LIVE <-> HALAN_V39) & Proactive Expiry Alerts ===');
  const futureExp = Math.floor(Date.now() / 1000) + 600; // 10 mins -> inside 15-min WARNING window
  YounitEngine.accessToken = makeFakeJwt(futureExp);
  YounitEngine.expiresAtMs = parseJwtExpMs(YounitEngine.accessToken);
  YounitEngine.lsConnected = true;

  const liveRes = await YounitEngine.getTradesWithFailover('ETEL', 'EGS48031C016', async () => [{ price: 38.0, qty: 100, source: 'HALAN_V39' }]);
  assert.strictEqual(liveRes.source, 'YOUNIT_LIVE');
  assert.strictEqual(liveRes.latencyMs, 0);
  assert.strictEqual(YounitEngine.getAlertState().level, 'WARNING', 'Should warn within 15 mins before expiry');

  YounitEngine.lsConnected = false;
  const fallbackRes = await YounitEngine.getTradesWithFailover('ETEL', 'EGS48031C016', async () => [{
    orderNumber: 'HLN_FAILOVER_1',
    time: Date.now() + 24 * 3600 * 1000,
    price: 38.0,
    qty: 100,
    source: 'HALAN_V39'
  }]);
  assert.strictEqual(fallbackRes.source, 'HALAN_V39');
  assert.strictEqual(fallbackRes.trades[0].source, 'HALAN_V39');
  console.log('PASS: Instant automatic failover & proactive expiry warning verified!');

  console.log('=== 3. Testing Live HTTP Endpoints & PIN-Protected Younit APIs ===');
  const PORT = 3598;
  const srv = spawn('node', ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), EGX_DATA_DIR: TMP_DATA_DIR, EGX_DRY_RUN: '1', NO_OPEN_BROWSER: '1', APP_PIN: '2210' }
  });

  const req = (method, urlPath, headers = {}, body = null, timeoutMs = 60000) => new Promise((resolve, reject) => {
    const r = http.request({ hostname: '127.0.0.1', port: PORT, path: urlPath, method, headers }, (res) => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(d || '{}') });
        } catch (_) {
          resolve({ status: res.statusCode, headers: res.headers, body: d });
        }
      });
    });
    r.on('error', (err) => reject(err));
    if (timeoutMs > 0) {
      r.setTimeout(timeoutMs, () => r.destroy(new Error(`Request to ${urlPath} timed out after ${timeoutMs}ms`)));
    }
    if (body) r.write(body);
    r.end();
  });

  const startTime = Date.now();
  let isReady = false;
  while (Date.now() - startTime < 15000) {
    try {
      const probe = await req('GET', '/api/younit/status', {}, null, 1000);
      if (probe && (probe.status === 200 || probe.status === 404)) {
        isReady = true;
        break;
      }
    } catch (_) { }
    await new Promise(r => setTimeout(r, 200));
  }
  assert.ok(isReady, 'Server must start and respond to /api/younit/status within 15 seconds');

  try {
    const stRes = await req('GET', '/api/younit/status');
    assert.strictEqual(stRes.status, 200);
    assert.ok(stRes.body.activeStream === 'HALAN_V39' || stRes.body.activeStream === 'YOUNIT_LIVE');

    const unauthPost = await req('POST', '/api/younit/update-credentials', { 'Content-Type': 'application/json' }, JSON.stringify({ tradingId: 'test' }));
    assert.strictEqual(unauthPost.status, 401, 'Updating Younit credentials without PIN must return 401');

    const unauthRec = await req('POST', '/api/younit/reconnect');
    assert.strictEqual(unauthRec.status, 401, 'Younit reconnect without PIN must return 401');

    const loginRes = await req('POST', '/api/verify-pin', { 'Content-Type': 'application/json' }, JSON.stringify({ pin: '2210' }));
    assert.strictEqual(loginRes.status, 200);
    const token = loginRes.body.token;

    const sumRes = await req('GET', '/api/market-summary');
    assert.strictEqual(sumRes.status, 200);
    assert.ok(sumRes.body.younitStatus, '/api/market-summary must expose younitStatus');

    const trRes = await req('GET', '/api/halan/trades?symbol=COMI');
    assert.strictEqual(trRes.status, 200);
    assert.ok(trRes.body.streamSource, '/api/halan/trades must expose streamSource');

    const recRes = await req('POST', '/api/younit/reconnect', { Authorization: `Bearer ${token}` });
    assert.strictEqual(recRes.status, 200);
    assert.strictEqual(recRes.body.success, true);

    const optRes = await req('OPTIONS', '/api/younit/status', { Origin: 'http://127.0.0.1:3598' });
    assert.strictEqual(optRes.status, 204);
    assert.strictEqual(optRes.headers['access-control-allow-origin'], 'http://127.0.0.1:3598');

    console.log('PASS: All Hybrid Younit HTTP endpoints & PIN security verified!');
  } finally {
    try {
      if (process.platform === 'win32' && srv.pid) execSync(`taskkill /F /T /PID ${srv.pid}`, { stdio: 'ignore' });
      else srv.kill('SIGKILL');
    } catch (_) {
      try { srv.kill(); } catch (__) { }
    }
  }
}

runTests()
  .finally(() => {
    try { fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true }); } catch (_) { }
  })
  .then(() => { process.exit(0); })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
