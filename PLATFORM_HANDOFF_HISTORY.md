# الدليل المرجعي الشامل وتاريخ تطوير منصة EGX PRO (Master Engineering Handoff & Anti-Regression Guide)

> **تعليمات إلزامية لأي محادثة أو وكيل ذكي جديد (Mandatory Onboarding for New Sessions):**  
> اقرأ هذا الملف بالكامل قبل إجراء أي فحص أو تعديل في المشروع. يوثّق هذا الملف **كل ما تم بناؤه وتعديله من البداية حتى آخر تحديث**، و**لماذا صُمم كل جزء بهذا الشكل تحديداً**، و**الأخطاء الدقيقة التي تلافيناها ويُمنع تكرارها أو كسرها**.

---

## 1. الثوابت المطلقة وقواعد العمل الدائمة (Absolute Constraints)

1. **المسار المباشر حصرياً (No OneDrive Ever):**
   - المسار الوحيد المعتمد للمشروع هو: `C:\Users\cavo center\Desktop\REA`
   - يُمنع منعاً باتاً استخدام أو قراءة أو تعديل أي مسار يحتوي على `OneDrive`.
2. **المزامنة والرفع التلقائي دائماً (Auto-Push & Auto-Deploy):**
   - بعد أي تعديل برمجي ونجاح الاختبارات، يجب فوراً وتلقائياً تنفيذ `git add` و`git commit` و`git push origin main` إلى المستودع `https://github.com/potiaa/EGX.git` لتحديث المنصة أونلاين على `Render` (`https://egx-vuyy.onrender.com`) بدون انتظار طلب يدوي.
   - في التعديلات التوثيقية فقط التي لا تتطلب إعادة تشغيل السيرفر السحابي، يُضاف `[skip render]` في رسالة الـ Commit.
3. **تنسيق الردود وشريط الأدوات (Pure Arabic RTL):**
   - جميع الردود منسقة من اليمين إلى اليسار (`RTL`) باللغة العربية الواضحة مع وضع المصطلحات البرمجية داخل `` `code` `` وعزل النصوص الإنجليزية في الواجهة بـ `dir="ltr"`.
   - نصوص `toolSummary` و`update_focus` و`update_steps` يجب أن تُكتب **بالعربية الخالصة فقط دون أي حروف إنجليزية (`ASCII`) في منتصف الجملة** (مثل: `فحص حالة الخادم في ريندر`، `تحديث محرك يونيت`) مع الامتناع التام عن كتابة سطر نصي عادي قبل استدعاء الأداة.
4. **الأمان وحماية المفاتيح السرية (Zero Hardcoded Secrets):**
   - المفاتيح السرية (`COARENA_API_KEY`, `GEMINI_API_KEY`, `YOUNIT_API_KEY`, `HALAN_ACCESS_TOKEN`, `TELEGRAM_BOT_TOKEN`, `GITHUB_TOKEN`) تُقرأ حصرياً من `.env` المحلي أو متغيرات بيئة `Render`، ويُمنع كتابتها نصياً داخل أي ملف متتبع في `Git`.
5. **إدارة النسخ الاحتياطية (On-Demand Major Backups Only):**
   - يُمنع إنشاء نسخ احتياطية تلقائية مع التعديلات الروتينية؛ فقط بعد المحطات الكبرى يُقترح عمل نسخة احتياطية ولا تُنفذ إلا بعد موافقة المستخدم.
6. **نافذة متصفح كروم المستقلة والإغلاق الفوري بعد الفحص (Dedicated Chrome Window & Auto-Close):**
   - عند الحاجة للفحص بواسطة متصفح Google Chrome على جهاز المستخدم، يجب دائماً فتح نافذة متصفح جديدة خاصة ومستقلة للفحص ثم إغلاقها بالكامل فور الانتهاء.

---

## 2. التسلسل التاريخي لتطوير المنصة من البداية حتى آخر تعديل

### المرحلة 1: التأسيس وحماية الذاكرة والأتمتة السحابية (`Phase 1` & `Stage 1, 4`)
- **الاستضافة المزدوجة:** تشغيل محلي على `http://localhost:3000` وسحابي مجاني على `Render Free Tier (512MB RAM)` بحد `--max-old-space-size=384 --expose-gc` في `render.yaml`.
- **ضبط التوقيت الرسمي للبورصة المصرية (`engine/infra.js`):**
  - حساب توقيت القاهرة (`Africa/Cairo`) بدقة فائقة السرعة عبر `CAIRO_DTF` و`getCairoOffsetSec` و`fastCairoParts` مع مراعاة التوقيت الصيفي (`DST`).
  - مراحل الجلسة الرسمية (الأحد – الخميس): الجلسة الاستكشافية `09:00–10:00`، التداول المستمر `10:00–14:15`، مزاد الإغلاق (`IEP`) `14:15–14:30`.
- **إدارة الذاكرة الصارمة (`Zero-Cost Persistence`):**
  - `MemoryRingBuffer` (حد أقصى `100` لقطة دفتر أوامر لكل سهم).
  - `SessionRamStore` (حد أقصى `35` سهماً نشطاً في الرام مع تفريغ الأقدم `LRU`).
  - `GitHubSync` لمزامنة ملفات `data/*.json` مع مستودع `GitHub` مباشرة مع `[skip render] [skip ci]`، وضغط استجابات الـ HTTP والملفات الثابتة بـ `Gzip`.
- **الأتمتة الكاملة بدون متصفح (`.github/workflows/egx-session.yml`):**
  - `09:15 ص`: `/api/ai/pre-session-init`
  - `10:00 ص – 14:35 م`: `/api/ai/session-pulse` كل `15` دقيقة + `SelfPingManager` داخلي كل `10` دقائق.
  - `14:40 م`: `/api/ai/post-session-archive`.
- **الأمان والمصادقة:**
  - بوابة قفل إلزامية بالرقم السري (`PIN: 2210` افتراضياً) تصدر توكن جلسة `Bearer` عبر `/api/verify-pin`، مع حارس `checkApiRateLimit` وتقييد `CORS` وإلزامية `CRON_SECRET` لمسارات الأتمتة.

### المرحلة 2: المحرك الكمي الفوري، بصمة السهم، وبوابة الانضباط المؤسسية (`Phase 2` & `Stage 2`)
- **محرك الحسابات الكمية الحتمية (`engine/quant.js`):**
  - يعمل فورياً بدون استهلاك أي كوتا خارجية: `VWAP ±1σ/±2σ`, `5-Session MVWAP`, `TTM Squeeze`, `SMC (BOS/CHoCH/Order Blocks/FVG)`, `RVOL`, `RS vs EGX30`, وتحليل شريط الصفقات (`CVD`, `CVD Divergence`, `Order Splitting`, `Multi-Level Ask Sweeps`, `Whale Trades`) وتحليل دفتر الأوامر (`Heat-Zones`, `Liquidity Vacuum`, `Real Wall Consumption vs Fake Pulling`).
  - حساب درجة التوافق `Confluence Score (0-100)` وتوليد خطة الصفقة (`Entry / SL / TP1 / TP2`) مع **حارس عمولة البورصة المصرية** (`DEFAULT_BREAKEVEN_PCT = 0.55%` وشرط `netTp1Pct >= 0.4%`) ومعايرة الوقف حسب التسوية (`T+0` مقابل `T+1/T+2`).
- **محلل تدفق الأوامر (`OrderFlowAnalyzer` في `engine/infra.js`):**
  - يحسب نسبة التنفيذ الحقيقي (`fillRatePct`) ومؤشر السحب الوهمي والتلاعب (`spoofIndexPct`).
- **بصمة السهم (`engine/stockDna.js`):**
  - تحليل سلوك صانع السوق عبر نوافذ الجلسة الزمنية، احتمالية النفضة الصباحية (`Morning Shakeout`)، والاندفاع الختامي قبل الإغلاق (`Pre-Close Surge`).
- **بوابة الانضباط المؤسسية (`engine/gate1.js`) والتعلم التكيفي (`engine/learner.js`):**
  - `Gate 1` يفحص قواطع السحب (`Drawdown Circuit Breaker`: `2%` يومي، خسارتان متتاليتان، `5%` أسبوعي، `8%` شهري)، سقف التعرض للسوق، الفلتر الفني السلبي، وحظر التداول الانتقامي لنفس السهم خلال `24` ساعة.
  - `LearnerStore` يعدل أوزان العوامل ضمن النطاق الآمن `[0.5, 1.5]` مع `Rollback` تلقائي إذا تراجعت نسبة النجاح.
  - توحيد جميع مسارات التحليل والماسح والمحادثة والنبضات عبر الدالة الموحدة `evaluateStockUnified` في `server.js`.

### المرحلة 3: البث الهجين (`Younit Live 0ms` + `Halan V39`) والقاموس الموحد (`545` سهماً)
- **محرك البث المباشر `YounitEngine` (`engine/younit.js`):**
  - اتصال حي عبر `Lightstreamer` (`https://iengine138.hermesonline.com/`, adapter `MARKETWATCH`) لبث السوق الكلي (`mk1`)، والمؤشرات (`ix3` لـ `EGX30` و`ix70` لـ `EGX70`)، وإحصائيات الأسهم (`sy{securityId}` في وضع `MERGE`)، وشريط الصفقات اللحظي (`ts{securityId}` في وضع `COMMAND`).
  - سقف ذاكرة دائري `MAX_TRADES_BUFFER = 6000` صفقة لكل سهم، وحد أقصى `MAX_ACTIVE_SUBS = 25` اشتراكاً كاملاً + `MAX_QUOTE_ONLY_SUBS = 110` اشتراك أسعار خفيف.
  - مراقب صحة البث (`Zombie Stream Watchdog`) وتنبيه استباقي قبل انتهاء صلاحية التوكن، وتحويل فوري (`0ms Failover`) إلى محرك `Halan V39` عند انقطاع البث.
- **محرك مطابقة الصفقات المعاير `Halan V39` (`HalanBrokerage.getTrades` في `server.js`):**
  - إعادة بناء تذاكر التنفيذ الفردية والجزئية (`Live Stateful Delta Slices`) وتطبيق قاعدة التيك الرسمية للبورصة المصرية (`EGX Tick Rule`) بمطابقة `100%` مع البروكر.
- **القاموس المحلي الموحد لجميع أسهم البورصة (`data/younit_market_stocks.json`):**
  - يضم **`545` ورقة مالية مدرجة**، جميعها مكتملة بنسبة `100%` في الحقول: `symbol`, `isin`, `securityId`, `sector`, و`nameAr` (`0` أسهم بدون اسم عربي بعد تعريب كافة الأسهم وحقوق الاكتتاب وأذون وسندات الخزانة).

### المرحلة 4: الواجهة المؤسسية، الشارت السلس (`60fps Web Worker`)، وتجربة الموبايل
- **الشارت المخصص و`public/quant-worker.js`:**
  - نقل حسابات `Volume Profile (POC/VAH/VAL)` و`9` مؤشرات `VIP` مؤسسية إلى `Web Worker` للحفاظ على سرعة `60fps`.
  - شريط `OHLC` علوي من سطر واحد بخطوط واضحة، وعلامة مائية احترافية في خلفية الشارت تعرض الرمز والاسم العربي والفريم، ومزامنة دائمة لمربع البحث أعلى الشارت مع السهم المعروض.
  - دعم كامل لرسم الأدوات الفنية وتحديدها من أي جزء أو امتداد وفتح إعداداتها بالنقر المزدوج دون قص خارج حدود الشارت.
- **تطوير قوائم المتصدرين، الخريطة الحرارية، والماسح (`public/app.js` و `server.js`):**
  - فصل قوائم المتصدرين (`الأعلى ارتفاعاً / انخفاضاً / سيولة / حجماً`) لتُشتق من السوق الكلي الفعلي وليس من أسهم المفضلة.
  - خريطة حرارية موزونة بسيولة وقيمة التداول (`hm-tier-xl/lg/md/sm`) وألوان متدرجة حسب نسبة التغير مع تلميحات (`Tooltips`) وتجاوب كامل على الموبايل.
  - إصلاح نافذة إضافة سهم للمفضلة على الموبايل (`position: fixed` متمركزة داخل الشاشة مع خلفية معتمة وتمرير لمسي سلس).
  - إصلاح الشريط العلوي لسجل التنفيذات على الموبايل (`⚡ الصفقات الحية` + العداد + شارة `0ms/V39` + أزرار `50` و`100` و`الكل`) ليظهر كاملاً في سطر واحد متناسق دون أي قص جانبي أو رأسي على شاشات `320px–430px`.

### المرحلة 5: الذكاء الاصطناعي (`Coarena Model API`) وحلقة التقييم وتليجرام (`Phase 4` & `9b73f9b`)
- **بوابة `Coarena Model API` (`engine/aiAnalyst.js`):**
  - الربط عبر المسار الأساسي المتوافق مع `OpenAI` (`https://coarena.ai/api/v1/chat/completions`) والمسار الاحتياطي المتوافق مع `Anthropic` (`https://coarena.ai/api/v1/messages`) باستخدام `COARENA_API_KEY` من `.env`.
  - النماذج المجانية الثلاثة المعتمدة على الحساب:
    1. `gpt-6-luna`: للتحليل المؤسسي المعمق ومساعد التداول `Copilot` (`COARENA_PRO_MODEL`).
    2. `gemini-3-8-flash`: للملخصات اللحظية السريعة (`COARENA_FLASH_MODEL`).
    3. `deepseek-v4-1-flash-1017`: البديل الفوري عند الضغط (`COARENA_FALLBACK_MODEL`).
  - سلسلة الاحتياط التلقائية: `Coarena API` ⬅️ `Google Gemini API` ⬅️ `Deterministic Local Quant Engine` (تقرير كمي محلي مفصل بالكامل بدون انقطاع).
  - حلقة التقييم الذاتي: أزرار `👍 دقيق` و`👎 غير دقيق` تحت كل رد في `Copilot` ترسل التقييم بترويسة المصادقة `getAuthHeaders` إلى `POST /api/ai/feedback` ومنه إلى `POST https://coarena.ai/api/v1/feedback` (`rating: "good" | "bad"`).
- **تنبيهات تليجرام وإدارة الصفقات (`engine/telegram.js` و `TrackRecordStore`):**
  - تحريك وقف الخسارة تلقائياً لنقطة التعادل الشاملة للعمولة بعد تحقيق الهدف الأول (`TP1_HIT`)، وإرسال تنبيهات تليجرام عربية منسقة مع سجل منع التكرار `NotificationLedger`.

### المرحلة 6: إعادة التصميم (`EGX Obsidian Terminal`) وتجربة `Honor Magic 8 Pro` (`Hallmark`)
- **الهوية البصرية والموبايل (`public/style.css`, `public/index.html`, `public/app.js`):**
  - توحيد الثيم الداكن (`#020408`) مع زجاج `Glassmorphism` وحذف الثيمات الزائدة.
  - إعادة بناء شريط `OHLC` على سطرين فوق الشارت بدون خلفية صلبة وبإظهار الحجم (`V`) عند لمس أو تمرير أي شمعة (`resolveCandleAtTouchOrCrosshair`).
  - ضغط شريط رادار الذكاء الاصطناعي على الموبايل ليكون في سطر واحد مدمج لتسهيل التنقل بين الشارت وعمق السوق.
  - تصحيح مسميات الأسهم العربية (مثل `SNFC`: الشرقية الوطنية للأمن الغذائي)، وضمان أولوية ظهور بداية الاسم العربي عند ضيق المساحة، وتمييز السهم المختار في قوائم المفضلة والرادار، واعتماد مقاس **`Honor Magic 8 Pro` (`427×933`, `3x`, `hasTouch: true`, `isMobile: true`)** كمرجع قياسي لفحص الموبايل.
  - إصلاح استقرار خادم `Render` على الخطة المجانية عبر معالجة أحجام البيانات الكبيرة، ضغط `Gzip`، وتوحيد استدعاءات `getCandles` و`HalanBrokerage`.

### المرحلة 7: ترقيات الشارت الاحترافي، مناطق السيولة `VIP Liquidity`، المزاد، وكفاءة التدفق (`59b2aff` – `835d189`)
- **حفظ إعدادات مقياس الشارت بين الأسهم (`egx_chart_view_prefs` في `public/chart-engine.js`):**
  - حفظ `barSpacing`، `rightOffset`، `scrollPos`، وحالة `autoScale` مع معامل الزووم والإزاحة الرأسية النسبية (`manualZoomFactor`, `manualCenterShift`) وتطبيقها مؤقتاً عبر `autoscaleInfoProvider` عند الانتقال لسهم آخر (مع استعادة التلقائي عند النقر المزدوج `dblclick`).
- **فريم "تريند الجلسة" اللحظي (`SESSION`):**
  - خيار في قائمة الفريمات يحوّل الخادم `/api/candles?interval=SESSION` لجلب فريم الدقيقة لأحدث جلسة تداول فقط مع `sessionRefPrice`، ويعرض في الشارت سلسلة خطية متدرجة `sessionLineSeries` (`addAreaSeries`) تتلون أخضر/أحمر مقارنةً بخط `افتتاح الجلسة` المتقطع وتستجيب للتحديثات اللحظية ومؤشرات الشارت عبر `getActiveMainSeries()`.
- **مؤشر السيولة المؤسسي `VIP Liquidity Zones` (`vip_liquidity`):**
  - خوارزمية `computeLiquidityZones` مع تكيّف `ATR(14)` وتفكيك حجم التداول الداخلي للشمعة إلى `Bull %` و`Bear %` و`Delta:`، مع منع الارتكازات الوهمية للشموع المسطحة (`hasDropRight` / `hasBounceRight`).
  - **إخفاء المخترق فوراً وترتيب الأحدث:** الافتراضي `mitigationMode: 'Wick'` (مع خيار `Close` و`Off`)؛ أي ارتكاز يُخترق بالذيل أو الإغلاق في أي شمعة لاحقة (`j > i`) يُستبعد فوراً ولا يظهر، وتُعرض أحدث `maxZones` مناطق فقط، مع إبطال الكاش عند تغير `last.high`/`last.low`.
  - **إعدادات متكاملة وحماية التعديلات:** إضافة شريط الشفافية (`Opacity` `10%–90%` لـ `vip_liquidity` و`vip_heat_zones` و`vip_smc`)، وترقية نافذة `#indicatorSettingsModal` بشريط تأكيد `#indSetConfirmBar` وأزرار ثابتة (`✓ تأكيد وحفظ` / `✕ إلغاء` / `↺ الافتراضي`) لمنع الإغلاق العشوائي قبل الحفظ.
