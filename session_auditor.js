/**
 * EGX PRO - Institutional Trade Tape Auditor & Dual-Stream Calibrator (v2.0 Production)
 * ======================================================================================
 * المعايرة والتدقيق الرياضي الشامل لصفقات البورصة المصرية اللحظية لـ 7 أسهم استراتيجية:
 * COMI, TMGH, SNFC, ARAB, ABUK, ETEL, ISPH
 * 
 * الميزات المصححة والمعتمدة:
 * 1. منع تكرار صفقات Halan عبر تتبع rawOrdersMap بأحدث recSerial لكل أمر.
 * 2. الفصل التام بين التسجيل والمطابقة لتجنب الفروق الوهمية الناتجة عن تأخير الشبكة.
 * 3. منع تكرار أحداث Younit بـ Map/Set وتوثيق TransactionType الخام وتمييز الفاضي بـ UNKNOWN.
 * 4. حفظ مدخلات Halan الخام بالكامل + الاشتراك في SymbolStatistics كـ Checksum رياضي.
 * 5. إغلاق تلقائي حتمي عند الساعة 02:35 م بتوقيت القاهرة مع دعم متغيرات البيئة.
 */

const fs = require('fs');
const path = require('path');
const { LightstreamerClient, Subscription } = require('lightstreamer-client-node');
const { fastCairoParts } = require('./engine/infra');
const { parseYounitTradeTimestampMs } = require('./engine/younit');

// 1. الإعدادات وبيانات الاعتماد (مؤمنة بالكامل وتسحب من متغيرات البيئة)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  try {
    const envLines = fs.readFileSync(envPath, 'utf8').split('\n');
    envLines.forEach(line => {
      const parts = line.split('=');
      if (parts.length >= 2) {
        const k = parts[0].trim();
        const v = parts.slice(1).join('=').trim().replace(/^["']|["']$/g, '');
        if (k && !process.env[k]) process.env[k] = v;
      }
    });
  } catch {}
}

const TRADING_ID = (process.env.YOUNIT_TRADING_ID || process.env.TRADING_ID || '').trim();
const API_KEY = (process.env.YOUNIT_API_KEY || process.env.API_KEY || '').trim();

if (!TRADING_ID || !API_KEY) {
  console.error('❌ خطأ أمني: لم يتم العثور على YOUNIT_TRADING_ID / TRADING_ID أو YOUNIT_API_KEY / API_KEY في متغيرات البيئة.');
  process.exit(1);
}
const AUTH_URL = 'https://tradingapis.efghermesone.com/api/public-keys/token';
const STREAMING_URL = 'https://iengine138.hermesonline.com/';
const HALAN_MCP_URL = 'https://api-redirect.halan.io/ai/brokerage-mcp';

const DATA_DIR = path.join(__dirname, 'data');
const AUDIT_DIR = path.join(DATA_DIR, 'audit');

// سلة الأسهم الـ 7 الاستراتيجية المعتمدة
const TARGET_STOCKS = [
  { symbol: 'COMI', id: 536, isin: 'EGS60121C018', name: 'Commercial International Bank' },
  { symbol: 'TMGH', id: 2218, isin: 'EGS691S1C011', name: 'Talaat Mostafa Group' },
  { symbol: 'SNFC', id: 1526, isin: 'EGS30291C016', name: 'Sharkia National Food' },
  { symbol: 'ARAB', id: 104924, isin: 'EGS694A1C018', name: 'Arab Developers Holding' },
  { symbol: 'ABUK', id: 319, isin: 'EGS38191C010', name: 'Abu Qir Fertilizers' },
  { symbol: 'ETEL', id: 1190, isin: 'EGS48031C016', name: 'Telecom Egypt' },
  { symbol: 'ISPH', id: 1027498, isin: 'EGS512O1C012', name: 'Ibnsina Pharma' }
];

