// ============================================================================
// EGX PRO — Phase 1 Infrastructure & Order-Flow Analysis Module
// ============================================================================
// 1. MemoryRingBuffer & SessionRamStore (512MB Render Free Tier protection)
// 2. OrderFlowAnalyzer (Independent pass for Fill Rate % & Spoofing Index)
// 3. GitHubSync (Direct REST API read/write for Stock DNA & checkpoints)
// 4. SelfPingManager (Keeps Render Free Tier awake during EGX session hours)
// ============================================================================

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function getDataDir() {
  return process.env.EGX_DATA_DIR
    ? path.resolve(process.env.EGX_DATA_DIR)
    : path.join(__dirname, '..', 'data');
}

function isDryRunMode() {
  const v = String(process.env.EGX_DRY_RUN || '').toLowerCase();
  return v === '1' || v === 'true';
}

function cleanEgxSymbol(sym) {
  if (!sym) return 'COMI';
  const s = String(sym).trim();
  const up = s.toUpperCase();
  if (up === 'GOLD' || up === 'TVC:GOLD' || up === 'USDEGP' || up === 'FX_IDC:USDEGP') {
    return up;
  }
  return up.replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim() || 'COMI';
}

// ============================================================================
// Canonical EGX Official Session Schedule (Cairo Time Africa/Cairo, Sun-Thu)
// Pre-Open Auction: 09:00-10:00 | Continuous Trading: 10:00-14:15 | Closing IEP: 14:15-14:30
// ============================================================================
const EGX_SCHEDULE = {
  PRE_OPEN_START: 9 * 60,        // 09:00 (540)
  CONTINUOUS_START: 10 * 60,     // 10:00 (600)
  CONTINUOUS_END: 14 * 60 + 15,  // 14:15 (855)
  AUCTION_END: 14 * 60 + 30,     // 14:30 (870)
  T0_ENTRY_START: 10 * 60 + 5,   // 10:05 (605)
  T0_ENTRY_END: 13 * 60 + 45     // 13:45 (825)
};

// Ultra-fast pre-instantiated Cairo Formatter + epoch cache (avoids 3,600x ICU overhead in loops)
const CAIRO_DTF = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Africa/Cairo",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
  hour12: false
});
const DAY_OFFSET_CACHE = new Map();

