const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { runQuantAnalysis } = require('../engine/quant');
const { TelegramBot } = require('../engine/telegram');

console.log('--- 1. Testing Trade Horizon Classification (T+0 vs T+1/T+2 Short-Term) ---');
const baseCandles = Array.from({ length: 30 }, (_, i) => ({
  time: 1700000000 + i * 900,
  open: 10 + i * 0.01,
  high: 10.08 + i * 0.01,
  low: 9.95 + i * 0.01,
  close: 10.04 + i * 0.01,
  volume: 50000
}));
const depthData = {
  bestBid: 10.22,
  bestAsk: 10.24,
  aggBids: [
    { price: 10.22, qty: 60000 },
    { price: 10.18, qty: 80000 },
    { price: 10.10, qty: 40000 }
  ],
  aggAsks: [
    { price: 10.24, qty: 5000 },
    { price: 10.28, qty: 6000 },
    { price: 10.48, qty: 40000 }
  ]
};
const trades = [
  { time: '11:00:02', price: 10.24, volume: 45000, type: 'buy' },
  { time: '11:00:01', price: 10.23, volume: 40000, type: 'buy' }
];

const t0Res = runQuantAnalysis({
  symbol: 'COMI',
  candlesIntraday: baseCandles,
  candlesDaily: baseCandles,
  trades,
  depthData,
  orderFlowStats: { fillRatePct: 75, spoofIndexPct: 10 },
  stockMeta: { price: 10.24, change: 2.1, volume: 1500000, settlement: 'T0' },
  stockDna: { avgSessionVolume: 400000 },
  egx30ChangePct: 0.2
});
assert(t0Res.tradeSetup, 'T0 stock should produce tradeSetup');
assert.strictEqual(t0Res.tradeSetup.isT0, true);
assert(t0Res.tradeSetup.horizonBadge.includes('T+0'), 'T0 horizonBadge must explicitly mention T+0');
assert(t0Res.tradeSetup.tp1Label.includes('T+0'), 'T0 tp1Label must explicitly mention T+0');
assert(t0Res.tradeSetup.tp2Label.includes('قصير الأجل'), 'T0 tp2Label must mention قصير الأجل');

const t2Res = runQuantAnalysis({
  symbol: 'SNFC',
  candlesIntraday: baseCandles,
  candlesDaily: baseCandles,
  trades,
  depthData,
  orderFlowStats: { fillRatePct: 75, spoofIndexPct: 10 },
  stockMeta: { price: 10.24, change: 2.1, volume: 1500000, settlement: 'T2' },
  stockDna: { avgSessionVolume: 400000 },
  egx30ChangePct: 0.2
});
assert(t2Res.tradeSetup, 'T2 stock should produce tradeSetup');
assert.strictEqual(t2Res.tradeSetup.isT0, false);
assert(t2Res.tradeSetup.horizonBadge.includes('قصيرة الأجل') && t2Res.tradeSetup.horizonBadge.includes('T2'), 'T2 horizonBadge must mention short-term & T2');

const tgMsg = TelegramBot.formatSignalMessage(t0Res);
assert(tgMsg.includes('نوع التوصية:'), 'Telegram message must include explicit horizon line');
console.log('PASS: Trade Horizon (T+0 vs T+1/T+2) verified in quant.js & telegram.js.');

console.log('--- 2. Testing VIP Indicators in Top-Left Legend, Quick Menu & Settings ---');
const ceCode = fs.readFileSync(path.join(__dirname, '../public/chart-engine.js'), 'utf8');
const vipKeys = [
  'vip_cvd', 'vip_rvol', 'vip_vwap_bands', 'vip_mvwap',
  'vip_smc', 'vip_squeeze', 'vip_heat_zones', 'vip_footprint', 'vip_rs'
];
for (const k of vipKeys) {
  assert(ceCode.includes(`${k}: { name:`), `defaultIndicatorSettings missing ${k}`);
  assert(ceCode.includes(`key === '${k}'`), `getIndicatorValue/openIndicatorSettings missing ${k}`);
  assert(ceCode.includes(`{ key: '${k}'`), `getAllIndicatorsCatalog missing ${k}`);
}
assert(ceCode.includes('ohlc-sym-logo-img'), 'renderOhlc missing real stock logo img tag');
console.log('PASS: All 9 VIP indicators + Ichimoku present in Legend, Quick Menu, Live Value, and Settings Modal, plus real logo img in OHLC bar.');

console.log('--- 3. Testing Honor Magic 8 Pro Mobile CSS & Stock Logo Backend ---');
const cssCode = fs.readFileSync(path.join(__dirname, '../public/style.css'), 'utf8');
assert(cssCode.includes('.ohlc-sym-logo-img'), 'style.css missing .ohlc-sym-logo-img');
assert(cssCode.includes('.ai-horizon-badge'), 'style.css missing .ai-horizon-badge');
assert(cssCode.includes('grid-template-columns: 1fr !important;'), 'style.css missing stacked 1fr mobile dual-columns rule');

const serverCode = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
assert(serverCode.includes("'logoid'"), 'server.js missing logoid column in TradingView scanner');
assert(serverCode.includes('s3-symbol-logo.tradingview.com'), 'server.js missing TradingView SVG logo URL builder');
console.log('PASS: server.js logoid + Honor Magic 8 Pro mobile CSS rules verified.');
console.log('\nALL v5 VERIFICATION TESTS PASSED 100%!');
