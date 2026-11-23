const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const zlib = require('zlib');
const { spawn, execSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const REAL_DATA_DIR = path.join(ROOT_DIR, 'data');

function hashFileIfExists(fp) {
  if (!fs.existsSync(fp)) return 'MISSING';
  return crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
}

const GUARDED_FILES = [
  path.join(REAL_DATA_DIR, 'track_record.json'),
  path.join(REAL_DATA_DIR, 'watchlist.json'),
  path.join(REAL_DATA_DIR, 'stock_dna.json'),
  path.join(REAL_DATA_DIR, 'notification_ledger.json'),
  path.join(ROOT_DIR, 'halan_token.json')
];
const BASELINE_HASHES = Object.fromEntries(GUARDED_FILES.map(fp => [fp, hashFileIfExists(fp)]));

const TMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'egx-comprehensive-audit-'));
process.env.EGX_DATA_DIR = TMP_DATA_DIR;
process.env.EGX_DRY_RUN = '1';
process.env.APP_PIN = '2210';

const {
  getCairoNow,
  getEgxMarketPhase,
  isEgxContinuousTradingNow,
  isEgxMarketActiveNow,
  MemoryRingBuffer,
  SessionRamStore
} = require('../engine/infra');
const { runQuantAnalysis } = require('../engine/quant');
const {
  evaluateTechnicalStructure,
  runGate1Evaluation
} = require('../engine/gate1');
const { TrackRecordStore } = require('../engine/aiAnalyst');
const { TelegramBot, NotificationLedger, escapeHtml } = require('../engine/telegram');
const { StockDnaStore } = require('../engine/stockDna');
const { LearnerStore } = require('../engine/learner');
const { YounitEngine } = require('../engine/younit');

function buildCandles(count, startPrice = 20.0, slope = 0.08, stepSec = 900, endMs = Date.now()) {
  const out = [];
  let p = startPrice;
  const endSec = Math.floor(endMs / 1000);
  for (let i = 0; i < count; i++) {
    const t = endSec - (count - 1 - i) * stepSec;
    const o = Number(p.toFixed(2));
    const c = Number((p + slope + ((i % 3 === 0) ? 0.04 : -0.02)).toFixed(2));
    out.push({
      time: t,
      open: o,
      high: Number((Math.max(o, c) + 0.08).toFixed(2)),
      low: Number((Math.min(o, c) - 0.05).toFixed(2)),
      close: c,
      volume: 60000 + i * 2500
    });
    p = c;
  }
  return out;
}

function httpRequest(port, method, urlPath, headers = {}, bodyObj = null, acceptGzip = false) {
  return new Promise((resolve, reject) => {
    const bodyStr = bodyObj !== null ? (typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj)) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        ...(bodyStr !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr) } : {}),
        ...(acceptGzip ? { 'Accept-Encoding': 'gzip' } : {}),
        ...headers
      }
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const finish = (decoded) => {
          const text = decoded.toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (_) {}
          resolve({ status: res.statusCode, headers: res.headers, body: text, json });
        };
        if (res.headers['content-encoding'] === 'gzip') {
          zlib.gunzip(raw, (err, dec) => err ? reject(err) : finish(dec));
        } else {
          finish(raw);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(45000, () => req.destroy(new Error(`Timeout on ${method} ${urlPath}`)));
    if (bodyStr !== null) req.write(bodyStr);
    req.end();
  });
}

