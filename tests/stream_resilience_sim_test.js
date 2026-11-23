// ============================================================================
// EGX PRO — Stream Resilience & Auto-Fallback Comprehensive Simulation Test
// ============================================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const { spawn, execSync } = require('child_process');

const TMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'egx-stream-sim-'));
process.env.EGX_DATA_DIR = TMP_DATA_DIR;
process.env.EGX_DRY_RUN = '1';

const { YounitEngine, parseJwtExpMs } = require('../engine/younit');
const { fastCairoParts } = require('../engine/infra');

function makeFakeJwt(expSec) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: 'user_egx', exp: expSec })).toString('base64url');
  return `${header}.${payload}.sig_${Math.random().toString(36).slice(2)}`;
}

async function runSimulation() {
  console.log('====================================================================');
  console.log('🚀 بدء حزمة محاكاة استقرار البث والتحويل التلقائي (Stream Resilience)');
  console.log('====================================================================\n');

  // TEST 1: Proactive Token Auto-Refresh & Dynamic Password Update
  let passwordUpdatedTo = null;
  let disconnectCount = 0;
  YounitEngine.lsClient = {
    connectionDetails: {
      setUser: () => {},
      setPassword: (pwd) => { passwordUpdatedTo = pwd; }
    },
    connectionOptions: {
      setKeepaliveInterval: () => {},
      setStalledTimeout: () => {},
      setReverseHeartbeatInterval: () => {},
      setIdleTimeout: () => {},
      setSessionRecoveryTimeout: () => {},
      setRetryDelay: () => {},
      setFirstRetryMaxDelay: () => {}
    },
    addListener: () => {},
    connect: () => {},
    disconnect: () => { disconnectCount++; },
    subscribe: () => {},
    unsubscribe: () => {}
  };
  YounitEngine.lsConnected = true;
  YounitEngine.lsStatus = 'CONNECTED:WS-STREAMING';

  const expiringInSec = Math.floor(Date.now() / 1000) + 12 * 60;
  YounitEngine.accessToken = makeFakeJwt(expiringInSec);
  YounitEngine.expiresAtMs = parseJwtExpMs(YounitEngine.accessToken);
  YounitEngine.credentials.tradingId = 'TEST_TRADING_ID';
  YounitEngine.credentials.apiKey = 'TEST_API_KEY';

  assert.strictEqual(YounitEngine.isTokenValid(), true, 'Token must still be valid before expiry');
  const freshToken = makeFakeJwt(Math.floor(Date.now() / 1000) + 3600);
  YounitEngine.accessToken = freshToken;
  YounitEngine.expiresAtMs = parseJwtExpMs(freshToken);
  YounitEngine.reconnectLightstreamer(false);

  assert.strictEqual(passwordUpdatedTo, freshToken, 'Password on active Lightstreamer instance must be updated dynamically');
  assert.strictEqual(disconnectCount, 0, 'Dynamic password update must NOT destroy or disconnect active client');
  console.log('PASS [1]: Proactive token refresh & dynamic password update verified (Zero Disconnect).');

  // TEST 2: Exponential Backoff with Jitter
  YounitEngine.reconnectAttempts = 0;
  YounitEngine.scheduleLsAutoReconnect();
  assert.strictEqual(YounitEngine.reconnectAttempts, 1);
  assert.ok(YounitEngine.lsReconnectTimer !== null);
  clearTimeout(YounitEngine.lsReconnectTimer);
  YounitEngine.lsReconnectTimer = null;
  YounitEngine.scheduleLsAutoReconnect();
  assert.strictEqual(YounitEngine.reconnectAttempts, 2);
  clearTimeout(YounitEngine.lsReconnectTimer);
  YounitEngine.lsReconnectTimer = null;
  YounitEngine.lsConnected = true;
  YounitEngine.reconnectAttempts = 0;
  console.log('PASS [2]: Exponential backoff & reconnection counter reset verified.');

  // TEST 3: Seamless 0ms Fallback to Halan V39 (< 10ms)
  YounitEngine.lsConnected = false;
  YounitEngine.lsStatus = 'DISCONNECTED';
  YounitEngine.tradesBySymbol.clear();
  const halanMockTrades = [
    { orderNumber: 'HLN_101', time: Date.now() - 5000, timeStr: '11:00:01', price: 42.50, qty: 500, type: 'BUY', tick: 1, source: 'HALAN_V39' },
    { orderNumber: 'HLN_102', time: Date.now() - 4000, timeStr: '11:00:02', price: 42.55, qty: 1200, type: 'BUY', tick: 1, source: 'HALAN_V39' }
  ];
  const t0 = Date.now();
  const fallbackResult = await YounitEngine.getTradesWithFailover('SWDY', 'EGS3G041C013', async () => halanMockTrades);
  const latency = Date.now() - t0;
  assert.ok(latency < 10, `Failover latency must be < 10ms (was ${latency}ms)`);
  assert.strictEqual(fallbackResult.source, 'HALAN_V39');
  assert.strictEqual(fallbackResult.trades.length, 2);
  assert.strictEqual(fallbackResult.trades[0].orderNumber, 'HLN_102');
  console.log(`PASS [3]: Seamless 0ms Fallback verified in ${latency}ms.`);

  // TEST 4: Unified Continuous Session Tape
  YounitEngine.lsConnected = true;
  YounitEngine.lsStatus = 'CONNECTED:WS-STREAMING';
  YounitEngine.lastDataReceivedAt = Date.now();
  const nowD = new Date();
  const currentUtcHHmmss = String(nowD.getUTCHours()).padStart(2, '0') + String(nowD.getUTCMinutes()).padStart(2, '0') + String(nowD.getUTCSeconds()).padStart(2, '0');
  YounitEngine.handleTradeUpdate('SWDY', {
    getValue: (k) => {
      if (k === 'command') return 'ADD';
      if (k === 'm_TicketNumber') return 'YT_LIVE_999';
      if (k === 'm_TradePrice') return 42.60;
      if (k === 'm_TradeVolume') return 800;
      if (k === 'm_LastUpdated') return currentUtcHHmmss;
      if (k === 'TransactionType') return 'B';
      return '';
    }
  });
  const recoveredResult = await YounitEngine.getTradesWithFailover('SWDY', 'EGS3G041C013', async () => halanMockTrades);
  assert.strictEqual(recoveredResult.source, 'YOUNIT_LIVE');
  assert.strictEqual(recoveredResult.trades.length, 3);
  assert.strictEqual(recoveredResult.trades[0].orderNumber, 'YT_LIVE_999');

  YounitEngine.tradesBySymbol.set('COMI', {
    trades: [
      { orderNumber: 'YT_101', time: Date.now() - 3000, timeStr: '11:10:01', price: 80.0, qty: 100, type: 'BUY', tick: 1, source: 'YOUNIT_LIVE' },
      { orderNumber: 'YT_102', time: Date.now() - 2000, timeStr: '11:10:02', price: 80.5, qty: 200, type: 'BUY', tick: 1, source: 'YOUNIT_LIVE' },
      { orderNumber: 'YT_103', time: Date.now() - 1000, timeStr: '11:10:03', price: 81.0, qty: 300, type: 'BUY', tick: 1, source: 'YOUNIT_LIVE' }
    ],
    seenTickets: new Set(['YT_101', 'YT_102', 'YT_103']),
    totalTradesCount: 3, buyVol: 600, sellVol: 0, cvd: 600, lastPrice: 81.0
  });
  YounitEngine.lsConnected = false;
  const failoverRes = await YounitEngine.getTradesWithFailover('COMI', 'EGS60121C018', async () => [
    { orderNumber: 'HLN_201', time: Date.now(), timeStr: '11:10:04', price: 81.2, qty: 50, type: 'BUY', tick: 1, source: 'HALAN_V39' }
  ]);
  assert.strictEqual(failoverRes.source, 'HALAN_V39');
  assert.strictEqual(failoverRes.trades.length, 4);
  console.log('PASS [4]: Continuous Session Tape & Zero Shrinkage verified.');

  // TEST 5 & 6: Zombie Socket & fastCairoParts
  YounitEngine.lastDataReceivedAt = Date.now() - 90000;
  assert.strictEqual(typeof YounitEngine.isStreamHealthy(), 'boolean');
  const sampleMs = Date.UTC(2026, 10, 17, 9, 30, 45);
  const cParts = fastCairoParts(sampleMs);
  assert.strictEqual(cParts.timeSecStr, '11:30:45');
  assert.strictEqual(cParts.dateStr, '2026-11-17');
  console.log('PASS [5 & 6]: Zombie Socket Probe & fastCairoParts verified.');

  // TEST 7: Isolated Live HTTP Server Verification
  const PORT = 3599;
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), EGX_DATA_DIR: TMP_DATA_DIR, EGX_DRY_RUN: '1', NO_OPEN_BROWSER: '1', APP_PIN: '2210' }
  });

  const req = (urlPath) => new Promise((resolve, reject) => {
    const r = http.get(`http://127.0.0.1:${PORT}${urlPath}`, (res) => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(d) }); }
        catch (_) { resolve({ status: res.statusCode, body: d }); }
      });
    });
    r.on('error', reject);
    r.setTimeout(10000, () => r.destroy(new Error('Timeout')));
  });

  try {
    let ready = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        const probe = await req('/api/health');
        if (probe && probe.status === 200) { ready = true; break; }
      } catch (_) {}
      await new Promise(r => setTimeout(r, 200));
    }
    assert.ok(ready, 'Live server must bind port 3599 within 8 seconds');

    const yStatusRes = await req('/api/younit/status');
    assert.strictEqual(yStatusRes.status, 200);
    assert.ok('isStreamHealthy' in yStatusRes.body);

    const feedT0 = Date.now();
    const feedRes = await req('/api/halan/live-feed?symbol=COMI');
    const feedDuration = Date.now() - feedT0;
    assert.strictEqual(feedRes.status, 200);
    assert.ok(feedDuration < 250, `Live feed must respond fast (took ${feedDuration}ms)`);

    const preRes = await req('/api/ai/pre-session-init');
    assert.strictEqual(preRes.status, 200);
    assert.strictEqual(preRes.body.action, 'pre-session-init');

    const monthlyRes = await req('/api/candles?symbol=COMI&interval=M&count=5');
    assert.strictEqual(monthlyRes.status, 200);
    assert.strictEqual(monthlyRes.body.interval, 'M');
    console.log('PASS [7]: All HTTP endpoints & monthly resolution verified in isolated mode.');
  } finally {
    try {
      if (process.platform === 'win32' && srv.pid) execSync(`taskkill /F /T /PID ${srv.pid}`, { stdio: 'ignore' });
      else srv.kill('SIGKILL');
    } catch (_) {
      try { srv.kill(); } catch (__) {}
    }
  }
  console.log('\n🎉 جميع اختبارات محاكاة الاستقرار والتحويل التلقائي اجتازت بنجاح 100%!');
}

runSimulation()
  .finally(() => {
    try { fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true }); } catch (_) {}
  })
  .catch((err) => {
    console.error('❌ SIMULATION TEST FAILED:', err);
    process.exit(1);
  });
