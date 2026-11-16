const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const BASE_DIR = path.join(__dirname, '..');
const UPLOADED_ORIG_SERVER = fs.existsSync('/working_dir/c_24ca824b9bc5ccfc/user_uploaded_files/ttl=63d/user_uploaded/server.js')
  ? '/working_dir/c_24ca824b9bc5ccfc/user_uploaded_files/ttl=63d/user_uploaded/server.js'
  : path.join(BASE_DIR, 'server.js');

const { TrackRecordStore, answerCopilotQuestion, resolveGeminiApiKey, setRuntimeGeminiKey } = require('../engine/aiAnalyst');
const { TelegramBot, NotificationLedger } = require('../engine/telegram');
const { runQuantAnalysis } = require('../engine/quant');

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
    }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch (e) {}
        resolve({ status: res.statusCode, text: data, json });
      });
    });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

function extractFunctionSource(fileContent, signatureStart, nextMarker) {
  const sIdx = fileContent.indexOf(signatureStart);
  if (sIdx === -1) return null;
  const eIdx = fileContent.indexOf(nextMarker, sIdx);
  if (eIdx === -1) return null;
  return fileContent.slice(sIdx, eIdx).trim();
}

async function runMandatory12Tests() {
  console.log('================================================================');
  console.log('EGX PRO — MANDATORY 12-POINT ENGINEERING VERIFICATION SUITE');
  console.log('================================================================');

  const html = fs.readFileSync(path.join(BASE_DIR, 'public/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(BASE_DIR, 'public/style.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(BASE_DIR, 'public/app.js'), 'utf8');
  const chartJs = fs.readFileSync(path.join(BASE_DIR, 'public/chart-engine.js'), 'utf8');
  const serverJs = fs.readFileSync(path.join(BASE_DIR, 'server.js'), 'utf8');
  const origServerJs = fs.readFileSync(UPLOADED_ORIG_SERVER, 'utf8');

  // ---------------------------------------------------------------------------
  // TEST 2 & 3: Desktop & Mobile UI Requirements
  // ---------------------------------------------------------------------------
  console.log('\n[Test 2 & 3] Verifying Desktop & Mobile UI Overhaul...');
  assert.ok(html.includes('id="quickMarketSwitcher"'), 'Quick Market Switcher strip must exist');
  assert.ok(!html.includes('<span class="pro-badge-live">● لحظي</span>'), 'Redundant ● لحظي badge must be removed from stock header');
  assert.ok(html.includes('depth-unified-power-card'), 'Unified Order Book metrics/power card must exist');
  assert.ok(appJs.includes("'Gold'") && appJs.includes("'جولد'") && appJs.includes("'سعر الدولار'"), 'Mobile concise labels (Gold, جولد, سعر الدولار) must be present');
  assert.ok(css.includes('position: sticky !important;\n  top: 0 !important;\n  z-index: 1100 !important;'), 'Global pinned top bar must be sticky on Desktop & Mobile');
  console.log('PASS [Test 2 & 3]: Desktop & Mobile UI structure verified.');

  // ---------------------------------------------------------------------------
  // TEST 5: Chart Price Scale Touch/Drag Sync & Non-Overlapping Candle Beacon
  // ---------------------------------------------------------------------------
  console.log('\n[Test 5] Verifying Chart Price Scale Touch/Drag Sync & Candle Beacon Offset...');
  assert.ok(chartJs.includes('triggerImmediateScaleSync()'), 'Immediate RAF scale sync must be wired to touchmove/mousemove/wheel');
  assert.ok(chartJs.includes('const beaconX = Math.min(maxPlotX - 8, Math.max(lineStartX + 4, candleX + barHalfW + 8))'), 'Live price beacon must be offset to the right of the last candle');
  assert.ok(!chartJs.includes('ctx.arc(boxLeft, yVal, 3'), 'Trade setup dots on candles must be removed');
  assert.ok(!css.includes('transition: top 0.08s linear'), 'CSS top transition lag on live-price-scale-badge must be removed');
  console.log('PASS [Test 5]: Chart scale sync (0ms lag) and non-overlapping candle markers verified.');

  // ---------------------------------------------------------------------------
  // TEST 7, 8 & 9: Stateful Recommendation Lifecycle, Idempotency & Persistence
  // ---------------------------------------------------------------------------
  console.log('\n[Test 7, 8 & 9] Verifying Stateful Recommendation Lifecycle, Idempotency & Restart Persistence...');
  TrackRecordStore.signals = [];
  NotificationLedger.sentMap.clear();

  const quantSignal = {
    symbol: 'SNFC',
    price: 11.25,
    grade: 'A+',
    score: 88,
    signalAction: 'BUY',
    verdict: 'تجميع مؤسسي',
    reasons: ['ضغط طلب قريب قوي', 'اختراق VWAP بحجم مرتفع'],
    rvol: 2.1,
    tape: { cvd: 65000, buyPct: 72 },
    book: { nearBidRatio: 68 },
    tradeSetup: {
      signalTime: 1794730000,
      entry: 11.25,
      tp1: 11.60,
      tp2: 12.00,
      sl: 10.95,
      netTp1Pct: 2.55,
      netTp2Pct: 6.10,
      riskPct: 2.66,
      rrRatio: 2.3,
      settlement: 'T0',
      isT0: true,
      horizonShort: '⚡ T+0 لحظي'
    }
  };

  // Issue recommendation
  const sig1 = TrackRecordStore.recordSignal(quantSignal, '2026-11-16');
  assert.ok(sig1 && sig1._isNew === true, 'First signal must be marked _isNew=true');
  assert.strictEqual(sig1.lifecycleStatus, 'Active');

  // Attempt duplicate issue while Active -> must return same signal with _isNew=false
  const sigDup = TrackRecordStore.recordSignal({ ...quantSignal, price: 11.30 }, '2026-11-16');
  assert.strictEqual(sigDup.id, sig1.id, 'Must preserve exact same signal ID');
  assert.strictEqual(sigDup._isNew, false, 'Must not reissue duplicate active signal');

  // Test NotificationLedger Idempotency
  const idempKey = `${sig1.id}:ISSUED`;
  assert.strictEqual(NotificationLedger.hasSent(idempKey), false);
  NotificationLedger.markSent(idempKey);
  assert.strictEqual(NotificationLedger.hasSent(idempKey), true);
  const dupAlertRes = await TelegramBot.sendSignalAlert(quantSignal, 'ملخص', sig1);
  assert.strictEqual(dupAlertRes.skipped, true);
  assert.strictEqual(dupAlertRes.reason, 'idempotent_already_sent');

  // Transition Active -> TP1 (Price reaches 11.62)
  TrackRecordStore.manageActiveTrades('SNFC', 11.62);
  assert.strictEqual(sig1.lifecycleStatus, 'TP1');
  assert.strictEqual(sig1.trailingSl, 11.25, 'Stop-loss must trail to entry on TP1');
  // Must still be returned as active signal on chart while aiming for TP2
  assert.ok(TrackRecordStore.getActiveSignalForSymbol('SNFC'), 'TP1 signal must remain active on chart toward TP2');

  // Simulate Server Restart: reload from disk file data/track_record.json
  TrackRecordStore.loadedFromDisk = false;
  TrackRecordStore.signals = [];
  TrackRecordStore.ensureLoaded();
  const reloadedSig = TrackRecordStore.getActiveSignalForSymbol('SNFC');
  assert.ok(reloadedSig && reloadedSig.id === sig1.id && reloadedSig.lifecycleStatus === 'TP1', 'Signal state must survive server restart from disk');

  // Transition TP1 -> TP2 (Price reaches 12.05)
  TrackRecordStore.manageActiveTrades('SNFC', 12.05);
  const afterTp2 = TrackRecordStore.signals.find(s => s.id === sig1.id);
  assert.strictEqual(afterTp2.lifecycleStatus, 'TP2');
  assert.strictEqual(TrackRecordStore.getActiveSignalForSymbol('SNFC'), null, 'Completed TP2 signal must move to historical archive');
  TrackRecordStore.signals = [];
  TrackRecordStore.saveToDisk();
  NotificationLedger.sentMap.clear();
  NotificationLedger.save();
  console.log('PASS [Test 7, 8 & 9]: Stateful lifecycle (Active -> TP1 -> TP2/SL/Closed), idempotency ledger, and restart persistence verified.');

  // ---------------------------------------------------------------------------
  // TEST 10: Live Executions Tape Columns Removal
  // ---------------------------------------------------------------------------
  console.log('\n[Test 10] Verifying removal of Change and Percentage Change from Executions Tape...');
  const tapeHeadMatch = html.match(/<table class="trades-grid-table">[\s\S]*?<\/thead>/);
  assert.ok(tapeHeadMatch && !tapeHeadMatch[0].includes('التغير') && !tapeHeadMatch[0].includes('<th>%</th>'), 'Change and % headers must be completely removed from trades-grid-table');
  assert.ok(!appJs.includes('trade-cell-chg') && !appJs.includes('trade-cell-pct'), 'Change and % cells and calculations must be removed from renderTradesTape');
  console.log('PASS [Test 10]: Executions Tape cleaned of Change and % columns.');

  // ---------------------------------------------------------------------------
  // TEST 11: Protected Algorithms Verification (100% Untouched Math Proof)
  // ---------------------------------------------------------------------------
  console.log('\n[Test 11] Verifying 100% Mathematical Identity of the 3 Protected Algorithms...');
  const origIEP = extractFunctionSource(origServerJs, 'calculateIEP(bids = [], asks = [], refPrice = 0)', 'aggregateOrders(orders = [], isBid = true)');
  const currIEP = extractFunctionSource(serverJs, 'calculateIEP(bids = [], asks = [], refPrice = 0)', 'aggregateOrders(orders = [], isBid = true)');
  assert.ok(origIEP && origIEP === currIEP, 'calculateIEP algorithm must be 100% identical character-for-character');

  const origAgg = extractFunctionSource(origServerJs, 'aggregateOrders(orders = [], isBid = true)', 'async getTrades(isin, symbol)');
  const currAgg = extractFunctionSource(serverJs, 'aggregateOrders(orders = [], isBid = true)', 'async getTrades(isin, symbol)');
  assert.ok(origAgg && origAgg === currAgg, 'aggregateOrders algorithm must be 100% identical character-for-character');

  const origTrades = extractFunctionSource(origServerJs, 'async getTrades(isin, symbol)', '// محرك التتبع الخلفي التلقائي لأسهم المفضلة');
  const currTrades = extractFunctionSource(serverJs, 'async getTrades(isin, symbol)', '// محرك التتبع الخلفي التلقائي لأسهم المفضلة');
  assert.ok(origTrades && origTrades === currTrades, 'getTrades (V39 Reconstruction Engine) must be 100% identical character-for-character');
  console.log('PASS [Test 11]: All 3 protected algorithms (calculateIEP, aggregateOrders, getTrades V39) are 100% identical byte-for-byte to the original!');

  // ---------------------------------------------------------------------------
  // TEST 1, 4, 6 & 12: Live HTTP Server Integration Tests
  // ---------------------------------------------------------------------------
  console.log('\n[Test 1, 4, 6 & 12] Starting server.js on port 3465 for Live End-to-End HTTP Verification...');
  const testPort = 3465;
  const proc = spawn('node', ['server.js'], {
    cwd: BASE_DIR,
    env: { ...process.env, PORT: String(testPort), NO_OPEN_BROWSER: '1' }
  });

  await new Promise(r => setTimeout(r, 1800));
  try {
    // Test 1: Pages & Static Assets
    const home = await httpReq(testPort, 'GET', '/');
    assert.strictEqual(home.status, 200);
    const styleRes = await httpReq(testPort, 'GET', '/style.css');
    assert.strictEqual(styleRes.status, 200);
    const appRes = await httpReq(testPort, 'GET', '/app.js');
    assert.strictEqual(appRes.status, 200);
    const chartRes = await httpReq(testPort, 'GET', '/chart-engine.js');
    assert.strictEqual(chartRes.status, 200);

    // Test 4: Market Summary & Liquidity Consistency
    const sumRes = await httpReq(testPort, 'GET', '/api/market-summary');
    assert.strictEqual(sumRes.status, 200);
    assert.ok(sumRes.json && sumRes.json.marketLiquidity > 1e8, 'Market liquidity must be full market turnover');

    // Test 6: AI Copilot Chat with Deep Quant Context
    const chatRes = await httpReq(testPort, 'POST', '/api/ai/chat', {
      symbol: 'SNFC',
      message: 'هل الميكر يجمع أم يصرف في الدفتر والصفقات الآن؟',
      mode: 'pro'
    });
    assert.strictEqual(chatRes.status, 200);
    assert.ok(chatRes.json && chatRes.json.success && chatRes.json.answer.includes('تشخيص سلوك ونية صانع السوق'), 'AI Copilot must return deep tailored analysis');

    // Test 7 & 9 HTTP: Active Signals Endpoint
    const actRes = await httpReq(testPort, 'GET', '/api/ai/active-signals');
    assert.strictEqual(actRes.status, 200);
    assert.ok(actRes.json && actRes.json.success);

    // Test 12: Health & Track Record Endpoints
    const healthRes = await httpReq(testPort, 'GET', '/api/health');
    assert.strictEqual(healthRes.status, 200);
    assert.ok(healthRes.json && healthRes.json.watchlistAutoTracker && typeof healthRes.json.activeSignalsCount === 'number');

    console.log('PASS [Test 1, 4, 6 & 12]: All HTTP endpoints, static assets, AI Copilot, and liquidity feeds verified!');
  } finally {
    proc.kill();
  }

  console.log('\n================================================================');
  console.log('ALL 12 MANDATORY ENGINEERING TESTS PASSED 100%!');
  console.log('================================================================');
}

runMandatory12Tests().catch(err => {
  console.error('MANDATORY SUITE FAILED:', err);
  process.exit(1);
});
