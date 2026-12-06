// ============================================================================
// EGX PRO — Official EFG Hermes Younit API Engine (Real Market Data)
// ============================================================================
// 1. REST Authentication & Persistent Token Caching (Zero-WAF Rate Limiting)
// 2. Lightstreamer Real-Time Streaming Client (https://iengine138.hermesonline.com/)
//    - sy{stockId} (MERGE): Real-time Quotes, BBO, Daily High/Low, Turnover, IEP (TOP)
//    - ts{stockId} (COMMAND): Real Tick-by-Tick Executions Tape (Ticket #, Price, Qty, Side)
//    - mk1 (MERGE): Official EGX Market-Wide Liquidity, Volume, Trades, Adv/Dec Breadth
//    - ix70 / ix3 (MERGE): Real-time Index Values
// 3. 545 Stocks Market Master Preloaded Dictionary (Local Cache + 0ms Fast Startup)
// 4. Order Book Safety: Preserves existing Order Book key (Halan MCP) while enriching
// ============================================================================

const fs = require('fs');
const path = require('path');
const { GitHubSync, getCairoNow, getCairoOffsetSec, fastCairoParts, getDataDir, getEgxMarketPhase, isDryRunMode } = require('./infra');
const { TelegramBot, NotificationLedger } = require('./telegram');

let LightstreamerPkg = null;
try {
  LightstreamerPkg = require('lightstreamer-client-node');
} catch (e) {
  LightstreamerPkg = null;
}

const STATIC_DATA_DIR = path.join(__dirname, '..', 'data');
function getRuntimeDataDir() {
  return getDataDir();
}
function getYounitConfigFile() {
  return path.join(getRuntimeDataDir(), 'younit_config.json');
}
function getYounitTokenCacheFile() {
  return path.join(getRuntimeDataDir(), 'younit_token_cache.json');
}
const YOUNIT_MARKET_STOCKS_FILE = path.join(STATIC_DATA_DIR, 'younit_market_stocks.json');

const YOUNIT_BASE_URL = 'https://tradingapis.efghermesone.com';
const YOUNIT_LS_URL = 'https://iengine138.hermesonline.com/';
const YOUNIT_LS_ADAPTER = 'PROXY_MarketBeat';

const DEFAULT_HEADERS = {
  'Content-Type': 'application/json',
  'Accept': 'application/json',
  'Accept-Language': 'en',
  'x-company-code': '003',
  'x-api-version': '1.0',
  'X-Server-Select': 'real',
  'User-Agent': 'younit-python/0.1.0 (+https://github.com/efg-hermes-younit/younit-python-sdk)'
};

