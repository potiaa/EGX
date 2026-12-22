# حالة مزامنة المشروع والتحديثات الأخيرة (Project Sync Status)

**تاريخ آخر تحديث:** 22 ديسمبر 2026  
**المستودع الرئيسي:** `https://github.com/potiaa/EGX.git` (Branch: `main` — محدث بنسخة `?v=26.18` بتحسين `postmortemRiskFlag` المثبت سنوياً وترتيب وتبسيط `Alpha Scanner`، مرفوع بـ `[skip render]` لحفظ حالة السيرفر، مبنياً على `?v=26.17` + `?v=26.16` + `?v=26.15` + `?v=26.14` + `?v=26.13` + `?v=26.12` + `?v=26.11` + `992d69b` / `?v=26.10` + `v2_ultimate` `94a864e`)  
**المسار الفعلي المعتمد:** `C:\Users\cavo center\Desktop\REA` (ممنوع استخدام OneDrive نهائياً)  
**النسخة الاحتياطية للاسترجاع للخوارزمية القديمة (`v1`):** `C:\Users\cavo center\Desktop\REA\backups\v1_algorithm_backup` (`BACKUP_MANIFEST.json` + `track_record_before_reset.json` — خارج `GitHub`) | **نسخ المشروع الكبرى:** `C:\Users\cavo center\Desktop\REA_Backups` (`REA_Backup_2026-12-20_f200fe9.zip` — `58.56 MB` / `2,284` ملفاً)  
**المرجع التاريخي والهندسي الكامل:** [`PLATFORM_HANDOFF_HISTORY.md`](file:///C:/Users/cavo%20center/Desktop/REA/PLATFORM_HANDOFF_HISTORY.md) | **قواعد الاستمرارية:** [`AGENTS.md`](file:///C:/Users/cavo%20center/Desktop/REA/AGENTS.md) | **ملف الإعداد العام:** [`GEMINI.md`](file:///C:/Users/cavo%20center/Desktop/REA/GEMINI.md) | **قائمة متابعة المراجعة:** [`AUDIT_FIX_CHECKLIST.md`](file:///C:/Users/cavo%20center/Desktop/REA/AUDIT_FIX_CHECKLIST.md)

---

## 1. ملخص الحالة الراهنة للمنصة (Current Production Baseline)

1. **البث الهجين والسيولة الكلية الحية (`Younit Live 0ms` + `Halan V39` + `TradingView WebSocket`):**
   - اتصال `Lightstreamer` ببث السوق (`mk1`)، والمؤشرات (`ix3` / `ix70`)، والأسهم (`sy` / `ts`) بسقف `MAX_TRADES_BUFFER = 6000` وحماية اشتراكات إعادة الاتصال.
   - مسح احتياطي مجمّع عبر `WebSocket` (`fetchEgxMarketSnapshotViaWs` على `wss://data.tradingview.com`) لحساب كامل أسعار الأسهم والسيولة الكلية (`~9.00 مليار ج.م` و`243+` سهماً نشطاً) على خادم `Render` السحابي حتى عند حظر طلبات `HTTP Scanner` أو تعطل `mk1`، مع تصفير يومي تلقائي ومنع المجاميع الجزئية للـ Watchlist من طمس سيولة السوق.
   - تحويل تلقائي فوري (`0ms Failover`) إلى محرك `Halan V39` مع حارس مهلة `SSE` وتوحيد التوقيت عبر `evaluateStockUnified`.

2. **القاموس المحلي الموحد (`data/younit_market_stocks.json`):**
   - يضم **`545` سهماً وورقة مالية** مكتملة الأسماء العربية (`nameAr`) والقطاعات والـ `ISIN` بنسبة `100%`، مع دمج الأسعار اللحظية عبر `getMergedWatchlistStock` وربط مؤشرَي `EGX 30` و`EGX 70` من `YounitEngine`.

3. **الذكاء الاصطناعي وبوابة `Coarena Model API` (`engine/aiAnalyst.js`):**
   - النماذج المجانية النشطة: `gpt-6-luna` (`max_tokens: 4096`)، `gemini-3-8-flash`، و`deepseek-v4-1-flash-1017`، يليها `Google Gemini API` ثم المحرك الكمي المحلي.
   - تقييم الردود الحي عبر `/api/ai/feedback` -> `https://coarena.ai/api/v1/feedback` بمعرّفات `req_` وترويسة المصادقة.

4. **الأمان والحصانة السحابية (التزام `08c4110`):**
   - توكن جلسة مشفر بـ `HMAC-SHA256` (`egx2.<expMs>.<nonce>.<sig>`) بصلاحية `30` يوماً ومقارنة ثابتة الزمن (`crypto.timingSafeEqual`).
   - قفل أتمتة الجلسات `Fail-Closed` عبر ترويسة `x-cron-secret` حصراً في الإنتاج، ومنع تزوير `X-Forwarded-For` على بروكسي `Render`.
   - حماية مسارات `/api/export-candles`، `/api/ai/token-health`، `/api/ai/quant-analysis`، و`/api/ai/alpha-scanner` بالمصادقة ومعدل الطلبات، مع ترويسة `Content-Security-Policy (CSP)` وبصمة `SRI (SHA-384)` لمكتبة `lightweight-charts@4.1.3`.

5. **الدقة الكمية، تجربة الموبايل (`Honor Magic 8 Pro 427×933`)، والشارت الاحترافي:**
   - إزاحة سحابة `Ichimoku` (`+26` شمعة)، `VIP RVOL` متحرك لـ `20` شمعة، `VIP RS vs EGX30` معاير بيوم الجلسة، `Volume Profile` عامل على فريم `SESSION`، وإصلاح `calcRSI` عند `avgLoss === 0`.
   - معايرة `nearLimitUp` لأسهم `10%` و`20%`، وإضافة حسابات المخاطرة الصافية بعد العمولة (`0.55%`) في `calculatePositionSize`، وتوحيد إغلاق الصفقات (`TP2/SL/CLOSED`) في `StockDnaStore`.
   - عرض `الكل` افتراضياً في دفتر الأوامر والتنفيذات (`6000` أولاً ثم `150` + `Lazy Scroll`)، خط السعر الشعري الرفيع `0.75px`، التحديث الموضعي لصفوف المفضلة (`in-place`)، شريط السعر العائم بالموبايل عبر `IntersectionObserver`، تمكين التكبير اليدوي، وتفعيل رادار التلاعب `#spoofMeterCard` تلقائياً عند توفر بيانات التدفق.

6. **التغذية التاريخية وبصمة السهم متعددة الفريمات (`D + 15m + 5m`) ومسح الفرص الفائق (`Alpha Scanner`):**
   - تغذية الأرشيف اليومي عبر `scripts/sync_historical_and_dna.js` حتى آخر جلسة مسجلة (`2026-12-03` بتحديث `210` ملفاً و`+2,997` شمعة يومية، وربطه حياً عبر `engine/historicalStore.js` بذاكرة `LRU <= 25`).
   - إعادة بناء `data/stock_dna.json` لـ **`309` أسهماً** (`470.8 KB`) تشمل **`242` سهماً** بفريمات `D + 15m + 5m` (`304` بمتوسط حجم و`227` بنسبة احترام `VWAP`)، مع استهلاك فعلي كامل لكل مقياس جديد داخل `engine/quant.js` (معايرة `RVOL` بالمنحنى الزمني `volumeCurveByHour` وإشارات `dnaSignals`) و`/api/ai/alpha-scanner` و`engine/aiAnalyst.js` ونافذة بصمة السهم في الواجهة.
   - إصلاح تأخر توقيت صفقات `Younit Live` بساعتين ومنع قفز صفقات الصباح مساءً (`+86400s`) مع الترتيب الحتمي `compareTradesDesc` ومتابعة `onEndOfSnapshot`، وإنشاء قناة البث الفوري `SSE` (`/api/realtime/stream`) + تدفئة ومطابقة عمق السوق `reconcileDepthPayload` ودقة `3` خانات لأسهم القروش (`?v=26.2`)، بجانب تسريع `/api/ai/alpha-scanner` وإصلاح تلميح القطاعات `#sectorHeatmapTooltip` وتنقل الموبايل.
   - منع التجمّد في الأسهم عالية السيولة وتخفيف الحمل على `Render`: عزل لقطة `Lightstreamer COMMAND` (`update.isSnapshot()`) بتجميع `O(1)` ومنع عاصفة الـ `10,000` حدث مع تثبيت الحد الصارم `<= 6000` وإطلاق `onSnapshot` مرة واحدة، وتجميع رشقات `SSE` (`trades_batch 40ms`) + إطار الرسم `requestAnimationFrame`، واستبدال اشتراكات الـ `Watchlist` الكاملة بـ `subscribeMarketQuotes` الخفيف، وترحيل `orderFlowOnly` بالخلفية (`2500ms`)، وتسريع `analyzeTapeMicrostructure` وحساب `IEP` من `aggBids/aggAsks` و`HistoricalStore` الفوري في `/api/candles` وتوزيع مقابس الشبكة (`?v=26.3`).
   - تحويل رسم الصفقة على الشارت (`engine/quant.js` + `drawVipOverlays` / `setTradeSetupOverlay` في `public/chart-engine.js`) إلى **التصميم الهجين**: البداية الفعلية عند شمعة صدور التوصية (`sigIdx = length - 1`) مع منارة `▲` أسفل الذيل + خطوط بتلاشي ذكي (`24%`) فوق الشموع + مدرج العائد/المخاطرة الرأسي في الهامش الفارغ يمين الشموع وحالة `SL→BE` / `TP1 ✓` الحية (`?v=26.8`).
   - إخفاء شريط `#spoofMeterCard` من بطاقة عمق السوق وتوسيع `.depth-table-wrapper` لتعويض مساحته بسطور أوامر إضافية على الكمبيوتر (`flex: 1 1 auto`) والموبايل `Honor Magic 8 Pro` (`310px` / `max-height: 235px`, `?v=26.5`).
   - إصلاح ظهور أفضل أمر فقط (`BBO`) في الأسهم الجديدة وتطوير **دفتر الأوامر الهجين الفائق (`Younit L1 + Halan L2..Ln`)**: إعطاء أولوية `WatchlistAutoTracker` لدفتر الأوامر (`orderFlowOnly` `120s` + `BATCH_SIZE=1`)، رفع مهلة `get_active_orders` إلى `15000ms`، بث معاينة `YOUNIT_L1_PREVIEW` في `0ms` على `SSE` ثم الدفع اللحظي الكامل وتحديث `L1` من `Younit` كل `150ms` فوق كامل مستويات `Halan` مع حارس `<0.85x` و`6` محاولات استرداد بالواجهة (`?v=26.7`).

7. **حالة الاختبارات والاعتماد الآلي (`100% Pass`):**
   - `tests/v2_ultimate_upgrade_test.js` و`tests/blind_1y_benchmark.js` (القياس السنوي الأعمى أمام [`data/audit/blind_1y_baseline.json`](file:///C:/Users/cavo%20center/Desktop/REA/data/audit/blind_1y_baseline.json)): **`60.9%` نسبة نجاح، `1.65` معامل ربح، `+94.52%` صافي عوائد، `+18.9%` لحساب `100k` (`118,900` ج.م)، `7.36%` متوسط أقصى تراجع، `9/10` أسهم رابحة**.
   - `tests/dynamic_audit_regression_test.js` (`9/9` عقود ديناميكية قابلة لإعادة الاستخدام)، `tests/chart_patterns_engine_test.js` (`3/3` لأنماط الشموع والكلاسيكية والمستهدفات)، `tests/ui_ergonomics_audit.js` (`9/9`)، `tests/e2e/runner.js` (`275/275`).
   - الحزم المرجعية: `phase1..4`، `v5_verification_test.js`، `mandatory_12_suite.js`، `comprehensive_audit_verification.js` (`8/8`)، `trades_matching_test.js`، `younit_hybrid_test.js`، `stock_dna_upgrades_test.js`، `pro_chart_upgrades_test.js` (`6/6`)، `mobile_ohlc_touch_test.js`، و`render_stability_and_high_volume_test.js`.

8. **منظومة التوصيات وإدارة الصفقات المطورة `v2_ultimate` وتليجرام (`94a864e` — 10 ديسمبر 2026):**
   - **عمق السوق المطور `L2 V2` (`engine/quant.js`):** `Stoikov 3-Level Microprice` + اقتراح الدخول المعلق `suggestedLimitEntry`، `Multi-Level OFI`، كاشف الجبل الجليدي `Bookmap Iceberg`، وسمّية التدفق `VisualHFT VPIN`، مع تسعير `SL/TP` بالـ `Daily ATR` وجذر أيام التسوية (`T0 0.88x` / `T1 0.92x` / `T2 1.02x`) وفلتر الجدران المؤسسية الذكية (`Smart Mega-Walls`) و`60D Volume Profile 70% VAH` و`Kaufman ER20` وحارس نزيف القطاع `sectorChangePct <= -0.90%` وفيتو `MVWAP + TTM Squeeze`.
   - **إدارة الصفقات والسيطرة على الصفقات المفتوحة (`engine/aiAnalyst.js`, `server.js`):** `Holly AI Profit-Save`، `Midpoint TP1 Lock`، `1.35x ATR Chandelier Runner`، تفعيل `earlyExitWarning` لقفل `65%` من الربح المفتوح، إشعار `LIVE_UPDATE (75%)`، الحاجز الزمني `20` جلسة (`TIME_STOP`)، ترقية الصفقات الموروثة تلقائياً عبر `hydrateV2SignalFields`، وأولوية المتابعة اللحظية لكل الصفقات المفتوحة في `WatchlistAutoTracker` و`/api/ai/session-pulse` و`YounitEngine.coreQuoteSymbols` مع تفعيل `Safe Half-Kelly` وسقف القطاع `35%`.
   - **بطاقات تليجرام البصرية وتصفير المغلقة (`engine/telegram.js`):** بطاقات مختصرة ووافية لكل أحداث الصفقة الـ `10` + نبض الصفقات المفتوحة `sendActiveTradesPulse`، وتصفير الصفقات المغلقة السابقة (`resetClosedSignals` + مسار `POST /api/ai/reset-closed-trades` + حارس `resetClosedBeforeMs`) مع إبقاء قاطع الخسارة مفعّلاً بالكامل `100%`.

9. **إزالة زحمة وتداخل الشارت + شريط الشارت العلوي للموبايل + إصلاحات الموبايل الشاملة (`?v=26.9` — 10 ديسمبر 2026):**
   - **نظام المحور النظيف مضاد التصادم (`public/chart-engine.js`):** إيقاف البطاقات المكررة على المحور الأيمن (`lastValueVisible: false` و`priceLineVisible: false` لمؤشرات الشارت الرئيسي و`volumeSeries`) و`axisLabelVisible: false` على `tradePriceLines`، واستبدالها بشارات زجاجية داكنة مصفوفة عبر مُحلِّل تصادم رأسي يحافظ على ترتيب `TP2 / TP1 / SL→BE / ENTRY` دون تقاطع أو تداخل مع `#livePriceScaleBadge`.
   - **شريط الشارت العلوي وتجربة الموبايل (`public/index.html`, `public/app.js`, `public/style.css`):** إظهار زر `ملء الشاشة #btnChartFullscreen` وقائمة `المزيد #tvMoreDropdownMenu` بالكامل داخل `427px` دون قص، وتصحيح وضع `100dvh` لملء الشاشة، ووضع `#mobileStickyTicker` عند `top: 76px` أسفل `.navbar`، وموازنة `#auctionIepRibbon`، وإزالة قص `.pro-trading-panel`، وتعريف `let isFetchingTrades = false;` لإزالة خطأ الكونسول (`0` أخطاء بعد تسجيل الدخول).

10. **معمارية الشارت ثلاثية الطبقات ومنع حجب الشموع (`?v=26.10` — 10 ديسمبر 2026):**
    - **الرسم الفعلي خلف الشموع (`public/chart-engine.js`, `public/style.css`, `public/index.html`):** ضبط `mainChart` بخلفية شفافة فوق `#chartBgWatermark` (`z=1`) وكانفاس `#chartBgOverlayCanvas` (`z=2`) بحيث تقف الشموع (`z=4`) واضحة تماماً أعلى `VIP Liquidity Zones`، `VIP Heat-Zones`، `VIP SMC`، و`Volume Profile` مع دعم كامل في `takeChartSnapshot()`.
    - **تطوير `VIP Liquidity Zones` والوضوح العام:** إزالة نصوص `Bull % / Bear %` من فوق الشموع وتقديمها في كبسولة زجاجية موحدة بالهامش الأيمن (`Δ` + `%` + شريط نسبة ثنائي) تتجنب شريط `OHLC` وشارات الصفقة، مع تنعيم الشبكة وألوان الحجم والكروس هير وتوسيع `.clt-flyout-menu` على الموبايل (`224px–310px`).

11. **إخفاء شريط التدفق بصرياً، تدقيق خوارزمية التوصيات، وتمركز الشارت عبر 8 فريمات (`?v=26.11` — 15 ديسمبر 2026):**
    - **إخفاء `#tapeFlowStatusStrip` دون كسر الوظائف (`public/index.html`, `public/style.css`):** تطبيق `hidden aria-hidden="true"` و`display: none !important` على الشريط مع بقاء `#tapeFlowStatus` وتحديثات `orderFlow` و`RVOL` عاملة بالكامل بالخلفية.
    - **تدقيق الخوارزمية وسجل الأداء (`engine/quant.js`, `engine/aiAnalyst.js`, `server.js`, `data/track_record.json`):** تقسيم حجمي دقيق لـ `VPIN` ضمن `[0, 1]`، وتطبيع توقيت صفقات `Halan` في `wallEvent`، وإضافة `syncCandlesWithInMemoryLiveData` وتمريرها لـ `session-pulse` و`alpha-scanner`، وإصلاح فتح شمعة اليوم بعد الفجوة الليلية، وبديل الشموع اليومية في `runQuantAnalysis`، وحارس `bestAsk`، وتفعيل `postmortemRiskFlag`، وإضافة `resolveCanonicalSignalTime` وإصلاح توقيت الـ 5 سجلات في `data/track_record.json`، وتوحيد إغلاق `evaluateEndOfDay`.
    - **تطابق شمعة التوصية والسعر (`public/chart-engine.js`):** بناء `resolveSignalStartCandle` مع `_cairoDateOnlyDtf` المعزول والتمييز الصارم بين `'1m'` و`'M'` وفحص ملامسة `ENTRY` ونقطة ارتكاز التقاطع ومنع زرع مثلث `▲` على البار `0` في الفريمات اللحظية للصفقات السابقة (قاعدة منع التراجع `#22`).

12. **محرك أنماط الشموع `Price Action` والنماذج الكلاسيكية + المستهدفات على الشارت (`?v=26.12` — 15 ديسمبر 2026):**
    - **محرك مستقل (`public/chart-patterns.js`):** `EGXPatternEngine` للكشف عن `20+` نمط شموع و`8` نماذج كلاسيكية (الرأس والكتفين والعكسي، الكوب والعروة، القمم/القيعان المزدوجة، المثلثات، الأوتاد، والأعلام) مع حساب خط العنق والمستهدف ونقطة الإلغاء على أي فريم مفتوح دون المساس بخوارزمية التوصيات الذكية.
    - **التكامل مع الشارت والواجهة (`public/chart-engine.js`, `public/index.html`, `public/style.css`, `public/app.js`):** مؤشران جديدان `vip_price_action` و`vip_chart_patterns` (`الكل (22)`، `VIP (12)`، وإعدادات كاملة + أزرار تبديل في قائمة المزيد)، مع رسم التظليل خلف الشموع (`bgCtx`) ومنع تداخل الكبسولات ووسم `OHLC` وإصلاح عرض قائمة المؤشرات (`320px`) وخطأ الفريم الأسبوعي `Value is null` (قاعدة منع التراجع `#23`).

13. **نوافذ المؤشرات، توحيد أسعار المؤشرات بدون كسور عشرية، وحماية ذيول الشمعة الحالية (`?v=26.13` — 15 ديسمبر 2026):**
    - **نوافذ وقوائم المؤشرات (`public/app.js`, `public/style.css`, `public/index.html`):** نقل `#tvIndDropdownMenu` إلى `document.body` في `positionIndicatorsDropdownMenu()` لتلافي قص `backdrop-filter` وإبقاؤها بـ `340px` داخل أي شاشة، وضبط `#indicatorsModal` و`#indicatorSettingsModal` (`94dvw`, `84dvh`, `z-index: 100002`, `flex-wrap`) على الديسكتوب وموبايل `Honor Magic 8 Pro 427×933`.
    - **توحيد المؤشرات المصرية بدون كسور وحماية الذيول (`server.js`, `public/app.js`, `public/chart-engine.js`):** توحيد `getLiveIndexQuote` و`/api/stocks` و`/api/market-summary` عبر `YounitEngine.indicesStats` أولاً ومزامنتها بالواجهة (`syncActiveIndexChartFromHighlightCards`)، وإلغاء الكسور العشرية للمؤشرات المصرية في المحور و`#livePriceScaleBadge` و`OHLC` والشارت مع الحفاظ التام على الذيول في `updateLiveTick` و`enrichCandlesWithHalanRealtime` (قاعدة منع التراجع `#24`).

14. **منع تغطية الشموع بالمؤشرات دون فقد أي معلومات (`?v=26.14` — 20 ديسمبر 2026):**
    - **محرك تجنّب الشموع الموحد (`public/chart-engine.js`):** بناء `_buildCandleObstacleMap` و`_findClearPillPos` وترتيب أولويات الرسم (النماذج الكلاسيكية ← السيولة ← أنماط الشموع ← `VP`/`Heat-Zones`/`SMC`/`Footprint`)، وإلغاء التثبيت القسري للكبسولات فوق آخر شموع، وفحص التصادم قبل رسم أسهم `Price Action`، وفصل العربي عن الأرقام لمنع تداخل `bidi` في كبسولات النماذج، ورفع `scaleMargins.top` على الموبايل إلى `0.16` مع إبقاء `bgCtx` خالياً من النصوص.
    - **شريط البيانات الخارجي المدمج (`public/index.html`, `public/style.css`):** إضافة `#chartOverlaysHud` أسفل الشارت مباشرةً بمتغيرات `tokens.css` ومعايير `Hallmark` لحفظ 100% من تفاصيل النماذج (`P1`/`P2`) والسيولة (`L1`..`Δ` والنسبة والمدى) وأنماط الشموع (`PA`) و`VP`/`Heat-Zones`/`SMC`/`Footprint` مع دعم الطي والتمييز التفاعلي على الشارت (قاعدة منع التراجع `#25`).
    - **التحقق الحي:** `7/7` حزم اختبار (`chart_patterns_engine_test` `3/3`, `dynamic_audit_regression_test` `9/9`, `ui_ergonomics_audit` `9/9`, `pro_chart_upgrades_test` `6/6`, `mobile_ohlc_touch_test`, `e2e` `275/275`) وفحص كروم المخصص (`candleOverlaps: 0`, `pairOverlaps: 0`, `overflowX: 0`, `0` أخطاء JS).
    - **تدوير مفتاح `Younit` والنسخة الاحتياطية (`v26.14` — `f200fe9`):** تجديد مفتاح `Younit` (`EgxApi6`) والتحقق من مصادقته (`tokenValid: true`) محلياً وفي خزنة `Render` السحابية تلقائياً؛ وحفظ نسخة احتياطية كاملة ومفحوصة في `C:\Users\cavo center\Desktop\REA_Backups\REA_Backup_2026-12-20_f200fe9.zip` (`58.56 MB` / `2,284` ملفاً / `SKIPPED=0`).

15. **سلم محور الأسعار الرأسي الموحّد والمرتب سعرياً (`?v=26.15` — 20 ديسمبر 2026):**
    - **مُحلّل الترتيب المقسّم حول السعر الحي (`public/chart-engine.js`, `public/style.css`, `public/index.html`):** `_packMonotonicPartition` و`_solveUnifiedAxisLadder` و`_renderUnifiedAxisLadder` لتوحيد وترتيب جميع شارات المحور (`T2`/`T1`/`E`/`SL`/`BE`, `P1`.., `!`, `OP`) تنازلياً حول `#livePriceScaleBadge` دون أي انقلاب سعري أو تصادم أو تسرب أرقام مقصوصة، مع لوحات `Obsidian` وروابط `S-Curve Bezier` ووسوم مصغرة تكيفية (قاعدة منع التراجع `#26`).
    - **التحقق:** `7/7` حزم اختبار (`dynamic_audit_regression_test` `9/9`, `e2e` `275/275`) وفحص كروم المخصص (`strictDesc: true`, `noCrossLive: true`, `overflowX: 0`, `0` أخطاء JS).

16. **إبراز أقرب منطقتي سيولة أعلى وأسفل الشمعة الحالية افتراضياً (`?v=26.16` — 22 ديسمبر 2026):**
    - **التركيز الافتراضي الذكي (`public/chart-engine.js`, `public/style.css`, `public/index.html`):** `_resolveNearestLiquidityZones` و`highlightMode: 'Nearest'` (مع خيار `All` داخل `#indicatorSettingsModal`) لإبراز أقرب منطقة أعلى وأقرب منطقة أسفل السعر الحي بوضوح تام (تعبئة أوضح، شريط ارتكاز `3px`، امتداد أفقي متقطع حتى المحور على `bgCtx`، كبسولتي `Δ` واضحتين، وشارتي محور `kind: 'liq'` داخل `_solveUnifiedAxisLadder`) مع بقاء باقي المناطق بالشكل الباهت دون تغيير، وإضافة `_getOverlaySafeRects` لقياس الأسطر الفعلية داخل `#chartIndicatorsLegend` واستعادة الفراغ الأيمن لظهور الكبسولة العلوية على اللابتوب والموبايل، وتمييز بطاقتَي `أقرب أعلى`/`أقرب أسفل` داخل `#chartOverlaysHud` بمتغيرات `tokens.css` (قاعدة منع التراجع `#27`).
    - **التحقق:** `7/7` حزم اختبار (`dynamic_audit_regression_test` `9/9`, `chart_patterns_engine_test` `3/3`, `pro_chart_upgrades_test` `6/6`, `ui_ergonomics_audit` `9/9`, `mobile_ohlc_touch_test`, `e2e` `275/275`) وفحص كروم المخصص (`1440×900`, `hover`, `1024×768`, `Honor Magic 8 Pro 427×933 3x`, `overflowX: 0`, `0` أخطاء JS).

17. **تدقيق وإصلاح ماسح الفرص `Alpha Scanner` والمحرك الكمي المرتبط (`?v=26.17` — 22 ديسمبر 2026):**
    - **الخادم والمحرك الكمي والواجهة (`engine/quant.js`, `server.js`, `public/app.js`, `public/index.html`):** تفعيل `QUANT_MEMO_CACHE` فعلياً مع بصمة `weightsSig`، تقييد `iceberg` بنافذة `prevSnap.t`، دعم `isBboOnly` الآمن من `Younit L1` لحارس `Spread` دون تشويه العمق، استخدام `YounitEngine._getSortedTrades`، تمرير `TVLiveStream` في `stockMeta`، ترقية `runBoundedConcurrency` إلى `Worker Pool` بتزامن `4` لإبقاء مقبسين حُرّين لشارت المستخدم، `computeAllLiveSectorChanges()` لمرة واحدة، أولوية الصفقات المفتوحة وتصفية المؤشرات وتعبئة حتى `25` سهماً، وإصلاح تسميات `T+0`/`T+1`/`T+2` و`dir="rtl"` و`VWAP 0%` ولون رفض `Gate 1` ومنع تكرار مهلة `18s` (قاعدة منع التراجع `#28`).
    - **التحقق:** `8/8` حزم اختبار (`dynamic_audit_regression_test` `9/9`, `v2_ultimate_upgrade_test`, `render_stability_and_high_volume_test`, `trades_matching` + `younit_hybrid`, `ui_ergonomics_audit` `9/9`, `phase2` + `phase3`, `e2e` `275/275`) وفحص كروم المخصص لنافذة `Alpha Scanner` (`1440×900` و`Honor Magic 8 Pro 427×933 3x`, `overflowX: 0`, `0` أخطاء JS).

18. **التحسينات المثبتة باختبارات `A/B` وترتيب وتبسيط `Alpha Scanner` (`?v=26.18` — 22 ديسمبر 2026، مرفوع بـ `[skip render]`):**
    - **تحسين مُثبت رقمياً (`server.js`):** اشتراط `hasOrderFlow` في `postmortemRiskFlag` بدلاً من افتراض `null -> 0%` (`WR 57.7%->58.8%`, `PF 1.42->1.49`, `Net +57.01%->+64.68%`, `AvgMaxDD 8.59%->7.99%` عبر `2,440` جلسة سهم)، وإبقاء `OFI` (`fullBook + Microprice 69.23%`) و`getExpectedVolumeShare` وقائمة `Top-25` (`25/25` تطابق) كما هي لعدم إثبات تحسن عند تغييرها.
    - **الترتيب والتبسيط (`server.js`, `public/index.html`, `public/app.js`, `public/style.css`):** أولوية `(فرص جديدة معتمدة > صفقات مفتوحة > مرفوضة)`، وشريط تصفية محلي هادئ (`الكل`/`مؤهل`/`T+0`/`مفتوح` + `3/3 | 1.4s`) دون زحمة (`6/6` اختبارات، `e2e 275/275`, فحص كروم المخصص: `overflowX: 0`, `0` أخطاء JS).

---

## 2. أين يبدأ أي وكيل ذكي في محادثة جديدة؟
- يجب قراءة [`PLATFORM_HANDOFF_HISTORY.md`](file:///C:/Users/cavo%20center/Desktop/REA/PLATFORM_HANDOFF_HISTORY.md) و[`AGENTS.md`](file:///C:/Users/cavo%20center/Desktop/REA/AGENTS.md) و[`PROJECT_SYNC_STATUS.md`](file:///C:/Users/cavo%20center/Desktop/REA/PROJECT_SYNC_STATUS.md) أولاً قبل أي تعديل لمعرفة أسباب التصميم الحالية وتجنب أي تراجع (`Anti-Regression`).
- **قاعدة الاستمرارية الإلزامية:** بعد كل تعديل أو إصلاح أو ميزة أو تغذية بيانات مهمة، يتم توثيق السبب الجذري والملفات المعدلة وأرقام الالتزامات والاختبارات مباشرة في هذه الملفات الثلاثة لتبدأ أي محادثة جديدة من نفس النقطة دون أي فقد للسياق.

## 3. أوامر التشغيل والصيانة السريعة
- **تحديث البيانات التاريخية وبصمة السهم تدريجياً:** `node scripts/sync_historical_and_dna.js --mode=all --resume`
- **الاختبار الديناميكي الشامل:** `node tests/dynamic_audit_regression_test.js` (`9/9`)
- **اختبار تجربة المستخدم:** `node tests/ui_ergonomics_audit.js` (`9/9`)
- **الاختبار الشامل للمنصة:** `node tests/e2e/runner.js` (`275/275`)
