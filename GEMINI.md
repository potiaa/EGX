# تفضيلات المستخدم الدائمة (User Preferences)

- **المسارات واستبعاد مسار OneDrive نهائياً (Direct Desktop Path):** يُمنع منعاً باتاً ومطلقاً استخدام أو التعامل مع أي مسار يحتوي على OneDrive نهائياً لجميع المشاريع والمحادثات. يجب دائماً وبشكل مباشر استخدام مسار سطح المكتب الفعلي المباشر `C:\Users\cavo center\Desktop` ومجلد المشروع `C:\Users\cavo center\Desktop\REA` لجميع العمليات، التشغيل، الفحص، التعديل، والنسخ الاحتياطية دون أي استثناء.
- **اتجاه النص والتنسيق (RTL):** يجب أن تكون جميع الردود والتوضيحات موجهة ومنسقة دائماً من اليمين إلى اليسار (Right-to-Left - RTL) بالكامل لجميع المحادثات.
- **اللغة والتنسيق:** استخدام اللغة العربية الواضحة، وجعل بنية الإجابات متناسقة مع القراءة من اليمين إلى اليسار، مع وضع المصطلحات البرمجية والإنجليزية بدقة داخل أقواس أو رموز برمجية كود `code` لمنع تداخل الاتجاهات.
- **التحديثات والتفاعل اللحظي (عبر شريط الأدوات والتنفيذ toolSummary بدلاً من أسطر الشات):** يجب أن تظهر حالة التنفيذ التفاعلية حصرياً داخل شريط الأدوات (بجانب رمز الأداة 🔧) عبر كتابة وصف الأداة `toolSummary` وحالة التقدم `focus` **باللغة العربية الخالصة فقط دون إدخال أي كلمات إنجليزية في منتصف الجملة** (تُكتب الأسماء التقنية بالعربية مثل: `ريندر`، `جيت هاب`، `يونيت`، `حالا`، نحو: `فحص حالة السيرفر والمزامنة في ريندر`) لمنع انقسام النص وانعكاس ترتيبه داخل شريط العرض، مع الامتناع التام عن كتابة أسطر نصية عادية قبل كل أداة، وتقديم الرد النهائي المرتب والشامل بعد انتهاء التنفيذ مباشرة.
- **كفاءة وسرعة التنفيذ وتجنب التكرار (Execution Efficiency):** تجنب تكرار تشغيل الأوامر أو السكربتات الاختبارية الزائدة لتقليل وقت الاستجابة، وتنفيذ الفحص والاختبار بشكل مباشر وحاسم وسريع لتفادي أي تأخير غير مبرر في الرد.
- **ملخص شامل بعد كل مهمة (Post-Task Summary):** تقديم ملخص تفصيلي وواضح للسبب الجذري للمشكلة والحل الدقيق والتعديلات التي تمت بعد إتمام كل أمر ومهمة.
- **التوجيه الذكي للمهارات والأدوات (Smart Skill & Tool Selection):** مراجعة فهرس المهارات والأدوات المتاحة تلقائياً مع كل طلب أو مرحلة تفكير أو تعديل برمجي أو تصميمي، واختيار الأداة أو المهارة الأنسب للمهمة بدقة لضمان أعلى جودة في أسرع وقت ممكن.
- **معايير تصميم واجهات المستخدم (UI/UX):** عند تصميم أو إعادة تصميم أو تعديل أي عناصر واجهة مستخدم (UI/CSS/HTML) في مشروع EGX وأي مشروع، يجب دائماً وتلقائياً تنفيذ العمل عبر **مسار مهارة Hallmark الكامل** (قراءة `SKILL.md` و`references/redesign.md` عند التعديل، والالتزام بقواعد الأساس `The Floor`، وتشغيل الفحص الآلي `sloplint` والتحقق البصري في المتصفح مع الحفاظ على التوافق عبر `Safe Redesign`).
- **جودة التنفيذ:** دائماً استخدم أفضل مهاراتك لتنفيذ الأمر المطلوب بدقة متناهية وليس أسهل طريقة لتنفيذه.
- **إدارة النسخ الاحتياطية (On-Demand Major Backups Only):** يُمنع تماماً إنشاء نسخ احتياطية تلقائية أو مجلدات نسخ احتياطي مع كل تعديل روتيني أو فرعي. وفقط بعد إتمام التعديلات أو المحطات الرئيسية الكبرى، يتم اقتراح عمل نسخة احتياطية على المستخدم أولاً ولا يتم تنفيذها إلا بعد موافقته.
- **التصميم التخيلي:** إذا كان الأمر متعلقاً بتصميم أو إعادة تصميم أو تعديل تصميم، اعرض عليّ إذا كنت تحتاج لعرض صور تخيلية للتصميمات قبل تنفيذها.
- **الفحص الإرجونومي والمادي الإلزامي للواجهة بعد كل تعديل (Mandatory Post-Modification Physical UI & Ergonomic Audit):** يُلزم النظام دائماً وحتماً بعد أي تعديل كودي أو تصميمي بإجراء فحص مزدوج إلزامي لا يقتصر على اختبارات المنطق البرمجي (Logical Tests)، بل يشمل اختبارات التفاعل البصري والإرجونوميا المادية (Tier 5 و tests/ui_ergonomics_audit.js): قياس المسافات الرأسية والأفقية للقوائم المنسدلة والنوافذ (Vertical Gap <= 2px & Flush Alignment)، التحقق من وجود جسور الـ Hover (Hover Bridge ::before) لمنع انقطاع الفأرة، التأكد من خلو الحاويات من أي قص بصري أو Overflow Trap على الموبايل والكمبيوتر، وتأكيد القياسات وتجربة حركة المؤشر الحقيقية عبر Chrome DevTools وتضمين هذه القياسات المادية في التقرير النهائي بعد كل مهمة.
- **إدارة نافذة متصفح كروم أثناء الفحص (Dedicated Chrome Window & Auto-Close):** عند الحاجة للفحص البصري أو التفاعلي بواسطة متصفح Google Chrome على جهاز المستخدم، يجب دائماً فتح نافذة متصفح جديدة مخصصة ومستقلة للفحص (دون استخدام أو التأثير على نوافذ وتبويبات المستخدم المفتوحة)، وفور الانتهاء من الفحص يجب إغلاق تلك النافذة بالكامل تلقائياً.
- **الرفع التلقائي إلى GitHub وتحديث المنصة أونلاين (Auto-Commit, Push & Online Deploy):** بعد إتمام أي تعديل برمجي أو تصميمي في المشروع واجتياز التحقق، يجب دائماً وتلقائياً عمل `git add` و`git commit` و`git push origin main` لرفع كل الملفات المعدلة إلى مستودع `GitHub` وتحديث المنصة أونلاين على `Render` فوراً دون انتظار طلب منفصل (مع الالتزام التام بعدم رفع أي ملفات مفاتيح أو أسرار مثل `.env` و`halan_token.json` و`younit_config.json`).

