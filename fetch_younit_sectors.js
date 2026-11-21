#!/usr/bin/env node
/**
 * EGX Sectors Fetcher — EFG Hermes Younit API
 * -------------------------------------------
 * Zero-dependency Node.js (v18+) script ready for mobile (Termux / GitHub Actions).
 * Pulls stocks from Younit API, detects sector fields/endpoints, groups by sector,
 * and generates a mobile-friendly RTL HTML report (egx_sectors_report.html) + JSON.
 *
 * Usage:
 *   YOUNIT_TRADING_ID="..." YOUNIT_API_KEY="..." node fetch_younit_sectors.js
 *   (Or simply run `node fetch_younit_sectors.js` and enter credentials when prompted,
 *    or place them in a local `.env` file.)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const BASE_URL = 'https://tradingapis.efghermesone.com';
const COMMON_HEADERS = {
  'Content-Type': 'application/json',
  'Accept': 'application/json',
  'x-company-code': '003',
  'x-api-version': '1.0',
  'X-Server-Select': 'real',
  'User-Agent': 'younit-python/0.1.0',
};

function loadDotEnv() {
  const envPath = path.join(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (!process.env[key]) process.env[key] = val;
  }
}

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function getCredentials() {
  loadDotEnv();
  let tradingId = process.env.YOUNIT_TRADING_ID || process.env.TRADING_ID || '';
  let apiKey = process.env.YOUNIT_API_KEY || process.env.API_KEY || '';

  if (!tradingId) {
    tradingId = await ask('أدخل YOUNIT_TRADING_ID: ');
  }
  if (!apiKey) {
    apiKey = await ask('أدخل YOUNIT_API_KEY: ');
  }
  if (!tradingId || !apiKey) {
    throw new Error('بيانات الاعتماد (TRADING_ID و API_KEY) مطلوبة للتشغيل.');
  }
  return { tradingId, apiKey };
}

async function authenticate(tradingId, apiKey) {
  const res = await fetch(`${BASE_URL}/api/public-keys/token`, {
    method: 'POST',
    headers: COMMON_HEADERS,
    body: JSON.stringify({ tradingId, secret: apiKey }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`فشل تسجيل الدخول (${res.status}): ${errText}`);
  }
  const json = await res.json();
  const token = json?.data?.accessToken || json?.accessToken;
  if (!token) {
    throw new Error('لم يتم العثور على accessToken في استجابة الخادم.');
  }
  return token;
}

async function fetchJson(endpoint, token) {
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method: 'GET',
    headers: {
      ...COMMON_HEADERS,
      'Authorization': `Bearer ${token}`,
    },
  });
  if (!res.ok) return { ok: false, status: res.status, data: null };
  const json = await res.json();
  const payload = json?.data ?? json;
  return { ok: true, status: res.status, data: payload };
}

function extractArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    for (const key of ['stocks', 'items', 'data', 'sectors', 'result', 'list']) {
      if (Array.isArray(payload[key])) return payload[key];
    }
  }
  return [];
}

function detectSectorField(sample) {
  if (!sample || typeof sample !== 'object') return null;
  const candidates = [
    'sectorName',
    'sectorAr',
    'sectorEn',
    'sectorNameAr',
    'sectorNameEn',
    'sector',
    'industry',
    'industryName',
    'sectorId',
    'sectorID',
  ];
  for (const key of candidates) {
    if (sample[key] !== undefined && sample[key] !== null && String(sample[key]).trim() !== '') {
      return key;
    }
  }
  for (const key of Object.keys(sample)) {
    if (/sector|industry/i.test(key) && sample[key] !== null && String(sample[key]).trim() !== '') {
      return key;
    }
  }
  return null;
}

function buildMobileHtml(result) {
  const sectorsHtml = result.sectors.length
    ? result.sectors
        .map(
          (sec) => `
      <details class="card" open>
        <summary class="card-header">
          <div>
            <span class="sec-name">${escapeHtml(sec.sector)}</span>
            <span class="badge">${sec.count} سهم</span>
          </div>
          <span class="t0-badge">T+0: ${sec.intradayCount}</span>
        </summary>
        <div class="stock-list">
          ${sec.stocks
            .map(
              (s) => `
            <div class="stock-row">
              <div>
                <strong>${escapeHtml(s.symbol || '-')}</strong>
                <span class="stock-name">${escapeHtml(s.name || '')}</span>
              </div>
              <div class="stock-meta">
                <span>${s.price ? Number(s.price).toFixed(2) + ' ج' : '-'}</span>
                ${s.isIntraday ? '<span class="pill">T+0</span>' : ''}
              </div>
            </div>`
            )
            .join('')}
        </div>
      </details>`
        )
        .join('')
    : `<div class="card empty">
        <h3>لم يتم العثور على حقل القطاع في استجابة الـ API</h3>
        <p>الحقول المتاحة في بيانات الأسهم الراجعة من الخادم:</p>
        <code>${escapeHtml((result.sampleKeys || []).join(', ') || 'لا توجد بيانات')}</code>
      </div>`;

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>توزيع أسهم البورصة على القطاعات — Younit</title>
  <style>
    * { box-sizing: border-box; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; padding: 14px; background: #0f172a; color: #e2e8f0; }
    h1 { font-size: 1.2rem; margin: 0 0 6px; color: #38bdf8; }
    .meta { font-size: 0.85rem; color: #94a3b8; margin-bottom: 12px; }
    input[type="search"] {
      width: 100%; padding: 12px; border-radius: 10px; border: 1px solid #334155;
      background: #1e293b; color: #f8fafc; font-size: 1rem; margin-bottom: 14px;
    }
    .card {
      background: #1e293b; border: 1px solid #334155; border-radius: 12px;
      margin-bottom: 12px; overflow: hidden;
    }
    .card-header {
      padding: 12px 14px; display: flex; justify-content: space-between;
      align-items: center; cursor: pointer; background: #1e293b; list-style: none;
    }
    .sec-name { font-weight: 700; font-size: 1rem; color: #f8fafc; }
    .badge {
      background: #0284c7; color: #fff; font-size: 0.78rem;
      padding: 2px 8px; border-radius: 999px; margin-right: 6px;
    }
    .t0-badge { font-size: 0.8rem; color: #34d399; font-weight: 600; }
    .stock-list { border-top: 1px solid #334155; padding: 6px 12px; }
    .stock-row {
      display: flex; justify-content: space-between; align-items: center;
      padding: 8px 0; border-bottom: 1px solid #0f172a; font-size: 0.9rem;
    }
    .stock-row:last-child { border-bottom: none; }
    .stock-name { display: block; font-size: 0.75rem; color: #94a3b8; }
    .stock-meta { text-align: left; white-space: nowrap; }
    .pill {
      background: #065f46; color: #6ee7b7; font-size: 0.7rem;
      padding: 2px 6px; border-radius: 6px; margin-right: 4px;
    }
    .empty { padding: 16px; }
    code { display: block; margin-top: 8px; padding: 10px; background: #0f172a; border-radius: 8px; direction: ltr; text-align: left; word-break: break-word; }
  </style>
</head>
<body>
  <h1>توزيع الأسهم على القطاعات (Younit)</h1>
  <div class="meta">إجمالي الأسهم: ${result.totalStocks} | عدد القطاعات: ${result.sectors.length} | التحديث: ${escapeHtml(result.fetchedAt)}</div>
  <input type="search" id="search" placeholder="ابحث باسم السهم أو القطاع..." oninput="filterList(this.value)" />
  <div id="container">${sectorsHtml}</div>
  <script>
    function filterList(q) {
      q = q.trim().toLowerCase();
      document.querySelectorAll('.card').forEach(card => {
        const text = card.innerText.toLowerCase();
        card.style.display = text.includes(q) ? '' : 'none';
      });
    }
  </script>
</body>
</html>`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function main() {
  console.log('🔐 جاري المصادقة مع منصة EFG Hermes Younit...');
  const { tradingId, apiKey } = await getCredentials();
  const token = await authenticate(tradingId, apiKey);
  console.log('✅ تم تسجيل الدخول بنجاح.');

  const sectorEndpoints = ['/api/stocks/sectors/1', '/api/sectors/1', '/api/stocks/sectors'];
  let sectorsLookup = null;
  for (const ep of sectorEndpoints) {
    const r = await fetchJson(ep, token);
    if (r.ok && r.data) {
      const arr = extractArray(r.data);
      if (arr.length > 0) {
        sectorsLookup = { endpoint: ep, data: arr };
        console.log(`📂 تم العثور على نقطة قطاعات مباشرة: ${ep} (${arr.length} سجل)`);
        break;
      }
    }
  }

  const stockEndpoints = [
    '/api/stocks/market-stocks/1',
    '/api/stocks/all-stocks/1',
    '/api/stocks/1',
  ];
  let stocks = [];
  let usedEndpoint = null;
  for (const ep of stockEndpoints) {
    const r = await fetchJson(ep, token);
    if (r.ok && r.data) {
      const arr = extractArray(r.data);
      if (arr.length > 0) {
        stocks = arr;
        usedEndpoint = ep;
        console.log(`📊 تم سحب ${stocks.length} سهم من ${ep}`);
        break;
      }
    }
  }

  if (stocks.length === 0) {
    throw new Error('لم يتم العثور على قائمة الأسهم من نقاط النهاية المتوقعة.');
  }

  const sampleKeys = Object.keys(stocks[0]);
  const sectorField = detectSectorField(stocks[0]);

  const grouped = new Map();
  if (sectorField) {
    console.log(`🏷️ تم اكتشاف حقل القطاع: "${sectorField}"`);
    for (const s of stocks) {
      const secName = String(s[sectorField] || 'غير مصنف').trim() || 'غير مصنف';
      if (!grouped.has(secName)) grouped.set(secName, []);
      grouped.get(secName).push({
        symbol: s.symbol || s.shortName || '',
        name: s.stockName || s.name || '',
        stockId: s.stockId || s.id || null,
        price: s.price ?? s.last ?? 0,
        isIntraday: Boolean(s.isIntraday),
        isTPlus1: Boolean(s.isTPlus1),
      });
    }
  } else {
    console.log('⚠️ لم يظهر حقل قطاع صريح داخل بيانات السهم. الحقول الموجودة:', sampleKeys.join(', '));
  }

  const sectors = Array.from(grouped.entries())
    .map(([sector, list]) => ({
      sector,
      count: list.length,
      intradayCount: list.filter((x) => x.isIntraday).length,
      stocks: list.sort((a, b) => a.symbol.localeCompare(b.symbol)),
    }))
    .sort((a, b) => b.count - a.count);

  const output = {
    fetchedAt: new Date().toISOString(),
    usedEndpoint,
    sectorsEndpoint: sectorsLookup?.endpoint || null,
    sectorFieldDetected: sectorField,
    sampleKeys,
    totalStocks: stocks.length,
    sectors,
  };

  const jsonPath = path.join(process.cwd(), 'egx_sectors_data.json');
  const htmlPath = path.join(process.cwd(), 'egx_sectors_report.html');

  fs.writeFileSync(jsonPath, JSON.stringify(output, null, 2), 'utf8');
  fs.writeFileSync(htmlPath, buildMobileHtml(output), 'utf8');

  console.log(`\n✅ تم حفظ البيانات في: ${jsonPath}`);
  console.log(`📱 تم إنشاء تقرير الموبايل في: ${htmlPath}`);

  if (sectors.length > 0) {
    console.log('\nملخص القطاعات:');
    for (const sec of sectors) {
      console.log(`- ${sec.sector}: ${sec.count} سهم (T+0: ${sec.intradayCount})`);
    }
  }
}

main().catch((err) => {
  console.error('❌ خطأ:', err.message);
  process.exit(1);
});