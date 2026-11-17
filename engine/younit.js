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
const { GitHubSync, getCairoNow } = require('./infra');
const { TelegramBot, NotificationLedger } = require('./telegram');

let LightstreamerPkg = null;
try {
  LightstreamerPkg = require('lightstreamer-client-node');
} catch (e) {
  LightstreamerPkg = null;
}

const DATA_DIR = path.join(__dirname, '..', 'data');
const YOUNIT_CONFIG_FILE = path.join(DATA_DIR, 'younit_config.json');
const YOUNIT_TOKEN_CACHE_FILE = path.join(DATA_DIR, 'younit_token_cache.json');
const YOUNIT_MARKET_STOCKS_FILE = path.join(DATA_DIR, 'younit_market_stocks.json');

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
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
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
  subscriptions: new Map(), // symbol -> { secId, tsSub, sySub, lastUsedAt }
  MAX_ACTIVE_SUBS: 25, // Bounded for Render 512MB Free Tier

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

  // Bounded Per-Symbol Live Buffers (Preserves 100% of session trades up to 10,000 per stock for Render 512MB RAM safety)
  MAX_TRADES_BUFFER: 10000,
  tradesBySymbol: new Map(), // symbol -> { trades: [], seenTickets: Set, totalTradesCount: 0, buyVol: 0, sellVol: 0, cvd: 0 }
  summaryBySymbol: new Map(), // symbol -> quote object

  // Market Master Dictionary (/api/stocks/market/1)
  symbolToMeta: new Map(), // symbol -> meta
  secIdToSymbol: new Map(),
  marketMasterLoadedAt: 0,
  expiryMonitorTimer: null,
  lastAuthAttempt: 0,
  lastReconnectAttempt: 0,
  isReconnecting: false,
  lsReconnectTimer: null,

  loadConfigFromDisk() {
    ensureDataDir();

    // 1. قراءة التوكن المحفوظ مسبقاً لمنع استدعاءات المصادقة المكررة
    if (fs.existsSync(YOUNIT_TOKEN_CACHE_FILE)) {
      try {
        const c = JSON.parse(fs.readFileSync(YOUNIT_TOKEN_CACHE_FILE, 'utf8'));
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
    if (fs.existsSync(YOUNIT_CONFIG_FILE)) {
      try {
        const raw = JSON.parse(fs.readFileSync(YOUNIT_CONFIG_FILE, 'utf8'));
        if (raw.tradingId) this.credentials.tradingId = String(raw.tradingId).trim();
        if (raw.apiKey) this.credentials.apiKey = String(raw.apiKey).trim();
        if (raw.manualAccessToken && !this.accessToken) {
          this.credentials.manualAccessToken = String(raw.manualAccessToken).trim();
          this.accessToken = this.credentials.manualAccessToken;
          this.expiresAtMs = parseJwtExpMs(this.accessToken) || (Date.now() + 8 * 3600 * 1000);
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
              this.symbolToMeta.set(s.symbol, s);
              this.secIdToSymbol.set(Number(s.securityId), s.symbol);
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
      fs.writeFileSync(YOUNIT_TOKEN_CACHE_FILE, JSON.stringify({ token: tok, expiresAtMs: exp, savedAt: Date.now() }, null, 2), 'utf8');
    } catch (e) {}
  },

  async saveCredentials({ tradingId, apiKey, accessToken }, syncToGitHub = true) {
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
      fs.writeFileSync(YOUNIT_CONFIG_FILE, JSON.stringify(payload, null, 2), 'utf8');
    } catch (e) {}

    if (syncToGitHub && GitHubSync.isConfigured()) {
      GitHubSync.writeJson('data/younit_config.json', payload, 'chore: update Younit API credentials').catch(() => {});
    }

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

    // Rate-limiting & WAF flood protection: minimum 60s between automated auth calls unless user forced
    const now = Date.now();
    if (!force && this.lastAuthAttempt > 0 && (now - this.lastAuthAttempt < 60000)) {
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
          this.lastAuthError = `فشل مصادقة Younit (${res.status})`;
          // Only invalidate token if it is already expired or unauthorized (401).
          // 403 can be transient WAF rate limit; do NOT destroy a currently valid token!
          if (res.status === 401 || (res.status === 403 && !this.isTokenValid())) {
            this.accessToken = null;
            this.triggerProactiveAlert('AUTH_ERROR', `فشل مصادقة Younit API (${res.status}): يرجى تجديد المفتاح فوراً — ${errTxt.slice(0, 80)}`);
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
        this.accessToken = null;
        this.triggerProactiveAlert('AUTH_ERROR', `انتهت صلاحية توكن Younit API (${res.status}) أثناء سحب قائمة الأسهم.`);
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
          const meta = {
            symbol: sym,
            securityId: Number(s.id),
            reuterCode: s.reuterCode || (existing ? existing.reuterCode : `${sym}.CA`),
            name: s.name || (existing ? existing.name : sym),
            isin: (existing && existing.isin) ? existing.isin : (s.isin || null),
            allowIntraDay: (existing && existing.allowIntraDay !== undefined) ? existing.allowIntraDay : Boolean(s.allowIntraDay),
            allowTPlus1: (existing && existing.allowTPlus1 !== undefined) ? existing.allowTPlus1 : Boolean(s.allowTPlus1),
            sector: (existing && existing.sector) ? existing.sector : (s.sector || null),
            minPrice: Number(s.minPrice || (existing ? existing.minPrice : 0)),
            maxPrice: Number(s.maxPrice || (existing ? existing.maxPrice : 0)),
            lastPrice: Number(s.lastPrice || (existing ? existing.lastPrice : 0)),
            isAuctionStock: Boolean(s.isAuctionStock)
          };
          this.symbolToMeta.set(sym, meta);
          this.secIdToSymbol.set(meta.securityId, sym);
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
    let meta = this.symbolToMeta.get(clean);
    if (!meta) {
      await this.loadMarketMaster();
      meta = this.symbolToMeta.get(clean);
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

  reconnectLightstreamer() {
    if (!LightstreamerPkg || !this.isTokenValid()) {
      this.lsConnected = false;
      this.lsStatus = LightstreamerPkg ? 'NO_TOKEN' : 'CLIENT_NOT_INSTALLED';
      return false;
    }

    const now = Date.now();
    if (this.isReconnecting || (now - this.lastReconnectAttempt < 2500)) {
      return false;
    }
    this.isReconnecting = true;
    this.lastReconnectAttempt = now;

    try {
      if (this.lsReconnectTimer) {
        clearTimeout(this.lsReconnectTimer);
        this.lsReconnectTimer = null;
      }

      if (this.lsClient) {
        try { this.lsClient.disconnect(); } catch (e) {}
      }
      const { LightstreamerClient, Subscription } = LightstreamerPkg;
      const client = new LightstreamerClient(YOUNIT_LS_URL, YOUNIT_LS_ADAPTER);
      if (this.credentials.tradingId) {
        client.connectionDetails.setUser(this.credentials.tradingId);
      }
      client.connectionDetails.setPassword(this.accessToken);

      // Lightstreamer Enterprise Keep-Alive & Session Recovery Options (منع انقطاع البروكسي والسحابة)
      if (client.connectionOptions) {
        try {
          client.connectionOptions.setKeepaliveInterval(5000); // 5s heartbeat keeps proxy open
          client.connectionOptions.setIdleTimeout(15000); // 15s idle timeout
          client.connectionOptions.setSessionRecoveryTimeout(45000); // 45s recovery
          client.connectionOptions.setRetryDelay(1000); // 1s quick retry
          client.connectionOptions.setFirstRetryMaxDelay(3000); // max 3s
        } catch (e) {}
      }

      client.addListener({
        onStatusChange: (newStatus) => {
          this.lsStatus = String(newStatus || 'UNKNOWN');
          this.lsConnected = this.lsStatus.startsWith('CONNECTED:');
          if (this.lsConnected) {
            this.lsLastError = null;
            this.subscribeMarketWideFeeds();
            this.resubscribeActiveSymbols();
          } else if (this.lsStatus === 'DISCONNECTED' || this.lsStatus.startsWith('DISCONNECTED') || this.lsStatus === 'STALLED') {
            // معالجة جراحية: عدم الانتظار السلبي عند التعليق أو الانقطاع وإعادة الاتصال فوراً
            this.scheduleLsAutoReconnect(this.lsStatus === 'STALLED' ? 2000 : 3000);
          }
        },
        onServerError: (errorCode, errorMessage) => {
          this.lsConnected = false;
          this.lsLastError = `Lightstreamer Error ${errorCode}: ${errorMessage}`;
          const isAuthError = (errorCode === 1 || errorCode === 2 || String(errorMessage).toLowerCase().includes('auth'));
          if (isAuthError) {
            this.triggerProactiveAlert('AUTH_ERROR', `رفض بث Younit Lightstreamer (${errorCode}): ${errorMessage}`);
            // تجديد التوكن تلقائياً وفورياً وإعادة الربط دون أي توقف يدوي
            if (this.credentials.tradingId && this.credentials.apiKey) {
              setTimeout(async () => {
                try {
                  await this.authenticate(true);
                  this.reconnectLightstreamer();
                } catch (e) {}
              }, 1500);
            }
          }
        }
      });

      client.connect();
      this.lsClient = client;
      return true;
    } catch (e) {
      this.lsConnected = false;
      this.lsLastError = e.message;
      return false;
    } finally {
      this.isReconnecting = false;
    }
  },

  scheduleLsAutoReconnect(delayMs = 3000) {
    if (this.lsReconnectTimer) return;
    if (!LightstreamerPkg) return;
    this.lsReconnectTimer = setTimeout(async () => {
      this.lsReconnectTimer = null;
      if (!this.lsConnected && !String(this.lsStatus || '').startsWith('CONNECTING')) {
        if (!this.isTokenValid() && this.credentials.tradingId && this.credentials.apiKey) {
          try { await this.authenticate(true); } catch (e) {}
        }
        if (this.isTokenValid()) {
          this.reconnectLightstreamer();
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
  },

  // اشتراك دائم في بث السوق الكلي mk1 ومؤشر EGX70
  subscribeMarketWideFeeds() {
    if (!LightstreamerPkg || !this.lsClient || !this.lsConnected) return;
    try {
      const { Subscription } = LightstreamerPkg;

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

      // 2. بث مؤشرات السوق الحية (ix70, ix3)
      const ixSub = new Subscription('MERGE', ['ix70', 'ix3'], [
        'm_IndexID', 'm_IndexName', 'm_EnglishName', 'm_IndexValue', 'm_NetChange', 'm_PrecentChange'
      ]);
      ixSub.setDataAdapter(YOUNIT_LS_ADAPTER);
      ixSub.setRequestedSnapshot('yes');
      ixSub.addListener({
        onItemUpdate: (up) => {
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
    } catch (e) {}
  },

  async ensureSubscribed(symbol, forceResub = false) {
    if (!LightstreamerPkg || !this.lsClient || !this.isTokenValid()) return false;
    const clean = String(symbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    if (!clean) return false;

    const existing = this.subscriptions.get(clean);
    if (existing && !forceResub) {
      existing.lastUsedAt = Date.now();
      return true;
    }
    if (existing && forceResub) {
      try {
        if (existing.tsSub) this.lsClient.unsubscribe(existing.tsSub);
        if (existing.sySub) this.lsClient.unsubscribe(existing.sySub);
      } catch (e) {}
      this.subscriptions.delete(clean);
    }

    const meta = await this.getTradingInfo(clean);
    if (!meta || !meta.securityId) return false;

    // Enforce bounded active subscriptions for Render 512MB RAM
    if (this.subscriptions.size >= this.MAX_ACTIVE_SUBS) {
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
      }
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
  },

  handleTradeUpdate(symbol, update) {
    try {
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
        buf = { trades: [], seenTickets: new Set(), totalTradesCount: 0, buyVol: 0, sellVol: 0, cvd: 0 };
        this.tradesBySymbol.set(symbol, buf);
      }

      if (ticket && buf.seenTickets.has(ticket)) return;
      if (ticket) {
        buf.seenTickets.add(ticket);
        if (buf.seenTickets.size > 100000) {
          const first = buf.seenTickets.values().next().value;
          if (first) buf.seenTickets.delete(first);
        }
      }

      // تحديد نوع الصفقة: B = شراء هجومي (أخضر)، S = بيع هجومي (أحمر)
      const isSell = txTypeRaw === 'S' || txTypeRaw.includes('SELL') || txTypeRaw === 'ASK';
      const type = isSell ? 'SELL' : 'BUY';

      // توقيت التنفيذ الدقيق بتوقيت القاهرة من صيغة HHmmss بتوقيت UTC
      let timeStr = '';
      let tsMs = Date.now();
      if (rawTime && rawTime.length >= 6) {
        const hh = Number(rawTime.slice(0, 2));
        const mm = Number(rawTime.slice(2, 4));
        const ss = Number(rawTime.slice(4, 6));
        const d = new Date();
        d.setUTCHours(hh, mm, ss, 0);
        tsMs = d.getTime();
        timeStr = new Date(tsMs).toLocaleTimeString('en-GB', { timeZone: 'Africa/Cairo', hour12: false });
      } else {
        timeStr = new Date(tsMs).toLocaleTimeString('en-GB', { timeZone: 'Africa/Cairo', hour12: false });
      }

      const prevP = buf.trades.length ? buf.trades[0].price : price;
      const tick = price > prevP ? 1 : (price < prevP ? -1 : 0);

      const tradeObj = {
        orderNumber: ticket || `YT_${tsMs}`,
        time: tsMs,
        timeStr,
        price: Number(price.toFixed(3)),
        qty,
        value: Math.round(price * qty),
        type,
        tick,
        count: 1,
        source: 'YOUNIT_LIVE'
      };

      buf.trades.unshift(tradeObj);
      if (buf.trades.length > this.MAX_TRADES_BUFFER) {
        buf.trades.length = this.MAX_TRADES_BUFFER;
      }
      buf.totalTradesCount += 1;
      if (type === 'BUY') {
        buf.buyVol += qty;
        buf.cvd += qty;
      } else {
        buf.sellVol += qty;
        buf.cvd -= qty;
      }
    } catch (e) {}
  },

  handleSummaryUpdate(symbol, update) {
    try {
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
      this.summaryBySymbol.set(symbol, {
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
      });
    } catch (e) {}
  },

  getLiveQuote(symbol) {
    if (!this.lsConnected || !this.isTokenValid()) return null;
    const clean = String(symbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    if (!clean) return null;
    const sum = this.summaryBySymbol.get(clean);
    const meta = this.symbolToMeta.get(clean);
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

  // Primary Execution Router with Seamless Fallback to Halan V39
  async getTradesWithFailover(symbol, isin, halanFallbackFn) {
    const clean = String(symbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    if (this.isTokenValid() && this.lsConnected) {
      await this.ensureSubscribed(clean).catch(() => false);
      let buf = this.tradesBySymbol.get(clean);
      if (!buf || buf.trades.length === 0) {
        for (let i = 0; i < 7; i++) {
          await new Promise(r => setTimeout(r, 100));
          buf = this.tradesBySymbol.get(clean);
          if (buf && buf.trades.length > 0) break;
        }
      }
      if (buf && buf.trades.length > 0) {
        const sortedTrades = [...buf.trades].sort((a, b) => (b.time - a.time) || (Number(b.orderNumber || 0) - Number(a.orderNumber || 0)));
        return {
          source: 'YOUNIT_LIVE',
          latencyMs: 0,
          trades: sortedTrades,
          totalTrades: Math.max(buf.totalTradesCount, sortedTrades.length),
          fallbackReason: null
        };
      }
    }

    // Seamless Automatic Fallback to Halan V39
    const halanTrades = typeof halanFallbackFn === 'function' ? await halanFallbackFn() : [];
    let reason = 'في انتظار استقبال صفقات السهم من بث Younit';
    if (!this.hasCredentials()) reason = 'مفاتيح Younit API غير مضافة';
    else if (!LightstreamerPkg) reason = 'مكتبة Lightstreamer غير مثبتة محلياً';
    else if (this.lastAuthError) reason = this.lastAuthError;
    else if (!this.isTokenValid()) reason = 'انتهت صلاحية توكن Younit';
    else if (!this.lsConnected) reason = this.lsLastError || `حالة البث: ${this.lsStatus}`;

    return {
      source: 'HALAN_V39',
      latencyMs: null,
      trades: halanTrades || [],
      totalTrades: (halanTrades || []).length,
      fallbackReason: reason
    };
  },

  getAlertState() {
    const now = Date.now();
    const remainingMs = this.expiresAtMs > 0 ? (this.expiresAtMs - now) : null;
    const isExpiringSoon = remainingMs !== null && remainingMs > 0 && remainingMs <= 20 * 60 * 1000;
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

  async triggerProactiveAlert(kind, msg) {
    const hourKey = new Date().toISOString().slice(0, 13);
    const idempKey = `younit_${kind}_${this.expiresAtMs || hourKey}`;
    if (NotificationLedger.hasSent(idempKey)) return;
    NotificationLedger.markSent(idempKey);

    if (TelegramBot.isConfigured()) {
      const text = [
        `⚠️ <b>EGX PRO | تنبيه صلاحية Younit API</b>`,
        `📌 الحالة: <b>${kind}</b>`,
        `📝 التفاصيل: ${msg}`,
        `🔄 تم تفعيل التحويل التلقائي إلى محرك <b>Halan V39</b> لضمان عدم توقف التداول.`,
        `🔑 يمكنك تجديد المفاتيح فوراً من داخل المنصة دون إعادة تشغيل.`
      ].join('\n');
      TelegramBot.sendMessage(text).catch(() => {});
    }
  },

  init() {
    return this.start();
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

    if (this.expiryMonitorTimer) clearInterval(this.expiryMonitorTimer);
    this.expiryMonitorTimer = setInterval(async () => {
      try {
        const alert = this.getAlertState();
        if (alert.level === 'WARNING' || alert.level === 'EXPIRED' || alert.level === 'ERROR') {
          this.triggerProactiveAlert(alert.level, alert.message).catch(() => {});
        }

        const remainingMs = alert.remainingMs;
        // تجديد استباقي ذكي: فقط عند بقاء 3 دقائق أو أقل، مع التحقق من وجود API Key ومرور 60 ثانية على آخر محاولة
        const shouldProactivelyRenew = this.credentials.tradingId && this.credentials.apiKey && (
          (!this.isTokenValid()) ||
          (remainingMs !== null && remainingMs > 0 && remainingMs <= 3 * 60 * 1000)
        );

        const canAuthNow = Date.now() - this.lastAuthAttempt >= 60000;

        if (shouldProactivelyRenew && canAuthNow) {
          const oldToken = this.accessToken;
          const tok = await this.authenticate(true).catch(() => null);
          if (tok && tok !== oldToken) {
            this.reconnectLightstreamer();
            if (this.symbolToMeta.size === 0) this.loadMarketMaster().catch(() => {});
          }
        } else if (this.isTokenValid() && LightstreamerPkg && !this.lsConnected && !String(this.lsStatus || '').startsWith('CONNECTING')) {
          this.scheduleLsAutoReconnect();
        }
      } catch (e) {}
    }, 60000);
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

module.exports = { YounitEngine, parseJwtExpMs };