- **شموع المزاد والذيول اللحظية (`server.js` و `public/chart-engine.js`):**
  - حقن صفقات مزاد الافتتاح (`09:59:50–10:00:15`) ومزاد الإغلاق (`14:15:00–14:32:00`) في فريمات `1د`/`5د`/`15د`/`SESSION` بعلامة `isAuction: true`.
  - إصلاح استخراج `fetchedTrades.trades` في `enrichCandlesWithHalanRealtime` وتوسيع نافذة الدمج (`tSec >= baseLastTime - stepSec`)، وإضافة `syncIntradayWicksFromTrades` في `public/chart-engine.js` و`_pushCandleToSeries` (لدعم هيكن آشي) لظهور الذيول العلوية والسفلية لحظياً على الفريمات القصيرة.
- **تبسيط عمق السوق والصفقات وتنبيه الموبايل وخط السعر الحالي (`835d189`):**
  - إلغاء أزرار `(5-10-الكل)` و`(50-100-الكل)` وعرض **الكل** افتراضياً مع شارة `#depthLevelsBadge` في عمق السوق، والسحب التراكمي في `refreshTradesTape()` (`6000` أول مرة ثم `150` صفقة كل `4s` بحجم `~1.1 KB` gzipped) مع `Lazy Scroll` (`150` صفاً مبدئياً في الـ DOM).
  - إصلاح خروج فقاعتي تنبيه السعر (`#tvAlertQuickBubble`, `#tvAlertDeleteBubble`) في الموبايل بنقلها لـ `document.body` بفئة `is-mobile-sheet` وإضافة زر `إلغاء`، وتخفيف خط السعر الحالي `drawDistinctCurrentPriceLine` إلى خط شعري شفاف (`0.75px` / `0.85px`) لا يحجب الشموع.

---

## 3. لماذا كُتب الكود بالشكل الحالي؟ (أخطاء تلافيناها يُمنع كسرها — Anti-Regression Rules)

هذا القسم هو الأهم لأي تعديل قادم؛ كل نقطة هنا وُضعت بعد تجربة حقيقية وفحص دقيق:

1. **ممنوع تعديل منطق `execTime` أو `timeStr` داخل `HalanBrokerage.getTrades` (`server.js:1385-2300`):**
   - **السبب:** خادم حالا يرسل طابع `execTime` كساعة القاهرة محمولة داخل نص `ISO UTC` (مثلاً `10:15:00.000Z` تعني `10:15:00` صباحاً بتوقيت القاهرة)، واختبار `tests/trades_matching_test.js` يستخرج جسم الدالة `getTrades` نصياً بـ `Regex` ويتحقق من فلتر `timeStr < "10:00:00"` ومطابقة الـ `10` تذاكر بحجم `32,000` سهم.
   - **كيف عالجنا فرق التوقيت بأمان؟** تركنا `HalanBrokerage.getTrades` كما هي تماماً، وقمنا بتطبيع طابع وقت صفقات حالا (`normTime -= getCairoOffsetSec(normTime) * 1000`) فقط عند دمجها في `YounitEngine.getTradesWithFailover` (`engine/younit.js:1108-1140`) وعند دمجها مع شموع `TradingView` في `enrichCandlesWithHalanRealtime` (`server.js:2740-2752`)، مع إدراج صفقات حالا بالترتيب العكسي قبل الفرز حتى لا تنعكس أولوية الأحدث قبل القطع عند `MAX_TRADES_BUFFER`.

2. **ممنوع تغيير معادلة حارس العمولة `tp1` في `engine/quant.js:736`:**
   - **السبب:** السطر `const tp1 = Math.max(rawTp1, Number((entry * (1 + (breakevenPct + 0.6) / 100)).toFixed(priceDec)));` موضوع عمداً ليضمن أن صافي الربح بعد عمولة البورصة (`0.55%`) لا يقل أبداً عن `0.4%` (`netTp1Pct >= 0.4%`)، وإلا ستُرفض الصفقة وتصبح `tradeSetup = null` وينكسر اختبار `tests/phase2_test.js`.
   - **دقة الأسعار العشرية:** نستخدم `const priceDec = curPrice < 2 ? 3 : 2;` بحيث تظل كل الأسهم التي سعرها `>= 2` جنيه بخانتين عشريتين (`.toFixed(2)`) وتستفيد أسهم القروش فقط (`< 2` جنيه) من الخانة العشرية الثالثة (`.toFixed(3)`).

3. **ممنوع استبدال `getMergedWatchlistStock(rawSym)` بـ `findStockMetaClient(rawSym) || watchlistQuotesMap.get(rawSym)` في `public/app.js`:**
   - **السبب:** بعد تحميل قاموس الـ `545` سهماً في `masterDictionaryMap`، أصبحت `findStockMetaClient(rawSym)` ترجع كائناً موجوداً دائماً (`truthy`). لو استُخدم المعامل `||`، لن يصل الكود أبداً إلى السعر الحي في `watchlistQuotesMap` عندما تتأخر `allStocks`، فتظهر المفضلة والشريط العلوي بـ `-- 0.00%`!
   - **الحل المعتمد:** استخدام `getMergedWatchlistStock(rawSym)` (`public/app.js:31-60`) التي تأخذ الاسم العربي والقطاع من القاموس ولكن تعطي الأولوية القصوى للسعر ونسبة التغير الحية من `allStocks` و`watchlistQuotesMap`.

4. **ممنوع وضع `clearTimeout(timer)` قبل `await res.text()` في `HalanBrokerage.callTool` (`server.js:1110-1163`):**
   - **السبب:** خادم حالا يستخدم `text/event-stream` (`SSE`)، فيُرجع الترويسة `HTTP 200` فوراً ثم يبث البيانات في الجسم. لو أُلغي المؤقت قبل `await res.text()` وتباطأ البث، ستتعلق الدالة إلى ما لا نهاية! يجب أن يبقى `clearTimeout(timer)` في كتلة `finally` فقط، مع الإبقاء على شرط `if (String(process.env.EGX_DRY_RUN || '') === '1') return null;` في أول الدالة لعدم تعليق الاختبارات المعزولة.

5. **ممنوع تجاهل `yIdx30` و`yIdx70` في `/api/stocks` (`server.js:3214, 3297-3306`):**
   - **السبب:** عندما يتوفر مؤشر `EGX30` و`EGX70` من بث `YounitEngine`، يصبح `needIndicesScan = false` لتوفير طلب `TradingView`. لذلك يجب دائماً قراءة `yIdx30` و`yIdx70` كبديل مباشر عند بناء كائنَي `egx30` و`egx70` في `/api/stocks`، وإلا سيظهران `0` (`-- --`) في الشريط العلوي.

6. **قواعد إدارة اشتراكات `Lightstreamer` والذاكرة (`engine/younit.js` و `server.js:5581`):**
   - قبل إعادة الاشتراك في `mkSub` أو `ixSub` أو `quoteOnlySubs` عند عودة الاتصال، يجب استدعاء `this.lsClient.unsubscribe(...)` على الكائنات القديمة لمنع تضاعف التحديثات وتسرب الذاكرة.
   - خريطة `secIdToSymbol` مفهرسة بأرقام `Number(meta.securityId)`، لذلك عند البحث فيها من اسم العنصر `sy123` يجب تحويل المفتاح إلى `Number(rawSecId)`.
   - في `ensureSubscribed`، لا يجوز طرد أقدم سهم إلا إذا كان السهم الجديد غير مشترك بالفعل (`if (!existing && this.subscriptions.size >= this.MAX_ACTIVE_SUBS)`).
   - في `memoryGuardTimer` (`server.js:5581-5605`)، لا تمسح `TV_CANDLES_CACHE` بالكامل بل احذف أقدم نصف (`LRU`)، وعند تقليص `YounitEngine.tradesBySymbol` عند سقف `25` احذف الأسهم غير المشتركة في `YounitEngine.subscriptions` أولاً حتى لا يُمسح شريط الصفقات للسهم المفتوح أمام المتداول.

7. **قواعد استدعاء `Coarena Model API` وتقييم الردود (`engine/aiAnalyst.js` و `public/app.js`):**
   - النماذج المجانية على `Coarena` هي `gpt-6-luna`, `gemini-3-8-flash`, `deepseek-v4-1-flash-1017` فقط (النماذج الأخرى مثل `gemini-4-argon` أو `gpt-6-2-astra` ترجع `HTTP 402` على الحساب المجاني).
   - يجب الإبقاء على `max_tokens: 4096` في `callCoarena` لأن نموذج `gpt-6-luna` نموذج استدلالي (`reasoning`)، وإذا خُفّض `max_tokens` إلى `1200` قد يستهلكها في التفكير ويرجع `content: null`.
   - معرّف الطلب الصالح للتقييم في `POST https://coarena.ai/api/v1/feedback` يبدأ بـ `req_` ويؤخذ من الترويسة `x-coarena-request-id` أو `x-request-id` (أو تحويل البادئة `chatcmpl-` إلى `req_`)، وقيم التقييم المعتمدة هي `"good"` و`"bad"`.
   - في `public/app.js:4300` (`rateCopilotReply`)، يجب دائماً إرسال `headers: getAuthHeaders({ 'Content-Type': 'application/json' })` لأن مسار `/api/ai/feedback` محمي بـ `requirePinAuth`.

8. **قواعد عمق السوق، الصفقات التراكمية، وفقاعات تنبيه السعر في الموبايل (`public/app.js`, `public/chart-engine.js`, `public/style.css`):**
   - تم إلغاء أزرار الفلترة `(5-10-الكل)` و`(50-100-الكل)` لصالح عرض **الكل** افتراضياً مع استبدال شريط `عمق السوق` بشارة `#depthLevelsBadge` وإبقاء `.tape-header-slim` مرناً في سطر واحد على الموبايل.
   - في `refreshTradesTape()` و`/api/realtime/stream`: تحميل ذو مرحلتين (`limit=250` في `0ms` لفتح فوري دون تجمّد، ثم استكمال `limit=6000` مؤجل بعد `320ms` في الخلفية عبر `scheduleTradesBackfillClient`) بالتكامل مع أحداث `SSE` (`trades_snapshot` / `trades_batch`) وتجميع إطار الرسم `requestAnimationFrame` (`queueStreamTradesClient`) و`Lazy Scroll` في `#tradesTableWrapper` حتى لا يتجمد DOM الموبايل أو يستهلك سيرفر `Render`.
   - في `_positionAlertBubble`: على الشاشات `<= 768px` يجب نقل `#tvAlertQuickBubble` و`#tvAlertDeleteBubble` مؤقتاً إلى `document.body` (`is-mobile-sheet`) لأن حاوية `#lwMainChart` ذات `overflow: hidden` / `backdrop-filter` تحبس `position: fixed` وتُخرج الفقاعة عن شاشة الهاتف.
9. **توحيد قراءة السلسلة النشطة (`getActiveMainSeries`) عند استخدام فريم `SESSION`:**
   - في وضع `SESSION` تكون `candleSeries` مخفية (`visible: false`) و`sessionLineSeries` ظاهرة؛ لذلك يجب أن تستخدم دوال الإحداثيات (`priceToCoordinate`/`coordinateToPrice`) ورسم المؤشرات `this.getActiveMainSeries()` وليس `this.candleSeries` مباشرةً.

10. **بقاء `hideSpoofMeterCard()` في النطاق العام وتطبيع الرمز في `selectStockForChart` (`public/app.js`):**
    - **السبب:** نقل `hideSpoofMeterCard` خطأً داخل دالة محلية يسبب `ReferenceError` يوقف تحميل بيانات أي سهم! يجب بقاؤها في النطاق العام (`top-level scope`) مع تطبيع حالة الأحرف العليا للرمز داخل `selectStockForChart`.
11. **بنية كائن `fastCairoParts()` (`engine/infra.js`):**
    - **السبب:** الدالة تُرجع خاصية الدقائق باسم `fp.mi` (وليس `fp.mm`). أي قراءة مستقبلاً لـ `fp.mm` تعيد `undefined` وتكسر حسابات نطاق الافتتاح في `engine/stockDna.js`.
12. **عزل كاش `QUANT_MEMO_CACHE` ومفتاح `dnaSig` (`engine/quant.js`):**
    - **السبب:** يجب استخدام `cloneQuantResult` عند القراءة والكتابة في الكاش لمنع تعديل الكائنات في الذاكرة بالمرجع، وربط `dnaSig` بالحقول الفعلية (`avgSessionVolume`, `morningShakeoutRatePct`, `preCloseSurgeRatePct`, `vwapRespectPct`, `lastSessionDate`).
13. **سقف ذاكرة `HistoricalStore` (`LRU <= 25`) لحماية `Render 512MB RAM`:**
    - **السبب:** يُحظر تحميل كامل ملفات `data/historical/*.json` (`~40 MB` خام و`349,205+` شمعة) في الذاكرة دفعة واحدة؛ يجب الإبقاء على `MAX_CACHE_ENTRIES = 25` ودمج الأرشيف بالحي (`mergeWithLiveCandles`) قبل `enrichCandlesWithHalanRealtime`.
14. **هرمية `z-index` للشريط المثبت العلوي (`.global-pinned-top-bar` في `public/style.css`):**
    - **السبب:** اختبار `E2E` (`tests/e2e/tier3_combinations.test.js`) يتحقق من احتواء `.global-pinned-top-bar` على `z-index: 10000`، لذلك يجب الإبقاء عليه عند `10000` وإبقاء ملء الشاشة (`15000`) والنوافذ (`20000`/`20050`) وفقاعات التنبيه (`20100`) وشاشة القفل (`999999`) أعلاه هرمياً.
15. **معاملة طابع `m_LastUpdated` القادم من `Younit Lightstreamer` كـ `UTC` دون إضافة `+86400s` لصفقات الصباح (`engine/younit.js`):**
    - **السبب:** بث `PROXY_MarketBeat` يرسل `m_LastUpdated` (بصيغة `HHMMSS` أو `HH:MM:SS`) بتوقيت **`UTC`** (مثلاً `122958` يعني `12:29:58 UTC` = `14:29:58` بتوقيت القاهرة شتاءً). إضافة `+86400000` (يوم إضافي) مساءً تجعل صفقات الصباح تقفز ليوم الغد فوق صفقات الإغلاق وتخرّب الترتيب! يجب الاعتماد على يوم القاهرة المرجعي في `parseYounitTradeTimestampMs()` وطرح يوم فقط إذا تجاوز الزمن المستقبلي (`> nowMs + 5m`)، مع استخدام `compareTradesDesc` (الزمن أولاً ثم رقم التذكرة `orderNumber` رقمياً) وانتظار `onEndOfSnapshot`.
16. **عدم لمس الخوارزميات الثلاث المحمية حرفياً داخل `HalanBrokerage` (`server.js:1736-2848`):**
    - **السبب:** دوال `calculateIEP` و`aggregateOrders` و`getTrades` محمية حرفياً في الاختبارات؛ أي تطوير أو مطابقة لقمة الدفتر مع `Younit BBO` أو قناة البث اللحظي `/api/realtime/stream` يتم عبر دوال مستقلة خارج الكتلة المحمية (`reconcileDepthPayload` و`fetchAndBuildAccurateDepth` و`RealtimeSymbolHub`).
17. **منع التجمّد في الأسهم عالية السيولة وحماية خادم `Render` (`engine/younit.js`, `server.js`, `public/app.js`, `engine/quant.js`):**
    - **السبب:** يُمنع إطلاق `tradeListeners`/`SSE` لكل صفقة أثناء `update.isSnapshot()` أو اشتراك `ts{secId}` الكامل في `WatchlistAutoTracker` و`/api/halan/watchlist-quotes` (استخدم `subscribeMarketQuotes` فقط)، كما يُمنع تشغيل `orderFlowOnly` متزامناً مع أول تحميل للشارت والعمق (مؤجل `2500ms` بأحادية التزامن) أو تمرير `rawBids/rawAsks` لدالة `calculateIEP` بدلاً من `aggBids/aggAsks`؛ مع وجوب بقاء `buf.trades.length <= 6000` صارماً في كل خطوة زمنية (حتى أثناء اللقطة الأولية عبر `_snapPending`).

---

## 4. حزم الاختبار والتحقق الإلزامية قبل أي رفع (Verification Suite)

قبل اعتبار أي تعديل ناجحاً، يجب تشغيل الأوامر التالية معزولةً (`EGX_DRY_RUN=1` و`EGX_DATA_DIR` مؤقت) من المسار `C:\Users\cavo center\Desktop\REA` والتأكد من نجاحها بنسبة `100%`:

1. **الاختبار الديناميكي الشامل القابل لإعادة الاستخدام (`9/9`):**
   - `node tests/dynamic_audit_regression_test.js`
2. **فحص الصياغة وترقيات الشارت والموبايل والسيولة (`6/6`):**
   - `node -c server.js && node -c public/app.js && node -c public/chart-engine.js`
   - `node tests/pro_chart_upgrades_test.js`
   - `node tests/mobile_ohlc_touch_test.js`
   - `node tests/render_stability_and_high_volume_test.js`
2. **الحزم الأساسية الست وبصمة السهم:**
   - `node tests/phase1_test.js` .. `node tests/phase4_test.js`
   - `node tests/trades_matching_test.js`
   - `node tests/younit_hybrid_test.js`
   - `node tests/stock_dna_upgrades_test.js`
3. **فحص الإرجونوميا المادي للواجهة (`9/9`) والشامل (`275/275`):**
   - `node tests/ui_ergonomics_audit.js`
   - `node tests/e2e/runner.js`
4. **الفحص البصري التفاعلي الحي في المتصفح (`Honor Magic 8 Pro` بمقاس `427×933` و`Desktop` بمقاس `1440×900`):**
   - التأكد من خلو الكونسول من أخطاء JS وفحص اللقطات فعلياً قبل الرفع.


---

## 5. محطة المراجعة الشاملة وتحسينات المنطقة الآمنة (4-Agent Swarm Audit — 2026-12-06)

تم تنفيذ مراجعة شاملة متوازية عبر 4 وكلاء متخصصين (المعمارية وجودة الكود، الأمن السيبراني، تجربة المستخدم والموبايل، التحليل الكمي والمالي) مع تطبيق حزمة إصلاحات المنطقة الآمنة (`Safe Zone`) والتحقق من كامل الاختبارات والمعاينة البصرية على `Desktop 1440×900` و`Honor Magic 8 Pro 427×933`:

