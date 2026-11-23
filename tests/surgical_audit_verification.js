const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execSync } = require('child_process');

const TMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'egx-surgical-'));
process.env.EGX_DATA_DIR = TMP_DATA_DIR;
process.env.EGX_DRY_RUN = '1';

const { YounitEngine } = require('../engine/younit');

function runHttpGet(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: reqPath, timeout: 4000 }, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, json: JSON.parse(body) });
        } catch (e) {
          resolve({ status: res.statusCode, body });
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}

(async () => {
  console.log('=== EGX PRO SURGICAL AUDIT VERIFICATION SUITE ===');

  // 1. YounitEngine Disconnect Safety (No stale quote when lsConnected === false)
  YounitEngine.accessToken = 'eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjk5OTk5OTk5OTl9.sig';
  YounitEngine.expiresAtMs = Date.now() + 3600000;
  YounitEngine.lsConnected = false;
  YounitEngine.summaryBySymbol.set('HDBK', { price: 108.61, high: 110.99, low: 107.02, volume: 464100, value: 50000000, changePct: -1.71, updatedAt: Date.now() });
  assert.strictEqual(YounitEngine.getLiveQuote('HDBK'), null, 'getLiveQuote MUST return null when lsConnected is false!');
  YounitEngine.lsConnected = true;
  const qLive = YounitEngine.getLiveQuote('HDBK');
  assert(qLive && qLive.lastTradePrice === 108.61 && qLive.source === 'YOUNIT_LIVE', 'getLiveQuote should return live data when connected + valid token');
  YounitEngine.lsConnected = false;
  YounitEngine.accessToken = null;
  console.log('PASS [1]: YounitEngine disconnect safety & live quote priority verified.');

  // 2. Per-symbol isolation in YounitEngine trades & summary
  YounitEngine.handleTradeUpdate('COMI', {
    getValue: (k) => ({ m_TicketNumber: 'T_COMI_1', m_TradePrice: '75.50', m_TradeVolume: '1000', m_LastUpdated: new Date().toISOString(), TransactionType: 'BUY' }[k])
  });
  YounitEngine.handleTradeUpdate('AMER', {
    getValue: (k) => ({ m_TicketNumber: 'T_AMER_1', m_TradePrice: '4.24', m_TradeVolume: '5000', m_LastUpdated: new Date().toISOString(), TransactionType: 'SELL' }[k])
  });
  const comiTrades = YounitEngine.tradesBySymbol.get('COMI').trades;
  const amerTrades = YounitEngine.tradesBySymbol.get('AMER').trades;
  assert.strictEqual(comiTrades[0].price, 75.5);
  assert.strictEqual(amerTrades[0].price, 4.24);
  assert.strictEqual(comiTrades.some(t => t.orderNumber === 'T_AMER_1'), false, 'COMI trades must never mix with AMER');
  console.log('PASS [2]: Per-symbol trade buffer isolation (COMI vs AMER) verified.');

  // 3. Static checks for Order Book key preservation & zero hardcoded fake prices
  const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert(serverSrc.includes("HalanBrokerage.callTool('get_active_orders', { isin }"), 'Order Book key (get_active_orders) must be preserved');
  assert(!serverSrc.includes('usdQ?.price || 50.0'), 'No hardcoded 50.0 USD price');
  assert(!serverSrc.includes('goldQ?.price || 2700'), 'No hardcoded 2700 Gold price');

  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert(!appSrc.includes('$2,740.5'), 'No hardcoded $2,740.5 Gold price in UI');
  assert(appSrc.includes('document.hidden'), 'Background tab polling guard must be present');
  assert(appSrc.includes('reqSeq !== symbolSwitchSeq'), 'Symbol switch race-condition guard must be present');

  const chartSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'chart-engine.js'), 'utf8');
  assert(chartSrc.includes('_suppressSubSyncUntil'), 'Sub-chart async sync suppression guard must be present');
  assert(chartSrc.includes('showChartError'), 'Explicit chart error overlay must be present');
  console.log('PASS [3]: Order Book key preservation, zero fake prices, and race-condition guards verified.');

  // 4. Live Local HTTP Server Test (Isolated)
  const testPort = 3477;
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(testPort), EGX_DATA_DIR: TMP_DATA_DIR, EGX_DRY_RUN: '1', APP_PIN: '2210', NO_OPEN_BROWSER: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Server start timeout')), 15000);
    srv.stdout.on('data', (d) => {
      if (d.toString().includes('EGX PRO')) { clearTimeout(t); resolve(); }
    });
    srv.stderr.on('data', () => {});
  });

  try {
    const health = await runHttpGet(testPort, '/api/health');
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.json.ok, true);

    const summary = await runHttpGet(testPort, '/api/market-summary');
    assert.strictEqual(summary.status, 200);
    assert.notStrictEqual(summary.json.usd.price, 50.0, 'Must never report hardcoded 50.0 USD');
    assert.notStrictEqual(summary.json.gold.ounceUsd, 2700, 'Must never report hardcoded 2700 Gold');

    const yStat = await runHttpGet(testPort, '/api/younit/status');
    assert.strictEqual(yStat.status, 200);
    assert.strictEqual(yStat.json.success, true);

    console.log('PASS [4]: Live local HTTP server (/api/health, /api/market-summary, /api/younit/status) verified.');
  } finally {
    try {
      if (process.platform === 'win32' && srv.pid) execSync(`taskkill /F /T /PID ${srv.pid}`, { stdio: 'ignore' });
      else srv.kill('SIGKILL');
    } catch (_) {}
    try { fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true }); } catch (_) {}
  }

  console.log('ALL SURGICAL AUDIT TESTS PASSED!');
})();
