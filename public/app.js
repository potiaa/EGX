// ========================================================
// EGX PRO — Master Application Controller
// ========================================================

let allStocks = [];
let masterDictionary = [];
const masterDictionaryMap = new Map();
let allSectors = [];
let top10Data = {};
let highlightCards = {};
let watchlist = JSON.parse(localStorage.getItem('egx_watchlist') || '[]');

function findStockMetaClient(sym) {
  const clean = String(sym || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
  if (!clean) return null;
  const fromLive = allStocks.find(s =>
    String(s.cleanSymbol || s.symbol || '').replace(/^EGX:/i, '').toUpperCase() === clean ||
    String(s.isin || '').toUpperCase() === clean
  );
  if (fromLive) return fromLive;
  return masterDictionaryMap.get(clean) || null;
}

const EN_INT_FMT = (typeof Intl !== 'undefined') ? new Intl.NumberFormat('en-US') : null;
const EN_VAL_FMT = (typeof Intl !== 'undefined') ? new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }) : null;

function formatEnIntClient(v) {
  const n = Number(v || 0);
  return EN_INT_FMT ? EN_INT_FMT.format(n) : n.toLocaleString('en-US');
}

function formatEnValClient(v) {
  const n = Number(v || 0);
  return EN_VAL_FMT ? EN_VAL_FMT.format(n) : n.toLocaleString('en-US', { maximumFractionDigits: 0 });
}

function formatPriceDecimalsClient(p) {
  const num = Number(p || 0);
  if (!Number.isFinite(num) || num <= 0) return '0.00';
  return num.toFixed(num < 2 ? 3 : 2);
}

function extractTicketNumClient(val) {
  const s = String(val || '');
  if (!s) return 0;
  let allDigits = true;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 48 || c > 57) {
      allDigits = false;
      break;
    }
  }
  if (allDigits) {
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
  }
  let acc = 0;
  let seen = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      acc = acc * 10 + (c - 48);
      seen = true;
    }
  }
  return seen && Number.isFinite(acc) ? acc : 0;
}

function compareTradesDescClient(a, b) {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const timeDiff = (Number(b.time) || 0) - (Number(a.time) || 0);
  if (timeDiff !== 0) return timeDiff;
  const numA = a._ticketNum !== undefined ? a._ticketNum : extractTicketNumClient(a.orderNumber || a.ticket);
  const numB = b._ticketNum !== undefined ? b._ticketNum : extractTicketNumClient(b.orderNumber || b.ticket);
  if (numB !== numA) return numB - numA;
  return String(b.orderNumber || b.ticket || '').localeCompare(String(a.orderNumber || a.ticket || ''));
}

function mergeAndSortTradesClient(primaryList = [], secondaryList = [], maxItems = 6000) {
  const mkKey = (t) => t ? `${t.orderNumber || ''}_${t.time}_${t.price}_${t.qty}_${t.type}` : '';
  const pArr = Array.isArray(primaryList) ? primaryList : [];
  const sArr = Array.isArray(secondaryList) ? secondaryList : [];

  // المسار السريع O(k): عند وصول دفعة صغيرة جديدة أحدث من أول صفقة في مصفوفة مفروزة بالفعل
  if (pArr.length > 0 && pArr.length <= 64 && sArr.length > 0 && sArr._sortedDesc) {
    const headSec = sArr[0];
    const headSecKey = mkKey(headSec);
    const seenFast = new Set();
    const freshSorted = [];
    for (let i = 0; i < Math.min(20, sArr.length); i++) {
      const k = mkKey(sArr[i]);
      if (k) seenFast.add(k);
    }
    let allNewer = true;
    for (let i = 0; i < pArr.length; i++) {
      const t = pArr[i];
      if (!t || Number(t.price || 0) <= 0 || Number(t.qty || 0) <= 0) continue;
      if (t._ticketNum === undefined) t._ticketNum = extractTicketNumClient(t.orderNumber || t.ticket);
      const k = mkKey(t);
      if (k && (seenFast.has(k) || k === headSecKey)) continue;
      if (compareTradesDescClient(t, headSec) > 0) {
        allNewer = false;
        break;
      }
      if (k) seenFast.add(k);
      freshSorted.push(t);
    }
    if (allNewer) {
      if (freshSorted.length === 0) return sArr;
      if (freshSorted.length > 1) freshSorted.sort(compareTradesDescClient);
      const combined = freshSorted.concat(sArr);
      if (combined.length > maxItems) combined.length = maxItems;
      combined._sortedDesc = true;
      return combined;
    }
  }

  const merged = [];
  const seen = new Set();
  for (const src of [pArr, sArr]) {
    for (let i = 0; i < src.length; i++) {
      const t = src[i];
      if (!t || Number(t.price || 0) <= 0 || Number(t.qty || 0) <= 0) continue;
      if (t._ticketNum === undefined) t._ticketNum = extractTicketNumClient(t.orderNumber || t.ticket);
      const k = mkKey(t);
      if (k && seen.has(k)) continue;
      if (k) seen.add(k);
      merged.push(t);
    }
  }
  merged.sort(compareTradesDescClient);
  if (merged.length > maxItems) merged.length = maxItems;
  merged._sortedDesc = true;
  return merged;
}

let activeSymbolEventSource = null;
let activeStreamSymbol = '';
let isSymbolSseConnected = false;
let _pendingStreamTrades = [];
let _pendingStreamSource = 'YOUNIT_LIVE';
let _pendingStreamTotal = 0;
let _streamFlushTimer = null;
let _streamFlushIsRaf = false;
let _tradesBackfillTimer = null;
let _tradesBackfillInFlightSym = '';
let _depthRetryTimer = null;
let _depthRetryCount = 0;

function isFullDepthPayloadClient(d) {
  if (!d || d.isBboOnly) return false;
  const aggB = d.aggBids || d.bids || [];
  const aggA = d.aggAsks || d.asks || [];
  if (aggB.length > 1 || aggA.length > 1) return true;
  const rawB0 = d.rawBids && d.rawBids[0];
  const rawA0 = d.rawAsks && d.rawAsks[0];
  if (rawB0 && rawB0.orderNumber && rawB0.orderNumber !== 'BBO_BID') return true;
  if (rawA0 && rawA0.orderNumber && rawA0.orderNumber !== 'BBO_ASK') return true;
  return false;
}

function clearPendingStreamFlushClient() {
  if (_streamFlushTimer != null) {
    if (_streamFlushIsRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(_streamFlushTimer);
    } else {
      clearTimeout(_streamFlushTimer);
    }
    _streamFlushTimer = null;
    _streamFlushIsRaf = false;
  }
  _pendingStreamTrades = [];
}