- **الأداء والذاكرة (`server.js`, `engine/younit.js`, `public/app.js`, `public/chart-engine.js`, `public/quant-worker.js`):**
  - إضافة `.unref()` لمؤقتات جلب المؤشرات والسيولة في الخلفية، وحارس منع تداخل الاستطلاع (`_isPollingIndices`).
  - تفعيل كاش JSON في الذاكرة لمسار `/api/watchlist` مرتبط بمسار الملف الفعلي (يُحدّث تلقائياً عند `POST` أو المزامنة من GitHub).
  - تشديد تنظيف `global._aiSummaryCache` (مهلة `3` دقائق وسقف `40` عنصراً) وتنظيف `YounitEngine.summaryBySymbol` للعناصر الأقدم من `24` ساعة.
  - إيقاف مؤقتات الواجهة (`updateMarketStatusDisplay`, `younitRetryTimer`) أثناء إخفاء التبويب (`document.hidden`)، وإزالة إعادة التدفق القسري (`offsetWidth`) لصالح `requestAnimationFrame`.
  - منع استجابات `quant-worker` القديمة من الكتابة فوق السهم النشط عبر تتبع معرّف الطلب (`_workerVipReqId`, `_workerVpReqId`)، وتخفيف تعثر جلب بصمة السهم بكاش سلبي مؤقت (`60` ثانية بدلاً من التثبيت الدائم).
- **الأمان ومعالجة الطلبات (`server.js`, `public/app.js`, `public/chart-engine.js`):**
  - استخدام مقارنة ثابتة الزمن `crypto.timingSafeEqual` (`safeSecretEqual`) للرقم السري والتوكن وسر الأتمتة (`CRON_SECRET`).
  - تحسين `readJsonBody` لحساب الحجم بالبايت بطريقة `O(n)` وإغلاق الاتصال فوراً عند تجاوز الحد الأقصى (`req.destroy()`).
  - إضافة ترويسة `Permissions-Policy: camera=(), microphone=(), geolocation=()`، وحماية تحليل عناوين `URL` وفك الترميز `decodeURIComponent` ضد الطلبات المشوهة، ومنع البايتات الصفرية والمسارات المخفية (dotfiles) في خدمة الملفات الثابتة، وتنظيف اسم ملف `CSV` في `Content-Disposition`.
  - تمرير أسماء الأسهم ورسائل الأخطاء عبر `escapeHtml` وتحسين `escapeJsAttr` لتشمل فواصل الأسطر (`\r`, `\n`, `\u2028`, `\u2029`).
- **الكمي والمالي (`engine/quant.js`, `engine/gate1.js`, `engine/stockDna.js`, `public/chart-engine.js`, `public/quant-worker.js`):**
  - إصلاح قسمة الصفر في `calcRSI` (عند `avgLoss === 0`: إرجاع `50` في الثبات أو `100` في الصعود الصافي).
  - ربط `drawVolumeProfile` بالسلسلة النشطة `getActiveMainSeries()` لدعم وضع `SESSION` بالكامل.
  - احترام إعدادات المستخدم المخصصة للمؤشرات في `updateIndicatorsForLiveTick` وفي `getIndicatorValue('supertrend')`، وتحسين `TTM Squeeze` إلى `O(N)` بمتوسط Wilder الصحيح.
  - تحصين `VWAP/MVWAP` ضد القيم غير المنتهية، وضبط اشتقاق `dayOpenPrice` لأحدث جلسة بتوقيت القاهرة، وتعديل تسمية قناص النفضة لتتبع نوع التسوية الفعلي للورقة، وإصلاح تراكم حجم الشمعة الأخيرة عندما تبدأ من الصفر في `server.js`.
  - تحصين `calculatePositionSize` ضد نسب المخاطرة/المركز الصفرية أو متوسط ربح `<= 0`، وتراكم `moveSum` الدقيق في `stockDna.js`.
- **تجربة المستخدم وتنظيف الأكواد الميتة (`public/index.html`, `public/style.css`, `public/chart-engine.js`):**
  - إضافة `dir="ltr"` / `unicode-bidi: isolate` لعناصر الأسعار والنسب السالبة، واستبدال `100vw` بـ `100%`، وإظهار شارة `(متأخر)` بوضوح عند تأخر البيانات على شاشات اللمس (`[data-stale="1"]::after`)، وحصر القائمة السياقية `#tvCtxMoreMenu` داخل حدود الشاشة حتى عند حافة الهاتف اليمنى.
  - حذف السكربتات المتتبعة المهجورة ذات المراجع الصفرية (`deploy.js`, `deploy_to_github.bat`, `fetch_younit_sectors.js`) وتنظيف قواعد CSS وبعض المتغيرات الميتة دون المساس بأي ميزات قيد العمل أو الاختبار.


---

## 6. إصلاح سيولة السوق في الشريط المثبت العلوي على Render (2026-12-06)

- **السبب الجذري:** عنوان IP السحابي لخادم `Render` محظور من طلبات HTTP إلى `scanner.tradingview.com`، ومع توقف بث `Lightstreamer mk1` لـ `Younit` سقطت السيولة إلى `0` أو إلى مجموع `8` أسهم فقط من المفضلة (`530.5 مليون`) بدلاً من السيولة الكلية للسوق (`~9.0 مليار ج.م`).
- **الحل المنفذ في `server.js` و`public/app.js`:**
  - إضافة مسح احتياطي مجمع عبر `WebSocket` (`getKnownEgxTvTickers()` + `fetchEgxMarketSnapshotViaWs()` على `wss://data.tradingview.com/socket.io/websocket`) الذي يعمل على `Render` ويسحب لحظياً أسعار وأحجام وسيولة (`lp * volume`) كامل السوق في ~`2` ثانية مع توحيد الطلبات المتزامنة وكاش ذكي داخل كل من `MarketLiquidityTracker.pollLiquidity()` و`/api/stocks`.
  - منع المجاميع الجزئية (`activeValCount < 25`) من الكتابة فوق إجمالي سيولة السوق الكلية في `MarketLiquidityTracker`، وإضافة تصفير يومي تلقائي حسب تاريخ القاهرة (`dateStr`) في الخادم والواجهة (`stableMarketLiquidityDate`).
  - تشغيل نبضة تحديث فوري للسيولة (`MarketLiquidityTracker.pollLiquidity(true)`) بعد تحميل قاموس `YounitEngine` عند الإقلاع.


---

## 7. حزمة الترقيات المعتمدة عالية التأثير (Section 4 Security, Quant & UX Upgrades — 2026-12-06)

تم تنفيذ حزمة الترقيات الأمنية والكمية والتشغيلية بالكامل مع الحفاظ التام على استقرار كل الميزات والاختبارات:

- **الأمان والتوكن المشفر وسياسة المحتوى (`server.js`, `public/index.html`, `public/app.js`):**
  - استبدال التوكن القابل للاستنتاج بتوكن موقّع بـ `HMAC-SHA256` (`egx2.<expMs>.<nonce>.<sig>`) بصلاحية `30` يوماً مرتبطاً بالرقم السري الحالي، مع مقارنة ثابتة الزمن.
  - منع تزوير `X-Forwarded-For` عبر قراءة عنوان البروكسي الموثوق الفعلي (`cf-connecting-ip` / `true-client-ip` / أقصى يمين القائمة عند `RENDER=true`).
  - تفعيل `Fail-Closed` لمسارات الأتمتة (`pre-session-init`, `session-pulse`, `post-session-archive`) باستخدام ترويسة `x-cron-secret` حصراً في الإنتاج وإلغاء `?secret=`.
  - حماية المسارات الحساسة والثقيلة (`/api/export-candles`, `/api/ai/token-health`, `/api/ai/quant-analysis`, `/api/ai/alpha-scanner`) بمعدل طلبات محدود ومصادقة التوكن (مع إرسال `Authorization` وتنزيل CSV عبر `Blob` في الواجهة).
  - تفعيل ترويسة `Content-Security-Policy (CSP)` وبصمة التحقق `SRI (SHA-384)` لمكتبة `lightweight-charts@4.1.3`.
- **الدقة الكمية والمالية (`server.js`, `engine/quant.js`, `engine/gate1.js`, `engine/stockDna.js`, `public/chart-engine.js`, `public/quant-worker.js`):**
  - فض تعادل حتمي في `calculateIEP` وتحصينه ضد دفاتر الأوامر غير المرتبة.
  - إزاحة سحابة `Ichimoku` (`Span A / Span B`) بمقدار `+26` شمعة للأمام وفق القاعدة القياسية.
  - ترقية `VIP RVOL` إلى متوسط متحرك لآخر `20` شمعة ومعايرة `VIP RS vs EGX30` زمنياً على يوم الجلسة النشط.
  - معايرة حارس القرب من الحد الأعلى `nearLimitUp` لأسهم سقف `20%` وسقف `10%`.
  - إضافة حسابات صافي المخاطرة والأسهم بعد العمولة (`0.55%`) في `calculatePositionSize` دون كسر التوافق العكسي، وتوحيد احتساب الصفقات المغلقة فقط (`TP2/SL/CLOSED`) في `StockDnaStore.updateAiScoreStats`.
- **الأداء وتجربة الموبايل وتفعيل رادار التلاعب (`public/app.js`, `public/index.html`, `public/style.css`, `server.js`):**
  - التحديث الموضعي لصفوف قائمة المفضلة الجانبية (`in-place`) دون إعادة بناء DOM بالكامل عند ثبات الرموز.
  - استخدام `IntersectionObserver` لشريط السعر العائم بالموبايل `#mobileStickyTicker` وتمكين التكبير اليدوي (`pinch-zoom`).
  - تقليص طلبات `TradingView Scanner` عندما تكون مؤشرات `TVLiveStream` طازجة عبر WebSocket، وإيقاف نبضة `/api/health` عند خفاء التبويب خارج أوقات الجلسة.
  - تفعيل بطاقة رادار التلاعب وسحب الأوامر `#spoofMeterCard` تلقائياً عند توفر بيانات تدفق حية وإخفائها بذكاء عند غيابها (`.spoof-meter-card.hidden`).

---

## 8. محطة المراجعة الشاملة والإصلاحات الجراحية على 4 دفعات (`02ca82f`, `689546f`, `59e3ed6`, `209edf4` — 2026-12-06)

تم تنفيذ مراجعة شاملة كاملة لأكواد المنصة عبر سرب متخصص من 5 وكلاء، تلاها إصلاح جراحي متدرج على 4 دفعات محفوظة في `AUDIT_FIX_CHECKLIST.md` مع اختبارات ديناميكية قابلة لإعادة الاستخدام (`tests/dynamic_audit_regression_test.js`):

- **الدفعة 1 — الأخطاء الحرجة السبعة (`02ca82f`):**
  - استيراد `getCairoOffsetSec` في `server.js`، وتطبيع طوابع صفقات حالا لمرة واحدة بوسم `_timeNormalized` لمنع الطرح المزدوج (`engine/younit.js`, `server.js`, `public/chart-engine.js`) دون المساس بـ `HalanBrokerage.getTrades`.
  - إضافة `frame-src 'self' https://s.tradingview.com https://*.tradingview.com;` لـ `CSP`، وترقية `NODE_VERSION: 22.14.0` في `render.yaml` و`engines.node >= 22.0.0` في `package.json` لتوافر `WebSocket` عالمياً.
  - عزل كاش `QUANT_MEMO_CACHE` بنسخ عميق (`cloneQuantResult`)، وإصلاح انهيار `syncIntradayWicksFromTrades` عند تعديل الشمعة `n-2`، وتوحيد استدعاء `getActiveMainSeries()` و`_removePriceLineSafe` في فريم `SESSION`.
- **الدفعة 2 — الأمان والمحركات (`689546f`):**
  - إزالة الثقة بترويسة `Render-Proxy-TTL` المزوَّرة، ومزامنة `process.env.APP_PIN` + `Render` عند `/api/change-pin`، وإضافة بديل `fetchEgxMarketSnapshotViaWs` لنبضة `session-pulse`.
  - فصل مستمع `LightstreamerClient` القديم، وحارس `this.lsClient !== client`، وقفل `_pendingSubPromises` في `engine/younit.js`؛ وتهدئة `Auto-Rollback` في `LearnerStore`؛ وترتيب رتب الإغلاق في `TrackRecordStore.importAll`؛ وحارس `Half-Kelly <= 0 -> 0` و`NaN` في `engine/gate1.js`؛ وتسريع فشل `401/402` و`Gemini 2.5` في `engine/aiAnalyst.js`؛ وتحديث كاش التوقيت الصيفي إلى الساعة في `engine/infra.js`.
- **الدفعة 3 + الإصلاح الفوري (`59e3ed6`, `209edf4`):**
  - دمج `refreshTradesTape()` بتعدد المفاتيح مع جلب الفجوات (`limit=6000`)، ورفع `hideSpoofMeterCard()` للنطاق العام وتطبيع حالة الأحرف في `selectStockForChart`، وتعبئة `#spoofTrapAlert`، ومعالجة `401/429` وإيقاف المؤقتات عند القفل.
  - ضبط `z-index` الهرمي في `public/style.css` مع الحفاظ على `.global-pinned-top-bar { z-index: 10000 }` ومتطلبات `E2E`.
  - تحصين `quant-worker.js` ضد استجابات السهم السابق (`clearForLoading` / إصابة الكاش) واستبعاد الشمعة الحالية من `VIP RVOL` واعتماد إغلاق الجلسة السابقة في `VIP RS`، وضبط تأطير `Ichimoku +26` على الموبايل وتحديث `OHLC` والنبضات، وتفعيل مقابض `box`/`circle`/`channel` وتصحيح `ray` ومفاتيح الإخفاء `_normVisKey`.
- **الدفعة 4 — الدقة والاستقرار النهائي:**
  - تمرير `halanFallbackFn` في `enrichCandlesWithHalanRealtime` وإضافة `dateStr` للشموع المُثراة وحماية `count` و`SESSION` في التصدير، وبديل `Younit` في `/api/halan/depth`، وتصحيح `outsideEgx100Stats`، وحارس `TVLiveStream` و`post-session-archive` و`null` ISIN، وإضافة `[skip render]` في `session-auditor.yml`.
  - إرجاع `50` في `calcRSIValue` عند الثبات، ودعم `t.side` في `TWAP`/`Sweeps`، ودقة `3` خانات لأسهم القروش `< 2 ج.م` في `TrackRecordStore`، ودقة وسم `HALAN_V39`، وتقييد `SelfPingManager` ببيئة `Render`، وإصلاح سباق `openYounitModal` وكاش `vip_liquidity` و`Volume Profile` و`#tvCtxMoreMenu` و`URL.revokeObjectURL`، مع اجتياز `dynamic_audit_regression_test.js` (`5/5`) و`ui_ergonomics_audit.js` (`9/9`) و`tests/e2e/runner.js` (`275/275`) و`sloplint` (`0 FAIL`).
- **محطة التغذية التاريخية وبصمة السهم متعددة الفريمات (`D + 15m + 5m`) حتى جلسة `2026-12-03`:**
  - **تشخيص الحالة السابقة:** كانت `data/stock_dna.json` مقتصرة على `24` سهماً فقط بتواريخ متوقفة عند `2026-11-19` وبقيم صفرية فارغة لعدم بناء بصمات السيولة والوقت، وكانت ملفات `data/historical/*.json` (`307` سهماً) متوقفة عند `2026-11-12`/`11-11` وغير مقروءة برمجياً في `server.js` أو `engine/`.
  - **مخزن البيانات التاريخية المؤقت (`engine/historicalStore.js`):** وحدة جديدة بذاكرة محدودة (`LRU <= 25` ملفاً لحماية `Render 512MB RAM`) تقوم بالدمج اللحظي (`mergeWithLiveCandles`) والتحديث التراكمي (`upsertDailyCandles`)، وتم ربطها مباشرة بـ `/api/candles` و`evaluateStockUnified` و`/api/ai/stock-dna` و`/api/ai/post-session-archive`.
  - **بصمة السهم متعددة الفريمات (`engine/stockDna.js`):** ترقية `buildFromCandles` لاستخلاص مقاييس `D` + `15m` + `5m` في ملف `data/stock_dna.json` المضغوط (`470.8 KB` فقط) شاملة: `lastSessionDate`، `dataTimeframes`، `avgSessionVolume`، `avgDailyValueEgp`، `dailyAtrPct`، `vwapRespectPct`، `avg5mRangePct`، `opening15mBreakoutWinPct`، `bestScalp5mWindows`، و`volumeCurveByHour` (لـ `309` أسهماً: `242` سهماً نشطاً بكامل الفريمات `D+15m+5m` و`222` سهماً محدّثة حتى `2026-12-03`، مع `totalWithAvgVol = 304` و`totalWithVwapRespect = 227`).
  - **الاستهلاك الفعلي الكامل في المحركات والرادار:** إصلاح بصمة التخزين المؤقت `dnaSig`، ومعايرة `RVOL` زمنياً عبر `volumeCurveByHour`، وإضافة عوامل `vwapRespectPct` ونوافذ الاندفاع `15m/5m` واندفاع الإغلاق في `engine/quant.js` مع إخراج `dnaSignals`، ودعم رادار الفرص `/api/ai/alpha-scanner` بأعلى الأسهم سيولةً (`getTopLiquidSymbols`) مع `dnaSummary`، وتحديث `engine/aiAnalyst.js` ونافذة البصمة في `public/app.js`، وإضافة السكربت التدريجي القابل للاستكمال `scripts/sync_historical_and_dna.js`.
  - **التحقق الشامل والالتزامات والنسخة الاحتياطية (`a6645a1`, `9dab44c` — 2026-12-06):** اجتياز `dynamic_audit_regression_test.js` (`6/6` عقود ديناميكية)، و`ui_ergonomics_audit.js` (`9/9`)، و`tests/e2e/runner.js` (`275/275`)، وفحص `Hallmark sloplint` (`0 FAIL, 0 REFLEX, 0 WARN`)، مع أخذ نسخة احتياطية يدوية كاملة ومعتمدة في `C:\Users\cavo center\Desktop\REA_Backups`.