---

# الحالة المعمارية والتشغيلية الراهنة للمشروع (Current System Baseline)

تم تثبيت وتوثيق هذا الوضع ليكون المرجع الأساسي والدائم لأي تعديل أو استفسار قادم:

1. **الاستضافة المزدوجة (Dual Hosting Architecture):**
   - **محلياً (Desktop Local):** السيرفر يعمل على المنفذ `3000` (`http://localhost:3000`) من المسار الفعلي `C:\Users\cavo center\Desktop\REA`.
   - **سحابياً (Render Cloud):** السيرفر منشور على الخطة المجانية (`Free Tier 512MB RAM`) برابط دائم (`egx-vuyy.onrender.com`) عبر `render.yaml`، مع حماية أوامر النظام لتعمل على بيئات `Linux` و `Windows` بدون أخطاء.

2. **الأتمتة التامة بدون فتح واجهة (Headless Session Automation):**
   - **المواعيد المعتمدة رسمياً في البورصة المصرية (Africa/Cairo صيفاً وشتاءً):** الجلسة الافتتاحية (Pre-Open) `09:00 – 10:00` ص، التداول المستمر الفعلي `10:00 ص – 02:15 م` (`14:15`)، وجلسة مزاد الإغلاق `02:15 – 02:30 م` (`14:15 – 14:30`).
   - سير عمل مؤتمت بالكامل عبر **GitHub Actions** (`.github/workflows/egx-session.yml`) من الأحد إلى الخميس:
     - `08:55 – 09:50 ص`: تهيئة ما قبل الافتتاح وفحص صلاحية التوكن (`/api/ai/pre-session-init`).
     - `09:50 ص – 14:33 م` (كل ~14 دقيقة): نبضات الجلسة لمسح الأسهم النشطة وإدارة الصفقات (`/api/ai/session-pulse`).
     - `14:33 – 15:20 م`: أرشفة ختام الجلسة وحفظ بصمات الأسهم وسجل الأداء والتعلم التكيفي على GitHub (`/api/ai/post-session-archive`).
   - تنبيه ذاتي داخلي (`SelfPingManager`) أثناء ساعات التداول لمنع خمول سيرفر Render المجاني.