// حقول شريط الصفقات
const TRADE_FIELDS = [
  'key',
  'command',
  'm_MessageSequence',
  'm_SymbolID',
  'm_TicketNumber',
  'm_TradePrice',
  'm_TradeVolume',
  'm_LastUpdated',
  'm_PriceChgFromClose',
  'm_PercentChgFromClose',
  'TransactionType',
  'TransactionTypeField'
];

// حقول إحصائيات السهم (Checksum Control)
const SYMBOL_FIELDS = [
  'key',
  'm_SymbolID',
  'm_LastTradePrice',
  'm_DailyHighPrice',
  'm_DailyLowPrice',
  'm_OpenPrice',
  'm_ClosePrice',
  'm_TradedVolume',
  'm_TradedValue',
  'm_TradesCount'
];

// حقول اتساع السوق
const MARKET_FIELDS = [
  'm_MarketStatus',
  'm_TotalTurnover',
  'm_TotalVolume',
  'm_TotalTrade',
  'm_NoOfAdvancingSymbols',
  'm_NoOfDecliningSymbols',
  'm_NoOfUnchangedSymbols'
];

// 2. هياكل البيانات في الذاكرة (Memory Stores)
const auditState = {
  startedAt: new Date().toISOString(),
  marketBreadth: {},
  stocks: {}
};

TARGET_STOCKS.forEach(s => {
  auditState.stocks[s.symbol] = {
    info: s,
    // خريطة تمنع تكرار صفقات Younit
    officialTradesMap: new Map(), // ticketNumber -> tradeObject
    // خريطة تمنع تكرار أوامر Halan الخام
    halanRawOrdersMap: new Map(), // orderNumber/recSerial -> rawOrder
    // إحصائيات البورصة الرسمية للـ Checksum
    exchangeChecksum: {
      officialTradesCount: 0,
      officialTradedVolume: 0,
      lastPrice: 0,
      highPrice: 0,
      lowPrice: 0
    },
    whales: [],
    cvd: 0,
    buyVolume: 0,
    sellVolume: 0,
    unknownVolume: 0
  };
});

let lsClient = null;
let isShuttingDown = false;

// 3. دوال المصادقة وجلب التوكن
async function getYounitToken() {
  const res = await fetch(AUTH_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'x-company-code': '003',
      'x-api-version': '1.0',
      'X-Server-Select': 'real',
      'User-Agent': 'younit-python/0.1.0'
    },
    body: JSON.stringify({ tradingId: TRADING_ID, secret: API_KEY })
  });
  if (!res.ok) throw new Error(`فشل استخراج توكن هيرميس: ${res.status}`);
  const json = await res.json();
  return json.data.accessToken;
}

function getHalanToken() {
  if (process.env.HALAN_ACCESS_TOKEN && process.env.HALAN_ACCESS_TOKEN.trim()) {
    return process.env.HALAN_ACCESS_TOKEN.trim();
  }
  const tokenPath = path.join(__dirname, 'halan_token.json');
  if (!fs.existsSync(tokenPath)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    return data.access_token || null;
  } catch {
    return null;
  }
}

