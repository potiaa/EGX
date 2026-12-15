// ============================================================================
// EGX PRO — Phase 4+ Gemini AI Analyst, Stateful Recommendation Lifecycle & Self-Scoring
// ============================================================================

const fs = require('fs');
const path = require('path');
const { getCairoNow, fastCairoParts, isEgxContinuousTradingNow, getDataDir, cleanEgxSymbol } = require('./infra');

function getTrackRecordFile() {
  return path.join(getDataDir(), 'track_record.json');
}
const ENV_PATHS = [
  path.join(__dirname, '..', '.env'),
  '/etc/secrets/.env'
];

// Load .env variables safely if present on disk without overriding existing process.env
function loadLocalEnvFiles() {
  for (const p of ENV_PATHS) {
    try {
      if (fs.existsSync(p)) {
        const content = fs.readFileSync(p, 'utf8');
        content.split(/\r?\n/).forEach(line => {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) return;
          const eqIdx = trimmed.indexOf('=');
          if (eqIdx > 0) {
            const k = trimmed.slice(0, eqIdx).trim();
            const v = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
            if (k && v && !process.env[k]) {
              process.env[k] = v;
            }
          }
        });
      }
    } catch (e) {}
  }
}
loadLocalEnvFiles();

let runtimeGeminiKeyOverride = null;
let runtimeCoarenaKeyOverride = null;

const COARENA_BASE_URL = (process.env.COARENA_BASE_URL || 'https://coarena.ai/api/v1').replace(/\/+$/, '');
const COARENA_ANTHROPIC_BASE_URL = (process.env.COARENA_ANTHROPIC_BASE_URL || 'https://coarena.ai/api').replace(/\/+$/, '');
const COARENA_FLASH_MODEL = (process.env.COARENA_FLASH_MODEL || 'gemini-3-8-flash').trim();
const COARENA_PRO_MODEL = (process.env.COARENA_PRO_MODEL || 'gpt-6-luna').trim();
const COARENA_FALLBACK_MODEL = (process.env.COARENA_FALLBACK_MODEL || 'deepseek-v4-1-flash-1017').trim();

function resolveCoarenaApiKey() {
  loadLocalEnvFiles();
  const raw = runtimeCoarenaKeyOverride
    || process.env.COARENA_API_KEY
    || '';
  return String(raw).replace(/^["']|["']$/g, '').trim();
}

function resolveGeminiApiKey() {
  loadLocalEnvFiles();
  const raw = runtimeGeminiKeyOverride
    || process.env.GEMINI_API_KEY
    || process.env.GOOGLE_API_KEY
    || process.env.GEMINI_KEY
    || process.env.GOOGLE_GEMINI_API_KEY
    || '';
  return String(raw).replace(/^["']|["']$/g, '').trim();
}

function setRuntimeGeminiKey(key) {
  const clean = String(key || '').replace(/^["']|["']$/g, '').trim();
  if (clean) {
    if (clean.startsWith('coa_')) {
      runtimeCoarenaKeyOverride = clean;
      process.env.COARENA_API_KEY = clean;
    } else {
      runtimeGeminiKeyOverride = clean;
      process.env.GEMINI_API_KEY = clean;
    }
  }
}

const GEMINI_FLASH_MODEL = (process.env.GEMINI_FLASH_MODEL || 'gemini-2.5-flash').trim();
const GEMINI_PRO_MODEL = (process.env.GEMINI_PRO_MODEL || 'gemini-2.5-pro').trim();

// Per-symbol cooldown cache for auto-analysis to protect free-tier quota
const aiSummaryCache = new Map(); // symbol -> { text, model, createdAt, score }

// استدعاء Coarena Model API (OpenAI-compatible) مع إمكانية تصنيف الردود
async function callCoarena(prompt, { model = COARENA_PRO_MODEL, systemInstruction = '', timeoutMs = 18000 } = {}) {
  const apiKey = resolveCoarenaApiKey();
  if (!apiKey) {
    return { ok: false, keyMissing: true, skipped: true, reason: 'COARENA_API_KEY غير متاح' };
  }

  const runModel = async (targetModel) => {
    const url = `${COARENA_BASE_URL}/chat/completions`;
    const messages = [];
    if (systemInstruction) {
      messages.push({ role: 'system', content: systemInstruction });
    }
    messages.push({ role: 'user', content: prompt });

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: targetModel,
        messages,
        temperature: 0.3,
        max_tokens: 4096
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      let cleanReason = `HTTP ${res.status}`;
      try {
        const parsedErr = JSON.parse(errTxt);
        if (parsedErr?.error?.message) cleanReason = `${res.status}: ${parsedErr.error.message}`;
      } catch (e) {
        if (errTxt) cleanReason = `${res.status}: ${errTxt.slice(0, 160)}`;
      }
      throw new Error(`Coarena (${targetModel}) -> ${cleanReason}`);
    }

    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content || '';
    if (!content.trim()) {
      throw new Error(`Coarena (${targetModel}) returned empty content`);
    }

    const rawId = res.headers.get('x-coarena-request-id') || res.headers.get('x-request-id') || json?.id || null;
    const requestId = rawId ? String(rawId).trim().replace(/^chatcmpl-/, 'req_') : null;
    return {
      ok: true,
      provider: 'coarena',
      model: json?.model || targetModel,
      text: content.trim(),
      requestId
    };
  };

  const runAnthropicCompatible = async (targetModel) => {
    const url = `${COARENA_ANTHROPIC_BASE_URL}/v1/messages`;
    const body = {
      model: targetModel,
      max_tokens: 4096,
      temperature: 0.3,
      messages: [{ role: 'user', content: prompt }]
    };
    if (systemInstruction) body.system = systemInstruction;

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'Authorization': `Bearer ${apiKey}`,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new Error(`Coarena Anthropic (${targetModel}) -> HTTP ${res.status}: ${errTxt.slice(0, 140)}`);
    }
    const json = await res.json();
    const content = Array.isArray(json?.content)
      ? json.content.filter(b => b && b.type === 'text').map(b => b.text).join('\n')
      : '';
    if (!content.trim()) {
      throw new Error(`Coarena Anthropic (${targetModel}) returned empty content`);
    }
    const rawId = res.headers.get('x-coarena-request-id') || res.headers.get('x-request-id') || json?.id || null;
    const requestId = rawId ? String(rawId).trim().replace(/^msg_/, 'req_') : null;
    return {
      ok: true,
      provider: 'coarena',
      model: json?.model || targetModel,
      text: content.trim(),
      requestId
    };
  };

  const candidateModels = [];
  if (model) candidateModels.push(model);
  if (!candidateModels.includes(COARENA_PRO_MODEL)) candidateModels.push(COARENA_PRO_MODEL);
  if (!candidateModels.includes(COARENA_FLASH_MODEL)) candidateModels.push(COARENA_FLASH_MODEL);
  if (!candidateModels.includes(COARENA_FALLBACK_MODEL)) candidateModels.push(COARENA_FALLBACK_MODEL);

  const errors = [];
  const startedAt = Date.now();
  const totalBudgetMs = Math.max(timeoutMs * 2, 45000);
  for (const m of candidateModels) {
    if (Date.now() - startedAt >= totalBudgetMs) {
      errors.push('Coarena total timeout budget exceeded');
      break;
    }
    try {
      return await runModel(m);
    } catch (err) {
      const msg = String(err.message || err);
      errors.push(msg);
      if (/\b401\b/.test(msg)) break; // Invalid key: fail fast across all models
      if (/\b402\b/.test(msg)) continue; // Paid tier model: skip redundant Anthropic retry for same model
      if (Date.now() - startedAt >= totalBudgetMs) break;
      try {
        return await runAnthropicCompatible(m);
      } catch (anthErr) {
        const aMsg = String(anthErr.message || anthErr);
        errors.push(aMsg);
        if (/\b401\b/.test(aMsg)) break;
      }
    }
  }
  return { ok: false, keyMissing: false, error: errors.join(' | ') };
}

// إرسال تقييم الرد إلى Coarena Feedback API (POST https://coarena.ai/api/v1/feedback)
async function sendCoarenaFeedback(requestId, rating = 'up', note = null) {
  if (!requestId) return { ok: false, error: 'request_id is required' };
  const apiKey = resolveCoarenaApiKey();
  if (!apiKey) return { ok: false, error: 'COARENA_API_KEY غير متاح' };
  const cleanReqId = String(requestId).trim().replace(/^(?:chatcmpl-|msg_)/, 'req_');
  const rawRating = String(rating || 'up').trim().toLowerCase();
  const cleanRating = (rawRating === 'down' || rawRating === 'bad' || rawRating === '-1' || rawRating === 'false') ? 'bad' : 'good';

  try {
    const res = await fetch(`${COARENA_BASE_URL}/feedback`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        request_id: cleanReqId,
        rating: cleanRating,
        ...(note ? { note } : {})
      }),
      signal: AbortSignal.timeout(6000)
    });
    const json = await res.json();
    return { ok: res.ok, status: res.status, data: json };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function callGemini(prompt, { model = GEMINI_FLASH_MODEL, systemInstruction = '', timeoutMs = 18000 } = {}) {
  const apiKey = resolveGeminiApiKey();
  if (!apiKey) {
    return { ok: false, keyMissing: true, skipped: true, reason: 'GEMINI_API_KEY غير مضاف في متغيرات البيئة' };
  }

  const runModel = async (targetModel) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const body = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.3, maxOutputTokens: 2048 }
    };
    if (systemInstruction) {
      body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      let cleanReason = `HTTP ${res.status}`;
      try {
        const parsedErr = JSON.parse(errTxt);
        if (parsedErr?.error?.message) cleanReason = `${res.status}: ${parsedErr.error.message}`;
      } catch (e) {
        if (errTxt) cleanReason = `${res.status}: ${errTxt.slice(0, 160)}`;
      }
      throw new Error(`Gemini (${targetModel}) -> ${cleanReason}`);
    }
    const json = await res.json();
    const parts = json?.candidates?.[0]?.content?.parts || [];
    const text = parts
      .filter(p => p && !p.thought && typeof p.text === 'string')
      .map(p => p.text)
      .join('\n')
      .trim() || String(parts[0]?.text || '').trim();
    if (!text.trim()) {
      throw new Error(`Gemini (${targetModel}) returned an empty response`);
    }
    return { ok: true, provider: 'gemini', model: targetModel, text: text.trim(), requestId: null };
  };

  // Ordered fallback chain so if Pro hits free-tier rate limits or model availability, Flash responds immediately
  const candidateModels = [];
  if (model) candidateModels.push(model);
  if (!candidateModels.includes(GEMINI_FLASH_MODEL)) candidateModels.push(GEMINI_FLASH_MODEL);
  if (!candidateModels.includes('gemini-2.0-flash')) candidateModels.push('gemini-2.0-flash');

  const errors = [];
  for (const m of candidateModels) {
    try {
      return await runModel(m);
    } catch (err) {
      errors.push(err.message);
    }
  }
  return { ok: false, keyMissing: false, error: errors.join(' | ') };
}