- **محطة إصلاح سجل التنفيذات و`Alpha Scanner` وتلميح القطاعات وأعطال الموبايل (2026-12-06):**
  - **إصلاح تأخر توقيت صفقات البث الحي (`Younit Live`) بساعتين (`engine/younit.js`, `session_auditor.js`):** إضافة وتصدير `parseYounitTradeTimestampMs` لقراءة حقل `m_LastUpdated` بصفته `UTC` عبر صيغ `HHMMSS` و`HH:MM:SS` و`ISO` (مع عبور منتصف الليل والتوقيت الصيفي) دون طرح إزاحة القاهرة مرتين، مع إضافة `cairoTimeStr` في سجل التدقيق وتضمين `source` الصريح في دمج `HALAN_V39`.
  - **إصلاح وتسريع ماسح الفرص الحية `/api/ai/alpha-scanner` (`server.js`, `public/app.js`, `public/index.html`, `public/style.css`):** تفعيل القراءة اليومية السريعة `preferLocalDaily` من `HistoricalStore` (`0ms`) مع التحديث اللحظي، وتقليص انتظار فريم `15m` بمهلة `intradayTimeoutMs: 4200`، وإضافة كاش `Single-Flight` (`_alphaScannerCache`) مع دعم `?force=1` وتصحيح تفكيك `dna: evalDna` لتعبئة `dnaSummary` وإضافة `nameAr`، إلى جانب حارس منع التكرار `_isRefreshingAlphaScanner` ومهلة `22000ms` وعزل `dir="ltr"` للأقواس وتنسيق نافذة الماسح على الموبايل وفق معايير `Hallmark`.
  - **إصلاح مربع بيانات القطاع `#sectorHeatmapTooltip` واتجاه النصوص (`public/app.js`):** منع ظهور التلميح العائم على شاشات/أحداث اللمس (`isTouchHeatmapInteraction`) وإخفاؤه تلقائياً عند التمرير (`scroll`) أو اللمس (`touchstart`) أو `Escape` أو `selectSector` أو `selectStockForChart` أو `scrollToMobileSection`، وعزل الأرقام والنسب عن `ج.م` بـ `<span dir="ltr">` لمنع انقلاب الأقواس.
  - **إصلاحات الفحص الاستباقي للموبايل والواجهة (`public/app.js`, `public/index.html`):** مزامنة تبويب شريط الموبايل السفلي مع `selectStockForChart` والتمرير اليدوي، وصياغة مختصرة غير مبتورة لحالة السوق على شاشة الموبايل (`Honor Magic 8 Pro 427×933`)، ورفع مهلات ومصادقة `refreshQuantAnalysis` (`14000ms`) و`openStockDnaModal` (`15000ms`) و`sendCopilotMessage` (`25000ms` + فحص `401/429`)، وتحديث كسر الكاش إلى `?v=26.1`.
  - **التحقق الشامل:** إضافة `Group [7]` في `tests/dynamic_audit_regression_test.js` واجتياز `7/7` ديناميكياً، و`trades_matching_test.js`، و`younit_hybrid_test.js`، و`stream_resilience_sim_test.js`، و`ui_ergonomics_audit.js` (`9/9`)، و`tests/e2e/runner.js` (`275/275`)، وفحص `Hallmark sloplint` (`0 FAIL, 0 REFLEX, 0 WARN`) (الالتزام `6cf3a5d`).
- **محطة البث اللحظي الفوري (`0ms SSE`)، الترتيب الحتمي للتنفيذات، وأقصى سرعة ودقة لعمق السوق (2026-12-06):**
  - **كشف الأسباب الجذرية لخلل الترتيب والبطء:**
    1) كانت `parseYounitTradeTimestampMs` تضيف `+86400000` (غداً) للصفقات الصباحية عند تشغيلها مساءً (`> 12h`), مما يقفز بصفقات `10:26–10:39` صباحاً أعلى من `14:09` ظهراً!
    2) كانت `getTradesWithFailover` تعيد أول `25` تذكرة مبعثرة قبل انتهاء `onEndOfSnapshot` لـ `Lightstreamer COMMAND`.
    3) كانت الواجهة تعتمد استطلاعاً متأخراً (`4s` للصفقات و`2.5s` للدفتر مع تأخير `120ms` عند تبديل السهم، و`.toFixed(2)` لأسهم القروش).
  - **الإصلاحات المنفذة (`engine/younit.js`, `server.js`, `public/app.js`, `public/style.css`, `public/index.html`):**
    - اعتماد يوم القاهرة المرجعي وإلغاء قفزة `+86400s` في `parseYounitTradeTimestampMs`، وإضافة `compareTradesDesc` (الزمن ثم رقم التذكرة رقمياً) ومتابعة `onEndOfSnapshot` مع كاش `_mutationSeq` ومعايرة إشارة `tick` زمنياً في `_getSortedTrades`.
    - إضافة قناة البث الفوري [`/api/realtime/stream`](server.js) (`SSE` + `YounitEngine.onTrade/onSummary` + `RealtimeSymbolHub` + مُدفّئ عمق السوق التلقائي `1.2s`)، ومحرك مطابقة قمة الدفتر `reconcileDepthPayload` مع `Younit BBO` ودقة `3` خانات لأسهم `< 2 ج.م` دون لمس حرف واحد من الدوال الثلاث المحمية (`calculateIEP`, `aggregateOrders`, `getTrades`).
    - ربط الواجهة بـ `EventSource` لحظي (`0ms`)، ودالة `mergeAndSortTradesClient`، والتحميل ذي المرحلتين (`250` ثم `6000` بالخلفية) وإلغاء تأخير `120ms` وعرض عدد الأوامر `(count)` في الدفتر وكسر الكاش `?v=26.2`.
  - **التحقق الشامل:** إضافة `Group [8]` واجتياز `dynamic_audit_regression_test.js` (`8/8`)، و`trades_matching_test.js`، و`younit_hybrid_test.js`، و`stream_resilience_sim_test.js`، و`ui_ergonomics_audit.js` (`9/9`)، و`tests/e2e/runner.js` (`275/275`)، وتطابق الدوال الثلاث المحمية حرفاً بحرف (`calculateIEP`/`aggregateOrders`/`getTrades`)، وفحص `Hallmark sloplint` (`0 FAIL, 0 REFLEX, 0 WARN`) (الالتزام `51ebfcd`).
- **محطة منع التجمّد في الأسهم عالية السيولة وتخفيف الحمل عن خادم Render المجاني (2026-12-07):**
  - **كشف الأسباب الجذرية للتجمّد (بالتحقق على حالة `MPCO` ذات `116.1M` سهم وتوقف العرض عند `46` صفقة):**
    1) **عاصفة اللقطة الأولية (`Snapshot SSE Storm O(N² log N)`):** كانت `handleTradeUpdate` في `engine/younit.js` تطلق `tradeListeners` (`RealtimeSymbolHub`) مع **كل صفقة** من لقطة `Lightstreamer COMMAND` (`6,000–12,000` مرة متتالية)، وكانت الواجهة تعيد فرز الـ `6,000` صفقة مرتين في كل حدث وبث Regex لكل تذكرة، مما يجمّد خيط المتصفح والسيرفر، بينما كان `getTradesWithFailover` يخرج مبكراً عند `46` صفقة قبل انتهاء اللقطة.
    2) **استنزاف خادم `Render` (`0.1 vCPU / 512MB RAM`):** استدعاء `ensureSubscribed` (اشتراك `ts` كامل بالصفقات) من `/api/halan/watchlist-quotes` و`WatchlistAutoTracker` بدلاً من `subscribeMarketQuotes` الخفيف أدى إلى طرد الاشتراكات وإعادة سحب اللقطات الضخمة؛ كما أطلق `/api/halan/trades` طلباً ثقيلاً فورياً (`orderFlowOnly` بحجم `15–25MB`) زاحم الشارت والعمق، واستغرق `calculateIEP` وقتاً إضافياً على الأوامر المفردة `rawBids/rawAsks` بدلاً من المجمعة `aggBids/aggAsks`، بينما سحب `/api/candles` و`/api/ai/quant-analysis` بيانات يومية كاملة متجاوزين الأرشيف المحلي، وانفتحت `6` طلبات متزامنة عند تبديل السهم تشبّع بها مجمع اتصالات `HTTP/1.1`.
  - **الحلول الاحترافية المنفذة (`engine/younit.js`, `engine/quant.js`, `server.js`, `public/app.js`, `public/index.html`):**
    - **تجميع اللقطة الأولية بدون عاصفة (`engine/younit.js`):** تمييز `update.isSnapshot()` لتجميع الصفقات في `O(1)` بدون إطلاق `tradeListeners` مع الحفاظ الصارم على `buf.trades.length <= 6000` عبر الفرز المجمع وعند `onEndOfSnapshot` عبر `_finalizeSnapshot` وإطلاق حدث `onSnapshot` مرة واحدة؛ وتثبيت `O(1)` عبر `.unshift()` + `.pop()` للتيار اللحظي، ومكاشفة يوم القاهرة في `getCairoYmdCached`، واستبدال Regex التذكرة بدالة `extractTicketNum` الرقمية السريعة، وتنظيف `tradesBySymbol` عند الإخراج، مع انتظار محكوم `<= 950ms` لانتهاء اللقطة في `getTradesWithFailover`.
    - **تسريع المحرك الكمي و`Render` (`engine/quant.js`, `server.js`):** تحليل شريط الصفقات في `analyzeTapeMicrostructure` بدون استنساخ المصفوفات أو إنشاء `12,000` `Set`، وتحويل قوائم المراقبة إلى `subscribeMarketQuotes` الخفيف، وتجميع رشقات التداولات السريعة في `RealtimeSymbolHub` عبر `trades_batch` (`40ms` بعد `0ms` أول صفقة)، ودفع `quote` و`trades_snapshot` (`250` صفقة) مع ترحيل `orderFlowOnly` بعد `2500ms` بأحادية التزامن وبث تحديثه عبر `SSE`، وحساب `IEP` من `aggBids/aggAsks`، وقراءة `HistoricalStore` أولاً في `/api/candles` مع مهلة `900ms` للتحديث بالخلفية وتفعيل `preferLocalDaily` في `/api/ai/quant-analysis` (دون أي مساس بالدوال الثلاث المحمية في `HalanBrokerage`).
    - **سلاسة `60fps` في الواجهة (`public/app.js`, `public/index.html`):** تجميع أحداث `trade` و`trades_batch` بإطار الرسم `requestAnimationFrame` (`queueStreamTradesClient`)، وإضافة مسار الدمج السريع `O(k)` ووسم `_sortedDesc` لمنع الفرز المزدوج، واستخدام منسقات `Intl.NumberFormat` المخبأة وتنسيق `extractTicketNumClient` بدون Regex، وتفادي اختناق الـ `6` اتصالات في `selectStockForChart` (`4` طلبات فورية + تأجيل `140ms` للتحليل الكمي و`320ms` لاستكمال الـ `6000` صفقة)، وتحديث كسر الكاش إلى `?v=26.3`.
  - **قاعدة منع التراجع `#17` (High-Liquidity Anti-Freeze & Render Shield):** يُمنع إطلاق `tradeListeners`/`SSE` لكل صفقة أثناء `update.isSnapshot()` أو سحب `ts{secId}` للـ Watchlist أو تشغيل `orderFlowOnly` متزامناً مع أول تحميل للشارت والعمق؛ مع وجوب إبقاء `buf.trades.length <= 6000` صارماً في كل خطوة زمنية (حتى أثناء اللقطة) لتوافقه مع عقود `younit_hybrid` و`E2E`.
  - **التحقق الشامل:** إضافة `Group [9]` (محاكاة `10,000` صفقة مفردة في اللقطة + تحليل كمي لـ `6,000` صفقة + التحقق من `calculateIEP` المجمع) واجتياز `dynamic_audit_regression_test.js` (`9/9`)، و`pro_chart_upgrades_test.js` (`6/6`)، و`trades_matching_test.js`، و`younit_hybrid_test.js`، و`ui_ergonomics_audit.js` (`9/9`)، و`tests/e2e/runner.js` (`275/275`)، ومطابقة `100%` للدوال الثلاث المحمية (`calculateIEP`/`aggregateOrders`/`getTrades`) (الالتزام `f7f6409` والنسخة الاحتياطية الكاملة `C:\Users\cavo center\Desktop\REA_Backups\REA_Backup_2026-12-07_f7f6409.zip`).
- **تحويل رسم الصفقة على الشارت إلى خطوط أفقية نظيفة غير حاجبة للشموع (2026-12-08):**
  - **السبب الجذري:** كانت `drawVipOverlays` في `public/chart-engine.js` ترسم مستطيلات مظللة للربح والخسارة (`fillRect`/`strokeRect`) وشرائط مظللة مقطعة فوق الشموع مع فقدان ضبط `ctx.textAlign = 'right'` و`ctx.direction = 'ltr'`، مما كان يغطي الشموع ويزيح النصوص عن الصناديق.
  - **الحل المنفذ (`public/chart-engine.js`, `public/index.html`, `tests/dynamic_audit_regression_test.js`):**
    - استبدال الصناديق داخل `drawVipOverlays` بخطوط أفقية رفيعة ودقيقة (`ENTRY` صلب `#38bdf8`، `TP1` متقطع `#10b981`، `TP2` `#22c55e`، `SL` `#ef4444`) تمتد من شمعة الإشارة حتى حافة محور السعر (`maxPlotX`)، مع نصوص مدمجة خالية من المربعات (`halo` رفيع بدون `fillRect`/`strokeRect`) ومحاذاة صريحة `textAlign = 'right'` وحماية من تداخل التسميات (`13px`)، مع الإبقاء التام على بطاقات المحور الأيمن عبر `setTradeSetupOverlay` وكسر الكاش `?v=26.4`.
    - إضافة فحص `spyCtx` في `Group [3]` وتثبيت ساعة الاختبار `Date.now` في `Group [8]` و`Group [9]` لضمان نجاح `dynamic_audit_regression_test.js` على مدار `24` ساعة، واجتياز جميع الاختبارات (`9/9` ديناميكي، `6/6` Pro Chart، `phase3_test.js`، `9/9` إرجونوميا، `275/275` E2E، و`Hallmark sloplint`: `0 FAIL, 0 REFLEX, 0 WARN`) (الالتزام `fc8fc7b`).
- **إخفاء شريط رادار التلاعب من بطاقة عمق السوق وتوسيع سطور دفتر الأوامر (موبايل + ديسكتوب — 2026-12-08):**
  - **الهدف الهندسي:** إزالة شريط `#spoofMeterCard` (`رادار التلاعب وسحب الأوامر`) بصرياً من بطاقة عمق السوق لتوفير مساحة رأسية لعرض `~9–10` سطور أوامر على الموبايل (`Honor Magic 8 Pro 427×933`) و`+3` سطور إضافية على الكمبيوتر مع الحفاظ على معرفات `DOM` في `public/index.html` وتوافق اختبارات `stock_dna_upgrades_test.js`.
  - **التعديلات المنفذة (`public/app.js`, `public/style.css`, `public/index.html`, `tests/dynamic_audit_regression_test.js`):**
    - إبقاء `#spoofMeterCard` مخفياً دائماً داخل `renderDepthBook` (`hidden` و`aria-hidden="true"`) حتى مع توفر بيانات `orderFlow`، مع الحفاظ على `hideSpoofMeterCard` بالنطاق العام وعلى `#tapeFlowStatus` في بطاقة الصفقات والرادار.
    - ضبط `.spoof-meter-card` و`#spoofMeterCard` بـ `display: none !important` وتوسيع `.depth-table-wrapper` على الكمبيوتر (`flex: 1 1 auto`, `max-height: none`) وعلى الموبايل (رفع `.trading-subcol.trading-depth-col` إلى `310px` و`.depth-table-wrapper` إلى `max-height: 235px`) مع كسر الكاش `?v=26.5`.
    - إضافة تحقق ديناميكي في `Group [4]` واجتياز `stock_dna_upgrades_test.js`، `dynamic_audit_regression_test.js` (`9/9`)، `pro_chart_upgrades_test.js` (`6/6`)، `ui_ergonomics_audit.js` (`9/9`)، `tests/e2e/runner.js` (`275/275`)، و`Hallmark sloplint` (`0 FAIL, 0 REFLEX, 0 WARN`) (الالتزام `a36f796`).
- **إصلاح ظهور صف واحد فقط (أفضل أمر `BBO`) في دفتر الأوامر عند فتح الأسهم الجديدة (2026-12-08):**
  - **السبب الجذري (مثبت باختبار خادم `Render` الحي على `COMI`, `MPCO`, `FWRY`, `SPIN`, `OFH`):**
    1) كانت مهلة `get_active_orders` في `fetchAndBuildAccurateDepth` قصيرة (`4500ms`) بينما استغرق خادم حالا `4675ms–4986ms` تحت الضغط مما سبب قطع الاتصال وهبوط النتيجة إلى صف واحد من `Younit BBO`، وزاد `RealtimeSymbolHub._depthWarmTimer` (`1200ms`) الضغط باستدعاءات متداخلة على أسهم قديمة غير معروضة.
    2) لم يكن بديل `Younit BBO` الأحادي يحمل وسماً يفرّقه عن دفتر الأوامر الكامل، فحفظته الواجهة في `lastDepthData` و`CLIENT_SYMBOL_CACHE` وأوقفت إعادة الطلب.
  - **الحل المنفذ (`server.js`, `public/app.js`, `public/index.html`, `tests/dynamic_audit_regression_test.js`):**
    - رفع مهلة `get_active_orders` إلى `9000ms` مع إعادة محاولة سريعة إذا فشل في `< 3000ms`، ووسم بديل أفضل سعر الأحادي بـ `isBboOnly: true` دون تخزينه في `depthCache` أو استبدال دفتر كامل به.
    - تخفيف ضغط `RealtimeSymbolHub` (`3000ms` لـ `_depthWarmTimer` و`onSummary`) وقصر التدفئة على الأسهم التي تملك عملاء `SSE` نشطين فعلاً بأولوية الأحدث، ورفع كاش `depthCache` إلى `25` ومهلة `maxSvrTtlMs` إلى `2500ms` (مع مطابقة قمة الدفتر لحظياً).
    - إضافة `isFullDepthPayloadClient` ومهلة `11000ms` وإعادة محاولة تلقائية بعد `1500ms` في `public/app.js` عندما تكون النتيجة `isBboOnly` مع إظهار `أفضل سعر (جاري تحميل العمق...)` دون حفظ الصف الواحد في كاش المتصفح، وكسر الكاش `?v=26.6`.
    - إضافة عقود تحقق في `Group [4]` واجتياز `dynamic_audit_regression_test.js` (`9/9`)، `pro_chart_upgrades_test.js` (`6/6`)، `trades_matching_test.js`، `ui_ergonomics_audit.js` (`9/9`)، و`tests/e2e/runner.js` (`275/275`)، وتطابق `100%` للدوال المحمية الثلاث في `HalanBrokerage`.
