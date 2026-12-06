# قائمة متابعة إصلاحات المراجعة الشاملة (Audit Fix Checklist)

> **الغرض من الملف:** ضمان استمرارية العمل بسلاسة عند نفاد الكوتا أو بدء محادثة جديدة، مع تثبيت كل دفعة برمجياً واختبارياً ورفعها فوراً إلى `origin/main` دون فقدان أي تعديل.
> **المسار الفعلي المعتمد:** `C:\Users\cavo center\Desktop\REA`

---

## الدفعة 1: الأخطاء الحرجة السبعة (`Batch 1 — Critical #1 to #7` — الالتزام `02ca82f`)
- [x] **Critical #1:** استيراد `getCairoOffsetSec` في `server.js` لمنع انهيار `enrichCandlesWithHalanRealtime` وحقن المزاد.
- [x] **Critical #2:** تطبيع طوابع صفقات حالا لمرة واحدة مع وسم `_timeNormalized` ومنع الطرح المزدوج لفرق توقيت القاهرة في `engine/younit.js` و`server.js` و`public/chart-engine.js` (دون المساس بـ `HalanBrokerage.getTrades`).
- [x] **Critical #3:** إضافة `frame-src 'self' https://s.tradingview.com https://*.tradingview.com;` إلى ترويسة `Content-Security-Policy` في `server.js` لعمل شارت `TradingView` المدمج.
- [x] **Critical #4:** ترقية `NODE_VERSION` إلى `22.14.0` في `render.yaml` وإضافة `engines.node >= 22.0.0` في `package.json` لتوفير `WebSocket` عالمياً على `Render`.
- [x] **Critical #5:** عزل كاش التحليل الكمي `QUANT_MEMO_CACHE` بنسخ عميق (`cloneQuantResult`) ومنع تسميمه بالتعديلات الموضعية مع إثراء بصمة الكاش `memoSig` في `engine/quant.js`.
- [x] **Critical #6:** إصلاح انهيار `syncIntradayWicksFromTrades` عند تحديث ذيول الشمعة السابقة (`candles[n-2]`) عبر المزامنة الآمنة بـ `setData` وفصل كتلة `try/catch` لكل سلسلة في `public/chart-engine.js`.
- [x] **Critical #7:** استبدال جميع استدعاءات `this.candleSeries` للإحداثيات والتنبيهات وإعدادات الصفقات بدالة `this.getActiveMainSeries()` و`_removePriceLineSafe` لدعم فريم `SESSION` بالكامل في `public/chart-engine.js`.

---

## الدفعة 2: الأخطاء العالية في الخادم والمحركات (`Batch 2 — High #8 to #17`)
- [x] **High #8:** إزالة الثقة بترويسة `Render-Proxy-TTL` القابلة للتزوير في `getClientIp` وتنظيف `PIN_ATTEMPTS_MAP` (`server.js`).
- [x] **High #9:** مزامنة `process.env.APP_PIN` في الذاكرة وعلى `Render` بعد `/api/change-pin` لمنع قفل `401` الفوري (`server.js`).
- [x] **High #10:** إضافة بديل `fetchEgxMarketSnapshotViaWs` لقائمة أعلى 20 سهماً في `/api/ai/session-pulse` على `Render` (`server.js`).
- [x] **High #11 & #12:** فصل مستمع `LightstreamerClient` القديم وحارس `this.lsClient !== client` وتأمين اشتراكات `ensureSubscribed` ومنع تكرار إعادة الاشتراك في `engine/younit.js`.
- [x] **High #13:** منع التذبذب اللانهائي في `Auto-Rollback` لأوزان `LearnerStore` (`engine/learner.js`).
- [x] **High #14:** منع لقطة `GitHub` القديمة من طمس حالة الصفقات المغلقة محلياً في `TrackRecordStore.importAll` (`engine/aiAnalyst.js`).
- [x] **High #15:** منع تجاوز `Half-Kelly` عند التوقع الصفري/السلبي، وحماية سقف القطاع من `NaN`، واحترام `commissionPct` في `calculatePositionSize` (`engine/gate1.js`).
- [x] **High #16:** تسريع فشل `callCoarena` على أخطاء `401/402` وتقييد المهلة الإجمالية، ودعم بادئة `msg_` في التقييم، وإصلاح قراءة أجزاء `Gemini 2.5` وحد التوكن في `engine/aiAnalyst.js`.
- [x] **High #17:** تغيير مفتاح كاش التوقيت الصيفي `DAY_OFFSET_CACHE` إلى الساعة بدلاً من اليوم وحماية `fastCairoParts` من القيم غير الصالحة (`engine/infra.js`).