3. **حماية الذاكرة والـ Zero-Cost Persistence:**
   - إدارة الذاكرة بـ `MemoryRingBuffer` (100 لقطة لكل سهم) و `SessionRamStore` (35 سهماً نشطاً كحد أقصى مع تفريغ الأقدم) لضمان عدم تخطي حاجز 512MB RAM.
   - مزامنة سحابية مباشرة ومجانية مع مستودع GitHub عبر `GitHubSync` لحفظ ملفات الداتا بدون قواعد بيانات خارجية.
   - ضغط استجابات الـ API بـ `Gzip` لتوفير استهلاك البيانات وسرعة التحميل.

4. **المحرك الكمي الفوري ومطابقة الصفقات (Quant & Matching Engine):**
   - مطابقة 100% لسجل صفقات البروكر بالملي ثانية وتحديد الأوامر الهجومية باللون الأخضر والأحمر ومعالجة التنفيذ الجزئي (`consumedVolume`).
   - محلل مستقل لتدفق الأوامر (`OrderFlowAnalyzer`) لحساب نسبة التنفيذ الفعلي ومؤشر التلاعب والسحب الوهمي (`spoofIndexPct`).
   - محرك حسابات رياضية حتمية فورية (`engine/quant.js`) بدون استهلاك كوتا: `CVD`, `RVOL`, `VWAP ±1σ/±2σ`, `MVWAP`, `TTM Squeeze`, `SMC`, وكسح المستويات وأوامر الـ `TWAP`.
   - نظام تقييم الصفقات `Confluence Score (0-100)` مع تحديد `Entry / TP1 / TP2 / SL` وفلتر أمان صافي الربح بعد العمولات (`EGX_BREAKEVEN_PCT = 0.55%`) والتحقق من التسوية (`T+0 / T+1 / T+2`).

5. **بصمة السهم والمحلل الذكي وتليجرام (DNA, AI Analyst & Telegram):**
   - محرك بصمة السهم (`engine/stockDna.js`) لتحليل سلوك الميكر في أوقات التداول وعادات النفضة الصباحية والاندفاع المسائي.
   - المساعد الذكي المدمج والملخص السريع بنماذج `gemini-2.5-flash` و `gemini-2.5-pro` مع بديل كمي محلي كامل لو لم يتوفر المفتاح.
   - إدارة ديناميكية للصفقات بتحريك الوقف تلقائياً لنقطة التعادل (`TRAILING_BE`) وتحذير الخروج المبكر، وتنبيهات تليجرام الفورية لصفقات `Grade A+`.

6. **واجهة المستخدم والشارت الاحترافي (UI & Web Worker):**
   - نقل الحسابات الرياضية الثقيلة للـ `quant-worker.js` لتشغيل الشارت بسلاسة تامة بمعدل 60 إطاراً في الثانية، مع فريم `SESSION` اللحظي ومقاس اختبار الموبايل المعتمد دائماً (**Honor Magic 8 Pro**: `427×933` بكثافة `3x` وتفعيل اللمس الكامل `hasTouch` و`isMobile`).
   - `10` مؤشرات VIP مؤسسية في نافذة المؤشرات، مع زر تبديل سريع لرسم مستويات الصفقة (`🎯 الصفقة`) ونافذة تأكيد حفظ/إلغاء الإعدادات.
   - نوافذ تفاعلية حديثة: المحلل الذكي، ماسح Alpha، بصمة السهم، سجل الأداء، وتحديث توكن حالا برقم سري (`PIN: 2210`).
   - تصميم داكن أنيق وموحد (`#020408`) مع زجاج الـ `Glassmorphism` وتحديث كسر الكاش إلى `?v=26.18`.

7. **حالة الاختبارات والاعتمادية:**
   - اجتياز كامل الحزم الآلية: `tests/dynamic_audit_regression_test.js` (`9/9`)، `tests/pro_chart_upgrades_test.js` (`6/6`)، `tests/ui_ergonomics_audit.js` (`9/9`)، `tests/e2e/runner.js` (`275/275`)، وحزم `phase1..4` و`trades_matching_test.js` و`younit_hybrid_test.js` و`stock_dna_upgrades_test.js` و`mobile_ohlc_touch_test.js` و`render_stability_and_high_volume_test.js`.

