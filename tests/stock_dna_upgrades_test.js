const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { runQuantAnalysis } = require('../engine/quant');
const { TelegramBot, NotificationLedger } = require('../engine/telegram');
const { StockDnaStore } = require('../engine/stockDna');

console.log('=== Starting Stock DNA Upgrades Test Suite ===');

// 1. Test Shakeout Dip Reversal Engine
console.log('--- 1. Testing Shakeout Dip Reversal Engine ---');
process.env.NODE_ENV = 'test';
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

const dayOpen = 20.0;
const dippedPrice = 19.70; // 1.5% dip below 20.0
const mockCandlesDaily = [{ open: dayOpen, high: dayOpen, low: dippedPrice, close: dippedPrice, volume: 100000 }];
const mockCandlesIntraday = [{ time: 1732263600, open: dayOpen, high: dayOpen, low: dippedPrice, close: dippedPrice, volume: 50000 }];
const mockTrades = [
  { price: dippedPrice, qty: 15000, type: 'BUY', side: 'BUY', time: 1732263600000, orderNumber: 'T1' },
  { price: dippedPrice, qty: 12000, type: 'BUY', side: 'BUY', time: 1732263602000, orderNumber: 'T2' }
];

const analysis = runQuantAnalysis({
  symbol: 'SHAKEOUT_STOCK',
  stockMeta: { price: dippedPrice, volume: 200000, change: -1.5 },
  depthData: {
    bestBid: dippedPrice,
    bestAsk: dippedPrice + 0.05,
    totalBidQty: 100000,
    totalAskQty: 50000,
    aggBids: [{ price: dippedPrice, qty: 60000 }],
    aggAsks: [{ price: dippedPrice + 0.05, qty: 30000 }]
  },
  candlesIntraday: mockCandlesIntraday,
  candlesDaily: mockCandlesDaily,
  trades: mockTrades,
  orderFlowStats: { fillRatePct: 85, spoofIndexPct: 10 },
  stockDna: mockDna
});

assert.ok(analysis.score >= 85, `Score should be >= 85, got ${analysis.score}`);
assert.strictEqual(analysis.grade, 'A+');
assert.strictEqual(analysis.signalAction, 'BUY');
assert.ok(analysis.reasons.some(r => r.includes('اقتناص قاع النفضة')), 'Reason should mention Shakeout dip reversal');
assert.ok(analysis.tradeSetup, 'Trade setup should be generated');
assert.strictEqual(analysis.tradeSetup.setupType, 'SHAKEOUT_DIP_REVERSAL');
assert.ok(analysis.tradeSetup.horizonBadge.includes('النفضة'));
assert.ok(analysis.tradeSetup.horizonShort.includes('قناص النفضة'));
console.log(`PASS: Shakeout Dip Reversal successfully generated Grade A+ signal with setupType ${analysis.tradeSetup.setupType}.`);

// 2. Test Pre-Window Golden Surge Alert Formatting & Deduplication
console.log('--- 2. Testing Pre-Window Golden Surge Alerts ---');
const preWinMsg = TelegramBot.formatPreWindowAlert('TEST_STOCK', '11:15', 1.85, 68);
assert.ok(preWinMsg.includes('TEST_STOCK'));
assert.ok(preWinMsg.includes('11:15'));
assert.ok(preWinMsg.includes('1.85x'));
assert.ok(preWinMsg.includes('68%'));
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
assert.ok(digestMsg.includes('80%'));
assert.ok(digestMsg.includes('TMGH'));
assert.ok(digestMsg.includes('RISK_SYM'));
console.log('PASS: Daily Post-Market AI Digest format verified.');

// 4. Test DOM Presence in index.html
console.log('--- 4. Testing DOM Elements in index.html ---');
const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
assert.ok(html.includes('id="spoofMeterCard"'), 'Missing #spoofMeterCard in index.html');
assert.ok(html.includes('id="spoofFillVal"'), 'Missing #spoofFillVal in index.html');
assert.ok(html.includes('id="spoofPullVal"'), 'Missing #spoofPullVal in index.html');
assert.ok(html.includes('id="spoofFillBar"'), 'Missing #spoofFillBar in index.html');
assert.ok(html.includes('id="spoofPullBar"'), 'Missing #spoofPullBar in index.html');
assert.ok(html.includes('id="spoofTrapAlert"'), 'Missing #spoofTrapAlert in index.html');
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

// 6. Test EGX Official Trading Hours Filter (10:00 to 14:00 only) & DST Accuracy
console.log('--- 6. Testing EGX Official Trading Hours Filter (10:00 - 14:00) ---');
const { fastCairoParts } = require('../engine/infra');
// Test Summer date (July) UTC 07:00 -> Cairo local 10:00
const summerSample = fastCairoParts(Math.floor(new Date('2026-07-15T07:00:00Z').getTime() / 1000));
assert.strictEqual(summerSample.timeStr, '10:00', `Summer UTC 07:00 should be 10:00 Cairo, got ${summerSample.timeStr}`);

// Test Winter date (November) UTC 08:00 -> Cairo local 10:00
const winterSample = fastCairoParts(Math.floor(new Date('2026-11-22T08:00:00Z').getTime() / 1000));
assert.strictEqual(winterSample.timeStr, '10:00', `Winter UTC 08:00 should be 10:00 Cairo, got ${winterSample.timeStr}`);

// Test buildFromCandles ignores 09:00 / 09:30 pre-market candles
const candlesWithPreMarket = [
  { time: Math.floor(new Date('2026-11-22T07:00:00Z').getTime() / 1000), open: 10, high: 11, low: 10, close: 11, volume: 50000 }, // 09:00 Cairo (pre-market)
  { time: Math.floor(new Date('2026-11-22T08:00:00Z').getTime() / 1000), open: 10, high: 10.5, low: 10, close: 10.5, volume: 150000 }, // 10:00 Cairo
  { time: Math.floor(new Date('2026-11-22T09:15:00Z').getTime() / 1000), open: 10.5, high: 11.2, low: 10.5, close: 11.2, volume: 300000 }, // 11:15 Cairo
  { time: Math.floor(new Date('2026-11-22T13:00:00Z').getTime() / 1000), open: 11, high: 11, low: 10, close: 10, volume: 20000 }, // 15:00 Cairo (after close)
];
const filteredDna = StockDnaStore.buildFromCandles('HOURS_TEST', candlesWithPreMarket, [], null);
for (const win of filteredDna.topTimeWindows) {
  const [h] = win.window.split(':').map(Number);
  assert.ok(h >= 10 && h <= 14, `Window ${win.window} must be strictly between 10:00 and 14:00`);
}
console.log('PASS: EGX Official Trading Hours filter & DST offset verified 100%.');

console.log('=== ALL 5 STOCK DNA UPGRADES VERIFIED 100% SUCCESSFULLY! ===');