function getCairoOffsetSec(refSec) {
  const rawRef = Number(refSec);
  const normSec = rawRef ? (rawRef > 1e11 ? Math.floor(rawRef / 1000) : Math.floor(rawRef)) : Math.floor(Date.now() / 1000);
  const dayKey = Math.floor(normSec / 86400);
  const cached = DAY_OFFSET_CACHE.get(dayKey);
  if (cached !== undefined) return cached;

  let off = 7200;
  try {
    const sampleMs = normSec * 1000;
    const parts = CAIRO_DTF.formatToParts(new Date(sampleMs));
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    const hh = Number(map.hour) === 24 ? 0 : Number(map.hour);
    const cairoUtcMs = Date.UTC(+map.year, +map.month - 1, +map.day, hh, +map.minute, +map.second);
    off = Math.round((cairoUtcMs - sampleMs) / 1000);
  } catch (e) {
    off = 7200;
  }
  DAY_OFFSET_CACHE.set(dayKey, off);
  if (DAY_OFFSET_CACHE.size > 2000) DAY_OFFSET_CACHE.clear();
  return off;
}
function fastCairoParts(unixSec) {
  const raw = Number(unixSec);
  const sec = raw > 1e11 ? Math.floor(raw / 1000) : raw;
  const off = getCairoOffsetSec(sec);
  const localMs = (sec + off) * 1000;
  const d = new Date(localMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return {
    dateStr: `${yyyy}-${mm}-${dd}`,
    timeStr: `${hh}:${mi}`,
    timeSecStr: `${hh}:${mi}:${ss}`,
    fullStr: `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`,
    hh: d.getUTCHours(),
    mi: d.getUTCMinutes(),
    ss: d.getUTCSeconds(),
    day: d.getUTCDay()
  };
}

function getCairoNow(nowMs = Date.now()) {
  const safeMs = Number(nowMs) || Date.now();
  const fp = fastCairoParts(safeMs);
  return {
    now: new Date(safeMs),
    dateStr: fp.dateStr,
    timeStr: fp.timeStr,
    day: fp.day, // 0=Sun .. 4=Thu, 5=Fri, 6=Sat
    hh: fp.hh,
    mi: fp.mi,
    minutesOfDay: fp.hh * 60 + fp.mi
  };
}

function getEgxMarketPhase(nowMs = Date.now()) {
  const cairo = getCairoNow(nowMs);
  const isTradingDay = cairo.day >= 0 && cairo.day <= 4;
  const m = cairo.minutesOfDay;
  const isPreOpen = isTradingDay && m >= EGX_SCHEDULE.PRE_OPEN_START && m < EGX_SCHEDULE.CONTINUOUS_START;
  const isContinuous = isTradingDay && m >= EGX_SCHEDULE.CONTINUOUS_START && m < EGX_SCHEDULE.CONTINUOUS_END;
  const isClosingAuction = isTradingDay && m >= EGX_SCHEDULE.CONTINUOUS_END && m <= EGX_SCHEDULE.AUCTION_END;
  const isMarketActive = isPreOpen || isContinuous || isClosingAuction;
  const isSignalWindow = isContinuous;
  const isT0EntryAllowed = isTradingDay && m >= EGX_SCHEDULE.T0_ENTRY_START && m <= EGX_SCHEDULE.T0_ENTRY_END;

  let phase = 'CLOSED';
  if (isPreOpen) phase = 'PRE_OPEN';
  else if (isContinuous) phase = 'CONTINUOUS';
  else if (isClosingAuction) phase = 'CLOSING_AUCTION';

  return {
    phase,
    isTradingDay,
    isPreOpen,
    isContinuous,
    isClosingAuction,
    isMarketActive,
    isSignalWindow,
    isT0EntryAllowed,
    cairo
  };
}

function isEgxContinuousTradingNow(nowMs = Date.now()) {
  return getEgxMarketPhase(nowMs).isContinuous;
}

function isEgxMarketActiveNow(nowMs = Date.now()) {
  return getEgxMarketPhase(nowMs).isMarketActive;
}

function isEgxAwakeWindow(nowMs = Date.now()) {
  const { day, minutesOfDay } = getCairoNow(nowMs);
  // أيام التداول الرسمية (الأحد=0 إلى الخميس=4) من 08:35 ص حتى 15:30 م بتوقيت القاهرة (شاملة الأرشفة)
  if (day < 0 || day > 4) return false;
  return minutesOfDay >= 515 && minutesOfDay <= 930;
}

// ----------------------------------------------------------------------------
// 1. Bounded Ring Buffer (Prevents OOM on 512MB Render Free Tier)
// ----------------------------------------------------------------------------
class MemoryRingBuffer {
  constructor(maxItems = 100) {
    this.maxItems = maxItems;
    this.items = [];
  }
  push(item) {
    if (this.items.length >= this.maxItems) {
      this.items.shift();
    }
    this.items.push(item);
  }
  getAll() {
    return this.items;
  }
  clear() {
    this.items = [];
  }
  get length() {
    return this.items.length;
  }
}

// ----------------------------------------------------------------------------
// 2. Session RAM Store (Aggregated Counters + Ring Buffer per Tier-1 Stock)
// ----------------------------------------------------------------------------
const SessionRamStore = {
  sessionDate: getCairoNow().dateStr,
  maxTrackedStocks: 35,
  stocks: new Map(), // symbol -> { lastUpdated, orderFlow, depthSnapshots: MemoryRingBuffer, lastDepthSig }
  lastCheckpointAt: 0,
  lastTokenCheck: { valid: null, checkedAt: 0, error: null },

  ensureSessionDate() {
    const today = getCairoNow().dateStr;
    if (this.sessionDate !== today) {
      this.sessionDate = today;
      this.stocks.clear();
      this.lastCheckpointAt = 0;
    }
  },

  getOrCreate(symbol) {
    this.ensureSessionDate();
    const sym = cleanEgxSymbol(symbol);
    if (!this.stocks.has(sym)) {
      if (this.stocks.size >= this.maxTrackedStocks) {
        this.pruneOldest();
      }
      this.stocks.set(sym, {
        symbol: sym,
        lastUpdated: Date.now(),
        orderFlow: null,
        depthSnapshots: new MemoryRingBuffer(100),
        lastDepthSig: ''
      });
    }
    const entry = this.stocks.get(sym);
    entry.lastUpdated = Date.now();
    return entry;
  },

  pruneOldest() {
    let oldestKey = null;
    let oldestTime = Infinity;
    for (const [k, v] of this.stocks.entries()) {
      if (v.lastUpdated < oldestTime) {
        oldestTime = v.lastUpdated;
        oldestKey = k;
      }
    }
    if (oldestKey) {
      this.stocks.delete(oldestKey);
    }
  },

  recordOrderFlow(symbol, stats) {
    if (!symbol || !stats) return;
    const entry = this.getOrCreate(symbol);
    entry.orderFlow = stats;
  },

  recordDepthSnapshot(symbol, depthPayload) {
    if (!symbol || !depthPayload) return;
    const entry = this.getOrCreate(symbol);
    const sig = `${depthPayload.bestBid}_${depthPayload.bestAsk}_${depthPayload.totalBidQty}_${depthPayload.totalAskQty}`;
    if (sig === entry.lastDepthSig) return; // Skip identical snapshot to save RAM
    entry.lastDepthSig = sig;
    entry.depthSnapshots.push({
      t: Date.now(),
      bestBid: depthPayload.bestBid || 0,
      bestAsk: depthPayload.bestAsk || 0,
      totalBidQty: depthPayload.totalBidQty || 0,
      totalAskQty: depthPayload.totalAskQty || 0,
      topBids: (depthPayload.aggBids || []).slice(0, 5),
      topAsks: (depthPayload.aggAsks || []).slice(0, 5)
    });
  },

  getExportSummary() {
    this.ensureSessionDate();
    const summary = {
      sessionDate: this.sessionDate,
      exportedAt: new Date().toISOString(),
      trackedCount: this.stocks.size,
      stocks: {}
    };
    for (const [sym, entry] of this.stocks.entries()) {
      const snaps = entry.depthSnapshots.getAll();
      const recentSnaps = snaps.slice(-15).map(sn => ({
        t: sn.t,
        bestBid: sn.bestBid,
        bestAsk: sn.bestAsk,
        totalBidQty: sn.totalBidQty,
        totalAskQty: sn.totalAskQty,
        topBid: (sn.topBids && sn.topBids[0]) ? sn.topBids[0] : null,
        topAsk: (sn.topAsks && sn.topAsks[0]) ? sn.topAsks[0] : null
      }));
      summary.stocks[sym] = {
        lastUpdated: entry.lastUpdated,
        snapshotCount: entry.depthSnapshots.length,
        depthSummary: recentSnaps.length ? {
          count: entry.depthSnapshots.length,
          lastBid: recentSnaps[recentSnaps.length - 1].bestBid,
          lastAsk: recentSnaps[recentSnaps.length - 1].bestAsk,
          recentSnapshots: recentSnaps
        } : null,
        orderFlow: entry.orderFlow
      };
    }
    return summary;
  },

  restoreFromSummary(summary) {
    if (!summary || summary.sessionDate !== getCairoNow().dateStr || !summary.stocks) return false;
    for (const [sym, data] of Object.entries(summary.stocks)) {
      const entry = this.getOrCreate(sym);
      if (data.orderFlow) entry.orderFlow = data.orderFlow;
      if (data.lastUpdated) entry.lastUpdated = data.lastUpdated;
      if (data.depthSummary && Array.isArray(data.depthSummary.recentSnapshots) && entry.depthSnapshots.length === 0) {
        for (const sn of data.depthSummary.recentSnapshots) {
          entry.depthSnapshots.push({
            t: sn.t || Date.now(),
            bestBid: sn.bestBid || 0,
            bestAsk: sn.bestAsk || 0,
            totalBidQty: sn.totalBidQty || 0,
            totalAskQty: sn.totalAskQty || 0,
            topBids: sn.topBid ? [sn.topBid] : [],
            topAsks: sn.topAsk ? [sn.topAsk] : []
          });
        }
      }
    }
    return true;
  }
};

// ----------------------------------------------------------------------------
// 3. Independent Order-Flow Analyzer (Does NOT alter getTrades timeGroups)
// ----------------------------------------------------------------------------
// Analyzes ALL order actions ('matched', 'withdrawn', 'expired', 'open')
// to compute real Fill Rate %, Partial Fills, and Spoofing/Pulling metrics.
// ----------------------------------------------------------------------------
const OrderFlowAnalyzer = {
  analyze(orders = [], largeOrderThreshold = 10000) {
    const stats = {
      totalEvents: 0,
      matchedCount: 0,
      matchedQty: 0,
      partialFillCount: 0,
      partialFillQty: 0,
      withdrawnCount: 0,
      withdrawnQty: 0,
      expiredCount: 0,
      expiredQty: 0,
      openCount: 0,
      openQty: 0,
      buyMatchedQty: 0,
      sellMatchedQty: 0,
      buyWithdrawnQty: 0,
      sellWithdrawnQty: 0,
      largeOrdersPlaced: 0,
      largeOrdersExecuted: 0,
      largeOrdersPulled: 0,
      fillRatePct: 0,
      buyFillRatePct: 0,
      sellFillRatePct: 0,
      spoofIndexPct: 0,
      updatedAt: Date.now()
    };

    if (!Array.isArray(orders) || orders.length === 0) return stats;

    for (const o of orders) {
      stats.totalEvents++;
      const action = String(o.orderAction || '').toLowerCase();
      const side = String(o.orderType || '').toLowerCase();
      const origVol = Number(o.originalVolume || 0);
      const volTraded = Number(o.volumeTraded || 0);
      const isLarge = origVol >= largeOrderThreshold;

      if (action === 'matched') {
        const qty = origVol > 0 ? origVol : volTraded;
        stats.matchedCount++;
        stats.matchedQty += qty;
        if (side === 'buy') stats.buyMatchedQty += qty;
        else if (side === 'sell') stats.sellMatchedQty += qty;
        if (isLarge) {
          stats.largeOrdersPlaced++;
          stats.largeOrdersExecuted++;
        }
      } else if (action === 'withdrawn' || action === 'expired') {
        const executedPart = volTraded > 0 ? Math.min(volTraded, origVol || volTraded) : 0;
        const cancelledPart = Math.max(0, origVol - executedPart);

        if (executedPart > 0) {
          stats.partialFillCount++;
          stats.partialFillQty += executedPart;
          if (side === 'buy') stats.buyMatchedQty += executedPart;
          else if (side === 'sell') stats.sellMatchedQty += executedPart;
        }

        if (action === 'withdrawn') {
          stats.withdrawnCount++;
          stats.withdrawnQty += cancelledPart;
          if (side === 'buy') stats.buyWithdrawnQty += cancelledPart;
          else if (side === 'sell') stats.sellWithdrawnQty += cancelledPart;
        } else {
          stats.expiredCount++;
          stats.expiredQty += cancelledPart;
        }

        if (isLarge) {
          stats.largeOrdersPlaced++;
          if (cancelledPart > executedPart) {
            stats.largeOrdersPulled++;
          } else if (executedPart > 0) {
            stats.largeOrdersExecuted++;
          }
        }
      } else if (action === 'open') {
        const rem = Math.max(0, origVol - volTraded);
        stats.openCount++;
        stats.openQty += rem;
        if (isLarge) stats.largeOrdersPlaced++;
      }
    }

    const totalExecuted = stats.matchedQty + stats.partialFillQty;
    const totalCancelled = stats.withdrawnQty + stats.expiredQty;
    const denom = totalExecuted + totalCancelled;
    stats.fillRatePct = denom > 0 ? Number(((totalExecuted / denom) * 100).toFixed(2)) : 0;

    const buyDenom = stats.buyMatchedQty + stats.buyWithdrawnQty;
    stats.buyFillRatePct = buyDenom > 0 ? Number(((stats.buyMatchedQty / buyDenom) * 100).toFixed(2)) : 0;

    const sellDenom = stats.sellMatchedQty + stats.sellWithdrawnQty;
    stats.sellFillRatePct = sellDenom > 0 ? Number(((stats.sellMatchedQty / sellDenom) * 100).toFixed(2)) : 0;

    const largeCompleted = stats.largeOrdersExecuted + stats.largeOrdersPulled;
    stats.spoofIndexPct = largeCompleted > 0
      ? Number(((stats.largeOrdersPulled / largeCompleted) * 100).toFixed(2))
      : 0;

    return stats;
  }
};

// ----------------------------------------------------------------------------
// 4. GitHub REST API Sync (Zero external DB cost, persists across restarts)
// ----------------------------------------------------------------------------
const GitHubSync = {
  dryRunLog: [],
  isConfigured() {
    if (isDryRunMode()) return false;
    return Boolean(process.env.GITHUB_TOKEN && process.env.GITHUB_REPO);
  },

  getConfig() {
    return {
      token: (process.env.GITHUB_TOKEN || '').trim(),
      repo: (process.env.GITHUB_REPO || '').trim(), // e.g. "username/egx-pro"
      branch: (process.env.GITHUB_BRANCH || 'main').trim()
    };
  },

  async readJson(filePath) {
    if (isDryRunMode() || !this.isConfigured()) return { exists: false, data: null, sha: null, dryRun: isDryRunMode() };
    const { token, repo, branch } = this.getConfig();
    const cleanPath = filePath.replace(/^\/+/, '');
    const url = `https://api.github.com/repos/${repo}/contents/${cleanPath}?ref=${encodeURIComponent(branch)}`;

    const res = await fetch(url, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'EGX-PRO-Server'
      },
      signal: AbortSignal.timeout(8000)
    });

    if (res.status === 404) return { exists: false, data: null, sha: null };
    if (!res.ok) throw new Error(`GitHub read failed (${res.status})`);

    const json = await res.json();
    const decoded = Buffer.from(json.content || '', 'base64').toString('utf8');
    return {
      exists: true,
      data: JSON.parse(decoded),
      sha: json.sha
    };
  },

  async writeJson(filePath, dataObj, commitMessage = 'chore: update EGX session data') {
    const cleanPath = filePath.replace(/^\/+/, '');
    if (isDryRunMode()) {
      this.dryRunLog.push({ path: cleanPath, commitMessage, at: Date.now() });
      return { skipped: true, dryRun: true, path: cleanPath };
    }
    if (!this.isConfigured()) return { skipped: true, reason: 'GITHUB_TOKEN or GITHUB_REPO not set' };
    const { token, repo, branch } = this.getConfig();
    const url = `https://api.github.com/repos/${repo}/contents/${cleanPath}`;

    let existingSha = null;
    try {
      const existing = await this.readJson(cleanPath);
      if (existing.exists) existingSha = existing.sha;
    } catch (e) {}

    const finalCommitMsg = (String(commitMessage).includes('[skip render]') || String(commitMessage).includes('[skip ci]'))
      ? commitMessage
      : `${commitMessage} [skip render] [skip ci]`;
    const contentBase64 = Buffer.from(JSON.stringify(dataObj, null, 2), 'utf8').toString('base64');
    const payload = {
      message: finalCommitMsg,
      content: contentBase64,
      branch
    };
    if (existingSha) payload.sha = existingSha;

    const putRequest = () => fetch(url, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'EGX-PRO-Server'
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000)
    });

    let res = await putRequest();
    if (res.status === 409) {
      try {
        const latest = await this.readJson(cleanPath);
        if (latest.exists && latest.sha) payload.sha = latest.sha;
        res = await putRequest();
      } catch (_) {}
    }

    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new Error(`GitHub write failed (${res.status}): ${errTxt.slice(0, 200)}`);
    }
    const out = await res.json();
    return { success: true, path: cleanPath, sha: out.content?.sha || null };
  }
};