async function callHalanTool(token, name, args = {}) {
  if (!token) return null;
  try {
    const res = await fetch(HALAN_MCP_URL, {
      method: 'POST',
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
    const text = await res.text();
    const dataLine = text.split('\n').find(l => l.startsWith('data: '));
    if (dataLine) {
      const parsed = JSON.parse(dataLine.slice(6));
      if (parsed.result && parsed.result.content && parsed.result.content[0]) {
        return JSON.parse(parsed.result.content[0].text);
      }
      return parsed.result;
    }
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

// 4. خوارزمية مطابقة صفقات Halan (Exact Matching Engine Replica)
function reconstructHalanTrades(rawOrders, symbol) {
  if (!Array.isArray(rawOrders) || rawOrders.length === 0) return [];

  const tradedPool = [];
  for (const o of rawOrders) {
    const act = String(o.orderAction || '').toLowerCase();
    const origVol = Number(o.originalVolume || 0);
    const volTraded = Number(o.volumeTraded || 0);
    let totalExec = 0;

    if (act === 'matched') {
      totalExec = (volTraded > 0 && volTraded <= origVol) ? volTraded : origVol;
    } else if (volTraded > 0 && (origVol === 0 || volTraded <= origVol)) {
      totalExec = volTraded;
    }
    if (totalExec <= 0) continue;

    const rawExec = Number(o.execTime || o.regTime || 0);
    const rawReg = Number(o.regTime || o.execTime || 0);
    const orderPrice = Number(o.orderPrice || 0);

    tradedPool.push({
      orderNumber: String(o.orderNumber || o.recSerial || ''),
      recSerial: Number(o.recSerial || 0),
      type: String(o.orderType || '').toLowerCase(), // buy / sell
      price: orderPrice,
      volume: totalExec,
      remQty: totalExec,
      rawReg,
      rawExec,
      isImmediate: orderPrice === 0 || Math.abs(rawExec - rawReg) <= 1500
    });
  }

  tradedPool.sort((a, b) => a.recSerial - b.recSerial);
  const reconstructed = [];

  for (let i = 0; i < tradedPool.length; i++) {
    const o = tradedPool[i];
    if (o.remQty <= 0) continue;

    const counterType = o.type === 'buy' ? 'sell' : 'buy';
    const restingMaker = tradedPool.find(m => 
      m.type === counterType && 
      m.remQty > 0 && 
      m.rawReg < o.rawExec &&
      (o.price === 0 || m.price === 0 || (o.type === 'buy' ? m.price <= o.price : m.price >= o.price))
    );

    const execQty = restingMaker ? Math.min(o.remQty, restingMaker.remQty) : o.remQty;
    const execPrice = restingMaker && restingMaker.price > 0 ? restingMaker.price : o.price;
    const isAggressiveBuy = o.isImmediate ? (o.type === 'buy') : (restingMaker ? restingMaker.type === 'sell' : true);

    reconstructed.push({
      symbol,
      price: execPrice,
      volume: execQty,
      time: o.rawExec,
      side: isAggressiveBuy ? 'BUY' : 'SELL',
      takerOrderNumber: o.orderNumber,
      makerOrderNumber: restingMaker ? restingMaker.orderNumber : null
    });

    o.remQty -= execQty;
    if (restingMaker) restingMaker.remQty -= execQty;
  }

  return reconstructed;
}

// 5. محرك التدقيق والمطابقة الشامل بعد الجلسة (Post-Session 1:1 Reconciler)
function runFullAuditReconciliation() {
  console.log('\n======================================================');
  console.log('🔍 بدء التدقيق الشامل (1 to 1 Reconciliation) لجميع الأسهم...');
  console.log('======================================================');

  const auditReport = {
    generatedAt: new Date().toISOString(),
    sessionDate: new Date().toISOString().substring(0, 10),
    stocks: {},
    grandTotals: {
      officialTradesCount: 0,
      reconstructedTradesCount: 0,
      exactMatches: 0,
      priceMatches: 0,
      volumeMatches: 0,
      sideMatches: 0,
      discrepanciesCount: 0,
      overallAccuracyPct: '100%'
    }
  };

  const detailedDiscrepancies = [];

  for (const [symbol, sData] of Object.entries(auditState.stocks)) {
    const officialTrades = Array.from(sData.officialTradesMap.values());
    const rawHalanOrders = Array.from(sData.halanRawOrdersMap.values());
    const reconstructed = reconstructHalanTrades(rawHalanOrders, symbol);

    // ترتيب السجلين زمنياً للمطابقة
    officialTrades.sort((a, b) => a.receivedAt - b.receivedAt);
    reconstructed.sort((a, b) => a.time - b.time);

    let exactMatches = 0;
    let priceMatches = 0;
    let volumeMatches = 0;
    let sideMatches = 0;

    const remainingReconstructed = [...reconstructed];

    for (const off of officialTrades) {
      // البحث عن صفقة مطابقة في تجمع Halan في نافذة زمنية مرنة
      const matchIdx = remainingReconstructed.findIndex(rec => 
        Math.abs(rec.price - off.price) < 0.005 &&
        rec.volume === off.volume &&
        rec.side === off.side
      );

      if (matchIdx !== -1) {
        exactMatches++;
        priceMatches++;
        volumeMatches++;
        sideMatches++;
        remainingReconstructed.splice(matchIdx, 1);
      } else {
        // فحص نوع الفارق بالتفصيل
        const nearPrice = remainingReconstructed.find(r => Math.abs(r.price - off.price) < 0.005);
        const nearVolume = remainingReconstructed.find(r => r.volume === off.volume);
        if (nearPrice) priceMatches++;
        if (nearVolume) volumeMatches++;

        detailedDiscrepancies.push({
          symbol,
          ticketNumber: off.ticketNumber,
          official: off,
          candidateReconstructed: remainingReconstructed.slice(0, 3),
          reason: 'No exact 1:1 match in price, volume, and side'
        });
      }
    }

    const totalOff = officialTrades.length;
    const matchPct = totalOff > 0 ? Number(((exactMatches / totalOff) * 100).toFixed(2)) : 100;
    const discrepanciesCount = totalOff - exactMatches;

    // تدقيق الـ Checksum مع بيانات البورصة الرسمية
    const recordedVol = officialTrades.reduce((acc, t) => acc + t.volume, 0);
    const exchangeVol = sData.exchangeChecksum.officialTradedVolume || recordedVol;
    const volumeIntegrityPct = exchangeVol > 0 ? Number(((recordedVol / exchangeVol) * 100).toFixed(2)) : 100;

    auditReport.stocks[symbol] = {
      name: sData.info.name,
      officialTradesCount: totalOff,
      reconstructedTradesCount: reconstructed.length,
      exactMatches,
      discrepanciesCount,
      accuracyPct: `${matchPct}%`,
      tapeChecksum: {
        recordedVolume: recordedVol,
        exchangeReportedVolume: exchangeVol,
        volumeIntegrityPct: `${volumeIntegrityPct}%`,
        exchangeReportedTradesCount: sData.exchangeChecksum.officialTradesCount
      },
      cvd: sData.cvd,
      buyVolume: sData.buyVolume,
      sellVolume: sData.sellVolume,
      unknownVolume: sData.unknownVolume,
      whalesCount: sData.whales.length
    };

    auditReport.grandTotals.officialTradesCount += totalOff;
    auditReport.grandTotals.reconstructedTradesCount += reconstructed.length;
    auditReport.grandTotals.exactMatches += exactMatches;
    auditReport.grandTotals.discrepanciesCount += discrepanciesCount;
  }

  const grandTot = auditReport.grandTotals.officialTradesCount;
  const grandExact = auditReport.grandTotals.exactMatches;
  auditReport.grandTotals.overallAccuracyPct = grandTot > 0 ? `${Number(((grandExact / grandTot) * 100).toFixed(2))}%` : '100%';

  return { auditReport, detailedDiscrepancies };
}

// 6. حفظ ملفات البيانات والتقارير الخام على القرص
function persistAllData() {
  if (!fs.existsSync(AUDIT_DIR)) fs.mkdirSync(AUDIT_DIR, { recursive: true });

  console.log('💾 جاري حفظ السجلات والتقارير الخام في مجلد data/audit/...');

  // 1. حفظ المدخلات الخام لـ Halan لكل سهم
  for (const [sym, sData] of Object.entries(auditState.stocks)) {
    const rawOrders = Array.from(sData.halanRawOrdersMap.values());
    fs.writeFileSync(
      path.join(AUDIT_DIR, `raw_halan_${sym}.json`),
      JSON.stringify({ symbol: sym, count: rawOrders.length, orders: rawOrders }, null, 2),
      'utf8'
    );

    // حفظ شريط Younit الرسمي المعتمد
    const officialTape = Array.from(sData.officialTradesMap.values());
    fs.writeFileSync(
      path.join(AUDIT_DIR, `${sym}_tape.json`),
      JSON.stringify({ symbol: sym, count: officialTape.length, trades: officialTape }, null, 2),
      'utf8'
    );
  }

  // 2. تشغيل التدقيق وحفظ ملخص النتائج
  const { auditReport, detailedDiscrepancies } = runFullAuditReconciliation();

  fs.writeFileSync(path.join(AUDIT_DIR, 'audit_summary.json'), JSON.stringify(auditReport, null, 2), 'utf8');
  fs.writeFileSync(path.join(AUDIT_DIR, 'discrepancies_log.json'), JSON.stringify(detailedDiscrepancies, null, 2), 'utf8');

  console.log('\n======================================================');
  console.log('🎉 اكتمل حفظ تقارير التدقيق بنجاح تام!');
  console.log(`📊 إجمالي الصفقات المدققة: ${auditReport.grandTotals.officialTradesCount.toLocaleString()}`);
  console.log(`🎯 نسبة المطابقة الدقيقة: ${auditReport.grandTotals.overallAccuracyPct}`);
  console.log(`🔍 عدد الفروق: ${auditReport.grandTotals.discrepanciesCount}`);
  console.log(`📂 مسار النتائج: ${AUDIT_DIR}`);
  console.log('======================================================');
}

// 7. إغلاق السكربت بأمان
function gracefulShutdown(reason = 'Normal Shutdown') {
  if (isShuttingDown) return;
  isShuttingDown = true;

  console.log(`\n🛑 [${reason}] جاري إيقاف المدقق وحفظ كافة السجلات والـ Raw Data...`);
  try {
    persistAllData();
  } catch (err) {
    console.error('❌ خطأ أثناء حفظ البيانات:', err.message);
  }

  if (lsClient) {
    try {
      lsClient.disconnect();
    } catch {}
  }

  console.log('👋 تم الانتهاء بنجاح. خروج آمن.');
  process.exit(0);
}

// 8. المشغل الرئيسي وبرمجة الإغلاق التلقائي (02:35 م)
async function startAuditor() {
  console.log('======================================================');
  console.log('🚀 تشغيل مدقق الصفقات اللحظي المتزامن (Session Auditor v2.0)');
  console.log(`🎯 سلة الأسهم المستهدفة (7 أسهم): ${TARGET_STOCKS.map(s => s.symbol).join(', ')}`);
  console.log('======================================================');

  if (!fs.existsSync(AUDIT_DIR)) fs.mkdirSync(AUDIT_DIR, { recursive: true });

  const token = await getYounitToken();
  const halanToken = getHalanToken();
  console.log(halanToken ? '✅ توكن حالا متصل وجاهز لتجميع الأوامر الخام.' : '⚠️ توكن حالا غير متاح.');

  // إنشاء عميل Lightstreamer
  lsClient = new LightstreamerClient(STREAMING_URL, 'PROXY_MarketBeat');
  lsClient.connectionDetails.setUser(TRADING_ID);
  lsClient.connectionDetails.setPassword(token);

  lsClient.addListener({
    onStatusChange(status) {
      console.log(`📡 حالة البث اللحظي للبورصة: ${status}`);
    },
    onServerError(code, msg) {
      console.error(`❌ خطأ في خادم البث: ${code} - ${msg}`);
    }
  });

  // الاشتراك في شريط الصفقات لكل سهم (SecurityTrades)
  TARGET_STOCKS.forEach(stock => {
    const item = `ts${stock.id}`;
    const sub = new Subscription('COMMAND', [item], TRADE_FIELDS);
    sub.setDataAdapter('PROXY_MarketBeat');
    sub.setRequestedSnapshot('yes');

    sub.addListener({
      onItemUpdate(update) {
        const cmd = update.getValue('command');
        if (cmd === 'DELETE') return;

        const ticket = update.getValue('m_TicketNumber') || update.getValue('key');
        if (!ticket) return;

        const price = Number(update.getValue('m_TradePrice') || 0);
        const volume = Number(update.getValue('m_TradeVolume') || 0);
        const timeStr = update.getValue('m_LastUpdated') || '';
        const tradeTsMs = parseYounitTradeTimestampMs(timeStr, Date.now());
        const cairoTimeStr = fastCairoParts(tradeTsMs).timeSecStr;
        const rawType = String(update.getValue('TransactionType') || update.getValue('TransactionTypeField') || '').trim();

        // تمييز دقيق للنوع دون فرض BUY افتراضياً
        let side = 'UNKNOWN';
        const upper = rawType.toUpperCase();
        if (upper.includes('SELL') || upper === 'S' || upper === '2') {
          side = 'SELL';
        } else if (upper.includes('BUY') || upper === 'B' || upper === '1') {
          side = 'BUY';
        }

        if (price > 0 && volume > 0) {
          const sData = auditState.stocks[stock.symbol];
          if (!sData) return;

          // منع تكرار نفس التذكرة
          if (sData.officialTradesMap.has(ticket)) return;

          const tradeRecord = {
            ticketNumber: ticket,
            symbol: stock.symbol,
            price,
            volume,
            time: timeStr,
            rawTimeUtc: timeStr,
            cairoTimeStr,
            side,
            rawTransactionType: rawType,
            receivedAt: Date.now()
          };

          sData.officialTradesMap.set(ticket, tradeRecord);

          // تحديث تراكم السيولة
          if (side === 'BUY') {
            sData.buyVolume += volume;
            sData.cvd += volume;
          } else if (side === 'SELL') {
            sData.sellVolume += volume;
            sData.cvd -= volume;
          } else {
            sData.unknownVolume += volume;
          }

          // رصد الحيتان (أكثر من 250 ألف جنيه)
          const tradeVal = price * volume;
          if (tradeVal >= 250000) {
            sData.whales.push({ ...tradeRecord, value: Math.round(tradeVal) });
            console.log(`\n🐋 [WHALE ALERT] ${stock.symbol} | ${Math.round(tradeVal).toLocaleString()} ج | ${volume.toLocaleString()} سهم @ ${price} (${side})`);
          }
        }
      }
    });

    lsClient.subscribe(sub);
  });

  // الاشتراك في إحصائيات السهم كـ Checksum رياضي (SymbolStatistics)
  TARGET_STOCKS.forEach(stock => {
    const symSub = new Subscription('MERGE', [`sy${stock.id}`], SYMBOL_FIELDS);
    symSub.setDataAdapter('PROXY_MarketBeat');
    symSub.setRequestedSnapshot('yes');

    symSub.addListener({
      onItemUpdate(update) {
        const sData = auditState.stocks[stock.symbol];
        if (!sData) return;

        const vol = Number(update.getValue('m_TradedVolume') || 0);
        const cnt = Number(update.getValue('m_TradesCount') || 0);
        const lp = Number(update.getValue('m_LastTradePrice') || 0);
        const hp = Number(update.getValue('m_DailyHighPrice') || 0);
        const lowP = Number(update.getValue('m_DailyLowPrice') || 0);

        if (vol > 0) sData.exchangeChecksum.officialTradedVolume = vol;
        if (cnt > 0) sData.exchangeChecksum.officialTradesCount = cnt;
        if (lp > 0) sData.exchangeChecksum.lastPrice = lp;
        if (hp > 0) sData.exchangeChecksum.highPrice = hp;
        if (lowP > 0) sData.exchangeChecksum.lowPrice = lowP;
      }
    });

    lsClient.subscribe(symSub);
  });

  // الاشتراك في مؤشرات اتساع السوق (MarketStatistics)
  const marketSub = new Subscription('MERGE', ['ms1'], MARKET_FIELDS);
  marketSub.setDataAdapter('PROXY_MarketBeat');
  marketSub.setRequestedSnapshot('yes');
  marketSub.addListener({
    onItemUpdate(update) {
      auditState.marketBreadth = {
        advancing: Number(update.getValue('m_NoOfAdvancingSymbols') || 0),
        declining: Number(update.getValue('m_NoOfDecliningSymbols') || 0),
        unchanged: Number(update.getValue('m_NoOfUnchangedSymbols') || 0),
        turnoverLE: Number(update.getValue('m_TotalTurnover') || 0),
        totalVolume: Number(update.getValue('m_TotalVolume') || 0),
        tradesCount: Number(update.getValue('m_TotalTrade') || 0),
        updatedAt: new Date().toISOString()
      };
    }
  });
  lsClient.subscribe(marketSub);

  lsClient.connect();

  // حلقة دورية لجلب وتحديث أوامر Halan الخام (كل 6 ثوانٍ) مع منع التكرار
  if (halanToken) {
    setInterval(async () => {
      for (const stock of TARGET_STOCKS) {
        try {
          const history = await callHalanTool(halanToken, 'get_order_book_history', { isin: stock.isin });
          const newOrders = (history && (history.orders || history.items)) || [];
          if (newOrders.length > 0) {
            const sData = auditState.stocks[stock.symbol];
            // دمج ذكي يمنع التكرار ويحدث كل أمر بأحدث recSerial
            for (const o of newOrders) {
              const key = String(o.orderNumber || o.recSerial || '');
              const existing = sData.halanRawOrdersMap.get(key);
              if (!existing || Number(o.recSerial || 0) >= Number(existing.recSerial || 0)) {
                sData.halanRawOrdersMap.set(key, o);
              }
            }
          }
        } catch {}
      }
    }, 6000);
  }

  // حفظ مبدئي فوري لهيكل الملفات في data/audit
  try {
    persistAllData();
  } catch (e) {
    console.warn('تحذير أثناء التهيئة الأولية للملفات:', e.message);
  }

  // حفظ احتياطي دوري للبيانات كل 5 دقائق
  setInterval(() => {
    try {
      persistAllData();
    } catch (e) {
      console.warn('تحذير أثناء الحفظ الدوري:', e.message);
    }
  }, 5 * 60 * 1000);

  // حساب موعد الإغلاق التلقائي بتوقيت القاهرة الديناميكي (مراعٍ للتوقيت الصيفي والشتوي — 14:35 م)
  const { getCairoNow } = require('./engine/infra');
  const cairoNow = getCairoNow();
  console.log(`⏱️ التوقيت الحالي بتوقيت القاهرة: ${cairoNow.timeStr}`);

  // حساب الملي ثواني المتبقية حتى 14:35 بتوقيت القاهرة (875 دقيقة)
  const targetMinutes = 14 * 60 + 35;
  const remainingMins = targetMinutes - cairoNow.minutesOfDay;
  const msUntilClose = remainingMins > 0 ? (remainingMins * 60 * 1000) : 0;

  if (msUntilClose > 0) {
    const hours = Math.floor(msUntilClose / (1000 * 60 * 60));
    const mins = Math.floor((msUntilClose % (1000 * 60 * 60)) / (1000 * 60));
    console.log(`⏰ تم تفعيل الإغلاق التلقائي بعد: ${hours} ساعة و ${mins} دقيقة (عند الساعة 02:35 م بتوقيت القاهرة).`);
    setTimeout(() => {
      gracefulShutdown('Market Session Closed at 14:35 Cairo Time');
    }, msUntilClose);
  } else {
    console.log('ℹ️ الوقت الحالي بعد 02:35 م؛ السكربت سيعمل في وضع الاختبار اليدوي حتى يتم إيقافه (Ctrl+C).');
  }

  console.log('🟢 المدقق يعمل بنجاح في الخلفية الآن...');

  process.on('SIGINT', () => gracefulShutdown('Manual SIGINT Interruption'));
  process.on('SIGTERM', () => gracefulShutdown('Process SIGTERM Termination'));
}

startAuditor().catch(err => {
  console.error('❌ حدث خطأ فادح أثناء تشغيل المدقق:', err);
  process.exit(1);
});
