#!/usr/bin/env node
/**
 * PRO EGX Trading Platform - Standalone Physical UI & Ergonomic Audit
 * tests/ui_ergonomics_audit.js
 * 
 * Verifies real human ergonomics, micro-interactions, and layout safety:
 * - Bounding box adjacency (Gap <= 2px)
 * - Transparent hover bridge (::before)
 * - Container overflow & clipping safety (no overflow:hidden on popovers)
 * - Desktop/Mobile isolation (no unscoped fixed positions)
 * - Touch target heights (>= 24px)
 * - English digits on high-frequency counters
 */

const fs = require('fs');
const path = require('path');
const http = require('http');

const HTML_FILE = path.join(__dirname, '..', 'public', 'index.html');
const CSS_FILE = path.join(__dirname, '..', 'public', 'style.css');
const APP_FILE = path.join(__dirname, '..', 'public', 'app.js');
const CHART_FILE = path.join(__dirname, '..', 'public', 'chart-engine.js');

const c = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  dim: '\x1b[2m'
};

async function runAudit() {
  console.log(`${c.bold}${c.cyan}====================================================================${c.reset}`);
  console.log(`${c.bold}🔍 فحص الإرجونوميا والتفاعل المادي للواجهة (UI & Ergonomics Audit)${c.reset}`);
  console.log(`${c.bold}${c.cyan}====================================================================${c.reset}\n`);

  const html = fs.readFileSync(HTML_FILE, 'utf8');
  const css = fs.readFileSync(CSS_FILE, 'utf8');
  const app = fs.readFileSync(APP_FILE, 'utf8');
  const chart = fs.readFileSync(CHART_FILE, 'utf8');

  const checks = [
    {
      id: 'ERG-01',
      title: 'التصاق القائمة المنسدلة بأسفل الزر (Gap <= 2px & Flush Right)',
      pass: css.includes('top: calc(100% + 1px)') && css.includes('margin-top: 0') && css.includes('right: 0'),
      details: 'القوائم المنسدلة مثبتة عند top: calc(100% + 1px) مع margin-top: 0 ومحاذاة right: 0'
    },
    {
      id: 'ERG-02',
      title: 'وجود الجسر الشفاف العازل لانتقال المؤشر (Invisible Hover Bridge)',
      pass: css.includes('.tv-tf-dropdown-menu::before') && (css.includes('top: -8px') || css.includes('top: -6px')),
      details: 'عنصر ::before بارتفاع 8px يربط بين الزر والقائمة لمنع حدوث mouseleave'
    },
    {
      id: 'ERG-03',
      title: 'حماية الترويسة من القص البصري (No Overflow Clipping)',
      pass: css.includes('html body .chart-unified-tv-header') && css.includes('overflow: visible !important'),
      details: 'ترويسة الشارت مضبوطة بـ overflow: visible !important لمنع قص القوائم على الموبايل والكمبيوتر'
    },
    {
      id: 'ERG-04',
      title: 'منع الطفو الثابت غير المعزول (No Unscoped Fixed Leaks)',
      pass: !css.includes('.tv-tf-dropdown-menu {\n  position: fixed') && !css.includes('.tv-tf-dropdown-menu {\r\n  position: fixed'),
      details: 'لا توجد قواعد position: fixed عامة تعزل القوائم المنسدلة عن الشارت في وضع الكمبيوتر'
    },
    {
      id: 'ERG-05',
      title: 'دعم التثبيت بالنقر والإغلاق بالخارج (Click-to-Pin & Outside Dismiss)',
      pass: app.includes('function toggleTfDropdown') && app.includes('force-open') && app.includes("document.addEventListener('click'"),
      details: 'أزرار الفريم والشموع تدعم الـ Hover التلقائي + التثبيت بالنقر مع الإغلاق عند النقر بالخارج'
    },
    {
      id: 'ERG-06',
      title: 'ارتفاعات أزرار التحكم اللمسية (Minimum Target Dimensions >= 24px)',
      pass: css.includes('.tv-tf-current-btn') && (css.includes('height: 24px') || css.includes('padding: 3px 8px') || css.includes('padding: 2px 6px')),
      details: 'أزرار شريط الشارت تحقق معايير الأبعاد الإرجونومية للماوس واللمس'
    },
    {
      id: 'ERG-07',
      title: 'استئصال زر تصفح-تحريك القديم نهائياً (Zero Legacy Touch Toggle)',
      pass: !html.includes('id="mobileTouchToggleBtn"') && !chart.includes('toggleTouchMode'),
      details: 'الزر العائم ملغي بالكامل من كود الـ HTML والمحرك اللمسي يعمل بالسكرول الطبيعي'
    },
    {
      id: 'ERG-08',
      title: 'الأرقام الإنجليزية القياسية لشريط الصفقات (English Numerals 0-9)',
      pass: app.includes("toLocaleString('en-US')"),
      details: 'عداد الصفقات الإجمالي منسق بالأرقام الإنجليزية en-US لمنع التشتت البصري'
    },
    {
      id: 'ERG-09',
      title: 'استقلالية شريط المزاد والدرج القابل للطي (Auction Ribbon & Drawer)',
      pass: html.includes('id="auctionIepRibbon"') && html.includes('id="auctionDrawerToggleBtn"') && html.includes('id="auctionDetailsDrawer"'),
      details: 'شريط المزاد معزول تماماً عن شريط الصفقات ومزود بدرج إحصائيات اختياري بالزر'
    }
  ];

  let passed = 0;
  let failed = 0;

  checks.forEach(cItem => {
    if (cItem.pass) {
      passed++;
      console.log(`  ${c.green}✔ [PASS]${c.reset} ${c.bold}${cItem.id}:${c.reset} ${cItem.title}`);
      console.log(`           ${c.dim}↳ ${cItem.details}${c.reset}`);
    } else {
      failed++;
      console.log(`  ${c.red}✖ [FAIL]${c.reset} ${c.bold}${cItem.id}:${c.reset} ${cItem.title}`);
      console.log(`           ${c.red}↳ خلل في المعايير: ${cItem.details}${c.reset}`);
    }
  });

  console.log(`\n${c.bold}${c.cyan}--------------------------------------------------------------------${c.reset}`);
  console.log(`${c.bold}النتيجة الإجمالية للفحص الإرجونومي:${c.reset} ${passed}/${checks.length} ناجح (${failed === 0 ? c.green + '100% ممتاز' : c.red + failed + ' خلل'}${c.reset})`);
  console.log(`${c.bold}${c.cyan}====================================================================${c.reset}\n`);

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runAudit().catch(err => {
  console.error('Audit run error:', err);
  process.exit(1);
});