- **تطوير دفتر الأوامر الهجين الفائق (`Younit L1` لحظياً + كامل مستويات `Halan L2..Ln` بأقصى سرعة ودقة — 2026-12-08):**
  - **السبب الجذري (تم التحقق منه على خادم `Render` الحي):**
    1) كانت دورة `WatchlistAutoTracker.trackSingleSymbol` تطلق طلبات `HalanBrokerage.getTrades(..., { orderFlowOnly: true })` الضخمة (`get_order_book_history`) لـ `9` أسهم بدفعات متوازية (`BATCH_SIZE = 4`) كل `30` ثانية، مما يخنق قناة `Halan MCP` ويرفع زمن `get_active_orders` إلى `6s–12s`، بينما تقطع مهلة `9000ms` طلبات أسهم مثل `COMI/FWRY/MFPC` وتتركها على صف واحد فقط.
    2) عند فتح سهم جديد، لم يكن `/api/realtime/stream` يبث معاينة `0ms` لأفضل طلب/عرض من `Younit` أثناء تحميل `Halan` ولا يدفع تحديث `L1` اللحظي فوق دفتر `Halan` الكامل عند كل تكة، كما توقفت `refreshDepthBook` بعد محاولتين فقط.
  - **الحل الهندسي المنفذ (`server.js`, `public/app.js`, `public/index.html`, `tests/dynamic_audit_regression_test.js`):**
    - إعطاء أولوية مطلقة لدفتر الأوامر داخل `WatchlistAutoTracker` عبر تخطي `orderFlowOnly` فور وجود أي طلب في `HalanBrokerage.depthInFlight` ورفع فترته إلى `120000ms` مع `BATCH_SIZE = 1` أثناء بث `Younit` الحي.
    - تحسين `reconcileDepthPayload` بحارس حداثة (`180s`) وحارس نطاق سعري (`0.85x–1.15x`) لمنع مسح المستويات العميقة بأي قراءة شاذة، ووسم الدمج بـ `hybridSource: 'YOUNIT_L1_HALAN_L2'` لدمج أفضل طلب/عرض لحظي من `Younit` بالصف الأول فوق كامل مستويات `Halan` (`L2..Ln`).
    - إضافة `buildYounitBboDepthPreview` ودالة البث الذكي `RealtimeSymbolHub.pushDepthToClients` بحيث يرسل `/api/realtime/stream` معاينة `YOUNIT_L1_PREVIEW` في `0ms` عند غياب الدفتر ثم يدفع `fetchAndBuildAccurateDepth` كامل المستويات (`15000ms` مهلة + إعادة محاولة `12000ms` عند الإخفاق `< 4000ms`) فور وصولها، مع ترقية الصف الأول لحظياً كل `150ms` من `Younit.onSummary` فوق كامل مستويات `Halan` المحفوظة وأولوية قصوى للأسهم بدون `hasFullDepth` في `_depthWarmTimer` (`5000ms`).
    - في `public/app.js`: مهلة `16500ms` للعمق، `6` محاولات تصاعدية `[1800, 2500, 3500, 5000, 7000, 9000]` تلقائياً حتى يكتمل الدفتر، تصفير العداد فور وصول الدفتر الكامل عبر `SSE`، وإبراز `أفضل سعر (جاري تحميل باقي الأوامر...)` مع إدراج `bbo/full` في `depthSig` وكسر الكاش `?v=26.7`.
    - إضافة اختبارات `Group [4]` للدمج الهجين وحارس `<0.85x` واجتياز جميع الاختبارات مع تطابق بايت-ببايت للدوال المحمية الثلاث في `HalanBrokerage` (`calculateIEP`, `aggregateOrders`, `getTrades`) (الالتزام `9229299`).
- **تنفيذ التصميم الهجين الاحترافي للصفقة على الشارت (السُلّم المتلاشي الذكي + المدرج الرأسي بالهامش وبداية من شمعة التوصية — 2026-12-08):**
  - **التعديل الهندسي (`engine/quant.js`, `public/chart-engine.js`, `public/index.html`, `tests/dynamic_audit_regression_test.js`):**
    - ضبط توقيت انطلاق التوصية `sigIdx` في `engine/quant.js` على **الشمعة الفعلية التي صدرت عندها التوصية** (`activeCandles.length - 1`) بدلاً من الرجوع 8 شموع للخلف، مع بحث دقيق في `public/chart-engine.js` عبر كامل `candlesData` (مطابقة تاريخ القاهرة للفريم اليومي/الأسبوعي و`time <= signalTime` للفريمات اللحظية).
    - رسم منارة مثلث صاعد (`▲`) وشعاع إطلاق عمودي رفيع أسفل ذيل شمعة التوصية دون أي لمس أو تغطية للشموع، وخطوط أفقية بتدرج شفافية ذكي (`buildSmartFadeStroke`) تتلاشى إلى `24%` أثناء مرورها فوق منطقة الشموع ثم تسطع `100%` في الهامش الأيمن الفارغ يمين آخر شمعة.
    - إضافة المدرج الرأسي للعائد والمخاطرة في الهامش الأيمن فقط بخطوط نقية (`3.5px` بدون أي `fillRect`/`strokeRect`) يبرز منطقة الهدف بالأخضر ومنطقة الوقف بالأحمر (أو الذهبي `#f59e0b` مع بطاقة `BE` وشارة `SL→BE` و`TP1 ✓` عند تحقق الهدف الأول وتفعيل نقطة التعادل) مع كسر الكاش `?v=26.8`.
    - تحديث اختبارات `Group [3]` و`Group [9]` واجتياز `dynamic_audit_regression_test.js` (`9/9`)، `pro_chart_upgrades_test.js` (`6/6`)، `phase3_test.js`، `ui_ergonomics_audit.js` (`9/9`)، `tests/e2e/runner.js` (`275/275`)، وفحص `Hallmark sloplint` (`0 FAIL, 0 REFLEX, 0 WARN`).

---

## 9. محطة الترقية الاستراتيجية الكبرى إلى المنظومة `v2_ultimate` وتطوير تليجرام وتصفير المغلقة (`94a864e` — 2026-12-09 / 2026-12-10)

### أ) مرجع القياس الأعمى لمدة عام والقفزة القياسية (`2025-12-03 → 2026-12-03` | `10` أسهم | `2,440` جلسة سهم)
- **حفظ المرجع القياسي قبل الترقية:** تم حفظ نتيجة الخوارزمية القديمة (`v1_baseline`) تلقائياً في [`data/audit/blind_1y_baseline.json`](file:///C:/Users/cavo%20center/Desktop/REA/data/audit/blind_1y_baseline.json) مع أداة الاختبار الأعمى المعزولة [`tests/blind_1y_benchmark.js`](file:///C:/Users/cavo%20center/Desktop/REA/tests/blind_1y_benchmark.js) (`EGX_DRY_RUN=1`, دخول افتتاح اليوم التالي, عمولة `0.55%`, قفل تسوية `T0/T1/T2`, كسر تعادل `SL-first`) على `10` أسهم ممثلة لجميع القطاعات ومستويات السيولة والتسوية (`COMI, TMGH, FWRY, ABUK, ISPH, GBCO, ORWE, CIRA, DOMT, ELWA`).
- **مقارنة الأداء بعد الدمج الفعلي في المنصة (`v1_baseline` ⬅️ `v2_ultimate`):**
  - الصفقات المغلقة: `124` ⬅️ **`115`** | نسبة النجاح: `33.9%` ⬅️ **`60.9%`**
  - معامل الربح `PF`: `0.79` ⬅️ **`1.65`** | التوقع للصفقة: `-0.44%` ⬅️ **`+0.82%`**
  - مجموع صافي العوائد: `-55.09%` ⬅️ **`+94.52%`** | محفظة متساوية الأوزان: `-5.09%` ⬅️ **`+9.34%`**
  - حساب `100,000` ج.م (`20% Gate 1`): `88,980` ج.م (`-11.02%`) ⬅️ **`118,900` ج.م (`+18.9%`)**
  - متوسط أقصى تراجع `Avg MaxDD`: `14.14%` ⬅️ **`7.36%`** | انقلابات من ربح `>= +1.5%` إلى وقف `slG15`: `41` ⬅️ **`16`**
  - أقصى مدة احتفاظ: `37` جلسة ⬅️ **`20` جلسة** | الأسهم الرابحة: `4/10` ⬅️ **`9/10`**.

### ب) ترقيات المحرك الكمي وعمق السوق والتعلم الذاتي (`engine/quant.js`, `engine/learner.js`, `engine/gate1.js`)
- **محرك عمق السوق `L2 V2` (`analyzeOrderBookL2V2`):**
  - حساب السعر العادل الموزون لأول 3 مستويات **`Stoikov 3-Level Inverse-Weighted Microprice`** (`[1, 0.5, 0.25]`) مع اقتراح الدخول بأمر معلق ذكي `suggestedLimitEntry` يوفر `35%` من الفجوة عند اتساع `Spread >= 0.28%` وميل `< 22%` (تم التحقق من دقته على `7` جلسات حالا المؤرشفة بنسبة إصابة `66.7%` في الإشارات الصعودية القوية).
  - مؤشر تغير تدفق الأوامر عبر اللقطات المتتالية **`Multi-Level OFI`**، وكاشف أوامر الجبل الجليدي **`Bookmap Iceberg`** (`BUY_ICE +3` مع الاتجاه الصاعد، `SELL_ICE -10`)، ومؤشر سمّية التدفق الحجمي **`VisualHFT VPIN`** (`5` سلات، خصم `-8` عند `VPIN >= 0.62` بيعي).
- **إصلاح تسعير `SL / TP1 / TP2` والجدران الذكية (`Smart Mega-Walls`):**
  - استبدال أرضية `15m ATR` والـ `2.5%/3.5%` الجامدة بتسعير ديناميكي يتكيف مع `Daily ATR` وجذر أيام التسوية (`T0: 0.88x [1.45%–2.55%]`، `T1: 0.92x [2.30%–4.50%]`، `T2: 1.02x [2.30%–4.50%]`).
  - استبدال التقاط أي جدار عرض/طلب خام (الذي كان يسبب فخ القرب ويسحق `Net R:R` تحت `1.4`) بفلتر الجدران المؤسسية الذكية: طلب `>= 2.0x` متوسط الدفتر وعرض `>= 1.8x` بشرط الحفاظ على `Net R:R >= 1.42`، مع نقل وتفعيل **`Volume Profile (60D 70% VAH)`** لتسعير `TP1` أسفل المقاومات الحجمية.
- **فلاتر حماية الجودة والتفعيل الكامل:**
  - فلتر كفاءة المسار **`Kaufman ER20`** (`-8` نقاط عند `ER20 < 0.20` و`RVOL < 1.5`)، وحارس نزيف القطاع المباشر `sectorChangePct <= -0.90%` (`-7` نقاط عبر `computeLiveSectorChangePct` في `server.js`)، وتفعيل فيتو **`MVWAP + TTM Squeeze`** السلبي تحت `EMA50` الهابط (`e50Slope20 < -2.5%` مع استثناء التشبع البيعي `RSI14 <= 38`).
  - إضافة مفاتيح التعلم الجديدة (`dnaWindow`, `preCloseDna`, `icebergBuy`) وإدراج `TIME_STOP` ضمن حالات الإغلاق المعتمدة في `evaluateDrawdownCircuitBreaker` (`gate1.js`)، و`isClosedOutcome` (`learner.js`)، و`normalizeStatus`/`getStats` (`aiAnalyst.js`).

### ج) السيطرة على الصفقات المفتوحة، المتابعة اللحظية، وتصميم تليجرام (`engine/aiAnalyst.js`, `engine/telegram.js`, `server.js`, `public/app.js`)
- **تطوير إدارة الصفقات الحية (`TrackRecordStore.manageActiveTrades` & `evaluateEndOfDay`):**
  1. **`PROFIT_SAVE` (قفل `Holly AI` قبل `TP1`)**: ترفيع الوقف فوق التعادل `+0.55%` مع هامش حماية (`0.45%` لـ `T0` و`0.30%` لـ `T1/T2`) بمجرد تحقق `56%–68%` من المسافة نحو `TP1`.
  2. **`TRAILING_UP` (`Midpoint TP1 Lock` + `1.35x ATR Chandelier`)**: بعد `TP1` يترفع الوقف لـ `TP1` عند منتصف المسافة نحو `TP2` ثم يتتبع القمة بـ `1.35 * dailyAtrPct`.
  3. **تفعيل `earlyExitWarning` (`EARLY_EXIT_LOCK` / `FLOW_WARNING`)**: قفل `65%` من الربح المفتوح تلقائياً عند سمّية التدفق (`VPIN` / `OFI` / `CVD`) إذا كان الربح `>= +1.25%`، أو إرسال تنبيه سيولة دون ذلك.
  4. **`LIVE_UPDATE` و`TIME_STOP`**: إشعار اقتراب تلقائي عند `75%` نحو الهدف القادم، وإغلاق زمني بعد `20` جلسة عمل مصرية (`countEgxBusinessDays`) عند ركود الربح `< +0.40%` (مع احترام قفل `sameDayLocked`).
  5. **السيطرة التلقائية على الصفقات المفتوحة الموروثة (`hydrateV2SignalFields`)**: ربط كل صفقة قائمة أو مستوردة بـ `dailyAtrPct` من `StockDnaStore` وحساب `maxPriceSeen` وتفعيل `v2Managed: true`.
- **المتابعة اللحظية والتغذية الكاملة في الخادم والواجهة:**
  - تغذية `buildQuantContextPrompt` بمؤشرات `l2v2`, `er20`, `sectorChangePct`, `volumeProfile`؛ دمج رموز كل الصفقات المفتوحة بأولوية قصوى في `WatchlistAutoTracker`, `/api/ai/session-pulse`, و`YounitEngine.coreQuoteSymbols`؛ تمرير `Safe Half-Kelly` (`rawK > 0.007` في `buildGate1RiskInputs`) وسقف القطاع `35%`؛ وتحديث `quantSig` في `public/app.js` لعرض تحرك `trailingSl` لحظياً مع إبقاء [`public/chart-engine.js`](file:///C:/Users/cavo%20center/Desktop/REA/public/chart-engine.js) والدوال المحمية الثلاث (`calculateIEP`, `aggregateOrders`, `getTrades`) سليمة `100%`.
- **بطاقات تليجرام البصرية الجديدة (`engine/telegram.js`):**
  - إعادة تصميم `formatSignalMessage` (مع بقاء حقل `نوع التوصية:` للتوافق وإظهار `suggestedLimitEntry` و`L2 V2`)، وإضافة قوالب بصرية مختصرة ووافية لكل أحداث `formatLifecycleMessage` (`PROFIT_SAVE`, `TP1`, `TRAILING_UP`, `EARLY_EXIT_LOCK`, `FLOW_WARNING`, `LIVE_UPDATE`, `TP2`, `TIME_STOP`, `SL`, `CLOSED`) بشريط تقدم مرسوم `buildProgressBar` ومنع تكرار ذكي، مع نبض الصفقات المفتوحة `sendActiveTradesPulse` (`11:15–11:45` ص و`13:15–13:45` م).
- **تصفير الصفقات المغلقة والنسخة الاحتياطية للاسترجاع:**
  - إضافة `TrackRecordStore.resetClosedSignals()` ومسار `POST /api/ai/reset-closed-trades` المحمي بـ `PIN` مع طابع `resetClosedBeforeMs` لمنع رجوع الصفقات المغلقة القديمة عبر `GitHubSync` مع إبقاء قاطع الخسارة (`-2%` يومي، `2` خسارتين، `-5%` أسبوعي، `-8%` شهري) مفعّلاً بالكامل.
  - حفظ النسخة الاحتياطية الكاملة قبل التعديل في المجلد المحلي [`backups/v1_algorithm_backup`](file:///C:/Users/cavo%20center/Desktop/REA/backups/v1_algorithm_backup) (`BACKUP_MANIFEST.json` + `track_record_before_reset.json`) خارج `GitHub` للاسترجاع الفوري عند الطلب.
- **قواعد منع التراجع الجديدة:**
  18. **قاعدة منع التراجع `#18` (`Safe Half-Kelly` وعتبة `Holly AI Profit-Save`):** يُمنع إزالة حارس `kellyStats <= 0 -> 0 shares` من `calculatePositionSize` (`engine/gate1.js`) لأن `dynamic_audit_regression_test.js` يختبره مباشرةً؛ يوضع فلتر الأمان `rawK > 0.007` في طبقة التمرير داخل `server.js`، وتُحفظ عتبة `Profit-Save` عند `>= 56%` لـ `T0` حتى لا تنكسر اختبارات `phase4_test.js` عند `55%`.
  19. **قاعدة منع التراجع `#19` (ثبات المرجع السنوي وعقد التصفير وتليجرام):** يُمنع حذف أو تعديل `data/audit/blind_1y_baseline.json` أو إزالة فحص `resetClosedBeforeMs` من `TrackRecordStore.importAll` أو حذف سطر `نوع التوصية:` من `TelegramBot.formatSignalMessage` (مطلوب في `v5_verification_test.js`).

---

## 10. محطة حل زحمة الشارت بالمسار الموحّد مضاد التصادم، شريط الشارت العلوي للموبايل، وإصلاحات الموبايل الشاملة (`?v=26.9` — 2026-12-10)

- **السبب الجذري لزحمة الشارت وتداخل الأرقام:**
  1) كانت خطوط المؤشرات الرئيسية (`EMA20/50/200`, `Bollinger`, `VWAP`, `Supertrend`, `Ichimoku`, `VIP VWAP Bands`, `VIP MVWAP`) وسلسلة الحجم (`volumeSeries`) تطبع بطاقات أسعار مكررة على المحور الأيمن تتصادم مع السعر الحي ومستويات الصفقة.
  2) كانت `setTradeSetupOverlay` تفعّل `axisLabelVisible: true` فتُنتج بطاقات `Lightweight Charts` العريضة البارزة للداخل فوق نصوص `drawVipOverlays`، ومع ارتفاع `SL→BE` أعلى `ENTRY` بفارق طفيف ينقلب الترتيب الرأسي عند التقارب.
- **الإصلاح الهندسي للشارت (`public/chart-engine.js`, `public/style.css`):**
  - إيقاف البطاقات المكررة على المحور الأيمن عبر `lastValueVisible: false` و`priceLineVisible: false` لجميع مؤشرات الشارت الرئيسي و`volumeSeries` (مع إبقاء القيم في الـ `Legend` و`OHLC`)، وضبط `axisLabelVisible: false` على `tradePriceLines` مع الحفاظ على الخطوط البرمجية والـ `#f59e0b` للـ `BE`.
  - ترقية `drawVipOverlays` بمحرك **`Zero-Collision Obsidian Rail`**: ترتيب المستويات تصاعدياً حسب `rawY` (`TP2` ثم `TP1` ثم `SL→BE` ثم `ENTRY`)، وتنفيذ مفرّق تصادم رأسي ثنائي التمرير (`>= 16px` فجوة للشارات الداخلية و`>= 16px` مع تجنّب `#livePriceScaleBadge` لبطاقات المحور الأيمن)، مع رسم شارات زجاجية داكنة وخطوط ربط شعريّة عبر `drawRoundedPill` (مع الحفاظ الصارم على `0` `fillRect` و`0` `strokeRect` و`#livePriceScaleBadge` بدقة `3` خانات لأسهم القروش `< 2` ج.م).
- **إعادة تصميم شريط الشارت العلوي وإصلاحات الموبايل (`public/index.html`, `public/app.js`, `public/style.css`):**
  - إعادة هيكلة `#chartUnifiedHeader` لمقاس الموبايل (`Honor Magic 8 Pro 427×933`) ليتسع بالكامل دون أي خروج عن الحدود: البحث السريع (مع تمدد `#chartBarSearchDropdown` بعرض الشريط كاملاً) + `الفريم` + `الشموع` + `𝑓(𝑥)` + `لحظي/TV` + **زر `ملء الشاشة #btnChartFullscreen` ظاهر دائماً** + **قائمة المزيد `#btnChartMobileMore` / `#tvMoreDropdownMenu`** (`POC`, لقطة شاشة, `CSV`, إظهار/إخفاء الصفقة, تراجع/إعادة).
  - إصلاح `toggleChartFullscreen` عبر `syncFullscreenUiState` و`100dvh` مع إخفاء `#mobileBottomNav`/`#mobileStickyTicker` ودعم `Escape`؛ إصلاح اختفاء `#mobileStickyTicker` خلف `.navbar` بضبطه عند `top: 76px` وإضافة النقر للعودة للشارت؛ تمديد زر `رادار الأوامر` بعرض كامل (`grid-column: 1 / -1`) في `#auctionIepRibbon`؛ إزالة `max-height: 520px` المقصوصة عن `.pro-trading-panel`؛ إضافة `scroll-margin-top: 84px` ومؤشر علوي للتبويب النشط وحماية `safe-area-inset-bottom`؛ تنسيق أزرار `.ai-dock-actions` في شبكة ثنائية؛ منع التفاف `.clt-flyout-item` (`white-space: nowrap`)؛ إزالة قيود `100vw`؛ وإضافة تعريف `let isFetchingTrades = false;` في `public/app.js:642` الذي قضى على `ReferenceError` المتكرر بالكونسول (`0` أخطاء JS بعد تسجيل الدخول).
- **قاعدة منع التراجع `#20` (`Chart Anti-Clutter`, `Mobile Toolbar` & `isFetchingTrades`):**
  - يُمنع تفعيل `lastValueVisible`/`priceLineVisible` على مؤشرات الشارت الرئيسي أو `volumeSeries` أو إعادة `axisLabelVisible: true` على `tradePriceLines` أو إزالة `solveVerticalStack`/`drawRoundedPill` أو استخدام `fillRect`/`strokeRect` داخل طبقة الصفقة؛ كما يجب بقاء `#btnChartFullscreen` و`#btnChartMobileMore` داخل `<= 427px` وبقاء تعريف `let isFetchingTrades = false;` بالنطاق العام في `public/app.js`.
- **التحقق الشامل:** اجتياز `dynamic_audit_regression_test.js` (`9/9`)، `pro_chart_upgrades_test.js` (`6/6`)، `mobile_ohlc_touch_test.js`، `ui_ergonomics_audit.js` (`9/9`)، `e2e/runner.js` (`275/275`)، `phase1..4`، `v2_ultimate_upgrade_test.js`، `sloplint` (`0` أخطاء جديدة على إضافاتنا)، وفحص المتصفح الفعلي على `Honor Magic 8 Pro (427×933)` و`Desktop (1440×900)` بكسر الكاش `?v=26.9` (الالتزام `24eafd6`).

---

## 11. معمارية الشارت ثلاثية الطبقات خلف الشموع، تطوير `VIP Liquidity Zones` ومنع حجب الشموع (`?v=26.10` — 2026-12-10)

- **السبب الجذري لحجب الشموع:**
  1) كانت مناطق `VIP Liquidity Zones`، `VIP Heat-Zones`، `VIP SMC` (`FVG`/`OB`)، و`Volume Profile` تُرسم كلها على كانفاس `#chartDrawingCanvas` العلوي فوق طبقة `Lightweight Charts` وبألوان مرتفعة التغطية، مع طباعة نصوص بيضاء عريضة (`Bull % : ...` / `Bear % : ...` / `Bull 36%`) فوق أجسام الشموع مباشرةً.
  2) كانت خلفية `mainChart` مصمتة (`#060a12`) فتمنع وضع أي طبقة رسوميات خلف الشموع، بينما كانت العلامة المائية `#chartBgWatermark` عند `z-index: 3` وبعتامة بارزة أعلى الشموع.
