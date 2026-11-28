# حالة مزامنة المشروع والتحديثات الأخيرة (Project Sync Status)

**تاريخ آخر تحديث:** 28 نوفمبر 2026  
**المستودع الرئيسي:** `https://github.com/potiaa/EGX.git` (Branch: `main`)  
**المسار الفعلي المعتمد:** `C:\Users\cavo center\Desktop\REA` (ممنوع استخدام OneDrive نهائياً)  
**المرجع التاريخي والهندسي الكامل:** [`PLATFORM_HANDOFF_HISTORY.md`](file:///C:/Users/cavo%20center/Desktop/REA/PLATFORM_HANDOFF_HISTORY.md)

---

## 1. ملخص الحالة الراهنة للمنصة (Current Production Baseline)

1. **البث الهجين والبيانات اللحظية (`Younit Live 0ms` + `Halan V39` + `TradingView`):**
   - اتصال `Lightstreamer` حي ببث السوق (`mk1`)، والمؤشرات (`ix3` / `ix70`)، والأسهم (`sy` / `ts`) بسقف `MAX_TRADES_BUFFER = 6000` وحماية كاملة من تسرب الاشتراكات عند إعادة الاتصال.
   - تحويل تلقائي فوري (`0ms Failover`) إلى محرك `Halan V39` مع تطبيع فروق التوقيت الصيفي/الشتوي، وحماية مهلة قراءة بث `SSE` داخل `finally`.
   - ربط `evaluateStockUnified` و`/api/ai/session-pulse` ببث `YounitEngine` الحي مع إبقاء `HalanBrokerage` كاحتياطي حتى لا يتوقف المحلل أو التنبيهات عند انتهاء توكن حالا.

2. **القاموس المحلي الموحد (`data/younit_market_stocks.json`):**
   - يضم **`545` سهماً وورقة مالية** مدرجة في البورصة المصرية، مكتملة الأسماء العربية (`nameAr`) والقطاعات والـ `ISIN` بنسبة `100%` (`0` نواقص).
   - دمج الأسعار اللحظية مع بيانات القاموس في الواجهة عبر `getMergedWatchlistStock` لمنع ظهور `-- 0.00%` في المفضلة والشريط العلوي، وربط مؤشرَي `EGX 30` و`EGX 70` ببيانات `YounitEngine` عند تخطي ماسح `TradingView`.

3. **الذكاء الاصطناعي وبوابة `Coarena Model API` (`engine/aiAnalyst.js`):**
   - دعم مزدوج لمسار `OpenAI-compatible` (`https://coarena.ai/api/v1`) ومسار `Anthropic-compatible` (`https://coarena.ai/api`) عبر متغير البيئة `COARENA_API_KEY` المحفوظ في `.env` المحلي وإعدادات `Render` فقط.
   - النماذج المجانية الثلاثة النشطة: `gpt-6-luna` (التحليل المعمق والـ `Copilot` بسقف `max_tokens: 4096`)، `gemini-3-8-flash` (الملخصات السريعة)، و`deepseek-v4-1-flash-1017` (الاحتياطي)، يليها `Google Gemini API` ثم المحرك الكمي المحلي.
   - تقييم الردود الحي عبر `POST /api/ai/feedback` -> `POST https://coarena.ai/api/v1/feedback` بمعرّفات `req_` الرسمية وترويسة المصادقة `getAuthHeaders`.

4. **تجاوب الموبايل والواجهة (`Desktop & Mobile 390×844`):**
   - ظهور الشريط العلوي لسجل التنفيذات (`⚡ الصفقات الحية` + العداد + `0ms/V39` + أزرار `50` و`100` و`الكل`) كاملاً بدون أي قص على جميع شاشات الموبايل، مع تصيير تدريجي (`Chunked RAF`) لوضع `الكل`.
   - دعم `3` خانات عشرية لأسهم القروش (`< 2` جنيه) مع الحفاظ على خانتين لبقية الأسهم وعلى حارس عمولة البورصة (`0.55%`).

5. **حالة الاختبارات الآلية (`100% Pass`):**
   - نجاح الحزم الأساسية الست (`phase1_test.js` إلى `phase4_test.js`، `trades_matching_test.js`، `younit_hybrid_test.js`).
   - نجاح فحص الإرجونوميا `tests/ui_ergonomics_audit.js` (`9/9`) واختبارات النهاية للنهاية `tests/e2e/runner.js` (`275/275`).

---

## 2. أين يبدأ أي وكيل ذكي في محادثة جديدة؟
- يجب قراءة [`PLATFORM_HANDOFF_HISTORY.md`](file:///C:/Users/cavo%20center/Desktop/REA/PLATFORM_HANDOFF_HISTORY.md) و[`GEMINI.md`](file:///C:/Users/cavo%20center/Desktop/REA/GEMINI.md) و[`AGENTS.md`](file:///C:/Users/cavo%20center/Desktop/REA/AGENTS.md) قبل أي تعديل لمعرفة أسباب التصميم الحالية وتجنب تكرار أي خطأ سابق.
