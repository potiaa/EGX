// ============================================================================
// EGX PRO — Institutional Telegram Bot Alerts with Persistent Idempotency Ledger
// Supports lifecycle transitions: ISSUED, TP1, TP2, SL, CLOSED
// ============================================================================

const fs = require('fs');
const path = require('path');
const { getCairoNow, getDataDir, isDryRunMode, cleanEgxSymbol, GitHubSync } = require('./infra');

function getLedgerFile() {
  return path.join(getDataDir(), 'notification_ledger.json');
}

function escapeHtml(val) {
  return String(val == null ? '' : val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function fmtNum(val, digits = 2, fallback = '0.00') {
  const n = Number(val);
  return Number.isFinite(n) ? n.toFixed(digits) : fallback;
}

function fmtPrice(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '0.00';
  return n < 2 ? n.toFixed(3) : n.toFixed(2);
}

function buildProgressBar(pct = 0, width = 8) {
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  const filled = Math.round((clamped / 100) * width);
  const empty = Math.max(0, width - filled);
  return `${'▓'.repeat(filled)}${'░'.repeat(empty)} ${Math.round(clamped)}%`;
}

function ensureDataDir() {
  try {
    const d = getDataDir();
    if (!fs.existsSync(d)) {
      fs.mkdirSync(d, { recursive: true });
    }
  } catch (e) {}
}

const NotificationLedger = {
  sentMap: new Map(), // idempotencyKey -> timestamp
  loaded: false,
  _loadedPath: null,
  _syncTimer: null,

  load() {
    const targetFile = getLedgerFile();
    if (this.loaded && this._loadedPath === targetFile) return;
    this.loaded = true;
    this._loadedPath = targetFile;
    this.sentMap.clear();
    ensureDataDir();
    if (fs.existsSync(targetFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
        if (raw && typeof raw === 'object') {
          for (const [k, v] of Object.entries(raw)) {
            this.sentMap.set(k, Number(v) || Date.now());
          }
        }
      } catch (e) {}
    }
  },

  save() {
    ensureDataDir();
    try {
      const entries = Array.from(this.sentMap.entries()).slice(-1500);
      const obj = Object.fromEntries(entries);
      fs.writeFileSync(getLedgerFile(), JSON.stringify(obj, null, 2), 'utf8');
    } catch (e) {}
  },

  syncToGitHub() {
    if (isDryRunMode() || !GitHubSync.isConfigured()) return;
    if (this._syncTimer) clearTimeout(this._syncTimer);
    this._syncTimer = setTimeout(() => {
      this._syncTimer = null;
      GitHubSync.writeJson(
        'data/notification_ledger.json',
        this.exportAll(),
        'chore: sync Telegram notification ledger'
      ).catch(() => {});
    }, 1500);
    if (this._syncTimer.unref) this._syncTimer.unref();
  },

  hasSent(key) {
    this.load();
    return this.sentMap.has(key);
  },

  markSent(key) {
    this.load();
    this.sentMap.set(key, Date.now());
    this.save();
    this.syncToGitHub();
  },

  exportAll() {
    this.load();
    return Object.fromEntries(Array.from(this.sentMap.entries()).slice(-1500));
  },

  importAll(obj) {
    this.load();
    if (obj && typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) {
        if (!this.sentMap.has(k)) {
          this.sentMap.set(k, Number(v) || Date.now());
        }
      }
      this.save();
    }
  }
};

const TelegramBot = {
  dryRunLog: [],

  isConfigured() {
    const tok = (process.env.TELEGRAM_BOT_TOKEN || '').replace(/^["']|["']$/g, '').trim();
    const chat = (process.env.TELEGRAM_CHAT_ID || '').replace(/^["']|["']$/g, '').trim();
    return Boolean((tok && chat) || isDryRunMode());
  },

  async sendMessage(text) {
    if (isDryRunMode()) {
      this.dryRunLog.push({ text, sentAt: Date.now() });
      if (this.dryRunLog.length > 100) this.dryRunLog.shift();
      return { success: true, dryRun: true };
    }
    const token = (process.env.TELEGRAM_BOT_TOKEN || '').replace(/^["']|["']$/g, '').trim();
    const chatId = (process.env.TELEGRAM_CHAT_ID || '').replace(/^["']|["']$/g, '').trim();
    if (!token || !chatId) {
      return { skipped: true, reason: 'TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not configured' };
    }
    const url = `https://api.telegram.org/bot${token}/sendMessage`;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true
      }),
      signal: AbortSignal.timeout(6000)
    });
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new Error(`Telegram error (${res.status}): ${errTxt.slice(0, 150)}`);
    }
    return { success: true };
  },

  formatSignalMessage(quant, aiSummaryText = '', signalObj = null) {
    const s = (signalObj && signalObj.tradeSetup) || quant?.tradeSetup || signalObj;
    if (!s) return '';
    const sym = escapeHtml(cleanEgxSymbol(quant?.symbol || signalObj?.symbol || ''));
    const sigId = escapeHtml((signalObj && signalObj.id) || `${sym}_${Date.now()}`);
    const grade = escapeHtml(quant?.grade || signalObj?.grade || 'A');
    const score = Number(quant?.score ?? signalObj?.score ?? 80) || 80;
    const settlement = escapeHtml(s.settlement || quant?.settlement || 'T0');
    const horizonText = s.isT0 ? `مضاربة لحظية (تسوية ${settlement})` : `قصيرة الأجل (تسوية ${settlement})`;
    const reasonsList = (signalObj && signalObj.reasons) || quant?.reasons || [];
    const safeReasons = reasonsList.slice(0, 3).map(r => escapeHtml(r)).join(' • ');
    const buyPct = Number(quant?.tape?.buyPct ?? signalObj?.metricsSnapshot?.buyPct ?? 50);
    const nearBid = Number(quant?.book?.nearBidRatio ?? signalObj?.metricsSnapshot?.nearBidRatio ?? 50);
    const cvd = Number(quant?.tape?.cvd ?? signalObj?.metricsSnapshot?.cvd ?? 0);
    const rvol = Number(quant?.rvol ?? signalObj?.metricsSnapshot?.rvol ?? 1);
    const price = fmtPrice(quant?.price || s.entry);
    const cairoTime = getCairoNow().timeStr;

    const l2v2 = quant?.book?.l2v2 || signalObj?.l2Snapshot || null;
    const l2Tags = [];
    if (l2v2) {
      if (l2v2.iceberg === 'BUY_ICE') l2Tags.push('🧊 تجميع جبل جليدي');
      if (Number(l2v2.microSkewPct || 0) >= 12) l2Tags.push(`⚖️ ميل دفتر +${Math.round(l2v2.microSkewPct)}%`);
      if (Number(l2v2.ofi || 0) > 0) l2Tags.push('🌊 تدفق أوامر صاعد');
    }

    const lines = [
      `🟢 <b>توصية شراء مؤكدة — ${sym}</b>  |  🏆 <b>${grade} (${score}/100)</b>`,
      `📌 نوع التوصية: <b>${horizonText}</b>`,
      `━━━━━━━━━━━━━━`,
      `💵 السعر الآن: <b>${price} ج.م</b>  |  ⚖️ العائد للمخاطرة: <b>1 : ${fmtNum(s.rrRatio || 1.5, 2)}</b>`,
      `🎯 الدخول الفوري: <code>${fmtPrice(s.entry)}</code> ج.م`
    ];
    if (s.suggestedLimitEntry && s.suggestedLimitEntry < s.entry) {
      lines.push(`⚡ دخول معلق ذكي (Stoikov): <code>${fmtPrice(s.suggestedLimitEntry)}</code> ج.م`);
    }
    lines.push(
      `✅ الهدف الأول (TP1): <code>${fmtPrice(s.tp1)}</code> ج.م  (<b>+${fmtNum(s.netTp1Pct, 2)}%</b> صافي)`,
      `🏆 الهدف الثاني (TP2): <code>${fmtPrice(s.tp2)}</code> ج.م  (<b>+${fmtNum(s.netTp2Pct ?? s.netTp1Pct, 2)}%</b> صافي)`,
      `🛑 وقف الخسارة (SL): <code>${fmtPrice(s.sl)}</code> ج.م  (<b>-${fmtNum(s.riskPct, 2)}%</b>)`,
      `━━━━━━━━━━━━━━`,
      `📊 <b>السيولة والدفتر:</b> RVOL <b>${fmtNum(rvol, 2)}x</b> | شراء <b>${fmtNum(buyPct, 0)}%</b> | طلب قريب <b>${fmtNum(nearBid, 0)}%</b> | CVD ${cvd >= 0 ? '🟢' : '⚖️'}`
    );
    if (l2Tags.length) lines.push(`🔬 <b>عمق السوق L2:</b> ${l2Tags.join(' • ')}`);
    if (safeReasons) lines.push(`✨ <b>الدوافع:</b> ${safeReasons}`);
    if (aiSummaryText) {
      const compactSummary = String(aiSummaryText).trim().slice(0, 180);
      lines.push(`💡 <b>الخلاصة:</b> ${escapeHtml(compactSummary)}`);
    }
    lines.push(`🕒 ${cairoTime} القاهرة  |  <code>${sigId}</code>`);
    return lines.join('\n');
  },

  formatLifecycleMessage(sig, eventType, currentPrice) {
    if (!sig) return '';
    const sym = escapeHtml(cleanEgxSymbol(sig.symbol));
    const sigId = escapeHtml(sig.id || sym);
    const curP = Number(currentPrice || sig.lastPrice || sig.entry || 0);
    const entryP = Number(sig.entry || 0);
    const priceStr = fmtPrice(curP);
    const cairoTime = getCairoNow().timeStr;
    const feePct = Number(sig.breakevenPct || 0.55);
    const effSl = Number(sig.trailingSl || sig.sl || 0);
    const feeBePrice = fmtPrice(entryP * (1 + feePct / 100));
    const settlement = escapeHtml(sig.settlement || (sig.isT0 ? 'T0' : 'T2'));
    const curNetPct = entryP > 0 ? (((curP - entryP) / entryP) * 100) - feePct : 0;
    const lockedNetPct = (entryP > 0 && effSl > entryP) ? (((effSl - entryP) / entryP) * 100) - feePct : null;

    if (eventType === 'PROFIT_SAVE') {
      const prog1 = (sig.tp1 > entryP) ? ((curP - entryP) / (sig.tp1 - entryP)) * 100 : 65;
      return [
        `🛡️ <b>تأمين الصفقة تلقائياً — ${sym}</b>`,
        `━━━━━━━━━━━━━━`,
        `💵 السعر: <b>${priceStr}</b> ج.م  (صافي مفتوح: <b>+${fmtNum(curNetPct, 2)}%</b>)`,
        `🎯 الدخول: <code>${fmtPrice(entryP)}</code>  |  ✅ TP1: <code>${fmtPrice(sig.tp1)}</code>`,
        `📈 التقدم نحو TP1: <code>${buildProgressBar(prog1)}</code>`,
        `🔒 الوقف الجديد: <code>${fmtPrice(effSl)}</code> ج.م  (<b>+${fmtNum(Math.max(0.1, lockedNetPct || 0.3), 2)}% ربح محجوز فوق العمولة</b>)`,
        `━━━━━━━━━━━━━━`,
        `✨ المخاطرة أصبحت <b>0%</b>؛ المتابعة مستمرة تلقائياً نحو الهدف الأول.`,
        `🕒 ${cairoTime}  |  <code>${sigId}</code>`
      ].join('\n');
    }

    if (eventType === 'TP1') {
      const realizedTp1 = sig.netTp1Pct != null ? Number(sig.netTp1Pct) : curNetPct;
      return [
        `✅ <b>تحقق الهدف الأول — ${sym}</b>`,
        `━━━━━━━━━━━━━━`,
        `💵 السعر: <b>${priceStr}</b> ج.م  |  🎯 الدخول: <code>${fmtPrice(entryP)}</code>`,
        `💰 صافي الربح المحقق: <b>+${fmtNum(realizedTp1, 2)}%</b> (بعد عمولة ${feePct}%)`,
        `🛡️ الوقف المؤمّن الآن: <code>${fmtPrice(Math.max(effSl, Number(feeBePrice)))}</code> ج.م  →  🏆 TP2: <code>${fmtPrice(sig.tp2)}</code>`,
        `━━━━━━━━━━━━━━`,
        `✨ <b>الإجراء:</b> جني نصف الكمية، وتفعيل <code>Chandelier</code> لحماية النصف الثاني.`,
        `🕒 ${cairoTime}  |  <code>${sigId}</code>`
      ].join('\n');
    }

    if (eventType === 'TRAILING_UP') {
      const prog2 = (sig.tp2 > sig.tp1) ? ((curP - sig.tp1) / (sig.tp2 - sig.tp1)) * 100 : 50;
      return [
        `📈 <b>ترفيع الوقف المتحرك — ${sym}</b>`,
        `━━━━━━━━━━━━━━`,
        `💵 السعر: <b>${priceStr}</b> ج.م  |  🏆 TP2: <code>${fmtPrice(sig.tp2)}</code>`,
        `📊 التقدم نحو TP2: <code>${buildProgressBar(prog2)}</code>`,
        `🔒 الوقف المرفوع: <code>${fmtPrice(effSl)}</code> ج.م  (يضمن <b>+${fmtNum(Math.max(0, lockedNetPct || 0), 2)}%</b> على المتبقي)`,
        `🕒 ${cairoTime}  |  <code>${sigId}</code>`
      ].join('\n');
    }

    if (eventType === 'EARLY_EXIT_LOCK') {
      const flowNote = escapeHtml(sig.earlyExitReason || 'ضغط بيعي حاد في دفتر الأوامر والسيولة');
      return [
        `⚡ <b>تأمين ربح مبكر (حماية السيولة) — ${sym}</b>`,
        `━━━━━━━━━━━━━━`,
        `💵 السعر: <b>${priceStr}</b> ج.م  (صافي مفتوح: <b>+${fmtNum(curNetPct, 2)}%</b>)`,
        `🚨 المؤشر المرصود: ${flowNote}`,
        `🔒 ترفيع الوقف الإلزامي إلى: <code>${fmtPrice(effSl)}</code> ج.م  (حجز <b>+${fmtNum(Math.max(0, lockedNetPct || 0), 2)}%</b> صافي)`,
        `🕒 ${cairoTime}  |  <code>${sigId}</code>`
      ].join('\n');
    }

    if (eventType === 'FLOW_WARNING') {
      const flowNote = escapeHtml(sig.earlyExitReason || 'تراجع سيولة الشراء اللحظية');
      return [
        `⚠️ <b>متابعة لحظية — تنبيه سيولة على ${sym}</b>`,
        `━━━━━━━━━━━━━━`,
        `💵 السعر: <b>${priceStr}</b> ج.م  (${curNetPct >= 0 ? '+' : ''}${fmtNum(curNetPct, 2)}% صافي)`,
        `🔎 الرصد اللحظي: ${flowNote}`,
        `🛡️ الوقف الفعال الحالي: <code>${fmtPrice(effSl)}</code> ج.م  |  راقب ثبات الدعم.`,
        `🕒 ${cairoTime}  |  <code>${sigId}</code>`
      ].join('\n');
    }

    if (eventType === 'LIVE_UPDATE') {
      const nextTarget = sig.tp1Reached ? Number(sig.tp2 || sig.tp1) : Number(sig.tp1 || curP);
      const nextLabel = sig.tp1Reached ? 'TP2' : 'TP1';
      const baseP = sig.tp1Reached ? Number(sig.tp1 || entryP) : entryP;
      const prog = (nextTarget > baseP) ? ((curP - baseP) / (nextTarget - baseP)) * 100 : 75;
      return [
        `📡 <b>متابعة لحظية — اقتراب من ${nextLabel} (${sym})</b>`,
        `━━━━━━━━━━━━━━`,
        `💵 السعر: <b>${priceStr}</b> ج.م  |  صافي مفتوح: <b>${curNetPct >= 0 ? '+' : ''}${fmtNum(curNetPct, 2)}%</b>`,
        `🚀 المسار نحو ${nextLabel}: <code>${buildProgressBar(prog)}</code>  (الهدف: <code>${fmtPrice(nextTarget)}</code>)`,
        `🛡️ الوقف الفعال: <code>${fmtPrice(effSl)}</code> ج.م`,
        `🕒 ${cairoTime}  |  <code>${sigId}</code>`
      ].join('\n');
    }

    if (eventType === 'TP2') {
      const finalNet = Number(sig.pnlPct ?? sig.netTp2Pct ?? sig.netTp1Pct ?? 0);
      return [
        `🏆 <b>تحقق الهدف الثاني بالكامل — ${sym}</b>`,
        `━━━━━━━━━━━━━━`,
        `💵 سعر التنفيذ: <b>${priceStr}</b> ج.م  |  🎯 الدخول: <code>${fmtPrice(entryP)}</code>`,
        `💰 صافي ربح الصفقة الإجمالي: <b>+${fmtNum(finalNet, 2)}%</b> (بعد عمولة ${feePct}%)`,
        `✅ اكتملت الأهداف وأُغلقت الصفقة بنجاح في سجل الأداء.`,
        `🕒 ${cairoTime}  |  <code>${sigId}</code>`
      ].join('\n');
    }

    if (eventType === 'TIME_STOP') {
      const pnl = Number(sig.pnlPct ?? curNetPct);
      return [
        `⏱️ <b>إغلاق الحاجز الزمني (20 جلسة) — ${sym}</b>`,
        `━━━━━━━━━━━━━━`,
        `💵 الإغلاق: <b>${priceStr}</b> ج.م  |  🎯 الدخول: <code>${fmtPrice(entryP)}</code>`,
        `📊 صافي النتيجة: <b>${pnl >= 0 ? '+' : ''}${fmtNum(pnl, 2)}%</b> (بعد العمولات)`,
        `🔄 تحرير السيولة تلقائياً بعد ركود 20 جلسة دون بلوغ TP1.`,
        `🕒 ${cairoTime}  |  <code>${sigId}</code>`
      ].join('\n');
    }

    if (eventType === 'SL') {
      const settleAdvice = settlement === 'T0'
        ? `تسوية T+0: السهم متاح للبيع الفوري لتفادي تعميق الخسارة.`
        : `تسوية ${settlement}: التزم بالتنفيذ فور فك حجز التسوية.`;
      return [
        `🛑 <b>تفعيل وقف الخسارة — ${sym}</b>`,
        `━━━━━━━━━━━━━━`,
        `💵 السعر: <b>${priceStr}</b> ج.م  |  🛑 الوقف: <code>${fmtPrice(sig.sl)}</code> (الدخول ${fmtPrice(entryP)})`,
        `📉 صافي النتيجة: <b>${fmtNum(sig.pnlPct ?? curNetPct, 2)}%</b> (شاملة عمولة ${feePct}%)`,
        `⚠️ ${settleAdvice}`,
        `🕒 ${cairoTime}  |  <code>${sigId}</code>`
      ].join('\n');
    }

    if (eventType === 'CLOSED') {
      const reasonSafe = escapeHtml(sig.closeReason || 'خروج وتأمين عند مستوى الحماية المتحرك');
      const pnl = Number(sig.pnlPct ?? curNetPct);
      return [
        `🏁 <b>إغلاق وتأمين الصفقة — ${sym}</b>`,
        `━━━━━━━━━━━━━━`,
        `💵 سعر الإغلاق: <b>${priceStr}</b> ج.م  |  🎯 الدخول: <code>${fmtPrice(entryP)}</code>`,
        `📊 صافي النتيجة: <b>${pnl >= 0 ? '+' : ''}${fmtNum(pnl, 2)}%</b> (بعد العمولات)`,
        `📝 ${reasonSafe}`,
        `🕒 ${cairoTime}  |  <code>${sigId}</code>`
      ].join('\n');
    }
    return '';
  },

  formatActiveTradesPulse(activeSignals = []) {
    if (!Array.isArray(activeSignals) || activeSignals.length === 0) return '';
    const cairoTime = getCairoNow().timeStr;
    const rows = activeSignals.slice(0, 8).map(sig => {
      const sym = escapeHtml(cleanEgxSymbol(sig.symbol));
      const entryP = Number(sig.entry || 0);
      const curP = Number(sig.lastPrice || entryP);
      const feePct = Number(sig.breakevenPct || 0.55);
      const curNet = entryP > 0 ? (((curP - entryP) / entryP) * 100) - feePct : 0;
      const effSl = Number(sig.trailingSl || sig.sl || 0);
      const nextT = sig.tp1Reached ? Number(sig.tp2 || sig.tp1) : Number(sig.tp1 || entryP);
      const baseP = sig.tp1Reached ? Number(sig.tp1 || entryP) : entryP;
      const prog = (nextT > baseP) ? ((curP - baseP) / (nextT - baseP)) * 100 : 0;
      const badge = sig.tp1Reached ? '✅TP1' : (sig.profitSaveLocked ? '🛡️BE+' : '🟢نشط');
      return `${badge} <b>${sym}</b>: <code>${fmtPrice(curP)}</code> (${curNet >= 0 ? '+' : ''}${fmtNum(curNet, 2)}%) | وقف <code>${fmtPrice(effSl)}</code>\n   <code>${buildProgressBar(prog, 6)}</code> → <code>${fmtPrice(nextT)}</code>`;
    });
    return [
      `📡 <b>نبض متابعة الصفقات المفتوحة (${activeSignals.length})</b>`,
      `━━━━━━━━━━━━━━`,
      ...rows,
      `━━━━━━━━━━━━━━`,
      `🕒 متابعة لحظية تلقائية  |  ${cairoTime} القاهرة`
    ].join('\n');
  },

  async sendActiveTradesPulse(activeSignals = []) {
    if (!Array.isArray(activeSignals) || activeSignals.length === 0) return { skipped: true };
    const cairo = getCairoNow();
    const slot = cairo.hh >= 13 ? 'PM_1330' : 'AM_1130';
    const idempKey = `ACTIVE_PULSE_${cairo.dateStr}_${slot}`;
    if (NotificationLedger.hasSent(idempKey)) {
      return { skipped: true, reason: 'already_sent_slot' };
    }
    const msg = this.formatActiveTradesPulse(activeSignals);
    if (!msg) return { skipped: true };
    const sendRes = await this.sendMessage(msg);
    if (sendRes && (sendRes.success || sendRes.ok || sendRes.dryRun)) {
      NotificationLedger.markSent(idempKey);
    }
    return sendRes;
  },

  async sendSignalAlert(quant, aiSummaryText = '', signalObj = null) {
    if (!quant || !quant.tradeSetup || quant.score < 75) return { skipped: true };
    const sigId = (signalObj && signalObj.id) || `${cleanEgxSymbol(quant.symbol)}_${getCairoDateKey()}_${quant.tradeSetup.entry}`;
    const idempKey = `${sigId}:ISSUED`;

    if (NotificationLedger.hasSent(idempKey)) {
      return { skipped: true, reason: 'idempotent_already_sent', idempotencyKey: idempKey };
    }

    const msg = this.formatSignalMessage(quant, aiSummaryText, signalObj);
    if (!msg) return { skipped: true };

    const sendRes = await this.sendMessage(msg);
    if (sendRes && (sendRes.success || sendRes.ok || sendRes.dryRun)) {
      NotificationLedger.markSent(idempKey);
      if (signalObj) {
        if (!signalObj.notifiedEvents) signalObj.notifiedEvents = {};
        signalObj.notifiedEvents.ISSUED = Date.now();
      }
    }
    return sendRes;
  },

  async sendLifecycleAlert(sig, eventType, currentPrice) {
    if (!sig || !sig.id || !eventType) return { skipped: true };
    let idempKey = `${sig.id}:${eventType}`;
    if (eventType === 'TRAILING_UP') {
      idempKey = `${sig.id}:TRAILING_UP:${fmtPrice(sig.trailingSl || sig.sl)}`;
    } else if (eventType === 'LIVE_UPDATE' || eventType === 'FLOW_WARNING') {
      idempKey = `${sig.id}:${eventType}:${getCairoDateKey()}:${sig.tp1Reached ? 'TP2' : 'TP1'}`;
    }
    if (NotificationLedger.hasSent(idempKey)) {
      return { skipped: true, reason: 'idempotent_already_sent', idempotencyKey: idempKey };
    }
    const msg = this.formatLifecycleMessage(sig, eventType, currentPrice);
    if (!msg) return { skipped: true };

    const sendRes = await this.sendMessage(msg);
    if (sendRes && (sendRes.success || sendRes.ok || sendRes.dryRun)) {
      NotificationLedger.markSent(idempKey);
      if (!sig.notifiedEvents) sig.notifiedEvents = {};
      sig.notifiedEvents[eventType] = Date.now();
    }
    return sendRes;
  },

  async sendTokenHealthAlert(errorMsg) {
    const dateKey = getCairoDateKey();
    const dayKey = `HALAN_TOKEN_HEALTH_${dateKey}`;
    if (NotificationLedger.hasSent(dayKey)) {
      return { skipped: true, reason: 'already_notified_today' };
    }
    const cairoTime = getCairoNow().timeStr;
    const msg = [
      `⚠️ <b>تنبيه تقني — انتهت صلاحية توكن حالا (Halan)</b>`,
      ``,
      `📌 <b>الأثر الفوري على المنصة:</b>`,
      `توقف سحب دفتر الأوامر وشريط الصفقات اللحظي من حالا؛ المنصة تعتمد حالياً على بث يونيت الاحتياطي فقط إن كان متصلاً.`,
      ``,
      `🔧 <b>الإجراء المطلوب:</b>`,
      `افتح المنصة واضغط على تحديث توكن حالا لاستعادة الدفتر الكامل.`,
      ``,
      `📝 سبب الفشل: <code>${escapeHtml(String(errorMsg || 'Token expired').slice(0, 140))}</code>`,
      `🕒 توقيت القاهرة: ${cairoTime}`
    ].join('\n');
    const sendRes = await this.sendMessage(msg);
    if (sendRes && (sendRes.success || sendRes.ok || sendRes.dryRun)) {
      NotificationLedger.markSent(dayKey);
    }
    return sendRes;
  },

  async sendYounitHealthAlert(kind, errorMsg) {
    const dateKey = getCairoDateKey();
    const cleanKind = String(kind || 'ERROR').toUpperCase();
    const dayKey = `YOUNIT_HEALTH_${cleanKind}_${dateKey}`;
    if (NotificationLedger.hasSent(dayKey)) {
      return { skipped: true, reason: 'already_notified_today' };
    }
    const cairoTime = getCairoNow().timeStr;
    const msg = [
      `⚠️ <b>تنبيه تقني — تعطل بث يونيت اللحظي (Younit)</b>`,
      ``,
      `📌 <b>الأثر الفوري على المنصة:</b>`,
      `انقطع البث المباشر للصفقات من يونيت (${escapeHtml(cleanKind)})، وتم التحويل التلقائي إلى محرك حالا البديل دون توقف المنصة.`,
      ``,
      `🔧 <b>الإجراء المطلوب:</b>`,
      `راجع حالة مفاتيح Younit من نافذة الإعدادات إذا استمر الانقطاع، أو أعد الربط يدوياً.`,
      ``,
      `📝 تفاصيل الخطأ: <code>${escapeHtml(String(errorMsg || 'Connection interrupted').slice(0, 140))}</code>`,
      `🕒 توقيت القاهرة: ${cairoTime}`
    ].join('\n');
    const sendRes = await this.sendMessage(msg);
    if (sendRes && (sendRes.success || sendRes.ok || sendRes.dryRun)) {
      NotificationLedger.markSent(dayKey);
    }
    return sendRes;
  },

  formatPreWindowAlert(symbol, windowStr, rvol = 1, buyPct = 50, meta = {}) {
    const sym = escapeHtml(cleanEgxSymbol(symbol));
    const winSafe = escapeHtml(windowStr || '10:30');
    const cairoTime = getCairoNow().timeStr;
    const priceLine = meta.price > 0 ? `\n📌 السعر الحالي: <b>${fmtNum(meta.price, 2)} ج.م</b>` : '';
    const histLine = (meta.bullishPct != null)
      ? `\n📈 سجل النافذة تاريخياً: صعود في <b>${Math.round(Number(meta.bullishPct))}%</b> من الجلسات (متوسط حركة ${Number(meta.avgMovePct || 0) >= 0 ? '+' : ''}${fmtNum(meta.avgMovePct || 0, 2)}%)`
      : '';
    return [
      `⚡ <b>تنبيه نافذة سيولة ذهبية — ${sym}</b>`,
      ``,
      `⏰ التوقيت المتوقع للتحرك: <code>${winSafe}</code> (بتوقيت القاهرة)${priceLine}${histLine}`,
      ``,
      `📊 <b>مؤشرات التحفز الآن:</b>`,
      `• حجم التداول النسبي: <b>${fmtNum(rvol, 2)}</b> ضعف المتوسط`,
      `• نسبة الشراء الهجومي: <b>${fmtNum(buyPct, 1)}%</b>`,
      ``,
      `🎯 <b>التوجيه السريع:</b>`,
      `راقب دفتر الأوامر واختراق المقاومة اللحظية عند دخول التوقيت المحدد؛ هذا التنبيه للمتابعة الاستباقية وليس توصية دخول منفردة.`,
      ``,
      `🕒 توقيت القاهرة: ${cairoTime}`
    ].join('\n');
  },

  async sendPreWindowAlert(symbol, windowStr, rvol = 1, buyPct = 50, meta = {}) {
    const cleanSym = cleanEgxSymbol(symbol);
    const idempKey = `PRE_WIN_${cleanSym}_${getCairoDateKey()}_${String(windowStr || '').replace(':', '')}`;
    if (NotificationLedger.hasSent(idempKey)) {
      return { skipped: true, reason: 'already_sent_today' };
    }
    const msg = this.formatPreWindowAlert(cleanSym, windowStr, rvol, buyPct, meta);
    const sendRes = await this.sendMessage(msg);
    if (sendRes && (sendRes.success || sendRes.ok || sendRes.dryRun)) {
      NotificationLedger.markSent(idempKey);
    }
    return sendRes;
  },

  formatPostSessionDigest(data = {}) {
    const sessionDate = escapeHtml(data.sessionDate || getCairoDateKey());
    const stats = data.trackStats || {};
    const today = stats.todayStats || {};
    const issuedToday = Number(today.issuedToday ?? stats.totalSignals ?? 0);
    const winsToday = Number(today.winsToday ?? stats.winsCount ?? stats.wins ?? 0);
    const lossesToday = Number(today.lossesToday ?? stats.lossesCount ?? 0);
    const winRate = Number(today.closedToday > 0 ? today.winRateTodayPct : (stats.winRatePct ?? stats.winRate ?? 0));
    const pnl = Number(today.closedToday > 0 ? today.todayPnlPct : (stats.totalPnlPct ?? 0));
    const activeCount = Number(stats.activeCount ?? 0);
    const activeSyms = Array.isArray(today.activeSymbolsToday) && today.activeSymbolsToday.length
      ? ` (${today.activeSymbolsToday.map(s => escapeHtml(s)).join('، ')})`
      : '';

    const preClose = Array.isArray(data.preCloseCandidates) ? data.preCloseCandidates : [];
    const spoofWarnings = Array.isArray(data.spoofWarnings) ? data.spoofWarnings : [];

    const preCloseLines = preClose.length
      ? preClose.map(s => `• <b>${escapeHtml(s.symbol)}</b> — معدل اندفاع ختامي تاريخي <b>${fmtNum(s.surgeRate, 0)}%</b>`).join('\n')
      : '• لا توجد ترشيحات اندفاع مسائي مؤكدة بناءً على السجل التاريخي.';

    const spoofLines = spoofWarnings.length
      ? spoofWarnings.map(s => `• <b>${escapeHtml(s.symbol)}</b> — مؤشر السحب الوهمي <b>${fmtNum(s.spoofPct, 0)}%</b> (احذر العروض الكاذبة)`).join('\n')
      : '• لا توجد تنبيهات تلاعب مرتفعة في أسهم المفضلة اليوم.';

    return [
      `📊 <b>تقرير ختام جلسة البورصة المصرية — ${sessionDate}</b>`,
      ``,
      `━━━━━━━━━━━━━━`,
      `📈 <b>حصاد توصيات الذكاء الاصطناعي:</b>`,
      `• توصيات صادرة اليوم: <b>${issuedToday}</b>`,
      `• الصفقات المغلقة: <b>${winsToday}</b> رابحة | <b>${lossesToday}</b> خاسرة (نسبة النجاح: <b>${fmtNum(winRate, 1)}%</b>)`,
      `• صافي العائد بعد العمولات: <b>${pnl >= 0 ? '+' : ''}${fmtNum(pnl, 2)}%</b>`,
      `• صفقات لا تزال نشطة للمتابعة: <b>${activeCount}</b>${activeSyms}`,
      ``,
      `━━━━━━━━━━━━━━`,
      `🔥 <b>أقوى أسهم التجميع قبل الإغلاق:</b>`,
      preCloseLines,
      ``,
      `━━━━━━━━━━━━━━`,
      `⚠️ <b>رادار التلاعب وسحب الأوامر اليوم:</b>`,
      spoofLines,
      ``,
      `━━━━━━━━━━━━━━`,
      `💾 <i>تم حفظ جلسة اليوم وتحديث بصمة الأسهم وسجل الأداء وأوزان التعلم على GitHub.</i>`
    ].join('\n');
  },

  async sendPostSessionDigest(digestData) {
    const sessionDate = digestData?.sessionDate || getCairoDateKey();
    const idempKey = `POST_DIGEST_${sessionDate}`;
    if (NotificationLedger.hasSent(idempKey)) {
      return { skipped: true, reason: 'already_sent_today' };
    }
    const msg = this.formatPostSessionDigest(digestData);
    const sendRes = await this.sendMessage(msg);
    if (sendRes && (sendRes.success || sendRes.ok || sendRes.dryRun)) {
      NotificationLedger.markSent(idempKey);
    }
    return sendRes;
  }
};

function getCairoDateKey() {
  return getCairoNow().dateStr;
}

NotificationLedger.load();

module.exports = { TelegramBot, NotificationLedger, escapeHtml };