- **الحل الهندسي والمعماري ثلاثي الطبقات (`public/chart-engine.js`, `public/style.css`, `public/index.html`):**
  - **معمارية `3-Layer Obsidian Stack`:**
    - الطبقة الخلفية الدنيا (`z-index: 1`): `#chartBgWatermark` في منتصف الشارت بشفافية مؤسسية هادئة (`0.055–0.09`).
    - طبقة الرسوميات الخلفية (`z-index: 2`): كانفاس جديد `#chartBgOverlayCanvas` داخل `#lwMainChart` يتزامن حجمه (`dpr`) تلقائياً في `initDrawingCanvas`/`resizeDrawingCanvas`/`redrawCanvas`، وتُرسم عليه مناطق `VIP Liquidity Zones`، `VIP Heat-Zones`، `VIP SMC`، و`Volume Profile` **خلف الشموع بالكامل**.
    - طبقة الشموع والمؤشرات (`z-index: 4`): `mainChart` بخلفية شفافة (`color: 'transparent'`) مع شبكة هادئة، وكروس هير منقط، ولون هابط `#f43f5e` متناسق، وشفافية أعمدة حجم هادئة (`0.26`).
    - طبقة المقدمة (`z-index: 15`): `#chartDrawingCanvas` للأدوات المرسومة وشارات الصفقة وشارات السيولة الهامشية؛ مع تحديث `takeChartSnapshot()` لتركيب اللقطة بنفس الترتيب البصري الدقيق (`bg -> watermark -> bgCanvas -> mainCanvas -> drawCanvas -> subCanvas`).
  - **إعادة تصميم `VIP Liquidity Zones` دون حجب الشموع (`drawLiquidityZonesOverlay`):**
    - إبقاء معادلات `computeLiquidityZones()` سليمة `100%`، ورسم شرائط المناطق بشفافية متزنة وحدود شعريّة (`0.75px`) على `#chartBgOverlayCanvas` مع **إلغاء أي نصوص فوق الشموع نهائياً**.
    - تحويل بيانات التدفق (`Δ` و`Bull% / Bear%` مع شريط نسبة مصغّر `2px`) إلى كبسولة زجاجية موحدة مرسومة بالمسار (`drawLiqRoundedPill`) في الهامش الأيمن الفارغ، مع تجنب شريط الـ `OHLC` العلوي (`safeTopY` `44px` موبايل / `34px` ديسكتوب)، وتجنب شارات الصفقة (`occupiedTradeYs`) والتصادم مع الكبسولات الأخرى، ووصلها بخط متقطع ناعم مع منطقتها.
  - **توسيع قائمة أدوات الرسم `.clt-flyout-menu` على الموبايل (`public/style.css`):** ضبط `min-width: 224px; max-width: 310px;` لمنع قص اختصارات `Alt+H` و`Alt+V`.
- **قاعدة منع التراجع `#21` (3-Layer Behind-Candles Chart & `VIP Liquidity` Anti-Occlusion):**
  - يُمنع إعادة خلفية `mainChart` إلى لون مصمت غير شفاف، أو نقل شرائط مناطق السيولة/`Heat-Zones`/`SMC`/`Volume Profile` إلى الكانفاس الأمامي فوق الشموع، أو إعادة طباعة نصوص `Bull %` / `Bear %` فوق أجسام الشموع، أو رفع `z-index` لـ `#chartBgWatermark` / `#chartBgOverlayCanvas` فوق `#lwMainChart > .tv-lightweight-charts` (`z-index: 4`).
- **التحقق الشامل (`992d69b` / `?v=26.10`):** اجتياز `dynamic_audit_regression_test.js` (`9/9` شاملةً فحوصات الخلفية الشفافة وتوجيه `fillRect` إلى `bgCtx` وتطبيق `z-index` الطبقات)، `pro_chart_upgrades_test.js` (`6/6`)، `mobile_ohlc_touch_test.js`، `ui_ergonomics_audit.js` (`9/9`)، `tests/e2e/runner.js` (`275/275`)، `phase1_test.js`..`phase4_test.js`، والفحص البصري الفعلي في المتصفح على `Honor Magic 8 Pro (427×933)` و`Desktop (1440×900)` مع `0` أخطاء JS بالكونسول بعد تسجيل الدخول؛ مع حفظ نسخة احتياطية كاملة للمحطة في [`REA_Backup_2026-12-10_992d69b.zip`](file:///C:/Users/cavo%20center/Desktop/REA_Backups/REA_Backup_2026-12-10_992d69b.zip) (`53.19 MB`، `2,279` ملفاً).

---

## 12. إخفاء شريط التدفق بصرياً، تدقيق وإصلاح خط خوارزمية التوصيات والتحليل، وتمركز شمعة التوصية عبر الفريمات الثمانية (`?v=26.11` — 2026-12-15)

- **1) إخفاء شريط التدفق `#tapeFlowStatusStrip` بصرياً دون تعطيل وظائفه (`public/index.html`, `public/style.css`):**
  - إضافة `hidden aria-hidden="true"` على `#tapeFlowStatusStrip` في [`public/index.html`](file:///C:/Users/cavo%20center/Desktop/REA/public/index.html) وضبط `#tapeFlowStatusStrip, .ai-flow-radar-badge { display: none !important; }` في [`public/style.css`](file:///C:/Users/cavo%20center/Desktop/REA/public/style.css) مع محاذاة `.ai-dock-extras-inner` (`justify-content: flex-end;`) على سطح المكتب والموبايل.
  - الإبقاء التام على `#tapeFlowStatus` في DOM وتحديثاته الخلفية في [`public/app.js`](file:///C:/Users/cavo%20center/Desktop/REA/public/app.js) وعلى جميع حسابات `orderFlow`, `fillRatePct`, `spoofIndexPct`, و`rvol` داخل المحرك الكمي والرادار.
- **2) مراجعة وإصلاح خط خوارزمية التحليل والتوصيات (`engine/quant.js`, `engine/aiAnalyst.js`, `server.js`, `data/track_record.json`):**
  - **ضبط معادلة `VisualHFT VPIN` (`engine/quant.js`):** استبدال حلقة السلال البسيطة بتقسيم دقيق لأحجام الصفقات على `5` سلال متساوية وتثبيت الناتج ضمن النطاق `[0, 1]` لمنع قراءات `> 1.0` (مثل `1.457` التي تسببت في تحذير `toxicSellFlow` زائف)، وتطبيع توقيت صفقات `Halan` داخل فحص `wallEvent` عبر `getCairoOffsetSec`.
  - **توحيد تغذية الشموع اللحظية واليومية وسد فجوات التوقيت (`engine/quant.js`, `server.js`):**
    - إضافة `syncCandlesWithInMemoryLiveData` داخل `server.js` وتمريرها في مساري `skipEnrich` (`session-pulse` و`alpha-scanner`) وبعد `enrichCandlesWithHalanRealtime` لحقن صفقات الجلسة والشمعة الحية `15د` و`D` من الذاكرة (`0ms`) دون الاعتماد على شموع متأخرة.
    - إصلاح حظر الفجوة الليلية/العطلات عند فتح أول شمعة لحظية لليوم في `enrichCandlesWithHalanRealtime` (`isTodayLiveBar`).
    - إضافة بديل الشموع اليومية في `runQuantAnalysis` عند تعذر/انتهاء مهلة سحب `15د`، وحارس صحة `bestAsk` (`>= curPrice * 0.995`) لمنع تثبيت دخول منخفض خاطئ على سبريد شاذ.
  - **تفعيل `postmortemRiskFlag` ومعالجة توقيت التوصيات (`server.js`, `engine/aiAnalyst.js`, `data/track_record.json`):**
    - حساب `postmortemRiskFlag` داخل `buildGate1RiskInputs` (تفعيل الحظر إذا أغلقت آخر صفقتين لنفس السهم بخسارة مع ضعف سيولة `rvol < 1.25` و`fillRatePct < 60`) وتمريره إلى `runGate1Evaluation`.
    - إضافة `resolveCanonicalSignalTime` داخل `engine/aiAnalyst.js` وربطه بـ `recordSignal` و`hydrateV2SignalFields` و`toTradeSetupPayload` (مع تمرير `sessionDate`) لتصحيح انحراف `signalTime` نحو شمعة الجلسة السابقة عند بدء الجلسة قبل اكتمال شمعة `15د`، مع توحيد حقول الإغلاق (`closeReason`, `tp1HitAt`, `tp2HitAt`, `lastTransition`) في `evaluateEndOfDay`، وإصلاح `signalTime` للسجلات الـ `5` في `data/track_record.json`.
- **3) تمركز رسم الصفقة على شمعة صدور التوصية ومرورها بسعر الدخول على كل الفريمات الثمانية (`public/chart-engine.js`):**
  - إنشاء `resolveSignalStartCandle(st)` و`_getCairoDateStr` (`_cairoDateOnlyDtf` المعزول عن `_cairoDtf`) و`_getEgxWeekStart` و`_candleContainsEntry` لدعم جميع الفريمات (`SESSION`, `1`, `5`, `15`, `60`, `D`, `W`, `M` مع التمييز الصارم بين `'1m'` و`'M'/'1M'`):
    - مطابقة شهر التوصية على `M`، وأسبوع البورصة المصرية (`الأحد–الخميس`) على `W`، وتاريخ القاهرة على `D`، والشمعة الزمنية المطابقة والمحتوية لسعر `entry` (مع فحص الجوار المباشر في نفس الجلسة) على الفريمات اللحظية.
    - عند عرض صفقة يوم سابق على فريم يوم واحد (`SESSION` / `1m`) تعود الدالة بـ `isExactCandleInView: false` فتمتد مستويات التداول دون زرع مثلث انطلاق مضلل على الشمعة `0`؛ وعند تطابق الشمعة يُرسم المثلث والشعاع المتدرج ونقطة ارتكاز زرقاء على تقاطع `ENTRY` مع الشمعة.
- **قاعدة منع التراجع `#22` (Hidden Flow Pill, `VPIN [0..1]`, Canonical `signalTime` & 8-Timeframe Chart Anchor):**
  - يُمنع إظهار `#tapeFlowStatusStrip` / `.ai-flow-radar-badge` بصرياً أو حذف `#tapeFlowStatus` من DOM؛ ويُمنع تجاوز `VPIN` لنطاق `[0, 1]` أو إسقاط `syncCandlesWithInMemoryLiveData` أو `postmortemRiskFlag` أو `resolveCanonicalSignalTime`؛ ويُمنع خلط `this._cairoDateOnlyDtf` (`en-CA`) مع `this._cairoDtf` (`en-US`) داخل `public/chart-engine.js` أو مطابقة `'1m'` كشهري أو زرع مثلث `▲` على الشمعة `0` عندما تكون `!isExactCandleInView`.
- **التحقق الشامل (`?v=26.11`):** اجتياز `node -c` على جميع الملفات، `dynamic_audit_regression_test.js` (`9/9`)، `v2_ultimate_upgrade_test.js`، `pro_chart_upgrades_test.js` (`6/6`)، `mobile_ohlc_touch_test.js`، `ui_ergonomics_audit.js` (`9/9`)، `phase1_test.js`..`phase4_test.js`، `tests/e2e/runner.js` (`275/275`)، وفحص المتصفح الحي على `Honor Magic 8 Pro (427×933)` و`Desktop (1440×900)` بتأكيد اختفاء شريط التدفق (`display: none` / `0x0`) وتطابق شمعة `FWRY` (`2026-11-30` بملامسة `17.55`) على `D/W/M` ومنع المثلث المضلل على `SESSION`.

---

## 13. دمج محرك أنماط الشموع `Price Action` والنماذج الفنية الكلاسيكية والمستهدفات على الشارت (`?v=26.12` — 2026-12-15)