function scheduleTradesBackfillClient(sym, reqSeq, delayMs = 320) {
  if (_tradesBackfillTimer) {
    clearTimeout(_tradesBackfillTimer);
    _tradesBackfillTimer = null;
  }
  if (!sym || _tradesBackfillInFlightSym === sym) return;
  _tradesBackfillTimer = setTimeout(() => {
    _tradesBackfillTimer = null;
    const curClean = (currentChartSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    if (sym !== curClean || reqSeq !== symbolSwitchSeq || _tradesBackfillInFlightSym === sym) return;
    _tradesBackfillInFlightSym = sym;
    fetchWithTimeout(`/api/halan/trades?symbol=${encodeURIComponent(sym)}&limit=6000`, { signal: getSymbolSignal() }, 20000)
      .then(r => r.json())
      .then((fullRes) => {
        if (!fullRes || !fullRes.success || !Array.isArray(fullRes.trades) || !fullRes.trades.length) return;
        const activeNow = (currentChartSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
        if (sym !== activeNow || reqSeq !== symbolSwitchSeq) return;
        const fullMerged = mergeAndSortTradesClient(lastTradesList, fullRes.trades, 6000);
        lastTradesList = fullMerged;
        getClientSymbolCache(sym).trades = fullMerged;
        lastTradesTotalCount = Math.max(Number(fullRes.totalTrades || 0), fullMerged.length);
        renderTradesTape(fullMerged, fullRes.streamSource || 'YOUNIT_LIVE', fullRes.fallbackReason, lastTradesTotalCount, fullRes.dataFreshness);
      })
      .catch(() => {})
      .finally(() => {
        if (_tradesBackfillInFlightSym === sym) _tradesBackfillInFlightSym = '';
      });
  }, delayMs);
}

function flushPendingStreamTradesClient(targetSym) {
  _streamFlushTimer = null;
  _streamFlushIsRaf = false;
  if (!_pendingStreamTrades.length || isPlatformLocked) return;
  const batch = _pendingStreamTrades.splice(0, _pendingStreamTrades.length);
  const activeClean = (currentChartSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
  if (!activeClean || (targetSym && targetSym !== activeClean)) return;

  const merged = mergeAndSortTradesClient(batch, lastTradesList, 6000);
  lastTradesSymbol = activeClean;
  lastTradesList = merged;
  getClientSymbolCache(activeClean).trades = merged;
  lastTradesTotalCount = Math.max(_pendingStreamTotal, Number(lastTradesTotalCount || 0), merged.length);
  renderTradesTape(merged, _pendingStreamSource || 'YOUNIT_LIVE', null, lastTradesTotalCount, { isStale: false, source: 'YOUNIT_LIVE', status: 'LIVE' });
  updateLivePaceBadge(merged);
  const newestTrade = merged[0] || batch[batch.length - 1];
  if (newestTrade && newestTrade.price > 0) {
    applyIncomingRealtimeQuote(activeClean, { price: newestTrade.price });
  }
  if (typeof CustomChartEngine !== 'undefined' && typeof CustomChartEngine.syncIntradayWicksFromTrades === 'function') {
    CustomChartEngine.syncIntradayWicksFromTrades(batch, activeClean, _pendingStreamSource || 'YOUNIT_LIVE');
  }
}

function queueStreamTradesClient(tradesArr, streamSource, totalTrades, targetSym) {
  if (!Array.isArray(tradesArr) || !tradesArr.length) return;
  for (let i = 0; i < tradesArr.length; i++) {
    if (tradesArr[i]) _pendingStreamTrades.push(tradesArr[i]);
  }
  if (_pendingStreamTrades.length > 400) {
    _pendingStreamTrades.splice(0, _pendingStreamTrades.length - 400);
  }
  if (streamSource) _pendingStreamSource = streamSource;
  if (Number(totalTrades) > 0) _pendingStreamTotal = Math.max(_pendingStreamTotal, Number(totalTrades));
  if (_streamFlushTimer == null) {
    if (typeof requestAnimationFrame === 'function') {
      _streamFlushIsRaf = true;
      _streamFlushTimer = requestAnimationFrame(() => flushPendingStreamTradesClient(targetSym));
    } else {
      _streamFlushIsRaf = false;
      _streamFlushTimer = setTimeout(() => flushPendingStreamTradesClient(targetSym), 16);
    }
  }
}

function disconnectSymbolRealtimeStream() {
  clearPendingStreamFlushClient();
  _pendingStreamTotal = 0;
  if (_tradesBackfillTimer) {
    clearTimeout(_tradesBackfillTimer);
    _tradesBackfillTimer = null;
  }
  _tradesBackfillInFlightSym = '';
  if (activeSymbolEventSource) {
    try { activeSymbolEventSource.close(); } catch (e) {}
    activeSymbolEventSource = null;
  }
  activeStreamSymbol = '';
  isSymbolSseConnected = false;
}

function applyIncomingRealtimeQuote(sym, q) {
  if (!q || !sym) return;
  const activeClean = (currentChartSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
  if (sym.toUpperCase() !== activeClean) return;
  const livePrice = Number(q.price || 0);
  if (livePrice <= 0) return;

  const isIdx = isIndexSymbol(sym);
  const priceEl = document.getElementById('proPanelPrice');
  const mstPrice = document.getElementById('mstPrice');
  const chgEl = document.getElementById('proPanelChange');
  const mstChg = document.getElementById('mstChange');

  if (priceEl && !isIdx) {
    const prevP = prevLivePriceMap.get(sym);
    if (prevP != null && prevP > 0 && Math.abs(livePrice - prevP) >= 0.001) {
      const flashCls = livePrice > prevP ? 'tick-flash-up' : 'tick-flash-down';
      priceEl.classList.remove('tick-flash-up', 'tick-flash-down');
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => priceEl.classList.add(flashCls));
      setTimeout(() => priceEl.classList.remove(flashCls), 360);
    }
    prevLivePriceMap.set(sym, livePrice);
    priceEl.innerText = `${formatPriceDecimalsClient(livePrice)} ج.م`;
  }
  if (mstPrice && !isIdx) mstPrice.innerText = `${formatPriceDecimalsClient(livePrice)} ج.م`;

  if (q.changePct != null && !isNaN(Number(q.changePct))) {
    const chgPct = Number(Number(q.changePct).toFixed(2));
    currentStockChangePct = chgPct;
    const sign = chgPct >= 0 ? '+' : '';
    const cls = chgPct >= 0 ? 'up' : 'down';
    if (chgEl) { chgEl.className = 'pro-sym-change ' + cls; chgEl.innerText = `${sign}${chgPct.toFixed(2)}%`; }
    if (mstChg) { mstChg.className = 'mst-change ' + cls; mstChg.innerText = `${sign}${chgPct.toFixed(2)}%`; }
  }

  if (typeof CustomChartEngine !== 'undefined' && typeof CustomChartEngine.updateLiveTick === 'function') {
    CustomChartEngine.updateLiveTick(livePrice, q.volume || 0, null, null, sym);
  }
  if (!isIdx && typeof checkTargetAlerts === 'function') checkTargetAlerts(sym, livePrice);
}

function connectSymbolRealtimeStream(sym) {
  const cleanSym = String(sym || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
  if (!cleanSym || isIndexSymbol(cleanSym) || isPlatformLocked || typeof EventSource === 'undefined') {
    disconnectSymbolRealtimeStream();
    return;
  }
  if (activeSymbolEventSource && activeStreamSymbol === cleanSym && activeSymbolEventSource.readyState !== 2) {
    return;
  }
  disconnectSymbolRealtimeStream();
  activeStreamSymbol = cleanSym;

  try {
    const es = new EventSource(`/api/realtime/stream?symbol=${encodeURIComponent(cleanSym)}`);
    activeSymbolEventSource = es;

    es.addEventListener('ready', () => {
      if (activeSymbolEventSource === es) isSymbolSseConnected = true;
    });

    es.addEventListener('trade', (ev) => {
      if (activeSymbolEventSource !== es || isPlatformLocked) return;
      try {
        const msg = JSON.parse(ev.data || '{}');
        const msgSym = String(msg.symbol || '').toUpperCase();
        const activeClean = (currentChartSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
        if (!msg.trade || msgSym !== activeClean) return;
        isSymbolSseConnected = true;
        queueStreamTradesClient([msg.trade], msg.streamSource || 'YOUNIT_LIVE', msg.totalTrades, activeClean);
      } catch (_) {}
    });

    es.addEventListener('trades_batch', (ev) => {
      if (activeSymbolEventSource !== es || isPlatformLocked) return;
      try {
        const msg = JSON.parse(ev.data || '{}');
        const msgSym = String(msg.symbol || '').toUpperCase();
        const activeClean = (currentChartSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
        if (!Array.isArray(msg.trades) || !msg.trades.length || msgSym !== activeClean) return;
        isSymbolSseConnected = true;
        queueStreamTradesClient(msg.trades, msg.streamSource || 'YOUNIT_LIVE', msg.totalTrades, activeClean);
      } catch (_) {}
    });

    es.addEventListener('trades_snapshot', (ev) => {
      if (activeSymbolEventSource !== es || isPlatformLocked) return;
      try {
        const msg = JSON.parse(ev.data || '{}');
        const msgSym = String(msg.symbol || '').toUpperCase();
        const activeClean = (currentChartSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
        if (!Array.isArray(msg.trades) || msgSym !== activeClean) return;
        isSymbolSseConnected = true;
        const merged = mergeAndSortTradesClient(msg.trades, lastTradesList, 6000);
        lastTradesSymbol = activeClean;
        lastTradesList = merged;
        getClientSymbolCache(activeClean).trades = merged;
        lastTradesTotalCount = Math.max(Number(msg.totalTrades || 0), merged.length);
        renderTradesTape(merged, msg.streamSource || 'YOUNIT_LIVE', null, lastTradesTotalCount, { isStale: false, source: 'YOUNIT_LIVE', status: 'LIVE' });
        updateLivePaceBadge(merged);
        if (merged.length > 0 && typeof CustomChartEngine !== 'undefined' && typeof CustomChartEngine.syncIntradayWicksFromTrades === 'function') {
          CustomChartEngine.syncIntradayWicksFromTrades(merged.slice(0, 80), activeClean, msg.streamSource || 'YOUNIT_LIVE');
        }
        if ((msg.hasMore || Number(msg.totalTrades || 0) > merged.length) && merged.length < 6000) {
          scheduleTradesBackfillClient(activeClean, symbolSwitchSeq, 350);
        }
      } catch (_) {}
    });

    es.addEventListener('depth', (ev) => {
      if (activeSymbolEventSource !== es || isPlatformLocked) return;
      try {
        const depth = JSON.parse(ev.data || '{}');
        const msgSym = String(depth.symbol || '').toUpperCase();
        const activeClean = (currentChartSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
        if (msgSym !== activeClean) return;
        isSymbolSseConnected = true;
        // لا نسمح للقطة أفضل سعر أحادية (BBO فقط) بالكتابة فوق دفتر أوامر كامل متاح بالفعل أو بحفظها في الكاش
        if (depth.isBboOnly && isFullDepthPayloadClient(lastDepthData) && String(lastDepthData.symbol || '').toUpperCase() === activeClean) {
          return;
        }
        lastDepthData = depth;
        if (!depth.isBboOnly) {
          _depthRetryCount = 0;
          if (_depthRetryTimer) {
            clearTimeout(_depthRetryTimer);
            _depthRetryTimer = null;
          }
          getClientSymbolCache(activeClean).depth = depth;
        }
        renderDepthBook(depth);
        renderAuctionIEP(depth);
        detectOrderFlowChanges(depth, activeClean);
      } catch (_) {}
    });

    es.addEventListener('quote', (ev) => {
      if (activeSymbolEventSource !== es || isPlatformLocked) return;
      try {
        const q = JSON.parse(ev.data || '{}');
        const msgSym = String(q.symbol || '').toUpperCase();
        const activeClean = (currentChartSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
        if (msgSym !== activeClean) return;
        isSymbolSseConnected = true;
        applyIncomingRealtimeQuote(activeClean, q);
      } catch (_) {}
    });

    es.onerror = () => {
      if (activeSymbolEventSource === es) {
        isSymbolSseConnected = false;
      }
    };
  } catch (_) {
    isSymbolSseConnected = false;
  }
}

function getMergedWatchlistStock(rawSym) {
  const clean = cleanSymbol(rawSym);
  if (!clean) return null;
  const fromLive = allStocks.find(s =>
    cleanSymbol(s.cleanSymbol || s.symbol) === clean ||
    String(s.isin || '').toUpperCase() === clean
  );
  const wq = watchlistQuotesMap.get(clean) || watchlistQuotesMap.get(rawSym);
  const dict = masterDictionaryMap.get(clean);
  if (!fromLive && !wq && !dict) return null;

  const base = fromLive || dict || {};
  const livePrice = (fromLive && Number(fromLive.price) > 0)
    ? Number(fromLive.price)
    : ((wq && Number(wq.price) > 0) ? Number(wq.price) : Number(base.price || base.lastPrice || 0));
  const liveChange = (fromLive && Number(fromLive.price) > 0 && fromLive.change != null)
    ? Number(fromLive.change)
    : ((wq && wq.change != null) ? Number(wq.change) : (base.change != null ? Number(base.change) : 0));

  return {
    ...base,
    symbol: clean,
    cleanSymbol: clean,
    nameAr: base.nameAr || (wq && wq.name) || base.name || clean,
    name: base.nameAr || base.name || (wq && wq.name) || clean,
    price: livePrice,
    change: liveChange
  };
}

function getSearchableUniverse() {
  const bySym = new Map();
  for (const s of allStocks) {
    const clean = cleanSymbol(s.cleanSymbol || s.symbol);
    if (clean) bySym.set(clean, s);
  }
  for (const d of masterDictionary) {
    const clean = cleanSymbol(d.cleanSymbol || d.symbol);
    if (!clean) continue;
    const live = bySym.get(clean);
    if (!live) {
      bySym.set(clean, d);
    } else if ((!live.nameAr || live.nameAr === clean) && d.nameAr) {
      live.nameAr = d.nameAr;
      live.name = d.nameAr;
    }
  }
  return Array.from(bySym.values());
}

async function fetchMasterDictionary() {
  try {
    const res = await fetch('/api/stocks/dictionary');
    if (!res.ok) return;
    const data = await res.json();
    if (data && Array.isArray(data.stocks) && data.stocks.length > 0) {
      masterDictionary = data.stocks;
      masterDictionaryMap.clear();
      for (const s of masterDictionary) {
        const clean = cleanSymbol(s.cleanSymbol || s.symbol);
        if (clean) masterDictionaryMap.set(clean, s);
        if (s.isin) masterDictionaryMap.set(String(s.isin).trim().toUpperCase(), s);
        if (s.tvSymbol) {
          const tvClean = String(s.tvSymbol).replace(/^EGX:/i, '').trim().toUpperCase();
          if (tvClean) masterDictionaryMap.set(tvClean, s);
        }
      }
      updateChartBarInputValue(currentChartSymbol);
      if (typeof CustomChartEngine !== 'undefined' && typeof CustomChartEngine.updateWatermark === 'function') {
        CustomChartEngine.updateWatermark(currentChartSymbol);
      }
    }
  } catch (e) {}
}

// تذكر واستعادة آخر سهم تم فتحه كما طلب المستخدم
const savedLastSymbol = (localStorage.getItem('egx_last_symbol') || 'COMI').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase() || 'COMI';
let currentChartSymbol = 'EGX:' + savedLastSymbol;
let currentHeatmapWeightMode = localStorage.getItem('egx_heatmap_weight') || 'value';
const watchlistQuotesMap = new Map();
let currentChartInterval = 'D'; // '1', '5', '15', '60', 'D', 'W', 'M'
let currentChartEngine = 'custom'; // الشارت المطور الخاص بنا هو الشارت الافتراضي اللحظي
let currentLeaderTab = 'gainers';
let currentQuickTag = localStorage.getItem('egx_screener_tag') || 'all';
let currentSectorFilter = '';
let currentSort = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem('egx_screener_sort') || 'null');
    if (saved && saved.col) return saved;
  } catch (e) {}
  return { col: 'volume', asc: false };
})();
let prevLivePriceMap = new Map();

// لوحة التداول اللحظي المزدوجة (Dual Columns Workstation)
let proPanelVisible = true;
let lastDepthData = null;
let lastRenderedDepthSig = '';
let lastTopIndicesSig = '';
let lastSideWatchlistSig = '';
let lastQuantRenderSig = '';
let prevOrdersMap = new Map();
let prevOrdersSymbol = '';
let symbolSwitchSeq = 0;

// نظام الإلغاء الفوري للطلبات القديمة (AbortController) + الكاش اللحظي للواجهة (Zero-Lag Symbol & Timeframe Switch)
let activeSymbolAbortController = null;
let activeCandleAbortController = null;
let _tfPrefetchTimer = null;
let _secondaryPanelTimer = null;
let _isRefreshingAlphaScanner = false;

function dismissFloatingMenusAndTooltipsClient() {
  if (typeof hideSectorHeatmapTooltip === 'function') hideSectorHeatmapTooltip();
  if (typeof document !== 'undefined' && document.querySelectorAll) {
    document.querySelectorAll('.qtag-dropdown-menu').forEach(m => m.classList.remove('show'));
    document.querySelectorAll('.tv-tf-dropdown-menu, .tv-ctx-more-menu').forEach(m => {
      m.classList.add('hidden');
      m.classList.remove('force-open');
    });
    const moreBtn = document.getElementById('btnChartMobileMore');
    if (moreBtn) moreBtn.setAttribute('aria-expanded', 'false');
  }
}

function setActiveMobileNavTabBySection(sectionId) {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  const btns = document.querySelectorAll('.mobile-bottom-nav .mobile-nav-btn');
  if (!btns || !btns.length) return;
  btns.forEach(b => {
    const oc = String(b.getAttribute('onclick') || '');
    b.classList.toggle('active', Boolean(sectionId && oc.includes(`'${sectionId}'`)));
  });
}
const CLIENT_SYMBOL_CACHE = new Map(); // sym -> { candles: Map(tf->arr), depth, trades, quant, updatedAt }

function getSymbolSignal() {
  return activeSymbolAbortController ? activeSymbolAbortController.signal : undefined;
}

function getCandleSignal() {
  return activeCandleAbortController ? activeCandleAbortController.signal : getSymbolSignal();
}

function resetCandleRequests() {
  if (activeCandleAbortController) {
    try { activeCandleAbortController.abort(); } catch (e) {}
  }
  activeCandleAbortController = (typeof AbortController !== 'undefined') ? new AbortController() : null;
}

function resetSymbolRequests() {
  clearPendingStreamFlushClient();
  if (_tradesBackfillTimer) {
    clearTimeout(_tradesBackfillTimer);
    _tradesBackfillTimer = null;
  }
  _tradesBackfillInFlightSym = '';
  if (_depthRetryTimer) {
    clearTimeout(_depthRetryTimer);
    _depthRetryTimer = null;
  }
  _depthRetryCount = 0;
  if (_tfPrefetchTimer) {
    clearTimeout(_tfPrefetchTimer);
    _tfPrefetchTimer = null;
  }
  if (_secondaryPanelTimer) {
    clearTimeout(_secondaryPanelTimer);
    _secondaryPanelTimer = null;
  }
  if (activeSymbolAbortController) {
    try { activeSymbolAbortController.abort(); } catch (e) {}
  }
  activeSymbolAbortController = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  resetCandleRequests();
  isFetchingLiveFeed = false;
  isFetchingDepth = false;
  isFetchingTrades = false;
  if (typeof isFetchingQuant !== 'undefined') isFetchingQuant = false;
}

function getClientSymbolCache(sym) {
  const clean = String(sym || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
  if (!CLIENT_SYMBOL_CACHE.has(clean)) {
    if (CLIENT_SYMBOL_CACHE.size > 25) {
      const oldest = CLIENT_SYMBOL_CACHE.keys().next().value;
      if (oldest) CLIENT_SYMBOL_CACHE.delete(oldest);
    }
    CLIENT_SYMBOL_CACHE.set(clean, { candles: new Map(), depth: null, trades: null, quant: null, updatedAt: Date.now() });
  }
  return CLIENT_SYMBOL_CACHE.get(clean);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const extSignal = options.signal;
  if (extSignal) {
    if (extSignal.aborted) throw new Error('Aborted');
    extSignal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timer);
    return res;
  } catch (e) {
    clearTimeout(timer);
    throw e;
  }
}

let isFetchingStocks = false;
let isFetchingLiveFeed = false;
let isFetchingDepth = false;
let isFetchingTrades = false;
let isFetchingMarketSummary = false;
let isFetchingQuant = false;
let stableMarketLiquidity = 0;
let stableMarketLiquidityDate = '';
let activeTargetAlerts = JSON.parse(localStorage.getItem('egx_target_alerts') || '[]');
let alertAudioCtx = null;
let appInitialized = false;
let currentStockChangePct = 0;

function cleanSymbol(sym) {
  return String(sym || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
}

function normalizeHighlightSym(sym) {
  const c = cleanSymbol(sym).replace(/^TVC:/i, '').replace(/^FX_IDC:/i, '');
  if (c === 'EGX70') return 'EGX70EWI';
  if (c === 'EGX100') return 'EGX100EWI';
  return c;
}

function syncActiveStockHighlight(symbol) {
  const raw = symbol || (typeof currentChartSymbol !== 'undefined' ? currentChartSymbol : '');
  const target = normalizeHighlightSym(raw);
  if (!target) return;
  document.querySelectorAll('[data-stock-symbol]').forEach(el => {
    const elSym = normalizeHighlightSym(el.getAttribute('data-stock-symbol'));
    const isMatch = elSym === target;
    el.classList.toggle('is-active-stock', isMatch);
    if (el.classList.contains('qms-ticker-pill')) {
      el.classList.toggle('is-selected', isMatch);
    }
    if (isMatch) el.setAttribute('aria-current', 'true');
    else el.removeAttribute('aria-current');
  });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeJsAttr(str) {
  return escapeHtml(
    String(str ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029')
  );
}

function isIndexSymbol(sym) {
  if (!sym) return false;
  const clean = String(sym).replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
  return clean === 'EGX30' || clean === 'EGX70' || clean === 'EGX70EWI' || clean === 'EGX100' || clean === 'EGX100EWI' || clean === 'EGX33' || clean === 'EGX33SHR' || clean === 'EGX30CAPPED' || clean === 'TAMAYUZ' || clean === 'GOLD' || clean === 'TVC:GOLD' || clean === 'USDEGP' || clean === 'FX_IDC:USDEGP';
}

function isEgxIndexOnlyClient(sym) {
  if (!sym) return false;
  const clean = String(sym).replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
  return clean === 'EGX30' || clean === 'EGX70' || clean === 'EGX70EWI' || clean === 'EGX100' || clean === 'EGX100EWI' || clean === 'EGX33' || clean === 'EGX33SHR' || clean === 'EGX30CAPPED' || clean === 'TAMAYUZ';
}

function formatEgxIndexIntClient(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return '--';
  return Math.round(num).toLocaleString('en-US', { maximumFractionDigits: 0 });
}

function syncActiveIndexChartFromHighlightCards() {
  try {
    if (typeof currentChartSymbol === 'undefined' || !highlightCards) return;
    const cleanSym = String(currentChartSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    if (!isEgxIndexOnlyClient(cleanSym)) return;

    let q = null;
    if (cleanSym === 'EGX30') q = highlightCards.egx30;
    else if (cleanSym === 'EGX70' || cleanSym === 'EGX70EWI') q = highlightCards.egx70;
    else if (cleanSym === 'EGX100' || cleanSym === 'EGX100EWI') q = highlightCards.egx100;
    if (!q || !(Number(q.price) > 0)) return;

    const liveP = Number(q.price);
    const chgPct = Number(q.change || 0);
    const priceEl = document.getElementById('proPanelPrice');
    const chgEl = document.getElementById('proPanelChange');
    const mstPrice = document.getElementById('mstPrice');
    const mstChg = document.getElementById('mstChange');
    const formatted = `${formatEgxIndexIntClient(liveP)} نقطة`;

    if (priceEl) priceEl.innerText = formatted;
    if (mstPrice) mstPrice.innerText = formatted;

    const sign = chgPct >= 0 ? '+' : '';
    if (chgEl) {
      chgEl.className = 'pro-sym-change ' + (chgPct >= 0 ? 'up' : 'down');
      chgEl.innerText = `${sign}${chgPct.toFixed(2)}%`;
    }
    if (mstChg) {
      mstChg.className = 'mst-change ' + (chgPct >= 0 ? 'up' : 'down');
      mstChg.innerText = `${sign}${chgPct.toFixed(2)}%`;
    }

    if (typeof CustomChartEngine !== 'undefined' && typeof CustomChartEngine.updateLiveTick === 'function') {
      CustomChartEngine.updateLiveTick(liveP, 0, null, null, cleanSym);
    }
  } catch (e) {}
}

function updatePinnedBarLiquidity(val) {
  const mLiquidity = document.getElementById('mMarketLiquidity');
  if (!mLiquidity) return;
  try {
    const cairoDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
    if (stableMarketLiquidityDate && stableMarketLiquidityDate !== cairoDay) {
      stableMarketLiquidity = 0;
    }
    stableMarketLiquidityDate = cairoDay;
  } catch (e) {}
  const incoming = Number(val || (highlightCards && highlightCards.marketLiquidity) || 0);
  // منع التذبذب الوهمي للسيولة خلال نفس الجلسة مع قبول التحديث الكامل إذا كان أعلى أو في بداية الجلسة
  if (incoming > 0 && (incoming >= stableMarketLiquidity * 0.85 || stableMarketLiquidity === 0)) {
    stableMarketLiquidity = Math.max(stableMarketLiquidity, incoming);
    if (highlightCards) highlightCards.marketLiquidity = stableMarketLiquidity;
  }
  const liqVal = stableMarketLiquidity || allStocks.reduce((sum, s) => sum + (Number(s.valueTraded) || 0), 0);
  if (liqVal > 0) {
    const isMobile = window.innerWidth <= 480;
    let formatted = '';
    if (liqVal >= 1e9) {
      formatted = isMobile ? `${(liqVal / 1e9).toFixed(2)}B ج.م` : `${(liqVal / 1e9).toFixed(2)} مليار ج.م`;
    } else if (liqVal >= 1e6) {
      formatted = isMobile ? `${(liqVal / 1e6).toFixed(1)}M ج.م` : `${(liqVal / 1e6).toFixed(1)} مليون ج.م`;
    } else {
      formatted = Number(liqVal).toLocaleString('en-US');
    }
    if (mLiquidity.innerText !== formatted) {
      mLiquidity.innerText = formatted;
    }
  }
}
window.addEventListener('resize', () => updatePinnedBarLiquidity());

// أسماء الفريمات بالعربية
const TF_NAMES = {
  '1': 'دقيقة (1m)',
  '5': '5 دقائق (5m)',
  '15': 'ربع ساعة (15m)',
  '60': 'ساعة (1h)',
  'D': 'يومي (1D)',
  'W': 'أسبوعي (1W)',
  'M': 'شهري (1M)'
};

// ========================================================
// دورة حياة التطبيق وبوابة الأمان الإلزامية (Mandatory PIN Gate)
// ========================================================
window.addEventListener('DOMContentLoaded', () => {
  syncChartSymbolLabels(currentChartSymbol);
  setupChartBarSearch();
  restoreSavedScreenerStateUI();
  initSecurityGate();
});

function restoreSavedScreenerStateUI() {
  try {
    if (currentQuickTag && currentQuickTag !== 'all') {
      document.querySelectorAll('.quick-tags-row .qtag-btn').forEach(b => {
        const oc = b.getAttribute('onclick') || '';
        b.classList.toggle('active', oc.includes(`'${currentQuickTag}'`));
      });
    }
    if (currentSort && currentSort.col) {
      document.querySelectorAll('th span[id^="sort_"]').forEach(el => { el.innerText = ''; });
      const icon = document.getElementById('sort_' + currentSort.col);
      if (icon) icon.innerText = currentSort.asc ? ' ▲' : ' ▼';
    }
  } catch (e) {}
}

function normalizeDigits(str) {
  if (!str) return '';
  return str.toString()
    .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
    .replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
    .replace(/[\s\u200B-\u200D\uFEFF]/g, '')
    .trim();
}

let sessionAuthToken = '';
try { sessionAuthToken = sessionStorage.getItem('egx_session_token') || ''; } catch (e) {}

function getAuthToken() {
  try {
    return sessionAuthToken || sessionStorage.getItem('egx_session_token') || localStorage.getItem('egx_auth_token') || '';
  } catch (e) {
    return sessionAuthToken || '';
  }
}

function setAuthToken(token, remember = false) {
  sessionAuthToken = token || '';
  try {
    if (token) {
      sessionStorage.setItem('egx_session_token', token);
      if (remember) localStorage.setItem('egx_auth_token', token);
    } else {
      sessionStorage.removeItem('egx_session_token');
      localStorage.removeItem('egx_auth_token');
    }
  } catch (e) {}
}

let isPlatformLocked = false;
let _last429ToastAt = 0;

function handleProtectedFetchStatus(res) {
  if (!res) return false;
  if (res.status === 401) {
    if (!isPlatformLocked) lockPlatformNow();
    return false;
  }
  if (res.status === 429) {
    const now = Date.now();
    if (now - _last429ToastAt > 15000 && typeof showToast === 'function') {
      _last429ToastAt = now;
      showToast('⏳ تم بلوغ الحد المؤقت للطلبات — جاري التهدئة التلقائية');
    }
    return false;
  }
  return res.ok;
}

function getAuthHeaders(extra = {}) {
  const token = getAuthToken();
  return token ? { ...extra, 'Authorization': `Bearer ${token}` } : { ...extra };
}

async function initSecurityGate() {
  const gateEl = document.getElementById('mandatoryPinGate');
  const token = getAuthToken();

  if (token) {
    try {
      const res = await fetch('/api/verify-token', {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json();
      if (data && data.valid) {
        sessionAuthToken = token;
        isPlatformLocked = false;
        if (gateEl) gateEl.style.display = 'none';
        startApplication();
        return;
      }
    } catch (e) {
      console.warn('Token verify check error:', e);
    }
  }

  // في حال عدم وجود توكن صالح -> إظهار بوابة الحماية ومنع أي وصول
  if (gateEl) {
    gateEl.style.display = 'flex';
    const pinInput = document.getElementById('gatePinInput');
    if (pinInput) setTimeout(() => pinInput.focus(), 150);
  }
}

async function submitGatePin() {
  const pinInput = document.getElementById('gatePinInput');
  const errEl = document.getElementById('gatePinError');
  const submitBtn = document.querySelector('.btn-gate-submit');
  const remember = document.getElementById('gateRememberMe').checked;
  const raw = pinInput ? pinInput.value : '';
  const pin = normalizeDigits(raw);

  if (!pin) {
    if (errEl) errEl.innerText = 'يرجى إدخال الرقم السري';
    return;
  }

  const originalBtnHtml = submitBtn ? submitBtn.innerHTML : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '⏳ جاري التحقق من الهوية...';
    submitBtn.style.opacity = '0.7';
  }
  if (errEl) errEl.innerText = '';

  try {
    const res = await fetchWithTimeout('/api/verify-pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin })
    }, 15000);
    const data = await res.json();

    if (data && data.success) {
      isPlatformLocked = false;
      if (data.token) {
        setAuthToken(data.token, remember);
      }
      const gateEl = document.getElementById('mandatoryPinGate');
      if (gateEl) gateEl.style.display = 'none';
      if (errEl) errEl.innerText = '';
      startApplication();
    } else {
      if (errEl) errEl.innerText = (data && data.error) || 'الرقم السري غير صحيح';
      if (pinInput) { pinInput.value = ''; pinInput.focus(); }
    }
  } catch (err) {
    if (errEl) errEl.innerText = '⚠️ جاري استيقاظ الخادم السحابي... يرجى الانتظار بضع ثوانٍ ثم الضغط مجدداً';
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalBtnHtml;
      submitBtn.style.opacity = '1';
    }
  }
}

function lockPlatformNow() {
  isPlatformLocked = true;
  disconnectSymbolRealtimeStream();
  setAuthToken('', false);
  const gateEl = document.getElementById('mandatoryPinGate');
  if (gateEl) {
    gateEl.style.display = 'flex';
    const pinInput = document.getElementById('gatePinInput');
    if (pinInput) { pinInput.value = ''; pinInput.focus(); }
  }
}

function startApplication() {
  if (appInitialized) return;
  appInitialized = true;

  syncChartSymbolLabels(currentChartSymbol);
  try {
    if (currentChartEngine === 'tv') { renderTradingViewWidget(); }
    if (typeof CustomChartEngine !== 'undefined') {
      CustomChartEngine.currentSymbol = cleanSymbol(currentChartSymbol);
      CustomChartEngine.init();
      CustomChartEngine.onAlertClick = onChartAlertClick;
      setTimeout(() => CustomChartEngine.resize(), 100);
    }
  } catch (e) {
    console.error('Chart engine init error:', e);
  }

  loadSharedWatchlist();
  fetchMasterDictionary();
  fetchMarketData();
  if (currentChartEngine === 'custom') {
    loadCustomChartCandles(true);
  }

  const _smartPollLastRun = new Map();
  const isEgxLivePollingWindow = () => {
    try {
      const cairo = new Date(new Date().toLocaleString('en-US', { timeZone: 'Africa/Cairo' }));
      const day = cairo.getDay();
      if (day === 5 || day === 6) return false;
      const mins = cairo.getHours() * 60 + cairo.getMinutes();
      return mins >= (8 * 60 + 50) && mins <= (14 * 60 + 40);
    } catch (e) {
      return true;
    }
  };
  const shouldRunSmartPoll = (key, closedIntervalMs = 60000) => {
    if (document.hidden || isPlatformLocked) return false;
    const gateEl = document.getElementById('mandatoryPinGate');
    if (gateEl && gateEl.style.display === 'flex') return false;
    if (isEgxLivePollingWindow()) return true;
    const now = Date.now();
    const last = _smartPollLastRun.get(key) || 0;
    if (now - last < closedIntervalMs) return false;
    _smartPollLastRun.set(key, now);
    return true;
  };

  // تحديث بيانات السوق الشاملة كل 20 ثانية (مع تخفيف الاستطلاع خارج أوقات التداول)
  setInterval(() => { if (shouldRunSmartPoll('market', 120000)) fetchMarketData(); }, 20000);

  // 1. التغذية اللحظية الفائقة للسعر والشمعة كل 1.5 ثانية (MDF Live Feed)
  refreshLivePriceAndTick();
  setInterval(() => { if (shouldRunSmartPoll('livePrice', 60000)) refreshLivePriceAndTick(); }, 1500);

  // 2. تحديث عمق السوق ودفتر الأوامر (فائق السرعة أثناء الخمول أو عند انقطاع البث الفوري)
  connectSymbolRealtimeStream(currentChartSymbol);
  refreshDepthBook();
  setInterval(() => {
    if (!shouldRunSmartPoll('depth', 60000)) return;
    if (!isSymbolSseConnected || !lastDepthData || lastDepthData.isBboOnly) refreshDepthBook();
  }, 1500);

  // 3. تحديث شريط الصفقات المنفذة (فوري عبر SSE + مطابقة دورية مضمونة)
  refreshTradesTape();
  setInterval(() => {
    if (!shouldRunSmartPoll('tape', 60000)) return;
    const lastPollAge = Date.now() - (window._lastTradesHttpAt || 0);
    if (!isSymbolSseConnected || lastPollAge >= 5000 || !lastTradesList.length) refreshTradesTape();
  }, 1500);

  // 4. التحديث اللحظي الفوري لأسعار قائمة المراقبة المفضلة كل 3 ثوانٍ
  pollWatchlistQuotes();
  setInterval(() => { if (shouldRunSmartPoll('watchlistQuotes', 60000)) pollWatchlistQuotes(); }, 3000);
  setInterval(() => { if (shouldRunSmartPoll('watchlistSync', 60000)) checkWatchlistRealtimeUpdates(); }, 2500);
  window.addEventListener('focus', () => { loadSharedWatchlist(true); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadSharedWatchlist(true); } });

  // 5. التحديث اللحظي الفائق للمؤشرات والسيولة ثانية بثانية
  pollMarketSummary();
  setInterval(() => { if (shouldRunSmartPoll('marketSummary', 60000)) pollMarketSummary(); }, 2000);

  // 6. التحليل الكمي اللحظي ومؤشرات VIP ورسم الصفقات كل 6 ثوانٍ
  refreshQuantAnalysis();
  setInterval(() => { if (shouldRunSmartPoll('quantAnalysis', 60000)) refreshQuantAnalysis(); }, 6000);

  window.addEventListener('online', () => {
    if (typeof CustomChartEngine !== 'undefined') {
      CustomChartEngine.clearChartError();
      loadCustomChartCandles(true);
    }
    connectSymbolRealtimeStream(currentChartSymbol);
    refreshLivePriceAndTick();
    refreshDepthBook();
    refreshTradesTape();
    fetchMarketData();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !isPlatformLocked) {
      updateMarketStatusDisplay();
      connectSymbolRealtimeStream(currentChartSymbol);
      if (typeof CustomChartEngine !== 'undefined' && CustomChartEngine.isErrorState) {
        CustomChartEngine.clearChartError();
        loadCustomChartCandles(false);
      }
      refreshLivePriceAndTick();
      refreshDepthBook();
      refreshTradesTape();
    } else if (document.hidden && !isEgxLivePollingWindow()) {
      disconnectSymbolRealtimeStream();
    }
  });

  // تحديث عداد وحالة جلسة السوق الرسمية ثانية بثانية (فقط عند ظهور التبويب لتوفير المعالج والبطارية)
  updateMarketStatusDisplay();
  setInterval(() => {
    if (!document.hidden && !isPlatformLocked) updateMarketStatusDisplay();
  }, 1000);
}

// ========================================================
// ========================================================
// مزامنة المفضلة المشتركة وإدارة القوائم المتعددة (Multi-Watchlist Pro)
// ========================================================
let watchlistsData = {
  activeId: 'default',
  lists: [
    { id: 'default', name: 'المفضلة الرئيسية', symbols: ['FWRY', 'SNFC', 'AMER'] }
  ]
};

// تهيئة القوائم من التخزين المحلي
try {
  const savedWlData = localStorage.getItem('egx_watchlists_v2');
  if (savedWlData) {
    watchlistsData = JSON.parse(savedWlData);
  } else {
    const legacyWl = localStorage.getItem('egx_watchlist');
    if (legacyWl) {
      const parsed = JSON.parse(legacyWl);
      if (Array.isArray(parsed) && parsed.length) {
        watchlistsData.lists[0].symbols = parsed;
      }
    }
  }
} catch(e) {
  console.warn('Error reading watchlists:', e);
}

function getActiveWatchlist() {
  let list = watchlistsData.lists.find(l => l.id === watchlistsData.activeId);
  if (!list) {
    list = watchlistsData.lists[0];
    watchlistsData.activeId = list.id;
  }
  watchlist = Array.isArray(list.symbols) ? [...list.symbols] : [];
  return list;
}

let clientWatchlistVersion = Number(localStorage.getItem('egx_wl_ver') || 0);
let isSyncingWatchlist = false;

function saveWatchlistsState() {
  try {
    const active = getActiveWatchlist();
    watchlist = Array.isArray(active.symbols) ? [...active.symbols] : [];
    localStorage.setItem('egx_watchlists_v2', JSON.stringify(watchlistsData));
    localStorage.setItem('egx_watchlist', JSON.stringify(active.symbols));
    
    // إرسال فوري إلى السيرفر مع تحديث رقم الإصدار اللحظي
    fetch('/api/watchlist', {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(active.symbols)
    })
    .then(r => handleProtectedFetchStatus(r) ? r.json() : null)
    .then(res => {
      if (res && res.version) {
        clientWatchlistVersion = Number(res.version);
        localStorage.setItem('egx_wl_ver', String(clientWatchlistVersion));
      }
    })
    .catch(() => null);
  } catch(e) {
    console.warn('Error saving watchlists:', e);
  }
}

async function loadSharedWatchlist(force = false) {
  if (isSyncingWatchlist) return;
  isSyncingWatchlist = true;
  try {
    const res = await fetch('/api/watchlist', { cache: 'no-store' });
    if (res.ok) {
      const verHeader = res.headers.get('X-Watchlist-Version');
      const serverVer = verHeader ? Number(verHeader) : 0;
      const data = await res.json();
      if (Array.isArray(data)) {
        const active = getActiveWatchlist();
        const currentJson = JSON.stringify(active.symbols || []);
        const incomingJson = JSON.stringify(data);
        if (currentJson !== incomingJson) {
          // حماية أمان إضافية: إذا كان السيرفر عائداً بقائمة فارغة بينما المتصفح يمتلك مفضلة حية مخزنة، نقوم برفع مفضلة المستخدم للسيرفر بدلاً من مسحها
          if (data.length === 0 && Array.isArray(active.symbols) && active.symbols.length > 0) {
            saveWatchlistsState();
            return;
          }
          // مزامنة لحظية تامة: السيرفر هو مصدر الحقيقة المشترك الوحيد بين الموبايل والكمبيوتر
          active.symbols = [...data];
          watchlist = [...data];
          localStorage.setItem('egx_watchlists_v2', JSON.stringify(watchlistsData));
          localStorage.setItem('egx_watchlist', JSON.stringify(watchlist));
          if (serverVer) {
            clientWatchlistVersion = serverVer;
            localStorage.setItem('egx_wl_ver', String(serverVer));
          }
          renderSideWatchlist();
          renderQuickMarketSwitcher();
          updateMarketStats();
          applyTableFilters();
        } else if (serverVer && serverVer !== clientWatchlistVersion) {
          clientWatchlistVersion = serverVer;
          localStorage.setItem('egx_wl_ver', String(serverVer));
        }
      }
    }
  } catch (e) {
    console.warn('Watchlist sync error:', e);
  } finally {
    isSyncingWatchlist = false;
  }
  renderSideWatchlist();
}

async function checkWatchlistRealtimeUpdates() {
  if (document.hidden || isSyncingWatchlist) return;
  try {
    const res = await fetch('/api/watchlist/version', { cache: 'no-store' });
    if (res.ok) {
      const info = await res.json();
      if (info && info.version && Number(info.version) > clientWatchlistVersion) {
        await loadSharedWatchlist(true);
      }
    }
  } catch (e) {}
}

let currentQuickStripMode = 'watchlist';

function switchQuickStripMode(mode) {
  currentQuickStripMode = mode;
  document.querySelectorAll('#quickMarketSwitcher .qms-tab').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-qms') === mode);
  });
  renderQuickMarketSwitcher();
}

function renderQuickMarketSwitcher() {
  const track = document.getElementById('qmsTickersTrack');
  const qmsCount = document.getElementById('qmsWlCount');
  const activeList = getActiveWatchlist();
  const wlSyms = activeList.symbols || [];
  if (qmsCount) qmsCount.innerText = wlSyms.length;
  if (!track) return;

  const activeClean = cleanSymbol(currentChartSymbol);
  let items = [];

  if (currentQuickStripMode === 'watchlist') {
    items = wlSyms.map(sym => {
      const rawSym = cleanSymbol(sym);
      const st = getMergedWatchlistStock(rawSym);
      return {
        symbol: rawSym,
        name: st ? (st.nameAr || st.name) : rawSym,
        price: st && st.price > 0 ? formatPriceDecimalsClient(st.price) : '--',
        change: st && st.change != null ? st.change : 0,
        metricLabel: null
      };
    });
  } else {
    let src = [];
    if (currentQuickStripMode === 'gainers') src = top10Data.gainers || [];
    else if (currentQuickStripMode === 'losers') src = top10Data.losers || [];
    else if (currentQuickStripMode === 'value') src = top10Data.byValue || [];
    else if (currentQuickStripMode === 'volume') src = top10Data.byVolume || [];

    // عند غياب بيانات top10Data نشتق المتصدرين من السوق الكلي الفعلي (بعيداً تماماً عن المفضلة)
    if (!src.length && allStocks.length > 20) {
      const marketPool = allStocks.filter(s => (Number(s.price) || 0) > 0 && ((Number(s.volume) || 0) > 0 || (Number(s.valueTraded) || 0) > 0));
      const pool = marketPool.length >= 10 ? marketPool : allStocks.filter(s => (Number(s.price) || 0) > 0);
      if (currentQuickStripMode === 'gainers') {
        src = [...pool].filter(s => (Number(s.change) || 0) > 0).sort((a, b) => b.change - a.change).slice(0, 10);
      } else if (currentQuickStripMode === 'losers') {
        src = [...pool].filter(s => (Number(s.change) || 0) < 0).sort((a, b) => a.change - b.change).slice(0, 10);
      } else if (currentQuickStripMode === 'value') {
        src = [...pool].sort((a, b) => (b.valueTraded || 0) - (a.valueTraded || 0)).slice(0, 10);
      } else if (currentQuickStripMode === 'volume') {
        src = [...pool].sort((a, b) => (b.volume || 0) - (a.volume || 0)).slice(0, 10);
      }
    }

    items = src.slice(0, 10).map((s, idx) => {
      const symClean = cleanSymbol(s.cleanSymbol || s.symbol);
      const valM = Number(s.valueTraded || 0);
      const volM = Number(s.volume || 0);
      let metricLabel = null;
      if (currentQuickStripMode === 'value') {
        metricLabel = valM >= 1e9 ? `${(valM / 1e9).toFixed(2)}B` : `${(valM / 1e6).toFixed(1)}M`;
      } else if (currentQuickStripMode === 'volume') {
        metricLabel = volM >= 1e6 ? `${(volM / 1e6).toFixed(1)}M` : `${(volM / 1e3).toFixed(0)}K`;
      }
      return {
        symbol: symClean,
        name: s.nameAr || s.name || symClean,
        price: s.price ? Number(s.price).toFixed(2) : '--',
        change: s.change || 0,
        rank: idx + 1,
        metricLabel
      };
    });
  }

  if (!items.length) {
    const emptyMsg = currentQuickStripMode === 'watchlist'
      ? 'لا توجد أسهم في المفضلة حالياً — اضغط (+ إضافة سهم)'
      : 'لا توجد أسهم مطابقة في السوق حالياً';
    track.innerHTML = `<span class="qms-empty">${emptyMsg}</span>`;
    return;
  }

  track.innerHTML = items.map(item => {
    const chg = Number(item.change || 0);
    const dirClass = chg > 0 ? 'up' : (chg < 0 ? 'down' : 'neutral');
    const sign = chg > 0 ? '+' : '';
    const isSelected = item.symbol === activeClean;
    const badgeTxt = item.metricLabel ? item.metricLabel : `${sign}${chg.toFixed(2)}%`;
    const safeSymAttr = escapeJsAttr(item.symbol);
    return `
      <button type="button" class="qms-ticker-pill ${dirClass} ${isSelected ? 'is-selected is-active-stock' : ''}" data-stock-symbol="${safeSymAttr}" ${isSelected ? 'aria-current="true"' : ''} onclick="selectStockForChart('${safeSymAttr}')" title="${escapeHtml(item.name)}">
        ${item.rank ? `<span class="qms-rank">#${item.rank}</span>` : ''}
        <span class="qms-sym" dir="ltr">${escapeHtml(item.symbol)}</span>
        <span class="qms-price" dir="ltr">${escapeHtml(item.price)}</span>
        <span class="qms-chg ${dirClass}" dir="ltr">${escapeHtml(badgeTxt)}</span>
      </button>
    `;
  }).join('');
  syncActiveStockHighlight(activeClean);
}

function renderSideWatchlist() {
  const container = document.getElementById('sideWatchlistList');
  const countEl = document.getElementById('sideWatchlistCount');
  const activeNameEl = document.getElementById('wlActiveListName');
  const favCountTop = document.getElementById('favCount');
  const delBtn = document.getElementById('btnDeleteWatchlist');

  const activeList = getActiveWatchlist();
  const symbols = activeList.symbols || [];
  const activeClean = (currentChartSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();

  if (countEl) countEl.innerText = symbols.length;
  if (favCountTop) favCountTop.innerText = symbols.length;
  if (activeNameEl) activeNameEl.innerText = activeList.name;
  if (delBtn) delBtn.style.display = watchlistsData.lists.length > 1 ? 'inline-flex' : 'none';

  renderWatchlistsDropdown();
  renderQuickMarketSwitcher();

  if (!container) return;

  if (symbols.length === 0) {
    const emptySig = `EMPTY:${activeList.id}`;
    if (lastSideWatchlistSig === emptySig) return;
    lastSideWatchlistSig = emptySig;
    container.innerHTML = '<div class="empty-watchlist-hint">اضغط على <b>+ إضافة سهم</b> لإضافة أسهمك المفضلة</div>';
    return;
  }

  const wlSig = `${activeList.id}|${activeClean}|` + symbols.map(sym => {
    const rawSym = cleanSymbol(sym);
    const stock = getMergedWatchlistStock(rawSym);
    return `${rawSym}:${stock && stock.price > 0 ? formatPriceDecimalsClient(stock.price) : '--'}:${stock && stock.change != null ? Number(stock.change).toFixed(2) : '0'}`;
  }).join(';');
  if (wlSig === lastSideWatchlistSig && container.children.length > 0) return;
  lastSideWatchlistSig = wlSig;

  const existingRows = container.querySelectorAll(':scope > .wl-row[data-stock-symbol]');
  const rowModels = symbols.map(sym => {
    const rawSym = cleanSymbol(sym);
    const stock = getMergedWatchlistStock(rawSym);
    const name = stock ? (stock.nameAr || stock.name) : rawSym;
    const price = stock && stock.price > 0 ? formatPriceDecimalsClient(stock.price) : '--';
    const chg = stock && stock.change != null ? Number(stock.change) : 0;
    const sign = chg > 0 ? '+' : '';
    const colorClass = chg > 0 ? 'up' : (chg < 0 ? 'down' : 'neutral');
    const isSelected = rawSym.toUpperCase() === activeClean;
    return { rawSym, name, price, chg, sign, colorClass, isSelected };
  });

  const canPatchInPlace = existingRows.length === rowModels.length && rowModels.every((m, idx) => {
    const row = existingRows[idx];
    const nameEl = row.querySelector('.deck-sym-subname');
    return row.getAttribute('data-stock-symbol') === m.rawSym && nameEl && nameEl.textContent === String(m.name);
  });

  if (canPatchInPlace) {
    rowModels.forEach((m, idx) => {
      const row = existingRows[idx];
      row.className = `wl-row deck-row-item ${m.colorClass} ${m.isSelected ? 'is-active-stock' : ''}`;
      if (m.isSelected) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
      const priceEl = row.querySelector('.deck-val-price');
      const priceText = `${m.price} ج.م`;
      if (priceEl && priceEl.textContent !== priceText) priceEl.textContent = priceText;
      const badgeEl = row.querySelector('.deck-pill-badge');
      if (badgeEl) {
        const badgeText = `${m.sign}${m.chg.toFixed(2)}%`;
        const nextBadgeCls = `deck-pill-badge ${m.colorClass}`;
        if (badgeEl.className !== nextBadgeCls) badgeEl.className = nextBadgeCls;
        if (badgeEl.textContent !== badgeText) badgeEl.textContent = badgeText;
      }
    });
    syncActiveStockHighlight(activeClean);
    return;
  }

  const itemsHtml = rowModels.map(m => {
    const safeRawSymAttr = escapeJsAttr(m.rawSym);
    const safeName = escapeHtml(m.name);
    return `
      <div class="wl-row deck-row-item ${m.colorClass} ${m.isSelected ? 'is-active-stock' : ''}" data-stock-symbol="${safeRawSymAttr}" ${m.isSelected ? 'aria-current="true"' : ''} onclick="selectStockForChart('${safeRawSymAttr}')">
        <div class="deck-row-col col-sym">
          <div class="deck-sym-wrap">
            <span class="deck-sym-ticker" dir="ltr">${escapeHtml(m.rawSym)}</span>
          </div>
          <span class="deck-sym-subname" title="${safeName}">${safeName}</span>
        </div>
        <div class="deck-row-col col-stats">
          <span class="deck-val-price" dir="ltr">${m.price} ج.م</span>
          <span class="deck-pill-badge ${m.colorClass}" dir="ltr">${m.sign}${m.chg.toFixed(2)}%</span>
          <button class="deck-remove-btn" onclick="event.stopPropagation(); removeStockFromActiveWatchlist('${safeRawSymAttr}')" title="حذف من القائمة" aria-label="حذف ${escapeHtml(m.rawSym)} من القائمة">✕</button>
        </div>
      </div>
    `;
  }).join('');

  container.innerHTML = itemsHtml;
  syncActiveStockHighlight(activeClean);
}

function renderWatchlistsDropdown() {
  const container = document.getElementById('wlListsItemsContainer');
  if (!container) return;
  container.innerHTML = watchlistsData.lists.map(l => {
    const isActive = l.id === watchlistsData.activeId;
    return `
      <button class="wl-list-item-btn ${isActive ? 'active' : ''}" onclick="selectWatchlist('${escapeJsAttr(l.id)}')">
        <span>${escapeHtml(l.name)}</span>
        <span style="font-size: 11px; opacity: 0.7;">(${(l.symbols || []).length})</span>
      </button>
    `;
  }).join('');
}

function toggleWatchlistsDropdown(e) {
  if (e) e.stopPropagation();
  const panel = document.getElementById('wlDropdownPanel');
  if (panel) panel.classList.toggle('hidden');
}

function selectWatchlist(id) {
  watchlistsData.activeId = id;
  const panel = document.getElementById('wlDropdownPanel');
  if (panel) panel.classList.add('hidden');
  saveWatchlistsState();
  renderSideWatchlist();
  pollWatchlistQuotes();
}

function promptCreateNewWatchlist() {
  const name = prompt('أدخل اسم قائمة المراقبة الجديدة:');
  if (name && name.trim()) {
    const newId = 'wl_' + Date.now();
    watchlistsData.lists.push({
      id: newId,
      name: name.trim(),
      symbols: []
    });
    watchlistsData.activeId = newId;
    saveWatchlistsState();
    renderSideWatchlist();
  }
}

function renameActiveWatchlist() {
  const active = getActiveWatchlist();
  if (!active) return;
  const newName = prompt('تعديل اسم قائمة المراقبة:', active.name);
  if (newName && newName.trim() && newName.trim() !== active.name) {
    active.name = newName.trim();
    saveWatchlistsState();
    renderSideWatchlist();
  }
}

function deleteActiveWatchlist() {
  if (watchlistsData.lists.length <= 1) {
    alert('لا يمكن حذف القائمة الوحيدة المتبقية في المنصة.');
    return;
  }
  const active = getActiveWatchlist();
  if (confirm(`هل أنت متأكد من رغبتك في حذف قائمة المراقبة "${active.name}" بالكامل؟`)) {
    watchlistsData.lists = watchlistsData.lists.filter(l => l.id !== active.id);
    watchlistsData.activeId = watchlistsData.lists[0].id;
    saveWatchlistsState();
    renderSideWatchlist();
    pollWatchlistQuotes();
  }
}

function closeWlAddStockPopover(e) {
  if (e) e.stopPropagation();
  const popover = document.getElementById('wlAddStockPopover');
  const toggleBtn = document.getElementById('btnToggleWlAddPopover');
  if (popover) popover.classList.add('hidden');
  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'false');
}

function toggleWlAddStockPopover(e) {
  if (e) e.stopPropagation();
  const popover = document.getElementById('wlAddStockPopover');
  const toggleBtn = document.getElementById('btnToggleWlAddPopover');
  if (!popover) return;
  const willOpen = popover.classList.contains('hidden');
  popover.classList.toggle('hidden');
  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  if (willOpen) {
    const input = document.getElementById('wlStockSearchInput');
    if (input) {
      input.value = '';
      filterWatchlistAddOptions('');
      setTimeout(() => {
        try { input.focus({ preventScroll: true }); } catch (_) { input.focus(); }
      }, 60);
    }
    const listEl = document.getElementById('wlSearchResults');
    if (listEl) listEl.scrollTop = 0;
  }
}

function filterWatchlistAddOptions(query) {
  const container = document.getElementById('wlSearchResults');
  if (!container) return;
  const q = (query || '').trim().toLowerCase();
  const active = getActiveWatchlist();
  const currentSyms = new Set((active.symbols || []).map(s => cleanSymbol(s)));

  const universe = getSearchableUniverse();
  if (!universe || universe.length === 0) {
    container.innerHTML = '<div style="padding: 12px; font-size: 12px; color: #94a3b8; text-align: center;">⏳ جاري تحميل قائمة أسهم السوق...</div>';
    return;
  }

  const matched = universe.filter(s => {
    const symClean = cleanSymbol(s.cleanSymbol || s.symbol);
    if (!symClean || currentSyms.has(symClean)) return false;
    if (!q) return true;
    const nameAr = (s.nameAr || s.name || '').toLowerCase();
    const nameEn = (s.nameEn || '').toLowerCase();
    const isin = (s.isin || '').toLowerCase();
    const sec = (s.sector || '').toLowerCase();
    return symClean.toLowerCase().includes(q) || nameAr.includes(q) || nameEn.includes(q) || isin.includes(q) || sec.includes(q);
  }).slice(0, 80);

  if (matched.length === 0) {
    container.innerHTML = '<div style="padding: 14px; font-size: 12px; color: #94a3b8; text-align: center;">لا توجد أسهم مطابقة</div>';
    return;
  }

  container.innerHTML = matched.map(s => {
    const symClean = cleanSymbol(s.cleanSymbol || s.symbol);
    const displayName = s.nameAr || s.name || symClean;
    const price = Number(s.price || 0);
    return `
      <button type="button" class="wl-search-res-item" onclick="addStockToActiveWatchlist('${escapeJsAttr(symClean)}')">
        <span class="wl-res-right">
          <span class="wl-res-sym" dir="ltr">${escapeHtml(symClean)}</span>
          <span class="wl-res-name" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</span>
        </span>
        <span class="wl-res-left">
          <span class="wl-res-price" dir="ltr">${price > 0 ? price.toFixed(2) : '--'}</span>
          <span class="wl-res-add-pill">+</span>
        </span>
      </button>
    `;
  }).join('');
}

function addStockToActiveWatchlist(symbol) {
  const clean = cleanSymbol(symbol);
  const active = getActiveWatchlist();
  if (!active.symbols.some(s => cleanSymbol(s) === clean)) {
    active.symbols.push(clean);
    saveWatchlistsState();
    renderSideWatchlist();
    pollWatchlistQuotes();
    if (currentQuickTag === 'watchlist') applyTableFilters();
  }
  closeWlAddStockPopover();
}

function removeStockFromActiveWatchlist(symbol) {
  const clean = cleanSymbol(symbol);
  const active = getActiveWatchlist();
  active.symbols = active.symbols.filter(s => cleanSymbol(s) !== clean);
  saveWatchlistsState();
  renderSideWatchlist();
  pollWatchlistQuotes();
  if (currentQuickTag === 'watchlist') applyTableFilters();
}

// إغلاق قوائم المفضلة عند النقر بالخارج (آمن مع النقر على الأيقونات الداخلية على الموبايل)
window.addEventListener('click', (e) => {
  const pop = document.getElementById('wlAddStockPopover');
  const panel = document.getElementById('wlDropdownPanel');
  if (pop && !pop.classList.contains('hidden') && !e.target.closest('#wlAddStockPopover') && !e.target.closest('#btnToggleWlAddPopover')) {
    closeWlAddStockPopover();
  }
  if (panel && !panel.contains(e.target) && !e.target.closest('#wlCurrentListBtn')) {
    panel.classList.add('hidden');
  }
});

// التحديث اللحظي لأسعار قائمة المراقبة المفضلة (MDF Quotes) كل 3 ثوانٍ دون تلويث قائمة السوق العام
async function pollWatchlistQuotes() {
  const active = typeof getActiveWatchlist === 'function' ? getActiveWatchlist() : { symbols: [] };
  const symbolsList = active.symbols || [];
  if (symbolsList.length === 0) return;
  const syms = symbolsList.map(s => cleanSymbol(s)).join(',');
  try {
    const res = await fetch(`/api/halan/watchlist-quotes?symbols=${encodeURIComponent(syms)}`).then(r => r.json()).catch(() => null);
    if (res && res.success && res.quotes) {
      let updatedAny = false;
      for (const [sym, q] of Object.entries(res.quotes)) {
        const cleanSym = cleanSymbol(sym);
        if (!cleanSym || !(q && q.price > 0)) continue;
        const prevMeta = allStocks.find(s => cleanSymbol(s.symbol) === cleanSym || s.cleanSymbol === cleanSym);
        const dictMeta = masterDictionaryMap.get(cleanSym);
        const baseMeta = prevMeta || dictMeta;
        const quoteEntry = {
          symbol: cleanSym,
          cleanSymbol: cleanSym,
          name: baseMeta ? (baseMeta.nameAr || baseMeta.name) : cleanSym,
          price: Number(q.price),
          change: q.changePct != null ? Number(q.changePct) : (baseMeta && baseMeta.change != null ? baseMeta.change : 0),
          changeAbs: q.changeAbs != null ? Number(q.changeAbs) : (baseMeta && baseMeta.changeAbs != null ? baseMeta.changeAbs : 0),
          high: q.high || (baseMeta ? baseMeta.high : 0),
          low: q.low || (baseMeta ? baseMeta.low : 0),
          volume: q.volume || (baseMeta ? baseMeta.volume : 0)
        };
        watchlistQuotesMap.set(cleanSym, quoteEntry);
        if (dictMeta) {
          dictMeta.price = Number(q.price);
          if (q.changePct != null) dictMeta.change = Number(q.changePct);
          if (q.changeAbs != null) dictMeta.changeAbs = Number(q.changeAbs);
        }
        if (prevMeta) {
          prevMeta.price = Number(q.price);
          if (q.changePct != null) prevMeta.change = Number(q.changePct);
          if (q.changeAbs != null) prevMeta.changeAbs = Number(q.changeAbs);
          if (q.high) prevMeta.high = Number(q.high);
          if (q.low) prevMeta.low = Number(q.low);
          if (q.volume) prevMeta.volume = Number(q.volume);
        }
        updatedAny = true;
      }
      if (updatedAny) {
        renderSideWatchlist();
      }
    }
  } catch (e) {}
}

// ========================================================
// 1. جلب بيانات السوق والتحكم في المؤشرات والمربعات
// ========================================================
async function fetchMarketData() {
  if (isFetchingStocks) return;
  isFetchingStocks = true;
  let retryQuick = false;
  try {
    const res = await fetch('/api/stocks', { signal: AbortSignal.timeout(12000) });
    if (!res.ok) {
      if (allStocks.length === 0) retryQuick = true;
      return;
    }
    const data = await res.json();
    if (!data || !Array.isArray(data.stocks) || data.stocks.length === 0) {
      if (allStocks.length === 0) retryQuick = true;
      return;
    }

    allStocks = data.stocks;
    allSectors = Array.isArray(data.sectors) ? data.sectors : allSectors;
    top10Data = data.top10 || top10Data;
    if (data.highlightCards && data.highlightCards.egx30) {
      highlightCards = data.highlightCards;
    }

    updateChartBarInputValue(currentChartSymbol);
    if (typeof CustomChartEngine !== 'undefined' && typeof CustomChartEngine.updateWatermark === 'function') {
      CustomChartEngine.updateWatermark(currentChartSymbol);
    }

    updateMarketStats();
    renderTopIndices();
    syncActiveIndexChartFromHighlightCards();
    renderLeadersList();
    renderSideWatchlist();
    renderSectorsHeatmap();
    populateSectorDropdown();
    applyTableFilters();

    const wlPop = document.getElementById('wlAddStockPopover');
    if (wlPop && !wlPop.classList.contains('hidden')) {
      const wlSearch = document.getElementById('wlStockSearchInput');
      filterWatchlistAddOptions(wlSearch ? wlSearch.value : '');
    }
  } catch (err) {
    console.error('Fetch market data error:', err);
    if (allStocks.length === 0) retryQuick = true;
  } finally {
    isFetchingStocks = false;
    if (retryQuick && allStocks.length === 0 && !window._stocksQuickRetryTimer) {
      window._stocksQuickRetryTimer = setTimeout(() => {
        window._stocksQuickRetryTimer = null;
        fetchMarketData();
      }, 2500);
    }
  }
}

function updateMarketStats() {
  const totalEl = document.getElementById('totalCountDisplay');
  if (totalEl) totalEl.innerText = allStocks.length;

  const gainers = allStocks.filter(s => s.change > 0).length;
  const losers = allStocks.filter(s => s.change < 0).length;
  const unchanged = allStocks.filter(s => s.change === 0).length;
  const activeWl = getActiveWatchlist();

  if (document.getElementById('gainersCount')) document.getElementById('gainersCount').innerText = gainers;
  if (document.getElementById('losersCount')) document.getElementById('losersCount').innerText = losers;
  if (document.getElementById('unchangedCount')) document.getElementById('unchangedCount').innerText = unchanged;
  if (document.getElementById('favCount')) document.getElementById('favCount').innerText = (activeWl.symbols || []).length;
}

// ========================================================
// مؤشر حالة السوق الرسمي (مفتوح / مغلق / مزاد) مع العداد التنازلي
// ========================================================
function updateMarketStatusDisplay() {
  const globalBadge = document.getElementById('globalMarketStatusBadge');
  const globalText = document.getElementById('marketStatusText');
  if (!globalBadge || !globalText) return;

  // توقيت مصر الرسمي (Africa/Cairo)
  const now = new Date();
  const cairoStr = now.toLocaleString("en-US", { timeZone: "Africa/Cairo" });
  const cairoTime = new Date(cairoStr);

  const day = cairoTime.getDay(); // 0 = Sun, 1 = Mon, ..., 4 = Thu, 5 = Fri, 6 = Sat
  const isWeekend = (day === 5 || day === 6);

  const h = cairoTime.getHours();
  const m = cairoTime.getMinutes();
  const s = cairoTime.getSeconds();
  const totalSec = h * 3600 + m * 60 + s;

  const formatCountdown = (diffSec) => {
    if (diffSec < 0) diffSec = 0;
    const ch = Math.floor(diffSec / 3600);
    const cm = Math.floor((diffSec % 3600) / 60);
    const cs = diffSec % 60;
    if (ch > 0) return `${ch}س ${cm}د ${cs}ث`;
    return `${cm}د ${cs}ث`;
  };

  const isCompactMobile = window.innerWidth <= 768;
  let statusClass = 'closed';
  let gMsg = '';

  if (isWeekend) {
    statusClass = 'closed';
    gMsg = isCompactMobile
      ? `مغلق (يفتح الأحد 9:00 ص)`
      : `السوق مغلق (عطلة نهاية الأسبوع - يفتح الأحد 9:00 ص)`;
  } else {
    if (totalSec < 32400) { // قبل 09:00
      statusClass = 'closed';
      const diff = 32400 - totalSec;
      gMsg = isCompactMobile
        ? `مغلق · يفتح ${formatCountdown(diff)}`
        : `السوق مغلق (يفتح بعد ${formatCountdown(diff)})`;
    } else if (totalSec < 36000) { // 09:00 - 10:00 (Pre-Open)
      statusClass = 'auction';
      const diff = 36000 - totalSec;
      gMsg = isCompactMobile
        ? `مزاد افتتاح · ${formatCountdown(diff)}`
        : `مزاد ما قبل الافتتاح (يبدأ التداول المستمر بعد ${formatCountdown(diff)})`;
    } else if (totalSec < 51300) { // 10:00 - 14:15 (Continuous)
      statusClass = 'open';
      const diff = 51300 - totalSec;
      gMsg = isCompactMobile
        ? `مفتوح · متبقي ${formatCountdown(diff)}`
        : `السوق مفتوح (متبقي للتداول ${formatCountdown(diff)})`;
    } else if (totalSec < 52200) { // 14:15 - 14:30 (Closing Auction IEP)
      statusClass = 'auction';
      const cancelDiff = 51900 - totalSec; // حتى 14:25
      let extra = cancelDiff > 0 ? ` (تعديل الأوامر متاح لـ ${formatCountdown(cancelDiff)})` : ' (مرحلة المطابقة العشوائية)';
      gMsg = isCompactMobile
        ? (cancelDiff > 0 ? `مزاد إغلاق · ${formatCountdown(cancelDiff)}` : `مزاد الإغلاق · مطابقة`)
        : `مزاد الإغلاق الرسمي IEP${extra}`;
    } else { // بعد 14:30
      statusClass = 'closed';
      const nextDayIsWeekend = (day === 4);
      gMsg = isCompactMobile
        ? (nextDayIsWeekend ? `مغلق · يفتح الأحد` : `مغلق · انتهت الجلسة`)
        : (nextDayIsWeekend
          ? `السوق مغلق (انتهت الجلسة - تفتح الجلسة الأحد 9:00 ص)`
          : `السوق مغلق (انتهت الجلسة - تفتح الجلسة القادمة غداً 9:00 ص)`);
    }
  }

  globalBadge.className = `market-status-pill ${statusClass}`;
  globalText.innerText = gMsg;
}

// عرض المربعات العلوية الـ 6 بتصميم عالمي مدمج وتفاعلي (سطر واحد للكمبيوتر، ومختصر للموبايل بدون أوصاف طويلة)
function renderTopIndices() {
  const container = document.getElementById('topIndicesRow');
  if (!container || !highlightCards.egx30) return;

  const h = highlightCards;
  const isMobile = window.innerWidth <= 768;

  const renderCard = (desktopTitle, mobileTitle, price, change, subText, onclickCode, unit = '', cardAccent = 'idx-theme-blue', maxDecimals = 0) => {
    const chgNum = Number(change || 0);
    const isUp = chgNum > 0;
    const isDown = chgNum < 0;
    const colorClass = isUp ? 'up' : (isDown ? 'down' : 'neutral');
    const sign = isUp ? '▲ +' : (isDown ? '▼ ' : '');
    const priceStr = typeof price === 'number'
      ? (maxDecimals === 0 ? Math.round(price).toLocaleString('en-US') : price.toLocaleString('en-US', { minimumFractionDigits: maxDecimals, maximumFractionDigits: maxDecimals }))
      : price;
    const changeStr = typeof change === 'number' ? `${sign}${chgNum.toFixed(2)}%` : '';
    const displayTitle = isMobile ? mobileTitle : desktopTitle;

    const symMatch = String(onclickCode || '').match(/selectStockForChart\('([^']+)'\)/);
    const dataSym = symMatch ? normalizeHighlightSym(symMatch[1]) : '';
    const activeNorm = normalizeHighlightSym(typeof currentChartSymbol !== 'undefined' ? currentChartSymbol : '');
    const isActive = Boolean(dataSym && activeNorm && dataSym === activeNorm);

    return `
      <div class="index-card ${colorClass} ${cardAccent} ${isActive ? 'is-active-stock' : ''}" ${dataSym ? `data-stock-symbol="${escapeJsAttr(dataSym)}"` : ''} ${isActive ? 'aria-current="true"' : ''} onclick="${onclickCode}">
        <div class="idx-single-row-top">
          <span class="idx-title">${displayTitle}</span>
          ${changeStr ? `<span class="idx-change-pill ${colorClass}">${changeStr}</span>` : ''}
        </div>
        <div class="idx-single-row-main">
          <span class="idx-price">${priceStr}</span>
          ${unit ? `<span class="idx-unit">${unit}</span>` : ''}
          ${(!isMobile && subText) ? `<span class="idx-sub-inline">${subText}</span>` : ''}
        </div>
      </div>
    `;
  };

  const cardsHtml = [
    // 1. EGX 30 (أرقام صحيحة بدون قروش)
    renderCard(
      'EGX 30',
      'EGX 30',
      h.egx30.price,
      h.egx30.change,
      '',
      "selectStockForChart('EGX:EGX30')",
      isMobile ? '' : 'نقطة',
      'idx-theme-cyan',
      0
    ),

    // 2. EGX 70 EWI (أرقام صحيحة بدون قروش)
    renderCard(
      'EGX 70 EWI',
      'EGX 70',
      h.egx70.price,
      h.egx70.change,
      '',
      "selectStockForChart('EGX:EGX70EWI')",
      isMobile ? '' : 'نقطة',
      'idx-theme-emerald',
      0
    ),

    // 3. EGX 100 EWI (أرقام صحيحة بدون قروش)
    renderCard(
      'EGX 100 EWI',
      'EGX 100',
      h.egx100.price,
      h.egx100.change,
      '',
      "selectStockForChart('EGX:EGX100EWI')",
      isMobile ? '' : 'نقطة',
      'idx-theme-purple',
      0
    ),

    // 4. Gold Ounce ($) (أرقام صحيحة بدون كسور أو قروش)
    renderCard(
      'Gold ($)',
      'Gold',
      (typeof h.gold?.ounceUsd === 'number' && h.gold.ounceUsd > 0) ? `$${Math.round(h.gold.ounceUsd).toLocaleString('en-US')}` : '--',
      h.gold?.change || 0,
      '',
      "selectStockForChart('TVC:GOLD')",
      isMobile ? '' : 'USD',
      'idx-theme-gold',
      0
    ),

    // 5. Local Gold 21k (جولد)
    renderCard(
      'جولد عيار 21',
      'جولد',
      (typeof h.gold.price21 === 'number' && h.gold.price21 > 0) ? Math.round(h.gold.price21).toLocaleString('en-US') : '--',
      h.gold.change,
      (typeof h.gold.price24 === 'number' && h.gold.price24 > 0) ? `24k: ${Math.round(h.gold.price24).toLocaleString('en-US')}` : '',
      "selectStockForChart('TVC:GOLD')",
      'ج.م',
      'idx-theme-gold',
      0
    ),

    // 6. USD / EGP (سعر الدولار)
    renderCard(
      'سعر الدولار',
      'سعر الدولار',
      (typeof h.usd.price === 'number' && h.usd.price > 0) ? h.usd.price.toFixed(2) : '--',
      h.usd.change,
      '',
      "selectStockForChart('FX_IDC:USDEGP')",
      'ج.م',
      'idx-theme-cyan',
      2
    )
  ];

  const joinedCards = cardsHtml.join('');
  if (joinedCards !== lastTopIndicesSig) {
    lastTopIndicesSig = joinedCards;
    container.innerHTML = joinedCards;
  }

  // تحديث الشريط العلوي المثبت بألوان الارتفاع والانخفاض الاحترافية والأرقام الإنجليزية الدقيقة
  window._egx30ChangePct = Number((h.egx30 && h.egx30.change) || 0);
  const m30 = document.getElementById('mEgx30');
  const m30Chg = document.getElementById('mEgx30Chg');
  const m70 = document.getElementById('mEgx70');
  const m70Chg = document.getElementById('mEgx70Chg');
  if (m30 && h.egx30 && h.egx30.price > 0) {
    m30.innerText = typeof h.egx30.price === 'number' ? h.egx30.price.toLocaleString('en-US', { maximumFractionDigits: 0 }) : h.egx30.price;
    if (m30Chg) {
      const chg = Number(h.egx30.change || 0);
      const dir = chg > 0 ? 'up' : (chg < 0 ? 'down' : 'neutral');
      m30Chg.className = `gpt-stat-chg m-stat-chg ${dir}`;
      m30Chg.innerText = `${chg > 0 ? '▲ +' : (chg < 0 ? '▼ ' : '')}${chg.toFixed(2)}%`;
    }
  }
  if (m70 && h.egx70 && h.egx70.price > 0) {
    m70.innerText = typeof h.egx70.price === 'number' ? h.egx70.price.toLocaleString('en-US', { maximumFractionDigits: 0 }) : h.egx70.price;
    if (m70Chg) {
      const chg = Number(h.egx70.change || 0);
      const dir = chg > 0 ? 'up' : (chg < 0 ? 'down' : 'neutral');
      m70Chg.className = `gpt-stat-chg m-stat-chg ${dir}`;
      m70Chg.innerText = `${chg > 0 ? '▲ +' : (chg < 0 ? '▼ ' : '')}${chg.toFixed(2)}%`;
    }
  }

  // تحديث السيولة في الشريط المثبت بالأرقام الإنجليزية بدون أي تذبذب
  updatePinnedBarLiquidity(h.marketLiquidity);
}

function selectStockForChart(symbol) {
  dismissFloatingMenusAndTooltipsClient();
  setActiveMobileNavTabBySection('chartStudioContainer');
  symbolSwitchSeq++;
  resetSymbolRequests();
  if (typeof lastQuantAnalysis !== 'undefined') lastQuantAnalysis = null;
  lastQuantRenderSig = '';
  const sigEl = document.getElementById('aiSignalText');
  if (sigEl) sigEl.innerText = 'جاري تحليل ' + symbol.replace(/^EGX:/i, '') + ' كمياً ولحظياً...';
  const grEl = document.getElementById('aiGradeBadge');
  if (grEl) grEl.innerText = '...';
  const rawSymInput = String(symbol || '').trim();
  const cleanSym = rawSymInput.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
  const fullSymbol = (rawSymInput.includes(':') && !/^EGX:/i.test(rawSymInput))
    ? rawSymInput.toUpperCase()
    : `EGX:${cleanSym}`;
  localStorage.setItem('egx_last_symbol', cleanSym);
  updateChartBarInputValue(fullSymbol);

  const isIdx = isIndexSymbol(cleanSym);

  // إيقاف تدفق التكات القديمة وعزل الرمز الجديد
  const _preCache = getClientSymbolCache(cleanSym);
  const _hasCachedCandles = _preCache && _preCache.candles && _preCache.candles.get(currentChartInterval);
  if (typeof CustomChartEngine !== 'undefined') {
    if (!_hasCachedCandles && typeof CustomChartEngine.clearForLoading === 'function') {
      CustomChartEngine.clearForLoading(cleanSym);
    } else {
      CustomChartEngine.isReadyForTicks = false;
      CustomChartEngine.currentSymbol = cleanSym;
      CustomChartEngine.updateWatermark(cleanSym);
    }
  }
  const _tbLoading = document.getElementById('tradesGridBody');
  const safeLoadingSym = escapeHtml(cleanSym);
  if (_tbLoading && (!_preCache || !_preCache.trades || !_preCache.trades.length)) {
    _tbLoading.innerHTML = `<tr><td colspan="4" class="empty-depth" style="color:#38bdf8;">⏳ جاري سحب سجل الصفقات الحية لسهم ${safeLoadingSym}...</td></tr>`;
  }
  const _tBadge = document.getElementById('tradesBadgeCount');
  if (_tBadge) _tBadge.innerText = '...';

  // تصفير بصمة الصفقات والعمق لتهيئة السهم الجديد بنظافة تامة دون تداخل أو بقاء بيانات السهم السابق
  lastTradesList = [];
  lastTradesSymbol = cleanSym;
  lastTradesTotalCount = 0;
  lastRenderedTradesSig = '';
  window._tradesDomRenderedCount = 0;
  lastDepthData = null;
  lastRenderedDepthSig = '';
  prevOrdersMap.clear();
  prevOrdersSymbol = cleanSym;
  if (!isIdx && (!_preCache || !_preCache.depth)) {
    hideSpoofMeterCard();
    const _dbLoading = document.getElementById('depthGridBody');
    if (_dbLoading) _dbLoading.innerHTML = `<tr><td colspan="4" class="empty-depth" style="color:#38bdf8;">⏳ جاري تحميل دفتر الأوامر لسهم ${safeLoadingSym}...</td></tr>`;
    const _tbBids = document.getElementById('totalBidsCount');
    const _tbAsks = document.getElementById('totalAsksCount');
    const _spLbl = document.getElementById('depthSpreadLabel');
    const _bBar = document.getElementById('powerBidBar');
    const _aBar = document.getElementById('powerAskBar');
    if (_tbBids) _tbBids.innerText = '--';
    if (_tbAsks) _tbAsks.innerText = '--';
    if (_spLbl) _spLbl.innerText = 'فارق: --';
    if (_bBar && _aBar) { _bBar.style.width = '50%'; _bBar.innerText = ''; _aBar.style.width = '50%'; _aBar.innerText = ''; }
  }
  const _paceEl = document.getElementById('proPaceBadge');
  if (_paceEl) { _paceEl.className = 'pro-pace-badge pace-calm'; _paceEl.innerText = '--'; }

  let name = '';
  let idxQuote = null;
  if (isIdx) {
    if (cleanSym === 'EGX30') {
      name = 'مؤشر البورصة المصرية الرئيسي EGX 30';
      idxQuote = highlightCards ? highlightCards.egx30 : null;
    } else if (cleanSym === 'EGX70' || cleanSym === 'EGX70EWI') {
      name = 'مؤشر الشركات الصغيرة والمتوسطة EGX 70 EWI';
      idxQuote = highlightCards ? highlightCards.egx70 : null;
    } else if (cleanSym === 'EGX100' || cleanSym === 'EGX100EWI') {
      name = 'مؤشر البورصة المصرية الأوسع نطاقاً EGX 100 EWI';
      idxQuote = highlightCards ? highlightCards.egx100 : null;
    } else if (cleanSym === 'GOLD' || cleanSym === 'TVC:GOLD') {
      name = 'الذهب العالمي اللحظي (Gold Ounce)';
      idxQuote = highlightCards ? highlightCards.gold : null;
    } else if (cleanSym === 'USDEGP' || cleanSym === 'FX_IDC:USDEGP') {
      name = 'الدولار الأمريكي مقابل الجنيه (USD/EGP)';
      idxQuote = highlightCards ? highlightCards.usd : null;
    } else {
      name = `مؤشر ${cleanSym}`;
    }
  } else {
    const stockObj = findStockMetaClient(cleanSym);
    name = stockObj ? (stockObj.nameAr || stockObj.name || cleanSym) : fullSymbol;
  }

  currentChartSymbol = fullSymbol;
  syncActiveStockHighlight(cleanSym);
  const input = document.getElementById('chartBarSearchInput') || document.getElementById('searchInput');
  if (input && input.id === 'searchInput') input.value = cleanSym;

  const priceEl = document.getElementById('proPanelPrice');
  const chgEl = document.getElementById('proPanelChange');
  syncChartSymbolLabels(cleanSym);

  if (isIdx) {
    if (idxQuote && priceEl && chgEl) {
      if (cleanSym === 'GOLD' || cleanSym === 'TVC:GOLD') {
        const gp = idxQuote ? (idxQuote.ounceUsd || idxQuote.price || 0) : 0;
        priceEl.innerText = '$' + (Number(gp) > 0 ? Number(gp).toFixed(2) : '--');
      } else if (cleanSym === 'USDEGP' || cleanSym === 'FX_IDC:USDEGP') {
        const up = idxQuote ? (idxQuote.price || 0) : 0;
        priceEl.innerText = (Number(up) > 0 ? Number(up).toFixed(2) : '--') + ' ج.م';
      } else {
        const p = typeof idxQuote.price === 'number' ? formatEgxIndexIntClient(idxQuote.price) : idxQuote.price;
        priceEl.innerText = `${p} نقطة`;
      }
      const chg = Number(idxQuote.change || 0);
      const sign = chg >= 0 ? '+' : '';
      chgEl.className = 'pro-sym-change ' + (chg >= 0 ? 'up' : 'down');
      chgEl.innerText = `${sign}${chg.toFixed(2)}%`;
    }
    disconnectSymbolRealtimeStream();
    clearIndexDepthAndTrades();
  } else {
    const stockObj = allStocks.find(s => cleanSymbol(s.cleanSymbol || s.symbol) === cleanSym);
    if (stockObj && priceEl && chgEl) {
      priceEl.innerText = formatPriceDecimalsClient(stockObj.price || 0) + ' ج.م';
      const sign = stockObj.change >= 0 ? '+' : '';
      chgEl.className = 'pro-sym-change ' + (stockObj.change >= 0 ? 'up' : 'down');
      chgEl.innerText = `${sign}${(stockObj.change || 0).toFixed(2)}%`;
    } else if (priceEl && chgEl) {
      priceEl.innerText = '--';
      chgEl.className = 'pro-sym-change neutral';
      chgEl.innerText = '--';
    }
  }

  // رسم فوري لشريط OHLC في 0ms من البيانات المتاحة في الذاكرة قبل انتهاء تحميل الشموع
  if (typeof CustomChartEngine !== 'undefined' && typeof CustomChartEngine.renderOhlc === 'function') {
    if (isIdx && idxQuote) {
      const pVal = Number(idxQuote.ounceUsd || idxQuote.price || 0);
      const chgAbs = Number(idxQuote.changeAbs || 0);
      if (pVal > 0) {
        CustomChartEngine.renderOhlc({
          open: pVal - chgAbs,
          high: Math.max(pVal, pVal - chgAbs),
          low: Math.min(pVal, pVal - chgAbs),
          close: pVal,
          volume: Number(idxQuote.volume || 0)
        }, Number(idxQuote.volume || 0));
      }
    } else {
      const stObj = allStocks.find(s => cleanSymbol(s.cleanSymbol || s.symbol) === cleanSym);
      if (stObj && stObj.price > 0) {
        CustomChartEngine.renderOhlc({
          open: Number(stObj.open || stObj.price),
          high: Number(stObj.high || stObj.price),
          low: Number(stObj.low || stObj.price),
          close: Number(stObj.price),
          volume: Number(stObj.volume || 0)
        }, Number(stObj.volume || 0));
      }
    }
  }

  // عرض فوري من الكاش المحلي إن وجد (0ms lag) ريثما يصل التحديث اللحظي من السيرفر
  if (!isIdx) {
    const cCache = getClientSymbolCache(cleanSym);
    if (cCache.depth) {
      lastDepthData = cCache.depth;
      renderDepthBook(cCache.depth);
      renderAuctionIEP(cCache.depth);
    }
    if (cCache.trades && cCache.trades.length) {
      renderTradesTape(cCache.trades);
      updateLivePaceBadge(cCache.trades);
    }
  }

  if (currentChartEngine === 'tv') {
    renderTradingViewWidget();
  } else {
    loadCustomChartCandles(true);
  }
  const capturedSeq = symbolSwitchSeq;
  if (_secondaryPanelTimer) clearTimeout(_secondaryPanelTimer);
  _secondaryPanelTimer = null;
  if (capturedSeq === symbolSwitchSeq) {
    connectSymbolRealtimeStream(cleanSym);
    refreshDepthBook();
    refreshTradesTape();
    _secondaryPanelTimer = setTimeout(() => {
      _secondaryPanelTimer = null;
      if (capturedSeq === symbolSwitchSeq) {
        if (!isSymbolSseConnected) refreshLivePriceAndTick();
        refreshQuantAnalysis();
      }
    }, 140);
  }

  // الانتقال مباشرة إلى الشارت نفسه بدلاً من الجزء العلوي فوق الشارت
  const targetChart = document.getElementById('customChartWrapper') || document.getElementById('chartStudioContainer');
  if (targetChart) {
    targetChart.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

// ========================================================
// 3. إدارة فريمات الشارت (1m, 5m, 15m, 1h, D, W)
// ========================================================
function switchTimeframe(tf) {
  currentChartInterval = tf;
  resetCandleRequests();
  document.querySelectorAll('.tf-selector-group .tf-pill').forEach(b => b.classList.remove('active'));
  const activeBtn = document.querySelector(`.tf-selector-group .tf-pill[data-tf="${tf}"]`);
  if (activeBtn) activeBtn.classList.add('active');

  // تحديث شارة الفريم في شريط TradingView الموحد وقائمته المنسدلة
  if (typeof CustomChartEngine !== 'undefined' && typeof CustomChartEngine.setTimeframeLabel === 'function') {
    CustomChartEngine.setTimeframeLabel(tf);
  }
  const tfMenu = document.getElementById('tvTfDropdownMenu');
  if (tfMenu) {
    tfMenu.classList.add('hidden');
    tfMenu.classList.remove('force-open');
    tfMenu.style.position = '';
    tfMenu.style.top = '';
    tfMenu.style.right = '';
    tfMenu.style.left = '';
  }

  if (currentChartEngine === 'tv') {
    renderTradingViewWidget();
  } else {
    loadCustomChartCandles(true);
  }
}

// رسم ويدجت TradingView الرسمي
function renderTradingViewWidget() {
  const container = document.getElementById('tvChartWrapper');
  if (!container) return;

  let tvSymbol = currentChartSymbol || 'EGX:COMI';
  if (!tvSymbol.includes(':')) {
    tvSymbol = 'EGX:' + tvSymbol;
  }
  const cleanTv = tvSymbol.replace(/^EGX:/i, '').trim().toUpperCase();
  if (cleanTv === 'EGX70' || cleanTv === 'EGX70EWI') tvSymbol = 'EGX:EGX70EWI';
  else if (cleanTv === 'EGX100' || cleanTv === 'EGX100EWI') tvSymbol = 'EGX:EGX100EWI';
  else if (cleanTv === 'EGX30') tvSymbol = 'EGX:EGX30';
  else if (cleanTv === 'EGX30CAPPED') tvSymbol = 'EGX:EGX30CAPPED';
  else if (cleanTv === 'TAMAYUZ') tvSymbol = 'EGX:TAMAYUZ';

  let intervalParam = currentChartInterval;
  if (intervalParam === 'SESSION') intervalParam = '1';
  else if (intervalParam === '60') intervalParam = '60';
  else if (intervalParam === '15') intervalParam = '15';
  else if (intervalParam === '5') intervalParam = '5';
  else if (intervalParam === '1') intervalParam = '1';
  else if (intervalParam === 'W') intervalParam = 'W';
  else if (intervalParam === 'M') intervalParam = 'M';
  else intervalParam = 'D';

  const embedUrl = `https://s.tradingview.com/widgetembed/?frameElementId=tv_chart_iframe&symbol=${encodeURIComponent(tvSymbol)}&interval=${intervalParam}&hidesidetoolbar=0&symboledit=1&saveimage=1&toolbarbg=0a1120&theme=dark&style=1&timezone=Africa%2FCairo&locale=ar_AE&studies=%5B%5D`;

  container.innerHTML = `
    <iframe id="tv_chart_iframe"
      src="${embedUrl}"
      style="width: 100%; height: 100%; border: none; display: block;"
      allowtransparency="true"
      scrolling="no"
      allowfullscreen>
    </iframe>
  `;
}

// ========================================================
// 4. الشارت المزدوج والتبديل الحقيقي بين الشارتين
// ========================================================
function switchChartEngine(engine) {
  currentChartEngine = engine;
  const btnTv = document.getElementById('btnTvEngine');
  const btnCustom = document.getElementById('btnCustomEngine');
  const tvWrapper = document.getElementById('tvChartWrapper');
  const customWrapper = document.getElementById('customChartWrapper');
  const header = document.querySelector('.chart-integrated-header');
  const overlay = document.getElementById('tvCanvasOverlay');

  if (engine === 'tv') {
    if (btnTv) btnTv.classList.add('active');
    if (btnCustom) btnCustom.classList.remove('active');
    if (tvWrapper) tvWrapper.classList.remove('hidden');
    if (customWrapper) customWrapper.classList.add('hidden');
    if (header) header.classList.add('is-tv-mode');
    if (overlay) overlay.style.display = 'none';
    renderTradingViewWidget();
  } else {
    if (btnCustom) btnCustom.classList.add('active');
    if (btnTv) btnTv.classList.remove('active');
    if (tvWrapper) tvWrapper.classList.add('hidden');
    if (customWrapper) customWrapper.classList.remove('hidden');
    if (header) header.classList.remove('is-tv-mode');
    if (overlay) overlay.style.display = '';
    setTimeout(() => {
      CustomChartEngine.resize();
    }, 80);
    loadCustomChartCandles(true);
  }
}

let lastRenderedSymbol = '';
let lastRenderedInterval = '';

async function loadCustomChartCandles(isUserAction = false) {
  try {
    let rawSymbol = currentChartSymbol;
    if (rawSymbol.startsWith('EGX:')) {
      rawSymbol = rawSymbol.replace('EGX:', '');
    }
    const requestedSym = rawSymbol;

    const isNew = isUserAction || (lastRenderedSymbol !== currentChartSymbol) || (lastRenderedInterval !== currentChartInterval);
    if (isNew) {
      lastRenderedSymbol = currentChartSymbol;
      lastRenderedInterval = currentChartInterval;
    }

    const cCache = getClientSymbolCache(requestedSym);
    let cachedCandles = cCache.candles.get(currentChartInterval);
    if ((!cachedCandles || !cachedCandles.length) && currentChartInterval === 'SESSION') {
      const cached1m = cCache.candles.get('1');
      if (Array.isArray(cached1m) && cached1m.length > 0 && typeof CustomChartEngine.getCairoPartsFrontend === 'function') {
        const lastDay = CustomChartEngine.getCairoPartsFrontend(cached1m[cached1m.length - 1].time).dateStr;
        const instantSess = cached1m.filter(c => CustomChartEngine.getCairoPartsFrontend(c.time).dateStr === lastDay);
        if (instantSess.length) cachedCandles = instantSess;
      }
    }
    if (isNew && cachedCandles && cachedCandles.length) {
      CustomChartEngine.setData(cachedCandles, true, currentChartInterval, requestedSym);
    }

    const reqSeq = symbolSwitchSeq;
    const reqInterval = currentChartInterval;
    const candleSig = getCandleSignal();
    let data = null;
    let isSecurityChallenge = false;
    // محاولتان سريعتان مع مهلة مريحة للفريمات اللحظية + رصد تحدي الحماية أو HTML فوراً
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetchWithTimeout(
          `/api/candles?symbol=${encodeURIComponent(rawSymbol)}&interval=${reqInterval}&count=400`,
          { signal: candleSig },
          12000
        );
        if (res) {
          const cType = String(res.headers.get('content-type') || '').toLowerCase();
          if (res.status === 403 || res.status === 503 || cType.includes('text/html')) {
            isSecurityChallenge = true;
            break;
          }
          if (res.ok) {
            const json = await res.json();
            if (json && Array.isArray(json.candles)) {
              if (json.candles.length > 0) {
                data = json;
                break;
              }
            }
          }
        }
      } catch (e) {
        if (e && (e.name === 'AbortError' || e.message === 'Aborted')) return;
      }
      const currentCleanCheck = currentChartSymbol.replace(/^EGX:/i, '').replace(/\.CA$/i, '');
      if (requestedSym !== currentCleanCheck || reqSeq !== symbolSwitchSeq || reqInterval !== currentChartInterval) return;
      if (attempt < 2) await new Promise(r => setTimeout(r, 600));
    }

    // فحص أمني لمنع Race Condition في حال قام المستخدم بتبديل السهم أو الفريم أثناء التحميل
    const currentClean = currentChartSymbol.replace(/^EGX:/i, '').replace(/\.CA$/i, '');
    if (requestedSym !== currentClean || reqSeq !== symbolSwitchSeq || reqInterval !== currentChartInterval) return;
    if (data && data.interval && data.interval !== reqInterval) return;

    if (isSecurityChallenge && typeof CustomChartEngine.showChartError === 'function') {
      CustomChartEngine.showChartError(requestedSym, 'يتطلب الخادم السحابي إعادة تحقق أمني سريع — اضغط للتحديث الفوري', true);
      return;
    }

    if (data && data.candles && data.candles.length) {
      const lastNew = data.candles[data.candles.length - 1];
      const lastOld = cachedCandles && cachedCandles.length ? cachedCandles[cachedCandles.length - 1] : null;
      const unchanged = Boolean(
        lastOld &&
        cachedCandles.length === data.candles.length &&
        lastOld.time === lastNew.time &&
        lastOld.high === lastNew.high &&
        lastOld.low === lastNew.low &&
        lastOld.close === lastNew.close &&
        lastOld.volume === lastNew.volume
      );
      cCache.candles.set(reqInterval, data.candles);
      if (!unchanged || !cachedCandles) {
        CustomChartEngine.setData(data.candles, isNew && !cachedCandles, reqInterval, requestedSym);
      }
      syncActiveIndexChartFromHighlightCards();

      // مزامنة ورسم خطوط التنبيهات الخاصة بهذا السهم على الشارت
      const stockAlerts = activeTargetAlerts.filter(a => a.symbol === rawSymbol && !a.triggered);
      CustomChartEngine.syncSymbolAlerts(stockAlerts);

      // تحميل مسبق هادئ للفريمات الأساسية لتصفير زمن التبديل إلى 0ms لاحقاً
      scheduleTimeframePrefetch(requestedSym, reqInterval, reqSeq);
    } else if (!cachedCandles && typeof CustomChartEngine.showChartError === 'function') {
      CustomChartEngine.showChartError(requestedSym, 'لم تتوفر شموع لهذا السهم من المصدر حالياً.');
    }
  } catch (err) {
    if (err && (err.name === 'AbortError' || err.message === 'Aborted')) return;
    console.error('Error loading candles for custom chart:', err);
    if (typeof CustomChartEngine !== 'undefined' && (!CustomChartEngine.candlesData || !CustomChartEngine.candlesData.length) && typeof CustomChartEngine.showChartError === 'function') {
      CustomChartEngine.showChartError(currentChartSymbol, 'تعذر الاتصال بالخادم لجلب بيانات الشارت.');
    }
  }
}

// تحميل مسبق هادئ للفريمات الأساسية لنفس السهم بعد استقرار الشارت وبدون مزاحمة العمق والصفقات
function scheduleTimeframePrefetch(cleanSym, activeTf, reqSeq) {
  if (_tfPrefetchTimer) clearTimeout(_tfPrefetchTimer);
  if (typeof document !== 'undefined' && document.hidden) return;
  if (currentChartEngine === 'tv') return;
  _tfPrefetchTimer = setTimeout(async () => {
    _tfPrefetchTimer = null;
    if (reqSeq !== symbolSwitchSeq || currentChartEngine === 'tv') return;
    const currentClean = currentChartSymbol.replace(/^EGX:/i, '').replace(/\.CA$/i, '');
    if (currentClean !== cleanSym) return;
    const cCache = getClientSymbolCache(cleanSym);
    const sig = getSymbolSignal();
    const order = ['15', 'D'].filter(t => t !== activeTf && !cCache.candles.has(t));
    for (const tf of order) {
      if (reqSeq !== symbolSwitchSeq || (sig && sig.aborted)) break;
      try {
        const res = await fetchWithTimeout(`/api/candles?symbol=${encodeURIComponent(cleanSym)}&interval=${tf}&count=400`, { signal: sig }, 8000);
        if (res && res.ok) {
          const json = await res.json();
          if (json && Array.isArray(json.candles) && json.candles.length && reqSeq === symbolSwitchSeq) {
            cCache.candles.set(tf, json.candles);
          }
        }
      } catch (e) {
        if (e && (e.name === 'AbortError' || e.message === 'Aborted')) break;
      }
    }
  }, 3500);
}

// ============================================================================
// إدارة القوائم المنسدلة المدمجة للفريم والشموع (Timeframe & Candles Dropdown)
// ملاصقة لأسفل الزر ومحصنة ضد اختفاء الـ Hover
// ============================================================================
function toggleTfDropdown(e) {
  if (e) e.stopPropagation();
  const tfMenu = document.getElementById('tvTfDropdownMenu');
  const cndMenu = document.getElementById('tvCandleDropdownMenu');
  if (cndMenu) {
    cndMenu.classList.add('hidden');
    cndMenu.classList.remove('force-open');
  }
  const indMenu = document.getElementById('tvIndDropdownMenu');
  if (indMenu && !indMenu.classList.contains('hidden')) closeIndicatorsDropdown();
  closeChartMoreDropdown();
  if (!tfMenu) return;

  const isClosed = tfMenu.classList.contains('hidden') || !tfMenu.classList.contains('force-open');
  if (isClosed) {
    tfMenu.classList.remove('hidden');
    tfMenu.classList.add('force-open');
  } else {
    tfMenu.classList.add('hidden');
    tfMenu.classList.remove('force-open');
  }
}

function toggleCandleDropdown(e) {
  if (e) e.stopPropagation();
  const cndMenu = document.getElementById('tvCandleDropdownMenu');
  const tfMenu = document.getElementById('tvTfDropdownMenu');
  if (tfMenu) {
    tfMenu.classList.add('hidden');
    tfMenu.classList.remove('force-open');
  }
  const indMenu = document.getElementById('tvIndDropdownMenu');
  if (indMenu && !indMenu.classList.contains('hidden')) closeIndicatorsDropdown();
  closeChartMoreDropdown();
  if (!cndMenu) return;

  const isClosed = cndMenu.classList.contains('hidden') || !cndMenu.classList.contains('force-open');
  if (isClosed) {
    cndMenu.classList.remove('hidden');
    cndMenu.classList.add('force-open');
  } else {
    cndMenu.classList.add('hidden');
    cndMenu.classList.remove('force-open');
  }
}

// مستمع إغلاق القوائم المنسدلة عند النقر خارجها
document.addEventListener('click', (e) => {
  const tfWrap = document.getElementById('tvTfDropdownWrap');
  if (tfWrap && !tfWrap.contains(e.target)) {
    const m = document.getElementById('tvTfDropdownMenu');
    if (m) {
      m.classList.add('hidden');
      m.classList.remove('force-open');
      m.style.position = '';
      m.style.top = '';
      m.style.right = '';
      m.style.left = '';
    }
  }
  const cndWrap = document.getElementById('tvCandleDropdownWrap');
  if (cndWrap && !cndWrap.contains(e.target)) {
    const m = document.getElementById('tvCandleDropdownMenu');
    if (m) {
      m.classList.add('hidden');
      m.classList.remove('force-open');
      m.style.position = '';
      m.style.top = '';
      m.style.right = '';
      m.style.left = '';
    }
  }
  const moreWrap = document.getElementById('tvMoreDropdownWrap');
  if (moreWrap && !moreWrap.contains(e.target)) {
    closeChartMoreDropdown();
  }
});

function closeChartMoreDropdown() {
  const m = document.getElementById('tvMoreDropdownMenu');
  const btn = document.getElementById('btnChartMobileMore');
  if (m) {
    m.classList.add('hidden');
    m.classList.remove('force-open');
  }
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function toggleChartMoreDropdown(e) {
  if (e) e.stopPropagation();
  const tfMenu = document.getElementById('tvTfDropdownMenu');
  const cndMenu = document.getElementById('tvCandleDropdownMenu');
  if (tfMenu) { tfMenu.classList.add('hidden'); tfMenu.classList.remove('force-open'); }
  if (cndMenu) { cndMenu.classList.add('hidden'); cndMenu.classList.remove('force-open'); }
  const indMenu = document.getElementById('tvIndDropdownMenu');
  if (indMenu && !indMenu.classList.contains('hidden')) closeIndicatorsDropdown();

  const m = document.getElementById('tvMoreDropdownMenu');
  const btn = document.getElementById('btnChartMobileMore');
  if (!m) return;
  const shouldOpen = m.classList.contains('hidden') || !m.classList.contains('force-open');
  if (shouldOpen) {
    if (typeof CustomChartEngine !== 'undefined' && typeof CustomChartEngine.syncModalIndicatorCheckboxes === 'function') {
      CustomChartEngine.syncModalIndicatorCheckboxes();
    }
    m.classList.remove('hidden');
    m.classList.add('force-open');
    if (btn) btn.setAttribute('aria-expanded', 'true');
  } else {
    closeChartMoreDropdown();
  }
}

// ============================================================================
// القائمة المنسدلة الاحترافية للمؤشرات الفنية (Indicators Dropdown Menu)
// ============================================================================
let currentIndDropTab = 'all'; // 'all', 'std', 'vip'
let currentIndDropSearch = '';

function positionIndicatorsDropdownMenu() {
  const menu = document.getElementById('tvIndDropdownMenu');
  const btn = document.getElementById('btnChartIndicatorsModal');
  if (!menu || !btn || menu.classList.contains('hidden')) return;
  if (window.innerWidth <= 768) {
    menu.style.position = '';
    menu.style.left = '';
    menu.style.right = '';
    menu.style.top = '';
    menu.style.marginTop = '';
    menu.style.width = '';
    menu.style.maxWidth = '';
    menu.style.maxHeight = '';
    menu.style.zIndex = '';
    return;
  }
  if (typeof document !== 'undefined' && document.body && menu.parentElement !== document.body) {
    document.body.appendChild(menu);
  }
  const rect = btn.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth || 1200;
  const vh = window.innerHeight || document.documentElement.clientHeight || 800;
  const menuW = Math.min(340, Math.max(260, vw - 16));
  const leftPos = Math.max(8, Math.min(vw - menuW - 8, rect.right - menuW));
  const topPos = Math.max(8, Math.min(vh - 220, rect.bottom + 6));
  menu.style.position = 'fixed';
  menu.style.marginTop = '0';
  menu.style.width = `${menuW}px`;
  menu.style.maxWidth = `${vw - 16}px`;
  menu.style.left = `${Math.round(leftPos)}px`;
  menu.style.right = 'auto';
  menu.style.top = `${Math.round(topPos)}px`;
  menu.style.maxHeight = `${Math.max(220, Math.floor(vh - topPos - 12))}px`;
  menu.style.zIndex = '20250';
}

function toggleIndicatorsDropdown(event) {
  if (event) event.stopPropagation();
  const tfMenu = document.getElementById('tvTfDropdownMenu');
  const cndMenu = document.getElementById('tvCandleDropdownMenu');
  if (tfMenu) tfMenu.classList.add('hidden');
  if (cndMenu) cndMenu.classList.add('hidden');
  closeChartMoreDropdown();

  // على شاشات الموبايل: فتح النافذة السفلية المخصصة للموبايل مباشرة لتجربة استخدام فائقة السلاسة
  if (window.innerWidth <= 768) {
    openIndicatorsModal();
    return;
  }

  const menu = document.getElementById('tvIndDropdownMenu');
  if (!menu) return;
  if (!menu.classList.contains('hidden')) {
    closeIndicatorsDropdown();
    return;
  }
  if (currentChartEngine !== 'custom') {
    switchChartEngine('custom');
  }
  renderIndicatorsDropdownList();
  menu.classList.remove('hidden');
  positionIndicatorsDropdownMenu();
  const searchInp = document.getElementById('indDropSearchInput');
  if (searchInp) {
    searchInp.value = '';
    currentIndDropSearch = '';
    setTimeout(() => searchInp.focus(), 60);
  }
}

window.addEventListener('resize', () => {
  positionIndicatorsDropdownMenu();
});
window.addEventListener('scroll', () => {
  positionIndicatorsDropdownMenu();
}, { passive: true });

function closeIndicatorsDropdown(event) {
  if (event) event.stopPropagation();
  const menu = document.getElementById('tvIndDropdownMenu');
  if (menu) menu.classList.add('hidden');
}

function switchIndDropTab(tabId) {
  currentIndDropTab = tabId;
  ['all', 'std', 'vip'].forEach(t => {
    const btn = document.getElementById(`tabDrop${t.charAt(0).toUpperCase() + t.slice(1)}`);
    if (btn) {
      if (t === tabId) btn.classList.add('active');
      else btn.classList.remove('active');
    }
  });
  renderIndicatorsDropdownList();
}

function filterIndDropdown(val) {
  currentIndDropSearch = String(val || '').trim().toLowerCase();
  renderIndicatorsDropdownList();
}

function renderIndicatorsDropdownList() {
  const container = document.getElementById('indDropList');
  if (!container || typeof CustomChartEngine === 'undefined') return;

  const catalog = CustomChartEngine.getAllIndicatorsCatalog();
  const activeMap = CustomChartEngine.activeIndicators || {};

  const filtered = catalog.filter(item => {
    if (currentIndDropTab === 'std' && item.isVip) return false;
    if (currentIndDropTab === 'vip' && !item.isVip) return false;

    if (currentIndDropSearch) {
      const matchKey = (item.key || '').toLowerCase().includes(currentIndDropSearch);
      const matchLabel = (item.label || '').toLowerCase().includes(currentIndDropSearch);
      const matchFull = (item.fullLabel || '').toLowerCase().includes(currentIndDropSearch);
      if (!matchKey && !matchLabel && !matchFull) return false;
    }
    return true;
  });

  if (!filtered.length) {
    container.innerHTML = '<div class="ind-drop-empty">لا توجد مؤشرات مطابقة للبحث</div>';
    return;
  }

  container.innerHTML = filtered.map(item => {
    const isChecked = Boolean(activeMap[item.key]);
    const vipBadge = item.isVip ? '<span class="vip-mini-tag">VIP</span>' : '';
    const hasSettings = item.key !== 'volume';
    const safeKeyAttr = escapeJsAttr(item.key);
    const safeColor = escapeHtml(item.color || '#38bdf8');
    const safeLabel = escapeHtml(item.fullLabel || item.label);
    return `
      <div class="ind-drop-row ${isChecked ? 'is-active' : ''}" onclick="toggleIndicatorFromDropdown('${safeKeyAttr}', event)">
        <div class="ind-drop-row-right">
          <input type="checkbox" class="ind-drop-check" ${isChecked ? 'checked' : ''} onclick="event.stopPropagation(); toggleIndicatorFromDropdown('${safeKeyAttr}', event);">
          <span class="ind-drop-dot" style="background-color: ${safeColor};"></span>
          <span class="ind-drop-name">${vipBadge} ${safeLabel}</span>
        </div>
        <div class="ind-drop-row-left">
          ${hasSettings ? `<button type="button" class="ind-drop-gear-btn" onclick="event.stopPropagation(); closeIndicatorsDropdown(); CustomChartEngine.openIndicatorSettings('${safeKeyAttr}')" title="إعدادات المؤشر">⚙️</button>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

function toggleIndicatorFromDropdown(key, event) {
  if (event) event.stopPropagation();
  if (typeof CustomChartEngine === 'undefined') return;
  const curState = Boolean(CustomChartEngine.activeIndicators[key]);
  CustomChartEngine.setIndicatorState(key, !curState);
  renderIndicatorsDropdownList();
}

window.addEventListener('click', (e) => {
  const wrap = document.getElementById('tvIndDropdownWrap');
  const menu = document.getElementById('tvIndDropdownMenu');
  if (wrap && !wrap.contains(e.target) && (!menu || !menu.contains(e.target))) {
    closeIndicatorsDropdown();
  }
});

// نافذة المؤشرات الفنية المدمجة في الشارت
function openIndicatorsModal() {
  if (currentChartEngine !== 'custom') {
    switchChartEngine('custom');
  }

  const indState = CustomChartEngine.activeIndicators || {};
  for (const [key, val] of Object.entries(indState)) {
    const el = document.getElementById('ind_m_' + key);
    if (el) el.checked = Boolean(val);
  }

  document.getElementById('indicatorsModal').classList.remove('hidden');
}

function closeIndicatorsModal() {
  document.getElementById('indicatorsModal').classList.add('hidden');
}

function switchIndicatorModalTab(tabId) {
  const tabStd = document.getElementById('tabBtnStd');
  const tabVip = document.getElementById('tabBtnVip');
  const paneStd = document.getElementById('indPaneStd');
  const paneVip = document.getElementById('indPaneVip');
  if (tabId === 'vip') {
    if (tabVip) tabVip.classList.add('active');
    if (tabStd) tabStd.classList.remove('active');
    if (paneVip) paneVip.classList.remove('hidden');
    if (paneStd) paneStd.classList.add('hidden');
  } else {
    if (tabStd) tabStd.classList.add('active');
    if (tabVip) tabVip.classList.remove('active');
    if (paneStd) paneStd.classList.remove('hidden');
    if (paneVip) paneVip.classList.add('hidden');
  }
}

// استجابة النقر على الشارت لضبط التنبيه المباشر أو حذفه
function onChartAlertClick(price) {
  const rawSymbol = currentChartSymbol.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
  openAlertModal(rawSymbol, price);
}

function addTargetAlertDirectly(sym, price, isRecurring = false) {
  const numTarget = parseFloat(price);
  if (isNaN(numTarget) || numTarget <= 0) return;
  const rawSym = sym.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();

  let curPrice = numTarget;
  if (CustomChartEngine && CustomChartEngine.candlesData && CustomChartEngine.candlesData.length) {
    curPrice = CustomChartEngine.candlesData[CustomChartEngine.candlesData.length - 1].close;
  }
  const cond = numTarget >= curPrice ? 'above' : 'below';

  activeTargetAlerts.push({
    id: Date.now(),
    symbol: rawSym,
    condition: cond,
    target: numTarget,
    triggered: false,
    recurring: isRecurring
  });
  localStorage.setItem('egx_target_alerts', JSON.stringify(activeTargetAlerts));
  playAlertChime();

  const stockAlerts = activeTargetAlerts.filter(a => a.symbol === rawSym && !a.triggered);
  CustomChartEngine.syncSymbolAlerts(stockAlerts);

  showToast(`✓ تم إنشاء تنبيه سعر لـ ${rawSym} عند ${numTarget.toFixed(2)} ج.م`);
}

function onChartAlertDelete(sym, price) {
  // حذف التنبيه الذي يقع عند هذا السعر
  const initialLen = activeTargetAlerts.length;
  activeTargetAlerts = activeTargetAlerts.filter(a => {
    if (a.symbol === sym) {
      return Math.abs(a.target - price) / price > 0.015;
    }
    return true;
  });

  if (activeTargetAlerts.length < initialLen) {
    localStorage.setItem('egx_target_alerts', JSON.stringify(activeTargetAlerts));
    playAlertChime();
    showToast(`🗑️ تم حذف التنبيه عند مستوى ${Number(price).toFixed(2)} ج.م لسهم ${sym}`);
  }
}

function showToast(msg) {
  let toast = document.getElementById('egxToastMessage');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'egxToastMessage';
    toast.className = 'egx-toast-message';
    document.body.appendChild(toast);
  }
  toast.innerText = msg;
  toast.classList.add('visible');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => {
    toast.classList.remove('visible');
  }, 3000);
}

// ========================================================
// 5. ميزة ملء الشاشة للشارت (Fullscreen)
// ========================================================
function syncFullscreenUiState(isActive) {
  const chartEl = document.getElementById('chartStudioContainer');
  const fsBtn = document.getElementById('btnChartFullscreen');
  if (chartEl) chartEl.classList.toggle('fullscreen-active', Boolean(isActive));
  if (document && document.body) document.body.classList.toggle('chart-fs-open', Boolean(isActive));
  if (fsBtn) {
    fsBtn.classList.toggle('is-active', Boolean(isActive));
    fsBtn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    fsBtn.setAttribute('title', isActive ? 'إنهاء ملء الشاشة' : 'ملء الشاشة');
    fsBtn.innerHTML = isActive
      ? '<svg class="hm-ico hm-ico-sm" aria-hidden="true" viewBox="0 0 24 24"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>'
      : '<svg class="hm-ico hm-ico-sm" aria-hidden="true" viewBox="0 0 24 24"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
  }
  if (currentChartEngine === 'custom' && typeof CustomChartEngine !== 'undefined') {
    setTimeout(() => CustomChartEngine.resize(), 60);
    setTimeout(() => CustomChartEngine.resize(), 240);
  }
}

function toggleChartFullscreen() {
  const chartEl = document.getElementById('chartStudioContainer');
  if (!chartEl) return;
  closeChartMoreDropdown();

  const isMobileVp = typeof window !== 'undefined' && window.innerWidth <= 768;
  if (isMobileVp) {
    const nextState = !chartEl.classList.contains('fullscreen-active');
    syncFullscreenUiState(nextState);
    return;
  }

  if (!document.fullscreenElement) {
    if (chartEl.requestFullscreen) {
      chartEl.requestFullscreen().then(() => {
        syncFullscreenUiState(true);
      }).catch(() => {
        syncFullscreenUiState(!chartEl.classList.contains('fullscreen-active'));
      });
    } else {
      syncFullscreenUiState(!chartEl.classList.contains('fullscreen-active'));
    }
  } else {
    if (document.exitFullscreen) {
      document.exitFullscreen();
    }
    syncFullscreenUiState(false);
  }
}

document.addEventListener('fullscreenchange', () => {
  syncFullscreenUiState(Boolean(document.fullscreenElement));
});

document.addEventListener('keydown', (e) => {
  if (e && e.key === 'Escape') {
    const chartEl = document.getElementById('chartStudioContainer');
    if (chartEl && chartEl.classList.contains('fullscreen-active') && !document.fullscreenElement) {
      syncFullscreenUiState(false);
    }
  }
});

// ========================================================
// 6. نافذة تحميل الشموع إكسيل مع تحديد الفريم والمدة بالقوائم المنسدلة
// ========================================================
function openExcelModal() {
  const rawSymbol = currentChartSymbol.replace(/^EGX:/i, '');
  const lblStock = document.getElementById('modalStockLabel');
  const tfSelect = document.getElementById('modalTfSelect');
  if (lblStock) lblStock.innerText = rawSymbol;
  if (tfSelect) tfSelect.value = currentChartInterval; // الفريم الحالي يحدد تلقائياً
  document.getElementById('excelDurationModal').classList.remove('hidden');
}

function closeExcelModal() {
  document.getElementById('excelDurationModal').classList.add('hidden');
}

function confirmExcelDownload() {
  executeExcelDownload();
}

async function executeExcelDownload() {
  const rawSymbol = currentChartSymbol.replace(/^EGX:/i, '');
  const tfSelect = document.getElementById('modalTfSelect');
  const durSelect = document.getElementById('modalDurSelect');
  const selectedTf = tfSelect ? tfSelect.value : currentChartInterval;
  const selectedDuration = durSelect ? durSelect.value : 'session';
  const url = `/api/export-candles?symbol=${encodeURIComponent(rawSymbol)}&interval=${encodeURIComponent(selectedTf)}&duration=${encodeURIComponent(selectedDuration)}`;
  closeExcelModal();
  try {
    const res = await fetch(url, { headers: getAuthHeaders() });
    if (!handleProtectedFetchStatus(res)) return;
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = `EGX_${rawSymbol}_${selectedTf}_${selectedDuration}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
  } catch (e) {}
}

// ========================================================
// 7. إدارة الرقم السري (PIN Code)
// ========================================================
function openPinModal() {
  document.getElementById('oldPinInput').value = '';
  document.getElementById('newPinInput').value = '';
  document.getElementById('pinChangeErrorText').innerText = '';
  document.getElementById('pinLockModal').classList.remove('hidden');
}

function closePinModal() {
  document.getElementById('pinLockModal').classList.add('hidden');
}

async function submitChangePin() {
  const oldPinRaw = document.getElementById('oldPinInput').value;
  const newPinRaw = document.getElementById('newPinInput').value;
  const oldPin = normalizeDigits(oldPinRaw);
  const newPin = normalizeDigits(newPinRaw);
  const errEl = document.getElementById('pinChangeErrorText');

  if (!oldPin) {
    errEl.innerText = 'يرجى إدخال الرقم السري الحالي';
    return;
  }

  if (!newPin || newPin.length < 4) {
    errEl.innerText = 'يجب ألا يقل الرقم الجديد عن 4 خانات';
    return;
  }

  try {
    const res = await fetch('/api/change-pin', {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ oldPin, newPin })
    });
    const data = await res.json();
    if (data.success) {
      if (data.token) {
        let hadPersistent = false;
        try { hadPersistent = Boolean(localStorage.getItem('egx_auth_token')); } catch (e) {}
        setAuthToken(data.token, hadPersistent);
      }
      alert('✓ تم تغيير الرقم السري بنجاح وتحديث الحماية على جهازك! احتفظ برقمك الجديد.');
      closePinModal();
    } else {
      errEl.innerText = data.error || 'تعذر تغيير الرقم السري';
    }
  } catch (e) {
    errEl.innerText = 'خطأ في الاتصال بالخادم';
  }
}

// ========================================================
// 8. قوائم المتصدرين Top 10 (مصغرة بـ 5 عناصر مع سكرول)
// ========================================================
function switchLeaderTab(type) {
  currentLeaderTab = type;
  document.querySelectorAll('.leaders-tabs .leader-tab').forEach(b => b.classList.remove('active'));
  const activeBtn = document.querySelector(`.leaders-tabs .leader-tab[data-type="${type}"]`);
  if (activeBtn) activeBtn.classList.add('active');
  renderLeadersList();
}

function formatCompactEgp(val) {
  const n = Number(val || 0);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
  return n.toFixed(0);
}

function formatCompactVol(val) {
  const n = Number(val || 0);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return Math.round(n).toLocaleString('en-US');
}

function renderLeadersList() {
  const container = document.getElementById('leadersList');
  renderQuickMarketSwitcher();
  if (!container) return;

  let items = [];
  let isVolume = false;
  let isValue = false;

  if (currentLeaderTab === 'gainers') {
    items = top10Data.gainers || [];
  } else if (currentLeaderTab === 'losers') {
    items = top10Data.losers || [];
  } else if (currentLeaderTab === 'volume') {
    items = top10Data.byVolume || [];
    isVolume = true;
  } else if (currentLeaderTab === 'value') {
    items = top10Data.byValue || [];
    isValue = true;
  }

  // استخلاص احتياطي من كامل السوق فقط (بعيداً تماماً عن قائمة المفضلة)
  if (!items.length && allStocks.length > 20) {
    const activePool = allStocks.filter(s => (Number(s.price) || 0) > 0 && ((Number(s.volume) || 0) > 0 || (Number(s.valueTraded) || 0) > 0));
    const pool = activePool.length >= 10 ? activePool : allStocks.filter(s => (Number(s.price) || 0) > 0);
    if (currentLeaderTab === 'gainers') {
      items = [...pool].filter(s => (Number(s.change) || 0) > 0).sort((a, b) => b.change - a.change).slice(0, 10);
    } else if (currentLeaderTab === 'losers') {
      items = [...pool].filter(s => (Number(s.change) || 0) < 0).sort((a, b) => a.change - b.change).slice(0, 10);
    } else if (currentLeaderTab === 'volume') {
      items = [...pool].sort((a, b) => (b.volume || 0) - (a.volume || 0)).slice(0, 10);
    } else if (currentLeaderTab === 'value') {
      items = [...pool].sort((a, b) => (b.valueTraded || 0) - (a.valueTraded || 0)).slice(0, 10);
    }
  }

  if (!items.length) {
    container.innerHTML = '<div style="color:var(--text-muted); text-align:center; padding:18px; font-size:12px;">لا توجد بيانات متصدرين حالياً</div>';
    return;
  }

  const activeClean = cleanSymbol(currentChartSymbol);

  container.innerHTML = items.map((s, idx) => {
    const chg = Number(s.change || 0);
    const dirClass = chg > 0 ? 'up' : (chg < 0 ? 'down' : 'neutral');
    const sign = chg > 0 ? '+' : '';
    let primaryMetric = `${sign}${chg.toFixed(2)}%`;
    let subMetric = `${Number(s.price || 0).toFixed(2)} ج.م`;

    if (isVolume) {
      primaryMetric = `${formatCompactVol(s.volume)} سهم`;
      subMetric = `${Number(s.price || 0).toFixed(2)} (${sign}${chg.toFixed(1)}%)`;
    } else if (isValue) {
      primaryMetric = `${formatCompactEgp(s.valueTraded)} ج.م`;
      subMetric = `${Number(s.price || 0).toFixed(2)} (${sign}${chg.toFixed(1)}%)`;
    }

    const displayTicker = cleanSymbol(s.cleanSymbol || s.symbol);
    const isSelected = displayTicker === activeClean;
    const stMeta = findStockMetaClient(displayTicker);
    const displayName = (stMeta && (stMeta.nameAr || stMeta.name)) || s.nameAr || s.name || displayTicker;

    const safeSymAttr = escapeJsAttr(displayTicker);
    const safeTicker = escapeHtml(displayTicker);
    const safeDisplayName = escapeHtml(displayName);
    return `
      <div class="leader-item deck-row-item ${dirClass} ${isSelected ? 'is-active-stock' : ''}" data-stock-symbol="${safeSymAttr}" ${isSelected ? 'aria-current="true"' : ''} onclick="selectStockForChart('${safeSymAttr}')">
        <div class="deck-row-col col-sym">
          <div class="deck-sym-wrap">
            <span class="deck-rank-badge" dir="ltr">#${idx + 1}</span>
            <span class="deck-sym-ticker" dir="ltr">${safeTicker}</span>
          </div>
          <span class="deck-sym-subname" title="${safeDisplayName}">${safeDisplayName}</span>
        </div>
        <div class="deck-row-col col-stats">
          <span class="deck-val-price" dir="ltr">${escapeHtml(subMetric)}</span>
          <span class="deck-pill-badge ${dirClass}" dir="ltr">${escapeHtml(primaryMetric)}</span>
        </div>
      </div>
    `;
  }).join('');
  syncActiveStockHighlight(activeClean);
}

// ========================================================
// 9. الخريطة الحرارية التفاعلية لقطاعات البورصة (EGX Heatmap Pro)
// الحجم يتناسب مع وزن السيولة أو القيمة السوقية، واللون يتدرج حسب نسبة التغير المرجحة
// ========================================================
function getHeatmapColor(chg) {
  const pct = Math.max(-5, Math.min(5, Number(chg) || 0));
  if (pct > 0.05) {
    const intensity = Math.min(0.88, Math.max(0.22, pct / 3.8));
    const borderAlpha = Math.min(0.95, intensity + 0.25);
    return {
      bg: `linear-gradient(145deg, rgba(16, 185, 129, ${(intensity * 0.58).toFixed(2)}), rgba(6, 78, 59, ${(intensity * 0.42).toFixed(2)}))`,
      border: `rgba(52, 211, 153, ${borderAlpha.toFixed(2)})`,
      color: '#6ee7b7',
      glow: `0 6px 20px rgba(16, 185, 129, ${(intensity * 0.24).toFixed(2)})`
    };
  } else if (pct < -0.05) {
    const intensity = Math.min(0.88, Math.max(0.22, Math.abs(pct) / 3.8));
    const borderAlpha = Math.min(0.95, intensity + 0.25);
    return {
      bg: `linear-gradient(145deg, rgba(239, 68, 68, ${(intensity * 0.58).toFixed(2)}), rgba(127, 29, 29, ${(intensity * 0.42).toFixed(2)}))`,
      border: `rgba(248, 113, 113, ${borderAlpha.toFixed(2)})`,
      color: '#fca5a5',
      glow: `0 6px 20px rgba(239, 68, 68, ${(intensity * 0.24).toFixed(2)})`
    };
  } else {
    return {
      bg: `linear-gradient(145deg, rgba(51, 65, 85, 0.42), rgba(15, 23, 42, 0.72))`,
      border: `rgba(148, 163, 184, 0.35)`,
      color: '#e2e8f0',
      glow: 'none'
    };
  }
}

function switchHeatmapWeightMode(mode) {
  currentHeatmapWeightMode = (mode === 'cap') ? 'cap' : 'value';
  try { localStorage.setItem('egx_heatmap_weight', currentHeatmapWeightMode); } catch (e) {}
  document.querySelectorAll('.hm-mode-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-hm-mode') === currentHeatmapWeightMode);
  });
  renderSectorsHeatmap();
}

function isTouchHeatmapInteraction(event) {
  if (event) {
    if (event.pointerType === 'touch') return true;
    if (event.sourceCapabilities && event.sourceCapabilities.firesTouchEvents) return true;
    if (window._lastHeatmapTouchAt && (Date.now() - window._lastHeatmapTouchAt) < 900) return true;
  }
  if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches) {
    return true;
  }
  return false;
}

function showSectorHeatmapTooltip(event, secIndex) {
  const tip = document.getElementById('sectorHeatmapTooltip');
  if (!tip) return;
  if (isTouchHeatmapInteraction(event)) {
    hideSectorHeatmapTooltip();
    return;
  }
  const sec = (window._renderedHeatmapSectors || [])[secIndex];
  if (!sec) return;
  const chg = sec.weightedChange != null ? sec.weightedChange : (sec.avgChange || 0);
  const sign = chg > 0 ? '+' : '';
  const dirClr = chg > 0 ? 'var(--green)' : (chg < 0 ? 'var(--red)' : 'var(--ink-primary, #e6edf7)');
  const topSym = sec.topMover ? cleanSymbol(sec.topMover.symbol) : '';
  const topChg = sec.topMover ? Number(sec.topMover.change || 0) : 0;
  const topSign = topChg > 0 ? '+' : '';

  tip.innerHTML = `
    <div class="hmt-title">${escapeHtml(sec.name)}</div>
    <div class="hmt-row"><span>الأداء المرجح / المتوسط:</span> <b dir="ltr" style="color:${dirClr};">${sign}${Number(chg).toFixed(2)}% <small style="color:var(--text-muted);">(${Number(sec.avgChange || 0).toFixed(2)}%)</small></b></div>
    <div class="hmt-row"><span>السيولة المتداولة:</span> <b><span dir="ltr">${formatCompactEgp(sec.totalValue)}</span> ج.م <span dir="ltr">(${Number(sec.liquiditySharePct || 0).toFixed(1)}%)</span></b></div>
    <div class="hmt-row"><span>القيمة السوقية:</span> <b><span dir="ltr">${formatCompactEgp(sec.totalMarketCap)}</span> ج.م <span dir="ltr">(${Number(sec.capSharePct || 0).toFixed(1)}%)</span></b></div>
    <div class="hmt-row"><span>توازن الشركات (${sec.count}):</span> <b dir="ltr"><span style="color:var(--green);">▲${sec.advancers || 0}</span> · <span style="color:var(--red);">▼${sec.decliners || 0}</span></b></div>
    ${topSym ? `<div class="hmt-row"><span>أبرز سهم بالقطاع:</span> <b dir="ltr" style="color:var(--accent);">${escapeHtml(topSym)} (${topSign}${topChg.toFixed(2)}%)</b></div>` : ''}
  `;
  tip.classList.remove('hidden');

  const pad = 12;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const rect = tip.getBoundingClientRect();
  let left = (event && event.clientX ? event.clientX + 14 : vw / 2 - rect.width / 2);
  let top = (event && event.clientY ? event.clientY + 14 : vh / 2 - rect.height / 2);
  if (left + rect.width > vw - pad) left = Math.max(pad, (event ? event.clientX - rect.width - 14 : vw - rect.width - pad));
  if (top + rect.height > vh - pad) top = Math.max(pad, vh - rect.height - pad);
  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}

function hideSectorHeatmapTooltip() {
  const tip = document.getElementById('sectorHeatmapTooltip');
  if (tip) tip.classList.add('hidden');
}

if (typeof window !== 'undefined' && !window._sectorTooltipGuardAttached) {
  window._sectorTooltipGuardAttached = true;
  window.addEventListener('touchstart', (e) => {
    window._lastHeatmapTouchAt = Date.now();
    hideSectorHeatmapTooltip();
  }, { passive: true });
  window.addEventListener('scroll', () => {
    hideSectorHeatmapTooltip();
  }, { passive: true });
  window.addEventListener('keydown', (e) => {
    if (e && e.key === 'Escape') hideSectorHeatmapTooltip();
  });
}

function renderSectorsHeatmap() {
  const grid = document.getElementById('sectorsHeatmapGrid');
  if (!grid || !allSectors || !allSectors.length) return;

  document.querySelectorAll('.hm-mode-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-hm-mode') === currentHeatmapWeightMode);
  });

  const metricKey = currentHeatmapWeightMode === 'cap' ? 'totalMarketCap' : 'totalValue';
  const sortedSectors = [...allSectors].sort((a, b) => ((Number(b[metricKey]) || 0) - (Number(a[metricKey]) || 0)) || (b.count - a.count));
  const totalWeight = sortedSectors.reduce((s, sec) => s + (Number(sec[metricKey]) || 0), 0);
  window._renderedHeatmapSectors = sortedSectors;

  grid.innerHTML = sortedSectors.map((sec, idx) => {
    const chg = sec.weightedChange != null ? Number(sec.weightedChange) : Number(sec.avgChange || 0);
    const sign = chg > 0 ? '+' : '';
    const isActive = currentSectorFilter === sec.name;
    const style = getHeatmapColor(chg);
    const safeSecAttr = escapeJsAttr(sec.name);
    const safeSecHtml = escapeHtml(sec.name);

    const secWeight = Number(sec[metricKey]) || 0;
    const sharePct = totalWeight > 0 ? (secWeight / totalWeight) * 100 : (100 / sortedSectors.length);
    let tierClass = 'hm-tier-sm';
    if (idx === 0 || sharePct >= 18) tierClass = 'hm-tier-xl';
    else if (idx <= 2 || sharePct >= 10) tierClass = 'hm-tier-lg';
    else if (idx <= 6 || sharePct >= 4.5) tierClass = 'hm-tier-md';

    const metricStr = formatCompactEgp(secWeight);
    const barW = Math.min(100, Math.max(6, Math.round(sharePct * 2.2)));
    const adv = sec.advancers != null ? sec.advancers : 0;
    const dec = sec.decliners != null ? sec.decliners : 0;
    const topSym = sec.topMover ? cleanSymbol(sec.topMover.symbol) : '';

    return `
      <button type="button" class="heat-tile ${tierClass} ${isActive ? 'active' : ''}"
        style="background: ${style.bg}; border-color: ${style.border}; box-shadow: ${style.glow};"
        onclick="selectSector('${safeSecAttr}')"
        onmouseenter="showSectorHeatmapTooltip(event, ${idx})"
        onmousemove="showSectorHeatmapTooltip(event, ${idx})"
        onmouseleave="hideSectorHeatmapTooltip()"
        aria-label="${safeSecHtml}، ${sec.count} شركة، التغير المرجح ${sign}${chg.toFixed(2)}%، ${currentHeatmapWeightMode === 'cap' ? 'القيمة السوقية' : 'السيولة'} ${metricStr} جنيه">
        <div class="heat-top-row">
          <div class="heat-name">${safeSecHtml}</div>
          <span class="heat-chg" dir="ltr" style="color: ${style.color};">${sign}${chg.toFixed(2)}%</span>
        </div>
        <div class="heat-mid-row">
          <span class="heat-metric">${metricStr === '—' ? `${sec.count} سهم` : `<span dir="ltr">${metricStr}</span> ج.م`}</span>
          <span class="heat-share-pct" dir="ltr">${sharePct.toFixed(1)}%</span>
        </div>
        <div class="heat-share-track"><span class="heat-share-fill" style="width:${barW}%; background:${style.color};"></span></div>
        <div class="heat-stats">
          <span class="heat-count">${sec.count} شركة (<span dir="ltr" style="color:#6ee7b7;">▲${adv}</span> <span dir="ltr" style="color:#fca5a5;">▼${dec}</span>)</span>
          ${topSym ? `<span class="heat-top-mover" dir="ltr">${escapeHtml(topSym)}</span>` : ''}
        </div>
      </button>
    `;
  }).join('');
}

function selectSector(secName) {
  hideSectorHeatmapTooltip();
  // سلوك الأكورديون الذكي: إذا كان القطاع مفتوحاً بالفعل، يتم طيه وإغلاقه
  if (currentSectorFilter === secName) {
    clearSectorFilter();
    return;
  }

  currentSectorFilter = secName;
  const select = document.getElementById('filterSectorSelect');
  if (select) select.value = secName;

  const lbl = document.getElementById('activeSectorLabel');
  if (lbl) lbl.innerText = 'تم تصفية: ' + secName;

  const drawer = document.getElementById('sectorDrawer');
  const title = document.getElementById('drawerTitle');
  const chips = document.getElementById('drawerChips');

  const sectorStocks = allStocks.filter(s => s.sector === secName);
  if (title) title.innerText = `أسهم قطاع ${secName} المدققة (${sectorStocks.length} شركة)`;

  if (chips) {
    chips.innerHTML = sectorStocks.map(s => {
      const isUp = s.change >= 0;
      const cleanChipSym = cleanSymbol(s.symbol);
      const isSel = cleanChipSym === normalizeHighlightSym(currentChartSymbol);
      return `
        <div class="sector-stock-chip ${isSel ? 'is-active-stock' : ''}" data-stock-symbol="${escapeJsAttr(cleanChipSym)}" ${isSel ? 'aria-current="true"' : ''} onclick="selectStockForChart('${escapeJsAttr(s.symbol)}')">
          <strong>${escapeHtml(s.symbol)}</strong> - ${escapeHtml(s.name)}
          <span class="${isUp ? 'up' : 'down'}">(${isUp ? '+' : ''}${Number(s.change || 0).toFixed(2)}%)</span>
        </div>
      `;
    }).join('');
  }

  if (drawer) drawer.style.display = 'block';
  renderSectorsHeatmap();
  applyTableFilters();
  if (drawer) drawer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function clearSectorFilter() {
  hideSectorHeatmapTooltip();
  currentSectorFilter = '';
  const select = document.getElementById('filterSectorSelect');
  if (select) select.value = '';

  const lbl = document.getElementById('activeSectorLabel');
  if (lbl) lbl.innerText = 'اضغط على أي قطاع لاستعراض أسهمه المدققة مباشرة';

  const drawer = document.getElementById('sectorDrawer');
  if (drawer) drawer.style.display = 'none';

  renderSectorsHeatmap();
  applyTableFilters();
}

function onSectorDropdownChange() {
  const val = document.getElementById('filterSectorSelect').value;
  if (val) selectSector(val);
  else clearSectorFilter();
}

function populateSectorDropdown() {
  const select = document.getElementById('filterSectorSelect');
  if (!select) return;
  const current = select.value;
  select.innerHTML = '<option value="">جميع القطاعات (' + allSectors.length + ')</option>' +
    allSectors.map(s => `<option value="${escapeHtml(s.name)}">${escapeHtml(s.name)} (${s.count})</option>`).join('');
  select.value = current;
}

// ========================================================
// 10. ماسح السوق والجدول الشامل Screener
// ========================================================
// قائمة أسهم مؤشر الشريعة EGX 33
const EGX33_SYMBOLS = new Set([
  'ADIB', 'SAUD', 'FAIT', 'FAITA', 'EFIH', 'TMGH', 'OCDI', 'PHDC', 'MASR', 'ORAS',
  'ORHD', 'CIRA', 'JUFO', 'EFID', 'OLFI', 'IFAP', 'MPCO', 'SKPC', 'AMOC', 'ICFC',
  'EGAS', 'ISPH', 'RMDA', 'CLHO', 'ETEL', 'ORWE', 'EGAL', 'ATQA', 'MCQE', 'ARCC',
  'LCSW', 'ETRS', 'MTIE', 'RACC', 'ACGC'
]);

function toggleDropdownMenu(menuId) {
  const menu = document.getElementById(menuId);
  if (!menu) return;
  const isShown = menu.classList.contains('show');
  document.querySelectorAll('.qtag-dropdown-menu').forEach(m => m.classList.remove('show'));
  if (!isShown) {
    menu.classList.add('show');
  }
}

// إغلاق القوائم المنسدلة عند النقر في أي مكان خارجها
window.addEventListener('click', (e) => {
  if (!e.target.closest('.qtag-dropdown-wrapper')) {
    document.querySelectorAll('.qtag-dropdown-menu').forEach(m => m.classList.remove('show'));
  }
});

function isStockInActiveWatchlist(sym) {
  const clean = cleanSymbol(sym);
  if (!clean) return false;
  const active = getActiveWatchlist();
  return Array.isArray(active.symbols) && active.symbols.some(w => cleanSymbol(w) === clean);
}

function updateScreenerSortHeaders() {
  document.querySelectorAll('th span[id^="sort_"]').forEach(el => { el.innerText = ''; });
  if (currentSort && currentSort.col) {
    const icon = document.getElementById('sort_' + currentSort.col);
    if (icon) icon.innerText = currentSort.asc ? ' ▲' : ' ▼';
  }
}

function resetAllScreenerFilters() {
  const ids = ['filterQuery', 'filterSectorSelect', 'filterSettlementSelect', 'filterMinPrice', 'filterMaxPrice', 'filterMinChange', 'filterMaxChange', 'filterRSI', 'filterRating'];
  ids.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  currentSectorFilter = '';
  const allBtn = document.getElementById('btnQuickAll');
  selectMainQuickFilter('all', allBtn);
}

function selectMainQuickFilter(tag, btn) {
  // إغلاق كل القوائم المنسدلة
  document.querySelectorAll('.qtag-dropdown-menu').forEach(m => m.classList.remove('show'));
  
  // إعادة ضبط نصوص أزرار القوائم المنسدلة للوضع الافتراضي
  const indicesLbl = document.getElementById('indicesDropdownLabel');
  if (indicesLbl) indicesLbl.innerText = '📊 المؤشرات';
  const filtersLbl = document.getElementById('filtersDropdownLabel');
  if (filtersLbl) filtersLbl.innerText = '⚡ فلتر';
  
  document.querySelectorAll('.quick-tags-row .qtag-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  
  currentQuickTag = tag;
  try { localStorage.setItem('egx_screener_tag', tag); } catch(e) {}
  applyTableFilters();
}

function selectDropdownTag(tag, label, menuId) {
  const menu = document.getElementById(menuId);
  if (menu) menu.classList.remove('show');

  document.querySelectorAll('.quick-tags-row .qtag-btn').forEach(b => b.classList.remove('active'));

  if (menuId === 'indicesDropdownMenu') {
    const lbl = document.getElementById('indicesDropdownLabel');
    if (lbl) lbl.innerText = label;
    const trigger = document.getElementById('btnIndicesDropdown');
    if (trigger) trigger.classList.add('active');
    const filterLbl = document.getElementById('filtersDropdownLabel');
    if (filterLbl) filterLbl.innerText = '⚡ فلتر';
  } else if (menuId === 'filtersDropdownMenu') {
    const lbl = document.getElementById('filtersDropdownLabel');
    if (lbl) lbl.innerText = label;
    const trigger = document.getElementById('btnFiltersDropdown');
    if (trigger) trigger.classList.add('active');
    const indicesLbl = document.getElementById('indicesDropdownLabel');
    if (indicesLbl) indicesLbl.innerText = '📊 المؤشرات';
  }

  // مواءمة الترتيب تلقائياً مع الفلاتر القيادية حتى لا يُلغي الترتيب الافتراضي نتيجة الفلتر
  if (tag === 'val_leaders') {
    currentSort = { col: 'valueTraded', asc: false };
    updateScreenerSortHeaders();
  } else if (tag === 'vol_leaders') {
    currentSort = { col: 'volume', asc: false };
    updateScreenerSortHeaders();
  } else if (tag === 'gainers') {
    currentSort = { col: 'change', asc: false };
    updateScreenerSortHeaders();
  } else if (tag === 'losers') {
    currentSort = { col: 'change', asc: true };
    updateScreenerSortHeaders();
  }

  currentQuickTag = tag;
  try { localStorage.setItem('egx_screener_tag', tag); } catch(e) {}
  applyTableFilters();
}

function applyTableFilters() {
  const qEl = document.getElementById('filterQuery');
  const secEl = document.getElementById('filterSectorSelect');
  const setEl = document.getElementById('filterSettlementSelect');
  const minPEl = document.getElementById('filterMinPrice');
  const maxPEl = document.getElementById('filterMaxPrice');
  const minCEl = document.getElementById('filterMinChange');
  const maxCEl = document.getElementById('filterMaxChange');
  const rsiEl = document.getElementById('filterRSI');
  const ratEl = document.getElementById('filterRating');

  const q = ((qEl && qEl.value) || '').trim().toLowerCase();
  const sector = (secEl && secEl.value) || currentSectorFilter;
  const settlementFilter = setEl ? setEl.value : '';
  const minPrice = minPEl ? parseFloat(minPEl.value) : NaN;
  const maxPrice = maxPEl ? parseFloat(maxPEl.value) : NaN;
  const minChange = minCEl ? parseFloat(minCEl.value) : NaN;
  const maxChange = maxCEl ? parseFloat(maxCEl.value) : NaN;
  const rsiFilter = rsiEl ? rsiEl.value : '';
  const ratingFilter = ratEl ? ratEl.value : '';

  let filtered = [...allStocks];

  if (q) {
    filtered = filtered.filter(s => {
      const sym = cleanSymbol(s.cleanSymbol || s.symbol).toLowerCase();
      const nameAr = (s.nameAr || s.name || '').toLowerCase();
      const nameEn = (s.nameEn || '').toLowerCase();
      const sec = (s.sector || '').toLowerCase();
      return sym.includes(q) || nameAr.includes(q) || nameEn.includes(q) || sec.includes(q);
    });
  }

  if (sector) {
    filtered = filtered.filter(s => s.sector === sector);
  }

  if (settlementFilter) {
    filtered = filtered.filter(s => (s.settlement || s.category) === settlementFilter);
  }

  if (!isNaN(minPrice)) filtered = filtered.filter(s => Number(s.price) >= minPrice);
  if (!isNaN(maxPrice)) filtered = filtered.filter(s => Number(s.price) <= maxPrice);
  if (!isNaN(minChange)) filtered = filtered.filter(s => Number(s.change) >= minChange);
  if (!isNaN(maxChange)) filtered = filtered.filter(s => Number(s.change) <= maxChange);

  if (rsiFilter === 'oversold') filtered = filtered.filter(s => s.rsi != null && Number(s.rsi) < 30);
  else if (rsiFilter === 'overbought') filtered = filtered.filter(s => s.rsi != null && Number(s.rsi) > 70);
  else if (rsiFilter === 'normal') filtered = filtered.filter(s => s.rsi != null && Number(s.rsi) >= 30 && Number(s.rsi) <= 70);

  if (ratingFilter) {
    filtered = filtered.filter(s => s.rating && s.rating.class === ratingFilter);
  }

  // فلاتر التبويبات السريعة والقوائم المنسدلة
  if (currentQuickTag === 't0') {
    filtered = filtered.filter(s => s.settlement === 'T0' || s.t0Eligible);
  } else if (currentQuickTag === 't1') {
    filtered = filtered.filter(s => s.settlement === 'T1');
  } else if (currentQuickTag === 't2') {
    filtered = filtered.filter(s => s.settlement === 'T2');
  } else if (currentQuickTag === 'egx30') {
    filtered = filtered.filter(s => s.isEgx30);
  } else if (currentQuickTag === 'egx70') {
    filtered = filtered.filter(s => s.isEgx70);
  } else if (currentQuickTag === 'egx33') {
    filtered = filtered.filter(s => s.isEgx33 || EGX33_SYMBOLS.has(cleanSymbol(s.symbol)));
  } else if (currentQuickTag === 'egx100' || currentQuickTag === 'all_indices') {
    filtered = filtered.filter(s => s.isEgx100 || s.isEgx30 || s.isEgx70);
  } else if (currentQuickTag === 'outside') {
    filtered = filtered.filter(s => !s.isEgx100 && !s.isEgx30 && !s.isEgx70);
  } else if (currentQuickTag === 'circuit') {
    filtered = filtered.filter(s => s.nearLimit);
  } else if (currentQuickTag === 'spike') {
    filtered = filtered.filter(s => s.volumeSpike);
  } else if (currentQuickTag === 'insider') {
    filtered = filtered.filter(s => s.hasInsider);
  } else if (currentQuickTag === 'val_leaders') {
    filtered = [...filtered].filter(s => (Number(s.valueTraded) || 0) > 0).sort((a, b) => (b.valueTraded || 0) - (a.valueTraded || 0));
  } else if (currentQuickTag === 'vol_leaders') {
    filtered = [...filtered].filter(s => (Number(s.volume) || 0) > 0).sort((a, b) => (b.volume || 0) - (a.volume || 0));
  } else if (currentQuickTag === 'gainers') {
    filtered = filtered.filter(s => Number(s.change) > 0).sort((a, b) => b.change - a.change);
  } else if (currentQuickTag === 'losers') {
    filtered = filtered.filter(s => Number(s.change) < 0).sort((a, b) => a.change - b.change);
  } else if (currentQuickTag === 'oversold') {
    filtered = filtered.filter(s => s.rsi != null && Number(s.rsi) < 30);
  } else if (currentQuickTag === 'overbought') {
    filtered = filtered.filter(s => s.rsi != null && Number(s.rsi) > 70);
  } else if (currentQuickTag === 'watchlist') {
    filtered = filtered.filter(s => isStockInActiveWatchlist(s.cleanSymbol || s.symbol));
  }

  const ratingRankMap = { 'strong-buy': 2, 'buy': 1, 'neutral': 0, 'sell': -1, 'strong-sell': -2 };
  const settlementOrder = { 'T0': 0, 'T1': 1, 'T2': 2 };

  if (currentSort.col) {
    filtered.sort((a, b) => {
      let vA, vB;
      if (currentSort.col === 'fav') {
        vA = isStockInActiveWatchlist(a.cleanSymbol || a.symbol) ? 1 : 0;
        vB = isStockInActiveWatchlist(b.cleanSymbol || b.symbol) ? 1 : 0;
      } else if (currentSort.col === 'rating') {
        vA = (a.ratingScore != null && Number.isFinite(Number(a.ratingScore)))
          ? Number(a.ratingScore)
          : (a.rating && ratingRankMap[a.rating.class] != null && a.rating.text !== 'غير محدد' ? ratingRankMap[a.rating.class] : null);
        vB = (b.ratingScore != null && Number.isFinite(Number(b.ratingScore)))
          ? Number(b.ratingScore)
          : (b.rating && ratingRankMap[b.rating.class] != null && b.rating.text !== 'غير محدد' ? ratingRankMap[b.rating.class] : null);
      } else if (currentSort.col === 'settlement') {
        vA = settlementOrder[a.settlement || a.category] ?? 9;
        vB = settlementOrder[b.settlement || b.category] ?? 9;
      } else if (currentSort.col === 'name') {
        vA = a.nameAr || a.name || '';
        vB = b.nameAr || b.name || '';
      } else if (currentSort.col === 'symbol') {
        vA = cleanSymbol(a.cleanSymbol || a.symbol);
        vB = cleanSymbol(b.cleanSymbol || b.symbol);
      } else {
        vA = a[currentSort.col];
        vB = b[currentSort.col];
      }

      const aNull = (vA == null || vA === '' || (typeof vA === 'number' && !Number.isFinite(vA)));
      const bNull = (vB == null || vB === '' || (typeof vB === 'number' && !Number.isFinite(vB)));
      if (aNull && bNull) return 0;
      if (aNull) return 1;
      if (bNull) return -1;

      if (typeof vA === 'string' && typeof vB === 'string') {
        return currentSort.asc ? vA.localeCompare(vB, 'ar') : vB.localeCompare(vA, 'ar');
      }
      return currentSort.asc ? (Number(vA) - Number(vB)) : (Number(vB) - Number(vA));
    });
  }

  const countBadge = document.getElementById('screenerResultCount');
  if (countBadge) {
    countBadge.innerText = `عرض ${filtered.length} من أصل ${allStocks.length} شركة`;
  }

  renderTableBody(filtered);
}

function sortTable(col) {
  if (currentSort.col === col) currentSort.asc = !currentSort.asc;
  else { currentSort.col = col; currentSort.asc = (col === 'symbol' || col === 'name' || col === 'sector' || col === 'settlement'); }
  try { localStorage.setItem('egx_screener_sort', JSON.stringify(currentSort)); } catch (e) {}

  updateScreenerSortHeaders();
  applyTableFilters();
}

const SCREENER_INITIAL_BATCH = 50;
let remainingScreenerStocks = [];

function buildScreenerRowHtml(s) {
  const symClean = cleanSymbol(s.cleanSymbol || s.symbol);
  const hasPrice = s.price != null && Number.isFinite(Number(s.price)) && Number(s.price) > 0;
  const price = hasPrice ? Number(s.price) : 0;
  const hasChg = s.change != null && Number.isFinite(Number(s.change));
  const chg = hasChg ? Number(s.change) : 0;
  const chgAbs = (s.changeAbs != null && Number.isFinite(Number(s.changeAbs))) ? Number(s.changeAbs) : 0;
  const isUp = chg > 0.001;
  const color = isUp ? 'up' : (chg < -0.001 ? 'down' : 'neutral');
  const sign = isUp ? '+' : '';
  const isFav = isStockInActiveWatchlist(symClean);
  const setCategory = escapeHtml(s.settlement || s.category || 'T2');
  const setClass = setCategory === 'T0' ? 'cat-t0' : (setCategory === 'T1' ? 'cat-t1' : 'cat-t2');
  const safeSymAttr = escapeJsAttr(symClean);
  const safeSymHtml = escapeHtml(symClean);
  const ratingClass = escapeHtml((s.rating && s.rating.class) || 'neutral');
  const ratingText = (s.rating && s.rating.text && s.rating.text !== 'غير محدد') ? escapeHtml(s.rating.text) : '—';

  const openStr = (s.open != null && Number(s.open) > 0) ? Number(s.open).toFixed(2) : '—';
  const highStr = (s.high != null && Number(s.high) > 0) ? Number(s.high).toFixed(2) : '—';
  const lowStr = (s.low != null && Number(s.low) > 0) ? Number(s.low).toFixed(2) : '—';
  const volNum = Number(s.volume || 0);
  const volStr = volNum > 0 ? formatCompactVol(volNum) : '—';
  const valNum = Number(s.valueTraded || 0);
  const valStr = valNum > 0 ? formatCompactEgp(valNum) : '—';
  const peStr = (s.pe != null && Number.isFinite(Number(s.pe)) && Number(s.pe) > 0) ? Number(s.pe).toFixed(1) + 'x' : '—';
  const epsNum = (s.eps != null && Number.isFinite(Number(s.eps))) ? Number(s.eps) : null;
  const epsStr = epsNum !== null ? epsNum.toFixed(2) : '—';
  const epsClr = epsNum !== null ? (epsNum > 0 ? 'var(--green)' : (epsNum < 0 ? 'var(--red)' : 'var(--text-muted)')) : 'var(--text-muted)';
  const divStr = (s.divYield != null && Number.isFinite(Number(s.divYield)) && Number(s.divYield) > 0) ? Number(s.divYield).toFixed(2) + '%' : '—';
  const capNum = Number(s.marketCap || 0);
  const capStr = capNum > 0 ? formatCompactEgp(capNum) : '—';
  const rsiNum = (s.rsi != null && Number.isFinite(Number(s.rsi))) ? Number(s.rsi) : null;
  const rsiStr = rsiNum !== null ? rsiNum.toFixed(1) : '—';
  const rsiClr = rsiNum !== null ? (rsiNum < 30 ? 'var(--green)' : (rsiNum > 70 ? 'var(--red)' : 'var(--text)')) : 'var(--text-muted)';

  const idxTags = [];
  if (s.isEgx30) idxTags.push('<span class="scr-idx-tag idx30">30</span>');
  else if (s.isEgx70) idxTags.push('<span class="scr-idx-tag idx70">70</span>');
  if (s.isEgx33) idxTags.push('<span class="scr-idx-tag idx33">☪</span>');

  const displayName = s.nameAr || s.name || symClean;

  const isTblActive = symClean === normalizeHighlightSym(typeof currentChartSymbol !== 'undefined' ? currentChartSymbol : '');
  return `
      <tr class="${isTblActive ? 'is-active-stock' : ''}" data-stock-symbol="${escapeJsAttr(symClean)}" ${isTblActive ? 'aria-current="true"' : ''} onclick="selectStockForChart('${safeSymAttr}')">
        <td class="sticky-td-fav" onclick="event.stopPropagation(); toggleFav('${safeSymAttr}')">
          <button type="button" class="star-btn ${isFav ? 'active' : ''}" aria-label="إضافة أو إزالة ${safeSymHtml} من المفضلة">${isFav ? '★' : '☆'}</button>
        </td>
        <td class="sticky-td-sym">
          <div class="scr-sym-cell">
            <span class="sym-badge" dir="ltr">${safeSymHtml}</span>
            ${idxTags.length ? `<span class="scr-idx-tags">${idxTags.join('')}</span>` : ''}
          </div>
        </td>
        <td><strong dir="ltr">${hasPrice ? price.toFixed(2) : '—'}</strong></td>
        <td class="${color}"><strong dir="ltr">${hasChg ? `${sign}${chg.toFixed(2)}%` : '—'}</strong></td>
        <td class="${color}"><span dir="ltr">${hasChg ? `${chgAbs > 0 ? '+' : ''}${chgAbs.toFixed(2)}` : '—'}</span></td>
        <td><span dir="ltr">${openStr}</span></td>
        <td><span dir="ltr">${highStr}</span></td>
        <td><span dir="ltr">${lowStr}</span></td>
        <td title="${volNum > 0 ? volNum.toLocaleString('en-US') + ' سهم' : ''}"><span dir="ltr">${volStr}</span></td>
        <td title="${valNum > 0 ? Math.round(valNum).toLocaleString('en-US') + ' ج.م' : ''}"><span dir="ltr">${valStr}</span></td>
        <td><span dir="ltr">${peStr}</span></td>
        <td style="color:${epsClr}; font-weight:700;"><span dir="ltr">${epsStr}</span></td>
        <td><span dir="ltr">${divStr}</span></td>
        <td><span dir="ltr">${capStr}</span></td>
        <td style="font-weight:700; color:${rsiClr};"><span dir="ltr">${rsiStr}</span></td>
        <td>${ratingText === '—' ? '<span style="color:var(--text-muted);">—</span>' : `<span class="badge-tag ${ratingClass}">${ratingText}</span>`}</td>
        <td>
          <button type="button" class="btn-alert-bell" onclick="event.stopPropagation(); openAlertModal('${safeSymAttr}', ${price})" title="ضبط تنبيه سعري لحظي" aria-label="ضبط تنبيه لسهم ${safeSymHtml}">🔔</button>
        </td>
        <td class="col-name" style="text-align:right; font-weight:700;" title="${escapeHtml(s.nameEn || displayName)}">${escapeHtml(displayName)}</td>
        <td class="col-sector" style="color:var(--text-muted); font-size:12px; text-align:right;">${escapeHtml(s.sector || '—')}</td>
        <td><span class="cat-badge ${setClass}" dir="ltr">${setCategory}</span></td>
      </tr>
    `;
}

function showRemainingScreenerRows() {
  const tbody = document.getElementById('stocksTableBody');
  const moreRow = document.getElementById('screenerShowMoreRow');
  if (moreRow) moreRow.remove();
  if (!tbody || !remainingScreenerStocks.length) return;
  const extraHtml = remainingScreenerStocks.map(buildScreenerRowHtml).join('');
  remainingScreenerStocks = [];
  tbody.insertAdjacentHTML('beforeend', extraHtml);
}
window.showRemainingScreenerRows = showRemainingScreenerRows;

function renderTableBody(stocks) {
  const tbody = document.getElementById('stocksTableBody');
  if (!tbody) return;

  if (!stocks.length) {
    remainingScreenerStocks = [];
    tbody.innerHTML = '<tr><td colspan="20" style="text-align:center; padding:30px; color:var(--text-muted);">لا توجد أسهم تطابق شروط البحث الحالية — <button type="button" onclick="resetAllScreenerFilters()" style="margin-right:8px; padding:5px 12px; border-radius:6px; background:rgba(56,189,248,0.16); border:1px solid rgba(56,189,248,0.4); color:#38bdf8; font-weight:700; cursor:pointer;">إعادة ضبط الفلاتر</button></td></tr>';
    return;
  }

  const initialSlice = stocks.slice(0, SCREENER_INITIAL_BATCH);
  remainingScreenerStocks = stocks.slice(SCREENER_INITIAL_BATCH);
  let html = initialSlice.map(buildScreenerRowHtml).join('');
  if (remainingScreenerStocks.length > 0) {
    html += `<tr id="screenerShowMoreRow"><td colspan="20" style="text-align:center; padding:12px;"><button type="button" class="btn-load-more-screener" onclick="showRemainingScreenerRows()" style="padding:7px 18px; border-radius:8px; background:rgba(56,189,248,0.15); border:1px solid rgba(56,189,248,0.4); color:#38bdf8; font-weight:700; cursor:pointer; font-family:inherit;">عرض باقي الأسهم (${remainingScreenerStocks.length} سهم إضافي)</button></td></tr>`;
  }
  tbody.innerHTML = html;
  syncActiveStockHighlight(currentChartSymbol);
}

function toggleFav(sym) {
  const clean = cleanSymbol(sym);
  const active = getActiveWatchlist();
  if (!Array.isArray(active.symbols)) active.symbols = [];
  if (active.symbols.some(s => cleanSymbol(s) === clean)) {
    active.symbols = active.symbols.filter(s => cleanSymbol(s) !== clean);
  } else {
    active.symbols.push(clean);
  }
  saveWatchlistsState();
  updateMarketStats();
  renderSideWatchlist();
  applyTableFilters();
}

// ========================================================
// 11. وحدة لوحة التداول اللحظي المتطورة المزدوجة
// ========================================================
function toggleAiDockCollapse() {
  const dock = document.getElementById('aiTacticalDock');
  const toggleBtn = document.getElementById('aiDockHeaderToggle');
  if (!dock) return;
  const collapsed = dock.classList.toggle('is-collapsed');
  if (toggleBtn) {
    toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  }
}
window.toggleAiDockCollapse = toggleAiDockCollapse;

function toggleProPanelContent() {
  const panel = document.getElementById('proTradingPanel');
  const btn = document.getElementById('btnProPanelMinimize');
  if (!panel) return;
  const isCollapsed = panel.classList.toggle('is-collapsed');
  if (btn) {
    btn.innerHTML = `<span id="panelCollapseArrow" class="panel-collapse-arrow">${isCollapsed ? '▲' : '▼'}</span> ${isCollapsed ? 'عرض' : 'طي'}`;
  }
  setTimeout(() => {
    if (typeof CustomChartEngine !== 'undefined') {
      CustomChartEngine.resize();
    }
  }, 200);
}

function toggleProPanel() {
  const panel = document.getElementById('proTradingPanel');
  const arrow = document.getElementById('btnToggleTradingDock');
  const layout = document.getElementById('chartProLayout') || document.querySelector('.chart-pro-layout');
  if (!panel || !layout) return;

  proPanelVisible = !proPanelVisible;
  if (proPanelVisible) {
    layout.classList.remove('collapsed');
    if (arrow) arrow.innerText = '◀';
    refreshProTradingData();
  } else {
    layout.classList.add('collapsed');
    if (arrow) arrow.innerText = '▶';
  }

  // إعادة ضبط أبعاد الشارت بعد حركة الانزلاق
  setTimeout(() => {
    if (currentChartEngine === 'custom') {
      CustomChartEngine.resize();
    }
  }, 250);
}

function logThrottledPollWarn(tag, err) {
  window._pollWarnTs = window._pollWarnTs || {};
  const now = Date.now();
  if (!window._pollWarnTs[tag] || now - window._pollWarnTs[tag] > 30000) {
    window._pollWarnTs[tag] = now;
    if (window.console && console.warn) {
      console.warn(`[EGX ${tag}]`, err && err.message ? err.message : err);
    }
  }
}

// 1. استدعاء فائق السرعة للسعر اللحظي وشمعة الشارت كل 1.5 ثانية (MDF Live Feed)
async function refreshLivePriceAndTick() {
  if (isFetchingLiveFeed) return;
  isFetchingLiveFeed = true;
  const reqSeq = symbolSwitchSeq;
  const sym = currentChartSymbol.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
  try {
    const res = await fetchWithTimeout(`/api/halan/live-feed?symbol=${encodeURIComponent(sym)}`, { signal: getSymbolSignal() }, 5000).then(r => r.json()).catch(() => null);
    if (!res || !res.success) return;

    // استعادة تلقائية للشارت إذا كان في حالة خطأ انقطاع مؤقت
    if (typeof CustomChartEngine !== 'undefined' && CustomChartEngine.isErrorState) {
      CustomChartEngine.clearChartError();
      loadCustomChartCandles(false);
    }

    // فحص أمني: منع الكتابة إذا كان المستخدم قد انتقل لسهم آخر أثناء وصول الاستجابة
    const activeClean = currentChartSymbol.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
    if (sym !== activeClean || reqSeq !== symbolSwitchSeq) return;

    const isIdx = isIndexSymbol(sym);
    const livePrice = Number(res.price);
    const quote = res.quote;
    const stock = allStocks.find(s => s.symbol.replace(/^EGX:/i, '') === sym);

    const priceEl = document.getElementById('proPanelPrice');
    const chgEl = document.getElementById('proPanelChange');
    const symEl = document.getElementById('proPanelSymbol');
    if (symEl) symEl.innerText = sym;

    let chgPct = 0;
    if (isIdx) {
      chgPct = Number((quote && quote.changePct != null) ? quote.changePct : 0);
    } else {
      chgPct = stock ? stock.change : 0;
      if (quote && quote.refPrice > 0 && livePrice > 0) {
        chgPct = Number((((livePrice - quote.refPrice) / quote.refPrice) * 100).toFixed(2));
      } else if (quote && quote.changePct != null && !isNaN(Number(quote.changePct))) {
        chgPct = Number(Number(quote.changePct).toFixed(2));
      }
    }
    currentStockChangePct = chgPct;

    if (priceEl && livePrice > 0) {
      if (res.dataFreshness && res.dataFreshness.isStale) {
        const staleSec = Math.round(Number(res.dataFreshness.ageMs || 0) / 1000);
        priceEl.setAttribute('data-stale', '1');
        priceEl.title = `بيانات متأخرة منذ ${staleSec} ثانية`;
      } else {
        priceEl.removeAttribute('data-stale');
        priceEl.removeAttribute('title');
      }
      const prevP = prevLivePriceMap.get(sym);
      if (prevP != null && prevP > 0 && Math.abs(livePrice - prevP) >= 0.001) {
        const flashCls = livePrice > prevP ? 'tick-flash-up' : 'tick-flash-down';
        priceEl.classList.remove('tick-flash-up', 'tick-flash-down');
        requestAnimationFrame(() => priceEl.classList.add(flashCls));
        setTimeout(() => priceEl.classList.remove(flashCls), 360);
      }
      prevLivePriceMap.set(sym, livePrice);

      if (sym === 'GOLD' || sym === 'TVC:GOLD') {
        priceEl.innerText = '$' + livePrice.toFixed(2);
      } else if (sym === 'USDEGP' || sym === 'FX_IDC:USDEGP') {
        priceEl.innerText = `${livePrice.toFixed(2)} ج.م`;
      } else {
        priceEl.innerText = isIdx 
          ? `${formatEgxIndexIntClient(livePrice)} نقطة` 
          : `${formatPriceDecimalsClient(livePrice)} ج.م`;
      }
    }
    updateLivePaceBadge();
    if (chgEl) {
      const sign = chgPct >= 0 ? '+' : '';
      chgEl.className = 'pro-sym-change ' + (chgPct >= 0 ? 'up' : 'down');
      chgEl.innerText = `${sign}${chgPct.toFixed(2)}%`;
    }

    // تحديث شريط الموبايل العائم (Sticky Ticker)
    const mstSym = document.getElementById('mstSymbol');
    const mstPrice = document.getElementById('mstPrice');
    const mstChg = document.getElementById('mstChange');
    if (mstSym) mstSym.innerText = sym;
    if (mstPrice && livePrice > 0) {
      if (sym === 'GOLD' || sym === 'TVC:GOLD') {
        mstPrice.innerText = '$' + livePrice.toFixed(2);
      } else if (sym === 'USDEGP' || sym === 'FX_IDC:USDEGP') {
        mstPrice.innerText = `${livePrice.toFixed(2)} ج.م`;
      } else {
        mstPrice.innerText = isIdx 
          ? `${formatEgxIndexIntClient(livePrice)} نقطة` 
          : `${formatPriceDecimalsClient(livePrice)} ج.م`;
      }
    }
    if (mstChg) {
      const sign = chgPct >= 0 ? '+' : '';
      mstChg.className = 'mst-change ' + (chgPct >= 0 ? 'up' : 'down');
      mstChg.innerText = `${sign}${chgPct.toFixed(2)}%`;
    }

    // تحديث الشمعة الحالية والمؤشرات على الشارت المطور لحظياً
    if (livePrice > 0 && typeof CustomChartEngine !== 'undefined') {
      CustomChartEngine.updateLiveTick(
        livePrice,
        quote ? quote.cumVolume : (stock ? stock.volume : 0),
        quote ? quote.highPrice : (stock ? stock.high : null),
        quote ? quote.lowPrice : (stock ? stock.low : null),
        sym
      );
      if (!isIdx) checkTargetAlerts(sym, livePrice);
    }

    // مزامنة السعر اللحظي مع مصفوفة الأسهم وقائمة المراقبة
    if (livePrice > 0) {
      const symClean = cleanSymbol(sym);
      const dictMeta = masterDictionaryMap.get(symClean);
      const priceChanged = (!stock || stock.price !== livePrice || stock.change !== chgPct);
      if (stock) {
        stock.price = livePrice;
        stock.change = chgPct;
        if (quote) {
          if (quote.highPrice) stock.high = quote.highPrice;
          if (quote.lowPrice) stock.low = quote.lowPrice;
          if (quote.cumVolume) stock.volume = quote.cumVolume;
        }
      }
      if (dictMeta) {
        dictMeta.price = livePrice;
        dictMeta.change = chgPct;
      }
      if (!isIdx && symClean) {
        watchlistQuotesMap.set(symClean, {
          symbol: symClean,
          cleanSymbol: symClean,
          name: (stock && (stock.nameAr || stock.name)) || (dictMeta && (dictMeta.nameAr || dictMeta.name)) || symClean,
          price: livePrice,
          change: chgPct,
          high: quote ? quote.highPrice : (stock ? stock.high : 0),
          low: quote ? quote.lowPrice : (stock ? stock.low : 0),
          volume: quote ? quote.cumVolume : (stock ? stock.volume : 0)
        });
      }
      if (priceChanged) renderSideWatchlist();
    }
    if (res.marketLiquidity > 0) {
      updatePinnedBarLiquidity(res.marketLiquidity);
    }
  } catch (err) {
    logThrottledPollWarn('LiveFeed', err);
  } finally {
    isFetchingLiveFeed = false;
  }
}

function hideSpoofMeterCard() {
  const spoofCardEl = document.getElementById('spoofMeterCard');
  const fillValEl = document.getElementById('spoofFillVal');
  const pullValEl = document.getElementById('spoofPullVal');
  const fillBarEl = document.getElementById('spoofFillBar');
  const pullBarEl = document.getElementById('spoofPullBar');
  const trapAlertEl = document.getElementById('spoofTrapAlert');
  if (spoofCardEl) {
    spoofCardEl.classList.add('hidden');
    spoofCardEl.setAttribute('aria-hidden', 'true');
  }
  if (fillValEl) fillValEl.innerText = '--';
  if (pullValEl) pullValEl.innerText = '--';
  if (fillBarEl) { fillBarEl.style.width = '50%'; fillBarEl.innerText = ''; }
  if (pullBarEl) { pullBarEl.style.width = '50%'; pullBarEl.innerText = ''; }
  if (trapAlertEl) {
    trapAlertEl.innerText = '';
    trapAlertEl.classList.add('hidden');
  }
}

function clearIndexDepthAndTrades() {
  lastDepthData = null;
  lastTradesList = [];
  lastTradesTotalCount = 0;
  lastRenderedTradesSig = '';

  const tradesBody = document.getElementById('tradesGridBody');
  if (tradesBody) {
    tradesBody.innerHTML = '<tr><td colspan="4" class="empty-depth" style="padding:45px 12px; font-size:12.5px; color:#94a3b8; text-align:center;"><div style="font-size:26px; margin-bottom:8px;">📊</div><strong style="color:#f1f5f9; font-size:13.5px;">مؤشر سوق عام (Index)</strong><br><span style="font-size:11px; color:#64748b; line-height:1.5; display:inline-block; margin-top:5px;">المؤشرات العامة تمثل سلة أسهم محسوبة ولا تتضمن صفقات أو تنفيذات فردية</span></td></tr>';
  }
  const tradesBadge = document.getElementById('tradesBadgeCount');
  if (tradesBadge) tradesBadge.innerText = 'مؤشر عام';

  const depthBody = document.getElementById('depthGridBody');
  if (depthBody) {
    depthBody.innerHTML = '<tr><td colspan="4" class="empty-depth" style="padding:45px 12px; font-size:12.5px; color:#94a3b8; text-align:center;"><div style="font-size:26px; margin-bottom:8px;">📈</div><strong style="color:#f1f5f9; font-size:13.5px;">مؤشر سوق عام (Index)</strong><br><span style="font-size:11px; color:#64748b; line-height:1.5; display:inline-block; margin-top:5px;">لا يوجد دفتر أوامر عروض أو طلبات لمؤشرات البورصة العامة</span></td></tr>';
  }

  const spreadEl = document.getElementById('depthSpreadLabel');
  if (spreadEl) spreadEl.innerText = 'مؤشر عام';
  const bidBar = document.getElementById('powerBidBar');
  const askBar = document.getElementById('powerAskBar');
  if (bidBar && askBar) {
    bidBar.style.width = '0%';
    bidBar.innerText = '';
    askBar.style.width = '0%';
    askBar.innerText = '';
  }
  const totalBidsEl = document.getElementById('totalBidsCount');
  const totalAsksEl = document.getElementById('totalAsksCount');
  if (totalBidsEl) totalBidsEl.innerText = '--';
  if (totalAsksEl) totalAsksEl.innerText = '--';

  hideSpoofMeterCard();

  const priceEls = [document.getElementById('iepMainPrice'), document.getElementById('dock_iepMainPrice')].filter(Boolean);
  priceEls.forEach(el => { el.innerText = '--'; });
  const diffEls = [document.getElementById('iepDiff'), document.getElementById('dock_iepDiff')].filter(Boolean);
  diffEls.forEach(el => { el.innerText = ''; el.style.display = 'none'; });
  const volEls = [document.getElementById('astatVol'), document.getElementById('dock_astatVol')].filter(Boolean);
  volEls.forEach(el => { el.innerText = '--'; });
  const imbEls = [document.getElementById('astatImbalance'), document.getElementById('dock_astatImbalance')].filter(Boolean);
  imbEls.forEach(el => { el.innerText = 'مؤشر عام'; });
  const tagEls = [document.getElementById('auctionPhaseTag'), document.getElementById('dock_auctionPhaseTag')].filter(Boolean);
  tagEls.forEach(el => { el.innerText = 'حسابي لحظي للمؤشر'; });
}

// 2. تحديث دفتر الأوامر وعمق السوق (Depth) بموثوقية كاملة والترقية التلقائية من أفضل سعر إلى كامل المستويات
async function refreshDepthBook() {
  const sym = currentChartSymbol.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
  if (isIndexSymbol(sym)) {
    clearIndexDepthAndTrades();
    return;
  }
  if (isFetchingDepth) return;
  isFetchingDepth = true;
  const reqSeq = symbolSwitchSeq;
  try {
    const res = await fetchWithTimeout(`/api/halan/depth?symbol=${encodeURIComponent(sym)}`, { signal: getSymbolSignal() }, 16500).then(r => r.json()).catch(() => null);
    const activeClean = currentChartSymbol.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
    if (sym !== activeClean || reqSeq !== symbolSwitchSeq) return;
    if (res && res.symbol && res.symbol.toUpperCase() !== activeClean.toUpperCase()) return;
    const retryDelays = [1800, 2500, 3500, 5000, 7000, 9000];
    if (res && (res.success || res.aggBids || res.aggAsks)) {
      const hasFullAlready = Boolean(isFullDepthPayloadClient(lastDepthData) && String(lastDepthData.symbol || '').toUpperCase() === activeClean.toUpperCase());
      if (res.isBboOnly && hasFullAlready) {
        return;
      }
      lastDepthData = res;
      if (!res.isBboOnly) {
        _depthRetryCount = 0;
        if (_depthRetryTimer) {
          clearTimeout(_depthRetryTimer);
          _depthRetryTimer = null;
        }
        getClientSymbolCache(sym).depth = res;
      }
      renderDepthBook(res);
      renderAuctionIEP(res);
      detectOrderFlowChanges(res, sym);
      if (res.isBboOnly && _depthRetryCount < retryDelays.length) {
        const delayMs = retryDelays[_depthRetryCount] || 5000;
        _depthRetryCount += 1;
        if (_depthRetryTimer) clearTimeout(_depthRetryTimer);
        _depthRetryTimer = setTimeout(() => {
          _depthRetryTimer = null;
          const nowSym = currentChartSymbol.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
          if (nowSym === sym && reqSeq === symbolSwitchSeq && !isFullDepthPayloadClient(lastDepthData)) {
            refreshDepthBook();
          }
        }, delayMs);
      }
    } else {
      if (!isFullDepthPayloadClient(lastDepthData) && _depthRetryCount < retryDelays.length) {
        const delayMs = retryDelays[_depthRetryCount] || 5000;
        _depthRetryCount += 1;
        if (_depthRetryTimer) clearTimeout(_depthRetryTimer);
        _depthRetryTimer = setTimeout(() => {
          _depthRetryTimer = null;
          const nowSym = currentChartSymbol.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
          if (nowSym === sym && reqSeq === symbolSwitchSeq && !isFullDepthPayloadClient(lastDepthData)) {
            refreshDepthBook();
          }
        }, delayMs);
      }
      const tbody = document.getElementById('depthGridBody');
      if (tbody && (!lastDepthData || !lastDepthData.aggBids?.length)) {
        tbody.innerHTML = '<tr><td colspan="4" class="empty-depth">لا توجد أوامر نشطة في الدفتر حالياً (السوق مغلق)</td></tr>';
      }
    }
  } catch (err) {
    logThrottledPollWarn('DepthBook', err);
  } finally {
    isFetchingDepth = false;
  }
}

// 3. تحديث سجل الصفقات المنفذة الحية بتحميل مرحلي فوري وترتيب زمني حتمي مضمون
async function refreshTradesTape() {
  const sym = currentChartSymbol.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
  if (isIndexSymbol(sym)) {
    clearIndexDepthAndTrades();
    return;
  }
  if (isFetchingTrades) return;
  isFetchingTrades = true;
  const reqSeq = symbolSwitchSeq;
  const hasExistingForSym = (lastTradesSymbol === sym && lastTradesList.length > 0);
  try {
    window._lastTradesHttpAt = Date.now();
    // عند فتح السهم لأول مرة نطلب 250 صفقة لعرض فوري لحظي ثم نسحب الباقي في الخلفية إن وجد
    const reqLimit = hasExistingForSym ? 150 : 250;
    const res = await fetchWithTimeout(`/api/halan/trades?symbol=${encodeURIComponent(sym)}&limit=${reqLimit}`, { signal: getSymbolSignal() }, 15000).then(r => r.json()).catch(() => null);
    const activeClean = currentChartSymbol.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
    if (sym !== activeClean || reqSeq !== symbolSwitchSeq) return;
    if (res && res.symbol && res.symbol.toUpperCase() !== activeClean.toUpperCase()) return;
    if (res && res.success && Array.isArray(res.trades)) {
      let mergedTrades = hasExistingForSym
        ? mergeAndSortTradesClient(res.trades, lastTradesList, 6000)
        : mergeAndSortTradesClient(res.trades, [], 6000);

      lastTradesSymbol = sym;
      getClientSymbolCache(sym).trades = mergedTrades;
      lastTradesTotalCount = Math.max(Number(res.totalTrades || 0), mergedTrades.length);
      if (res.younitStatus) updateLiveStreamUI(res.younitStatus, res.fallbackReason);
      renderTradesTape(mergedTrades, res.streamSource, res.fallbackReason, lastTradesTotalCount, res.dataFreshness);
      updateLivePaceBadge(mergedTrades);
      if (res.trades.length > 0 && typeof CustomChartEngine !== 'undefined' && typeof CustomChartEngine.syncIntradayWicksFromTrades === 'function') {
        CustomChartEngine.syncIntradayWicksFromTrades(res.trades, sym, res.streamSource);
      }

      const needsBackfill = Boolean(
        res.hasMore ||
        (Number(res.totalTrades || 0) > mergedTrades.length && mergedTrades.length < 6000 && (!hasExistingForSym || res.trades.length >= 150))
      );
      if (needsBackfill) {
        scheduleTradesBackfillClient(sym, reqSeq, 320);
      } else if (res.snapshotComplete === false && !isSymbolSseConnected) {
        setTimeout(() => {
          const curClean = currentChartSymbol.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
          if (sym === curClean && reqSeq === symbolSwitchSeq && !isFetchingTrades) refreshTradesTape();
        }, 500);
      }
    } else if (!lastTradesList.length) {
      const _tb = document.getElementById('tradesGridBody');
      if (_tb) _tb.innerHTML = '<tr><td colspan="4" class="empty-depth">لا توجد صفقات منفذة مسجلة حالياً (السوق مغلق)</td></tr>';
    }
  } catch (err) {
    logThrottledPollWarn('TradesTape', err);
  } finally {
    isFetchingTrades = false;
  }
}

// التحديث اللحظي الفائق لبيانات ملخص السوق والمؤشرات والسيولة كل ثانيتين
async function pollMarketSummary() {
  if (isFetchingMarketSummary) return;
  isFetchingMarketSummary = true;
  try {
    const res = await fetch('/api/market-summary').then(r => r.json()).catch(() => null);
    if (!res || !res.success) return;

    if (!highlightCards || typeof highlightCards !== 'object') highlightCards = {};
    if (!highlightCards.egx30) highlightCards.egx30 = { price: 0, change: 0, changeAbs: 0 };
    if (!highlightCards.egx70) highlightCards.egx70 = { price: 0, change: 0, changeAbs: 0 };
    if (!highlightCards.egx100) highlightCards.egx100 = { price: 0, change: 0, changeAbs: 0 };
    if (!highlightCards.gold) highlightCards.gold = { price21: 0, price24: 0, ounceUsd: 0, change: 0 };
    if (!highlightCards.usd) highlightCards.usd = { price: 0, change: 0 };

    if (res.indices) {
      if (res.indices.egx30 && res.indices.egx30.price > 0) {
        highlightCards.egx30.price = res.indices.egx30.price;
        highlightCards.egx30.change = res.indices.egx30.changePct;
        highlightCards.egx30.changeAbs = res.indices.egx30.changeAbs;
      }
      if (res.indices.egx70 && res.indices.egx70.price > 0) {
        highlightCards.egx70.price = res.indices.egx70.price;
        highlightCards.egx70.change = res.indices.egx70.changePct;
        highlightCards.egx70.changeAbs = res.indices.egx70.changeAbs;
      }
      if (res.indices.egx100 && res.indices.egx100.price > 0) {
        highlightCards.egx100.price = res.indices.egx100.price;
        highlightCards.egx100.change = res.indices.egx100.changePct;
        highlightCards.egx100.changeAbs = res.indices.egx100.changeAbs;
      }
    }
    if (res.gold) {
      if (res.gold.price21 > 0) highlightCards.gold.price21 = res.gold.price21;
      if (res.gold.price24 > 0) highlightCards.gold.price24 = res.gold.price24;
      if (res.gold.ounceUsd > 0) highlightCards.gold.ounceUsd = res.gold.ounceUsd;
      if (res.gold.change != null) highlightCards.gold.change = res.gold.change;
    }
    if (res.usd) {
      if (res.usd.price > 0) highlightCards.usd.price = res.usd.price;
      if (res.usd.change != null) highlightCards.usd.change = res.usd.change;
    }
    if (res.marketLiquidity > 0) {
      highlightCards.marketLiquidity = res.marketLiquidity;
      updatePinnedBarLiquidity(res.marketLiquidity);
    }
    if (res.marketStats && res.marketStats.tradedSymbols > 0 && (!allStocks || allStocks.length === 0)) {
      const ms = res.marketStats;
      if (document.getElementById('totalCountDisplay')) document.getElementById('totalCountDisplay').innerText = ms.tradedSymbols;
      if (document.getElementById('gainersCount')) document.getElementById('gainersCount').innerText = ms.advancers || 0;
      if (document.getElementById('losersCount')) document.getElementById('losersCount').innerText = ms.decliners || 0;
      if (document.getElementById('unchangedCount')) document.getElementById('unchangedCount').innerText = ms.unchanged || 0;
    }
    if (res.younitStatus) updateLiveStreamUI(res.younitStatus);
    renderTopIndices();
    syncActiveIndexChartFromHighlightCards();
  } catch(e) {
    logThrottledPollWarn('MarketSummary', e);
  } finally {
    isFetchingMarketSummary = false;
  }
}

// استدعاء فوري لكافة مسارات التداول عند تبديل السهم
function refreshProTradingData() {
  refreshLivePriceAndTick();
  refreshDepthBook();
  refreshTradesTape();
  refreshQuantAnalysis();
}

// التنقل السلس بشريط الموبايل السفلي
function scrollToMobileSection(sectionId, btnEl) {
  dismissFloatingMenusAndTooltipsClient();
  const el = document.getElementById(sectionId);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setActiveMobileNavTabBySection(sectionId);
    if (btnEl) btnEl.classList.add('active');
  }
}

// مزامنة التبويب النشط في شريط الموبايل السفلي تلقائياً أثناء التمرير اليدوي
(function initMobileNavScrollSync() {
  if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') return;
  const sectionIds = ['chartStudioContainer', 'proTradingPanel', 'sideWatchlistList', 'sectorsHeatmapGrid', 'screenerSection'];
  const attachNavObserver = () => {
    if (window.innerWidth > 768) return;
    const obs = new IntersectionObserver((entries) => {
      if (window.innerWidth > 768) return;
      let bestId = null;
      let bestRatio = 0;
      for (const e of entries) {
        if (e.isIntersecting && e.intersectionRatio >= bestRatio) {
          bestRatio = e.intersectionRatio;
          bestId = e.target.id;
        }
      }
      if (bestId) setActiveMobileNavTabBySection(bestId);
    }, { threshold: [0.15, 0.45], rootMargin: '-80px 0px -35% 0px' });
    for (const id of sectionIds) {
      const el = document.getElementById(id);
      if (el) obs.observe(el);
    }
  };
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', attachNavObserver);
    else attachNavObserver();
  }
})();

// رصد تقاطع الشارت بكفاءة عبر IntersectionObserver لإظهار شريط السعر العائم للموبايل دون فحص تمرير مستمر
(function initMobileStickyTickerObserver() {
  const syncStickyTicker = (isBelowChart) => {
    const stickyBar = document.getElementById('mobileStickyTicker');
    if (!stickyBar) return;
    if (window.innerWidth <= 768 && isBelowChart) {
      stickyBar.classList.remove('hidden');
    } else {
      stickyBar.classList.add('hidden');
    }
  };
  let lastBelowChart = false;
  const attach = () => {
    const chartEl = document.getElementById('chartStudioContainer');
    if (!chartEl) return;
    if (typeof IntersectionObserver !== 'undefined') {
      const obs = new IntersectionObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        lastBelowChart = !entry.isIntersecting && entry.boundingClientRect.bottom < 50;
        syncStickyTicker(lastBelowChart);
      }, { threshold: 0, rootMargin: '-50px 0px 0px 0px' });
      obs.observe(chartEl);
      window.addEventListener('resize', () => syncStickyTicker(lastBelowChart), { passive: true });
    } else {
      window.addEventListener('scroll', () => {
        const rect = chartEl.getBoundingClientRect();
        lastBelowChart = rect.bottom < 50;
        syncStickyTicker(lastBelowChart);
      }, { passive: true });
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', attach);
  else attach();
})();

function renderDepthBook(data) {
  if (!data) return;
  const tbody = document.getElementById('depthGridBody');
  const spreadEl = document.getElementById('depthSpreadLabel');
  const bidBar = document.getElementById('powerBidBar');
  const askBar = document.getElementById('powerAskBar');
  const totalBidsEl = document.getElementById('totalBidsCount');
  const totalAsksEl = document.getElementById('totalAsksCount');

  const safeSpread = Number(data.spread || 0);
  const safeSpreadPct = Number(data.spreadPct || 0);
  const refSpreadDec = (Number(data.pricePrecision || 0) === 3 || (Number(data.bestBid || 0) > 0 && Number(data.bestBid) < 2) || (Number(data.bestAsk || 0) > 0 && Number(data.bestAsk) < 2)) ? 3 : 2;
  if (spreadEl) {
    spreadEl.innerText = `فارق: ${safeSpread.toFixed(refSpreadDec)} (${safeSpreadPct.toFixed(2)}%)`;
  }

  const totBid = Number(data.totalBidQty || 0);
  const totAsk = Number(data.totalAskQty || 0);
  const grandTot = totBid + totAsk;
  if (grandTot > 0) {
    const bidPct = Math.round((totBid / grandTot) * 100);
    const askPct = 100 - bidPct;
    if (bidBar && askBar) {
      bidBar.style.width = bidPct + '%';
      bidBar.innerText = `طلب ${bidPct}%`;
      askBar.style.width = askPct + '%';
      askBar.innerText = `عرض ${askPct}%`;
    }
  } else if (bidBar && askBar) {
    bidBar.style.width = '50%';
    bidBar.innerText = 'طلب 0%';
    askBar.style.width = '50%';
    askBar.innerText = 'عرض 0%';
  }
  if (totalBidsEl) totalBidsEl.innerText = totBid.toLocaleString();
  if (totalAsksEl) totalAsksEl.innerText = totAsk.toLocaleString();

  // Feature 4: إبقاء شريط رادار التلاعب مخفياً في بطاقة عمق السوق لتعويض مساحته بسطور أوامر إضافية مع تحديث القيم بالخلفية
  const spoofCardEl = document.getElementById('spoofMeterCard');
  const fillValEl = document.getElementById('spoofFillVal');
  const pullValEl = document.getElementById('spoofPullVal');
  const fillBarEl = document.getElementById('spoofFillBar');
  const pullBarEl = document.getElementById('spoofPullBar');
  const trapAlertEl = document.getElementById('spoofTrapAlert');

  if (spoofCardEl) {
    spoofCardEl.classList.add('hidden');
    spoofCardEl.setAttribute('aria-hidden', 'true');
  }
  if (fillValEl && pullValEl && fillBarEl && pullBarEl) {
    const of = data.orderFlow;
    const hasFlow = Boolean(of && ((Number(of.matchedQty || 0) + Number(of.withdrawnQty || 0)) > 0 || Number(of.totalPlacedQty || 0) > 0 || Number(of.totalEvents || 0) > 0));
    const hasBook = totBid > 0 || totAsk > 0;
    if (!hasFlow && !hasBook) {
      fillValEl.innerText = '--';
      pullValEl.innerText = '--';
      fillBarEl.style.width = '0%';
      fillBarEl.innerText = 'بانتظار الدفتر';
      pullBarEl.style.width = '0%';
      pullBarEl.innerText = '';
      if (trapAlertEl) { trapAlertEl.innerText = ''; trapAlertEl.classList.add('hidden'); }
    } else {
      let fillPct = 100;
      let spoofPct = 0;
      if (of && typeof of.fillRatePct === 'number') {
        fillPct = Math.max(0, Math.min(100, Math.round(of.fillRatePct)));
        spoofPct = Math.max(0, Math.min(100, Math.round(of.spoofIndexPct ?? (100 - fillPct))));
      } else if (of && (of.matchedQty > 0 || of.withdrawnQty > 0)) {
        const totOf = of.matchedQty + of.withdrawnQty;
        fillPct = Math.round((of.matchedQty / totOf) * 100);
        spoofPct = 100 - fillPct;
      }
      const sumW = fillPct + spoofPct;
      const fillW = sumW > 100 ? Math.round((fillPct / sumW) * 100) : fillPct;
      const pullW = sumW > 100 ? (100 - fillW) : spoofPct;
      fillValEl.innerText = `${fillPct}%`;
      pullValEl.innerText = `${spoofPct}%`;
      fillBarEl.style.width = `${fillW}%`;
      fillBarEl.innerText = fillPct >= 20 ? `تنفيذ ${fillPct}%` : '';
      pullBarEl.style.width = `${pullW}%`;
      pullBarEl.innerText = spoofPct >= 20 ? `سحب ${spoofPct}%` : '';

      if (trapAlertEl) {
        const curChg = typeof currentStockChangePct === 'number' ? currentStockChangePct : 0;
        const isNearLimit = curChg >= 8.8 || curChg <= -8.8;
        if (spoofPct >= 40 || (isNearLimit && spoofPct >= 30)) {
          trapAlertEl.innerText = isNearLimit
            ? `⚠️ تحذير فخ سقف سعري: سحب أوامر وهمية بنسبة ${spoofPct}% قرب الحد السعري`
            : `⚠️ تحذير تلاعب مرتفع: سحب أوامر وهمية بنسبة ${spoofPct}% في الدفتر`;
          trapAlertEl.classList.remove('hidden');
        } else {
          trapAlertEl.innerText = '';
          trapAlertEl.classList.add('hidden');
        }
      }
    }
  }

  const bids = data.aggBids || data.bids || [];
  const asks = data.aggAsks || data.asks || [];
  const rowCount = Math.max(bids.length, asks.length);
  const depthBadgeEl = document.getElementById('depthLevelsBadge');
  if (depthBadgeEl) {
    depthBadgeEl.innerText = data.isBboOnly
      ? 'أفضل سعر (جاري تحميل باقي الأوامر...)'
      : (rowCount > 0 ? `الكل (${rowCount})` : 'الكل');
  }
  if (rowCount === 0) {
    if (tbody) tbody.innerHTML = '<tr><td colspan="4" class="empty-depth">لا توجد أوامر نشطة حالياً</td></tr>';
    return;
  }

  // بصمة ذكية لمنع إعادة رسم DOM لدفتر الأوامر إذا لم تتغير الأسعار أو الكميات أو نوع العمق
  const depthSig = `${data.isBboOnly ? 'bbo' : 'full'}_${totBid}_${totAsk}_` +
    bids.map(b => `${b.price}:${b.qty}:${b.count || 1}`).join(',') + '|' +
    asks.map(a => `${a.price}:${a.qty}:${a.count || 1}`).join(',');
  if (depthSig === lastRenderedDepthSig) {
    return;
  }
  lastRenderedDepthSig = depthSig;

  let maxQty = 1;
  let maxBidQty = 0;
  let maxAskQty = 0;
  bids.forEach(b => {
    const q = Number(b.qty || 0);
    if (q > maxQty) maxQty = q;
    if (q > maxBidQty) maxBidQty = q;
  });
  asks.forEach(a => {
    const q = Number(a.qty || 0);
    if (q > maxQty) maxQty = q;
    if (q > maxAskQty) maxAskQty = q;
  });

  let html = '';
  for (let i = 0; i < rowCount; i++) {
    const b = bids[i];
    const a = asks[i];

    const isMaxBidWall = Boolean(b && rowCount > 1 && Number(b.qty) === maxBidQty && maxBidQty > 0);
    const isMaxAskWall = Boolean(a && rowCount > 1 && Number(a.qty) === maxAskQty && maxAskQty > 0);

    const bidQty = b ? formatEnIntClient(b.qty) : '';
    const bidCnt = (b && Number(b.count || 0) > 1) ? ` <span class="depth-ord-cnt" dir="ltr">(${Number(b.count)})</span>` : '';
    const bidPrice = b ? formatPriceDecimalsClient(b.price) : '';
    const bidWidth = b ? Math.round((b.qty / maxQty) * 100) : 0;
    const bidWallBadge = isMaxBidWall ? `<span class="wall-badge wall-bid-badge" title="أكبر حائط طلب (دعم دفتر الأوامر)">🛡️</span>` : '';

    const askPrice = a ? formatPriceDecimalsClient(a.price) : '';
    const askQty = a ? formatEnIntClient(a.qty) : '';
    const askCnt = (a && Number(a.count || 0) > 1) ? ` <span class="depth-ord-cnt" dir="ltr">(${Number(a.count)})</span>` : '';
    const askWidth = a ? Math.round((a.qty / maxQty) * 100) : 0;
    const askWallBadge = isMaxAskWall ? `<span class="wall-badge wall-ask-badge" title="أكبر حائط عرض (مقاومة دفتر الأوامر)">🧱</span>` : '';

    html += `
      <tr class="${isMaxBidWall ? 'row-max-bid-wall ' : ''}${isMaxAskWall ? 'row-max-ask-wall' : ''}">
        <td class="${isMaxBidWall ? 'td-wall-bid' : ''}" style="position:relative;">
          <div class="depth-bar-bid-bg ${isMaxBidWall ? 'bar-wall-bid' : ''}" style="width:${bidWidth}%;"></div>
          <span class="depth-cell-text" style="color:${isMaxBidWall ? 'var(--green)' : 'var(--text-muted)'}; font-weight:${isMaxBidWall ? '800' : '600'};">${bidWallBadge}${bidQty}${bidCnt}</span>
        </td>
        <td class="depth-row-td-bid ${isMaxBidWall ? 'td-wall-bid-price' : ''}"><span class="depth-cell-text" dir="ltr">${bidPrice}</span></td>
        <td class="depth-row-td-ask ${isMaxAskWall ? 'td-wall-ask-price' : ''}"><span class="depth-cell-text" dir="ltr">${askPrice}</span></td>
        <td class="${isMaxAskWall ? 'td-wall-ask' : ''}" style="position:relative;">
          <div class="depth-bar-ask-bg ${isMaxAskWall ? 'bar-wall-ask' : ''}" style="width:${askWidth}%;"></div>
          <span class="depth-cell-text" style="color:${isMaxAskWall ? 'var(--red)' : 'var(--text-muted)'}; font-weight:${isMaxAskWall ? '800' : '600'};">${askQty}${askCnt}${askWallBadge}</span>
        </td>
      </tr>
    `;
  }
  if (tbody) tbody.innerHTML = html;
}

let lastTradesList = [];
let lastTradesSymbol = '';
let lastTradesTotalCount = 0;
let lastRenderedTradesSig = '';

function toggleAuctionDetailsDrawer(forceState) {
  const drawer = document.getElementById('auctionDetailsDrawer');
  const arrow = document.getElementById('auctionDrawerArrow');
  if (!drawer) return;
  const isHidden = drawer.classList.contains('hidden') || drawer.style.display === 'none';
  const shouldOpen = (typeof forceState === 'boolean') ? forceState : isHidden;
  if (shouldOpen) {
    drawer.classList.remove('hidden');
    drawer.style.display = 'block';
    if (arrow) arrow.innerText = '▲';
  } else {
    drawer.classList.add('hidden');
    drawer.style.display = 'none';
    if (arrow) arrow.innerText = '▼';
  }
}

function updateLivePaceBadge(tradesInput) {
  const badge = document.getElementById('proPaceBadge');
  if (!badge) return;
  const list = Array.isArray(tradesInput) && tradesInput.length ? tradesInput : lastTradesList;
  if (!list || !list.length) {
    badge.className = 'pro-pace-badge pace-calm';
    badge.innerText = 'هادئ';
    return;
  }
  const nowMs = Date.now();
  let recent60s = 0;
  let recentValue = 0;
  for (let i = 0; i < Math.min(list.length, 40); i++) {
    const t = list[i];
    const tMs = Number(t.time || 0) > 1e11 ? Number(t.time) : Number(t.time || 0) * 1000;
    if (tMs > 0 && (nowMs - tMs) <= 90000) {
      recent60s++;
      recentValue += Number(t.value || (Number(t.price || 0) * Number(t.qty || 0)) || 0);
    }
  }
  if (recent60s >= 8 || recentValue >= 500000) {
    badge.className = 'pro-pace-badge pace-hot';
    badge.innerText = '🔥 تنفيذ نشط';
  } else if (recent60s >= 3 || list.length >= 25) {
    badge.className = 'pro-pace-badge pace-active';
    badge.innerText = '⚡ سيولة نشطة';
  } else {
    badge.className = 'pro-pace-badge pace-calm';
    badge.innerText = 'هادئ';
  }
}

function renderTradesTape(trades, streamSource = null, fallbackReason = null, totalCountOverride = null, freshness = null) {
  const countBadge = document.getElementById('tradesBadgeCount');
  const dotEl = document.getElementById('tapeStreamSourceDot');
  const isYounit = streamSource === 'YOUNIT_LIVE';
  if (dotEl && streamSource !== null) {
    if (freshness && freshness.isStale) {
      const ageSec = Math.round(Number(freshness.ageMs || 0) / 1000);
      dotEl.className = 'tape-src-micro-pill src-stale';
      dotEl.title = `بيانات متأخرة منذ ${ageSec} ثانية`;
      dotEl.innerHTML = `<span class="dot-warn"></span>متأخر ${ageSec}ث`;
    } else {
      dotEl.className = `tape-src-micro-pill ${isYounit ? 'src-live' : 'src-fallback'}`;
      dotEl.title = isYounit ? 'بث Younit فوري (0ms)' : (fallbackReason || 'بث Halan V39 الاحتياطي');
      dotEl.innerHTML = isYounit ? '<span class="dot-pulse"></span>0ms' : '<span class="dot-warn"></span>V39';
    }
  }

  // إذا كانت البيانات القادمة غير صالحة أو فارغة بينما لدينا صفقات معروضة بالفعل لنفس السهم، نحافظ عليها بثبات
  if (!Array.isArray(trades) || trades.length === 0) {
    if (!lastTradesList.length) {
      if (countBadge) countBadge.innerText = '0';
      const tbody = document.getElementById('tradesGridBody');
      if (tbody) {
        const note = fallbackReason ? `<div style="font-size:10.5px; color:#94a3b8; margin-top:4px;">(${escapeHtml(fallbackReason)})</div>` : '<div style="font-size:10.5px; color:#94a3b8; margin-top:4px;">(تظهر الصفقات أثناء الجلسة 10:00 ص – 02:30 م عند توفر توكن حالا أو بث Younit)</div>';
        tbody.innerHTML = `<tr><td colspan="4" class="empty-depth">لا توجد صفقات منفذة مسجلة حالياً${note}</td></tr>`;
      }
    }
    return;
  }

  if (trades._sortedDesc) {
    lastTradesList = trades;
  } else {
    lastTradesList = trades.length > 1 ? [...trades].sort(compareTradesDescClient) : trades;
    lastTradesList._sortedDesc = true;
  }
  const displayTotal = Math.max(Number(totalCountOverride || 0), lastTradesList.length);
  if (countBadge) {
    countBadge.innerText = formatEnIntClient(displayTotal);
  }

  const tbody = document.getElementById('tradesGridBody');
  if (!tbody) return;

  const visibleTrades = lastTradesList;

  // بصمة O(1) سريعة تمنع بناء نصوص ضخمة عند عرض كامل صفقات الجلسة
  const _mkKey = (t) => t ? `${t.orderNumber || ''}_${t.time}_${t.price}_${t.qty}_${t.type}` : '';
  const _headSig = visibleTrades.slice(0, 5).map(_mkKey).join('|');
  const _tailSig = visibleTrades.length > 5 ? _mkKey(visibleTrades[visibleTrades.length - 1]) : '';
  const sig = `${displayTotal}:${lastTradesList.length}:${_headSig}:${_tailSig}`;
  if (sig === lastRenderedTradesSig) {
    return;
  }
  lastRenderedTradesSig = sig;

  // تفعيل التحديث اللحظي صفقة بصفقة في O(k) بإدراج الصفقات الجديدة في أعلى الجدول دون إعادة بناء DOM الكامل
  const firstRow = tbody.firstElementChild;
  if (firstRow && firstRow.hasAttribute('data-trade-id')) {
    const anchorIds = new Set();
    let ptr = firstRow;
    for (let k = 0; k < 5 && ptr; k++) {
      const aid = ptr.getAttribute('data-trade-id');
      if (aid) anchorIds.add(aid);
      ptr = ptr.nextElementSibling;
    }
    const newItems = [];
    let matchedAnchor = false;
    const scanLimit = Math.min(visibleTrades.length, 60);
    for (let i = 0; i < scanLimit; i++) {
      const t = visibleTrades[i];
      const tid = _mkKey(t);
      if (anchorIds.has(tid)) {
        matchedAnchor = true;
        break;
      }
      newItems.push({ trade: t, tid });
    }
    if (matchedAnchor && newItems.length > 0) {
      const fragment = document.createDocumentFragment();
      for (const { trade: t, tid } of newItems) {
        let timeStr = t.timeStr;
        if (!timeStr) {
          const d = new Date(Number(t.time));
          timeStr = d.toLocaleTimeString('en-GB', {
            timeZone: 'Africa/Cairo',
            hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit'
          });
        }
        const isBuy = String(t.type || '').toUpperCase() === 'BUY';
        const execColorClass = isBuy ? 'exec-buy' : 'exec-sell';
        const flashClass = isBuy ? 'trade-flash-buy' : 'trade-flash-sell';
        const isWhaleTrade = (Number(t.qty || 0) >= 25000 || Number(t.value || (t.price * t.qty)) >= 500000);
        const whaleBadge = isWhaleTrade ? `<span class="trade-whale-badge" title="صفقة مؤسسية كبرى (حجم > 25 ألف أو قيمة > 500 ألف ج.م)">🐋</span> ` : '';
        const formattedQty = formatEnIntClient(t.qty || 0);
        const formattedVal = formatEnValClient(t.value || (t.price * t.qty));
        const safeTimeStr = escapeHtml(timeStr || '--');
        const tr = document.createElement('tr');
        tr.className = `${execColorClass} ${flashClass}${isWhaleTrade ? ' row-whale-trade' : ''}`;
        tr.setAttribute('data-trade-id', tid);
        tr.innerHTML = `
          <td class="trade-cell-time">${safeTimeStr}</td>
          <td class="trade-cell-price ${execColorClass}"><strong>${formatPriceDecimalsClient(t.price)}</strong></td>
          <td class="trade-cell-qty">${whaleBadge}${formattedQty}</td>
          <td class="trade-cell-val">${formattedVal}</td>
        `;
        fragment.appendChild(tr);
      }
      tbody.insertBefore(fragment, tbody.firstChild);
      window._tradesDomRenderedCount = Number(window._tradesDomRenderedCount || 0) + newItems.length;
      while (tbody.children.length > 6000) {
        tbody.removeChild(tbody.lastChild);
      }
      return;
    }
  }

  if (window._tradesChunkRafId) {
    cancelAnimationFrame(window._tradesChunkRafId);
    window._tradesChunkRafId = null;
  }

  const buildTradeRowHtml = (t) => {
    const tid = `${t.orderNumber || ''}_${t.time}_${t.price}_${t.qty}_${t.type}`;
    let timeStr = t.timeStr;
    if (!timeStr) {
      const d = new Date(Number(t.time));
      timeStr = d.toLocaleTimeString('en-GB', {
        timeZone: 'Africa/Cairo',
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    }

    const isBuy = String(t.type || '').toUpperCase() === 'BUY';
    const execColorClass = isBuy ? 'exec-buy' : 'exec-sell';
    const isWhaleTrade = (Number(t.qty || 0) >= 25000 || Number(t.value || (t.price * t.qty)) >= 500000);
    const whaleBadge = isWhaleTrade ? `<span class="trade-whale-badge" title="صفقة مؤسسية كبرى (حجم > 25 ألف أو قيمة > 500 ألف ج.م)">🐋</span> ` : '';

    const formattedQty = formatEnIntClient(t.qty || 0);
    const formattedVal = formatEnValClient(t.value || (t.price * t.qty));

    return `
      <tr class="${execColorClass}${isWhaleTrade ? ' row-whale-trade' : ''}" data-trade-id="${escapeHtml(tid)}">
        <td class="trade-cell-time">${escapeHtml(timeStr || '--')}</td>
        <td class="trade-cell-price ${execColorClass}"><strong>${formatPriceDecimalsClient(t.price)}</strong></td>
        <td class="trade-cell-qty">${whaleBadge}${formattedQty}</td>
        <td class="trade-cell-val">${formattedVal}</td>
      </tr>
    `;
  };

  const INITIAL_DOM_TRADES = 150;
  tbody.innerHTML = visibleTrades.slice(0, INITIAL_DOM_TRADES).map(buildTradeRowHtml).join('');
  window._tradesDomRenderedCount = Math.min(INITIAL_DOM_TRADES, visibleTrades.length);

  const tradesWrap = document.getElementById('tradesTableWrapper');
  if (tradesWrap && !tradesWrap._hasLazyTradesScroll) {
    tradesWrap._hasLazyTradesScroll = true;
    tradesWrap.addEventListener('scroll', () => {
      const rendered = Number(window._tradesDomRenderedCount || 0);
      if (rendered >= lastTradesList.length) return;
      if (tradesWrap.scrollTop + tradesWrap.clientHeight >= tradesWrap.scrollHeight - 220) {
        const nextEnd = Math.min(lastTradesList.length, rendered + 150);
        const chunkHtml = lastTradesList.slice(rendered, nextEnd).map(buildTradeRowHtml).join('');
        if (chunkHtml) {
          const tb = document.getElementById('tradesGridBody');
          if (tb) tb.insertAdjacentHTML('beforeend', chunkHtml);
        }
        window._tradesDomRenderedCount = nextEnd;
      }
    }, { passive: true });
  }
}

function renderAuctionIEP(depthData) {
  const iep = depthData.iep || {};
  const priceEls = [document.getElementById('iepMainPrice'), document.getElementById('dock_iepMainPrice')].filter(Boolean);
  const diffEls = [document.getElementById('iepDiff'), document.getElementById('dock_iepDiff')].filter(Boolean);
  const volEls = [document.getElementById('astatVol'), document.getElementById('dock_astatVol')].filter(Boolean);
  const imbEls = [document.getElementById('astatImbalance'), document.getElementById('dock_astatImbalance')].filter(Boolean);
  const clockEls = [document.getElementById('auctionClockDisplay'), document.getElementById('dock_auctionClockDisplay')].filter(Boolean);
  const tagEls = [document.getElementById('auctionPhaseTag'), document.getElementById('dock_auctionPhaseTag')].filter(Boolean);

  const cairoNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Africa/Cairo' }));
  const timeStr = `${String(cairoNow.getHours()).padStart(2,'0')}:${String(cairoNow.getMinutes()).padStart(2,'0')}:${String(cairoNow.getSeconds()).padStart(2,'0')}`;
  clockEls.forEach(el => { el.innerText = timeStr; });

  const isMobile = window.innerWidth <= 768;
  const currentMinutes = cairoNow.getHours() * 60 + cairoNow.getMinutes();
  let phaseName = isMobile ? 'الجلسة العادية' : 'وضع الجلسة: الجلسة العادية';
  if (currentMinutes >= 540 && currentMinutes < 600) { // 9:00 - 10:00
    phaseName = isMobile ? 'مزاد الافتتاح' : 'وضع الجلسة: مزاد ما قبل الافتتاح (Pre-Open)';
  } else if (currentMinutes >= 855 && currentMinutes <= 870) { // 14:15 - 14:30
    phaseName = isMobile ? 'مزاد الإغلاق' : 'وضع الجلسة: مزاد الإغلاق الرسمي (Closing Auction)';
  } else if (currentMinutes > 870 || currentMinutes < 540) {
    phaseName = isMobile ? 'خارج الجلسة' : 'وضع الجلسة: خارج أوقات التداول';
  }
  tagEls.forEach(el => { el.innerText = phaseName; });

  const iepP = Number(iep.iepPrice || 0);
  priceEls.forEach(el => {
    el.innerText = iepP > 0 ? formatPriceDecimalsClient(iepP) + ' ج.م' : '--';
  });

  const cleanSym = (depthData.symbol || currentChartSymbol || '').replace(/^EGX:/i, '').trim().toUpperCase();
  const st = allStocks.find(s => (s.symbol || '').replace(/^EGX:/i, '').toUpperCase() === cleanSym);
  const refP = st && st.price > 0 ? Number(st.price) : 0;
  const hasDiff = iepP > 0 && refP > 0 && Math.abs(iepP - refP) >= 0.01;
  const pct = hasDiff ? (((iepP - refP) / refP) * 100).toFixed(2) : '0.00';
  const isUp = iepP >= refP;

  diffEls.forEach(diffEl => {
    if (hasDiff) {
      diffEl.style.display = 'inline-block';
      diffEl.style.color = isUp ? 'var(--green)' : 'var(--red)';
      diffEl.innerText = `(${isUp ? '+' : ''}${pct}%)`;
    } else {
      diffEl.innerText = '';
      diffEl.style.display = 'none';
    }
  });

  volEls.forEach(volEl => {
    volEl.innerText = Number(iep.iepVolume || 0).toLocaleString() + ' سهم';
  });

  const imb = Number(iep.imbalance || 0);
  imbEls.forEach(imbEl => {
    const isDock = imbEl.id.startsWith('dock_');
    const mobileFmt = isMobile && !isDock;
    if (imb > 0) {
      imbEl.innerHTML = mobileFmt
        ? `<span style="color:var(--green);">طلب +${imb.toLocaleString()}</span>`
        : `<span style="color:var(--green);">فائض طلب: +${imb.toLocaleString()}</span>`;
    } else if (imb < 0) {
      imbEl.innerHTML = mobileFmt
        ? `<span style="color:var(--red);">عرض ${imb.toLocaleString()}</span>`
        : `<span style="color:var(--red);">فائض عرض: ${imb.toLocaleString()}</span>`;
    } else {
      imbEl.innerText = mobileFmt ? 'متعادل' : 'توازن تام (متعادل)';
    }
  });
}

function detectOrderFlowChanges(depthData, sym = '') {
  const cleanSym = sym || (depthData && depthData.symbol) || currentChartSymbol.replace(/^EGX:/i, '').trim();
  const rawBids = depthData.rawBids || [];
  const rawAsks = depthData.rawAsks || [];
  if (!rawBids.length && !rawAsks.length) return;

  const currentOrders = new Map();
  rawBids.forEach(b => { if (b.orderNumber) currentOrders.set(b.orderNumber, { price: b.price, qty: b.qty, isBid: true }); });
  rawAsks.forEach(a => { if (a.orderNumber) currentOrders.set(a.orderNumber, { price: a.price, qty: a.qty, isBid: false }); });

  if (prevOrdersSymbol === cleanSym && prevOrdersMap.size > 0) {
    const cairoNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Africa/Cairo' }));
    const timeStr = `${String(cairoNow.getHours()).padStart(2,'0')}:${String(cairoNow.getMinutes()).padStart(2,'0')}:${String(cairoNow.getSeconds()).padStart(2,'0')}`;

    for (const [orderNum, oldOrd] of prevOrdersMap.entries()) {
      if (!currentOrders.has(orderNum) && oldOrd.qty >= 10000) {
        addRadarLog(timeStr, `⚠️ سحب أمر ${oldOrd.isBid ? 'شراء' : 'بيع'}: ${Number(oldOrd.qty).toLocaleString()} سهم بسعر ${oldOrd.price} ج.م`);
      }
    }

    for (const [orderNum, newOrd] of currentOrders.entries()) {
      if (!prevOrdersMap.has(orderNum) && newOrd.qty >= 20000) {
        addRadarLog(timeStr, `⚡ ضخ جديد: أمر ${newOrd.isBid ? 'طلب' : 'عرض'} بقيمة ${Number(newOrd.qty).toLocaleString()} سهم بسعر ${newOrd.price} ج.م`);
      }
    }
  }

  prevOrdersSymbol = cleanSym;
  prevOrdersMap = currentOrders;
}

function addRadarLog(time, msg) {
  const container = document.getElementById('auctionRadarLogs');
  if (!container) return;
  const item = document.createElement('div');
  item.className = 'radar-log-item';
  item.innerHTML = `<span class="rlog-time">${escapeHtml(time)}</span> <span class="rlog-msg">${escapeHtml(msg)}</span>`;
  container.insertBefore(item, container.firstChild);
  if (container.children.length > 20) container.removeChild(container.lastChild);
}

// ========================================================
// 12. نظام التنبيهات الذكية والرنين الصوتي المدمج (Web Audio API)
// ========================================================
function playAlertChime() {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    if (!alertAudioCtx) alertAudioCtx = new AudioContext();
    if (alertAudioCtx.state === 'suspended') {
      alertAudioCtx.resume();
    }
    const now = alertAudioCtx.currentTime;

    const osc1 = alertAudioCtx.createOscillator();
    const gain1 = alertAudioCtx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(587.33, now); // D5
    gain1.gain.setValueAtTime(0.15, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc1.connect(gain1);
    gain1.connect(alertAudioCtx.destination);
    osc1.start(now);
    osc1.stop(now + 0.35);

    const osc2 = alertAudioCtx.createOscillator();
    const gain2 = alertAudioCtx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(880, now + 0.12); // A5
    gain2.gain.setValueAtTime(0.18, now + 0.12);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
    osc2.connect(gain2);
    gain2.connect(alertAudioCtx.destination);
    osc2.start(now + 0.12);
    osc2.stop(now + 0.6);
  } catch (e) {
    console.warn('Audio chime error:', e);
  }
}

function playTestAlertSound() {
  playAlertChime();
}

function openAlertModal(sym, curPrice) {
  const symInput = document.getElementById('alertSymbolInput');
  const priceInput = document.getElementById('alertPriceInput');
  if (symInput) symInput.value = sym;
  if (priceInput) priceInput.value = curPrice ? Number(curPrice).toFixed(2) : '';
  document.getElementById('targetAlertModal').classList.remove('hidden');
}

function closeAlertModal() {
  document.getElementById('targetAlertModal').classList.add('hidden');
}

function saveTargetAlert() {
  const sym = document.getElementById('alertSymbolInput').value;
  const cond = document.getElementById('alertCondition').value;
  const target = parseFloat(document.getElementById('alertPriceInput').value);
  if (!target || isNaN(target)) {
    alert('يرجى إدخال سعر مستهدف صحيح');
    return;
  }
  activeTargetAlerts.push({ id: Date.now(), symbol: sym, condition: cond, target: target, triggered: false });
  localStorage.setItem('egx_target_alerts', JSON.stringify(activeTargetAlerts));
  playAlertChime();
  closeAlertModal();

  // مزامنة خط التنبيه على الشارت فوراً
  if (currentChartEngine === 'custom') {
    const rawSymbol = currentChartSymbol.replace(/^EGX:/i, '');
    const stockAlerts = activeTargetAlerts.filter(a => a.symbol === rawSymbol && !a.triggered);
    CustomChartEngine.syncSymbolAlerts(stockAlerts);
  }

  alert(`✓ تم ضبط التنبيه لسهم ${sym} عند سعر ${target} ج.م`);
}

function checkTargetAlerts(sym, price) {
  activeTargetAlerts.forEach(a => {
    if (a.symbol === sym && !a.triggered) {
      if ((a.condition === 'above' && price >= a.target) || (a.condition === 'below' && price <= a.target)) {
        a.triggered = true;
        localStorage.setItem('egx_target_alerts', JSON.stringify(activeTargetAlerts));
        playAlertChime();
        document.body.classList.add('flash-up');
        setTimeout(() => document.body.classList.remove('flash-up'), 1500);

        if (currentChartEngine === 'custom') {
          CustomChartEngine.removePriceAlert(a.target);
        }

        alert(`🚨 تنبيه سعري لسهم ${sym}: وصل السعر إلى ${price.toFixed(2)} ج.م (المستهدف: ${a.target})`);
      }
    }
  });
}

// ========================================================




// ==========================================================================
// ربط خانة البحث المدمجة في الشريط العلوي للشارت
// ==========================================================================
function setupChartBarSearch() {
  const input = document.getElementById('chartBarSearchInput');
  const dropdown = document.getElementById('chartBarSearchDropdown');
  if (!input || !dropdown) return;

  function renderDropdown(items) {
    if (!items.length) {
      dropdown.innerHTML = '<div class="cbs-no-results">لا توجد نتائج</div>';
      dropdown.classList.remove('hidden');
      return;
    }
    dropdown.innerHTML = items.slice(0, 20).map(s => {
      const clean = cleanSymbol(s.cleanSymbol || s.symbol);
      const isUp = Number(s.change) > 0;
      const clr = isUp ? 'var(--color-bid)' : (Number(s.change) < 0 ? 'var(--color-ask)' : 'var(--text-muted)');
      const displayName = s.nameAr || s.name || clean;
      return `
        <div class="cbs-item" onclick="onSelectFromChartBar('${escapeJsAttr(clean)}')">
          <span class="cbs-sym" dir="ltr">${escapeHtml(clean)}</span>
          <span class="cbs-name">${escapeHtml(displayName)}</span>
          <span class="cbs-price" dir="ltr" style="color:${clr}; font-family:var(--font-mono);">${Number(s.price || 0).toFixed(2)}</span>
        </div>
      `;
    }).join('');
    dropdown.classList.remove('hidden');
  }

  input.addEventListener('focus', () => {
    input.select();
    renderDropdown(getSearchableUniverse());
  });

  input.addEventListener('input', (e) => {
    const q = (e.target.value || '').trim().toLowerCase();
    const universe = getSearchableUniverse();
    if (!q) {
      renderDropdown(universe);
      return;
    }
    const filtered = universe.filter(s => {
      const sym = cleanSymbol(s.cleanSymbol || s.symbol).toLowerCase();
      const nameAr = (s.nameAr || s.name || '').toLowerCase();
      const nameEn = (s.nameEn || '').toLowerCase();
      const isin = (s.isin || '').toLowerCase();
      const sec = (s.sector || '').toLowerCase();
      return sym.includes(q) || nameAr.includes(q) || nameEn.includes(q) || isin.includes(q) || sec.includes(q);
    });
    renderDropdown(filtered);
  });

  document.addEventListener('click', (e) => {
    if (!input.contains(e.target) && !dropdown.contains(e.target)) {
      dropdown.classList.add('hidden');
    }
  });
}

function onSelectFromChartBar(symbol) {
  const dropdown = document.getElementById('chartBarSearchDropdown');
  if (dropdown) dropdown.classList.add('hidden');
  selectStockForChart(symbol);
}

function syncChartSymbolLabels(symbol) {
  const clean = cleanSymbol(symbol || currentChartSymbol);
  const symEl = document.getElementById('proPanelSymbol');
  if (symEl) symEl.innerText = clean;
  const mstEl = document.getElementById('mstSymbol');
  if (mstEl) mstEl.innerText = clean;
  const modalLbl = document.getElementById('modalStockLabel');
  if (modalLbl) modalLbl.innerText = clean;
  updateChartBarInputValue(clean);
}

// تحديث اسم السهم في خانة البحث العلوية عند تغيير السهم (مختصر للموبايل ومفصل للكمبيوتر)
function updateChartBarInputValue(symbol) {
  const input = document.getElementById('chartBarSearchInput');
  if (!input) return;
  if (document.activeElement === input) return;
  const clean = cleanSymbol(symbol || currentChartSymbol);
  const isMobile = window.innerWidth <= 768;
  const stock = findStockMetaClient(clean);
  if (isMobile) {
    input.value = clean;
  } else {
    const stockName = stock ? (stock.nameAr || stock.name) : '';
    input.value = (stockName && stockName.toUpperCase() !== clean) ? `${clean} — ${stockName}` : clean;
  }
  input.scrollLeft = 0;
}


// ==========================================================================
// Phase 3: Quant Analysis Sync, VIP Chart Overlay, Stock DNA & Alpha Scanner
// ==========================================================================
let lastQuantAnalysis = null;

async function refreshQuantAnalysis() {
  const sym = (currentChartSymbol || 'COMI').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
  if (!sym || isIndexSymbol(sym)) {
    if (typeof CustomChartEngine !== 'undefined') {
      CustomChartEngine.setQuantOverlayData(null);
      CustomChartEngine.setTradeSetupOverlay(null);
    }
    return;
  }
  if (isFetchingQuant) return;
  isFetchingQuant = true;
  const reqSeq = symbolSwitchSeq;
  try {
    const res = await fetchWithTimeout(
      `/api/ai/quant-analysis?symbol=${encodeURIComponent(sym)}`,
      { signal: getSymbolSignal(), headers: getAuthHeaders() },
      14000
    ).then(r => (handleProtectedFetchStatus(r) ? r.json() : null)).catch(() => null);
    if (!res || !res.success || !res.analysis) return;

    const activeClean = (currentChartSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
    if (sym !== activeClean || reqSeq !== symbolSwitchSeq) return;

    const a = res.analysis;
    lastQuantAnalysis = a;
    const actSig = res.activeSignal || a.activeSignal || null;
    const gatePassed = !a.gate1 || a.gate1.gate1Passed !== false;
    const effectiveTs = (actSig || gatePassed) ? (a.tradeSetup || null) : null;

    if (typeof CustomChartEngine !== 'undefined') {
      CustomChartEngine.setQuantOverlayData(a);
      CustomChartEngine.setTradeSetupOverlay(effectiveTs);
    }

    const quantSig = `${sym}|${a.grade}|${a.score}|${a.verdict}|${gatePassed}|${actSig ? actSig.lifecycleStatus : ''}|${effectiveTs ? `${effectiveTs.entry}:${effectiveTs.sl}:${effectiveTs.trailingSl || effectiveTs.sl}:${effectiveTs.tp1}` : 'NONE'}|${a.orderFlow ? `${a.orderFlow.fillRatePct}:${a.orderFlow.spoofIndexPct}` : '0'}|${a.rvol || 1}|${(a.gate1 && Array.isArray(a.gate1.blockers) ? a.gate1.blockers.join(',') : '')}`;
    if (quantSig === lastQuantRenderSig) {
      return;
    }
    lastQuantRenderSig = quantSig;

    const gradeBadge = document.getElementById('aiGradeBadge');
    if (gradeBadge) {
      gradeBadge.innerText = `Grade ${a.grade} (${a.score}/100)`;
      gradeBadge.style.color = a.score >= 75 ? 'var(--green)' : (a.score <= 38 ? 'var(--red)' : 'var(--gold)');
    }

    const signalTextEl = document.getElementById('aiSignalText');
    if (signalTextEl) {
      const ts = effectiveTs;
      const lcState = actSig ? (actSig.lifecycleStatus || 'Active') : (ts ? (ts.lifecycleStatus || 'Active') : null);
      const stateLabels = {
        Active: '🟢 توصية نشطة (Active)',
        TP1: '✅ تحقق الهدف الأول (TP1 — الوقف عند الدخول)',
        TP2: '🏆 تحقق الهدف الثاني (TP2)',
        SL: '🛑 وقف الخسارة (SL)',
        Closed: '🏁 مغلقة (Closed)'
      };
      const stateBadgeHtml = lcState
        ? `<span class="ai-lifecycle-badge lc-${escapeHtml(String(lcState).toLowerCase())}">${escapeHtml(stateLabels[lcState] || lcState)}</span> `
        : '';
      const gateBadgeHtml = (!gatePassed && !actSig)
        ? `<span class="ai-signal-tag" style="background:#ef444420; color:#ef4444; border-color:#ef444450;">⛔ مرفوض من بوابة المخاطر</span> `
        : '';
      const horizonHtml = ts
        ? `<span class="ai-horizon-badge ${ts.isT0 ? 'is-t0' : 'is-swing'}">${escapeHtml(ts.horizonBadge || (ts.isT0 ? '⚡ مضاربة لحظية T+0 + قصير الأجل' : '📈 قصير الأجل (' + (ts.settlement || 'T+2') + ')'))}</span> `
        : '';
      const stopVal = (actSig && actSig.trailingSl) ? actSig.trailingSl : (ts ? ts.sl : '--');
      const setupTxt = ts
        ? ` | 🎯 دخول <b>${escapeHtml(ts.entry)}</b> • ${escapeHtml(ts.tp1Label || 'هدف 1')}: <b>${escapeHtml(ts.tp1)}</b> (+${escapeHtml(ts.netTp1Pct)}% صافي) • ${escapeHtml(ts.tp2Label || 'هدف 2')}: <b>${escapeHtml(ts.tp2)}</b> • وقف <b>${escapeHtml(stopVal)}</b>`
        : '';
      const rawReasons = (!gatePassed && !actSig && a.gate1 && Array.isArray(a.gate1.blockers) && a.gate1.blockers.length)
        ? a.gate1.blockers
        : ((a.reasons && a.reasons.length) ? a.reasons : (actSig && actSig.reasons ? actSig.reasons : []));
      const safeReasons = rawReasons.slice(0, 3).map(r => escapeHtml(r)).join(' • ');
      const tagColor = (!gatePassed && !actSig)
        ? '#ef4444'
        : ((a.signalAction === 'BUY' || actSig) ? '#10b981' : (a.signalAction === 'AVOID' ? '#ef4444' : '#38bdf8'));
      signalTextEl.innerHTML = `${stateBadgeHtml}${gateBadgeHtml}<span class="ai-signal-tag" style="background:${tagColor}20; color:${tagColor}; border-color:${tagColor}50;">${escapeHtml(a.verdict)} (${a.score}%)</span> ${horizonHtml}<span class="ai-signal-body">${safeReasons}${setupTxt}</span>`;
    }

    const flowEl = document.getElementById('tapeFlowStatus');
    if (flowEl) {
      const fillPct = a.orderFlow ? a.orderFlow.fillRatePct : 0;
      const spoofPct = a.orderFlow ? a.orderFlow.spoofIndexPct : 0;
      flowEl.innerHTML = `تنفيذ: <b>${fillPct}%</b> | سحب: <b>${spoofPct}%</b> | RVOL: <b>${a.rvol || 1}x</b>`;
    }
  } catch (e) {
    logThrottledPollWarn('QuantAnalysis', e);
  } finally {
    isFetchingQuant = false;
  }
}

function toggleChartTradeSetup() {
  if (typeof CustomChartEngine === 'undefined') return;
  const visible = CustomChartEngine.toggleTradeSetupOverlay();
  const btn = document.getElementById('btnToggleTradeOverlay');
  if (btn) btn.style.opacity = visible ? '1' : '0.5';
}

async function openStockDnaModal(targetSym = null) {
  dismissFloatingMenusAndTooltipsClient();
  const modal = document.getElementById('stockDnaModal');
  const body = document.getElementById('stockDnaBody');
  const title = document.getElementById('dnaModalTitle');
  const sym = (targetSym || currentChartSymbol || 'COMI').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
  if (!modal || !body) return;
  if (title) title.innerText = `بطاقة بصمة السهم — ${sym}`;
  modal.classList.remove('hidden');
  body.innerHTML = 'جاري تحليل السجل التاريخي وبصمة الميكر...';

  try {
    const rawRes = await fetchWithTimeout(`/api/ai/stock-dna?symbol=${encodeURIComponent(sym)}`, { headers: getAuthHeaders() }, 15000);
    if (!rawRes.ok) {
      body.innerHTML = '<div style="color:var(--red); text-align:center; padding:16px;">تعذر تحميل البصمة حالياً — يرجى المحاولة بعد قليل.</div>';
      return;
    }
    const res = await rawRes.json();
    const p = res.profile;
    if (!p) {
      body.innerHTML = '<div style="color:var(--text-muted); text-align:center; padding:20px;">لا تتوفر بيانات تاريخية كافية لهذا السهم بعد.</div>';
      return;
    }
    const validWindows = (p.topTimeWindows || []).filter(w => {
      const [h, m] = (w.window || '').split(':').map(Number);
      return h >= 10 && (h < 14 || (h === 14 && m <= 14));
    });
    const windowsHtml = validWindows.map(w => {
      const mv = Number(w.avgMovePct || 0);
      const mvStr = `${mv > 0 ? '+' : ''}${mv}`;
      return `<span class="ai-dock-btn" style="cursor:default;">نطاق <span dir="ltr">${escapeHtml(w.window)}</span> (صعود <span dir="ltr">${w.bullishPct}%</span> | متوسط <span dir="ltr">${mvStr}%</span>)</span>`;
    }).join(' ');
    const validScalp5m = (p.bestScalp5mWindows || []).filter(w => {
      const [h, m] = (w.window || '').split(':').map(Number);
      return h >= 10 && (h < 14 || (h === 14 && m <= 14));
    });
    const scalp5mHtml = validScalp5m.map(w => {
      const mv = Number(w.avgMovePct || 0);
      const mvStr = `${mv > 0 ? '+' : ''}${mv}`;
      return `<span class="ai-dock-btn" style="cursor:default;"><span dir="ltr">5m ${escapeHtml(w.window)}</span> (صعود <span dir="ltr">${w.bullishPct}%</span> | <span dir="ltr">${mvStr}%</span>)</span>`;
    }).join(' ');
    const tfChips = (Array.isArray(p.dataTimeframes) && p.dataTimeframes.length ? p.dataTimeframes : ['D'])
      .map(tf => `<span class="ai-dock-btn" style="cursor:default; padding:2px 7px; font-size:11px;" dir="ltr">${escapeHtml(tf)}</span>`)
      .join(' ');
    const dailyValM = p.avgDailyValueEgp > 0 ? `${(Number(p.avgDailyValueEgp) / 1e6).toFixed(2)} م.ج` : '--';

    body.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:12px; padding-bottom:8px; border-bottom:1px solid var(--border); font-size:12px; color:var(--text-muted);">
        <span>آخر جلسة محللة: <b style="color:var(--text);" dir="ltr">${escapeHtml(p.lastSessionDate || '--')}</b></span>
        <span style="display:inline-flex; align-items:center; gap:5px; flex-wrap:wrap;">الفريمات المغذية: ${tfChips}</span>
      </div>
      <div class="dna-grid">
        <div class="dna-stat-card"><div class="dna-stat-lbl">جلسات محللة</div><div class="dna-stat-val" dir="ltr">${p.sessionsAnalyzed || 0}${p.intradaySessionsAnalyzed ? ` (${p.intradaySessionsAnalyzed})` : ''}</div></div>
        <div class="dna-stat-card"><div class="dna-stat-lbl">متوسط المدى ATR%</div><div class="dna-stat-val" dir="ltr">${p.dailyAtrPct || 0}%</div></div>
        <div class="dna-stat-card"><div class="dna-stat-lbl">النفضة الصباحية</div><div class="dna-stat-val" dir="ltr">${p.morningShakeoutRatePct || 0}%</div></div>
        <div class="dna-stat-card"><div class="dna-stat-lbl">اندفاع قبل الإغلاق</div><div class="dna-stat-val" dir="ltr">${p.preCloseSurgeRatePct || 0}%</div></div>
        <div class="dna-stat-card"><div class="dna-stat-lbl">احترام خط VWAP</div><div class="dna-stat-val" dir="ltr">${p.vwapRespectPct || 0}%</div></div>
        <div class="dna-stat-card"><div class="dna-stat-lbl">اختراق الافتتاح 15د</div><div class="dna-stat-val" dir="ltr">${p.opening15mBreakoutWinPct || 0}%</div></div>
        <div class="dna-stat-card"><div class="dna-stat-lbl">تذبذب شمعة 5د</div><div class="dna-stat-val" dir="ltr">${p.avg5mRangePct || 0}%</div></div>
        <div class="dna-stat-card"><div class="dna-stat-lbl">متوسط قيمة التداول</div><div class="dna-stat-val">${dailyValM}</div></div>
      </div>
      <div style="margin-bottom:12px;">
        <div style="font-size:12px; font-weight:700; margin-bottom:6px; color:var(--gold);">نوافذ اندفاع الميكر (15د):</div>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">${windowsHtml || 'قيد التجميع...'}</div>
      </div>
      ${scalp5mHtml ? `
      <div style="margin-bottom:12px;">
        <div style="font-size:12px; font-weight:700; margin-bottom:6px; color:var(--accent);">أفضل نوافذ السكالبينج السريعة (5د):</div>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">${scalp5mHtml}</div>
      </div>` : ''}
      <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; font-size:12px; color:var(--text-muted);">
        <span>متوسط حجم الجلسة (20 يوم): <b dir="ltr">${Number(p.avgSessionVolume || 0).toLocaleString()}</b> سهم</span>
        <span>سجل حركة الأوامر المؤرشف: <b dir="ltr">${(p.orderFlowHistory || []).length}</b> جلسات</span>
      </div>
    `;
  } catch (e) {
    body.innerHTML = '<div style="color:var(--red);">تعذر تحميل البصمة.</div>';
  }
}

function closeStockDnaModal() {
  const modal = document.getElementById('stockDnaModal');
  if (modal) modal.classList.add('hidden');
}

async function openAlphaScannerModal() {
  dismissFloatingMenusAndTooltipsClient();
  const modal = document.getElementById('alphaScannerModal');
  if (modal) modal.classList.remove('hidden');
  await refreshAlphaScanner(false);
}

function closeAlphaScannerModal() {
  const modal = document.getElementById('alphaScannerModal');
  if (modal) modal.classList.add('hidden');
}

let _alphaScannerFilter = 'all';
let _alphaScannerLastPayload = null;

function setAlphaScannerFilter(filterKey = 'all') {
  const allowed = ['all', 'qualified', 't0', 'active'];
  _alphaScannerFilter = allowed.includes(filterKey) ? filterKey : 'all';
  document.querySelectorAll('#alphaFilterBar .alpha-filter-btn').forEach(btn => {
    const isAct = btn.getAttribute('data-alpha-filter') === _alphaScannerFilter;
    btn.classList.toggle('is-active', isAct);
    btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
  });
  renderAlphaScannerRows();
}

function renderAlphaScannerRows() {
  const body = document.getElementById('alphaScannerBody');
  const metaEl = document.getElementById('alphaScanMeta');
  if (!body) return;
  const payload = _alphaScannerLastPayload;
  const allOps = (payload && Array.isArray(payload.opportunities)) ? payload.opportunities : [];
  const filtered = allOps.filter(o => {
    const gatePassed = Boolean(o.gate1 && o.gate1.passed === true);
    const isT0 = Boolean(o.settlement === 'T0' || (o.tradeSetup && (o.tradeSetup.isT0 || String(o.tradeSetup.settlement || '').toUpperCase() === 'T0')));
    if (_alphaScannerFilter === 'qualified') return gatePassed && !o.activeSignal;
    if (_alphaScannerFilter === 't0') return isT0;
    if (_alphaScannerFilter === 'active') return Boolean(o.activeSignal);
    return true;
  });
  if (metaEl && payload) {
    const secs = payload.scanDurationMs != null ? `${(Number(payload.scanDurationMs) / 1000).toFixed(1)}s` : '';
    metaEl.textContent = secs ? `${filtered.length}/${allOps.length} | ${secs}` : `${filtered.length}/${allOps.length}`;
  }
  if (!allOps.length) {
    body.innerHTML = '<div style="color:var(--text-muted); text-align:center; padding:20px;">لا توجد أسهم مرصودة في الجلسة حالياً — افتح أسهماً أو انتظر نبضة الجلسة.</div>';
    return;
  }
  if (!filtered.length) {
    body.innerHTML = '<div style="color:var(--text-muted); text-align:center; padding:18px;">لا توجد نتائج تطابق التصفية المختارة حالياً.</div>';
    return;
  }
  body.innerHTML = filtered.map(o => {
    const gateRejected = Boolean(o.gate1 && o.gate1.passed === false && !o.activeSignal);
    const clr = gateRejected
      ? 'var(--gold)'
      : (o.score >= 75 ? 'var(--green)' : (o.score <= 38 ? 'var(--red)' : 'var(--gold)'));
    const ts = !gateRejected ? o.tradeSetup : null;
    const isT0Trade = Boolean(ts && (ts.isT0 || String(ts.settlement || '').toUpperCase() === 'T0'));
    const cleanSettle = ts ? String(ts.settlement || (isT0Trade ? 'T0' : 'T2')).toUpperCase() : '';
    const settleLabel = cleanSettle === 'T0' ? 'T+0' : (cleanSettle === 'T1' ? 'T+1' : 'T+2');
    const hText = ts
      ? (isT0Trade ? 'لحظي T+0 + قصير الأجل' : `قصير الأجل (${settleLabel})`)
      : '';
    const hTag = ts ? `<span class="ai-horizon-badge ${isT0Trade ? 'is-t0' : 'is-swing'}" dir="rtl">${escapeHtml(hText)}</span>` : '';
    const activeBadge = o.activeSignal ? `<span class="ai-horizon-badge is-t0">صفقة مفتوحة</span>` : '';
    const rejectBadge = gateRejected ? `<span class="ai-horizon-badge alpha-reject-badge">مرفوض من بوابة المخاطر</span>` : '';
    const rejectReason = gateRejected && o.gate1 && Array.isArray(o.gate1.blockers) && o.gate1.blockers[0] ? o.gate1.blockers[0] : o.verdict;
    const tp1Lbl = ts ? (isT0Trade ? 'هدف أول (T+0)' : `هدف أول (${settleLabel})`) : 'هدف أول';
    const tp2Lbl = ts ? (isT0Trade ? 'هدف ممتد' : 'هدف ثانٍ') : 'هدف ثانٍ';
    const netTp1Num = ts ? Number(ts.netTp1Pct || 0) : 0;
    const netTp1Str = `${netTp1Num >= 0 ? '+' : ''}${netTp1Num.toFixed(2)}%`;
    const setupTxt = ts
      ? `دخول <b dir="ltr">${escapeHtml(ts.entry)}</b> | ${escapeHtml(tp1Lbl)}: <b dir="ltr">${escapeHtml(ts.tp1)}</b> <span dir="ltr">(${escapeHtml(netTp1Str)})</span> | ${escapeHtml(tp2Lbl)}: <b dir="ltr">${escapeHtml(ts.tp2)}</b>`
      : escapeHtml(rejectReason || '');
    const cleanAlphaSym = cleanSymbol(o.symbol);
    const isAlphaSel = cleanAlphaSym === normalizeHighlightSym(currentChartSymbol);
    const safeName = o.nameAr && o.nameAr !== o.symbol ? `<span class="alpha-sym-name">${escapeHtml(o.nameAr)}</span>` : '';
    const vwapPct = Number(o.dnaSummary?.vwapRespectPct || 0);
    const atrPct = Number(o.dnaSummary?.dailyAtrPct || 0);
    const dnaParts = [];
    if (atrPct > 0) dnaParts.push(`ATR ${atrPct.toFixed(1)}%`);
    if (vwapPct > 0) dnaParts.push(`VWAP ${vwapPct}%`);
    const dnaNote = (o.dnaSummary && o.dnaSummary.lastSessionDate && dnaParts.length)
      ? `<span class="alpha-dna-chip" dir="ltr">${escapeHtml(dnaParts.join(' · '))}</span>`
      : '';
    return `
      <div class="alpha-row ${isAlphaSel ? 'is-active-stock' : ''}" data-stock-symbol="${escapeJsAttr(cleanAlphaSym)}" onclick="closeAlphaScannerModal(); selectStockForChart('${escapeJsAttr(o.symbol)}')">
        <div class="alpha-row-main">
          <div class="alpha-row-head">
            <strong class="alpha-sym-code" dir="ltr">${escapeHtml(o.symbol)}</strong>
            ${safeName}
            ${activeBadge}${rejectBadge}${hTag}${dnaNote}
          </div>
          <div class="alpha-row-sub">${setupTxt}</div>
        </div>
        <div class="alpha-row-score" dir="ltr" style="color:${clr};">
          <span>Grade ${escapeHtml(o.grade)}</span>
          <span class="alpha-score-num">(${o.score}/100)</span>
        </div>
      </div>
    `;
  }).join('');
}

async function refreshAlphaScanner(forceRefresh = false) {
  const body = document.getElementById('alphaScannerBody');
  if (!body || _isRefreshingAlphaScanner) return;
  _isRefreshingAlphaScanner = true;
  const refreshBtn = document.getElementById('alphaScannerRefreshBtn');
  if (refreshBtn) refreshBtn.disabled = true;
  body.innerHTML = '<div style="color:var(--text-muted); text-align:center; padding:18px;">جاري مسح الأسهم النشطة وتقييم الفرص لحظياً...</div>';
  try {
    const url = forceRefresh ? '/api/ai/alpha-scanner?force=1' : '/api/ai/alpha-scanner';
    let abortAuthOrRate = false;
    const runScanFetch = async () => {
      const r = await fetchWithTimeout(url, { headers: getAuthHeaders() }, 18000);
      if (r && (r.status === 401 || r.status === 429)) {
        abortAuthOrRate = true;
        handleProtectedFetchStatus(r);
        return { _blockedStatus: r.status };
      }
      if (!r || !r.ok) {
        throw new Error(`HTTP_${r ? r.status : 'ERR'}`);
      }
      return await r.json();
    };
    let res = null;
    try {
      res = await runScanFetch();
    } catch (firstErr) {
      const isTimeoutErr = firstErr && (firstErr.name === 'AbortError' || /timeout|abort/i.test(String(firstErr.message || '')));
      if (!abortAuthOrRate && !isTimeoutErr) {
        res = await runScanFetch();
      } else {
        throw firstErr;
      }
    }
    if (res && res._blockedStatus) {
      body.innerHTML = res._blockedStatus === 401
        ? '<div style="color:var(--gold); text-align:center; padding:18px;">يرجى تأكيد الرقم السري (PIN) لإكمال المسح.</div>'
        : '<div style="color:var(--gold); text-align:center; padding:18px;">تم تجاوز حد الطلبات مؤقتاً — يرجى المحاولة بعد بضع ثوانٍ.</div>';
      return;
    }
    _alphaScannerLastPayload = res || { opportunities: [] };
    renderAlphaScannerRows();
  } catch (e) {
    body.innerHTML = '<div class="alpha-error-box">تعذر المسح حالياً. يرجى الضغط على «تحديث الآن» لإعادة المحاولة.</div>';
  } finally {
    _isRefreshingAlphaScanner = false;
    if (refreshBtn) refreshBtn.disabled = false;
  }
}

window.openStockDnaModal = openStockDnaModal;
window.closeStockDnaModal = closeStockDnaModal;
window.openAlphaScannerModal = openAlphaScannerModal;
window.closeAlphaScannerModal = closeAlphaScannerModal;
window.refreshAlphaScanner = refreshAlphaScanner;
window.setAlphaScannerFilter = setAlphaScannerFilter;
window.toggleChartTradeSetup = toggleChartTradeSetup;


// ==========================================================================
// Phase 4: AI Copilot Chat, Verified Track Record & Halan Token Update
// ==========================================================================
function openAiCopilotModal() {
  const modal = document.getElementById('aiCopilotModal');
  const title = document.getElementById('copilotTitle');
  const sym = (currentChartSymbol || 'COMI').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
  if (title) title.innerText = `🤖 المحلل الذكي المدمج — ${sym}`;
  if (modal) modal.classList.remove('hidden');
}

function closeAiCopilotModal() {
  const modal = document.getElementById('aiCopilotModal');
  if (modal) modal.classList.add('hidden');
}

function askCopilotPreset(q) {
  const inp = document.getElementById('copilotInput');
  if (inp) inp.value = q;
  sendCopilotMessage();
}

function formatCopilotMarkdown(rawText) {
  const safe = String(rawText || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return safe
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code style="background:rgba(56,189,248,0.14); color:#38bdf8; padding:1px 5px; border-radius:4px;">$1</code>')
    .replace(/\n{2,}/g, '<div style="height:8px;"></div>')
    .replace(/\n/g, '<br>');
}

async function sendCopilotMessage() {
  const inp = document.getElementById('copilotInput');
  const log = document.getElementById('copilotChatLog');
  if (!inp || !log) return;
  const msg = (inp.value || '').trim();
  if (!msg) return;

  const sym = (currentChartSymbol || 'COMI').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
  inp.value = '';

  const uDiv = document.createElement('div');
  uDiv.className = 'copilot-msg user';
  uDiv.textContent = msg;
  log.appendChild(uDiv);

  const bDiv = document.createElement('div');
  bDiv.className = 'copilot-msg bot';
  bDiv.textContent = 'جاري تحليل الشموع اللحظية ودفتر الأوامر والصفقات وبصمة السهم...';
  log.appendChild(bDiv);
  log.scrollTop = log.scrollHeight;

  try {
    const savedGemKey = localStorage.getItem('egx_gemini_api_key') || '';
    const rawRes = await fetchWithTimeout('/api/ai/chat', {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ symbol: sym, message: msg, mode: 'pro', geminiApiKey: savedGemKey })
    }, 25000);
    if (rawRes && (rawRes.status === 401 || rawRes.status === 429)) {
      handleProtectedFetchStatus(rawRes);
      bDiv.textContent = rawRes.status === 401
        ? 'يرجى تأكيد الرقم السري (PIN) للمتابعة.'
        : 'تم بلوغ الحد المؤقت للطلبات — حاول بعد بضع ثوانٍ.';
      log.scrollTop = log.scrollHeight;
      return;
    }
    const res = await rawRes.json();
    if (res && res.success) {
      const providerLabel = res.provider === 'coarena' ? 'Coarena Model API' : (res.geminiConnected ? 'Cloud AI' : 'Local Quant Engine');
      const safeModel = escapeHtml(res.model);
      const modelTag = res.geminiConnected
        ? `<span style="color:#10b981; font-weight:800; font-size:11px;">● متصـل بـ ${safeModel} (${providerLabel})</span>`
        : `<span style="color:#fbbf24; font-weight:800; font-size:11px;">⚡ ${safeModel}</span>`;

      let feedbackHtml = '';
      if (res.requestId) {
        const safeReqIdHtml = escapeHtml(res.requestId);
        const safeReqIdAttr = escapeJsAttr(res.requestId);
        feedbackHtml = `<div class="copilot-feedback-row" id="fb-${safeReqIdHtml}"><span class="copilot-feedback-lbl">تقييم دقة التحليل:</span><button type="button" class="copilot-fb-btn up" onclick="rateCopilotReply('${safeReqIdAttr}', 'up', this)" title="إجابة ممتازة ودقيقة">👍 دقيق</button><button type="button" class="copilot-fb-btn down" onclick="rateCopilotReply('${safeReqIdAttr}', 'down', this)" title="تحتاج مراجعة">👎 غير دقيق</button></div>`;
      }
      bDiv.innerHTML = `<div style="margin-bottom:6px;">${modelTag}</div><div style="line-height:1.75;">${formatCopilotMarkdown(res.answer || '')}</div>${feedbackHtml}`;
    } else {
      bDiv.textContent = 'تعذر الحصول على رد: ' + (res?.error || 'خطأ غير معروف');
    }
  } catch (e) {
    bDiv.textContent = 'تعذر الاتصال بالخادم.';
  }
  log.scrollTop = log.scrollHeight;
}

async function rateCopilotReply(requestId, rating, btn) {
  if (!requestId || !btn) return;
  const parent = btn.closest('.copilot-feedback-row');
  try {
    btn.disabled = true;
    const rawRes = await fetch('/api/ai/feedback', {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ requestId, rating })
    });
    if (!handleProtectedFetchStatus(rawRes)) {
      btn.disabled = false;
      return;
    }
    const res = await rawRes.json();
    if (res && (res.ok || res.success || res.status === 200)) {
      if (parent) {
        parent.innerHTML = `<span class="copilot-fb-success">✓ تم إرسال تقييمك بنجاح إلى Coarena (${rating === 'up' ? '👍 دقيق' : '👎 غير دقيق'})</span>`;
      }
    } else {
      btn.disabled = false;
    }
  } catch (e) {
    btn.disabled = false;
  }
}

async function openTrackRecordModal() {
  const modal = document.getElementById('trackRecordModal');
  const body = document.getElementById('trackRecordBody');
  if (!modal || !body) return;
  modal.classList.remove('hidden');
  body.innerHTML = 'جاري تحميل سجل التوصيات النشطة والتاريخية...';

  try {
    const res = await fetchWithTimeout('/api/ai/track-record', {}, 7000).then(r => r.json()).catch(() => fetchWithTimeout('/api/ai/track-record', {}, 7000).then(r => r.json()));
    const stateColors = {
      Active: '#38bdf8',
      TP1: '#10b981',
      TP2: '#22c55e',
      SL: '#ef4444',
      Closed: '#fbbf24'
    };
    const stateNames = {
      Active: '🟢 نشطة (Active)',
      TP1: '✅ هدف أول (TP1)',
      TP2: '🏆 هدف ثانٍ (TP2)',
      SL: '🛑 وقف خسارة (SL)',
      Closed: '🏁 مغلقة (Closed)'
    };

    const renderSigRow = (s) => {
      const lc = s.lifecycleStatus || (s.status === 'TP1_HIT' ? 'TP1' : (s.status === 'SL_HIT' ? 'SL' : 'Active'));
      const clr = stateColors[lc] || 'var(--gold)';
      const stLabel = escapeHtml(stateNames[lc] || lc);
      const hBadge = escapeHtml(s.horizonShort || (s.settlement === 'T0' ? '⚡ T+0 لحظي' : `📈 قصير الأجل (${s.settlement || 'T+2'})`));
      const reasonsTxt = Array.isArray(s.reasons) && s.reasons.length ? `<div style="font-size:10.5px; color:#94a3b8; margin-top:3px;">📋 الأسباب: ${s.reasons.slice(0, 3).map(r => escapeHtml(r)).join(' • ')}</div>` : '';
      const cleanSigSym = cleanSymbol(s.symbol);
      const isSigSel = cleanSigSym === normalizeHighlightSym(currentChartSymbol);
      return `<div class="alpha-row ${isSigSel ? 'is-active-stock' : ''}" data-stock-symbol="${escapeJsAttr(cleanSigSym)}" onclick="closeTrackRecordModal(); selectStockForChart('${escapeJsAttr(s.symbol)}')" style="cursor:pointer;">
        <div>
          <strong>${escapeHtml(s.symbol)}</strong>
          <span class="ai-horizon-badge" style="font-size:10px; padding:1px 6px;">${hBadge}</span>
          <span style="font-size:11px; color:var(--text-muted);">(${escapeHtml(s.grade)}) دخول <b>${escapeHtml(s.entry)}</b> → TP1: <b>${escapeHtml(s.tp1)}</b> | TP2: <b>${escapeHtml(s.tp2 || '--')}</b> | وقف: <b>${escapeHtml(s.trailingSl || s.sl)}</b></span>
          ${reasonsTxt}
        </div>
        <div style="color:${clr}; font-weight:800; font-size:12px; white-space:nowrap;">
          ${stLabel} ${s.pnlPct ? `(${s.pnlPct > 0 ? '+' : ''}${s.pnlPct}%)` : ''}
        </div>
      </div>`;
    };

    const allSigs = (res.signals || []).filter(s => s && s.symbol);
    const activeRows = allSigs.filter(s => (s.lifecycleStatus === 'Active' || s.lifecycleStatus === 'TP1' || s.status === 'OPEN' || s.status === 'TRAILING_BE')).map(renderSigRow).join('');
    const historyRows = allSigs.filter(s => !(s.lifecycleStatus === 'Active' || s.lifecycleStatus === 'TP1' || s.status === 'OPEN' || s.status === 'TRAILING_BE')).slice(0, 25).map(renderSigRow).join('');

    body.innerHTML = `
      <div class="dna-grid">
        <div class="dna-stat-card"><div class="dna-stat-lbl">التوصيات النشطة</div><div class="dna-stat-val" style="color:#38bdf8;">${res.activeCount || 0}</div></div>
        <div class="dna-stat-card"><div class="dna-stat-lbl">إجمالي التوصيات</div><div class="dna-stat-val">${res.totalSignals || 0}</div></div>
        <div class="dna-stat-card"><div class="dna-stat-lbl">نسبة النجاح Win Rate</div><div class="dna-stat-val" style="color:#10b981;">${res.winRatePct || 0}%</div></div>
        <div class="dna-stat-card"><div class="dna-stat-lbl">معامل الربح Profit Factor</div><div class="dna-stat-val" style="color:#fbbf24;">${res.profitFactor || 0}</div></div>
      </div>
      <div style="margin-bottom:12px;">
        <div style="font-size:12px; font-weight:800; color:#38bdf8; margin-bottom:6px;">🟢 التوصيات النشطة حالياً (ثابتة على الشارت حتى تحقق الهدف أو الوقف):</div>
        ${activeRows || '<div style="color:var(--text-muted); font-size:11.5px; padding:10px; background:rgba(255,255,255,0.02); border-radius:8px;">لا توجد توصيات نشطة مفتوحة حالياً.</div>'}
      </div>
      <div>
        <div style="font-size:12px; font-weight:800; color:#fbbf24; margin-bottom:6px;">📜 السجل التاريخي للتوصيات المكتملة:</div>
        ${historyRows || '<div style="color:var(--text-muted); font-size:11.5px; padding:10px; background:rgba(255,255,255,0.02); border-radius:8px;">لم تُغلق توصيات في السجل التاريخي بعد.</div>'}
      </div>
    `;
  } catch (e) {
    body.innerHTML = '<div style="color:var(--red);">تعذر تحميل سجل الأداء.</div>';
  }
}

function closeTrackRecordModal() {
  const modal = document.getElementById('trackRecordModal');
  if (modal) modal.classList.add('hidden');
}

function openHalanTokenModal() {
  return openYounitModal('halan');
}

function closeHalanTokenModal() {
  return closeYounitModal();
}

function switchConnTab(tab = 'younit') {
  const isHalan = tab === 'halan';
  const tYounit = document.getElementById('connTabYounit');
  const tHalan = document.getElementById('connTabHalan');
  const pYounit = document.getElementById('connPaneYounit');
  const pHalan = document.getElementById('connPaneHalan');
  if (tYounit) {
    tYounit.classList.toggle('is-active', !isHalan);
    tYounit.setAttribute('aria-selected', !isHalan ? 'true' : 'false');
  }
  if (tHalan) {
    tHalan.classList.toggle('is-active', isHalan);
    tHalan.setAttribute('aria-selected', isHalan ? 'true' : 'false');
  }
  if (pYounit) pYounit.classList.toggle('hidden', isHalan);
  if (pHalan) pHalan.classList.toggle('hidden', !isHalan);
}

function toggleYounitSecretVisibility() {
  const inp = document.getElementById('younitApiKeyInput');
  const btn = document.getElementById('btnToggleYounitSecret');
  if (!inp) return;
  const show = inp.type === 'password';
  inp.type = show ? 'text' : 'password';
  if (btn) btn.textContent = show ? '🙈' : '👁';
}

async function reconnectYounitNow() {
  const msgEl = document.getElementById('younitSaveMsg');
  if (msgEl) msgEl.innerHTML = '<span class="conn-msg-info">جاري إعادة الاتصال بخادم هيرميس...</span>';
  try {
    const res = await fetchWithTimeout('/api/younit/reconnect', {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' })
    }, 10000).then(r => r.json());
    if (res && res.success) {
      const mergedRes = {
        ...(lastYounitStatus || {}),
        ...res,
        halanStatus: res.halanStatus || lastYounitStatus?.halanStatus,
        renderSync: res.renderSync || lastYounitStatus?.renderSync
      };
      updateLiveStreamUI(mergedRes);
      if (msgEl) msgEl.innerHTML = `<span class="conn-msg-ok">${escapeHtml(res.message || 'تمت إعادة الاتصال')}</span>`;
      const box = document.getElementById('younitStatusBox');
      if (box) box.innerHTML = renderYounitStatusHtml(mergedRes);
    } else {
      if (msgEl) msgEl.innerHTML = `<span class="conn-msg-err">${escapeHtml(res?.message || 'تعذرت إعادة الاتصال')}</span>`;
    }
  } catch (_) {
    if (msgEl) msgEl.innerHTML = '<span class="conn-msg-err">خطأ في الاتصال بالخادم</span>';
  }
}

async function submitHalanTokenUpdate() {
  const inp = document.getElementById('halanTokenInput');
  const msg = document.getElementById('halanTokenMsg');
  const tok = (inp?.value || '').trim().replace(/^Bearer\s+/i, '').trim();
  if (!tok || tok.length < 20) {
    if (msg) msg.innerHTML = '<span class="conn-msg-err">يرجى لصق التوكن الصحيح أولاً</span>';
    return;
  }
  if (msg) msg.innerHTML = '<span class="conn-msg-info">جاري تفعيل توكن حالا ومزامنة الخزنة...</span>';
  try {
    const res = await fetchWithTimeout('/api/ai/update-halan-token', {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ accessToken: tok })
    }, 12000).then(r => r.json());
    if (res.success) {
      if (msg) msg.innerHTML = `<span class="conn-msg-ok">✓ ${escapeHtml(res.message || 'تم تفعيل التوكن بنجاح!')}</span>`;
      if (inp) inp.value = '';
      setTimeout(() => openYounitModal('halan'), 450);
    } else {
      if (msg) msg.innerHTML = `<span class="conn-msg-err">${escapeHtml(res.error || 'فشل التحديث')}</span>`;
    }
  } catch (e) {
    if (msg) msg.innerHTML = '<span class="conn-msg-err">خطأ في الاتصال بالخادم</span>';
  }
}

window.openAiCopilotModal = openAiCopilotModal;
window.closeAiCopilotModal = closeAiCopilotModal;
window.askCopilotPreset = askCopilotPreset;
window.sendCopilotMessage = sendCopilotMessage;
window.openTrackRecordModal = openTrackRecordModal;
window.closeTrackRecordModal = closeTrackRecordModal;
window.openHalanTokenModal = openHalanTokenModal;
window.closeHalanTokenModal = closeHalanTokenModal;
window.submitHalanTokenUpdate = submitHalanTokenUpdate;
window.switchConnTab = switchConnTab;
window.toggleYounitSecretVisibility = toggleYounitSecretVisibility;
window.reconnectYounitNow = reconnectYounitNow;


// ==========================================================================
// Phase 5: Hybrid Younit Live Stream Badge, Credentials Modal & Proactive Expiry Alerts
// ==========================================================================
let lastYounitStatus = null;
let dismissedYounitAlertKey = '';

function updateLiveStreamUI(status, fallbackReason = null) {
  if (!status) return;
  lastYounitStatus = status;
  const badge = document.getElementById('liveStreamBadge');
  if (badge) {
    const isYounit = status.activeStream === 'YOUNIT_LIVE';
    badge.classList.toggle('is-younit', isYounit);
    badge.classList.toggle('is-fallback', !isYounit);
    const txtEl = badge.querySelector('.lsb-text');
    if (txtEl) {
      txtEl.innerHTML = isYounit
        ? '<span class="lsb-desktop">Younit Live (0ms)</span><span class="lsb-mobile">⚡ 0ms</span>'
        : '<span class="lsb-desktop">Halan V39 (Fallback)</span><span class="lsb-mobile">🛡️ Halan</span>';
    }
    badge.title = isYounit
      ? 'متصل ببث هيرميس المباشر Younit Live (0ms)'
      : ('خط احتياطي تلقائي Halan V39: ' + (fallbackReason || status.lastError || 'في انتظار تفعيل Younit'));
  }

  const banner = document.getElementById('younitExpiryBanner');
  const bannerText = document.getElementById('younitExpiryText');
  const alert = status.alert;
  if (banner && bannerText && alert && (alert.level === 'WARNING' || alert.level === 'EXPIRED' || alert.level === 'ERROR')) {
    const alertKey = alert.level + '_' + (status.expiresAtMs || '');
    if (dismissedYounitAlertKey !== alertKey) {
      bannerText.textContent = alert.message;
      banner.classList.remove('hidden');
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const sentKey = 'egx_younit_web_notif_' + alertKey;
        if (!sessionStorage.getItem(sentKey)) {
          sessionStorage.setItem(sentKey, '1');
          try { new Notification('EGX PRO — تنبيه Younit API', { body: alert.message }); } catch (e) {}
        }
      }
    }
  } else if (banner && (!alert || alert.level === 'OK')) {
    banner.classList.add('hidden');
  }
}