// محرك ذكاء اصطناعي موحد: الأولوية لـ Coarena Free Models مع fallback تلقائي إلى Gemini
async function callAiModel(prompt, { coarenaModel = COARENA_PRO_MODEL, geminiModel = GEMINI_FLASH_MODEL, systemInstruction = '', timeoutMs = 18000 } = {}) {
  // 1. محاولة استدعاء Coarena أولاً (نماذج GPT-6 Luna / Gemini 3.8 Flash / DeepSeek V4.1)
  const coarenaRes = await callCoarena(prompt, { model: coarenaModel, systemInstruction, timeoutMs });
  if (coarenaRes.ok && coarenaRes.text) {
    return coarenaRes;
  }

  // 2. إذا تعذر الاتصال بـ Coarena، محاولة Google Gemini مباشرة
  const geminiRes = await callGemini(prompt, { model: geminiModel, systemInstruction, timeoutMs });
  if (geminiRes.ok && geminiRes.text) {
    return geminiRes;
  }

  return {
    ok: false,
    keyMissing: coarenaRes.keyMissing && geminiRes.keyMissing,
    error: [coarenaRes.error || coarenaRes.reason, geminiRes.error || geminiRes.reason].filter(Boolean).join(' | ')
  };
}

function buildQuantContextPrompt(quant, dna, egx30Quote) {
  return JSON.stringify({
    symbol: quant?.symbol,
    price: quant?.price,
    confluenceScore: quant?.score,
    grade: quant?.grade,
    verdict: quant?.verdict,
    reasons: quant?.reasons || [],
    rvol: quant?.rvol,
    rsVsEgx30: quant?.rsVsEgx30,
    rsi14: quant?.rsi14,
    er20: quant?.er20 ?? null,
    sectorChangePct: quant?.sectorChangePct ?? 0,
    volumeProfile: quant?.volumeProfile || null,
    vwap: quant?.vwap,
    squeeze: quant?.squeeze,
    smc: quant?.smc,
    tape: quant?.tape ? {
      cvd: quant.tape.cvd,
      buyPct: quant.tape.buyPct,
      cvdDivergence: quant.tape.cvdDivergence,
      whaleVWAP: quant.tape.whaleVWAP,
      sweepsCount: (quant.tape.sweeps || []).length,
      splitClustersCount: (quant.tape.splitClusters || []).length
    } : null,
    book: quant?.book ? {
      bestBid: quant.book.bestBid,
      bestAsk: quant.book.bestAsk,
      nearBidRatio: quant.book.nearBidRatio,
      totalBidRatio: quant.book.totalBidRatio,
      maxBidWall: quant.book.maxBidWall,
      maxAskWall: quant.book.maxAskWall,
      liquidityVacuum: quant.book.liquidityVacuum,
      wallEvent: quant.book.wallEvent,
      l2v2: quant.book.l2v2 || null
    } : null,
    orderFlow: quant?.orderFlow,
    trendRegime: quant?.trendRegime,
    gate1: quant?.gate1 ? {
      decision: quant.gate1.decision,
      gate1Passed: quant.gate1.gate1Passed,
      requiredScore: quant.gate1.requiredScore,
      blockers: quant.gate1.blockers,
      sizing: quant.gate1.sizing,
      exposure: quant.gate1.exposure
    } : null,
    tradeSetup: (quant?.gate1 && !quant.gate1.gate1Passed) ? null : quant?.tradeSetup,
    dnaSignals: quant?.dnaSignals || null,
    stockDna: dna || null,
    egx30: egx30Quote || null
  });
}

async function generateAutoSignalSummary(quant, dna, egx30Quote) {
  if (!quant || !quant.symbol) return null;
  const cached = aiSummaryCache.get(quant.symbol);
  const now = Date.now();
  if (cached && (now - cached.createdAt < 4 * 60 * 1000) && Math.abs(cached.score - quant.score) < 8) {
    return cached;
  }

  const sys = 'أنت محلل كمي خبير في البورصة المصرية (EGX) متخصص في السكالبينج والمضاربة قصيرة الأجل. اكتب تشخيصاً موجزاً وحاسماً باللغة العربية (RTL) في 3 سطور فقط بناءً على الأرقام المرسلة بدون اختراع أي أرقام.';
  const prompt = `حلل السهم التالي وأعطِ خلاصة قرار السكالبينج وقصير الأجل:\n${buildQuantContextPrompt(quant, dna, egx30Quote)}`;
  const res = await callAiModel(prompt, { coarenaModel: COARENA_FLASH_MODEL, geminiModel: GEMINI_FLASH_MODEL, systemInstruction: sys });

  if (res.ok && res.text) {
    const out = { text: res.text, model: res.model, provider: res.provider || 'coarena', requestId: res.requestId || null, createdAt: now, score: quant.score };
    if (aiSummaryCache.has(quant.symbol)) aiSummaryCache.delete(quant.symbol);
    aiSummaryCache.set(quant.symbol, out);
    while (aiSummaryCache.size > 100) {
      const oldestKey = aiSummaryCache.keys().next().value;
      if (!oldestKey) break;
      aiSummaryCache.delete(oldestKey);
    }
    return out;
  }
  return null;
}