- **1) محرك الأنماط المستقل بدون تبعيات خارجية (`public/chart-patterns.js`):**
  - إنشاء `EGXPatternEngine` (`UMD`: يعمل مباشرةً في المتصفح وفي `Node.js` دون أي تعديل على خوارزمية التوصيات الذكية في `engine/quant.js`, `engine/gate1.js`, `engine/aiAnalyst.js`, أو `server.js`).
  - **أنماط `Price Action` (`detectPriceActionPatterns`):** كشف `20+` نمط شموع ثلاثي وثنائي وأحادي (نجمة الصباح والمساء، الجنود الثلاثة والغربان الثلاثة، الابتلاعية الشرائية والبيعية، الخط الثاقب والسحابة الداكنة، الهارامي الصاعد والهابط، ملقط القاع والقمة، المطرقة والمطرقة المقلوبة، الشهاب، الرجل المشنوق، دوجي اليعسوب وشاهد القبر والدوجي، والماروبوزو الصاعد والهابط) مع فلتر السياق الاتجاهي (`EMA 8 / EMA 21`) وتقييم القوة (`1–3`) عبر الحجم النسبي ومنع التزاحم.
  - **الأنماط الكلاسيكية + المستهدفات (`detectClassicalPatterns`):** كشف الرأس والكتفين والعكسي، الكوب والعروة (`Cup & Handle`)، القمة والقاع المزدوج، المثلثات (صاعد/هابط/متماثل)، الأوتاد (صاعد/هابط)، والأعلام الصاعدة والهابطة باستخدام ارتكازات تكيفية (`extractAdaptiveSwings` المعتمدة على `ATR 14`) عبر أي فريم مفتوح (`SESSION`/`1`/`5`/`15`/`60`/`D`/`W`/`M`)، مع حساب دقيق لنقطة الاختراق (`breakoutPrice`)، والمستهدف السعري (`targetPrice`)، ونقطة الإلغاء (`invalidationPrice`)، والحالة (`FORMING` / `BREAKOUT` / `TARGET_HIT`) واستبعاد الأنماط الملغاة.
- **2) التكامل مع معمارية الشارت ثلاثية الطبقات والتحكم الكامل (`public/chart-engine.js`, `public/index.html`, `public/style.css`, `public/app.js`):**
  - إضافة مؤشرَي `vip_price_action` (`VIP Price Action`) و`vip_chart_patterns` (`VIP Chart Patterns`) بإمكانية الإظهار والإخفاء والحفظ في `localStorage` عبر نافذة المؤشرات (`الكل (22)`, `VIP (12)`), وقائمة المؤشرات المنسدلة (بإصلاح عرضها الكامل `320px` عبر `max-width: min(320px, 90dvw)`), وقائمة المزيد للموبايل (`#btnMoreTogglePriceAction`, `#btnMoreToggleChartPatterns` مع مزامنة `.is-active` في `toggleChartMoreDropdown` و`init`), ونماذج الإعدادات الكاملة داخل `#indicatorSettingsModal`.
  - رسم تظليل النماذج ومنطقة المستهدف وخطوط الهيكل على الطبقة الخلفية `#chartBgOverlayCanvas` (`z=2` خلف الشموع)، وكبسولات النمط والمستهدف وبطاقات المحور وتسميات `Price Action` على الطبقة الأمامية بالمسارات (`_drawPatternRoundedPill` دون `fillRect`/`strokeRect`) مع قياس ارتفاع `#tvCanvasOverlay` الفعلي (`_getOverlaySafeTopY`) وتمرير `occupiedPatternBoxes` لمنع تداخل تسميات الشموع مع كبسولات الأنماط الكلاسيكية على موبايل `Honor Magic 8 Pro (427×933)`، وإضافة وسم `.ohlc-pa-tag` في شريط الـ `OHLC` التفاعلي، وتنقية بيانات الشموع وحراسة `subChart.timeScale().applyOptions` في `setData` لإزالة خطأ الفريم الأسبوعي `Value is null`.
- **قاعدة منع التراجع `#23` (Zero-Occlusion Patterns, `320px` Dropdown & Safe `setData`):**
  - يُمنع رسم تظليل مناطق الأنماط الكلاسيكية أو مناطق مستهدفاتها على `fgCtx` فوق الشموع (تبقى على `bgCtx` `#chartBgOverlayCanvas`)، ويُمنع استخدام `max-width: calc(100% - 16px)` داخل `.tv-ind-dropdown-menu` (يبقى `min(320px, 90dvw)` لمنع انكماش القائمة لـ `34px`)، ويُمنع رسم تسميات `Price Action` النصية فوق `occupiedPatternBoxes` أو تجاهل `_getOverlaySafeTopY`، كما يُحفظ عزل `public/chart-patterns.js` عن `engine/quant.js` ما لم يُطلب دمجه مستقبلاً.
- **التحقق الشامل (`?v=26.12`):** اجتياز `node -c`، `tests/chart_patterns_engine_test.js` (`3/3`)، `tests/dynamic_audit_regression_test.js` (`9/9`)، `tests/pro_chart_upgrades_test.js` (`6/6`)، `tests/mobile_ohlc_touch_test.js`، `tests/ui_ergonomics_audit.js` (`9/9`)، `tests/phase1_test.js`..`phase4_test.js`، `tests/e2e/runner.js` (`275/275`)، وفحص المتصفح الحي على `Desktop (1440×900)` و`Honor Magic 8 Pro (427×933)` عبر `D`/`W`/`15`/`SESSION` مع `0` أخطاء JS بعد تسجيل الدخول و`320px` لقائمة المؤشرات وعدم تراكب الكبسولات مع `#lwOhlcBar`.

---

## 14. إصلاح نوافذ المؤشرات وإعداداتها، توحيد أسعار المؤشرات بدون كسور عشرية، وحماية ذيول الشمعة الحالية (`?v=26.13` — 2026-12-15)

- **1) تموضع قائمة المؤشرات المنسدلة ونوافذ الإعدادات داخل حدود الشاشة (`public/app.js`, `public/style.css`, `public/index.html`):**
  - **القائمة المنسدلة `#tvIndDropdownMenu` على الديسكتوب:** وجود القائمة داخل `#chartUnifiedHeader` الذي يحمل `backdrop-filter: blur(10px)` كان يحوّل الهيدر إلى `containing block` لـ `position: fixed` ويزيح القائمة خارج الشاشة؛ تمت إضافة `positionIndicatorsDropdownMenu()` لنقل القائمة إلى `document.body` وضبط `position: fixed`, `marginTop: 0`, `width: min(340px, ...)` ومحاذاتها داخل `[8, vw - 8]` و`[8, vh - 8]` مع تحديث مستمع النقر الخارجي (`!wrap.contains(e.target) && (!menu || !menu.contains(e.target))`).
  - **نوافذ `#indicatorsModal` و`#indicatorSettingsModal`:** ضبط `width: min(560px/440px, 94dvw)` و`max-height: 84dvh` و`flex-wrap: wrap` على `.ind-set-row` و`.ind-set-footer` و`z-index: 100002` لإعدادات المؤشرات، مما أزال أي قص أو تمرير أفقي على الديسكتوب (`1440×900`) وموبايل `Honor Magic 8 Pro` (`427×933`).
- **2) توحيد مصدر أسعار المؤشرات المصرية وإلغاء الكسور العشرية (`server.js`, `public/app.js`, `public/chart-engine.js`):**
  - توحيد `getLiveIndexQuote` و`/api/market-summary` و`/api/stocks` لمنح الأولوية الأولى لبث `YounitEngine.indicesStats` (ثم `TVLiveStream` ثم `Scanner`)، وإضافة `syncActiveIndexChartFromHighlightCards()` في `public/app.js` لتطابق فوري `100%` بين الشريط المثبت العلوي، اللوحة الجانبية، `OHLC`، وشارت المؤشر.
  - إضافة `isEgxIndexSymbol` و`formatChartPrice` في `public/chart-engine.js` و`isEgxIndexOnlyClient` / `formatEgxIndexIntClient` في `public/app.js` لإلغاء الكسور العشرية (`0` decimals) عن المؤشرات المصرية (`EGX30`, `EGX70`, `EGX100`) في محور الأسعار (`priceFormat: { precision: 0, minMove: 1 }`), `#livePriceScaleBadge`, `OHLC` (بحساب التغير اليومي للمؤشر أمام إغلاق الجلسة السابقة), `Legend`, أهداف الأنماط, `Volume Profile`, وفقاعات التنبيه، مع إبقاء `2` خانة للأسهم العادية و`3` خانات لأسهم `< 2` ج.م.
- **3) حماية ذيول الشمعة الحالية من التلاشي (`server.js`, `public/chart-engine.js`):**
  - فرض `high = Math.max(prevHigh, open, close, validHigh)` و`low = Math.min(prevLow, open, close, validLow)` في `enrichCandlesWithHalanRealtime` و`syncCandlesWithInMemoryLiveData` وفي `CustomChartEngine.updateLiveTick` (عند كل تكة سواء للشمعة اللحظية أو اليومية) لمنع اختفاء ذيل الافتتاح أو الذيل السابق.
- **قاعدة منع التراجع `#24` (`Index Integer Formatting`, `Wick Guard` & `Dropdown Body Portal`):**
  - يُمنع إرجاع `#tvIndDropdownMenu` داخل حاوية تحمل `backdrop-filter` عند التموضع الثابت أو إزالة `menu.contains(e.target)` من مستمع النقر، ويُمنع حذف حارس `Math.max(prevHigh, baseOpen, numPrice)` / `Math.min(prevLow, baseOpen, numPrice)` من `updateLiveTick` أو `enrichCandlesWithHalanRealtime`، كما يجب بقاء `priceFormat.precision = 0` للمؤشرات المصرية و`YounitEngine.indicesStats` أولاً في `getLiveIndexQuote`.
- **التحقق الشامل (`?v=26.13`):** اجتياز `node -c`، `chart_patterns_engine_test.js` (`3/3`)، `dynamic_audit_regression_test.js` (`9/9` متضمناً فحوصات الذيول و`EGX30` بدون كسور)، `pro_chart_upgrades_test.js` (`6/6`)، `mobile_ohlc_touch_test.js`، `ui_ergonomics_audit.js` (`9/9`)، `phase1..4`، `trades_matching_test`، `younit_hybrid_test`، `stock_dna_upgrades_test`، `tests/e2e/runner.js` (`275/275`)، وفحص المتصفح الحي على `1440×900` و`1024×768` و`Honor Magic 8 Pro 427×933` (`0` أخطاء JS بعد تسجيل الدخول، `#tvIndDropdownMenu` داخل الشاشة بعرض `340px`، ومطابقة `EGX30` عند `49,568` بدون أي كسور عشرية وبذيول سليمة).
- **النسخة الاحتياطية الكاملة (`v26.13`):** تم حفظ نسخة احتياطية كاملة ومفحوصة للمشروع في `C:\Users\cavo center\Desktop\REA_Backups\REA_Backup_2026-12-15_6064e05.zip` (`53.23 MB` / `2,283` ملفاً).

---

## 15. القضاء التام على تغطية الشموع بالمؤشرات دون التنازل عن أي معلومات (`?v=26.14` — 2026-12-20)

- **1) السبب الجذري لتغطية الشموع والتداخل:**
  - تثبيت كبسولات النماذج الكلاسيكية الكبيرة (`160–240×28–31px`, خلفية `rgba(6,10,18,0.92)`) قسراً عند `maxPlotX - pillW - 12` فوق آخر شموع وحيز الاختراق مباشرةً.
  - تنفيذ `drawLiquidityZonesOverlay` قبل `drawClassicalPatternsOverlay` بدون مستطيلات تصادم مشتركة، ما أدى لتراكب كبسولات `Δ` مع كبسولات النماذج، وتنفيذ أسهم `drawPriceActionOverlay` قبل فحص `occupiedPatternBoxes` ما أدى لقطع أرقام مثل `489.00`.
  - رسم نصوص خام مباشرةً فوق الشموع وشريط `OHLC` من مؤشرات `vip_heat_zones` و`vip_smc` و`vip_footprint` و`Volume Profile`.
- **2) الحل المعماري المزدوج (`public/index.html`, `public/style.css`, `public/chart-engine.js`):**
  - **محرك تجنّب الشموع الموحد (`_buildCandleObstacleMap`, `_rectHitsCandles`, `_rectHitsRects`, `_findClearPillPos`, `_getOverlaySafeBox`):**
    - بناء خريطة عوائق عمودية (`6px` buckets) لكل الشموع الظاهرة (ونقاط خط `SESSION`)، مع عزل الصندوق الفعلي لـ `#tvCanvasOverlay` وشريط أدوات الرسم المفتوح `#chartLeftToolbar` ومستطيلات `Trade Setup`.
    - ترتيب أولوية صارم: **النماذج الكلاسيكية (`P1`, `P2`)** ثم **مناطق السيولة (`L1`..)** ثم **أنماط الشموع (`PA`)** ثم **تسميات `Volume Profile` و`Heat-Zones` و`SMC` و`Footprint`**.
    - تقليص كبسولات النماذج لسطر واحد شفاف (`rgba(6,10,18,0.78)`) مع فصل العربي عن الأرقام لمنع تداخل `bidi` ووضعها حصراً في المساحات الفارغة (يمين آخر شمعة، السماء أعلى الشموع، الفراغ أسفلها، أو جيب أفقي فارغ) مع خط ربط متقطع ورمز مصغر (`P1`) عند الازدحام الكلي، ونقل نقاط الارتكاز (`pat.points`) إلى `bgCtx` خلف الشموع، وتحجيم عرض كبسولات السيولة ديناميكياً (`effPillW`) ومنع أي نص على `bgCtx`، وفحص التصادم قبل رسم أسهم `Price Action`، ورفع `scaleMargins.top` على الموبايل إلى `0.16` (مع بقاء `0.08` للديسكتوب).
  - **شريط البيانات الخارجي المدمج `#chartOverlaysHud` (`updateOverlaysHud` + `toggleOverlaysHudCollapse` + `setHighlightedOverlay`):**
    - شريط `Obsidian` أسفل الشارت مباشرةً (مخفي بـ `0px` عند تعطيل جميع المؤشرات المتراكبة، قابل للطي مع حفظ الحالة في `egx_overlays_hud_collapsed`، متجاوب بتمرير أفقي لمسي على موبايل `Honor Magic 8 Pro 427×933` والتفاف أنيق على الديسكتوب، مع تمييز تفاعلي متبادل على الشارت عند التمرير/التركيز).
    - يحفظ **100%** من المعلومات: اسم النموذج، الحالة، السعر المستهدف والنسبة، مستوى الكسر والإلغاء، صافي الدلتا `Δ` ونسبة الشراء/البيع مع شريط نسبة لوني ومدى كل منطقة سيولة، أحدث 3 أنماط شموع بنجوم القوة والسعر، ومستويات `POC`/`VAH`/`VAL` والجدران و`SMC` و`Footprint`.
    - التزام كامل بمتغيرات `:root` من `tokens.css` ومعايير `Hallmark` (`The Floor`: صفر ألوان ثابتة أو `transition: all` أو نقاط وسطى أو إيموجي في الشريط الجديد، مع `:focus-visible` و`prefers-reduced-motion`).
- **قاعدة منع التراجع `#25` (`Zero Candle Occlusion`, `Pure bgCtx` & `#chartOverlaysHud`):**
  - يُمنع تثبيت كبسولات النماذج الكلاسيكية قسراً عند `maxPlotX - pillW - 12` فوق الشموع أو رسم أي نص (`fillText`) على `bgCtx` (`#chartBgOverlayCanvas`) أو رسم أسهم `Price Action` قبل فحص `occupiedRects` أو حذف شريط `#chartOverlaysHud` أو دمج النص العربي والإنجليزي والأرقام في `fillText` واحد داخل كبسولة النماذج على الديسكتوب.
- **التحقق الشامل (`?v=26.14`):** اجتياز `node -c`، `tests/chart_patterns_engine_test.js` (`3/3` مع فحوصات خريطة العوائق والشريط السفلي)، `tests/dynamic_audit_regression_test.js` (`9/9`)، `tests/ui_ergonomics_audit.js` (`9/9`)، `tests/pro_chart_upgrades_test.js` (`6/6`)، `tests/mobile_ohlc_touch_test.js`، `tests/e2e/runner.js` (`275/275`)، والفحص البصري الحي عبر **نافذة كروم جديدة مخصصة ومغلقة تلقائياً** على `Honor Magic 8 Pro (427×933)` و`Desktop (1440×900)` و`Laptop (1024×768)` لسيناريوهات `CPCI SESSION` و`SNFC D` و`EGX30 D` (`candleOverlaps: 0`, `pairOverlaps: 0`, `overflowX: 0`, `consoleErrors: []`, `pageErrors: []`, وتبديل الطي/الإظهار `ok: true`).
- **تدوير مفتاح `Younit` والنسخة الاحتياطية الكاملة (`v26.14` — `f200fe9`):** تم تجديد مفتاح `Younit` (`EgxApi6`) والتحقق من مصادقته (`200 OK`, `tokenValid: true`) وتحديثه محلياً (`.env`, `data/younit_config.json`, `data/younit_token_cache.json` غير متتبّعة بـ `Git`) وفي خزنة `Render` السحابية تلقائياً، كما تم إنشاء والتحقق من النسخة الاحتياطية الكاملة للمشروع في `C:\Users\cavo center\Desktop\REA_Backups\REA_Backup_2026-12-20_f200fe9.zip` (`58.56 MB` / `2,284` ملفاً / `SKIPPED=0`).

---

## 16. سلم محور الأسعار الرأسي الموحّد والمرتب سعرياً بتصميم مؤسسي (`?v=26.15` — 2026-12-20)

- **1) السبب الجذري لانقلاب ترتيب الأسعار وتشوّه المحور (`CANA` — `31.00` أسفل `30.76 ▼`):**
  - في `solveVerticalStack` القديمة، عند دفع `ENTRY (31.00)` للأسفل داخل نطاق تجنّب السعر الحي `30.76`، كان الكود يقفز بها قسراً إلى `avoidY + avoidHalfGap` فتظهر **أسفل** `30.76 ▼`.
  - كانت شارات النماذج الكلاسيكية (`P1`, `P2`) وتنبيهات السعر (`alertLines`) وخط `افتتاح الجلسة` تُرسم منفصلة عن سلم الصفقة، فتفقد الترتيب الموحّد وتظهر بتصميم غير متجانس مع تسرب أرقام المحور المقصوصة جزئياً (`34.00`, `32.00`, `28.00`) خلفها.