8. **تكامل محرك الذكاء الاصطناعي وبوابة Coarena Model API (أحدث تحديث معتمد):**
   - **النماذج النشطة والربط:** تفعيل بوابة `Coarena Model API` عبر مسارَي `OpenAI-compatible` (`https://coarena.ai/api/v1`) و`Anthropic-compatible` (`https://coarena.ai/api`) باستخدام متغير البيئة `COARENA_API_KEY` فقط (مُزال من الشفرة المصدرية).
   - **توزيع الأدوار الذكية:**
     - `gpt-6-luna`: التحليل المؤسسي المعمق والـ Copilot التفاعلي داخل المنصة (`engine/aiAnalyst.js`).
     - `gemini-3-8-flash`: التلخيص السريع والاسكالبنج اللحظي (`fastSummary`).
     - `deepseek-v4-1-flash-1017`: البديل الفوري عند الضغط أو انشغال الخوادم.
   - **سلسلة الاحتياط التلقائية (Hybrid Fallback Chain):** تعمل المنصة بتسلسل تلقائي: `Coarena API -> Google Gemini API -> Local Quant Engine` لضمان عدم انقطاع التحليل الذكي تحت أي ظرف.
   - **حلقة التقييم الذاتي للذكاء الاصطناعي (Continuous Feedback Loop):**
     - نقطة نهاية برمجية مخصصة `POST /api/ai/feedback` تُرسل تقييمات المتداول إلى `https://coarena.ai/api/v1/feedback` بصيغة `{ request_id, rating }`.
     - أزرار تفاعلية مدمجة تحت كل رسالة للمحلل بالواجهة (`👍 دقيق` / `👎 غير دقيق`) لإرسال التقييم لحظياً وحفظه.
     - شارة حالة الاتصال الخضراء بالواجهة توضح النموذج النشط المباشر.
   - **حالة مستودع GitHub والنسخة المنشورة:**
     - كافة التعديلات مرفوعة ومتزامنة على الفرع الرئيسي `main` في مستودع GitHub: `https://github.com/potiaa/EGX.git`.