---

## الدفعة 3: الأخطاء العالية في الواجهة والشارت مع مسار Hallmark الكامل (`Batch 3 — High #18 to #30`)
- [ ] **High #18:** إصلاح دمج الصفقات التراكمي `refreshTradesTape()` وحالات الفجوات (`public/app.js`).
- [ ] **High #19:** إصلاح بطاقة `#spoofMeterCard` ومربع `#spoofTrapAlert` وحقل `totalPlacedQty` (`public/index.html`, `public/app.js`, `engine/infra.js`).
- [ ] **High #20:** توحيد وتصحيح سلم `z-index` وتراكب الشرائط والنوافذ على الديسكتوب وموبايل `Honor Magic 8 Pro 427×933` (`public/style.css`).
- [ ] **High #21:** معالجة استجابات `401/429` في الواجهة وإيقاف المؤقتات الخلفية عند `lockPlatformNow()` (`public/app.js`).
- [ ] **High #22:** إبطال طلبات `quant-worker` القديمة عند إصابة الكاش أو المسح وإضافة `onerror` (`public/chart-engine.js`, `public/quant-worker.js`).
- [ ] **High #23:** توحيد سلوك `Heikin Ashi` مع `SESSION` والشمعة اليومية ومقياس العرض (`public/chart-engine.js`).
- [ ] **High #24 & #25:** تحديث مسار `VIP` الاحتياطي بالخيط الرئيسي واحترام ألوان المستخدم وتصحيح معادلة `VIP RS vs EGX30` (`public/chart-engine.js`, `public/quant-worker.js`).
- [ ] **High #26:** معالجة إزاحة `Ichimoku +26` على شاشة الموبايل وتحديث `OHLC` والنبضات اللحظية (`public/chart-engine.js`).
- [ ] **High #27:** استبدال `-7200` بحساب التوقيت الصيفي وتحديث دلو `SESSION` الكامل في `syncIntradayWicksFromTrades` (`public/chart-engine.js`).
- [ ] **High #28:** تثبيت حاوية فقاعات تنبيه السعر `_positionAlertBubble` وإعادة التموضع عند تغيير عرض الشاشة (`public/chart-engine.js`).
- [ ] **High #29:** إصلاح سباق `RAF` وتسرب `scaleMargins` وحفظ `scrollToRealTimeNow` وحدث `window.mouseup` (`public/chart-engine.js`).
- [ ] **High #30:** إصلاح مقابض أدوات الرسم وعكس `ray` ومفاتيح `visibility` الزمنية (`public/chart-engine.js`).

---

## الدفعة 4: الأخطاء المتوسطة والمنخفضة والتحقق الشامل (`Batch 4 — Medium #1-#27 & Low #1-#10 + Full E2E`)
- [ ] **Medium #1–#8:** إصلاحات التصدير والعمق والسيولة وسير عمل `GitHub Actions` وحماية المسارات ومفتاح `HMAC` (`server.js`, `.github/workflows/*`).
- [ ] **Medium #9–#16:** إصلاحات دقة المؤشرات الكمية وتقريب أسهم القروش وتليجرام ومحلل الأوامر (`engine/*.js`).
- [ ] **Medium #17–#27:** إصلاحات نافذة يونيت، الماسح على الموبايل، كاش السيولة، `RVOL`, `Volume Profile`, القوائم، والذاكرة (`public/*.js`, `public/style.css`).
- [ ] **Low #1–#10:** جميع التحسينات الطفيفة والدقة والتوثيق.
- [ ] **الاعتماد النهائي:** تشغيل كامل حزمة `E2E (275/275)` + `ui_ergonomics_audit (9/9)` + `sloplint --render` + فحص المتصفح (`427×933` و`1440×900`) + تحديث `PLATFORM_HANDOFF_HISTORY.md` و`PROJECT_SYNC_STATUS.md`.
