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

## الدفعة 2: الأخطاء العالية في الخادم والمحركات (`Batch 2 — High #8 to #17` — الالتزام `689546f`)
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

## الدفعة 3: الأخطاء العالية في الواجهة والشارت مع مسار Hallmark الكامل (`Batch 3 — High #18 to #30` — الالتزام `59e3ed6` + إصلاح `209edf4`)
- [x] **High #18:** إصلاح دمج الصفقات التراكمي `refreshTradesTape()` وحالات الفجوات (`public/app.js`).
- [x] **High #19:** إصلاح بطاقة `#spoofMeterCard` ومربع `#spoofTrapAlert` وحقل `totalPlacedQty` (`public/app.js`, `engine/infra.js`).
- [x] **High #20:** توحيد وتصحيح سلم `z-index` وتراكب الشرائط والنوافذ على الديسكتوب وموبايل `Honor Magic 8 Pro 427×933` (`public/style.css`).
- [x] **High #21:** معالجة استجابات `401/429` في الواجهة وإيقاف المؤقتات الخلفية عند `lockPlatformNow()` (`public/app.js`).
- [x] **High #22:** إبطال طلبات `quant-worker` القديمة عند إصابة الكاش أو المسح وإضافة `onerror` (`public/chart-engine.js`).
- [x] **High #23:** توحيد سلوك `Heikin Ashi` مع `SESSION` والشمعة اليومية ومقياس العرض (`public/chart-engine.js`).
- [x] **High #24 & #25:** تحديث مسار `VIP` الاحتياطي بالخيط الرئيسي واحترام ألوان المستخدم وتصحيح معادلة `VIP RS vs EGX30` (`public/chart-engine.js`, `public/quant-worker.js`).
- [x] **High #26:** معالجة إزاحة `Ichimoku +26` على شاشة الموبايل وتحديث `OHLC` والنبضات اللحظية (`public/chart-engine.js`).
- [x] **High #27:** استبدال `-7200` بحساب التوقيت الصيفي وتحديث دلو `SESSION` الكامل في `syncIntradayWicksFromTrades` (`public/chart-engine.js`).
- [x] **High #28:** تثبيت حاوية فقاعات تنبيه السعر `_positionAlertBubble` وإعادة التموضع عند تغيير عرض الشاشة (`public/chart-engine.js`).
- [x] **High #29:** إصلاح سباق `RAF` وتسرب `scaleMargins` وحفظ `scrollToRealTimeNow` وحدث `window.mouseup` (`public/chart-engine.js`).
- [x] **High #30:** إصلاح مقابض أدوات الرسم وعكس `ray` ومفاتيح `visibility` الزمنية (`public/chart-engine.js`).

---

## الدفعة 4: الأخطاء المتوسطة والمنخفضة والتحقق الشامل (`Batch 4 — Medium & Low + Full E2E`)
- [x] **Hotfix (`209edf4`):** رفع `hideSpoofMeterCard` إلى النطاق العام وتطبيع حالة الأحرف للرموز في `selectStockForChart` (`public/app.js`) مع تغطية ديناميكية في `tests/dynamic_audit_regression_test.js`.
- [x] **Medium #1–#5 & #7 & Low #2:** تمرير `halanFallbackFn` في `enrichCandlesWithHalanRealtime`، إضافة `dateStr` للشموع المُثراة وحماية `count` و`SESSION`/`30` في التصدير، تفعيل بديل `Younit` وحقول `count`/`iepPrice` في `/api/halan/depth`، تصحيح `outsideEgx100Stats`، حماية `TVLiveStream` ضد `EGX_DRY_RUN` وتسرب `onclose`، إضافة `catch` لمسار `/api/ai/post-session-archive`، وحماية مفاتيح `ISIN` الفارغة (`server.js`)، وإضافة `[skip render]` وفحص `data/audit` في `session-auditor.yml`.
- [x] **Medium #9, #10, #12, #15 & Low #7:** إرجاع `50` في `calcRSIValue` عند الثبات، قراءة `t.side` في `TWAP`/`Sweeps` (`engine/quant.js`)، دقة `3` خانات لأسهم القروش `< 2 ج.م` في `TrackRecordStore` (`engine/aiAnalyst.js`)، دقة وسم `HALAN_V39` مقابل `YOUNIT_LIVE` (`engine/younit.js`)، وتقييد `SelfPingManager` ببيئة `Render` السحابية مع `.unref()` (`engine/infra.js`).
- [x] **Medium #17, #18, #22, #24–#27 & Low #9:** الحفاظ على `halanStatus`/`renderSync` في `reconnectYounitNow`، قفل سباق إغلاق `openYounitModal` (`_younitModalSeq`)، تحديث `cacheKey` السيولة بـ `liveBuyPct` وحجب المناطق خارج الشاشة (`drawLiquidityZonesOverlay`)، مواءمة `Volume Profile` مع عرض محور السعر، إغلاق `#tvCtxMoreMenu` مع الشريط السياقي والنسخ، مسح كاش السيولة عند `Reset`، تحرير `URL.revokeObjectURL` للقطات، وتحديث عدد مؤشرات `VIP (10)` في `public/index.html`، وضبط سلم `z-index` المتوافق مع `E2E` (`public/style.css`).
- [x] **الاعتماد النهائي:** اجتياز `tests/dynamic_audit_regression_test.js` (`5/5`)، `tests/ui_ergonomics_audit.js` (`9/9`)، `tests/e2e/runner.js` (`275/275`)، وفحص `Hallmark sloplint` (`0 FAIL, 0 REFLEX, 0 WARN`).