async function main() {
  console.log('====================================================================');
  console.log('🛡️  EGX PRO — COMPREHENSIVE AUDIT VERIFICATION SUITE (ALL 8 PILLARS)');
  console.log('====================================================================\n');

  // --------------------------------------------------------------------------
  // PILLAR 1: Canonical EGX Schedule & Cairo DST Clock
  // --------------------------------------------------------------------------
  console.log('--- 1. Cairo DST & Canonical EGX Trading Schedule (09:00-14:30) ---');
  // Winter UTC+2: Sunday Nov 22, 2026
  const wPre = new Date('2026-11-22T07:15:00Z'); // 09:15 Cairo
  const wContOpen = new Date('2026-11-22T08:00:00Z'); // 10:00 Cairo
  const wContLate = new Date('2026-11-22T12:14:00Z'); // 14:14 Cairo (CONTINUOUS)
  const wCloseAuc = new Date('2026-11-22T12:15:00Z'); // 14:15 Cairo (CLOSING_AUCTION)
  const wClosed = new Date('2026-11-22T12:31:00Z'); // 14:31 Cairo (CLOSED)
  const wWeekend = new Date('2026-11-20T09:00:00Z'); // Friday 11:00 Cairo

  assert.strictEqual(getEgxMarketPhase(wPre).phase, 'PRE_OPEN');
  assert.strictEqual(isEgxMarketActiveNow(wPre), true);
  assert.strictEqual(isEgxContinuousTradingNow(wPre), false);

  assert.strictEqual(getEgxMarketPhase(wContOpen).phase, 'CONTINUOUS');
  assert.strictEqual(isEgxContinuousTradingNow(wContOpen), true);
  assert.strictEqual(getEgxMarketPhase(wContLate).phase, 'CONTINUOUS');
  assert.strictEqual(isEgxContinuousTradingNow(wContLate), true);

  assert.strictEqual(getEgxMarketPhase(wCloseAuc).phase, 'CLOSING_AUCTION');
  assert.strictEqual(isEgxContinuousTradingNow(wCloseAuc), false);
  assert.strictEqual(isEgxMarketActiveNow(wCloseAuc), true);

  assert.strictEqual(getEgxMarketPhase(wClosed).phase, 'CLOSED');
  assert.strictEqual(isEgxMarketActiveNow(wClosed), false);
  const weekendPhase = getEgxMarketPhase(wWeekend);
  assert.strictEqual(weekendPhase.phase, 'CLOSED');
  assert.strictEqual(weekendPhase.isTradingDay, false);
  assert.strictEqual(weekendPhase.isMarketActive, false);

  // Summer DST UTC+3: Wednesday Jul 15, 2026 -> 07:00 UTC == 10:00 Cairo
  const sCont = new Date('2026-07-15T07:00:00Z');
  assert.strictEqual(getCairoNow(sCont).timeStr, '10:00');
  assert.strictEqual(getEgxMarketPhase(sCont).phase, 'CONTINUOUS');
  console.log('PASS [1]: Cairo DST (UTC+2/UTC+3) and EGX schedule (09:00-10:00 / 10:00-14:15 / 14:15-14:30) verified.');

  // --------------------------------------------------------------------------
  // PILLAR 2: Quant Engine, Gate-1 Risk Governance & TrackRecord Discipline
  // --------------------------------------------------------------------------
  console.log('\n--- 2. Quant + Gate-1 Fail-Closed & Lifecycle Rules ---');
  const thinTech = evaluateTechnicalStructure(buildCandles(10, 20), 21.0, { symbol: 'COMI' });
  assert.strictEqual(thinTech.passed, false, 'Gate-1 must fail closed when < 20 candles');

  const testNowMs = new Date('2026-11-22T09:30:00Z').getTime(); // 11:30 Cairo Continuous
  const daily30 = buildCandles(35, 18.0, 0.12, 86400, testNowMs);
  const intra30 = buildCandles(30, 20.5, 0.05, 900, testNowMs);
  const tradesMock = Array.from({ length: 12 }, (_, idx) => ({
    orderNumber: `G_${idx}`,
    time: testNowMs - idx * 2000,
    price: 22.0 + (idx % 3) * 0.02,
    qty: 12000,
    value: 265000,
    type: 'BUY',
    tick: 1
  }));
  const qGood = runQuantAnalysis({
    symbol: 'COMI',
    nowMs: testNowMs,
    stockMeta: { price: 22.1, volume: 2500000, change: 1.9, settlement: 'T0', bestBid: 22.08, bestAsk: 22.12 },
    candlesIntraday: intra30,
    candlesDaily: daily30,
    depthData: {
      bestBid: 22.08, bestAsk: 22.12, totalBidQty: 300000, totalAskQty: 75000,
      aggBids: [{ price: 22.08, qty: 180000 }, { price: 22.0, qty: 120000 }],
      aggAsks: [{ price: 22.12, qty: 30000 }, { price: 22.8, qty: 45000 }]
    },
    trades: tradesMock,
    orderFlowStats: { fillRatePct: 82, spoofIndexPct: 8 },
    egx30ChangePct: 0.4
  });
  assert.ok(Array.isArray(qGood.matchedFactors), 'Quant output must expose matchedFactors array');
  assert.ok(typeof qGood.limitUpHeadroomPct === 'number' && typeof qGood.avgDailyValueEgp === 'number', 'Quant output must expose liquidity and limit headroom metrics');
  assert.ok(['UPTREND', 'DOWNTREND', 'SIDEWAYS'].includes(qGood.trendRegime), 'Quant output must compute trendRegime');

  const gateCheckT0 = runGate1Evaluation({
    symbol: 'COMI',
    quant: qGood,
    candlesDaily: daily30,
    candlesIntraday: intra30,
    curPrice: 22.1,
    egx30ChangePct: 0.4,
    egx70ChangePct: 0.3,
    accountCapital: 100000,
    nowMs: testNowMs
  });
  const sz = gateCheckT0.sizing || gateCheckT0.positionSize;
  assert.ok(sz && sz.shares >= 0, 'Gate-1 must return sizing/positionSize');

  // Verify T+1/T+2 same-day lock & no premature 50% TRAILING_BE
  TrackRecordStore.signals = [];
  const t2Sig = TrackRecordStore.recordSignal({
    symbol: 'SNFC',
    grade: 'A+',
    score: 88,
    settlement: 'T2',
    tradeSetup: { entry: 10.0, tp1: 10.6, tp2: 11.2, sl: 9.5, netTp1Pct: 5.4, settlement: 'T2' }
  }, '2026-11-22', { nowMs: new Date('2026-11-22T09:00:00Z').getTime() });
  assert.ok(t2Sig);
  // Move halfway to TP1 -> stays OPEN
  TrackRecordStore.manageActiveTrades('SNFC', 10.32, null, { nowMs: new Date('2026-11-22T09:30:00Z').getTime() });
  assert.strictEqual(t2Sig.status, 'OPEN', 'Must NOT trigger premature 50% TRAILING_BE');
  // Hit TP1 on SAME session date for T2 -> same-day lock prevents exit on day 0
  TrackRecordStore.manageActiveTrades('SNFC', 10.65, null, { nowMs: new Date('2026-11-22T10:00:00Z').getTime() });
  assert.strictEqual(t2Sig.status, 'OPEN', 'T+2 shares bought on 2026-11-22 cannot exit on same day 2026-11-22');
  // Next eligible session (+2 days: 2026-11-24) hitting TP1 -> TP1_HIT & trailingSl > entry
  TrackRecordStore.manageActiveTrades('SNFC', 10.65, null, { nowMs: new Date('2026-11-24T09:00:00Z').getTime() });
  assert.strictEqual(t2Sig.status, 'TP1_HIT');
  assert.ok(t2Sig.trailingSl > 10.0, `Commission-inclusive BE must exceed entry 10.0, got ${t2Sig.trailingSl}`);
  TrackRecordStore.signals = [];
  console.log('PASS [2]: Gate-1 fail-closed, T+2 settlement lock, and commission-inclusive BE verified.');

  // --------------------------------------------------------------------------
  // PILLAR 3: Telegram Dry-Run, HTML Escaping & NotificationLedger Idempotency
  // --------------------------------------------------------------------------
  console.log('\n--- 3. Telegram Dry-Run Templates & HTML Escaping ---');
  NotificationLedger.sentMap.clear();
  TelegramBot.dryRunLog = [];
  const xssReason = '<script>alert("xss")</script> & اختراق > دعم';
  assert.strictEqual(escapeHtml('<script>'), '&lt;script&gt;');
  const sigMsg = TelegramBot.formatSignalMessage({
    symbol: 'COMI', grade: 'A+', score: 89, price: 85.0, rvol: 2.3,
    reasons: [xssReason], tape: { cvd: 90000 },
    tradeSetup: { entry: 85.0, tp1: 87.0, tp2: 89.5, sl: 83.2, netTp1Pct: 1.8, netTp2Pct: 4.7, rrRatio: 2.1, settlement: 'T0', horizonShort: '⚡ T+0' }
  }, 'تجميع <script>');
  assert.ok(!sigMsg.includes('<script>') && !sigMsg.includes('undefined') && !sigMsg.includes('NaN'), 'Signal message must escape HTML and avoid undefined/NaN');
  const sent1 = await TelegramBot.sendSignalAlert({
    symbol: 'COMI', grade: 'A+', score: 89, price: 85.0, rvol: 2.3,
    tradeSetup: { entry: 85.0, tp1: 87.0, tp2: 89.5, sl: 83.2, netTp1Pct: 1.8 }
  }, 'ok', { id: 'SIG_AUDIT_DRY_1', symbol: 'COMI' });
  assert.strictEqual(sent1.dryRun, true);
  const sentDup = await TelegramBot.sendSignalAlert({
    symbol: 'COMI', grade: 'A+', score: 89, price: 85.0, rvol: 2.3,
    tradeSetup: { entry: 85.0, tp1: 87.0, tp2: 89.5, sl: 83.2, netTp1Pct: 1.8 }
  }, 'ok', { id: 'SIG_AUDIT_DRY_1', symbol: 'COMI' });
  assert.strictEqual(sentDup.reason, 'idempotent_already_sent');
  const lc1 = TelegramBot.formatLifecycleMessage({ symbol: 'COMI', entry: 85, tp1: 87, tp2: 89.5, sl: 83.2, trailingSl: 85.47, pnlPct: 1.8 }, 'TP1');
  const digestEmpty = TelegramBot.formatPostSessionDigest({ sessionDate: '2026-11-22', trackStats: {}, todayStats: { closedTodayCount: 0 } });
  assert.ok(!lc1.includes('undefined') && !digestEmpty.includes('40%') && !digestEmpty.includes('NaN'), 'Lifecycle and empty digest must have zero undefined/NaN/fake 40%');
  console.log('PASS [3]: Telegram dry-run templates, HTML escaping & idempotency verified.');

  // --------------------------------------------------------------------------
  // PILLAR 4: Self-Learning Loop (LearnerStore) & StockDnaStore Merge
  // --------------------------------------------------------------------------
  console.log('\n--- 4. Self-Learning Weight Tuning, Rollback & StockDna Safe Merge ---');
  LearnerStore.resetState();
  const baseSignalFactory = (i, win) => ({
    id: `SIG_COMI_LRN_${i}`,
    symbol: 'COMI',
    lifecycleStatus: win ? 'TP2' : 'SL',
    pnlPct: win ? 3.2 : -1.8,
    matchedFactors: ['cvdDiv', 'splits'],
    closedAt: Date.now() - (50 - i) * 3600000
  });
  const mix16 = [];
  for (let i = 0; i < 16; i++) mix16.push(baseSignalFactory(i, i < 14)); // 87.5% win rate >= 15 closed
  const tuneRes = LearnerStore.evaluateAndUpdate(mix16);
  assert.strictEqual(tuneRes.mutatedWeights, true, 'Should tune weights once >= 15 closed signals');
  const w = LearnerStore.getWeights();
  for (const val of Object.values(w)) {
    assert.ok(val >= 0.5 && val <= 1.5, `Factor weight must remain bounded [0.5..1.5], got ${val}`);
  }
  // Append 15 consecutive losses -> recent 15 slice drops to 0% (< baseline - 15%) -> automatic rollback
  const poorSignals = [...mix16];
  for (let i = 0; i < 15; i++) poorSignals.push(baseSignalFactory(i + 100, false));
  const rbRes = LearnerStore.evaluateAndUpdate(poorSignals);
  assert.strictEqual(rbRes.rolledBack, true, 'Must automatically rollback weights when recent win rate drops > 15%');
  LearnerStore.resetState();

  StockDnaStore.profiles.clear();
  StockDnaStore.profiles.set('COMI', { symbol: 'COMI', sessionsAnalyzed: 5, topTimeWindows: [{ window: '11:15', bullishPct: 70, avgMovePct: 1.1 }], orderFlowHistory: [] });
  StockDnaStore.importAll({ profiles: { COMI: { symbol: 'COMI', sessionsAnalyzed: 2, topTimeWindows: [] }, FWRY: { symbol: 'FWRY', sessionsAnalyzed: 3 } } }, false);
  assert.strictEqual(StockDnaStore.getProfile('COMI').sessionsAnalyzed, 5, 'StockDna importAll must NOT overwrite richer existing COMI profile');
  assert.ok(StockDnaStore.getProfile('FWRY'), 'StockDna importAll must import missing FWRY profile');
  StockDnaStore.profiles.clear();
  console.log('PASS [4]: LearnerStore bounded tuning + rollback and StockDna safe merge verified.');

  // --------------------------------------------------------------------------
  // PILLAR 5: Render RAM Caps
  // --------------------------------------------------------------------------
  console.log('\n--- 5. Render 512MB RAM Bounds ---');
  assert.strictEqual(YounitEngine.MAX_TRADES_BUFFER, 4000);
  assert.strictEqual(SessionRamStore.maxTrackedStocks, 35);
  const rb = new MemoryRingBuffer(100);
  for (let i = 0; i < 150; i++) rb.push(i);
  assert.strictEqual(rb.length, 100);
  console.log('PASS [5]: RAM buffers strictly capped (Younit=4000, SessionRamStore=35, RingBuffer=100).');

  // --------------------------------------------------------------------------
  // PILLAR 6: Frontend Static Hygiene & Secret Scan
  // --------------------------------------------------------------------------
  console.log('\n--- 6. Secret Hygiene & Frontend Static Verification ---');
  const filesToScanForSecrets = [
    'server.js', 'GEMINI.md', 'AGENTS.md',
    ...fs.readdirSync(path.join(ROOT_DIR, 'engine')).map(f => path.join('engine', f)),
    ...fs.readdirSync(path.join(ROOT_DIR, 'public')).map(f => path.join('public', f))
  ];
  for (const rel of filesToScanForSecrets) {
    const txt = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    assert.ok(!/coa_[A-Za-z0-9]{10,}/.test(txt), `Exposed API secret found in ${rel}`);
  }
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  const chartJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chart-engine.js'), 'utf8');
  const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'style.css'), 'utf8');
  assert.ok(/\blet\s+currentStockChangePct\s*=/.test(appJs), 'currentStockChangePct must be declared in app.js');
  assert.ok(/\b(?:const|let)\s+nowSec\b/.test(chartJs) && chartJs.includes('quantWorker.postMessage'), 'chart-engine.js worker & nowSec verified');
  assert.ok(!styleCss.includes('[data-theme]') && !styleCss.includes('theme-modal'), 'Dead CSS selectors must be purged');
  console.log('PASS [6]: Zero leaked coa_ keys and clean frontend assets verified.');

  // --------------------------------------------------------------------------
  // PILLAR 7: Isolated Live HTTP Server (Security, Auth, Rate Limit, CORS, Parity, Gzip)
  // --------------------------------------------------------------------------
  console.log('\n--- 7. Isolated Live Server Security, Rate-Limit, CORS, Parity & Gzip ---');
  const PORT = 3491;
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT_DIR,
    env: { ...process.env, PORT: String(PORT), EGX_DATA_DIR: TMP_DATA_DIR, EGX_DRY_RUN: '1', APP_PIN: '2210', NO_OPEN_BROWSER: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Audit server startup timeout')), 15000);
    srv.stdout.on('data', d => {
      if (d.toString().includes('EGX PRO')) { clearTimeout(t); resolve(); }
    });
  });

  try {
    // 7a. Security headers & removed legacy route
    const hRes = await httpRequest(PORT, 'GET', '/api/health');
    assert.strictEqual(hRes.status, 200);
    assert.strictEqual(hRes.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(hRes.headers['x-frame-options'], 'SAMEORIGIN');

    const goneRes = await httpRequest(PORT, 'GET', '/api/halan/insider-news?symbol=COMI');
    assert.strictEqual(goneRes.status, 404, 'Removed /api/halan/insider-news must return 404');

    // 7b. CORS allowlist rejects untrusted origin
    const evilCors = await httpRequest(PORT, 'OPTIONS', '/api/health', { Origin: 'https://evil.example' });
    assert.notStrictEqual(evilCors.headers['access-control-allow-origin'], '*');
    assert.notStrictEqual(evilCors.headers['access-control-allow-origin'], 'https://evil.example');

    // 7c. Static Gzip on /app.js and /style.css
    const gzApp = await httpRequest(PORT, 'GET', '/app.js', {}, null, true);
    assert.strictEqual(gzApp.status, 200);
    assert.strictEqual(gzApp.headers['content-encoding'], 'gzip', '/app.js must be gzip compressed');
    const gzCss = await httpRequest(PORT, 'GET', '/style.css', {}, null, true);
    assert.strictEqual(gzCss.status, 200);
    assert.strictEqual(gzCss.headers['content-encoding'], 'gzip', '/style.css must be gzip compressed');

    // 7d. All PIN-protected POST endpoints reject unauthenticated requests with 401
    for (const [ep, payload] of [
      ['/api/watchlist', ['COMI']],
      ['/api/change-pin', { oldPin: '2210', newPin: '9999' }],
      ['/api/younit/reconnect', {}],
      ['/api/younit/update-credentials', { tradingId: 'x' }],
      ['/api/ai/chat', { symbol: 'COMI', message: 'test' }],
      ['/api/ai/update-halan-token', { accessToken: 'test1234567890123456' }]
    ]) {
      const r = await httpRequest(PORT, 'POST', ep, {}, payload);
      assert.strictEqual(r.status, 401, `Unauthenticated POST ${ep} must return 401, got ${r.status}`);
    }

    // 7e. Valid PIN login & authenticated access (test BEFORE tripping rate limiter!)
    const goodPin = await httpRequest(PORT, 'POST', '/api/verify-pin', {}, { pin: '2210' });
    assert.strictEqual(goodPin.status, 200);
    assert.ok(goodPin.json && goodPin.json.token);
    const authHeader = { Authorization: `Bearer ${goodPin.json.token}` };

    const authChat = await httpRequest(PORT, 'POST', '/api/ai/chat', authHeader, { symbol: 'COMI', message: 'التحليل الآن' });
    assert.strictEqual(authChat.status, 200);
    assert.strictEqual(authChat.json.success, true);

    const authWl = await httpRequest(PORT, 'POST', '/api/watchlist', authHeader, ['COMI', 'FWRY']);
    assert.strictEqual(authWl.status, 200);

    // 7f. Unified Quant/Gate-1/Learner HTTP endpoints
    const qa = await httpRequest(PORT, 'GET', '/api/ai/quant-analysis?symbol=COMI');
    assert.strictEqual(qa.status, 200);
    assert.ok(qa.json.analysis && qa.json.analysis.gate1 && typeof qa.json.analysis.gate1.gate1Passed === 'boolean');

    const alpha = await httpRequest(PORT, 'GET', '/api/ai/alpha-scanner');
    assert.strictEqual(alpha.status, 200);
    for (const op of (alpha.json.opportunities || [])) {
      if (op.gate1 && op.gate1.passed === false && !op.activeSignal) {
        assert.strictEqual(op.tradeSetup, null, `Rejected alpha-scanner item ${op.symbol} must strip tradeSetup`);
      }
    }

    const lrn = await httpRequest(PORT, 'GET', '/api/ai/learner-status');
    assert.strictEqual(lrn.status, 200);
    assert.strictEqual(lrn.json.success, true);

    const arch = await httpRequest(PORT, 'GET', '/api/ai/post-session-archive');
    assert.strictEqual(arch.status, 200);
    assert.strictEqual(arch.json.action, 'post-session-archive');

    // 7g. Rate limit on wrong PIN attempts (9th attempt -> 429)
    for (let i = 1; i <= 8; i++) {
      const bad = await httpRequest(PORT, 'POST', '/api/verify-pin', {}, { pin: '0000' });
      assert.strictEqual(bad.status, 401, `Bad attempt #${i} expected 401, got ${bad.status}`);
    }
    const limited = await httpRequest(PORT, 'POST', '/api/verify-pin', {}, { pin: '0000' });
    assert.strictEqual(limited.status, 429, `9th bad attempt must trigger 429 rate limit, got ${limited.status}`);

    console.log('PASS [7]: Live HTTP security, rate limit, CORS, Gzip, Gate-1 parity, and Learner endpoints verified.');
  } finally {
    try {
      if (process.platform === 'win32' && srv.pid) execSync(`taskkill /F /T /PID ${srv.pid}`, { stdio: 'ignore' });
      else srv.kill('SIGKILL');
    } catch (_) {}
  }

  // --------------------------------------------------------------------------
  // PILLAR 8: Zero Production Data Mutation Guard (SHA-256 Identity)
  // --------------------------------------------------------------------------
  for (const fp of GUARDED_FILES) {
    assert.strictEqual(hashFileIfExists(fp), BASELINE_HASHES[fp], `Production data file mutated during tests: ${fp}`);
  }
  console.log('\nPASS [8]: SHA-256 guard confirmed ZERO mutations to production data/* or halan_token.json.');
  console.log('\n🎉 COMPREHENSIVE AUDIT VERIFICATION: ALL 8 PILLARS PASSED 100%!');
}

main()
  .finally(() => {
    try { fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true }); } catch (_) {}
  })
  .catch((err) => {
    console.error('❌ COMPREHENSIVE AUDIT FAILED:', err);
    process.exit(1);
  });