function ensureDataDir() {
  try {
    const dir = getRuntimeDataDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch (e) {}
}

function parseJwtExpMs(token) {
  if (!token || typeof token !== 'string') return 0;
  try {
    const parts = token.split('.');
    if (parts.length < 2) return 0;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
    if (json && json.exp) return Number(json.exp) * 1000;
  } catch (e) {}
  return 0;
}

let _cachedCairoDayMin = -1;
let _cachedCairoDayYmd = [0, 0, 0];

function getCairoYmdCached(safeNow) {
  const minBucket = Math.floor(safeNow / 60000);
  if (minBucket !== _cachedCairoDayMin) {
    _cachedCairoDayMin = minBucket;
    const todayCairo = fastCairoParts(safeNow);
    const parts = todayCairo.dateStr.split('-');
    _cachedCairoDayYmd = [Number(parts[0]), Number(parts[1]), Number(parts[2])];
  }
  return _cachedCairoDayYmd;
}

/**
 * Fast integer extractor for exchange ticket IDs without regex allocation inside comparators.
 */
function extractTicketNum(val) {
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

/**
 * Parses Younit Lightstreamer `m_LastUpdated` (`HHMMSS`, `HH:MM:SS`, or ISO date/time)
 * as UTC and returns a real UTC epoch in milliseconds without jumping morning trades into tomorrow.
 */
function parseYounitTradeTimestampMs(rawTime, nowMs = Date.now()) {
  const safeNow = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now();
  const cleanRaw = String(rawTime || '').trim();
  if (!cleanRaw) return safeNow;

  const hhmmssMatch = cleanRaw.match(/^(\d{2}):?(\d{2}):?(\d{2})(?:\.(\d{1,3}))?$/);
  if (hhmmssMatch) {
    const hh = Number(hhmmssMatch[1]);
    const mm = Number(hhmmssMatch[2]);
    const ss = Number(hhmmssMatch[3]);
    const msPart = hhmmssMatch[4] ? Number(hhmmssMatch[4].padEnd(3, '0')) : 0;
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59 && ss >= 0 && ss <= 59) {
      // الاعتماد على تاريخ يوم القاهرة المرجعي يمنع قفز صفقات الصباح إلى اليوم التالي عند التحديث مساءً
      const [yr, mo, dy] = getCairoYmdCached(safeNow);
      let candidateMs = Date.UTC(yr, mo - 1, dy, hh, mm, ss, msPart);
      if (Number.isFinite(candidateMs)) {
        // البورصة المصرية لا تنفذ صفقات في المستقبل: عند عبور منتصف الليل نرجع يوماً فقط إذا تجاوز المستقبل
        if (candidateMs > safeNow + 5 * 60 * 1000) candidateMs -= 86400000;
        return candidateMs;
      }
    }
    return safeNow;
  }

  // نص تاريخ ووقت بدون لاحقة منطقة زمنية -> يُعامل كـ UTC دائماً لتطابق Windows و Render Linux
  const bareIsoMatch = cleanRaw.match(/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/);
  if (bareIsoMatch) {
    const utcStr = cleanRaw.replace(' ', 'T') + 'Z';
    const parsedUtc = Date.parse(utcStr);
    if (Number.isFinite(parsedUtc)) return parsedUtc;
  }

  const parsedMs = Date.parse(cleanRaw);
  return Number.isFinite(parsedMs) ? parsedMs : safeNow;
}

/**
 * Deterministic descending trade comparator (newest timestamp first, then highest numeric ticket ID).
 */
function compareTradesDesc(a, b) {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const timeDiff = (Number(b.time) || 0) - (Number(a.time) || 0);
  if (timeDiff !== 0) return timeDiff;
  const numA = a._ticketNum !== undefined ? a._ticketNum : extractTicketNum(a.orderNumber || a.ticket);
  const numB = b._ticketNum !== undefined ? b._ticketNum : extractTicketNum(b.orderNumber || b.ticket);
  if (numB !== numA) return numB - numA;
  return String(b.orderNumber || b.ticket || '').localeCompare(String(a.orderNumber || a.ticket || ''));
}

const YounitEngine = {
  credentials: {
    tradingId: (process.env.YOUNIT_TRADING_ID || process.env.TRADING_ID || process.env.HERMES_TRADING_ID || '').trim(),
    apiKey: (process.env.YOUNIT_API_KEY || process.env.API_KEY || process.env.YOUNIT_SECRET || process.env.HERMES_API_KEY || '').trim(),
    manualAccessToken: (process.env.YOUNIT_ACCESS_TOKEN || '').trim()
  },
  accessToken: null,
  expiresAtMs: 0,
  lastAuthAt: 0,
  lastAuthError: null,
  authInFlight: null,

  // Lightstreamer State
  lsClient: null,
  lsConnected: false,
  lsStatus: 'DISCONNECTED',
  lsLastError: null,
  mkSub: null,
  ixSub: null,
  currentSessionDate: null,
  subscriptions: new Map(), // symbol -> { secId, tsSub, sySub, lastUsedAt }
  quoteOnlySubs: new Map(), // symbol -> { secId, sySub } lightweight MERGE quotes for market movers
  MAX_ACTIVE_SUBS: 25, // Bounded for Render 512MB Free Tier
  MAX_QUOTE_ONLY_SUBS: 110,
  _resetIfNewCairoSession(nowMs = Date.now()) {
    try {
      const todayStr = fastCairoParts(nowMs).dateStr;
      if (this.currentSessionDate && this.currentSessionDate !== todayStr) {
        this.tradesBySymbol.clear();
      }
      this.currentSessionDate = todayStr;
    } catch (_) {}
  },

  // Market-Wide Live Statistics (from mk1)
  marketStats: {
    totalTurnover: 0,
    totalVolume: 0,
    totalTrades: 0,
    advancers: 0,
    decliners: 0,
    unchanged: 0,
    marketStatus: 'UNKNOWN',
    updatedAt: 0
  },

  // Index Statistics (ix)
  indicesStats: {
    egx30: { value: 0, changePct: 0, updatedAt: 0 },
    egx70: { value: 0, changePct: 0, updatedAt: 0 }
  },

  // Bounded Per-Symbol Live Buffers (Capped at 6,000 per stock for Render 512MB RAM safety)
  MAX_TRADES_BUFFER: 6000,
  MAX_SNAPSHOT_STAGE: 15000,
  tradesBySymbol: new Map(), // symbol -> { trades: [], seenTickets: Set, totalTradesCount: 0, buyVol: 0, sellVol: 0, cvd: 0, lastPrice: 0, snapshotComplete: false, _mutationSeq: 0 }
  summaryBySymbol: new Map(), // symbol -> quote object
  tradeListeners: new Set(),
  snapshotListeners: new Set(),
  summaryListeners: new Set(),
  onTrade(fn) {
    if (typeof fn !== 'function') return () => {};
    this.tradeListeners.add(fn);
    return () => { this.tradeListeners.delete(fn); };
  },
  onSnapshot(fn) {
    if (typeof fn !== 'function') return () => {};
    this.snapshotListeners.add(fn);
    return () => { this.snapshotListeners.delete(fn); };
  },
  onSummary(fn) {
    if (typeof fn !== 'function') return () => {};
    this.summaryListeners.add(fn);
    return () => { this.summaryListeners.delete(fn); };
  },
  _pruneTradesBuffers(keepClean = null) {
    if (this.tradesBySymbol.size <= 28) return;
    for (const k of this.tradesBySymbol.keys()) {
      if (this.tradesBySymbol.size <= 28) break;
      if (k !== keepClean && !this.subscriptions.has(k)) {
        this.tradesBySymbol.delete(k);
      }
    }
    if (this.tradesBySymbol.size > 28) {
      for (const k of this.tradesBySymbol.keys()) {
        if (this.tradesBySymbol.size <= 28) break;
        if (k !== keepClean) {
          this.tradesBySymbol.delete(k);
        }
      }
    }
  },

  // Market Master Dictionary (/api/stocks/market/1) + Unified Local Dictionary Indices
  symbolToMeta: new Map(), // canonical symbol -> meta
  isinToMeta: new Map(),   // 12-char ISIN -> meta
  tvSymbolToMeta: new Map(), // TradingView alias (e.g. EGS48271C018-EGP) -> meta
  secIdToSymbol: new Map(),
  _indexStockMeta(meta) {
    if (!meta || !meta.symbol) return;
    const clean = String(meta.symbol).replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    if (!clean) return;
    meta.symbol = clean;
    this.symbolToMeta.set(clean, meta);
    if (meta.securityId) this.secIdToSymbol.set(Number(meta.securityId), clean);
    if (meta.isin) {
      const cleanIsin = String(meta.isin).trim().toUpperCase();
      if (cleanIsin) this.isinToMeta.set(cleanIsin, meta);
    }
    if (meta.tvSymbol) {
      const rawTv = String(meta.tvSymbol).trim().toUpperCase();
      const bareTv = rawTv.replace(/^EGX:/i, '').trim();
      if (rawTv) this.tvSymbolToMeta.set(rawTv, meta);
      if (bareTv) this.tvSymbolToMeta.set(bareTv, meta);
    }
  },
  resolveStockMeta(symOrAlias) {
    const raw = String(symOrAlias || '').trim().toUpperCase();
    if (!raw) return null;
    const bare = raw.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
    const withoutEgp = bare.replace(/-EGP$/i, '').trim();
    return (
      this.symbolToMeta.get(bare) ||
      this.tvSymbolToMeta.get(raw) ||
      this.tvSymbolToMeta.get(bare) ||
      this.isinToMeta.get(bare) ||
      this.isinToMeta.get(withoutEgp) ||
      null
    );
  },
  marketMasterLoadedAt: 0,
  expiryMonitorTimer: null,
  watchdogTimer: null,
  lastAuthAttempt: 0,
  lastReconnectAttempt: 0,
  reconnectAttempts: 0,
  maxReconnectDelay: 60000,
  lastDataReceivedAt: Date.now(),
  isReconnecting: false,
  lsReconnectTimer: null,

  isStreamHealthy() {
    if (!this.lsConnected || !this.isTokenValid()) return false;
    const now = Date.now();
    try {
      // أثناء جلسة السوق الرسمية النشطة (09:00 إلى 14:30 القاهرة الأحد-الخميس)
      if (getEgxMarketPhase(now).isMarketActive && (now - this.lastDataReceivedAt > 60000)) {
        return false;
      }
    } catch (_) {}
    return true;
  },

  loadConfigFromDisk() {
    ensureDataDir();
    const tokenCacheFile = getYounitTokenCacheFile();
    const configFile = getYounitConfigFile();

    // 1. قراءة التوكن المحفوظ مسبقاً لمنع استدعاءات المصادقة المكررة
    if (fs.existsSync(tokenCacheFile)) {
      try {
        const c = JSON.parse(fs.readFileSync(tokenCacheFile, 'utf8'));
        if (c && c.token) {
          const exp = parseJwtExpMs(c.token);
          if (exp > Date.now() + 60000) {
            this.accessToken = c.token;
            this.expiresAtMs = exp;
            this.lastAuthAt = c.savedAt || Date.now();
          }
        }
      } catch (e) {}
    }

    // 2. قراءة الإعدادات والمفاتيح
    if (fs.existsSync(configFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
        if (raw.tradingId) this.credentials.tradingId = String(raw.tradingId).trim();
        if (raw.apiKey) this.credentials.apiKey = String(raw.apiKey).trim();
        if (raw.manualAccessToken && !this.accessToken) {
          this.credentials.manualAccessToken = String(raw.manualAccessToken).trim();
          this.accessToken = this.credentials.manualAccessToken;
          this.expiresAtMs = parseJwtExpMs(this.accessToken) || (Date.now() + 8 * 3600 * 1000);
        }
      } catch (e) {}
    }

    // التحديث الديناميكي للمفاتيح من متغيرات البيئة وملف .env المحلي في حال عدم وجودها في الكاش
    if (!this.credentials.tradingId || !this.credentials.apiKey) {
      this.credentials.tradingId = (this.credentials.tradingId || process.env.YOUNIT_TRADING_ID || process.env.TRADING_ID || process.env.HERMES_TRADING_ID || '').trim();
      this.credentials.apiKey = (this.credentials.apiKey || process.env.YOUNIT_API_KEY || process.env.API_KEY || process.env.YOUNIT_SECRET || process.env.HERMES_API_KEY || '').trim();
    }
    const envFile = path.join(__dirname, '..', '.env');
    if ((!this.credentials.tradingId || !this.credentials.apiKey) && fs.existsSync(envFile)) {
      try {
        const envContent = fs.readFileSync(envFile, 'utf8');
        for (const line of envContent.split(/\r?\n/)) {
          const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)?$/);
          if (!m) continue;
          const k = m[1].trim();
          const v = (m[2] || '').trim().replace(/^['"]|['"]$/g, '');
          if ((k === 'YOUNIT_TRADING_ID' || k === 'TRADING_ID' || k === 'HERMES_TRADING_ID') && !this.credentials.tradingId) {
            this.credentials.tradingId = v;
          }
          if ((k === 'YOUNIT_API_KEY' || k === 'API_KEY' || k === 'YOUNIT_SECRET' || k === 'HERMES_API_KEY') && !this.credentials.apiKey) {
            this.credentials.apiKey = v;
          }
        }
      } catch (e) {}
    }

    // 3. قراءة قائمة 545 سهم من الكاش المحلي للإقلاع الفوري في 0ms
    if (fs.existsSync(YOUNIT_MARKET_STOCKS_FILE)) {
      try {
        const stocks = JSON.parse(fs.readFileSync(YOUNIT_MARKET_STOCKS_FILE, 'utf8'));
        if (Array.isArray(stocks) && stocks.length > 0) {
          for (const s of stocks) {
            if (s.symbol && s.securityId) {
              this._indexStockMeta(s);
            }
          }
          this.marketMasterLoadedAt = Date.now();
        }
      } catch (e) {}
    }
  },

  saveTokenCache(tok) {
    ensureDataDir();
    try {
      const exp = parseJwtExpMs(tok) || (Date.now() + 8 * 3600 * 1000);
      fs.writeFileSync(getYounitTokenCacheFile(), JSON.stringify({ token: tok, expiresAtMs: exp, savedAt: Date.now() }, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch (e) {}
  },

  async saveCredentials({ tradingId, apiKey, accessToken }, _syncToGitHub = false) {
    ensureDataDir();
    if (tradingId !== undefined) this.credentials.tradingId = String(tradingId || '').trim();
    if (apiKey !== undefined) this.credentials.apiKey = String(apiKey || '').trim();
    if (accessToken !== undefined) {
      this.credentials.manualAccessToken = String(accessToken || '').trim();
      if (this.credentials.manualAccessToken) {
        this.accessToken = this.credentials.manualAccessToken;
        this.expiresAtMs = parseJwtExpMs(this.accessToken) || (Date.now() + 8 * 3600 * 1000);
        this.saveTokenCache(this.accessToken);
      }
    }

    const payload = {
      tradingId: this.credentials.tradingId,
      apiKey: this.credentials.apiKey,
      manualAccessToken: this.credentials.manualAccessToken,
      updatedAt: new Date().toISOString()
    };
    try {
      // حفظ محلي آمن فقط — يُمنع رفع مفاتيح التداول على GitHub نهائياً
      fs.writeFileSync(getYounitConfigFile(), JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch (e) {}

    this.lastAuthError = null;
    this.lsLastError = null;
    await this.authenticate(true).catch(() => null);
    if (this.accessToken) {
      this.reconnectLightstreamer();
      this.loadMarketMaster(true).catch(() => {});
    }
    return this.getStatus();
  },

  hasCredentials() {
    return Boolean((this.credentials.tradingId && this.credentials.apiKey) || this.credentials.manualAccessToken || this.accessToken);
  },

  isTokenValid() {
    if (!this.accessToken) return false;
    if (this.expiresAtMs > 0 && Date.now() >= this.expiresAtMs - 30000) return false;
    return true;
  },

  async authenticate(force = false) {
    if (!force && this.isTokenValid()) return this.accessToken;
    if (this.authInFlight) return this.authInFlight;

    // Rate-limiting & WAF flood protection: minimum 60s between automated auth calls (5m backoff on 400/401)
    const now = Date.now();
    const cooldownMs = (this.lastAuthStatus === 400 || this.lastAuthStatus === 401) ? 300000 : 60000;
    if (!force && this.lastAuthAttempt > 0 && (now - this.lastAuthAttempt < cooldownMs)) {
      return this.accessToken;
    }

    if (!this.credentials.tradingId || !this.credentials.apiKey) {
      if (this.credentials.manualAccessToken) {
        this.accessToken = this.credentials.manualAccessToken;
        this.expiresAtMs = parseJwtExpMs(this.accessToken) || (Date.now() + 8 * 3600 * 1000);
        if (this.isTokenValid()) return this.accessToken;
      }
      this.lastAuthError = 'بيانات Younit API غير مهيأة';
      return null;
    }

    this.lastAuthAttempt = now;
    this.authInFlight = (async () => {
      try {
        const res = await fetch(`${YOUNIT_BASE_URL}/api/public-keys/token`, {
          method: 'POST',
          headers: DEFAULT_HEADERS,
          body: JSON.stringify({
            tradingId: this.credentials.tradingId,
            secret: this.credentials.apiKey
          }),
          signal: AbortSignal.timeout(8000)
        });

        if (!res.ok) {
          const errTxt = await res.text().catch(() => '');
          const errSnippet = String(errTxt || '').replace(/\s+/g, ' ').trim().slice(0, 120);
          this.lastAuthStatus = res.status;
          this.lastAuthError = errSnippet
            ? `فشل مصادقة Younit (${res.status}): ${errSnippet}`
            : `فشل مصادقة Younit (${res.status})`;
          // Only invalidate token if it is already expired or unauthorized (401).
          // 403 can be transient WAF rate limit; do NOT destroy a currently valid token!
          if (res.status === 400 || res.status === 401 || (res.status === 403 && !this.isTokenValid())) {
            if (res.status === 401 || !this.isTokenValid()) {
              this.accessToken = null;
            }
            this.triggerProactiveAlert('AUTH_ERROR', `فشل مصادقة Younit API (${res.status}): يرجى التحقق من المفاتيح أو تجديدها فوراً — ${errSnippet.slice(0, 80)}`);
          }
          return null;
        }

        const json = await res.json();
        const tok = json?.data?.accessToken || json?.accessToken || null;
        if (!tok) {
          this.lastAuthError = 'لم يتم العثور على accessToken في استجابة Younit';
          return null;
        }

        this.accessToken = tok;
        this.lastAuthAt = Date.now();
        this.lastAuthStatus = 200;
        this.lastAuthError = null;
        this.expiresAtMs = parseJwtExpMs(tok) || (Date.now() + 8 * 3600 * 1000);
        this.saveTokenCache(tok);
        return tok;
      } catch (e) {
        this.lastAuthError = `تعذر الاتصال بخادم مصادقة Younit: ${e.message}`;
        return null;
      } finally {
        this.authInFlight = null;
      }
    })();
    return this.authInFlight;
  },

  async loadMarketMaster(force = false) {
    if (!force && this.symbolToMeta.size > 0 && (Date.now() - this.marketMasterLoadedAt < 3600000)) {
      return this.symbolToMeta;
    }
    const tok = await this.authenticate();
    if (!tok) return this.symbolToMeta;

    try {
      const res = await fetch(`${YOUNIT_BASE_URL}/api/stocks/market/1`, {
        headers: { ...DEFAULT_HEADERS, 'Authorization': `Bearer ${tok}` },
        signal: AbortSignal.timeout(9000)
      });
      if (res.status === 401 || res.status === 403) {
        this.lastAuthError = `انتهت صلاحية توكن Younit (${res.status})`;
        if (res.status === 401) {
          this.accessToken = null;
          this.authenticate(true).catch(() => {});
          this.triggerProactiveAlert('AUTH_ERROR', `تنبيه صلاحية توكن Younit API (${res.status}) أثناء سحب قائمة الأسهم.`);
        } else if (!this.isTokenValid()) {
          this.accessToken = null;
          this.triggerProactiveAlert('AUTH_ERROR', `تنبيه صلاحية توكن Younit API (${res.status}) أثناء سحب قائمة الأسهم.`);
        }
        return this.symbolToMeta;
      }
      if (!res.ok) return this.symbolToMeta;
      const json = await res.json();
      const items = json?.data || [];
      if (Array.isArray(items) && items.length > 0) {
        const savedList = [];
        for (const s of items) {
          const sym = s.reuterCode
            ? String(s.reuterCode).split('.')[0].trim().toUpperCase()
            : String(s.shortName || '').trim().toUpperCase();
          if (!sym || !s.id) continue;
          const existing = this.symbolToMeta.get(sym);
          const remoteName = s.name || '';
          const remoteIsAr = /[\u0600-\u06FF]/.test(remoteName);
          const preservedAr = (existing && existing.nameAr) ? existing.nameAr : (remoteIsAr ? remoteName : null);
          const preservedEn = (existing && existing.nameEn) ? existing.nameEn : (!remoteIsAr && remoteName ? remoteName : sym);
          const meta = {
            symbol: sym,
            securityId: Number(s.id),
            reuterCode: s.reuterCode || (existing ? existing.reuterCode : `${sym}.CA`),
            name: preservedAr || remoteName || (existing ? existing.name : sym),
            ...(preservedAr ? { nameAr: preservedAr } : {}),
            nameEn: preservedEn,
            isin: (existing && existing.isin) ? existing.isin : (s.isin || null),
            allowIntraDay: (existing && existing.allowIntraDay !== undefined) ? existing.allowIntraDay : Boolean(s.allowIntraDay),
            allowTPlus1: (existing && existing.allowTPlus1 !== undefined) ? existing.allowTPlus1 : Boolean(s.allowTPlus1),
            sector: (existing && existing.sector) ? existing.sector : (s.sector || null),
            tvSymbol: (existing && existing.tvSymbol) ? existing.tvSymbol : `EGX:${sym}`,
            ...(existing && existing.logoid ? { logoid: existing.logoid } : {}),
            minPrice: Number(s.minPrice || (existing ? existing.minPrice : 0)),
            maxPrice: Number(s.maxPrice || (existing ? existing.maxPrice : 0)),
            lastPrice: Number(s.lastPrice || (existing ? existing.lastPrice : 0)),
            isAuctionStock: Boolean(s.isAuctionStock)
          };
          this._indexStockMeta(meta);
          savedList.push(meta);
        }
        this.marketMasterLoadedAt = Date.now();
        // الحفاظ الصارم على ملف الـ 545 سهم المدقق وعدم استبداله إذا كانت القائمة الخارجية ناقصة التصنيفات
        if (savedList.length === 545 && savedList.every(x => x.sector && x.isin)) {
          ensureDataDir();
          try {
            fs.writeFileSync(YOUNIT_MARKET_STOCKS_FILE, JSON.stringify(savedList, null, 2), 'utf8');
          } catch (e) {}
        }
      }
    } catch (e) {}
    return this.symbolToMeta;
  },

  async getTradingInfo(symbol) {
    const clean = String(symbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    let meta = this.resolveStockMeta(clean) || this.symbolToMeta.get(clean);
    if (!meta) {
      await this.loadMarketMaster();
      meta = this.resolveStockMeta(clean) || this.symbolToMeta.get(clean);
    }
    if (!meta || !meta.securityId) return null;
    if (meta._infoFetchedAt && (Date.now() - meta._infoFetchedAt < 600000)) return meta;

    const tok = await this.authenticate();
    if (!tok) return meta;
    try {
      const res = await fetch(`${YOUNIT_BASE_URL}/api/stocks/stock-trading-info/1/${meta.securityId}`, {
        headers: { ...DEFAULT_HEADERS, 'Authorization': `Bearer ${tok}` },
        signal: AbortSignal.timeout(5000)
      });
      if (res.ok) {
        const json = await res.json();
        const d = json?.data;
        if (d) {
          if (d.isin) meta.isin = d.isin;
          if (d.minPrice) meta.minPrice = Number(d.minPrice);
          if (d.maxPrice) meta.maxPrice = Number(d.maxPrice);
          if (d.allowIntraDay !== undefined) meta.allowIntraDay = Boolean(d.allowIntraDay);
          if (d.allowTPlus1 !== undefined) meta.allowTPlus1 = Boolean(d.allowTPlus1);
          meta._infoFetchedAt = Date.now();
        }
      }
    } catch (e) {}
    return meta;
  },

  reconnectLightstreamer(forceNewClient = false) {
    if (!LightstreamerPkg || !this.isTokenValid()) {
      this.lsConnected = false;
      this.lsStatus = LightstreamerPkg ? 'NO_TOKEN' : 'CLIENT_NOT_INSTALLED';
      return false;
    }

    const now = Date.now();
    if (this.isReconnecting || (now - this.lastReconnectAttempt < 1500)) {
      return false;
    }
    this.isReconnecting = true;
    this.lastReconnectAttempt = now;

    try {
      if (this.lsReconnectTimer) {
        clearTimeout(this.lsReconnectTimer);
        this.lsReconnectTimer = null;
      }

      // تحديث ديناميكي لكلمة المرور واسم المستخدم على نفس كائن العميل القائم دون هدمه أو إلغاء الاشتراكات
      if (this.lsClient && !forceNewClient) {
        try {
          if (this.credentials.tradingId) {
            this.lsClient.connectionDetails.setUser(this.credentials.tradingId);
          }
          this.lsClient.connectionDetails.setPassword(this.accessToken);
          if (!this.lsConnected && !String(this.lsStatus || '').startsWith('CONNECTING')) {
            this.lsClient.connect();
          }
          return true;
        } catch (_) {}
      }

      if (this.lsClient) {
        try {
          if (this.lsListener && typeof this.lsClient.removeListener === 'function') {
            this.lsClient.removeListener(this.lsListener);
          }
        } catch (e) {}
        try { this.lsClient.disconnect(); } catch (e) {}
      }
      this._feedsSubscribedForClient = null;
      const { LightstreamerClient } = LightstreamerPkg;
      const client = new LightstreamerClient(YOUNIT_LS_URL, YOUNIT_LS_ADAPTER);
      if (this.credentials.tradingId) {
        client.connectionDetails.setUser(this.credentials.tradingId);
      }
      client.connectionDetails.setPassword(this.accessToken);

      // Lightstreamer Enterprise Keep-Alive & Session Recovery Options (حماية بروكسي سحابة Render ومنع الإنذارات الكاذبة)
      if (client.connectionOptions) {
        try {
          client.connectionOptions.setKeepaliveInterval(10000); // 10s heartbeat من السيرفر
          client.connectionOptions.setStalledTimeout(20000);   // 20s مهلة تعليق (ضعف النبضة لمنع إطلاق STALLED كاذب)
          client.connectionOptions.setReverseHeartbeatInterval(10000); // 10s نبض صاعد لإبقاء مقبس WebSocket نشطاً في بروكسي Render
          client.connectionOptions.setIdleTimeout(30000);      // 30s مهلة خمول
          client.connectionOptions.setSessionRecoveryTimeout(60000); // 60s للتعافي التلقائي الذاتي للجلسة
          client.connectionOptions.setRetryDelay(1500);        // 1.5s تأخير إعادة المحاولة
          client.connectionOptions.setFirstRetryMaxDelay(3000); // max 3s
        } catch (e) {}
      }

      const listener = {
        onStatusChange: (newStatus) => {
          if (this.lsClient !== client) return;
          this.lsStatus = String(newStatus || 'UNKNOWN');
          this.lsConnected = this.lsStatus.startsWith('CONNECTED:');
          if (this.lsConnected) {
            this.lsLastError = null;
            this.reconnectAttempts = 0; // تصفير عداد المحاولات عند استقرار الاتصال
            this.lastDataReceivedAt = Date.now();
            if (this._feedsSubscribedForClient !== client) {
              this._feedsSubscribedForClient = client;
              this.subscribeMarketWideFeeds();
              this.resubscribeActiveSymbols();
              if (Array.isArray(this.coreQuoteSymbols) && this.coreQuoteSymbols.length > 0) {
                this.subscribeMarketQuotes(this.coreQuoteSymbols);
              }
            }
          } else if (this.lsStatus === 'STALLED') {
            // احترام دورة التعافي الذاتي للعميل ومنع التدمير العشوائي؛ نتدخل فقط إذا استمر التعليق لأكثر من 15 ثانية
            this.scheduleLsAutoReconnect(15000);
          } else if (this.lsStatus === 'DISCONNECTED:WILL-RETRY') {
            // العميل يتعافى ذاتياً ويحافظ على الجلسة؛ لا يتم هدم الكائن إطلاقاً
          } else if (this.lsStatus === 'DISCONNECTED' || this.lsStatus === 'DISCONNECTED:DONE') {
            this._feedsSubscribedForClient = null;
            this.scheduleLsAutoReconnect();
          }
        },
        onServerError: (errorCode, errorMessage) => {
          if (this.lsClient !== client) return;
          this.lsConnected = false;
          this.lsLastError = `Lightstreamer Error ${errorCode}: ${errorMessage}`;
          const isAuthError = (errorCode === 1 || errorCode === 2 || String(errorMessage).toLowerCase().includes('auth'));
          if (isAuthError) {
            this.triggerProactiveAlert('AUTH_ERROR', `رفض بث Younit Lightstreamer (${errorCode}): ${errorMessage}`);
            // تجديد التوكن تلقائياً وفورياً وإعادة الربط دون أي توقف يدوي
            if (this.credentials.tradingId && this.credentials.apiKey) {
              setTimeout(async () => {
                if (this.lsClient !== client) return;
                try {
                  const tok = await this.authenticate(true);
                  if (tok && this.lsClient === client) {
                    this.lsClient.connectionDetails.setPassword(tok);
                    this.lsClient.connect();
                  } else if (this.lsClient === client) {
                    this.reconnectLightstreamer(true);
                  }
                } catch (e) {}
              }, 1500);
            }
          } else {
            // معالجة أخطاء السيرفر الأخرى (مثل كود 60 Session Recovery Failed وكود 30 Server Overloaded) بالتراجع التدريجي
            this.scheduleLsAutoReconnect();
          }
        }
      };
      this.lsListener = listener;
      this.lsClient = client;
      client.addListener(listener);
      client.connect();
      return true;
    } catch (e) {
      this.lsConnected = false;
      this.lsLastError = e.message;
      return false;
    } finally {
      this.isReconnecting = false;
    }
  },

  scheduleLsAutoReconnect(overrideDelayMs = null) {
    if (this.lsReconnectTimer) return;
    if (!LightstreamerPkg) return;

    this.reconnectAttempts = (this.reconnectAttempts || 0) + 1;
    let delayMs = overrideDelayMs;
    if (typeof delayMs !== 'number') {
      // خوارزمية التراجع التدريجي الذكي مع الإزاحة العشوائية (Exponential Backoff with Jitter)
      const backoff = Math.min(this.maxReconnectDelay || 60000, 2000 * Math.pow(1.5, Math.min(this.reconnectAttempts, 8)));
      const jitter = Math.floor(Math.random() * 1000);
      delayMs = Math.round(backoff + jitter);
    }

    this.lsReconnectTimer = setTimeout(async () => {
      this.lsReconnectTimer = null;
      if (!this.lsConnected && !String(this.lsStatus || '').startsWith('CONNECTING')) {
        if (!this.isTokenValid() && this.credentials.tradingId && this.credentials.apiKey) {
          try { await this.authenticate(true); } catch (e) {}
        }
        if (this.isTokenValid()) {
          this.reconnectLightstreamer(this.reconnectAttempts > 3);
        }
      }
    }, delayMs);
    if (this.lsReconnectTimer && this.lsReconnectTimer.unref) this.lsReconnectTimer.unref();
  },

  resubscribeActiveSymbols() {
    if (!this.lsConnected || !this.lsClient) return;
    const symbols = Array.from(this.subscriptions.keys());
    for (const sym of symbols) {
      this.ensureSubscribed(sym, true).catch(() => {});
    }
    const qSymbols = Array.from(this.quoteOnlySubs.keys());
    if (qSymbols.length) {
      const staleSubs = new Set();
      for (const info of this.quoteOnlySubs.values()) {
        if (info && info.sySub) staleSubs.add(info.sySub);
      }
      for (const oldSub of staleSubs) {
        try { this.lsClient.unsubscribe(oldSub); } catch (_) {}
      }
      this.quoteOnlySubs.clear();
      this.subscribeMarketQuotes(qSymbols);
    }
  },

  subscribeMarketQuotes(symbols = []) {
    if (!LightstreamerPkg || !this.lsClient || !this.lsConnected || !this.isTokenValid()) return 0;
    const fields = [
      'm_SymbolID', 'm_Reuters', 'm_LastTradePrice', 'm_LastTradeVolume',
      'm_OpenPrice', 'm_ClosePrice', 'm_DailyHighPrice', 'm_DailyLowPrice',
      'm_ReferencePrice', 'm_adjustedYestClose', 'm_MinPrice', 'm_MaxPrice',
      'm_BidPrice', 'm_BidVol', 'm_AskPrice', 'm_AskVol',
      'm_TotalBids', 'm_TotalAsks', 'm_TradedVolume', 'm_TradedValue',
      'm_TradesCount', 'm_Change', 'm_PercentChange', 'm_TOP', 'm_TOV'
    ];
    const itemsToSub = [];
    const itemToSym = new Map();
    for (const rawSym of symbols) {
      if (this.quoteOnlySubs.size + itemsToSub.length >= (this.MAX_QUOTE_ONLY_SUBS || 110)) break;
      const clean = String(rawSym || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
      if (!clean || this.subscriptions.has(clean) || this.quoteOnlySubs.has(clean)) continue;
      const meta = this.symbolToMeta.get(clean);
      if (!meta || !meta.securityId) continue;
      const itemName = `sy${meta.securityId}`;
      itemsToSub.push(itemName);
      itemToSym.set(itemName, { clean, secId: meta.securityId });
    }
    if (!itemsToSub.length) return 0;
    try {
      const { Subscription } = LightstreamerPkg;
      const batchSub = new Subscription('MERGE', itemsToSub, fields);
      batchSub.setDataAdapter(YOUNIT_LS_ADAPTER);
      batchSub.setRequestedSnapshot('yes');
      batchSub.addListener({
        onItemUpdate: (update) => {
          const item = update.getItemName();
          const mapped = itemToSym.get(item);
          const rawSecId = String(item || '').replace(/^sy/, '');
          const sym = mapped ? mapped.clean : (this.secIdToSymbol.get(Number(rawSecId)) || this.secIdToSymbol.get(rawSecId));
          if (sym && !this.subscriptions.has(sym)) this.handleSummaryUpdate(sym, update);
        }
      });
      this.lsClient.subscribe(batchSub);
      for (const [, info] of itemToSym.entries()) {
        this.quoteOnlySubs.set(info.clean, { secId: info.secId, sySub: batchSub });
      }
      return itemsToSub.length;
    } catch (e) {
      this.lsLastError = e.message;
      return 0;
    }
  },

  // اشتراك دائم في بث السوق الكلي mk1 ومؤشر EGX70
  subscribeMarketWideFeeds() {
    if (!LightstreamerPkg || !this.lsClient || !this.lsConnected) return;
    try {
      const { Subscription } = LightstreamerPkg;
      if (this.mkSub) {
        try { this.lsClient.unsubscribe(this.mkSub); } catch (_) {}
        this.mkSub = null;
      }
      if (this.ixSub) {
        try { this.lsClient.unsubscribe(this.ixSub); } catch (_) {}
        this.ixSub = null;
      }

      // 1. بث السوق المصري الشامل (mk1)
      const mkSub = new Subscription('MERGE', ['mk1'], [
        'm_TradedValue', 'm_TradedVolume', 'm_TradesCount',
        'm_EnglishName', 'm_ArabicName', 'm_MarketStatus',
        'm_TradedSymCount', 'm_AdvTradesCount', 'm_DclnTradesCount', 'm_UnchgTradesCount'
      ]);
      mkSub.setDataAdapter(YOUNIT_LS_ADAPTER);
      mkSub.setRequestedSnapshot('yes');
      mkSub.addListener({
        onItemUpdate: (up) => {
          this.lastDataReceivedAt = Date.now();
          this.marketStats = {
            totalTurnover: Number(up.getValue('m_TradedValue') || this.marketStats.totalTurnover || 0),
            totalVolume: Number(up.getValue('m_TradedVolume') || this.marketStats.totalVolume || 0),
            totalTrades: Number(up.getValue('m_TradesCount') || this.marketStats.totalTrades || 0),
            advancers: Number(up.getValue('m_AdvTradesCount') || this.marketStats.advancers || 0),
            decliners: Number(up.getValue('m_DclnTradesCount') || this.marketStats.decliners || 0),
            unchanged: Number(up.getValue('m_UnchgTradesCount') || this.marketStats.unchanged || 0),
            tradedSymbols: Number(up.getValue('m_TradedSymCount') || this.marketStats.tradedSymbols || 0),
            marketStatus: String(up.getValue('m_MarketStatus') || this.marketStats.marketStatus),
            updatedAt: Date.now()
          };
        }
      });
      this.lsClient.subscribe(mkSub);
      this.mkSub = mkSub;

      // 2. بث مؤشرات السوق الحية (ix70, ix3)
      const ixSub = new Subscription('MERGE', ['ix70', 'ix3'], [
        'm_IndexID', 'm_IndexName', 'm_EnglishName', 'm_IndexValue', 'm_NetChange', 'm_PrecentChange'
      ]);
      ixSub.setDataAdapter(YOUNIT_LS_ADAPTER);
      ixSub.setRequestedSnapshot('yes');
      ixSub.addListener({
        onItemUpdate: (up) => {
          this.lastDataReceivedAt = Date.now();
          const item = up.getItemName();
          const val = Number(up.getValue('m_IndexValue') || 0);
          const chgPct = Number(up.getValue('m_PrecentChange') || 0);
          if (val > 0) {
            if (item === 'ix70') {
              this.indicesStats.egx70 = { value: val, changePct: chgPct, updatedAt: Date.now() };
            } else if (item === 'ix3') {
              this.indicesStats.egx30 = { value: val, changePct: chgPct, updatedAt: Date.now() };
            }
          }
        }
      });
      this.lsClient.subscribe(ixSub);
      this.ixSub = ixSub;
    } catch (e) {}
  },

  _finalizeSnapshot(clean) {
    let b = this.tradesBySymbol.get(clean);
    if (!b) {
      b = { trades: [], seenTickets: new Set(), totalTradesCount: 0, buyVol: 0, sellVol: 0, cvd: 0, lastPrice: 0, snapshotComplete: true, _mutationSeq: 0 };
      this.tradesBySymbol.set(clean, b);
    }
    if (Array.isArray(b._snapPending) && b._snapPending.length > 0) {
      for (let i = 0; i < b._snapPending.length; i++) b.trades.push(b._snapPending[i]);
      b._snapPending.length = 0;
    }
    b._snapCutoff = null;
    b.snapshotComplete = true;
    b._mutationSeq = (b._mutationSeq || 0) + 1;
    const sorted = this._getSortedTrades(b);
    if (b.trades.length > this.MAX_TRADES_BUFFER) {
      b.trades.length = this.MAX_TRADES_BUFFER;
      b._sortedCache = b.trades;
      b._sortedLen = b.trades.length;
      b._sortedSeq = b._mutationSeq;
      b._sortedTotalCount = b.totalTradesCount;
    } else {
      b._sortedCache = sorted;
    }
    if (this.snapshotListeners && this.snapshotListeners.size > 0) {
      for (const fn of this.snapshotListeners) {
        try { fn(clean, b); } catch (_) {}
      }
    }
    return b;
  },

  async ensureSubscribed(symbol, forceResub = false) {
    if (!LightstreamerPkg || !this.lsClient || !this.isTokenValid()) return false;
    const rawClean = String(symbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    const resolvedMeta = this.resolveStockMeta(rawClean);
    const clean = resolvedMeta ? resolvedMeta.symbol : rawClean;
    if (!clean) return false;

    const existing = this.subscriptions.get(clean);
    if (existing && !forceResub) {
      existing.lastUsedAt = Date.now();
      return true;
    }

    if (!this._pendingSubPromises) this._pendingSubPromises = new Map();
    const lockKey = `${clean}:${forceResub ? 1 : 0}`;
    if (this._pendingSubPromises.has(lockKey)) {
      return await this._pendingSubPromises.get(lockKey);
    }

    const subTask = (async () => {
      // الاعتماد الفوري على كاش الـ 545 سهم في الذاكرة لتفادي إغراق جدار الحماية (WAF) بطلبات REST متزامنة
      let meta = resolvedMeta || this.symbolToMeta.get(clean);
      if (!meta || !meta.securityId) {
        meta = await this.getTradingInfo(clean);
      }
      if (!meta || !meta.securityId) return false;

      const curExisting = this.subscriptions.get(clean);
      if (curExisting && forceResub) {
        try {
          if (curExisting.tsSub) this.lsClient.unsubscribe(curExisting.tsSub);
          if (curExisting.sySub) this.lsClient.unsubscribe(curExisting.sySub);
        } catch (e) {}
      } else if (curExisting && !forceResub) {
        curExisting.lastUsedAt = Date.now();
        return true;
      }

      // Enforce bounded active subscriptions for Render 512MB RAM
      if (!curExisting && this.subscriptions.size >= this.MAX_ACTIVE_SUBS) {
        let oldestSym = null;
        let oldestAt = Infinity;
        for (const [k, v] of this.subscriptions.entries()) {
          if (v.lastUsedAt < oldestAt) {
            oldestAt = v.lastUsedAt;
            oldestSym = k;
          }
        }
        if (oldestSym) {
          const oldSub = this.subscriptions.get(oldestSym);
          try {
            if (oldSub.tsSub) this.lsClient.unsubscribe(oldSub.tsSub);
            if (oldSub.sySub) this.lsClient.unsubscribe(oldSub.sySub);
          } catch (e) {}
          this.subscriptions.delete(oldestSym);
          this.tradesBySymbol.delete(oldestSym);
        }
      }
      this._pruneTradesBuffers(clean);
      if (this.quoteOnlySubs.has(clean)) {
        this.quoteOnlySubs.delete(clean);
      }

      try {
        const { Subscription } = LightstreamerPkg;
        const secId = meta.securityId;

        // 1. اشتراك صفقات السهم الحية — وضع COMMAND الرسمي
        const tsSub = new Subscription('COMMAND', [`ts${secId}`], [
          'key', 'command', 'm_TicketNumber', 'm_TradePrice', 'm_TradeVolume',
          'm_LastUpdated', 'TransactionType', 'm_PriceChgFromClose', 'm_PercentChgFromClose'
        ]);
        tsSub.setDataAdapter(YOUNIT_LS_ADAPTER);
        tsSub.setRequestedSnapshot('yes');
        tsSub.addListener({
          onItemUpdate: (update) => {
            this.handleTradeUpdate(clean, update);
          },
          onEndOfSnapshot: () => {
            this._finalizeSnapshot(clean);
          }
        });

        // 2. اشتراك إحصائيات السهم الحية ومستويات العرض والطلب (BBO) و IEP
        const sySub = new Subscription('MERGE', [`sy${secId}`], [
          'm_SymbolID', 'm_Reuters', 'm_LastTradePrice', 'm_LastTradeVolume',
          'm_OpenPrice', 'm_ClosePrice', 'm_DailyHighPrice', 'm_DailyLowPrice',
          'm_ReferencePrice', 'm_adjustedYestClose', 'm_MinPrice', 'm_MaxPrice',
          'm_BidPrice', 'm_BidVol', 'm_AskPrice', 'm_AskVol',
          'm_TotalBids', 'm_TotalAsks', 'm_TradedVolume', 'm_TradedValue',
          'm_TradesCount', 'm_Change', 'm_PercentChange', 'm_TOP', 'm_TOV'
        ]);
        sySub.setDataAdapter(YOUNIT_LS_ADAPTER);
        sySub.setRequestedSnapshot('yes');
        sySub.addListener({
          onItemUpdate: (update) => {
            this.handleSummaryUpdate(clean, update);
          }
        });

        this.lsClient.subscribe(tsSub);
        this.lsClient.subscribe(sySub);
        this.subscriptions.set(clean, { secId, tsSub, sySub, lastUsedAt: Date.now() });
        return true;
      } catch (e) {
        this.lsLastError = e.message;
        return false;
      }
    })();

    this._pendingSubPromises.set(lockKey, subTask);
    try {
      return await subTask;
    } finally {
      this._pendingSubPromises.delete(lockKey);
    }
  },

  handleTradeUpdate(symbol, update) {
    try {
      this._resetIfNewCairoSession();
      this.lastDataReceivedAt = Date.now();
      const cmd = String(update.getValue('command') || 'ADD').toUpperCase();
      if (cmd === 'DELETE') return;

      const ticket = String(update.getValue('m_TicketNumber') || update.getValue('key') || '').trim();
      const price = Number(update.getValue('m_TradePrice') || 0);
      const qty = Number(update.getValue('m_TradeVolume') || 0);
      const rawTime = String(update.getValue('m_LastUpdated') || '').trim();
      const txTypeRaw = String(update.getValue('TransactionType') || '').toUpperCase();
      if (!price || !qty) return;

      let buf = this.tradesBySymbol.get(symbol);
      if (!buf) {
        buf = { trades: [], seenTickets: new Set(), totalTradesCount: 0, buyVol: 0, sellVol: 0, cvd: 0, lastPrice: 0, snapshotComplete: false, _mutationSeq: 0 };
        this.tradesBySymbol.set(symbol, buf);
      }

      if (ticket && buf.seenTickets.has(ticket)) return;
      if (ticket) {
        buf.seenTickets.add(ticket);
        if (buf.seenTickets.size > 15000) {
          const first = buf.seenTickets.values().next().value;
          if (first) buf.seenTickets.delete(first);
        }
      }

      // تحديد نوع الصفقة: B = شراء هجومي (أخضر)، S = بيع هجومي (أحمر)
      const isSell = txTypeRaw === 'S' || txTypeRaw.includes('SELL') || txTypeRaw === 'ASK';
      const type = isSell ? 'SELL' : 'BUY';

      // توقيت التنفيذ الدقيق بتوقيت القاهرة: Lightstreamer يرسل m_LastUpdated بصيغة UTC مباشرة
      const nowMs = Date.now();
      const tsMs = parseYounitTradeTimestampMs(rawTime, nowMs);
      const cairo = fastCairoParts(tsMs);
      const timeStr = cairo.timeSecStr || `${cairo.timeStr}:${String(new Date(tsMs).getUTCSeconds()).padStart(2, '0')}`;

      const orderNumber = ticket || `YT_${tsMs}`;
      const _ticketNum = extractTicketNum(orderNumber);

      const tradeObj = {
        orderNumber,
        _ticketNum,
        time: tsMs,
        timeStr,
        price: Number(price.toFixed(3)),
        qty,
        value: Math.round(price * qty),
        type,
        tick: 0,
        count: 1,
        source: 'YOUNIT_LIVE'
      };

      const isSnapItem = Boolean(typeof update.isSnapshot === 'function' && update.isSnapshot());

      if (isSnapItem) {
        // أثناء اللقطة الأولية: تجميع O(1) بدون إطلاق tradeListeners مع إبقاء buf.trades <= MAX_TRADES_BUFFER دائماً
        if (buf.trades.length < this.MAX_TRADES_BUFFER) {
          buf.trades.push(tradeObj);
        } else {
          if (!buf._snapCutoff) {
            buf.trades.sort(compareTradesDesc);
            buf._snapCutoff = buf.trades[buf.trades.length - 1];
          }
          if (compareTradesDesc(tradeObj, buf._snapCutoff) < 0) {
            if (!buf._snapPending) buf._snapPending = [];
            buf._snapPending.push(tradeObj);
            if (buf._snapPending.length >= 1000) {
              for (let i = 0; i < buf._snapPending.length; i++) buf.trades.push(buf._snapPending[i]);
              buf._snapPending.length = 0;
              buf.trades.sort(compareTradesDesc);
              if (buf.trades.length > this.MAX_TRADES_BUFFER) buf.trades.length = this.MAX_TRADES_BUFFER;
              buf._snapCutoff = buf.trades[buf.trades.length - 1];
            }
          }
        }
        buf._mutationSeq = (buf._mutationSeq || 0) + 1;
        buf.totalTradesCount += 1;
        if (type === 'BUY') {
          buf.buyVol += qty;
          buf.cvd += qty;
        } else {
          buf.sellVol += qty;
          buf.cvd -= qty;
        }
        buf.lastPrice = price;
        return;
      }

      const prevP = (buf.lastPrice && buf.lastPrice > 0) ? buf.lastPrice : (buf.trades.length ? buf.trades[0].price : price);
      tradeObj.tick = price > prevP ? 1 : (price < prevP ? -1 : 0);
      buf.lastPrice = price;

      buf._mutationSeq = (buf._mutationSeq || 0) + 1;
      buf.totalTradesCount += 1;
      if (type === 'BUY') {
        buf.buyVol += qty;
        buf.cvd += qty;
      } else {
        buf.sellVol += qty;
        buf.cvd -= qty;
      }

      // الحفاظ على الترتيب في O(1) للصفقات الواردة لحظياً مع إبقاء كاش الفرز صالحاً وحد الـ 6000 صارماً
      if (buf.trades.length === 0 || compareTradesDesc(tradeObj, buf.trades[0]) <= 0) {
        buf.trades.unshift(tradeObj);
        if (buf.trades.length > this.MAX_TRADES_BUFFER) {
          buf.trades.pop();
        }
        buf._sortedCache = buf.trades;
        buf._sortedSeq = buf._mutationSeq;
        buf._sortedLen = buf.trades.length;
        buf._sortedTotalCount = buf.totalTradesCount;
      } else {
        buf.trades.push(tradeObj);
        if (buf.trades.length > this.MAX_TRADES_BUFFER) {
          buf.trades.sort(compareTradesDesc);
          buf.trades.length = this.MAX_TRADES_BUFFER;
          buf._sortedCache = buf.trades;
          buf._sortedSeq = buf._mutationSeq;
          buf._sortedLen = buf.trades.length;
          buf._sortedTotalCount = buf.totalTradesCount;
        }
      }

      if (this.tradeListeners && this.tradeListeners.size > 0) {
        for (const fn of this.tradeListeners) {
          try { fn(symbol, tradeObj, buf); } catch (_) {}
        }
      }
    } catch (e) {}
  },

  handleSummaryUpdate(symbol, update) {
    try {
      this.lastDataReceivedAt = Date.now();
      const price = Number(update.getValue('m_LastTradePrice') || 0);
      const high = Number(update.getValue('m_DailyHighPrice') || 0);
      const low = Number(update.getValue('m_DailyLowPrice') || 0);
      const open = Number(update.getValue('m_OpenPrice') || 0);
      const close = Number(update.getValue('m_ClosePrice') || update.getValue('m_ReferencePrice') || 0);
      const volume = Number(update.getValue('m_TradedVolume') || 0);
      const value = Number(update.getValue('m_TradedValue') || 0);
      const tradeCount = Number(update.getValue('m_TradesCount') || 0);
      const change = Number(update.getValue('m_Change') || 0);
      const changePct = Number(update.getValue('m_PercentChange') || 0);
      const bestBid = Number(update.getValue('m_BidPrice') || 0);
      const bidVol = Number(update.getValue('m_BidVol') || 0);
      const bestAsk = Number(update.getValue('m_AskPrice') || 0);
      const askVol = Number(update.getValue('m_AskVol') || 0);
      const totalBids = Number(update.getValue('m_TotalBids') || 0);
      const totalAsks = Number(update.getValue('m_TotalAsks') || 0);
      const iep = Number(update.getValue('m_TOP') || 0);
      const iepVol = Number(update.getValue('m_TOV') || 0);
      const minPrice = Number(update.getValue('m_MinPrice') || 0);
      const maxPrice = Number(update.getValue('m_MaxPrice') || 0);

      if (!price && !volume && !bestBid && !bestAsk) return;

      const cur = this.summaryBySymbol.get(symbol) || {};
      const nextSummary = {
        symbol,
        price: price || cur.price || 0,
        open: open || cur.open || 0,
        high: high || cur.high || price || 0,
        low: low || cur.low || price || 0,
        close: close || cur.close || 0,
        volume: volume || cur.volume || 0,
        value: value || cur.value || 0,
        tradeCount: tradeCount || cur.tradeCount || 0,
        change: !isNaN(change) ? change : (cur.change || 0),
        changePct: !isNaN(changePct) ? changePct : (cur.changePct || 0),
        bestBid: bestBid || cur.bestBid || 0,
        bidVol: bidVol || cur.bidVol || 0,
        bestAsk: bestAsk || cur.bestAsk || 0,
        askVol: askVol || cur.askVol || 0,
        totalBids: totalBids || cur.totalBids || 0,
        totalAsks: totalAsks || cur.totalAsks || 0,
        iep: iep || cur.iep || 0,
        iepVol: iepVol || cur.iepVol || 0,
        minPrice: minPrice || cur.minPrice || 0,
        maxPrice: maxPrice || cur.maxPrice || 0,
        updatedAt: Date.now()
      };
      this.summaryBySymbol.set(symbol, nextSummary);
      if (this.summaryListeners && this.summaryListeners.size > 0) {
        for (const fn of this.summaryListeners) {
          try { fn(symbol, nextSummary); } catch (_) {}
        }
      }
    } catch (e) {}
  },

  getLiveQuote(symbol) {
    if (!this.lsConnected || !this.isTokenValid()) return null;
    const rawClean = String(symbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    if (!rawClean) return null;
    const meta = this.resolveStockMeta(rawClean) || this.symbolToMeta.get(rawClean);
    const clean = meta ? meta.symbol : rawClean;
    const sum = this.summaryBySymbol.get(clean) || this.summaryBySymbol.get(rawClean);
    if (sum && sum.price > 0) {
      return {
        symbol: clean,
        lastTradePrice: sum.price,
        openPrice: sum.open || sum.price,
        highPrice: sum.high || sum.price,
        lowPrice: sum.low || sum.price,
        closePrice: sum.close || sum.price,
        cumVolume: sum.volume || 0,
        cumTradeValue: sum.value || 0,
        change: sum.change || 0,
        changePct: sum.changePct || 0,
        tradeCount: sum.tradeCount || 0,
        bestBid: sum.bestBid || 0,
        bidVol: sum.bidVol || 0,
        bestAsk: sum.bestAsk || 0,
        askVol: sum.askVol || 0,
        totalBids: sum.totalBids || 0,
        totalAsks: sum.totalAsks || 0,
        iep: sum.iep || 0,
        iepVol: sum.iepVol || 0,
        minPrice: sum.minPrice || (meta ? meta.minPrice : 0),
        maxPrice: sum.maxPrice || (meta ? meta.maxPrice : 0),
        source: 'YOUNIT_LIVE'
      };
    }
    return null;
  },

  _getSortedTrades(buf) {
    if (!buf || !Array.isArray(buf.trades) || (buf.trades.length === 0 && (!buf._snapPending || buf._snapPending.length === 0))) return [];
    if (Array.isArray(buf._snapPending) && buf._snapPending.length > 0) {
      for (let i = 0; i < buf._snapPending.length; i++) buf.trades.push(buf._snapPending[i]);
      buf._snapPending.length = 0;
      buf.trades.sort(compareTradesDesc);
      if (buf.trades.length > this.MAX_TRADES_BUFFER) buf.trades.length = this.MAX_TRADES_BUFFER;
      buf._snapCutoff = buf.trades[buf.trades.length - 1];
      buf._sortedCache = null;
    }
    const len = buf.trades.length;
    const seq = Number(buf._mutationSeq || 0);
    if (
      buf._sortedCache &&
      buf._sortedSeq === seq &&
      buf._sortedLen === len &&
      buf._sortedTotalCount === buf.totalTradesCount
    ) {
      return buf._sortedCache;
    }
    const sorted = [...buf.trades].sort(compareTradesDesc);
    // إعادة معايرة إشارة التيك زمنياً من الأقدم للأحدث لضمان دقة ألوان اللقطة الأولية
    if (sorted.length > 1) {
      let prevPrice = Number(sorted[sorted.length - 1].price || 0);
      for (let i = sorted.length - 2; i >= 0; i--) {
        const p = Number(sorted[i].price || 0);
        if (sorted[i].source === 'YOUNIT_LIVE') {
          sorted[i].tick = p > prevPrice ? 1 : (p < prevPrice ? -1 : 0);
        }
        if (p > 0) prevPrice = p;
      }
    }
    buf.trades = sorted;
    buf._sortedCache = sorted;
    buf._sortedSeq = seq;
    buf._sortedLen = len;
    buf._sortedTotalCount = buf.totalTradesCount;
    return sorted;
  },

  // Primary Execution Router with Seamless Fallback to Halan V39 & Continuous Session Tape
  async getTradesWithFailover(symbol, isin, halanFallbackFn) {
    const rawClean = String(symbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    const resolvedMeta = this.resolveStockMeta(rawClean) || (isin ? this.resolveStockMeta(isin) : null);
    const clean = resolvedMeta ? resolvedMeta.symbol : rawClean;
    if (!clean) {
      return { source: 'HALAN_V39', latencyMs: null, trades: [], totalTrades: 0, fallbackReason: 'رمز السهم غير محدد' };
    }

    this._resetIfNewCairoSession();
    let buf = this.tradesBySymbol.get(clean);
    if (!buf) {
      buf = { trades: [], seenTickets: new Set(), totalTradesCount: 0, buyVol: 0, sellVol: 0, cvd: 0, lastPrice: 0, snapshotComplete: false, _mutationSeq: 0 };
      this.tradesBySymbol.set(clean, buf);
    }

    const healthy = this.isStreamHealthy();

    if (healthy) {
      // ضمان الاشتراك في السهم وانتظار اكتمال لقطة Lightstreamer الأولية أو استقرارها لفترة محكومة (<= 950ms)
      await this.ensureSubscribed(clean).catch(() => false);
      if (!buf.snapshotComplete && this.lsConnected && !isDryRunMode()) {
        let lastLen = buf.trades.length;
        let stableTicks = 0;
        for (let w = 0; w < 19 && !buf.snapshotComplete; w++) {
          await new Promise(r => setTimeout(r, 50));
          const expectedCnt = Number(this.summaryBySymbol.get(clean)?.tradeCount || 0);
          if (buf.trades.length > 0 && buf.trades.length === lastLen) {
            stableTicks += 1;
            if (stableTicks >= 5 && (expectedCnt <= 0 || buf.totalTradesCount >= expectedCnt * 0.9)) break;
          } else {
            stableTicks = 0;
            lastLen = buf.trades.length;
          }
        }
      }

      if (buf.trades.length > 0) {
        const sortedTrades = this._getSortedTrades(buf);
        const expectedCnt = Number(this.summaryBySymbol.get(clean)?.tradeCount || 0);
        return {
          source: 'YOUNIT_LIVE',
          latencyMs: 0,
          trades: sortedTrades,
          totalTrades: Math.max(buf.totalTradesCount, expectedCnt, sortedTrades.length),
          snapshotComplete: Boolean(buf.snapshotComplete),
          fallbackReason: null
        };
      }
    }

    // Seamless Automatic Fallback to Halan V39 (0ms فوري دون أي حلقات نوم blocking)
    const halanTrades = typeof halanFallbackFn === 'function' ? await halanFallbackFn() : [];

    // بناء وتلقيح شريط الصفقات الموحد (Unified Continuous Session Tape) مع منع التكرار
    if (Array.isArray(halanTrades) && halanTrades.length > 0) {
      const nowMs = Date.now();
      let insertedAny = false;
      for (let i = halanTrades.length - 1; i >= 0; i--) {
        const rawHt = halanTrades[i];
        if (!rawHt) continue;
        let normTime = Number(rawHt.time || 0) || nowMs;
        let wasNormalized = Boolean(rawHt._timeNormalized);
        if (rawHt.source !== 'YOUNIT_LIVE' && !wasNormalized) {
          normTime -= getCairoOffsetSec(normTime) * 1000;
          wasNormalized = true;
        }
        const ordNo = rawHt.orderNumber || rawHt.ticket;
        const ht = {
          ...rawHt,
          source: rawHt.source || 'HALAN_V39',
          time: normTime,
          _timeNormalized: wasNormalized,
          orderNumber: ordNo,
          _ticketNum: rawHt._ticketNum !== undefined ? rawHt._ticketNum : extractTicketNum(ordNo)
        };
        const tKey = String(ht.orderNumber || ht.ticket || `${ht.timeStr || ''}_${ht.price}_${ht.qty}_${ht.type}`);
        if (!buf.seenTickets.has(tKey)) {
          buf.seenTickets.add(tKey);
          buf.trades.push(ht);
          insertedAny = true;
          buf.totalTradesCount = Math.max(buf.totalTradesCount, buf.trades.length);
        }
      }
      if (insertedAny) {
        buf._mutationSeq = (buf._mutationSeq || 0) + 1;
        if (buf.trades.length > 1) {
          buf.trades = this._getSortedTrades(buf);
        }
      }
      if (buf.seenTickets.size > 15000) {
        while (buf.seenTickets.size > 15000) {
          const first = buf.seenTickets.values().next().value;
          if (!first) break;
          buf.seenTickets.delete(first);
        }
      }
      if (buf.trades.length > this.MAX_TRADES_BUFFER) {
        buf.trades.length = this.MAX_TRADES_BUFFER;
      }
    }

    if (healthy && buf.trades.length > 0 && buf.trades.some(t => t && t.source === 'YOUNIT_LIVE')) {
      const sortedTrades = this._getSortedTrades(buf);
      const expectedCnt = Number(this.summaryBySymbol.get(clean)?.tradeCount || 0);
      return {
        source: 'YOUNIT_LIVE',
        latencyMs: 0,
        trades: sortedTrades,
        totalTrades: Math.max(buf.totalTradesCount, expectedCnt, sortedTrades.length),
        snapshotComplete: Boolean(buf.snapshotComplete),
        fallbackReason: null
      };
    }

    let reason = 'في انتظار استقبال صفقات السهم من بث Younit';
    if (!this.hasCredentials()) reason = 'مفاتيح Younit API غير مضافة';
    else if (!LightstreamerPkg) reason = 'مكتبة Lightstreamer غير مثبتة محلياً';
    else if (this.lastAuthError) reason = this.lastAuthError;
    else if (!this.isTokenValid()) reason = 'انتهت صلاحية توكن Younit';
    else if (!this.lsConnected) reason = this.lsLastError || `حالة البث: ${this.lsStatus}`;
    else if (!healthy) reason = 'تم رصد تجمد في تدفق بيانات البث (Zombie Stream)';

    const unifiedTrades = (buf && buf.trades && buf.trades.length > 0)
      ? [...buf.trades].sort(compareTradesDesc)
      : (halanTrades || []);

    return {
      source: 'HALAN_V39',
      latencyMs: null,
      trades: unifiedTrades,
      totalTrades: Math.max(buf ? buf.totalTradesCount : 0, unifiedTrades.length),
      fallbackReason: reason
    };
  },

  getAlertState() {
    const now = Date.now();
    const remainingMs = this.expiresAtMs > 0 ? (this.expiresAtMs - now) : null;
    const isExpiringSoon = remainingMs !== null && remainingMs > 0 && remainingMs <= 15 * 60 * 1000;
    const isExpired = remainingMs !== null && remainingMs <= 0 && this.hasCredentials();
    const lsErrStr = this.lsLastError ? String(this.lsLastError.message || this.lsLastError) : '';
    const hasAuthErr = Boolean(this.lastAuthError || (lsErrStr && lsErrStr.toLowerCase().includes('auth')));

    let level = 'OK';
    let message = null;
    if (hasAuthErr) {
      level = 'ERROR';
      message = this.lastAuthError || lsErrStr || 'خطأ في المصادقة';
    } else if (isExpired) {
      level = 'EXPIRED';
      message = 'انتهت صلاحية توكن Younit API — المنصة تعمل الآن بخط Halan V39 الاحتياطي.';
    } else if (isExpiringSoon) {
      const mins = Math.max(1, Math.round(remainingMs / 60000));
      level = 'WARNING';
      message = `تنبيه استباقي: صلاحية توكن Younit API ستنتهي خلال ${mins} دقيقة.`;
    }
    return { level, message, remainingMs };
  },

  _incidentNotified: new Set(),

  async triggerProactiveAlert(kind, msg) {
    // 1. فلتر التوقيت الرسمي للسوق المصري (09:00 ص إلى 02:30 م بتوقيت القاهرة، الأحد-الخميس)
    const phase = getEgxMarketPhase();
    if (!phase.isMarketActive) {
      return; // منع الإزعاج التام خارج أوقات السوق الرسمية
    }

    // 2. إذا كانت مفاتيح التجديد التلقائي (Trading ID & API Key) متوفرة، نمنع إرسال تحذيرات انتهاء الصلاحية الروتينية (WARNING)
    if (kind === 'WARNING' && this.credentials.tradingId && this.credentials.apiKey) {
      return;
    }

    const todayStr = phase.cairo.dateStr;
    const incidentKey = `${todayStr}:${kind}`;
    // منع تكرار تنبيه نفس الحادثة أثناء نفس العطل في اليوم (يُمسح فقط إذا تعافى الاتصال فعلياً)
    if (this._incidentNotified.has(incidentKey)) return;

    const idempKey = `younit_${kind}_${todayStr}`;
    if (NotificationLedger.hasSent(idempKey)) {
      this._incidentNotified.add(incidentKey);
      return;
    }
    this._incidentNotified.add(incidentKey);
    NotificationLedger.markSent(idempKey);

    if (TelegramBot.isConfigured()) {
      if (typeof TelegramBot.sendYounitHealthAlert === 'function') {
        TelegramBot.sendYounitHealthAlert(kind, msg).catch(() => {});
      } else {
        const safeMsg = String(msg || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const text = [
          `⚠️ <b>تنبيه تقني — تعطل بث يونيت اللحظي (Younit)</b>`,
          `📌 الحالة: <b>${kind}</b>`,
          `📝 التفاصيل: ${safeMsg}`,
          `🔄 تم التحويل التلقائي إلى محرك Halan الاحتياطي لضمان عدم توقف المنصة.`,
          `🕒 توقيت القاهرة: ${phase.cairo.timeStr}`
        ].join('\n');
        TelegramBot.sendMessage(text).catch(() => {});
      }
    }
  },

  startWatchdog() {
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    this.watchdogTimer = setInterval(() => {
      try {
        if (!this.lsConnected || !this.isTokenValid()) return;
        const phase = getEgxMarketPhase();
        if (phase.isMarketActive) {
          const silenceMs = Date.now() - this.lastDataReceivedAt;
          if (silenceMs > 60000) {
            this.reconnectLightstreamer(true);
          } else if (this._incidentNotified.size > 0) {
            this._incidentNotified.clear();
          }
        }
      } catch (e) {}
    }, 15000);
    if (this.watchdogTimer && this.watchdogTimer.unref) this.watchdogTimer.unref();
  },

  start() {
    this.loadConfigFromDisk();

    // تشغيل المصادقة والاتصال الفوري
    if (this.hasCredentials()) {
      const initConnect = () => {
        if (this.accessToken) {
          this.reconnectLightstreamer();
          if (this.symbolToMeta.size === 0) {
            this.loadMarketMaster().catch(() => {});
          }
        }
      };

      if (this.isTokenValid()) {
        initConnect();
      } else {
        this.authenticate().then(initConnect).catch(() => {});
      }
    }

    this.startWatchdog();

    if (this.expiryMonitorTimer) clearInterval(this.expiryMonitorTimer);
    this.expiryMonitorTimer = setInterval(async () => {
      try {
        // تنظيف الأسهم غير النشطة من خريطة الملخص بعد 24 ساعة لمنع نمو الذاكرة
        const summaryCutoff = Date.now() - 24 * 60 * 60 * 1000;
        for (const [symKey, symVal] of this.summaryBySymbol.entries()) {
          if (symVal && symVal.updatedAt && symVal.updatedAt < summaryCutoff) {
            this.summaryBySymbol.delete(symKey);
          }
        }
        const alert = this.getAlertState();
        if (alert.level === 'WARNING' || alert.level === 'EXPIRED' || alert.level === 'ERROR') {
          this.triggerProactiveAlert(alert.level, alert.message).catch(() => {});
        }

        const remainingMs = alert.remainingMs;
        // تجديد استباقي موسع: يبدأ قبل 15 دقيقة من انتهاء الصلاحية
        const shouldProactivelyRenew = this.credentials.tradingId && this.credentials.apiKey && (
          (!this.isTokenValid()) ||
          (remainingMs !== null && remainingMs > 0 && remainingMs <= 15 * 60 * 1000)
        );

        const isMarketActiveNow = getEgxMarketPhase().isMarketActive;
        const minAuthGap = (this.lastAuthStatus === 400 || this.lastAuthStatus === 401)
          ? (300000 + Math.floor(Math.random() * 25000))
          : (isMarketActiveNow ? 45000 : 300000);
        const canAuthNow = Date.now() - this.lastAuthAttempt >= minAuthGap;

        if (shouldProactivelyRenew && canAuthNow) {
          const oldToken = this.accessToken;
          const tok = await this.authenticate(true).catch(() => null);
          if (tok && tok !== oldToken) {
            // تحديث كلمة المرور لحظياً على العميل القائم دون الحاجة لهدم الجلسة
            if (this.lsClient) {
              try {
                this.lsClient.connectionDetails.setPassword(tok);
                if (!this.lsConnected) this.lsClient.connect();
              } catch (_) {
                this.reconnectLightstreamer(true);
              }
            } else {
              this.reconnectLightstreamer(true);
            }
            if (this.symbolToMeta.size === 0) this.loadMarketMaster().catch(() => {});
          }
        } else if (this.isTokenValid() && LightstreamerPkg && !this.lsConnected && !String(this.lsStatus || '').startsWith('CONNECTING')) {
          this.scheduleLsAutoReconnect();
        }
      } catch (e) {}
    }, 30000);
    if (this.expiryMonitorTimer.unref) this.expiryMonitorTimer.unref();
  },

  async reconnect(forceAuth = false) {
    if (forceAuth || !this.isTokenValid()) {
      if (this.credentials.tradingId && this.credentials.apiKey) {
        await this.authenticate(true).catch(() => {});
      }
    }
    this.lastReconnectAttempt = 0;
    this.isReconnecting = false;
    this.reconnectLightstreamer();
    return this.getStatus();
  },

  getStatus() {
    let alert = { level: 'OK', message: null, remainingMs: null };
    try {
      alert = this.getAlertState();
    } catch (e) {
      alert = { level: 'ERROR', message: String(e?.message || e), remainingMs: null };
    }

    const tokenValid = Boolean(this.isTokenValid());
    const lsConnected = Boolean(this.lsConnected);
    const activeStream = (tokenValid && lsConnected) ? 'YOUNIT_LIVE' : 'HALAN_V39';

    const lastErr = this.lastAuthError
      ? String(this.lastAuthError.message || this.lastAuthError)
      : (this.lsLastError ? String(this.lsLastError.message || this.lsLastError) : null);

    let activeSubs = [];
    try {
      if (this.subscriptions && typeof this.subscriptions.keys === 'function') {
        activeSubs = Array.from(this.subscriptions.keys());
      }
    } catch (_) {}

    return {
      activeStream,
      younitConfigured: Boolean(this.hasCredentials()),
      lightstreamerInstalled: Boolean(LightstreamerPkg),
      lsConnected,
      lsStatus: typeof this.lsStatus === 'string' ? this.lsStatus : (this.lsStatus ? String(this.lsStatus) : 'DISCONNECTED'),
      tokenValid,
      isStreamHealthy: Boolean(this.isStreamHealthy()),
      lastDataReceivedAt: this.lastDataReceivedAt || 0,
      expiresAtMs: (typeof this.expiresAtMs === 'number' && Number.isFinite(this.expiresAtMs) && this.expiresAtMs > 0) ? this.expiresAtMs : null,
      remainingMinutes: (alert && typeof alert.remainingMs === 'number' && Number.isFinite(alert.remainingMs)) ? Math.max(0, Math.round(alert.remainingMs / 60000)) : null,
      lastError: lastErr,
      activeSubscriptions: activeSubs,
      marketMasterCount: (this.symbolToMeta && typeof this.symbolToMeta.size === 'number') ? this.symbolToMeta.size : 0,
      marketStats: this.marketStats ? { ...this.marketStats } : {},
      indicesStats: this.indicesStats ? { ...this.indicesStats } : {},
      alert: {
        level: alert?.level || 'OK',
        message: alert?.message ? String(alert.message) : null,
        remainingMs: (typeof alert?.remainingMs === 'number' && Number.isFinite(alert.remainingMs)) ? alert.remainingMs : null
      }
    };
  }
};

module.exports = { YounitEngine, parseJwtExpMs, parseYounitTradeTimestampMs, compareTradesDesc };