function dismissYounitBanner() {
  const banner = document.getElementById('younitExpiryBanner');
  if (banner) banner.classList.add('hidden');
  if (lastYounitStatus && lastYounitStatus.alert) {
    dismissedYounitAlertKey = lastYounitStatus.alert.level + '_' + (lastYounitStatus.expiresAtMs || '');
  }
}

let younitRetryTimer = null;

function renderYounitStatusHtml(st, noticeHtml = '') {
  const isYounit = st.activeStream === 'YOUNIT_LIVE';
  const yExpStr = st.expiresAtMs ? new Date(st.expiresAtMs).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo' }) : 'غير محدد';
  const halan = st.halanStatus || {};
  const hExpStr = halan.expiresAtMs ? new Date(halan.expiresAtMs).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo' }) : null;
  const rSync = st.renderSync || {};

  const renderHintEl = document.getElementById('connRenderHint');
  if (renderHintEl) {
    if (rSync.configured) {
      renderHintEl.innerHTML = `<span class="conn-hint-ok">✓ مزامنة خزنة Render السحابية مفعّلة (<span dir="ltr">${escapeHtml(rSync.serviceIdMasked || '')}</span>) — أي تحديث هنا يثبت دائماً حتى بعد إعادة التشغيل.</span>`;
    } else {
      renderHintEl.innerHTML = `<span class="conn-hint-warn">ⓘ لتثبيت المفاتيح الأسبوعية تلقائياً على السحابة دون فتح لوحة Render: أضف <code dir="ltr">RENDER_API_KEY</code> و <code dir="ltr">RENDER_SERVICE_ID</code> مرة واحدة فقط في Render Environment.</span>`;
    }
  }

  return `
    <div class="conn-status-tile ${isYounit ? 'is-ok' : 'is-warn'}">
      <div class="conn-tile-head">
        <span class="conn-tile-label" dir="ltr">Younit Live</span>
        <span class="conn-tile-pill ${st.tokenValid ? 'pill-ok' : 'pill-err'}">${st.tokenValid ? 'ساري' : 'غير صالح'}</span>
      </div>
      <div class="conn-tile-val" dir="ltr">${escapeHtml(st.lsStatus || 'DISCONNECTED')}</div>
      <div class="conn-tile-sub">${st.tokenValid ? ('ينتهي: ' + escapeHtml(yExpStr)) : escapeHtml(st.lastError || 'بانتظار المفتاح')}</div>
    </div>

    <div class="conn-status-tile ${halan.configured ? 'is-ok' : 'is-idle'}">
      <div class="conn-tile-head">
        <span class="conn-tile-label" dir="ltr">Halan V39</span>
        <span class="conn-tile-pill ${halan.configured ? (halan.tokenValid ? 'pill-ok' : 'pill-warn') : 'pill-idle'}">${halan.configured ? (halan.tokenValid ? 'مفعّل' : 'منتهي') : 'غير مهيأ'}</span>
      </div>
      <div class="conn-tile-val">${isYounit ? 'احتياطي جاهز' : (halan.configured ? 'نشط كبديل' : 'متوقف')}</div>
      <div class="conn-tile-sub">${hExpStr ? ('ينتهي: ' + escapeHtml(hExpStr)) : (halan.configured ? 'توكن مهيأ' : 'الصق التوكن من التبويب')}</div>
    </div>

    <div class="conn-status-tile ${rSync.configured ? 'is-ok' : 'is-idle'}">
      <div class="conn-tile-head">
        <span class="conn-tile-label" dir="ltr">Render Sync</span>
        <span class="conn-tile-pill ${rSync.configured ? 'pill-ok' : 'pill-warn'}">${rSync.configured ? 'تلقائي ✓' : 'مؤقت فقط'}</span>
      </div>
      <div class="conn-tile-val">${rSync.configured ? 'تثبيت دائم' : 'ذاكرة حية'}</div>
      <div class="conn-tile-sub">${rSync.configured ? escapeHtml(rSync.serviceIdMasked || 'متصل') : 'يحتاج API Key مرة واحدة'}</div>
    </div>
    ${noticeHtml ? `<div class="conn-status-notice">${noticeHtml}</div>` : ''}
  `;
}

