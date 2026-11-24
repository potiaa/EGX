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
    const safeReasons = reasonsList.slice(0, 3).map(r => escapeHtml(r)).join('، ');
    const buyPct = Number(quant?.tape?.buyPct ?? signalObj?.metricsSnapshot?.buyPct ?? 50);
    const cvd = Number(quant?.tape?.cvd ?? signalObj?.metricsSnapshot?.cvd ?? 0);
    const rvol = Number(quant?.rvol ?? signalObj?.metricsSnapshot?.rvol ?? 1);
    const price = fmtNum(quant?.price || s.entry, 2);
    const cairoTime = getCairoNow().timeStr;

    const lines = [
      `🟢 <b>توصية شراء جديدة — ${sym}</b>`,
      `التقييم الكمي: <b>${grade} (${score} / 100)</b>`,
      `الأفق والتسوية: <b>${horizonText}</b>`,
      ``,
      `📌 السعر الحالي: <b>${price} ج.م</b>`,
      `🎯 سعر الدخول: <code>${fmtNum(s.entry, 2)}</code> ج.م`,
      `✅ الهدف الأول: <code>${fmtNum(s.tp1, 2)}</code> ج.م (صافي +${fmtNum(s.netTp1Pct, 2)}% بعد العمولة)`,
      `🏆 الهدف الثاني: <code>${fmtNum(s.tp2, 2)}</code> ج.م (صافي +${fmtNum(s.netTp2Pct ?? s.netTp1Pct, 2)}% بعد العمولة)`,
      `🛑 وقف الخسارة: <code>${fmtNum(s.sl, 2)}</code> ج.م (مخاطرة -${fmtNum(s.riskPct, 2)}%)`,
      `⚖️ صافي العائد للمخاطرة: <b>1 إلى ${fmtNum(s.rrRatio || 1.5, 2)}</b>`,
      ``,
      `📊 <b>السيولة والتدفق:</b>`,
      `• حجم التداول النسبي: <b>${fmtNum(rvol, 2)}</b> ضعف المتوسط`,
      `• نسبة الشراء الهجومي: <b>${fmtNum(buyPct, 1)}%</b> (صافي تدفق ${cvd >= 0 ? 'إيجابي' : 'متوازن'})`
    ];
    if (safeReasons) lines.push(`• أسباب الدخول: ${safeReasons}`);
    if (aiSummaryText) {
      lines.push(``, `💡 <b>ملخص المحلل الذكي:</b>`, escapeHtml(String(aiSummaryText).trim()));
    }
    lines.push(``, `🕒 توقيت القاهرة: ${cairoTime} | المعرف: <code>${sigId}</code>`);
    return lines.join('\n');
  },

  formatLifecycleMessage(sig, eventType, currentPrice) {
    if (!sig) return '';
    const sym = escapeHtml(cleanEgxSymbol(sig.symbol));
    const sigId = escapeHtml(sig.id);
    const priceStr = fmtNum(currentPrice || sig.lastPrice || sig.entry || 0, 2);
    const cairoTime = getCairoNow().timeStr;
    const feePct = Number(sig.breakevenPct || 0.55);
    const feeBePrice = fmtNum(Number(sig.entry || 0) * (1 + feePct / 100), 2);
    const settlement = escapeHtml(sig.settlement || (sig.isT0 ? 'T0' : 'T2'));

    if (eventType === 'TP1') {
      return [
        `✅ <b>تحقق الهدف الأول — ${sym}</b>`,
        ``,
        `📌 السعر الحالي: <b>${priceStr} ج.م</b>`,
        `🎯 سعر الدخول كان: <code>${fmtNum(sig.entry, 2)}</code> ج.م`,
        `💰 صافي الربح المحقق: <b>+${fmtNum(sig.netTp1Pct, 2)}%</b> (بعد خصم عمولة ${feePct}%)`,
        ``,
        `🛡️ <b>إدارة الصفقة الآن:</b>`,
        `• تم تأمين الصفقة تلقائياً برفع الوقف إلى: <code>${feeBePrice}</code> ج.م (نقطة التعادل الشاملة للعمولة)`,
        `• الإجراء المقترح: جني نصف الكمية وتأمين الربح، وترك المتبقي نحو الهدف الثاني <code>${fmtNum(sig.tp2, 2)}</code> ج.م`,
        ``,
        `🕒 توقيت القاهرة: ${cairoTime} | المعرف: <code>${sigId}</code>`
      ].join('\n');
    }
    if (eventType === 'TP2') {
      return [
        `🏆 <b>تحقق الهدف الثاني بالكامل — ${sym}</b>`,
        ``,
        `📌 سعر التنفيذ: <b>${priceStr} ج.م</b>`,
        `🎯 سعر الدخول كان: <code>${fmtNum(sig.entry, 2)}</code> ج.م`,
        `💰 صافي الربح الإجمالي: <b>+${fmtNum(sig.netTp2Pct ?? sig.netTp1Pct, 2)}%</b> (بعد خصم عمولة ${feePct}%)`,
        ``,
        `🔒 <b>حالة التوصية:</b>`,
        `اكتملت أهداف الصفقة بنجاح وتم إغلاقها وأرشفتها في سجل الأداء.`,
        ``,
        `🕒 توقيت القاهرة: ${cairoTime} | المعرف: <code>${sigId}</code>`
      ].join('\n');
    }
    if (eventType === 'SL') {
      const settleAdvice = settlement === 'T0'
        ? `نوع تسوية السهم: T+0 (مؤهل للبيع الفوري في نفس الجلسة). يُنصح بالالتزام بتفعيل الوقف وتفادي تعميق الخسارة.`
        : `نوع تسوية السهم: ${settlement}. التزم بتنفيذ الوقف فور إتاحة البيع وفق قواعد التسوية.`;
      return [
        `🛑 <b>تفعيل وقف الخسارة — ${sym}</b>`,
        ``,
        `📌 السعر الحالي: <b>${priceStr} ج.م</b>`,
        `🛑 مستوى الوقف: <code>${fmtNum(sig.sl, 2)}</code> ج.م (الدخول كان ${fmtNum(sig.entry, 2)})`,
        `📉 صافي النتيجة: <b>${fmtNum(sig.pnlPct, 2)}%</b> (شاملة عمولة ${feePct}%)`,
        ``,
        `⚠️ <b>تنبيه التنفيذ والتسوية:</b>`,
        settleAdvice,
        ``,
        `🔒 <b>حالة التوصية:</b>`,
        `تم إغلاق التوصية وأرشفتها في سجل الأداء.`,
        ``,
        `🕒 توقيت القاهرة: ${cairoTime} | المعرف: <code>${sigId}</code>`
      ].join('\n');
    }
    if (eventType === 'CLOSED') {
      const reasonSafe = escapeHtml(sig.closeReason || 'خروج وتأمين عند مستوى الحماية المتحرك');
      const pnl = Number(sig.pnlPct || 0);
      return [
        `🏁 <b>إغلاق وتأمين الصفقة — ${sym}</b>`,
        ``,
        `📌 سعر الإغلاق: <b>${priceStr} ج.م</b>`,
        `🎯 سعر الدخول كان: <code>${fmtNum(sig.entry, 2)}</code> ج.م`,
        `📊 صافي النتيجة: <b>${pnl >= 0 ? '+' : ''}${fmtNum(pnl, 2)}%</b> (بعد العمولات)`,
        ``,
        `📝 <b>سبب الإغلاق:</b>`,
        reasonSafe,
        ``,
        `🔒 <b>حالة التوصية:</b>`,
        `انتهت الصفقة وتم نقلها إلى سجل الأداء التاريخي.`,
        ``,
        `🕒 توقيت القاهرة: ${cairoTime} | المعرف: <code>${sigId}</code>`
      ].join('\n');
    }
    return '';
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
    const idempKey = `${sig.id}:${eventType}`;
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
