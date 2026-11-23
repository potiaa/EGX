const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'egx-dna-test-'));
process.env.EGX_DATA_DIR = TMP_DATA_DIR;
process.env.EGX_DRY_RUN = '1';

const { runQuantAnalysis } = require('../engine/quant');
const { TelegramBot } = require('../engine/telegram');
const { StockDnaStore } = require('../engine/stockDna');
const { fastCairoParts } = require('../engine/infra');

try {
  console.log('=== Starting Stock DNA Upgrades Test Suite ===');

  // 1. Test Shakeout Dip Reversal Engine (explicit Cairo morning session via nowMs, NO NODE_ENV=test hack)
  console.log('--- 1. Testing Shakeout Dip Reversal Engine ---');
  const mockDna = {
    symbol: 'SHAKEOUT_STOCK',
    morningShakeoutRatePct: 75,
    avgShakeoutDipPct: 1.5,
    avgSessionVolume: 2000000,
    topTimeWindows: [
      { window: '11:15', bullishPct: 80, avgMovePct: 1.2 },
      { window: '14:00', bullishPct: 70, avgMovePct: 0.9 }
    ],
    preCloseSurgeRatePct: 45
  };

  // Build 30 uptrending daily candles prior to today's morning shakeout dip
  const mockCandlesDaily = [];
  const startDayTs = Math.floor(new Date('2026-10-01T08:00:00Z').getTime() / 1000);
  let baseP = 18.0;
  for (let i = 0; i < 30; i++) {
    const o = Number(baseP.toFixed(2));
    const c = Number((baseP + 0.06).toFixed(2));
    mockCandlesDaily.push({
      time: startDayTs + i * 86400,
      open: o,
      high: Number((c + 0.1).toFixed(2)),
      low: Number((o - 0.05).toFixed(2)),
      close: c,
      volume: 1500000
    });
    baseP = c;
  }

  const dayOpen = 20.0;
  const dippedPrice = 19.70; // 1.5% dip below 20.0 within shakeout zone
  mockCandlesDaily.push({ time: startDayTs + 30 * 86400, open: dayOpen, high: dayOpen, low: dippedPrice, close: dippedPrice, volume: 600000 });

  // 20 intraday bars ending at 10:30 Cairo (2026-11-22T08:30:00Z)
  const testNowMs = new Date('2026-11-22T08:30:00Z').getTime(); // 10:30 Cairo
  const mockCandlesIntraday = [];
  for (let i = 0; i < 20; i++) {
    const tSec = Math.floor((testNowMs - (19 - i) * 300000) / 1000);
    const p = i === 19 ? dippedPrice : Number((19.95 - (i % 4) * 0.04).toFixed(2));
    mockCandlesIntraday.push({
      time: tSec,
      open: i === 19 ? dayOpen : p,
      high: Number((Math.max(dayOpen, p) + 0.04).toFixed(2)),
      low: Number((Math.min(dayOpen, p) - 0.02).toFixed(2)),
      close: p,
      volume: 45000 + i * 3000
    });
  }

  const mockTrades = [
    { price: dippedPrice, qty: 25000, type: 'BUY', side: 'BUY', time: testNowMs - 2000, orderNumber: 'T1' },
    { price: dippedPrice + 0.01, qty: 22000, type: 'BUY', side: 'BUY', time: testNowMs - 1000, orderNumber: 'T2' }
  ];

  const analysis = runQuantAnalysis({
    symbol: 'SHAKEOUT_STOCK',
    nowMs: testNowMs,
    stockMeta: { price: dippedPrice, volume: 600000, change: -1.5, settlement: 'T0' },
    depthData: {
      bestBid: dippedPrice,
      bestAsk: dippedPrice + 0.02,
      totalBidQty: 140000,
      totalAskQty: 40000,
      aggBids: [{ price: dippedPrice, qty: 90000 }],
      aggAsks: [{ price: dippedPrice + 0.02, qty: 25000 }]
    },
    candlesIntraday: mockCandlesIntraday,
    candlesDaily: mockCandlesDaily,
    trades: mockTrades,
    orderFlowStats: { fillRatePct: 85, spoofIndexPct: 10 },
    stockDna: mockDna,
    egx30ChangePct: 0.3
  });

  assert.ok(analysis.score >= 70, `Score should be >= 70, got ${analysis.score}`);
  assert.strictEqual(analysis.signalAction, 'BUY');
  assert.ok(analysis.reasons.some(r => r.includes('اقتناص قاع النفضة')), 'Reason should mention Shakeout dip reversal');
  assert.ok(analysis.tradeSetup, 'Trade setup should be generated');
  assert.strictEqual(analysis.tradeSetup.setupType, 'SHAKEOUT_DIP_REVERSAL');
  assert.ok(analysis.tradeSetup.horizonBadge.includes('النفضة'));
  assert.ok(analysis.tradeSetup.horizonShort.includes('قناص النفضة'));
  console.log(`PASS: Shakeout Dip Reversal generated Grade ${analysis.grade} (${analysis.score}) signal with setupType ${analysis.tradeSetup.setupType}.`);

  // 2. Test Pre-Window Golden Surge Alert Formatting
  console.log('--- 2. Testing Pre-Window Golden Surge Alerts ---');
  const preWinMsg = TelegramBot.formatPreWindowAlert('TEST_STOCK', '11:15', 1.85, 68);
  assert.ok(preWinMsg.includes('TEST_STOCK'));
  assert.ok(preWinMsg.includes('11:15'));
  assert.ok(preWinMsg.includes('1.85'));
  assert.ok(preWinMsg.includes('68.0%'));
  console.log('PASS: Pre-Window Alert message format verified.');

  // 3. Test Daily Post-Market AI Digest Formatting
  console.log('--- 3. Testing Daily Post-Market AI Digest ---');
  const digestMsg = TelegramBot.formatPostSessionDigest({
    sessionDate: '2026-11-22',
    trackStats: { totalSignals: 5, wins: 4, winRate: 80, totalPnlPct: 7.2 },
    preCloseCandidates: [
      { symbol: 'TMGH', surgeRate: 65, cvd: 150000 },
      { symbol: 'SWDY', surgeRate: 50, cvd: 80000 }
    ],
    spoofWarnings: [
      { symbol: 'RISK_SYM', spoofPct: 48 }
    ]
  });
  assert.ok(digestMsg.includes('2026-11-22'));
  assert.ok(digestMsg.includes('80.0%'));
  assert.ok(digestMsg.includes('TMGH'));
  assert.ok(digestMsg.includes('RISK_SYM'));
  console.log('PASS: Daily Post-Market AI Digest format verified.');

  // 4. Test DOM Presence in index.html
  console.log('--- 4. Testing DOM Elements in index.html ---');
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  for (const id of ['spoofMeterCard', 'spoofFillVal', 'spoofPullVal', 'spoofFillBar', 'spoofPullBar', 'spoofTrapAlert']) {
    assert.ok(html.includes(`id="${id}"`), `Missing #${id} in index.html`);
  }
  console.log('PASS: All Live Spoofing & Real Fill Meter DOM IDs present in index.html.');

  // 5. Test Chart Engine & Style.css Presence
  console.log('--- 5. Testing Maker HUD Pill in chart-engine.js and style.css ---');
  const chartEngine = fs.readFileSync(path.join(__dirname, '../public/chart-engine.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../public/style.css'), 'utf8');
  assert.ok(chartEngine.includes('ohlc-dna-hud-pill'), 'Missing ohlc-dna-hud-pill in chart-engine.js');
  assert.ok(chartEngine.includes('fetchDnaForSymbol'), 'Missing fetchDnaForSymbol in chart-engine.js');
  assert.ok(css.includes('.ohlc-dna-hud-pill'), 'Missing .ohlc-dna-hud-pill in style.css');
  assert.ok(css.includes('.spoof-meter-card'), 'Missing .spoof-meter-card in style.css');
  console.log('PASS: Maker Behavior HUD and Spoof Meter CSS/JS verified.');

  // 6. Test EGX Official Trading Hours Filter (10:00 to 14:14 only) & DST Accuracy
  console.log('--- 6. Testing EGX Official Trading Hours Filter (10:00 - 14:15) ---');
  const summerSample = fastCairoParts(Math.floor(new Date('2026-07-15T07:00:00Z').getTime() / 1000));
  assert.strictEqual(summerSample.timeStr, '10:00', `Summer UTC 07:00 should be 10:00 Cairo, got ${summerSample.timeStr}`);

  const winterSample = fastCairoParts(Math.floor(new Date('2026-11-22T08:00:00Z').getTime() / 1000));
  assert.strictEqual(winterSample.timeStr, '10:00', `Winter UTC 08:00 should be 10:00 Cairo, got ${winterSample.timeStr}`);

  const candlesWithPreMarket = [
    { time: Math.floor(new Date('2026-11-22T07:00:00Z').getTime() / 1000), open: 10, high: 11, low: 10, close: 11, volume: 50000 }, // 09:00 Cairo (pre-market)
    { time: Math.floor(new Date('2026-11-22T08:00:00Z').getTime() / 1000), open: 10, high: 10.5, low: 10, close: 10.5, volume: 150000 }, // 10:00 Cairo
    { time: Math.floor(new Date('2026-11-22T09:15:00Z').getTime() / 1000), open: 10.5, high: 11.2, low: 10.5, close: 11.2, volume: 300000 }, // 11:15 Cairo
    { time: Math.floor(new Date('2026-11-22T12:10:00Z').getTime() / 1000), open: 11.2, high: 11.4, low: 11.1, close: 11.35, volume: 120000 }, // 14:10 Cairo (continuous)
    { time: Math.floor(new Date('2026-11-22T13:00:00Z').getTime() / 1000), open: 11, high: 11, low: 10, close: 10, volume: 20000 }, // 15:00 Cairo (closed)
  ];
  const filteredDna = StockDnaStore.buildFromCandles('HOURS_TEST', candlesWithPreMarket, [], null);
  for (const win of filteredDna.topTimeWindows) {
    const [h, m] = win.window.split(':').map(Number);
    assert.ok(h >= 10 && (h < 14 || (h === 14 && m <= 14)), `Window ${win.window} must be strictly between 10:00 and 14:14`);
  }
  console.log('PASS: EGX Official Trading Hours filter (10:00-14:15) & DST offset verified 100%.');

  console.log('=== ALL 5 STOCK DNA UPGRADES VERIFIED 100% SUCCESSFULLY! ===');
} finally {
  try { fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true }); } catch (_) {}
}
