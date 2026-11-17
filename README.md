<div dir="rtl">

# منصة EGX PRO — الدليل الهندسي والتشغيلي الشامل (Self-Contained Release v10)

منصة تداول وتحليل كمي احترافية للبورصة المصرية (**EGX**) تعمل بالزمن الحقيقي، مصممة وفق أعلى المعايير الهندسية لمنصات التداول المؤسسية العالمية للعمل بكفاءة كاملة على أجهزة الكمبيوتر والهواتف الذكية.

## 1. المتطلبات والاعتماديات (Requirements & Dependencies)
- **بيئة التشغيل:** `Node.js` (الإصدار `18.0.0` أو أحدث — يوصى بـ `Node.js 20 LTS`).
- **الحزم البرمجية (`package.json`):**
  - تعتمد المنصة في نواتها على وحدات Node.js القياسية عالية الأداء (`http`, `https`, `fs`, `path`, `zlib`) لضمان أسرع استجابة وأقل استهلاك للذاكرة (`< 90MB RAM`).
  - حزمة `lightstreamer-client-node` مدرجة في `package.json` عند الحاجة للربط الإضافي.
- **الاعتماديات والخدمات الخارجية اللازمة للتشغيل الحي:**
  1. **TradingView Scanner & WebSocket (`scanner.tradingview.com` / `wss://data.tradingview.com`):** لجلب بيانات مسح السوق الـ 296 سهماً، المؤشرات (`EGX30`, `EGX70`, `EGX100`)، الذهب، الدولار، والشموع التاريخية (لا يتطلب مفتاح API).
  2. **خادم حالا للبورصة (`Halan Brokerage MCP`):** لجلب دفتر الأوامر اللحظي، أفضل عرض وطلب (`BBO`)، وسجل الأوامر لإعادة بناء الصفقات الحية (`V39 Engine`). يتطلب متغير `HALAN_ACCESS_TOKEN` (أو إدخاله من زر `🔑 التوكن` داخل المنصة).
  3. **خدمة Google Gemini API (`generativelanguage.googleapis.com`):** لتشغيل المحلل الذكي الحواري (`Gemini 2.5 Pro / Flash`). يتطلب متغير `GEMINI_API_KEY` (وعند عدم توفره يعمل المحرك الكمي المحلي المعمق تلقائياً دون توقف).
  4. **خدمة Telegram Bot API (اختياري):** لإرسال إشعارات إصدار التوصيات وتحديثات دورة حياتها (`Active` -> `TP1` -> `TP2` / `SL` / `Closed`) عبر `TELEGRAM_BOT_TOKEN` و`TELEGRAM_CHAT_ID`.

## 2. هيكل المشروع وقواعد البيانات المحلية (Project Structure & Persistence)
- `server.js`: الخادم الرئيسي، بوابة الـ API، محرك مطابقة الصفقات الحية (`V39`)، ومحرك التتبع الخلفي التلقائي للمفضلة (`WatchlistAutoTracker`).
- `engine/quant.js`: محرك الحسابات الكمية الفورية (`CVD`, `RVOL`, `VWAP ±1σ/±2σ`, `MVWAP`, `TTM Squeeze`, `SMC`, `Confluence Score`, `Trade Setup`).
- `engine/aiAnalyst.js`: المحلل الذكي (`Gemini 2.5 Pro/Flash`) + آلة الحالة الدائمة للتوصيات (`TrackRecordStore`: `Active`, `TP1`, `TP2`, `SL`, `Closed`).
- `engine/telegram.js`: نظام إشعارات تيليجرام المزود بسجل منع التكرار الدائم (`NotificationLedger` Idempotency).
- `engine/stockDna.js`: محرك بناء وحفظ بصمة السهم التاريخية (`Stock DNA`).
- `engine/infra.js`: إدارة ذاكرة الجلسة (`SessionRamStore`), محلل تدفق الأوامر (`OrderFlowAnalyzer`)، والمزامنة السحابية (`GitHubSync`).
- `public/`: ملفات الواجهة الأمامية (`index.html`, `style.css`, `app.js`, `chart-engine.js`, `quant-worker.js`).
- `data/`: مجلد قواعد البيانات المحلية بصيغة JSON (يُنشأ تلقائياً عند التشغيل ويحفظ التوصيات النشطة والتاريخية `track_record.json` وسجل الإشعارات `notification_ledger.json`).

## 3. خطوات الإعداد والتشغيل المحلي (Local Setup & Run)
1. انسخ ملف البيئة النموذجي `.env.example` إلى `.env` وأدخل المتغيرات الخاصة بك:
   ```bash
   cp .env.example .env
   ```
2. ثبّت الاعتماديات:
   ```bash
   npm install
   ```
3. شغّل الخادم:
   ```bash
   npm start
   ```
4. افتح المتصفح على الرابط: `http://localhost:3000` (الرقم السري الافتراضي: `2210` ويمكن تغييره من داخل المنصة أو عبر `APP_PIN`).

## 4. خطوات النشر السحابي على Render.com (Cloud Deployment)
1. ارفع محتويات هذا المجلد بالكامل إلى مستودع GitHub الخاص بك.
2. اربط المستودع بخدمة **Web Service** على منصة Render (ملف `render.yaml` مرفق ومجهز تلقائياً).
3. من تبويب **Environment** في Render، أضف المتغيرات الموضحة في `.env.example` (`GEMINI_API_KEY`, `HALAN_ACCESS_TOKEN`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `GITHUB_TOKEN`, `GITHUB_REPO`).
4. يقوم ملف `.github/workflows/egx-session.yml` بإدارة دورة حياة الجلسة تلقائياً (تهيئة ما قبل الجلسة `09:15 ص`، نبضات الجلسة كل 15 دقيقة، وأرشفة نهاية الجلسة `14:40 م`).

## 5. تشغيل الاختبارات القياسية الشاملة (Verification & Test Suite)
للتحقق من سلامة كافة الوظائف والخوارزميات المحمية شغّل:
```bash
node tests/mandatory_12_suite.js
```

</div>
