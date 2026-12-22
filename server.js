const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { URL } = require('url');
const { exec } = require('child_process');
const { runQuantAnalysis, analyzeTapeMicrostructure, analyzeOrderBookMicrostructure } = require('./engine/quant');
const { generateAutoSignalSummary, answerCopilotQuestion, TrackRecordStore, resolveGeminiApiKey, resolveCoarenaApiKey, setRuntimeGeminiKey, sendCoarenaFeedback } = require('./engine/aiAnalyst');
const { TelegramBot, NotificationLedger } = require('./engine/telegram');
const { YounitEngine, parseJwtExpMs } = require('./engine/younit');
const { runGate1Evaluation, evaluateDrawdownCircuitBreaker } = require('./engine/gate1');
const { StockDnaStore } = require('./engine/stockDna');
const { HistoricalStore } = require('./engine/historicalStore');
const { LearnerStore } = require('./engine/learner');
const {
  getDataDir,
  isDryRunMode,
  cleanEgxSymbol,
  getCairoNow,
  getCairoOffsetSec,
  fastCairoParts,
  getEgxMarketPhase,
  isEgxContinuousTradingNow,
  isEgxMarketActiveNow,
  isEgxAwakeWindow,
  SessionRamStore,
  OrderFlowAnalyzer,
  GitHubSync,
  sendJsonResponse,
  SelfPingManager,
  getRenderSyncStatus,
  syncRenderEnvVars
} = require('./engine/infra');

// ربط إشعارات دورة حياة التوصية (TP1 / TP2 / SL / Closed) تلقائياً مع تيليجرام بنظام منع التكرار Idempotency
TrackRecordStore.onLifecycleChange = (sig, eventType, price) => {
  if (!sig || !sig.symbol || sig.symbol.includes('_TEST_') || sig.symbol.startsWith('TEST_') || sig.symbol.includes('TEST')) return;
  if (GitHubSync.isConfigured()) {
    GitHubSync.writeJson('data/track_record.json', TrackRecordStore.exportAll(), `chore: signal ${sig.symbol} -> ${eventType}`).catch(() => {});
  }
  if (TelegramBot.isConfigured() && isEgxContinuousTradingNow()) {
    TelegramBot.sendLifecycleAlert(sig, eventType, price).catch(() => {});
  }
};

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

// تفعيل Connection Pooling (HTTP/HTTPS Keep-Alive) لإلغاء زمن مصافحة SSL المتكررة مع خوادم البيانات
if (https.globalAgent) {
  https.globalAgent.keepAlive = true;
  https.globalAgent.maxSockets = 32;
  https.globalAgent.maxFreeSockets = 12;
  https.globalAgent.keepAliveMsecs = 30000;
}
if (http.globalAgent) {
  http.globalAgent.keepAlive = true;
  http.globalAgent.maxSockets = 32;
}

// حارس استقرار السيرفر على Render: منع انهيار السيرفر (Uncaught Exception / Rejection) وإحصاء الأخطاء
const SERVER_STABILITY_METRICS = {
  startedAt: Date.now(),
  totalRequests: 0,
  activeRequests: 0,
  unhandledErrorsCaught: 0,
  lastErrorMsg: null,
  memoryPrunesCount: 0,
  candleCacheHits: 0,
  candleCacheMisses: 0,
  sharedQuoteHits: 0,
  eventLoopLagMs: 0,
  maxEventLoopLagMs: 0
};
let _elLagExpectedAt = Date.now() + 5000;
const _elLagTimer = setInterval(() => {
  const now = Date.now();
  const lag = Math.max(0, now - _elLagExpectedAt);
  SERVER_STABILITY_METRICS.eventLoopLagMs = lag;
  if (lag > SERVER_STABILITY_METRICS.maxEventLoopLagMs) {
    SERVER_STABILITY_METRICS.maxEventLoopLagMs = lag;
  }
  _elLagExpectedAt = now + 5000;
}, 5000);
if (_elLagTimer.unref) _elLagTimer.unref();

process.on("uncaughtException", (err) => {
  SERVER_STABILITY_METRICS.unhandledErrorsCaught += 1;
  SERVER_STABILITY_METRICS.lastErrorMsg = err ? err.message : "uncaughtException";
  console.error("[StabilityGuard] Uncaught exception intercepted (Server kept alive):", err ? err.message : err);
});

process.on("unhandledRejection", (reason) => {
  SERVER_STABILITY_METRICS.unhandledErrorsCaught += 1;
  SERVER_STABILITY_METRICS.lastErrorMsg = reason ? (reason.message || String(reason)) : "unhandledRejection";
  console.error("[StabilityGuard] Unhandled rejection intercepted (Server kept alive):", SERVER_STABILITY_METRICS.lastErrorMsg);
});
const PIN_ATTEMPTS_MAP = new Map();
function checkPinRateLimit(ip) {
  const now = Date.now();
  const rec = PIN_ATTEMPTS_MAP.get(ip) || { count: 0, resetAt: now + 5 * 60 * 1000 };
  if (now > rec.resetAt) {
    rec.count = 0;
    rec.resetAt = now + 5 * 60 * 1000;
  }
  return { blocked: rec.count >= 8, remainingSec: Math.max(1, Math.ceil((rec.resetAt - now) / 1000)), rec };
}
function recordPinFailure(ip) {
  const st = checkPinRateLimit(ip);
  st.rec.count += 1;
  PIN_ATTEMPTS_MAP.set(ip, st.rec);
  if (PIN_ATTEMPTS_MAP.size > 500) {
    const now = Date.now();
    for (const [k, v] of PIN_ATTEMPTS_MAP.entries()) {
      if (now > v.resetAt) PIN_ATTEMPTS_MAP.delete(k);
    }
    while (PIN_ATTEMPTS_MAP.size > 2000) {
      const oldestKey = PIN_ATTEMPTS_MAP.keys().next().value;
      if (!oldestKey) break;
      PIN_ATTEMPTS_MAP.delete(oldestKey);
    }
  }
}
function clearPinFailures(ip) {
  PIN_ATTEMPTS_MAP.delete(ip);
}

const API_RATE_LIMIT_MAP = new Map();
function checkApiRateLimit(ip, bucket = 'default', maxRequests = 30, windowMs = 5 * 60 * 1000) {
  const now = Date.now();
  const key = `${bucket}:${ip}`;
  let rec = API_RATE_LIMIT_MAP.get(key);
  if (!rec || now > rec.resetAt) {
    rec = { count: 0, resetAt: now + windowMs };
  }
  rec.count += 1;
  API_RATE_LIMIT_MAP.set(key, rec);
  if (API_RATE_LIMIT_MAP.size > 1000) {
    for (const [k, v] of API_RATE_LIMIT_MAP.entries()) {
      if (now > v.resetAt) API_RATE_LIMIT_MAP.delete(k);
    }
  }
  return {
    blocked: rec.count > maxRequests,
    remainingSec: Math.max(1, Math.ceil((rec.resetAt - now) / 1000))
  };
}

function normalizeDigits(str) {
  if (str == null) return '';
  return String(str)
    .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
    .replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
    .replace(/[\s\u200B-\u200D\uFEFF]/g, '')
    .trim();
}

function getConfigFilePath() {
  return process.env.EGX_DATA_DIR
    ? path.join(getDataDir(), 'server_config.json')
    : path.join(__dirname, 'server_config.json');
}

function getAppPin() {
  if (process.env.APP_PIN) return normalizeDigits(process.env.APP_PIN);
  const cfgPath = getConfigFilePath();
  if (fs.existsSync(cfgPath)) {
    try {
      const conf = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (conf.pin) return normalizeDigits(conf.pin);
    } catch (e) {}
  }
  return '2210';
}

function getClientIp(req) {
  const isTrustedProxy = process.env.RENDER === 'true' || process.env.TRUST_PROXY === '1';
  if (isTrustedProxy) {
    const cfIp = req.headers['cf-connecting-ip'] || req.headers['true-client-ip'];
    if (cfIp) return String(cfIp).trim();
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
    if (xff.length > 0) return xff[xff.length - 1];
  }
  return String(req.socket?.remoteAddress || '127.0.0.1').trim();
}

function safeSecretEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const SESSION_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
function getSessionSigningKey(pin) {
  const rootSecret = String(process.env.SESSION_SECRET || process.env.CRON_SECRET || 'egx-pro-hmac-session-v2');
  return crypto.createHmac('sha256', rootSecret).update(String(pin || '')).digest();
}

function issueSessionToken(pin) {
  const expMs = Date.now() + SESSION_TOKEN_TTL_MS;
  const nonce = crypto.randomBytes(12).toString('hex');
  const payload = `${expMs}.${nonce}`;
  const sig = crypto.createHmac('sha256', getSessionSigningKey(pin)).update(payload).digest('base64url');
  return `egx2.${payload}.${sig}`;
}

function verifySessionToken(token, pin) {
  const raw = String(token || '').trim();
  if (!raw.startsWith('egx2.')) return false;
  const parts = raw.split('.');
  if (parts.length !== 4) return false;
  const expMs = Number(parts[1]);
  const nonce = parts[2];
  const sig = parts[3];
  if (!Number.isFinite(expMs) || Date.now() >= expMs || !nonce || !sig) return false;
  const expectedSig = crypto.createHmac('sha256', getSessionSigningKey(pin)).update(`${parts[1]}.${nonce}`).digest('base64url');
  return safeSecretEqual(sig, expectedSig);
}

function requirePinAuth(req, res) {
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token || !verifySessionToken(token, getAppPin())) {
    sendJsonResponse(req, res, 401, { success: false, error: 'غير مصرح — يرجى تسجيل الدخول بالرقم السري' });
    return false;
  }
  return true;
}

function requireCronAuth(req, res) {
  const expectedSecret = (process.env.CRON_SECRET || '').trim();
  const gotSecret = String(req.headers['x-cron-secret'] || '').trim();
  const isProd = (process.env.RENDER === 'true' || process.env.NODE_ENV === 'production') && !isDryRunMode();
  if (isProd && !expectedSecret) {
    sendJsonResponse(req, res, 401, { success: false, error: 'CRON_SECRET required in production' });
    return false;
  }
  if (expectedSecret && !safeSecretEqual(gotSecret, expectedSecret)) {
    sendJsonResponse(req, res, 401, { success: false, error: 'Unauthorized cron call' });
    return false;
  }
  return true;
}

function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let byteLen = 0;
    let aborted = false;
    req.on('data', chunk => {
      if (aborted) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      byteLen += buf.length;
      if (byteLen > maxBytes) {
        aborted = true;
        try { req.destroy(); } catch (e) {}
        reject(new Error('Payload too large'));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (aborted) return;
      try {
        const body = chunks.length ? Buffer.concat(chunks).toString('utf8') : '';
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', err => {
      if (!aborted) reject(err);
    });
  });
}

// ==========================================
// 1. التصنيف الرسمي للقطاعات بالبورصة المصرية (17 قطاع رسمي)
// ==========================================
const OFFICIAL_SECTORS = [
  'بنوك',
  'خدمات مالية غير مصرفية',
  'عقارات',
  'موارد أساسية',
  'اتصالات وإعلام وتكنولوجيا المعلومات',
  'أغذية ومشروبات وتبغ',
  'رعاية صحية وأدوية',
  'مقاولات وإنشاءات هندسية',
  'مواد البناء',
  'خدمات ومنتجات صناعية وسيارات',
  'خدمات النقل والشحن',
  'سياحة وترفيه',
  'منسوجات وسلع معمرة',
  'طاقة وخدمات مساندة',
  'تجارة وموزعون',
  'خدمات تعليمية',
  'ورق ومواد تعبئة وتغليف'
];

// تصنيف تفصيلي دقيق لكل سهم لتصحيح أخطاء TradingView (مثل فصل البنوك عن المالية غير المصرفية)
const STOCK_SECTOR_MAP = {
  // بنوك
  'COMI': 'بنوك', 'EXPA': 'بنوك', 'CIEB': 'بنوك', 'ABU DHABI COMMERCIAL BANK - EGYPT': 'بنوك', 'ADIB': 'بنوك', 'AL AHLI BANK OF KUWAIT - EGYPT - DOLLARS': 'بنوك',
  'SAUD': 'بنوك', 'ALEXANDRIA BANK.': 'بنوك', 'BQDC': 'بنوك', 'COMMERCIAL INTERNATIONAL BANK FUTURES-SEPTEMBER 20': 'بنوك', 'EGBE': 'بنوك', 'FAIT': 'بنوك',
  'FAITA': 'بنوك', 'HDBK': 'بنوك', 'NBKE': 'بنوك', 'QNBE': 'بنوك', 'ADIB_R3': 'بنوك', 'SAIB': 'بنوك',
  'CANA': 'بنوك', 'SUEZ CANAL BANK, .': 'بنوك', 'UNBE': 'بنوك', 'UBEE': 'بنوك',

  // خدمات مالية غير مصرفية
  'VLMR': 'خدمات مالية غير مصرفية', 'HRHO': 'خدمات مالية غير مصرفية', 'CCAP': 'خدمات مالية غير مصرفية', 'CICH': 'خدمات مالية غير مصرفية', 'ASPI': 'خدمات مالية غير مصرفية', 'ACAP': 'خدمات مالية غير مصرفية',
  'ACTF': 'خدمات مالية غير مصرفية', 'AEGIS INTEGRATED SEC': 'خدمات مالية غير مصرفية', 'ATLC': 'خدمات مالية غير مصرفية', 'AMIA': 'خدمات مالية غير مصرفية', 'AGIN': 'خدمات مالية غير مصرفية', 'AIDC': 'خدمات مالية غير مصرفية',
  'AIHC': 'خدمات مالية غير مصرفية', 'ASPI_R3': 'خدمات مالية غير مصرفية', 'AIFI': 'خدمات مالية غير مصرفية', 'BINV': 'خدمات مالية غير مصرفية', 'BTFH': 'خدمات مالية غير مصرفية', 'BONY': 'خدمات مالية غير مصرفية',
  'CAIRO CAPITAL FINANCIAL INVESTMENTS': 'خدمات مالية غير مصرفية', 'CAIRO CAPITAL': 'خدمات مالية غير مصرفية', 'CIRF': 'خدمات مالية غير مصرفية', 'KWIN': 'خدمات مالية غير مصرفية', 'CSAG': 'خدمات مالية غير مصرفية', 'CPME': 'خدمات مالية غير مصرفية',
  'CCAP2': 'خدمات مالية غير مصرفية', 'CONCRETE FASHION GROUP EGP': 'خدمات مالية غير مصرفية', 'CNFN': 'خدمات مالية غير مصرفية', 'COPR_R2': 'خدمات مالية غير مصرفية', 'DEIN': 'خدمات مالية غير مصرفية', 'EFG SECURITIZATION BONDS P2-B5-S1A': 'خدمات مالية غير مصرفية',
  'EGX30ETF': 'خدمات مالية غير مصرفية', 'MLIC': 'خدمات مالية غير مصرفية', 'EASB': 'خدمات مالية غير مصرفية', 'EGYPT-ITALY HOLDING': 'خدمات مالية غير مصرفية', 'AFDI': 'خدمات مالية غير مصرفية', 'ELWA': 'خدمات مالية غير مصرفية',
  'EOSB': 'خدمات مالية غير مصرفية', 'FAWRY HOLDING COMPAN': 'خدمات مالية غير مصرفية', 'FBD-S17022029': 'خدمات مالية غير مصرفية', 'GPIM': 'خدمات مالية غير مصرفية', 'GRCA': 'خدمات مالية غير مصرفية', 'GRANITE': 'خدمات مالية غير مصرفية',
  'GROV': 'خدمات مالية غير مصرفية', 'GUARDIAN EAGLE SECURITY': 'خدمات مالية غير مصرفية', 'H ALLAM': 'خدمات مالية غير مصرفية', 'HAWK INVESTMENT AND': 'خدمات مالية غير مصرفية', 'IDHC': 'خدمات مالية غير مصرفية', 'ICID': 'خدمات مالية غير مصرفية',
  'ICLE': 'خدمات مالية غير مصرفية', 'KURTK SECURITY SYSTEMS': 'خدمات مالية غير مصرفية', 'MEDITERRANEAN SECURI': 'خدمات مالية غير مصرفية', 'HALN': 'خدمات مالية غير مصرفية', 'MOIN': 'خدمات مالية غير مصرفية', 'MUSANADA  FOR SECURI': 'خدمات مالية غير مصرفية',
  'NAHO': 'خدمات مالية غير مصرفية', 'IDRE': 'خدمات مالية غير مصرفية', 'OFH': 'خدمات مالية غير مصرفية', 'OCAP': 'خدمات مالية غير مصرفية', 'ODIN': 'خدمات مالية غير مصرفية', 'ODID': 'خدمات مالية غير مصرفية',
  'KASABF': 'خدمات مالية غير مصرفية', 'EBSC': 'خدمات مالية غير مصرفية', 'PRMH': 'خدمات مالية غير مصرفية', 'ICID_R1': 'خدمات مالية غير مصرفية', 'ASPI_R2': 'خدمات مالية غير مصرفية', 'AIH': 'خدمات مالية غير مصرفية',
  'ODIN_R': 'خدمات مالية غير مصرفية', 'ARAB_R2': 'خدمات مالية غير مصرفية', 'SAHRY FOR CONSUMER F': 'خدمات مالية غير مصرفية', 'SEIG': 'خدمات مالية غير مصرفية', 'SAUDI EGYPTIAN INVESTMENT .': 'خدمات مالية غير مصرفية', 'SHARES FOR STUDIES A': 'خدمات مالية غير مصرفية',
  'SIXTY MINU': 'خدمات مالية غير مصرفية', 'SPARK FOR ACQUISITIO': 'خدمات مالية غير مصرفية', 'STM INVESTMENT': 'خدمات مالية غير مصرفية', 'TASWIA FOR ADVISORY. AND DEBT': 'خدمات مالية غير مصرفية', 'TWSA': 'خدمات مالية غير مصرفية', 'ECSDBILLEX': 'خدمات مالية غير مصرفية',
  'EGBILL300626': 'خدمات مالية غير مصرفية', 'ECS-DBILLEX-1': 'خدمات مالية غير مصرفية', 'EGT998064R18': 'خدمات مالية غير مصرفية', 'EGBILL070726': 'خدمات مالية غير مصرفية', 'EGBILL090227': 'خدمات مالية غير مصرفية', 'EGBILL1-20526': 'خدمات مالية غير مصرفية',
  'EGBILL140726': 'خدمات مالية غير مصرفية', 'EGBILL160626': 'خدمات مالية غير مصرفية', 'EG.BILL210726.': 'خدمات مالية غير مصرفية', 'EGBILL230327': 'خدمات مالية غير مصرفية', 'EGBILL2306260': 'خدمات مالية غير مصرفية', 'EGBILL260127': 'خدمات مالية غير مصرفية',
  'EGBIL..L260526': 'خدمات مالية غير مصرفية', 'EGBILL270427': 'خدمات مالية غير مصرفية', 'EGBILL0109260': 'خدمات مالية غير مصرفية', 'EGBILL011226': 'خدمات مالية غير مصرفية', 'EGBILL08122 6': 'خدمات مالية غير مصرفية', 'EGBILL-180826': 'خدمات مالية غير مصرفية',
  'EGBILL250826': 'خدمات مالية غير مصرفية', 'EGBILL280726.': 'خدمات مالية غير مصرفية', 'THE EGYPTIAN SUDANES': 'خدمات مالية غير مصرفية', 'HCFI': 'خدمات مالية غير مصرفية', 'TRST': 'خدمات مالية غير مصرفية', 'TYCN': 'خدمات مالية غير مصرفية',
  'VALU': 'خدمات مالية غير مصرفية', 'VLMRA': 'خدمات مالية غير مصرفية', 'VALU FOR FINANCING SMALL AND MEDIUM ENTERPRISES': 'خدمات مالية غير مصرفية', 'WADI DEGLA EGY0PRO': 'خدمات مالية غير مصرفية', 'سندات اي اف جي للحلو': 'خدمات مالية غير مصرفية', 'سندات هيرميس للوساطه': 'خدمات مالية غير مصرفية',
  'ASHC': 'خدمات مالية غير مصرفية', 'SUKUK 2': 'خدمات مالية غير مصرفية', 'وثائق صندوق سي ثري ك': 'خدمات مالية غير مصرفية', 'AMPI': 'خدمات مالية غير مصرفية', 'FIRE': 'خدمات مالية غير مصرفية', 'SEIGA': 'خدمات مالية غير مصرفية',
  'NAMI': 'خدمات مالية غير مصرفية', 'HDST': 'خدمات مالية غير مصرفية', 'شهادات إيداع مجموعة السلام القابضة ش.م.ك': 'خدمات مالية غير مصرفية',

  // عقارات
  'TMGH': 'عقارات', 'OCDI': 'عقارات', 'PHDC': 'عقارات', 'EMFD': 'عقارات', 'MASR': 'عقارات', 'HELI': 'عقارات',
  'NARE': 'عقارات', 'ENHD': 'عقارات', 'AL TAYSEER REAL ESTATE': 'عقارات', 'ALXD': 'عقارات', 'AMER': 'عقارات', 'ACAMD': 'عقارات',
  'ARAB': 'عقارات', 'RREI': 'عقارات', 'BEDAYA REAL ESTATE FINANCE...': 'عقارات', 'CCRS': 'عقارات', 'CCRS_R1': 'عقارات', 'COPR': 'عقارات',
  'DCRC': 'عقارات', 'DAPH': 'عقارات', 'EAST LAND FOR URBAN': 'عقارات', 'EDGE EXCLUSIVE': 'عقارات', 'EGYPT ITALY FOR URBAN DEVELOPMENT': 'عقارات', 'EGYPT ITALY REAL EST': 'عقارات',
  'EGREF': 'عقارات', 'AREHA': 'عقارات', 'EHDR': 'عقارات', 'ELKA': 'عقارات', 'OBRI': 'عقارات', 'ELSH': 'عقارات',
  'EMRI': 'عقارات', 'GIHD': 'عقارات', 'LOTUS COMPANY': 'عقارات', 'MANAJ FOR REAL ESTAT': 'عقارات', 'MAAL': 'عقارات', 'NHPS': 'عقارات',
  'NILE DEVELOPMENT': 'عقارات', 'NOAF': 'عقارات', 'OBRI_R3': 'عقارات', 'ODHN': 'عقارات', 'PEOPLE AND PLACES': 'عقارات', 'PRDC': 'عقارات',
  'AREH': 'عقارات', 'REDWOOD FOR REAL ESTATE.': 'عقارات', 'EHDR_R1': 'عقارات', 'ROTO': 'عقارات', 'CRST_R5': 'عقارات', 'TANM': 'عقارات',
  'EIUD_R1': 'عقارات', 'TOUR': 'عقارات', 'UNIT': 'عقارات', 'ZMID': 'عقارات', 'MNHD': 'عقارات', 'PORT': 'عقارات',
  'HBCO': 'عقارات', 'ADRI': 'عقارات', 'UTOP': 'عقارات', 'MMHC': 'عقارات', 'EGS65621C012': 'عقارات', 'EGS65101C015': 'عقارات',

  // موارد أساسية
  'ABUK': 'موارد أساسية', 'ESRS': 'موارد أساسية', 'SKPC': 'موارد أساسية', 'ABJI FOR CHEMICAL IN': 'موارد أساسية', 'ALEXANDRIA FOR CHEMI': 'موارد أساسية', 'NFCI': 'موارد أساسية',
  'NMIN': 'موارد أساسية', 'ASCM': 'موارد أساسية', 'SIDC': 'موارد أساسية', 'EGAL': 'موارد أساسية', 'EGCH': 'موارد أساسية', 'EFIC': 'موارد أساسية',
  'EFAC': 'موارد أساسية', 'IRON': 'موارد أساسية', 'IRAX': 'موارد أساسية', 'FERC': 'موارد أساسية', 'HOOK FOUR FOR FERTIL': 'موارد أساسية', 'ICFC': 'موارد أساسية',
  'ISMQ': 'موارد أساسية', 'KZPC': 'موارد أساسية', 'MPCI': 'موارد أساسية', 'MICH': 'موارد أساسية', 'MFPC': 'موارد أساسية', 'MITAD': 'موارد أساسية',
  'PACH': 'موارد أساسية', 'REDCON STEEL FOR MET': 'موارد أساسية', 'KZPC_R1': 'موارد أساسية', 'EGCH_R2': 'موارد أساسية', 'EGCH_R3': 'موارد أساسية', 'IRAX_R': 'موارد أساسية',
  'SINA': 'موارد أساسية', 'PACH_R1': 'موارد أساسية', '-': 'موارد أساسية', 'KRDI_R1': 'موارد أساسية', 'RIGHT': 'موارد أساسية',

  // اتصالات وإعلام وتكنولوجيا المعلومات
  'FWRY': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'ETEL': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'MTIE': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'OIH': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'B VENTURES FOR RESE': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'AIRTEL GB00BKDRYJ4.7': 'اتصالات وإعلام وتكنولوجيا المعلومات',
  'ATHEEL CONTACT CENTER': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'BALAD TECHNOLOGIES': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'DIAMOND FOR ELECTRONIC.': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'DGTZ': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'EFIH': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'EGYPT OF THE FUTURE': 'اتصالات وإعلام وتكنولوجيا المعلومات',
  'ESAC': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'MPRC': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'FAWRY FOR BUSINESS T': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'FAWRY FOR CLASSIFICA': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'FAWRY FOR INTEGRATED SYSTEM': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'GIZA FOR SYSTEMS': 'اتصالات وإعلام وتكنولوجيا المعلومات',
  'GIZA SYSTEM': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'GTHE': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'INVIDENT DIGITAL SOL': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'MDP DIGITAL PAYMENTS': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'EGSA': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'PTCC': 'اتصالات وإعلام وتكنولوجيا المعلومات',
  'RACC': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'RAYA': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'ESAC_R1': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'SCTS': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'TECHNOLOGY FOUNDRY': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'VODE': 'اتصالات وإعلام وتكنولوجيا المعلومات',
  'NEARSHORE': 'اتصالات وإعلام وتكنولوجيا المعلومات', 'EGS48271C018-EGP': 'اتصالات وإعلام وتكنولوجيا المعلومات',

  // أغذية ومشروبات وتبغ
  'EAST': 'أغذية ومشروبات وتبغ', 'EFID': 'أغذية ومشروبات وتبغ', 'AJWA': 'أغذية ومشروبات وتبغ', 'ELNA': 'أغذية ومشروبات وتبغ', 'AL-AHLIYA FOR AGRICU': 'أغذية ومشروبات وتبغ', 'AAGR': 'أغذية ومشروبات وتبغ',
  'AL-ASDIQA FOR THE MA': 'أغذية ومشروبات وتبغ', 'AFMC': 'أغذية ومشروبات وتبغ', 'AL-JAMAL MILLS COMPA': 'أغذية ومشروبات وتبغ', 'DOMT': 'أغذية ومشروبات وتبغ', 'AIFI_R1': 'أغذية ومشروبات وتبغ', 'COSG': 'أغذية ومشروبات وتبغ',
  'POUL': 'أغذية ومشروبات وتبغ', 'SUGR': 'أغذية ومشروبات وتبغ', 'EDFM': 'أغذية ومشروبات وتبغ', 'EDITA FROZEN FOOD': 'أغذية ومشروبات وتبغ', 'EPCO': 'أغذية ومشروبات وتبغ', 'ZEOT': 'أغذية ومشروبات وتبغ',
  'GGRN': 'أغذية ومشروبات وتبغ', 'IFAP': 'أغذية ومشروبات وتبغ', 'IFAP_R2': 'أغذية ومشروبات وتبغ', 'DIFC': 'أغذية ومشروبات وتبغ', 'ISMA': 'أغذية ومشروبات وتبغ', 'INFI': 'أغذية ومشروبات وتبغ',
  'JUFO': 'أغذية ومشروبات وتبغ', 'LUTS_R1': 'أغذية ومشروبات وتبغ', 'LUTS': 'أغذية ومشروبات وتبغ', 'M&M FOOD INDUSTRIES': 'أغذية ومشروبات وتبغ', 'MPCO': 'أغذية ومشروبات وتبغ', 'MANUTTI FOODS INDUST': 'أغذية ومشروبات وتبغ',
  'CEFM': 'أغذية ومشروبات وتبغ', 'WCDF': 'أغذية ومشروبات وتبغ', 'MOSC': 'أغذية ومشروبات وتبغ', 'KRDI': 'أغذية ومشروبات وتبغ', 'NCMP': 'أغذية ومشروبات وتبغ', 'MILS': 'أغذية ومشروبات وتبغ',
  'NEDA': 'أغذية ومشروبات وتبغ', 'OLFI': 'أغذية ومشروبات وتبغ', 'PURES FOOD, BEVERAGE': 'أغذية ومشروبات وتبغ', 'QUALITY FOODS----': 'أغذية ومشروبات وتبغ', 'QUALITY FOODS ISSUE': 'أغذية ومشروبات وتبغ', 'SNFI_R1': 'أغذية ومشروبات وتبغ',
  'ADPC_R1': 'أغذية ومشروبات وتبغ', 'ADPC_R2': 'أغذية ومشروبات وتبغ', 'SNFC': 'أغذية ومشروبات وتبغ', 'SNFI': 'أغذية ومشروبات وتبغ', 'SCFM': 'أغذية ومشروبات وتبغ', 'COSG_R3': 'أغذية ومشروبات وتبغ',
  'ADPC': 'أغذية ومشروبات وتبغ', 'UNFO': 'أغذية ومشروبات وتبغ', 'UEFM': 'أغذية ومشروبات وتبغ', 'IFAP_R': 'أغذية ومشروبات وتبغ',

  // رعاية صحية وأدوية
  'CLHO': 'رعاية صحية وأدوية', 'ISPH': 'رعاية صحية وأدوية', 'ADWIA - EGP': 'رعاية صحية وأدوية', 'AMES': 'رعاية صحية وأدوية', 'AXPH': 'رعاية صحية وأدوية', 'AMES_R2': 'رعاية صحية وأدوية',
  'AL-MUSTAQBAL PHARMAC': 'رعاية صحية وأدوية', 'ADCI': 'رعاية صحية وأدوية', 'DPK PHARMA': 'رعاية صحية وأدوية', 'PHAR': 'رعاية صحية وأدوية', 'EGYPTIANS FOR HEALTHCARE SERVICES.': 'رعاية صحية وأدوية', 'CPCI': 'رعاية صحية وأدوية',
  'FARKO BEE INTERNATIO': 'رعاية صحية وأدوية', 'FCMD': 'رعاية صحية وأدوية', 'BIOC': 'رعاية صحية وأدوية', 'MCRO': 'رعاية صحية وأدوية', 'MIPH': 'رعاية صحية وأدوية', 'NIPH_R2': 'رعاية صحية وأدوية',
  'NINH': 'رعاية صحية وأدوية', 'OCPH': 'رعاية صحية وأدوية', 'PHGC': 'رعاية صحية وأدوية', 'PHGC_R1': 'رعاية صحية وأدوية', 'NIPH_R1': 'رعاية صحية وأدوية', 'PHAR_R1': 'رعاية صحية وأدوية',
  'PHAR_R2': 'رعاية صحية وأدوية', 'RIGHT OF ISLAMIC CHE': 'رعاية صحية وأدوية', 'MCRO_R1': 'رعاية صحية وأدوية', 'SPMD_R1': 'رعاية صحية وأدوية', 'SPMD_R2': 'رعاية صحية وأدوية', 'SIPC': 'رعاية صحية وأدوية',
  'SMART SERVICES FOR M': 'رعاية صحية وأدوية', 'SMART SOLUTIONS FOR': 'رعاية صحية وأدوية', 'SPMD': 'رعاية صحية وأدوية', 'MEPA_R': 'رعاية صحية وأدوية', 'MPCI_R1': 'رعاية صحية وأدوية', 'RMDA': 'رعاية صحية وأدوية',
  'NIPH': 'رعاية صحية وأدوية', 'THE RIGHT OF IBN SIN': 'رعاية صحية وأدوية', 'AMPH': 'رعاية صحية وأدوية', 'UPMS': 'رعاية صحية وأدوية', 'CID': 'رعاية صحية وأدوية', 'LKGP': 'رعاية صحية وأدوية',

  // مقاولات وإنشاءات هندسية
  'SWDY': 'مقاولات وإنشاءات هندسية', 'ACRO': 'مقاولات وإنشاءات هندسية', 'AALR': 'مقاولات وإنشاءات هندسية', 'NCCW': 'مقاولات وإنشاءات هندسية', 'NBCC': 'مقاولات وإنشاءات هندسية', 'EALR': 'مقاولات وإنشاءات هندسية',
  'BAHNA INTERNATIONAL': 'مقاولات وإنشاءات هندسية', 'CRST': 'مقاولات وإنشاءات هندسية', 'EGYPT ITALY FOR CONSTRUCTION AND DEVELOPMENT': 'مقاولات وإنشاءات هندسية', 'EGYPTIAN FOR ENGINEE': 'مقاولات وإنشاءات هندسية', 'EGCN': 'مقاولات وإنشاءات هندسية', 'ENGINEERING COMPANY FOR INDUSTRY.': 'مقاولات وإنشاءات هندسية',
  'ENPPI': 'مقاولات وإنشاءات هندسية', 'ENGC': 'مقاولات وإنشاءات هندسية', 'GGCC': 'مقاولات وإنشاءات هندسية', 'IEEC': 'مقاولات وإنشاءات هندسية', 'MISR FOR CONSTRUCTION AND BUILDING EQUIPMENTS': 'مقاولات وإنشاءات هندسية', 'ONSITE CONTRACTING': 'مقاولات وإنشاءات هندسية',
  'ORAS': 'مقاولات وإنشاءات هندسية', 'QUATTRO FOR ENGINEER': 'مقاولات وإنشاءات هندسية', 'REDCON CONSTRUCTION': 'مقاولات وإنشاءات هندسية', 'NCCW_R1': 'مقاولات وإنشاءات هندسية', 'ENGC_R1': 'مقاولات وإنشاءات هندسية', 'IEEC_R2': 'مقاولات وإنشاءات هندسية',
  'SAMCRETE EGYPT': 'مقاولات وإنشاءات هندسية', 'SPECTRUM PROJECT': 'مقاولات وإنشاءات هندسية', 'TAQA FOR ENGINEERING': 'مقاولات وإنشاءات هندسية', 'UEGC': 'مقاولات وإنشاءات هندسية', 'WKOL': 'مقاولات وإنشاءات هندسية', 'اونسايت للمقاولات .': 'مقاولات وإنشاءات هندسية',
  'FNAR': 'مقاولات وإنشاءات هندسية', 'RKAZ': 'مقاولات وإنشاءات هندسية', 'EGS65861C014': 'مقاولات وإنشاءات هندسية', 'GEOS': 'مقاولات وإنشاءات هندسية',

  // مواد البناء
  'ACFR': 'مواد البناء', 'ALEX': 'مواد البناء', 'ANCC': 'مواد البناء', 'KNGC': 'مواد البناء', 'ICAL': 'مواد البناء', 'ALUM': 'مواد البناء',
  'CERA': 'مواد البناء', 'ARCC': 'مواد البناء', 'SIEG': 'مواد البناء', 'APPF': 'مواد البناء', 'ECAP': 'مواد البناء', 'NCEM': 'مواد البناء',
  'SUCE': 'مواد البناء', 'SUCE_R1': 'مواد البناء', 'LCSW': 'مواد البناء', 'MEGM': 'مواد البناء', 'MBSC': 'مواد البناء', 'MCQE': 'مواد البناء',
  'WATP': 'مواد البناء', 'EDBM_1R': 'مواد البناء', 'EDBM_R2': 'مواد البناء', 'EDBM_R3': 'مواد البناء', 'EDBM_R4': 'مواد البناء', 'RIGHT OF THE GLASS INDUSTRY': 'مواد البناء',
  'MEGM_R2': 'مواد البناء', 'SCEM_1R': 'مواد البناء', 'SCEM': 'مواد البناء', 'SOUTH UPPER EGYPT': 'مواد البناء', 'SVCE_R1': 'مواد البناء', 'SVCE': 'مواد البناء',
  'PRCL': 'مواد البناء', 'GLAS': 'مواد البناء', 'TORA': 'مواد البناء', 'TORH': 'مواد البناء', 'CMMC': 'مواد البناء', 'MISR': 'مواد البناء',

  // خدمات ومنتجات صناعية وسيارات
  'GBCO': 'خدمات ومنتجات صناعية وسيارات', 'ARPI': 'خدمات ومنتجات صناعية وسيارات', 'AMII': 'خدمات ومنتجات صناعية وسيارات', 'APSW': 'خدمات ومنتجات صناعية وسيارات', 'BME BATTERY MANUFACT': 'خدمات ومنتجات صناعية وسيارات', 'ECO CONSULTING AND T': 'خدمات ومنتجات صناعية وسيارات',
  'EGYPT ITALY FOR ITAL': 'خدمات ومنتجات صناعية وسيارات', 'ELEC': 'خدمات ومنتجات صناعية وسيارات', 'ESGI': 'خدمات ومنتجات صناعية وسيارات', 'EEII': 'خدمات ومنتجات صناعية وسيارات', 'NASR': 'خدمات ومنتجات صناعية وسيارات', 'ENERGIA SPECIALIZED': 'خدمات ومنتجات صناعية وسيارات',
  'GDWA': 'خدمات ومنتجات صناعية وسيارات', 'MAC FOR MOBILITY MAN': 'خدمات ومنتجات صناعية وسيارات', 'MRCO': 'خدمات ومنتجات صناعية وسيارات', 'ATQA': 'خدمات ومنتجات صناعية وسيارات', 'NEW MAC': 'خدمات ومنتجات صناعية وسيارات', 'ESGI_1': 'خدمات ومنتجات صناعية وسيارات',
  'RUBX_R': 'خدمات ومنتجات صناعية وسيارات', 'RUBX': 'خدمات ومنتجات صناعية وسيارات', 'SMFR': 'خدمات ومنتجات صناعية وسيارات', 'YAYT': 'خدمات ومنتجات صناعية وسيارات', 'AUTO': 'خدمات ومنتجات صناعية وسيارات', 'INEG': 'خدمات ومنتجات صناعية وسيارات',
  'EGS30AJ1C016-EGP': 'خدمات ومنتجات صناعية وسيارات', 'EGS3E071C013-EGP': 'خدمات ومنتجات صناعية وسيارات', 'BIDI': 'خدمات ومنتجات صناعية وسيارات', 'FTNS': 'خدمات ومنتجات صناعية وسيارات',

  // خدمات النقل والشحن
  'AL SAAR GERMAN RAILW': 'خدمات النقل والشحن', 'ALCN': 'خدمات النقل والشحن', 'ALEXANDRIA SUPPLY CH': 'خدمات النقل والشحن', 'AVIA PARTNER MERCHAN': 'خدمات النقل والشحن', 'BEIT FOR SHIPPING': 'خدمات النقل والشحن', 'ETRS': 'خدمات النقل والشحن',
  'EL ALAMEIN FOR PORTS AND YACHTS MANAGEMENT': 'خدمات النقل والشحن', 'GSSC': 'خدمات النقل والشحن', 'MOIL': 'خدمات النقل والشحن', 'NAFITH EGYPT': 'خدمات النقل والشحن', 'NANA_R1': 'خدمات النقل والشحن', 'UASG': 'خدمات النقل والشحن',
  'AMAL': 'خدمات النقل والشحن', 'EGWA': 'خدمات النقل والشحن', 'POCO': 'خدمات النقل والشحن', 'DCCC': 'خدمات النقل والشحن',

  // سياحة وترفيه
  'ORHD': 'سياحة وترفيه', 'ACOR FOR HOTEL': 'سياحة وترفيه', 'AL-BITASH SPORTS CLU': 'سياحة وترفيه', 'AL-MAAMOURA FOR DEVE': 'سياحة وترفيه', 'AQUA FOR TOURIST HOT': 'سياحة وترفيه', 'AYULAY GREEN CITY FO': 'سياحة وترفيه',
  'B-URN BURN SPORTS': 'سياحة وترفيه', 'CITY CLUB FOR SPORTS': 'سياحة وترفيه', 'DESERT FOR TOURISM-M': 'سياحة وترفيه', 'MITR': 'سياحة وترفيه', 'EGYPT ITALY RED SEA': 'سياحة وترفيه', 'RMTV': 'سياحة وترفيه',
  'EGTS': 'سياحة وترفيه', 'EGOT': 'سياحة وترفيه', 'EITP': 'سياحة وترفيه', 'EL SEWEDY WINGS FOR HOTEL - 1': 'سياحة وترفيه', 'EL SEWEDY WINGS FOR HOTEL - 2': 'سياحة وترفيه', 'SPHT': 'سياحة وترفيه',
  'GETO': 'سياحة وترفيه', 'GHAZL EL MAHALLA': 'سياحة وترفيه', 'GOCO': 'سياحة وترفيه', 'GPPL': 'سياحة وترفيه', 'ISMALIAA FOR TOURIST': 'سياحة وترفيه', 'ITALIAN AL GOUM FOR': 'سياحة وترفيه',
  'M': 'سياحة وترفيه', 'MMAT': 'سياحة وترفيه', 'MENA': 'سياحة وترفيه', 'MIDDLE EAST RAS AL H': 'سياحة وترفيه', 'MHOT': 'سياحة وترفيه', 'MISR ITALIA FOR TOUR': 'سياحة وترفيه',
  'NOS NATIONS OF SKAY': 'سياحة وترفيه', 'OPTION TRAVEL': 'سياحة وترفيه', 'P': 'سياحة وترفيه', 'PHTV': 'سياحة وترفيه', 'RTVC': 'سياحة وترفيه', 'SPHT_R2': 'سياحة وترفيه',
  'SDTI': 'سياحة وترفيه', 'SPHT_R3': 'سياحة وترفيه', 'SWIMY EGYPT SPORTS': 'سياحة وترفيه', 'TRTO': 'سياحة وترفيه', 'SHUAA': 'سياحة وترفيه', 'EGOTH': 'سياحة وترفيه',

  // منسوجات وسلع معمرة
  'ORWE': 'منسوجات وسلع معمرة', 'SPIN': 'منسوجات وسلع معمرة', 'ACGC': 'منسوجات وسلع معمرة', 'CFGH': 'منسوجات وسلع معمرة', 'DSCW': 'منسوجات وسلع معمرة', 'GTWL': 'منسوجات وسلع معمرة',
  'GRAMS': 'منسوجات وسلع معمرة', 'KABO': 'منسوجات وسلع معمرة', 'NCGC': 'منسوجات وسلع معمرة', 'SPIN_R1': 'منسوجات وسلع معمرة', 'TRSI': 'منسوجات وسلع معمرة',

  // طاقة وخدمات مساندة
  'AMOC': 'طاقة وخدمات مساندة', 'AL KARM FOR ELECTRIC': 'طاقة وخدمات مساندة', 'AL WADI AL GADID FOR': 'طاقة وخدمات مساندة', 'PETROMONT': 'طاقة وخدمات مساندة', 'AL-KARAM ELECTRIC VE': 'طاقة وخدمات مساندة', 'EGAS': 'طاقة وخدمات مساندة',
  'EGYPTIAN DRILLING': 'طاقة وخدمات مساندة', 'ELAB': 'طاقة وخدمات مساندة', 'ELECTRICITY SALES AN': 'طاقة وخدمات مساندة', 'KORA': 'طاقة وخدمات مساندة', 'NDRL': 'طاقة وخدمات مساندة', 'OBELISK SOLAR POWER.': 'طاقة وخدمات مساندة',
  'OFFSHORE PETROLEUM SERVICES-': 'طاقة وخدمات مساندة', 'PETROJET-': 'طاقة وخدمات مساندة', 'QUICK FUEL': 'طاقة وخدمات مساندة', 'ELEC_1R': 'طاقة وخدمات مساندة', 'KORA_R1': 'طاقة وخدمات مساندة', 'SLAR': 'طاقة وخدمات مساندة',
  'TAQA': 'طاقة وخدمات مساندة', 'URANUS FOR ELECTRICI': 'طاقة وخدمات مساندة', 'EGS72L31C011': 'طاقة وخدمات مساندة', 'PMSC': 'طاقة وخدمات مساندة', 'ENPI': 'طاقة وخدمات مساندة',

  // تجارة وموزعون
  '6TH OF OCTOBER FOR MARKETING': 'تجارة وموزعون', 'AITG': 'تجارة وموزعون', 'ATQAN FOR INQUIRIES': 'تجارة وموزعون', 'AUTO D COMPANY FOR I': 'تجارة وموزعون', 'DINA FOR THE RETAIL': 'تجارة وموزعون', 'ECO VILLA TRADING': 'تجارة وموزعون',
  'EGY MARKETS': 'تجارة وموزعون', 'GTEX': 'تجارة وموزعون', 'GMCI': 'تجارة وموزعون', 'GOUR': 'تجارة وموزعون', 'AZM FOR TRADING AND  DISTRIBUTION': 'تجارة وموزعون', 'MBEG': 'تجارة وموزعون',
  'MAC INTERNATIONAL': 'تجارة وموزعون', 'MANDRIM MOTORS': 'تجارة وموزعون', 'MFSC': 'تجارة وموزعون', 'MKIT': 'تجارة وموزعون', 'FABAS CO': 'تجارة وموزعون', 'EGS3I0S1C019': 'تجارة وموزعون',
  'BIGP': 'تجارة وموزعون', 'IBCT': 'تجارة وموزعون', 'EGS659O1C015': 'تجارة وموزعون',

  // خدمات تعليمية
  'CAED': 'خدمات تعليمية', 'CIRA': 'خدمات تعليمية', 'EEPM': 'خدمات تعليمية', 'EGYPT-AFRICA EDUCATI': 'خدمات تعليمية', 'MOED': 'خدمات تعليمية', 'KENT COLLEGE EGYPT F': 'خدمات تعليمية',
  'TALM': 'خدمات تعليمية', 'TRDE': 'خدمات تعليمية', 'EEP': 'خدمات تعليمية',

  // ورق ومواد تعبئة وتغليف
  'APPC': 'ورق ومواد تعبئة وتغليف', 'DTPP': 'ورق ومواد تعبئة وتغليف', 'EPPK': 'ورق ومواد تعبئة وتغليف', 'FELIX PRINT FOR PRIN': 'ورق ومواد تعبئة وتغليف', 'RAKT': 'ورق ومواد تعبئة وتغليف', 'IPPM': 'ورق ومواد تعبئة وتغليف',
  'MEPA': 'ورق ومواد تعبئة وتغليف', 'NAPR': 'ورق ومواد تعبئة وتغليف', 'SMPP': 'ورق ومواد تعبئة وتغليف', 'SBAG': 'ورق ومواد تعبئة وتغليف', 'UNIP': 'ورق ومواد تعبئة وتغليف'
};

// تحويل قطاعات تريدينج فيو العامة إلى الأقرب للرسمي في حال عدم وجود السهم في القائمة اليدوية
const TV_SECTOR_FALLBACK = {
  'Finance': 'خدمات مالية غير مصرفية',
  'Process Industries': 'موارد أساسية',
  'Industrial Services': 'مقاولات وإنشاءات هندسية',
  'Producer Manufacturing': 'خدمات ومنتجات صناعية وسيارات',
  'Consumer Durables': 'منسوجات وسلع معمرة',
  'Non-Energy Minerals': 'موارد أساسية',
  'Health Technology': 'رعاية صحية وأدوية',
  'Health Services': 'رعاية صحية وأدوية',
  'Consumer Non-Durables': 'أغذية ومشروبات وتبغ',
  'Communications': 'اتصالات وإعلام وتكنولوجيا المعلومات',
  'Technology Services': 'اتصالات وإعلام وتكنولوجيا المعلومات',
  'Transportation': 'خدمات النقل والشحن',
  'Utilities': 'طاقة وخدمات مساندة',
  'Retail Trade': 'تجارة وموزعون',
  'Consumer Services': 'سياحة وترفيه',
  'Commercial Services': 'خدمات ومنتجات صناعية وسيارات',
  'Energy Minerals': 'طاقة وخدمات مساندة',
  'Electronic Technology': 'اتصالات وإعلام وتكنولوجيا المعلومات',
  'Distribution Services': 'تجارة وموزعون',
  'Miscellaneous': 'خدمات ومنتجات صناعية وسيارات'
};

function resolveOfficialSector(symbol, tvSector) {
  if (!symbol) return TV_SECTOR_FALLBACK[tvSector] || 'خدمات ومنتجات صناعية وسيارات';
  const symClean = String(symbol).replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
  if (STOCK_SECTOR_MAP[symClean]) {
    return STOCK_SECTOR_MAP[symClean];
  }
  const rawSym = String(symbol).replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
  if (STOCK_SECTOR_MAP[rawSym]) {
    return STOCK_SECTOR_MAP[rawSym];
  }
  return TV_SECTOR_FALLBACK[tvSector] || 'خدمات ومنتجات صناعية وسيارات';
}

// قائمة مكونات مؤشري EGX30 و EGX70 لتحديد مؤشر EGX100 والأسهم الخارجة عنه بدقة
const EGX30_SYMBOLS = new Set([
  'COMI', 'TMGH', 'ETEL', 'EAST', 'FWRY', 'EFIH', 'ABUK', 'HRHO', 'ADIB', 'ORAS',
  'MFPC', 'CCAP', 'EFID', 'VLMR', 'ALCN', 'AMOC', 'PHDC', 'EGAL', 'BTFH', 'GBCO',
  'ORHD', 'SKPC', 'CLHO', 'MCQE', 'JUFO', 'EMFD', 'RAYA', 'RMDA', 'ISPH', 'SWDY'
]);

const EGX70_SYMBOLS = new Set([
  'ACTF', 'ATLC', 'AMER', 'ARCC', 'ASCM', 'ASPI', 'AIFI', 'BONY', 'CICH', 'BINV',
  'OFH', 'ODIN', 'EBSC', 'EASB', 'EOSB', 'AIHC', 'AMIA', 'HELI', 'MNHD', 'OCDI',
  'TAQA', 'ORWE', 'CIRA', 'DOMT', 'OLFI', 'POUL', 'PHAR', 'AMPH', 'SPMD', 'EGTS',
  'MHOT', 'ETRS', 'SVCE', 'DSCW', 'TALM', 'UNIP', 'MEPA', 'ACRO', 'EGCH', 'SCEM',
  'CPCI', 'NIPH', 'AUTO', 'SMFR', 'CERA', 'MASR', 'PORT', 'ROTO', 'RREI', 'ZEOT',
  'IRAX', 'KABO', 'MICH', 'MISR', 'EDFM', 'ISMA', 'OBRI', 'MOIL', 'CSAG', 'AMAL',
  'SHUAA', 'MENA', 'SMPP', 'SPIN', 'MMTH', 'RACC', 'ALUM', 'DAPH', 'GTHE', 'NCCW'
]);

// قائمة أسهم مؤشر الشريعة الإسلامية EGX 33 Shariah Index
const EGX33_SYMBOLS = new Set([
  'ADIB', 'SAUD', 'FAIT', 'FAITA', 'EFIH', 'TMGH', 'OCDI', 'PHDC', 'MASR', 'ORAS',
  'ORHD', 'CIRA', 'JUFO', 'EFID', 'OLFI', 'IFAP', 'MPCO', 'SKPC', 'AMOC', 'ICFC',
  'EGAS', 'ISPH', 'RMDA', 'CLHO', 'ETEL', 'ORWE', 'EGAL', 'ATQA', 'MCQE', 'ARCC',
  'LCSW', 'ETRS', 'MTIE', 'RACC', 'ACGC'
]);

function isEGX100(symbol) {
  const symClean = symbol.replace('EGX:', '').trim();
  return EGX30_SYMBOLS.has(symClean) || EGX70_SYMBOLS.has(symClean);
}

function getTechnicalRating(val) {
  if (val == null) return { text: 'غير محدد', class: 'neutral' };
  if (val >= 0.5) return { text: 'شراء قوي', class: 'strong-buy' };
  if (val > 0.1) return { text: 'شراء', class: 'buy' };
  if (val <= -0.5) return { text: 'بيع قوي', class: 'strong-sell' };
  if (val < -0.1) return { text: 'بيع', class: 'sell' };
  return { text: 'محايد', class: 'neutral' };
}

// ==========================================
// 2. طلب البيانات من TradingView Scanners
// ==========================================
function fetchTradingViewScannerOnce(endpoint, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = https.request(endpoint, {
      method: 'POST',
      timeout: 7000,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'Origin': 'https://www.tradingview.com',
        'Referer': 'https://www.tradingview.com/',
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
      }
    }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        const trimmed = String(data || '').trim();
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const err = new Error(`TradingView scanner HTTP ${res.statusCode}`);
          err.statusCode = res.statusCode;
          reject(err);
          return;
        }
        if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) {
          reject(new Error('TradingView scanner returned empty or non-JSON body'));
          return;
        }
        try {
          resolve(JSON.parse(trimmed));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.setTimeout(7000, () => {
      req.destroy(new Error('TradingView scanner timeout (7000ms)'));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function fetchTradingViewScanner(endpoint, payload, maxRetries = 1) {
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fetchTradingViewScannerOnce(endpoint, payload);
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries) {
        await new Promise(r => setTimeout(r, 350));
      }
    }
  }
  throw lastErr;
}

// ==========================================
// 3. جلب الشموع التاريخية عبر TradingView WebSocket
// ==========================================
function isIndexSymbol(sym) {
  if (!sym) return false;
  const clean = String(sym).replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
  return clean === 'EGX30' || clean === 'EGX70' || clean === 'EGX70EWI' || clean === 'EGX100' || clean === 'EGX100EWI' || clean === 'EGX30CAPPED' || clean === 'TAMAYUZ';
}

function isGlobalOrForexSymbol(sym) {
  if (!sym) return false;
  const s = String(sym).trim().toUpperCase();
  if (s.startsWith('TVC:') || s.startsWith('FX_IDC:') || s.startsWith('FX:') || s.startsWith('FOREXCOM:') || s.startsWith('BINANCE:')) return true;
  if (s === 'GOLD' || s === 'USDEGP' || s === 'USD_EGP' || s === 'XAUUSD' || s === 'EURUSD' || s === 'EUR_EGP') return true;
  if (s.includes(':') && !s.startsWith('EGX:')) return true;
  return false;
}

// بث مباشر مستمر فائق السرعة عبر WebSocket تريدنج فيو للمؤشرات العامة وأسعار الذهب والدولار
const TVLiveStream = {
  quotes: {
    'EGX:EGX30': { price: 0, changePct: 0, changeAbs: 0, volume: 0, updatedAt: 0 },
    'EGX:EGX70EWI': { price: 0, changePct: 0, changeAbs: 0, volume: 0, updatedAt: 0 },
    'EGX:EGX100EWI': { price: 0, changePct: 0, changeAbs: 0, volume: 0, updatedAt: 0 },
    'TVC:GOLD': { price: 0, changePct: 0, changeAbs: 0, volume: 0, updatedAt: 0 },
    'FX_IDC:USDEGP': { price: 0, changePct: 0, changeAbs: 0, volume: 0, updatedAt: 0 }
  },
  ws: null,
  reconnectTimer: null,
  init() {
    this.connect();
    // جلب فوري وتحديث دوري للمؤشرات من المصادر الرسمية اللحظية (Yahoo Finance و TradingView Scanner)
    this.pollRealTimeIndices();
    const pollTimer = setInterval(() => this.pollRealTimeIndices(), 8000);
    if (pollTimer.unref) pollTimer.unref();
    const wsCheckTimer = setInterval(() => {
      if (!this.ws || (this.ws.readyState !== 1 && this.ws.readyState !== 0)) {
        this.connect();
      }
    }, 15000);
    if (wsCheckTimer.unref) wsCheckTimer.unref();
  },
  _lastOffHoursPollAt: 0,
  _isPollingIndices: false,
  async pollRealTimeIndices() {
    if (this._isPollingIndices) return;
    if (!isEgxMarketActiveNow()) {
      const now = Date.now();
      if (this._lastOffHoursPollAt && (now - this._lastOffHoursPollAt < 180000)) return;
      this._lastOffHoursPollAt = now;
    }
    this._isPollingIndices = true;
    try {
    const yHealthyEgx30 = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.isStreamHealthy === 'function' && YounitEngine.isStreamHealthy() && YounitEngine.indicesStats?.egx30?.updatedAt > Date.now() - 15000);
    // 1. جلب مؤشر EGX30 اللحظي من Yahoo Finance (^CASE30) فقط إذا لم يتوفر بث Younit اللحظي
    if (!yHealthyEgx30) {
    try {
      const yRes = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/%5ECASE30?interval=1d&range=1d', {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(4000)
      });
      if (yRes.ok) {
        const yData = await yRes.json();
        const meta = yData.chart?.result?.[0]?.meta;
        if (meta && meta.regularMarketPrice) {
          const price = Number(meta.regularMarketPrice);
          const prevClose = Number(meta.chartPreviousClose || meta.previousClose || price);
          const changeAbs = Number((price - prevClose).toFixed(2));
          const changePct = Number(((changeAbs / prevClose) * 100).toFixed(2));
          this.quotes['EGX:EGX30'] = {
            price,
            changePct,
            changeAbs,
            volume: Number(meta.regularMarketVolume || this.quotes['EGX:EGX30']?.volume || 0),
            updatedAt: Date.now()
          };
        }
      }
    } catch (e) {}
    }

    // 2. جلب جميع المؤشرات الرسمية من TradingView Scanner فقط إذا لم تتوفر حديثاً من WebSocket الحي
    const nowIdxTs = Date.now();
    const ws30Fresh = Boolean(this.quotes['EGX:EGX30']?.price > 0 && (nowIdxTs - this.quotes['EGX:EGX30'].updatedAt < 60000));
    const ws70Fresh = Boolean(this.quotes['EGX:EGX70EWI']?.price > 0 && (nowIdxTs - this.quotes['EGX:EGX70EWI'].updatedAt < 60000));
    const ws100Fresh = Boolean(this.quotes['EGX:EGX100EWI']?.price > 0 && (nowIdxTs - this.quotes['EGX:EGX100EWI'].updatedAt < 60000));
    if (this.ws && this.ws.readyState === 1 && ws30Fresh && ws70Fresh && ws100Fresh) {
      return;
    }
    try {
      const sRes = await fetch('https://scanner.tradingview.com/egypt/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbols: { tickers: ['EGX:EGX30', 'EGX:EGX70EWI', 'EGX:EGX100EWI'] },
          columns: ['name', 'description', 'close', 'change', 'change_abs', 'volume']
        }),
        signal: AbortSignal.timeout(5000)
      });
      if (sRes.ok) {
        const sData = await sRes.json();
        (sData.data || []).forEach(item => {
          const sym = item.s;
          const d = item.d;
          // إذا كان EGX30 موجوداً من Yahoo ومحدثاً حديثاً لا نستبدله إلا إذا توفر سعر صالح
          if (sym === 'EGX:EGX30' && this.quotes['EGX:EGX30'] && (Date.now() - this.quotes['EGX:EGX30'].updatedAt < 10000)) {
            return;
          }
          if (d && d[2]) {
            this.quotes[sym] = {
              price: Number(d[2] || 0),
              changePct: Number(Number(d[3] || 0).toFixed(2)),
              changeAbs: Number(Number(d[4] || 0).toFixed(2)),
              volume: Number(d[5] || 0),
              updatedAt: Date.now()
            };
          }
        });
      }
    } catch (e) {}
    } finally {
      this._isPollingIndices = false;
    }
  },
  connect() {
    if (isDryRunMode() || typeof WebSocket === 'undefined') return;
    try {
      if (this.ws) {
        try { this.ws.close(); } catch (e) {}
      }
      const symbols = ['EGX:EGX30', 'EGX:EGX70EWI', 'EGX:EGX100EWI', 'TVC:GOLD', 'FX_IDC:USDEGP'];
      const ws = new WebSocket('wss://data.tradingview.com/socket.io/websocket', {
        headers: {
          'Origin': 'https://www.tradingview.com',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
        }
      });
      this.ws = ws;

      const formatTvMsg = (msg) => {
        const str = JSON.stringify(msg);
        return '~m~' + str.length + '~m~' + str;
      };
      const sId = 'qs_' + Math.random().toString(36).substring(2, 10);

      ws.onopen = () => {
        ws.send(formatTvMsg({ m: 'set_auth_token', p: ['unauthorized_user_token'] }));
        ws.send(formatTvMsg({ m: 'quote_create_session', p: [sId] }));
        ws.send(formatTvMsg({ m: 'quote_set_fields', p: [sId, 'lp', 'ch', 'chp', 'volume', 'prev_close_price'] }));
        ws.send(formatTvMsg({ m: 'quote_add_symbols', p: [sId, ...symbols] }));
      };

      ws.onmessage = (event) => {
        const str = event.data ? event.data.toString() : '';
        if (str.startsWith('~h~')) {
          try { ws.send(str); } catch (e) {}
          return;
        }
        let pos = 0;
        while (pos < str.length) {
          const match = str.slice(pos).match(/^~m~(\d+)~m~/);
          if (!match) break;
          const len = parseInt(match[1], 10);
          const start = pos + match[0].length;
          const body = str.slice(start, start + len);
          pos = start + len;
          try {
            const msg = JSON.parse(body);
            if (msg.m === 'qsd' && msg.p && msg.p[1]) {
              const item = msg.p[1];
              const sym = item.n;
              const v = item.v;
              if (!this.quotes[sym]) this.quotes[sym] = {};
              if (v.lp != null) this.quotes[sym].price = Number(v.lp);
              if (v.ch != null) this.quotes[sym].changeAbs = Number(v.ch);
              if (v.chp != null) this.quotes[sym].changePct = Number(v.chp);
              if (v.volume != null) this.quotes[sym].volume = Number(v.volume);
              this.quotes[sym].updatedAt = Date.now();
            }
          } catch (err) {}
        }
      };

      ws.onerror = () => {
        try { ws.close(); } catch (e) {}
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        if (!this.reconnectTimer) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
          }, 3000);
          if (this.reconnectTimer.unref) this.reconnectTimer.unref();
        }
      };
    } catch (e) {
      console.warn('TVLiveStream error:', e.message);
    }
  },
  getQuote(sym) {
    if (!sym) return null;
    let key = sym.trim().toUpperCase();
    if (key === 'EGX30' || key === 'EGX:EGX30') key = 'EGX:EGX30';
    else if (key === 'EGX70' || key === 'EGX70EWI' || key === 'EGX:EGX70EWI') key = 'EGX:EGX70EWI';
    else if (key === 'EGX100' || key === 'EGX100EWI' || key === 'EGX:EGX100EWI') key = 'EGX:EGX100EWI';
    else if (key === 'GOLD' || key === 'TVC:GOLD') key = 'TVC:GOLD';
    else if (key === 'USDEGP' || key === 'USD_EGP' || key === 'FX_IDC:USDEGP') key = 'FX_IDC:USDEGP';

    return this.quotes[key] || null;
  }
};
TVLiveStream.init();

function getKnownEgxTvTickers() {
  const tickerSet = new Set();
  const addClean = (sym, tvSym) => {
    const clean = String(sym || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    if (!clean || !/^[A-Z0-9]{2,12}$/.test(clean) || clean.startsWith('EGX30') || clean.startsWith('EGX70') || clean.startsWith('EGX100')) return;
    const tv = (tvSym && String(tvSym).startsWith('EGX:')) ? String(tvSym).trim() : `EGX:${clean}`;
    tickerSet.add(tv);
  };
  if (typeof YounitEngine !== 'undefined' && YounitEngine.symbolToMeta) {
    for (const [sym, meta] of YounitEngine.symbolToMeta.entries()) {
      addClean(sym, meta && meta.tvSymbol);
    }
  }
  if (typeof SYMBOL_TO_TV_TICKER !== 'undefined') {
    for (const [sym, tv] of SYMBOL_TO_TV_TICKER.entries()) {
      addClean(sym, tv);
    }
  }
  for (const sym of EGX30_SYMBOLS) addClean(sym);
  for (const sym of EGX70_SYMBOLS) addClean(sym);
  if (typeof HalanBrokerage !== 'undefined' && HalanBrokerage.symbolToIsin) {
    for (const sym of Object.keys(HalanBrokerage.symbolToIsin)) {
      addClean(sym);
    }
  }
  return Array.from(tickerSet).slice(0, 420);
}

async function fetchEgxMarketSnapshotViaWs(force = false) {
  const emptyRes = { data: [], sumVal: 0, sumVol: 0, nonZeroCount: 0 };
  if (isDryRunMode() || typeof WebSocket === 'undefined') return emptyRes;

  const ttlMs = isEgxMarketActiveNow() ? 25000 : 180000;
  const cached = global._tvWsMarketSnapCache;
  if (!force && cached && cached.result && (Date.now() - cached.at < ttlMs)) {
    return cached.result;
  }
  if (global._tvWsMarketSnapInFlight) {
    return await global._tvWsMarketSnapInFlight;
  }

  const tickers = getKnownEgxTvTickers();
  if (!tickers.length) return emptyRes;

  global._tvWsMarketSnapInFlight = (async () => {
    return await new Promise((resolve) => {
      let settled = false;
      let ws = null;
      let maxTimer = null;
      let earlyTimer = null;
      const quotes = new Map();
      let completed = 0;

      const buildResult = () => {
        const data = [];
        let sumVal = 0;
        let sumVol = 0;
        let nonZeroCount = 0;
        for (const [fullSym, q] of quotes.entries()) {
          const lp = Number(q.lp || 0);
          if (!(lp > 0)) continue;
          const cleanSym = String(fullSym || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
          if (!cleanSym) continue;
          const vol = Number(q.volume || 0);
          const valTraded = (vol > 0) ? (lp * vol) : 0;
          if (valTraded > 0) {
            sumVal += valTraded;
            nonZeroCount++;
          }
          if (vol > 0) sumVol += vol;
          const prevClose = Number(q.prev_close_price || 0);
          const ch = Number.isFinite(Number(q.ch)) ? Number(q.ch) : (prevClose > 0 ? Number((lp - prevClose).toFixed(3)) : 0);
          const chp = Number.isFinite(Number(q.chp)) ? Number(q.chp) : (prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : 0);
          const meta = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.resolveStockMeta === 'function')
            ? (YounitEngine.resolveStockMeta(cleanSym) || YounitEngine.symbolToMeta?.get(cleanSym))
            : null;
          const isin = (meta && meta.isin) || HalanBrokerage?.symbolToIsin?.[cleanSym] || '';
          const fund = (isin && HalanBrokerage?.fundamentalsCache?.[isin]) ? HalanBrokerage.fundamentalsCache[isin].data : null;

          data.push({
            s: fullSym,
            d: [
              cleanSym,
              (meta && (meta.nameAr || meta.name || meta.nameEn)) || cleanSym,
              lp,
              chp,
              ch,
              Number(q.open_price || lp),
              Number(q.high_price || lp),
              Number(q.low_price || lp),
              vol,
              valTraded,
              (meta && meta.sector) || 'Miscellaneous',
              fund?.marketCap ?? null,
              fund?.peRatio ?? null,
              fund?.high52Week ?? null,
              fund?.low52Week ?? null,
              null,
              null,
              (meta && meta.logoid) ? meta.logoid : '',
              fund?.eps ?? null,
              fund?.dividendYieldPct ?? null,
              fund?.dividendYieldPct ?? null,
              fund?.pbRatio ?? null,
              null,
              isin
            ]
          });
        }
        return { data, sumVal, sumVol, nonZeroCount };
      };

      const finish = () => {
        if (settled) return;
        settled = true;
        if (maxTimer) clearTimeout(maxTimer);
        if (earlyTimer) clearTimeout(earlyTimer);
        try { if (ws) ws.close(); } catch (e) {}
        const result = buildResult();
        if (result.nonZeroCount >= 10) {
          global._tvWsMarketSnapCache = { at: Date.now(), result };
        }
        resolve(result);
      };

      maxTimer = setTimeout(finish, 7500);
      try {
        ws = new WebSocket('wss://data.tradingview.com/socket.io/websocket', {
          headers: {
            'Origin': 'https://www.tradingview.com',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
          }
        });
        const formatTvMsg = (msg) => {
          const s = JSON.stringify(msg);
          return '~m~' + s.length + '~m~' + s;
        };
        const sId = 'qs_snap_' + Math.random().toString(36).slice(2, 10);

        ws.onopen = () => {
          ws.send(formatTvMsg({ m: 'set_auth_token', p: ['unauthorized_user_token'] }));
          ws.send(formatTvMsg({ m: 'quote_create_session', p: [sId] }));
          ws.send(formatTvMsg({ m: 'quote_set_fields', p: [sId, 'lp', 'ch', 'chp', 'open_price', 'high_price', 'low_price', 'volume', 'prev_close_price'] }));
          for (let i = 0; i < tickers.length; i += 100) {
            ws.send(formatTvMsg({ m: 'quote_add_symbols', p: [sId, ...tickers.slice(i, i + 100)] }));
          }
        };

        ws.onmessage = (event) => {
          const str = event.data ? event.data.toString() : '';
          if (str.startsWith('~h~')) {
            try { ws.send(str); } catch (e) {}
            return;
          }
          let pos = 0;
          while (pos < str.length) {
            const match = str.slice(pos).match(/^~m~(\d+)~m~/);
            if (!match) break;
            const len = parseInt(match[1], 10);
            const start = pos + match[0].length;
            const body = str.slice(start, start + len);
            pos = start + len;
            try {
              const msg = JSON.parse(body);
              if (msg.m === 'qsd' && msg.p && msg.p[1]) {
                const sym = msg.p[1].n;
                const v = msg.p[1].v || {};
                const cur = quotes.get(sym) || {};
                Object.assign(cur, v);
                quotes.set(sym, cur);
              } else if (msg.m === 'quote_completed') {
                completed++;
                if (completed >= tickers.length) {
                  finish();
                  return;
                } else if (completed >= Math.min(180, Math.floor(tickers.length * 0.6))) {
                  if (earlyTimer) clearTimeout(earlyTimer);
                  earlyTimer = setTimeout(finish, 850);
                }
              }
            } catch (err) {}
          }
        };

        ws.onerror = () => finish();
        ws.onclose = () => finish();
      } catch (e) {
        finish();
      }
    });
  })().finally(() => {
    global._tvWsMarketSnapInFlight = null;
  });

  return await global._tvWsMarketSnapInFlight;
}

// نظام التتبع اللحظي الشامل لسيولة البورصة المصرية (Younit الرسمي -> HTTP Scanner -> WebSocket المجمع مضمون على Render)
const MarketLiquidityTracker = {
  totalValueTraded: 0, // يبدأ من الصفر الحقيقي لمنع الأرقام القديمة أو الافتراضية
  totalVolume: 0,
  activeValCount: 0,
  sessionDate: '',
  lastUpdated: 0,
  isFetching: false,
  init() {
    this.pollLiquidity();
    const liqTimer = setInterval(() => this.pollLiquidity(), 10000); // تحديث دوري كل 10 ثوانٍ
    if (liqTimer.unref) liqTimer.unref();
  },
  _lastOffHoursPollAt: 0,
  async pollLiquidity(force = false) {
    if (this.isFetching) return;
    const todayStr = getCairoNow().dateStr;
    if (this.sessionDate && this.sessionDate !== todayStr) {
      this.totalValueTraded = 0;
      this.totalVolume = 0;
      this.activeValCount = 0;
      this.lastUpdated = 0;
    }
    this.sessionDate = todayStr;
    if (!force && !isEgxMarketActiveNow() && this.totalValueTraded > 0 && this.activeValCount >= 25) {
      const now = Date.now();
      if (this._lastOffHoursPollAt && (now - this._lastOffHoursPollAt < 180000)) return;
      this._lastOffHoursPollAt = now;
    }
    this.isFetching = true;
    try {
      // 1. إذا كان بث Younit الرسمي نشطاً ولديه سيولة البورصة المصرية الكلية (mk1)، نعتمدها فورياً
      if (YounitEngine && YounitEngine.marketStats && YounitEngine.marketStats.totalTurnover > 0) {
        this.totalValueTraded = YounitEngine.marketStats.totalTurnover;
        this.totalVolume = YounitEngine.marketStats.totalVolume || this.totalVolume;
        this.lastUpdated = Date.now();
        return;
      }
      if (isDryRunMode()) return;

      const sumRows = (rows) => {
        let sumVal = 0;
        let sumVol = 0;
        let nonZeroCount = 0;
        for (const item of (rows || [])) {
          const val = item && item.d ? item.d[1] : 0;
          const vol = item && item.d ? item.d[2] : 0;
          if (typeof val === 'number' && val > 0) {
            sumVal += val;
            nonZeroCount++;
          }
          if (typeof vol === 'number' && vol > 0) sumVol += vol;
        }
        return { sumVal, sumVol, nonZeroCount };
      };

      // 2. المحاولة الأولى عبر HTTP Scanner، ثم الاحتياطي المباشر عبر TradingView WebSocket المجمع
      let stats = { sumVal: 0, sumVol: 0, nonZeroCount: 0 };
      try {
        const res = await fetch('https://scanner.tradingview.com/egypt/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filter: [{ left: 'type', operation: 'equal', right: 'stock' }],
            columns: ['name', 'Value.Traded', 'volume'],
            range: [0, 500]
          }),
          signal: AbortSignal.timeout(5500)
        });
        if (res.ok) {
          const data = await res.json();
          stats = sumRows(data && data.data);
        }
      } catch (e) {}

      if (stats.nonZeroCount < 25) {
        const wsSnap = await fetchEgxMarketSnapshotViaWs(force);
        if (wsSnap && (wsSnap.sumVal > stats.sumVal || wsSnap.nonZeroCount > stats.nonZeroCount)) {
          stats = { sumVal: wsSnap.sumVal, sumVol: wsSnap.sumVol, nonZeroCount: wsSnap.nonZeroCount };
        }
      }

      if (stats.sumVal > 0 && (stats.nonZeroCount >= 25 || this.totalValueTraded === 0)) {
        const shouldReplacePartial = this.activeValCount < 25 && stats.nonZeroCount >= 25;
        if (shouldReplacePartial || stats.sumVal >= this.totalValueTraded || (Date.now() - this.lastUpdated > 3600000)) {
          this.totalValueTraded = stats.sumVal;
        }
        this.totalVolume = stats.sumVol;
        this.activeValCount = stats.nonZeroCount;
        this.lastUpdated = Date.now();
      }
    } catch (e) {
    } finally {
      this.isFetching = false;
    }
  },
  getLiquidity() {
    if (YounitEngine && YounitEngine.marketStats && YounitEngine.marketStats.totalTurnover > 0) {
      return YounitEngine.marketStats.totalTurnover;
    }
    return this.totalValueTraded;
  }
};
MarketLiquidityTracker.init();

// التحقق مما إذا كانت جلسة التداول المستمر الرسمية جارية الآن (الأحد إلى الخميس 10:00 ص حتى 02:15 م بتوقيت القاهرة)
function isEgxTradingSessionNow(nowMs = Date.now()) {
  return isEgxContinuousTradingNow(nowMs);
}

// ذاكرة الكاش الذكية للشموع التاريخية + منع تكرار فتح WebSocket لنفس السهم والفريم بالتوازي
const TV_CANDLES_CACHE = new Map(); // key -> { candles, fetchedAt }
const TV_CANDLES_INFLIGHT = new Map(); // key -> Promise
const SYMBOL_TO_TV_TICKER = new Map(); // canonical clean symbol -> exact TradingView symbol
const TV_WS_SEMAPHORE = {
  max: 6,
  active: 0,
  queue: [],
  acquire(timeoutMs = 5000, priority = false) {
    if (this.active < this.max) {
      this.active += 1;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        const idx = this.queue.indexOf(grant);
        if (idx !== -1) this.queue.splice(idx, 1);
        resolve(false);
      }, timeoutMs);
      const grant = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.active += 1;
        resolve(true);
      };
      if (priority) this.queue.unshift(grant);
      else this.queue.push(grant);
    });
  },
  release() {
    if (this.active > 0) this.active -= 1;
    while (this.active < this.max && this.queue.length > 0) {
      const next = this.queue.shift();
      if (next) {
        next();
        break;
      }
    }
  }
};
const TV_CAIRO_FORMATTER = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
});

function fetchTradingViewCandles(symbol, interval = 'D', count = 300, priority = false) {
  let tvSymbol = String(symbol || 'COMI').toUpperCase().trim();
  if (tvSymbol === 'EGX30' || tvSymbol === 'EGX:EGX30') tvSymbol = 'EGX:EGX30';
  else if (tvSymbol === 'EGX70' || tvSymbol === 'EGX:EGX70' || tvSymbol === 'EGX70EWI' || tvSymbol === 'EGX:EGX70EWI') tvSymbol = 'EGX:EGX70EWI';
  else if (tvSymbol === 'EGX100' || tvSymbol === 'EGX:EGX100' || tvSymbol === 'EGX100EWI' || tvSymbol === 'EGX:EGX100EWI') tvSymbol = 'EGX:EGX100EWI';
  else if (tvSymbol === 'EGX30CAPPED' || tvSymbol === 'EGX:EGX30CAPPED') tvSymbol = 'EGX:EGX30CAPPED';
  else if (tvSymbol === 'TAMAYUZ' || tvSymbol === 'EGX:TAMAYUZ') tvSymbol = 'EGX:TAMAYUZ';
  else if (!tvSymbol.includes(':') || tvSymbol.startsWith('EGX:')) {
    const cleanLookup = tvSymbol.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim();
    const mappedMeta = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.resolveStockMeta === 'function')
      ? YounitEngine.resolveStockMeta(cleanLookup)
      : null;
    const mappedKey = mappedMeta ? mappedMeta.symbol : cleanLookup;
    tvSymbol = SYMBOL_TO_TV_TICKER.get(mappedKey) || (mappedMeta && mappedMeta.tvSymbol) || ('EGX:' + cleanLookup);
  }

  let resolution = 'D';
  if (interval === '1' || interval === '1m') resolution = '1';
  else if (interval === '5' || interval === '5m') resolution = '5';
  else if (interval === '15' || interval === '15m') resolution = '15';
  else if (interval === '60' || interval === '1h') resolution = '60';
  else if (interval === 'D' || interval === '1d') resolution = 'D';
  else if (interval === 'W' || interval === '1wk') resolution = 'W';
  else if (interval === 'M' || interval === '1M' || interval === '1mo') resolution = '1M';

  const bucketCount = count <= 600 ? 600 : 1800;
  const cacheKey = `${tvSymbol}|${resolution}|${bucketCount}`;
  const isDailyOrWeekly = (resolution === 'D' || resolution === 'W' || resolution === '1M' || resolution === 'M');
  const ttlMs = isDailyOrWeekly ? 90000 : (isEgxTradingSessionNow() ? 15000 : 60000);
  const now = Date.now();

  const cached = TV_CANDLES_CACHE.get(cacheKey);
  if (cached && cached.candles.length > 0 && (now - cached.fetchedAt < ttlMs)) {
    SERVER_STABILITY_METRICS.candleCacheHits += 1;
    const sliced = cached.candles.slice(-count);
    if (sliced.length >= 2) {
      sliced[sliced.length - 1] = { ...sliced[sliced.length - 1] };
      sliced[sliced.length - 2] = { ...sliced[sliced.length - 2] };
    } else if (sliced.length === 1) {
      sliced[0] = { ...sliced[0] };
    }
    return Promise.resolve(sliced);
  }

  const sliceWithFreshness = (arr) => {
    const out = arr.slice(-count).map((c, idx, a) => idx >= a.length - 2 ? { ...c } : c);
    if (arr && arr._staleFallbackAt) {
      Object.defineProperty(out, '_staleFallbackAt', { value: arr._staleFallbackAt, enumerable: false });
    }
    return out;
  };

  if (TV_CANDLES_INFLIGHT.has(cacheKey)) {
    SERVER_STABILITY_METRICS.candleCacheHits += 1;
    return TV_CANDLES_INFLIGHT.get(cacheKey).then(sliceWithFreshness);
  }

  SERVER_STABILITY_METRICS.candleCacheMisses += 1;
  const fetchPromise = new Promise(async (resolve) => {
    let ws = null;
    const sessionId = 'cs_' + Math.random().toString(36).substring(2, 12);
    let resolved = false;
    let acquired = false;
    let timer = null;

    const finish = (candlesArr) => {
      if (resolved) return;
      resolved = true;
      if (timer) clearTimeout(timer);
      TV_CANDLES_INFLIGHT.delete(cacheKey);
      if (acquired) {
        acquired = false;
        TV_WS_SEMAPHORE.release();
      }
      if (ws) {
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          ws.close();
        } catch (e) {}
      }
      if (candlesArr && candlesArr.length > 0) {
        while (TV_CANDLES_CACHE.size >= 40) {
          const oldestK = TV_CANDLES_CACHE.keys().next().value;
          if (!oldestK) break;
          TV_CANDLES_CACHE.delete(oldestK);
        }
        TV_CANDLES_CACHE.set(cacheKey, { candles: candlesArr, fetchedAt: Date.now() });
        resolve(candlesArr);
      } else if (cached && cached.candles && cached.candles.length > 0) {
        const staleArr = cached.candles.slice();
        Object.defineProperty(staleArr, '_staleFallbackAt', { value: cached.fetchedAt, enumerable: false });
        resolve(staleArr);
      } else {
        resolve([]);
      }
    };

    acquired = await TV_WS_SEMAPHORE.acquire(priority ? 4500 : 6000, priority);
    if (!acquired) {
      finish([]);
      return;
    }

    timer = setTimeout(() => finish([]), 5500);

    try {
      ws = new WebSocket('wss://data.tradingview.com/socket.io/websocket', {
        headers: {
          'Origin': 'https://www.tradingview.com',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
        }
      });
    } catch (e) {
      finish([]);
      return;
    }

    function formatTvMsg(msg) {
      const str = JSON.stringify(msg);
      return '~m~' + str.length + '~m~' + str;
    }

    ws.onopen = () => {
      try {
        ws.send(formatTvMsg({ m: 'set_auth_token', p: ['unauthorized_user_token'] }));
        ws.send(formatTvMsg({ m: 'chart_create_session', p: [sessionId, ''] }));
        ws.send(formatTvMsg({
          m: 'resolve_symbol',
          p: [sessionId, 'sds_1', `={"adjustment":"splits","symbol":"${tvSymbol}"}`]
        }));
        ws.send(formatTvMsg({
          m: 'create_series',
          p: [sessionId, 's1', 's1', 'sds_1', resolution, bucketCount, '']
        }));
      } catch (e) {
        finish([]);
      }
    };

    ws.onmessage = (event) => {
      const text = event.data;
      if (typeof text !== 'string') return;
      if (text.startsWith('~h~')) {
        try { ws.send(text); } catch (e) {}
        return;
      }

      let pos = 0;
      while (pos < text.length) {
        if (text.startsWith('~h~', pos)) {
          const end = text.indexOf('~', pos + 3);
          pos = (end === -1) ? text.length : end + 1;
          continue;
        }
        const headerMatch = text.slice(pos).match(/^~m~(\d+)~m~/);
        if (!headerMatch) break;
        const headerLen = headerMatch[0].length;
        const bodyLen = parseInt(headerMatch[1], 10);
        const bodyStart = pos + headerLen;
        const bodyEnd = bodyStart + bodyLen;
        const jsonStr = text.slice(bodyStart, bodyEnd);
        pos = bodyEnd;

        try {
          const msg = JSON.parse(jsonStr);
          if (msg.m === 'symbol_error' || msg.m === 'series_error') {
            finish([]);
            return;
          }
          if (msg.m === 'timescale_update') {
            const seriesData = msg.p && msg.p[1];
            if (seriesData && seriesData.s1 && seriesData.s1.s) {
              const rawBars = seriesData.s1.s;
              const candles = rawBars.map(bar => {
                const [ts, op, hi, lo, cl, vol] = bar.v;
                const d = new Date(ts * 1000);
                return {
                  time: ts,
                  dateStr: TV_CAIRO_FORMATTER.format(d).replace('T', ' '),
                  open: op,
                  high: hi,
                  low: lo,
                  close: cl,
                  volume: vol || 0
                };
              });
              finish(candles);
              return;
            }
          }
        } catch (e) {}
      }
    };

    ws.onerror = () => finish([]);
    ws.onclose = () => finish([]);
  });

  TV_CANDLES_INFLIGHT.set(cacheKey, fetchPromise);
  return fetchPromise.then(arr => {
    const out = arr.slice(-count).map((c, idx, a) => idx >= a.length - 2 ? { ...c } : c);
    if (arr && arr._staleFallbackAt) {
      Object.defineProperty(out, '_staleFallbackAt', { value: arr._staleFallbackAt, enumerable: false });
    }
    return out;
  });
}

// دالة توليد ملف CSV بإعدادات اللغة العربية لإكسيل
function generateCandlesCSV(symbol, interval, durationLabel, candles) {
  let csv = '\uFEFF'; // UTF-8 BOM
  csv += `سجل شموع TradingView - سهم: ${symbol} - الفريم: ${interval} - المدة: ${durationLabel}\r\n`;
  csv += 'التاريخ والوقت,الافتتاح (Open),أعلى سعر (High),أدنى سعر (Low),الإغلاق (Close),حجم التداول (Volume)\r\n';
  candles.forEach(c => {
    csv += `${c.dateStr},${c.open},${c.high},${c.low},${c.close},${c.volume}\r\n`;
  });
  return csv;
}

// ==========================================
// 3.5. خدمة الربط المباشر مع خادم حالا للبورصة (Halan Borsa AI MCP)
// ==========================================
function getHalanTokenFilePath() {
  return process.env.EGX_DATA_DIR
    ? path.join(getDataDir(), 'halan_token.json')
    : path.join(__dirname, 'halan_token.json');
}

const HalanBrokerage = {
  // كاش داخلي للرموز والبيانات الأساسية لتسريع الاستجابة
  symbolToIsin: {
    'COMI': 'EGS60121C018',
    'FWRY': 'EGS745L1C014',
    'TMGH': 'EGS691S1C011',
    'HRHO': 'EGS69101C018',
    'SWDY': 'EGS3G0Z1C014',
    'ETEL': 'EGS48031C016',
    'ABUK': 'EGS38191C010',
    'MFPC': 'EGS39081C013',
    'EKHO': 'EGS69082C013',
    'EKHOA': 'EGS69081C014',
    'EAST': 'EGS37091C013',
    'ORAS': 'EGS65901C018',
    'PHDC': 'EGS65591C017',
    'HELI': 'EGS65011C015',
    'MNHD': 'EGS65571C019',
    'CICH': 'EGS693V1C014',
    'BTFH': 'EGS691A1C011',
    'AMOC': 'EGS60041C018',
    'SKPC': 'EGS380I1C010',
    'ISPH': 'EGS38201C019',
    'EFID': 'EGS305I1C011',
    'JUFO': 'EGS30901C010',
    'CLHO': 'EGS729I1C010',
    'ADIB': 'EGS60311C017',
    'QNBE': 'EGS60111C019',
    'CIEB': 'EGS60061C016',
    'HDBK': 'EGS60161C012',
    'EGAL': 'EGS3D041C016',
    'ESRS': 'EGS39011C010',
    'TAQA': 'EGS48061C013',
    'EFIH': 'EGS742G1C018',
    'ORWE': 'EGS33041C012',
    'GBCO': 'EGS673T1C012',
    'AUTO': 'EGS673T1C012',
    'OCDI': 'EGS65091C017',
    'ORHD': 'EGS65851C015',
    'BINV': 'EGS691S1C017',
    'VALU': 'EGS69551C019',
    'BONY': 'EGS695B1C011',
    'PRDC': 'EGS659A1C016',
    'MCQE': 'EGS3C371C017',
    'ARCC': 'EGS3C401C014',
    'SVCE': 'EGS3C251C012',
    'RMDA': 'EGS72AX1C015',
    'ALCN': 'EGS42081C014',
    'ETRS': 'EGS42021C010',
    'MTIE': 'EGS74081C010',
    'RAYA': 'EGS74031C015',
    'CIRA': 'EGS738L1C010'
  },
  tradesCache: {}, // { [isin]: { trades: [], lastRecSerial: 0, lastFetched: 0 } }
  depthCache: {}, // { [isin]: { data, cachedAt } } كاش عمق السوق لمنع وميض 50/50
  watchlistQuotesCache: {}, // { [isin]: { data, cachedAt } } كاش الأسعار اللحظية للواتش ليست
  lastKnownPrice: {}, // { [isin]: number } تثبيت آخر سعر رسمي منفذ لمنع قفزات السعر اللحظي
  fundamentalsCache: {}, // { [isin]: { data, cachedAt } }
  stockTradeValues: {}, // { [isin]: number } إجمالي قيمة التداول التراكمية الحية للأسهم
  categoriesCache: { catA: new Set(), catB: new Set(), cachedAt: 0 },
  insiderNewsCache: { items: [], cachedAt: 0 },
  marketStatusCache: { data: null, cachedAt: 0 },
  rawQuoteCache: {}, // { [isin]: { quote, fetchedAt, inFlight } }
  bboCache: {}, // { [isin]: { bbo, fetchedAt, inFlight } }

  async getSharedQuote(isin, maxAgeMs = 1500, timeoutMs = 3500) {
    if (!isin) return null;
    const now = Date.now();
    const entry = this.rawQuoteCache[isin];
    if (entry && entry.quote && (now - entry.fetchedAt < maxAgeMs)) {
      SERVER_STABILITY_METRICS.sharedQuoteHits += 1;
      return entry.quote;
    }
    if (entry && entry.inFlight) {
      SERVER_STABILITY_METRICS.sharedQuoteHits += 1;
      return entry.inFlight;
    }
    const p = this.callTool('get_stock_quote', { isin }, timeoutMs)
      .then(res => {
        const q = (res && (res.quote || (res.lastTradePrice != null ? res : null))) || null;
        if (q) {
          this.rawQuoteCache[isin] = { quote: q, fetchedAt: Date.now(), inFlight: null };
          const lastP = Number(q.lastTradePrice || q.closePrice || 0);
          if (lastP > 0) this.lastKnownPrice[isin] = lastP;
          if (q.cumTradeValue > 0) this.stockTradeValues[isin] = Number(q.cumTradeValue);
        } else if (this.rawQuoteCache[isin]) {
          this.rawQuoteCache[isin].inFlight = null;
        }
        return q || (entry ? entry.quote : null);
      })
      .catch(() => {
        if (this.rawQuoteCache[isin]) this.rawQuoteCache[isin].inFlight = null;
        return entry ? entry.quote : null;
      });
    this.rawQuoteCache[isin] = { quote: entry ? entry.quote : null, fetchedAt: entry ? entry.fetchedAt : 0, inFlight: p };
    return p;
  },

  async getSharedBBO(isin, maxAgeMs = 1500, timeoutMs = 3000) {
    if (!isin) return null;
    const now = Date.now();
    const entry = this.bboCache[isin];
    if (entry && entry.bbo && (now - entry.fetchedAt < maxAgeMs)) {
      SERVER_STABILITY_METRICS.sharedQuoteHits += 1;
      return entry.bbo;
    }
    if (entry && entry.inFlight) {
      SERVER_STABILITY_METRICS.sharedQuoteHits += 1;
      return entry.inFlight;
    }
    const p = this.callTool('get_best_bid_ask', { isin }, timeoutMs)
      .then(bbo => {
        if (bbo) {
          this.bboCache[isin] = { bbo, fetchedAt: Date.now(), inFlight: null };
        } else if (this.bboCache[isin]) {
          this.bboCache[isin].inFlight = null;
        }
        return bbo || (entry ? entry.bbo : null);
      })
      .catch(() => {
        if (this.bboCache[isin]) this.bboCache[isin].inFlight = null;
        return entry ? entry.bbo : null;
      });
    this.bboCache[isin] = { bbo: entry ? entry.bbo : null, fetchedAt: entry ? entry.fetchedAt : 0, inFlight: p };
    return p;
  },

  runtimeTokenOverride: null,
  _diskTokenCache: { token: null, path: null, readAt: 0 },
  getToken() {
    if (this.runtimeTokenOverride) return this.runtimeTokenOverride;
    // 1. الأولوية لمتغيرات البيئة السرية (Environment Variables) لحماية التوكن أمنياً
    if (process.env.HALAN_ACCESS_TOKEN) {
      return process.env.HALAN_ACCESS_TOKEN.trim();
    }
    // 2. القراءة من الملف المحلي مع كاش 30 ثانية لتفادي readFileSync المتكرر في مسار الطلبات
    const tokenFile = getHalanTokenFilePath();
    const now = Date.now();
    if (this._diskTokenCache && this._diskTokenCache.path === tokenFile && (now - this._diskTokenCache.readAt < 30000)) {
      return this._diskTokenCache.token;
    }
    if (fs.existsSync(tokenFile)) {
      try {
        const data = JSON.parse(fs.readFileSync(tokenFile, 'utf8'));
        const tok = data.access_token || data.token || null;
        this._diskTokenCache = { token: tok, path: tokenFile, readAt: now };
        return tok;
      } catch (e) {}
    }
    this._diskTokenCache = { token: null, path: tokenFile, readAt: now };
    return null;
  },

  async callTool(name, args = {}, timeoutMs = 6000) {
    if (String(process.env.EGX_DRY_RUN || '') === '1') {
      return null;
    }
    const token = this.getToken();
    if (!token) throw new Error('خادم حالا غير متصل (يرجى تسجيل الدخول أولاً)');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch('https://api-redirect.halan.io/ai/brokerage-mcp', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Accept': 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: { name, arguments: args }
        })
      });

      if (res.status === 401 || res.status === 403) {
        if (isEgxMarketActiveNow() && TelegramBot.isConfigured()) {
          TelegramBot.sendTokenHealthAlert(`انتهت صلاحية توكن حالا أثناء الجلسة (HTTP ${res.status})`).catch(() => {});
        }
        throw new Error(`انتهت صلاحية توكن حالا (${res.status} Unauthorized)`);
      }

      const rawText = await res.text();
      let dataLine = null;
      if (rawText.startsWith('data: ')) {
        const nl = rawText.indexOf('\n');
        dataLine = nl === -1 ? rawText : rawText.slice(0, nl);
      } else {
        const idx = rawText.indexOf('\ndata: ');
        if (idx !== -1) {
          const start = idx + 1;
          const nl = rawText.indexOf('\n', start);
          dataLine = nl === -1 ? rawText.slice(start) : rawText.slice(start, nl);
        }
      }
      if (dataLine) {
        const parsedRpc = JSON.parse(dataLine.slice(6));
        if (parsedRpc.error) throw new Error(parsedRpc.error.message || 'خطأ من خادم حالا');
        if (parsedRpc.result && parsedRpc.result.content && parsedRpc.result.content[0]) {
          try {
            return JSON.parse(parsedRpc.result.content[0].text);
          } catch (e) {
            return parsedRpc.result.content[0].text;
          }
        }
        return parsedRpc.result;
      }
      return JSON.parse(rawText);
    } finally {
      clearTimeout(timer);
    }
  },

  cleanSymbol(sym) {
    return cleanEgxSymbol(sym);
  },

  async resolveIsin(sym) {
    const clean = this.cleanSymbol(sym);
    if (isIndexSymbol(clean) || isGlobalOrForexSymbol(clean)) return null;
    if (this.symbolToIsin[clean]) return this.symbolToIsin[clean];
    const rawUpper = String(sym || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    if (this.symbolToIsin[rawUpper]) return this.symbolToIsin[rawUpper];
    if (/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/i.test(clean)) return clean.toUpperCase();

    // استعلام فوري من بيانات يونيت في الذاكرة لتفادي أي تأخير أو استدعاء خارجي
    if (typeof YounitEngine !== 'undefined') {
      const yMeta = (typeof YounitEngine.resolveStockMeta === 'function')
        ? (YounitEngine.resolveStockMeta(clean) || YounitEngine.resolveStockMeta(rawUpper))
        : (YounitEngine.symbolToMeta && (YounitEngine.symbolToMeta.get(clean) || YounitEngine.symbolToMeta.get(rawUpper)));
      if (yMeta && yMeta.isin) {
        this.symbolToIsin[clean] = yMeta.isin;
        if (yMeta.symbol) this.symbolToIsin[yMeta.symbol] = yMeta.isin;
        return yMeta.isin;
      }
    }

    // استعلام ديناميكي وحفظ في الكاش
    try {
      const searchRes = await this.callTool('search_symbols', { query: clean });
      if (searchRes && searchRes.items && searchRes.items.length) {
        const found = searchRes.items[0];
        if (found.isin) {
          this.symbolToIsin[clean] = found.isin;
          this.fundamentalsCache[found.isin] = {
            data: found,
            cachedAt: Date.now()
          };
          return found.isin;
        }
      }
    } catch (e) {
      console.warn('Halan resolveIsin error:', e.message);
    }
    return this.symbolToIsin[clean] || null; // لا نرجع التجاري الدولي كافتراضي لأي رمز مجهول
  },

  async getMarketStatus() {
    const now = Date.now();
    if (this.marketStatusCache.data && (now - this.marketStatusCache.cachedAt < 30000)) {
      return this.marketStatusCache.data;
    }
    try {
      const status = await this.callTool('is_market_open', {});
      this.marketStatusCache = { data: status, cachedAt: now };
      return status;
    } catch (e) {
      return { isOpen: false, error: e.message };
    }
  },

  async getCategories() {
    const now = Date.now();
    if (this.categoriesCache.cachedAt && (now - this.categoriesCache.cachedAt < 3600000)) {
      return this.categoriesCache;
    }
    try {
      const fetchAllCat = async (cat) => {
        const syms = [];
        for (let p = 1; p <= 5; p++) {
          const res = await this.callTool('get_category_symbols', { category: cat, pageSize: 100, pageNumber: p }).catch(() => ({ symbols: [] }));
          const items = res.symbols || [];
          syms.push(...items);
          if (items.length < 100) break;
        }
        return syms;
      };
      const [allA, allB] = await Promise.all([
        fetchAllCat('A'),
        fetchAllCat('B')
      ]);
      const setA = new Set(allA.length ? allA : (this.categoriesCache.catA ? Array.from(this.categoriesCache.catA) : []));
      const setB = new Set(allB.length ? allB : (this.categoriesCache.catB ? Array.from(this.categoriesCache.catB) : []));
      this.categoriesCache = { catA: setA, catB: setB, cachedAt: now };
      return this.categoriesCache;
    } catch (e) {
      return this.categoriesCache;
    }
  },

  pruneMemoryCaches() {
    const tKeys = Object.keys(this.tradesCache);
    if (tKeys.length > 12) {
      tKeys.sort((a, b) => (this.tradesCache[a]?.lastFetched || 0) - (this.tradesCache[b]?.lastFetched || 0));
      for (const k of tKeys.slice(0, tKeys.length - 12)) {
        delete this.tradesCache[k];
      }
    }
    const dKeys = Object.keys(this.depthCache);
    if (dKeys.length > 25) {
      dKeys.sort((a, b) => (this.depthCache[a]?.cachedAt || 0) - (this.depthCache[b]?.cachedAt || 0));
      for (const k of dKeys.slice(0, dKeys.length - 25)) {
        delete this.depthCache[k];
      }
    }
    const trimObjByAge = (obj, maxEntries, tsField = 'fetchedAt') => {
      if (!obj || typeof obj !== 'object') return;
      const keys = Object.keys(obj);
      if (keys.length <= maxEntries) return;
      keys.sort((a, b) => (Number(obj[a]?.[tsField]) || 0) - (Number(obj[b]?.[tsField]) || 0));
      for (const k of keys.slice(0, keys.length - maxEntries)) {
        delete obj[k];
      }
    };
    trimObjByAge(this.fundamentalsCache, 200, 'cachedAt');
    trimObjByAge(this.watchlistQuotesCache, 150, 'cachedAt');
    trimObjByAge(this.rawQuoteCache, 150, 'fetchedAt');
    trimObjByAge(this.bboCache, 150, 'fetchedAt');
    const trimSimpleMap = (obj, maxEntries) => {
      if (!obj || typeof obj !== 'object') return;
      const keys = Object.keys(obj);
      if (keys.length <= maxEntries) return;
      for (const k of keys.slice(0, keys.length - maxEntries)) {
        delete obj[k];
      }
    };
    trimSimpleMap(this.lastKnownPrice, 600);
    trimSimpleMap(this.stockTradeValues, 600);
    if (this._diskSlicesCache) trimSimpleMap(this._diskSlicesCache, 15);
  },

  // خوارزمية حساب سعر التوازن التقديري لمزاد البورصة (IEP Calculation Engine)
  calculateIEP(bids = [], asks = [], refPrice = 0) {
    if (!bids.length || !asks.length) {
      return {
        iepPrice: refPrice || (bids[0] ? bids[0].price : (asks[0] ? asks[0].price : 0)),
        iepVolume: 0,
        imbalance: 0,
        imbalanceSide: 'neutral',
        status: 'no_crossing',
        crossing: false
      };
    }

    const priceSet = new Set();
    bids.forEach(b => priceSet.add(Number(b.price)));
    asks.forEach(a => priceSet.add(Number(a.price)));
    const prices = Array.from(priceSet).sort((a, b) => a - b);

    let maxVolume = 0;
    let candidates = [];

    for (const p of prices) {
      let cumBid = 0;
      for (const b of bids) {
        if (Number(b.price) >= p) cumBid += Number(b.qty);
      }
      let cumAsk = 0;
      for (const a of asks) {
        if (Number(a.price) <= p) cumAsk += Number(a.qty);
      }
      const execVol = Math.min(cumBid, cumAsk);
      const imbalance = cumBid - cumAsk;

      if (execVol > maxVolume) {
        maxVolume = execVol;
        candidates = [{ price: p, volume: execVol, imbalance, cumBid, cumAsk }];
      } else if (execVol === maxVolume && execVol > 0) {
        candidates.push({ price: p, volume: execVol, imbalance, cumBid, cumAsk });
      }
    }

    if (maxVolume > 0 && candidates.length > 0) {
      // أقل فائض غير منفذ
      candidates.sort((a, b) => Math.abs(a.imbalance) - Math.abs(b.imbalance));
      const minImb = Math.abs(candidates[0].imbalance);
      const topCandidates = candidates.filter(c => Math.abs(c.imbalance) === minImb);

      // الأقرب لسعر الإغلاق السابق مع فض تعادل حتمي حسب اتجاه فائض المزاد
      let best = topCandidates[0];
      if (topCandidates.length > 1) {
        topCandidates.sort((a, b) => {
          if (refPrice > 0) {
            const distDiff = Math.abs(a.price - refPrice) - Math.abs(b.price - refPrice);
            if (Math.abs(distDiff) > 1e-9) return distDiff;
          }
          if (a.imbalance > 0 || b.imbalance > 0) return b.price - a.price;
          if (a.imbalance < 0 && b.imbalance < 0) return a.price - b.price;
          return b.price - a.price;
        });
        best = topCandidates[0];
      }

      return {
        iepPrice: best.price,
        iepVolume: best.volume,
        imbalance: best.imbalance,
        imbalanceSide: best.imbalance > 0 ? 'bid' : (best.imbalance < 0 ? 'ask' : 'neutral'),
        status: 'crossing',
        crossing: true
      };
    }

    // خارج المزاد أو لم تتقاطع الأوامر بعد
    let bestBid = 0;
    for (const b of bids) {
      const p = Number(b.price);
      if (Number.isFinite(p) && p > bestBid) bestBid = p;
    }
    let bestAsk = Infinity;
    for (const a of asks) {
      const p = Number(a.price);
      if (Number.isFinite(p) && p > 0 && p < bestAsk) bestAsk = p;
    }
    if (!Number.isFinite(bestAsk)) bestAsk = 0;
    const midPrice = (bestBid && bestAsk) ? Number(((bestBid + bestAsk) / 2).toFixed(2)) : (bestBid || bestAsk || refPrice);
    const totalBidVol = bids.reduce((s, b) => s + Number(b.qty), 0);
    const totalAskVol = asks.reduce((s, a) => s + Number(a.qty), 0);

    return {
      iepPrice: midPrice,
      iepVolume: 0,
      imbalance: totalBidVol - totalAskVol,
      imbalanceSide: (totalBidVol >= totalAskVol) ? 'bid' : 'ask',
      status: 'uncrossed',
      crossing: false
    };
  },

  aggregateOrders(orders = [], isBid = true) {
    const map = new Map();
    for (const o of orders) {
      const p = Number(o.price);
      if (!map.has(p)) {
        map.set(p, { price: p, qty: 0, count: 0 });
      }
      const item = map.get(p);
      item.qty += Number(o.qty);
      item.count += 1;
    }
    const result = Array.from(map.values());
    result.sort((a, b) => isBid ? (b.price - a.price) : (a.price - b.price));
    return result;
  },

  async getTrades(isin, symbol) {
    if (!isin) return [];
    const opts = (arguments.length > 2 && arguments[2] && typeof arguments[2] === 'object') ? arguments[2] : {};
    const orderFlowOnly = Boolean(opts.orderFlowOnly);
    const todayStr = getCairoNow().dateStr;
    if (!this.tradesCache[isin] || this.tradesCache[isin].sessionDate !== todayStr) {
      this.tradesCache[isin] = {
        sessionDate: todayStr,
        trades: [],
        rawOrdersMap: new Map(),
        liveSlicesMap: new Map(),
        lastRecSerial: 0,
        lastFetched: 0,
        isFetching: false
      };
    }
    const cache = this.tradesCache[isin];
    const now = Date.now();

    // إذا كانت بيانات الصفقات موجودة ومسحوبة خلال آخر 3 ثوانٍ، نرجعها فوراً
    if (!orderFlowOnly && cache.trades && cache.trades.length && (now - cache.lastFetched < 3000)) {
      return cache.trades;
    }
    if (orderFlowOnly && (now - cache.lastFetched < 25000)) {
      return cache.trades || [];
    }
    if (cache.isFetching && cache.inFlightPromise) {
      return cache.inFlightPromise;
    }

    cache.isFetching = true;
    cache.inFlightPromise = (async () => {
    try {
      const liveYQ = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.getLiveQuote === 'function') ? YounitEngine.getLiveQuote(symbol || isin) : null;
      const [history, quoteRes] = await Promise.all([
        this.callTool("get_order_book_history", {
          isin,
          lastRecSerial: cache.lastRecSerial || 0
        }, 20000).catch((err) => {
          console.warn(`[Halan] order book fetch failed for ${isin}:`, err.message);
          return null;
        }),
        (orderFlowOnly || liveYQ)
          ? Promise.resolve(liveYQ)
          : (typeof this.getSharedQuote === 'function'
              ? this.getSharedQuote(isin, 2000, 4500).catch(() => null)
              : this.callTool("get_stock_quote", { isin }, 6000).catch(() => null))
      ]);

      const quote = (quoteRes && (quoteRes.quote || (quoteRes.lastTradePrice ? quoteRes : null))) || {};
      const newOrders = (history && (history.orders || history.items)) || [];
      if (!newOrders.length && cache.trades && cache.trades.length > 0) {
        return cache.trades;
      }

      // 1. دمج الدفعة التزايدية في RAM بأحدث حالة لكل رقم أمر مع قفل شرائح التنفيذ الجزئي الحية (V39 Live Stateful Delta Slices + Disk Persistence)
      const calcExecVol = (ord) => {
        const act = String(ord.orderAction || "").toLowerCase();
        const orig = Number(ord.originalVolume || 0);
        const remUntraded = Number(ord.volumeTraded || 0);
        return act === "matched" ? orig : Math.max(0, orig - remUntraded);
      };

      const slicesPersistFile = path.join(getDataDir(), `halan_live_slices_${todayStr}.json`);
      if (!cache.slicesLoadedFromDisk && fs.existsSync(slicesPersistFile)) {
        try {
          const allDiskSlices = JSON.parse(fs.readFileSync(slicesPersistFile, "utf8"));
          if (allDiskSlices && allDiskSlices[isin]) {
            for (const [k, v] of Object.entries(allDiskSlices[isin])) {
              if (Array.isArray(v) && v.length > 0) cache.liveSlicesMap.set(k, v);
            }
          }
        } catch (e) {}
        cache.slicesLoadedFromDisk = true;
      }

      const isIncrementalPoll = (cache.lastRecSerial || 0) > 0 && cache.rawOrdersMap.size > 0;
      let slicesUpdated = false;

      for (const o of newOrders) {
        const ordKey = String(o.orderNumber || o.recSerial || "");
        const existing = cache.rawOrdersMap.get(ordKey);
        if (!existing || Number(o.recSerial || 0) >= Number(existing.recSerial || 0)) {
          const prevExec = existing ? calcExecVol(existing) : 0;
          const currExec = calcExecVol(o);
          const deltaExec = currExec - prevExec;
          if (deltaExec > 0 && (existing || isIncrementalPoll)) {
            const slicePrice = (existing && Number(o.orderPrice || 0) === Number(existing.orderPrice || 0))
              ? Number(existing.orderPrice || 0)
              : Number(o.orderPrice || (existing && existing.orderPrice) || 0);
            if (!cache.liveSlicesMap.has(ordKey)) cache.liveSlicesMap.set(ordKey, []);
            cache.liveSlicesMap.get(ordKey).push({
              qty: deltaExec,
              price: slicePrice,
              execTime: Number(o.execTime || o.regTime || 0),
              rawReg: Number(o.regTime || o.execTime || 0),
              recSerial: Number(o.recSerial || 0),
              isImmediate: !existing && Math.abs(Number(o.execTime || 0) - Number(o.regTime || 0)) <= 1000
            });
            slicesUpdated = true;
          }
          cache.rawOrdersMap.set(ordKey, o);
        }
      }

      if (slicesUpdated) {
        try {
          if (this._diskSlicesDate !== todayStr) {
            this._diskSlicesDate = todayStr;
            this._diskSlicesCache = null;
            fs.promises.readdir(getDataDir()).then(files => {
              for (const f of files) {
                if (f.startsWith('halan_live_slices_') && f.endsWith('.json') && f !== `halan_live_slices_${todayStr}.json`) {
                  fs.promises.unlink(path.join(getDataDir(), f)).catch(() => {});
                }
              }
            }).catch(() => {});
          }
          if (!this._diskSlicesCache) {
            this._diskSlicesCache = fs.existsSync(slicesPersistFile) ? (JSON.parse(fs.readFileSync(slicesPersistFile, "utf8")) || {}) : {};
          }
          this._diskSlicesCache[isin] = Object.fromEntries(cache.liveSlicesMap.entries());
          fs.promises.writeFile(slicesPersistFile, JSON.stringify(this._diskSlicesCache)).catch(() => {});
        } catch (e) {}
      }

      const orders = Array.from(cache.rawOrdersMap.values());

      // تمرير مستقل لحساب نسبة التنفيذ الفعلية ومؤشر السحب/التلاعب
      const flowStats = OrderFlowAnalyzer.analyze(orders);
      SessionRamStore.recordOrderFlow(symbol || isin, flowStats);

      // عند عمل بث Younit اللحظي، نكتفي بتحديث رادار السحب والتنفيذ في O(N) بدون إجهاد المعالج بإعادة بناء صفقات V39
      if (orderFlowOnly) {
        if (history && history.nextRecSerial) {
          cache.lastRecSerial = history.nextRecSerial;
        } else if (newOrders.length > 0) {
          const maxSer = newOrders.reduce((m, o) => Math.max(m, Number(o.recSerial || 0)), cache.lastRecSerial || 0);
          if (maxSer > 0) cache.lastRecSerial = maxSer;
        }
        if (cache.rawOrdersMap.size > 6000) {
          const overflow = cache.rawOrdersMap.size - 6000;
          let dropped = 0;
          for (const k of cache.rawOrdersMap.keys()) {
            cache.rawOrdersMap.delete(k);
            if (++dropped >= overflow) break;
          }
        }
        cache.lastFetched = Date.now();
        return cache.trades || [];
      }

      const refPrice = Number(quote.refPrice || (quote.source === 'YOUNIT_LIVE' ? quote.closePrice : 0) || 0);
      const closePrice = Number(quote.closePrice || quote.lastTradePrice || refPrice || 0);
      let openPrice = Number(quote.openPrice || 0);
      const lastPrice = Number(quote.lastTradePrice || closePrice || refPrice || 0);
      const lowPrice = Number(quote.lowPrice || 0);
      const highPrice = Number(quote.highPrice || 999999);

      // 2. بناء سجل الأوامر المنفذة كلياً أو جزئياً (V39 Dual-Layer Exact Reconstruction Engine: Future Price Bound + Causal Order Law + Tier Sufficiency + Live Slice Lock)
      orders.sort((a, b) => Number(a.recSerial || 0) - Number(b.recSerial || 0));
      const reconOrders = orders.length > 8000 ? orders.slice(-8000) : orders;
      const orderDateStr = reconOrders.length > 0 && reconOrders[0].orderDate
        ? new Date(Number(reconOrders[0].orderDate)).toISOString().slice(0, 10)
        : null;

      const prelimBasePrice = openPrice > 0 ? openPrice : (refPrice > 0 ? refPrice : lastPrice);
      const pool = [];

      for (const o of reconOrders) {
        const act = String(o.orderAction || "").toLowerCase();
        if (act === "inactivestop") continue;

        const orig = Number(o.originalVolume || 0);
        const remUntraded = Number(o.volumeTraded || 0);
        const execVol = act === "matched" ? orig : Math.max(0, orig - remUntraded);
        if (execVol <= 0) continue;

        const rawExec = Number(o.execTime || o.regTime || 0);
        const rawReg = Number(o.regTime || o.execTime || 0);
        const execIso = new Date(rawExec).toISOString();
        const regIso = new Date(rawReg).toISOString();
        const timeStr = execIso.substring(11, 19);
        const regTimeStr = regIso.substring(11, 19);

        if (timeStr < "10:00:00") continue;
        if (act !== "matched" && orderDateStr && regIso.slice(0, 10) < orderDateStr) {
          if (act === "privateorder") continue;
        }

        const type = String(o.orderType || "").toLowerCase();
        let orderPrice = Number(o.orderPrice || 0);
        let isExtremeLimit = false;
        if (prelimBasePrice > 0 && orderPrice > 0) {
          if ((type === "sell" && orderPrice <= prelimBasePrice * 0.88) || (type === "buy" && orderPrice >= prelimBasePrice * 1.12)) {
            orderPrice = 0;
            isExtremeLimit = true;
          }
        }

        const ordKey = String(o.orderNumber || o.recSerial || "");
        const slices = cache.liveSlicesMap && cache.liveSlicesMap.get(ordKey);
        if (slices && slices.length > 0) {
          let slicedVol = 0;
          for (let idx = 0; idx < slices.length; idx++) {
            const sl = slices[idx];
            const sq = Number(sl.qty || 0);
            if (sq <= 0) continue;
            slicedVol += sq;
            const slExec = Number(sl.execTime || rawExec);
            const slReg = Number(sl.rawReg || rawReg);
            const slTimeStr = new Date(slExec).toISOString().substring(11, 19);
            const slRegStr = new Date(slReg).toISOString().substring(11, 19);
            if (slTimeStr < "10:00:00") continue;
            let slPrice = Number(sl.price !== undefined ? sl.price : orderPrice);
            let slExtreme = false;
            if (prelimBasePrice > 0 && slPrice > 0) {
              if ((type === "sell" && slPrice <= prelimBasePrice * 0.88) || (type === "buy" && slPrice >= prelimBasePrice * 1.12)) {
                slPrice = 0;
                slExtreme = true;
              }
            }
            pool.push({
              orderNumber: ordKey,
              numId: Number(o.orderNumber || 0),
              recSerial: Number(sl.recSerial || o.recSerial || 0),
              act: "matched",
              type,
              orderPrice: slPrice,
              isExtremeLimit: slExtreme,
              origVol: sq,
              execVol: sq,
              remQty: sq,
              rawReg: slReg,
              rawExec: slExec,
              timeStr: slTimeStr,
              regTimeStr: slRegStr,
              isImmediate: Boolean(sl.isImmediate !== undefined ? sl.isImmediate : (Math.abs(slExec - slReg) <= 1000)),
              crossedAfterReg: slExtreme,
              blockedUntilTs: 0,
              isLiveSlice: true,
              market: o.marketCode || "NOPL"
            });
          }
          const remUnsliced = execVol - slicedVol;
          if (remUnsliced > 0) {
            pool.push({
              orderNumber: ordKey,
              numId: Number(o.orderNumber || 0),
              recSerial: Number(o.recSerial || 0),
              act,
              type,
              orderPrice,
              isExtremeLimit,
              origVol: orig,
              execVol: remUnsliced,
              remQty: remUnsliced,
              rawReg,
              rawExec,
              timeStr,
              regTimeStr,
              isImmediate: Math.abs(rawExec - rawReg) <= 1000,
              crossedAfterReg: isExtremeLimit,
              blockedUntilTs: 0,
              market: o.marketCode || "NOPL"
            });
          }
          continue;
        }

        pool.push({
          orderNumber: ordKey,
          numId: Number(o.orderNumber || 0),
          recSerial: Number(o.recSerial || 0),
          act,
          type,
          orderPrice,
          isExtremeLimit,
          origVol: orig,
          execVol,
          remQty: execVol,
          rawReg,
          rawExec,
          timeStr,
          regTimeStr,
          isImmediate: Math.abs(rawExec - rawReg) <= 1000,
          crossedAfterReg: isExtremeLimit,
          blockedUntilTs: 0,
          market: o.marketCode || "NOPL"
        });
      }

      pool.sort((a, b) => a.recSerial - b.recSerial);

      // نظرية حد السعر المستقبلي (Future Price Bound Theorem - O(N log N) Sorted Binary-Search Precomputation)
      const matchedDesc = pool
        .filter(m => m.act === "matched" && m.orderPrice > 0)
        .sort((a, b) => b.rawExec - a.rawExec);
      for (const o of pool) {
        o.blockedUntilTs = 0;
        o.anyFutureDropTs = 0;
        o.anyFutureRiseTs = 0;
        if (o.isLiveSlice || o.orderPrice <= 0 || matchedDesc.length === 0) continue;
        let lo = 0, hi = matchedDesc.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (matchedDesc[mid].rawExec > o.rawExec) lo = mid + 1;
          else hi = mid;
        }
        const needBlocked = o.act === "matched";
        let foundAny = false;
        let foundBlocked = !needBlocked;
        for (let k = lo; k < matchedDesc.length; k++) {
          const m = matchedDesc[k];
          if (o.type === "buy" && m.orderPrice < o.orderPrice - 0.0001) {
            if (!foundAny) { o.anyFutureDropTs = m.rawExec; foundAny = true; }
            if (!foundBlocked && !m.isImmediate && m.type === "buy" && m.rawExec < o.rawExec) {
              o.blockedUntilTs = m.rawExec;
              foundBlocked = true;
            }
            if (foundAny && foundBlocked) break;
          } else if (o.type === "sell" && m.orderPrice > o.orderPrice + 0.0001) {
            if (!foundAny) { o.anyFutureRiseTs = m.rawExec; foundAny = true; }
            if (!foundBlocked && !m.isImmediate && m.type === "sell" && m.rawExec < o.rawExec) {
              o.blockedUntilTs = m.rawExec;
              foundBlocked = true;
            }
            if (foundAny && foundBlocked) break;
          }
        }
      }

      // قفل الأزواج المباشرة (1-to-1 Exact Pair Lock) لمنع سرقتها كأوامر كامنة في ثوانٍ سابقة
      const byTime = new Map();
      for (const o of pool) {
        if (o.act === "matched" && o.timeStr > "10:00:05") {
          let g = byTime.get(o.timeStr);
          if (!g) { g = { buys: [], sells: [] }; byTime.set(o.timeStr, g); }
          if (o.type === "buy") g.buys.push(o);
          else if (o.type === "sell") g.sells.push(o);
        }
      }
      for (const g of byTime.values()) {
        if (g.buys.length === 1 && g.sells.length === 1) {
          const b = g.buys[0], s = g.sells[0];
          if (b.execVol === s.execVol && (b.orderPrice === 0 || s.orderPrice === 0 || Math.abs(b.orderPrice - s.orderPrice) < 0.001)) {
            b.exactLocked = true;
            s.exactLocked = true;
          }
        }
      }

      const auctionMatched = pool.filter(e => e.act === "matched" && e.timeStr === "10:00:00");
      if (auctionMatched.length > 0 && openPrice <= 0) {
        let minBuyP = Infinity, maxSellP = -Infinity, hasABuy = false, hasASell = false;
        for (const e of auctionMatched) {
          if (e.orderPrice > 0) {
            if (e.type === "buy") { hasABuy = true; if (e.orderPrice < minBuyP) minBuyP = e.orderPrice; }
            else if (e.type === "sell") { hasASell = true; if (e.orderPrice > maxSellP) maxSellP = e.orderPrice; }
          }
        }
        if (hasABuy && hasASell) {
          openPrice = Number(((minBuyP + maxSellP) / 2).toFixed(3));
        }
      }

      let prevailingPrice = openPrice > 0 ? openPrice : (refPrice > 0 ? refPrice : (lastPrice || 10.0));
      const fills = [];
      const crossCandidates = pool.filter(o => !o.isExtremeLimit && !o.isLiveSlice).sort((a, b) => a.rawReg - b.rawReg);
      const buyPool = pool.filter(o => o.type === "buy").sort((a, b) => a.rawReg - b.rawReg);
      const sellPool = pool.filter(o => o.type === "sell").sort((a, b) => a.rawReg - b.rawReg);

      const findLowerRegIdx = (arr, minTs) => {
        let lo = 0, hi = arr.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (arr[mid].rawReg < minTs) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      };

      let crossPtr = 0;
      const liveCross = [];
      let buyPtr = 0;
      const liveBuys = [];
      let sellPtr = 0;
      const liveSells = [];
      let lastCrossTs = -1;
      let lastCrossPrice = NaN;

      const updateCrossedFlags = (execTs, price) => {
        if (execTs === lastCrossTs && Math.abs(price - lastCrossPrice) < 0.00001) return;
        lastCrossTs = execTs;
        lastCrossPrice = price;
        for (const o of liveCross) {
          if (o.remQty <= 0 || o.uncrossedReady || o.remQty !== o.execVol) continue;
          if (o.rawExec > execTs) {
            if (o.type === "buy") {
              if (o.orderPrice > price + 0.0001) {
                o.crossedAfterReg = true;
              } else if (o.crossedAfterReg && price > o.orderPrice + 0.0001) {
                const hasFutureDrop = o.anyFutureDropTs > execTs;
                if (!hasFutureDrop) o.crossedAfterReg = false;
              }
            } else if (o.type === "sell" && o.orderPrice > 0) {
              if (o.orderPrice < price - 0.0001) {
                o.crossedAfterReg = true;
              } else if (o.crossedAfterReg && price < o.orderPrice - 0.0001) {
                const hasFutureRise = o.anyFutureRiseTs > execTs;
                if (!hasFutureRise) o.crossedAfterReg = false;
              }
            }
          }
        }
      };

      const timeGroupMap = new Map();
      for (const ev of pool) {
        if (ev.act === "matched" && ev.timeStr >= "10:00:00" && ev.timeStr <= "14:30:00") {
          let tg = timeGroupMap.get(ev.timeStr);
          if (!tg) { tg = { execTs: ev.rawExec, buys: [], sells: [] }; timeGroupMap.set(ev.timeStr, tg); }
          if (ev.type === "buy") tg.buys.push(ev);
          else if (ev.type === "sell") tg.sells.push(ev);
        }
      }
      const sortedTimes = Array.from(timeGroupMap.keys()).sort();
      const minFutureExecTs = new Array(sortedTimes.length);
      for (let i = sortedTimes.length - 1; i >= 0; i--) {
        const tsVal = timeGroupMap.get(sortedTimes[i]).execTs;
        minFutureExecTs[i] = i === sortedTimes.length - 1 ? tsVal : Math.min(tsVal, minFutureExecTs[i + 1]);
      }

      for (let tIdx = 0; tIdx < sortedTimes.length; tIdx++) {
        const timeStr = sortedTimes[tIdx];
        const tg = timeGroupMap.get(timeStr);
        const execTs = tg.execTs;
        const minRemTs = minFutureExecTs[tIdx];

        while (crossPtr < crossCandidates.length && crossCandidates[crossPtr].rawReg <= execTs) {
          const c = crossCandidates[crossPtr++];
          if (c.remQty > 0 && c.remQty === c.execVol && !c.uncrossedReady && c.rawExec > minRemTs) liveCross.push(c);
        }
        while (buyPtr < buyPool.length && buyPool[buyPtr].rawReg <= execTs) {
          const b = buyPool[buyPtr++];
          if (b.remQty > 0 && (b.act !== "matched" || b.rawExec > minRemTs)) liveBuys.push(b);
        }
        while (sellPtr < sellPool.length && sellPool[sellPtr].rawReg <= execTs) {
          const s = sellPool[sellPtr++];
          if (s.remQty > 0 && (s.act !== "matched" || s.rawExec > minRemTs)) liveSells.push(s);
        }
        if ((tIdx & 7) === 0) {
          let wc = 0;
          for (let i = 0; i < liveCross.length; i++) {
            const c = liveCross[i];
            if (c.remQty > 0 && c.remQty === c.execVol && !c.uncrossedReady && c.rawExec > minRemTs) liveCross[wc++] = c;
          }
          liveCross.length = wc;
          let wb = 0;
          for (let i = 0; i < liveBuys.length; i++) {
            const b = liveBuys[i];
            if (b.remQty > 0 && (b.act !== "matched" || b.rawExec > minRemTs)) liveBuys[wb++] = b;
          }
          liveBuys.length = wb;
          let ws = 0;
          for (let i = 0; i < liveSells.length; i++) {
            const s = liveSells[i];
            if (s.remQty > 0 && (s.act !== "matched" || s.rawExec > minRemTs)) liveSells[ws++] = s;
          }
          liveSells.length = ws;
        }

        const matchedBuys = tg.buys.filter(e => e.remQty > 0);
        const matchedSells = tg.sells.filter(e => e.remQty > 0);

        if (!matchedBuys.length && !matchedSells.length) continue;

        // 2.1 مزاد الافتتاح (10:00:00 - 10:00:05)
        if (timeStr <= "10:00:05" && !matchedBuys.some(b => b.isLiveSlice) && !matchedSells.some(s => s.isLiveSlice)) {
          const aucPrice = openPrice > 0 ? openPrice : prevailingPrice;
          matchedBuys.sort((a, b) => (b.orderPrice || aucPrice) - (a.orderPrice || aucPrice) || a.numId - b.numId);
          matchedSells.sort((a, b) => (a.orderPrice || aucPrice) - (b.orderPrice || aucPrice) || a.numId - b.numId);
          let bIdx = 0, sIdx = 0;
          while (bIdx < matchedBuys.length && sIdx < matchedSells.length) {
            const b = matchedBuys[bIdx];
            const s = matchedSells[sIdx];
            if (b.remQty <= 0) { bIdx++; continue; }
            if (s.remQty <= 0) { sIdx++; continue; }
            const q = Math.min(b.remQty, s.remQty);
            fills.push({
              orderNumber: b.orderNumber,
              buyOrderId: b.orderNumber,
              sellOrderId: s.orderNumber,
              time: execTs,
              timeStr,
              price: Number(aucPrice.toFixed(3)),
              qty: q,
              market: b.market || s.market
            });
            prevailingPrice = aucPrice;
            updateCrossedFlags(execTs, aucPrice);
            b.remQty -= q;
            s.remQty -= q;
          }
          for (const remOrd of [...matchedBuys, ...matchedSells]) {
            if (remOrd.remQty <= 0) continue;
            const counterSide = remOrd.type === "buy" ? liveSells : liveBuys;
            const partials = counterSide
              .filter(p => p.remQty > 0 && Math.abs(p.orderPrice - aucPrice) < 0.001 && (p.act !== "matched" || p.remQty > remOrd.remQty))
              .sort((a, b) => a.rawExec - b.rawExec || a.numId - b.numId);
            for (const p of partials) {
              if (remOrd.remQty <= 0) break;
              const q = Math.min(remOrd.remQty, p.remQty);
              fills.push({
                orderNumber: remOrd.orderNumber,
                buyOrderId: remOrd.type === "buy" ? remOrd.orderNumber : p.orderNumber,
                sellOrderId: remOrd.type === "sell" ? remOrd.orderNumber : p.orderNumber,
                time: execTs,
                timeStr,
                price: Number(aucPrice.toFixed(3)),
                qty: q,
                market: remOrd.market
              });
              prevailingPrice = aucPrice;
              updateCrossedFlags(execTs, aucPrice);
              remOrd.remQty -= q;
              p.remQty -= q;
              const sameSide = remOrd.type === "buy" ? liveBuys : liveSells;
              for (const o of sameSide) {
                if (o.remQty === o.execVol && o.rawExec > execTs && Math.abs(o.orderPrice - aucPrice) < 0.0001) {
                  o.crossedAfterReg = true;
                }
              }
            }
          }
          continue;
        }

        // 2.2 التداول المستمر (Continuous Trading - Bipartite Survival & Monotonic Sweep)
        for (const o of liveCross) {
          if (o.remQty <= 0 || !o.crossedAfterReg) continue;
          if (o.rawReg < execTs && o.rawExec > execTs && o.remQty === o.execVol) {
            if (o.type === "buy" && o.orderPrice <= prevailingPrice + 0.011) {
              const hasFutureDrop = o.anyFutureDropTs > execTs;
              if (!hasFutureDrop) { o.crossedAfterReg = false; o.uncrossedReady = true; }
            } else if (o.type === "sell" && o.orderPrice > 0 && o.orderPrice >= prevailingPrice - 0.011) {
              const hasFutureRise = o.anyFutureRiseTs > execTs;
              if (!hasFutureRise) { o.crossedAfterReg = false; o.uncrossedReady = true; }
            }
          }
        }

        const startPrevailingPrice = prevailingPrice;
        const secFills = [];

        let maxMatchedSellP = 0;
        for (const s of matchedSells) { const sp = s.orderPrice || prevailingPrice; if (sp > maxMatchedSellP) maxMatchedSellP = sp; }
        let minMatchedBuyP = Infinity;
        for (const b of matchedBuys) { const bp = b.orderPrice || prevailingPrice; if (bp < minMatchedBuyP) minMatchedBuyP = bp; }

        const newTakerBuys = [];
        if (matchedSells.length > 0 && matchedBuys.length === 0) {
          for (let idx = findLowerRegIdx(buyPool, execTs - 1000); idx < buyPool.length; idx++) {
            const e = buyPool[idx];
            if (e.rawReg > execTs + 1000) break;
            if (e.remQty > 0 && e.rawExec > execTs && e.orderPrice > 0 && Math.abs(e.orderPrice - maxMatchedSellP) < 0.001) {
              newTakerBuys.push(e);
            }
          }
        }
        const newTakerSells = [];
        if (matchedBuys.length > 0 && matchedSells.length === 0) {
          for (let idx = findLowerRegIdx(sellPool, execTs - 1000); idx < sellPool.length; idx++) {
            const e = sellPool[idx];
            if (e.rawReg > execTs + 1000) break;
            if (e.remQty > 0 && e.rawExec > execTs && e.orderPrice > 0 && Math.abs(e.orderPrice - minMatchedBuyP) < 0.001) {
              newTakerSells.push(e);
            }
          }
        }

        const activeBuysHere = [...matchedBuys, ...newTakerBuys];
        const activeSellsHere = [...matchedSells, ...newTakerSells];

        // المرحلة 2a: مطابقة الأوامر المكتملة والداخلة في نفس الثانية
        if (activeBuysHere.length > 0 && activeSellsHere.length > 0) {
          const allLiveHere = activeBuysHere.every(b => b.isLiveSlice) && activeSellsHere.every(s => s.isLiveSlice);
          if (allLiveHere) {
            activeBuysHere.sort((a, b) => a.recSerial - b.recSerial || a.numId - b.numId);
            activeSellsHere.sort((a, b) => a.recSerial - b.recSerial || a.numId - b.numId);
            for (const b of activeBuysHere) {
              if (b.remQty <= 0) continue;
              const s = activeSellsHere.find(x => x.remQty === b.remQty && Math.abs((x.orderPrice || prevailingPrice) - (b.orderPrice || prevailingPrice)) < 0.001);
              if (s) {
                const p = s.orderPrice || b.orderPrice || prevailingPrice;
                secFills.push({
                  orderNumber: b.orderNumber,
                  buyOrderId: b.orderNumber,
                  sellOrderId: s.orderNumber,
                  time: execTs,
                  timeStr,
                  price: Number(p.toFixed(3)),
                  qty: b.remQty,
                  market: b.market || s.market
                });
                prevailingPrice = p;
                b.remQty = 0;
                s.remQty = 0;
              }
            }
          } else {
            const hasImmBuy = activeBuysHere.some(b => Math.abs(b.rawReg - execTs) <= 1000);
            const hasImmSell = activeSellsHere.some(s => Math.abs(s.rawReg - execTs) <= 1000);
            let maxBuyId = -Infinity;
            for (const b of activeBuysHere) { if (b.numId > maxBuyId) maxBuyId = b.numId; }
            let maxSellId = -Infinity;
            for (const s of activeSellsHere) { if (s.numId > maxSellId) maxSellId = s.numId; }
            const takerIsBuy = (hasImmBuy && !hasImmSell) ? true : ((!hasImmBuy && hasImmSell) ? false : (maxBuyId > maxSellId));

            if (takerIsBuy) {
              activeSellsHere.sort((a, b) => {
                const pa = a.orderPrice || prevailingPrice;
                const pb = b.orderPrice || prevailingPrice;
                if (Math.abs(pa - pb) > 0.0001) return pa - pb;
                const aPart = a.remQty < a.execVol ? 0 : 1;
                const bPart = b.remQty < b.execVol ? 0 : 1;
                if (aPart !== bPart) return aPart - bPart;
                const aMod = a.blockedUntilTs > a.rawReg ? 1 : 0;
                const bMod = b.blockedUntilTs > b.rawReg ? 1 : 0;
                if (aMod !== bMod) return aMod - bMod;
                return a.numId - b.numId;
              });
              activeBuysHere.sort((a, b) => (a.rawExec - b.rawExec) || (a.numId - b.numId));
            } else {
              activeBuysHere.sort((a, b) => {
                const pa = a.orderPrice || prevailingPrice;
                const pb = b.orderPrice || prevailingPrice;
                if (Math.abs(pa - pb) > 0.0001) return pb - pa;
                const aPart = a.remQty < a.execVol ? 0 : 1;
                const bPart = b.remQty < b.execVol ? 0 : 1;
                if (aPart !== bPart) return aPart - bPart;
                const aMod = a.blockedUntilTs > a.rawReg ? 1 : 0;
                const bMod = b.blockedUntilTs > b.rawReg ? 1 : 0;
                if (aMod !== bMod) return aMod - bMod;
                return a.numId - b.numId;
              });
              activeSellsHere.sort((a, b) => (a.rawExec - b.rawExec) || (a.numId - b.numId));
            }
          }

          for (const b of activeBuysHere) {
            if (b.remQty <= 0) continue;
            for (const s of activeSellsHere) {
              if (b.remQty <= 0) break;
              if (s.remQty <= 0) continue;
              if (b.orderPrice > 0 && s.orderPrice > 0 && b.orderPrice < s.orderPrice - 0.001) continue;

              const q = Math.min(b.remQty, s.remQty);
              let p = prevailingPrice;
              if (s.rawReg < execTs - 1000 && s.orderPrice > 0) p = s.orderPrice;
              else if (b.rawReg < execTs - 1000 && b.orderPrice > 0) p = b.orderPrice;
              else if (s.numId < b.numId && s.orderPrice > 0) p = s.orderPrice;
              else if (b.numId < s.numId && b.orderPrice > 0) p = b.orderPrice;
              else p = s.orderPrice || b.orderPrice || prevailingPrice;

              secFills.push({
                orderNumber: b.orderNumber,
                buyOrderId: b.orderNumber,
                sellOrderId: s.orderNumber,
                time: execTs,
                timeStr,
                price: Number(p.toFixed(3)),
                qty: q,
                market: b.market || s.market
              });
              prevailingPrice = p;
              updateCrossedFlags(execTs, p);
              b.remQty -= q;
              s.remQty -= q;
            }
          }
        }

        // المرحلة 2b: مطابقة أوامر البيع المكتملة في هذه الثانية مع أوامر الشراء الكامنة في الدفتر (4-Tier Standing & Survival Filter)
        let minBuyP = Infinity;
        for (const b of matchedBuys) { if (b.orderPrice > 0 && b.orderPrice < minBuyP) minBuyP = b.orderPrice; }
        if (minBuyP === Infinity) minBuyP = 0;
        for (const s of matchedSells) {
          if (s.remQty <= 0) continue;
          let stepDownCeiling = minBuyP;
          if (minBuyP > 0 && s.orderPrice > 0 && s.orderPrice < minBuyP - 0.0001) {
            stepDownCeiling = minBuyP;
            for (const o of liveBuys) {
              if (o.remQty === o.execVol && o.rawExec > execTs && o.orderPrice > minBuyP + 0.0001) {
                o.crossedAfterReg = true;
              }
            }
          }

          const t1 = [], t2 = [], t3 = [], t4 = [];
          const lateExtreme = timeStr >= "14:15:00";
          for (const b of liveBuys) {
            if (b.remQty <= 0) continue;
            if (s.isImmediate && b.act !== "matched" && b.numId > s.numId) continue;
            if (b.act === "matched" && b.rawExec <= execTs) continue;
            const notMatchedOrGtS = (b.act !== "matched" || b.remQty > s.remQty);
            const standingCompat = b.orderPrice > 0 &&
              (b.remQty < b.execVol || (!b.crossedAfterReg && execTs > b.blockedUntilTs)) &&
              (s.orderPrice === 0 || b.orderPrice >= s.orderPrice - 0.001) &&
              (stepDownCeiling === 0 || b.orderPrice <= stepDownCeiling + 0.0005);
            if ((b.act !== "matched" && b.remQty === s.remQty && (b.orderPrice > 0 || s.orderPrice === 0)) || (standingCompat && notMatchedOrGtS)) {
              t1.push(b);
            } else if (t1.length === 0) {
              if (standingCompat) {
                t2.push(b);
              } else if (t2.length === 0 && (b.orderPrice > 0 || (lateExtreme && b.isExtremeLimit))) {
                if (notMatchedOrGtS) t3.push(b);
                else if (t3.length === 0) t4.push(b);
              }
            }
          }
          const restingBuys = t1.length > 0 ? t1 : (t2.length > 0 ? t2 : (t3.length > 0 ? t3 : t4));
          restingBuys.sort((a, b) => {
            const aExQty = (a.act !== "matched" && a.remQty === s.remQty) ? 0 : 1;
            const bExQty = (b.act !== "matched" && b.remQty === s.remQty) ? 0 : 1;
            if (aExQty !== bExQty) return aExQty - bExQty;
            if (timeStr < "14:15:00" && a.isExtremeLimit !== b.isExtremeLimit) return (a.isExtremeLimit ? 1 : 0) - (b.isExtremeLimit ? 1 : 0);
            const aSurv = (a.act !== "matched" || a.remQty > s.remQty) ? 0 : 1;
            const bSurv = (b.act !== "matched" || b.remQty > s.remQty) ? 0 : 1;
            if (aSurv !== bSurv) return aSurv - bSurv;

            const aCompat = (s.orderPrice === 0 || a.orderPrice === 0 || a.orderPrice >= s.orderPrice - 0.001) ? 0 : 1;
            const bCompat = (s.orderPrice === 0 || b.orderPrice === 0 || b.orderPrice >= s.orderPrice - 0.001) ? 0 : 1;
            if (aCompat !== bCompat) return aCompat - bCompat;

            const aStanding = ((a.remQty < a.execVol || (!a.crossedAfterReg && execTs > a.blockedUntilTs)) && a.orderPrice > 0 && a.orderPrice <= startPrevailingPrice + (a.uncrossedReady ? 0.011 : 0.001)) ? 0 : 1;
            const bStanding = ((b.remQty < b.execVol || (!b.crossedAfterReg && execTs > b.blockedUntilTs)) && b.orderPrice > 0 && b.orderPrice <= startPrevailingPrice + (b.uncrossedReady ? 0.011 : 0.001)) ? 0 : 1;

            if ((!s.isImmediate && matchedBuys.length === 0) && s.orderPrice > 0) {
              const aBetterPart = (a.remQty < a.execVol && a.orderPrice > s.orderPrice + 0.0001) ? 0 : 1;
              const bBetterPart = (b.remQty < b.execVol && b.orderPrice > s.orderPrice + 0.0001) ? 0 : 1;
              if (aBetterPart !== bBetterPart) return aBetterPart - bBetterPart;
              const aEx = Math.abs(a.orderPrice - s.orderPrice) < 0.001 ? 0 : 1;
              const bEx = Math.abs(b.orderPrice - s.orderPrice) < 0.001 ? 0 : 1;
              if (aEx !== bEx) return aEx - bEx;
            }

            if (aStanding !== bStanding) return aStanding - bStanding;
            if (aStanding === 0 && bStanding === 0) {
              if (Math.abs(a.orderPrice - b.orderPrice) > 0.0001) return b.orderPrice - a.orderPrice;
              const aPart = a.remQty < a.execVol ? 0 : 1;
              const bPart = b.remQty < b.execVol ? 0 : 1;
              if (aPart !== bPart) return aPart - bPart;
              if (a.rawExec !== b.rawExec) return a.rawExec - b.rawExec;
              const aMod = a.blockedUntilTs > a.rawReg ? 1 : 0;
              const bMod = b.blockedUntilTs > b.rawReg ? 1 : 0;
              if (aMod !== bMod) return aMod - bMod;
              return a.numId - b.numId;
            }

            if (a.exactLocked !== b.exactLocked) return (a.exactLocked ? 1 : 0) - (b.exactLocked ? 1 : 0);
            const aExpMod = (a.act === "expired" && stepDownCeiling > 0 && a.orderPrice < stepDownCeiling - 0.001 && s.orderPrice === 0) ? 0 : 1;
            const bExpMod = (b.act === "expired" && stepDownCeiling > 0 && b.orderPrice < stepDownCeiling - 0.001 && s.orderPrice === 0) ? 0 : 1;
            if (aExpMod !== bExpMod) return aExpMod - bExpMod;
            const aPart = a.remQty < a.execVol ? 0 : 1;
            const bPart = b.remQty < b.execVol ? 0 : 1;
            if (aPart !== bPart) return aPart - bPart;
            if (a.rawExec !== b.rawExec) return a.rawExec - b.rawExec;
            return (b.orderPrice || prevailingPrice) - (a.orderPrice || prevailingPrice) || a.numId - b.numId;
          });
          for (const rb of restingBuys) {
            if (s.remQty <= 0) break;
            const q = Math.min(s.remQty, rb.remQty);
            let p = prevailingPrice;
            if ((!s.isImmediate && matchedBuys.length === 0) && s.orderPrice > 0 && !(rb.remQty < rb.execVol && rb.orderPrice > s.orderPrice + 0.0001)) {
              p = s.orderPrice;
            } else if (rb.crossedAfterReg && rb.orderPrice > prevailingPrice + 0.001) {
              p = s.orderPrice || stepDownCeiling || prevailingPrice;
            } else if (rb.act === "expired" && stepDownCeiling > 0 && rb.orderPrice < stepDownCeiling - 0.001 && s.orderPrice === 0) {
              p = stepDownCeiling;
            } else if (s.orderPrice > 0 && rb.orderPrice > 0 && rb.orderPrice < s.orderPrice - 0.001) {
              p = stepDownCeiling || s.orderPrice || prevailingPrice;
            } else {
              p = rb.orderPrice || s.orderPrice || prevailingPrice;
            }
            secFills.push({
              orderNumber: s.orderNumber,
              buyOrderId: rb.orderNumber,
              sellOrderId: s.orderNumber,
              time: execTs,
              timeStr,
              price: Number(p.toFixed(3)),
              qty: q,
              market: s.market
            });
            prevailingPrice = p;
            updateCrossedFlags(execTs, p);
            s.remQty -= q;
            rb.remQty -= q;
          }
        }

        // المرحلة 2c: مطابقة أوامر الشراء المكتملة في هذه الثانية مع أوامر البيع الكامنة في الدفتر (4-Tier Standing & Survival Filter)
        let maxSellP = 0;
        for (const s of matchedSells) { if (s.orderPrice > maxSellP) maxSellP = s.orderPrice; }
        for (const b of matchedBuys) {
          if (b.remQty <= 0) continue;
          let stepUpFloor = (b.orderPrice > 0 && maxSellP > b.orderPrice + 0.0001) ? b.orderPrice : maxSellP;
          const t1 = [], t2 = [], t3 = [], t4 = [];
          let t1Sum = 0, t2Sum = 0, hasModSurvivor = false;
          const lateExtreme = timeStr >= "14:15:00";
          for (const s of liveSells) {
            if (s.remQty <= 0) continue;
            if (s.act === "matched" && s.rawExec <= execTs) continue;
            if (!hasModSurvivor && s.act === "matched" && s.orderPrice > 0 && b.orderPrice > 0 && s.orderPrice < b.orderPrice - 0.001 && s.remQty > b.remQty) {
              hasModSurvivor = true;
            }
            if (b.isImmediate && s.act !== "matched" && s.numId > b.numId) continue;
            const notMatchedOrGtB = (s.act !== "matched" || s.remQty > b.remQty);
            const standingCompat = s.orderPrice > 0 &&
              (s.remQty < s.execVol || (!s.crossedAfterReg && execTs > s.blockedUntilTs)) &&
              (b.orderPrice === 0 || s.orderPrice <= b.orderPrice + 0.001) &&
              (stepUpFloor === 0 || s.orderPrice >= stepUpFloor - 0.001);
            if (standingCompat && notMatchedOrGtB) {
              t1.push(s);
              t1Sum += s.remQty;
            } else if (t1.length === 0) {
              if (standingCompat) {
                t2.push(s);
                t2Sum += s.remQty;
              } else if (t2.length === 0) {
                if (notMatchedOrGtB && (s.orderPrice > 0 || (s.isExtremeLimit && (lateExtreme || (s.act !== "matched" && s.remQty === b.remQty))))) {
                  t3.push(s);
                } else if (t3.length === 0 && (s.orderPrice > 0 || (lateExtreme && s.isExtremeLimit))) {
                  t4.push(s);
                }
              }
            }
          }
          let restingSells = t1.length > 0 ? t1 : t2;
          const restingSum = t1.length > 0 ? t1Sum : t2Sum;
          if (restingSells.length > 0 && restingSum < b.remQty && hasModSurvivor) restingSells = [];
          if (restingSells.length === 0) restingSells = t3.length > 0 ? t3 : t4;
          restingSells.sort((a, s2) => {
            const aExQty = (a.act !== "matched" && a.remQty === b.remQty) ? 0 : 1;
            const bExQty = (s2.act !== "matched" && s2.remQty === b.remQty) ? 0 : 1;
            if (aExQty !== bExQty) return aExQty - bExQty;
            if (timeStr < "14:15:00" && a.isExtremeLimit !== s2.isExtremeLimit) return (a.isExtremeLimit ? 1 : 0) - (s2.isExtremeLimit ? 1 : 0);
            const aSurv = (a.act !== "matched" || a.remQty > b.remQty) ? 0 : 1;
            const bSurv = (s2.act !== "matched" || s2.remQty > b.remQty) ? 0 : 1;
            if (aSurv !== bSurv) return aSurv - bSurv;

            const aCompat = (b.orderPrice === 0 || a.orderPrice === 0 || a.orderPrice <= b.orderPrice + 0.001) ? 0 : 1;
            const bCompat = (b.orderPrice === 0 || s2.orderPrice === 0 || s2.orderPrice <= b.orderPrice + 0.001) ? 0 : 1;
            if (aCompat !== bCompat) return aCompat - bCompat;

            const aStanding = ((a.remQty < a.execVol || (!a.crossedAfterReg && execTs > a.blockedUntilTs)) && a.orderPrice > 0 && a.orderPrice >= startPrevailingPrice - (a.uncrossedReady ? 0.011 : 0.001)) ? 0 : 1;
            const bStanding = ((s2.remQty < s2.execVol || (!s2.crossedAfterReg && execTs > s2.blockedUntilTs)) && s2.orderPrice > 0 && s2.orderPrice >= startPrevailingPrice - (s2.uncrossedReady ? 0.011 : 0.001)) ? 0 : 1;

            if ((!b.isImmediate && matchedSells.length === 0) && b.orderPrice > 0) {
              const aBetterPart = (a.remQty < a.execVol && a.orderPrice > 0 && a.orderPrice < b.orderPrice - 0.0001) ? 0 : 1;
              const bBetterPart = (s2.remQty < s2.execVol && s2.orderPrice > 0 && s2.orderPrice < b.orderPrice - 0.0001) ? 0 : 1;
              if (aBetterPart !== bBetterPart) return aBetterPart - bBetterPart;
              const aEx = Math.abs(a.orderPrice - b.orderPrice) < 0.001 ? 0 : 1;
              const bEx = Math.abs(s2.orderPrice - b.orderPrice) < 0.001 ? 0 : 1;
              if (aEx !== bEx) return aEx - bEx;
            }

            if (aStanding !== bStanding) return aStanding - bStanding;
            if (aStanding === 0 && bStanding === 0) {
              if (Math.abs(a.orderPrice - s2.orderPrice) > 0.0001) return a.orderPrice - s2.orderPrice;
              const aPart = a.remQty < a.execVol ? 0 : 1;
              const bPart = s2.remQty < s2.execVol ? 0 : 1;
              if (aPart !== bPart) return aPart - bPart;
              if (a.rawExec !== s2.rawExec) return a.rawExec - s2.rawExec;
              const aMod = a.blockedUntilTs > a.rawReg ? 1 : 0;
              const bMod = s2.blockedUntilTs > s2.rawReg ? 1 : 0;
              if (aMod !== bMod) return aMod - bMod;
              return a.numId - s2.numId;
            }

            if (a.exactLocked !== s2.exactLocked) return (a.exactLocked ? 1 : 0) - (s2.exactLocked ? 1 : 0);
            if (stepUpFloor > 0 && a.orderPrice < stepUpFloor - 0.001 && s2.orderPrice < stepUpFloor - 0.001) {
              const aUntouched = a.remQty === a.execVol ? 0 : 1;
              const bUntouched = s2.remQty === s2.execVol ? 0 : 1;
              if (aUntouched !== bUntouched) return aUntouched - bUntouched;
              if (a.rawExec !== s2.rawExec) return a.rawExec - s2.rawExec;
            }
            const aPart = a.remQty < a.execVol ? 0 : 1;
            const bPart = s2.remQty < s2.execVol ? 0 : 1;
            if (aPart !== bPart) return aPart - bPart;
            if (a.rawExec !== s2.rawExec) return a.rawExec - s2.rawExec;
            return (a.orderPrice || prevailingPrice) - (s2.orderPrice || prevailingPrice) || a.numId - s2.numId;
          });
          for (const rs of restingSells) {
            if (b.remQty <= 0) break;
            const q = Math.min(b.remQty, rs.remQty);
            let p = prevailingPrice;
            if ((!b.isImmediate && matchedSells.length === 0) && b.orderPrice > 0 && !(rs.remQty < rs.execVol && rs.orderPrice > 0 && rs.orderPrice < b.orderPrice - 0.0001)) {
              p = b.orderPrice;
            } else if (rs.crossedAfterReg && (rs.orderPrice === 0 || rs.orderPrice < prevailingPrice - 0.001)) {
              p = maxSellP || b.orderPrice || prevailingPrice;
            } else if (b.orderPrice > 0 && rs.orderPrice > b.orderPrice + 0.001) {
              p = maxSellP || b.orderPrice || prevailingPrice;
            } else {
              p = rs.orderPrice || b.orderPrice || prevailingPrice;
            }
            secFills.push({
              orderNumber: b.orderNumber,
              buyOrderId: b.orderNumber,
              sellOrderId: rs.orderNumber,
              time: execTs,
              timeStr,
              price: Number(p.toFixed(3)),
              qty: q,
              market: b.market
            });
            prevailingPrice = p;
            updateCrossedFlags(execTs, p);
            b.remQty -= q;
            rs.remQty -= q;
          }
        }

        // ترتيب الصفقات داخل نفس الثانية وفق اتجاه المسح السعري الفعلي (Directional Monotonic Sweep Ordering)
        if (secFills.length > 1) {
          const hasLive = matchedBuys.some(b => b.isLiveSlice) || matchedSells.some(s => s.isLiveSlice);
          const isSweepUp = !hasLive && secFills[0].price <= secFills[secFills.length - 1].price + 0.0001;
          const isSweepDown = !hasLive && secFills[0].price >= secFills[secFills.length - 1].price - 0.0001;
          const allUp = isSweepUp && secFills.every(f => f.price >= startPrevailingPrice - 0.0001);
          const allDown = isSweepDown && secFills.every(f => f.price <= startPrevailingPrice + 0.0001);
          if (allUp && !allDown) {
            secFills.sort((a, b) => a.price - b.price);
            prevailingPrice = secFills[secFills.length - 1].price;
          } else if (allDown && !allUp) {
            secFills.sort((a, b) => b.price - a.price);
            prevailingPrice = secFills[secFills.length - 1].price;
          }
        }
        for (const f of secFills) fills.push(f);
      }

      // 3. تطبيق قاعدة التيك الرسمية للبورصة المصرية (EGX Tick Rule - مطابقة 100% مع Younit) لتحديد اتجاه الصفقة (BUY / SELL)
      const baseRefPrice = refPrice > 0 ? refPrice : (fills[0]?.price || openPrice || 10.0);
      let lastDir = openPrice >= baseRefPrice ? "BUY" : "SELL";
      let lastP = openPrice > 0 ? openPrice : baseRefPrice;

      for (const tr of fills) {
        if (lowPrice > 0 && tr.price < lowPrice) tr.price = lowPrice;
        if (highPrice > 0 && highPrice < 999999 && tr.price > highPrice) tr.price = highPrice;
        if (tr.price > lastP + 0.0001) lastDir = "BUY";
        else if (tr.price < lastP - 0.0001) lastDir = "SELL";
        tr.type = lastDir;
        const diff = Number((tr.price - lastP).toFixed(3));
        tr.tick = diff > 0 ? 1 : (diff < 0 ? -1 : 0);
        tr.change = Number((tr.price - baseRefPrice).toFixed(3));
        tr.changePct = baseRefPrice > 0 ? Number((((tr.price - baseRefPrice) / baseRefPrice) * 100).toFixed(2)) : 0;
        tr.value = Math.round(tr.price * tr.qty);
        tr.count = 1; // تذكرة تنفيذ فردية حقيقية مطابقة للبروكر 100%
        lastP = tr.price;
      }

      // ترتيب تنازلي (الأحدث في الأعلى لشريط الصفقات الحية)
      fills.reverse();
      if (fills.length > 0 || !cache.trades.length) {
        cache.trades = fills.slice(0, 6000);
      }
      if (cache.rawOrdersMap.size > 6000) {
        const overflow = cache.rawOrdersMap.size - 6000;
        let dropped = 0;
        for (const k of cache.rawOrdersMap.keys()) {
          cache.rawOrdersMap.delete(k);
          if (++dropped >= overflow) break;
        }
      }
      cache.lastFetched = Date.now();

      if (history && history.nextRecSerial) {
        cache.lastRecSerial = history.nextRecSerial;
      } else if (newOrders.length > 0) {
        const maxSerial = newOrders.reduce((m, o) => Math.max(m, Number(o.recSerial || 0)), cache.lastRecSerial || 0);
        if (maxSerial > 0) cache.lastRecSerial = maxSerial;
      }
    } catch (err) {
      console.warn("Halan getTrades error:", err.message);
    } finally {
      cache.lastFetched = Date.now();
      cache.isFetching = false;
      cache.inFlightPromise = null;
      this.tradesCache[isin] = cache;
      this.pruneMemoryCaches();
    }
    return cache.trades || [];
    })();
    return cache.inFlightPromise;
  }
};

// ==========================================
// محرك التتبع الخلفي التلقائي لأسهم المفضلة (Watchlist Background Auto-Tracker V39)
// يضمن قفل شرائح التنفيذ اللحظية (Live Slices 100%) لجميع أسهم المفضلة منذ الساعة 10:00 صباحاً
// ==========================================
const WatchlistAutoTracker = {
  activeSymbols: new Set(),
  symbolToIsinMap: new Map(),
  isRunningCycle: false,
  timer: null,
  lastCycleAt: 0,
  totalCycles: 0,
  hasUserCustomized: false,
  version: Date.now(),
  get watchlistFile() {
    return path.join(getDataDir(), 'watchlist.json');
  },

  extractCleanSymbols(rawList) {
    if (!Array.isArray(rawList)) return [];
    const out = [];
    for (const item of rawList) {
      const raw = typeof item === 'string' ? item : (item && (item.symbol || item.ticker || item.code || item.name) ? String(item.symbol || item.ticker || item.code || item.name) : '');
      if (!raw) continue;
      const clean = cleanEgxSymbol(raw);
      if (!clean) continue;
      if (typeof isIndexSymbol === 'function' && isIndexSymbol(clean)) continue;
      if (typeof isGlobalOrForexSymbol === 'function' && isGlobalOrForexSymbol(clean)) continue;
      if (!out.includes(clean)) out.push(clean);
    }
    return out;
  },

  isTrackingWindowNow(nowMs = Date.now()) {
    return isEgxMarketActiveNow(nowMs); // 09:00 ص (المزاد الافتتاحي) حتى 02:30 م (نهاية مزاد الإغلاق)
  },

  loadFromDisk() {
    if (!fs.existsSync(this.watchlistFile)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.watchlistFile, 'utf8'));
      const syms = this.extractCleanSymbols(parsed);
      this.activeSymbols = new Set(syms);
      return syms;
    } catch (e) {
      return [];
    }
  },

  syncFromList(rawList, persistToGitHub = true) {
    this.hasUserCustomized = true;
    const newSyms = this.extractCleanSymbols(rawList);
    const prevSet = new Set(this.activeSymbols);
    const nextSet = new Set(newSyms);

    const added = newSyms.filter(s => !prevSet.has(s));
    const removed = Array.from(prevSet).filter(s => !nextSet.has(s));

    this.activeSymbols = nextSet;
    this.version = Date.now();
    for (const remSym of removed) {
      this.symbolToIsinMap.delete(remSym);
    }

    if (added.length > 0 || removed.length > 0) {
      console.log(`[AutoTracker] تم تحديث المفضلة الحية: (${this.activeSymbols.size} أسهم) | أضيف: [${added.join(', ') || 'لا يوجد'}] | أزيل: [${removed.join(', ') || 'لا يوجد'}]`);
    }

    // سحب فوري لأي سهم جديد تمت إضافته للمفضلة أثناء الجلسة
    if (added.length > 0 && HalanBrokerage.getToken() && this.isTrackingWindowNow()) {
      for (const sym of added) {
        this.trackSingleSymbol(sym).catch(() => {});
      }
    }

    if (persistToGitHub && GitHubSync.isConfigured() && Array.isArray(rawList)) {
      GitHubSync.writeJson('data/watchlist.json', rawList, 'Sync user watchlist for Background Auto-Tracker').catch(() => {});
    }

    return {
      activeSymbols: Array.from(this.activeSymbols),
      added,
      removed
    };
  },

  seedFromBrowserIfEmpty(rawSymbols) {
    if (this.activeSymbols.size > 0 || this.hasUserCustomized) return;
    const cleanList = this.extractCleanSymbols(rawSymbols);
    if (!cleanList.length) return;
    try {
      if (!fs.existsSync(this.watchlistFile)) {
        fs.writeFileSync(this.watchlistFile, JSON.stringify(cleanList, null, 2), 'utf8');
      }
    } catch (e) {}
    this.syncFromList(cleanList, true);
  },

  buildLiveTradeMonitorQuant(sym, isin, yq = null) {
    try {
      const depthData = (isin && HalanBrokerage.depthCache[isin]?.data) || null;
      const ramEntry = SessionRamStore.stocks.get(sym);
      const yTrades = (typeof YounitEngine !== 'undefined' && YounitEngine.tradesBySymbol)
        ? YounitEngine.tradesBySymbol.get(sym)?.trades
        : null;
      const trades = (Array.isArray(yTrades) && yTrades.length > 0)
        ? yTrades
        : ((isin && HalanBrokerage.tradesCache[isin]?.trades) || []);
      const depthSnaps = ramEntry && ramEntry.depthSnapshots ? ramEntry.depthSnapshots.getAll() : [];
      const wq = isin ? HalanBrokerage.watchlistQuotesCache[isin]?.data : null;
      return {
        tape: analyzeTapeMicrostructure(trades),
        book: analyzeOrderBookMicrostructure(depthData, depthSnaps, trades, Date.now()),
        stockChgPct: Number(yq?.changePct ?? wq?.changePct ?? 0)
      };
    } catch (e) {
      return null;
    }
  },

  async trackSingleSymbol(sym, isActiveSignalTracked = false) {
    if (!this.activeSymbols.has(sym) && !isActiveSignalTracked) return; // إذا أزيل السهم من المفضلة وليس له صفقة مفتوحة، نتوقف عن تتبعه فوراً
    let isin = this.symbolToIsinMap.get(sym) || HalanBrokerage.symbolToIsin[sym];
    if (!isin) {
      isin = await HalanBrokerage.resolveIsin(sym).catch(() => null);
      if (isin && (this.activeSymbols.has(sym) || isActiveSignalTracked)) {
        this.symbolToIsinMap.set(sym, isin);
      }
    }
    if (!isin || (!this.activeSymbols.has(sym) && !isActiveSignalTracked)) return;

    const yHealthy = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.isStreamHealthy === 'function' && YounitEngine.isStreamHealthy());
    if (yHealthy) {
      if (!YounitEngine.subscriptions.has(sym) && typeof YounitEngine.subscribeMarketQuotes === 'function') {
        YounitEngine.subscribeMarketQuotes([sym]);
      }
      const yq = YounitEngine.getLiveQuote(sym);
      const livePrice = Number(yq?.lastTradePrice || HalanBrokerage.lastKnownPrice[isin] || 0);
      if (livePrice > 0) {
        HalanBrokerage.lastKnownPrice[isin] = livePrice;
        if (TrackRecordStore.getActiveSignalForSymbol(sym)) {
          const liveQuant = this.buildLiveTradeMonitorQuant(sym, isin, yq);
          TrackRecordStore.manageActiveTrades(sym, livePrice, liveQuant);
        }
      }
      const cacheEntry = HalanBrokerage.tradesCache[isin];
      const cacheAge = cacheEntry ? (Date.now() - (cacheEntry.lastFetched || 0)) : Infinity;
      const hasPendingDepth = Boolean(HalanBrokerage.depthInFlight && Object.keys(HalanBrokerage.depthInFlight).length > 0);
      if (!hasPendingDepth && (cacheAge > 120000 || (isActiveSignalTracked && cacheAge > 30000)) && HalanBrokerage.getToken()) {
        await HalanBrokerage.getTrades(isin, sym, { orderFlowOnly: true }).catch(() => []);
      }
      return;
    }

    if (HalanBrokerage.getToken()) {
      await HalanBrokerage.getTrades(isin, sym).catch(() => []);
      const livePrice = Number(HalanBrokerage.lastKnownPrice[isin] || 0);
      if (livePrice > 0 && TrackRecordStore.getActiveSignalForSymbol(sym)) {
        const liveQuant = this.buildLiveTradeMonitorQuant(sym, isin, null);
        TrackRecordStore.manageActiveTrades(sym, livePrice, liveQuant);
      }
    }
  },

  async runCycle() {
    if (this.isRunningCycle) return;
    if (!this.isTrackingWindowNow()) return;
    const yHealthyNow = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.isStreamHealthy === 'function' && YounitEngine.isStreamHealthy());
    if (!HalanBrokerage.getToken() && !yHealthyNow) return;

    // إعادة فحص الملف المحلي في حال تم تحديثه خارجياً
    if (this.activeSymbols.size === 0 && !this.hasUserCustomized && fs.existsSync(this.watchlistFile)) {
      this.loadFromDisk();
    }

    // دمج كل الأسهم ذات التوصيات المفتوحة بأولوية قصوى للمتابعة اللحظية المستمرة
    const activeSigSymbols = TrackRecordStore.getAllActiveSignals()
      .map(s => cleanEgxSymbol(s.symbol))
      .filter(Boolean);
    const activeSigSet = new Set(activeSigSymbols);
    const symbols = Array.from(new Set([...activeSigSymbols, ...this.activeSymbols]));
    if (!symbols.length) return;

    this.isRunningCycle = true;
    try {
      const BATCH_SIZE = yHealthyNow ? 1 : 4;
      for (let i = 0; i < symbols.length; i += BATCH_SIZE) {
        const batch = symbols.slice(i, i + BATCH_SIZE).filter(s => activeSigSet.has(s) || this.activeSymbols.has(s));
        if (!batch.length) continue;
        await Promise.all(batch.map(sym => this.trackSingleSymbol(sym, activeSigSet.has(sym))));
      }
      this.lastCycleAt = Date.now();
      this.totalCycles += 1;
    } catch (e) {
    } finally {
      this.isRunningCycle = false;
    }
  },

  start() {
    this.loadFromDisk();
    if (GitHubSync.isConfigured()) {
      GitHubSync.readJson('data/watchlist.json')
        .then(gh => {
          if (gh && gh.exists && Array.isArray(gh.data) && gh.data.length > 0) {
            try {
              fs.writeFileSync(this.watchlistFile, JSON.stringify(gh.data, null, 2), 'utf8');
            } catch (e) {}
            this.syncFromList(gh.data, false);
          }
        })
        .catch(() => {});
    }

    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      this.runCycle().catch(() => {});
    }, 3500);

    // تشغيل دورة أولى فورية إذا كنا داخل وقت الجلسة
    setTimeout(() => {
      this.runCycle().catch(() => {});
    }, 1500);

    console.log(`[AutoTracker] محرك التتبع الخلفي التلقائي للمفضلة جاهز (${this.activeSymbols.size} أسهم في المفضلة).`);
  },

  getStatus() {
    let totalLockedSlices = 0;
    for (const sym of this.activeSymbols) {
      const isin = this.symbolToIsinMap.get(sym) || HalanBrokerage.symbolToIsin[sym];
      const c = isin && HalanBrokerage.tradesCache[isin];
      if (c && c.liveSlicesMap) {
        for (const arr of c.liveSlicesMap.values()) totalLockedSlices += arr.length;
      }
    }
    return {
      enabled: true,
      isTrackingWindow: this.isTrackingWindowNow(),
      trackedCount: this.activeSymbols.size,
      activeSymbols: Array.from(this.activeSymbols),
      lastCycleAt: this.lastCycleAt,
      totalCycles: this.totalCycles,
      totalLockedSlices
    };
  }
};

// تحميل الكاش الشامل لرموز وأكواد ISIN لجميع أسهم البورصة المصرية لتصفير وقت البحث
const ISIN_MAPPING_FILE = path.join(__dirname, 'isin_mapping.json');
if (fs.existsSync(ISIN_MAPPING_FILE)) {
  try {
    const loaded = JSON.parse(fs.readFileSync(ISIN_MAPPING_FILE, 'utf8'));
    Object.assign(HalanBrokerage.symbolToIsin, loaded);
    console.log(`[Halan] Loaded ${Object.keys(loaded).length} EGX symbol mappings into memory.`);
  } catch (e) {}
}
if (typeof YounitEngine !== 'undefined' && YounitEngine.symbolToMeta) {
  for (const [sym, meta] of YounitEngine.symbolToMeta.entries()) {
    if (sym && meta?.isin && !HalanBrokerage.symbolToIsin[sym]) {
      HalanBrokerage.symbolToIsin[sym] = meta.isin;
    }
    if (sym && meta?.tvSymbol) {
      SYMBOL_TO_TV_TICKER.set(sym, meta.tvSymbol);
    }
  }
}

// ============================================================================
// High-Precision Depth Reconciliation & Zero-Lag SSE Realtime Symbol Hub
// ============================================================================
function getDepthPricePrecision(refPrice) {
  const n = Number(refPrice || 0);
  return (n > 0 && n < 2) ? 3 : 2;
}

function reconcileDepthPayload(basePayload, cleanSym) {
  if (!basePayload || typeof basePayload !== 'object') return basePayload;
  const aggBids = Array.isArray(basePayload.aggBids) ? basePayload.aggBids.map(b => ({ ...b })) : [];
  const aggAsks = Array.isArray(basePayload.aggAsks) ? basePayload.aggAsks.map(a => ({ ...a })) : [];
  let bestBid = Number(basePayload.bestBid || 0);
  let bestAsk = Number(basePayload.bestAsk || 0);
  let totalBidQty = Number(basePayload.totalBidQty || 0);
  let totalAskQty = Number(basePayload.totalAskQty || 0);

  const yLiveQ = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.getLiveQuote === 'function')
    ? YounitEngine.getLiveQuote(cleanSym)
    : null;
  const yUpdatedAt = Number(
    (yLiveQ && yLiveQ.updatedAt) ||
    (typeof YounitEngine !== 'undefined' && YounitEngine.summaryBySymbol && YounitEngine.summaryBySymbol.get(cleanSym)?.updatedAt) ||
    0
  );
  const yFresh = !yUpdatedAt || (Date.now() - yUpdatedAt < 180000);
  const isStreamLiveNow = Boolean(
    yLiveQ &&
    yFresh &&
    typeof YounitEngine !== 'undefined' &&
    typeof YounitEngine.isStreamHealthy === 'function' &&
    YounitEngine.isStreamHealthy() &&
    isEgxContinuousTradingNow()
  );

  let prunedBids = aggBids;
  let prunedAsks = aggAsks;
  let appliedYounitL1 = false;

  if (isStreamLiveNow) {
    const liveBid = Number(yLiveQ.bestBid || 0);
    const liveBidVol = Number(yLiveQ.bidVol || 0);
    const liveAsk = Number(yLiveQ.bestAsk || 0);
    const liveAskVol = Number(yLiveQ.askVol || 0);
    const baseTopBid = aggBids[0] ? Number(aggBids[0].price || 0) : 0;
    const baseTopAsk = aggAsks[0] ? Number(aggAsks[0].price || 0) : 0;
    const bidPlausible = aggBids.length <= 1 || baseTopBid <= 0 || liveBid >= baseTopBid * 0.85;
    const askPlausible = aggAsks.length <= 1 || baseTopAsk <= 0 || liveAsk <= baseTopAsk * 1.15;

    if (liveBid > 0 && bidPlausible && (liveAsk <= 0 || liveBid < liveAsk)) {
      bestBid = liveBid;
      appliedYounitL1 = true;
      prunedBids = prunedBids.filter(lvl => Number(lvl.price) <= liveBid + 1e-6);
      if (prunedBids.length === 0 || Number(prunedBids[0].price) < liveBid - 1e-6) {
        if (liveBidVol > 0) prunedBids.unshift({ price: liveBid, qty: liveBidVol, count: 1 });
      } else if (liveBidVol > 0 && Math.abs(Number(prunedBids[0].price) - liveBid) <= 1e-6) {
        prunedBids[0].qty = liveBidVol;
      }
      totalBidQty = prunedBids.reduce((s, b) => s + Number(b.qty || 0), 0);
    }
    if (liveAsk > 0 && askPlausible && (liveBid <= 0 || liveAsk > liveBid)) {
      bestAsk = liveAsk;
      appliedYounitL1 = true;
      prunedAsks = prunedAsks.filter(lvl => Number(lvl.price) >= liveAsk - 1e-6);
      if (prunedAsks.length === 0 || Number(prunedAsks[0].price) > liveAsk + 1e-6) {
        if (liveAskVol > 0) prunedAsks.unshift({ price: liveAsk, qty: liveAskVol, count: 1 });
      } else if (liveAskVol > 0 && Math.abs(Number(prunedAsks[0].price) - liveAsk) <= 1e-6) {
        prunedAsks[0].qty = liveAskVol;
      }
      totalAskQty = prunedAsks.reduce((s, a) => s + Number(a.qty || 0), 0);
    }
  }

  if (bestBid <= 0 && prunedBids.length > 0) bestBid = Number(prunedBids[0].price || 0);
  if (bestAsk <= 0 && prunedAsks.length > 0) bestAsk = Number(prunedAsks[0].price || 0);

  const refP = bestBid || bestAsk || Number(basePayload.iep?.iepPrice || 0);
  const priceDec = getDepthPricePrecision(refP);
  const spread = (bestBid > 0 && bestAsk > 0) ? Number((bestAsk - bestBid).toFixed(priceDec)) : 0;
  const spreadPct = (bestBid > 0 && spread > 0) ? Number(((spread / bestBid) * 100).toFixed(2)) : 0;
  const hybridSource = (!basePayload.isBboOnly && isStreamLiveNow && appliedYounitL1)
    ? 'YOUNIT_L1_HALAN_L2'
    : (basePayload.isBboOnly ? 'YOUNIT_L1_ONLY' : 'HALAN_FULL');

  return {
    ...basePayload,
    bestBid,
    bestAsk,
    spread,
    spreadPct,
    pricePrecision: priceDec,
    totalBidQty,
    totalAskQty,
    aggBids: prunedBids,
    aggAsks: prunedAsks,
    hybridSource
  };
}

function buildYounitBboDepthPreview(cleanSym, isin) {
  if (typeof YounitEngine === 'undefined') return null;
  const yQ = typeof YounitEngine.getLiveQuote === 'function' ? YounitEngine.getLiveQuote(cleanSym) : null;
  const ySum = YounitEngine.summaryBySymbol ? YounitEngine.summaryBySymbol.get(cleanSym) : null;
  const src = (yQ && (yQ.bestBid > 0 || yQ.bestAsk > 0)) ? yQ : ySum;
  if (!src || (Number(src.bestBid || 0) <= 0 && Number(src.bestAsk || 0) <= 0)) return null;
  const bid = Number(src.bestBid || 0);
  const ask = Number(src.bestAsk || 0);
  const bidVol = Number(src.bidVol || 0);
  const askVol = Number(src.askVol || 0);
  const iepP = Number(src.iep || 0);
  const iepV = Number(src.iepVol || 0);
  return reconcileDepthPayload({
    success: true,
    symbol: cleanSym,
    isin: isin || '',
    isBboOnly: true,
    bestBid: bid,
    bestAsk: ask,
    totalBidQty: bidVol,
    totalAskQty: askVol,
    aggBids: bid > 0 ? [{ price: bid, qty: bidVol, count: 1 }] : [],
    aggAsks: ask > 0 ? [{ price: ask, qty: askVol, count: 1 }] : [],
    rawBids: bid > 0 ? [{ price: bid, qty: bidVol, orderNumber: 'BBO_BID' }] : [],
    rawAsks: ask > 0 ? [{ price: ask, qty: askVol, orderNumber: 'BBO_ASK' }] : [],
    iep: iepP > 0 ? { iepPrice: iepP, iepVolume: iepV, iep: iepP, iepVol: iepV } : {}
  }, cleanSym);
}

async function fetchAndBuildAccurateDepth(cleanSym, isin) {
  const flightKey = isin || cleanSym;
  HalanBrokerage.depthInFlight = HalanBrokerage.depthInFlight || {};
  if (HalanBrokerage.depthInFlight[flightKey]) {
    return HalanBrokerage.depthInFlight[flightKey];
  }

  const task = (async () => {
    try {
      const yQPre = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.getLiveQuote === 'function')
        ? YounitEngine.getLiveQuote(cleanSym)
        : null;
      const hasLiveBboPre = Boolean(yQPre && yQPre.bestBid > 0 && yQPre.bestAsk > 0);
      const tCallStart = Date.now();
      let [orderBook, bboFallback] = await Promise.all([
        HalanBrokerage.callTool('get_active_orders', { isin }, 15000).catch(() => null),
        hasLiveBboPre ? Promise.resolve(null) : HalanBrokerage.getSharedBBO(isin, 1000, 2600).catch(() => null)
      ]);
      const callElapsed = Date.now() - tCallStart;
      let rawBids = (orderBook && orderBook.bids) ? [...orderBook.bids] : [];
      let rawAsks = (orderBook && orderBook.asks) ? [...orderBook.asks] : [];

      // إعادة محاولة سريعة إذا فشل الاتصال الأول عابراً في أقل من 4 ثوانٍ دون بلوغ المهلة
      if (!rawBids.length && !rawAsks.length && callElapsed < 4000 && !isDryRunMode() && HalanBrokerage.getToken()) {
        await new Promise(r => setTimeout(r, 300));
        const retryOb = await HalanBrokerage.callTool('get_active_orders', { isin }, 12000).catch(() => null);
        if (retryOb) {
          if (retryOb.bids) rawBids = [...retryOb.bids];
          if (retryOb.asks) rawAsks = [...retryOb.asks];
        }
      }

      const yQNow = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.getLiveQuote === 'function')
        ? YounitEngine.getLiveQuote(cleanSym)
        : null;
      const bbo = (yQNow && yQNow.bestBid > 0 && yQNow.bestAsk > 0) ? null : bboFallback;

      if (!rawBids.length && !rawAsks.length) {
        if (isin && HalanBrokerage.depthCache[isin]?.data && !HalanBrokerage.depthCache[isin].data.isBboOnly) {
          return reconcileDepthPayload(HalanBrokerage.depthCache[isin].data, cleanSym);
        }
        const yPreview = buildYounitBboDepthPreview(cleanSym, isin);
        if (yPreview) {
          return yPreview;
        }
        if (bbo && (bbo.hasBid || bbo.hasAsk)) {
          return reconcileDepthPayload({
            success: true,
            symbol: cleanSym,
            isin: isin || '',
            isBboOnly: true,
            bestBid: bbo.bestBid || 0,
            bestAsk: bbo.bestAsk || 0,
            totalBidQty: bbo.bidVol || 0,
            totalAskQty: bbo.askVol || 0,
            aggBids: bbo.bestBid ? [{ price: bbo.bestBid, qty: bbo.bidVol || 0, count: 1 }] : [],
            aggAsks: bbo.bestAsk ? [{ price: bbo.bestAsk, qty: bbo.askVol || 0, count: 1 }] : [],
            rawBids: bbo.bestBid ? [{ price: bbo.bestBid, qty: bbo.bidVol || 0, orderNumber: 'BBO_BID' }] : [],
            rawAsks: bbo.bestAsk ? [{ price: bbo.bestAsk, qty: bbo.askVol || 0, orderNumber: 'BBO_ASK' }] : [],
            iep: {}
          }, cleanSym);
        }
      }

      rawBids.sort((a, b) => Number(b.price) - Number(a.price));
      rawAsks.sort((a, b) => Number(a.price) - Number(b.price));

      const aggBids = HalanBrokerage.aggregateOrders(rawBids, true);
      const aggAsks = HalanBrokerage.aggregateOrders(rawAsks, false);
      const totalBidQty = rawBids.reduce((s, b) => s + Number(b.qty), 0);
      const totalAskQty = rawAsks.reduce((s, a) => s + Number(a.qty), 0);

      const bestBid = (yQNow && yQNow.bestBid > 0) ? yQNow.bestBid : ((bbo && bbo.hasBid) ? bbo.bestBid : (aggBids[0] ? aggBids[0].price : 0));
      const bestAsk = (yQNow && yQNow.bestAsk > 0) ? yQNow.bestAsk : ((bbo && bbo.hasAsk) ? bbo.bestAsk : (aggAsks[0] ? aggAsks[0].price : 0));
      const iep = HalanBrokerage.calculateIEP(aggBids, aggAsks, bestBid || bestAsk);

      const built = reconcileDepthPayload({
        success: true,
        symbol: cleanSym,
        isin,
        isBboOnly: false,
        bestBid,
        bestAsk,
        totalBidQty,
        totalAskQty,
        aggBids,
        aggAsks,
        rawBids: rawBids.filter((b, idx) => idx < 30 || Number(b.qty) >= 10000).slice(0, 60),
        rawAsks: rawAsks.filter((a, idx) => idx < 30 || Number(a.qty) >= 10000).slice(0, 60),
        iep
      }, cleanSym);

      const ramEntry = SessionRamStore.stocks.get(cleanSym);
      if (ramEntry && ramEntry.orderFlow) {
        built.orderFlow = ramEntry.orderFlow;
      }

      if (rawBids.length > 0 || rawAsks.length > 0) {
        if (isin) {
          HalanBrokerage.depthCache[isin] = { data: built, cachedAt: Date.now() };
          HalanBrokerage.pruneMemoryCaches();
        }
        SessionRamStore.recordDepthSnapshot(cleanSym, built);
        if (RealtimeSymbolHub.hasClients(cleanSym)) {
          const hubInfo = RealtimeSymbolHub.activeDepthSymbols.get(cleanSym);
          if (hubInfo) hubInfo.hasFullDepth = true;
          RealtimeSymbolHub.pushDepthToClients(
            cleanSym,
            built,
            built.hybridSource === 'YOUNIT_L1_HALAN_L2' ? 'HYBRID_YOUNIT_L1_HALAN_L2' : 'HALAN_DEPTH_STREAM'
          );
        }
      }
      return built;
    } finally {
      delete HalanBrokerage.depthInFlight[flightKey];
    }
  })();

  HalanBrokerage.depthInFlight[flightKey] = task;
  return task;
}

const RealtimeSymbolHub = {
  clientsBySymbol: new Map(),
  activeDepthSymbols: new Map(),
  lastQuotePushAt: new Map(),
  lastQuoteDepthBgAt: new Map(),
  lastL1DepthPushAt: new Map(),
  tradeBurstState: new Map(), // sym -> { lastImmediateAt, pending: [], totalTrades: 0, timer: null }
  MAX_CLIENTS: 20,
  totalClients: 0,
  _started: false,
  _keepaliveTimer: null,
  _depthWarmTimer: null,

  _flushTradeBurst(sym) {
    const state = this.tradeBurstState.get(sym);
    if (!state) return;
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    if (!state.pending.length || !this.hasClients(sym)) {
      state.pending.length = 0;
      return;
    }
    const trades = state.pending.splice(0, state.pending.length);
    const totalTrades = state.totalTrades || trades.length;
    this.broadcast(sym, 'trades_batch', {
      symbol: sym,
      trades,
      totalTrades,
      streamSource: 'YOUNIT_LIVE',
      serverTime: Date.now()
    });
  },

  ensureStarted() {
    if (this._started) return;
    this._started = true;

    if (typeof YounitEngine !== 'undefined' && typeof YounitEngine.onTrade === 'function') {
      YounitEngine.onTrade((sym, trade, buf) => {
        if (!this.hasClients(sym)) return;
        const now = Date.now();
        const totalTrades = Math.max(Number(buf?.totalTradesCount || 0), Number(buf?.trades?.length || 0));
        let state = this.tradeBurstState.get(sym);
        if (!state) {
          state = { lastImmediateAt: 0, pending: [], totalTrades: 0, timer: null };
          this.tradeBurstState.set(sym, state);
        }
        state.totalTrades = totalTrades;
        // الحفاظ على 0ms للصفقات المنفردة مع تجميع الرشقات السريعة خلال 40ms لمنع تشبع SSE في الأسهم عالية السيولة
        if (!state.timer && (now - state.lastImmediateAt >= 40)) {
          state.lastImmediateAt = now;
          this.broadcast(sym, 'trade', {
            symbol: sym,
            trade,
            totalTrades,
            streamSource: 'YOUNIT_LIVE',
            serverTime: now
          });
          return;
        }
        state.pending.push(trade);
        if (state.pending.length > 250) {
          state.pending.splice(0, state.pending.length - 250);
        }
        if (!state.timer) {
          state.timer = setTimeout(() => this._flushTradeBurst(sym), 40);
          if (state.timer.unref) state.timer.unref();
        }
      });
    }

    if (typeof YounitEngine !== 'undefined' && typeof YounitEngine.onSnapshot === 'function') {
      YounitEngine.onSnapshot((sym, buf) => {
        if (!this.hasClients(sym) || !buf) return;
        const st = this.tradeBurstState.get(sym);
        if (st) {
          if (st.timer) {
            clearTimeout(st.timer);
            st.timer = null;
          }
          st.pending.length = 0;
        }
        const sorted = YounitEngine._getSortedTrades(buf);
        const topTrades = sorted.slice(0, 250);
        const expectedCnt = Number(YounitEngine.summaryBySymbol?.get(sym)?.tradeCount || 0);
        this.broadcast(sym, 'trades_snapshot', {
          symbol: sym,
          trades: topTrades,
          totalTrades: Math.max(buf.totalTradesCount || 0, expectedCnt, sorted.length),
          hasMore: sorted.length > topTrades.length,
          snapshotComplete: true,
          streamSource: 'YOUNIT_LIVE',
          serverTime: Date.now()
        });
      });
    }

    if (typeof YounitEngine !== 'undefined' && typeof YounitEngine.onSummary === 'function') {
      YounitEngine.onSummary((sym, sum) => {
        if (!this.hasClients(sym)) return;
        const now = Date.now();
        const prevPush = this.lastQuotePushAt.get(sym) || 0;
        if (now - prevPush < 90) return;
        this.lastQuotePushAt.set(sym, now);
        const refP = Number(sum.price || sum.bestBid || sum.bestAsk || 0);
        const priceDec = getDepthPricePrecision(refP);
        const sp = (sum.bestBid > 0 && sum.bestAsk > 0) ? Number((sum.bestAsk - sum.bestBid).toFixed(priceDec)) : 0;
        const spPct = (sum.bestBid > 0 && sp > 0) ? Number(((sp / sum.bestBid) * 100).toFixed(2)) : 0;
        this.broadcast(sym, 'quote', {
          symbol: sym,
          price: sum.price || 0,
          changePct: sum.changePct || 0,
          bestBid: sum.bestBid || 0,
          bidVol: sum.bidVol || 0,
          bestAsk: sum.bestAsk || 0,
          askVol: sum.askVol || 0,
          spread: sp,
          spreadPct: spPct,
          volume: sum.volume || 0,
          source: 'YOUNIT_LIVE',
          serverTime: now
        });
        // الترقية اللحظية الهجينة: دمج أفضل طلب/عرض من يونيت فوق كامل مستويات حالا فور وصول التحديث السعري
        const prevL1At = this.lastL1DepthPushAt.get(sym) || 0;
        const meta = this.activeDepthSymbols.get(sym);
        if (now - prevL1At >= 150) {
          this.lastL1DepthPushAt.set(sym, now);
          const cachedFull = (meta && meta.isin && HalanBrokerage.depthCache[meta.isin]?.data && !HalanBrokerage.depthCache[meta.isin].data.isBboOnly)
            ? HalanBrokerage.depthCache[meta.isin].data
            : null;
          if (cachedFull) {
            const merged = reconcileDepthPayload({ ...cachedFull }, sym);
            this.pushDepthToClients(sym, merged, 'HYBRID_YOUNIT_L1_HALAN_L2');
          } else {
            const preview = buildYounitBboDepthPreview(sym, meta ? meta.isin : null);
            if (preview) {
              this.pushDepthToClients(sym, preview, 'YOUNIT_L1_PREVIEW');
            }
          }
        }
        const prevBg = this.lastQuoteDepthBgAt.get(sym) || 0;
        const needsUrgentFull = Boolean(meta && meta.isin && !meta.hasFullDepth);
        const bgIntervalMs = needsUrgentFull ? 2200 : 5000;
        if (isEgxMarketActiveNow(now) && !isDryRunMode() && (now - prevBg >= bgIntervalMs)) {
          this.lastQuoteDepthBgAt.set(sym, now);
          if (meta && meta.isin) {
            this.refreshAndPushDepth(sym, meta.isin).catch(() => {});
          }
        }
      });
    }

    this._keepaliveTimer = setInterval(() => {
      for (const set of this.clientsBySymbol.values()) {
        for (const res of set) {
          try {
            if (!res.writableEnded) res.write(': keepalive\n\n');
          } catch (_) {}
        }
      }
    }, 20000);
    if (this._keepaliveTimer.unref) this._keepaliveTimer.unref();

    this._depthWarmTimer = setInterval(() => {
      if (isDryRunMode() || !isEgxMarketActiveNow()) return;
      const now = Date.now();
      let warmed = 0;
      const entries = Array.from(this.activeDepthSymbols.entries());
      // التنظيف أولاً ثم إعطاء الأولوية القصوى للأسهم النشطة التي لم يصل دفترها الكامل بعد
      for (const [sym, info] of entries) {
        if (!this.hasClients(sym) && (now - info.lastActiveAt > 10000)) {
          this.activeDepthSymbols.delete(sym);
        }
      }
      const needFullFirst = [];
      const haveFullLater = [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const [sym, info] = entries[i];
        if (!this.hasClients(sym) || !info || !info.isin) continue;
        if (!info.hasFullDepth) needFullFirst.push([sym, info]);
        else haveFullLater.push([sym, info]);
      }
      for (const [sym, info] of needFullFirst.concat(haveFullLater)) {
        warmed += 1;
        this.refreshAndPushDepth(sym, info.isin).catch(() => {});
        if (warmed >= 2) break;
      }
    }, 5000);
    if (this._depthWarmTimer.unref) this._depthWarmTimer.unref();
  },

  markActiveSymbol(sym, isin) {
    if (!sym) return;
    const prev = this.activeDepthSymbols.get(sym) || { isin: null, lastActiveAt: 0, lastDepthSig: '', hasFullDepth: false };
    this.activeDepthSymbols.delete(sym);
    this.activeDepthSymbols.set(sym, {
      isin: isin || prev.isin || null,
      lastActiveAt: Date.now(),
      lastDepthSig: prev.lastDepthSig || '',
      hasFullDepth: Boolean(prev.hasFullDepth)
    });
    if (this.activeDepthSymbols.size > 15) {
      const oldest = this.activeDepthSymbols.keys().next().value;
      if (oldest && !this.hasClients(oldest)) this.activeDepthSymbols.delete(oldest);
    }
  },

  hasClients(sym) {
    const set = this.clientsBySymbol.get(sym);
    return Boolean(set && set.size > 0);
  },

  addClient(sym, res, isin = null) {
    this.ensureStarted();
    if (this.totalClients >= this.MAX_CLIENTS) {
      for (const [oldSym, oldSet] of this.clientsBySymbol.entries()) {
        const oldestRes = oldSet.values().next().value;
        if (oldestRes) {
          try { oldestRes.end(); } catch (_) {}
          oldSet.delete(oldestRes);
          this.totalClients = Math.max(0, this.totalClients - 1);
          if (oldSet.size === 0) this.clientsBySymbol.delete(oldSym);
          break;
        }
      }
    }
    let set = this.clientsBySymbol.get(sym);
    if (!set) {
      set = new Set();
      this.clientsBySymbol.set(sym, set);
    }
    set.add(res);
    this.totalClients += 1;
    this.markActiveSymbol(sym, isin);
  },

  removeClient(sym, res) {
    const set = this.clientsBySymbol.get(sym);
    if (!set) return;
    if (set.delete(res)) {
      this.totalClients = Math.max(0, this.totalClients - 1);
    }
    if (set.size === 0) {
      this.clientsBySymbol.delete(sym);
      const st = this.tradeBurstState.get(sym);
      if (st) {
        if (st.timer) clearTimeout(st.timer);
        this.tradeBurstState.delete(sym);
      }
    }
  },

  broadcast(sym, eventName, payload) {
    const set = this.clientsBySymbol.get(sym);
    if (!set || set.size === 0) return;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of Array.from(set)) {
      try {
        if (res.writableEnded || res.destroyed) {
          this.removeClient(sym, res);
          continue;
        }
        res.write(frame);
      } catch (_) {
        this.removeClient(sym, res);
      }
    }
  },

  pushDepthToClients(sym, depth, sourceLabel) {
    if (!depth || !this.hasClients(sym)) return false;
    const info = this.activeDepthSymbols.get(sym);
    const hasCachedFull = Boolean(info && info.isin && HalanBrokerage.depthCache[info.isin]?.data && !HalanBrokerage.depthCache[info.isin].data.isBboOnly);
    if (depth.isBboOnly && ((info && info.hasFullDepth) || hasCachedFull)) {
      return false;
    }
    if (!depth.isBboOnly && info) info.hasFullDepth = true;
    const topBid = depth.aggBids?.[0] ? `${depth.aggBids[0].price}:${depth.aggBids[0].qty}` : '';
    const topAsk = depth.aggAsks?.[0] ? `${depth.aggAsks[0].price}:${depth.aggAsks[0].qty}` : '';
    const sig = `${depth.isBboOnly ? 'BBO' : 'FULL'}_${depth.totalBidQty}_${depth.totalAskQty}_${depth.bestBid}_${depth.bestAsk}_${depth.aggBids?.length || 0}_${depth.aggAsks?.length || 0}_${topBid}_${topAsk}`;
    if (info && info.lastDepthSig === sig) return false;
    if (info) info.lastDepthSig = sig;
    const resolvedSource = sourceLabel || (depth.isBboOnly ? 'YOUNIT_L1_PREVIEW' : (depth.hybridSource === 'YOUNIT_L1_HALAN_L2' ? 'HYBRID_YOUNIT_L1_HALAN_L2' : 'HALAN_DEPTH_STREAM'));
    this.broadcast(sym, 'depth', {
      ...depth,
      dataFreshness: {
        receivedAt: Date.now(),
        ageMs: 0,
        isStale: false,
        source: resolvedSource,
        status: isEgxMarketActiveNow() ? 'LIVE' : 'CLOSED_SNAPSHOT'
      }
    });
    return true;
  },

  async refreshAndPushDepth(sym, isin) {
    if (!isin || !HalanBrokerage.getToken()) return null;
    const depth = await fetchAndBuildAccurateDepth(sym, isin).catch(() => null);
    if (!depth) return null;
    const info = this.activeDepthSymbols.get(sym);
    if (depth.isBboOnly && ((info && info.hasFullDepth) || (HalanBrokerage.depthCache[isin]?.data && !HalanBrokerage.depthCache[isin].data.isBboOnly))) {
      return HalanBrokerage.depthCache[isin]?.data || depth;
    }
    this.pushDepthToClients(
      sym,
      depth,
      depth.isBboOnly ? 'YOUNIT_L1_PREVIEW' : (depth.hybridSource === 'YOUNIT_L1_HALAN_L2' ? 'HYBRID_YOUNIT_L1_HALAN_L2' : 'HALAN_DEPTH_STREAM')
    );
    return depth;
  },

  closeAll() {
    if (this._keepaliveTimer) { clearInterval(this._keepaliveTimer); this._keepaliveTimer = null; }
    if (this._depthWarmTimer) { clearInterval(this._depthWarmTimer); this._depthWarmTimer = null; }
    for (const st of this.tradeBurstState.values()) {
      if (st && st.timer) clearTimeout(st.timer);
    }
    this.tradeBurstState.clear();
    for (const set of this.clientsBySymbol.values()) {
      for (const res of set) {
        try { res.end(); } catch (_) {}
      }
    }
    this.clientsBySymbol.clear();
    this.totalClients = 0;
  }
};
RealtimeSymbolHub.ensureStarted();

// جلب الأسعار والمؤشرات اللحظية الحية لمؤشرات البورصة الرسمية
async function getLiveIndexQuote(cleanSym) {
  const symUpper = (cleanSym || '').toUpperCase();
  const liveWs = TVLiveStream.getQuote(symUpper);

  let ticker = 'EGX:EGX30';
  if (symUpper === 'EGX70' || symUpper === 'EGX70EWI') ticker = 'EGX:EGX70EWI';
  else if (symUpper === 'EGX100' || symUpper === 'EGX100EWI') ticker = 'EGX:EGX100EWI';
  else if (symUpper === 'EGX30CAPPED') ticker = 'EGX:EGX30CAPPED';
  else if (symUpper === 'TAMAYUZ') ticker = 'EGX:TAMAYUZ';

  // الأولوية الأولى الموحّدة: بث YounitEngine المباشر (نفس مصدر الشريط المثبت العلوي) لمنع تضارب الأسعار
  const yIdx = (typeof YounitEngine !== 'undefined' && YounitEngine.indicesStats)
    ? ((symUpper === 'EGX30')
      ? YounitEngine.indicesStats.egx30
      : ((symUpper === 'EGX70' || symUpper === 'EGX70EWI') ? YounitEngine.indicesStats.egx70 : null))
    : null;
  if (yIdx && Number(yIdx.value) > 0) {
    const val = Number(yIdx.value);
    const chgPct = Number(yIdx.changePct || 0);
    const changeAbs = chgPct ? Number((val - val / (1 + chgPct / 100)).toFixed(2)) : 0;
    return {
      symbol: ticker,
      name: ticker,
      price: val,
      change: chgPct,
      changeAbs,
      high: (liveWs && Number(liveWs.high) > 0) ? Number(liveWs.high) : 0,
      low: (liveWs && Number(liveWs.low) > 0) ? Number(liveWs.low) : 0,
      volume: (liveWs && Number(liveWs.volume) > 0) ? Number(liveWs.volume) : 0,
      source: 'YOUNIT_LIVE'
    };
  }

  if (liveWs && liveWs.price > 0) {
    return {
      symbol: ticker,
      name: ticker,
      price: liveWs.price,
      change: liveWs.changePct || 0,
      changeAbs: liveWs.changeAbs || 0,
      high: Number(liveWs.high || 0),
      low: Number(liveWs.low || 0),
      volume: liveWs.volume || 0
    };
  }

  try {
    const scannerRes = await fetchTradingViewScanner('https://scanner.tradingview.com/egypt/scan', {
      symbols: { tickers: [ticker] },
      columns: ['name', 'description', 'close', 'change', 'change_abs', 'volume']
    });
    if (scannerRes && scannerRes.data && scannerRes.data.length) {
      const d = scannerRes.data[0].d;
      return {
        symbol: ticker,
        name: d[1] || ticker,
        price: Number(d[2] || 0),
        change: Number(d[3] || 0),
        changeAbs: Number(d[4] || 0),
        volume: Number(d[5] || 0)
      };
    }
  } catch (e) {
    console.warn('getLiveIndexQuote error:', e.message);
  }
  return null;
}

// دمج التغذية اللحظية من خادم حالا مع شموع تريدنج فيو التاريخية لكسر تأخير الـ 15 دقيقة وجعل الشارت لحظياً بالكامل
async function enrichCandlesWithHalanRealtime(symbol, interval, candles) {
  try {
    const clean = HalanBrokerage.cleanSymbol(symbol);

    // إذا كان أصلاً عالمياً أو عملة أجنبية (مثل الذهب TVC:GOLD أو الدولار FX_IDC:USDEGP)، نعيد الشموع نقية كما هي دون تعديل
    if (isGlobalOrForexSymbol(symbol) || isGlobalOrForexSymbol(clean)) {
      return candles;
    }

    // إذا كان الرمز مؤشراً عاماً (مثل EGX30 أو EGX70EWI)، نقوم بتحديث الشمعة الحالية بسعر المؤشر اللحظي من تريدنج فيو
    if (isIndexSymbol(clean)) {
      const quote = await getLiveIndexQuote(clean);
      if (quote && quote.price > 0 && candles && candles.length) {
        const isDaily = (interval === 'D' || interval === '1d');
        const isWeekly = (interval === 'W' || interval === '1wk');
        const isMonthly = (interval === 'M' || interval === '1M' || interval === '1mo');
        const isMultiDay = (isDaily || isWeekly || isMonthly);
        const now = new Date();
        const nowSec = Math.floor(now.getTime() / 1000);
        const cairoDateStr = now.toLocaleDateString('sv-SE', { timeZone: 'Africa/Cairo' });
        const lastCandle = candles[candles.length - 1];

        const applyIndexCandleUpdate = (bar, qObj) => {
          const qP = Number(qObj.price);
          const baseOpen = Number(bar.open) > 0 ? Number(bar.open) : qP;
          bar.open = baseOpen;
          bar.close = qP;
          const qHi = (Number(qObj.high) > 0 && Number(qObj.high) < qP * 2.5) ? Number(qObj.high) : 0;
          const qLo = (Number(qObj.low) > 0 && Number(qObj.low) > qP * 0.4) ? Number(qObj.low) : Infinity;
          bar.high = Math.max(Number(bar.high || 0), baseOpen, qP, qHi);
          const pLow = (bar.low != null && Number(bar.low) > 0) ? Number(bar.low) : Math.min(baseOpen, qP);
          bar.low = Math.min(pLow, baseOpen, qP, qLo);
        };

        if (isMultiDay) {
          if (isDaily) {
            const lastDate = lastCandle.dateStr ? lastCandle.dateStr.slice(0, 10) : '';
            if (lastDate === cairoDateStr) {
              applyIndexCandleUpdate(lastCandle, quote);
              if (quote.volume > 0) lastCandle.volume = Number(quote.volume);
            } else if (isEgxTradingSessionNow()) {
              const [cY, cM, cD] = cairoDateStr.split('-').map(Number);
              const todayStartSec = Math.floor(Date.UTC(cY, cM - 1, cD, 10, 0, 0) / 1000) - getCairoOffsetSec(nowSec);
              const qP = Number(quote.price);
              const openP = Number(qP - (quote.changeAbs || 0)) > 0 ? Number(qP - (quote.changeAbs || 0)) : qP;
              const qHi = (Number(quote.high) > 0 && Number(quote.high) < qP * 2.5) ? Number(quote.high) : qP;
              const qLo = (Number(quote.low) > 0 && Number(quote.low) > qP * 0.4) ? Number(quote.low) : qP;
              candles.push({
                time: todayStartSec,
                dateStr: cairoDateStr + ' 10:00:00',
                open: openP,
                high: Math.max(qP, openP, qHi),
                low: Math.min(qP, openP, qLo),
                close: qP,
                volume: Number(quote.volume || 0)
              });
            }
          } else {
            // أسبوعي أو شهري: تحديث الشمعة الحالية الجارية فقط مع حماية الذيول
            applyIndexCandleUpdate(lastCandle, quote);
          }
        } else {
          // الفريمات اللحظية للمؤشرات (1m, 5m, 15m, 60m):
          let stepSec = 900;
          if (interval === '1' || interval === '1m') stepSec = 60;
          else if (interval === '5' || interval === '5m') stepSec = 300;
          else if (interval === '15' || interval === '15m') stepSec = 900;
          else if (interval === '60' || interval === '1h') stepSec = 3600;

          const currentBucketSec = Math.floor(nowSec / stepSec) * stepSec;
          if (lastCandle.time === currentBucketSec) {
            const qP = Number(quote.price);
            const baseOpen = Number(lastCandle.open) > 0 ? Number(lastCandle.open) : qP;
            lastCandle.open = baseOpen;
            lastCandle.close = qP;
            lastCandle.high = Math.max(Number(lastCandle.high || 0), baseOpen, qP);
            const pLow = (lastCandle.low != null && Number(lastCandle.low) > 0) ? Number(lastCandle.low) : Math.min(baseOpen, qP);
            lastCandle.low = Math.min(pLow, baseOpen, qP);
          } else if (currentBucketSec > lastCandle.time && isEgxTradingSessionNow()) {
            const qP = Number(quote.price);
            const openP = lastCandle.close || qP;
            candles.push({
              time: currentBucketSec,
              dateStr: TV_CAIRO_FORMATTER.format(now).replace('T', ' '),
              open: openP,
              high: Math.max(openP, qP),
              low: Math.min(openP, qP),
              close: qP,
              volume: 0
            });
          } else if (lastCandle) {
            const qP = Number(quote.price);
            const baseOpen = Number(lastCandle.open) > 0 ? Number(lastCandle.open) : qP;
            lastCandle.open = baseOpen;
            lastCandle.close = qP;
            lastCandle.high = Math.max(Number(lastCandle.high || 0), baseOpen, qP);
            const pLow = (lastCandle.low != null && Number(lastCandle.low) > 0) ? Number(lastCandle.low) : Math.min(baseOpen, qP);
            lastCandle.low = Math.min(pLow, baseOpen, qP);
          }
        }
      }
      return candles;
    }

    const isin = await HalanBrokerage.resolveIsin(clean);
    if (!isin) return candles;

    const isDaily = (interval === 'D' || interval === '1d');
    const isWeekly = (interval === 'W' || interval === '1wk');
    const isMonthly = (interval === 'M' || interval === '1M' || interval === '1mo');
    const isMultiDay = (isDaily || isWeekly || isMonthly);

    // الأولوية الأولى: السعر الفوري من Younit Live، ثم الكاش، ولا ننتظر حالا للشبكة عندما يكون السوق مغلقاً
    const tvFbQ = TVLiveStream.getQuote('EGX:' + clean);
    const quote = YounitEngine.getLiveQuote(clean)
      || HalanBrokerage.rawQuoteCache[isin]?.quote
      || (isEgxMarketActiveNow() ? await HalanBrokerage.getSharedQuote(isin, 1800, 2200) : null)
      || (tvFbQ && tvFbQ.price > 0 ? { lastTradePrice: tvFbQ.price, highPrice: tvFbQ.high, lowPrice: tvFbQ.low, cumVolume: tvFbQ.volume } : null);

    if (isMultiDay) {
      if (!quote || !quote.lastTradePrice) return candles;
      const qLow = Number(quote.lowPrice);
      const qHigh = Number(quote.highPrice);
      const qLast = Number(quote.lastTradePrice);
      // حماية صارمة من ذيل الصفر في الجلسة الاستكشافية (quote.lowPrice = 0)
      const safeLow = (qLow > 0 && qLow > qLast * 0.4) ? qLow : qLast;
      const safeHigh = (qHigh > 0 && qHigh < qLast * 2.5) ? qHigh : qLast;

      const now = new Date();
      const cairoDateStr = now.toLocaleDateString('sv-SE', { timeZone: 'Africa/Cairo' });
      const lastCandle = candles.length > 0 ? candles[candles.length - 1] : null;

      if (isDaily) {
        const lastDate = lastCandle && lastCandle.dateStr ? lastCandle.dateStr.slice(0, 10) : '';
        if (lastCandle && lastDate === cairoDateStr) {
          const baseOpen = Number(lastCandle.open) > 0 ? Number(lastCandle.open) : qLast;
          lastCandle.open = baseOpen;
          lastCandle.close = qLast;
          lastCandle.high = Math.max(Number(lastCandle.high || 0), baseOpen, safeHigh, qLast);
          const prevLow = (lastCandle.low != null && Number(lastCandle.low) > 0) ? Number(lastCandle.low) : Math.min(baseOpen, safeLow, qLast);
          lastCandle.low = Math.min(prevLow, baseOpen, safeLow, qLast);
          if (quote.cumVolume > 0) lastCandle.volume = Number(quote.cumVolume);
        } else if (isEgxTradingSessionNow() && quote.cumVolume > 0) {
          // إضافة شمعة للأسهم فقط إذا كان هناك تداول فعلي وحجم تداول في جلسة عمل رسمية
          const [cY, cM, cD] = cairoDateStr.split('-').map(Number);
          const todayStartSec = Math.floor(Date.UTC(cY, cM - 1, cD, 10, 0, 0) / 1000) - getCairoOffsetSec(now);
          const openP = Number(quote.refPrice || qLast);
          candles.push({
            time: todayStartSec,
            dateStr: cairoDateStr + ' 10:00:00',
            open: openP,
            high: Math.max(safeHigh, openP, qLast),
            low: Math.min(safeLow, openP, qLast),
            close: qLast,
            volume: Number(quote.cumVolume || 0)
          });
        }
      } else if (lastCandle) {
        // أسبوعي أو شهري: تحديث الشمعة الحالية الجارية فقط دون تشويه حجم تداول الشهر/الأسبوع التراكمي
        const baseOpen = Number(lastCandle.open) > 0 ? Number(lastCandle.open) : qLast;
        lastCandle.open = baseOpen;
        lastCandle.close = qLast;
        lastCandle.high = Math.max(Number(lastCandle.high || 0), baseOpen, safeHigh, qLast);
        const prevLow = (lastCandle.low != null && Number(lastCandle.low) > 0) ? Number(lastCandle.low) : Math.min(baseOpen, safeLow, qLast);
        lastCandle.low = Math.min(prevLow, baseOpen, safeLow, qLast);
      }
      return candles;
    }

    // الفريمات اللحظية (1m, 5m, 15m, 60m, SESSION):
    // تجميع صفقات الجلسة الحية وشموع مزاد الافتتاح (10:00) والإغلاق (14:15-14:30) بسعر وكمية التنفيذ الفعلي
    const isShortIntraday = (interval === '1' || interval === '1m' || interval === '5' || interval === '5m' || interval === '15' || interval === '15m' || interval === 'SESSION');
    if (!candles || !candles.length) {
      return candles;
    }
    if (!isEgxTradingSessionNow() && !isShortIntraday) {
      return candles;
    }

    const outCandles = candles.map((c) => ({ ...c }));
    const intervalMinutes = (interval === '60' || interval === '1h') ? 60 : (interval === '15' || interval === '15m' ? 15 : (interval === '5' || interval === '5m' ? 5 : 1));
    const stepSec = intervalMinutes * 60;
    const baseLastTime = Number(outCandles[outCandles.length - 1].time || 0);
    const latestCandleCairoDate = baseLastTime > 0 ? fastCairoParts(baseLastTime).dateStr : '';
    const todayCairoDate = fastCairoParts(Date.now()).dateStr;

    // 1. حقن الشموع اللحظية وشموع المزاد المبنية من سجل صفقات الجلسة الفعلية
    const yTrades = (typeof YounitEngine !== 'undefined' && YounitEngine.tradesBySymbol) ? YounitEngine.tradesBySymbol.get(clean)?.trades : null;
    const hTrades = HalanBrokerage.tradesCache?.[isin]?.trades;
    let sessionTrades = (Array.isArray(yTrades) && yTrades.length) ? yTrades : (Array.isArray(hTrades) ? hTrades : []);

    // إذا كان الفريم 1د/5د/15د والذاكرة المحلية لا تحتوي صفقات بعد انتهاء المزاد (أو أثناء الجلسة)، نجلبها بسرعة بدون تعليق
    if (!sessionTrades.length && isShortIntraday && !isDryRunMode() && typeof YounitEngine !== 'undefined' && typeof YounitEngine.getTradesWithFailover === 'function') {
      const { minutesOfDay } = getCairoNow();
      if (minutesOfDay >= 600 && minutesOfDay <= 960) {
        try {
          const fetchedTrades = await Promise.race([
            YounitEngine.getTradesWithFailover(clean, isin, () => HalanBrokerage.getTrades(isin, clean)),
            new Promise((resolve) => setTimeout(() => resolve(null), 1600))
          ]);
          const fetchedList = Array.isArray(fetchedTrades)
            ? fetchedTrades
            : (fetchedTrades && Array.isArray(fetchedTrades.trades) ? fetchedTrades.trades : []);
          if (fetchedList.length) {
            sessionTrades = fetchedList;
          }
        } catch (e) {}
      }
    }

    if (sessionTrades.length > 0 && baseLastTime > 0) {
      const recentTrades = [];
      for (let i = sessionTrades.length - 1; i >= 0; i--) {
        const tr = sessionTrades[i];
        const tp = Number(tr.price || 0);
        const rawT = Number(tr.time || 0);
        if (tp <= 0 || rawT <= 0) continue;
        let tSec = rawT > 1e11 ? Math.floor(rawT / 1000) : Math.floor(rawT);
        if (tr.source !== 'YOUNIT_LIVE' && !tr._timeNormalized) {
          tSec -= getCairoOffsetSec(tSec);
        }
        const trFp = fastCairoParts(tSec);
        const trDay = trFp.dateStr;
        const trHm = trFp.timeSecStr;
        const isAuctionTrade = isShortIntraday && ((trHm >= '09:59:50' && trHm <= '10:00:15') || (trHm >= '14:15:00' && trHm <= '14:32:00'));
        const matchesSessionDay = (trDay === latestCandleCairoDate) || (isEgxTradingSessionNow() && trDay === todayCairoDate);
        if (matchesSessionDay && (tSec >= (baseLastTime - stepSec) || isAuctionTrade)) {
          recentTrades.push({ tSec, price: tp, qty: Number(tr.qty || 0), isAuctionTrade });
        }
      }
      if (recentTrades.length > 0) {
        recentTrades.sort((a, b) => a.tSec - b.tSec);
        const candleByBucket = new Map();
        for (const c of outCandles) {
          candleByBucket.set(Number(c.time), c);
        }
        const auctionVolAccum = new Map();
        const baseZeroVolBuckets = new Set();
        let addedNewCandle = false;
        for (const tr of recentTrades) {
          const bucketSec = Math.floor(tr.tSec / stepSec) * stepSec;
          const existing = candleByBucket.get(bucketSec);
          if (existing) {
            if (tr.isAuctionTrade) {
              const prevAcc = auctionVolAccum.get(bucketSec) || 0;
              const nextAcc = prevAcc + tr.qty;
              auctionVolAccum.set(bucketSec, nextAcc);
              existing.close = tr.price;
              existing.high = Math.max(Number(existing.high || tr.price), tr.price);
              const lowFloor = (existing.low != null && Number(existing.low) > 0) ? Number(existing.low) : tr.price;
              existing.low = Math.min(lowFloor, tr.price);
              existing.volume = Math.max(Number(existing.volume || 0), nextAcc);
              existing.isAuction = true;
            } else if (bucketSec >= baseLastTime) {
              if (bucketSec === baseLastTime && Number(existing.volume || 0) === 0) {
                baseZeroVolBuckets.add(bucketSec);
              }
              existing.close = tr.price;
              existing.high = Math.max(Number(existing.high || tr.price), tr.price);
              const lowFloor = (existing.low != null && Number(existing.low) > 0) ? Number(existing.low) : tr.price;
              existing.low = Math.min(lowFloor, tr.price);
              if (bucketSec > baseLastTime || baseZeroVolBuckets.has(bucketSec) || Number(existing.volume || 0) === 0) {
                existing.volume = Number(existing.volume || 0) + tr.qty;
              }
            }
          } else {
            const newBar = {
              time: bucketSec,
              dateStr: fastCairoParts(bucketSec).fullStr,
              open: tr.price,
              high: tr.price,
              low: tr.price,
              close: tr.price,
              volume: tr.qty,
              ...(tr.isAuctionTrade ? { isAuction: true } : {})
            };
            outCandles.push(newBar);
            candleByBucket.set(bucketSec, newBar);
            if (tr.isAuctionTrade) auctionVolAccum.set(bucketSec, tr.qty);
            addedNewCandle = true;
          }
        }
        if (addedNewCandle) {
          outCandles.sort((a, b) => Number(a.time) - Number(b.time));
        }
      }
    }

    // 2. تحديث أو فتح الشمعة اللحظية الحالية بسعر التداول الأخير من البث المباشر (أثناء ساعات التداول فقط)
    if (isEgxTradingSessionNow() && quote && quote.lastTradePrice > 0) {
      const qLast = Number(quote.lastTradePrice);
      const nowSec = Math.floor(Date.now() / 1000);
      const curTs = Math.floor(nowSec / stepSec) * stepSec;
      const curCairoDate = fastCairoParts(curTs).dateStr;
      const isTodayLiveBar = curCairoDate === todayCairoDate;
      const tailCandle = outCandles[outCandles.length - 1];

      if (tailCandle && tailCandle.time === curTs) {
        const baseOpen = Number(tailCandle.open) > 0 ? Number(tailCandle.open) : qLast;
        tailCandle.open = baseOpen;
        tailCandle.close = qLast;
        tailCandle.high = Math.max(Number(tailCandle.high || 0), baseOpen, qLast);
        const pLow = (tailCandle.low != null && Number(tailCandle.low) > 0) ? Number(tailCandle.low) : Math.min(baseOpen, qLast);
        tailCandle.low = Math.min(pLow, baseOpen, qLast);
      } else if (tailCandle && curTs > tailCandle.time && (isTodayLiveBar || (curTs - tailCandle.time) <= Math.max(stepSec * 20, 1800))) {
        outCandles.push({
          time: curTs,
          dateStr: TV_CAIRO_FORMATTER.format(new Date(curTs * 1000)).replace('T', ' '),
          open: qLast,
          high: qLast,
          low: qLast,
          close: qLast,
          volume: 0
        });
      }
    }

    return outCandles;
  } catch (e) {
    console.error('Error enriching candles with Halan realtime:', e);
    return candles;
  }
}

// ==========================================
// 4. خادم HTTP وخدمة الملفات الثابتة والـ APIs
// ==========================================
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const ALLOWED_CORS_ORIGINS = new Set([
  'https://egx-vuyy.onrender.com',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  ...(process.env.RENDER_EXTERNAL_URL ? [process.env.RENDER_EXTERNAL_URL.trim().replace(/\/+$/, '')] : []),
  ...(process.env.PUBLIC_APP_URL ? [process.env.PUBLIC_APP_URL.trim().replace(/\/+$/, '')] : [])
]);

// ============================================================================
// مساعدات تحديث وتجهيز بيانات /api/stocks بسقوط احتياطي صفري (Zero-Downtime)
// ============================================================================
function computeMarketLeadersAndSectors(stocks = []) {
  const sectorMap = {};
  OFFICIAL_SECTORS.forEach(secName => {
    sectorMap[secName] = {
      name: secName,
      count: 0,
      advancers: 0,
      decliners: 0,
      unchanged: 0,
      sumChange: 0,
      weightedChgValueSum: 0,
      weightedChgCapSum: 0,
      totalValue: 0,
      totalVolume: 0,
      totalMarketCap: 0,
      topMover: null,
      stocks: []
    };
  });

  let marketTotalValue = 0;
  let marketTotalCap = 0;
  let outsideEgx100Count = 0;
  let outsideEgx100SumChange = 0;
  let outsideEgx100TotalValue = 0;

  for (const s of stocks) {
    if (!s) continue;
    const secName = s.sector || 'خدمات ومنتجات صناعية وسيارات';
    if (!sectorMap[secName]) {
      sectorMap[secName] = {
        name: secName,
        count: 0,
        advancers: 0,
        decliners: 0,
        unchanged: 0,
        sumChange: 0,
        weightedChgValueSum: 0,
        weightedChgCapSum: 0,
        totalValue: 0,
        totalVolume: 0,
        totalMarketCap: 0,
        topMover: null,
        stocks: []
      };
    }
    const bucket = sectorMap[secName];
    const chg = Number(s.change) || 0;
    const val = Number(s.valueTraded) || 0;
    const vol = Number(s.volume) || 0;
    const cap = Number(s.marketCap) || 0;

    bucket.count += 1;
    if (chg > 0.001) bucket.advancers += 1;
    else if (chg < -0.001) bucket.decliners += 1;
    else bucket.unchanged += 1;

    bucket.sumChange += chg;
    bucket.totalValue += val;
    bucket.totalVolume += vol;
    bucket.totalMarketCap += cap;
    if (val > 0) bucket.weightedChgValueSum += chg * val;
    if (cap > 0) bucket.weightedChgCapSum += chg * cap;

    marketTotalValue += val;
    marketTotalCap += cap;
    bucket.stocks.push(s.cleanSymbol || s.symbol);

    const prevTopScore = bucket.topMover
      ? ((bucket.topMover.valueTraded || 0) > 0 ? bucket.topMover.valueTraded : Math.abs(bucket.topMover.change || 0) * 1e6)
      : -1;
    const curTopScore = val > 0 ? val : Math.abs(chg) * 1e6;
    if (!bucket.topMover || curTopScore > prevTopScore) {
      bucket.topMover = {
        symbol: s.cleanSymbol || s.symbol,
        name: s.nameAr || s.name || s.symbol,
        price: Number(s.price) || 0,
        change: chg,
        valueTraded: val
      };
    }

    if (!s.isEgx100) {
      outsideEgx100Count += 1;
      outsideEgx100SumChange += chg;
      outsideEgx100TotalValue += val;
    }
  }

  const sectors = Object.values(sectorMap)
    .filter(s => s.count > 0)
    .map(s => {
      const avgChange = s.count ? (s.sumChange / s.count) : 0;
      const weightedChange = s.totalValue > 0
        ? (s.weightedChgValueSum / s.totalValue)
        : (s.totalMarketCap > 0 ? (s.weightedChgCapSum / s.totalMarketCap) : avgChange);
      return {
        name: s.name,
        count: s.count,
        advancers: s.advancers,
        decliners: s.decliners,
        unchanged: s.unchanged,
        avgChange: Number(avgChange.toFixed(2)),
        weightedChange: Number(weightedChange.toFixed(2)),
        totalValue: s.totalValue,
        totalVolume: s.totalVolume,
        totalMarketCap: s.totalMarketCap,
        liquiditySharePct: marketTotalValue > 0 ? Number(((s.totalValue / marketTotalValue) * 100).toFixed(1)) : 0,
        capSharePct: marketTotalCap > 0 ? Number(((s.totalMarketCap / marketTotalCap) * 100).toFixed(1)) : 0,
        topMover: s.topMover,
        stockSymbols: s.stocks
      };
    })
    .sort((a, b) => (b.totalValue - a.totalValue) || (b.totalMarketCap - a.totalMarketCap));

  const activeWithTurnover = stocks.filter(s => (Number(s.price) || 0) > 0 && ((Number(s.volume) || 0) > 0 || (Number(s.valueTraded) || 0) > 0));
  const pool = activeWithTurnover.length >= 10
    ? activeWithTurnover
    : stocks.filter(s => (Number(s.price) || 0) > 0);

  const gainers = [...pool]
    .filter(s => (Number(s.change) || 0) > 0)
    .sort((a, b) => ((Number(b.change) || 0) - (Number(a.change) || 0)) || ((Number(b.valueTraded) || 0) - (Number(a.valueTraded) || 0)))
    .slice(0, 10);
  const losers = [...pool]
    .filter(s => (Number(s.change) || 0) < 0)
    .sort((a, b) => ((Number(a.change) || 0) - (Number(b.change) || 0)) || ((Number(b.valueTraded) || 0) - (Number(a.valueTraded) || 0)))
    .slice(0, 10);
  const byVolume = [...pool]
    .sort((a, b) => (Number(b.volume) || 0) - (Number(a.volume) || 0))
    .slice(0, 10);
  const byValue = [...pool]
    .sort((a, b) => (Number(b.valueTraded) || 0) - (Number(a.valueTraded) || 0))
    .slice(0, 10);

  return {
    sectors,
    top10: { gainers, losers, byVolume, byValue },
    outsideEgx100Stats: {
      count: outsideEgx100Count,
      avgChange: outsideEgx100Count ? (outsideEgx100SumChange / outsideEgx100Count) : 0,
      totalValue: outsideEgx100TotalValue
    }
  };
}

function refreshStocksPayloadRealtime(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  try {
    const ws30 = TVLiveStream.getQuote('EGX:EGX30');
    const ws70 = TVLiveStream.getQuote('EGX:EGX70EWI');
    const ws100 = TVLiveStream.getQuote('EGX:EGX100EWI');
    const wsGold = TVLiveStream.getQuote('TVC:GOLD');
    const wsUsd = TVLiveStream.getQuote('FX_IDC:USDEGP');
    const yIdx30 = (typeof YounitEngine !== 'undefined' && YounitEngine.indicesStats?.egx30?.value > 0) ? YounitEngine.indicesStats.egx30 : null;
    const yIdx70 = (typeof YounitEngine !== 'undefined' && YounitEngine.indicesStats?.egx70?.value > 0) ? YounitEngine.indicesStats.egx70 : null;

    if (payload.highlightCards) {
      const hc = payload.highlightCards;
      if (hc.egx30 && (yIdx30 || (ws30 && ws30.price > 0))) {
        hc.egx30.price = yIdx30 ? yIdx30.value : ws30.price;
        hc.egx30.change = yIdx30 ? (yIdx30.changePct || 0) : (ws30.changePct || 0);
      }
      if (hc.egx70 && (yIdx70 || (ws70 && ws70.price > 0))) {
        hc.egx70.price = yIdx70 ? yIdx70.value : ws70.price;
        hc.egx70.change = yIdx70 ? (yIdx70.changePct || 0) : (ws70.changePct || 0);
      }
      if (hc.egx100 && ws100 && ws100.price > 0) {
        hc.egx100.price = ws100.price;
        hc.egx100.change = ws100.changePct || 0;
      }
      const usdP = (wsUsd && wsUsd.price > 0) ? wsUsd.price : (hc.usd?.price || 0);
      if (hc.usd && wsUsd && wsUsd.price > 0) {
        hc.usd.price = wsUsd.price;
        hc.usd.change = wsUsd.changePct || 0;
      }
      if (hc.gold && wsGold && wsGold.price > 0) {
        hc.gold.ounceUsd = wsGold.price;
        hc.gold.change = wsGold.changePct || 0;
        if (usdP > 0) {
          hc.gold.price24 = Math.round((wsGold.price * usdP) / 31.1034768);
          hc.gold.price21 = Math.round(hc.gold.price24 * (21 / 24));
        }
      }
      hc.marketLiquidity = MarketLiquidityTracker.getLiquidity() || hc.marketLiquidity || 0;
    }

    if (Array.isArray(payload.stocks) && typeof YounitEngine !== 'undefined' && YounitEngine.summaryBySymbol && YounitEngine.summaryBySymbol.size > 0) {
      let mutated = false;
      for (const st of payload.stocks) {
        const yLiveQ = YounitEngine.getLiveQuote(st.cleanSymbol || st.symbol);
        if (yLiveQ && yLiveQ.lastTradePrice > 0) {
          st.price = yLiveQ.lastTradePrice;
          if (yLiveQ.changePct != null) st.change = yLiveQ.changePct;
          if (yLiveQ.change != null) st.changeAbs = yLiveQ.change;
          if (yLiveQ.highPrice > 0) st.high = yLiveQ.highPrice;
          if (yLiveQ.lowPrice > 0) st.low = yLiveQ.lowPrice;
          if (yLiveQ.cumVolume > 0) st.volume = yLiveQ.cumVolume;
          if (yLiveQ.cumTradeValue > 0) st.valueTraded = yLiveQ.cumTradeValue;
          mutated = true;
        }
      }
      if (mutated) {
        const recomputed = computeMarketLeadersAndSectors(payload.stocks);
        payload.top10 = recomputed.top10;
        payload.sectors = recomputed.sectors;
        if (payload.highlightCards && recomputed.outsideEgx100Stats) {
          payload.highlightCards.outsideEgx100 = recomputed.outsideEgx100Stats;
        }
      }
    }
    payload.marketLiquidity = MarketLiquidityTracker.getLiquidity() || payload.marketLiquidity || 0;
    payload.dataFreshness = { receivedAt: Date.now(), status: 'LIVE' };
  } catch (_) {}
  return payload;
}

function buildYounitFallbackRows() {
  const rows = [];
  if (typeof YounitEngine === 'undefined' || !YounitEngine.symbolToMeta || YounitEngine.symbolToMeta.size === 0) {
    return rows;
  }
  const seen = new Set();
  for (const [cleanSym, meta] of YounitEngine.symbolToMeta.entries()) {
    if (!cleanSym || seen.has(cleanSym)) continue;
    seen.add(cleanSym);
    const isin = HalanBrokerage.symbolToIsin[cleanSym];
    const fund = isin && HalanBrokerage.fundamentalsCache[isin] ? HalanBrokerage.fundamentalsCache[isin].data : null;
    const yq = YounitEngine.getLiveQuote(cleanSym);
    const price = Number(yq?.lastTradePrice || (isin && HalanBrokerage.lastKnownPrice[isin]) || meta.lastPrice || meta.closePrice || 0);
    const vol = Number(yq?.cumVolume || 0);
    const val = Number(yq?.cumTradeValue || (isin && HalanBrokerage.stockTradeValues[isin]) || 0);
    if (price <= 0 && vol <= 0 && val <= 0) continue;
    rows.push({
      s: `EGX:${cleanSym}`,
      d: [
        cleanSym,
        meta.nameAr || meta.nameEn || meta.name || cleanSym,
        price,
        Number(yq?.changePct || 0),
        Number(yq?.change || 0),
        Number(yq?.openPrice || price),
        Number(yq?.highPrice || price),
        Number(yq?.lowPrice || price),
        vol,
        val,
        meta.sector || 'Miscellaneous',
        fund?.marketCap || null,
        fund?.peRatio || null,
        fund?.high52Week || null,
        fund?.low52Week || null,
        null,
        null,
        '',
        fund?.eps ?? null,
        fund?.dividendYieldPct ?? null,
        fund?.dividendYieldPct ?? null,
        fund?.pbRatio ?? null,
        null,
        isin || meta.isin || ''
      ]
    });
  }
  return rows;
}

const server = http.createServer(async (req, res) => {
  SERVER_STABILITY_METRICS.totalRequests += 1;
  SERVER_STABILITY_METRICS.activeRequests += 1;
  let reqDone = false;
  const finishReqMetric = () => {
    if (!reqDone) {
      reqDone = true;
      SERVER_STABILITY_METRICS.activeRequests = Math.max(0, SERVER_STABILITY_METRICS.activeRequests - 1);
    }
  };
  res.on('finish', finishReqMetric);
  res.on('close', finishReqMetric);

  // رؤوس الحماية الأمنية القياسية منذ بداية معالجة كل طلب
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://unpkg.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://s3-symbol-logo.tradingview.com https:; connect-src 'self' https: wss:; worker-src 'self' blob:; frame-src 'self' https://s.tradingview.com https://*.tradingview.com; frame-ancestors 'self'; object-src 'none'; base-uri 'self'"
  );

  let reqUrl;
  try {
    reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('400 Bad Request');
    return;
  }
  const pathname = reqUrl.pathname;

  // سياسة CORS مقيدة لنطاق المنصة الرسمي فقط لمسارات /api/younit/*
  if (pathname.startsWith('/api/younit/')) {
    const reqOrigin = String(req.headers.origin || '').trim().replace(/\/+$/, '');
    const hostOrigin = req.headers.host ? `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}` : '';
    if (reqOrigin && (ALLOWED_CORS_ORIGINS.has(reqOrigin) || reqOrigin === hostOrigin || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(reqOrigin))) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
  }

  // API 8 (أولوية قصوى): فحص صحة السيرفر والذاكرة بأقل من 1ms لمنع تأخير Render Health Check
  if (pathname === '/api/health') {
    const mem = process.memoryUsage();
    const cairo = getCairoNow();
    sendJsonResponse(req, res, 200, {
      success: true,
      ok: true,
      phase: 'phase1-ready',
      uptimeSec: Math.round(process.uptime()),
      memoryMB: {
        rss: Math.round(mem.rss / 1048576),
        heapUsed: Math.round(mem.heapUsed / 1048576)
      },
      cairoDate: cairo.dateStr,
      isAwakeWindow: isEgxAwakeWindow(),
      isTradingSession: isEgxContinuousTradingNow(),
      marketPhase: getEgxMarketPhase(),
      trackedStocksInRam: SessionRamStore.stocks.size,
      watchlistAutoTracker: WatchlistAutoTracker.getStatus(),
      activeSignalsCount: TrackRecordStore.getAllActiveSignals().length,
      coarenaKeyConfigured: Boolean(resolveCoarenaApiKey()),
      geminiKeyConfigured: Boolean(resolveGeminiApiKey()),
      halanTokenConfigured: Boolean(HalanBrokerage.getToken()),
      younitStatus: YounitEngine.getStatus(),
      githubSyncConfigured: GitHubSync.isConfigured(),
      telegramConfigured: TelegramBot.isConfigured(),
      renderSyncConfigured: Boolean((process.env.RENDER_API_KEY || '').trim() && (process.env.RENDER_SERVICE_ID || '').trim()),
      cronSecretConfigured: Boolean((process.env.CRON_SECRET || '').trim()),
      customPinConfigured: Boolean((process.env.APP_PIN || '').trim()),
      tvWsActive: TV_WS_SEMAPHORE.active,
      tvWsQueued: TV_WS_SEMAPHORE.queue.length,
      stabilityMetrics: SERVER_STABILITY_METRICS
    });
    return;
  }

  // API 8.05: فحص الجاهزية الفعلي (Readiness Probe: الرام + استجابة Event Loop)
  if (pathname === '/api/ready') {
    const mem = process.memoryUsage();
    const rssMB = Math.round(mem.rss / 1048576);
    const lagMs = Number(SERVER_STABILITY_METRICS.eventLoopLagMs || 0);
    const ready = rssMB < 450 && lagMs < 3000;
    sendJsonResponse(req, res, ready ? 200 : 503, {
      success: ready,
      ready,
      rssMB,
      eventLoopLagMs: lagMs,
      tvWsActive: TV_WS_SEMAPHORE.active,
      tvWsQueued: TV_WS_SEMAPHORE.queue.length,
      uptimeSec: Math.round(process.uptime())
    });
    return;
  }

  // API 0.1: قناة البث اللحظي الفوري للواجهة (SSE Zero-Lag Stream for Active Symbol Trades, Depth & Quote)
  if (pathname === '/api/realtime/stream') {
    finishReqMetric();
    const rawSym = reqUrl.searchParams.get('symbol') || 'COMI';
    const clean = HalanBrokerage.cleanSymbol(rawSym);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    if (isIndexSymbol(clean) || isGlobalOrForexSymbol(clean)) {
      res.write(`event: ready\ndata: ${JSON.stringify({ symbol: clean, unsupported: true })}\n\n`);
      res.end();
      return;
    }

    const isin = HalanBrokerage.symbolToIsin[clean] || await HalanBrokerage.resolveIsin(clean).catch(() => null);
    RealtimeSymbolHub.addClient(clean, res, isin);
    req.on('close', () => {
      RealtimeSymbolHub.removeClient(clean, res);
    });

    res.write(`event: ready\ndata: ${JSON.stringify({ symbol: clean, isin: isin || '', younitLive: Boolean(YounitEngine.isTokenValid() && YounitEngine.lsConnected), serverTime: Date.now() })}\n\n`);

    if (isDryRunMode()) {
      res.end();
      RealtimeSymbolHub.removeClient(clean, res);
      return;
    }

    if (YounitEngine.isTokenValid() && YounitEngine.lsConnected) {
      YounitEngine.ensureSubscribed(clean).catch(() => false);
    }

    const yQuoteSnap = YounitEngine.getLiveQuote(clean);
    if (yQuoteSnap && yQuoteSnap.lastTradePrice > 0) {
      const refP = Number(yQuoteSnap.lastTradePrice || yQuoteSnap.bestBid || yQuoteSnap.bestAsk || 0);
      const priceDec = getDepthPricePrecision(refP);
      const sp = (yQuoteSnap.bestBid > 0 && yQuoteSnap.bestAsk > 0) ? Number((yQuoteSnap.bestAsk - yQuoteSnap.bestBid).toFixed(priceDec)) : 0;
      const spPct = (yQuoteSnap.bestBid > 0 && sp > 0) ? Number(((sp / yQuoteSnap.bestBid) * 100).toFixed(2)) : 0;
      res.write(`event: quote\ndata: ${JSON.stringify({
        symbol: clean,
        price: yQuoteSnap.lastTradePrice || 0,
        changePct: yQuoteSnap.changePct || 0,
        bestBid: yQuoteSnap.bestBid || 0,
        bidVol: yQuoteSnap.bidVol || 0,
        bestAsk: yQuoteSnap.bestAsk || 0,
        askVol: yQuoteSnap.askVol || 0,
        spread: sp,
        spreadPct: spPct,
        volume: yQuoteSnap.cumVolume || 0,
        source: 'YOUNIT_LIVE',
        serverTime: Date.now()
      })}\n\n`);
    }

    const cachedDepthEntry = isin && HalanBrokerage.depthCache[isin] && !HalanBrokerage.depthCache[isin].data?.isBboOnly
      ? HalanBrokerage.depthCache[isin]
      : null;
    const cachedDepth = cachedDepthEntry && cachedDepthEntry.data ? reconcileDepthPayload(cachedDepthEntry.data, clean) : null;
    if (cachedDepth) {
      const cacheAgeMs = Math.max(0, Date.now() - Number(cachedDepthEntry.cachedAt || Date.now()));
      res.write(`event: depth\ndata: ${JSON.stringify({
        ...cachedDepth,
        dataFreshness: {
          receivedAt: Date.now(),
          ageMs: cacheAgeMs,
          isStale: false,
          source: cachedDepth.hybridSource === 'YOUNIT_L1_HALAN_L2' ? 'HYBRID_YOUNIT_L1_HALAN_L2' : 'HALAN_DEPTH_STREAM',
          status: isEgxMarketActiveNow() ? 'LIVE' : 'CLOSED_SNAPSHOT'
        }
      })}\n\n`);
      if (isEgxMarketActiveNow() && !isDryRunMode() && cacheAgeMs >= 4000 && HalanBrokerage.getToken()) {
        RealtimeSymbolHub.refreshAndPushDepth(clean, isin).catch(() => {});
      }
    } else {
      const livePreview = buildYounitBboDepthPreview(clean, isin);
      if (livePreview) {
        res.write(`event: depth\ndata: ${JSON.stringify({
          ...livePreview,
          dataFreshness: {
            receivedAt: Date.now(),
            ageMs: 0,
            isStale: false,
            source: 'YOUNIT_L1_PREVIEW',
            status: isEgxMarketActiveNow() ? 'LIVE' : 'CLOSED_SNAPSHOT'
          }
        })}\n\n`);
      }
      if (isin && HalanBrokerage.getToken()) {
        RealtimeSymbolHub.refreshAndPushDepth(clean, isin).catch(() => {});
      }
    }

    const liveBuf = YounitEngine.tradesBySymbol.get(clean);
    if (liveBuf && liveBuf.snapshotComplete && liveBuf.trades && liveBuf.trades.length > 0) {
      const sortedAll = YounitEngine._getSortedTrades(liveBuf);
      const topTrades = sortedAll.slice(0, 250);
      const expectedCnt = Number(YounitEngine.summaryBySymbol?.get(clean)?.tradeCount || 0);
      res.write(`event: trades_snapshot\ndata: ${JSON.stringify({
        symbol: clean,
        trades: topTrades,
        totalTrades: Math.max(liveBuf.totalTradesCount || 0, expectedCnt, sortedAll.length),
        hasMore: sortedAll.length > topTrades.length,
        snapshotComplete: true,
        streamSource: 'YOUNIT_LIVE',
        serverTime: Date.now()
      })}\n\n`);
    }
    return;
  }

  // API 0: البث المباشر الفوري للمؤشرات العامة والسيولة ثانية بثانية (Live Market Summary)
  if (pathname === '/api/market-summary') {
    const liveLiq = MarketLiquidityTracker.getLiquidity();
    const yStatus = YounitEngine.getStatus();
    const yMarketStats = yStatus.marketStats || {};

    const egx30Q = (yStatus.indicesStats?.egx30?.value > 0)
      ? {
          price: yStatus.indicesStats.egx30.value,
          changePct: yStatus.indicesStats.egx30.changePct,
          changeAbs: yStatus.indicesStats.egx30.changePct ? Number((yStatus.indicesStats.egx30.value - yStatus.indicesStats.egx30.value / (1 + yStatus.indicesStats.egx30.changePct / 100)).toFixed(2)) : 0,
          source: 'YOUNIT_LIVE'
        }
      : TVLiveStream.getQuote('EGX:EGX30');
    const egx70Q = (yStatus.indicesStats?.egx70?.value > 0)
      ? {
          price: yStatus.indicesStats.egx70.value,
          changePct: yStatus.indicesStats.egx70.changePct,
          changeAbs: yStatus.indicesStats.egx70.changePct ? Number((yStatus.indicesStats.egx70.value - yStatus.indicesStats.egx70.value / (1 + yStatus.indicesStats.egx70.changePct / 100)).toFixed(2)) : 0,
          source: 'YOUNIT_LIVE'
        }
      : TVLiveStream.getQuote('EGX:EGX70EWI');
    const egx100Q = TVLiveStream.getQuote('EGX:EGX100EWI');
    const goldQ = TVLiveStream.getQuote('TVC:GOLD');
    const usdQ = TVLiveStream.getQuote('FX_IDC:USDEGP');

    const usdVal = (usdQ && usdQ.price > 0) ? usdQ.price : 0;
    const goldOunce = (goldQ && goldQ.price > 0) ? goldQ.price : 0;
    const gold24 = (usdVal > 0 && goldOunce > 0) ? Math.round((goldOunce * usdVal) / 31.1034768) : 0;
    const gold21 = gold24 > 0 ? Math.round(gold24 * (21 / 24)) : 0;

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      success: true,
      timestamp: Date.now(),
      marketLiquidity: liveLiq,
      marketStats: yMarketStats,
      indices: {
        egx30: egx30Q,
        egx70: egx70Q,
        egx100: egx100Q
      },
      gold: {
        price21: gold21,
        price24: gold24,
        ounceUsd: goldOunce,
        change: goldQ?.changePct || 0
      },
      usd: {
        price: usdVal,
        change: usdQ?.changePct || 0
      },
      younitStatus: yStatus
    }));
    return;
  }

  // API 1: جميع بيانات السوق المصري (كاش ذكي 12ث + توحيد الطلبات + سقوط احتياطي صفري على YounitEngine)
  if (pathname === '/api/stocks') {
    if (global._stocksApiCache && (Date.now() - global._stocksApiCache.at < 12000)) {
      sendJsonResponse(req, res, 200, refreshStocksPayloadRealtime(global._stocksApiCache.payload));
      return;
    }
    try {
      if (!global._stocksInFlight) {
        global._stocksInFlight = (async () => {
          const yIdx30 = (typeof YounitEngine !== 'undefined' && YounitEngine.indicesStats?.egx30?.value > 0) ? YounitEngine.indicesStats.egx30 : null;
          const yIdx70 = (typeof YounitEngine !== 'undefined' && YounitEngine.indicesStats?.egx70?.value > 0) ? YounitEngine.indicesStats.egx70 : null;
          const wsEgx30Pre = TVLiveStream.getQuote('EGX:EGX30');
          const wsEgx70Pre = TVLiveStream.getQuote('EGX:EGX70EWI');
          const wsEgx100Pre = TVLiveStream.getQuote('EGX:EGX100EWI');
          const wsGoldPre = TVLiveStream.getQuote('TVC:GOLD');
          const wsUsdPre = TVLiveStream.getQuote('FX_IDC:USDEGP');

          const needIndicesScan = !((yIdx30 || (wsEgx30Pre && wsEgx30Pre.price > 0)) && (yIdx70 || (wsEgx70Pre && wsEgx70Pre.price > 0)) && (wsEgx100Pre && wsEgx100Pre.price > 0));
          const egxIndicesReq = needIndicesScan
            ? fetchTradingViewScanner('https://scanner.tradingview.com/egypt/scan', {
                symbols: { tickers: ['EGX:EGX30', 'EGX:EGX70EWI', 'EGX:EGX100EWI'] },
                columns: ['name', 'description', 'close', 'change', 'change_abs', 'volume']
              }).catch(() => ({ data: [] }))
            : Promise.resolve({ data: [] });

          const usdReq = (wsUsdPre && wsUsdPre.price > 0)
            ? Promise.resolve({ data: [] })
            : fetchTradingViewScanner('https://scanner.tradingview.com/forex/scan', {
                symbols: { tickers: ['FX_IDC:USDEGP'] },
                columns: ['name', 'description', 'close', 'change', 'change_abs']
              }).catch(() => ({ data: [] }));

          const goldReq = (wsGoldPre && wsGoldPre.price > 0)
            ? Promise.resolve({ data: [] })
            : fetchTradingViewScanner('https://scanner.tradingview.com/cfd/scan', {
                symbols: { tickers: ['TVC:GOLD'] },
                columns: ['name', 'description', 'close', 'change', 'change_abs']
              }).catch(() => ({ data: [] }));

          const ALL_STOCKS_COLUMNS = [
            'name', 'description', 'close', 'change', 'change_abs',
            'open', 'high', 'low', 'volume', 'Value.Traded',
            'sector', 'market_cap_basic', 'price_earnings_ttm',
            'price_52_week_high', 'price_52_week_low', 'RSI', 'Recommend.All',
            'logoid',
            'earnings_per_share_basic_ttm', 'dividends_yield_current',
            'dividend_yield_recent', 'price_book_fq', 'average_volume_10d_calc', 'isin'
          ];
          const allStocksReq = fetchTradingViewScanner('https://scanner.tradingview.com/egypt/scan', {
            filter: [],
            options: { lang: 'ar' },
            symbols: { query: { types: [] }, tickers: [] },
            columns: ALL_STOCKS_COLUMNS,
            sort: { sortBy: 'volume', sortOrder: 'desc' },
            range: [0, 350]
          }).catch((err) => {
            console.warn('[StocksScanner] TradingView scan fallback triggered:', err.message);
            return null;
          });

          const [indicesRes, usdRes, goldRes, allResRaw] = await Promise.all([
            egxIndicesReq, usdReq, goldReq, allStocksReq
          ]);

          // على Render قد يُحظر HTTP Scanner بالكامل؛ نعتمد فوراً على WebSocket Snapshot المجمع
          let effectiveResRaw = allResRaw;
          let hasLiveRows = Boolean(effectiveResRaw && Array.isArray(effectiveResRaw.data) && effectiveResRaw.data.length > 0);
          if (!hasLiveRows && !isDryRunMode()) {
            const wsSnap = await fetchEgxMarketSnapshotViaWs(false).catch(() => null);
            if (wsSnap && Array.isArray(wsSnap.data) && wsSnap.data.length > 0) {
              effectiveResRaw = { data: wsSnap.data };
              hasLiveRows = true;
            }
          }

          // إذا فشل ماسح TradingView مع وجود كاش سابق سليم، نحدثه لحظياً ونرجعه فوراً بدون أي خطأ 500
          if (!hasLiveRows && global._stocksLastGoodPayload && Array.isArray(global._stocksLastGoodPayload.stocks) && global._stocksLastGoodPayload.stocks.length > 0) {
            const refreshed = refreshStocksPayloadRealtime(global._stocksLastGoodPayload);
            global._stocksApiCache = { at: Date.now() - 4000, payload: refreshed };
            return refreshed;
          }

          const allRes = hasLiveRows ? effectiveResRaw : { data: buildYounitFallbackRows() };

      // معالجة المؤشرات الرئيسية (الأولوية للبث الحي الفوري من WebSocket تريدنج فيو)
      const wsEgx30 = TVLiveStream.getQuote('EGX:EGX30');
      const wsEgx70 = TVLiveStream.getQuote('EGX:EGX70EWI');
      const wsEgx100 = TVLiveStream.getQuote('EGX:EGX100EWI');
      const wsGold = TVLiveStream.getQuote('TVC:GOLD');
      const wsUsd = TVLiveStream.getQuote('FX_IDC:USDEGP');

      let egx30 = (yIdx30 && yIdx30.value > 0)
        ? { price: yIdx30.value, change: yIdx30.changePct || 0, changeAbs: yIdx30.changeAbs || 0 }
        : (wsEgx30 && wsEgx30.price > 0 ? { price: wsEgx30.price, change: wsEgx30.changePct || 0, changeAbs: wsEgx30.changeAbs || 0 } : { price: 0, change: 0, changeAbs: 0 });
      let egx70 = (yIdx70 && yIdx70.value > 0)
        ? { price: yIdx70.value, change: yIdx70.changePct || 0, changeAbs: yIdx70.changeAbs || 0 }
        : (wsEgx70 && wsEgx70.price > 0 ? { price: wsEgx70.price, change: wsEgx70.changePct || 0, changeAbs: wsEgx70.changeAbs || 0 } : { price: 0, change: 0, changeAbs: 0 });
      let egx100 = wsEgx100 && wsEgx100.price > 0 ? { price: wsEgx100.price, change: wsEgx100.changePct || 0, changeAbs: wsEgx100.changeAbs || 0 } : { price: 0, change: 0, changeAbs: 0 };

      (indicesRes.data || []).forEach(row => {
        const sym = row.s;
        const d = row.d;
        if (sym === 'EGX:EGX30' && !egx30.price) egx30 = { price: d[2] || 0, change: d[3] || 0, changeAbs: d[4] || 0 };
        if (sym === 'EGX:EGX70EWI' && !egx70.price) egx70 = { price: d[2] || 0, change: d[3] || 0, changeAbs: d[4] || 0 };
        if (sym === 'EGX:EGX100EWI' && !egx100.price) egx100 = { price: d[2] || 0, change: d[3] || 0, changeAbs: d[4] || 0 };
      });

      // معالجة الدولار (بيانات حقيقية فقط بدون أسعار افتراضية)
      let usdEgp = wsUsd && wsUsd.price > 0 ? wsUsd.price : 0;
      let usdChange = wsUsd && wsUsd.changePct != null ? wsUsd.changePct : 0;
      if (!usdEgp && usdRes.data && usdRes.data[0] && usdRes.data[0].d[2] > 0) {
        usdEgp = usdRes.data[0].d[2];
        usdChange = usdRes.data[0].d[3] || 0;
      }

      // معالجة الذهب وحساب السعر بالجنيه لجرام 24 و 21 (بيانات حقيقية فقط)
      let goldOunceUsd = wsGold && wsGold.price > 0 ? wsGold.price : 0;
      let goldChange = wsGold && wsGold.changePct != null ? wsGold.changePct : 0;
      if (!goldOunceUsd && goldRes.data && goldRes.data[0] && goldRes.data[0].d[2] > 0) {
        goldOunceUsd = goldRes.data[0].d[2];
        goldChange = goldRes.data[0].d[3] || 0;
      }
      const goldGram24Egp = (goldOunceUsd > 0 && usdEgp > 0) ? Math.round((goldOunceUsd * usdEgp) / 31.1034768) : 0;
      const goldGram21Egp = goldGram24Egp > 0 ? Math.round(goldGram24Egp * (21 / 24)) : 0;

      // معالجة الأسهم والقطاعات الرسمية
      // استبعاد أي سهم خارج المقصورة (OTC) أو السندات أو الأسهم الملغاة من القيد
      const validRows = (allRes.data || []).filter(item => {
        const d = item.d;
        if (!d) return false;
        const sym = String(d[0] || '').trim();
        const name = String(d[1] || '').trim();
        if (sym.includes('OTC') || sym.startsWith('OTC:') || sym.endsWith('.OTC')) return false;
        if (name.includes('خارج المقصورة') || name.includes('سندات') || name.includes('شطب') || name.includes('إلغاء') || name.includes('أذون خزانة') || name.includes('صكوك')) return false;
        if (!d[2] && !d[8] && !d[9]) return false; // أسهم ميتة بدون تداول
        return true;
      });

      const mappedStocks = validRows.map(item => {
        const d = item.d;
        const rawSym = String(d[0] || '').trim();
        const rawCleanSym = rawSym.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
        const rawIsin = d[23] ? String(d[23]).trim().toUpperCase() : '';
        const yMeta = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.resolveStockMeta === 'function')
          ? (YounitEngine.resolveStockMeta(rawSym) || YounitEngine.resolveStockMeta(rawCleanSym) || (rawIsin ? YounitEngine.resolveStockMeta(rawIsin) : null))
          : YounitEngine.symbolToMeta.get(rawCleanSym);
        const cleanSym = (yMeta && yMeta.symbol) ? yMeta.symbol : rawCleanSym;
        const tvFullTicker = `EGX:${rawSym.replace(/^EGX:/i, '').trim()}`;
        if (cleanSym && tvFullTicker) {
          SYMBOL_TO_TV_TICKER.set(cleanSym, tvFullTicker);
        }

        const rawSector = d[10] || (yMeta && yMeta.sector) || 'Miscellaneous';
        const officialSector = resolveOfficialSector(cleanSym, rawSector);
        const inEgx100 = isEGX100(cleanSym);

        const resolvedIsin = (yMeta && yMeta.isin) || rawIsin || HalanBrokerage.symbolToIsin[cleanSym] || HalanBrokerage.symbolToIsin[rawCleanSym] || '';
        const isin = resolvedIsin;
        if (cleanSym && isin) HalanBrokerage.symbolToIsin[cleanSym] = isin;
        const fund = isin && HalanBrokerage.fundamentalsCache[isin] ? HalanBrokerage.fundamentalsCache[isin].data : null;
        const dnaProfile = (typeof StockDnaStore !== 'undefined' && typeof StockDnaStore.getProfile === 'function')
          ? StockDnaStore.getProfile(cleanSym)
          : null;

        let liveP = d[2] != null && Number.isFinite(Number(d[2])) ? Number(d[2]) : 0;
        let liveChg = d[3] != null && Number.isFinite(Number(d[3])) ? Number(d[3]) : 0;
        let liveChgAbs = d[4] != null && Number.isFinite(Number(d[4])) ? Number(d[4]) : 0;
        let liveVol = d[8] != null && Number.isFinite(Number(d[8])) ? Number(d[8]) : 0;
        let liveVal = d[9] != null && Number.isFinite(Number(d[9])) ? Number(d[9]) : 0;
        let liveHigh = d[6] != null && Number.isFinite(Number(d[6])) ? Number(d[6]) : 0;
        let liveLow = d[7] != null && Number.isFinite(Number(d[7])) ? Number(d[7]) : 0;

        const yLiveQ = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.getLiveQuote === 'function') ? YounitEngine.getLiveQuote(cleanSym) : null;
        if (yLiveQ && yLiveQ.lastTradePrice > 0) {
          liveP = yLiveQ.lastTradePrice;
          if (yLiveQ.changePct != null) liveChg = yLiveQ.changePct;
          if (yLiveQ.change != null) liveChgAbs = yLiveQ.change;
          if (yLiveQ.highPrice > 0) liveHigh = yLiveQ.highPrice;
          if (yLiveQ.lowPrice > 0) liveLow = yLiveQ.lowPrice;
          if (yLiveQ.cumVolume > 0) liveVol = yLiveQ.cumVolume;
          if (yLiveQ.cumTradeValue > 0) liveVal = yLiveQ.cumTradeValue;
        } else if (yMeta && yMeta.lastPrice > 0 && liveP <= 0) {
          liveP = yMeta.lastPrice;
        } else if (isin && HalanBrokerage.lastKnownPrice[isin] > 0 && liveP <= 0) {
          liveP = HalanBrokerage.lastKnownPrice[isin];
        }
        // لا نسمح لكاش حالا المتأخر باستبدال السعر اللحظي الحقيقي القادم من Younit
        if (!yLiveQ || !yLiveQ.lastTradePrice) {
          if (isin && HalanBrokerage.watchlistQuotesCache[isin] && HalanBrokerage.watchlistQuotesCache[isin].data) {
            const wq = HalanBrokerage.watchlistQuotesCache[isin].data;
            if (wq.lastTradePrice > 0) liveP = wq.lastTradePrice;
            if (wq.changePct != null) liveChg = wq.changePct;
            if (wq.changeAbs != null) liveChgAbs = wq.changeAbs;
          }
        }

        const peVal = (d[12] != null && Number.isFinite(Number(d[12]))) ? Number(d[12]) : (fund && Number.isFinite(Number(fund.peRatio)) ? Number(fund.peRatio) : null);
        const marketCapVal = (d[11] != null && Number.isFinite(Number(d[11]))) ? Number(d[11]) : (fund && Number.isFinite(Number(fund.marketCap)) ? Number(fund.marketCap) : 0);
        const rawEps = d[18] != null && Number.isFinite(Number(d[18])) ? Number(d[18]) : null;
        const epsVal = rawEps !== null
          ? Number(rawEps.toFixed(2))
          : ((fund && fund.eps != null && Number.isFinite(Number(fund.eps)))
              ? Number(Number(fund.eps).toFixed(2))
              : ((peVal && peVal > 0 && liveP > 0) ? Number((liveP / peVal).toFixed(2)) : null));
        const rawDiv1 = (d[19] != null && Number.isFinite(Number(d[19]))) ? Number(d[19]) : null;
        const rawDiv2 = (d[20] != null && Number.isFinite(Number(d[20]))) ? Number(d[20]) : null;
        const divYieldVal = rawDiv1 !== null
          ? Number(rawDiv1.toFixed(2))
          : (rawDiv2 !== null
              ? Number(rawDiv2.toFixed(2))
              : ((fund && fund.dividendYieldPct != null && Number.isFinite(Number(fund.dividendYieldPct))) ? Number(Number(fund.dividendYieldPct).toFixed(2)) : null));
        const pbVal = (d[21] != null && Number.isFinite(Number(d[21]))) ? Number(Number(d[21]).toFixed(2)) : (fund && fund.pbRatio != null ? Number(fund.pbRatio) : null);
        const avgVol10d = (d[22] != null && Number.isFinite(Number(d[22])) && Number(d[22]) > 0)
          ? Number(d[22])
          : (dnaProfile && dnaProfile.avgSessionVolume > 0 ? Number(dnaProfile.avgSessionVolume) : 0);
        const rvolVal = (avgVol10d > 0 && liveVol > 0) ? Number((liveVol / avgVol10d).toFixed(2)) : null;

        const high52wVal = (d[13] != null && Number.isFinite(Number(d[13]))) ? Number(d[13]) : (fund && fund.high52Week ? Number(fund.high52Week) : null);
        const low52wVal = (d[14] != null && Number.isFinite(Number(d[14]))) ? Number(d[14]) : (fund && fund.low52Week ? Number(fund.low52Week) : null);

        const cats = HalanBrokerage.categoriesCache;
        const isCatA = (yMeta ? yMeta.allowIntraDay : false) || (isin && cats.catA && cats.catA.has(isin)) || EGX30_SYMBOLS.has(cleanSym);
        const isCatB = (yMeta ? yMeta.allowTPlus1 : false) || (isin && cats.catB && cats.catB.has(isin)) || EGX70_SYMBOLS.has(cleanSym);
        const settlement = isCatA ? 'T0' : (isCatB ? 'T1' : 'T2');

        const absChg = Math.abs(liveChg || 0);
        const nearLimit = (absChg >= 8.5 && absChg <= 10.5) || (absChg >= 18.5 && absChg <= 20.5);
        const volumeSpike = (liveVol > 1500000) || (liveVal > 25000000) || (rvolVal != null && rvolVal >= 2.0);
        const hasInsider = HalanBrokerage.insiderNewsCache.items.some(n =>
          (isin && n.isin === isin) || (n.reuters && n.reuters.includes(cleanSym)) || (n.heading && n.heading.includes(cleanSym))
        );

        if (isin && liveVal > 0) {
          HalanBrokerage.stockTradeValues[isin] = liveVal;
        }

        const tvLogoSlug = d[17] ? String(d[17]).trim() : (yMeta && yMeta.logoid ? String(yMeta.logoid).trim() : '');
        const logoUrl = tvLogoSlug
          ? `https://s3-symbol-logo.tradingview.com/${tvLogoSlug}.svg`
          : (fund && (fund.logoUrl || fund.logo || fund.image) ? (fund.logoUrl || fund.logo || fund.image) : '');
        const ratingScore = (d[16] != null && Number.isFinite(Number(d[16]))) ? Number(d[16]) : null;
        const rsiVal = (d[15] != null && Number.isFinite(Number(d[15]))) ? Number(Number(d[15]).toFixed(1)) : null;

        const descStr = d[1] ? String(d[1]).trim() : '';
        const descIsAr = /[\u0600-\u06FF]/.test(descStr);
        if (descIsAr && yMeta && !yMeta.nameAr) {
          yMeta.nameAr = descStr;
        }
        const nameAr = (yMeta && yMeta.nameAr) ? String(yMeta.nameAr).trim() : (descIsAr ? descStr : null);
        const nameEn = (!descIsAr && descStr) ? descStr : ((yMeta && yMeta.nameEn) ? String(yMeta.nameEn).trim() : cleanSym);
        const displayName = nameAr || nameEn || cleanSym;

        return {
          symbol: cleanSym,
          cleanSymbol: cleanSym,
          tvSymbol: tvFullTicker,
          isin: isin || '',
          name: displayName,
          nameAr: nameAr || displayName,
          nameEn: nameEn,
          logoid: tvLogoSlug,
          logoUrl: logoUrl,
          price: liveP,
          change: liveChg,
          changeAbs: liveChgAbs,
          open: d[5] || 0,
          high: liveHigh || 0,
          low: liveLow || 0,
          volume: liveVol,
          valueTraded: liveVal,
          rvol: rvolVal,
          sector: officialSector,
          sectorRaw: rawSector,
          marketCap: marketCapVal,
          pe: peVal,
          pb: pbVal,
          eps: epsVal,
          divYield: divYieldVal,
          high52w: high52wVal,
          low52w: low52wVal,
          rsi: rsiVal,
          ratingScore: ratingScore,
          rating: getTechnicalRating(ratingScore),
          isEgx30: EGX30_SYMBOLS.has(cleanSym),
          isEgx70: EGX70_SYMBOLS.has(cleanSym),
          isEgx33: EGX33_SYMBOLS.has(cleanSym),
          isEgx100: inEgx100,
          category: settlement,
          settlement: settlement,
          t0Eligible: settlement === 'T0',
          t1Eligible: settlement === 'T1',
          t2Eligible: settlement === 'T2',
          marginEligible: settlement === 'T0',
          minPrice: yMeta ? yMeta.minPrice : 0,
          maxPrice: yMeta ? yMeta.maxPrice : 0,
          younitSecurityId: yMeta ? yMeta.securityId : null,
          nearLimit: nearLimit,
          volumeSpike: volumeSpike,
          hasInsider: hasInsider
        };
      });

      const dedupedBySym = new Map();
      for (const st of mappedStocks) {
        const prev = dedupedBySym.get(st.cleanSymbol);
        if (!prev || (st.valueTraded || 0) > (prev.valueTraded || 0) || (st.volume || 0) > (prev.volume || 0)) {
          dedupedBySym.set(st.cleanSymbol, st);
        }
      }
      const stocks = Array.from(dedupedBySym.values());

      const marketAgg = computeMarketLeadersAndSectors(stocks);
      const sectors = marketAgg.sectors;
      const { gainers, losers, byVolume, byValue } = marketAgg.top10;
      const outsideEgx100Count = marketAgg.outsideEgx100Stats.count;
      const outsideEgx100SumChange = marketAgg.outsideEgx100Stats.avgChange * outsideEgx100Count;
      const outsideEgx100TotalValue = marketAgg.outsideEgx100Stats.totalValue;

      // المربعات العلوية المطلوبة حصراً:
      // Egx30, Egx70, Egx100, أسهم خارج المؤشرات, سعر الذهب بالجنيه, سعر الدولار بالجنيه
      const highlightCards = {
        egx30: {
          title: 'مؤشر EGX 30',
          code: 'EGX:EGX30',
          price: egx30.price,
          change: egx30.change,
          changeAbs: egx30.changeAbs,
          sub: 'الأسهم القيادية'
        },
        egx70: {
          title: 'مؤشر EGX 70 EWI',
          code: 'EGX:EGX70EWI',
          price: egx70.price,
          change: egx70.change,
          changeAbs: egx70.changeAbs,
          sub: 'الشركات المتوسطة والصغيرة'
        },
        egx100: {
          title: 'مؤشر EGX 100 EWI',
          code: 'EGX:EGX100EWI',
          price: egx100.price,
          change: egx100.change,
          changeAbs: egx100.changeAbs,
          sub: 'المؤشر الأوسع نطاقاً'
        },
        outsideEgx100: {
          title: 'خارج مؤشر EGX 100',
          count: outsideEgx100Count,
          avgChange: outsideEgx100Count ? (outsideEgx100SumChange / outsideEgx100Count) : 0,
          totalValue: outsideEgx100TotalValue,
          sub: `${outsideEgx100Count} شركة متداولة`
        },
        gold: {
          title: 'الذهب اللحظي (مصر)',
          price21: goldGram21Egp,
          price24: goldGram24Egp,
          ounceUsd: goldOunceUsd,
          change: goldChange,
          sub: 'عيار 21: ' + goldGram21Egp.toLocaleString('ar-EG') + ' ج.م'
        },
        usd: {
          title: 'الدولار مقابل الجنيه (USD/EGP)',
          price: usdEgp,
          change: usdChange,
          sub: 'سعر الصرف اللحظي'
        }
      };

      // حساب إجمالي سيولة السوق بالجنيه المصري مع منع المجاميع الجزئية للـ Watchlist من طمس سيولة السوق الكلية
      let scannedSum = 0;
      let activeValCount = 0;
      for (const s of stocks) {
        const vt = Number(s.valueTraded) || 0;
        if (vt > 0) {
          scannedSum += vt;
          activeValCount++;
        }
      }
      if (scannedSum > 0 && activeValCount >= 25) {
        const shouldReplacePartial = MarketLiquidityTracker.activeValCount < 25;
        if (shouldReplacePartial || scannedSum >= MarketLiquidityTracker.totalValueTraded) {
          MarketLiquidityTracker.totalValueTraded = scannedSum;
          MarketLiquidityTracker.activeValCount = activeValCount;
          MarketLiquidityTracker.sessionDate = getCairoNow().dateStr;
          MarketLiquidityTracker.lastUpdated = Date.now();
        }
      }
      const trackerLiq = MarketLiquidityTracker.getLiquidity();
      const marketLiquidity = activeValCount >= 25 ? Math.max(trackerLiq, scannedSum) : (trackerLiq || scannedSum);
      highlightCards.marketLiquidity = marketLiquidity;

      const marketStatus = await HalanBrokerage.getMarketStatus();
      const fullPayload = {
        highlightCards,
        stocks,
        sectors,
        top10: { gainers, losers, byVolume, byValue },
        marketStatus,
        marketLiquidity,
        dataFreshness: {
          receivedAt: Date.now(),
          status: hasLiveRows ? 'LIVE' : 'YOUNIT_FALLBACK'
        }
      };
      if (stocks.length > 0) {
        global._stocksLastGoodPayload = fullPayload;
      }
      global._stocksApiCache = { at: Date.now(), payload: fullPayload };
      return fullPayload;
        })().finally(() => {
          global._stocksInFlight = null;
        });
      }
      const outPayload = await global._stocksInFlight;
      sendJsonResponse(req, res, 200, outPayload);
    } catch (err) {
      if (global._stocksLastGoodPayload) {
        sendJsonResponse(req, res, 200, refreshStocksPayloadRealtime(global._stocksLastGoodPayload));
        return;
      }
      sendJsonResponse(req, res, 200, {
        highlightCards: { egx30: { price: 0, change: 0 }, egx70: { price: 0, change: 0 }, egx100: { price: 0, change: 0 }, gold: { price21: 0, price24: 0, ounceUsd: 0, change: 0 }, usd: { price: 0, change: 0 }, marketLiquidity: MarketLiquidityTracker.getLiquidity() || 0 },
        stocks: [],
        sectors: [],
        top10: { gainers: [], losers: [], byVolume: [], byValue: [] },
        marketStatus: { isOpen: false, statusText: '' },
        marketLiquidity: MarketLiquidityTracker.getLiquidity() || 0,
        dataFreshness: { receivedAt: Date.now(), status: 'DEGRADED', error: err.message }
      });
    }
    return;
  }

  // API 1.5: قاموس السوق الموحد الكامل (جميع الـ 545 شركة بالأسماء العربية والقطاعات والترقيم الدولي)
  if (pathname === '/api/stocks/dictionary') {
    const dictItems = [];
    if (typeof YounitEngine !== 'undefined' && YounitEngine.symbolToMeta) {
      for (const [sym, meta] of YounitEngine.symbolToMeta.entries()) {
        if (!meta) continue;
        const cleanSym = cleanEgxSymbol(sym);
        const isCatA = Boolean(meta.allowIntraDay || EGX30_SYMBOLS.has(cleanSym));
        const isCatB = Boolean(meta.allowTPlus1 || EGX70_SYMBOLS.has(cleanSym));
        const settlement = isCatA ? 'T0' : (isCatB ? 'T1' : 'T2');
        const nameAr = meta.nameAr || (/[\u0600-\u06FF]/.test(meta.name || '') ? meta.name : null);
        const nameEn = meta.nameEn || (!/[\u0600-\u06FF]/.test(meta.name || '') ? meta.name : cleanSym);
        dictItems.push({
          symbol: cleanSym,
          cleanSymbol: cleanSym,
          isin: meta.isin || '',
          nameAr: nameAr || nameEn || cleanSym,
          nameEn: nameEn || cleanSym,
          name: nameAr || nameEn || cleanSym,
          sector: resolveOfficialSector(cleanSym, meta.sector || ''),
          settlement,
          tvSymbol: meta.tvSymbol || `EGX:${cleanSym}`,
          logoid: meta.logoid || '',
          logoUrl: meta.logoid ? `https://s3-symbol-logo.tradingview.com/${meta.logoid}.svg` : '',
          lastPrice: Number(meta.lastPrice || 0),
          minPrice: Number(meta.minPrice || 0),
          maxPrice: Number(meta.maxPrice || 0),
          isEgx30: EGX30_SYMBOLS.has(cleanSym),
          isEgx70: EGX70_SYMBOLS.has(cleanSym),
          isEgx33: EGX33_SYMBOLS.has(cleanSym),
          price: Number(meta.lastPrice || 0)
        });
      }
    }
    sendJsonResponse(req, res, 200, {
      success: true,
      count: dictItems.length,
      stocks: dictItems
    });
    return;
  }

  // API 2: بيانات الشموع التاريخية بصيغة JSON للشارت بدون قيود والمؤشرات الفنية
  if (pathname === '/api/candles') {
    const symbol = reqUrl.searchParams.get('symbol') || 'COMI';
    const interval = reqUrl.searchParams.get('interval') || 'D';
    const rawCount = parseInt(reqUrl.searchParams.get('count') || '300', 10);
    const count = (Number.isFinite(rawCount) && rawCount > 0) ? Math.min(rawCount, 2000) : 300;
    const isSessionTrend = (interval === 'SESSION');
    const fetchInterval = isSessionTrend ? '1' : interval;
    const fetchCount = isSessionTrend ? 400 : count;

    try {
      let candles = [];
      let staleAt = 0;
      if (fetchInterval === 'D' && !isIndexSymbol(symbol) && !isGlobalOrForexSymbol(symbol)) {
        const localDaily = HistoricalStore.getDailyCandles(symbol, fetchCount);
        if (localDaily && localDaily.length >= 30) {
          const tvTask = fetchTradingViewCandles(symbol, fetchInterval, fetchCount, true).catch(() => []);
          tvTask.then((fresh) => {
            if (Array.isArray(fresh) && fresh.length > 0) {
              try { HistoricalStore.upsertDailyCandles(symbol, fresh); } catch (_) {}
            }
          }).catch(() => {});
          const racedTv = await Promise.race([tvTask, new Promise((resolve) => setTimeout(() => resolve([]), 900))]);
          if (racedTv && racedTv._staleFallbackAt) staleAt = racedTv._staleFallbackAt;
          candles = HistoricalStore.mergeWithLiveCandles(symbol, racedTv || [], fetchCount);
        } else {
          candles = await fetchTradingViewCandles(symbol, fetchInterval, fetchCount, true);
          if (!candles || !candles.length) {
            candles = await fetchTradingViewCandles(symbol, fetchInterval, fetchCount, true).catch(() => []);
          }
          staleAt = candles && candles._staleFallbackAt ? candles._staleFallbackAt : 0;
          candles = HistoricalStore.mergeWithLiveCandles(symbol, candles, fetchCount);
        }
      } else {
        candles = await fetchTradingViewCandles(symbol, fetchInterval, fetchCount, true);
        if (!candles || !candles.length) {
          // إعادة محاولة سريعة بأولوية قصوى في حال انقطاع مؤقت
          candles = await fetchTradingViewCandles(symbol, fetchInterval, fetchCount, true).catch(() => []);
        }
        // دمج بيانات وصفقات حالا اللحظية الحية وشموع المزاد لكسر تأخير الـ 15 دقيقة
        staleAt = candles && candles._staleFallbackAt ? candles._staleFallbackAt : 0;
      }
      candles = await enrichCandlesWithHalanRealtime(symbol, fetchInterval, candles);
      if (isSessionTrend && Array.isArray(candles) && candles.length > 0) {
        const lastDateStr = fastCairoParts(Number(candles[candles.length - 1].time)).dateStr;
        candles = candles.filter(c => fastCairoParts(Number(c.time)).dateStr === lastDateStr);
      }
      const lastC = candles.length ? candles[candles.length - 1] : null;
      const sessionRefPrice = (isSessionTrend && candles.length > 0) ? Number(candles[0].open || candles[0].close || 0) : 0;
      const isStale = Boolean(staleAt > 0);
      const ageMs = staleAt > 0 ? Math.max(0, Date.now() - staleAt) : 0;
      sendJsonResponse(req, res, 200, {
        symbol,
        interval,
        count: candles.length,
        candles,
        ...(isSessionTrend && sessionRefPrice > 0 ? { sessionRefPrice } : {}),
        dataFreshness: {
          latestPrice: lastC ? lastC.close : 0,
          eventTime: lastC ? lastC.time * 1000 : 0,
          receivedAt: Date.now(),
          ageMs,
          isStale,
          status: isStale ? 'STALE' : (isEgxMarketActiveNow() ? 'LIVE' : 'CLOSED_SNAPSHOT')
        }
      });
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // API 3: تحميل الشموع كملف إكسيل CSV مع تحديد المدة
  if (pathname === '/api/export-candles') {
    if (!isDryRunMode()) {
      const rl = checkApiRateLimit(getClientIp(req), 'export', 20, 60000);
      if (rl.blocked) {
        sendJsonResponse(req, res, 429, { success: false, error: `تجاوزت الحد المسموح — حاول بعد ${rl.remainingSec} ثانية` });
        return;
      }
      if (!requirePinAuth(req, res)) return;
    }
    const symbol = reqUrl.searchParams.get('symbol') || 'COMI';
    const interval = reqUrl.searchParams.get('interval') || 'D';
    const duration = reqUrl.searchParams.get('duration') || 'all'; // 'session', '1w', '1m', '3m', '6m', '1y', 'max', 'custom'
    let candleCount = 300;

    let durationLabel = 'أقصى مدة';
    if (duration === 'session') {
      candleCount = 350;
      durationLabel = 'أخر جلسة';
    } else if (duration === '1w') {
      candleCount = (interval === 'D' || interval === 'W') ? 5 : 250;
      durationLabel = 'أسبوع';
    } else if (duration === '1m') {
      candleCount = (interval === 'D') ? 22 : 450;
      durationLabel = 'شهر';
    } else if (duration === '3m') {
      candleCount = (interval === 'D') ? 66 : 700;
      durationLabel = '3 أشهر';
    } else if (duration === '6m') {
      candleCount = (interval === 'D') ? 132 : 1000;
      durationLabel = '6 أشهر';
    } else if (duration === '1y') {
      candleCount = (interval === 'D') ? 250 : 1500;
      durationLabel = 'سنة';
    } else if (duration === 'max' || duration === 'all') {
      candleCount = 1800;
      durationLabel = 'أقصى مدة متاحة';
    } else if (duration === 'custom') {
      const rawCustomCount = parseInt(reqUrl.searchParams.get('count') || '300', 10);
      const validCustom = (Number.isFinite(rawCustomCount) && rawCustomCount > 0) ? rawCustomCount : 300;
      candleCount = Math.min(2500, Math.max(10, validCustom));
      durationLabel = `${candleCount} شمعة`;
    }

    try {
      const isExportSession = (interval === 'SESSION');
      const exportInterval = isExportSession ? '1' : interval;
      let candles = await fetchTradingViewCandles(symbol, exportInterval, candleCount);
      candles = await enrichCandlesWithHalanRealtime(symbol, exportInterval, candles);

      // تدقيق فلترة "آخر جلسة": استخراج شموع تاريخ آخر جلسة تداول فقط بدقة بتوقيت القاهرة
      if ((duration === 'session' || isExportSession) && candles.length > 0) {
        const lastCandle = candles[candles.length - 1];
        const lastDate = lastCandle.dateStr
          ? lastCandle.dateStr.slice(0, 10)
          : TV_CAIRO_FORMATTER.format(new Date(Number(lastCandle.time) * 1000)).slice(0, 10);
        if (lastDate) {
          candles = candles.filter(c => {
            const dStr = c.dateStr ? c.dateStr.slice(0, 10) : TV_CAIRO_FORMATTER.format(new Date(Number(c.time) * 1000)).slice(0, 10);
            return dStr === lastDate;
          });
          durationLabel = `أخر جلسة (${lastDate})`;
        }
      }

      const csvData = generateCandlesCSV(symbol, interval, durationLabel, candles);
      const safeCsvName = `EGX_${symbol}_${interval}_${duration}.csv`.replace(/[^A-Za-z0-9._-]/g, '_');

      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${safeCsvName}"`
      });
      res.end(csvData);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Error generating CSV: ' + err.message);
    }
    return;
  }

  // API 4: قاعدة بيانات المفضلة المشتركة بين الموبايل والكمبيوتر (Watchlist Shared DB) والتزامن اللحظي الفائق
  const WATCHLIST_FILE = path.join(getDataDir(), 'watchlist.json');
  if (pathname === '/api/watchlist/version') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'X-Watchlist-Version': String(WatchlistAutoTracker.version || 0)
    });
    res.end(JSON.stringify({
      version: WatchlistAutoTracker.version || 0,
      count: WatchlistAutoTracker.activeSymbols.size
    }));
    return;
  }

  if (pathname === '/api/watchlist') {
    if (!global._watchlistJsonCache) global._watchlistJsonCache = { path: null, json: null };
    if (req.method === 'GET') {
      const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'X-Watchlist-Version': String(WatchlistAutoTracker.version || 0),
        'ETag': `"${WatchlistAutoTracker.version || 0}"`
      };
      if (global._watchlistJsonCache.path === WATCHLIST_FILE && global._watchlistJsonCache.json !== null) {
        res.writeHead(200, headers);
        res.end(global._watchlistJsonCache.json);
        return;
      }
      if (fs.existsSync(WATCHLIST_FILE)) {
        try {
          const content = fs.readFileSync(WATCHLIST_FILE, 'utf8');
          global._watchlistJsonCache = { path: WATCHLIST_FILE, json: content };
          res.writeHead(200, headers);
          res.end(content);
          return;
        } catch (e) {}
      }
      global._watchlistJsonCache = { path: WATCHLIST_FILE, json: '[]' };
      res.writeHead(200, headers);
      res.end('[]');
      return;
    } else if (req.method === 'POST') {
      if (!requirePinAuth(req, res)) return;
      try {
        const parsed = await readJsonBody(req, 65536);
        const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.symbols) ? parsed.symbols : null);
        if (Array.isArray(list)) {
          const cleanList = WatchlistAutoTracker.extractCleanSymbols(list);
          const serialized = JSON.stringify(cleanList, null, 2);
          try {
            const dir = getDataDir();
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(WATCHLIST_FILE, serialized, 'utf8');
            global._watchlistJsonCache = { path: WATCHLIST_FILE, json: serialized };
          } catch (e) {}
          const syncRes = WatchlistAutoTracker.syncFromList(cleanList, true);
          const currentVer = WatchlistAutoTracker.version || Date.now();
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'X-Watchlist-Version': String(currentVer),
            'ETag': `"${currentVer}"`
          });
          res.end(JSON.stringify({
            success: true,
            count: cleanList.length,
            version: currentVer,
            trackedSymbols: syncRes.activeSymbols,
            added: syncRes.added,
            removed: syncRes.removed
          }));
          return;
        }
      } catch (e) {}
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid payload' }));
      return;
    }
  }

  // التحقق من صلاحية التوكن المحفوظ (Session Token Check)
  if (pathname === '/api/verify-token') {
    const authHeader = req.headers['authorization'] || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    const correctPin = getAppPin();
    if (token && verifySessionToken(token, correctPin)) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true, valid: true }));
    } else {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, valid: false, error: 'غير مصرح - يلزم إدخال الرقم السري' }));
    }
    return;
  }

  if (pathname === '/api/verify-pin' && req.method === 'POST') {
    const clientIp = getClientIp(req);
    const limitStatus = checkPinRateLimit(clientIp);
    if (limitStatus.blocked) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: `تم حظر المحاولات مؤقتاً لأسباب أمنية — حاول بعد ${limitStatus.remainingSec} ثانية` }));
      return;
    }
    try {
      const { pin } = await readJsonBody(req, 16384);
      const inputPin = normalizeDigits(pin);
      const correctPin = getAppPin();
      if (inputPin && safeSecretEqual(inputPin, correctPin)) {
        clearPinFailures(clientIp);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true, token: issueSessionToken(correctPin) }));
        return;
      }
    } catch (e) {}
    recordPinFailure(clientIp);
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ success: false, error: 'الرقم السري غير صحيح' }));
    return;
  }

  // API 6: تغيير الرقم السري من قبل المستخدم (محمي بتحقق التوكن وحد المحاولات)
  if (pathname === '/api/change-pin' && req.method === 'POST') {
    if (!requirePinAuth(req, res)) return;
    const clientIp = getClientIp(req);
    const limitStatus = checkPinRateLimit(clientIp);
    if (limitStatus.blocked) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: `تم حظر المحاولات مؤقتاً لأسباب أمنية — حاول بعد ${limitStatus.remainingSec} ثانية` }));
      return;
    }
    try {
      const { oldPin, newPin } = await readJsonBody(req, 16384);
      const inputOld = normalizeDigits(oldPin);
      const inputNew = normalizeDigits(newPin);
      const currentPin = getAppPin();

      if (!safeSecretEqual(inputOld, currentPin)) {
        recordPinFailure(clientIp);
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: 'الرقم السري الحالي غير صحيح' }));
        return;
      }
      if (!inputNew || inputNew.length < 4) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: 'يجب ألا يقل الرقم الجديد عن 4 أرقام' }));
        return;
      }
      clearPinFailures(clientIp);
      fs.writeFileSync(getConfigFilePath(), JSON.stringify({ pin: inputNew }, null, 2), { encoding: 'utf8', mode: 0o600 });
      if (process.env.APP_PIN) process.env.APP_PIN = inputNew;
      if (process.env.RENDER_API_KEY && process.env.RENDER_SERVICE_ID) {
        syncRenderEnvVars({ APP_PIN: inputNew }).catch(() => {});
      }
      const newToken = issueSessionToken(inputNew);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true, token: newToken, message: 'تم تغيير الرقم السري بنجاح' }));
      return;
    } catch (e) {}
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'بيانات غير صالحة' }));
    return;
  }

  // API 7: خدمات وبيانات خادم حالا للبورصة اللحظية (Halan Real-Time Endpoints)
  if (pathname === '/api/halan/status') {
    try {
      const status = await HalanBrokerage.getMarketStatus();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(status));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // API 7.1: التغذية اللحظية الفورية للسهم المفتوح (Live Feed: Quote + Best Bid/Ask)
  if (pathname === '/api/halan/live-feed') {
    const symbol = reqUrl.searchParams.get('symbol') || 'COMI';
    try {
      const clean = HalanBrokerage.cleanSymbol(symbol);

      if (isIndexSymbol(clean)) {
        const quote = await getLiveIndexQuote(clean);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          symbol: clean,
          isIndex: true,
          price: quote ? quote.price : 0,
          quote: quote ? {
            lastTradePrice: quote.price,
            changePct: quote.change,
            changeAbs: quote.changeAbs,
            cumVolume: quote.volume,
            highPrice: quote.price,
            lowPrice: quote.price
          } : null,
          bbo: null
        }));
        return;
      }

      if (isGlobalOrForexSymbol(clean)) {
        const globalQ = TVLiveStream.getQuote(clean);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          symbol: clean,
          isGlobal: true,
          price: globalQ ? globalQ.price : 0,
          quote: globalQ ? {
            lastTradePrice: globalQ.price,
            changePct: globalQ.changePct,
            changeAbs: globalQ.changeAbs,
            cumVolume: globalQ.volume || 0,
            highPrice: globalQ.price,
            lowPrice: globalQ.price
          } : null,
          bbo: null
        }));
        return;
      }

      const isin = await HalanBrokerage.resolveIsin(symbol);
      // 1. الأولوية الأولى لـ Younit Live Stream (قناة sy{SymbolID} بسرعة 0ms وبدون أي تأخير)
      let younitSummary = null;
      if (YounitEngine.isTokenValid() && YounitEngine.lsConnected) {
        YounitEngine.ensureSubscribed(clean).catch(() => false);
        const ys = YounitEngine.summaryBySymbol.get(clean);
        if (ys && ys.price > 0) younitSummary = ys;
      }

      const hasYounitBBO = Boolean(younitSummary && younitSummary.bestBid > 0 && younitSummary.bestAsk > 0);
      const [halanQuote, bbo] = await Promise.all([
        younitSummary ? Promise.resolve(null) : HalanBrokerage.getSharedQuote(isin, 1200, 3500),
        hasYounitBBO ? Promise.resolve(null) : HalanBrokerage.getSharedBBO(isin, 1200, 3000)
      ]);

      const quote = younitSummary ? {
        lastTradePrice: younitSummary.price,
        highPrice: younitSummary.high,
        lowPrice: younitSummary.low,
        cumVolume: younitSummary.volume,
        cumTradeValue: younitSummary.value,
        changePct: younitSummary.changePct,
        source: "YOUNIT_LIVE"
      } : halanQuote;

      // السعر اللحظي الرسمي المنفذ الحقيقي فقط - منع السقوط على عروض وطلبات الشراء العادية
      let lastPrice = (quote && quote.lastTradePrice > 0) ? Number(quote.lastTradePrice) : null;
      if (!lastPrice && isin && HalanBrokerage.lastKnownPrice[isin]) {
        lastPrice = HalanBrokerage.lastKnownPrice[isin];
      } else if (lastPrice && isin) {
        HalanBrokerage.lastKnownPrice[isin] = lastPrice;
      }

      if (quote && quote.cumTradeValue > 0 && isin) {
        HalanBrokerage.stockTradeValues[isin] = Number(quote.cumTradeValue);
      }
      const liveLiq = MarketLiquidityTracker.getLiquidity();

      const bestBid = (younitSummary && younitSummary.bestBid > 0) ? younitSummary.bestBid : ((bbo && bbo.hasBid) ? Number(bbo.bestBid) : 0);
      const bestAsk = (younitSummary && younitSummary.bestAsk > 0) ? younitSummary.bestAsk : ((bbo && bbo.hasAsk) ? Number(bbo.bestAsk) : 0);
      const lfDec = getDepthPricePrecision(bestBid || bestAsk || lastPrice);
      const spread = (bestBid > 0 && bestAsk > 0) ? Number((bestAsk - bestBid).toFixed(lfDec)) : 0;
      const spreadPct = (bestBid > 0 && spread > 0) ? Number(((spread / bestBid) * 100).toFixed(2)) : 0;

      const quoteSource = younitSummary ? 'YOUNIT_LIVE' : (halanQuote ? 'HALAN_V39' : 'LAST_KNOWN_CACHE');
      const quoteAgeMs = younitSummary
        ? Math.max(0, Date.now() - Number(younitSummary.updatedAt || Date.now()))
        : ((isin && HalanBrokerage.rawQuoteCache[isin]?.fetchedAt) ? Math.max(0, Date.now() - HalanBrokerage.rawQuoteCache[isin].fetchedAt) : 0);
      const isLiveStale = Boolean(!younitSummary && !halanQuote && isEgxMarketActiveNow() && lastPrice > 0);

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        success: true,
        symbol: clean,
        isin,
        price: lastPrice,
        quote: quote || null,
        bestBid,
        bestAsk,
        spread,
        spreadPct,
        marketLiquidity: liveLiq,
        serverTime: Date.now(),
        dataFreshness: {
          receivedAt: Date.now(),
          ageMs: quoteAgeMs,
          isStale: isLiveStale,
          source: quoteSource,
          status: isLiveStale ? 'STALE' : (isEgxMarketActiveNow() ? 'LIVE' : 'CLOSED_SNAPSHOT')
        }
      }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  if (pathname === '/api/halan/quote') {
    const symbol = reqUrl.searchParams.get('symbol') || 'COMI';
    try {
      const clean = HalanBrokerage.cleanSymbol(symbol);
      if (isIndexSymbol(clean)) {
        const quote = await getLiveIndexQuote(clean);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true, symbol: clean, isIndex: true, quote }));
        return;
      }
      const isin = await HalanBrokerage.resolveIsin(symbol);
      if (YounitEngine.isTokenValid() && YounitEngine.lsConnected) {
        await YounitEngine.ensureSubscribed(clean).catch(() => false);
      }
      const quote = YounitEngine.getLiveQuote(clean) || await HalanBrokerage.getSharedQuote(isin, 1500, 4000);
      sendJsonResponse(req, res, 200, { success: true, symbol: clean, isin, source: quote?.source || 'HALAN_V39', quote });
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (pathname === '/api/halan/depth') {
    const symbol = reqUrl.searchParams.get('symbol') || 'COMI';
    let isin = null;
    try {
      const clean = HalanBrokerage.cleanSymbol(symbol);
      if (isIndexSymbol(clean) || isGlobalOrForexSymbol(clean)) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          symbol: clean,
          isIndex: isIndexSymbol(clean),
          isGlobal: isGlobalOrForexSymbol(clean),
          bestBid: 0,
          bestAsk: 0,
          spread: 0,
          spreadPct: 0,
          bids: [],
          asks: [],
          totalBidQty: 0,
          totalAskQty: 0,
          iep: {}
        }));
        return;
      }
      isin = await HalanBrokerage.resolveIsin(symbol);
      const cleanSym = HalanBrokerage.cleanSymbol(symbol);
      RealtimeSymbolHub.markActiveSymbol(cleanSym, isin);
      const nowMs = Date.now();
      const marketActiveNow = isEgxMarketActiveNow(nowMs);
      const maxSvrTtlMs = marketActiveNow ? 3500 : 45000;
      const cachedDepthEntry = isin ? HalanBrokerage.depthCache[isin] : null;
      if (cachedDepthEntry && cachedDepthEntry.data && !cachedDepthEntry.data.isBboOnly && (nowMs - cachedDepthEntry.cachedAt < maxSvrTtlMs)) {
        const fastData = reconcileDepthPayload({ ...cachedDepthEntry.data }, cleanSym);
        const ramFast = SessionRamStore.stocks.get(cleanSym);
        if (ramFast && ramFast.orderFlow) fastData.orderFlow = ramFast.orderFlow;
        const fastAgeMs = Math.max(0, nowMs - Number(cachedDepthEntry.cachedAt || nowMs));
        fastData.dataFreshness = {
          receivedAt: nowMs,
          ageMs: fastAgeMs,
          isStale: false,
          source: fastData.hybridSource === 'YOUNIT_L1_HALAN_L2' ? 'HYBRID_YOUNIT_L1_HALAN_L2' : 'HALAN_DEPTH_FAST',
          status: marketActiveNow ? 'LIVE' : 'CLOSED_SNAPSHOT'
        };
        if (marketActiveNow && fastAgeMs >= 2200 && !isDryRunMode()) {
          RealtimeSymbolHub.refreshAndPushDepth(cleanSym, isin).catch(() => {});
        }
        sendJsonResponse(req, res, 200, fastData);
        return;
      }

      const payload = await fetchAndBuildAccurateDepth(cleanSym, isin);
      const depthCachedAt = (isin && HalanBrokerage.depthCache[isin]?.cachedAt) || Date.now();
      const depthAgeMs = Math.max(0, Date.now() - depthCachedAt);
      const depthIsStale = Boolean(marketActiveNow && depthAgeMs > 15000);
      sendJsonResponse(req, res, 200, {
        ...payload,
        dataFreshness: {
          receivedAt: Date.now(),
          ageMs: depthAgeMs,
          isStale: depthIsStale,
          source: payload?.isBboOnly ? 'YOUNIT_BBO_FALLBACK' : (payload?.hybridSource === 'YOUNIT_L1_HALAN_L2' ? 'HYBRID_YOUNIT_L1_HALAN_L2' : 'HALAN_DEPTH'),
          status: depthIsStale ? 'STALE' : (marketActiveNow ? 'LIVE' : 'CLOSED_SNAPSHOT')
        }
      });
    } catch (e) {
      if (isin && HalanBrokerage.depthCache[isin]) {
        const staleAgeMs = Math.max(0, Date.now() - Number(HalanBrokerage.depthCache[isin].cachedAt || Date.now()));
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          ...HalanBrokerage.depthCache[isin].data,
          dataFreshness: {
            receivedAt: Date.now(),
            ageMs: staleAgeMs,
            isStale: isEgxMarketActiveNow(),
            source: 'DEPTH_CACHE_FALLBACK',
            status: isEgxMarketActiveNow() ? 'STALE' : 'CLOSED_SNAPSHOT'
          }
        }));
        return;
      }
      const cleanSym = HalanBrokerage.cleanSymbol(symbol);
      const ySum = (typeof YounitEngine !== 'undefined' && YounitEngine.summaryBySymbol) ? YounitEngine.summaryBySymbol.get(cleanSym) : null;
      if (ySum && (ySum.bestBid > 0 || ySum.bestAsk > 0)) {
        const spread = (ySum.bestBid && ySum.bestAsk) ? Number((ySum.bestAsk - ySum.bestBid).toFixed(2)) : 0;
        const spreadPct = (ySum.bestBid && spread) ? Number(((spread / ySum.bestBid) * 100).toFixed(2)) : 0;
        const yPayload = {
          success: true,
          symbol: cleanSym,
          isin: isin || '',
          isBboOnly: true,
          bestBid: ySum.bestBid || 0,
          bestAsk: ySum.bestAsk || 0,
          spread,
          spreadPct,
          totalBidQty: ySum.bidVol || 0,
          totalAskQty: ySum.askVol || 0,
          aggBids: ySum.bestBid ? [{ price: ySum.bestBid, qty: ySum.bidVol || 0, count: 1, ordersCount: 1 }] : [],
          aggAsks: ySum.bestAsk ? [{ price: ySum.bestAsk, qty: ySum.askVol || 0, count: 1, ordersCount: 1 }] : [],
          rawBids: ySum.bestBid ? [{ price: ySum.bestBid, qty: ySum.bidVol || 0, orderNumber: 'BBO_BID' }] : [],
          rawAsks: ySum.bestAsk ? [{ price: ySum.bestAsk, qty: ySum.askVol || 0, orderNumber: 'BBO_ASK' }] : [],
          iep: ySum.iep ? { iepPrice: ySum.iep, iepVolume: ySum.iepVol || 0, iep: ySum.iep, iepVol: ySum.iepVol || 0 } : {},
          dataFreshness: {
            receivedAt: Date.now(),
            ageMs: 0,
            isStale: false,
            source: 'YOUNIT_BBO_FALLBACK',
            status: isEgxMarketActiveNow() ? 'LIVE' : 'CLOSED_SNAPSHOT'
          }
        };
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(yPayload));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        success: true,
        symbol: HalanBrokerage.cleanSymbol(symbol),
        isin: isin || '',
        bestBid: 0,
        bestAsk: 0,
        spread: 0,
        spreadPct: 0,
        totalBidQty: 0,
        totalAskQty: 0,
        aggBids: [],
        aggAsks: [],
        rawBids: [],
        rawAsks: [],
        iep: {}
      }));
    }
    return;
  }

  // API 7.4: بث مباشر فائق السرعة لأسعار قائمة المراقبة المفضلة (MDF Watchlist Live Quotes)
  if (pathname === '/api/halan/watchlist-quotes') {
    const rawSymbols = (reqUrl.searchParams.get('symbols') || '').split(',').map(s => s.trim()).filter(Boolean);
    if (rawSymbols.length > 0) WatchlistAutoTracker.seedFromBrowserIfEmpty(rawSymbols);
    try {
      const quotes = {};
      const now = Date.now();
      if (YounitEngine.isTokenValid() && YounitEngine.lsConnected && typeof YounitEngine.subscribeMarketQuotes === 'function') {
        const quoteTargets = rawSymbols.slice(0, 30)
          .map(s => HalanBrokerage.cleanSymbol(s))
          .filter(c => c && !isIndexSymbol(c) && !isGlobalOrForexSymbol(c) && !YounitEngine.subscriptions.has(c));
        if (quoteTargets.length > 0) YounitEngine.subscribeMarketQuotes(quoteTargets);
      }

      await Promise.all(rawSymbols.slice(0, 30).map(async (rawSym) => {
        try {
          const clean = HalanBrokerage.cleanSymbol(rawSym);

          if (isIndexSymbol(clean)) {
            const idxQ = TVLiveStream.getQuote(clean);
            if (idxQ && idxQ.price > 0) {
              quotes[clean] = {
                symbol: clean,
                price: idxQ.price,
                lastTradePrice: idxQ.price,
                changePct: idxQ.changePct || 0,
                changeAbs: idxQ.changeAbs || 0,
                volume: idxQ.volume || 0
              };
            }
            return;
          }

          if (isGlobalOrForexSymbol(clean)) {
            const globQ = TVLiveStream.getQuote(clean);
            if (globQ && globQ.price > 0) {
              quotes[clean] = {
                symbol: clean,
                price: globQ.price,
                lastTradePrice: globQ.price,
                changePct: globQ.changePct || 0,
                changeAbs: globQ.changeAbs || 0,
                volume: globQ.volume || 0
              };
            }
            return;
          }

          if (YounitEngine.isTokenValid() && YounitEngine.lsConnected) {
            const yq = YounitEngine.getLiveQuote(clean);
            if (yq && yq.lastTradePrice > 0) {
              quotes[clean] = {
                symbol: clean,
                price: yq.lastTradePrice,
                lastTradePrice: yq.lastTradePrice,
                changePct: yq.changePct || 0,
                changeAbs: 0,
                high: yq.highPrice || null,
                low: yq.lowPrice || null,
                volume: yq.cumVolume || 0,
                valueTraded: yq.cumTradeValue || 0,
                source: 'YOUNIT_LIVE'
              };
              return;
            }
          }

          const isin = await HalanBrokerage.resolveIsin(clean);
          if (!isin) return;

          if (HalanBrokerage.watchlistQuotesCache[isin] && (now - HalanBrokerage.watchlistQuotesCache[isin].cachedAt < 2500)) {
            quotes[clean] = HalanBrokerage.watchlistQuotesCache[isin].data;
            return;
          }

          const quote = await HalanBrokerage.getSharedQuote(isin, 2200, 3500);
          if (quote) {
            const lastP = Number(quote.lastTradePrice || quote.closePrice || 0);
            const refP = Number(quote.refPrice || 0);
            let chgPct = 0;
            let chgAbs = 0;
            if (refP > 0 && lastP > 0) {
              chgAbs = Number((lastP - refP).toFixed(2));
              chgPct = Number(((chgAbs / refP) * 100).toFixed(2));
            }
            if (quote.cumTradeValue > 0) {
              HalanBrokerage.stockTradeValues[isin] = Number(quote.cumTradeValue);
            }
            const qData = {
              symbol: clean,
              isin,
              price: lastP,
              lastTradePrice: lastP,
              changePct: chgPct,
              changeAbs: chgAbs,
              high: quote.highPrice || null,
              low: quote.lowPrice || null,
              volume: quote.cumVolume || 0,
              valueTraded: quote.cumTradeValue || 0,
              refPrice: refP
            };
            HalanBrokerage.watchlistQuotesCache[isin] = { data: qData, cachedAt: now };
            if (lastP > 0) HalanBrokerage.lastKnownPrice[isin] = lastP;
            quotes[clean] = qData;
          }
        } catch (e) {}
      }));

      const liveLiq = MarketLiquidityTracker.getLiquidity();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true, quotes, marketLiquidity: liveLiq }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  if (pathname === '/api/halan/trades') {
    const symbol = reqUrl.searchParams.get('symbol') || 'COMI';
    try {
      const clean = HalanBrokerage.cleanSymbol(symbol);
      if (isIndexSymbol(clean) || isGlobalOrForexSymbol(clean)) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          symbol: clean,
          isIndex: isIndexSymbol(clean),
          isGlobal: isGlobalOrForexSymbol(clean),
          totalTrades: 0,
          trades: []
        }));
        return;
      }
      const reqLimit = parseInt(reqUrl.searchParams.get('limit') || '0', 10);
      const isin = await HalanBrokerage.resolveIsin(clean);
      const hybrid = await YounitEngine.getTradesWithFailover(clean, isin, () => HalanBrokerage.getTrades(isin, clean));

      // أثناء بث Younit الحقيقي، نؤجل تحديث رادار التدفق الثقيل (15-25MB) بـ concurrency=1 حتى لا يزاحم تحميل الشارت والعمق على Render
      if (hybrid.source === 'YOUNIT_LIVE' && isin && !isDryRunMode()) {
        const ramEntry = SessionRamStore.stocks.get(clean);
        const hasFlowToday = Boolean(ramEntry?.orderFlow && ramEntry.orderFlow.updatedAt);
        const ofAge = hasFlowToday ? (Date.now() - ramEntry.orderFlow.updatedAt) : Infinity;
        const mktActiveForFlow = isEgxMarketActiveNow();
        const needsBgFlow = mktActiveForFlow ? (!hasFlowToday || ofAge > 90000) : !hasFlowToday;
        global._bgOrderFlowInFlight = global._bgOrderFlowInFlight || 0;
        if (needsBgFlow && global._bgOrderFlowInFlight < 1 && !global._deferredOrderFlowPending?.has(clean)) {
          global._deferredOrderFlowPending = global._deferredOrderFlowPending || new Set();
          global._deferredOrderFlowPending.add(clean);
          const ofTimer = setTimeout(() => {
            global._deferredOrderFlowPending.delete(clean);
            const stillViewing = RealtimeSymbolHub.hasClients(clean) || RealtimeSymbolHub.activeDepthSymbols.has(clean);
            if (!stillViewing || (global._bgOrderFlowInFlight || 0) >= 1) return;
            global._bgOrderFlowInFlight += 1;
            HalanBrokerage.getTrades(isin, clean, { orderFlowOnly: true })
              .then(() => {
                if (RealtimeSymbolHub.hasClients(clean) && HalanBrokerage.depthCache[isin]?.data) {
                  const flowEntry = SessionRamStore.stocks.get(clean);
                  const enrichedDepth = reconcileDepthPayload({ ...HalanBrokerage.depthCache[isin].data }, clean);
                  if (flowEntry && flowEntry.orderFlow) enrichedDepth.orderFlow = flowEntry.orderFlow;
                  RealtimeSymbolHub.broadcast(clean, 'depth', {
                    ...enrichedDepth,
                    dataFreshness: {
                      receivedAt: Date.now(),
                      ageMs: Math.max(0, Date.now() - Number(HalanBrokerage.depthCache[isin]?.cachedAt || Date.now())),
                      isStale: false,
                      source: 'HALAN_DEPTH_STREAM',
                      status: isEgxMarketActiveNow() ? 'LIVE' : 'CLOSED_SNAPSHOT'
                    }
                  });
                }
              })
              .catch(() => {})
              .finally(() => { global._bgOrderFlowInFlight = Math.max(0, (global._bgOrderFlowInFlight || 1) - 1); });
          }, 2500);
          if (ofTimer.unref) ofTimer.unref();
        }
      }

      const allTrades = Array.isArray(hybrid.trades) ? hybrid.trades : [];
      const outTrades = (reqLimit > 0 && allTrades.length > reqLimit)
        ? allTrades.slice(0, Math.min(6000, reqLimit))
        : allTrades;
      const totalTrades = Math.max(Number(hybrid.totalTrades || 0), allTrades.length);
      const latestTradeAt = allTrades.length ? Number(allTrades[0].time || 0) : 0;
      const tradesAgeMs = latestTradeAt > 0 ? Math.max(0, Date.now() - latestTradeAt) : 0;
      const tradesStale = Boolean(hybrid.source !== 'YOUNIT_LIVE' && isEgxMarketActiveNow() && isin && HalanBrokerage.tradesCache[isin] && (Date.now() - Number(HalanBrokerage.tradesCache[isin].lastFetched || 0) > 20000));

      sendJsonResponse(req, res, 200, {
        success: true,
        symbol: clean,
        isin,
        streamSource: hybrid.source,
        latencyMs: hybrid.latencyMs,
        fallbackReason: hybrid.fallbackReason,
        totalTrades,
        snapshotComplete: hybrid.snapshotComplete !== false,
        hasMore: allTrades.length > outTrades.length,
        trades: outTrades,
        younitStatus: YounitEngine.getStatus(),
        dataFreshness: {
          receivedAt: Date.now(),
          ageMs: tradesAgeMs,
          isStale: tradesStale,
          source: hybrid.source,
          status: tradesStale ? 'STALE' : (isEgxMarketActiveNow() ? 'LIVE' : 'CLOSED_SNAPSHOT')
        }
      });
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, trades: [], error: e.message }));
    }
    return;
  }

  if (pathname === '/api/halan/symbol-info') {
    const symbol = reqUrl.searchParams.get('symbol') || 'COMI';
    try {
      const clean = HalanBrokerage.cleanSymbol(symbol);
      if (isIndexSymbol(clean) || isGlobalOrForexSymbol(clean)) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          symbol: clean,
          isIndex: isIndexSymbol(clean),
          isGlobal: isGlobalOrForexSymbol(clean),
          isin: '',
          fundamentals: null
        }));
        return;
      }
      const isin = await HalanBrokerage.resolveIsin(clean);
      let fundamentals = (isin && HalanBrokerage.fundamentalsCache[isin] && HalanBrokerage.fundamentalsCache[isin].data) || null;
      if (!fundamentals) {
        const searchRes = await HalanBrokerage.callTool('search_symbols', { query: clean });
        if (searchRes && searchRes.items && searchRes.items.length) {
          fundamentals = searchRes.items[0];
          if (isin) HalanBrokerage.fundamentalsCache[isin] = { data: fundamentals, cachedAt: Date.now() };
        }
      }
      const cats = await HalanBrokerage.getCategories();
      const isCatA = (cats.catA && cats.catA.has(isin)) || EGX30_SYMBOLS.has(clean);
      const isCatB = cats.catB && cats.catB.has(isin);
      const settlement = isCatA ? 'T0' : (isCatB ? 'T1' : 'T2');

      const younitMeta = await YounitEngine.getTradingInfo(clean).catch(() => null);
      const finalT0 = younitMeta ? Boolean(younitMeta.allowIntraDay || isCatA) : isCatA;
      const finalT1 = younitMeta ? Boolean(younitMeta.allowTPlus1 || isCatB) : isCatB;
      const finalSettlement = finalT0 ? 'T0' : (finalT1 ? 'T1' : 'T2');

      sendJsonResponse(req, res, 200, {
        success: true,
        symbol: clean,
        isin,
        fundamentals,
        category: finalSettlement,
        settlement: finalSettlement,
        t0Eligible: finalT0,
        t1Eligible: finalT1,
        t2Eligible: !finalT0 && !finalT1,
        marginEligible: finalT0,
        minPrice: younitMeta ? younitMeta.minPrice : 0,
        maxPrice: younitMeta ? younitMeta.maxPrice : 0,
        younitSecurityId: younitMeta ? younitMeta.securityId : null
      });
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // API 8.1: فحص صلاحية توكن حالا
  if (pathname === '/api/ai/token-health') {
    if (!isDryRunMode()) {
      const rl = checkApiRateLimit(getClientIp(req), 'token-health', 20, 60000);
      if (rl.blocked) {
        sendJsonResponse(req, res, 429, { success: false, error: `تجاوزت الحد المسموح — حاول بعد ${rl.remainingSec} ثانية` });
        return;
      }
      if (!requirePinAuth(req, res)) return;
    }
    try {
      const status = await HalanBrokerage.callTool('is_market_open', {}, 5000);
      SessionRamStore.lastTokenCheck = { valid: true, checkedAt: Date.now(), error: null };
      sendJsonResponse(req, res, 200, { success: true, valid: true, status, checkedAt: SessionRamStore.lastTokenCheck.checkedAt });
    } catch (e) {
      SessionRamStore.lastTokenCheck = { valid: false, checkedAt: Date.now(), error: e.message };
      sendJsonResponse(req, res, 200, { success: false, valid: false, error: e.message, checkedAt: SessionRamStore.lastTokenCheck.checkedAt });
    }
    return;
  }

  // API 8.2: إحصائيات تدفق الأوامر ونسب التنفيذ والتلاعب للسهم
  if (pathname === '/api/ai/order-flow') {
    const symbol = HalanBrokerage.cleanSymbol(reqUrl.searchParams.get('symbol') || 'COMI');
    const entry = SessionRamStore.stocks.get(symbol);
    sendJsonResponse(req, res, 200, {
      success: true,
      symbol,
      sessionDate: SessionRamStore.sessionDate,
      orderFlow: entry ? entry.orderFlow : null,
      depthSnapshotsCount: entry ? entry.depthSnapshots.length : 0
    });
    return;
  }

// ============================================================================
// Unified Market Context, Bounded Concurrency & Single Source of Truth Evaluator
// ============================================================================
function getLiveMarketContext() {
  const tv30 = TVLiveStream.getQuote('EGX:EGX30');
  const tv70 = TVLiveStream.getQuote('EGX:EGX70EWI');
  const yIdx30 = (typeof YounitEngine !== 'undefined' && YounitEngine.indicesStats?.egx30?.value > 0) ? YounitEngine.indicesStats.egx30 : null;
  const yIdx70 = (typeof YounitEngine !== 'undefined' && YounitEngine.indicesStats?.egx70?.value > 0) ? YounitEngine.indicesStats.egx70 : null;

  const egx30ChangePct = yIdx30 ? Number(yIdx30.changePct || 0) : Number(tv30?.changePct || 0);
  const egx70ChangePct = yIdx70 ? Number(yIdx70.changePct || 0) : (tv70 && tv70.changePct != null ? Number(tv70.changePct) : null);

  let marketBreadthPct = null;
  if (typeof YounitEngine !== 'undefined' && YounitEngine.marketStats) {
    const adv = Number(YounitEngine.marketStats.advancers || 0);
    const dec = Number(YounitEngine.marketStats.decliners || 0);
    if (adv + dec > 0) {
      marketBreadthPct = Number(((adv / (adv + dec)) * 100).toFixed(1));
    }
  }

  return {
    egx30Q: tv30 ? { ...tv30, changePct: egx30ChangePct } : { symbol: 'EGX:EGX30', changePct: egx30ChangePct },
    egx30ChangePct,
    egx70ChangePct,
    marketBreadthPct
  };
}

async function runBoundedConcurrency(items, concurrency = 4, worker) {
  const arr = Array.isArray(items) ? items : [];
  if (!arr.length) return [];
  const limit = Math.max(1, Math.min(arr.length, Number(concurrency) || 4));
  const results = new Array(arr.length).fill(null);
  let nextIdx = 0;
  const runWorker = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= arr.length) break;
      try {
        results[idx] = await worker(arr[idx], idx);
      } catch (e) {
        results[idx] = null;
      }
    }
  };
  await Promise.all(Array.from({ length: limit }, runWorker));
  return results;
}

function getSymbolSettlementMeta(cleanSym, isin = null) {
  const cats = HalanBrokerage.categoriesCache || {};
  const isCatA = (isin && cats.catA && cats.catA.has(isin)) || EGX30_SYMBOLS.has('EGX:' + cleanSym) || EGX30_SYMBOLS.has(cleanSym);
  const isCatB = (isin && cats.catB && cats.catB.has(isin)) || EGX70_SYMBOLS.has('EGX:' + cleanSym) || EGX70_SYMBOLS.has(cleanSym);
  let settlement = isCatA ? 'T0' : (isCatB ? 'T1' : 'T2');
  let maxPrice = 0;
  if (typeof YounitEngine !== 'undefined' && YounitEngine.symbolToMeta) {
    const meta = YounitEngine.symbolToMeta.get(cleanSym);
    if (meta) {
      if (meta.allowIntraDay) settlement = 'T0';
      else if (meta.allowTPlus1 && settlement !== 'T0') settlement = 'T1';
      if (meta.maxPrice > 0) maxPrice = Number(meta.maxPrice);
    }
  }
  return { settlement, maxPrice };
}

function computeAllLiveSectorChanges() {
  const map = Object.create(null);
  try {
    const stocks = global._stocksLastGoodPayload && Array.isArray(global._stocksLastGoodPayload.stocks)
      ? global._stocksLastGoodPayload.stocks
      : [];
    if (stocks.length === 0) return map;
    const buckets = Object.create(null);
    for (const s of stocks) {
      if (!s || !s.symbol) continue;
      const sec = resolveOfficialSector(s.symbol, s.sector || '');
      if (!sec) continue;
      const chg = Number(s.changePct ?? s.change);
      if (!Number.isFinite(chg)) continue;
      if (!buckets[sec]) buckets[sec] = { sum: 0, count: 0 };
      buckets[sec].sum += chg;
      buckets[sec].count += 1;
    }
    for (const [sec, b] of Object.entries(buckets)) {
      if (b.count > 0) map[sec] = Number((b.sum / b.count).toFixed(2));
    }
  } catch (e) {}
  return map;
}

function computeLiveSectorChangePct(cleanSym, sectorChangesMap = null) {
  try {
    const targetSector = resolveOfficialSector(cleanSym, '');
    if (!targetSector) return 0;
    if (sectorChangesMap && Object.prototype.hasOwnProperty.call(sectorChangesMap, targetSector)) {
      return Number(sectorChangesMap[targetSector] || 0);
    }
    const computed = computeAllLiveSectorChanges();
    return Number(computed[targetSector] || 0);
  } catch (e) {
    return 0;
  }
}

function buildGate1RiskInputs(cleanSym, signalsHistory = [], analysis = null) {
  const closed = (Array.isArray(signalsHistory) ? signalsHistory : []).filter(s => {
    if (!s || !s.symbol) return false;
    const lc = String(s.lifecycleStatus || s.status || '').toUpperCase();
    return lc === 'TP2' || lc === 'TP2_HIT' || lc === 'SL' || lc === 'SL_HIT' || lc === 'CLOSED' || lc === 'BREAKEVEN_EXIT' || lc === 'TIME_STOP';
  });
  let kellyStats = null;
  if (closed.length >= 15) {
    const wins = closed.filter(x => Number(x.pnlPct || 0) > 0);
    const losses = closed.filter(x => Number(x.pnlPct || 0) <= 0);
    const W = wins.length / closed.length;
    const avgW = wins.length ? wins.reduce((a, b) => a + Number(b.pnlPct || 0), 0) / wins.length : 1;
    const avgL = losses.length ? Math.abs(losses.reduce((a, b) => a + Number(b.pnlPct || 0), 0) / losses.length) : 1;
    // أرضية أمان 0.35% لمنع إغلاق 0 سهم في Half-Kelly إذا بدأت السلسلة بخسائر
    const rawK = W - (1 - W) / (avgW / Math.max(0.1, avgL));
    if (rawK > 0.007) {
      kellyStats = { closedCount: closed.length, winRate: W, avgWin: avgW, avgLoss: avgL };
    }
  }
  const symClosedRecent = closed
    .filter(s => cleanEgxSymbol(s.symbol) === cleanSym)
    .sort((a, b) => Number(b.closedAt || b.createdAt || 0) - Number(a.closedAt || a.createdAt || 0));
  let postmortemRiskFlag = false;
  if (symClosedRecent.length >= 2 && Number(symClosedRecent[0].pnlPct || 0) < 0 && Number(symClosedRecent[1].pnlPct || 0) < 0) {
    const rvolNow = Number(analysis?.rvol || 1);
    const rawFillRate = analysis?.orderFlow?.fillRatePct;
    const hasOrderFlow = rawFillRate != null && Number.isFinite(Number(rawFillRate));
    // اشتراط توفر قياس فعلي لتدفق الأوامر (مُثبت عبر الباكتيست السنوي: +7.67% عائد، +0.07 PF، -0.60% تراجع)
    if (hasOrderFlow && rvolNow < 1.25 && Number(rawFillRate) < 60) {
      postmortemRiskFlag = true;
    }
  }
  const targetSector = resolveOfficialSector(cleanSym, '');
  let sameSectorActive = 0;
  for (const s of (Array.isArray(signalsHistory) ? signalsHistory : [])) {
    if (!s || !s.symbol) continue;
    const lc = String(s.lifecycleStatus || s.status || '').toUpperCase();
    if (lc === 'ACTIVE' || lc === 'OPEN' || lc === 'TP1' || lc === 'TP1_HIT' || lc === 'TRAILING_BE') {
      if (cleanEgxSymbol(s.symbol) !== cleanSym && resolveOfficialSector(s.symbol, '') === targetSector) {
        sameSectorActive++;
      }
    }
  }
  return {
    kellyStats,
    postmortemRiskFlag,
    sectorOptions: {
      maxSectorPct: 35,
      currentSectorExposurePct: Math.min(35, sameSectorActive * 15)
    }
  };
}

function syncCandlesWithInMemoryLiveData(rawIntra = [], rawDaily = [], { trades = [], yQuote = null, wq = null, livePrice = 0, liveVol = 0, nowMs = Date.now() } = {}) {
  const todayCairo = getCairoNow(nowMs).dateStr;
  const marketActive = isEgxMarketActiveNow(nowMs);
  const outDaily = Array.isArray(rawDaily) ? rawDaily.map((c, idx, arr) => (idx === arr.length - 1 ? { ...c } : c)) : [];
  if (outDaily.length > 0 && livePrice > 0) {
    const tail = outDaily[outDaily.length - 1];
    const tailDate = tail.dateStr ? String(tail.dateStr).slice(0, 10) : fastCairoParts(tail.time).dateStr;
    if (tailDate === todayCairo) {
      const baseOpen = Number(tail.open) > 0 ? Number(tail.open) : livePrice;
      tail.open = baseOpen;
      tail.close = livePrice;
      tail.high = Math.max(Number(tail.high || 0), baseOpen, livePrice);
      const prevLow = (tail.low != null && Number(tail.low) > 0) ? Number(tail.low) : Math.min(baseOpen, livePrice);
      tail.low = Math.min(prevLow, baseOpen, livePrice);
      if (liveVol > 0) tail.volume = Math.max(Number(tail.volume || 0), liveVol);
    } else if (todayCairo > tailDate && marketActive) {
      const [ty, tm, td] = todayCairo.split('-').map(Number);
      const qLow = Number((yQuote && yQuote.lowPrice) || (wq && wq.low) || livePrice);
      const qHigh = Number((yQuote && yQuote.highPrice) || (wq && wq.high) || livePrice);
      const safeLow = (qLow > 0 && qLow > livePrice * 0.4) ? Math.min(qLow, livePrice) : livePrice;
      const safeHigh = (qHigh > 0 && qHigh < livePrice * 2.5) ? Math.max(qHigh, livePrice) : livePrice;
      outDaily.push({
        time: Math.floor(Date.UTC(ty, tm - 1, td, 8, 0, 0) / 1000),
        dateStr: todayCairo,
        open: Number((yQuote && yQuote.openPrice) || (wq && wq.open) || livePrice),
        high: safeHigh,
        low: safeLow,
        close: livePrice,
        volume: liveVol
      });
    }
  }

  const outIntra = Array.isArray(rawIntra) ? rawIntra.map(c => ({ ...c })) : [];
  const stepSec = 900;
  if (Array.isArray(trades) && trades.length > 0) {
    const bucketMap = new Map();
    for (const c of outIntra) {
      if (c && c.time) bucketMap.set(Number(c.time), c);
    }
    const baseLastTime = outIntra.length ? Number(outIntra[outIntra.length - 1].time || 0) : 0;
    const todayTrades = [];
    for (let i = trades.length - 1; i >= 0; i--) {
      const tr = trades[i];
      if (!tr) continue;
      const tp = Number(tr.price || 0);
      const rawT = Number(tr.time || 0);
      if (tp <= 0 || rawT <= 0) continue;
      let tSec = rawT > 1e11 ? Math.floor(rawT / 1000) : Math.floor(rawT);
      if (tr.source !== 'YOUNIT_LIVE' && !tr._timeNormalized) {
        tSec -= getCairoOffsetSec(tSec);
      }
      if (fastCairoParts(tSec).dateStr === todayCairo) {
        todayTrades.push({ tSec, price: tp, qty: Number(tr.qty || tr.volume || 0) });
      }
    }
    if (todayTrades.length > 0) {
      todayTrades.sort((a, b) => a.tSec - b.tSec);
      const zeroVolSet = new Set();
      let addedBar = false;
      for (const tr of todayTrades) {
        const bSec = Math.floor(tr.tSec / stepSec) * stepSec;
        const existing = bucketMap.get(bSec);
        if (existing) {
          if (bSec >= baseLastTime) {
            if (bSec === baseLastTime && Number(existing.volume || 0) === 0) zeroVolSet.add(bSec);
            existing.close = tr.price;
            existing.high = Math.max(Number(existing.high || tr.price), tr.price);
            const lowFloor = (existing.low != null && Number(existing.low) > 0) ? Number(existing.low) : tr.price;
            existing.low = Math.min(lowFloor, tr.price);
            if (bSec > baseLastTime || zeroVolSet.has(bSec) || Number(existing.volume || 0) === 0) {
              existing.volume = Number(existing.volume || 0) + tr.qty;
            }
          }
        } else if (marketActive || bSec >= baseLastTime) {
          const newBar = {
            time: bSec,
            dateStr: fastCairoParts(bSec).fullStr,
            open: tr.price,
            high: tr.price,
            low: tr.price,
            close: tr.price,
            volume: tr.qty
          };
          outIntra.push(newBar);
          bucketMap.set(bSec, newBar);
          addedBar = true;
        }
      }
      if (addedBar) outIntra.sort((a, b) => Number(a.time) - Number(b.time));
    }
  }

  if (marketActive && livePrice > 0) {
    const nowSec = Math.floor(nowMs / 1000);
    const curBucketSec = Math.floor(nowSec / stepSec) * stepSec;
    if (fastCairoParts(curBucketSec).dateStr === todayCairo) {
      const tailI = outIntra.length ? outIntra[outIntra.length - 1] : null;
      if (tailI && Number(tailI.time) === curBucketSec) {
        tailI.close = livePrice;
        tailI.high = Math.max(Number(tailI.high || livePrice), livePrice);
        const lowFloor = (tailI.low != null && Number(tailI.low) > 0) ? Number(tailI.low) : livePrice;
        tailI.low = Math.min(lowFloor, livePrice);
      } else if (!tailI || curBucketSec > Number(tailI.time || 0)) {
        outIntra.push({
          time: curBucketSec,
          dateStr: fastCairoParts(curBucketSec).fullStr,
          open: livePrice,
          high: livePrice,
          low: livePrice,
          close: livePrice,
          volume: 0
        });
      }
    }
  }

  return { candlesIntraday: outIntra, candlesDaily: outDaily };
}

async function evaluateStockUnified(symbol, options = {}) {
  const clean = cleanEgxSymbol(symbol);
  const nowMs = Number(options.nowMs || Date.now());
  const isin = options.isin !== undefined ? options.isin : await HalanBrokerage.resolveIsin(clean).catch(() => null);
  const ramEntry = SessionRamStore.stocks.get(clean);
  const yQuote = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.getLiveQuote === 'function') ? YounitEngine.getLiveQuote(clean) : null;
  const tvQuoteLive = TVLiveStream.getQuote('EGX:' + clean);
  let depthData = options.depthData !== undefined ? options.depthData : ((isin && HalanBrokerage.depthCache[isin]?.data) || null);
  if (!depthData && yQuote && Number(yQuote.bestBid) > 0 && Number(yQuote.bestAsk) > 0) {
    const bPrice = Number(yQuote.bestBid);
    const aPrice = Number(yQuote.bestAsk);
    const dec = bPrice < 2 ? 3 : 2;
    const spread = Number(Math.max(0, aPrice - bPrice).toFixed(dec));
    const spreadPct = bPrice > 0 ? Number(((spread / bPrice) * 100).toFixed(2)) : 0;
    depthData = {
      success: true,
      isBboOnly: true,
      symbol: clean,
      isin: isin || null,
      bestBid: bPrice,
      bestAsk: aPrice,
      spread,
      spreadPct,
      aggBids: [{ price: bPrice, qty: Number(yQuote.bidVol || 0) }],
      aggAsks: [{ price: aPrice, qty: Number(yQuote.askVol || 0) }]
    };
  }
  const yBuf = (typeof YounitEngine !== 'undefined' && YounitEngine.tradesBySymbol) ? YounitEngine.tradesBySymbol.get(clean) : null;
  const yTrades = yBuf
    ? ((typeof YounitEngine._getSortedTrades === 'function') ? YounitEngine._getSortedTrades(yBuf) : yBuf.trades)
    : null;
  const trades = options.trades !== undefined
    ? options.trades
    : ((Array.isArray(yTrades) && yTrades.length > 0) ? yTrades : ((isin && HalanBrokerage.tradesCache[isin]?.trades) || []));
  const wq = isin ? HalanBrokerage.watchlistQuotesCache[isin]?.data : null;

  let candlesIntraday = [];
  let candlesDaily = [];
  if (options.fetchCandles !== false) {
    try {
      const intradayTimeoutMs = Number(options.intradayTimeoutMs || 0);
      const intraPromise = fetchTradingViewCandles(clean, '15', 600).catch(() => []);
      let safeIntraPromise = intraPromise;
      if (intradayTimeoutMs > 0) {
        let raceTimer = null;
        const timeoutPromise = new Promise(resolve => {
          raceTimer = setTimeout(() => resolve([]), intradayTimeoutMs);
        });
        safeIntraPromise = Promise.race([
          intraPromise.finally(() => { if (raceTimer) clearTimeout(raceTimer); }),
          timeoutPromise
        ]);
      }

      const localDailySeed = options.preferLocalDaily ? HistoricalStore.getDailyCandles(clean, 300) : [];
      const needRemoteDaily = !options.preferLocalDaily || !Array.isArray(localDailySeed) || localDailySeed.length < 20;
      const dailyPromise = needRemoteDaily
        ? fetchTradingViewCandles(clean, 'D', 300).catch(() => [])
        : Promise.resolve(localDailySeed);

      const [rawIntra, rawDaily] = await Promise.all([safeIntraPromise, dailyPromise]);
      let seededDaily = needRemoteDaily
        ? HistoricalStore.mergeWithLiveCandles(clean, rawDaily, 300)
        : rawDaily.map((c, idx, arr) => (idx === arr.length - 1 ? { ...c } : c));

      const liveP = Number((yQuote && yQuote.lastTradePrice) || (isin && HalanBrokerage.lastKnownPrice[isin]) || (tvQuoteLive && tvQuoteLive.price) || (wq && wq.price) || (trades[0]?.price) || 0);
      const liveVol = Number((yQuote && yQuote.cumVolume) || (tvQuoteLive && tvQuoteLive.volume) || (wq && wq.volume) || 0);

      if (options.skipEnrich) {
        const synced = syncCandlesWithInMemoryLiveData(rawIntra, seededDaily, {
          trades,
          yQuote,
          wq,
          livePrice: liveP,
          liveVol,
          nowMs
        });
        candlesIntraday = synced.candlesIntraday;
        candlesDaily = synced.candlesDaily;
      } else {
        const [enrIntra, enrDaily] = await Promise.all([
          enrichCandlesWithHalanRealtime(clean, '15', rawIntra).catch(() => rawIntra),
          enrichCandlesWithHalanRealtime(clean, 'D', seededDaily).catch(() => seededDaily)
        ]);
        const synced = syncCandlesWithInMemoryLiveData(enrIntra, enrDaily, {
          trades,
          yQuote,
          wq,
          livePrice: liveP,
          liveVol,
          nowMs
        });
        candlesIntraday = synced.candlesIntraday;
        candlesDaily = synced.candlesDaily;
      }
    } catch (e) {}
  } else {
    candlesDaily = HistoricalStore.getDailyCandles(clean, 300);
  }

  let dna = StockDnaStore.getProfile(clean);
  const histLastDate = HistoricalStore.getLastDate(clean);
  if (
    (!dna || !Number(dna.avgSessionVolume) || (histLastDate && (!dna.lastSessionDate || dna.lastSessionDate < histLastDate))) &&
    (candlesIntraday.length > 10 || candlesDaily.length > 10)
  ) {
    dna = StockDnaStore.buildFromCandles(clean, candlesIntraday, candlesDaily, dna);
  }

  const { settlement, maxPrice } = getSymbolSettlementMeta(clean, isin);
  const mktCtx = options.marketContext || getLiveMarketContext();
  const lastD = candlesDaily.length ? candlesDaily[candlesDaily.length - 1] : null;
  const prevD = candlesDaily.length >= 2 ? candlesDaily[candlesDaily.length - 2] : null;
  const fallbackChg = (lastD && prevD && prevD.close > 0) ? Number((((lastD.close - prevD.close) / prevD.close) * 100).toFixed(2)) : 0;
  const resolvedLivePrice = (yQuote && yQuote.lastTradePrice) || (isin && HalanBrokerage.lastKnownPrice[isin]) || (tvQuoteLive && tvQuoteLive.price) || (trades[0]?.price) || (wq?.price) || (lastD ? lastD.close : 0);
  const resolvedLiveVol = (yQuote && yQuote.cumVolume) || (tvQuoteLive && tvQuoteLive.volume) || (wq && wq.volume) || (lastD ? lastD.volume : 0);
  const resolvedLiveChg = (yQuote && yQuote.changePct != null)
    ? yQuote.changePct
    : ((wq && wq.changePct != null) ? wq.changePct : ((tvQuoteLive && tvQuoteLive.changePct != null) ? tvQuoteLive.changePct : fallbackChg));

  const analysis = runQuantAnalysis({
    symbol: clean,
    stockMeta: {
      price: resolvedLivePrice,
      volume: resolvedLiveVol,
      change: resolvedLiveChg,
      settlement,
      maxPrice
    },
    candlesIntraday,
    candlesDaily,
    depthData,
    depthSnapshots: ramEntry ? ramEntry.depthSnapshots.getAll() : [],
    trades,
    orderFlowStats: ramEntry ? ramEntry.orderFlow : null,
    stockDna: dna,
    egx30ChangePct: mktCtx.egx30ChangePct,
    sectorChangePct: mktCtx.sectorChangePct != null ? mktCtx.sectorChangePct : computeLiveSectorChangePct(clean, mktCtx.sectorChangesMap || options.sectorChangesMap || null),
    factorWeights: LearnerStore.getWeights(),
    nowMs
  });

  const pinnedActiveSignal = TrackRecordStore.getActiveSignalForSymbol(clean);
  let gate1Eval = null;
  try {
    const riskInputs = buildGate1RiskInputs(clean, TrackRecordStore.signals, analysis);
    gate1Eval = runGate1Evaluation({
      symbol: clean,
      curPrice: analysis.price || (candlesIntraday[candlesIntraday.length - 1]?.close) || 0,
      candlesDaily,
      candlesIntraday,
      egx30ChangePct: mktCtx.egx30ChangePct,
      egx70ChangePct: mktCtx.egx70ChangePct,
      marketBreadthPct: mktCtx.marketBreadthPct,
      stockDna: dna,
      quant: analysis,
      signalsHistory: TrackRecordStore.signals,
      hasActiveSignal: !!pinnedActiveSignal,
      postmortemRiskFlag: Boolean(riskInputs.postmortemRiskFlag),
      kellyStats: riskInputs.kellyStats,
      sectorOptions: riskInputs.sectorOptions,
      nowMs
    });
    analysis.gate1 = gate1Eval;
  } catch (e) {
    analysis.gate1 = null;
  }

  // Never leak unapproved tradeSetup when Gate 1 rejects (unless an already pinned active signal is displayed)
  if (gate1Eval && !gate1Eval.gate1Passed && !pinnedActiveSignal && analysis.tradeSetup) {
    analysis.rejectedTradeSetup = analysis.tradeSetup;
    analysis.tradeSetup = null;
    if (analysis.signalAction === 'BUY') {
      analysis.signalAction = 'WATCH';
      analysis.verdict = 'مرفوض من بوابة المخاطر — مراقبة فقط';
    }
  }

  return {
    symbol: clean,
    isin,
    analysis,
    gate1: gate1Eval,
    dna,
    candlesIntraday,
    candlesDaily,
    trades,
    depthData,
    marketContext: mktCtx,
    pinnedActiveSignal
  };
}

  // API 8.3: تهيئة ما قبل الجلسة (09:15 ص)
  if (pathname === '/api/ai/pre-session-init') {
    if (!requireCronAuth(req, res)) return;

    SessionRamStore.ensureSessionDate();

    // صيانة مستمرة لنبض Younit وLightstreamer كل نبضة جلسة
    if (typeof YounitEngine !== 'undefined' && YounitEngine.hasCredentials()) {
      if (!YounitEngine.isTokenValid()) {
        YounitEngine.authenticate(true).then(() => YounitEngine.reconnectLightstreamer()).catch(() => {});
      } else if (!YounitEngine.lsConnected) {
        YounitEngine.scheduleLsAutoReconnect(1000);
      }
    }
    let tokenValid = false;
    let tokenError = null;
    try {
      await HalanBrokerage.callTool('is_market_open', {}, 5000);
      tokenValid = true;
    } catch (e) {
      tokenError = e.message;
    }

    let restoredFromGitHub = false;
    let dnaLoadedCount = 0;
    if (GitHubSync.isConfigured()) {
      try {
        const gh = await GitHubSync.readJson(`data/sessions/${SessionRamStore.sessionDate}.json`);
        if (gh.exists && gh.data) {
          restoredFromGitHub = SessionRamStore.restoreFromSummary(gh.data);
        }
      } catch (e) {}
      try {
        const ghDna = await GitHubSync.readJson('data/stock_dna.json');
        if (ghDna.exists && ghDna.data) {
          dnaLoadedCount = StockDnaStore.importAll(ghDna.data, true);
        }
      } catch (e) {}
      try {
        const ghLearner = await GitHubSync.readJson('data/learned_weights.json');
        if (ghLearner && ghLearner.exists && ghLearner.data) {
          LearnerStore.importAll(ghLearner.data, true);
        }
      } catch (e) {}
      try {
        const ghTr = await GitHubSync.readJson('data/track_record.json');
        if (ghTr.exists && ghTr.data) TrackRecordStore.importAll(ghTr.data);
      } catch (e) {}
      try {
        const ghLedger = await GitHubSync.readJson('data/notification_ledger.json');
        if (ghLedger && ghLedger.exists && ghLedger.data) NotificationLedger.importAll(ghLedger.data);
      } catch (e) {}
      try {
        const ghWl = await GitHubSync.readJson('data/watchlist.json');
        if (ghWl && ghWl.exists && Array.isArray(ghWl.data) && ghWl.data.length > 0) {
          fs.writeFileSync(WatchlistAutoTracker.watchlistFile, JSON.stringify(ghWl.data, null, 2), 'utf8');
          global._watchlistJsonCache = null;
          WatchlistAutoTracker.syncFromList(ghWl.data, false);
        }
      } catch (e) {}
    }

    // الصيانة الاستباقية لبث Younit وLightstreamer قبل بداية الجلسة
    let younitTokenValid = false;
    let younitTokenError = null;
    if (typeof YounitEngine !== 'undefined' && YounitEngine.hasCredentials()) {
      try {
        if (!YounitEngine.isTokenValid()) {
          await YounitEngine.authenticate(true).catch(() => {});
        }
        if (YounitEngine.isTokenValid()) {
          younitTokenValid = true;
          if (!YounitEngine.lsConnected) {
            YounitEngine.reconnectLightstreamer();
          }
        } else {
          younitTokenError = YounitEngine.lastAuthError || 'Younit token could not be renewed';
        }
      } catch (e) {
        younitTokenError = e.message;
      }
    }

    if (!tokenValid && TelegramBot.isConfigured()) {
      TelegramBot.sendTokenHealthAlert(tokenError).catch(() => {});
    }

    sendJsonResponse(req, res, 200, {
      success: true,
      action: 'pre-session-init',
      sessionDate: SessionRamStore.sessionDate,
      tokenValid,
      tokenError,
      younitTokenValid,
      younitTokenError,
      younitStatus: typeof YounitEngine !== 'undefined' ? YounitEngine.getStatus() : null,
      restoredFromGitHub
    });
    return;
  }

  // API 8.4: نبضة الجلسة التلقائية وحفظ نقطة استعادة كل 30 دقيقة
  if (pathname === '/api/ai/session-pulse') {
    if (!requireCronAuth(req, res)) return;

    SessionRamStore.ensureSessionDate();

    // صيانة مستمرة لنبض Younit وLightstreamer كل نبضة جلسة
    if (typeof YounitEngine !== 'undefined' && YounitEngine.hasCredentials()) {
      if (!YounitEngine.isTokenValid()) {
        YounitEngine.authenticate(true).then(() => YounitEngine.reconnectLightstreamer()).catch(() => {});
      } else if (!YounitEngine.lsConnected) {
        YounitEngine.scheduleLsAutoReconnect(1000);
      }
    }
    const watchlistPath = path.join(getDataDir(), 'watchlist.json');
    let wlSymbols = [];
    if (fs.existsSync(watchlistPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(watchlistPath, 'utf8'));
        if (Array.isArray(parsed)) wlSymbols = parsed.slice(0, 10);
      } catch (e) {}
    }

    // دمج كل الأسهم ذات التوصيات المفتوحة بأولوية قصوى مع المفضلة وأنشط 20 سهماً للمتابعة اللحظية
    const activeTrackSyms = TrackRecordStore.getAllActiveSignals()
      .map(s => HalanBrokerage.cleanSymbol(s.symbol))
      .filter(Boolean);
    const prioritySet = new Set([
      ...activeTrackSyms,
      ...wlSymbols.map(s => HalanBrokerage.cleanSymbol(s))
    ]);
    try {
      const topLiqRes = await fetchTradingViewScanner('https://scanner.tradingview.com/egypt/scan', {
        filter: [{ left: 'type', operation: 'equal', right: 'stock' }],
        columns: ['name', 'Value.Traded'],
        sort: { sortBy: 'Value.Traded', sortOrder: 'desc' },
        range: [0, 20]
      }).catch(() => null);
      if (topLiqRes && Array.isArray(topLiqRes.data) && topLiqRes.data.length > 0) {
        topLiqRes.data.forEach(item => {
          if (item.d && item.d[0]) prioritySet.add(HalanBrokerage.cleanSymbol(item.d[0]));
        });
      } else {
        const wsSnap = await fetchEgxMarketSnapshotViaWs().catch(() => null);
        if (wsSnap && Array.isArray(wsSnap.data) && wsSnap.data.length > 0) {
          wsSnap.data
            .slice()
            .sort((a, b) => Number(b.d?.[9] || 0) - Number(a.d?.[9] || 0))
            .slice(0, 20)
            .forEach(item => {
              if (item.d && item.d[0]) prioritySet.add(HalanBrokerage.cleanSymbol(item.d[0]));
            });
        } else if (global._stocksLastGoodPayload && Array.isArray(global._stocksLastGoodPayload.stocks)) {
          global._stocksLastGoodPayload.stocks
            .slice()
            .sort((a, b) => Number(b.valueTraded || (b.price * b.volume) || 0) - Number(a.valueTraded || (a.price * a.volume) || 0))
            .slice(0, 20)
            .forEach(st => {
              if (st && st.symbol) prioritySet.add(HalanBrokerage.cleanSymbol(st.symbol));
            });
        }
      }
    } catch (e) {}

    const prioritySymbols = Array.from(prioritySet).slice(0, Math.max(25, Math.min(30, activeTrackSyms.length + 20)));
    const pulsed = [];
    const alertsTriggered = [];
    const mktCtx = getLiveMarketContext();

    const hasHalanToken = Boolean(HalanBrokerage.getToken());
    if ((YounitEngine.isStreamHealthy() || hasHalanToken) && isEgxContinuousTradingNow()) {
      await runBoundedConcurrency(prioritySymbols, 4, async (sym) => {
        const isin = await HalanBrokerage.resolveIsin(sym).catch(() => null);
        if (!isin && !YounitEngine.isStreamHealthy()) return;
        const [trades, orderBook] = await Promise.all([
          YounitEngine.getTradesWithFailover(sym, isin, () => (hasHalanToken && isin) ? HalanBrokerage.getTrades(isin, sym) : Promise.resolve([]))
            .then(r => (r && Array.isArray(r.trades)) ? r.trades : [])
            .catch(() => []),
          (hasHalanToken && isin) ? HalanBrokerage.callTool('get_active_orders', { isin }, 4000).catch(() => null) : Promise.resolve(null)
        ]);

        let depthPayload = (isin && HalanBrokerage.depthCache[isin]?.data) || null;
        if (orderBook && (orderBook.bids || orderBook.asks)) {
          const rawBids = (orderBook.bids || []).sort((a, b) => b.price - a.price);
          const rawAsks = (orderBook.asks || []).sort((a, b) => a.price - b.price);
          if (rawBids.length > 0 || rawAsks.length > 0) {
            const aggBids = HalanBrokerage.aggregateOrders(rawBids, true);
            const aggAsks = HalanBrokerage.aggregateOrders(rawAsks, false);
            const bestBid = aggBids[0]?.price || 0;
            const bestAsk = aggAsks[0]?.price || 0;
            const spread = (bestBid && bestAsk) ? Number((bestAsk - bestBid).toFixed(2)) : 0;
            const spreadPct = (bestBid && spread) ? Number(((spread / bestBid) * 100).toFixed(2)) : 0;
            const iep = HalanBrokerage.calculateIEP(aggBids, aggAsks, bestBid || bestAsk);
            depthPayload = {
              success: true,
              symbol: sym,
              isin,
              bestBid,
              bestAsk,
              spread,
              spreadPct,
              totalBidQty: rawBids.reduce((s, b) => s + Number(b.qty), 0),
              totalAskQty: rawAsks.reduce((s, a) => s + Number(a.qty), 0),
              aggBids,
              aggAsks,
              rawBids: rawBids.slice(0, 100),
              rawAsks: rawAsks.slice(0, 100),
              iep
            };
            HalanBrokerage.depthCache[isin] = { data: depthPayload, cachedAt: Date.now() };
            SessionRamStore.recordDepthSnapshot(sym, depthPayload);
          }
        }

        const evalRes = await evaluateStockUnified(sym, {
          isin,
          depthData: depthPayload,
          trades,
          marketContext: mktCtx,
          skipEnrich: true
        });
        const analysis = evalRes.analysis;
        const dna = evalRes.dna;

        if (analysis.price > 0) {
          TrackRecordStore.manageActiveTrades(sym, analysis.price, analysis);
        }
        const isGateAllowed = Boolean(evalRes.gate1 && evalRes.gate1.gate1Passed);
        if (isGateAllowed && analysis.tradeSetup && analysis.score >= 75 && analysis.signalAction === 'BUY') {
          const recSig = TrackRecordStore.recordSignal(analysis, SessionRamStore.sessionDate);
          if (recSig && recSig._isNew) {
            if (typeof YounitEngine !== 'undefined' && typeof YounitEngine.isStreamHealthy === 'function' && YounitEngine.isStreamHealthy() && typeof YounitEngine.subscribeMarketQuotes === 'function') {
              YounitEngine.subscribeMarketQuotes([sym]);
            }
            if (GitHubSync.isConfigured()) {
              GitHubSync.writeJson('data/track_record.json', TrackRecordStore.exportAll(), `chore: issue signal ${sym}`).catch(() => {});
            }
            if (TelegramBot.isConfigured()) {
              const aiSum = await Promise.race([
                generateAutoSignalSummary(analysis, dna, mktCtx.egx30Q).catch(() => null),
                new Promise(r => setTimeout(() => r(null), 3000))
              ]);
              await TelegramBot.sendSignalAlert(analysis, aiSum ? aiSum.text : '', recSig).catch(() => {});
              alertsTriggered.push(sym);
            }
          }
        }

        // Feature 3: تنبيهات استباقية ذكية للنوافذ الذهبية (Pre-Window Surge Alerts) — نافذة 1 إلى 16 دقيقة لتفادي فوات دورة الـ 14د
        if (dna && Array.isArray(dna.topTimeWindows) && dna.topTimeWindows.length && TelegramBot.isConfigured()) {
          const cairoNow = fastCairoParts(Date.now());
          const nowMinutes = cairoNow.hh * 60 + cairoNow.mi;
          for (const win of dna.topTimeWindows) {
            const [wH, wM] = (win.window || '').split(':').map(Number);
            if (!isNaN(wH) && !isNaN(wM)) {
              const winMinutes = wH * 60 + wM;
              const diffMin = winMinutes - nowMinutes;
              if (diffMin >= 1 && diffMin <= 16) {
                const buyPct = analysis.tape ? analysis.tape.buyPct : 50;
                if (analysis.rvol >= 1.1 || buyPct >= 52) {
                  TelegramBot.sendPreWindowAlert(sym, win.window, analysis.rvol, buyPct, {
                    price: analysis.price,
                    bullishPct: win.bullishPct,
                    avgMovePct: win.avgMovePct
                  }).catch(() => {});
                }
              }
            }
          }
        }

        pulsed.push(sym);
      });
    }

    let checkpointSaved = false;
    const nowMs = Date.now();
    if (GitHubSync.isConfigured() && (nowMs - SessionRamStore.lastCheckpointAt >= 30 * 60 * 1000)) {
      try {
        await GitHubSync.writeJson(
          `data/sessions/${SessionRamStore.sessionDate}.json`,
          SessionRamStore.getExportSummary(),
          `chore: mid-session checkpoint ${SessionRamStore.sessionDate}`
        );
        SessionRamStore.lastCheckpointAt = nowMs;
        checkpointSaved = true;
      } catch (e) {}
    }

    // إرسال نبضة متابعة دورية للصفقات المفتوحة عبر تليجرام (11:15-11:45 ص و 01:15-01:45 م)
    if (TelegramBot.isConfigured() && isEgxContinuousTradingNow()) {
      const cairoPulse = fastCairoParts(Date.now());
      const curMinPulse = cairoPulse.hh * 60 + cairoPulse.mi;
      const inPulseWindow = (curMinPulse >= 11 * 60 + 15 && curMinPulse <= 11 * 60 + 45)
        || (curMinPulse >= 13 * 60 + 15 && curMinPulse <= 13 * 60 + 45);
      if (inPulseWindow) {
        const activeNow = TrackRecordStore.getAllActiveSignals();
        if (activeNow.length > 0) {
          TelegramBot.sendActiveTradesPulse(activeNow).catch(() => {});
        }
      }
    }

    sendJsonResponse(req, res, 200, {
      success: true,
      action: 'session-pulse',
      sessionDate: SessionRamStore.sessionDate,
      pulsedSymbols: pulsed,
      alertsTriggered,
      trackedStocksInRam: SessionRamStore.stocks.size,
      checkpointSaved
    });
    return;
  }

  // API 8.5: أرشفة نهاية الجلسة إلى GitHub
  if (pathname === '/api/ai/post-session-archive') {
    if (!requireCronAuth(req, res)) return;

    const forceArchive = reqUrl.searchParams.get('force') === '1';
    global._postArchiveGuard = global._postArchiveGuard || { inFlight: null, completedKey: null, lastPayload: null };
    const preSummary = SessionRamStore.getExportSummary();
    const archiveKey = `${getDataDir()}|${preSummary.sessionDate}`;
    if (!forceArchive && global._postArchiveGuard.completedKey === archiveKey && global._postArchiveGuard.lastPayload) {
      sendJsonResponse(req, res, 200, { ...global._postArchiveGuard.lastPayload, skippedDuplicate: true });
      return;
    }
    if (global._postArchiveGuard.inFlight) {
      const coalescedPayload = await global._postArchiveGuard.inFlight;
      sendJsonResponse(req, res, 200, { ...coalescedPayload, coalesced: true });
      return;
    }

    global._postArchiveGuard.inFlight = (async () => {
    StockDnaStore.loadFromDisk();
    LearnerStore.loadFromDisk();
    const summary = SessionRamStore.getExportSummary();
    const archiveSyms = Array.from(new Set([
      ...Object.keys(summary.stocks || {}),
      ...TrackRecordStore.getAllActiveSignals().map(s => cleanEgxSymbol(s.symbol)),
      ...(WatchlistAutoTracker && WatchlistAutoTracker.activeSymbols
        ? Array.from(WatchlistAutoTracker.activeSymbols).map(cleanEgxSymbol)
        : []),
      ...Array.from(StockDnaStore.profiles.entries())
        .filter(([, p]) => !p || !Number(p.avgSessionVolume))
        .map(([sym]) => cleanEgxSymbol(sym))
    ].filter(Boolean))).slice(0, 35);

    const candlesBySymbol = {};
    await runBoundedConcurrency(archiveSyms, 3, async (sym) => {
      const [c15, c5, cD] = await Promise.all([
        fetchTradingViewCandles(sym, '15', 600).catch(() => []),
        fetchTradingViewCandles(sym, '5', 400).catch(() => []),
        fetchTradingViewCandles(sym, 'D', 300).catch(() => [])
      ]);
      const mergedD = HistoricalStore.mergeWithLiveCandles(sym, cD, 300);
      if (cD.length) {
        try { HistoricalStore.upsertDailyCandles(sym, cD); } catch (e) {}
      }
      if (c15.length || mergedD.length || c5.length) {
        StockDnaStore.buildFromCandles(sym, c15, mergedD, StockDnaStore.getProfile(sym), c5);
        candlesBySymbol[sym] = (c15.length ? c15 : mergedD).slice(-80);
      }
      const stockEntry = summary.stocks && summary.stocks[sym];
      if (stockEntry && stockEntry.orderFlow) {
        StockDnaStore.appendSessionOrderFlow(sym, summary.sessionDate, stockEntry.orderFlow);
      }
    });

    // تقييم صفقات نهاية الجلسة، وتحديث دقة كل سهم في البصمة، وتشغيل محرك التعلم الذاتي بالأوزان الآمنة
    TrackRecordStore.evaluateEndOfDay(candlesBySymbol);
    StockDnaStore.updateAiScoreStats(TrackRecordStore.signals);
    const learnerResult = LearnerStore.evaluateAndUpdate(TrackRecordStore.signals);
    StockDnaStore.saveToDisk();
    TrackRecordStore.saveToDisk();

    let githubResult = { skipped: true };
    let dnaGithubResult = { skipped: true };
    let learnerGithubResult = { skipped: true };
    if (GitHubSync.isConfigured()) {
      try {
        githubResult = await GitHubSync.writeJson(
          `data/sessions/${summary.sessionDate}.json`,
          summary,
          `chore: archive EGX session ${summary.sessionDate}`
        );
      } catch (e) {
        githubResult = { error: e.message };
      }
      try {
        dnaGithubResult = await GitHubSync.writeJson(
          'data/stock_dna.json',
          StockDnaStore.exportAll(),
          `chore: update Stock DNA profiles ${summary.sessionDate}`
        );
      } catch (e) {
        dnaGithubResult = { error: e.message };
      }
      try {
        await GitHubSync.writeJson(
          'data/track_record.json',
          TrackRecordStore.exportAll(),
          `chore: archive AI track record ${summary.sessionDate}`
        );
      } catch (e) {}
      try {
        learnerGithubResult = await GitHubSync.writeJson(
          'data/learned_weights.json',
          LearnerStore.exportAll(),
          `chore: update learned quant weights ${summary.sessionDate}`
        );
      } catch (e) {
        learnerGithubResult = { error: e.message };
      }
    }

    // Feature 5: تقرير ختام الجلسة والميكروستركتشر المؤسسي الآلي عبر تليجرام
    let digestResult = { skipped: true };
    if (TelegramBot.isConfigured()) {
      try {
        const preCloseCandidates = [];
        const spoofWarnings = [];
        for (const [sym, data] of Object.entries(summary.stocks || {})) {
          const dna = StockDnaStore.getProfile(sym);
          if (dna && Number(dna.preCloseSurgeRatePct || 0) >= 35) {
            preCloseCandidates.push({
              symbol: sym,
              surgeRate: Number(dna.preCloseSurgeRatePct),
              cvd: data.orderFlow?.matchedQty || 0
            });
          }
          if (data.orderFlow && data.orderFlow.spoofIndexPct >= 35) {
            spoofWarnings.push({
              symbol: sym,
              spoofPct: data.orderFlow.spoofIndexPct
            });
          }
        }
        preCloseCandidates.sort((a, b) => b.surgeRate - a.surgeRate);
        spoofWarnings.sort((a, b) => b.spoofPct - a.spoofPct);

        digestResult = await TelegramBot.sendPostSessionDigest({
          sessionDate: summary.sessionDate,
          trackStats: TrackRecordStore.getStats(summary.sessionDate),
          preCloseCandidates: preCloseCandidates.slice(0, 3),
          spoofWarnings: spoofWarnings.slice(0, 3)
        });
        if (GitHubSync.isConfigured()) {
          GitHubSync.writeJson('data/notification_ledger.json', NotificationLedger.exportAll(), `chore: sync notification ledger ${summary.sessionDate}`).catch(() => {});
        }
      } catch (e) {
        digestResult = { error: e.message };
      }
    }

    const archivePayload = {
      success: true,
      action: 'post-session-archive',
      sessionDate: summary.sessionDate,
      trackedCount: summary.trackedCount,
      trackStats: TrackRecordStore.getStats(summary.sessionDate),
      learnerResult: {
        closedCount: learnerResult.closedCount,
        mutatedWeights: learnerResult.mutatedWeights,
        rolledBack: learnerResult.rolledBack
      },
      githubResult,
      dnaGithubResult,
      learnerGithubResult,
      digestResult
    };
    if (!isEgxMarketActiveNow()) {
      for (const tc of Object.values(HalanBrokerage.tradesCache)) {
        if (tc && tc.rawOrdersMap) tc.rawOrdersMap.clear();
      }
    }
    return archivePayload;
    })();
    try {
      const archivePayload = await global._postArchiveGuard.inFlight;
      global._postArchiveGuard.completedKey = archiveKey;
      global._postArchiveGuard.lastPayload = archivePayload;
      sendJsonResponse(req, res, 200, archivePayload);
    } catch (e) {
      sendJsonResponse(req, res, 500, { success: false, error: e.message || 'Archive failed' });
    } finally {
      global._postArchiveGuard.inFlight = null;
    }
    return;
  }

  // API 8.55: حالة وأوزان محرك التعلم الذاتي (للقراءة فقط)
  if (pathname === '/api/ai/learner-status') {
    LearnerStore.loadFromDisk();
    sendJsonResponse(req, res, 200, { success: true, learner: LearnerStore.exportAll() });
    return;
  }

  // API 8.6: التحليل الكمي اللحظي الكامل ومؤشرات VIP وتثبيت دورة حياة التوصيات (Stateful Signal Lifecycle)
  if (pathname === '/api/ai/quant-analysis') {
    if (!isDryRunMode()) {
      const rl = checkApiRateLimit(getClientIp(req), 'quant', 60, 60000);
      if (rl.blocked) {
        sendJsonResponse(req, res, 429, { success: false, error: `تجاوزت الحد المسموح — حاول بعد ${rl.remainingSec} ثانية` });
        return;
      }
      if (!requirePinAuth(req, res)) return;
    }
    const symbol = cleanEgxSymbol(reqUrl.searchParams.get('symbol') || 'COMI');
    try {
      const mktCtx = getLiveMarketContext();
      const evalRes = await evaluateStockUnified(symbol, {
        marketContext: mktCtx,
        preferLocalDaily: true,
        intradayTimeoutMs: 3500
      });
      const { analysis, gate1: gate1Eval, dna, candlesIntraday, trades, isin } = evalRes;

      // 1. إدارة التوصيات النشطة أولاً لتحديث حالتها (Active -> TP1 -> TP2 / SL / Closed)
      if (analysis.price > 0) {
        TrackRecordStore.manageActiveTrades(symbol, analysis.price, analysis);
      }

      // 2. إصدار وتثبيت توصية جديدة فقط عند استيفاء الشروط بالكامل وبوابات المخاطر
      let newlyIssued = false;
      const isGateAllowed = Boolean(gate1Eval && gate1Eval.gate1Passed);
      if (analysis.tradeSetup && analysis.score >= 75 && analysis.signalAction === 'BUY' && isGateAllowed) {
        const recSig = TrackRecordStore.recordSignal(analysis, getCairoNow().dateStr);
        if (recSig && recSig._isNew) {
          newlyIssued = true;
          if (typeof YounitEngine !== 'undefined' && typeof YounitEngine.isStreamHealthy === 'function' && YounitEngine.isStreamHealthy() && typeof YounitEngine.subscribeMarketQuotes === 'function') {
            YounitEngine.subscribeMarketQuotes([symbol]);
          }
          if (GitHubSync.isConfigured()) {
            GitHubSync.writeJson('data/track_record.json', TrackRecordStore.exportAll(), `chore: issue signal ${symbol}`).catch(() => {});
          }
        }
      }

      // 3. تثبيت التوصية النشطة على الشارت والرادار حتى لو تراجعت النتيجة اللحظية في التحديثات التالية
      let pinnedActiveSignal = TrackRecordStore.getActiveSignalForSymbol(symbol);
      if (pinnedActiveSignal) {
        analysis.tradeSetup = TrackRecordStore.toTradeSetupPayload(pinnedActiveSignal);
        analysis.activeSignal = pinnedActiveSignal;
      }

      if (!global._aiSummaryCache) global._aiSummaryCache = new Map();
      const cachedSum = global._aiSummaryCache.get(symbol);
      let aiSummary = (cachedSum && (Date.now() - cachedSum.at < 120000)) ? cachedSum.summary : null;

      if ((analysis.score >= 80 || newlyIssued) && (!cachedSum || (Date.now() - cachedSum.at >= 60000) || newlyIssued)) {
        const summaryPromise = generateAutoSignalSummary(analysis, dna, mktCtx.egx30Q).then(sum => {
          if (sum) global._aiSummaryCache.set(symbol, { summary: sum, at: Date.now() });
          return sum;
        }).catch(() => null);

        if (newlyIssued && pinnedActiveSignal && TelegramBot.isConfigured() && isEgxContinuousTradingNow()) {
          Promise.race([summaryPromise, new Promise(r => setTimeout(() => r(null), 3000))])
            .then(sum => TelegramBot.sendSignalAlert(analysis, sum ? sum.text : '', pinnedActiveSignal).catch(() => {}))
            .catch(() => {});
        }
      }

      const lastTradeTs = trades.length ? Number(trades[0].time || 0) : 0;
      const resolvedMeta = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.resolveStockMeta === 'function')
        ? YounitEngine.resolveStockMeta(symbol)
        : null;
      sendJsonResponse(req, res, 200, {
        success: true,
        symbol,
        stockMeta: resolvedMeta ? {
          symbol: resolvedMeta.symbol,
          isin: resolvedMeta.isin || isin || '',
          nameAr: resolvedMeta.nameAr || resolvedMeta.name || symbol,
          nameEn: resolvedMeta.nameEn || symbol,
          sector: resolveOfficialSector(resolvedMeta.symbol, resolvedMeta.sector || ''),
          settlement: resolvedMeta.allowIntraDay ? 'T0' : (resolvedMeta.allowTPlus1 ? 'T1' : 'T2')
        } : null,
        analysis,
        activeSignal: pinnedActiveSignal || null,
        stockDna: dna,
        aiSummary,
        dataFreshness: {
          latestPrice: analysis.price || 0,
          eventTime: lastTradeTs || (candlesIntraday.length ? candlesIntraday[candlesIntraday.length - 1].time * 1000 : Date.now()),
          receivedAt: Date.now(),
          stalenessMs: lastTradeTs > 0 ? Math.max(0, Date.now() - lastTradeTs) : 0,
          status: (isin && HalanBrokerage.lastKnownPrice[isin]) ? 'LIVE' : 'RECENT_CACHE'
        }
      });
    } catch (e) {
      sendJsonResponse(req, res, 500, { success: false, error: e.message });
    }
    return;
  }

  // API 8.65: جلب جميع التوصيات النشطة وسجلها الدائم (Active Signals & Lifecycle State)
  if (pathname === '/api/ai/active-signals') {
    const symbol = reqUrl.searchParams.get('symbol') ? HalanBrokerage.cleanSymbol(reqUrl.searchParams.get('symbol')) : null;
    if (symbol) {
      const sig = TrackRecordStore.getActiveSignalForSymbol(symbol);
      sendJsonResponse(req, res, 200, {
        success: true,
        symbol,
        activeSignal: sig,
        tradeSetup: sig ? TrackRecordStore.toTradeSetupPayload(sig) : null
      });
    } else {
      sendJsonResponse(req, res, 200, {
        success: true,
        activeSignals: TrackRecordStore.getAllActiveSignals(),
        stats: TrackRecordStore.getStats()
      });
    }
    return;
  }

  // API 8.7: بطاقة بصمة السهم التاريخية والسلوكية (Stock DNA)
  if (pathname === '/api/ai/stock-dna') {
    const symbol = HalanBrokerage.cleanSymbol(reqUrl.searchParams.get('symbol') || 'COMI');
    let dna = StockDnaStore.getProfile(symbol);
    const histLastDate = HistoricalStore.getLastDate(symbol);
    const needsDnaBuild = !dna || !Number(dna.avgSessionVolume) || (histLastDate && (!dna.lastSessionDate || dna.lastSessionDate < histLastDate));
    if (needsDnaBuild) {
      try {
        const [c15, c5, cD] = await Promise.all([
          fetchTradingViewCandles(symbol, '15', 600).catch(() => []),
          fetchTradingViewCandles(symbol, '5', 800).catch(() => []),
          fetchTradingViewCandles(symbol, 'D', 500).catch(() => [])
        ]);
        const mergedD = HistoricalStore.mergeWithLiveCandles(symbol, cD, 500);
        if (c15.length || mergedD.length || c5.length) {
          dna = StockDnaStore.buildFromCandles(symbol, c15, mergedD, dna, c5);
        }
      } catch (e) {}
    }
    const dnaMeta = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.resolveStockMeta === 'function')
      ? YounitEngine.resolveStockMeta(symbol)
      : null;
    sendJsonResponse(req, res, 200, {
      success: true,
      symbol: dnaMeta ? dnaMeta.symbol : symbol,
      nameAr: dnaMeta ? (dnaMeta.nameAr || dnaMeta.name || symbol) : symbol,
      sector: dnaMeta ? resolveOfficialSector(dnaMeta.symbol, dnaMeta.sector || '') : '',
      isin: dnaMeta ? (dnaMeta.isin || '') : '',
      profile: dna
    });
    return;
  }

  // API 8.8: ماسح الفرص الحية الشامل (Live AI Alpha Scanner) — موحد المصدر مع البوابتين + كاش Single-Flight فائق السرعة
  if (pathname === '/api/ai/alpha-scanner') {
    if (!isDryRunMode()) {
      const rl = checkApiRateLimit(getClientIp(req), 'alpha', 30, 60000);
      if (rl.blocked) {
        sendJsonResponse(req, res, 429, { success: false, error: `تجاوزت الحد المسموح — حاول بعد ${rl.remainingSec} ثانية` });
        return;
      }
      if (!requirePinAuth(req, res)) return;
    }

    if (!global._alphaScannerCache) {
      global._alphaScannerCache = { payload: null, cachedAt: 0, inFlight: null, lastForceAt: 0 };
    }
    const alphaCache = global._alphaScannerCache;
    const isForce = reqUrl.searchParams.get('force') === '1';
    const nowMs = Date.now();
    const cacheTtlMs = isEgxMarketActiveNow(nowMs) ? 15000 : 60000;

    if (!isDryRunMode()) {
      if (alphaCache.inFlight) {
        const sharedPayload = await alphaCache.inFlight;
        sendJsonResponse(req, res, 200, sharedPayload);
        return;
      }
      const canServeCached = alphaCache.payload && (
        (!isForce && (nowMs - alphaCache.cachedAt) < cacheTtlMs) ||
        (isForce && (nowMs - alphaCache.lastForceAt) < 4000)
      );
      if (canServeCached) {
        sendJsonResponse(req, res, 200, { ...alphaCache.payload, fromCache: true });
        return;
      }
      if (isForce) alphaCache.lastForceAt = nowMs;
    }

    const scanPromise = (async () => {
      const scanStartMs = Date.now();
      const mktCtx = { ...getLiveMarketContext(), sectorChangesMap: computeAllLiveSectorChanges() };
      const symSet = new Set();
      const addCandidate = (rawSym) => {
        if (!rawSym || symSet.size >= 25) return;
        const clean = cleanEgxSymbol(rawSym);
        if (!clean || isIndexSymbol(clean) || isGlobalOrForexSymbol(clean)) return;
        symSet.add(clean);
      };
      // أولوية 1: الصفقات النشطة المفتوحة دائماً في المقدمة
      const activeSigs = TrackRecordStore.getAllActiveSignals();
      for (const sig of activeSigs) addCandidate(sig && sig.symbol);
      // أولوية 2: الأسهم النشطة في ذاكرة الجلسة والمفضلة
      for (const ramSym of SessionRamStore.stocks.keys()) addCandidate(ramSym);
      if (WatchlistAutoTracker && WatchlistAutoTracker.activeSymbols) {
        for (const wlSym of WatchlistAutoTracker.activeSymbols) addCandidate(wlSym);
      }
      // أولوية 3: استكمال الـ 25 خانة بأعلى الأسهم سيولة من بصمة السوق
      if (symSet.size < 25) {
        for (const topSym of StockDnaStore.getTopLiquidSymbols(30)) {
          if (symSet.size >= 25) break;
          addCandidate(topSym);
        }
      }
      const symbols = Array.from(symSet);
      // تزامن 4 عبر Worker Pool يترك مقبسين (2/6) في TV_WS_SEMAPHORE حُرّين دائماً لشارت المستخدم الحي
      const scanned = await runBoundedConcurrency(symbols, 4, async (sym) => {
        const evalRes = await evaluateStockUnified(sym, {
          marketContext: mktCtx,
          skipEnrich: true,
          preferLocalDaily: true,
          intradayTimeoutMs: 3200
        });
        const { analysis: q, gate1: gate1Eval, pinnedActiveSignal: pinned, dna: evalDna } = evalRes;
        const symMeta = (typeof YounitEngine !== 'undefined' && typeof YounitEngine.resolveStockMeta === 'function')
          ? YounitEngine.resolveStockMeta(sym)
          : null;
        return {
          symbol: sym,
          nameAr: symMeta ? (symMeta.nameAr || symMeta.name || sym) : sym,
          price: q.price,
          score: q.score,
          grade: q.grade,
          signalAction: q.signalAction,
          verdict: q.verdict,
          trendRegime: q.trendRegime,
          settlement: q.settlement,
          tradeSetup: pinned ? TrackRecordStore.toTradeSetupPayload(pinned) : (gate1Eval && gate1Eval.gate1Passed ? q.tradeSetup : null),
          activeSignal: pinned || null,
          gate1: gate1Eval ? { decision: gate1Eval.decision, passed: gate1Eval.gate1Passed, blockers: gate1Eval.blockers } : null,
          dnaSummary: evalDna ? {
            lastSessionDate: evalDna.lastSessionDate || null,
            dailyAtrPct: evalDna.dailyAtrPct || 0,
            morningShakeoutRatePct: evalDna.morningShakeoutRatePct || 0,
            preCloseSurgeRatePct: evalDna.preCloseSurgeRatePct || 0,
            vwapRespectPct: evalDna.vwapRespectPct || 0,
            opening15mBreakoutWinPct: evalDna.opening15mBreakoutWinPct || 0,
            topWindow: evalDna.topTimeWindows?.[0]?.window || null
          } : null,
          reasons: (q.reasons || []).slice(0, 3)
        };
      });
      const rankOf = (x) => (x.gate1 && x.gate1.passed && !x.activeSignal) ? 2 : (x.activeSignal ? 1 : 0);
      const results = scanned.filter(Boolean).sort((a, b) => {
        const ra = rankOf(a);
        const rb = rankOf(b);
        if (ra !== rb) return rb - ra;
        return b.score - a.score;
      });
      return {
        success: true,
        count: results.length,
        activeSignalsCount: results.filter(x => Boolean(x.activeSignal)).length,
        scanDurationMs: Date.now() - scanStartMs,
        opportunities: results,
        scannedAt: Date.now()
      };
    })();

    if (!isDryRunMode()) alphaCache.inFlight = scanPromise;
    try {
      const payload = await scanPromise;
      if (!isDryRunMode()) {
        alphaCache.payload = payload;
        alphaCache.cachedAt = Date.now();
      }
      sendJsonResponse(req, res, 200, payload);
    } catch (err) {
      if (isForce) alphaCache.lastForceAt = 0;
      if (!isDryRunMode() && alphaCache.payload) {
        sendJsonResponse(req, res, 200, { ...alphaCache.payload, staleFallback: true });
      } else {
        sendJsonResponse(req, res, 500, { success: false, error: err?.message || 'تعذر مسح الفرص حالياً' });
      }
    } finally {
      if (alphaCache.inFlight === scanPromise) alphaCache.inFlight = null;
    }
    return;
  }

  // API 9: المساعد الذكي المدمج لتحليل الأسهم (Gemini 2.5 Pro / Flash) مع تغذية كاملة بالشموع والدفتر والصفقات
  if (pathname === '/api/ai/chat' && req.method === 'POST') {
    if (!requirePinAuth(req, res)) return;
    const rl = checkApiRateLimit(getClientIp(req), 'ai_chat', 25, 300000);
    if (rl.blocked) {
      sendJsonResponse(req, res, 429, { success: false, error: `تم تجاوز الحد المسموح للاستشارات الذكية — حاول بعد ${rl.remainingSec} ثانية` });
      return;
    }
    try {
      const { symbol = 'COMI', message = '', mode = 'pro', geminiApiKey = '' } = await readJsonBody(req, 32768);
        if (geminiApiKey && String(geminiApiKey).trim().length > 15) {
          setRuntimeGeminiKey(geminiApiKey);
        }
        const mktCtx = getLiveMarketContext();
        const evalRes = await evaluateStockUnified(symbol, { marketContext: mktCtx });
        const quant = { ...evalRes.analysis };
        const dna = evalRes.dna;

        if (evalRes.pinnedActiveSignal) {
          quant.tradeSetup = TrackRecordStore.toTradeSetupPayload(evalRes.pinnedActiveSignal);
          quant.activeSignal = evalRes.pinnedActiveSignal;
        }

        const reply = await answerCopilotQuestion(
          String(message || 'اعطني ملخص سكالبينج وقصير الأجل للسهم الآن'),
          quant,
          dna,
          mktCtx.egx30Q,
          mode !== 'flash'
        );
        sendJsonResponse(req, res, 200, {
          success: true,
          symbol: evalRes.symbol,
          gate1: evalRes.gate1,
          coarenaKeyConfigured: Boolean(resolveCoarenaApiKey()),
          geminiKeyConfigured: Boolean(resolveGeminiApiKey()),
          ...reply
        });
      } catch (e) {
        sendJsonResponse(req, res, e.message === 'Payload too large' ? 413 : 400, { success: false, error: e.message });
      }
    return;
  }

  // API 9.05: تقييم ردود الذكاء الاصطناعي وإرسالها إلى Coarena Feedback API (POST https://coarena.ai/api/v1/feedback)
  if (pathname === '/api/ai/feedback' && req.method === 'POST') {
    const rl = checkApiRateLimit(getClientIp(req), 'ai_feedback', 20, 60000);
    if (rl.blocked) {
      sendJsonResponse(req, res, 429, { success: false, error: `تم تجاوز حد الطلبات — حاول بعد ${rl.remainingSec} ثانية` });
      return;
    }
    if (!requirePinAuth(req, res)) return;
    try {
      const { requestId, rating = 'up', note = null } = await readJsonBody(req, 16384);
      const resFb = await sendCoarenaFeedback(requestId, rating, note);
      sendJsonResponse(req, res, resFb.ok ? 200 : 400, resFb);
    } catch (e) {
      sendJsonResponse(req, res, e.message === 'Payload too large' ? 413 : 400, { success: false, error: e.message });
    }
    return;
  }

  // API 9.1: لوحة كشف حساب أداء الـ AI الحية (Verified Track Record)
  if (pathname === '/api/ai/track-record') {
    sendJsonResponse(req, res, 200, { success: true, ...TrackRecordStore.getStats() });
    return;
  }

  // API 9.15: تصفير الصفقات المغلقة السابقة فقط (مع الإبقاء على الصفقات المفتوحة وتفعيل قاطع الخسارة مستقبلاً)
  if (pathname === '/api/ai/reset-closed-trades' && req.method === 'POST') {
    if (!isDryRunMode() && !requirePinAuth(req, res)) return;
    const resetRes = TrackRecordStore.resetClosedSignals(Date.now());
    if (GitHubSync.isConfigured()) {
      await GitHubSync.writeJson('data/track_record.json', TrackRecordStore.exportAll(), 'chore: reset prior closed trades for v2_ultimate').catch(() => {});
    }
    const circuitBreaker = evaluateDrawdownCircuitBreaker(TrackRecordStore.signals);
    sendJsonResponse(req, res, 200, { success: true, ...resetRes, circuitBreaker });
    return;
  }

  // API 9.3: حالة نظام Younit API الهجين + حالة توكن حالا + حالة مزامنة Render
  if (pathname === '/api/younit/status') {
    try {
      const st = YounitEngine.getStatus();
      const halanTok = HalanBrokerage.getToken();
      const halanExpMs = halanTok ? (parseJwtExpMs(halanTok) || null) : null;
      const halanValid = Boolean(halanTok && (!halanExpMs || halanExpMs > Date.now() + 60000));
      let halanUpdatedAt = null;
      try {
        const tf = getHalanTokenFilePath();
        if (fs.existsSync(tf)) {
          const parsed = JSON.parse(fs.readFileSync(tf, 'utf8'));
          if (parsed && parsed.updatedAt) halanUpdatedAt = parsed.updatedAt;
        }
      } catch (_) {}
      sendJsonResponse(req, res, 200, {
        success: true,
        ...st,
        halanStatus: {
          configured: Boolean(halanTok),
          tokenValid: halanValid,
          expiresAtMs: halanExpMs,
          updatedAt: halanUpdatedAt,
          source: HalanBrokerage.runtimeTokenOverride ? 'RUNTIME' : (process.env.HALAN_ACCESS_TOKEN ? 'ENV' : 'LOCAL_FILE')
        },
        renderSync: getRenderSyncStatus()
      });
    } catch (err) {
      sendJsonResponse(req, res, 200, {
        success: false,
        activeStream: 'HALAN_V39',
        tokenValid: false,
        lastError: 'تعذر قراءة حالة المحرك: ' + (err?.message || err),
        degraded: true,
        renderSync: getRenderSyncStatus()
      });
    }
    return;
  }

  // API 9.5: إعادة الاتصال اليدوي/الديناميكي بـ Lightstreamer / Younit
  if (pathname === '/api/younit/reconnect' && req.method === 'POST') {
    if (!requirePinAuth(req, res)) return;
    try {
      if (typeof YounitEngine.reconnect === 'function') {
        await YounitEngine.reconnect(true);
      } else {
        YounitEngine.lastReconnectAttempt = 0;
        YounitEngine.isReconnecting = false;
        YounitEngine.reconnectLightstreamer();
      }
      const st = YounitEngine.getStatus();
      sendJsonResponse(req, res, 200, {
        success: true,
        message: 'تمت محاولة إعادة الاتصال بمحرك Younit بنجاح',
        ...st
      });
    } catch (err) {
      sendJsonResponse(req, res, 200, {
        success: false,
        message: 'فشلت محاولة إعادة الاتصال: ' + (err?.message || err),
        ...YounitEngine.getStatus()
      });
    }
    return;
  }

  // API 9.4: تحديث مفاتيح وتوكن Younit API من داخل المنصة المحمية بالـ PIN + مزامنة Render تلقائياً
  if (pathname === '/api/younit/update-credentials' && req.method === 'POST') {
    if (!requirePinAuth(req, res)) return;
    try {
      const { tradingId, apiKey, accessToken } = await readJsonBody(req, 32768);
      const cleanTid = String(tradingId || '').trim();
      const cleanKey = String(apiKey || '').trim();
      const cleanTok = String(accessToken || '').trim().replace(/^Bearer\s+/i, '').trim();
      if (!cleanTid && !cleanKey && !cleanTok) {
        sendJsonResponse(req, res, 400, { success: false, error: 'يرجى إدخال Trading ID و API Key أو Access Token' });
        return;
      }
      const status = await YounitEngine.saveCredentials({
        tradingId: cleanTid || undefined,
        apiKey: cleanKey || undefined,
        accessToken: cleanTok || (cleanTid && cleanKey ? '' : undefined)
      }, true);

      const envPatch = {};
      if (cleanTid) {
        envPatch.YOUNIT_TRADING_ID = cleanTid;
        if (process.env.TRADING_ID) envPatch.TRADING_ID = cleanTid;
      }
      if (cleanKey) {
        envPatch.YOUNIT_API_KEY = cleanKey;
        if (process.env.API_KEY) envPatch.API_KEY = cleanKey;
      }
      if (cleanTok) envPatch.YOUNIT_ACCESS_TOKEN = cleanTok;
      const renderSync = await syncRenderEnvVars(envPatch);

      const syncNote = renderSync.synced
        ? ' وتم تثبيتها في خزنة Render السحابية تلقائياً!'
        : (renderSync.configured ? ` (تعذرت مزامنة Render: ${renderSync.error || 'خطأ غير متوقع'})` : '');
      sendJsonResponse(req, res, 200, {
        success: true,
        message: (status.tokenValid
          ? 'تم حفظ مفاتيح Younit وتفعيل البث الحي بنجاح!'
          : 'تم حفظ البيانات، وفي انتظار نجاح المصادقة مع خادم هيرميس') + syncNote,
        younitStatus: status,
        renderSync
      });
    } catch (e) {
      sendJsonResponse(req, res, e.message === 'Payload too large' ? 413 : 400, { success: false, error: e.message });
    }
    return;
  }

  // API 9.2: تحديث توكن حالا من داخل المنصة المحمية + مزامنة Render تلقائياً (بدون GitHub)
  if (pathname === '/api/ai/update-halan-token' && req.method === 'POST') {
    if (!requirePinAuth(req, res)) return;
    try {
      const { accessToken } = await readJsonBody(req, 16384);
      const cleanTok = String(accessToken || '').trim().replace(/^Bearer\s+/i, '').trim();
      if (!cleanTok || cleanTok.length < 20) {
        sendJsonResponse(req, res, 400, { success: false, error: 'التوكن غير صالح أو قصير جداً' });
        return;
      }
      HalanBrokerage.runtimeTokenOverride = cleanTok;
      HalanBrokerage._diskTokenCache = { token: cleanTok, path: getHalanTokenFilePath(), readAt: Date.now() };
      const updatedAt = new Date().toISOString();
      try {
        fs.writeFileSync(
          getHalanTokenFilePath(),
          JSON.stringify({ access_token: cleanTok, token: cleanTok, updatedAt }, null, 2),
          { encoding: 'utf8', mode: 0o600 }
        );
      } catch (e) {}

      const renderSync = await syncRenderEnvVars({ HALAN_ACCESS_TOKEN: cleanTok });
      const halanExpMs = parseJwtExpMs(cleanTok) || null;
      const syncNote = renderSync.synced
        ? ' وتم تثبيته في خزنة Render تلقائياً!'
        : (renderSync.configured ? ` (تعذرت مزامنة Render: ${renderSync.error || 'خطأ غير متوقع'})` : '');

      sendJsonResponse(req, res, 200, {
        success: true,
        message: 'تم تفعيل توكن حالا في الذاكرة الحية بنجاح!' + syncNote,
        halanStatus: {
          configured: true,
          tokenValid: !halanExpMs || halanExpMs > Date.now() + 60000,
          expiresAtMs: halanExpMs,
          updatedAt,
          source: 'RUNTIME'
        },
        renderSync
      });
    } catch (e) {
      sendJsonResponse(req, res, e.message === 'Payload too large' ? 413 : 400, { success: false, error: e.message });
    }
    return;
  }

  // خدمة الملفات الثابتة من مجلد public (مع حماية صارمة ضد Path Traversal)
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname === '/' ? '/index.html' : pathname).replace(/^[/\\]+/, '');
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('400 Bad Request');
    return;
  }
  if (decodedPath.includes('\0') || /(^|[\\/])\./.test(decodedPath)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden');
    return;
  }
  const resolvedPublicRoot = path.resolve(PUBLIC_DIR);
  const filePath = path.resolve(resolvedPublicRoot, decodedPath);
  if (!filePath.startsWith(resolvedPublicRoot + path.sep) && filePath !== path.join(resolvedPublicRoot, 'index.html')) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, content) => {
    if (err) {
      if (err.code === 'ENOENT') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 Not Found');
      } else {
        res.writeHead(500);
        res.end('500 Server Error: ' + err.code);
      }
    } else {
      const baseHeaders = {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
        'Vary': 'Accept-Encoding'
      };
      const acceptsGzip = (req.headers['accept-encoding'] || '').includes('gzip');
      const compressible = ['.js', '.css', '.html', '.json', '.svg'].includes(ext);
      if (acceptsGzip && compressible && content.length > 1024) {
        zlib.gzip(content, (gzErr, gzBuf) => {
          if (gzErr || !gzBuf) {
            res.writeHead(200, baseHeaders);
            res.end(content);
          } else {
            res.writeHead(200, { ...baseHeaders, 'Content-Encoding': 'gzip', 'Content-Length': gzBuf.length });
            res.end(gzBuf);
          }
        });
      } else {
        res.writeHead(200, baseHeaders);
        res.end(content);
      }
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`====================================================`);
  console.log(`⚡ منصة EGX PRO تعمل بنجاح!`);
  console.log(`🌐 الرابط على جهازك: http://localhost:${PORT}`);
  console.log(`📱 من شبكة الإنترنت / الموبايل: استخدم الاستضافة السحابية أو ngrok/Vercel`);
  console.log(`====================================================`);
  // تجهيز كاش حالا في الخلفية
  HalanBrokerage.getCategories().catch(() => {});
  TrackRecordStore.ensureLoaded();
  StockDnaStore.loadFromDisk();
  LearnerStore.loadFromDisk();
  NotificationLedger.load();
  const openSignalSymbols = TrackRecordStore.getAllActiveSignals().map(s => cleanEgxSymbol(s.symbol)).filter(Boolean);
  YounitEngine.coreQuoteSymbols = Array.from(new Set([...EGX30_SYMBOLS, ...EGX70_SYMBOLS, ...openSignalSymbols]));
  SelfPingManager.start();
  WatchlistAutoTracker.start();
  YounitEngine.start();
  if (!isDryRunMode()) {
    MarketLiquidityTracker.pollLiquidity(true).catch(() => {});
  }
  if (GitHubSync.isConfigured()) {
    GitHubSync.readJson(`data/sessions/${getCairoNow().dateStr}.json`)
      .then(gh => { if (gh.exists && gh.data) SessionRamStore.restoreFromSummary(gh.data); })
      .catch(() => {});
    GitHubSync.readJson('data/track_record.json')
      .then(gh => { if (gh && gh.exists && gh.data) TrackRecordStore.importAll(gh.data); })
      .catch(() => {});
    GitHubSync.readJson('data/stock_dna.json')
      .then(gh => { if (gh && gh.exists && gh.data) StockDnaStore.importAll(gh.data, true); })
      .catch(() => {});
    GitHubSync.readJson('data/learned_weights.json')
      .then(gh => { if (gh && gh.exists && gh.data) LearnerStore.importAll(gh.data, true); })
      .catch(() => {});
    GitHubSync.readJson('data/notification_ledger.json')
      .then(gh => { if (gh && gh.exists && gh.data) NotificationLedger.importAll(gh.data); })
      .catch(() => {});
  }
  if (process.platform === 'win32' && !process.env.RENDER && !process.env.NO_OPEN_BROWSER) {
    exec(`start http://localhost:${PORT}`);
  }
});

// إدارة الذاكرة الذكية ومنع استنزاف 512MB RAM على Render + الإغلاق الآمن (Graceful Shutdown)
const memoryGuardTimer = setInterval(() => {
  try {
    const now = Date.now();
    for (const [ip, rec] of PIN_ATTEMPTS_MAP.entries()) {
      if (now > rec.resetAt) PIN_ATTEMPTS_MAP.delete(ip);
    }
    for (const [k, rec] of API_RATE_LIMIT_MAP.entries()) {
      if (now > rec.resetAt) API_RATE_LIMIT_MAP.delete(k);
    }
    const mem = process.memoryUsage();
    const rssMB = Math.round(mem.rss / 1048576);
    // تنظيف دوري للكاش منتهي الصلاحية لمنع تضخم الذاكرة على Render (512MB)
    for (const [k, v] of Object.entries(HalanBrokerage.rawQuoteCache)) {
      if (v && !v.inFlight && (now - v.fetchedAt > 300000)) delete HalanBrokerage.rawQuoteCache[k];
    }
    for (const [k, v] of Object.entries(HalanBrokerage.bboCache)) {
      if (v && !v.inFlight && (now - v.fetchedAt > 300000)) delete HalanBrokerage.bboCache[k];
    }
    if (global._aiSummaryCache && global._aiSummaryCache.size > 0) {
      for (const [k, v] of global._aiSummaryCache.entries()) {
        if (!v || now - v.at > 180000) global._aiSummaryCache.delete(k);
      }
      while (global._aiSummaryCache.size > 40) {
        const oldestKey = global._aiSummaryCache.keys().next().value;
        if (!oldestKey) break;
        global._aiSummaryCache.delete(oldestKey);
      }
    }
    if (rssMB > 240) {
      SERVER_STABILITY_METRICS.memoryPrunesCount += 1;
      for (const isin of Object.keys(HalanBrokerage.tradesCache)) {
        const tc = HalanBrokerage.tradesCache[isin];
        if (tc && (now - tc.lastFetched > 180000)) {
          delete HalanBrokerage.tradesCache[isin];
        } else if (tc) {
          if (Array.isArray(tc.trades) && tc.trades.length > 1500) tc.trades.length = 1500;
          if (tc.rawOrdersMap && tc.rawOrdersMap.size > 1500) {
            let drop = tc.rawOrdersMap.size - 1500;
            for (const rk of tc.rawOrdersMap.keys()) {
              tc.rawOrdersMap.delete(rk);
              if (--drop <= 0) break;
            }
          }
          if (tc.liveSlicesMap && tc.liveSlicesMap.size > 400) {
            let dropS = tc.liveSlicesMap.size - 400;
            for (const sk of tc.liveSlicesMap.keys()) {
              tc.liveSlicesMap.delete(sk);
              if (--dropS <= 0) break;
            }
          }
        }
      }
      HalanBrokerage.pruneMemoryCaches();
      for (const isin of Object.keys(HalanBrokerage.depthCache)) {
        const dc = HalanBrokerage.depthCache[isin];
        if (dc && (now - dc.cachedAt > 180000)) delete HalanBrokerage.depthCache[isin];
      }
      if (TV_CANDLES_CACHE.size > 15) {
        const dropCount = Math.ceil(TV_CANDLES_CACHE.size / 2);
        let dropped = 0;
        for (const k of TV_CANDLES_CACHE.keys()) {
          TV_CANDLES_CACHE.delete(k);
          if (++dropped >= dropCount) break;
        }
      }
      if (YounitEngine.tradesBySymbol.size > 25) {
        for (const symKey of Array.from(YounitEngine.tradesBySymbol.keys())) {
          if (YounitEngine.tradesBySymbol.size <= 25) break;
          if (!YounitEngine.subscriptions.has(symKey)) {
            YounitEngine.tradesBySymbol.delete(symKey);
          }
        }
        while (YounitEngine.tradesBySymbol.size > 25) {
          const firstSym = YounitEngine.tradesBySymbol.keys().next().value;
          if (!firstSym) break;
          YounitEngine.tradesBySymbol.delete(firstSym);
        }
      }
      for (const buf of YounitEngine.tradesBySymbol.values()) {
        if (buf && Array.isArray(buf.trades) && buf.trades.length > 2500) {
          buf.trades.length = 2500;
        }
      }
      if (global.gc) {
        try { global.gc(); } catch (e) {}
      }
    }
  } catch (e) {}
}, 60000);
if (memoryGuardTimer.unref) memoryGuardTimer.unref();

function gracefulShutdown(signal) {
  console.log(`[StabilityGuard] Received ${signal} — saving active state before exit...`);
  try { RealtimeSymbolHub.closeAll(); } catch (e) {}
  try { TrackRecordStore.saveToDisk(); } catch (e) {}
  try { StockDnaStore.saveToDisk(); } catch (e) {}
  try { LearnerStore.saveToDisk(); } catch (e) {}
  try { NotificationLedger.save(); } catch (e) {}
  try {
    const todayStr = getCairoNow().dateStr;
    if (HalanBrokerage._diskSlicesCache) {
      fs.writeFileSync(path.join(getDataDir(), `halan_live_slices_${todayStr}.json`), JSON.stringify(HalanBrokerage._diskSlicesCache), 'utf8');
    }
  } catch (e) {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2500).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