// ----------------------------------------------------------------------------
// 5. Gzip Response Helper (Zero-dependency bandwidth & latency reduction)
// ----------------------------------------------------------------------------
function sendJsonResponse(req, res, statusCode, data) {
  const jsonStr = typeof data === 'string' ? data : JSON.stringify(data);
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  if (acceptEnc.includes('gzip') && jsonStr.length > 1024) {
    zlib.gzip(Buffer.from(jsonStr, 'utf8'), (err, compressed) => {
      if (err) {
        res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(jsonStr);
        return;
      }
      res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Encoding': 'gzip',
        'Vary': 'Accept-Encoding'
      });
      res.end(compressed);
    });
  } else {
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(jsonStr);
  }
}

// ----------------------------------------------------------------------------
// 6. Self-Ping Keep-Alive (Prevents 15-min Render sleep & eliminates 502 Bad Gateway)
// ----------------------------------------------------------------------------
const SelfPingManager = {
  timer: null,
  start() {
    if (this.timer || isDryRunMode()) return;
    const targetUrl = (process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_APP_URL || 'https://egx-vuyy.onrender.com').trim().replace(/\/+$/, '');

    // إرسال نبضة أولى بعد 10 ثوانٍ لتسجيل الاستيقاظ
    setTimeout(async () => {
      if (!isEgxAwakeWindow()) return;
      try {
        await Promise.allSettled([
          fetch(`${targetUrl}/api/health?_t=${Date.now()}`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) EGX-KeepAlive/2.0' },
            signal: AbortSignal.timeout(8000)
          }),
          fetch(`${targetUrl}/?_t=${Date.now()}`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) EGX-KeepAlive/2.0' },
            signal: AbortSignal.timeout(8000)
          })
        ]);
      } catch (e) {}
    }, 10000);

    // تكرار النبضة الخارجية كل 4.5 دقيقة خلال ساعات النشاط اليومي لضمان يقظة السيرفر أثناء الجلسة والمساء
    this.timer = setInterval(async () => {
      if (!isEgxAwakeWindow()) return;
      try {
        await Promise.allSettled([
          fetch(`${targetUrl}/api/health?_t=${Date.now()}`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) EGX-KeepAlive/2.0' },
            signal: AbortSignal.timeout(9000)
          }),
          fetch(`${targetUrl}/?_t=${Date.now()}`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) EGX-KeepAlive/2.0' },
            signal: AbortSignal.timeout(9000)
          })
        ]);
      } catch (e) {}
    }, 4.5 * 60 * 1000);
    if (this.timer.unref) this.timer.unref();
  }
};