// Rich analytical engine grounded in real quant/tape/book/DNA data when Gemini is unreachable
function buildDeepAnalyticalReport(question, quant, dna, egx30Quote, diagInfo = {}) {
  const sym = quant?.symbol || 'COMI';
  const price = Number(quant?.price || 0);
  const score = Number(quant?.score || 50);
  const grade = quant?.grade || 'C';
  const rvol = Number(quant?.rvol || 1);
  const rsi = Number(quant?.rsi14 || 50);
  const vwap = Number(quant?.vwap?.vwap || price);
  const mvwap = Number(quant?.vwap?.mvwap || vwap);
  const cvd = Number(quant?.tape?.cvd || 0);
  const buyPct = Number(quant?.tape?.buyPct ?? 50);
  const cvdDiv = quant?.tape?.cvdDivergence || 'none';
  const sweeps = (quant?.tape?.sweeps || []).length;
  const splits = (quant?.tape?.splitClusters || []).length;
  const nearBid = Number(quant?.book?.nearBidRatio ?? 50);
  const maxBid = quant?.book?.maxBidWall || { price: 0, qty: 0 };
  const maxAsk = quant?.book?.maxAskWall || { price: 0, qty: 0 };
  const fillRate = Number(quant?.orderFlow?.fillRatePct ?? 0);
  const spoofPct = Number(quant?.orderFlow?.spoofIndexPct ?? 0);
  const rs = Number(quant?.rsVsEgx30 || 0);
  const setup = quant?.tradeSetup;

  const qLower = String(question || '').toLowerCase();
  const isMakerIntent = qLower.includes('ميكر') || qLower.includes('يجمع') || qLower.includes('يصرف');
  const isShortTerm = qLower.includes('اتجاه') || qLower.includes('قصير') || qLower.includes('بصمة');

  let makerDiagnosis = 'توازن ومراقبة بين القوى الشرائية والبيعية';
  if (cvd > 0 && nearBid >= 58 && buyPct >= 55) {
    makerDiagnosis = 'تجميع مؤسسي نشط وامتصاص للعروض (Accumulation & Bid Support)';
  } else if (cvd < 0 && nearBid <= 42 && buyPct <= 45) {
    makerDiagnosis = 'تصريف وضغط بيعي على الطلبات (Distribution & Ask Pressure)';
  } else if (cvdDiv === 'bullish') {
    makerDiagnosis = 'تجميع خفي (انحراف إيجابي في الدلتا التراكمية CVD مقابل السعر)';
  } else if (cvdDiv === 'bearish') {
    makerDiagnosis = 'تصريف خفي (انحراف سلبي في الدلتا التراكمية CVD عند القمم)';
  } else if (price > vwap && rvol >= 1.2) {
    makerDiagnosis = 'سيطرة شرائية فوق متوسط السعر المرجح بالحجم (VWAP)';
  }

  const lines = [
    `📊 **التحليل الكمي المعمق لسهم ${sym} — السعر: ${price > 0 ? price.toFixed(2) : '--'} ج.م | التقييم: Grade ${grade} (${score}/100)**`,
    ``
  ];

  const dnaExtras = [];
  if (dna?.lastSessionDate) dnaExtras.push(`آخر جلسة ${dna.lastSessionDate}`);
  if (Number(dna?.vwapRespectPct || 0) > 0) dnaExtras.push(`احترام VWAP ${dna.vwapRespectPct}%`);
  if (Number(dna?.opening15mBreakoutWinPct || 0) > 0) dnaExtras.push(`اختراق الافتتاح 15د ${dna.opening15mBreakoutWinPct}%`);
  if (Number(dna?.avg5mRangePct || 0) > 0) dnaExtras.push(`تذبذب 5د ${dna.avg5mRangePct}%`);
  const dnaExtrasStr = dnaExtras.length ? ` | ${dnaExtras.join(' | ')}` : '';
  const scalp5mStr = (dna?.bestScalp5mWindows || []).length
    ? ` | نوافذ 5د: ${(dna.bestScalp5mWindows || []).map(w => `${w.window} (${w.bullishPct}%)`).join(' ، ')}`
    : '';

  if (isMakerIntent) {
    lines.push(
      `🕵️ **تشخيص سلوك ونية صانع السوق (الميكر):**`,
      `• **الحكم اللحظي:** ${makerDiagnosis} (${quant?.verdict || 'مراقبة'}).`,
      `• **قراءة شريط الصفقات (Tape Flow):** صافي الدلتا التراكمية **CVD = ${cvd >= 0 ? '+' : ''}${cvd.toLocaleString()}** | نسبة الشراء الهجومي **${buyPct}%** | مسح مستويات (Sweeps): **${sweeps}** | أوامر مجزأة (Iceberg/Splits): **${splits}**.`,
      `• **قراءة دفتر الأوامر (Order Book):** سيولة الطلب القريب **${nearBid}%** | أقوى حائط دعم (طلب): **${maxBid.price > 0 ? maxBid.price.toFixed(2) + ' ج.م (' + Number(maxBid.qty || 0).toLocaleString() + ' سهم)' : 'غير مرصود'}** | أقوى حائط مقاومة (عرض): **${maxAsk.price > 0 ? maxAsk.price.toFixed(2) + ' ج.م (' + Number(maxAsk.qty || 0).toLocaleString() + ' سهم)' : 'غير مرصود'}**.`,
      `• **مؤشر جدية الأوامر:** معدل التنفيذ الفعلي **${fillRate}%** مقابل مؤشر السحب/المناورة **${spoofPct}%**${dnaExtrasStr}.`
    );
  } else if (isShortTerm) {
    const topWins = (dna?.topTimeWindows || []).map(w => `${w.window} (صعود ${w.bullishPct}%)`).join(' ، ') || '10:30-11:30 و 13:30-14:15';
    lines.push(
      `📈 **تقييم الاتجاه قصير الأجل ومقارنة الأداء (RS vs EGX30):**`,
      `• **الموقع السعري والزخم:** السعر الحالي (${price.toFixed(2)}) يتداول ${price >= vwap ? 'أعلى' : 'أدنى'} خط **VWAP (${vwap.toFixed(2)})** وخط **MVWAP (${mvwap.toFixed(2)})** | مؤشر القوة النسبية **RSI(14) = ${rsi.toFixed(1)}** | الحجم النسبي **RVOL = ${rvol.toFixed(2)}x**.`,
      `• **القوة النسبية مقابل المؤشر الثلاثيني:** **${rs >= 0 ? '+' : ''}${rs.toFixed(2)}%** (${rs >= 0 ? 'أقوى من السوق العام' : 'أضعف من السوق العام'}).`,
      `• **بصمة السهم التاريخية (Stock DNA):** متوسط المدى اليومي **ATR = ${dna?.dailyAtrPct || 2.5}%** | احتمالية النفضة الصباحية **${dna?.morningShakeoutRatePct || 0}%** | احتمالية اندفاع الإغلاق **${dna?.preCloseSurgeRatePct || 0}%** | أفضل نوافذ الحركة: **${topWins}**${scalp5mStr}${dnaExtrasStr}.`
    );
  } else {
    lines.push(
      `⚡ **خطة التداول والسكالبينج اللحظية:**`,
      `• **الحالة الفنية والسيولة:** ${quant?.verdict || 'مراقبة'} | **RVOL:** ${rvol.toFixed(2)}x | **RSI(14):** ${rsi.toFixed(1)} | **VWAP:** ${vwap.toFixed(2)} ج.م | **CVD:** ${cvd >= 0 ? '+' : ''}${cvd.toLocaleString()} (${buyPct}% شراء).`,
      `• **توازن الدفتر:** نسبة الطلب القريب **${nearBid}%** | دعم الدفتر: **${maxBid.price || '--'}** | مقاومة الدفتر: **${maxAsk.price || '--'}**${dnaExtrasStr}${scalp5mStr}.`
    );
  }

  if (quant?.reasons && quant.reasons.length) {
    lines.push(`• **إشارات التوافق المرصودة:** ${quant.reasons.join(' • ')}.`);
  }
  if (quant?.trendRegime) {
    lines.push(`• **الاتجاه العام (EMA20/EMA50):** ${quant.trendRegime === 'UPTREND' ? 'صاعد (UPTREND)' : (quant.trendRegime === 'DOWNTREND' ? 'هابط (DOWNTREND)' : 'عرضي (SIDEWAYS)')}.`);
  }

  const gate1 = quant?.gate1;
  if (gate1 && !gate1.gate1Passed) {
    const blockersStr = (gate1.blockers || []).slice(0, 4).join(' • ') || 'لم تستوفِ معايير الانضباط المؤسسي';
    lines.push(
      ``,
      `⛔ **قرار بوابة الانضباط المؤسسي (Gate 1): ${gate1.decision} — مرفوض للشراء حالياً**`,
      `• **أسباب الحجب:** ${blockersStr}.`
    );
  } else if (setup) {
    lines.push(
      ``,
      `🎯 **التوصية المعتمدة (${setup.horizonBadge || setup.settlement}):**`,
      `• **سعر الدخول:** \`${setup.entry}\` ج.م`,
      `• **${setup.tp1Label || 'الهدف الأول (TP1)'}:** \`${setup.tp1}\` ج.م (صافي ربح **+${setup.netTp1Pct}%** بعد العمولات)`,
      `• **${setup.tp2Label || 'الهدف الثاني (TP2)'}:** \`${setup.tp2}\` ج.م (صافي ربح **+${setup.netTp2Pct || setup.netTp1Pct}%**)`,
      `• **وقف الخسارة (SL):** \`${setup.sl}\` ج.م (مخاطرة **-${setup.riskPct}%** | صافي العائد للمخاطرة **R:R 1:${setup.rrRatio}**)`
    );
  } else {
    const watchSupport = maxBid.price > 0 ? maxBid.price.toFixed(2) : (vwap > 0 ? (vwap * 0.99).toFixed(2) : '--');
    const watchRes = maxAsk.price > 0 ? maxAsk.price.toFixed(2) : (vwap > 0 ? (vwap * 1.015).toFixed(2) : '--');
    lines.push(
      ``,
      `🛡️ **قرار إدارة المخاطر:** درجة التوافق الحالية (**${score}/100**) أو شروط البوابة لا تسمح بإصدار توصية شراء مؤكدة حالياً. يُنصح بمراقبة ارتكاز السعر فوق الدعم **${watchSupport} ج.م** أو اختراق المقاومة **${watchRes} ج.م** بحجم تداول يفوق **1.25x**.`
    );
  }

  if (diagInfo.keyMissing) {
    lines.push(`\nℹ️ *(تنبيه: لم يتم العثور على مفتاح \`COARENA_API_KEY\` أو \`GEMINI_API_KEY\` في بيئة السيرفر الحالية؛ تم توليد هذا التحليل مباشرة من محرك البيانات الكمية اللحظي للمنصة).*`);
  } else if (diagInfo.error) {
    lines.push(`\n⚠️ *(حالة اتصال Gemini API: تعذر الوصول للنموذج الخارجي حالياً [${diagInfo.error.slice(0, 140)}] — تم عرض التحليل الكمي الكامل من بيانات السهم الحية).*`);
  }

  return lines.join('\n');
}