9. **ترقية الموثوقية والأمان وتوحيد التحليل (Audit Remediation Baseline):**
   - **توحيد خط التقييم وبوابة الانضباط:** تمرير جميع مسارات التحليل والتوصيات (`/api/quant-analysis`، `/api/ai/fast-summary`، `/api/ai/chat`، `alpha-scanner`، `AutoTracker`) عبر خط موحد `evaluateStockUnified` مروراً ببوابة `Gate 1` وتوقيت الجلسة الرسمي (`10:00 – 14:15`) وحسابات التعادل والحدود السعرية وتغذية `LearnerStore` التكيفي.
   - **الأمان والتصاريح:** مصادقة الجلسة عبر `Authorization: Bearer <token>` (حفظ التوكن في `sessionStorage` أو `localStorage` حسب خيار التذكر بدون حفظ رمز `PIN` نصياً)، تقييد `CORS` عبر allowlist، والتحقق الإلزامي Fail-Closed من `CRON_SECRET` لنقاط نهاية الأتمتة و`POST /api/younit/save-config`.
   - **ثبات الذاكرة على Render (512MB RAM):** تقليص سقف سجل الصفقات إلى `MAX_TRADES_BUFFER = 6000` عبر `CircularBuffer`، تشغيل `Node.js` بحد `--max-old-space-size=384` في `render.yaml`، وتفعيل تخزين مؤقت مضغوط (`Gzip`) للأصول الثابتة.
   - **السجل الهندسي الكامل وقواعد منع الانحدار (Master Handoff):** راجع دائماً الملف [`PLATFORM_HANDOFF_HISTORY.md`](file:///C:/Users/cavo%20center/Desktop/REA/PLATFORM_HANDOFF_HISTORY.md) قبل أي تعديل في محادثة جديدة لمعرفة تاريخ كل ميزة ولماذا كُتبت بالشكل الحالي وتجنب تكرار الأخطاء السابقة.
   - **عزل الاختبارات الشامل:** عزل جميع حزم الاختبارات عبر `EGX_DATA_DIR` المؤقت و`EGX_DRY_RUN=1` لضمان عدم المساس ببيانات التداول الحقيقية (`data/*.json` و`halan_token.json`) أو إرسال رسائل تليجرام أثناء الاختبار.

10. **الاستمرارية متعددة الجلسات ومحطات البث الفوري والسيولة العالية (2026-12-06 / 2026-12-07 — التزام `f7f6409`):**
    - **قراءة السجل المرجعي عند بدء أي شات جديد:** يجب قراءة [`PLATFORM_HANDOFF_HISTORY.md`](file:///C:/Users/cavo%20center/Desktop/REA/PLATFORM_HANDOFF_HISTORY.md) و[`PROJECT_SYNC_STATUS.md`](file:///C:/Users/cavo%20center/Desktop/REA/PROJECT_SYNC_STATUS.md) و[`AGENTS.md`](file:///C:/Users/cavo%20center/Desktop/REA/AGENTS.md) و[`AUDIT_FIX_CHECKLIST.md`](file:///C:/Users/cavo%20center/Desktop/REA/AUDIT_FIX_CHECKLIST.md) أولاً للاستمرار الفوري دون فقدان أي سياق أو كسر قواعد منع التراجع `#1–#17`.
    - **تحديث التغذية التاريخية وبصمة السهم (`a6645a1`, `9dab44c`):** ربط `engine/historicalStore.js` (`LRU <= 25`) وبناء `data/stock_dna.json` لـ `309` أسهماً (`242` سهماً بفريمات `D + 15m + 5m` حتى `2026-12-03`) واستهلاكها بالكامل في `engine/quant.js` و`engine/aiAnalyst.js` و`/api/ai/alpha-scanner`.
    - **إصلاح `Alpha Scanner` وتلميح القطاعات والتوقيت (`6cf3a5d`):** تسريع `/api/ai/alpha-scanner` بكاش `Single-Flight` وتوقيت القاهرة لصفقات `Younit UTC` وإلغاء التلميح اللاصق على اللمس وتنسيق الموبايل `Honor Magic 8 Pro (427×933)`.
    - **البث الفوري `0ms SSE` والترتيب الحتمي (`51ebfcd`):** إطلاق `/api/realtime/stream` ومقارنة التذاكر `compareTradesDesc` ومطابقة قمة الدفتر `reconcileDepthPayload` ودقة `3` خانات للأسهم `< 2 ج.م` بدون لمس الدوال المحمية (`calculateIEP`/`aggregateOrders`/`getTrades`).
    - **منع تجمّد الأسهم عالية السيولة ودرع `Render` (`f7f6409`):** عزل لقطة `update.isSnapshot()` بدون عاصفة `onTrade` مع حد صارم `<= 6000` وإطلاق `onSnapshot`، وتجميع `SSE trades_batch (40ms)` + `requestAnimationFrame` بالواجهة، وخفة `subscribeMarketQuotes` للـ Watchlist، وترحيل `orderFlowOnly` (`2500ms`)، وحساب `IEP` من `aggBids/aggAsks`؛ مع آخر نسخة احتياطية كاملة في `C:\Users\cavo center\Desktop\REA_Backups\REA_Backup_2026-12-07_f7f6409.zip`.


11. **ترقية المنظومة الاستراتيجية `v2_ultimate` وتطوير تليجرام وتصفير المغلقة (`94a864e` — 2026-12-09 / 2026-12-10):**
    - **حفظ الأساس والباكتيست الأعمى السنوي (`2025-12-03 → 2026-12-03`):** حفظ `v1_baseline` في [`data/audit/blind_1y_baseline.json`](file:///C:/Users/cavo%20center/Desktop/REA/data/audit/blind_1y_baseline.json) وتشغيل المقارنة الآلية في [`tests/blind_1y_benchmark.js`](file:///C:/Users/cavo%20center/Desktop/REA/tests/blind_1y_benchmark.js)، محققةً قفزة من (`PF 0.79` | `WR 33.9%` | `Net -55.09%`) إلى (**`PF 1.65` | `WR 60.9%` | `Net +94.52%` | `100k: 118,900` ج.م | `9/10` أسهم رابحة**).
    - **ترقيات المحرك الكمي وإدارة الصفقات وتليجرام:** تفعيل عمق السوق المطور `L2 V2` (`Stoikov Microprice + suggestedLimitEntry + OFI + Bookmap Iceberg + VisualHFT VPIN`)، وتسعير `SL/TP` بالـ `Daily ATR` وجذر التسوية، والجدران الذكية (`Smart Mega-Walls`)، و`Volume Profile VAH`، و`Kaufman ER20`، وحارس نزيف القطاع، وفيتو `MVWAP + Squeeze`، ومحرك `Holly AI Profit-Save` + `Chandelier 1.35x ATR` + `Early Exit Lock (65%)` + `LIVE_UPDATE` + `TIME_STOP (20d)`، وسيطرة تلقائية على الصفقات المفتوحة الموروثة (`hydrateV2SignalFields`) وأولوية المتابعة في `WatchlistAutoTracker`/`session-pulse`/`YounitEngine`، وبطاقات تليجرام البصرية المحدثة في `engine/telegram.js` مع نبض الصفقات المفتوحة `sendActiveTradesPulse`، والحفاظ الكامل على تصميم الصفقة بالشارت و`calculateIEP`/`aggregateOrders`/`getTrades`.
    - **تصفير الصفقات المغلقة والنسخة الاحتياطية:** تصفير الصفقات الـ `5` المغلقة القديمة عبر `resetClosedSignals()` مع حارس `resetClosedBeforeMs` وبقاء قاطع الخسارة مفعّلاً `100%` مستقبلاً (مع مسار `POST /api/ai/reset-closed-trades`)، وحفظ نسخة `v1` الكاملة للاسترجاع في `C:\Users\cavo center\Desktop\REA\backups\v1_algorithm_backup`.

12. **ترقية الشارت ثلاثي الطبقات مضاد التصادم وتجربة الموبايل الشاملة (`24eafd6` + `992d69b` / `?v=26.10` — 2026-12-10):**
    - **تنظيف المحور ومنع تصادم مستويات الصفقة (`?v=26.9`):** إيقاف بطاقات المحور المكررة لمؤشرات الشارت الرئيسي و`volumeSeries`، وإلغاء بطاقات `Lightweight Charts` المتداخلة لصالح `Zero-Collision Obsidian Rail` بشارات مصفوفة وتلافي `#livePriceScaleBadge`.
    - **شريط الشارت العلوي للموبايل وإصلاحات `Honor Magic 8 Pro` (`427×933`):** إظهار زر ملء الشاشة `#btnChartFullscreen` وقائمة المزيد `#tvMoreDropdownMenu` بالكامل داخل `427px`، وإصلاح `100dvh` لملء الشاشة، وموضع `#mobileStickyTicker` (`top: 76px`)، وشريط المزاد، ولوحة التداول، وتعريف `let isFetchingTrades = false;` (`0` أخطاء JS).
    - **معمارية `3-Layer Behind-Candles` ومنع حجب الشموع (`?v=26.10`):** خلفية `mainChart` شفافة فوق `#chartBgWatermark` (`z=1`) وكانفاس `#chartBgOverlayCanvas` (`z=2`) لرسم `VIP Liquidity Zones` و`Heat-Zones` و`SMC` و`Volume Profile` خلف الشموع (`z=4`)، وإلغاء نصوص `Bull % / Bear %` من فوق الشموع لصالح كبسولة `Δ` + `%` هامشية أنيقة تتجنب شريط `OHLC` وشارات الصفقة.
    - **النسخ الاحتياطي والالتزام الدائم بتحديث المراجع الأربعة:** أحدث نسخة احتياطية كاملة معتمدة في `C:\Users\cavo center\Desktop\REA_Backups\REA_Backup_2026-12-10_992d69b.zip` (`53.19 MB`، `2,279` ملفاً)، مع تحديث [`PLATFORM_HANDOFF_HISTORY.md`](file:///C:/Users/cavo%20center/Desktop/REA/PLATFORM_HANDOFF_HISTORY.md) و[`PROJECT_SYNC_STATUS.md`](file:///C:/Users/cavo%20center/Desktop/REA/PROJECT_SYNC_STATUS.md) و[`AGENTS.md`](file:///C:/Users/cavo%20center/Desktop/REA/AGENTS.md) و[`GEMINI.md`](file:///C:/Users/cavo%20center/Desktop/REA/GEMINI.md) مباشرةً بعد كل تعديل مهم.

13. **إخفاء شريط التدفق بصرياً، تدقيق وإصلاح خوارزمية التوصيات، وتمركز شمعة التوصية (`?v=26.11` — 2026-12-15):**
    - **إخفاء `#tapeFlowStatusStrip` بصرياً فقط (`public/index.html`, `public/style.css`):** إخفاء الشريط على الموبايل والكمبيوتر عبر `hidden aria-hidden="true"` و`display: none !important` مع الإبقاء التام على `#tapeFlowStatus` وحسابات `orderFlow` و`RVOL` عاملة بالخلفية (قاعدة منع التراجع `#22`).
    - **تدقيق وإصلاح الخوارزمية (`engine/quant.js`, `engine/aiAnalyst.js`, `server.js`, `data/track_record.json`):** تقسيم `VPIN` على `5` سلال حجمية ضمن `[0, 1]`، وتطبيع توقيت صفقات `wallEvent`، وإضافة `syncCandlesWithInMemoryLiveData` وتمريرها لـ `session-pulse`/`alpha-scanner`، وإصلاح الفجوة الليلية بفتح الشمعة الحية، وبديل الشموع اليومية عند مهلة `15د`، وحارس `bestAsk`، وتفعيل `postmortemRiskFlag`، وإضافة `resolveCanonicalSignalTime` وتوحيد `evaluateEndOfDay` وإصلاح توقيت السجلات الـ `5` في `data/track_record.json`.
    - **تمركز الصفقة على شمعة التوصية عبر الفريمات الثمانية (`public/chart-engine.js`):** `resolveSignalStartCandle` + `_cairoDateOnlyDtf` المعزول + التمييز الصارم بين `'1m'` و`'M'` + مطابقة `SESSION`/`1`/`5`/`15`/`60`/`D`/`W`/`M` ومرور الشمعة بسعر `ENTRY` ومنع المثلث `▲` على البار `0` لصفقات الأيام السابقة.

14. **دمج محرك أنماط الشموع `Price Action` والنماذج الكلاسيكية + المستهدفات على الشارت (`?v=26.12` — 2026-12-15):**
    - **محرك مستقل (`public/chart-patterns.js`):** `EGXPatternEngine` للكشف عن `20+` نمط شموع و`8` نماذج كلاسيكية (الرأس والكتفين والعكسي، الكوب والعروة، القمم/القيعان المزدوجة، المثلثات، الأوتاد، والأعلام) مع حساب خط العنق والمستهدف ونقطة الإلغاء عبر جميع الفريمات الثمانية، دون المساس بخوارزمية التوصيات الذكية.
    - **التكامل البصري والواجهة (`public/chart-engine.js`, `public/index.html`, `public/style.css`, `public/app.js`):** مؤشران قابلان للإظهار والإخفاء والتخصيص (`vip_price_action` و`vip_chart_patterns` ضمن `VIP (12)` وقائمة المزيد للموبايل)، مع رسم التظليل خلف الشموع (`bgCtx`) ومنع تداخل الكبسولات ووسم `OHLC` وإصلاح عرض قائمة المؤشرات (`320px`) وخطأ الفريم الأسبوعي `Value is null` (قاعدة منع التراجع `#23`).

15. **إصلاح نوافذ المؤشرات وإعداداتها، توحيد أسعار المؤشرات بدون كسور عشرية، وحماية الذيول (`?v=26.13` — 2026-12-15):**
    - **نوافذ المؤشرات داخل الشاشة (`public/app.js`, `public/style.css`):** نقل `#tvIndDropdownMenu` إلى `document.body` في `positionIndicatorsDropdownMenu()` لتلافي إزاحة `backdrop-filter` وبقائها داخل العرض، وإحكام `#indicatorsModal` و`#indicatorSettingsModal` (`94dvw`, `84dvh`, `z-index: 100002`, `flex-wrap`) على الكمبيوتر وموبايل `Honor Magic 8 Pro (427×933)`.
    - **توحيد المؤشرات المصرية بدون كسور وحماية الذيول (`server.js`, `public/app.js`, `public/chart-engine.js`):** أولوية `YounitEngine.indicesStats` في `getLiveIndexQuote` والمزامنة اللحظية (`syncActiveIndexChartFromHighlightCards`)، وتنسيق المؤشرات المصرية بـ `0` كسور عشرية في المحور و`#livePriceScaleBadge` و`OHLC` والشارت واللوحة الجانبية، وحماية الذيول `high >= Math.max(prevHigh, open, close)` و`low <= Math.min(prevLow, open, close)` في `updateLiveTick` و`enrichCandlesWithHalanRealtime` (قاعدة منع التراجع `#24`).
    - **أحدث نسخة احتياطية كاملة للمشروع (`v26.13`):** `C:\Users\cavo center\Desktop\REA_Backups\REA_Backup_2026-12-15_6064e05.zip` (`53.23 MB` / `2,283` ملفاً).

16. **منع تغطية الشموع بالمؤشرات دون التنازل عن أي معلومات (`?v=26.14` — 2026-12-20):**
    - محرك `_buildCandleObstacleMap` و`_findClearPillPos` يمنع تداخل كبسولات النماذج والسيولة وأسهم `Price Action` و`VP`/`Heat-Zones`/`SMC`/`Footprint` مع الشموع أو مع بعضها، مع فصل العربي عن الأرقام لمنع تداخل `bidi` ورفع `scaleMargins.top` على الموبايل (`0.16`) وإبقاء `bgCtx` خالياً من النصوص.
    - شريط `#chartOverlaysHud` المدمج أسفل الشارت (بمتغيرات `tokens.css` ومعايير `Hallmark`) يعرض **100%** من بيانات المؤشرات النشطة مع طي/إظهار وتمييز تفاعلي متبادل على الشارت (`7/7` حزم اختبار، `275/275` E2E، وفحص كروم المخصص: `candleOverlaps: 0`, `pairOverlaps: 0`, `overflowX: 0`, `0` أخطاء JS).
    - **تدوير مفتاح `Younit` والنسخة الاحتياطية (`v26.14` — `f200fe9`):** تجديد مفتاح `Younit` (`EgxApi6`) وتأكيد `tokenValid: true` محلياً وفي خزنة `Render`؛ وحفظ النسخة الاحتياطية الكاملة في `C:\Users\cavo center\Desktop\REA_Backups\REA_Backup_2026-12-20_f200fe9.zip` (`58.56 MB` / `2,284` ملفاً).

17. **سلم محور الأسعار الرأسي الموحّد والمرتب سعرياً (`?v=26.15` — 2026-12-20):**
    - توحيد وترتيب جميع شارات المحور الأيمن (`T2`/`T1`/`E`/`SL`/`BE`, `P1`.., `!`, `OP`) حول مرساة السعر الحي عبر `_solveUnifiedAxisLadder` و`_renderUnifiedAxisLadder` بلوحات `Obsidian` وروابط `S-Curve Bezier` ووسوم مصغرة تكيفية (قاعدة منع التراجع `#26`؛ `7/7` اختبارات، `275/275` E2E، وفحص كروم المخصص: `strictDesc: true`, `noCrossLive: true`, `0` أخطاء JS).

18. **إبراز أقرب منطقتي سيولة أعلى وأسفل الشمعة الحالية افتراضياً (`?v=26.16` — 2026-12-22):**
    - إضافة `_resolveNearestLiquidityZones` وخيار `highlightMode: 'Nearest'` الافتراضي لمؤشر `vip_liquidity` لإبراز أقرب منطقة أعلى وأقرب منطقة أسفل السعر الحي بوضوح مع امتدادها حتى المحور وشارتي محور `kind: 'liq'` داخل `_solveUnifiedAxisLadder` وكبسولتي `Δ` واضحتين، مع بقاء باقي المناطق بالشكل الباهت، وتقليص حماية `#chartIndicatorsLegend` عبر `_getOverlaySafeRects` لإظهار الكبسولة العلوية على اللابتوب والموبايل، ووسم `أقرب أعلى` / `أقرب أسفل` في `#chartOverlaysHud` (قاعدة منع التراجع `#27`؛ `7/7` اختبارات، `275/275` E2E، وفحص كروم المخصص على `1440×900` و`1024×768` و`427×933 3x`: `overflowX: 0`, `0` أخطاء JS).

19. **تدقيق وإصلاح ماسح الفرص `Alpha Scanner` والمحرك الكمي المرتبط (`?v=26.17` — 2026-12-22):**
    - تفعيل `QUANT_MEMO_CACHE` فعلياً ببصمة `weightsSig`، وتقييد `iceberg` بزمن اللقطة السابقة، وحماية `isBboOnly` من `Younit L1`، واستدعاء `YounitEngine._getSortedTrades` و`TVLiveStream` داخل `evaluateStockUnified`، وترقية `runBoundedConcurrency` إلى `Worker Pool` بتزامن `4` (`2/6` محجوزة لشارت المستخدم) و`computeAllLiveSectorChanges()`، وأولوية الصفقات المفتوحة وتعبئة `25` سهماً بدون مؤشرات، وإصلاح تسميات `T+0/T+1/T+2` و`dir="rtl"` و`VWAP 0%` ولون رفض `Gate 1` (قاعدة منع التراجع `#28`؛ `8/8` اختبارات، `275/275` E2E، وفحص كروم المخصص: `overflowX: 0`, `0` أخطاء JS).

20. **التحسينات المثبتة باختبارات `A/B` وترتيب وتبسيط `Alpha Scanner` (`?v=26.18` — 2026-12-22):**
    - اشتراط `hasOrderFlow` في `postmortemRiskFlag` بعد إثبات تحسن الباكتيست السنوي (`WR 57.7%->58.8%`, `PF 1.42->1.49`, `Net +57.01%->+64.68%`, `AvgMaxDD 8.59%->7.99%`)، ورفض تغيير `OFI` (`fullBook + Microprice 69.23%` متفوقاً على `L1 44.44%`) و`getExpectedVolumeShare` و`Top-25` (`25/25` تطابق)، وترتيب `مؤهل جديد > مفتوح > مرفوض` مع فلاتر محلية هادئة (`الكل`/`مؤهل`/`T+0`/`مفتوح` + `1.4s`)، ومرفوع بـ `[skip render]` حفاظاً على حالة السيرفر (`6/6` اختبارات، `275/275` E2E، وفحص كروم المخصص: `overflowX: 0`, `0` أخطاء JS).