// ----------------------------------------------------------------------------
// 7. Render Cloud Environment Auto-Sync (Optional One-Time Setup)
// ----------------------------------------------------------------------------
function getRenderSyncStatus() {
  const apiKey = (process.env.RENDER_API_KEY || '').trim();
  const serviceId = (process.env.RENDER_SERVICE_ID || '').trim();
  const configured = Boolean(apiKey && serviceId);
  return {
    configured,
    serviceIdMasked: serviceId ? `${serviceId.slice(0, 8)}...${serviceId.slice(-4)}` : null
  };
}

function updateLocalEnvFileSafe(entries) {
  try {
    if (isDryRunMode() || process.env.RENDER || process.env.EGX_DATA_DIR) return false;
    const envPath = path.join(__dirname, '..', '.env');
    if (!fs.existsSync(envPath)) return false;
    let lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const [k, v] of entries) {
      if (!k) continue;
      let found = false;
      lines = lines.map(line => {
        if (new RegExp(`^\\s*${k}\\s*=`).test(line)) {
          found = true;
          return `${k}=${v}`;
        }
        return line;
      });
      if (!found && v) lines.push(`${k}=${v}`);
    }
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    fs.writeFileSync(envPath, lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
    return true;
  } catch (_) {
    return false;
  }
}