let _younitModalSeq = 0;

async function openYounitModal(initialTab = null) {
  const modal = document.getElementById('younitTokenModal');
  const box = document.getElementById('younitStatusBox');
  if (!modal) return;
  const mySeq = ++_younitModalSeq;
  modal.classList.remove('hidden');
  if (initialTab === 'halan' || initialTab === 'younit') {
    switchConnTab(initialTab);
  }

  if (younitRetryTimer) {
    clearInterval(younitRetryTimer);
    younitRetryTimer = null;
  }

  // 1. تطبيق Stale-While-Revalidate: عرض آخر حالة معروفة فوراً في 0ms
  if (lastYounitStatus && box) {
    box.innerHTML = renderYounitStatusHtml(lastYounitStatus, '<span class="conn-msg-info">🔄 جاري تحديث الحالة اللحظية...</span>');
  } else if (box) {
    box.innerHTML = '<div class="conn-status-loading">⏳ جاري فحص حالة اتصال Younit & Halan V39...</div>';
  }

  const backoffs = [1200, 2500, 4000, 6000];
  let st = null;

  for (let attempt = 1; attempt <= 4; attempt++) {
    if (mySeq !== _younitModalSeq || modal.classList.contains('hidden')) return;
    let isColdStartOrNetworkErr = false;
    try {
      const res = await fetchWithTimeout(`/api/younit/status?_t=${Date.now()}`, {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache', 'Pragma': 'no-cache' }
      }, 12000);

      if (mySeq !== _younitModalSeq || modal.classList.contains('hidden')) return;
      if (res && res.ok) {
        st = await res.json();
        break;
      } else if (res && (res.status === 502 || res.status === 503 || res.status === 504)) {
        isColdStartOrNetworkErr = true;
      }
    } catch (e) {
      isColdStartOrNetworkErr = true;
    }
    if (mySeq !== _younitModalSeq || modal.classList.contains('hidden')) return;

    if (attempt < 4) {
      const waitNotice = isColdStartOrNetworkErr
        ? `<span class="conn-msg-info">⏳ جاري استيقاظ خادم المنصة السحابي (Render)... المحاولة (${attempt} من 4)...</span>`
        : `<span class="conn-msg-info">⏳ جاري الاتصال بالسيرفر وتأكيد حالة البث (المحاولة ${attempt} من 4)...</span>`;

      if (box) {
        if (lastYounitStatus) {
          box.innerHTML = renderYounitStatusHtml(lastYounitStatus, waitNotice);
        } else {
          box.innerHTML = `<div class="conn-status-notice">${waitNotice}</div>`;
        }
      }
      await new Promise(r => setTimeout(r, backoffs[attempt - 1]));
      if (mySeq !== _younitModalSeq || modal.classList.contains('hidden')) return;
    }
  }

  if (mySeq !== _younitModalSeq || modal.classList.contains('hidden')) return;

  if (st) {
    updateLiveStreamUI(st);
    if (box) {
      box.innerHTML = renderYounitStatusHtml(st);
    }
  } else {
    let secondsLeft = 5;
    const renderFailureBox = () => {
      if (!box || mySeq !== _younitModalSeq || modal.classList.contains('hidden')) return;
      const errorContent = `
        <div class="conn-msg-info" style="margin-bottom:6px; font-weight:700;">⏳ الخادم السحابي يستيقظ حالياً ويربط شاشات البث اللحظي...</div>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <button type="button" class="conn-btn-secondary" onclick="openYounitModal()">🔄 إعادة المحاولة الآن</button>
          <span style="color:var(--text-muted); font-size:11px;">إعادة المحاولة تلقائياً خلال (${secondsLeft}) ثوانٍ...</span>
        </div>
      `;
      if (lastYounitStatus) {
        box.innerHTML = renderYounitStatusHtml(lastYounitStatus, errorContent);
      } else {
        box.innerHTML = `<div class="conn-status-notice">${errorContent}</div>`;
      }
    };

    renderFailureBox();
    younitRetryTimer = setInterval(() => {
      if (mySeq !== _younitModalSeq || modal.classList.contains('hidden')) {
        clearInterval(younitRetryTimer);
        younitRetryTimer = null;
        return;
      }
      if (document.hidden) return;
      secondsLeft--;
      if (secondsLeft <= 0) {
        clearInterval(younitRetryTimer);
        younitRetryTimer = null;
        openYounitModal();
      } else {
        renderFailureBox();
      }
    }, 1000);
  }
}