---

## محطات التطوير والتغذية والاستقرار اللاحقة (Post-Audit Continuity Milestones)
- [x] **تغذية البيانات التاريخية وبصمة السهم متعددة الفريمات (`D + 15m + 5m`) (`a6645a1`, `9dab44c`):** إنشاء `engine/historicalStore.js` (`LRU <= 25`) وتحديث `309` أسهماً في `data/stock_dna.json` (`242` سهماً بفريمات `D + 15m + 5m` حتى `2026-12-03`) وربطها الكامل بـ `engine/quant.js` و`engine/aiAnalyst.js` و`/api/ai/alpha-scanner` (`6/6` ديناميكي).
- [x] **إصلاح `Alpha Scanner` + توقيت `Younit UTC` + تلميح القطاعات وموبايل `Honor Magic 8 Pro` (`6cf3a5d`):** تفعيل `Single-Flight Cache` و`preferLocalDaily` في الماسح، وإصلاح فارق الساعتين لصفقات `Younit` عبر `parseYounitTradeTimestampMs`، ومنع `#sectorHeatmapTooltip` اللاصق على اللمس وعزل `dir="ltr"` (`7/7` ديناميكي).
- [x] **قناة `0ms SSE` + الترتيب الحتمي للتنفيذات + مطابقة `BBO` ودقة `3` خانات لعمق السوق (`51ebfcd`):** إلغاء قفزة `+86400s` المسائية، إضافة `compareTradesDesc`، إطلاق `/api/realtime/stream` + `RealtimeSymbolHub` + `reconcileDepthPayload` دون المساس بالدوال المحمية الثلاث في `HalanBrokerage` (`8/8` ديناميكي، `?v=26.2`).
- [x] **منع التجمّد للأسهم عالية السيولة وحماية خادم `Render` (`f7f6409`):** عزل `update.isSnapshot()` بدون عاصفة `onTrade` مع تثبيت `buf.trades.length <= 6000` وإطلاق `onSnapshot`، وتجميع رشقات `SSE` (`trades_batch 40ms`) + `requestAnimationFrame` بالواجهة، وتحويل الـ Watchlist إلى `subscribeMarketQuotes` الخفيف، وترحيل `orderFlowOnly` (`2500ms`)، وحساب `IEP` من `aggBids/aggAsks`، وقراءة `HistoricalStore` الفورية في `/api/candles` و`quant-analysis` (`9/9` ديناميكي، `6/6` Pro Chart، `9/9` إرجونوميا، `275/275` E2E، `?v=26.3`).
- [x] **النسخة الاحتياطية وتزامن السجل:** `C:\Users\cavo center\Desktop\REA_Backups\REA_Backup_2026-12-07_f7f6409.zip`.