async function syncRenderEnvVars(varsMap = {}) {
  const entries = Object.entries(varsMap)
    .map(([k, v]) => [String(k || '').trim(), String(v == null ? '' : v).trim()])
    .filter(([k, v]) => k && v.length > 0);

  if (entries.length === 0) {
    return { ...getRenderSyncStatus(), synced: false, updatedKeys: [], failedKeys: [], reason: 'no_values' };
  }

  for (const [k, v] of entries) {
    process.env[k] = v;
  }

  if (isDryRunMode()) {
    return { ...getRenderSyncStatus(), dryRun: true, synced: false, updatedKeys: [], failedKeys: [], reason: 'dry_run' };
  }

  const localEnvUpdated = updateLocalEnvFileSafe(entries);
  const apiKey = (process.env.RENDER_API_KEY || '').trim();
  const serviceId = (process.env.RENDER_SERVICE_ID || '').trim();
  if (!apiKey || !serviceId) {
    return {
      configured: false,
      synced: false,
      localEnvUpdated,
      updatedKeys: [],
      failedKeys: [],
      reason: 'render_api_not_configured'
    };
  }

  const updatedKeys = [];
  const failedKeys = [];
  let lastError = null;

  for (const [key, value] of entries) {
    try {
      const url = `https://api.render.com/v1/services/${encodeURIComponent(serviceId)}/env-vars/${encodeURIComponent(key)}`;
      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'EGX-PRO-Server'
        },
        body: JSON.stringify({ value }),
        signal: AbortSignal.timeout(8000)
      });
      if (res.ok) {
        updatedKeys.push(key);
      } else {
        const errBody = await res.text().catch(() => '');
        failedKeys.push(key);
        lastError = `Render API HTTP ${res.status}${errBody ? ': ' + errBody.slice(0, 120) : ''}`;
      }
    } catch (e) {
      failedKeys.push(key);
      lastError = e?.message || 'Render API timeout';
    }
  }

  return {
    configured: true,
    serviceIdMasked: `${serviceId.slice(0, 8)}...${serviceId.slice(-4)}`,
    synced: failedKeys.length === 0 && updatedKeys.length === entries.length,
    localEnvUpdated,
    updatedKeys,
    failedKeys,
    error: lastError
  };
}

module.exports = {
  getDataDir,
  isDryRunMode,
  cleanEgxSymbol,
  EGX_SCHEDULE,
  getCairoNow,
  getCairoOffsetSec,
  fastCairoParts,
  getEgxMarketPhase,
  isEgxContinuousTradingNow,
  isEgxMarketActiveNow,
  isEgxAwakeWindow,
  MemoryRingBuffer,
  SessionRamStore,
  OrderFlowAnalyzer,
  GitHubSync,
  sendJsonResponse,
  SelfPingManager,
  getRenderSyncStatus,
  syncRenderEnvVars
};
