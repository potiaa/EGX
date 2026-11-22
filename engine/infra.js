// ============================================================================
// EGX PRO — Phase 1 Infrastructure & Order-Flow Analysis Module
// ============================================================================
// 1. MemoryRingBuffer & SessionRamStore (512MB Render Free Tier protection)
// 2. OrderFlowAnalyzer (Independent pass for Fill Rate % & Spoofing Index)
// 3. GitHubSync (Direct REST API read/write for Stock DNA & checkpoints)
// 4. SelfPingManager (Keeps Render Free Tier awake during EGX session hours)
// ============================================================================

const zlib = require('zlib');

// Ultra-fast pre-instantiated Cairo Formatter + epoch cache (avoids 3,600x ICU overhead in loops)
const CAIRO_DTF = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Africa/Cairo",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
  hour12: false
});
const DAY_OFFSET_CACHE = new Map();

function getCairoOffsetSec(refSec) {
  const dayKey = Math.floor((Number(refSec) || (Date.now() / 1000)) / 86400);
  const cached = DAY_OFFSET_CACHE.get(dayKey);
  if (cached !== undefined) return cached;

  let off = 7200;
  try {
    const sampleMs = refSec ? (Number(refSec) > 1e11 ? Number(refSec) : Number(refSec) * 1000) : Date.now();
    const parts = CAIRO_DTF.formatToParts(new Date(sampleMs));
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    const cairoUtcMs = Date.UTC(+map.year, +map.month - 1, +map.day, +map.hour, +map.minute, +map.second);
    off = Math.round((cairoUtcMs - sampleMs) / 1000);
  } catch (e) {
    off = 7200;
  }
  DAY_OFFSET_CACHE.set(dayKey, off);
  if (DAY_OFFSET_CACHE.size > 2000) DAY_OFFSET_CACHE.clear();
  return off;
}
function fastCairoParts(unixSec) {
  const sec = Number(unixSec) > 1e11 ? Math.floor(Number(unixSec) / 1000) : Number(unixSec);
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
    ss: d.getUTCSeconds()
  };
}


function getCairoNow() {
  const now = new Date();
  const cairoStr = now.toLocaleString('en-US', { timeZone: 'Africa/Cairo' });
  const cairoDate = new Date(cairoStr);
  const dateStr = now.toLocaleDateString('sv-SE', { timeZone: 'Africa/Cairo' });
  return {
    now,
    cairoDate,
    dateStr,
    day: cairoDate.getDay(), // 0=Sun .. 4=Thu, 5=Fri, 6=Sat
    minutesOfDay: cairoDate.getHours() * 60 + cairoDate.getMinutes()
  };
}

function isEgxAwakeWindow() {
  const { minutesOfDay } = getCairoNow();
  // إبقاء السيرفر نشطاً طوال ساعات اليوم والمساء (08:00 ص إلى 23:59 م بتوقيت القاهرة) لمنع نوم خادم Render وظهور خطأ 502
  return minutesOfDay >= 480 && minutesOfDay <= 1435;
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
    const sym = String(symbol || '').toUpperCase();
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
      summary.stocks[sym] = {
        lastUpdated: entry.lastUpdated,
        snapshotCount: entry.depthSnapshots.length,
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
  isConfigured() {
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
    if (!this.isConfigured()) return { exists: false, data: null, sha: null };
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
    if (!this.isConfigured()) return { skipped: true, reason: 'GITHUB_TOKEN or GITHUB_REPO not set' };
    const { token, repo, branch } = this.getConfig();
    const cleanPath = filePath.replace(/^\/+/, '');
    const url = `https://api.github.com/repos/${repo}/contents/${cleanPath}`;

    let existingSha = null;
    try {
      const existing = await this.readJson(cleanPath);
      if (existing.exists) existingSha = existing.sha;
    } catch (e) {}

    const contentBase64 = Buffer.from(JSON.stringify(dataObj, null, 2), 'utf8').toString('base64');
    const payload = {
      message: commitMessage,
      content: contentBase64,
      branch
    };
    if (existingSha) payload.sha = existingSha;

    const res = await fetch(url, {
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
    if (this.timer) return;
    const targetUrl = (process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_APP_URL || 'https://egx-vuyy.onrender.com').trim().replace(/\/+$/, '');

    // إرسال نبضة أولى بعد 10 ثوانٍ لتسجيل الاستيقاظ
    setTimeout(async () => {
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

    // تكرار النبضة الخارجية كل 4.5 دقيقة على مدار الـ 24 ساعة لضمان يقظة السيرفر الدائمة ومنع نوم 15 دقيقة
    this.timer = setInterval(async () => {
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

module.exports = {
  getCairoNow,
  fastCairoParts,
  isEgxAwakeWindow,
  MemoryRingBuffer,
  SessionRamStore,
  OrderFlowAnalyzer,
  GitHubSync,
  sendJsonResponse,
  SelfPingManager
};