function closeYounitModal() {
  _younitModalSeq++;
  if (younitRetryTimer) {
    clearInterval(younitRetryTimer);
    younitRetryTimer = null;
  }
  const modal = document.getElementById('younitTokenModal');
  if (modal) modal.classList.add('hidden');
}

async function submitYounitCredentials() {
  const tradingId = (document.getElementById('younitTradingIdInput')?.value || '').trim();
  const apiKey = (document.getElementById('younitApiKeyInput')?.value || '').trim();
  const accessToken = (document.getElementById('younitAccessTokenInput')?.value || '').trim();
  const msgEl = document.getElementById('younitSaveMsg');

  if (!tradingId && !apiKey && !accessToken) {
    if (msgEl) msgEl.innerHTML = '<span class="conn-msg-err">يرجى إدخال Trading ID و API Key أو Access Token</span>';
    return;
  }
  if (msgEl) msgEl.innerHTML = '<span class="conn-msg-info">جاري الحفظ وإعادة المصادقة ومزامنة الخزنة...</span>';
  try {
    const res = await fetchWithTimeout('/api/younit/update-credentials', {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ tradingId, apiKey, accessToken })
    }, 12000).then(r => r.json());
    if (res && res.success) {
      if (msgEl) msgEl.innerHTML = `<span class="conn-msg-ok">✓ ${escapeHtml(res.message)}</span>`;
      if (res.younitStatus) updateLiveStreamUI(res.younitStatus);
      setTimeout(() => openYounitModal('younit'), 550);
    } else {
      if (msgEl) msgEl.innerHTML = `<span class="conn-msg-err">${escapeHtml(res?.error || 'فشل الحفظ')}</span>`;
    }
  } catch (e) {
    if (msgEl) msgEl.innerHTML = '<span class="conn-msg-err">خطأ في الاتصال بالخادم</span>';
  }
}

window.openYounitModal = openYounitModal;
window.closeYounitModal = closeYounitModal;
window.submitYounitCredentials = submitYounitCredentials;
window.dismissYounitBanner = dismissYounitBanner;
window.updateLiveStreamUI = updateLiveStreamUI;

// ============================================================================
// 24/7 Client-Side Heartbeat Pulse (Eliminates Render 502 & Inactivity Sleep)
// ============================================================================
(function initRenderKeepAlivePulse() {
  const PULSE_INTERVAL_MS = 4 * 60 * 1000; // Every 4 minutes
  const isCairoSessionWindow = () => {
    try {
      const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Africa/Cairo' }));
      const day = now.getDay();
      if (day === 5 || day === 6) return false;
      const mins = now.getHours() * 60 + now.getMinutes();
      return mins >= 540 && mins <= 885; // 09:00 - 14:45 بتوقيت القاهرة
    } catch (e) {
      return false;
    }
  };
  setInterval(() => {
    if (document.hidden && !isCairoSessionWindow()) return;
    fetch('/api/health', {
      headers: { 'X-Requested-With': 'EGX-Client-Pulse' },
      cache: 'no-store'
    }).catch(() => {});
  }, PULSE_INTERVAL_MS);
})();
