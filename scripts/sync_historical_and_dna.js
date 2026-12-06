#!/usr/bin/env node
// ============================================================================
// EGX PRO — Incremental Multi-Timeframe Data & Stock DNA Synchronizer
// ============================================================================
// Updates data/historical/{SYMBOL}.json incrementally from each stock's last
// saved date up to the latest EGX session, fetches 15m + 5m intraday candles
// for active stocks, and rebuilds rich Stock DNA profiles in data/stock_dna.json
// without saving raw multi-hundred-MB intraday blobs to Git.
//
// Usage:
//   node scripts/sync_historical_and_dna.js --mode=all|daily|dna [--resume] [--limit=N]
// ============================================================================

const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const { cleanEgxSymbol, getDataDir } = require('../engine/infra');
const { HistoricalStore } = require('../engine/historicalStore');
const { StockDnaStore } = require('../engine/stockDna');

const ROOT_DIR = path.resolve(__dirname, '..');

// Silently load .env without exposing secrets
try {
  const envFile = path.join(ROOT_DIR, '.env');
  if (fs.existsSync(envFile)) {
    fs.readFileSync(envFile, 'utf8').split(/\r?\n/).forEach(line => {
      const m = line.trim().match(/^([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
      }
    });
  }
} catch (e) {}

const BASE_URL = 'https://tradingapis.efghermesone.com';
const YOUNIT_HEADERS = {
  'Content-Type': 'application/json',
  'Accept': 'application/json',
  'Accept-Language': 'en',
  'x-company-code': '003',
  'x-api-version': '1.0',
  'X-Server-Select': 'real',
  'User-Agent': 'younit-python/0.1.0'
};

function parseArgs(argv) {
  const opts = { mode: 'all', resume: false, limit: 0, activeSince: '2026-10-01' };
  for (const arg of argv) {
    if (arg.startsWith('--mode=')) opts.mode = arg.slice(7).trim().toLowerCase();
    else if (arg === '--resume') opts.resume = true;
    else if (arg.startsWith('--limit=')) opts.limit = Math.max(0, parseInt(arg.slice(8), 10) || 0);
    else if (arg.startsWith('--active-since=')) opts.activeSince = arg.slice(15).trim();
  }
  return opts;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function shiftIsoDate(isoDate, deltaDays) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '2020-01-01';
  const dt = new Date(`${isoDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  const shifted = dt.toISOString().slice(0, 10);
  return shifted < '2020-01-01' ? '2020-01-01' : shifted;
}

async function getYounitToken() {
  try {
    const cacheFile = path.join(getDataDir(), 'younit_token_cache.json');
    if (fs.existsSync(cacheFile)) {
      const tc = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (tc && tc.token && Number(tc.expiresAtMs || 0) > Date.now() + 120000) {
        return tc.token;
      }
    }
  } catch (e) {}

  const tid = (process.env.YOUNIT_TRADING_ID || process.env.TRADING_ID || '').trim();
  const key = (process.env.YOUNIT_API_KEY || process.env.API_KEY || '').trim();
  if (!tid || !key) return null;

  try {
    const res = await fetch(`${BASE_URL}/api/public-keys/token`, {
      method: 'POST',
      headers: YOUNIT_HEADERS,
      body: JSON.stringify({ tradingId: tid, secret: key }),
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) return null;
    const json = await res.json();
    const token = json?.data?.accessToken || null;
    if (token) {
      try {
        fs.writeFileSync(
          path.join(getDataDir(), 'younit_token_cache.json'),
          JSON.stringify({ token, expiresAtMs: Date.now() + 20 * 60000, savedAt: new Date().toISOString() }, null, 2),
          'utf8'
        );
      } catch (e) {}
    }
    return token;
  } catch (e) {
    return null;
  }
}

async function fetchYounitDailyCandles(token, securityId, fromDate, toDate) {
  if (!token || !securityId) return { ok: false, status: 0, candles: [] };
  const url = `${BASE_URL}/api/charts/GetChartingHistoricalDataFeed?SecurityID=${securityId}&Period=Day&DateFrom=${fromDate}&DateTo=${toDate}`;
  const backoffs = [1200, 2500];
  for (let attempt = 0; attempt <= backoffs.length; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { ...YOUNIT_HEADERS, 'Authorization': `Bearer ${token}` },
        signal: AbortSignal.timeout(8000)
      });
      if (res.status === 429 && attempt < backoffs.length) {
        await sleep(backoffs[attempt]);
        continue;
      }
      if (!res.ok) return { ok: false, status: res.status, candles: [] };
      const json = await res.json();
      const raw = json?.data?.chartingDataViewModel || json?.data?.data?.chartingDataViewModel || [];
      return { ok: true, status: 200, candles: Array.isArray(raw) ? raw : [] };
    } catch (e) {
      if (attempt < backoffs.length) await sleep(backoffs[attempt]);
      else return { ok: false, status: 0, candles: [] };
    }
  }
  return { ok: false, status: 429, candles: [] };
}

function fetchTvCandlesOnce(symbol, interval = '15', count = 600, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const clean = cleanEgxSymbol(symbol);
    let settled = false;
    let bars = [];
    let hardError = false;
    const cs = 'cs_' + Math.random().toString(36).slice(2, 10);
    const ws = new WebSocket('wss://data.tradingview.com/socket.io/websocket', {
      origin: 'https://www.tradingview.com',
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    const finish = (arr) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch (e) {}
      resolve({ bars: arr, hardError });
    };
    const timer = setTimeout(() => finish(bars), timeoutMs);
    const send = (m, p) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const body = JSON.stringify({ m, p });
      ws.send(`~m~${body.length}~m~${body}`);
    };
    ws.on('open', () => {
      send('set_auth_token', ['unauthorized_user_token']);
      send('chart_create_session', [cs, '']);
      send('resolve_symbol', [cs, 'sds_sym_1', `={"symbol":"EGX:${clean}","adjustment":"splits","session":"regular"}`]);
      send('create_series', [cs, 'sds_1', 's1', 'sds_sym_1', String(interval), count, '']);
    });
    ws.on('message', (buf) => {
      const str = buf.toString();
      const parts = str.split(/~m~\d+~m~/).filter(Boolean);
      for (const p of parts) {
        if (p.startsWith('~h~')) {
          try { ws.send(`~m~${p.length}~m~${p}`); } catch (e) {}
          continue;
        }
        try {
          const msg = JSON.parse(p);
          if (msg.m === 'timescale_update' && msg.p && msg.p[1]?.sds_1?.s) {
            bars = msg.p[1].sds_1.s
              .filter(x => Array.isArray(x?.v) && x.v.length >= 5 && Number(x.v[4]) > 0)
              .map(x => ({
                time: Number(x.v[0]),
                open: Number(x.v[1] || x.v[4]),
                high: Number(x.v[2] || x.v[4]),
                low: Number(x.v[3] || x.v[4]),
                close: Number(x.v[4]),
                volume: Math.max(0, Number(x.v[5] || 0))
              }));
          } else if (msg.m === 'symbol_error' || msg.m === 'series_error' || msg.m === 'critical_error') {
            hardError = true;
            finish(bars);
            return;
          } else if (msg.m === 'series_completed') {
            finish(bars);
            return;
          }
        } catch (e) {}
      }
    });
    ws.on('error', () => finish(bars));
  });
}

async function fetchTvCandlesWithRetry(symbol, interval, count) {
  const first = await fetchTvCandlesOnce(symbol, interval, count, 8000);
  if (first.bars.length > 0 || first.hardError) return first.bars;
  await sleep(250);
  const second = await fetchTvCandlesOnce(symbol, interval, count, 9000);
  return second.bars;
}

function loadMasterMeta() {
  const dataDir = getDataDir();
  const metaMap = new Map();
  try {
    const masterPath = path.join(dataDir, 'egx_master_symbols.json');
    if (fs.existsSync(masterPath)) {
      const j = JSON.parse(fs.readFileSync(masterPath, 'utf8'));
      for (const s of (Array.isArray(j?.stocks) ? j.stocks : [])) {
        const sym = cleanEgxSymbol(s.symbol);
        if (!sym) continue;
        metaMap.set(sym, {
          symbol: sym,
          securityId: s.securityId ?? null,
          reuterCode: s.reuterCode || `${sym}.CA`,
          isin: s.isin || null,
          name: s.name || sym,
          hasHistoricalData: s.hasHistoricalData !== false
        });
      }
    }
  } catch (e) {}

  for (const sym of HistoricalStore.listAvailableSymbols()) {
    const rec = HistoricalStore.getRecord(sym);
    if (!rec) continue;
    const prev = metaMap.get(sym) || { symbol: sym };
    metaMap.set(sym, {
      symbol: sym,
      securityId: prev.securityId ?? rec.securityId ?? null,
      reuterCode: prev.reuterCode || rec.reuterCode || `${sym}.CA`,
      isin: prev.isin || rec.isin || null,
      name: prev.name || rec.name || sym,
      hasHistoricalData: true
    });
  }

  const watchlistSyms = new Set();
  try {
    const wlPath = path.join(dataDir, 'watchlist.json');
    if (fs.existsSync(wlPath)) {
      const wl = JSON.parse(fs.readFileSync(wlPath, 'utf8'));
      const arr = Array.isArray(wl) ? wl : (Array.isArray(wl?.symbols) ? wl.symbols : []);
      for (const s of arr) {
        const sym = cleanEgxSymbol(typeof s === 'string' ? s : s?.symbol);
        if (sym) {
          watchlistSyms.add(sym);
          const prev = metaMap.get(sym);
          metaMap.set(sym, { ...(prev || {}), symbol: sym, reuterCode: prev?.reuterCode || `${sym}.CA`, name: prev?.name || sym, hasHistoricalData: true });
        }
      }
    }
  } catch (e) {}

  return { metaMap, watchlistSyms };
}

async function runPool(items, concurrency, fn) {
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const curIdx = idx++;
      await fn(items[curIdx], curIdx);
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(concurrency, items.length); i++) workers.push(worker());
  await Promise.all(workers);
}

async function detectLatestMarketDate() {
  const bars = await fetchTvCandlesWithRetry('COMI', 'D', 10);
  if (bars.length) {
    const last = bars[bars.length - 1];
    return new Date(Number(last.time) * 1000).toISOString().slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

async function syncDailyPhase(metaMap, watchlistSyms, opts) {
  console.log('\n[Phase A] Starting Incremental Daily Historical Sync...');
  const todayIso = new Date().toISOString().slice(0, 10);
  const latestMarketDate = await detectLatestMarketDate();
  const token = await getYounitToken();
  console.log(`Younit auth ready: ${Boolean(token)} | Latest EGX market date: ${latestMarketDate}`);

  // Focus on stocks that have historical archives or watchlist membership (skip delisted/empty 0-candle bonds unless active)
  const allSyms = Array.from(metaMap.keys())
    .filter(sym => metaMap.get(sym)?.hasHistoricalData || watchlistSyms.has(sym))
    .sort((a, b) => {
      const wa = watchlistSyms.has(a) ? 1 : 0;
      const wb = watchlistSyms.has(b) ? 1 : 0;
      if (wa !== wb) return wb - wa;
      const da = HistoricalStore.getLastDate(a) || '0000-00-00';
      const db = HistoricalStore.getLastDate(b) || '0000-00-00';
      return db.localeCompare(da);
    });
  const targets = opts.limit > 0 ? allSyms.slice(0, opts.limit) : allSyms;

  let updatedFiles = 0;
  let totalAdded = 0;
  let tvFallbackCount = 0;
  let unchangedCount = 0;
  let skippedFresh = 0;
  let processed = 0;

  await runPool(targets, 3, async (sym, idx) => {
    await sleep((idx % 3) * 60);
    const meta = metaMap.get(sym) || { symbol: sym };
    const lastDate = HistoricalStore.getLastDate(sym);
    if (lastDate && lastDate >= latestMarketDate) {
      skippedFresh++;
      processed++;
      return;
    }

    const fromDate = lastDate ? shiftIsoDate(lastDate, -3) : '2020-01-01';
    let incoming = [];
    let usedTvFallback = false;

    if (token && meta.securityId) {
      const yRes = await fetchYounitDailyCandles(token, meta.securityId, fromDate, todayIso);
      if (yRes.ok && yRes.candles.length > 0) {
        incoming = yRes.candles;
      } else if (!yRes.ok || watchlistSyms.has(sym)) {
        const tvBars = await fetchTvCandlesWithRetry(sym, 'D', 60);
        if (tvBars.length > 0) {
          incoming = tvBars;
          usedTvFallback = true;
        }
      }
      await sleep(160);
    } else {
      const tvBars = await fetchTvCandlesWithRetry(sym, 'D', 60);
      if (tvBars.length > 0) {
        incoming = tvBars;
        usedTvFallback = true;
      }
    }

    if (incoming.length > 0) {
      const res = HistoricalStore.upsertDailyCandles(sym, incoming, meta);
      if (res.updated) {
        updatedFiles++;
        totalAdded += res.addedCount;
        if (usedTvFallback) tvFallbackCount++;
      } else {
        unchangedCount++;
      }
    } else {
      unchangedCount++;
    }

    processed++;
    if (processed % 25 === 0 || processed === targets.length) {
      console.log(`Daily progress: ${processed}/${targets.length} | updated=${updatedFiles} (+${totalAdded} bars) | fresh=${skippedFresh} | tvFallback=${tvFallbackCount}`);
    }
  });

  console.log(`[Phase A] Completed: targets=${targets.length}, updated=${updatedFiles}, addedBars=${totalAdded}, skippedFresh=${skippedFresh}, unchanged=${unchangedCount}, tvFallback=${tvFallbackCount}`);
}

async function syncDnaPhase(metaMap, watchlistSyms, opts) {
  console.log('\n[Phase B] Starting Multi-Timeframe (D + 15m + 5m) Stock DNA Rebuild...');
  StockDnaStore.loadFromDisk();
  const originalDnaSet = new Set(StockDnaStore.profiles.keys());

  const candidateSet = new Set([
    ...HistoricalStore.listAvailableSymbols(),
    ...originalDnaSet,
    ...watchlistSyms
  ]);
  const allSyms = Array.from(candidateSet).sort((a, b) => {
    const wa = (watchlistSyms.has(a) || originalDnaSet.has(a)) ? 1 : 0;
    const wb = (watchlistSyms.has(b) || originalDnaSet.has(b)) ? 1 : 0;
    if (wa !== wb) return wb - wa;
    const da = HistoricalStore.getLastDate(a) || '0000-00-00';
    const db = HistoricalStore.getLastDate(b) || '0000-00-00';
    return db.localeCompare(da);
  });
  const targets = opts.limit > 0 ? allSyms.slice(0, opts.limit) : allSyms;

  let rebuilt = 0;
  let withIntraday = 0;
  let with5m = 0;
  let skippedResume = 0;
  let processed = 0;

  await runPool(targets, 5, async (sym, idx) => {
    await sleep((idx % 5) * 40);
    let dailyCandles = HistoricalStore.getDailyCandles(sym, 500);
    let lastDailyDate = HistoricalStore.getLastDate(sym) || '';
    const prevProf = StockDnaStore.getProfile(sym);
    const isImportant = watchlistSyms.has(sym) || originalDnaSet.has(sym) || (lastDailyDate >= opts.activeSince);

    if (opts.resume && prevProf && Number(prevProf.avgSessionVolume || 0) > 0 && prevProf.lastSessionDate === lastDailyDate) {
      const hasTfs = Array.isArray(prevProf.dataTimeframes) && prevProf.dataTimeframes.includes('15m') && prevProf.dataTimeframes.includes('5m');
      if (!isImportant || hasTfs) {
        skippedResume++;
        processed++;
        return;
      }
    }

    let c15 = [];
    let c5 = [];
    if (isImportant) {
      c15 = await fetchTvCandlesWithRetry(sym, '15', 600);
      c5 = await fetchTvCandlesWithRetry(sym, '5', 1000);
      if (dailyCandles.length === 0) {
        const tvD = await fetchTvCandlesWithRetry(sym, 'D', 300);
        if (tvD.length > 0) {
          HistoricalStore.upsertDailyCandles(sym, tvD, metaMap.get(sym) || {});
          dailyCandles = HistoricalStore.getDailyCandles(sym, 500);
          lastDailyDate = HistoricalStore.getLastDate(sym) || lastDailyDate;
        }
      }
    }

    if (dailyCandles.length > 0 || c15.length > 0 || c5.length > 0) {
      const prof = StockDnaStore.buildFromCandles(sym, c15, dailyCandles, prevProf, c5);
      rebuilt++;
      if (prof.dataTimeframes?.includes('15m')) withIntraday++;
      if (prof.dataTimeframes?.includes('5m')) with5m++;
    }

    processed++;
    if (processed % 20 === 0 || processed === targets.length) {
      StockDnaStore.saveToDisk();
      console.log(`DNA progress: ${processed}/${targets.length} | rebuilt=${rebuilt} | with15m=${withIntraday} | with5m=${with5m} | skipped=${skippedResume}`);
    }
  });

  StockDnaStore.saveToDisk();

  const dateDist = {};
  let totalWithVol = 0;
  let totalWithVwap = 0;
  for (const p of StockDnaStore.profiles.values()) {
    const d = p.lastSessionDate || 'NONE';
    dateDist[d] = (dateDist[d] || 0) + 1;
    if (Number(p.avgSessionVolume || 0) > 0) totalWithVol++;
    if (Number(p.vwapRespectPct || 0) > 0) totalWithVwap++;
  }
  const dnaPath = path.join(getDataDir(), 'stock_dna.json');
  const dnaSizeKb = fs.existsSync(dnaPath) ? (fs.statSync(dnaPath).size / 1024).toFixed(1) : '0';

  console.log('\n[Phase B] Stock DNA Sync Summary:');
  console.log({
    totalProfiles: StockDnaStore.profiles.size,
    rebuilt,
    withIntraday15m: withIntraday,
    withScalp5m: with5m,
    totalWithAvgVol: totalWithVol,
    totalWithVwapRespect: totalWithVwap,
    dnaFileSizeKB: dnaSizeKb,
    topDates: Object.entries(dateDist).sort((a, b) => b[1] - a[1]).slice(0, 8)
  });

  for (const sampleSym of ['COMI', 'TMGH', 'SWDY', 'FWRY', 'ETEL']) {
    const sp = StockDnaStore.getProfile(sampleSym);
    if (sp) {
      console.log(`SAMPLE[${sampleSym}]:`, JSON.stringify({
        lastSessionDate: sp.lastSessionDate,
        dataTimeframes: sp.dataTimeframes,
        sessionsAnalyzed: sp.sessionsAnalyzed,
        intradaySessionsAnalyzed: sp.intradaySessionsAnalyzed,
        avgSessionVolume: sp.avgSessionVolume,
        dailyAtrPct: sp.dailyAtrPct,
        morningShakeoutRatePct: sp.morningShakeoutRatePct,
        preCloseSurgeRatePct: sp.preCloseSurgeRatePct,
        vwapRespectPct: sp.vwapRespectPct,
        avg5mRangePct: sp.avg5mRangePct,
        opening15mBreakoutWinPct: sp.opening15mBreakoutWinPct,
        topTimeWindows: sp.topTimeWindows,
        bestScalp5mWindows: sp.bestScalp5mWindows
      }));
    }
  }
}

async function main() {
  const t0 = Date.now();
  const opts = parseArgs(process.argv.slice(2));
  console.log('Sync Options:', opts);
  const { metaMap, watchlistSyms } = loadMasterMeta();

  if (opts.mode === 'all' || opts.mode === 'daily') {
    await syncDailyPhase(metaMap, watchlistSyms, opts);
  }
  if (opts.mode === 'all' || opts.mode === 'dna') {
    await syncDnaPhase(metaMap, watchlistSyms, opts);
  }

  console.log(`\nAll requested sync phases completed in ${((Date.now() - t0) / 1000).toFixed(1)}s.`);
}

main().catch((err) => {
  console.error('Sync fatal error:', err.message || err);
  process.exit(1);
});
