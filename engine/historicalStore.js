// ============================================================================
// EGX PRO — Historical Daily Archive Store (LRU-Bounded for 512MB RAM)
// ============================================================================
// Reads, merges, and incrementally updates per-symbol daily archives under
// data/historical/{SYMBOL}.json while keeping RAM strictly capped (LRU <= 25).
// ============================================================================

const fs = require('fs');
const path = require('path');
const { getDataDir, cleanEgxSymbol, fastCairoParts } = require('./infra');

const MAX_CACHE_ENTRIES = 25;

function toIsoDateKey(c) {
  if (!c) return '';
  if (typeof c.d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.d)) return c.d;
  const rawTime = Number(c.time);
  if (Number.isFinite(rawTime) && rawTime > 0) {
    return fastCairoParts(rawTime).dateStr;
  }
  return '';
}

function toUnixSecFromIsoDate(dStr) {
  if (!dStr || !/^\d{4}-\d{2}-\d{2}$/.test(dStr)) return 0;
  // 08:00Z aligns with EGX daily session start and sorts cleanly alongside TV bars
  const ms = Date.parse(`${dStr}T08:00:00Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

const HistoricalStore = {
  _cache: new Map(), // upperSymbol -> { dir, mtimeMs, data }

  getHistoricalDir() {
    return path.join(getDataDir(), 'historical');
  },

  getFilePath(symbol) {
    const clean = cleanEgxSymbol(symbol);
    return path.join(this.getHistoricalDir(), `${clean}.json`);
  },

  listAvailableSymbols() {
    const dir = this.getHistoricalDir();
    if (!fs.existsSync(dir)) return [];
    try {
      return fs.readdirSync(dir)
        .filter(f => f.toLowerCase().endsWith('.json'))
        .map(f => cleanEgxSymbol(f.slice(0, -5)))
        .filter(Boolean)
        .sort();
    } catch (e) {
      return [];
    }
  },

  _touchLru(key, entry) {
    if (this._cache.has(key)) this._cache.delete(key);
    this._cache.set(key, entry);
    while (this._cache.size > MAX_CACHE_ENTRIES) {
      const oldestKey = this._cache.keys().next().value;
      if (!oldestKey) break;
      this._cache.delete(oldestKey);
    }
  },

  getRecord(symbol) {
    const clean = cleanEgxSymbol(symbol);
    if (!clean) return null;
    const fp = this.getFilePath(clean);
    const dir = this.getHistoricalDir();
    if (!fs.existsSync(fp)) {
      this._cache.delete(clean);
      return null;
    }
    try {
      const stat = fs.statSync(fp);
      const cached = this._cache.get(clean);
      if (cached && cached.dir === dir && cached.mtimeMs === stat.mtimeMs) {
        this._touchLru(clean, cached);
        return cached.data;
      }
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return null;
      const entry = { dir, mtimeMs: stat.mtimeMs, data: parsed };
      this._touchLru(clean, entry);
      return parsed;
    } catch (e) {
      return null;
    }
  },

  getLastDate(symbol) {
    const rec = this.getRecord(symbol);
    if (!rec) return null;
    if (typeof rec.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rec.endDate)) {
      return rec.endDate;
    }
    const arr = Array.isArray(rec.candles) ? rec.candles : [];
    const last = arr.length ? arr[arr.length - 1] : null;
    return (last && typeof last.d === 'string') ? last.d : null;
  },

  getDailyCandles(symbol, limit = 300) {
    const rec = this.getRecord(symbol);
    if (!rec || !Array.isArray(rec.candles) || !rec.candles.length) return [];
    const safeLimit = Math.max(1, Math.min(Number(limit) || 300, 3000));
    const sliceStart = Math.max(0, rec.candles.length - safeLimit);
    const out = [];
    for (let i = sliceStart; i < rec.candles.length; i++) {
      const raw = rec.candles[i];
      if (!raw) continue;
      const dStr = typeof raw.d === 'string' ? raw.d : '';
      const time = toUnixSecFromIsoDate(dStr);
      const close = Number(raw.c ?? raw.close ?? 0);
      if (!time || !Number.isFinite(close) || close <= 0) continue;
      const open = Number(raw.o ?? raw.open ?? close) || close;
      const high = Number(raw.h ?? raw.high ?? Math.max(open, close)) || Math.max(open, close);
      const low = Number(raw.l ?? raw.low ?? Math.min(open, close)) || Math.min(open, close);
      const volume = Math.max(0, Number(raw.v ?? raw.volume ?? 0) || 0);
      out.push({
        time,
        open,
        high: Math.max(high, open, close),
        low: Math.min(low, open, close),
        close,
        volume
      });
    }
    out.sort((a, b) => a.time - b.time);
    return out;
  },

  mergeWithLiveCandles(symbol, liveCandles = [], limit = 300) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 300, 3000));
    const archived = this.getDailyCandles(symbol, Math.max(safeLimit, 400));
    const liveArr = Array.isArray(liveCandles) ? liveCandles : [];
    if (!archived.length) return liveArr.slice(-safeLimit);
    if (!liveArr.length) return archived.slice(-safeLimit);

    const byDate = new Map();
    for (const c of archived) {
      const key = toIsoDateKey(c);
      if (key) byDate.set(key, c);
    }
    for (const c of liveArr) {
      if (!c || Number(c.close) <= 0) continue;
      const key = toIsoDateKey(c);
      if (key) {
        const timeSec = Number(c.time) > 1e11 ? Math.floor(Number(c.time) / 1000) : Number(c.time);
        byDate.set(key, {
          ...c,
          time: timeSec || toUnixSecFromIsoDate(key)
        });
      }
    }

    const merged = Array.from(byDate.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([, candle]) => candle);
    return merged.slice(-safeLimit);
  },

  upsertDailyCandles(symbol, incomingCandles = [], meta = {}) {
    const clean = cleanEgxSymbol(symbol);
    if (!clean) return { updated: false, addedCount: 0, endDate: null, totalCount: 0 };
    const list = Array.isArray(incomingCandles) ? incomingCandles : [];
    if (!list.length) {
      const existingRec = this.getRecord(clean);
      return {
        updated: false,
        addedCount: 0,
        endDate: existingRec?.endDate || null,
        totalCount: existingRec?.candles?.length || 0
      };
    }

    const dir = this.getHistoricalDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    const existing = this.getRecord(clean);
    const prevCandles = Array.isArray(existing?.candles) ? existing.candles : [];
    const byDate = new Map();
    for (const c of prevCandles) {
      if (c && typeof c.d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.d)) {
        byDate.set(c.d, {
          d: c.d,
          o: Number(c.o ?? c.c ?? 0),
          h: Number(c.h ?? c.c ?? 0),
          l: Number(c.l ?? c.c ?? 0),
          c: Number(c.c ?? 0),
          v: Number(c.v ?? 0)
        });
      }
    }

    const prevSize = byDate.size;
    const prevLast = prevCandles.length ? prevCandles[prevCandles.length - 1] : null;
    let lastBarChanged = false;

    for (const raw of list) {
      if (!raw) continue;
      let dStr = '';
      if (typeof raw.d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.d)) {
        dStr = raw.d;
      } else if (typeof raw.dateTime === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw.dateTime)) {
        dStr = raw.dateTime.slice(0, 10);
      } else {
        dStr = toIsoDateKey(raw);
      }
      if (!dStr) continue;

      const cVal = Number(raw.c ?? raw.close ?? raw.price ?? 0);
      if (!Number.isFinite(cVal) || cVal <= 0) continue;
      const oVal = Number(raw.o ?? raw.open ?? raw.openPrice ?? cVal) || cVal;
      const hVal = Number(raw.h ?? raw.high ?? raw.highPrice ?? Math.max(oVal, cVal)) || Math.max(oVal, cVal);
      const lVal = Number(raw.l ?? raw.low ?? raw.lowPrice ?? Math.min(oVal, cVal)) || Math.min(oVal, cVal);
      const vVal = Math.max(0, Number(raw.v ?? raw.volume ?? 0) || 0);

      const norm = {
        d: dStr,
        o: Number(oVal.toFixed(4)),
        h: Number(Math.max(hVal, oVal, cVal).toFixed(4)),
        l: Number(Math.min(lVal, oVal, cVal).toFixed(4)),
        c: Number(cVal.toFixed(4)),
        v: Math.round(vVal)
      };

      const old = byDate.get(dStr);
      if (!old || old.o !== norm.o || old.h !== norm.h || old.l !== norm.l || old.c !== norm.c || old.v !== norm.v) {
        if (prevLast && prevLast.d === dStr) lastBarChanged = true;
        if (!old || dStr >= (prevLast?.d || '')) lastBarChanged = true;
        byDate.set(dStr, norm);
      }
    }

    const sortedCandles = Array.from(byDate.values()).sort((a, b) => a.d.localeCompare(b.d));
    const addedCount = Math.max(0, sortedCandles.length - prevSize);
    const startDate = sortedCandles[0]?.d || existing?.startDate || null;
    const endDate = sortedCandles[sortedCandles.length - 1]?.d || existing?.endDate || null;

    if (existing && addedCount === 0 && !lastBarChanged) {
      return { updated: false, addedCount: 0, endDate, totalCount: sortedCandles.length };
    }

    const payload = {
      symbol: clean,
      reuterCode: meta.reuterCode || existing?.reuterCode || `${clean}.CA`,
      securityId: meta.securityId ?? existing?.securityId ?? null,
      isin: meta.isin ?? existing?.isin ?? null,
      name: meta.name || existing?.name || clean,
      updatedAt: new Date().toISOString(),
      candlesCount: sortedCandles.length,
      startDate,
      endDate,
      candles: sortedCandles
    };

    const fp = this.getFilePath(clean);
    fs.writeFileSync(fp, JSON.stringify(payload), 'utf8');
    try {
      const stat = fs.statSync(fp);
      this._touchLru(clean, { dir, mtimeMs: stat.mtimeMs, data: payload });
    } catch (e) {
      this._cache.delete(clean);
    }

    return { updated: true, addedCount, endDate, totalCount: sortedCandles.length };
  }
};

module.exports = { HistoricalStore };
