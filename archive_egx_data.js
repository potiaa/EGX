/**
 * EGX Data Archiver - Phase 1 (Isolated Local Archive)
 * يقوم هذا السكربت بسحب وأرشفة:
 * 1. قاموس الأسهم الشامل data/egx_master_symbols.json
 * 2. الشموع التاريخية اليومية (من 2020) لكل سهم في ملف مستقل: data/historical/{SYMBOL}.json
 * معزول تماماً ولا يعدل أي ملف في كود المنصة الأساسي.
 */

const fs = require('fs');
const path = require('path');

// Load .env locally without hardcoding secrets
try {
  const envFile = path.join(__dirname, '.env');
  if (fs.existsSync(envFile)) {
    fs.readFileSync(envFile, 'utf8').split(/\r?\n/).forEach(line => {
      const m = line.trim().match(/^([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
    });
  }
} catch (e) {}

const TRADING_ID = (process.env.YOUNIT_TRADING_ID || process.env.TRADING_ID || '').trim();
const API_KEY = (process.env.YOUNIT_API_KEY || process.env.API_KEY || '').trim();
if (!TRADING_ID || !API_KEY) {
  console.error('❌ يرجى ضبط متغيري البيئة YOUNIT_TRADING_ID و YOUNIT_API_KEY قبل التشغيل.');
  process.exit(1);
}

const BASE_URL = 'https://tradingapis.efghermesone.com';
const DATA_DIR = path.join(__dirname, 'data');
const HISTORICAL_DIR = path.join(DATA_DIR, 'historical');

const DEFAULT_HEADERS = {
  'Content-Type': 'application/json',
  'Accept': 'application/json',
  'Accept-Language': 'en',
  'x-company-code': '003',
  'x-api-version': '1.0',
  'X-Server-Select': 'real',
  'User-Agent': 'younit-python/0.1.0'
};

async function getAccessToken() {
  console.log('🔑 جاري المصادقة واستخراج رمز الوصول (Access Token)...');
  const res = await fetch(`${BASE_URL}/api/public-keys/token`, {
    method: 'POST',
    headers: DEFAULT_HEADERS,
    body: JSON.stringify({ tradingId: TRADING_ID, secret: API_KEY })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`فشل استخراج التوكن: ${res.status} - ${errText}`);
  }

  const json = await res.json();
  const token = json?.data?.accessToken;
  if (!token) throw new Error('لم يتم العثور على accessToken في استجابة المصادقة');
  console.log('✅ تم تسجيل الدخول واستخراج التوكن بنجاح.');
  return token;
}

async function fetchAllStocks(token) {
  console.log('📋 جاري جلب قائمة جميع أسهم البورصة المصرية (Market 1)...');
  const res = await fetch(`${BASE_URL}/api/stocks/market/1`, {
    headers: { ...DEFAULT_HEADERS, 'Authorization': `Bearer ${token}` }
  });

  if (!res.ok) throw new Error(`فشل جلب قائمة الأسهم: ${res.status}`);
  const json = await res.json();
  const stocks = json?.data || [];
  console.log(`✅ تم استلام ${stocks.length} سهماً مدرجاً في البورصة المصرية.`);
  return stocks;
}

async function fetchStockCandles(token, securityId) {
  const todayIso = new Date().toISOString().slice(0, 10);
  const url = `${BASE_URL}/api/charts/GetChartingHistoricalDataFeed?SecurityID=${securityId}&Period=Day&DateFrom=2020-01-01&DateTo=${todayIso}`;
  const res = await fetch(url, {
    headers: { ...DEFAULT_HEADERS, 'Authorization': `Bearer ${token}` }
  });

  if (!res.ok) return [];
  const json = await res.json();
  const candles = json?.data?.chartingDataViewModel || json?.data?.data?.chartingDataViewModel || [];
  return Array.isArray(candles) ? candles : [];
}

async function fetchStockTradingInfo(token, securityId) {
  try {
    const res = await fetch(`${BASE_URL}/api/stocks/stock-trading-info/1/${securityId}`, {
      headers: { ...DEFAULT_HEADERS, 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json?.data || null;
  } catch {
    return null;
  }
}

function cleanSymbol(stock) {
  if (stock.reuterCode && typeof stock.reuterCode === 'string') {
    return stock.reuterCode.split('.')[0].trim().toUpperCase();
  }
  if (stock.shortName && typeof stock.shortName === 'string') {
    return stock.shortName.trim().toUpperCase().replace(/[^A-Z0-9]/g, '_');
  }
  return `ID_${stock.id}`;
}

async function run() {
  const startTime = Date.now();
  console.log('====================================================');
  console.log('🚀 بدء المرحلة 1: أرشفة البيانات التاريخية وقاموس الأسهم');
  console.log(`📁 مجلد الحفظ المحلي: ${DATA_DIR}`);
  console.log('====================================================');

  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(HISTORICAL_DIR)) fs.mkdirSync(HISTORICAL_DIR, { recursive: true });

  const token = await getAccessToken();
  const allStocks = await fetchAllStocks(token);

  const masterSymbols = [];
  let archivedCount = 0;
  let emptyCount = 0;
  let totalCandlesArchived = 0;

  // تشغيل المعالجة بالتوازي بنظام دفعات (Concurrency Pool = 6)
  const CONCURRENCY = 6;
  for (let i = 0; i < allStocks.length; i += CONCURRENCY) {
    const batch = allStocks.slice(i, i + CONCURRENCY);

    await Promise.all(batch.map(async (stock) => {
      const sym = cleanSymbol(stock);
      const secId = stock.id;

      try {
        const [candles, info] = await Promise.all([
          fetchStockCandles(token, secId),
          fetchStockTradingInfo(token, secId)
        ]);

        const masterEntry = {
          symbol: sym,
          reuterCode: stock.reuterCode || `${sym}.CA`,
          securityId: secId,
          isin: info?.isin || null,
          bourseCode: info?.bourseCode || null,
          name: stock.name || info?.securityName || sym,
          shortName: stock.shortName || info?.securityShortName || sym,
          currency: stock.currencyShortName || 'EGP',
          isAuctionStock: stock.isAuctionStock || false,
          allowIntraDay: info?.allowIntraDay ?? null,
          allowTPlus1: info?.allowTPlus1 ?? null,
          minPrice: info?.minPrice ?? null,
          maxPrice: info?.maxPrice ?? null,
          lastPrice: info?.price ?? null,
          buySellSameDayLiableQuantity: info?.buySellSameDayLiableQuantity ?? null,
          hasHistoricalData: candles.length > 0,
          candlesCount: candles.length
        };
        masterSymbols.push(masterEntry);

        if (candles.length > 0) {
          const formattedCandles = candles.map(c => ({
            d: c.dateTime ? c.dateTime.substring(0, 10) : '',
            o: c.openPrice,
            h: c.highPrice,
            l: c.lowPrice,
            c: c.price,
            v: c.volume
          }));

          const stockFile = path.join(HISTORICAL_DIR, `${sym}.json`);
          const filePayload = {
            symbol: sym,
            reuterCode: stock.reuterCode,
            securityId: secId,
            isin: info?.isin || null,
            name: stock.name,
            updatedAt: new Date().toISOString(),
            candlesCount: formattedCandles.length,
            startDate: formattedCandles[0]?.d,
            endDate: formattedCandles[formattedCandles.length - 1]?.d,
            candles: formattedCandles
          };

          fs.writeFileSync(stockFile, JSON.stringify(filePayload, null, 2), 'utf8');
          archivedCount++;
          totalCandlesArchived += formattedCandles.length;
        } else {
          emptyCount++;
        }
      } catch (err) {
        console.error(`⚠️ خطأ في معالجة ${sym} (${secId}):`, err.message);
      }
    }));

    const progress = Math.min(i + CONCURRENCY, allStocks.length);
    process.stdout.write(`⏳ تقدم المعالجة: ${progress}/${allStocks.length} (${Math.round((progress / allStocks.length) * 100)}%) | مؤرشف: ${archivedCount} سهم...\r`);
  }

  // ترتيب القاموس الماستر أبجدياً
  masterSymbols.sort((a, b) => a.symbol.localeCompare(b.symbol));

  const masterPath = path.join(DATA_DIR, 'egx_master_symbols.json');
  fs.writeFileSync(masterPath, JSON.stringify({
    version: '1.0',
    generatedAt: new Date().toISOString(),
    totalStocks: masterSymbols.length,
    activeStocksWithCandles: archivedCount,
    stocks: masterSymbols
  }, null, 2), 'utf8');

  const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log('\n====================================================');
  console.log('🎉 اكتملت المرحلة 1 بنجاح تام!');
  console.log(`⏱️ استغرق السحب: ${elapsedSec} ثانية.`);
  console.log(`📊 إجمالي الأسهم في القاموس: ${masterSymbols.length} سهماً.`);
  console.log(`📈 الأسهم التي تمت أرشفتها بشموع 7 سنوات: ${archivedCount} سهماً.`);
  console.log(`🕯️ إجمالي الشموع المؤرشفة: ${totalCandlesArchived.toLocaleString()} شمعة.`);
  console.log(`📄 مسار القاموس الماستر: ${masterPath}`);
  console.log(`📂 مسار ملفات الشموع المستقلة: ${HISTORICAL_DIR}`);
  console.log('====================================================');
}

run().catch(err => {
  console.error('❌ حدث خطأ غير متوقع:', err);
  process.exit(1);
});