async function answerCopilotQuestion(question, quant, dna, egx30Quote, usePro = true) {
  const sym = quant?.symbol || 'COMI';
  const sys = [
    'أنت المحلل الذكي المدمج في منصة EGX PRO (أقوى منصة احترافية للبورصة المصرية).',
    'أنت خبير عالمي في التداول اللحظي (T+0 Scalping)، قراءة دفتر الأوامر (Order Book)، شريط الصفقات (Tape Reading & CVD)، وسلوك صانع السوق (الميكر).',
    `ابدأ تحليلك دائماً بذكر رمز السهم المعني (${sym}) بوضوح في أول سطر.`,
    'أجب باللغة العربية الاحترافية الواضحة (RTL) في نقاط منظمة ومحددة بالأرقام مباشرة من البيانات المرفقة دون عبارات إنشائية أو روتينية.',
    'حدد بوضوح: 1) قراءة نية الميكر والسيولة (CVD, RVOL, VWAP, الدفتر) 2) مستويات الدعم والمقاومة الفورية 3) خطة العمل الدقيقة وإدارة المخاطر.'
  ].join(' ');
  const contextJson = buildQuantContextPrompt(quant, dna, egx30Quote);
  const prompt = `بيانات سهم ${sym} اللحظية والتاريخية من محرك EGX PRO:\n${contextJson}\n\nسؤال المتداول حول سهم ${sym}:\n${question}`;
  const res = await callAiModel(prompt, {
    coarenaModel: usePro ? COARENA_PRO_MODEL : COARENA_FLASH_MODEL,
    geminiModel: usePro ? GEMINI_PRO_MODEL : GEMINI_FLASH_MODEL,
    systemInstruction: sys
  });

  if (res.ok && res.text) {
    return {
      ok: true,
      provider: res.provider || 'coarena',
      model: res.model,
      answer: res.text,
      requestId: res.requestId || null,
      geminiConnected: true
    };
  }

  const deepReport = buildDeepAnalyticalReport(question, quant, dna, egx30Quote, {
    keyMissing: Boolean(res.keyMissing),
    error: res.error || res.reason || ''
  });

  return {
    ok: true,
    provider: 'local',
    model: res.keyMissing ? 'quant-engine-pro (No API Key)' : 'quant-engine-pro (Fallback Engine)',
    answer: deepReport,
    geminiConnected: false,
    requestId: null,
    warning: res.error || res.reason
  };
}

// ----------------------------------------------------------------------------
// Stateful Recommendation Engine + Track Record Store + Disk/GitHub Persistence
// Explicit States: 'Active' -> 'TP1' -> 'TP2' | 'SL' | 'Closed'
// ----------------------------------------------------------------------------
function ensureDataDir() {
  try {
    const d = getDataDir();
    if (!fs.existsSync(d)) {
      fs.mkdirSync(d, { recursive: true });
    }
  } catch (e) {}
}

function normalizeStatus(st) {
  if (!st) return 'Active';
  const u = String(st).toUpperCase();
  if (u === 'OPEN' || u === 'ACTIVE' || u === 'TRAILING_BE') return 'Active';
  if (u === 'TP1' || u === 'TP1_HIT') return 'TP1';
  if (u === 'TP2' || u === 'TP2_HIT') return 'TP2';
  if (u === 'SL' || u === 'SL_HIT') return 'SL';
  if (u === 'CLOSED' || u === 'BREAKEVEN_EXIT' || u === 'TIME_STOP') return 'Closed';
  return st;
}

function isSignalActiveState(st) {
  const norm = normalizeStatus(st);
  return norm === 'Active' || norm === 'TP1';
}

function isTestSignal(sigOrSym) {
  if (!sigOrSym) return false;
  const sym = typeof sigOrSym === 'string' ? sigOrSym : (sigOrSym.symbol || sigOrSym.id || '');
  return /_TEST_|^TEST_|_TEST$/i.test(String(sym));
}

function countEgxBusinessDays(fromDateStr, toDateStr) {
  if (!fromDateStr || !toDateStr || toDateStr <= fromDateStr) return 0;
  const [fy, fm, fd] = String(fromDateStr).split('-').map(Number);
  const [ty, tm, td] = String(toDateStr).split('-').map(Number);
  if (!fy || !fm || !fd || !ty || !tm || !td) return 0;
  const cur = new Date(Date.UTC(fy, fm - 1, fd));
  const end = new Date(Date.UTC(ty, tm - 1, td));
  let count = 0;
  while (cur < end && count < 365) {
    cur.setUTCDate(cur.getUTCDate() + 1);
    const dow = cur.getUTCDay(); // 0=Sun..4=Thu in EGX
    if (dow >= 0 && dow <= 4) count++;
  }
  return count;
}

function resolveCanonicalSignalTime(rawSignalTime, createdAtMs, sessionDate = null) {
  const rawSec = Number(rawSignalTime || 0);
  const createdSec = Number(createdAtMs || 0) > 0 ? Math.floor(Number(createdAtMs) / 1000) : 0;
  if (createdSec > 0) {
    const createdDate = fastCairoParts(createdSec).dateStr;
    const rawDate = rawSec > 0 ? fastCairoParts(rawSec).dateStr : '';
    const targetDate = sessionDate || createdDate;
    if (!rawSec) return createdSec;
    if (targetDate && rawDate !== targetDate && createdDate === targetDate) return createdSec;
    if (rawDate === createdDate && Math.abs(createdSec - rawSec) > 60) return createdSec;
  }
  return rawSec || createdSec || 0;
}

