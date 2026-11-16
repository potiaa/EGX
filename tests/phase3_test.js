const assert = require('assert');
const fs = require('fs');
const path = require('path');

const pubDir = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(pubDir, 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(pubDir, 'app.js'), 'utf8');
const chartJs = fs.readFileSync(path.join(pubDir, 'chart-engine.js'), 'utf8');
const css = fs.readFileSync(path.join(pubDir, 'style.css'), 'utf8');

console.log('--- 1. Verifying Phase 3 DOM IDs & VIP Indicators in index.html ---');
const requiredIds = [
  'ind_m_vip_cvd', 'ind_m_vip_rvol', 'ind_m_vip_vwap_bands', 'ind_m_vip_mvwap',
  'ind_m_vip_smc', 'ind_m_vip_squeeze', 'ind_m_vip_heat_zones', 'ind_m_vip_footprint', 'ind_m_vip_rs',
  'stockDnaModal', 'stockDnaBody', 'alphaScannerModal', 'alphaScannerBody',
  'btnToggleTradeOverlay', 'aiGradeBadge'
];
for (const id of requiredIds) {
  assert.ok(html.includes(`id="${id}"`), `Missing DOM id="${id}" in index.html`);
}
console.log(`PASS: All ${requiredIds.length} required DOM IDs present in index.html.`);

console.log('--- 2. Verifying aggBids/aggAsks bug fix & Phase 3 controllers in app.js ---');
assert.ok(!appJs.includes('function updateMarketMakerAIAnalysis'), 'old updateMarketMakerAIAnalysis should be removed');
assert.ok(appJs.includes('refreshQuantAnalysis'), 'refreshQuantAnalysis missing in app.js');
assert.ok(appJs.includes('openStockDnaModal'), 'openStockDnaModal missing in app.js');
assert.ok(appJs.includes('openAlphaScannerModal'), 'openAlphaScannerModal missing in app.js');
console.log('PASS: app.js bug fix and Phase 3 controllers verified.');

console.log('--- 3. Verifying VIP Indicators & Entry/SL/TP Overlay in chart-engine.js ---');
assert.ok(chartJs.includes('setTradeSetupOverlay'), 'setTradeSetupOverlay missing in chart-engine.js');
assert.ok(chartJs.includes('drawVipOverlays'), 'drawVipOverlays missing in chart-engine.js');
assert.ok(chartJs.includes('vip_vwap_bands'), 'vip_vwap_bands missing in chart-engine.js');
assert.ok(chartJs.includes('vip_cvd'), 'vip_cvd missing in chart-engine.js');
assert.ok(css.includes('.vip-ind-section'), 'VIP CSS missing in style.css');
console.log('PASS: chart-engine.js VIP indicators & trade setup overlay verified.');

console.log('--- 4. Testing quant-worker.js math execution ---');
let postedMsg = null;
global.self = {
  postMessage: (m) => { postedMsg = m; }
};
require(path.join(pubDir, 'quant-worker.js'));
global.self.onmessage({
  data: {
    id: 1,
    type: 'CALC_VOLUME_PROFILE',
    payload: {
      candles: [
        { low: 10, high: 10.5, close: 10.4, volume: 10000 },
        { low: 10.2, high: 10.8, close: 10.7, volume: 25000 },
        { low: 10.5, high: 11.0, close: 10.9, volume: 15000 }
      ],
      binsCount: 10
    }
  }
});
assert.ok(postedMsg && postedMsg.result && postedMsg.result.bins.length === 10, 'quant-worker CALC_VOLUME_PROFILE failed');
console.log('PASS: quant-worker.js executed Volume Profile calculation.');

console.log('\nALL PHASE 3 TESTS PASSED!');
