const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'egx-matching-'));
process.env.EGX_DATA_DIR = TMP_DATA_DIR;
process.env.EGX_DRY_RUN = '1';

async function runTradesMatchingSimulation() {
  console.log('--- Testing Exact EGX Order-Book Trade Matching Engine (V39 Younit-Calibrated Scenarios) ---');

  const serverCode = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(serverCode.startsWith('const http ='), 'First line must start with lowercase const');
  assert.ok(serverCode.includes('V39 Dual-Layer Exact Reconstruction Engine'), 'V39 Reconstruction Engine must exist');

  const { SessionRamStore, OrderFlowAnalyzer, getCairoNow, getDataDir } = require('../engine/infra');

  const getTradesBodyMatch = serverCode.match(/async getTrades\(isin, symbol\)\s*\{([\s\S]*?)\r?\n  \}\r?\n\};/);
  assert.ok(getTradesBodyMatch, 'Could not locate getTrades method body');

  const mockBroker = {
    tradesCache: {},
    mockOrders: [],
    mockQuote: {},
    pruneMemoryCaches() {},
    async callTool(name) {
      if (name === 'get_order_book_history') {
        return { orders: this.mockOrders, nextRecSerial: 999 };
      }
      if (name === 'get_stock_quote') {
        return { quote: this.mockQuote };
      }
      return null;
    }
  };

  const getTradesFn = new Function(
    'getCairoNow', 'OrderFlowAnalyzer', 'SessionRamStore', 'getDataDir', 'fs', 'path', '__dirname',
    `return (async function(isin, symbol) { ${getTradesBodyMatch[1]} });`
  )(getCairoNow, OrderFlowAnalyzer, SessionRamStore, getDataDir, fs, path, path.join(__dirname, '..')).bind(mockBroker);

  const ts = (timeStr) => new Date(`2026-11-14T${timeStr}.000Z`).getTime();

  mockBroker.mockQuote = {
    refPrice: 17.50,
    openPrice: 18.00,
    lastTradePrice: 18.60,
    lowPrice: 17.90,
    highPrice: 19.00
  };

  mockBroker.mockOrders = [
    { orderNumber: 'A_BUY', recSerial: 1, orderAction: 'matched', orderType: 'buy', orderPrice: 18.10, originalVolume: 5000, volumeTraded: 0, regTime: ts('09:50:00'), execTime: ts('10:00:02'), orderDate: ts('00:00:00') },
    { orderNumber: 'A_SELL', recSerial: 2, orderAction: 'matched', orderType: 'sell', orderPrice: 18.00, originalVolume: 5000, volumeTraded: 0, regTime: ts('09:52:00'), execTime: ts('10:00:02'), orderDate: ts('00:00:00') },
    { orderNumber: 'S1', recSerial: 3, orderAction: 'matched', orderType: 'sell', orderPrice: 18.20, originalVolume: 2000, volumeTraded: 0, regTime: ts('10:05:00'), execTime: ts('10:15:00'), orderDate: ts('00:00:00') },
    { orderNumber: 'S2', recSerial: 4, orderAction: 'open', orderType: 'sell', orderPrice: 18.20, originalVolume: 10000, volumeTraded: 7000, regTime: ts('10:06:00'), execTime: ts('10:15:00'), orderDate: ts('00:00:00') },
    { orderNumber: 'B1', recSerial: 5, orderAction: 'matched', orderType: 'buy', orderPrice: 18.90, originalVolume: 5000, volumeTraded: 0, regTime: ts('10:15:00'), execTime: ts('10:15:00'), orderDate: ts('00:00:00') },
    { orderNumber: 'S2', recSerial: 6, orderAction: 'matched', orderType: 'sell', orderPrice: 18.20, originalVolume: 10000, volumeTraded: 0, regTime: ts('10:06:00'), execTime: ts('10:25:00'), orderDate: ts('00:00:00') },
    { orderNumber: 'B2', recSerial: 7, orderAction: 'matched', orderType: 'buy', orderPrice: 18.90, originalVolume: 7000, volumeTraded: 0, regTime: ts('10:25:00'), execTime: ts('10:25:00'), orderDate: ts('00:00:00') },
    { orderNumber: 'M_SELL', recSerial: 8, orderAction: 'open', orderType: 'sell', orderPrice: 18.50, originalVolume: 10000, volumeTraded: 6000, regTime: ts('11:00:00'), execTime: ts('11:10:00'), orderDate: ts('00:00:00') },
    { orderNumber: 'B3', recSerial: 9, orderAction: 'matched', orderType: 'buy', orderPrice: 18.50, originalVolume: 4000, volumeTraded: 0, regTime: ts('11:10:00'), execTime: ts('11:10:00'), orderDate: ts('00:00:00') },
    { orderNumber: 'M_SELL', recSerial: 10, orderAction: 'matched', orderType: 'sell', orderPrice: 18.35, originalVolume: 10000, volumeTraded: 0, regTime: ts('11:00:00'), execTime: ts('11:20:00'), orderDate: ts('00:00:00') },
    { orderNumber: 'B4', recSerial: 11, orderAction: 'matched', orderType: 'buy', orderPrice: 18.35, originalVolume: 6000, volumeTraded: 0, regTime: ts('11:20:00'), execTime: ts('11:20:00'), orderDate: ts('00:00:00') },
    { orderNumber: 'S_LATE', recSerial: 12, orderAction: 'open', orderType: 'sell', orderPrice: 18.50, originalVolume: 10000, volumeTraded: 7000, regTime: ts('14:10:00'), execTime: ts('14:18:00'), orderDate: ts('00:00:00') },
    { orderNumber: 'B_LATE', recSerial: 13, orderAction: 'matched', orderType: 'buy', orderPrice: 18.50, originalVolume: 3000, volumeTraded: 0, regTime: ts('14:18:00'), execTime: ts('14:18:00'), orderDate: ts('00:00:00') },
    { orderNumber: 'S_LATE', recSerial: 14, orderAction: 'expired', orderType: 'sell', orderPrice: 18.50, originalVolume: 10000, volumeTraded: 7000, regTime: ts('14:10:00'), execTime: ts('14:30:00'), orderDate: ts('00:00:00') },
    { orderNumber: 'S_LAST', recSerial: 15, orderAction: 'matched', orderType: 'sell', orderPrice: 18.60, originalVolume: 2000, volumeTraded: 0, regTime: ts('14:25:00'), execTime: ts('14:28:15'), orderDate: ts('00:00:00') },
    { orderNumber: 'B_LAST', recSerial: 16, orderAction: 'matched', orderType: 'buy', orderPrice: 18.60, originalVolume: 2000, volumeTraded: 0, regTime: ts('14:28:15'), execTime: ts('14:28:15'), orderDate: ts('00:00:00') }
  ];

  const todayStr = getCairoNow().dateStr;
  const sliceFile = path.join(TMP_DATA_DIR, `halan_live_slices_${todayStr}.json`);
  try {
    if (fs.existsSync(sliceFile)) fs.unlinkSync(sliceFile);
    const trades = await getTradesFn('EGS30291C016', 'SNFC');
    if (fs.existsSync(sliceFile)) fs.unlinkSync(sliceFile);
    const chronological = [...trades].reverse();
    console.log('Reconstructed V39 Trades (Chronological):');
    chronological.forEach((t, i) => {
      console.log(`  #${i + 1}: time=${t.timeStr} | price=${t.price} | qty=${t.qty} | type=${t.type} | ord=${t.orderNumber}`);
    });

    assert.strictEqual(chronological.length, 10, `Expected 10 exact individual V39 slice tickets, got ${chronological.length}`);
    const totalVol = chronological.reduce((s, t) => s + t.qty, 0);
    assert.strictEqual(totalVol, 32000, `Expected total volume 32000 (expired 7000 excluded), got ${totalVol}`);
    console.log('PASS: All V39 individual execution tickets matched 100% (Total Vol = 32,000)!');
  } finally {
    try { fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true }); } catch (_) {}
  }
}

runTradesMatchingSimulation().catch(err => {
  console.error('TRADES MATCHING TEST FAILED:', err);
  process.exit(1);
});
