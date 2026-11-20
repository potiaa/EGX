/**
 * PRO EGX Trading Platform - Tier 5: UI Physical & Ergonomic Verification Suite
 * tests/e2e/tier5_ergonomics.test.js
 * 
 * Verifies Human Ergonomics, Micro-Interactions & Visual Layout Boundaries:
 * 1. Dropdown Physical Adjacency & Gap Verification (<= 2px gap, flush right alignment)
 * 2. Hover Transit Bridge Protection (::before bridge presence to prevent hover drops)
 * 3. Parent Overflow & Clipping Protection (no overflow:hidden trapping popovers)
 * 4. Unscoped CSS Isolation Guard (no hardcoded fixed positions leaking to desktop)
 * 5. Click-to-Pin & Outside Click Dismissal Handlers
 * 6. Minimum Touch Target Dimensions (>= 24px height on interactive controls)
 * 7. English Digit Numerals on High-Velocity Counters
 * 8. Collapsible Drawers & Sticky Ribbons Integrity
 */

const fs = require('fs');
const path = require('path');
const {
  describe,
  test,
  assert,
  strictEqual,
  ok
} = require('./harness');

const HTML_PATH = path.join(__dirname, '..', '..', 'public', 'index.html');
const CSS_PATH = path.join(__dirname, '..', '..', 'public', 'style.css');
const JS_APP_PATH = path.join(__dirname, '..', '..', 'public', 'app.js');
const JS_CHART_PATH = path.join(__dirname, '..', '..', 'public', 'chart-engine.js');

const htmlContent = fs.readFileSync(HTML_PATH, 'utf8');
const cssContent = fs.readFileSync(CSS_PATH, 'utf8');
const jsAppContent = fs.readFileSync(JS_APP_PATH, 'utf8');
const jsChartContent = fs.readFileSync(JS_CHART_PATH, 'utf8');

