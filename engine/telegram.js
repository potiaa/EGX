// ============================================================================
// EGX PRO — Institutional Telegram Bot Alerts with Persistent Idempotency Ledger
// Supports lifecycle transitions: ISSUED, TP1, TP2, SL, CLOSED
// ============================================================================

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const LEDGER_FILE = path.join(DATA_DIR, 'notification_ledger.json');

function ensureDataDir() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  } catch (e) {}
}

const NotificationLedger = {
  sentMap: new Map(), // idempotencyKey -> timestamp
  loaded: false,

  load() {
    if (this.loaded) return;
    this.loaded = true;
    ensureDataDir();
    if (fs.existsSync(LEDGER_FILE)) {
      try {
        const raw = JSON.parse(fs.readFileSync(LEDGER_FILE, 'utf8'));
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
      fs.writeFileSync(LEDGER_FILE, JSON.stringify(obj, null, 2), 'utf8');
    } catch (e) {}
  },

  hasSent(key) {
    this.load();
    return this.sentMap.has(key);
  },

  markSent(key) {
    this.load();
    this.sentMap.set(key, Date.now());
    this.save();
  },

  exportAll() {
    this.load();
    return Object.fromEntries(Array.from(this.sentMap.entries()).slice(-1500));
  },

  importAll(obj) {
    this.load();
    if (obj && typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) {
        this.sentMap.set(k, Number(v) || Date.now());
      }
      this.save();
    }
  }
};

