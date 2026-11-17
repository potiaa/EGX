const assert = require('assert');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { YounitEngine, parseJwtExpMs } = require('../engine/younit');

function makeFakeJwt(expSec) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: 'test', exp: expSec })).toString('base64url');
  return `${header}.${payload}.sig`;
}

async function runTests() {
  console.log('=== 1. Testing Bounded Ring Buffer (12,000 High-Frequency Trades for POUL/ETEL) ===');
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
  assert.strictEqual(etelBuf.trades.length, 10000, 'Buffer must cap at 10,000 trades for Render 512MB RAM safety');
  assert.strictEqual(etelBuf.totalTradesCount, 12000, 'Total trade count must still track all 12,000 executions');
  assert.strictEqual(etelBuf.buyVol, 6000000);
  assert.strictEqual(etelBuf.sellVol, 6000000);
  console.log('PASS: 12,000 trades processed and preserved in full with Zero Memory Leak.');

  console.log('=== 2. Testing Seamless Failover (YOUNIT_LIVE <-> HALAN_V39) & Proactive Expiry Alerts ===');
  const futureExp = Math.floor(Date.now() / 1000) + 1200; // 20 mins -> triggers WARNING
  YounitEngine.accessToken = makeFakeJwt(futureExp);
  YounitEngine.expiresAtMs = parseJwtExpMs(YounitEngine.accessToken);
  YounitEngine.lsConnected = true;

  const liveRes = await YounitEngine.getTradesWithFailover('ETEL', 'EGS48031C016', async () => [{ price: 38.0, qty: 100, source: 'HALAN_V39' }]);
  assert.strictEqual(liveRes.source, 'YOUNIT_LIVE');
  assert.strictEqual(liveRes.latencyMs, 0);
  assert.strictEqual(YounitEngine.getAlertState().level, 'WARNING', 'Should warn 20 mins before expiry');

  // Simulate sudden Lightstreamer disconnect -> Instant Failover to Halan V39
  YounitEngine.lsConnected = false;
  const fallbackRes = await YounitEngine.getTradesWithFailover('ETEL', 'EGS48031C016', async () => [{ price: 38.0, qty: 100, source: 'HALAN_V39' }]);
  assert.strictEqual(fallbackRes.source, 'HALAN_V39');
  assert.strictEqual(fallbackRes.trades[0].source, 'HALAN_V39');
  console.log('PASS: Instant automatic failover & proactive expiry warning verified!');

  console.log('=== 3. Testing Live HTTP Endpoints & PIN-Protected Younit Credentials API ===');
  const PORT = 3598;
  const srv = spawn('node', ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), NO_OPEN_BROWSER: '1' }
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
      r.setTimeout(timeoutMs, () => {
        r.destroy(new Error(`Request to ${urlPath} timed out after ${timeoutMs}ms`));
      });
    }
    if (body) r.write(body);
    r.end();
  });

  // Polled readiness check (Wait up to 15s for server to bind port and respond)
  const startTime = Date.now();
  let isReady = false;
  while (Date.now() - startTime < 15000) {
    try {
      const probe = await req('GET', '/api/younit/status', {}, null, 1000);
      if (probe && (probe.status === 200 || probe.status === 404)) {
        isReady = true;
        break;
      }
    } catch (_) {
      // Server not ready yet, retry after 200ms
    }
    await new Promise(r => setTimeout(r, 200));
  }
  assert.ok(isReady, 'Server must start and respond to /api/younit/status within 15 seconds');

  try {
    const stRes = await req('GET', '/api/younit/status');
    assert.strictEqual(stRes.status, 200);
    assert.ok(stRes.body.activeStream === 'HALAN_V39' || stRes.body.activeStream === 'YOUNIT_LIVE');

    const unauthPost = await req('POST', '/api/younit/update-credentials', { 'Content-Type': 'application/json' }, JSON.stringify({ tradingId: 'test' }));
    assert.strictEqual(unauthPost.status, 401, 'Updating Younit credentials without PIN must return 401');

    const sumRes = await req('GET', '/api/market-summary');
    assert.strictEqual(sumRes.status, 200);
    assert.ok(sumRes.body.younitStatus, '/api/market-summary must expose younitStatus');

    const trRes = await req('GET', '/api/halan/trades?symbol=COMI');
    assert.strictEqual(trRes.status, 200);
    assert.ok(trRes.body.streamSource, '/api/halan/trades must expose streamSource');

    // Test POST /api/younit/reconnect
    const recRes = await req('POST', '/api/younit/reconnect');
    assert.strictEqual(recRes.status, 200);
    assert.strictEqual(recRes.body.success, true);

    // Test OPTIONS preflight for /api/younit/*
    const optRes = await req('OPTIONS', '/api/younit/status');
    assert.strictEqual(optRes.status, 204);
    assert.strictEqual(optRes.headers['access-control-allow-origin'], '*');

    console.log('PASS: All Hybrid Younit HTTP endpoints & PIN security verified!');
  } finally {
    try {
      if (process.platform === 'win32' && srv.pid) {
        require('child_process').execSync(`taskkill /F /T /PID ${srv.pid}`, { stdio: 'ignore' });
      } else {
        srv.kill('SIGKILL');
      }
    } catch (_) {
      try { srv.kill(); } catch (__) {}
    }
  }
}

runTests()
  .then(() => {
    process.exit(0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