describe('Tier 5: UI Physical & Ergonomic Verification Suite', () => {

  // 1. Dropdown Physical Adjacency & Placement
  test('ERG-01: Timeframe and Candle dropdown wrappers use relative positioning', () => {
    ok(cssContent.includes('.tv-tf-dropdown-wrap') && cssContent.includes('.tv-candle-dropdown-wrap'), 'Wrappers must be defined in CSS');
    ok(cssContent.includes('position: relative'), 'Wrappers must have position: relative');
  });

  test('ERG-02: Dropdown menus are anchored directly below triggers with <= 2px gap', () => {
    const hasTopAttachment = cssContent.includes('top: calc(100% + 1px)') || cssContent.includes('top: 100%');
    ok(hasTopAttachment, 'Dropdown menu must be attached at top: calc(100% + 1px) or 100%');
    ok(cssContent.includes('margin-top: 0'), 'Dropdown menu must have margin-top: 0 to eliminate air gaps');
  });

  test('ERG-03: Dropdown menus align flush with trigger right edge (RTL alignment)', () => {
    ok(cssContent.includes('.tv-tf-dropdown-menu'), 'Menu class exists');
    ok(cssContent.includes('right: 0'), 'Menu must align to right: 0 to match trigger right edge');
  });

  // 2. Hover Transit Bridge Protection
  test('ERG-04: Dropdown menus feature an invisible ::before bridge to prevent hover loss', () => {
    ok(cssContent.includes('.tv-tf-dropdown-menu::before'), '::before hover bridge must be defined in CSS');
    ok(cssContent.includes('top: -8px') || cssContent.includes('top: -6px'), 'Bridge must extend upwards across the button-menu boundary');
    ok(cssContent.includes('height: 8px') || cssContent.includes('height: 6px'), 'Bridge must have adequate height to span boundary');
  });

  test('ERG-05: Hover selector keeps menu visible on wrap hover including hidden class override', () => {
    ok(cssContent.includes('.tv-tf-dropdown-wrap:hover .tv-tf-dropdown-menu'), 'Hover must trigger display for timeframe menu');
    ok(cssContent.includes('.tv-candle-dropdown-wrap:hover .tv-tf-dropdown-menu'), 'Hover must trigger display for candle menu');
  });

  // 3. Parent Overflow & Clipping Protection
  test('ERG-06: Unified chart header has overflow: visible to prevent vertical clipping of popovers', () => {
    ok(cssContent.includes('html body .chart-unified-tv-header') && cssContent.includes('overflow: visible !important'),
      'Mobile chart unified header must have overflow: visible to allow dropdown menus to pop out cleanly');
  });

  test('ERG-07: Unscoped position:fixed leaks are strictly barred on desktop dropdowns', () => {
    // Assert that .tv-tf-dropdown-menu is NOT declared with position: fixed outside @media
    const lines = cssContent.split('\n');
    let inMobileMedia = false;
    let foundGlobalFixedOnTfMenu = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.includes('@media (max-width')) inMobileMedia = true;
      if (inMobileMedia && line.includes('}')) inMobileMedia = false;

      if (!inMobileMedia && line.includes('.tv-tf-dropdown-menu') && line.includes('position: fixed')) {
        foundGlobalFixedOnTfMenu = true;
        break;
      }
    }
    strictEqual(foundGlobalFixedOnTfMenu, false, 'Global unscoped position: fixed on dropdown menu is strictly prohibited');
  });

  // 4. Click-to-Pin & Outside Click Dismissal
  test('ERG-08: Timeframe and candle buttons possess click toggle handlers in HTML', () => {
    ok(htmlContent.includes('id="tvCurrentTfBtn"') && htmlContent.includes('onclick="toggleTfDropdown(event)"'),
      'Timeframe button must have toggleTfDropdown click handler');
    ok(htmlContent.includes('id="tvCandleCurrentBtn"') && htmlContent.includes('onclick="toggleCandleDropdown(event)"'),
      'Candle button must have toggleCandleDropdown click handler');
  });

  test('ERG-09: JavaScript implements force-open toggle and outside click auto-dismissal', () => {
    ok(jsAppContent.includes('function toggleTfDropdown'), 'toggleTfDropdown must be implemented in app.js');
    ok(jsAppContent.includes('function toggleCandleDropdown'), 'toggleCandleDropdown must be implemented in app.js');
    ok(jsAppContent.includes('force-open'), 'force-open class support must be present');
    ok(jsAppContent.includes('document.addEventListener(\'click\''), 'Outside click auto-dismissal must be registered');
  });

  test('ERG-10: switchTimeframe cleanly closes and clears force-open state upon selection', () => {
    ok(jsAppContent.includes('switchTimeframe'), 'switchTimeframe exists');
    ok(jsAppContent.includes('tfMenu.classList.remove(\'force-open\')'), 'Must clear force-open upon timeframe selection');
  });

  test('ERG-11: setCandleType cleanly closes and clears force-open state upon selection', () => {
    ok(jsChartContent.includes('setCandleType'), 'setCandleType exists');
    ok(jsChartContent.includes('menu.classList.remove(\'force-open\')'), 'Must clear force-open upon candle type selection');
  });

  // 5. Minimum Touch Targets & Visibility
  test('ERG-12: Interactive chart toolbar buttons have at least 24px vertical height', () => {
    ok(cssContent.includes('.tv-tf-current-btn'), 'Buttons exist in CSS');
    ok(cssContent.includes('min-height: 24px') || cssContent.includes('height: 24px') || cssContent.includes('padding: 3px 8px') || cssContent.includes('padding: 2px 6px'),
      'Buttons must have adequate ergonomic padding/height');
  });

  // 6. Mobile Floating Pan Button Complete Removal Guard
  test('ERG-13: Obsolete mobileTouchToggleBtn is completely removed from DOM and logic', () => {
    strictEqual(htmlContent.includes('id="mobileTouchToggleBtn"'), false, 'mobileTouchToggleBtn must never exist in HTML');
    strictEqual(jsChartContent.includes('toggleTouchMode'), false, 'toggleTouchMode must never exist in chart engine');
  });

  // 7. Numerals and Counter Ergonomics
  test('ERG-14: Trades count badge formats numerals with English locale en-US', () => {
    ok(jsAppContent.includes('toLocaleString(\'en-US\')'), 'Trades count must use en-US English digits (0-9)');
  });

  // 8. Auction Ribbon & Collapsible Drawer Integration
  test('ERG-15: Auction & IEP ribbon provides independent collapsible drawer with toggle button', () => {
    ok(htmlContent.includes('id="auctionIepRibbon"'), 'Independent ribbon exists');
    ok(htmlContent.includes('id="auctionDrawerToggleBtn"'), 'Drawer toggle button exists');
    ok(htmlContent.includes('id="auctionDetailsDrawer"'), 'Collapsible drawer container exists');
    ok(jsAppContent.includes('function toggleAuctionDetailsDrawer'), 'toggleAuctionDetailsDrawer handler exists');
  });
});