const TelegramBot = {
  isConfigured() {
    const tok = (process.env.TELEGRAM_BOT_TOKEN || '').replace(/^["']|["']$/g, '').trim();
    const chat = (process.env.TELEGRAM_CHAT_ID || '').replace(/^["']|["']$/g, '').trim();
    return Boolean(tok && chat);
  },

  async sendMessage(text) {
    if (!this.isConfigured()) {
      return { skipped: true, reason: 'TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not configured' };
    }
    const token = (process.env.TELEGRAM_BOT_TOKEN || '').replace(/^["']|["']$/g, '').trim();
    const chatId = (process.env.TELEGRAM_CHAT_ID || '').replace(/^["']|["']$/g, '').trim();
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
    const sigId = (signalObj && signalObj.id) || `${quant.symbol}_${Date.now()}`;
    const reasonsList = (signalObj && signalObj.reasons) || quant?.reasons || [];
    const reasonsStr = reasonsList.length ? `\n📋 <b>الأسباب الداعمة:</b> ${reasonsList.slice(0, 4).join(' • ')}` : '';
    const lines = [
      `🚀 <b>EGX PRO | توصية شراء نشطة (Active) — ${quant.grade || signalObj?.grade || 'A'} (${quant.score || signalObj?.score || 85}/100)</b>`,
      `🆔 معرف التوصية: <code>${sigId}</code>`,
      `⏱️ <b>نوع التوصية:</b> ${s.horizonBadge || '⚡ مضاربة لحظية T+0 + قصير الأجل'}`,
      `📌 السهم: <b>${quant.symbol || signalObj?.symbol}</b> | السعر الحالي: <b>${quant.price || s.entry}</b> ج.م`,
      `🎯 الدخول: <code>${s.entry}</code> | ${s.tp1Label || 'الهدف الأول (TP1)'}: <code>${s.tp1}</code> (+${s.netTp1Pct}% صافي)`,
      `🏁 ${s.tp2Label || 'الهدف الثاني (TP2)'}: <code>${s.tp2}</code> | 🛑 وقف الخسارة (SL): <code>${s.sl}</code> (R:R 1:${s.rrRatio || 2})`,
      `📊 RVOL: <b>${quant.rvol || signalObj?.rvol || 1}x</b> | CVD: <b>${quant.tape?.cvd ?? signalObj?.cvd ?? 0}</b>${reasonsStr}`
    ];
    if (aiSummaryText) lines.push(`\n🤖 ${aiSummaryText}`);
    return lines.join('\n');
  },

  formatLifecycleMessage(sig, eventType, currentPrice) {
    if (!sig) return '';
    const priceStr = Number(currentPrice || sig.lastPrice || sig.entry || 0).toFixed(2);
    if (eventType === 'TP1') {
      return [
        `✅ <b>EGX PRO | تحقق الهدف الأول (TP1) — ${sig.symbol}</b>`,
        `🆔 معرف التوصية: <code>${sig.id}</code>`,
        `📌 السعر الحالي: <b>${priceStr} ج.م</b> | الهدف الأول المحقق: <code>${sig.tp1}</code> (+${sig.netTp1Pct}% صافي)`,
        `🛡️ <b>إدارة الصفقة:</b> تم تأمين وقف الخسارة تلقائياً عند نقطة الدخول (<code>${sig.entry}</code>) واستمرار التوصية نحو الهدف الثاني <code>${sig.tp2}</code>.`
      ].join('\n');
    }
    if (eventType === 'TP2') {
      return [
        `🏆 <b>EGX PRO | تحقق الهدف الثاني بالكامل (TP2) — ${sig.symbol}</b>`,
        `🆔 معرف التوصية: <code>${sig.id}</code>`,
        `📌 السعر الحالي: <b>${priceStr} ج.م</b> | الهدف الثاني المحقق: <code>${sig.tp2}</code> (+${sig.netTp2Pct || sig.netTp1Pct}% صافي)`,
        `🔒 <b>الحالة:</b> اكتملت التوصية بنجاح وتم أرشفتها في السجل التاريخي.`
      ].join('\n');
    }
    if (eventType === 'SL') {
      return [
        `🛑 <b>EGX PRO | تفعيل وقف الخسارة (SL) — ${sig.symbol}</b>`,
        `🆔 معرف التوصية: <code>${sig.id}</code>`,
        `📌 السعر الحالي: <b>${priceStr} ج.م</b> | مستوى الوقف: <code>${sig.sl}</code> (${sig.pnlPct}%)`,
        `🔒 <b>الحالة:</b> تم إغلاق التوصية وأرشفتها في السجل التاريخي.`
      ].join('\n');
    }
    if (eventType === 'CLOSED') {
      return [
        `🏁 <b>EGX PRO | انتهاء وإغلاق التوصية (Closed) — ${sig.symbol}</b>`,
        `🆔 معرف التوصية: <code>${sig.id}</code>`,
        `📌 سعر الإغلاق: <b>${priceStr} ج.م</b> | الصافي: <b>${sig.pnlPct >= 0 ? '+' : ''}${sig.pnlPct}%</b>`,
        `🔒 <b>الحالة:</b> انتهت التوصية (${sig.closeReason || 'إغلاق عند التعادل بعد الهدف الأول'}) وتم نقلها للسجل التاريخي.`
      ].join('\n');
    }
    return '';
  },

  async sendSignalAlert(quant, aiSummaryText = '', signalObj = null) {
    if (!quant || !quant.tradeSetup || quant.score < 75) return { skipped: true };
    const sigId = (signalObj && signalObj.id) || `${quant.symbol}_${getCairoDateKey()}_${quant.tradeSetup.entry}`;
    const idempKey = `${sigId}:ISSUED`;

    if (NotificationLedger.hasSent(idempKey)) {
      return { skipped: true, reason: 'idempotent_already_sent', idempotencyKey: idempKey };
    }

    const msg = this.formatSignalMessage(quant, aiSummaryText, signalObj);
    if (!msg) return { skipped: true };

    // Mark in ledger to prevent duplicate sends across concurrent loops or restarts
    NotificationLedger.markSent(idempKey);
    if (signalObj) {
      if (!signalObj.notifiedEvents) signalObj.notifiedEvents = {};
      signalObj.notifiedEvents.ISSUED = Date.now();
    }
    return this.sendMessage(msg);
  },

  async sendLifecycleAlert(sig, eventType, currentPrice) {
    if (!sig || !sig.id || !eventType) return { skipped: true };
    const idempKey = `${sig.id}:${eventType}`;
    if (NotificationLedger.hasSent(idempKey)) {
      return { skipped: true, reason: 'idempotent_already_sent', idempotencyKey: idempKey };
    }
    const msg = this.formatLifecycleMessage(sig, eventType, currentPrice);
    if (!msg) return { skipped: true };

    NotificationLedger.markSent(idempKey);
    if (!sig.notifiedEvents) sig.notifiedEvents = {};
    sig.notifiedEvents[eventType] = Date.now();
    return this.sendMessage(msg);
  },

  async sendTokenHealthAlert(errorMsg) {
    const dayKey = `TOKEN_HEALTH_${getCairoDateKey()}`;
    if (NotificationLedger.hasSent(dayKey)) {
      return { skipped: true, reason: 'already_notified_today' };
    }
    NotificationLedger.markSent(dayKey);
    const msg = [
      `⚠️ <b>EGX PRO | تنبيه صلاحية توكن حالا</b>`,
      `يرجى تحديث توكن حالا قبل بدء الجلسة لضمان استمرار رصد الدفتر والصفقات.`,
      `التفاصيل: <code>${String(errorMsg || 'Token expired').slice(0, 120)}</code>`
    ].join('\n');
    return this.sendMessage(msg);
  }
};

function getCairoDateKey() {
  try {
    return new Date().toLocaleDateString('sv-SE', { timeZone: 'Africa/Cairo' });
  } catch (e) {
    return new Date().toISOString().slice(0, 10);
  }
}

NotificationLedger.load();

module.exports = { TelegramBot, NotificationLedger };