const TrackRecordStore = {
  signals: [], // max 300 signals (active + historical archive)
  resetClosedBeforeMs: null,
  loadedFromDisk: false,
  _loadedPath: null,
  onLifecycleChange: null, // optional callback(sig, eventType, price)

  hydrateV2SignalFields(sig) {
    if (!sig || !sig.symbol) return false;
    let mutated = false;
    if (!Number(sig.dailyAtrPct) || Number(sig.dailyAtrPct) <= 0) {
      let dnaAtr = 0;
      try {
        const { StockDnaStore } = require('./stockDna');
        const prof = StockDnaStore.getProfile(sig.symbol);
        dnaAtr = Number(prof?.dailyAtrPct || 0);
      } catch (e) {}
      sig.dailyAtrPct = dnaAtr > 0 ? dnaAtr : 2.5;
      mutated = true;
    }
    const minSeen = Math.max(
      Number(sig.entry || 0),
      Number(sig.lastPrice || 0),
      sig.tp1Reached ? Number(sig.tp1 || 0) : 0,
      Number(sig.maxPriceSeen || 0)
    );
    if (!Number(sig.maxPriceSeen) || Number(sig.maxPriceSeen) < minSeen) {
      sig.maxPriceSeen = minSeen;
      mutated = true;
    }
    if (sig.profitSaveLocked == null) { sig.profitSaveLocked = false; mutated = true; }
    if (sig.earlyExitLocked == null) { sig.earlyExitLocked = false; mutated = true; }
    if (sig.nearTp1Notified == null) { sig.nearTp1Notified = false; mutated = true; }
    if (sig.nearTp2Notified == null) { sig.nearTp2Notified = false; mutated = true; }
    if (sig.earlyExitWarnedAt === undefined) { sig.earlyExitWarnedAt = null; mutated = true; }
    if (!sig.v2Managed) { sig.v2Managed = true; mutated = true; }
    const resolvedSigTime = resolveCanonicalSignalTime(sig.signalTime, sig.createdAt, sig.sessionDate);
    if (resolvedSigTime > 0 && resolvedSigTime !== Number(sig.signalTime || 0)) {
      sig.signalTime = resolvedSigTime;
      mutated = true;
    }
    return mutated;
  },

  ensureLoaded() {
    const targetFile = getTrackRecordFile();
    if (this.loadedFromDisk && this._loadedPath === targetFile) return;
    this.loadedFromDisk = true;
    this._loadedPath = targetFile;
    this.signals = [];
    this.resetClosedBeforeMs = null;
    ensureDataDir();
    if (fs.existsSync(targetFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
        if (raw && raw.resetClosedBeforeMs) {
          this.resetClosedBeforeMs = Number(raw.resetClosedBeforeMs) || null;
        }
        if (raw && Array.isArray(raw.signals)) {
          this.signals = raw.signals
            .filter(s => s && s.symbol && !isTestSignal(s))
            .map(s => {
              const norm = { ...s, lifecycleStatus: normalizeStatus(s.lifecycleStatus || s.status) };
              if (isSignalActiveState(norm.lifecycleStatus)) this.hydrateV2SignalFields(norm);
              return norm;
            }).slice(0, 300);
        }
      } catch (e) {}
    }
  },

  saveToDisk() {
    ensureDataDir();
    try {
      const cleanSignals = this.signals.filter(s => s && s.symbol && !isTestSignal(s));
      const payload = {
        updatedAt: new Date().toISOString(),
        resetClosedBeforeMs: this.resetClosedBeforeMs || null,
        signals: cleanSignals.slice(0, 300)
      };
      fs.writeFileSync(getTrackRecordFile(), JSON.stringify(payload, null, 2), 'utf8');
    } catch (e) {}
  },

  resetClosedSignals(nowMs = Date.now()) {
    this.ensureLoaded();
    const activeOnly = [];
    let removedClosedCount = 0;
    for (const s of this.signals) {
      if (!s || !s.symbol || isTestSignal(s)) continue;
      if (isSignalActiveState(s.lifecycleStatus || s.status)) {
        this.hydrateV2SignalFields(s);
        activeOnly.push(s);
      } else {
        removedClosedCount++;
      }
    }
    this.signals = activeOnly;
    this.resetClosedBeforeMs = Number(nowMs || Date.now());
    this.saveToDisk();
    return {
      removedClosedCount,
      remainingActiveCount: activeOnly.length,
      resetClosedBeforeMs: this.resetClosedBeforeMs
    };
  },

  getActiveSignalForSymbol(symbol) {
    this.ensureLoaded();
    const clean = cleanEgxSymbol(symbol);
    return this.signals.find(s => s.symbol === clean && isSignalActiveState(s.lifecycleStatus || s.status)) || null;
  },

  getAllActiveSignals() {
    this.ensureLoaded();
    return this.signals.filter(s => s && s.symbol && !isTestSignal(s) && isSignalActiveState(s.lifecycleStatus || s.status));
  },

  recordSignal(quant, sessionDate = null, options = {}) {
    this.ensureLoaded();
    if (!quant || !quant.tradeSetup || quant.score < 75 || (quant.signalAction && quant.signalAction !== 'BUY')) return null;
    if (quant.gate1 && !quant.gate1.gate1Passed) return null;

    // 1. فلتر الجلسة الصارم: التداول المستمر فقط (10:00 ص إلى 02:15 م القاهرة، الأحد-الخميس) — حقن الوقت فقط بدون استثناء اختباري
    const nowMs = Number(options.nowMs || Date.now());
    const cairo = getCairoNow(nowMs);
    if (!isEgxContinuousTradingNow(nowMs)) {
      return null;
    }

    const cleanSym = cleanEgxSymbol(quant.symbol);
    if (!cleanSym || isTestSignal(cleanSym)) return null;
    const dateKey = sessionDate || cairo.dateStr;

    // 2. منع التكرار: إذا كانت هناك توصية نشطة أو أُصدرت بالفعل لنفس السهم في نفس الجلسة
    const existingActive = this.getActiveSignalForSymbol(cleanSym);
    if (existingActive) {
      existingActive.lastConfirmedAt = nowMs;
      existingActive._isNew = false;
      return existingActive;
    }

    const existingToday = this.signals.find(s => s.symbol === cleanSym && s.sessionDate === dateKey);
    if (existingToday) {
      existingToday.lastConfirmedAt = nowMs;
      existingToday._isNew = false;
      return existingToday;
    }

    // Also prevent re-issuing identical entry within 30 minutes if recently closed
    const recentSame = this.signals.find(
      s => s.symbol === cleanSym && Math.abs(Number(s.entry) - Number(quant.tradeSetup.entry)) < 0.01 && (nowMs - s.createdAt < 30 * 60 * 1000)
    );
    if (recentSame) {
      recentSame._isNew = false;
      return recentSame;
    }

    const ts = quant.tradeSetup;
    const deterministicId = `SIG_${cleanSym}_${dateKey.replace(/-/g, '')}_${Number(ts.entry).toFixed(2).replace('.', '')}`;

    const sig = {
      id: deterministicId,
      sessionDate: dateKey,
      symbol: cleanSym,
      grade: quant.grade,
      score: quant.score,
      verdict: quant.verdict || 'توصية شراء كمية مؤكدة',
      reasons: Array.isArray(quant.reasons) ? quant.reasons.slice(0, 6) : [],
      matchedFactors: Array.isArray(quant.matchedFactors) ? quant.matchedFactors.slice(0, 15) : [],
      trendRegime: quant.trendRegime || 'SIDEWAYS',
      egx30ChangePct: Number(quant.egx30ChangePct || 0),
      metricsSnapshot: {
        rvol: quant.rvol || 1,
        rsi14: quant.rsi14 || 50,
        vwap: quant.vwap?.vwap || quant.price,
        cvd: quant.tape?.cvd || 0,
        buyPct: quant.tape?.buyPct || 50,
        nearBidRatio: quant.book?.nearBidRatio || 50
      },
      dailyAtrPct: Number(ts.dailyAtrPct || quant.dailyAtrPct || 2.5),
      suggestedLimitEntry: ts.suggestedLimitEntry || null,
      maxPriceSeen: Number(quant.price || ts.entry),
      v2Managed: true,
      l2Snapshot: quant.book?.l2v2 ? {
        microprice: quant.book.l2v2.microprice,
        microSkewPct: quant.book.l2v2.microSkewPct,
        ofi: quant.book.l2v2.ofi,
        iceberg: quant.book.l2v2.iceberg,
        vpin: quant.book.l2v2.vpin
      } : null,
      signalTime: resolveCanonicalSignalTime(ts.signalTime, nowMs, dateKey),
      entry: Number(ts.entry),
      tp1: Number(ts.tp1),
      tp2: Number(ts.tp2 || Number((ts.tp1 * 1.018).toFixed(2))),
      sl: Number(ts.sl),
      trailingSl: Number(ts.sl),
      grossTp1Pct: Number(ts.grossTp1Pct || 0),
      netTp1Pct: Number(ts.netTp1Pct || 0),
      grossTp2Pct: Number(ts.grossTp2Pct || ts.grossTp1Pct || 0),
      netTp2Pct: Number(ts.netTp2Pct || Number((Number(ts.netTp1Pct || 1) * 1.65).toFixed(2))),
      riskPct: Number(ts.riskPct || 1),
      rrRatio: Number(ts.rrRatio || 1.5),
      breakevenPct: Number(ts.breakevenPct || 0.55),
      settlement: ts.settlement || quant.settlement || 'T0',
      isT0: Boolean(ts.isT0),
      horizonType: ts.horizonType || 'T0_AND_SWING',
      horizonShort: ts.horizonShort || '⚡ T+0 لحظي',
      horizonBadge: ts.horizonBadge || '',
      tp1Label: ts.tp1Label || 'هدف أول (TP1)',
      tp2Label: ts.tp2Label || 'هدف ثانٍ (TP2)',
      t0Note: ts.t0Note || '',
      status: 'OPEN',
      lifecycleStatus: 'Active',
      tp1Reached: false,
      tp2Reached: false,
      profitSaveLocked: false,
      earlyExitLocked: false,
      earlyExitWarning: false,
      earlyExitWarnedAt: null,
      nearTp1Notified: false,
      nearTp2Notified: false,
      pnlPct: 0,
      lastPrice: Number(quant.price || ts.entry),
      createdAt: nowMs,
      tp1HitAt: null,
      tp2HitAt: null,
      closedAt: null,
      closeReason: null,
      notifiedEvents: {}
    };

    sig._isNew = true;
    this.signals.unshift(sig);
    if (this.signals.length > 300) this.signals.pop();
    this.saveToDisk();
    return sig;
  },

  // Dynamic Trade Manager v2_ultimate:
  // Active -> PROFIT_SAVE -> TP1 -> TRAILING_UP (Chandelier 1.35x ATR) -> TP2 / EARLY_EXIT_LOCK / TIME_STOP / SL / Closed
  manageActiveTrades(symbol, currentPrice, quant = null, options = {}) {
    this.ensureLoaded();
    const numPrice = Number(currentPrice || 0);
    if (!numPrice || numPrice <= 0) return [];
    const nowMs = Number(options.nowMs || Date.now());
    const todayStr = getCairoNow(nowMs).dateStr;
    const cleanSym = cleanEgxSymbol(symbol);
    const updates = [];
    let changed = false;

    for (const sig of this.signals) {
      if (sig.symbol !== cleanSym || !isSignalActiveState(sig.lifecycleStatus || sig.status)) continue;

      if (this.hydrateV2SignalFields(sig)) {
        changed = true;
      }
      if (sig.lastPrice !== numPrice) {
        sig.lastPrice = numPrice;
        if (options.silent) changed = true;
      }
      if (numPrice > Number(sig.maxPriceSeen || sig.entry || 0)) {
        sig.maxPriceSeen = numPrice;
      }
      if (quant && quant.book?.l2v2) {
        sig.l2Snapshot = {
          microprice: quant.book.l2v2.microprice,
          microSkewPct: quant.book.l2v2.microSkewPct,
          ofi: quant.book.l2v2.ofi,
          iceberg: quant.book.l2v2.iceberg,
          vpin: quant.book.l2v2.vpin
        };
      }

      const curState = normalizeStatus(sig.lifecycleStatus || sig.status);
      const beFeePct = Number(sig.breakevenPct || 0.55);
      const priceDec = Number(sig.entry || 0) < 2 ? 3 : 2;
      const feeAwareBePrice = Number((sig.entry * (1 + beFeePct / 100)).toFixed(priceDec));
      const settlementType = String(sig.settlement || (sig.isT0 ? 'T0' : 'T2')).toUpperCase();
      const isT0 = settlementType === 'T0';
      const sameDayLocked = (settlementType === 'T1' || settlementType === 'T2') && sig.sessionDate === todayStr;

      // In EGX, T+1/T+2 bought today cannot be sold today unless held beforehand
      if (sameDayLocked) {
        if (numPrice <= sig.sl && !sig.settlementLockedWarning) {
          sig.settlementLockedWarning = true;
          changed = true;
        }
        continue;
      }

      // 1. Check if TP2 is reached (Full completion)
      if (sig.tp2 > 0 && numPrice >= sig.tp2) {
        sig.tp1Reached = true;
        sig.tp2Reached = true;
        sig.status = 'TP2_HIT';
        sig.lifecycleStatus = 'TP2';
        sig.pnlPct = (sig.netTp2Pct && sig.netTp1Pct)
          ? Number((0.5 * Number(sig.netTp1Pct) + 0.5 * Number(sig.netTp2Pct)).toFixed(2))
          : (sig.netTp2Pct || sig.netTp1Pct);
        if (!sig.tp1HitAt) sig.tp1HitAt = nowMs;
        sig.tp2HitAt = nowMs;
        sig.closedAt = nowMs;
        sig.closeReason = 'تحقق الهدف الثاني الكامل (TP2)';
        sig.lastTransition = 'TP2';
        updates.push(sig);
        changed = true;
        if (!options.silent && typeof this.onLifecycleChange === 'function') {
          try { this.onLifecycleChange(sig, 'TP2', numPrice); } catch (e) {}
        }
        continue;
      }

      // 2. Check if TP1 is reached for the first time
      if (curState === 'Active' && numPrice >= sig.tp1) {
        sig.tp1Reached = true;
        sig.status = 'TP1_HIT';
        sig.lifecycleStatus = 'TP1';
        sig.trailingSl = Math.max(Number(sig.trailingSl || 0), feeAwareBePrice);
        sig.pnlPct = sig.netTp1Pct;
        sig.tp1HitAt = nowMs;
        sig.lastTransition = 'TP1';
        updates.push(sig);
        changed = true;
        if (!options.silent && typeof this.onLifecycleChange === 'function') {
          try { this.onLifecycleChange(sig, 'TP1', numPrice); } catch (e) {}
        }
        continue;
      }

      // 3. If already in TP1 state and price pulls back to protective trailing stop
      if (curState === 'TP1' && numPrice <= sig.trailingSl) {
        sig.status = 'TP1_HIT';
        sig.lifecycleStatus = 'Closed';
        const runnerNet = (((sig.trailingSl - sig.entry) / sig.entry) * 100) - beFeePct;
        sig.pnlPct = Math.max(
          0,
          Number((0.5 * Number(sig.netTp1Pct || 0) + 0.5 * runnerNet).toFixed(2)),
          Number((Number(sig.netTp1Pct || 0) * 0.5).toFixed(2))
        );
        sig.closedAt = nowMs;
        sig.closeReason = sig.trailingSl >= sig.tp1
          ? 'تحقق الهدف الأول ثم جني النصف المتبقي عند الوقف المرفوع (Chandelier)'
          : 'تحقق الهدف الأول ثم تأمين الربح عند نقطة التعادل الشاملة للعمولة';
        sig.lastTransition = 'CLOSED';
        updates.push(sig);
        changed = true;
        if (!options.silent && typeof this.onLifecycleChange === 'function') {
          try { this.onLifecycleChange(sig, 'CLOSED', numPrice); } catch (e) {}
        }
        continue;
      }

      // 4. Check Stop-Loss / Profit-Save / Early-Exit-Lock before TP1
      if (curState === 'Active' && numPrice <= sig.trailingSl) {
        const rawPct = ((sig.trailingSl - sig.entry) / sig.entry) * 100;
        const isBe = sig.trailingSl >= feeAwareBePrice;
        sig.status = isBe ? 'BREAKEVEN_EXIT' : 'SL_HIT';
        sig.lifecycleStatus = isBe ? 'Closed' : 'SL';
        sig.pnlPct = Number((rawPct - beFeePct).toFixed(2));
        sig.closedAt = nowMs;
        sig.closeReason = sig.earlyExitLocked
          ? 'خروج تأميني تلقائي عند حجز 65% من الربح المفتوح بعد رصد ضغط بيعي'
          : (sig.profitSaveLocked
            ? 'خروج آمن عند مستوى حماية الأرباح فوق نقطة التعادل (Profit-Save)'
            : (isBe ? 'خروج عند نقطة التعادل (Breakeven)' : 'تحقق وقف الخسارة (SL)'));
        sig.lastTransition = isBe ? 'CLOSED' : 'SL';
        updates.push(sig);
        changed = true;
        if (!options.silent && typeof this.onLifecycleChange === 'function') {
          try { this.onLifecycleChange(sig, isBe ? 'CLOSED' : 'SL', numPrice); } catch (e) {}
        }
        continue;
      }

      // 5. v2_ultimate Intraday Profit-Save before TP1 (Holly AI fractional progress -> lock above fee-BE)
      const datr = Number(sig.dailyAtrPct || quant?.dailyAtrPct || 2.5);
      const maxPriceSeen = Number(sig.maxPriceSeen || numPrice);
      const curExcPct = ((maxPriceSeen - sig.entry) / sig.entry) * 100;
      const tp1DistPct = ((sig.tp1 - sig.entry) / sig.entry) * 100;
      if (curState === 'Active' && !sig.tp1Reached && tp1DistPct > 0) {
        const frac = !isT0 ? 0.58 : (datr >= 3.5 ? 0.68 : 0.56);
        const buf = !isT0 ? 0.30 : 0.45;
        if (curExcPct >= Math.max(1.60, tp1DistPct * frac)) {
          const lockBe = Number((sig.entry * (1 + (beFeePct + buf) / 100)).toFixed(priceDec));
          if (lockBe > Number(sig.trailingSl || 0) && numPrice > lockBe) {
            sig.trailingSl = lockBe;
            sig.profitSaveLocked = true;
            sig.lastTransition = 'PROFIT_SAVE';
            updates.push(sig);
            changed = true;
            if (!options.silent && typeof this.onLifecycleChange === 'function') {
              try { this.onLifecycleChange(sig, 'PROFIT_SAVE', numPrice); } catch (e) {}
            }
          }
        }
      }

      // 6. v2_ultimate Post-TP1 Midpoint Lock + 1.35x ATR Chandelier Runner
      if (curState === 'TP1') {
        const prevSl = Number(sig.trailingSl || feeAwareBePrice);
        let nextSl = prevSl;
        if (sig.tp2 > sig.tp1) {
          const midTp = sig.tp1 + 0.5 * (sig.tp2 - sig.tp1);
          if (maxPriceSeen >= midTp) {
            nextSl = Math.max(nextSl, sig.tp1);
          }
        }
        const chand = Number((maxPriceSeen * (1 - (datr * 1.35) / 100)).toFixed(priceDec));
        if (chand > nextSl && chand < numPrice) {
          nextSl = chand;
        }
        if (nextSl > prevSl) {
          sig.trailingSl = nextSl;
          sig.lastTransition = 'TRAILING_UP';
          updates.push(sig);
          changed = true;
          const stepPct = ((nextSl - prevSl) / sig.entry) * 100;
          if ((nextSl >= sig.tp1 && prevSl < sig.tp1) || stepPct >= 0.45) {
            if (!options.silent && typeof this.onLifecycleChange === 'function') {
              try { this.onLifecycleChange(sig, 'TRAILING_UP', numPrice); } catch (e) {}
            }
          }
        }
      }

      // 7. v2_ultimate Activated earlyExitWarning: tighten stop to lock 65% of open net profit on toxic sell flow
      const curNetPct = (((numPrice - sig.entry) / sig.entry) * 100) - beFeePct;
      if (quant && isSignalActiveState(sig.lifecycleStatus)) {
        const hasBearishCvd = Boolean(quant.tape?.cvdDivergence === 'bearish');
        const hasToxicVpin = Boolean(quant.book?.l2v2?.toxicSellFlow);
        const stockChgNow = Number(quant.stockChgPct ?? quant.change ?? 0);
        const hasNegOfiDrop = Boolean(quant.book?.l2v2 && quant.book.l2v2.ofi < 0 && stockChgNow < -1.2);

        if (hasBearishCvd || hasToxicVpin || hasNegOfiDrop) {
          sig.earlyExitWarning = true;
          sig.earlyExitReason = hasToxicVpin
            ? 'رصد سمّية تدفق بيعي (VPIN)'
            : (hasNegOfiDrop ? 'انقلاب تدفق الأوامر (OFI) مع ضغط هبوطي' : 'انحراف سلبي تراكمي (CVD)');
          if (curNetPct >= 1.25) {
            const lockP = Number((sig.entry * (1 + (beFeePct + curNetPct * 0.65) / 100)).toFixed(priceDec));
            if (lockP > Number(sig.trailingSl || 0) && lockP < numPrice) {
              sig.trailingSl = lockP;
              sig.earlyExitLocked = true;
              sig.lastTransition = 'EARLY_EXIT_LOCK';
              updates.push(sig);
              changed = true;
              if (!options.silent && typeof this.onLifecycleChange === 'function') {
                try { this.onLifecycleChange(sig, 'EARLY_EXIT_LOCK', numPrice); } catch (e) {}
              }
            }
          } else if (!sig.earlyExitWarnedAt || (nowMs - Number(sig.earlyExitWarnedAt) > 2 * 3600000)) {
            sig.earlyExitWarnedAt = nowMs;
            changed = true;
            if (!options.silent && typeof this.onLifecycleChange === 'function') {
              try { this.onLifecycleChange(sig, 'FLOW_WARNING', numPrice); } catch (e) {}
            }
          }
        }
      }

      // 8. Live Proximity Monitoring Update (75% progress to next target)
      if (curState === 'Active' && !sig.nearTp1Notified && !sig.profitSaveLocked && sig.tp1 > sig.entry) {
        const prog1 = (numPrice - sig.entry) / (sig.tp1 - sig.entry);
        if (prog1 >= 0.75 && prog1 < 1.0) {
          sig.nearTp1Notified = true;
          changed = true;
          if (!options.silent && typeof this.onLifecycleChange === 'function') {
            try { this.onLifecycleChange(sig, 'LIVE_UPDATE', numPrice); } catch (e) {}
          }
        }
      } else if (curState === 'TP1' && !sig.nearTp2Notified && sig.tp2 > sig.tp1) {
        const prog2 = (numPrice - sig.tp1) / (sig.tp2 - sig.tp1);
        if (prog2 >= 0.75 && prog2 < 1.0) {
          sig.nearTp2Notified = true;
          changed = true;
          if (!options.silent && typeof this.onLifecycleChange === 'function') {
            try { this.onLifecycleChange(sig, 'LIVE_UPDATE', numPrice); } catch (e) {}
          }
        }
      }

      // 9. v2_ultimate 20-Session Vertical Time-Barrier (Triple-Barrier Capital Rotation)
      const tradingDaysHeld = countEgxBusinessDays(sig.sessionDate, todayStr);
      if (tradingDaysHeld >= 20 && curState === 'Active' && !sig.tp1Reached && curNetPct < 0.40) {
        sig.status = 'TIME_STOP';
        sig.lifecycleStatus = 'Closed';
        sig.pnlPct = Number(curNetPct.toFixed(2));
        sig.closedAt = nowMs;
        sig.closeReason = 'إغلاق الحاجز الزمني (20 جلسة ركود دون بلوغ الهدف الأول — تحرير السيولة)';
        sig.lastTransition = 'TIME_STOP';
        updates.push(sig);
        changed = true;
        if (!options.silent && typeof this.onLifecycleChange === 'function') {
          try { this.onLifecycleChange(sig, 'TIME_STOP', numPrice); } catch (e) {}
        }
      }
    }

    if (changed && !isTestSignal(cleanSym)) {
      this.saveToDisk();
    }
    return updates;
  },

  // Convert a stored signal back into a chart-ready tradeSetup object so active signals stay pinned on the chart
  toTradeSetupPayload(sig) {
    if (!sig) return null;
    return {
      id: sig.id,
      side: 'BUY',
      signalTime: resolveCanonicalSignalTime(sig.signalTime, sig.createdAt, sig.sessionDate),
      sessionDate: sig.sessionDate || null,
      entry: sig.entry,
      sl: sig.sl,
      trailingSl: sig.trailingSl || sig.sl,
      tp1: sig.tp1,
      tp2: sig.tp2,
      grossTp1Pct: sig.grossTp1Pct,
      netTp1Pct: sig.netTp1Pct,
      grossTp2Pct: sig.grossTp2Pct,
      netTp2Pct: sig.netTp2Pct,
      riskPct: sig.riskPct,
      rrRatio: sig.rrRatio,
      breakevenPct: sig.breakevenPct || 0.55,
      settlement: sig.settlement || 'T0',
      isT0: Boolean(sig.isT0),
      horizonType: sig.horizonType || 'T0_AND_SWING',
      horizonBadge: sig.horizonBadge || '',
      horizonShort: sig.horizonShort || '⚡ T+0 لحظي',
      tp1Label: sig.tp1Label || 'هدف أول (TP1)',
      tp2Label: sig.tp2Label || 'هدف ثانٍ (TP2)',
      t0Note: sig.t0Note || '',
      lifecycleStatus: normalizeStatus(sig.lifecycleStatus || sig.status),
      tp1Reached: Boolean(sig.tp1Reached || sig.status === 'TP1_HIT'),
      tp2Reached: Boolean(sig.tp2Reached),
      profitSaveLocked: Boolean(sig.profitSaveLocked),
      earlyExitLocked: Boolean(sig.earlyExitLocked),
      earlyExitWarning: Boolean(sig.earlyExitWarning),
      suggestedLimitEntry: sig.suggestedLimitEntry || null,
      maxPriceSeen: sig.maxPriceSeen || sig.lastPrice || sig.entry,
      createdAt: sig.createdAt
    };
  },

  // Post-Session Self-Scoring against day's candles
  evaluateEndOfDay(candlesBySymbol = {}, options = {}) {
    this.ensureLoaded();
    const nowMs = Number(options.nowMs || Date.now());
    const todayStr = getCairoNow(nowMs).dateStr;
    let changed = false;
    for (const sig of this.signals) {
      if (!isSignalActiveState(sig.lifecycleStatus || sig.status)) continue;
      const settlementType = String(sig.settlement || (sig.isT0 ? 'T0' : 'T2')).toUpperCase();
      if ((settlementType === 'T1' || settlementType === 'T2') && sig.sessionDate === todayStr) {
        continue; // Cannot settle-exit on same day for T+1 / T+2
      }
      const isT0 = settlementType === 'T0';
      const datr = Number(sig.dailyAtrPct || 2.5);
      const candles = candlesBySymbol[sig.symbol] || [];
      const after = candles.filter(c => (c.time * 1000) >= sig.createdAt);
      const beFeePct = Number(sig.breakevenPct || 0.55);
      const priceDec = Number(sig.entry || 0) < 2 ? 3 : 2;
      const feeAwareBe = Number((sig.entry * (1 + beFeePct / 100)).toFixed(priceDec));
      for (const c of after) {
        if (c.high > Number(sig.maxPriceSeen || sig.entry || 0)) sig.maxPriceSeen = c.high;
        if (c.low <= sig.trailingSl) {
          const isBe = sig.trailingSl >= feeAwareBe;
          sig.status = sig.tp1Reached ? 'TP1_HIT' : (isBe ? 'BREAKEVEN_EXIT' : 'SL_HIT');
          sig.lifecycleStatus = sig.tp1Reached || isBe ? 'Closed' : 'SL';
          const runnerNet = (((sig.trailingSl - sig.entry) / sig.entry) * 100) - beFeePct;
          sig.pnlPct = sig.tp1Reached
            ? Math.max(0, Number((0.5 * Number(sig.netTp1Pct || 0) + 0.5 * runnerNet).toFixed(2)), Number((Number(sig.netTp1Pct || 0) * 0.5).toFixed(2)))
            : Number(runnerNet.toFixed(2));
          sig.closedAt = nowMs;
          sig.closeReason = sig.tp1Reached
            ? 'تحقق الهدف الأول ثم تأمين الربح عند نقطة التعادل الشاملة للعمولة'
            : (isBe ? 'خروج عند نقطة التعادل (Breakeven)' : 'تحقق وقف الخسارة (SL)');
          sig.lastTransition = (sig.tp1Reached || isBe) ? 'CLOSED' : 'SL';
          changed = true;
          break;
        }
        if (sig.tp2 > 0 && c.high >= sig.tp2) {
          sig.tp1Reached = true;
          sig.tp2Reached = true;
          sig.status = 'TP2_HIT';
          sig.lifecycleStatus = 'TP2';
          sig.pnlPct = (sig.netTp2Pct && sig.netTp1Pct)
            ? Number((0.5 * Number(sig.netTp1Pct) + 0.5 * Number(sig.netTp2Pct)).toFixed(2))
            : (sig.netTp2Pct || sig.netTp1Pct);
          if (!sig.tp1HitAt) sig.tp1HitAt = nowMs;
          sig.tp2HitAt = nowMs;
          sig.closedAt = nowMs;
          sig.closeReason = 'تحقق الهدف الثاني الكامل (TP2)';
          sig.lastTransition = 'TP2';
          changed = true;
          break;
        }
        if (c.high >= sig.tp1 && !sig.tp1Reached) {
          sig.tp1Reached = true;
          sig.status = 'TP1_HIT';
          sig.lifecycleStatus = 'TP1';
          sig.trailingSl = Math.max(Number(sig.trailingSl || 0), feeAwareBe);
          sig.pnlPct = sig.netTp1Pct;
          if (!sig.tp1HitAt) sig.tp1HitAt = nowMs;
          sig.lastTransition = 'TP1';
          changed = true;
        }
        const curExcPct = ((Number(sig.maxPriceSeen || c.high) - sig.entry) / sig.entry) * 100;
        const tp1DistPct = ((sig.tp1 - sig.entry) / sig.entry) * 100;
        const frac = !isT0 ? 0.58 : (datr >= 3.5 ? 0.68 : 0.56);
        const buf = !isT0 ? 0.30 : 0.45;
        if (!sig.tp1Reached && curExcPct >= Math.max(1.60, tp1DistPct * frac)) {
          const lockBe = Number((sig.entry * (1 + (beFeePct + buf) / 100)).toFixed(priceDec));
          if (lockBe > Number(sig.trailingSl || 0) && c.close > lockBe) {
            sig.trailingSl = lockBe;
            sig.profitSaveLocked = true;
            changed = true;
          }
        }
        if (sig.tp1Reached) {
          if (sig.tp2 > sig.tp1 && Number(sig.maxPriceSeen || 0) >= sig.tp1 + 0.5 * (sig.tp2 - sig.tp1)) {
            sig.trailingSl = Math.max(Number(sig.trailingSl || 0), sig.tp1);
          }
          const chand = Number((Number(sig.maxPriceSeen || c.high) * (1 - (datr * 1.35) / 100)).toFixed(priceDec));
          if (chand > Number(sig.trailingSl || 0) && chand < c.close) {
            sig.trailingSl = chand;
            changed = true;
          }
        }
      }
      if (isSignalActiveState(sig.lifecycleStatus || sig.status) && countEgxBusinessDays(sig.sessionDate, todayStr) >= 20 && !sig.tp1Reached && after.length > 0) {
        const lastC = after[after.length - 1];
        const curCloseNet = (((lastC.close - sig.entry) / sig.entry) * 100) - beFeePct;
        if (curCloseNet < 0.40) {
          sig.status = 'TIME_STOP';
          sig.lifecycleStatus = 'Closed';
          sig.pnlPct = Number(curCloseNet.toFixed(2));
          sig.closedAt = nowMs;
          sig.closeReason = 'إغلاق الحاجز الزمني (20 جلسة ركود)';
          changed = true;
        }
      }
    }
    if (changed) this.saveToDisk();
    return this.getStats(todayStr, nowMs);
  },

  getStats(sessionDate = null, nowMs = Date.now()) {
    this.ensureLoaded();
    const targetDay = sessionDate || getCairoNow(nowMs).dateStr;
    const cleanSignals = this.signals.filter(s => s && s.symbol && !isTestSignal(s));
    const evaluated = cleanSignals.filter(s => {
      const lc = normalizeStatus(s.lifecycleStatus || s.status);
      return lc === 'TP1' || lc === 'TP2' || lc === 'SL' || lc === 'Closed' || s.status === 'TP1_HIT' || s.status === 'TP2_HIT' || s.status === 'SL_HIT' || s.status === 'BREAKEVEN_EXIT' || s.status === 'TIME_STOP';
    });
    const wins = evaluated.filter(s => Number(s.pnlPct || 0) > 0 || s.status === 'TP1_HIT' || s.status === 'TP2_HIT' || normalizeStatus(s.lifecycleStatus) === 'TP1' || normalizeStatus(s.lifecycleStatus) === 'TP2');
    const losses = evaluated.filter(s => Number(s.pnlPct || 0) < 0 && s.status !== 'TP1_HIT' && s.status !== 'TP2_HIT');
    const grossWin = wins.reduce((s, x) => s + Math.max(0, Number(x.pnlPct || x.netTp1Pct || 0)), 0);
    const grossLoss = Math.abs(losses.reduce((s, x) => s + Number(x.pnlPct || 0), 0));
    const totalPnlPct = Number(evaluated.reduce((s, x) => s + Number(x.pnlPct || 0), 0).toFixed(2));
    const winRatePct = evaluated.length ? Number(((wins.length / evaluated.length) * 100).toFixed(1)) : 0;
    const profitFactor = grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : (grossWin > 0 ? 9.99 : 0);
    const activeSignals = this.getAllActiveSignals();

    // Today's isolated performance summary for Digest & Track Record UI
    const issuedToday = cleanSignals.filter(s => s.sessionDate === targetDay).length;
    const closedTodayList = cleanSignals.filter(s => {
      const lc = normalizeStatus(s.lifecycleStatus || s.status);
      const isClosed = lc === 'TP2' || lc === 'SL' || lc === 'Closed';
      if (!isClosed) return false;
      const exitDay = s.closedAt ? getCairoNow(Number(s.closedAt)).dateStr : s.sessionDate;
      return exitDay === targetDay;
    });
    const winsToday = closedTodayList.filter(s => Number(s.pnlPct || 0) > 0).length;
    const lossesToday = closedTodayList.filter(s => Number(s.pnlPct || 0) < 0).length;
    const todayPnlPct = Number(closedTodayList.reduce((s, x) => s + Number(x.pnlPct || 0), 0).toFixed(2));
    const winRateTodayPct = closedTodayList.length ? Number(((winsToday / closedTodayList.length) * 100).toFixed(1)) : 0;
    const activeSymbolsToday = activeSignals.map(s => s.symbol).slice(0, 10);

    return {
      totalSignals: cleanSignals.length,
      activeCount: activeSignals.length,
      closedCount: evaluated.length,
      winsCount: wins.length,
      wins: wins.length,
      lossesCount: losses.length,
      winRatePct,
      winRate: winRatePct,
      totalPnlPct,
      profitFactor,
      todayStats: {
        date: targetDay,
        issuedToday,
        closedToday: closedTodayList.length,
        winsToday,
        lossesToday,
        winRateTodayPct,
        todayPnlPct,
        activeSymbolsToday
      },
      activeSignals: activeSignals.slice(0, 30),
      signals: cleanSignals.slice(0, 80)
    };
  },

  exportAll() {
    this.ensureLoaded();
    const cleanSignals = this.signals.filter(s => s && s.symbol && !isTestSignal(s));
    return {
      updatedAt: new Date().toISOString(),
      resetClosedBeforeMs: this.resetClosedBeforeMs || null,
      signals: cleanSignals.slice(0, 300)
    };
  },

  importAll(payload) {
    this.ensureLoaded();
    if (payload && Array.isArray(payload.signals)) {
      const effectiveResetMs = Math.max(
        Number(this.resetClosedBeforeMs || 0),
        Number(payload.resetClosedBeforeMs || 0)
      ) || null;
      this.resetClosedBeforeMs = effectiveResetMs;

      const STATUS_RANK = { Active: 1, TP1: 2, TP2: 3, SL: 3, Closed: 3 };
      const byId = new Map();
      const mergeSignal = (s, isLocal) => {
        if (!s || !s.id || !s.symbol || isTestSignal(s)) return;
        const normStatus = normalizeStatus(s.lifecycleStatus || s.status);
        const isClosedState = !isSignalActiveState(normStatus);
        if (effectiveResetMs && isClosedState) {
          const tsClosed = Number(s.closedAt || s.createdAt || 0);
          if (tsClosed <= effectiveResetMs) return;
        }
        const normalized = { ...s, lifecycleStatus: normStatus };
        if (!isClosedState) this.hydrateV2SignalFields(normalized);
        const existing = byId.get(s.id);
        if (!existing) {
          byId.set(s.id, normalized);
          return;
        }
        const newRank = STATUS_RANK[normStatus] || 0;
        const oldRank = STATUS_RANK[existing.lifecycleStatus] || 0;
        if (newRank > oldRank) {
          byId.set(s.id, normalized);
        } else if (newRank === oldRank) {
          const newTs = Number(s.closedAt || s.tp1At || s.updatedAt || s.createdAt || 0);
          const oldTs = Number(existing.closedAt || existing.tp1At || existing.updatedAt || existing.createdAt || 0);
          if (newTs > oldTs || (newTs === oldTs && isLocal)) {
            byId.set(s.id, normalized);
          }
        }
      };
      for (const s of this.signals) mergeSignal(s, true);
      for (const s of payload.signals) mergeSignal(s, false);
      this.signals = Array.from(byId.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 300);
      this.saveToDisk();
      return this.signals.length;
    }
    return 0;
  }
};

TrackRecordStore.ensureLoaded();

module.exports = {
  callCoarena,
  sendCoarenaFeedback,
  callGemini,
  callAiModel,
  resolveCoarenaApiKey,
  resolveGeminiApiKey,
  setRuntimeGeminiKey,
  generateAutoSignalSummary,
  buildDeepAnalyticalReport,
  answerCopilotQuestion,
  TrackRecordStore
};