- **2) الحل الهندسي والتصميمي (`public/chart-engine.js`, `public/style.css`, `public/index.html`):**
  - **مُحلّل الترتيب المقسّم حول السعر الحي (`_packMonotonicPartition` + `_solveUnifiedAxisLadder`):**
    - تثبيت السعر الحي (`#livePriceScaleBadge` بارتفاع `18px` موبايل / `19px` ديسكتوب) كمرساة غير متحركة عند إحداثيه الحقيقي `livePriceY`.
    - تقسيم كل الشارات (`Trade Setup`: `T2`/`T1`/`E`/`SL`/`BE`، `Classical Patterns`: `P1`..، `Alerts`: `!`، `Session Open`: `OP`) إلى قسمين مستقلين: `above[]` (`price > livePrice`) و`below[]` (`price < livePrice`) مع فرز تنازلي صارم داخل كل قسم (`b.price - a.price`) وضغط مرن واسترخاء ثنائي نحو `rawY` لضمان **استحالة انقلاب أي سعر أعلى أسفل السعر الحي أو تصادمه** حتى في الضغط الشديد.
  - **تصميم موحّد ومبهر (`_renderUnifiedAxisLadder` بدون أي `fillRect`/`strokeRect` على `fgCtx`):**
    - لوحات خلفية `Obsidian` مدمجة (`rgba(4,8,16,0.96)`) حول كل عنقود شارات متقاربة لإخفاء أرقام المحور المقصوصة جزئياً (`34.00`, `32.00`, `28.00`) مع إبقاء الأرقام البعيدة حادة تماماً.
    - خطوط ربط منحنية ناعمة (`S-Curve Bezier`) من السعر الحقيقي إلى الشارة المرتبة بدلاً من الخطوط القطرية الحادة.
    - شارات زجاجية متجانسة مع شريط لوني جانبي متوهج، وأرقام `tabular-nums`، ووسوم مصغرة ذكية (`T2`, `T1`, `E`, `SL`, `BE`, `P1`, `!`, `OP`) تُخفى تلقائياً في الأسعار العريضة `5` خانات على الموبايل الضيق.
    - تعطيل `axisLabelVisible` للنسخ المكررة من `alertLines` و`sessionRefPriceLine` (مع حفظ خطوطها وعناوينها) لتنضم لنفس السلم المرتب.
- **قاعدة منع التراجع `#26` (`Monotonic Unified Price-Axis Ladder`):**
  - يُمنع السماح لأي شارة ذات `price > livePrice` بالهبوط أسفل `livePriceY` أو لأي شارة ذات `price < livePrice` بالصعود أعلاه، ويُمنع فصل شارات النماذج الكلاسيكية أو التنبيهات أو خط افتتاح الجلسة عن `_solveUnifiedAxisLadder`، أو استخدام `fillRect`/`strokeRect` داخل `_renderUnifiedAxisLadder`، أو إعادة تفعيل `axisLabelVisible: true` على `alertLines` أو `sessionRefPriceLine`.
- **التحقق الشامل (`?v=26.15`):** اجتياز `7/7` حزم اختبار (`node -c`, `dynamic_audit_regression_test.js` `9/9` مع اختبار `CANA` `33.67 > 32.62 > 31.00 > 30.85 > 30.76 > 30.19 > 23.03` واختبار الضغط الشديد وإصلاح تاريخ `idxBars` المتغير لليوم الحالي، `chart_patterns_engine_test.js` `3/3`, `ui_ergonomics_audit.js` `9/9`, `pro_chart_upgrades_test.js` `6/6`, `mobile_ohlc_touch_test.js`, `e2e` `275/275`)، والفحص البصري في **نافذة كروم جديدة مخصصة ومغلقة تلقائياً** على `Honor Magic 8 Pro (427×933)` و`Desktop (1440×900)` لسيناريو `CANA` (`strictDesc: true`, `noCrossLive: true`, `overflowX: 0`, `consoleErrors: []`, `pageErrors: []`, وتأكيد اتصال `Younit Live 0ms`).

---

## 17. إبراز أقرب منطقة سيولة أعلى وأقرب منطقة أسفل الشمعة الحالية افتراضياً (`?v=26.16` — 2026-12-22)

- **1) السبب الجذري:**
  - كانت `drawLiquidityZonesOverlay` ترسم جميع مناطق السيولة (`L1..L5`) بنفس الشفافية الباهتة دون تمييز المنطقتين الأقرب للسعر الحي، ولا تُدرج شارة منتصفهما في سلم المحور الرأسي الموحّد، مما يصعّب قراءة أقرب دعم ومقاومة سيولية بلمحة سريعة.
  - كانت `_getOverlaySafeBox` تحجز عرض حاوية `#tvCanvasOverlay` كاملاً (`100%`) أعلى الشارت رغم قصر أسطر `#chartIndicatorsLegend`، فكانت تُسقط كبسولة المنطقة العلوية (`L2`) على اللابتوب (`1024×768`) والموبايل (`427×933`).
- **2) الحل الهندسي والبصري (`public/chart-engine.js`, `public/style.css`, `public/index.html`, `tests/dynamic_audit_regression_test.js`):**
  - إضافة دالة `_resolveNearestLiquidityZones(zones, refPrice)` لتحديد أقرب منطقة أعلى (`aboveIdx`) وأقرب منطقة أسفل (`belowIdx`) الشمعة الحالية، مع التعامل الدقيق مع القمم/القيعان الجديدة (`-1`) والمناطق المحيطة بالسعر الحالي (`HIGH -> above`, `LOW -> below` بمسافة `0` دون شغل الخانتين معاً).
  - إضافة إعداد `highlightMode: 'Nearest'` افتراضياً في `defaultIndicatorSettings.vip_liquidity` و`getIndicatorSettings` وقائمة اختيار `indSetLiqHighlightMode` داخل `#indicatorSettingsModal` (مع خيار `All` لمن يريد إظهار جميع المناطق بنفس الوضوح).
  - في `drawLiquidityZonesOverlay`: رسم المناطق الثانوية أولاً على `bgCtx` بنفس الشفافية الباهتة المعتادة تماماً، ثم إبراز أقرب أعلى وأقرب أسفل (أو المنطقة المميزة بـ `hover`/`focus`) بتعبئة أوضح وشريط ارتكاز جانبي `3px` وحدود مشبعة (الحد المواجه للسعر `1.55px`) وامتداد أفقي متقطع خفيف لليمين حتى `maxPlotX - 2` على `bgCtx` (`0` نصوص على `bgCtx` و`0 fillRect` على `fgCtx`)، مع منح الأولوية لكبسولتي `Δ` الواضحتين (`L1 ↓` / `L2 ↑`) وإدراج شارتَي منتصفهما في `_solveUnifiedAxisLadder` (`kind: 'liq'`, `priority: 3.5`) لتُرتبا تنازلياً حول `#livePriceScaleBadge`.
  - إضافة `_getOverlaySafeRects` لحماية `#lwOhlcBar` وكل سطر فعلي في `#chartIndicatorsLegend` بحجمه الحقيقي فقط واستعادة الفراغ الأيمن الصافي لظهور كبسولة المنطقة العلوية على اللابتوب والموبايل دون أي تداخل.
  - تحديث `updateOverlaysHud` و`public/style.css` بمتغيرات `:root` فقط (`tokens.css` ومعايير `Hallmark`) لوسم البطاقتين البارزتين بـ `أقرب أعلى` / `أقرب أسفل` (`.coh-chip.is-nearest`) وتهدئة البطاقات الثانوية (`.coh-chip.is-secondary-liq`, `opacity: 0.68` تعود `1` عند التمرير/التركيز) مع الاحتفاظ التام بـ `100%` من البيانات.
- **قاعدة منع التراجع `#27` (`Nearest Above/Below Liquidity Focus` & `Tight Legend Safe Rects`):**
  - يجب أن يبقى الوضع الافتراضي لمؤشر `vip_liquidity` هو `highlightMode: 'Nearest'` مع إبراز أقرب منطقة أعلى وأقرب منطقة أسفل الشمعة الحالية على `bgCtx` و`axisBadges` فقط وبقاء باقي المناطق باهتة (مع `0` نصوص على `bgCtx` و`0 fillRect` على `fgCtx`)، واستخدام `_getOverlaySafeRects` لقياس الأسطر الفعلية داخل `#chartIndicatorsLegend` دون حجب الفراغ الأيمن على الشاشات الضيقة.
- **التحقق الشامل (`?v=26.16`):** اجتياز `7/7` حزم اختبار (`syntax`, `dynamic_audit_regression_test.js` `9/9` متضمناً سيناريو `COMI` وATH وإحاطة السعر و`hover`، `chart_patterns_engine_test.js` `3/3`, `pro_chart_upgrades_test.js` `6/6`, `mobile_ohlc_touch_test.js`, `ui_ergonomics_audit.js` `9/9`, `e2e` `275/275`)، وفحص بصري عبر **نافذة كروم جديدة مخصصة ومغلقة تلقائياً** على `Desktop (1440×900)` و`hover` و`Laptop (1024×768)` و`Honor Magic 8 Pro (427×933, 3x)` مع ظهور كلتا الكبسولتين (`L1` و`L2`) وشارتَي المحور `L2 130.59` / `L1 124.49` حول `127.75 ▲` (`overflowX: 0`, `consoleErrors: []`, `pageErrors: []`).

---

## 18. تدقيق وإصلاح ماسح الفرص `Alpha Scanner` والمحرك الكمي المرتبط به (`?v=26.17` — 2026-12-22)

- **1) الأخطاء الجذرية المكتشفة والمصلَحة (`engine/quant.js`, `server.js`, `public/app.js`, `public/index.html`):**
  - **تعطل كاش `QUANT_MEMO_CACHE` بالكامل في التشغيل الحي (`engine/quant.js`):** كانت `evaluateStockUnified` تمرّر دائماً `factorWeights: LearnerStore.getWeights()` (كائن غير فارغ دائماً) بينما كان شرط الكاش يفحص `!factorWeights`؛ أُضيفت بصمة `weightsSig` داخل `memoSig` وأُزيل `!factorWeights` مع الحفاظ على عزل الأوزان والنسخ العميق `cloneQuantResult`.
  - **نافذة زمنية خاطئة للجبل الجليدي `Iceberg` (`engine/quant.js`):** كانت `analyzeOrderBookL2V2` تجمع كامل صفقات اليوم (`6,000` صفقة) دون تقييد بزمن اللقطة السابقة `prevSnap.t` مما يُطلق `SELL_ICE` (`-10`) أو `BUY_ICE` (`+3`) كاذباً؛ أُضيفت `isInSnapWindow` (`>= prevSnapTs - 5000ms` مع تطبيع توقيت حالا وتوافق خلفي عند غياب `prevSnap.t`).
  - **دعم `isBboOnly` الآمن من `Younit L1` (`server.js`, `engine/quant.js`):** بناء معاينة `L1` خفيفة من `yQuote.bestBid`/`bestAsk` عند غياب دفتر `Halan` لتفعيل حارس `Spread > 0.60%` داخل `Gate 1` دون تشويه `nearBidRatio` أو `maxBidWall`/`maxAskWall` أو `liquidityVacuum` أو `microSkewPct` أو `iceberg`.
  - **جلب صفقات غير مفرزة وإسقاط `TVLiveStream` وتسريب مؤقتات (`server.js`):** استبدال قراءة `yBuf.trades` الخام بـ `YounitEngine._getSortedTrades(yBuf)` (لتفريغ `_snapPending` والفرز ومعايرة `tick`)، وتمرير `tvQuoteLive` (`price`/`volume`/`changePct`) ضمن `stockMeta` كبديل ثالث للأسهم غير المشتركة في `Younit`، وتنظيف مؤقت `Promise.race` بـ `clearTimeout`.
  - **اختناق التزامن وتغطية الرموز وحساب القطاعات (`server.js`):** ترقية `runBoundedConcurrency` إلى `Worker Pool` حقيقي، خفض تزامن `/api/ai/alpha-scanner` إلى `4` لإبقاء مقبسين (`2/6`) من `TV_WS_SEMAPHORE` متاحين دوماً لشارت المستخدم، حساب متوسطات جميع القطاعات مرة واحدة عبر `computeAllLiveSectorChanges()`، تقديم الصفقات النشطة المفتوحة (`TrackRecordStore.getAllActiveSignals()`) أولاً مع استكمال حتى `25` سهماً (بدلاً من `< 15`) وتصفية المؤشرات عبر `isIndexSymbol`/`isGlobalOrForexSymbol`، وإعادة `lastForceAt = 0` عند فشل `?force=1` مع إضافة `activeSignalsCount` و`scanDurationMs`.
  - **إصلاحات واجهة نافذة `Alpha Scanner` (`public/app.js`):** استبدال تسمية `هدف T+0:` الثابتة بتسمية مطابقة للتسوية الفعلية (`T+0`/`T+1`/`T+2`)، إصلاح عزل `dir="rtl"` للشارة العربية ومنع إظهار `VWAP 0%` عند غياب البصمة، تلوين التقييمات المرفوضة من `Gate 1` باللون الذهبي بدلاً من الأخضر المضلل، إضافة شارة `صفقة مفتوحة`، ومنع إعادة المحاولة المزدوجة بعد انتهاء المهلة (`18s`).
- **قاعدة منع التراجع `#28` (`Alpha Scanner Live Memo`, `isBboOnly` Safety, `Worker Pool 4/6` & Settlement Labels):**
  - يُمنع إعادة `!factorWeights` إلى شروط `QUANT_MEMO_CACHE` أو تجاهل `prevSnap.t` في `Iceberg` أو استخدام `yBuf.trades` الخام داخل `evaluateStockUnified` بدلاً من `_getSortedTrades` أو استهلاك كافة مقابس `TV_WS_SEMAPHORE` الـ `6` في `alpha-scanner` أو طباعة `T+0` ثابتة لأسهم `T+1`/`T+2` داخل واجهة الماسح.
- **التحقق الشامل (`?v=26.17`):** اجتياز `8/8` حزم اختبار (`syntax`, `dynamic_audit_regression_test.js` `9/9` مع فحوصات كاش الأوزان و`isBboOnly` و`iceberg` وتصفية المؤشرات وتسمية `T+0`, `v2_ultimate_upgrade_test.js`, `render_stability_and_high_volume_test.js`, `trades_matching_test.js` + `younit_hybrid_test.js`, `ui_ergonomics_audit.js` `9/9`, `phase2_test.js` + `phase3_test.js`, `e2e` `275/275`)، وفحص بصري داخل **نافذة كروم جديدة مخصصة ومغلقة تلقائياً** على `Desktop (1440×900)` و`Honor Magic 8 Pro (427×933, 3x)` لسيناريوهات `COMI T+0` المفتوحة و`ORWE T+2` المعتمدة و`FWRY` المرفوضة من `Gate 1` (`overflowX: 0`, `consoleErrors: []`, `pageErrors: []`).

---

## 19. التحسينات المثبتة باختبارات `A/B` وترتيب وتبسيط `Alpha Scanner` (`?v=26.18` — 2026-12-22)

- **1) ما تم اعتماده بالدليل الرقمي القاطع:**
  - **`postmortemRiskFlag` عند غياب `orderFlow` (`server.js`):** أثبت الباكتيست السنوي الأعمى (`2,440` جلسة سهم / `10` أسهم × عام) أن اشتراط قياس فعلي لتدفق الأوامر (`hasOrderFlow = rawFillRate != null && Number.isFinite(Number(rawFillRate))`) بدلاً من افتراض `null -> 0% < 60%` يحسّن جميع المقاييس الأربعة معاً:
    - `WinRate`: `57.7%` ⬅️ **`58.8%`** (`+1.1%`) | `ProfitFactor`: `1.42` ⬅️ **`1.49`** (`+0.07`)
    - `NetSumPct`: `+57.01%` ⬅️ **`+64.68%`** (`+7.67%`) | `AvgMaxDD`: `8.59%` ⬅️ **`7.99%`** (`-0.60%`؛ `GBCO`: `-21.40%` ⬅️ `-13.73%`، `DD 24.41%` ⬅️ `18.43%`).
    - يبقى حارس `postmortemRiskFlag` فعّالاً `100%` عند وجود `orderFlow` فعلي (`fillRatePct < 60 && rvol < 1.25`).
  - **إعادة ترتيب `Alpha Scanner` (`server.js`):** `(2)` فرص جديدة معتمدة (`gate1.passed && !activeSignal`) أولاً ← `(1)` صفقات مفتوحة ثانياً ← `(0)` مرفوضة/مراقبة ثالثاً (ثم تنازلياً بـ `score`) لمنع دفن فرص جديدة قوية تحت صفقات مفتوحة متراجعة.
  - **واجهة تصفية هادئة بدون زحمة (`public/index.html`, `public/app.js`, `public/style.css`):** شريط تصفية واحد محلي (`0ms`, صفر طلبات خادم): `الكل` / `مؤهل` / `T+0` / `مفتوح` + مؤشر هادئ للعدد وزمن المسح (`3/3 | 1.4s`) بمتغيرات `:root` فقط (`tokens.css` ومعايير `Hallmark`).
- **2) ما تم رفضه عمداً التزاماً بقاعدة عدم التعديل بلا إثبات تحسن:**
  - **معادلة `OFI` (`top 3` مقابل `fullBook`):** على `31` جلسة سهم حقيقية (`50` انتقال سعري في `data/sessions/*.json`) تفوّق `fullBook + Microprice` (`69.23%`, `9/13`) على `L1` (`44.44%`, `4/9`)، كما أن الأرشيف لا يخزن `topBids[0..2]`؛ أُبقيت المعادلة الحالية دون تغيير.
  - **`getExpectedVolumeShare` (`10:00–10:04`):** ملفات `data/audit/*_tape.json` فارغة (`0` صفقات) ودخول `T+0` محظور قبل `10:05` في `Gate 1`، فلم يُجرَ تعديل بلا بيانات قياس حقيقية.
  - **موسّع قائمة الـ `25`:** تطابق **`25/25`** (`100%`) بين `StockDnaStore.getTopLiquidSymbols(25)` وأعلى `25` سهماً بآخر `20` جلسة في الأرشيف؛ أُبقيت القائمة بسيطة كما هي.
- **حالة السيرفر:** تم تفعيل نشر **`?v=26.18`** على `Render` السحابي بعد موافقة المستخدم (مع تفضيل تجنّب إعادة التشغيل المتكررة أثناء التطوير والاختبارات المتتابعة).
- **التحقق الشامل (`?v=26.18`):** اجتياز `6/6` حزم اختبار (`syntax`, `dynamic_audit_regression_test.js` `9/9`, `v2_ultimate_upgrade_test.js`, `ui_ergonomics_audit.js` `9/9`, `phase2_test.js` + `phase3_test.js`, `e2e` `275/275`)، وفحص بصري داخل **نافذة كروم جديدة مخصصة ومغلقة تلقائياً** على `Desktop (1440×900)` و`Honor Magic 8 Pro (427×933, 3x)` (`counts: { all:3, qualified:1, qualifiedFirst:'ORWE', t0:1, active:1 }`, `meta: '3/3 | 1.4s'`, `overflowX: 0`, `consoleErrors: []`, `pageErrors: []`).
