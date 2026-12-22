// ========================================================
// محرك الشارت بدون قيود المتطور (Lightweight Charts + Pro Interactive Tools)
// مصمم ومضبوط بتوقيت القاهرة الرسمي (Africa/Cairo) مع أدوات التحليل المدمجة
// ========================================================

const CustomChartEngine = {
  mainChart: null,
  subChart: null,
  candleSeries: null,
  sessionLineSeries: null,
  sessionRefPriceLine: null,
  volumeSeries: null,
  indicatorSeries: {},
  candlesData: [],
  isInitialized: false,
  _isRestoringScale: false,
  _liquidityZonesCache: null,
  _priceActionCache: null,
  _classicalPatternsCache: null,
  activeInterval: 'D',
  activeTool: null, // 'trendline', 'ray', 'hline', 'vline', 'channel', 'fibonacci', 'fib_ext', 'box', 'circle', 'measure'
  selectedDrawing: null,
  drawingHistory: [],
  drawingRedoHistory: [],
  pendingAlertPrice: null,
  pendingDeleteAlert: null,
  selectedAlertType: 'once',
  activeColorPickerTarget: null, // 'drawing' or indicator key
  isMagnetActive: localStorage.getItem('egx_magnet_active') === '1',
  isVolumeProfileActive: localStorage.getItem('egx_vol_profile') === '1',
  activeCandleType: localStorage.getItem('egx_candle_type') || 'candles', // 'candles', 'heikin_ashi'
  drawings: [],
  tempDrawing: null,
  drawnLines: [],
  alertLines: [],
  quantOverlayData: null,
  activeTradeSetup: null,
  showTradeSetupOverlay: true,
  tradePriceLines: [],
  _cachedCanvasSize: { w: 800, h: 380 },
  _workerReqId: 0,
  _workerVipReqId: 0,
  _workerVpReqId: 0,
  _workerVipCache: new Map(),
  _workerVpCache: new Map(),
  quantWorker: (typeof Worker !== 'undefined') ? (() => { try { return new Worker('quant-worker.js'); } catch(e) { return null; } })() : null,
  dnaCache: new Map(),
  dnaNegativeCache: new Map(),
  dnaFetching: new Set(),

  escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  isEgxIndexSymbol(sym = null) {
    const clean = String(sym || this.currentSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    return clean === 'EGX30' || clean === 'EGX70' || clean === 'EGX70EWI' || clean === 'EGX100' || clean === 'EGX100EWI' || clean === 'EGX33' || clean === 'EGX33SHR' || clean === 'EGX30CAPPED' || clean === 'TAMAYUZ';
  },

  formatChartPrice(val, sym = null, useGrouping = false) {
    const n = Number(val);
    if (!Number.isFinite(n)) return '--';
    if (this.isEgxIndexSymbol(sym)) {
      const r = Math.round(n);
      return useGrouping ? r.toLocaleString('en-US') : String(r);
    }
    const dec = (Math.abs(n) > 0 && Math.abs(n) < 2) ? 3 : 2;
    return n.toFixed(dec);
  },

  getCairoPartsFrontend(msOrSec = Date.now()) {
    const ms = Number(msOrSec) > 1e11 ? Number(msOrSec) : Number(msOrSec) * 1000;
    const d = new Date(ms);
    if (!this._cairoDtf) {
      this._cairoDtf = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Africa/Cairo',
        weekday: 'short',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      });
    }
    const parts = {};
    for (const p of this._cairoDtf.formatToParts(d)) parts[p.type] = p.value;
    const hh = Number(parts.hour === '24' ? 0 : parts.hour);
    const mi = Number(parts.minute);
    const wkMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return {
      day: wkMap[parts.weekday] ?? 0,
      dateStr: `${parts.year}-${parts.month}-${parts.day}`,
      timeStr: `${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}`,
      hh,
      mi,
      minutesOfDay: hh * 60 + mi
    };
  },

  getCairoOffsetSecFrontend(unixSec) {
    const raw = Number(unixSec);
    const sec = (Number.isFinite(raw) && raw > 0) ? (raw > 1e11 ? Math.floor(raw / 1000) : Math.floor(raw)) : Math.floor(Date.now() / 1000);
    try {
      const p = this.getCairoPartsFrontend(sec);
      const [yy, mm, dd] = p.dateStr.split('-').map(Number);
      const cairoUtcMs = Date.UTC(yy, mm - 1, dd, p.hh, p.mi, sec % 60);
      return Math.round((cairoUtcMs - sec * 1000) / 1000);
    } catch (e) {
      return 7200;
    }
  },

  initQuantWorkerListener() {
    if (!this.quantWorker || this._workerListenerBound) return;
    this._workerListenerBound = true;
    this.quantWorker.onerror = () => {
      this._workerVipReqId = ++this._workerReqId;
      this._workerVpReqId = ++this._workerReqId;
      this._workerPendingKey = null;
      this._workerVpPendingKey = null;
    };
    this.quantWorker.onmessageerror = () => {
      this._workerVipReqId = ++this._workerReqId;
      this._workerVpReqId = ++this._workerReqId;
    };
    this.quantWorker.onmessage = (e) => {
      const { id, type, result, error } = e.data || {};
      if (error || !result) return;
      if (type === 'CALC_VIP_SERIES' && this._workerPendingKey) {
        if (id !== this._workerVipReqId) return;
        this._workerVipCache.set(this._workerPendingKey, result);
        if (this._workerVipCache.size > 12) {
          const first = this._workerVipCache.keys().next().value;
          if (first) this._workerVipCache.delete(first);
        }
        try { if (this.indicatorSeries.vip_cvd?.series && result.cvd) this.indicatorSeries.vip_cvd.series.setData(result.cvd); } catch (_) {}
        try { if (this.indicatorSeries.vip_rvol?.series && result.rvol) this.indicatorSeries.vip_rvol.series.setData(result.rvol); } catch (_) {}
        try { if (this.indicatorSeries.vip_squeeze?.series && result.squeeze) this.indicatorSeries.vip_squeeze.series.setData(result.squeeze); } catch (_) {}
        try { if (this.indicatorSeries.vip_rs?.series && result.rs) this.indicatorSeries.vip_rs.series.setData(result.rs); } catch (_) {}
        try { if (this.indicatorSeries.vip_mvwap?.series && result.mvwap) this.indicatorSeries.vip_mvwap.series.setData(result.mvwap); } catch (_) {}
        this.updateIndicatorsLegend();
      } else if (type === 'CALC_VOLUME_PROFILE' && this._workerVpPendingKey) {
        if (id !== this._workerVpReqId) return;
        this._workerVpCache.set(this._workerVpPendingKey, result);
        if (this._workerVpCache.size > 8) {
          const first = this._workerVpCache.keys().next().value;
          if (first) this._workerVpCache.delete(first);
        }
        if (this.isVolumeProfileActive) this.redrawCanvas();
      }
    };
  },

  async fetchDnaForSymbol(sym) {
    if (!sym) return null;
    if (this.dnaCache.has(sym)) return this.dnaCache.get(sym);
    if (!this.dnaNegativeCache) this.dnaNegativeCache = new Map();
    const negExp = this.dnaNegativeCache.get(sym);
    if (negExp && Date.now() < negExp) return null;
    try {
      const res = await fetch(`/api/ai/stock-dna?symbol=${encodeURIComponent(sym)}`).then(r => r.json());
      if (res && res.profile) {
        this.dnaNegativeCache.delete(sym);
        this.dnaCache.set(sym, res.profile);
        this.renderLatestOhlc();
        return res.profile;
      }
    } catch (e) {}
    this.dnaNegativeCache.set(sym, Date.now() + 60000);
    return null;
  },

  savedBarSpacing: parseFloat(localStorage.getItem('egx_chart_bar_spacing')) || 10,
  savedRightOffset: parseFloat(localStorage.getItem('egx_chart_right_offset')) || (window.innerWidth <= 768 ? 10 : 6),
  currentSymbol: ((typeof localStorage !== 'undefined' && localStorage.getItem('egx_last_symbol')) ? localStorage.getItem('egx_last_symbol') : 'COMI').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase(),
  isReadyForTicks: false,
  isLegendCollapsed: localStorage.getItem('egx_legend_collapsed') === '1',
  isOverlaysHudCollapsed: (typeof localStorage !== 'undefined' && localStorage.getItem('egx_overlays_hud_collapsed') === '1'),
  _lastOverlaysHudSig: '',
  _highlightedOverlay: null,
  _lastVpLevels: null,
  _vpDrawLabels: null,
  isLeftToolbarCollapsed: localStorage.getItem('egx_left_tb_collapsed') === '1',
  customMainHeight: parseInt(localStorage.getItem('egx_chart_main_height')) || null,
  customSubHeight: parseInt(localStorage.getItem('egx_chart_sub_height')) || null,

  // دالة تنسيق التاريخ والوقت العربي الرسمي مثل TradingView (الأربعاء 11 نوفمبر '26 11:00)
  formatArabicChartDate(time, includeTime = false) {
    if (!time) return '';
    let d;
    if (typeof time === 'number') {
      d = new Date(time * 1000);
    } else if (time && time.year) {
      d = new Date(Date.UTC(time.year, time.month - 1, time.day, 10, 0, 0));
    } else if (typeof time === 'string') {
      d = new Date(time);
    } else if (time instanceof Date) {
      d = time;
    } else {
      d = new Date();
    }
    if (isNaN(d.getTime())) return '';

    const weekday = d.toLocaleDateString('ar-EG', { weekday: 'long', timeZone: 'Africa/Cairo' });
    const day = d.toLocaleDateString('en-US', { day: 'numeric', timeZone: 'Africa/Cairo' });
    const month = d.toLocaleDateString('ar-EG', { month: 'long', timeZone: 'Africa/Cairo' });
    const yr = d.toLocaleDateString('en-US', { year: 'numeric', timeZone: 'Africa/Cairo' });
    const year2 = "'" + String(yr).slice(-2);

    if (includeTime) {
      const timeStr = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Africa/Cairo' });
      return `${weekday} ${day} ${month} ${year2} ${timeStr}`;
    }
    return `${weekday} ${day} ${month} ${year2}`;
  },

  activeIndicators: (() => {
    try {
      const saved = localStorage.getItem('egx_active_indicators');
      if (saved) {
        const parsed = JSON.parse(saved);
        delete parsed.sma20;
        delete parsed.sma50;
        if (parsed.vip_price_action === undefined) parsed.vip_price_action = false;
        if (parsed.vip_chart_patterns === undefined) parsed.vip_chart_patterns = false;
        return parsed;
      }
    } catch(e) {}
    return {
      rsi: true,
      volume: true,
      ema20: false,
      ema50: false,
      ema200: false,
      vwap: false,
      supertrend: false,
      ichimoku: false,
      bb: false,
      macd: false,
      vip_cvd: false,
      vip_rvol: false,
      vip_vwap_bands: false,
      vip_smc: false,
      vip_squeeze: false,
      vip_heat_zones: false,
      vip_liquidity: false,
      vip_mvwap: false,
      vip_footprint: false,
      vip_rs: false,
      vip_price_action: false,
      vip_chart_patterns: false
    };
  })(),

  getDefaultViewPrefs() {
    const isMob = typeof window !== 'undefined' && window.innerWidth <= 768;
    return {
      barSpacing: parseFloat(localStorage.getItem('egx_chart_bar_spacing')) || 10,
      rightOffset: parseFloat(localStorage.getItem('egx_chart_right_offset')) || (isMob ? 10 : 6),
      scrollPos: 0,
      autoScale: true,
      manualZoomFactor: 1.0,
      manualCenterShift: 0.0
    };
  },

  loadChartViewPrefs() {
    const def = this.getDefaultViewPrefs();
    try {
      const raw = localStorage.getItem('egx_chart_view_prefs');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return Object.assign({}, def, parsed);
        }
      }
    } catch (e) {}
    return def;
  },

  saveChartViewPrefs(patch = {}) {
    try {
      const next = Object.assign({}, this.loadChartViewPrefs(), patch);
      if (Number.isFinite(next.barSpacing) && next.barSpacing >= 4 && next.barSpacing <= 50) {
        this.savedBarSpacing = next.barSpacing;
        localStorage.setItem('egx_chart_bar_spacing', String(next.barSpacing));
      }
      if (Number.isFinite(next.rightOffset) && next.rightOffset >= 1 && next.rightOffset <= 40) {
        this.savedRightOffset = next.rightOffset;
        localStorage.setItem('egx_chart_right_offset', String(next.rightOffset));
      }
      localStorage.setItem('egx_chart_view_prefs', JSON.stringify(next));
      return next;
    } catch (e) {
      return patch;
    }
  },

  getActiveMainSeries() {
    if (String(this.activeInterval || '').toUpperCase() === 'SESSION' && this.sessionLineSeries) {
      return this.sessionLineSeries;
    }
    return this.candleSeries;
  },

  _removePriceLineSafe(lineEntry) {
    if (!lineEntry) return;
    const lineObj = lineEntry.line || lineEntry;
    const owner = lineEntry.series || null;
    const targets = owner ? [owner, this.candleSeries, this.sessionLineSeries] : [this.candleSeries, this.sessionLineSeries];
    const seen = new Set();
    for (const s of targets) {
      if (s && !seen.has(s) && typeof s.removePriceLine === 'function') {
        seen.add(s);
        try { s.removePriceLine(lineObj); } catch (e) {}
      }
    }
  },

  syncViewScalePrefs(capturePrice = false) {
    if (this._isSyncingTimeScale || this._isRestoringScale || !this.mainChart || !this.isReadyForTicks) return;
    try {
      const patch = {};
      const ts = this.mainChart.timeScale();
      if (ts) {
        const opts = ts.options ? ts.options() : null;
        if (opts && opts.barSpacing >= 4 && opts.barSpacing <= 50) {
          patch.barSpacing = Number(opts.barSpacing);
        }
        if (opts && opts.rightOffset >= 1 && opts.rightOffset <= 40) {
          patch.rightOffset = Number(opts.rightOffset);
        }
        if (typeof ts.scrollPosition === 'function') {
          const sp = ts.scrollPosition();
          if (Number.isFinite(sp)) patch.scrollPos = Number(sp.toFixed(3));
        }
      }

      if (capturePrice) {
        const ps = this.mainChart.priceScale ? this.mainChart.priceScale('right') : null;
        const psOpts = ps && typeof ps.options === 'function' ? ps.options() : null;
        const isAuto = psOpts ? (psOpts.autoScale !== false) : true;
        patch.autoScale = isAuto;

        if (!isAuto && this.candlesData && this.candlesData.length > 0) {
          const series = this.getActiveMainSeries();
          const mainEl = typeof document !== 'undefined' ? document.getElementById('lwMainChart') : null;
          const chartH = (mainEl && mainEl.clientHeight) ? mainEl.clientHeight : 380;
          if (series && typeof series.coordinateToPrice === 'function') {
            const pTop = series.coordinateToPrice(8);
            const pBot = series.coordinateToPrice(Math.max(24, chartH - 28));
            const vr = ts && ts.getVisibleLogicalRange ? ts.getVisibleLogicalRange() : null;
            const i0 = Math.max(0, Math.floor(vr && Number.isFinite(vr.from) ? vr.from : 0));
            const i1 = Math.min(this.candlesData.length - 1, Math.ceil(vr && Number.isFinite(vr.to) ? vr.to : this.candlesData.length - 1));
            let visMin = Infinity;
            let visMax = -Infinity;
            for (let i = i0; i <= i1; i++) {
              const bar = this.candlesData[i];
              if (!bar) continue;
              const lo = Number(bar.low);
              const hi = Number(bar.high);
              if (lo > 0 && lo < visMin) visMin = lo;
              if (hi > 0 && hi > visMax) visMax = hi;
            }
            if (Number.isFinite(pTop) && Number.isFinite(pBot) && pTop > pBot && visMax > visMin) {
              const dataSpan = visMax - visMin;
              const dataMid = (visMax + visMin) / 2;
              const visSpan = pTop - pBot;
              const visMid = (pTop + pBot) / 2;
              patch.manualZoomFactor = Number(Math.max(0.15, Math.min(6.0, visSpan / dataSpan)).toFixed(4));
              patch.manualCenterShift = Number(Math.max(-1.5, Math.min(1.5, (visMid - dataMid) / dataSpan)).toFixed(4));
            }
          }
        } else if (isAuto) {
          patch.manualZoomFactor = 1.0;
          patch.manualCenterShift = 0.0;
        }
      }

      if (Object.keys(patch).length > 0) {
        this.saveChartViewPrefs(patch);
      }
    } catch (e) {}
  },

  // تهيئة المحرك بتوقيت مصر وتنسيق رسمي احترافي
  init() {
    const mainEl = document.getElementById('lwMainChart');
    const subEl = document.getElementById('lwSubChart');
    if (!mainEl || !subEl || typeof LightweightCharts === 'undefined') return;

    mainEl.innerHTML = '';
    subEl.innerHTML = '';

    const width = mainEl.clientWidth || 800;

    // دالة تنسيق التوقيت والتاريخ العربي المصري الرسمي
    const egyptTimeFormatter = (time) => {
      const isDailyOrWeekly = (this.activeInterval === 'D' || this.activeInterval === 'W' || this.activeInterval === 'M');
      return this.formatArabicChartDate(time, !isDailyOrWeekly);
    };

    const egyptDateFormatter = (time) => {
      return this.formatArabicChartDate(time, false);
    };

    const egyptTickMarkFormatter = (time, tickMarkType) => {
      const d = new Date(Number(time) * 1000);
      if (tickMarkType === LightweightCharts.TickMarkType.Year) {
        return d.toLocaleDateString('en-US', { timeZone: 'Africa/Cairo', year: 'numeric' });
      }
      if (tickMarkType === LightweightCharts.TickMarkType.Month) {
        const m = d.toLocaleDateString('ar-EG', { timeZone: 'Africa/Cairo', month: 'long' });
        const yr2 = "'" + String(d.getFullYear()).slice(-2);
        return `${m} ${yr2}`;
      }
      if (tickMarkType === LightweightCharts.TickMarkType.DayOfMonth) {
        return d.toLocaleDateString('en-US', { timeZone: 'Africa/Cairo', month: 'numeric', day: 'numeric' });
      }
      return d.toLocaleTimeString('en-US', { timeZone: 'Africa/Cairo', hour12: false, hour: '2-digit', minute: '2-digit' });
    };

    // الشارت الرئيسي للشموع
    this.mainChart = LightweightCharts.createChart(mainEl, {
      width: width,
      height: 380,
      layout: {
        background: {
          type: (typeof LightweightCharts !== 'undefined' && LightweightCharts.ColorType && LightweightCharts.ColorType.Solid) || 'solid',
          color: 'transparent'
        },
        textColor: '#94a3b8',
      },
      grid: {
        vertLines: { color: 'rgba(148, 176, 212, 0.045)' },
        horzLines: { color: 'rgba(148, 176, 212, 0.068)' },
      },
      crosshair: {
        mode: LightweightCharts.CrosshairMode.Normal,
        vertLine: { color: 'rgba(148, 176, 212, 0.34)', width: 1, style: 2, labelBackgroundColor: '#151f32' },
        horzLine: { color: 'rgba(148, 176, 212, 0.34)', width: 1, style: 2, labelBackgroundColor: '#151f32' },
      },
      rightPriceScale: {
        borderColor: '#1a2846',
        minimumWidth: window.innerWidth <= 768 ? 62 : 75,
        scaleMargins: {
          top: window.innerWidth <= 768 ? 0.16 : 0.08,
          bottom: 0.22,
        },
      },
      timeScale: {
        borderColor: '#1a2846',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: window.innerWidth <= 768 ? 10 : 6,
        tickMarkFormatter: egyptTickMarkFormatter
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
      handleScale: {
        axisPressedMouseMove: {
          time: true,
          price: true,
        },
        axisDoubleClickReset: {
          time: true,
          price: true,
        },
        mouseWheel: true,
        pinch: true,
      },
      localization: {
        locale: 'ar-EG',
        dateFormat: 'yyyy/MM/dd',
        timeFormatter: egyptTimeFormatter,
        dateFormatter: egyptDateFormatter
      }
    });

    this.candleSeries = this.mainChart.addCandlestickSeries({
      upColor: '#10b981',
      downColor: '#f43f5e',
      borderVisible: false,
      wickUpColor: '#10b981',
      wickDownColor: '#f43f5e',
      priceLineVisible: false,
      lastValueVisible: false,
    });

    this.volumeSeries = this.mainChart.addHistogramSeries({
      color: '#26a69a',
      priceFormat: { type: 'volume' },
      priceScaleId: '', // overlay
      priceLineVisible: false,
      lastValueVisible: false,
    });

    this.volumeSeries.priceScale().applyOptions({
      scaleMargins: {
        top: 0.80,
        bottom: 0,
      },
    });

    if (typeof this.mainChart.addAreaSeries === 'function') {
      this.sessionLineSeries = this.mainChart.addAreaSeries({
        lineColor: '#38bdf8',
        topColor: 'rgba(56, 189, 248, 0.28)',
        bottomColor: 'rgba(56, 189, 248, 0.02)',
        lineWidth: 2,
        crosshairMarkerVisible: true,
        crosshairMarkerRadius: 4,
        priceLineVisible: false,
        lastValueVisible: false,
        visible: false,
      });
    }

    this.updateWatermark(this.currentSymbol);

    // الشارت الفرعي للمذبذبات (RSI / MACD)
    this.subChart = LightweightCharts.createChart(subEl, {
      width: width,
      height: 140,
      layout: {
        background: { color: '#060a12' },
        textColor: '#94a3b8',
      },
      grid: {
        vertLines: { color: 'rgba(148, 176, 212, 0.045)' },
        horzLines: { color: 'rgba(148, 176, 212, 0.055)' },
      },
      crosshair: {
        mode: LightweightCharts.CrosshairMode.Normal,
        vertLine: { color: 'rgba(148, 176, 212, 0.34)', width: 1, style: 2, labelBackgroundColor: '#151f32' },
        horzLine: { color: 'rgba(148, 176, 212, 0.34)', width: 1, style: 2, labelBackgroundColor: '#151f32' },
      },
      rightPriceScale: {
        borderColor: '#1a2846',
        minimumWidth: window.innerWidth <= 768 ? 62 : 75,
      },
      timeScale: {
        borderColor: '#1a2846',
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: egyptTickMarkFormatter
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
      handleScale: {
        axisPressedMouseMove: {
          time: true,
          price: true,
        },
        axisDoubleClickReset: {
          time: true,
          price: true,
        },
        mouseWheel: true,
        pinch: true,
      },
      localization: {
        locale: 'ar-EG',
        dateFormat: 'yyyy/MM/dd',
        timeFormatter: egyptTimeFormatter,
        dateFormatter: egyptDateFormatter
      }
    });

    this.subAnchorSeries = this.subChart.addLineSeries({
      color: 'transparent',
      lineVisible: false,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      priceScaleId: '',
    });

    // مزامنة التكبير والتمرير الدقيق مع قفل منع الدوران اللانهائي (Zero Feedback-Loop Mutex)
    this._isSyncingTimeScale = false;
    this._suppressSubSyncUntil = 0;
    this.mainChart.timeScale().subscribeVisibleLogicalRangeChange(range => {
      if (this._isSyncingTimeScale || !range) return;
      this._isSyncingTimeScale = true;
      try {
        if (this.subChart && this.hasSubIndicators()) {
          try { this.subChart.timeScale().setVisibleLogicalRange(range); } catch (e) {}
        }
        if (!this._isRestoringScale && this.isReadyForTicks) {
          this.syncViewScalePrefs(false);
        }
        this.updateScrollRealTimeBtn(range);
        this.redrawCanvas();
      } finally {
        this._isSyncingTimeScale = false;
      }
    });
    this.subChart.timeScale().subscribeVisibleLogicalRangeChange(range => {
      if (this._isSyncingTimeScale || !range) return;
      if (!this.hasSubIndicators() || !this.isReadyForTicks || Date.now() < (this._suppressSubSyncUntil || 0)) return;
      this._isSyncingTimeScale = true;
      try {
        try { this.mainChart.timeScale().setVisibleLogicalRange(range); } catch (e) {}
      } finally {
        this._isSyncingTimeScale = false;
      }
    });

    // شريط معلومات الشمعة العلوي
    this.createOhlcBar(mainEl);
    this.isHoveringCandle = false;
    this.mainChart.subscribeCrosshairMove(param => {
      if (!param || !param.point) {
        this.isHoveringCandle = false;
        this.renderLatestOhlc();
        this.hidePriceScalePlus();
        return;
      }
      if (!param.time) {
        const hit = this.resolveCandleAtTouchOrCrosshair(param.point.x, null, null);
        if (hit && hit.candle) {
          this.isHoveringCandle = true;
          this.renderOhlc(hit.candle, hit.volume, hit.time);
        } else {
          this.isHoveringCandle = false;
          this.renderLatestOhlc();
          this.hidePriceScalePlus();
        }
        return;
      }
      const mainSeries = this.getActiveMainSeries();
      const rawPointData = param.seriesData && mainSeries ? param.seriesData.get(mainSeries) : null;
      const byTime = this.candleByTimeMap ? this.candleByTimeMap.get(Number(param.time)) : null;
      const candleData = (rawPointData && rawPointData.close != null) ? rawPointData : byTime;
      const volData = param.seriesData && this.volumeSeries ? param.seriesData.get(this.volumeSeries) : null;
      if (candleData && candleData.close != null) {
        const resolvedVol = (volData && volData.value != null && Number(volData.value) > 0)
          ? Number(volData.value)
          : (byTime && byTime.volume != null ? Number(byTime.volume) : Number(candleData.volume || 0));
        this.isHoveringCandle = true;
        this.renderOhlc(candleData, resolvedVol, param.time);
      } else {
        const hit = this.resolveCandleAtTouchOrCrosshair(param.point.x, param.time, null);
        if (hit && hit.candle) {
          this.isHoveringCandle = true;
          this.renderOhlc(hit.candle, hit.volume, hit.time);
        } else {
          this.isHoveringCandle = false;
          this.renderLatestOhlc();
        }
      }

      // إظهار زر التنبيه (+) التفاعلي على مقياس السعر الرأسي
      this.updatePriceScalePlus(param.point.y);
    });

    if (mainEl && !mainEl._hasOhlcMouseLeave) {
      mainEl._hasOhlcMouseLeave = true;
      mainEl.addEventListener('mouseleave', () => {
        this.isHoveringCandle = false;
        this.renderLatestOhlc();
        this.hidePriceScalePlus();
      });
    }

    // التفاعل بالنقر على الشارت (تحديث بيانات الشمعة باللمس/النقر + اختيار الرسم، إظهار الشريط العائم، أو حذف التنبيه)
    this.mainChart.subscribeClick(param => {
      const mainSeries = this.getActiveMainSeries();
      if (!param || !param.point || !mainSeries) return;
      if (!this.activeTool) {
        const rawSc = param.seriesData ? param.seriesData.get(mainSeries) : null;
        const byTime = param.time && this.candleByTimeMap ? this.candleByTimeMap.get(Number(param.time)) : null;
        const sc = (rawSc && rawSc.close != null) ? rawSc : byTime;
        const hit = this.resolveCandleAtTouchOrCrosshair(param.point.x, param.time, sc && sc.close != null ? sc : null);
        if (hit && hit.resetToLatest) {
          this.isHoveringCandle = false;
          this.renderLatestOhlc();
          if (this.mainChart.clearCrosshairPosition) {
            try { this.mainChart.clearCrosshairPosition(); } catch (e) {}
          }
        } else if (hit && hit.candle) {
          this.isHoveringCandle = true;
          this.renderOhlc(hit.candle, hit.volume, hit.time);
          if (this.mainChart.setCrosshairPosition) {
            const cPosVal = mainSeries === this.sessionLineSeries ? hit.candle.close : hit.candle.close;
            try { this.mainChart.setCrosshairPosition(cPosVal, hit.time, mainSeries); } catch (e) {}
          }
        }
      }
      this.handleChartClick(param.point.x, param.point.y);
    });

    // تتبع حركة الماوس عند الخروج إلى مقياس الأسعار يميناً (لإبقاء زر + نشطاً يسار السعر)
    if (mainEl && !mainEl._hasScaleTracker) {
      mainEl._hasScaleTracker = true;
      let isPanningChart = false;

      // دعم اللمس الذكي لشاشات الهواتف الذكية (سحب مقياس السعر بحرية تامة دون تنبيهات + عرض فوري لبيانات وحجم أي شمعة باللمس + ضغط مطول للتنبيه)
      let chartLongPressTimer = null;
      let chartTouchStartPos = null;

      mainEl.addEventListener('touchstart', (e) => {
        if (e.touches && e.touches.length === 1) {
          const touch = e.touches[0];
          const rect = mainEl.getBoundingClientRect();
          const touchX = touch.clientX - rect.left;
          const touchY = touch.clientY - rect.top;
          const chartW = mainEl.clientWidth;
          const priceScaleW = window.innerWidth <= 768 ? 62 : 75;

          // 1. إذا كان اللمس على مقياس السعر يميناً: مخصص 100% لسحب وتغيير مقياس الشارت بحرية تامة دون فتح أي تنبيه
          if (touchX >= chartW - priceScaleW) {
            this.hidePriceScalePlus();
            return;
          }

          // 2. تحديث فوري لبيانات OHLC والحجم V للشمعة التي تم لمسها
          if (!this.activeTool) {
            const hit = this.resolveCandleAtTouchOrCrosshair(touchX, null, null);
            if (hit && hit.resetToLatest) {
              this.isHoveringCandle = false;
              this.renderLatestOhlc();
            } else if (hit && hit.candle) {
              this.isHoveringCandle = true;
              this.renderOhlc(hit.candle, hit.volume, hit.time);
            }
          }

          // 3. إذا كان اللمس داخل مساحة الشارت (الشموع)، دعم الضغط المطول (Long-Press لمدة 700ms) لضبط تنبيه سعري ذكي
          if (touchX < chartW - priceScaleW && touchY >= 20 && touchY <= mainEl.clientHeight - 20) {
            chartTouchStartPos = { x: touchX, y: touchY };
            if (chartLongPressTimer) clearTimeout(chartLongPressTimer);
            chartLongPressTimer = setTimeout(() => {
              const s = this.getActiveMainSeries();
              const price = s ? s.coordinateToPrice(touchY) : null;
              if (price && price > 0 && !this.activeTool) {
                if (navigator.vibrate) try { navigator.vibrate(35); } catch (err) {}
                this.updatePriceScalePlus(touchY);
                this.openQuickAlertBubble(price, touchY);
              }
            }, 700);
          }
        }
      }, { passive: true });

      let scaleSyncRaf = null;
      const triggerImmediateScaleSync = () => {
        if (scaleSyncRaf) cancelAnimationFrame(scaleSyncRaf);
        scaleSyncRaf = requestAnimationFrame(() => {
          scaleSyncRaf = null;
          this.redrawCanvas();
        });
      };

      mainEl.addEventListener('touchmove', (e) => {
        if (chartLongPressTimer && e.touches && e.touches.length === 1) {
          const touch = e.touches[0];
          const rect = mainEl.getBoundingClientRect();
          const curX = touch.clientX - rect.left;
          const curY = touch.clientY - rect.top;
          // إلغاء مؤقت التنبيه فوراً عند تحرك الإصبع للتمرير أو التحريك
          if (chartTouchStartPos && (Math.abs(curX - chartTouchStartPos.x) > 6 || Math.abs(curY - chartTouchStartPos.y) > 6)) {
            clearTimeout(chartLongPressTimer);
            chartLongPressTimer = null;
          }
        }
        // مزامنة لحظية فورية (0ms lag) لخط السعر وبطاقة السعر عند لمس وسحب مقياس السعر الجانبي أو الشارت
        triggerImmediateScaleSync();
      }, { passive: true });

      mainEl.addEventListener('touchend', () => {
        if (chartLongPressTimer) {
          clearTimeout(chartLongPressTimer);
          chartLongPressTimer = null;
        }
        triggerImmediateScaleSync();
        setTimeout(() => this.syncViewScalePrefs(true), 40);
      }, { passive: true });

      mainEl.addEventListener('wheel', () => {
        triggerImmediateScaleSync();
        setTimeout(() => this.syncViewScalePrefs(true), 40);
      }, { passive: true });

      mainEl.addEventListener('dblclick', () => {
        setTimeout(() => {
          this.syncViewScalePrefs(true);
          this.redrawCanvas();
        }, 45);
      });

      mainEl.addEventListener('mousedown', (e) => {
        const rect = mainEl.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const chartW = mainEl.clientWidth;
        if (mouseX >= chartW - 75) {
          this.hidePriceScalePlus();
        }
        if (!this.activeTool && !this.isDrawingAiming) {
          isPanningChart = true;
        }
        triggerImmediateScaleSync();
      });

      window.addEventListener('mousemove', (e) => {
        if (isPanningChart || e.buttons === 1) {
          triggerImmediateScaleSync();
        }
        const rect = mainEl.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        const chartW = mainEl.clientWidth;
        if (mouseX >= chartW - 75 && mouseY >= 10 && mouseY <= mainEl.clientHeight - 20) {
          if (!isPanningChart && e.buttons === 0 && window.innerWidth > 768) {
            this.updatePriceScalePlus(mouseY);
          } else {
            this.hidePriceScalePlus();
          }
        }
      });

      window.addEventListener('mouseup', () => {
        if (!isPanningChart) return;
        isPanningChart = false;
        setTimeout(() => this.syncViewScalePrefs(true), 40);
        triggerImmediateScaleSync();
      });
    }

    this.isInitialized = true;
    this.initQuantWorkerListener();
    this.initDrawingCanvas();
    this.initHeaderDropdowns();
    this.syncModalIndicatorCheckboxes();
    this.mainChart.timeScale().subscribeVisibleTimeRangeChange(() => this.redrawCanvas());
    this.loadDrawings();
    this.initSplitter();

    const chartWrapperEl = document.getElementById('lwMainChart');
    if (chartWrapperEl && typeof ResizeObserver !== 'undefined' && !this._hasResizeObserver) {
      this._hasResizeObserver = true;
      const ro = new ResizeObserver(() => this.resize());
      ro.observe(chartWrapperEl);
    }

    if (!this._hasWindowResizeListener) {
      this._hasWindowResizeListener = true;
      window.addEventListener('resize', () => {
        this.resize();
      });
      window.addEventListener('orientationchange', () => {
        setTimeout(() => this.resize(), 150);
      });
    }
  },

  createOhlcBar(parentEl) {
    let bar = document.getElementById('lwOhlcBar');
    if (!bar) {
      const overlay = document.getElementById('tvCanvasOverlay');
      bar = document.createElement('div');
      bar.id = 'lwOhlcBar';
      bar.className = 'lw-ohlc-bar';
      if (overlay) {
        overlay.insertBefore(bar, overlay.firstChild);
      } else if (parentEl && parentEl.parentElement) {
        parentEl.parentElement.insertBefore(bar, parentEl);
      }
    }
  },

  updateWatermark(symbol) {
    if (!this.mainChart) return;
    const clean = (symbol || this.currentSymbol || 'EGX').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    this.currentSymbol = clean;
    // تعطيل العلامة المائية الافتراضية الباهتة واستبدالها بطبقة خلفية مؤسسية واضحة وغير معترضة للتفاعل
    try {
      this.mainChart.applyOptions({
        watermark: { visible: false }
      });
    } catch (e) {}

    const mainEl = document.getElementById('lwMainChart');
    if (!mainEl) return;

    let wmEl = document.getElementById('chartBgWatermark');
    if (!wmEl) {
      wmEl = document.createElement('div');
      wmEl.id = 'chartBgWatermark';
      wmEl.className = 'chart-bg-watermark';
      wmEl.setAttribute('aria-hidden', 'true');
      mainEl.appendChild(wmEl);
    }

    const tfRaw = String(this.activeInterval || (typeof currentChartInterval !== 'undefined' ? currentChartInterval : 'D') || 'D').toUpperCase();
    const tfCodeMap = { 'SESSION': 'SESSION', '1': '1m', '5': '5m', '15': '15m', '60': '1h', 'D': '1D', 'W': '1W', 'M': '1M', '1M': '1M' };
    const tfArMap = { 'SESSION': 'تريند الجلسة', '1': 'دقيقة', '5': '5 دقائق', '15': 'ربع ساعة', '60': 'ساعة', 'D': 'يومي', 'W': 'أسبوعي', 'M': 'شهري', '1M': 'شهري' };
    const tfCode = tfCodeMap[tfRaw] || tfRaw;
    const tfAr = tfArMap[tfRaw] || tfCode;

    let companyName = '';
    if (clean === 'EGX30') companyName = 'المؤشر الرئيسي للبورصة المصرية';
    else if (clean === 'EGX70' || clean === 'EGX70EWI') companyName = 'مؤشر الأسهم الصغيرة والمتوسطة';
    else if (clean === 'EGX100' || clean === 'EGX100EWI') companyName = 'المؤشر الأوسع نطاقاً';
    else if (clean === 'GOLD' || clean === 'TVC:GOLD') companyName = 'سعر أونصة الذهب عالمياً';
    else if (clean === 'USDEGP' || clean === 'FX_IDC:USDEGP') companyName = 'سعر صرف الدولار مقابل الجنيه';
    else if (typeof findStockMetaClient === 'function') {
      const st = findStockMetaClient(clean);
      if (st) companyName = st.nameAr || st.name || st.nameEn || '';
    } else if (typeof allStocks !== 'undefined' && Array.isArray(allStocks)) {
      const st = allStocks.find(s => String(s.cleanSymbol || s.symbol || '').replace(/^EGX:/i, '').toUpperCase() === clean);
      if (st) {
        companyName = st.nameAr || st.name || st.nameEn || '';
      }
    }

    const esc = (str) => String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    wmEl.innerHTML = `
      <div class="cwm-row-main" dir="ltr">
        <span class="cwm-sym">${esc(clean)}</span>
        <span class="cwm-sep">·</span>
        <span class="cwm-tf">${esc(tfCode)}</span>
      </div>
      ${companyName && companyName.toUpperCase() !== clean ? `<div class="cwm-company">${esc(companyName)}</div>` : ''}
      <div class="cwm-sub" dir="rtl">${esc(tfAr)} • البورصة المصرية <span dir="ltr">EGX</span></div>
    `;
  },

  resolveCandleAtTouchOrCrosshair(touchX = null, timeHint = null, seriesCandle = null) {
    if (timeHint != null && this.candleByTimeMap && this.candleByTimeMap.has(Number(timeHint))) {
      const base = this.candleByTimeMap.get(Number(timeHint));
      return { candle: seriesCandle || base, volume: Number(base.volume) || 0, time: base.time };
    }
    if (touchX != null && this.mainChart && this.candlesData && this.candlesData.length) {
      try {
        const logical = this.mainChart.timeScale().coordinateToLogical(touchX);
        if (logical === null || logical === undefined || isNaN(logical)) return null;
        const idx = Math.round(Number(logical));
        if (idx >= 0 && idx < this.candlesData.length) {
          const base = this.candlesData[idx];
          return { candle: base, volume: Number(base.volume) || 0, time: base.time };
        }
        if (idx >= this.candlesData.length) {
          return { resetToLatest: true };
        }
      } catch (e) {}
    }
    return null;
  },

  renderOhlc(candle, volume = 0, time = null) {
    const bar = document.getElementById('lwOhlcBar');
    if (!bar || !candle) return;

    const op = Number(candle.open || 0);
    const hi = Number(candle.high || 0);
    const lo = Number(candle.low || 0);
    const cl = Number(candle.close || 0);
    const clean = (this.currentSymbol || 'EGX').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    const isEgxIdx = this.isEgxIndexSymbol(clean);

    // للمؤشرات في آخر شمعة يومية: احسب التغير أمام إغلاق الجلسة السابقة (أو الشريط العلوي) لضمان التطابق
    let refForChg = op;
    if (isEgxIdx && String(this.activeInterval || 'D').toUpperCase() === 'D' && Array.isArray(this.candlesData) && this.candlesData.length >= 2) {
      const lastBar = this.candlesData[this.candlesData.length - 1];
      if (lastBar && (Number(candle.time) === Number(lastBar.time) || (!candle.time && !time))) {
        const prevCl = Number(this.candlesData[this.candlesData.length - 2]?.close || 0);
        if (prevCl > 0) refForChg = prevCl;
      }
    }
    const chg = cl - refForChg;
    const chgPct = refForChg > 0 ? (chg / refForChg) * 100 : 0;
    const isUp = chg >= 0;
    const colorClass = isUp ? 'ohlc-up' : 'ohlc-down';
    const sign = isUp ? '+' : '';
    let arabicName = clean;
    let avatarChar = clean.slice(0, 4) || 'EGX';
    let logoUrl = '';
    let market = 'EGX';

    if (clean === 'GOLD' || clean === 'TVC:GOLD') {
      arabicName = 'الذهب العالمي ($)';
      avatarChar = '🪙';
      market = 'TVC';
    } else if (clean === 'USDEGP' || clean === 'FX_IDC:USDEGP') {
      arabicName = 'الدولار الأمريكي';
      avatarChar = '💵';
      market = 'FOREX';
    } else if (clean === 'EGX30') {
      arabicName = 'مؤشر EGX 30';
      avatarChar = '30';
    } else if (clean === 'EGX70EWI' || clean === 'EGX70') {
      arabicName = 'مؤشر EGX 70';
      avatarChar = '70';
    } else if (clean === 'EGX100EWI' || clean === 'EGX100') {
      arabicName = 'مؤشر EGX 100';
      avatarChar = '100';
    } else if (typeof findStockMetaClient === 'function') {
      const stock = findStockMetaClient(clean);
      if (stock) {
        arabicName = stock.nameAr || stock.name || clean;
        logoUrl = stock.logoUrl || (stock.logoid ? `https://s3-symbol-logo.tradingview.com/${stock.logoid}.svg` : '');
      }
    } else if (typeof allStocks !== 'undefined' && Array.isArray(allStocks)) {
      const stock = allStocks.find(s => {
        const sSym = (s.symbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
        const rSym = (s.reutersCode || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
        return sSym === clean || rSym === clean;
      });
      if (stock) {
        arabicName = stock.nameAr || stock.name || clean;
        logoUrl = stock.logoUrl || (stock.logoid ? `https://s3-symbol-logo.tradingview.com/${stock.logoid}.svg` : '');
      }
    }

    let tfLabel = this.activeInterval || 'D';
    const tfMap = { 'SESSION': 'تريند الجلسة', '1': '1د', '5': '5د', '15': '15د', '60': 'ساعة', 'D': 'يومي', '1D': 'يومي', 'W': 'أسبوعي', '1W': 'أسبوعي', 'M': 'شهري', '1M': 'شهري' };
    tfLabel = tfMap[tfLabel] || tfLabel;

    const rawTimeHint = time || candle.time;
    const matchedByTime = (rawTimeHint != null && this.candleByTimeMap) ? this.candleByTimeMap.get(Number(rawTimeHint)) : null;
    const vol = (volume != null && Number(volume) > 0)
      ? Number(volume)
      : ((candle.volume != null && Number(candle.volume) > 0)
        ? Number(candle.volume)
        : (matchedByTime && matchedByTime.volume != null ? Number(matchedByTime.volume) : Number(volume || candle.volume || 0)));
    let volFormatted = '';
    const numVol = Number(vol || 0);
    if (numVol >= 1e9) volFormatted = (numVol / 1e9).toFixed(2) + 'B';
    else if (numVol >= 1e6) volFormatted = (numVol / 1e6).toFixed(1) + 'M';
    else if (numVol >= 1e3) volFormatted = (numVol / 1e3).toFixed(1) + 'K';
    else if (numVol > 0) volFormatted = numVol.toLocaleString('en-US');
    else if (clean !== 'USDEGP' && clean !== 'FX_IDC:USDEGP' && clean !== 'GOLD' && clean !== 'TVC:GOLD') volFormatted = '0';

    let timeStr = '';
    const rawTime = time || candle.time;
    if (rawTime) {
      try {
        let dateObj;
        if (typeof rawTime === 'number') {
          dateObj = new Date(rawTime > 1e11 ? rawTime : rawTime * 1000);
        } else if (typeof rawTime === 'object' && rawTime.year) {
          dateObj = new Date(Date.UTC(rawTime.year, rawTime.month - 1, rawTime.day));
        } else {
          dateObj = new Date(rawTime);
        }
        if (!isNaN(dateObj.getTime())) {
          const isIntraday = (this.activeInterval === '1' || this.activeInterval === '5' || this.activeInterval === '15' || this.activeInterval === '60');
          const dtfOpts = {
            timeZone: 'Africa/Cairo',
            year: 'numeric', month: '2-digit', day: '2-digit'
          };
          if (isIntraday) {
            dtfOpts.hour = '2-digit';
            dtfOpts.minute = '2-digit';
          }
          timeStr = new Intl.DateTimeFormat('sv-SE', dtfOpts).format(dateObj).replace('T', ' ');
        }
      } catch (e) {}
    }

    const dna = this.dnaCache.get(clean);
    if (dna === undefined && !this.dnaFetching.has(clean) && clean !== 'EGX' && clean !== 'EGX30' && clean !== 'EGX70' && clean !== 'EGX100' && clean !== 'GOLD' && clean !== 'USDEGP') {
      this.dnaFetching.add(clean);
      this.fetchDnaForSymbol(clean).finally(() => this.dnaFetching.delete(clean));
    }

    let dnaBadgeHtml = '';
    if (dna && (dna.morningShakeoutRatePct > 0 || (dna.topTimeWindows && dna.topTimeWindows.length))) {
      const shakeRate = Number(dna.morningShakeoutRatePct || 0);
      const shakeDip = dna.avgShakeoutDipPct ? `(-${this.escapeHtml(dna.avgShakeoutDipPct)}%)` : '';
      let topWin = '';
      if (dna.topTimeWindows && dna.topTimeWindows.length) {
        const validWin = dna.topTimeWindows.find(w => {
          const [h, m] = (w.window || '').split(':').map(Number);
          return h >= 10 && (h < 14 || (h === 14 && m <= 14));
        });
        if (validWin) topWin = this.escapeHtml(validWin.window);
      }
      const safeCleanSym = this.escapeHtml(clean);
      dnaBadgeHtml = `
        <div class="ohlc-dna-hud-pill" onclick="window.openStockDnaModal && window.openStockDnaModal('${safeCleanSym}')" title="انقر لعرض بطاقة بصمة الميكر الكاملة لهذا السهم">
          ${shakeRate >= 35 ? `<span class="dna-pill-seg dna-pill-shake"><span class="dna-pill-icon">⚠️</span> <span class="dna-pill-txt">نفضة ${shakeRate}% ${shakeDip}</span></span>` : ''}
          ${topWin ? `<span class="dna-pill-seg dna-pill-win"><span class="dna-pill-icon">⏰</span> <span class="dna-pill-txt">ذروة ${topWin}</span></span>` : ''}
          <span class="dna-pill-seg dna-pill-more">🧬</span>
        </div>
      `;
    }

    let paBadgeHtml = '';
    if (this.activeIndicators && this.activeIndicators.vip_price_action && this.candlesData && this.candlesData.length >= 5) {
      const paList = this.computePriceActionPatternsCached(this.candlesData, this.getIndicatorSettings('vip_price_action'));
      const cTime = Number(rawTimeHint || 0);
      const matchedPa = paList.find(p => Number(p.time) === cTime);
      if (matchedPa) {
        const stars = '★'.repeat(Math.max(1, Math.min(3, matchedPa.strength || 1)));
        const cls = matchedPa.dir === 'bull' ? 'is-bull' : (matchedPa.dir === 'bear' ? 'is-bear' : '');
        paBadgeHtml = `<span class="ohlc-pa-tag ${cls}" title="نمط شموع Price Action (${this.escapeHtml(matchedPa.shortEn || '')})">${this.escapeHtml(matchedPa.nameAr)} ${stars}</span>`;
      }
    }

    const safeName = this.escapeHtml(arabicName);
    const safeClean = this.escapeHtml(clean);
    const safeTf = this.escapeHtml(tfLabel);
    const safeMarket = this.escapeHtml(market);
    const safeLogo = logoUrl ? this.escapeHtml(logoUrl) : '';

    bar.innerHTML = `
      <div class="ohlc-items-wrap">
        <div class="ohlc-sym-badge">
          ${safeLogo
            ? `<span class="ohlc-sym-avatar has-logo"><img src="${safeLogo}" alt="${safeClean}" class="ohlc-sym-logo-img" onerror="this.parentElement.style.display='none';" /></span>`
            : `<span class="ohlc-sym-avatar ohlc-sym-ticker-avatar">${this.escapeHtml(avatarChar)}</span>`
          }
          <span class="ohlc-sym-title">${safeName}</span>
          <span class="ohlc-sym-dot">·</span>
          <span class="ohlc-sym-tf">${safeTf}</span>
          <span class="ohlc-sym-dot">·</span>
          <span class="ohlc-sym-market">${safeMarket}</span>
        </div>
        ${dnaBadgeHtml}
        ${paBadgeHtml}
        <div class="ohlc-metrics-wrap">
          <span class="ohlc-seg ohlc-pill-o"><span class="lbl">O</span> <span class="val">${this.formatChartPrice(op, clean, false)}</span></span>
          <span class="ohlc-seg ohlc-pill-h"><span class="lbl">H</span> <span class="val val-hi">${this.formatChartPrice(hi, clean, false)}</span></span>
          <span class="ohlc-seg ohlc-pill-l"><span class="lbl">L</span> <span class="val val-lo">${this.formatChartPrice(lo, clean, false)}</span></span>
          <span class="ohlc-seg ohlc-pill-c"><span class="lbl">C</span> <span class="val ${colorClass}">${this.formatChartPrice(cl, clean, false)}</span></span>
          <span class="ohlc-seg ohlc-pill-chg ${colorClass}"><span class="val"><span class="chg-abs">${isEgxIdx ? (sign + Math.round(chg)) : (sign + chg.toFixed(Math.abs(cl) > 0 && Math.abs(cl) < 2 ? 3 : 2))} </span><span class="chg-pct">(${sign}${chgPct.toFixed(2)}%)</span></span></span>
          ${volFormatted ? `<span class="ohlc-seg ohlc-vol-seg ohlc-pill-v"><span class="lbl">V</span> <span class="val">${volFormatted}</span></span>` : ''}
        </div>
      </div>
    `;
  },

  renderLatestOhlc() {
    if (this.isHoveringCandle) return; // حماية مؤكدة: عدم مسح الشمعة التي يقف عليها الماوس
    if (!this.candlesData || !this.candlesData.length) return;
    const last = this.candlesData[this.candlesData.length - 1];
    if (last) {
      this.renderOhlc(last, last.volume || 0);
    }
  },

  hasSubIndicators() {
    return Boolean(this.activeIndicators && (this.activeIndicators.rsi || this.activeIndicators.macd || this.activeIndicators.vip_cvd || this.activeIndicators.vip_rvol || this.activeIndicators.vip_squeeze || this.activeIndicators.vip_rs));
  },

  initSplitter() {
    const splitter = document.getElementById('chartSplitter');
    const mainEl = document.getElementById('lwMainChart');
    const subEl = document.getElementById('lwSubChart');
    if (!splitter || !mainEl || !subEl || splitter._hasSplitterEvents) return;
    splitter._hasSplitterEvents = true;

    let isDragging = false;
    let startY = 0;
    let startMainH = 0;
    let startSubH = 0;

    const onStart = (clientY) => {
      isDragging = true;
      startY = clientY;
      startMainH = mainEl.clientHeight;
      startSubH = subEl.clientHeight;
      document.body.style.cursor = 'row-resize';
      document.body.style.userSelect = 'none';
    };

    const onMove = (clientY) => {
      if (!isDragging) return;
      const deltaY = clientY - startY;
      const newMainH = Math.max(200, Math.min(800, startMainH + deltaY));
      const newSubH = Math.max(60, Math.min(400, startSubH - deltaY));

      this.customMainHeight = newMainH;
      this.customSubHeight = newSubH;
      localStorage.setItem('egx_chart_main_height', String(newMainH));
      localStorage.setItem('egx_chart_sub_height', String(newSubH));

      if (this.mainChart) this.mainChart.applyOptions({ height: newMainH });
      if (this.subChart) this.subChart.applyOptions({ height: newSubH });
    };

    const onEnd = () => {
      if (!isDragging) return;
      isDragging = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      this.resize();
    };

    splitter.addEventListener('mousedown', (e) => { e.preventDefault(); onStart(e.clientY); });
    window.addEventListener('mousemove', (e) => { if (isDragging) onMove(e.clientY); });
    window.addEventListener('mouseup', onEnd);

    splitter.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches[0]) onStart(e.touches[0].clientY);
    }, { passive: true });
    window.addEventListener('touchmove', (e) => {
      if (isDragging && e.touches && e.touches[0]) onMove(e.touches[0].clientY);
    }, { passive: true });
    window.addEventListener('touchend', onEnd);
  },

  // ضبط أبعاد الشارت وتوزيع المساحة بمرونة
  resize() {
    const mainEl = document.getElementById('lwMainChart');
    const subEl = document.getElementById('lwSubChart');
    const splitter = document.getElementById('chartSplitter');
    const wrapper = document.getElementById('customChartWrapper');
    if (!mainEl || !wrapper) return;

    const w = wrapper.clientWidth || (mainEl.parentElement ? mainEl.parentElement.clientWidth : 800);
    const totalH = wrapper.clientHeight || (window.innerWidth <= 768 ? 430 : 530);
    const hasSub = this.hasSubIndicators();
    this._lastResizeW = w;
    this._lastResizeH = totalH;
    this._lastResizeHasSub = hasSub;

    if (splitter) splitter.style.display = hasSub ? 'flex' : 'none';
    if (subEl) subEl.style.display = hasSub ? 'block' : 'none';

    let mainH, subH;
    if (!hasSub) {
      mainH = totalH;
      subH = 0;
    } else {
      const splitterH = 9;
      const defaultSub = window.innerWidth <= 768 ? 105 : 135;
      const maxSubRatio = window.innerWidth <= 768 ? 0.32 : 0.45;
      subH = Math.min(Math.floor(totalH * maxSubRatio), Math.max(68, this.customSubHeight || defaultSub));
      mainH = Math.max(200, totalH - subH - splitterH);
    }

    mainEl.style.height = mainH + 'px';
    if (this.mainChart && w > 0 && mainH > 0) {
      this.mainChart.applyOptions({ width: w, height: mainH });
    }

    if (subEl && hasSub && subH > 0) {
      subEl.style.height = subH + 'px';
      if (this.subChart) {
        this.subChart.applyOptions({ width: w, height: subH });
      }
    }

    this.resizeDrawingCanvas();
    this.redrawCanvas();
    const qb = document.getElementById('tvAlertQuickBubble');
    if (qb && !qb.classList.contains('hidden')) {
      this._positionAlertBubble(qb, parseFloat(qb.style.top) || 60);
    }
    const db = document.getElementById('tvAlertDeleteBubble');
    if (db && !db.classList.contains('hidden')) {
      this._positionAlertBubble(db, parseFloat(db.style.top) || 60);
    }
  },

  // تغذية الشموع التاريخية واللحظية

  clearTradePriceLines() {
    if (Array.isArray(this.tradePriceLines)) {
      this.tradePriceLines.forEach(l => this._removePriceLineSafe(l));
    }
    this.tradePriceLines = [];
  },

  _setStatusOverlay(html) {
    const mainEl = document.getElementById('lwMainChart');
    if (!mainEl) return;
    let ov = document.getElementById('chartStatusOverlay');
    if (!html) {
      if (ov) ov.remove();
      return;
    }
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'chartStatusOverlay';
      ov.style.cssText = 'position:absolute; inset:0; display:flex; align-items:center; justify-content:center; z-index:25; background:rgba(6,10,18,0.72); backdrop-filter:blur(2px); pointer-events:auto;';
      mainEl.style.position = 'relative';
      mainEl.appendChild(ov);
    }
    ov.innerHTML = html;
  },

  isErrorState: false,
  _autoRetryTimer: null,

  clearChartError() {
    this.isErrorState = false;
    if (this._autoRetryTimer) {
      clearInterval(this._autoRetryTimer);
      this._autoRetryTimer = null;
    }
    this._setStatusOverlay(null);
  },

  showChartError(symbol, message, isSecurityChallenge = false) {
    const clean = String(symbol || this.currentSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    this.isReadyForTicks = false;
    this.isErrorState = true;
    if (this._autoRetryTimer) {
      clearInterval(this._autoRetryTimer);
      this._autoRetryTimer = null;
    }

    let secondsLeft = 5;
    const renderErrorBox = () => {
      const actionBtn = isSecurityChallenge
        ? `<button type="button" onclick="window.location.reload()" style="background:#0ea5e9; color:#fff; border:none; padding:7px 16px; border-radius:8px; font-size:12px; font-weight:700; cursor:pointer;">⟳ تحديث الصفحة لإتمام التحقق</button>`
        : `<button type="button" onclick="if(typeof loadCustomChartCandles==='function') loadCustomChartCandles(true);" style="background:#0ea5e9; color:#fff; border:none; padding:6px 14px; border-radius:8px; font-size:12px; font-weight:700; cursor:pointer;">⟳ إعادة المحاولة الآن</button>
           <span style="font-size:11px; color:#38bdf8;">استعادة تلقائية خلال (${secondsLeft}) ثوانٍ...</span>`;
      const safeCleanSym = this.escapeHtml(clean);
      const safeMessage = this.escapeHtml(message || 'انقطع تدفق البيانات اللحظية — جاري التحقق التلقائي واستعادة الشموع.');
      this._setStatusOverlay(`
        <div style="text-align:center; padding:18px 24px; background:rgba(15,23,42,0.96); border:1px solid rgba(239,68,68,0.45); border-radius:12px; max-width:380px; box-shadow:0 8px 32px rgba(0,0,0,0.5);">
          <div style="font-size:22px; margin-bottom:6px;">⚠️</div>
          <div style="font-size:13px; font-weight:700; color:#f87171; margin-bottom:6px;">تعذر تحميل الشموع اللحظية لسهم ${safeCleanSym}</div>
          <div style="font-size:11.5px; color:#94a3b8; margin-bottom:12px;">${safeMessage}</div>
          <div style="display:flex; align-items:center; justify-content:center; gap:10px; flex-wrap:wrap;">
            ${actionBtn}
          </div>
        </div>
      `);
    };

    renderErrorBox();
    if (!isSecurityChallenge) {
      this._autoRetryTimer = setInterval(() => {
        secondsLeft--;
        if (secondsLeft <= 0) {
          clearInterval(this._autoRetryTimer);
          this._autoRetryTimer = null;
          if (typeof loadCustomChartCandles === 'function') {
            loadCustomChartCandles(true);
          }
        } else {
          renderErrorBox();
        }
      }, 1000);
    }
  },

  clearForLoading(symbol) {
    const clean = String(symbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    this.isReadyForTicks = false;
    this._suppressSubSyncUntil = Date.now() + 400;
    this._workerVipReqId = ++this._workerReqId;
    this._workerVpReqId = ++this._workerReqId;
    this._workerPendingKey = null;
    this._workerVpPendingKey = null;
    this.currentSymbol = clean;
    this.candlesData = [];
    this._liquidityZonesCache = null;
    this._priceActionCache = null;
    this._classicalPatternsCache = null;
    this.activeTradeSetup = null;
    this._lastTradeOverlaySig = '';
    this.clearTradePriceLines();
    if (this.candleSeries) {
      try { this.candleSeries.setData([]); } catch (e) {}
    }
    if (this.sessionLineSeries) {
      try {
        if (this.sessionRefPriceLine && typeof this.sessionLineSeries.removePriceLine === 'function') {
          this.sessionLineSeries.removePriceLine(this.sessionRefPriceLine);
          this.sessionRefPriceLine = null;
        }
        this.sessionLineSeries.setData([]);
      } catch (e) {}
    }
    if (this.volumeSeries) {
      try { this.volumeSeries.setData([]); } catch (e) {}
    }
    Object.values(this.indicatorSeries || {}).forEach(s => {
      try {
        if (s.isSub && this.subChart) this.subChart.removeSeries(s.series);
        else if (this.mainChart) this.mainChart.removeSeries(s.series);
      } catch (e) {}
    });
    this.indicatorSeries = {};
    this.updateWatermark(clean);
    const safeClean = this.escapeHtml(clean);
    this._setStatusOverlay(`<div style="padding:10px 18px; background:rgba(15,23,42,0.88); border:1px solid rgba(56,189,248,0.35); border-radius:10px; color:#38bdf8; font-size:12.5px; font-weight:700;">⏳ جاري تحميل بيانات ${safeClean} الحقيقية...</div>`);
    const bar = document.getElementById('lwOhlcBar');
    if (bar) {
      bar.innerHTML = `<div class="ohlc-items-wrap"><span class="ohlc-sym-badge"><span class="ohlc-sym-title">${safeClean}</span></span><span class="ohlc-seg" style="color:#38bdf8;">⏳ جاري تحميل الشارت...</span></div>`;
    }
  },

  setData(candles, isInitialLoad = false, interval = null, symbol = '') {
    if (!candles || !candles.length) return;
    if (!this.isInitialized) {
      this.init();
    }

    const newClean = (symbol || (typeof currentChartSymbol !== 'undefined' ? currentChartSymbol : '')).replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    const isDifferentSymbol = Boolean(this.currentSymbol && newClean && this.currentSymbol !== newClean);
    if (symbol) {
      this.currentSymbol = newClean;
    } else if (typeof currentChartSymbol !== 'undefined') {
      this.currentSymbol = newClean;
    }
    if (isDifferentSymbol) {
      this._lastTradeOverlaySig = '';
      this.loadDrawings();
    }
    if (interval) {
      this.activeInterval = interval;
    } else if (typeof currentChartInterval !== 'undefined') {
      this.activeInterval = currentChartInterval;
    }

    const isDailyOrWeekly = (this.activeInterval === 'D' || this.activeInterval === 'W' || this.activeInterval === 'M');
    if (this.mainChart) {
      try {
        this.mainChart.timeScale().applyOptions({ timeVisible: !isDailyOrWeekly });
      } catch (e) {}
    }
    if (this.subChart && this.hasSubIndicators()) {
      const subEl = document.getElementById('lwSubChart');
      if (!subEl || (!subEl.classList.contains('hidden') && subEl.clientHeight > 0)) {
        try {
          this.subChart.timeScale().applyOptions({ timeVisible: !isDailyOrWeekly });
        } catch (e) {}
      }
    }

    this._setStatusOverlay(null);
    this._suppressSubSyncUntil = Date.now() + 300;
    this.updateWatermark(this.currentSymbol);
    if (isDifferentSymbol || isInitialLoad) {
      this._lastLiveCumVol = 0;
      this._lastLiveCumSym = this.currentSymbol || '';
    }

    let currentBarSpacing = this.savedBarSpacing || 10;
    if (this.mainChart) {
      try {
        const opts = this.mainChart.timeScale().options();
        if (opts && opts.barSpacing) currentBarSpacing = opts.barSpacing;
      } catch (e) {}
    }

    const sorted = [...candles].sort((a, b) => a.time - b.time);
    const seenTimes = new Set();
    const dedupedCandles = [];
    const formattedCandles = [];
    const formattedVolume = [];

    sorted.forEach(c => {
      if (!c) return;
      const tNum = Number(c.time);
      const cl = Number(c.close);
      if (Number.isFinite(tNum) && tNum > 0 && !seenTimes.has(tNum) && Number.isFinite(cl) && cl > 0) {
        seenTimes.add(tNum);
        let op = Number(c.open);
        if (!Number.isFinite(op) || op <= 0) op = cl;
        let hi = Number(c.high);
        let lo = Number(c.low);
        const rawVol = Number(c.volume);
        const volNum = Number.isFinite(rawVol) && rawVol > 0 ? rawVol : 0;

        // تنقية وتصحيح أي شموع مشوهة الذيول (حماية فورية من القيم الشاذة والصفرية في الفريمات اللحظية واليومية)
        if (!Number.isFinite(hi) || hi < Math.max(op, cl)) hi = Math.max(op, cl);
        if (!Number.isFinite(lo) || lo <= 0 || lo > Math.min(op, cl)) lo = Math.min(op, cl);
        if (lo < Math.min(op, cl) * 0.75) lo = Math.min(op, cl);

        dedupedCandles.push({
          ...c,
          time: tNum,
          open: op,
          high: hi,
          low: lo,
          close: cl,
          volume: volNum,
        });

        formattedCandles.push({
          time: tNum,
          open: op,
          high: hi,
          low: lo,
          close: cl,
        });

        formattedVolume.push({
          time: tNum,
          value: volNum,
          color: cl >= op ? 'rgba(16, 185, 129, 0.26)' : 'rgba(244, 63, 94, 0.26)'
        });
      }
    });

    this.candlesData = dedupedCandles;
    this.candleByTimeMap = new Map(dedupedCandles.map(bar => [bar.time, bar]));

    let finalCandles = formattedCandles;
    if (this.activeCandleType === 'heikin_ashi') {
      finalCandles = this.calcHeikinAshi(formattedCandles);
    }
    const isSessionTrend = String(this.activeInterval || '').toUpperCase() === 'SESSION';
    const wasSessionTrend = Boolean(this._isSessionTrendMode);
    this._isSessionTrendMode = isSessionTrend;
    const activeSeries = this.getActiveMainSeries();
    const viewPrefs = this.loadChartViewPrefs();
    this._liquidityZonesCache = null;
    this._priceActionCache = null;
    this._classicalPatternsCache = null;
    this._isRestoringScale = true;

    try { this.candleSeries.applyOptions({ autoscaleInfoProvider: undefined }); } catch (e) {}
    try { if (this.sessionLineSeries) this.sessionLineSeries.applyOptions({ autoscaleInfoProvider: undefined }); } catch (e) {}

    // ضبط تنسيق السعر في محور الشارت الأيمن: 0 كسور للمؤشرات، 3 لأسهم القروش، 2 للأسهم العادية
    const isEgxIdxScale = this.isEgxIndexSymbol(this.currentSymbol);
    const refCloseScale = Number(formattedCandles[formattedCandles.length - 1]?.close || 0);
    const priceFmtCfg = isEgxIdxScale
      ? { type: 'price', precision: 0, minMove: 1 }
      : ((refCloseScale > 0 && refCloseScale < 2)
        ? { type: 'price', precision: 3, minMove: 0.001 }
        : { type: 'price', precision: 2, minMove: 0.01 });
    try { this.candleSeries.applyOptions({ priceFormat: priceFmtCfg }); } catch (e) {}
    try { if (this.sessionLineSeries) this.sessionLineSeries.applyOptions({ priceFormat: priceFmtCfg }); } catch (e) {}

    if (isSessionTrend && this.sessionLineSeries) {
      const refOpen = Number(formattedCandles[0]?.open || formattedCandles[0]?.close || 0);
      const lastCl = Number(formattedCandles[formattedCandles.length - 1]?.close || refOpen);
      const isUp = lastCl >= refOpen;
      try { this.candleSeries.applyOptions({ visible: false }); } catch (e) {}
      this.candleSeries.setData(finalCandles);
      try {
        this.sessionLineSeries.applyOptions({
          visible: true,
          lineColor: isUp ? '#10b981' : '#f43f5e',
          topColor: isUp ? 'rgba(16, 185, 129, 0.28)' : 'rgba(244, 63, 94, 0.28)',
          bottomColor: isUp ? 'rgba(16, 185, 129, 0.02)' : 'rgba(244, 63, 94, 0.02)'
        });
      } catch (e) {}
      this.sessionLineSeries.setData(formattedCandles.map(c => ({ time: Number(c.time), value: Number(c.close) })));
      this._sessionRefPriceVal = refOpen > 0 ? Number(refOpen) : 0;
      try {
        if (this.sessionRefPriceLine && typeof this.sessionLineSeries.removePriceLine === 'function') {
          this.sessionLineSeries.removePriceLine(this.sessionRefPriceLine);
          this.sessionRefPriceLine = null;
        }
        if (refOpen > 0 && typeof this.sessionLineSeries.createPriceLine === 'function') {
          this.sessionRefPriceLine = this.sessionLineSeries.createPriceLine({
            price: refOpen,
            color: 'rgba(148, 163, 184, 0.55)',
            lineWidth: 1,
            lineStyle: (typeof LightweightCharts !== 'undefined' && LightweightCharts.LineStyle) ? LightweightCharts.LineStyle.Dashed : 2,
            axisLabelVisible: false,
            title: 'افتتاح الجلسة'
          });
        }
      } catch (e) {}
    } else {
      this._sessionRefPriceVal = 0;
      try { this.candleSeries.applyOptions({ visible: true }); } catch (e) {}
      if (this.sessionLineSeries) {
        try {
          if (this.sessionRefPriceLine && typeof this.sessionLineSeries.removePriceLine === 'function') {
            this.sessionLineSeries.removePriceLine(this.sessionRefPriceLine);
            this.sessionRefPriceLine = null;
          }
          this.sessionLineSeries.applyOptions({ visible: false });
          this.sessionLineSeries.setData([]);
        } catch (e) {}
      }
      this.candleSeries.setData(finalCandles);
    }

    this.volumeSeries.setData(this.activeIndicators.volume ? formattedVolume : []);

    if (this.subAnchorSeries) {
      try {
        const anchorData = formattedCandles.map(c => ({ time: Number(c.time), value: 50 }));
        this.subAnchorSeries.setData(anchorData);
      } catch (e) {}
    }

    try { this.renderAllIndicators(); } catch (e) { console.warn('Indicator render warning:', e); }
    const _wrapEl = document.getElementById('customChartWrapper');
    const _hasSubNow = this.hasSubIndicators();
    if (
      !_wrapEl ||
      _wrapEl.clientWidth !== this._lastResizeW ||
      _wrapEl.clientHeight !== this._lastResizeH ||
      _hasSubNow !== this._lastResizeHasSub
    ) {
      this.resize();
    }

    if (this.mainChart) {
      const prefBarSpacing = Number(viewPrefs.barSpacing || currentBarSpacing || 10);
      const safeBarSpacing = (prefBarSpacing >= 4 && prefBarSpacing <= 50) ? prefBarSpacing : 10;
      const defaultRO = (typeof window !== 'undefined' && window.innerWidth <= 768) ? 10 : 6;
      const prefRightOffset = Number(viewPrefs.rightOffset);
      const safeRightOffset = (prefRightOffset >= 1 && prefRightOffset <= 40) ? prefRightOffset : defaultRO;
      this._isSyncingTimeScale = true;
      try {
        this.mainChart.timeScale().applyOptions({
          barSpacing: safeBarSpacing,
          rightOffset: safeRightOffset
        });
        if (Number.isFinite(viewPrefs.scrollPos) && Math.abs(viewPrefs.scrollPos) > 0.15 && typeof this.mainChart.timeScale().scrollToPosition === 'function') {
          this.mainChart.timeScale().scrollToPosition(viewPrefs.scrollPos, false);
        } else if (this.activeIndicators.ichimoku && formattedCandles.length > 0 && typeof this.mainChart.timeScale().setVisibleLogicalRange === 'function') {
          const lastIdx = formattedCandles.length - 1;
          const cw = (document.getElementById('lwMainChart')?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 800) || 400) - 70;
          const visBars = Math.max(18, Math.floor(Math.max(200, cw) / safeBarSpacing));
          this.mainChart.timeScale().setVisibleLogicalRange({
            from: Math.max(0, lastIdx - visBars + safeRightOffset),
            to: lastIdx + safeRightOffset
          });
        } else {
          this.mainChart.timeScale().scrollToRealTime();
        }
        if (this.subChart && this.hasSubIndicators()) {
          const r = this.mainChart.timeScale().getVisibleLogicalRange();
          if (r) this.subChart.timeScale().setVisibleLogicalRange(r);
        }
      } catch (e) {} finally {
        this._isSyncingTimeScale = false;
      }

      // استعادة وضع المقياس الرأسي (تلقائي أم مضبوط يدوياً بالتكبير/التصغير والتمركز النسبي)
      let appliedManualBounds = false;
      if (viewPrefs.autoScale === false && formattedCandles.length > 0 && activeSeries) {
        try {
          const vr = this.mainChart.timeScale().getVisibleLogicalRange();
          const i0 = Math.max(0, Math.floor(vr && Number.isFinite(vr.from) ? vr.from : Math.max(0, formattedCandles.length - 60)));
          const i1 = Math.min(formattedCandles.length - 1, Math.ceil(vr && Number.isFinite(vr.to) ? vr.to : formattedCandles.length - 1));
          let visMin = Infinity;
          let visMax = -Infinity;
          for (let i = i0; i <= i1; i++) {
            const bar = formattedCandles[i];
            if (!bar) continue;
            const lo = Number(bar.low);
            const hi = Number(bar.high);
            if (lo > 0 && lo < visMin) visMin = lo;
            if (hi > 0 && hi > visMax) visMax = hi;
          }
          if (Number.isFinite(visMin) && Number.isFinite(visMax) && visMax > visMin) {
            const zoomFactor = Math.max(0.15, Math.min(6.0, Number(viewPrefs.manualZoomFactor) || 1.0));
            const centerShift = Math.max(-1.5, Math.min(1.5, Number(viewPrefs.manualCenterShift) || 0.0));
            const dataSpan = visMax - visMin;
            const targetMid = (visMin + visMax) / 2 + centerShift * dataSpan;
            const targetSpan = dataSpan * zoomFactor;
            const targetMin = Math.max(0.0001, targetMid - targetSpan / 2);
            const targetMax = targetMid + targetSpan / 2;
            activeSeries.applyOptions({
              autoscaleInfoProvider: () => ({
                priceRange: { minValue: targetMin, maxValue: targetMax }
              })
            });
            this.mainChart.priceScale('right').applyOptions({
              autoScale: true,
              scaleMargins: { top: 0.02, bottom: 0.02 }
            });
            appliedManualBounds = true;
          }
        } catch (e) {}
      }
      if (!appliedManualBounds) {
        try {
          const mobTopMargin = (typeof window !== 'undefined' && window.innerWidth <= 768) ? 0.16 : 0.08;
          this.mainChart.priceScale('right').applyOptions({
            autoScale: true,
            scaleMargins: { top: mobTopMargin, bottom: 0.22 }
          });
        } catch (e) {}
        try {
          if (activeSeries) activeSeries.priceScale().applyOptions({ autoScale: true });
          else if (this.candleSeries) this.candleSeries.priceScale().applyOptions({ autoScale: true });
        } catch (e) {}
      }
    }

    if (wasSessionTrend !== isSessionTrend) {
      try {
        if (this.currentSymbol && typeof this._lastAlertsList !== 'undefined') {
          this.syncSymbolAlerts(this._lastAlertsList);
        }
        if (this._lastTradeSetup) {
          const prevSig = this._lastTradeOverlaySig;
          this._lastTradeOverlaySig = null;
          this.setTradeSetupOverlay(this._lastTradeSetup);
          if (!this._lastTradeOverlaySig) this._lastTradeOverlaySig = prevSig;
        }
      } catch (e) {}
    }

    try { this.updateIndicatorsLegend(); } catch (e) {}
    this.renderLatestOhlc();
    try { this.redrawCanvas(); } catch (e) {}
    this.isReadyForTicks = true;
    const finishRestore = () => {
      try {
        if (this.mainChart && formattedCandles.length > 0) {
          const r = this.mainChart.timeScale().getVisibleLogicalRange();
          if ((!r || r.to < 0 || r.from > formattedCandles.length - 1) && !(Number.isFinite(viewPrefs.scrollPos) && Math.abs(viewPrefs.scrollPos) > 0.15)) {
            this._isSyncingTimeScale = true;
            if (this.activeIndicators.ichimoku && typeof this.mainChart.timeScale().setVisibleLogicalRange === 'function') {
              const lastIdx = formattedCandles.length - 1;
              const prefBS = Number(viewPrefs.barSpacing || currentBarSpacing || 10);
              const safeBS = (prefBS >= 4 && prefBS <= 50) ? prefBS : 10;
              const defaultRO = (typeof window !== 'undefined' && window.innerWidth <= 768) ? 10 : 6;
              const prefRO = Number(viewPrefs.rightOffset);
              const safeRO = (prefRO >= 1 && prefRO <= 40) ? prefRO : defaultRO;
              const cw = (document.getElementById('lwMainChart')?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 800) || 400) - 70;
              const visBars = Math.max(18, Math.floor(Math.max(200, cw) / safeBS));
              this.mainChart.timeScale().setVisibleLogicalRange({
                from: Math.max(0, lastIdx - visBars + safeRO),
                to: lastIdx + safeRO
              });
            } else {
              this.mainChart.timeScale().scrollToRealTime();
            }
            this._isSyncingTimeScale = false;
          }
          if (viewPrefs.autoScale === false) {
            this.mainChart.priceScale('right').applyOptions({ autoScale: false });
          } else {
            this.mainChart.priceScale('right').applyOptions({
              autoScale: true,
              scaleMargins: { top: 0.08, bottom: 0.22 }
            });
          }
        }
        if (activeSeries) activeSeries.applyOptions({ autoscaleInfoProvider: undefined });
      } catch (e) {} finally {
        this._isRestoringScale = false;
        try { this.redrawCanvas(); } catch (e) {}
      }
    };
    if (this._finishRestoreRafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._finishRestoreRafId);
      this._finishRestoreRafId = null;
    }
    if (this.mainChart && formattedCandles.length > 0 && typeof requestAnimationFrame === 'function') {
      this._finishRestoreRafId = requestAnimationFrame(() => {
        this._finishRestoreRafId = null;
        finishRestore();
      });
    } else {
      finishRestore();
    }
  },

  // تبديل نوع الشموع
  setCandleType(type) {
    this.activeCandleType = type;
    localStorage.setItem('egx_candle_type', type);

    const lbl = document.getElementById('tvCandleCurrentLabel');
    if (lbl) {
      lbl.innerText = type === 'heikin_ashi' ? '📊 ▾' : '🕯️ ▾';
    }
    const menu = document.getElementById('tvCandleDropdownMenu');
    if (menu) {
      menu.classList.add('hidden');
      menu.classList.remove('force-open');
      menu.style.position = '';
      menu.style.top = '';
      menu.style.right = '';
      menu.style.left = '';
      menu.querySelectorAll('.tv-tf-menu-item').forEach(el => {
        el.classList.toggle('active', el.getAttribute('onclick')?.includes(type));
      });
    }

    if (this.candlesData && this.candlesData.length) {
      this.setData(this.candlesData, false, this.activeInterval, this.currentSymbol);
    }
  },

  // حساب شموع هيكن آشي Heikin-Ashi بدقة متناهية
  calcHeikinAshi(candles) {
    if (!candles || !candles.length) return [];
    const res = [];
    let prevHA = null;

    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const haClose = (c.open + c.high + c.low + c.close) / 4;
      let haOpen = prevHA ? (prevHA.open + prevHA.close) / 2 : (c.open + c.close) / 2;
      let haHigh = Math.max(c.high, haOpen, haClose);
      let haLow = Math.min(c.low, haOpen, haClose);

      const haCandle = {
        time: c.time,
        open: haOpen,
        high: haHigh,
        low: haLow,
        close: haClose
      };
      res.push(haCandle);
      prevHA = haCandle;
    }
    return res;
  },

  isMarketSessionNow(symbol = null) {
    const sym = (symbol || this.currentSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    // الذهب والعملات العالمية تعمل على مدار الساعة خارج ساعات البورصة المصرية
    if (sym === 'GOLD' || sym === 'TVC:GOLD' || sym === 'USDEGP' || sym === 'FX_IDC:USDEGP') {
      return true;
    }
    try {
      const cairo = this.getCairoPartsFrontend(Date.now());
      if (cairo.day === 5 || cairo.day === 6) return false;
      // التداول المستمر (10:00 ص - 02:15 م) + مزاد الإغلاق الرسمي (02:15 - 02:30 م)
      return (cairo.minutesOfDay >= 600 && cairo.minutesOfDay <= 870);
    } catch (e) {
      return false;
    }
  },

  // تحديث الشمعة الحالية والمؤشرات لحظياً
  updateLiveTick(price, volume = 0, high = null, low = null, symbol = null) {
    if (!this.candleSeries || !this.candlesData || !this.candlesData.length) return;
    if (!this.isReadyForTicks) {
      if (this.isErrorState) {
        this.clearChartError();
        this.isReadyForTicks = true;
      } else {
        return;
      }
    }
    const cleanSym = (symbol || this.currentSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase();
    const isIdx = (cleanSym === 'EGX30' || cleanSym === 'EGX70' || cleanSym === 'EGX70EWI' || cleanSym === 'EGX100' || cleanSym === 'EGX100EWI');
    if (!isIdx && !this.isMarketSessionNow(symbol)) return; // حماية صارمة: عدم المساس بالشموع التاريخية للأسهم المصرية خارج ساعات الجلسة الرسمية

    const normCurrentSym = String(this.currentSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase().replace(/EWI$/i, '');
    if (symbol && this.currentSymbol) {
      const normIncoming = String(symbol).replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase().replace(/EWI$/i, '');
      if (normIncoming !== normCurrentSym) return;
    }

    const numPrice = Number(price);
    if (!numPrice || isNaN(numPrice) || numPrice <= 0) return;

    // حماية صارمة من ذيل الصفر في الجلسة الاستكشافية (09:30 - 10:00 ص): رفض أي low <= 0 أو شاذ
    const validLow = (low != null && Number(low) > 0 && Number(low) > numPrice * 0.4) ? Number(low) : null;
    const validHigh = (high != null && Number(high) > 0 && Number(high) < numPrice * 2.5) ? Number(high) : null;

    const lastCandle = this.candlesData[this.candlesData.length - 1];
    if (!lastCandle) return;

    const rawTf = String(this.activeInterval || 'D');
    const tf = rawTf.toUpperCase();

    let stepSec = 0;
    if (rawTf === '1' || rawTf === '1m' || tf === 'SESSION') stepSec = 60;
    else if (rawTf === '5' || rawTf === '5m') stepSec = 300;
    else if (rawTf === '15' || rawTf === '15m') stepSec = 900;
    else if (rawTf === '60' || rawTf === '1h' || rawTf === '1H') stepSec = 3600;

    const cumVolNum = Number(volume) || 0;
    let intradayVolDelta = 0;
    if (stepSec > 0 && cumVolNum > 0) {
      if (this._lastLiveCumSym === normCurrentSym && this._lastLiveCumVol > 0 && cumVolNum > this._lastLiveCumVol) {
        intradayVolDelta = cumVolNum - this._lastLiveCumVol;
      }
      this._lastLiveCumSym = normCurrentSym;
      this._lastLiveCumVol = cumVolNum;
    } else if (cumVolNum > 0) {
      this._lastLiveCumSym = normCurrentSym;
      this._lastLiveCumVol = cumVolNum;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (stepSec > 0) {
      const currentBucketTime = Math.floor(nowSec / stepSec) * stepSec;
      if (currentBucketTime > lastCandle.time) {
          const newCandle = {
          time: currentBucketTime,
          open: numPrice,
          high: Math.max(numPrice, Number(lastCandle.close || numPrice)),
          low: Math.min(numPrice, Number(lastCandle.close || numPrice)),
          close: numPrice,
          volume: intradayVolDelta
        };
        this.candlesData.push(newCandle);
        if (this.candleByTimeMap) this.candleByTimeMap.set(newCandle.time, newCandle);
        try {
          this._pushCandleToSeries(newCandle);
          if (tf === 'SESSION' && this.sessionLineSeries) {
            const refOpen = Number(this.candlesData[0]?.open || this.candlesData[0]?.close || numPrice);
            const isUp = numPrice >= refOpen;
            this.sessionLineSeries.applyOptions({
              lineColor: isUp ? '#10b981' : '#f43f5e',
              topColor: isUp ? 'rgba(16, 185, 129, 0.28)' : 'rgba(244, 63, 94, 0.28)',
              bottomColor: isUp ? 'rgba(16, 185, 129, 0.02)' : 'rgba(244, 63, 94, 0.02)'
            });
            this.sessionLineSeries.update({ time: currentBucketTime, value: numPrice });
          }
          if (this.volumeSeries && this.activeIndicators.volume) {
            this.volumeSeries.update({
              time: currentBucketTime,
              value: intradayVolDelta,
              color: 'rgba(16, 185, 129, 0.26)'
            });
          }
        } catch (e) {}
        if (!this.isHoveringCandle) this.renderLatestOhlc();
        this.updateIndicatorsForLiveTick(currentBucketTime, numPrice);
        this.updateIndicatorsLegend();
        this.redrawCanvas();
        return;
      }
    } else if (tf === 'D') {
      const lastCairo = this.getCairoPartsFrontend(lastCandle.time);
      const nowCairo = this.getCairoPartsFrontend(Date.now());
      const isSameDay = lastCairo.dateStr === nowCairo.dateStr;

      if (!isSameDay && nowCairo.minutesOfDay >= 600) {
        // Compute 10:00 Cairo start timestamp accurately regardless of summer/winter DST
        const todayStartSec = nowSec - ((nowCairo.hh - 10) * 3600 + nowCairo.mi * 60);
        if (todayStartSec > lastCandle.time) {
          const openDay = Number(lastCandle.close || numPrice);
          const newDayCandle = {
            time: todayStartSec,
            open: openDay,
            high: Math.max(openDay, numPrice, validHigh != null ? validHigh : -Infinity),
            low: Math.min(openDay, numPrice, validLow != null ? validLow : Infinity),
            close: numPrice,
            volume: cumVolNum
          };
          this.candlesData.push(newDayCandle);
          if (this.candleByTimeMap) this.candleByTimeMap.set(newDayCandle.time, newDayCandle);
          try {
            this._pushCandleToSeries(newDayCandle);
            if (this.volumeSeries && this.activeIndicators.volume && cumVolNum > 0) {
              this.volumeSeries.update({
                time: todayStartSec,
                value: cumVolNum,
                color: newDayCandle.close >= newDayCandle.open ? 'rgba(16, 185, 129, 0.26)' : 'rgba(244, 63, 94, 0.26)'
              });
            }
          } catch (e) {}
          if (!this.isHoveringCandle) this.renderLatestOhlc();
          this.updateIndicatorsForLiveTick(todayStartSec, numPrice);
          this.updateIndicatorsLegend();
          this.redrawCanvas();
          return;
        }
      }
    }

    const baseOpen = (lastCandle.open != null && Number(lastCandle.open) > 0) ? Number(lastCandle.open) : numPrice;
    const prevLow = (lastCandle.low != null && Number(lastCandle.low) > 0) ? Number(lastCandle.low) : Math.min(baseOpen, numPrice);
    const prevHigh = (lastCandle.high != null && Number(lastCandle.high) > 0) ? Number(lastCandle.high) : Math.max(baseOpen, numPrice);

    let newHigh, newLow;
    if (stepSec > 0) {
      // للفريمات اللحظية: الهاي واللو يشملان الافتتاح والسعر اللحظي والذيل السابق دائماً دون اختفاء
      newHigh = Math.max(prevHigh, baseOpen, numPrice);
      newLow = Math.min(prevLow, baseOpen, numPrice);
    } else {
      newHigh = Math.max(prevHigh, baseOpen, numPrice, validHigh != null ? validHigh : -Infinity);
      newLow = Math.min(prevLow, baseOpen, numPrice, validLow != null ? validLow : Infinity);
    }

    const updated = {
      time: Number(lastCandle.time),
      open: baseOpen,
      high: newHigh,
      low: newLow,
      close: numPrice
    };

    lastCandle.high = newHigh;
    lastCandle.low = newLow;
    lastCandle.close = numPrice;
    if (tf === 'D' && cumVolNum > 0) {
      lastCandle.volume = cumVolNum;
    } else if (stepSec > 0 && intradayVolDelta > 0) {
      lastCandle.volume = (Number(lastCandle.volume) || 0) + intradayVolDelta;
    }
    if (this.candleByTimeMap) this.candleByTimeMap.set(Number(lastCandle.time), lastCandle);

    try {
      this._pushCandleToSeries(updated);
      if (tf === 'SESSION' && this.sessionLineSeries) {
        const refOpen = Number(this.candlesData[0]?.open || this.candlesData[0]?.close || numPrice);
        const isUp = numPrice >= refOpen;
        this.sessionLineSeries.applyOptions({
          lineColor: isUp ? '#10b981' : '#f43f5e',
          topColor: isUp ? 'rgba(16, 185, 129, 0.28)' : 'rgba(244, 63, 94, 0.28)',
          bottomColor: isUp ? 'rgba(16, 185, 129, 0.02)' : 'rgba(244, 63, 94, 0.02)'
        });
        this.sessionLineSeries.update({ time: Number(lastCandle.time), value: numPrice });
      }
      if (this.volumeSeries && this.activeIndicators.volume && Number(lastCandle.volume) > 0) {
        this.volumeSeries.update({
          time: Number(lastCandle.time),
          value: Number(lastCandle.volume),
          color: updated.close >= updated.open ? 'rgba(16, 185, 129, 0.26)' : 'rgba(244, 63, 94, 0.26)'
        });
      }

      this.updateIndicatorsForLiveTick(lastCandle.time, numPrice);
      if (!this.isHoveringCandle) this.renderLatestOhlc();
      this.updateIndicatorsLegend();
      this.redrawCanvas();
    } catch (e) {}
  },

  _pushCandleToSeries(rawBar) {
    if (!this.candleSeries || !rawBar) return;
    if (this.activeCandleType === 'heikin_ashi' && this.candlesData && this.candlesData.length > 0) {
      const haSlice = this.calcHeikinAshi(this.candlesData.slice(-25));
      const haLast = haSlice.find(h => Number(h.time) === Number(rawBar.time)) || haSlice[haSlice.length - 1];
      if (haLast) {
        this.candleSeries.update(haLast);
        return;
      }
    }
    this.candleSeries.update(rawBar);
  },

  syncIntradayWicksFromTrades(trades, symbol = null, streamSource = null) {
    if (!this.candleSeries || !Array.isArray(trades) || !trades.length || !this.candlesData || !this.candlesData.length) return false;
    if (!this.isReadyForTicks) return false;

    const normCurrentSym = String(this.currentSymbol || '').replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase().replace(/EWI$/i, '');
    if (symbol && normCurrentSym) {
      const normIncoming = String(symbol).replace(/^EGX:/i, '').replace(/\.CA$/i, '').trim().toUpperCase().replace(/EWI$/i, '');
      if (normIncoming !== normCurrentSym) return false;
    }

    const rawTf = String(this.activeInterval || 'D');
    const tf = rawTf.toUpperCase();
    let stepSec = 0;
    if (rawTf === '1' || rawTf === '1m' || tf === 'SESSION') stepSec = 60;
    else if (rawTf === '5' || rawTf === '5m') stepSec = 300;
    else if (rawTf === '15' || rawTf === '15m') stepSec = 900;
    else if (rawTf === '60' || rawTf === '1h' || rawTf === '1H') stepSec = 3600;
    if (stepSec <= 0) return false;

    const isIdx = (normCurrentSym === 'EGX30' || normCurrentSym === 'EGX70' || normCurrentSym === 'EGX70EWI' || normCurrentSym === 'EGX100' || normCurrentSym === 'EGX100EWI');
    if (!isIdx && !this.isMarketSessionNow(symbol || normCurrentSym)) return false;

    const lastBar = this.candlesData[this.candlesData.length - 1];
    if (!lastBar) return false;
    const prevLastTime = Number(lastBar.time);
    const minWindowSec = prevLastTime - stepSec;
    const nowSec = Math.floor(Date.now() / 1000);
    const curDay = this.getCairoPartsFrontend(lastBar.time).dateStr;

    const bucketTrades = [];
    for (let i = 0; i < trades.length; i++) {
      const tr = trades[i];
      if (!tr) continue;
      const tp = Number(tr.price || 0);
      const rawT = Number(tr.time || 0);
      if (tp <= 0 || rawT <= 0) continue;
      let tSec = rawT > 1e11 ? Math.floor(rawT / 1000) : Math.floor(rawT);
      if (tr.source !== 'YOUNIT_LIVE' && streamSource !== 'YOUNIT_LIVE' && !tr._timeNormalized && tSec > nowSec + 1800) {
        tSec -= this.getCairoOffsetSecFrontend(tSec);
      }
      if (tSec < minWindowSec) continue;
      if (this.getCairoPartsFrontend(tSec).dateStr !== curDay && tSec < prevLastTime) continue;
      bucketTrades.push({ tSec, price: tp, qty: Number(tr.qty || 0) });
    }
    if (!bucketTrades.length) return false;

    bucketTrades.sort((a, b) => a.tSec - b.tSec);
    let didMutate = false;
    const touchedBuckets = new Set();

    for (const tr of bucketTrades) {
      const bucketSec = Math.floor(tr.tSec / stepSec) * stepSec;
      let bar = this.candleByTimeMap ? this.candleByTimeMap.get(bucketSec) : null;
      if (!bar && bucketSec > Number(this.candlesData[this.candlesData.length - 1].time)) {
        bar = {
          time: bucketSec,
          open: tr.price,
          high: tr.price,
          low: tr.price,
          close: tr.price,
          volume: tr.qty
        };
        this.candlesData.push(bar);
        if (this.candleByTimeMap) this.candleByTimeMap.set(bucketSec, bar);
        didMutate = true;
        touchedBuckets.add(bucketSec);
      } else if (bar) {
        const prevHi = Number(bar.high || tr.price);
        const prevLo = (Number(bar.low) > 0) ? Number(bar.low) : tr.price;
        const nextHi = Math.max(prevHi, tr.price);
        const nextLo = Math.min(prevLo, tr.price);
        if (nextHi !== prevHi || nextLo !== prevLo || (bucketSec === Number(this.candlesData[this.candlesData.length - 1].time) && tr.price !== Number(bar.close))) {
          bar.high = nextHi;
          bar.low = nextLo;
          if (bucketSec === Number(this.candlesData[this.candlesData.length - 1].time)) {
            bar.close = tr.price;
          }
          didMutate = true;
          touchedBuckets.add(bucketSec);
        }
      }
    }

    if (didMutate) {
      const sortedTimes = Array.from(touchedBuckets).sort((a, b) => a - b);
      const touchedEarlierBar = sortedTimes.some(bt => bt < prevLastTime);
      if (touchedEarlierBar) {
        const candlesForSeries = (this.activeCandleType === 'heikin_ashi') ? this.calcHeikinAshi(this.candlesData) : this.candlesData;
        try {
          this.candleSeries.setData(candlesForSeries.map(c => ({
            time: Number(c.time),
            open: Number(c.open),
            high: Number(c.high),
            low: Number(c.low),
            close: Number(c.close)
          })));
        } catch (e) {}
        if (tf === 'SESSION' && this.sessionLineSeries) {
          try {
            this.sessionLineSeries.setData(this.candlesData.map(c => ({ time: Number(c.time), value: Number(c.close) })));
          } catch (e) {}
        }
        if (this.volumeSeries && this.activeIndicators.volume) {
          try {
            this.volumeSeries.setData(this.candlesData.map(c => ({
              time: Number(c.time),
              value: Number(c.volume || 0),
              color: Number(c.close) >= Number(c.open) ? 'rgba(16, 185, 129, 0.26)' : 'rgba(244, 63, 94, 0.26)'
            })));
          } catch (e) {}
        }
      } else {
        for (const bt of sortedTimes) {
          const b = this.candleByTimeMap ? this.candleByTimeMap.get(bt) : null;
          if (!b) continue;
          try {
            this._pushCandleToSeries({
              time: Number(b.time),
              open: Number(b.open),
              high: Number(b.high),
              low: Number(b.low),
              close: Number(b.close)
            });
          } catch (e) {}
          if (tf === 'SESSION' && this.sessionLineSeries) {
            try { this.sessionLineSeries.update({ time: Number(b.time), value: Number(b.close) }); } catch (e) {}
          }
          if (this.volumeSeries && this.activeIndicators.volume && Number(b.volume) > 0) {
            try {
              this.volumeSeries.update({
                time: Number(b.time),
                value: Number(b.volume),
                color: Number(b.close) >= Number(b.open) ? 'rgba(16, 185, 129, 0.26)' : 'rgba(244, 63, 94, 0.26)'
              });
            } catch (e) {}
          }
        }
        if (tf === 'SESSION' && this.sessionLineSeries && this.candlesData.length > 0) {
          const refOpen = Number(this.candlesData[0]?.open || this.candlesData[0]?.close || 0);
          const lastCl = Number(this.candlesData[this.candlesData.length - 1]?.close || refOpen);
          const isUp = lastCl >= refOpen;
          try {
            this.sessionLineSeries.applyOptions({
              lineColor: isUp ? '#10b981' : '#f43f5e',
              topColor: isUp ? 'rgba(16, 185, 129, 0.28)' : 'rgba(244, 63, 94, 0.28)',
              bottomColor: isUp ? 'rgba(16, 185, 129, 0.02)' : 'rgba(244, 63, 94, 0.02)'
            });
          } catch (_) {}
        }
      }
      const latest = this.candlesData[this.candlesData.length - 1];
      if (latest) {
        try { this.updateIndicatorsForLiveTick(latest.time, latest.close); } catch (e) {}
      }
      try { if (!this.isHoveringCandle) this.renderLatestOhlc(); } catch (e) {}
      try { this.redrawCanvas(); } catch (e) {}
    }
    return didMutate;
  },

  updateIndicatorsForLiveTick(time, close) {
    if (!this.candlesData || this.candlesData.length < 2) return;
    const len = this.candlesData.length;
    const t = Number(time);

    if (this.subAnchorSeries) {
      try {
        this.subAnchorSeries.update({ time: t, value: 50 });
      } catch (e) {}
    }

    // EMA 20
    if (this.indicatorSeries.ema20 && this.indicatorSeries.ema20.series && len >= 5) {
      const p20 = this.getIndicatorSettings('ema20').period || 20;
      const closes = this.candlesData.map(c => ({ time: Number(c.time), val: Number(c.close) }));
      const emaArr = this.calcEMA(closes, p20);
      if (emaArr.length) {
        this.indicatorSeries.ema20.series.update({ time: t, value: emaArr[emaArr.length - 1].value });
      }
    }

    // EMA 50
    if (this.indicatorSeries.ema50 && this.indicatorSeries.ema50.series && len >= 10) {
      const p50 = this.getIndicatorSettings('ema50').period || 50;
      const closes = this.candlesData.map(c => ({ time: Number(c.time), val: Number(c.close) }));
      const emaArr = this.calcEMA(closes, p50);
      if (emaArr.length) {
        this.indicatorSeries.ema50.series.update({ time: t, value: emaArr[emaArr.length - 1].value });
      }
    }

    // EMA 200
    if (this.indicatorSeries.ema200 && this.indicatorSeries.ema200.series && len >= 20) {
      const p200 = this.getIndicatorSettings('ema200').period || 200;
      const closes = this.candlesData.map(c => ({ time: Number(c.time), val: Number(c.close) }));
      const emaArr = this.calcEMA(closes, Math.min(p200, len));
      if (emaArr.length) {
        this.indicatorSeries.ema200.series.update({ time: t, value: emaArr[emaArr.length - 1].value });
      }
    }

    // Bollinger Bands
    const bbCfg = this.getIndicatorSettings('bb');
    const bbPeriod = bbCfg.period || 20;
    const bbStd = bbCfg.stdDev || 2;
    if (this.indicatorSeries.bbUpper && this.indicatorSeries.bbUpper.series && len >= bbPeriod) {
      const closes = this.candlesData.map(c => ({ time: Number(c.time), val: Number(c.close) }));
      const bb = this.calcBollingerBands(closes, bbPeriod, bbStd);
      if (bb.upper && bb.upper.length) {
        this.indicatorSeries.bbUpper.series.update({ time: t, value: bb.upper[bb.upper.length - 1].value });
        if (this.indicatorSeries.bbLower && this.indicatorSeries.bbLower.series) {
          this.indicatorSeries.bbLower.series.update({ time: t, value: bb.lower[bb.lower.length - 1].value });
        }
        if (this.indicatorSeries.bbMid && this.indicatorSeries.bbMid.series) {
          this.indicatorSeries.bbMid.series.update({ time: t, value: bb.mid[bb.mid.length - 1].value });
        }
      }
    }

    // RSI
    const rsiPeriod = this.getIndicatorSettings('rsi').period || 14;
    if (this.indicatorSeries.rsi && this.indicatorSeries.rsi.series && len >= rsiPeriod + 1) {
      const closes = this.candlesData.map(c => ({ time: Number(c.time), val: Number(c.close) }));
      const rsiArr = this.calcRSI(closes, rsiPeriod);
      if (rsiArr.length) {
        const lastRsi = rsiArr[rsiArr.length - 1];
        this.indicatorSeries.rsi.series.update({ time: t, value: lastRsi.value });
      }
    }

    // MACD
    const macdCfg = this.getIndicatorSettings('macd');
    const macdFast = macdCfg.fast || 12;
    const macdSlow = macdCfg.slow || 26;
    const macdSignal = macdCfg.signal || 9;
    if (this.indicatorSeries.macdLine && this.indicatorSeries.macdLine.series && len >= macdSlow) {
      const closes = this.candlesData.map(c => ({ time: Number(c.time), val: Number(c.close) }));
      const macd = this.calcMACD(closes, macdFast, macdSlow, macdSignal);
      if (macd.macdLine && macd.macdLine.length) {
        const lastM = macd.macdLine[macd.macdLine.length - 1];
        this.indicatorSeries.macdLine.series.update({ time: t, value: lastM.value });
      }
      if (macd.signalLine && macd.signalLine.length && this.indicatorSeries.signalLine && this.indicatorSeries.signalLine.series) {
        const lastS = macd.signalLine[macd.signalLine.length - 1];
        this.indicatorSeries.signalLine.series.update({ time: t, value: lastS.value });
      }
      if (macd.hist && macd.hist.length && this.indicatorSeries.macdHist && this.indicatorSeries.macdHist.series) {
        const lastH = macd.hist[macd.hist.length - 1];
        this.indicatorSeries.macdHist.series.update({
          time: t,
          value: lastH.value,
          color: lastH.value >= 0 ? '#10b981' : '#ef4444'
        });
      }
    }

    // VWAP
    if (this.indicatorSeries.vwap && this.indicatorSeries.vwap.series) {
      const vwapArr = this.calcVWAP(this.candlesData);
      if (vwapArr.length) {
        this.indicatorSeries.vwap.series.update({ time: t, value: vwapArr[vwapArr.length - 1].value });
      }
    }

    // Supertrend
    if (this.indicatorSeries.supertrend && this.indicatorSeries.supertrend.series) {
      const stCfg = this.getIndicatorSettings('supertrend');
      const stArr = this.calcSupertrend(this.candlesData, stCfg.period || 10, stCfg.multiplier || 3);
      if (stArr.length) {
        this.indicatorSeries.supertrend.series.update({ time: t, value: stArr[stArr.length - 1].value });
      }
    }

    // Ichimoku Tenkan / Kijun live update
    if (this.activeIndicators.ichimoku && this.indicatorSeries.ichimokuTenkan?.series) {
      const ichCfg = this.getIndicatorSettings('ichimoku');
      const tp = ichCfg.tenkanPeriod || 9;
      const kp = ichCfg.kijunPeriod || 26;
      const hlMid = (period) => {
        if (this.candlesData.length < period) return null;
        let maxH = -Infinity, minL = Infinity;
        for (let idx = this.candlesData.length - period; idx < this.candlesData.length; idx++) {
          const bar = this.candlesData[idx];
          if (Number(bar.high) > maxH) maxH = Number(bar.high);
          if (Number(bar.low) < minL) minL = Number(bar.low);
        }
        return (maxH + minL) / 2;
      };
      const tVal = hlMid(tp);
      const kVal = hlMid(kp);
      try { if (tVal != null) this.indicatorSeries.ichimokuTenkan.series.update({ time: t, value: tVal }); } catch (_) {}
      try { if (kVal != null && this.indicatorSeries.ichimokuKijun?.series) this.indicatorSeries.ichimokuKijun.series.update({ time: t, value: kVal }); } catch (_) {}
    }
  },

  saveIndicatorsState() {
    try {
      localStorage.setItem('egx_active_indicators', JSON.stringify(this.activeIndicators));
    } catch(e) {}
  },

  syncModalIndicatorCheckboxes() {
    try {
      for (const [k, v] of Object.entries(this.activeIndicators || {})) {
        const chk = document.getElementById('ind_m_' + k);
        if (chk) chk.checked = Boolean(v);
      }
      const btnPa = document.getElementById('btnMoreTogglePriceAction');
      if (btnPa) btnPa.classList.toggle('is-active', Boolean(this.activeIndicators && this.activeIndicators.vip_price_action));
      const btnCp = document.getElementById('btnMoreToggleChartPatterns');
      if (btnCp) btnCp.classList.toggle('is-active', Boolean(this.activeIndicators && this.activeIndicators.vip_chart_patterns));
    } catch (e) {}
  },

  setIndicatorState(name, active) {
    this.activeIndicators[name] = active;
    this.saveIndicatorsState();
    this.syncModalIndicatorCheckboxes();
    this.renderAllIndicators();
    this.resize();
    this.updateIndicatorsLegend();
    this.renderLatestOhlc();
    this.redrawCanvas();
    this.isReadyForTicks = true;
  },

  toggleIndicator(name) {
    this.activeIndicators[name] = !this.activeIndicators[name];
    this.saveIndicatorsState();
    this.syncModalIndicatorCheckboxes();
    this.renderAllIndicators();
    this.resize();
    this.updateIndicatorsLegend();
    this.renderLatestOhlc();
    this.redrawCanvas();
    this.isReadyForTicks = true;
  },

  // رسم جميع المؤشرات النشطة (بدون بطاقات نصية مغطية للشموع title: '')
  renderAllIndicators() {
    if (!this.mainChart || !this.subChart || !this.candlesData.length) return;

    Object.values(this.indicatorSeries).forEach(s => {
      try {
        if (s.isSub) this.subChart.removeSeries(s.series);
        else this.mainChart.removeSeries(s.series);
      } catch (e) {}
    });
    this.indicatorSeries = {};

    const seen = new Set();
    const closes = [];
    [...this.candlesData].sort((a, b) => a.time - b.time).forEach(c => {
      if (!seen.has(c.time)) {
        seen.add(c.time);
        closes.push({ time: Number(c.time), val: Number(c.close) });
      }
    });

    // 1. EMA 20
    if (this.activeIndicators.ema20) {
      const cfg = this.getIndicatorSettings('ema20');
      const data = this.calcEMA(closes, cfg.period || 20);
      const s = this.mainChart.addLineSeries({
        color: cfg.color || '#a855f7',
        lineWidth: cfg.lineWidth || 2,
        title: '', // فارغ لمنع تغطية الشموع
        priceLineVisible: false,
        lastValueVisible: false
      });
      s.setData(data);
      this.indicatorSeries.ema20 = { series: s, isSub: false, name: `EMA (${cfg.period || 20})` };
    }

    // 2. EMA 50
    if (this.activeIndicators.ema50) {
      const cfg = this.getIndicatorSettings('ema50');
      const data = this.calcEMA(closes, cfg.period || 50);
      const s = this.mainChart.addLineSeries({
        color: cfg.color || '#0ea5e9',
        lineWidth: cfg.lineWidth || 2,
        title: '',
        priceLineVisible: false,
        lastValueVisible: false
      });
      s.setData(data);
      this.indicatorSeries.ema50 = { series: s, isSub: false, name: `EMA (${cfg.period || 50})` };
    }

    // 3. EMA 200
    if (this.activeIndicators.ema200) {
      const cfg = this.getIndicatorSettings('ema200');
      const data = this.calcEMA(closes, cfg.period || 200);
      const s = this.mainChart.addLineSeries({
        color: cfg.color || '#ec4899',
        lineWidth: cfg.lineWidth || 2,
        title: '',
        priceLineVisible: false,
        lastValueVisible: false
      });
      s.setData(data);
      this.indicatorSeries.ema200 = { series: s, isSub: false, name: `EMA (${cfg.period || 200})` };
    }

    // 4. Bollinger Bands
    if (this.activeIndicators.bb) {
      const cfg = this.getIndicatorSettings('bb');
      const bb = this.calcBollingerBands(closes, cfg.period || 20, cfg.stdDev || 2);
      const upper = this.mainChart.addLineSeries({ color: cfg.color || '#06b6d4', lineWidth: cfg.lineWidth || 1, title: '', priceLineVisible: false, lastValueVisible: false });
      const lower = this.mainChart.addLineSeries({ color: cfg.color || '#06b6d4', lineWidth: cfg.lineWidth || 1, title: '', priceLineVisible: false, lastValueVisible: false });
      const mid = this.mainChart.addLineSeries({ color: '#64748b', lineWidth: 1, lineStyle: 2, title: '', priceLineVisible: false, lastValueVisible: false });
      upper.setData(bb.upper);
      lower.setData(bb.lower);
      mid.setData(bb.mid);
      this.indicatorSeries.bbUpper = { series: upper, isSub: false, name: `بولينجر (${cfg.period || 20})` };
      this.indicatorSeries.bbLower = { series: lower, isSub: false };
      this.indicatorSeries.bbMid = { series: mid, isSub: false };
    }

    // 5. VWAP
    if (this.activeIndicators.vwap) {
      const cfg = this.getIndicatorSettings('vwap');
      const data = this.calcVWAP(this.candlesData);
      const s = this.mainChart.addLineSeries({
        color: cfg.color || '#f59e0b',
        lineWidth: cfg.lineWidth || 2,
        title: '',
        priceLineVisible: false,
        lastValueVisible: false
      });
      s.setData(data);
      this.indicatorSeries.vwap = { series: s, isSub: false, name: 'VWAP' };
    }

    // 6. Supertrend
    if (this.activeIndicators.supertrend) {
      const cfg = this.getIndicatorSettings('supertrend');
      const data = this.calcSupertrend(this.candlesData, cfg.period || 10, cfg.multiplier || 3);
      const s = this.mainChart.addLineSeries({
        color: cfg.color || '#10b981',
        lineWidth: cfg.lineWidth || 2,
        title: '',
        priceLineVisible: false,
        lastValueVisible: false
      });
      s.setData(data);
      this.indicatorSeries.supertrend = { series: s, isSub: false, name: `Supertrend (${cfg.period || 10}, ${cfg.multiplier || 3})` };
    }

    // 7. Ichimoku Cloud
    if (this.activeIndicators.ichimoku) {
      const cfg = this.getIndicatorSettings('ichimoku');
      const ich = this.calcIchimoku(this.candlesData, cfg.tenkanPeriod || 9, cfg.kijunPeriod || 26, cfg.spanBPeriod || 52);
      const sTenkan = this.mainChart.addLineSeries({ color: cfg.color || '#0284c7', lineWidth: cfg.lineWidth || 1.5, title: '', priceLineVisible: false, lastValueVisible: false });
      const sKijun = this.mainChart.addLineSeries({ color: cfg.kijunColor || '#dc2626', lineWidth: cfg.lineWidth || 1.5, title: '', priceLineVisible: false, lastValueVisible: false });
      const sSpanA = this.mainChart.addLineSeries({ color: '#16a34a', lineWidth: 1, lineStyle: 2, title: '', priceLineVisible: false, lastValueVisible: false });
      const sSpanB = this.mainChart.addLineSeries({ color: '#e11d48', lineWidth: 1, lineStyle: 2, title: '', priceLineVisible: false, lastValueVisible: false });
      sTenkan.setData(ich.tenkan);
      sKijun.setData(ich.kijun);
      sSpanA.setData(ich.spanA);
      sSpanB.setData(ich.spanB);
      this.indicatorSeries.ichimokuTenkan = { series: sTenkan, isSub: false, name: `إيشيموكو (${cfg.tenkanPeriod || 9}, ${cfg.kijunPeriod || 26}, ${cfg.spanBPeriod || 52})` };
      this.indicatorSeries.ichimokuKijun = { series: sKijun, isSub: false };
      this.indicatorSeries.ichimokuSpanA = { series: sSpanA, isSub: false };
      this.indicatorSeries.ichimokuSpanB = { series: sSpanB, isSub: false };
    }

    // 8. RSI 14
    if (this.activeIndicators.rsi) {
      const cfg = this.getIndicatorSettings('rsi');
      const rsiData = this.calcRSI(closes, cfg.period || 14);
      const s = this.subChart.addLineSeries({ color: cfg.color || '#f43f5e', lineWidth: cfg.lineWidth || 2, title: '' });
      s.setData(rsiData);
      s.createPriceLine({ price: cfg.overbought || 70, color: 'rgba(239, 68, 68, 0.6)', lineWidth: 1, lineStyle: 2 });
      s.createPriceLine({ price: cfg.oversold || 30, color: 'rgba(16, 185, 129, 0.6)', lineWidth: 1, lineStyle: 2 });
      this.indicatorSeries.rsi = { series: s, isSub: true, name: `RSI (${cfg.period || 14})` };
    }

    // 9. MACD
    if (this.activeIndicators.macd) {
      const cfg = this.getIndicatorSettings('macd');
      const macd = this.calcMACD(closes, cfg.fast || 12, cfg.slow || 26, cfg.signal || 9);
      const macdLine = this.subChart.addLineSeries({ color: cfg.macdColor || '#38bdf8', lineWidth: 1.5, title: '' });
      const signalLine = this.subChart.addLineSeries({ color: cfg.signalColor || '#f59e0b', lineWidth: 1.5, title: '' });
      const hist = this.subChart.addHistogramSeries({ title: '' });

      macdLine.setData(macd.macdLine);
      signalLine.setData(macd.signalLine);
      hist.setData(macd.hist);
      this.indicatorSeries.macdLine = { series: macdLine, isSub: true, name: `MACD (${cfg.fast || 12}, ${cfg.slow || 26})` };
      this.indicatorSeries.signalLine = { series: signalLine, isSub: true };
      this.indicatorSeries.macdHist = { series: hist, isSub: true };
    }

    // VIP 1: VWAP Standard Deviation Bands (±1σ / ±2σ)
    if (this.activeIndicators.vip_vwap_bands) {
      const cfg = this.getIndicatorSettings('vip_vwap_bands');
      const mult1 = Number(cfg.stdDev1 || 1.0);
      const mult2 = Number(cfg.stdDev2 || 2.0);
      const lw = Number(cfg.lineWidth || 1);
      const c1 = cfg.color || '#fbbf24';
      const sortedC = [...this.candlesData].sort((a, b) => a.time - b.time);
      let cVol = 0, cPV = 0, cPV2 = 0, curDay = null;
      const u1 = [], l1 = [], u2 = [], l2 = [];
      for (const c of sortedC) {
        const dStr = this.getCairoPartsFrontend(c.time).dateStr;
        if (dStr !== curDay) { curDay = dStr; cVol = 0; cPV = 0; cPV2 = 0; }
        const tp = (Number(c.high) + Number(c.low) + Number(c.close)) / 3;
        if (!Number.isFinite(tp)) continue;
        const v = Math.max(1, Number(c.volume) || 0);
        cVol += v; cPV += tp * v; cPV2 += tp * tp * v;
        const vw = cPV / cVol;
        const sd = Math.sqrt(Math.max(0, cPV2 / cVol - vw * vw));
        u1.push({ time: Number(c.time), value: vw + mult1 * sd });
        l1.push({ time: Number(c.time), value: vw - mult1 * sd });
        u2.push({ time: Number(c.time), value: vw + mult2 * sd });
        l2.push({ time: Number(c.time), value: vw - mult2 * sd });
      }
      const sU1 = this.mainChart.addLineSeries({ color: c1, lineWidth: lw, lineStyle: 2, title: '', priceLineVisible: false, lastValueVisible: false });
      const sL1 = this.mainChart.addLineSeries({ color: c1, lineWidth: lw, lineStyle: 2, title: '', priceLineVisible: false, lastValueVisible: false });
      const sU2 = this.mainChart.addLineSeries({ color: 'rgba(239, 68, 68, 0.7)', lineWidth: lw, lineStyle: 1, title: '', priceLineVisible: false, lastValueVisible: false });
      const sL2 = this.mainChart.addLineSeries({ color: 'rgba(16, 185, 129, 0.7)', lineWidth: lw, lineStyle: 1, title: '', priceLineVisible: false, lastValueVisible: false });
      sU1.setData(u1); sL1.setData(l1); sU2.setData(u2); sL2.setData(l2);
      this.indicatorSeries.vip_vwap_u1 = { series: sU1, isSub: false, name: `VIP VWAP ±${mult1}σ/±${mult2}σ` };
      this.indicatorSeries.vip_vwap_l1 = { series: sL1, isSub: false };
      this.indicatorSeries.vip_vwap_u2 = { series: sU2, isSub: false };
      this.indicatorSeries.vip_vwap_l2 = { series: sL2, isSub: false };
    }

    // VIP 2: True Multi-Session MVWAP (Up to 5 Cairo sessions)
    if (this.activeIndicators.vip_mvwap) {
      const cfg = this.getIndicatorSettings('vip_mvwap');
      const mvwapArr = this.calcMVWAP(this.candlesData, 5);
      const sMv = this.mainChart.addLineSeries({ color: cfg.color || '#f59e0b', lineWidth: cfg.lineWidth || 2, lineStyle: 3, title: '', priceLineVisible: false, lastValueVisible: false });
      sMv.setData(mvwapArr);
      this.indicatorSeries.vip_mvwap = { series: sMv, isSub: false, name: 'VIP MVWAP Close' };
    }

    // VIP SubChart Indicators (CVD, RVOL, TTM Squeeze, RS vs EGX30) — Web Worker accelerated
    if (this.activeIndicators.vip_cvd || this.activeIndicators.vip_rvol || this.activeIndicators.vip_squeeze || this.activeIndicators.vip_rs) {
      const cvdCfg = this.getIndicatorSettings('vip_cvd');
      const rvolCfg = this.getIndicatorSettings('vip_rvol');
      const sqzCfg = this.getIndicatorSettings('vip_squeeze');
      const rsCfg = this.getIndicatorSettings('vip_rs');
      const sqzPeriod = Math.max(5, Number(sqzCfg.period || 20));
      const rvolSpike = Number(rvolCfg.spikeThreshold || 2.0);
      const egx30Ret = Number((this.quantOverlayData && this.quantOverlayData.egx30ChangePct) ?? (typeof window !== 'undefined' ? window._egx30ChangePct : 0) ?? 0);

      const sortedC = [...this.candlesData].sort((a, b) => a.time - b.time);
      const lastBar = sortedC.length ? sortedC[sortedC.length - 1] : null;
      const lastBarSig = lastBar ? `${lastBar.time}_${lastBar.high}_${lastBar.low}_${lastBar.close}_${lastBar.volume || 0}` : '0';
      const vipColors = {
        cvdUp: cvdCfg.upColor || '#10b981',
        cvdDown: cvdCfg.downColor || '#ef4444',
        rvolSpikeColor: rvolCfg.color || '#fbbf24',
        sqzUpColor: sqzCfg.color || '#10b981',
        sqzDownColor: '#ef4444'
      };
      const wKey = `${this.currentSymbol}_${sortedC.length}_${lastBarSig}_${egx30Ret}_${sqzPeriod}_${rvolSpike}_${vipColors.cvdUp}_${vipColors.cvdDown}_${vipColors.rvolSpikeColor}_${vipColors.sqzUpColor}`;
      let workerCached = this._workerVipCache.get(wKey);

      if (workerCached) {
        this._workerVipReqId = ++this._workerReqId;
        this._workerPendingKey = null;
      } else if (this.quantWorker) {
        const reqId = ++this._workerReqId;
        this._workerVipReqId = reqId;
        this._workerPendingKey = wKey;
        try {
          this.quantWorker.postMessage({
            id: reqId,
            type: 'CALC_VIP_SERIES',
            payload: { candles: sortedC, egx30ReturnPct: egx30Ret, sqzPeriod, rvolSpike, colors: vipColors }
          });
        } catch (_) {}
      }

      const cvdData = workerCached ? workerCached.cvd : [];
      const rvolData = workerCached ? workerCached.rvol : [];
      const sqzData = workerCached ? workerCached.squeeze : [];
      const rsData = workerCached ? workerCached.rs : [];

      if (!workerCached) {
        const vols = sortedC.map(c => Number(c.volume || 0));
        const rvolPeriod = 20;
        let rvolPrevSum = 0;
        let runCvd = 0;
        const latestDayKey = sortedC.length ? this.getCairoPartsFrontend(sortedC[sortedC.length - 1].time).dateStr : '';
        let latestDayBaseClose = 0;
        let latestDayFirstIdx = Math.max(0, sortedC.length - 1);
        for (let k = 0; k < sortedC.length; k++) {
          if (this.getCairoPartsFrontend(sortedC[k].time).dateStr === latestDayKey) {
            latestDayFirstIdx = k;
            latestDayBaseClose = k > 0
              ? Number(sortedC[k - 1].close || sortedC[k].open || sortedC[k].close || 0)
              : Number(sortedC[k].open || sortedC[k].close || 0);
            break;
          }
        }
        const latestDaySpan = Math.max(1, (sortedC.length - 1) - latestDayFirstIdx);
        let trSumInit = 0;
        let runningAtr = 0;
        for (let i = 0; i < sortedC.length; i++) {
          const c = sortedC[i];
          const tSec = Number(c.time);
          const hiBar = Number(c.high);
          const loBar = Number(c.low);
          const clBar = Number(c.close);
          const prevClBar = i > 0 ? Number(sortedC[i - 1].close) : clBar;
          const barTr = Math.max(hiBar - loBar, Math.abs(hiBar - prevClBar), Math.abs(loBar - prevClBar));
          if (i < sqzPeriod) {
            trSumInit += barTr;
            if (i === sqzPeriod - 1) runningAtr = trSumInit / sqzPeriod;
          } else {
            runningAtr = (runningAtr * (sqzPeriod - 1) + barTr) / sqzPeriod;
          }
          const rng = Math.max(0.0001, hiBar - loBar);
          const delta = Math.round(Number(c.volume || 0) * ((clBar - Number(c.open)) / rng));
          runCvd += delta;
          cvdData.push({ time: tSec, value: runCvd, color: delta >= 0 ? vipColors.cvdUp : vipColors.cvdDown });

          const prevWinLen = Math.min(i, rvolPeriod);
          const rollingAvgVol = prevWinLen > 0 ? (rvolPrevSum / prevWinLen) : vols[i];
          const rv = rollingAvgVol > 0 ? Number((vols[i] / rollingAvgVol).toFixed(2)) : 1;
          rvolPrevSum += vols[i];
          if (i >= rvolPeriod) rvolPrevSum -= vols[i - rvolPeriod];
          rvolData.push({ time: tSec, value: rv, color: rv >= rvolSpike ? vipColors.rvolSpikeColor : (rv >= 1.2 ? '#38bdf8' : 'rgba(148,163,184,0.45)') });

          const dKey = this.getCairoPartsFrontend(tSec).dateStr;
          let rsVal = 0;
          if (dKey === latestDayKey && latestDayBaseClose > 0) {
            const curDayRet = ((clBar - latestDayBaseClose) / latestDayBaseClose) * 100;
            const dayProgress = sortedC.length - 1 > latestDayFirstIdx ? ((i - latestDayFirstIdx) / latestDaySpan) : 1;
            rsVal = curDayRet - (egx30Ret * dayProgress);
          } else {
            const baseBar = i > 0 ? Number(sortedC[i - 1].close || c.open || clBar) : Number(c.open || clBar);
            rsVal = baseBar > 0 ? (((clBar - baseBar) / baseBar) * 100) : 0;
          }
          rsData.push({ time: tSec, value: Number(rsVal.toFixed(2)) });

          if (i >= sqzPeriod - 1) {
            const startIdx = i - sqzPeriod + 1;
            let sumClose = 0, maxHigh = -Infinity, minLow = Infinity;
            for (let j = startIdx; j <= i; j++) {
              const cj = sortedC[j];
              sumClose += Number(cj.close);
              if (Number(cj.high) > maxHigh) maxHigh = Number(cj.high);
              if (Number(cj.low) < minLow) minLow = Number(cj.low);
            }
            const sma = sumClose / sqzPeriod;
            let variance = 0;
            for (let j = startIdx; j <= i; j++) {
              const d = Number(sortedC[j].close) - sma;
              variance += d * d;
            }
            const sd = Math.sqrt(variance / sqzPeriod);
            const atr = sqzPeriod > 1 ? runningAtr : sd;
            const isSqueezed = (sma + 2 * sd) < (sma + 1.5 * atr) && (sma - 2 * sd) > (sma - 1.5 * atr);
            const midHL = (maxHigh + minLow) / 2;
            const mom = Number((clBar - (midHL + sma) / 2).toFixed(3));
            sqzData.push({ time: tSec, value: mom, isSqueezed, color: mom >= 0 ? vipColors.sqzUpColor : vipColors.sqzDownColor });
          }
        }
      }

      if (this.activeIndicators.vip_cvd) {
        const sCvd = this.subChart.addHistogramSeries({ title: '' });
        sCvd.setData(cvdData);
        this.indicatorSeries.vip_cvd = { series: sCvd, isSub: true, name: 'VIP CVD' };
      }
      if (this.activeIndicators.vip_rvol) {
        const sRvol = this.subChart.addHistogramSeries({ title: '' });
        sRvol.setData(rvolData);
        this.indicatorSeries.vip_rvol = { series: sRvol, isSub: true, name: 'VIP RVOL' };
      }
      if (this.activeIndicators.vip_squeeze) {
        const sSqz = this.subChart.addHistogramSeries({ title: '' });
        sSqz.setData(sqzData);
        this.indicatorSeries.vip_squeeze = { series: sSqz, isSub: true, name: 'VIP TTM Squeeze' };
      }
      if (this.activeIndicators.vip_rs) {
        const sRs = this.subChart.addLineSeries({ color: rsCfg.color || '#fbbf24', lineWidth: rsCfg.lineWidth || 2, title: '' });
        sRs.setData(rsData);
        this.indicatorSeries.vip_rs = { series: sRs, isSub: true, name: 'VIP RS vs EGX30' };
      }
    }
  },

  getIndicatorValue(key) {
    if (!this.candlesData || !this.candlesData.length) return '';
    const last = this.candlesData[this.candlesData.length - 1];
    const len = this.candlesData.length;
    if (key === 'volume') {
      const v = Number(last.volume || 0);
      if (v >= 1000000) return (v / 1000000).toFixed(2) + 'M';
      if (v >= 1000) return (v / 1000).toFixed(1) + 'K';
      return v > 0 ? v.toLocaleString() : '';
    }
    const closes = this.candlesData.map(c => ({ time: c.time, val: Number(c.close) }));
    if (key === 'ema20') {
      const p = this.getIndicatorSettings('ema20').period || 20;
      if (len >= 5) {
        const ema = this.calcEMA(closes, p);
        return ema.length ? this.formatChartPrice(ema[ema.length - 1].value) : '';
      }
    }
    if (key === 'ema50') {
      const p = this.getIndicatorSettings('ema50').period || 50;
      if (len >= 10) {
        const ema = this.calcEMA(closes, p);
        return ema.length ? this.formatChartPrice(ema[ema.length - 1].value) : '';
      }
    }
    if (key === 'ema200') {
      const p = this.getIndicatorSettings('ema200').period || 200;
      if (len >= 20) {
        const ema = this.calcEMA(closes, p);
        return ema.length ? this.formatChartPrice(ema[ema.length - 1].value) : '';
      }
    }
    if (key === 'vwap') {
      const v = this.calcVWAP(this.candlesData);
      return v.length ? this.formatChartPrice(v[v.length - 1].value) : '';
    }
    if (key === 'supertrend') {
      const cfg = this.getIndicatorSettings('supertrend');
      const st = this.calcSupertrend(this.candlesData, cfg.period || 10, cfg.multiplier || 3);
      return st.length ? this.formatChartPrice(st[st.length - 1].value) : '';
    }
    if (key === 'rsi') {
      const p = this.getIndicatorSettings('rsi').period || 14;
      if (len >= p + 1) {
        const rsi = this.calcRSI(closes, p);
        return rsi.length ? rsi[rsi.length - 1].value.toFixed(2) : '';
      }
    }
    if (key === 'bb') {
      const p = this.getIndicatorSettings('bb').period || 20;
      const std = this.getIndicatorSettings('bb').stdDev || 2;
      if (len >= p) {
        const bb = this.calcBollingerBands(closes, p, std);
        if (bb.upper.length) {
          return `${this.formatChartPrice(bb.upper[bb.upper.length - 1].value)} | ${this.formatChartPrice(bb.lower[bb.lower.length - 1].value)}`;
        }
      }
    }
    if (key === 'macd') {
      const fast = this.getIndicatorSettings('macd').fast || 12;
      const slow = this.getIndicatorSettings('macd').slow || 26;
      const sig = this.getIndicatorSettings('macd').signal || 9;
      if (len >= slow) {
        const macd = this.calcMACD(closes, fast, slow, sig);
        if (macd.macdLine && macd.macdLine.length) {
          const m = macd.macdLine[macd.macdLine.length - 1].value;
          return m.toFixed(2);
        }
      }
    }
    if (key === 'ichimoku') {
      const cfg = this.getIndicatorSettings('ichimoku');
      const ich = this.calcIchimoku(this.candlesData, cfg.tenkanPeriod || 9, cfg.kijunPeriod || 26, cfg.spanBPeriod || 52);
      if (ich.tenkan.length && ich.kijun.length) {
        return `${this.formatChartPrice(ich.tenkan[ich.tenkan.length - 1].value)} / ${this.formatChartPrice(ich.kijun[ich.kijun.length - 1].value)}`;
      }
    }
    if (key === 'vip_cvd') {
      if (this.quantOverlayData && this.quantOverlayData.tape && this.quantOverlayData.tape.cvd != null) {
        const cvd = Number(this.quantOverlayData.tape.cvd);
        const sign = cvd > 0 ? '+' : '';
        return Math.abs(cvd) >= 1000 ? `${sign}${(cvd / 1000).toFixed(1)}K` : `${sign}${cvd}`;
      }
      let runCvd = 0;
      for (const c of this.candlesData) {
        const rng = Math.max(0.0001, Number(c.high) - Number(c.low));
        runCvd += Math.round(Number(c.volume || 0) * ((Number(c.close) - Number(c.open)) / rng));
      }
      const sign = runCvd > 0 ? '+' : '';
      return Math.abs(runCvd) >= 1000 ? `${sign}${(runCvd / 1000).toFixed(1)}K` : `${sign}${runCvd}`;
    }
    if (key === 'vip_rvol') {
      if (this.quantOverlayData && this.quantOverlayData.rvol != null) {
        return `${Number(this.quantOverlayData.rvol).toFixed(2)}x`;
      }
      const prior20 = this.candlesData.slice(-21, -1).map(c => Number(c.volume || 0));
      const avgV = prior20.length ? prior20.reduce((s, v) => s + v, 0) / prior20.length : Number(last.volume || 1);
      const rv = avgV > 0 ? (Number(last.volume || 0) / avgV) : 1;
      return `${rv.toFixed(2)}x`;
    }
    if (key === 'vip_vwap_bands') {
      if (this.quantOverlayData && this.quantOverlayData.vwap && this.quantOverlayData.vwap.upper1 > 0) {
        return `${this.formatChartPrice(this.quantOverlayData.vwap.upper1)} | ${this.formatChartPrice(this.quantOverlayData.vwap.lower1)}`;
      }
      const v = this.calcVWAP(this.candlesData);
      return v.length ? this.formatChartPrice(v[v.length - 1].value) : '';
    }
    if (key === 'vip_mvwap') {
      if (this.quantOverlayData && this.quantOverlayData.vwap && this.quantOverlayData.vwap.mvwap > 0) {
        return this.formatChartPrice(this.quantOverlayData.vwap.mvwap);
      }
      const v = this.calcMVWAP(this.candlesData, 5);
      return v.length ? this.formatChartPrice(v[v.length - 1].value) : '';
    }
    if (key === 'vip_smc') {
      const smc = this.quantOverlayData?.smc;
      if (smc) {
        if (smc.bos?.type) return smc.bos.type === 'BULLISH_BOS' ? 'BOS صاعد' : 'BOS هابط';
        if (smc.choch?.type) return smc.choch.type === 'BULLISH_CHOCH' ? 'CHoCH صاعد' : 'CHoCH هابط';
        return `FVG:${(smc.fvgZones || []).length} OB:${(smc.orderBlocks || []).length}`;
      }
      return 'نشط';
    }
    if (key === 'vip_squeeze') {
      const sqz = this.quantOverlayData?.squeeze;
      if (sqz) {
        return `${(sqz.isSqueezed || sqz.squeezeOn) ? '🔥 انضغاط' : 'انطلاق'} (${Number(sqz.momentum || 0).toFixed(2)})`;
      }
      return 'نشط';
    }
    if (key === 'vip_heat_zones') {
      const hz = this.quantOverlayData?.book?.heatZones;
      return Array.isArray(hz) && hz.length ? `${hz.length} جدران` : 'رصد الدفتر';
    }
    if (key === 'vip_liquidity') {
      const cfg = this.getIndicatorSettings('vip_liquidity');
      const zones = this.computeLiquidityZones(this.candlesData, cfg);
      if (!zones.length) return 'مسح السيولة';
      const totalNet = zones.reduce((acc, z) => acc + (Number(z.netDelta) || 0), 0);
      const absN = Math.abs(totalNet);
      const deltaFmt = absN >= 1e6 ? `${(totalNet / 1e6).toFixed(2)}M` : (absN >= 1e3 ? `${(totalNet / 1e3).toFixed(1)}K` : `${Math.round(totalNet)}`);
      return `${zones.length} مناطق (${totalNet >= 0 ? '+' : ''}${deltaFmt})`;
    }
    if (key === 'vip_footprint') {
      const div = this.quantOverlayData?.tape?.cvdDivergence;
      if (div === 'bullish') return 'امتصاص شرائي';
      if (div === 'bearish') return 'تصريف بيعي';
      const buyPct = this.quantOverlayData?.tape?.buyPct;
      return buyPct != null ? `شراء ${buyPct}%` : 'متوازن';
    }
    if (key === 'vip_rs') {
      if (this.quantOverlayData && this.quantOverlayData.rsVsEgx30 != null) {
        const rs = Number(this.quantOverlayData.rsVsEgx30);
        return `${rs > 0 ? '+' : ''}${rs.toFixed(2)}%`;
      }
      const latestDayKey = this.getCairoPartsFrontend(last.time).dateStr;
      let baseClose = Number(this.candlesData[0]?.open || this.candlesData[0]?.close || 1);
      for (let k = 0; k < this.candlesData.length; k++) {
        if (this.getCairoPartsFrontend(this.candlesData[k].time).dateStr === latestDayKey) {
          baseClose = k > 0
            ? Number(this.candlesData[k - 1].close || this.candlesData[k].open || 1)
            : Number(this.candlesData[k].open || this.candlesData[k].close || 1);
          break;
        }
      }
      const rawPct = baseClose > 0 ? ((Number(last.close) - baseClose) / baseClose) * 100 : 0;
      const egx30Ret = Number(typeof window !== 'undefined' ? (window._egx30ChangePct || 0) : 0);
      const rsPct = rawPct - egx30Ret;
      return `${rsPct > 0 ? '+' : ''}${rsPct.toFixed(2)}%`;
    }
    if (key === 'vip_price_action') {
      const cfg = this.getIndicatorSettings('vip_price_action');
      const list = this.computePriceActionPatternsCached(this.candlesData, cfg);
      if (!list.length) return 'مسح الشموع';
      const latest = list[list.length - 1];
      return `${latest.nameAr} • ${list.length}`;
    }
    if (key === 'vip_chart_patterns') {
      const cfg = this.getIndicatorSettings('vip_chart_patterns');
      const list = this.computeClassicalPatternsCached(this.candlesData, cfg);
      if (!list.length) return 'لا يوجد نموذج';
      const top = list[0];
      const sign = top.targetPct >= 0 ? '+' : '';
      return `${top.nameAr} 🎯 ${this.formatChartPrice(top.targetPrice)} (${sign}${top.targetPct}%)`;
    }
    return '';
  },

  // حفظ واستعادة حالة طي/إظهار أسماء المؤشرات
  toggleLegendCollapse() {
    this.isLegendCollapsed = !this.isLegendCollapsed;
    localStorage.setItem('egx_legend_collapsed', this.isLegendCollapsed ? '1' : '0');
    this.updateIndicatorsLegend();
  },

  defaultIndicatorSettings: {
    ema20: { name: 'المتوسط المتحرك الأسي EMA 20', period: 20, color: '#a855f7', lineWidth: 2 },
    ema50: { name: 'المتوسط المتحرك الأسي EMA 50', period: 50, color: '#0ea5e9', lineWidth: 2 },
    ema200: { name: 'المتوسط المتحرك الأسي EMA 200', period: 200, color: '#ec4899', lineWidth: 2 },
    vwap: { name: 'متوسط السعر المرجح بالحجم VWAP', color: '#f59e0b', lineWidth: 2 },
    supertrend: { name: 'مؤشر سوبر ترند Supertrend', period: 10, multiplier: 3, color: '#10b981', lineWidth: 2 },
    ichimoku: { name: 'سحابة إيشيموكو Ichimoku', tenkanPeriod: 9, kijunPeriod: 26, spanBPeriod: 52, color: '#0284c7', kijunColor: '#dc2626', lineWidth: 2 },
    bb: { name: 'بولينجر باندز Bollinger Bands', period: 20, stdDev: 2, color: '#06b6d4', lineWidth: 1 },
    rsi: { name: 'مؤشر القوة النسبية RSI', period: 14, color: '#f43f5e', lineWidth: 2, overbought: 70, oversold: 30 },
    macd: { name: 'مؤشر الماكد MACD', fast: 12, slow: 26, signal: 9, macdColor: '#38bdf8', signalColor: '#f59e0b' },
    vip_cvd: { name: 'VIP CVD (الدلتا التراكمية)', upColor: '#10b981', downColor: '#ef4444', color: '#10b981' },
    vip_rvol: { name: 'VIP RVOL (الحجم النسبي)', period: 20, spikeThreshold: 2.0, color: '#fbbf24' },
    vip_vwap_bands: { name: 'VIP VWAP ±1σ/±2σ', stdDev1: 1.0, stdDev2: 2.0, color: '#fbbf24', lineWidth: 1 },
    vip_mvwap: { name: 'VIP MVWAP Close', color: '#f59e0b', lineWidth: 2 },
    vip_smc: { name: 'VIP SMC (BOS / FVG / OB)', showFvg: true, showOb: true, color: '#38bdf8', obColor: '#fbbf24', opacity: 16 },
    vip_squeeze: { name: 'VIP TTM Squeeze', period: 20, mult: 2.0, color: '#10b981' },
    vip_heat_zones: { name: 'VIP Heat-Zones (مناطق السيولة)', maxZones: 6, bidColor: '#10b981', askColor: '#ef4444', color: '#fbbf24', opacity: 18 },
    vip_liquidity: { name: 'VIP Liquidity Zones (تكدس السيولة)', swingLen: 10, maxZones: 5, zoneMult: 1.0, mitigationMode: 'Wick', sideMode: 'Both', highlightMode: 'Nearest', bullColor: '#10b981', bearColor: '#ef4444', opacity: 35, showMidline: true, showDeltaBox: true, color: '#10b981' },
    vip_footprint: { name: 'VIP Footprint Delta', color: '#10b981', fontSize: 12 },
    vip_rs: { name: 'VIP RS vs EGX30', color: '#fbbf24', lineWidth: 2 },
    vip_price_action: { name: 'VIP Price Action (أنماط الشموع)', sensitivity: 'balanced', maxPatterns: 12, sideMode: 'Both', requireContext: true, showLabels: true, bullColor: '#10b981', bearColor: '#f43f5e', color: '#38bdf8' },
    vip_chart_patterns: { name: 'VIP Chart Patterns (النماذج الكلاسيكية + الأهداف)', sensitivity: 'balanced', maxPatterns: 2, showForming: true, showTargets: true, showInvalidation: true, opacity: 14, bullColor: '#10b981', bearColor: '#f43f5e', accentColor: '#38bdf8', color: '#38bdf8' }
  },

  getIndicatorSettings(key) {
    try {
      const saved = JSON.parse(localStorage.getItem('egx_ind_settings') || '{}');
      const merged = Object.assign({}, this.defaultIndicatorSettings[key], saved[key]);
      if (key === 'vip_liquidity' && merged.mitigationMode === 'Off' && merged.mitigationUserSet !== true) {
        merged.mitigationMode = 'Wick';
      }
      if (key === 'vip_liquidity' && merged.highlightMode !== 'All' && merged.highlightMode !== 'Nearest') {
        merged.highlightMode = 'Nearest';
      }
      return merged;
    } catch(e) {
      return Object.assign({}, this.defaultIndicatorSettings[key]);
    }
  },

  saveIndicatorSettings(key, newSettings) {
    try {
      const saved = JSON.parse(localStorage.getItem('egx_ind_settings') || '{}');
      saved[key] = Object.assign({}, this.getIndicatorSettings(key), newSettings);
      localStorage.setItem('egx_ind_settings', JSON.stringify(saved));
      this.renderAllIndicators();
      this.updateIndicatorsLegend();
    } catch(e) {}
  },

  resetIndicatorSettings(key) {
    try {
      const saved = JSON.parse(localStorage.getItem('egx_ind_settings') || '{}');
      delete saved[key];
      localStorage.setItem('egx_ind_settings', JSON.stringify(saved));
      this.renderAllIndicators();
      this.updateIndicatorsLegend();
    } catch(e) {}
  },

  activeIndSettingKey: null,
  _indSettingsInitialSnap: '',
  _indSettingsDirty: false,

  _readIndSettingsFormSnapshot() {
    const bodyEl = document.getElementById('indSetBody');
    if (!bodyEl) return '';
    const controls = bodyEl.querySelectorAll('input, select');
    return Array.from(controls)
      .map(el => `${el.id || el.name || ''}:${el.type === 'checkbox' ? el.checked : el.value}`)
      .join('|');
  },

  _setIndSettingsDirtyUI(isDirty, attention = false) {
    this._indSettingsDirty = Boolean(isDirty);
    const barEl = document.getElementById('indSetConfirmBar');
    const saveBtn = document.getElementById('indSetSaveBtn');
    if (barEl) {
      barEl.classList.toggle('hidden', !this._indSettingsDirty);
      barEl.classList.toggle('is-attention', Boolean(this._indSettingsDirty && attention));
    }
    if (saveBtn) {
      saveBtn.classList.toggle('is-dirty', this._indSettingsDirty);
    }
  },

  updateIndSettingsDirtyState() {
    const currentSnap = this._readIndSettingsFormSnapshot();
    const isChanged = currentSnap !== this._indSettingsInitialSnap;
    this._setIndSettingsDirtyUI(isChanged, false);
  },

  requestCloseIndicatorSettings() {
    if (this._indSettingsDirty) {
      this._setIndSettingsDirtyUI(true, true);
      return;
    }
    this.closeIndicatorSettings();
  },

  cancelIndicatorSettings() {
    this._setIndSettingsDirtyUI(false, false);
    this.closeIndicatorSettings();
  },

  openIndicatorSettings(key) {
    this.activeIndSettingKey = key;
    const modal = document.getElementById('indicatorSettingsModal');
    const titleEl = document.getElementById('indSetTitle');
    const bodyEl = document.getElementById('indSetBody');
    if (!modal || !bodyEl) return;

    const cfg = this.getIndicatorSettings(key);
    if (!cfg) return;

    if (titleEl) titleEl.innerText = `⚙️ إعدادات ${cfg.name || key.toUpperCase()}`;

    let html = '';
    if (key.startsWith('ema')) {
      html = `
        <div class="ind-set-row">
          <label>الفترة الزمنية (Period):</label>
          <input type="number" id="indSetPeriod" class="ind-set-input" value="${cfg.period || 20}" min="1" max="500">
        </div>
        <div class="ind-set-row">
          <label>لون الخط:</label>
          <input type="color" id="indSetColor" class="ind-set-color" value="${cfg.color || '#38bdf8'}">
        </div>
        <div class="ind-set-row">
          <label>سُمْك الخط:</label>
          <select id="indSetWidth" class="ind-set-select">
            <option value="1" ${cfg.lineWidth === 1 ? 'selected' : ''}>1 بكسل (رفيع)</option>
            <option value="2" ${cfg.lineWidth === 2 ? 'selected' : ''}>2 بكسل (متوسط)</option>
            <option value="3" ${cfg.lineWidth === 3 ? 'selected' : ''}>3 بكسل (عريض)</option>
          </select>
        </div>
      `;
    } else if (key === 'vwap') {
      html = `
        <div class="ind-set-row">
          <label>لون خط VWAP:</label>
          <input type="color" id="indSetColor" class="ind-set-color" value="${cfg.color || '#f59e0b'}">
        </div>
        <div class="ind-set-row">
          <label>سُمْك الخط:</label>
          <select id="indSetWidth" class="ind-set-select">
            <option value="1" ${cfg.lineWidth === 1 ? 'selected' : ''}>1 بكسل (رفيع)</option>
            <option value="2" ${cfg.lineWidth === 2 ? 'selected' : ''}>2 بكسل (متوسط)</option>
            <option value="3" ${cfg.lineWidth === 3 ? 'selected' : ''}>3 بكسل (عريض)</option>
          </select>
        </div>
      `;
    } else if (key === 'supertrend') {
      html = `
        <div class="ind-set-row">
          <label>فترة ATR (Period):</label>
          <input type="number" id="indSetPeriod" class="ind-set-input" value="${cfg.period || 10}" min="1" max="100">
        </div>
        <div class="ind-set-row">
          <label>المضاعف (Multiplier):</label>
          <input type="number" id="indSetMultiplier" class="ind-set-input" value="${cfg.multiplier || 3}" min="1" max="10" step="0.5">
        </div>
        <div class="ind-set-row">
          <label>لون الخط:</label>
          <input type="color" id="indSetColor" class="ind-set-color" value="${cfg.color || '#10b981'}">
        </div>
      `;
    } else if (key === 'rsi') {
      html = `
        <div class="ind-set-row">
          <label>فترة RSI (Period):</label>
          <input type="number" id="indSetPeriod" class="ind-set-input" value="${cfg.period || 14}" min="2" max="100">
        </div>
        <div class="ind-set-row">
          <label>لون خط RSI:</label>
          <input type="color" id="indSetColor" class="ind-set-color" value="${cfg.color || '#f43f5e'}">
        </div>
        <div class="ind-set-row">
          <label>مستوى تشبع الشراء (Overbought):</label>
          <input type="number" id="indSetOverbought" class="ind-set-input" value="${cfg.overbought || 70}" min="50" max="95">
        </div>
        <div class="ind-set-row">
          <label>مستوى تشبع البيع (Oversold):</label>
          <input type="number" id="indSetOversold" class="ind-set-input" value="${cfg.oversold || 30}" min="5" max="50">
        </div>
      `;
    } else if (key === 'bb') {
      html = `
        <div class="ind-set-row">
          <label>الفترة (Period):</label>
          <input type="number" id="indSetPeriod" class="ind-set-input" value="${cfg.period || 20}" min="2" max="100">
        </div>
        <div class="ind-set-row">
          <label>الانحراف المعياري (StdDev):</label>
          <input type="number" id="indSetStdDev" class="ind-set-input" value="${cfg.stdDev || 2}" min="0.5" max="5" step="0.5">
        </div>
        <div class="ind-set-row">
          <label>لون الحدود الخارجية:</label>
          <input type="color" id="indSetColor" class="ind-set-color" value="${cfg.color || '#06b6d4'}">
        </div>
      `;
    } else if (key === 'macd') {
      html = `
        <div class="ind-set-row">
          <label>المتوسط السريع (Fast):</label>
          <input type="number" id="indSetFast" class="ind-set-input" value="${cfg.fast || 12}" min="2" max="50">
        </div>
        <div class="ind-set-row">
          <label>المتوسط البطيء (Slow):</label>
          <input type="number" id="indSetSlow" class="ind-set-input" value="${cfg.slow || 26}" min="5" max="100">
        </div>
        <div class="ind-set-row">
          <label>فترة الإشارة (Signal):</label>
          <input type="number" id="indSetSignal" class="ind-set-input" value="${cfg.signal || 9}" min="1" max="50">
        </div>
        <div class="ind-set-row">
          <label>لون خط MACD:</label>
          <input type="color" id="indSetMacdColor" class="ind-set-color" value="${cfg.macdColor || '#38bdf8'}">
        </div>
        <div class="ind-set-row">
          <label>لون خط Signal:</label>
          <input type="color" id="indSetSignalColor" class="ind-set-color" value="${cfg.signalColor || '#f59e0b'}">
        </div>
      `;
    } else if (key === 'ichimoku') {
      html = `
        <div class="ind-set-row">
          <label>فترة Tenkan-Sen:</label>
          <input type="number" id="indSetTenkan" class="ind-set-input" value="${cfg.tenkanPeriod || 9}" min="2" max="60">
        </div>
        <div class="ind-set-row">
          <label>فترة Kijun-Sen:</label>
          <input type="number" id="indSetKijun" class="ind-set-input" value="${cfg.kijunPeriod || 26}" min="5" max="120">
        </div>
        <div class="ind-set-row">
          <label>لون خط Tenkan:</label>
          <input type="color" id="indSetColor" class="ind-set-color" value="${cfg.color || '#0284c7'}">
        </div>
      `;
    } else if (key === 'vip_cvd') {
      html = `
        <div class="ind-set-row">
          <label>لون الدلتا الشرائية (+):</label>
          <input type="color" id="indSetUpColor" class="ind-set-color" value="${cfg.upColor || '#10b981'}">
        </div>
        <div class="ind-set-row">
          <label>لون الدلتا البيعية (-):</label>
          <input type="color" id="indSetDownColor" class="ind-set-color" value="${cfg.downColor || '#ef4444'}">
        </div>
      `;
    } else if (key === 'vip_rvol') {
      html = `
        <div class="ind-set-row">
          <label>حد فوران السيولة (Spike Threshold x):</label>
          <input type="number" id="indSetSpikeThreshold" class="ind-set-input" value="${cfg.spikeThreshold || 2.0}" min="1.1" max="10" step="0.1">
        </div>
        <div class="ind-set-row">
          <label>لون الفوران الذهبي:</label>
          <input type="color" id="indSetColor" class="ind-set-color" value="${cfg.color || '#fbbf24'}">
        </div>
      `;
    } else if (key === 'vip_vwap_bands') {
      html = `
        <div class="ind-set-row">
          <label>الانحراف الأول (±σ1):</label>
          <input type="number" id="indSetStdDev1" class="ind-set-input" value="${cfg.stdDev1 || 1.0}" min="0.5" max="4" step="0.25">
        </div>
        <div class="ind-set-row">
          <label>الانحراف الثاني (±σ2):</label>
          <input type="number" id="indSetStdDev2" class="ind-set-input" value="${cfg.stdDev2 || 2.0}" min="1" max="5" step="0.25">
        </div>
        <div class="ind-set-row">
          <label>لون النطاق الأول:</label>
          <input type="color" id="indSetColor" class="ind-set-color" value="${cfg.color || '#fbbf24'}">
        </div>
        <div class="ind-set-row">
          <label>سُمْك الخط:</label>
          <select id="indSetWidth" class="ind-set-select">
            <option value="1" ${cfg.lineWidth === 1 ? 'selected' : ''}>1 بكسل (رفيع)</option>
            <option value="2" ${cfg.lineWidth === 2 ? 'selected' : ''}>2 بكسل (متوسط)</option>
            <option value="3" ${cfg.lineWidth === 3 ? 'selected' : ''}>3 بكسل (عريض)</option>
          </select>
        </div>
      `;
    } else if (key === 'vip_mvwap' || key === 'vip_rs') {
      html = `
        <div class="ind-set-row">
          <label>لون الخط:</label>
          <input type="color" id="indSetColor" class="ind-set-color" value="${cfg.color || '#fbbf24'}">
        </div>
        <div class="ind-set-row">
          <label>سُمْك الخط:</label>
          <select id="indSetWidth" class="ind-set-select">
            <option value="1" ${cfg.lineWidth === 1 ? 'selected' : ''}>1 بكسل (رفيع)</option>
            <option value="2" ${cfg.lineWidth === 2 ? 'selected' : ''}>2 بكسل (متوسط)</option>
            <option value="3" ${cfg.lineWidth === 3 ? 'selected' : ''}>3 بكسل (عريض)</option>
          </select>
        </div>
      `;
    } else if (key === 'vip_squeeze') {
      html = `
        <div class="ind-set-row">
          <label>الفترة الزمنية (Period):</label>
          <input type="number" id="indSetPeriod" class="ind-set-input" value="${cfg.period || 20}" min="5" max="100">
        </div>
        <div class="ind-set-row">
          <label>لون الزخم الإيجابي:</label>
          <input type="color" id="indSetColor" class="ind-set-color" value="${cfg.color || '#10b981'}">
        </div>
      `;
    } else if (key === 'vip_heat_zones') {
      html = `
        <div class="ind-set-row">
          <label>أقصى عدد جدران معروضة:</label>
          <input type="number" id="indSetMaxZones" class="ind-set-input" value="${cfg.maxZones || 6}" min="1" max="15">
        </div>
        <div class="ind-set-row">
          <label>لون جدران الطلب (BID):</label>
          <input type="color" id="indSetBidColor" class="ind-set-color" value="${cfg.bidColor || '#10b981'}">
        </div>
        <div class="ind-set-row">
          <label>لون جدران العرض (ASK):</label>
          <input type="color" id="indSetAskColor" class="ind-set-color" value="${cfg.askColor || '#ef4444'}">
        </div>
        <div class="ind-set-row">
          <label for="indSetOpacity">شفافية المناطق:</label>
          <div class="ind-set-range-wrap">
            <input type="range" id="indSetOpacity" class="ind-set-range" min="10" max="90" step="5" value="${cfg.opacity ?? 18}" oninput="const v=document.getElementById('indSetOpacityVal');if(v)v.innerText=this.value+'%';">
            <span id="indSetOpacityVal" class="ind-set-range-val">${cfg.opacity ?? 18}%</span>
          </div>
        </div>
      `;
    } else if (key === 'vip_smc') {
      html = `
        <div class="ind-set-row">
          <label>لون مناطق الفجوات السعرية (FVG):</label>
          <input type="color" id="indSetColor" class="ind-set-color" value="${cfg.color || '#38bdf8'}">
        </div>
        <div class="ind-set-row">
          <label>لون البلوكات الشرائية/البيعية (OB):</label>
          <input type="color" id="indSetObColor" class="ind-set-color" value="${cfg.obColor || '#fbbf24'}">
        </div>
        <div class="ind-set-row">
          <label for="indSetOpacity">شفافية الفجوات (FVG):</label>
          <div class="ind-set-range-wrap">
            <input type="range" id="indSetOpacity" class="ind-set-range" min="10" max="90" step="5" value="${cfg.opacity ?? 16}" oninput="const v=document.getElementById('indSetOpacityVal');if(v)v.innerText=this.value+'%';">
            <span id="indSetOpacityVal" class="ind-set-range-val">${cfg.opacity ?? 16}%</span>
          </div>
        </div>
      `;
    } else if (key === 'vip_liquidity') {
      html = `
        <div class="ind-set-row">
          <label>طول الارتكاز (Swing Length):</label>
          <input type="number" id="indSetLiqSwingLen" class="ind-set-input" value="${cfg.swingLen || 10}" min="3" max="30">
        </div>
        <div class="ind-set-row">
          <label>عدد المناطق القصوى (Max Zones):</label>
          <input type="number" id="indSetLiqMaxZones" class="ind-set-input" value="${cfg.maxZones || 5}" min="1" max="12">
        </div>
        <div class="ind-set-row">
          <label>مضاعف سُمك المنطقة (ATR Mult):</label>
          <input type="number" id="indSetLiqZoneMult" class="ind-set-input" value="${cfg.zoneMult || 1.0}" min="0.3" max="3.0" step="0.1">
        </div>
        <div class="ind-set-row">
          <label>وضع الاختراق (Mitigation):</label>
          <select id="indSetLiqMitigation" class="ind-set-input">
            <option value="Wick" ${(cfg.mitigationMode || 'Wick') === 'Wick' ? 'selected' : ''}>Wick (اختفاء فور الاختراق بالذيل)</option>
            <option value="Close" ${cfg.mitigationMode === 'Close' ? 'selected' : ''}>Close (اختفاء فور الكسر بالإغلاق)</option>
            <option value="Off" ${cfg.mitigationMode === 'Off' ? 'selected' : ''}>Off (ممتدة بدون إلغاء)</option>
          </select>
        </div>
        <div class="ind-set-row">
          <label>نوع السيولة المعروضة (Side):</label>
          <select id="indSetLiqSide" class="ind-set-input">
            <option value="Both" ${cfg.sideMode === 'Both' ? 'selected' : ''}>Both (الطلب والعرض)</option>
            <option value="Bull" ${cfg.sideMode === 'Bull' ? 'selected' : ''}>Bull (الطلب الشرائي)</option>
            <option value="Bear" ${cfg.sideMode === 'Bear' ? 'selected' : ''}>Bear (العرض البيعي)</option>
          </select>
        </div>
        <div class="ind-set-row">
          <label for="indSetLiqHighlightMode">نمط إبراز المناطق:</label>
          <select id="indSetLiqHighlightMode" class="ind-set-input">
            <option value="Nearest" ${(cfg.highlightMode || 'Nearest') === 'Nearest' ? 'selected' : ''}>أقرب أعلى وأسفل الشمعة الحالية (افتراضي)</option>
            <option value="All" ${cfg.highlightMode === 'All' ? 'selected' : ''}>إظهار جميع المناطق بنفس الوضوح</option>
          </select>
        </div>
        <div class="ind-set-row">
          <label>لون السيولة الشرائية (Bull %):</label>
          <input type="color" id="indSetLiqBullColor" class="ind-set-color" value="${cfg.bullColor || '#10b981'}">
        </div>
        <div class="ind-set-row">
          <label>لون السيولة البيعية (Bear %):</label>
          <input type="color" id="indSetLiqBearColor" class="ind-set-color" value="${cfg.bearColor || '#ef4444'}">
        </div>
        <div class="ind-set-row">
          <label for="indSetOpacity">الشفافية (Opacity):</label>
          <div class="ind-set-range-wrap">
            <input type="range" id="indSetOpacity" class="ind-set-range" min="10" max="90" step="5" value="${cfg.opacity ?? 35}" oninput="const v=document.getElementById('indSetOpacityVal');if(v)v.innerText=this.value+'%';">
            <span id="indSetOpacityVal" class="ind-set-range-val">${cfg.opacity ?? 35}%</span>
          </div>
        </div>
        <div class="ind-set-row" style="justify-content:space-between;">
          <label for="indSetLiqShowMidline">إظهار خط المنتصف المتقطع:</label>
          <input type="checkbox" id="indSetLiqShowMidline" ${cfg.showMidline !== false ? 'checked' : ''} style="width:18px;height:18px;accent-color:#10b981;">
        </div>
        <div class="ind-set-row" style="justify-content:space-between;">
          <label for="indSetLiqShowDelta">إظهار صندوق الدلتا (Delta Box):</label>
          <input type="checkbox" id="indSetLiqShowDelta" ${cfg.showDeltaBox !== false ? 'checked' : ''} style="width:18px;height:18px;accent-color:#38bdf8;">
        </div>
      `;
    } else if (key === 'vip_footprint') {
      html = `
        <div class="ind-set-row">
          <label>لون شارة الامتصاص الشرائي:</label>
          <input type="color" id="indSetColor" class="ind-set-color" value="${cfg.color || '#10b981'}">
        </div>
        <div class="ind-set-row">
          <label>حجم الخط على الشارت:</label>
          <input type="number" id="indSetFontSize" class="ind-set-input" value="${cfg.fontSize || 12}" min="10" max="20">
        </div>
      `;
    } else if (key === 'vip_price_action') {
      html = `
        <div class="ind-set-row">
          <label>حساسية الكشف (Sensitivity):</label>
          <select id="indSetPaSensitivity" class="ind-set-input">
            <option value="strict" ${cfg.sensitivity === 'strict' ? 'selected' : ''}>صارم (أقوى الأنماط فقط)</option>
            <option value="balanced" ${(cfg.sensitivity || 'balanced') === 'balanced' ? 'selected' : ''}>متوازن (موصى به)</option>
            <option value="wide" ${cfg.sensitivity === 'wide' ? 'selected' : ''}>واسع (كل الأنماط)</option>
          </select>
        </div>
        <div class="ind-set-row">
          <label>أقصى عدد أنماط معروضة:</label>
          <input type="number" id="indSetPaMax" class="ind-set-input" value="${cfg.maxPatterns || 12}" min="3" max="30">
        </div>
        <div class="ind-set-row">
          <label>تصفية الاتجاه (Side):</label>
          <select id="indSetPaSide" class="ind-set-input">
            <option value="Both" ${(cfg.sideMode || 'Both') === 'Both' ? 'selected' : ''}>الكل (صاعد وهابط)</option>
            <option value="Bull" ${cfg.sideMode === 'Bull' ? 'selected' : ''}>الصاعدة فقط (Bullish)</option>
            <option value="Bear" ${cfg.sideMode === 'Bear' ? 'selected' : ''}>الهابطة فقط (Bearish)</option>
          </select>
        </div>
        <div class="ind-set-row">
          <label>لون الإشارات الصاعدة:</label>
          <input type="color" id="indSetPaBullColor" class="ind-set-color" value="${cfg.bullColor || '#10b981'}">
        </div>
        <div class="ind-set-row">
          <label>لون الإشارات الهابطة:</label>
          <input type="color" id="indSetPaBearColor" class="ind-set-color" value="${cfg.bearColor || '#f43f5e'}">
        </div>
        <div class="ind-set-row" style="justify-content:space-between;">
          <label for="indSetPaContext">اشتراط السياق الاتجاهي للانعكاس:</label>
          <input type="checkbox" id="indSetPaContext" ${cfg.requireContext !== false ? 'checked' : ''} style="width:18px;height:18px;accent-color:#38bdf8;">
        </div>
        <div class="ind-set-row" style="justify-content:space-between;">
          <label for="indSetPaLabels">إظهار التسميات بجانب السهم:</label>
          <input type="checkbox" id="indSetPaLabels" ${cfg.showLabels !== false ? 'checked' : ''} style="width:18px;height:18px;accent-color:#10b981;">
        </div>
      `;
    } else if (key === 'vip_chart_patterns') {
      html = `
        <div class="ind-set-row">
          <label>حساسية اكتشاف النماذج:</label>
          <select id="indSetCpSensitivity" class="ind-set-input">
            <option value="strict" ${cfg.sensitivity === 'strict' ? 'selected' : ''}>صارم (نماذج عالية الدقة)</option>
            <option value="balanced" ${(cfg.sensitivity || 'balanced') === 'balanced' ? 'selected' : ''}>متوازن (موصى به)</option>
            <option value="wide" ${cfg.sensitivity === 'wide' ? 'selected' : ''}>واسع (كل التكوينات)</option>
          </select>
        </div>
        <div class="ind-set-row">
          <label>أقصى عدد نماذج متزامنة:</label>
          <input type="number" id="indSetCpMax" class="ind-set-input" value="${cfg.maxPatterns || 2}" min="1" max="5">
        </div>
        <div class="ind-set-row">
          <label>لون النموذج الصاعد والهدف:</label>
          <input type="color" id="indSetCpBullColor" class="ind-set-color" value="${cfg.bullColor || '#10b981'}">
        </div>
        <div class="ind-set-row">
          <label>لون النموذج الهابط والهدف:</label>
          <input type="color" id="indSetCpBearColor" class="ind-set-color" value="${cfg.bearColor || '#f43f5e'}">
        </div>
        <div class="ind-set-row">
          <label>لون خط العنق والهيكل:</label>
          <input type="color" id="indSetCpAccentColor" class="ind-set-color" value="${cfg.accentColor || '#38bdf8'}">
        </div>
        <div class="ind-set-row">
          <label for="indSetOpacity">شفافية تظليل النموذج:</label>
          <div class="ind-set-range-wrap">
            <input type="range" id="indSetOpacity" class="ind-set-range" min="8" max="45" step="2" value="${cfg.opacity ?? 14}" oninput="const v=document.getElementById('indSetOpacityVal');if(v)v.innerText=this.value+'%';">
            <span id="indSetOpacityVal" class="ind-set-range-val">${cfg.opacity ?? 14}%</span>
          </div>
        </div>
        <div class="ind-set-row" style="justify-content:space-between;">
          <label for="indSetCpForming">عرض النماذج قيد التكوّن قبل الاختراق:</label>
          <input type="checkbox" id="indSetCpForming" ${cfg.showForming !== false ? 'checked' : ''} style="width:18px;height:18px;accent-color:#38bdf8;">
        </div>
        <div class="ind-set-row" style="justify-content:space-between;">
          <label for="indSetCpTargets">رسم المستهدف المتوقع وإسقاط القياس:</label>
          <input type="checkbox" id="indSetCpTargets" ${cfg.showTargets !== false ? 'checked' : ''} style="width:18px;height:18px;accent-color:#10b981;">
        </div>
        <div class="ind-set-row" style="justify-content:space-between;">
          <label for="indSetCpInv">رسم خط إلغاء النموذج:</label>
          <input type="checkbox" id="indSetCpInv" ${cfg.showInvalidation !== false ? 'checked' : ''} style="width:18px;height:18px;accent-color:#f43f5e;">
        </div>
      `;
    }

    bodyEl.innerHTML = html;
    this._indSettingsInitialSnap = this._readIndSettingsFormSnapshot();
    this._setIndSettingsDirtyUI(false, false);

    if (!bodyEl._hasDirtyWatch) {
      bodyEl._hasDirtyWatch = true;
      const onFieldChange = () => this.updateIndSettingsDirtyState();
      bodyEl.addEventListener('input', onFieldChange);
      bodyEl.addEventListener('change', onFieldChange);
    }
    if (!modal._hasBackdropGuard) {
      modal._hasBackdropGuard = true;
      modal.addEventListener('click', (e) => {
        if (e.target === modal) this.requestCloseIndicatorSettings();
      });
    }
    if (typeof document !== 'undefined' && !document._hasIndSetEscGuard) {
      document._hasIndSetEscGuard = true;
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        const m = document.getElementById('indicatorSettingsModal');
        if (m && !m.classList.contains('hidden')) {
          this.requestCloseIndicatorSettings();
        }
      });
    }

    modal.classList.remove('hidden');
  },

  closeIndicatorSettings() {
    const modal = document.getElementById('indicatorSettingsModal');
    if (modal) modal.classList.add('hidden');
    this._setIndSettingsDirtyUI(false, false);
    this.activeIndSettingKey = null;
  },

  onSaveIndicatorSettings() {
    const key = this.activeIndSettingKey;
    if (!key) return;
    const newSettings = {};

    const pEl = document.getElementById('indSetPeriod');
    if (pEl) newSettings.period = Math.max(1, parseInt(pEl.value) || 20);

    const multEl = document.getElementById('indSetMultiplier');
    if (multEl) newSettings.multiplier = Math.max(1, parseFloat(multEl.value) || 3);

    const cEl = document.getElementById('indSetColor');
    if (cEl) newSettings.color = cEl.value;

    const wEl = document.getElementById('indSetWidth');
    if (wEl) newSettings.lineWidth = parseInt(wEl.value) || 2;

    const obEl = document.getElementById('indSetOverbought');
    if (obEl) newSettings.overbought = parseInt(obEl.value) || 70;

    const osEl = document.getElementById('indSetOversold');
    if (osEl) newSettings.oversold = parseInt(osEl.value) || 30;

    const stdEl = document.getElementById('indSetStdDev');
    if (stdEl) newSettings.stdDev = parseFloat(stdEl.value) || 2;

    const std1El = document.getElementById('indSetStdDev1');
    if (std1El) newSettings.stdDev1 = parseFloat(std1El.value) || 1.0;

    const std2El = document.getElementById('indSetStdDev2');
    if (std2El) newSettings.stdDev2 = parseFloat(std2El.value) || 2.0;

    const fEl = document.getElementById('indSetFast');
    if (fEl) newSettings.fast = parseInt(fEl.value) || 12;

    const slEl = document.getElementById('indSetSlow');
    if (slEl) newSettings.slow = parseInt(slEl.value) || 26;

    const sigEl = document.getElementById('indSetSignal');
    if (sigEl) newSettings.signal = parseInt(sigEl.value) || 9;

    const mcEl = document.getElementById('indSetMacdColor');
    if (mcEl) newSettings.macdColor = mcEl.value;

    const scEl = document.getElementById('indSetSignalColor');
    if (scEl) newSettings.signalColor = scEl.value;

    const tkEl = document.getElementById('indSetTenkan');
    if (tkEl) newSettings.tenkanPeriod = parseInt(tkEl.value) || 9;

    const kjEl = document.getElementById('indSetKijun');
    if (kjEl) newSettings.kijunPeriod = parseInt(kjEl.value) || 26;

    const upColEl = document.getElementById('indSetUpColor');
    if (upColEl) { newSettings.upColor = upColEl.value; newSettings.color = upColEl.value; }

    const dnColEl = document.getElementById('indSetDownColor');
    if (dnColEl) newSettings.downColor = dnColEl.value;

    const spkEl = document.getElementById('indSetSpikeThreshold');
    if (spkEl) newSettings.spikeThreshold = parseFloat(spkEl.value) || 2.0;

    const mzEl = document.getElementById('indSetMaxZones');
    if (mzEl) newSettings.maxZones = Math.max(1, parseInt(mzEl.value) || 6);

    const bidColEl = document.getElementById('indSetBidColor');
    if (bidColEl) newSettings.bidColor = bidColEl.value;

    const askColEl = document.getElementById('indSetAskColor');
    if (askColEl) newSettings.askColor = askColEl.value;

    const obColEl = document.getElementById('indSetObColor');
    if (obColEl) newSettings.obColor = obColEl.value;

    const fsEl = document.getElementById('indSetFontSize');
    if (fsEl) newSettings.fontSize = Math.max(10, parseInt(fsEl.value) || 12);

    const liqSwingEl = document.getElementById('indSetLiqSwingLen');
    if (liqSwingEl) newSettings.swingLen = Math.max(3, Math.min(30, parseInt(liqSwingEl.value) || 10));

    const liqMaxEl = document.getElementById('indSetLiqMaxZones');
    if (liqMaxEl) newSettings.maxZones = Math.max(1, Math.min(12, parseInt(liqMaxEl.value) || 5));

    const liqMultEl = document.getElementById('indSetLiqZoneMult');
    if (liqMultEl) newSettings.zoneMult = Math.max(0.3, Math.min(3.0, parseFloat(liqMultEl.value) || 1.0));

    const liqMitEl = document.getElementById('indSetLiqMitigation');
    if (liqMitEl) {
      newSettings.mitigationMode = liqMitEl.value || 'Wick';
      newSettings.mitigationUserSet = true;
    }

    const liqSideEl = document.getElementById('indSetLiqSide');
    if (liqSideEl) newSettings.sideMode = liqSideEl.value || 'Both';

    const liqHlModeEl = document.getElementById('indSetLiqHighlightMode');
    if (liqHlModeEl) newSettings.highlightMode = liqHlModeEl.value === 'All' ? 'All' : 'Nearest';

    const liqBullEl = document.getElementById('indSetLiqBullColor');
    if (liqBullEl) {
      newSettings.bullColor = liqBullEl.value;
      newSettings.color = liqBullEl.value;
    }

    const liqBearEl = document.getElementById('indSetLiqBearColor');
    if (liqBearEl) newSettings.bearColor = liqBearEl.value;

    const opEl = document.getElementById('indSetOpacity');
    if (opEl) newSettings.opacity = Math.max(10, Math.min(90, parseInt(opEl.value) || 35));

    const liqMidEl = document.getElementById('indSetLiqShowMidline');
    if (liqMidEl) newSettings.showMidline = Boolean(liqMidEl.checked);

    const liqDeltaEl = document.getElementById('indSetLiqShowDelta');
    if (liqDeltaEl) newSettings.showDeltaBox = Boolean(liqDeltaEl.checked);

    const paSensEl = document.getElementById('indSetPaSensitivity');
    if (paSensEl) newSettings.sensitivity = paSensEl.value || 'balanced';
    const paMaxEl = document.getElementById('indSetPaMax');
    if (paMaxEl) newSettings.maxPatterns = Math.max(3, Math.min(30, parseInt(paMaxEl.value, 10) || 12));
    const paSideEl = document.getElementById('indSetPaSide');
    if (paSideEl) newSettings.sideMode = paSideEl.value || 'Both';
    const paBullEl = document.getElementById('indSetPaBullColor');
    if (paBullEl) newSettings.bullColor = paBullEl.value;
    const paBearEl = document.getElementById('indSetPaBearColor');
    if (paBearEl) newSettings.bearColor = paBearEl.value;
    const paCtxEl = document.getElementById('indSetPaContext');
    if (paCtxEl) newSettings.requireContext = Boolean(paCtxEl.checked);
    const paLblEl = document.getElementById('indSetPaLabels');
    if (paLblEl) newSettings.showLabels = Boolean(paLblEl.checked);

    const cpSensEl = document.getElementById('indSetCpSensitivity');
    if (cpSensEl) newSettings.sensitivity = cpSensEl.value || 'balanced';
    const cpMaxEl = document.getElementById('indSetCpMax');
    if (cpMaxEl) newSettings.maxPatterns = Math.max(1, Math.min(5, parseInt(cpMaxEl.value, 10) || 2));
    const cpBullEl = document.getElementById('indSetCpBullColor');
    if (cpBullEl) newSettings.bullColor = cpBullEl.value;
    const cpBearEl = document.getElementById('indSetCpBearColor');
    if (cpBearEl) newSettings.bearColor = cpBearEl.value;
    const cpAccEl = document.getElementById('indSetCpAccentColor');
    if (cpAccEl) {
      newSettings.accentColor = cpAccEl.value;
      newSettings.color = cpAccEl.value;
    }
    const cpFormEl = document.getElementById('indSetCpForming');
    if (cpFormEl) newSettings.showForming = Boolean(cpFormEl.checked);
    const cpTargEl = document.getElementById('indSetCpTargets');
    if (cpTargEl) newSettings.showTargets = Boolean(cpTargEl.checked);
    const cpInvEl = document.getElementById('indSetCpInv');
    if (cpInvEl) newSettings.showInvalidation = Boolean(cpInvEl.checked);

    this._liquidityZonesCache = null;
    this._priceActionCache = null;
    this._classicalPatternsCache = null;
    this._setIndSettingsDirtyUI(false, false);
    this.saveIndicatorSettings(key, newSettings);
    this.redrawCanvas();
    this.closeIndicatorSettings();
    if (typeof showToast === 'function') {
      showToast('تم تأكيد وحفظ إعدادات المؤشر وتطبيقها على الشارت ✓', 'success');
    }
  },

  onResetIndicatorSettings() {
    const key = this.activeIndSettingKey;
    if (!key) return;
    this._liquidityZonesCache = null;
    this._priceActionCache = null;
    this._classicalPatternsCache = null;
    this.resetIndicatorSettings(key);
    this.redrawCanvas();
    this.closeIndicatorSettings();
  },

  getAllIndicatorsCatalog() {
    return [
      { key: 'volume', label: 'Vol', fullLabel: 'حجم التداول (Volume)', color: '#26a69a', isVip: false },
      { key: 'rsi', label: `RSI ${this.getIndicatorSettings('rsi').period || 14}`, fullLabel: `مؤشر القوة النسبية RSI (${this.getIndicatorSettings('rsi').period || 14})`, color: this.getIndicatorSettings('rsi').color || '#f43f5e', isVip: false },
      { key: 'ema20', label: `EMA ${this.getIndicatorSettings('ema20').period || 20}`, fullLabel: `متوسط أسي EMA (${this.getIndicatorSettings('ema20').period || 20})`, color: this.getIndicatorSettings('ema20').color || '#a855f7', isVip: false },
      { key: 'ema50', label: `EMA ${this.getIndicatorSettings('ema50').period || 50}`, fullLabel: `متوسط أسي EMA (${this.getIndicatorSettings('ema50').period || 50})`, color: this.getIndicatorSettings('ema50').color || '#0ea5e9', isVip: false },
      { key: 'ema200', label: `EMA ${this.getIndicatorSettings('ema200').period || 200}`, fullLabel: `متوسط أسي EMA (${this.getIndicatorSettings('ema200').period || 200})`, color: this.getIndicatorSettings('ema200').color || '#ec4899', isVip: false },
      { key: 'vwap', label: 'VWAP', fullLabel: 'متوسط السعر المرجح بالحجم (VWAP)', color: this.getIndicatorSettings('vwap').color || '#f59e0b', isVip: false },
      { key: 'supertrend', label: 'Supertrend', fullLabel: 'سوبر تريند (Supertrend)', color: this.getIndicatorSettings('supertrend').color || '#10b981', isVip: false },
      { key: 'ichimoku', label: 'Ichimoku', fullLabel: 'سحابة إيشيموكو (Ichimoku)', color: this.getIndicatorSettings('ichimoku').color || '#0284c7', isVip: false },
      { key: 'bb', label: `BB ${this.getIndicatorSettings('bb').period || 20}`, fullLabel: `بولينجر باندز Bollinger (${this.getIndicatorSettings('bb').period || 20})`, color: this.getIndicatorSettings('bb').color || '#06b6d4', isVip: false },
      { key: 'macd', label: 'MACD', fullLabel: 'مؤشر الماكد (MACD)', color: this.getIndicatorSettings('macd').macdColor || '#38bdf8', isVip: false },
      { key: 'vip_cvd', label: 'CVD', fullLabel: 'VIP CVD (الدلتا التراكمية)', color: this.getIndicatorSettings('vip_cvd').upColor || '#10b981', isVip: true },
      { key: 'vip_rvol', label: 'RVOL', fullLabel: 'VIP RVOL (الحجم النسبي)', color: this.getIndicatorSettings('vip_rvol').color || '#fbbf24', isVip: true },
      { key: 'vip_vwap_bands', label: 'VWAP ±σ', fullLabel: 'VIP VWAP ±1σ/±2σ', color: this.getIndicatorSettings('vip_vwap_bands').color || '#fbbf24', isVip: true },
      { key: 'vip_mvwap', label: 'MVWAP', fullLabel: 'VIP MVWAP Close', color: this.getIndicatorSettings('vip_mvwap').color || '#f59e0b', isVip: true },
      { key: 'vip_smc', label: 'SMC', fullLabel: 'VIP SMC (BOS / FVG / OB)', color: this.getIndicatorSettings('vip_smc').color || '#38bdf8', isVip: true },
      { key: 'vip_squeeze', label: 'Squeeze', fullLabel: 'VIP TTM Squeeze', color: this.getIndicatorSettings('vip_squeeze').color || '#10b981', isVip: true },
      { key: 'vip_heat_zones', label: 'Heat-Zones', fullLabel: 'VIP Heat-Zones (مناطق السيولة)', color: this.getIndicatorSettings('vip_heat_zones').bidColor || '#fbbf24', isVip: true },
      { key: 'vip_liquidity', label: `Liquidity ${this.getIndicatorSettings('vip_liquidity').swingLen || 10}`, fullLabel: 'VIP Liquidity Zones (تكدس السيولة المؤسسية)', color: this.getIndicatorSettings('vip_liquidity').bullColor || '#10b981', isVip: true },
      { key: 'vip_footprint', label: 'Footprint', fullLabel: 'VIP Footprint Delta', color: this.getIndicatorSettings('vip_footprint').color || '#10b981', isVip: true },
      { key: 'vip_rs', label: 'RS/EGX30', fullLabel: 'VIP RS vs EGX30', color: this.getIndicatorSettings('vip_rs').color || '#fbbf24', isVip: true },
      { key: 'vip_price_action', label: 'Price Action', fullLabel: 'VIP Price Action (أنماط الشموع)', color: this.getIndicatorSettings('vip_price_action').bullColor || '#10b981', isVip: true },
      { key: 'vip_chart_patterns', label: 'Patterns & Targets', fullLabel: 'VIP Chart Patterns (النماذج الكلاسيكية + الأهداف)', color: this.getIndicatorSettings('vip_chart_patterns').accentColor || '#38bdf8', isVip: true }
    ];
  },

  // أشرطة المؤشرات التفاعلية المدمجة أعلى الشارت (Legend شفاف ومختصر يشمل مؤشرات VIP)
  updateIndicatorsLegend() {
    const legendEl = document.getElementById('chartIndicatorsLegend');
    if (!legendEl) return;

    const list = this.getAllIndicatorsCatalog().filter(item => this.activeIndicators[item.key]);

    if (!list.length) {
      legendEl.innerHTML = '';
      return;
    }

    if (this.isLegendCollapsed) {
      legendEl.innerHTML = `
        <div class="legend-badge legend-collapsed-badge" onclick="CustomChartEngine.toggleLegendCollapse()" title="إظهار قائمة المؤشرات (${list.length})">
          <span class="leg-arrow">▼</span>
          <span class="leg-label">المؤشرات (${list.length})</span>
        </div>
      `;
      return;
    }

    const itemsHtml = list.map(item => {
      const val = this.escapeHtml(this.getIndicatorValue(item.key));
      const safeLabel = this.escapeHtml(item.label);
      const isConfigurable = item.key !== 'volume';
      const vipBadge = item.isVip ? `<span class="vip-mini-tag" style="margin-left:3px;">VIP</span>` : '';
      return `
        <div class="legend-badge ${item.isVip ? 'legend-badge-vip' : ''}" data-key="${item.key}">
          <span class="leg-dot" style="background:${item.color};"></span>
          ${vipBadge}<span class="leg-label">${safeLabel}</span>
          ${val ? `<strong class="leg-val" style="color:${item.color};">${val}</strong>` : ''}
          ${isConfigurable ? `<button class="btn-leg-ctrl" onclick="event.stopPropagation(); CustomChartEngine.openIndicatorSettings('${item.key}')" title="تعديل الإعدادات">⚙️</button>` : ''}
          <button class="btn-leg-ctrl" onclick="event.stopPropagation(); CustomChartEngine.toggleIndicator('${item.key}')" title="إخفاء/إظهار">👁️</button>
          <button class="btn-leg-ctrl btn-leg-del" onclick="event.stopPropagation(); CustomChartEngine.setIndicatorState('${item.key}', false)" title="حذف">✕</button>
        </div>
      `;
    }).join('');

    legendEl.innerHTML = `
      <div class="legend-header-row">
        <button class="btn-leg-collapse" onclick="CustomChartEngine.toggleLegendCollapse()" title="طي وإخفاء قائمة المؤشرات">▲</button>
      </div>
      ${itemsHtml}
    `;
  },

  // ========================================================
  // لوحة أدوات الرسم التفاعلية اليسارية والكانفاس المدمج
  // ========================================================
  toggleLeftToolbar() {
    this.isLeftToolbarCollapsed = !this.isLeftToolbarCollapsed;
    localStorage.setItem('egx_left_tb_collapsed', this.isLeftToolbarCollapsed ? '1' : '0');
    const tb = document.getElementById('chartLeftToolbar');
    const btn = document.getElementById('cltToggleBtn');
    const sideTab = document.getElementById('cltSideTab');
    if (tb) tb.classList.toggle('collapsed', this.isLeftToolbarCollapsed);
    if (btn) btn.innerText = this.isLeftToolbarCollapsed ? '▶' : '◀';
    if (sideTab) sideTab.style.display = this.isLeftToolbarCollapsed ? 'flex' : 'none';
  },

  toggleMagnet() {
    this.isMagnetActive = !this.isMagnetActive;
    localStorage.setItem('egx_magnet_active', this.isMagnetActive ? '1' : '0');
    const magnetBtn = document.querySelector('[data-tool="magnet"]');
    if (magnetBtn) magnetBtn.classList.toggle('active', this.isMagnetActive);
    this.lastSnapPoint = null;
    this.redrawCanvas();
  },

  toggleVolumeProfile() {
    this.isVolumeProfileActive = !this.isVolumeProfileActive;
    localStorage.setItem('egx_vol_profile', this.isVolumeProfileActive ? '1' : '0');
    if (!this.isVolumeProfileActive) {
      this._lastVpLevels = null;
      this._vpDrawLabels = null;
    }
    const btn = document.getElementById('btnToggleVolProfile');
    if (btn) btn.classList.toggle('active', this.isVolumeProfileActive);
    this.redrawCanvas();
  },

  toggleOverlaysHudCollapse() {
    this.isOverlaysHudCollapsed = !this.isOverlaysHudCollapsed;
    try { localStorage.setItem('egx_overlays_hud_collapsed', this.isOverlaysHudCollapsed ? '1' : '0'); } catch (e) {}
    this._lastOverlaysHudSig = '';
    this.redrawCanvas();
  },

  setHighlightedOverlay(type = null, index = -1) {
    const next = (type && index >= 0) ? { type, index } : null;
    const prev = this._highlightedOverlay;
    if ((prev === null && next === null) || (prev && next && prev.type === next.type && prev.index === next.index)) return;
    this._highlightedOverlay = next;
    try {
      const hudEl = typeof document !== 'undefined' ? document.getElementById('chartOverlaysHud') : null;
      if (hudEl && typeof hudEl.querySelectorAll === 'function') {
        hudEl.querySelectorAll('.coh-chip').forEach(ch => {
          const ct = ch.getAttribute('data-ov-type');
          const ci = Number(ch.getAttribute('data-ov-idx'));
          ch.classList.toggle('is-active', Boolean(next && ct === next.type && ci === next.index));
        });
      }
    } catch (e) {}
    this.redrawCanvas();
  },

  updateScrollRealTimeBtn(range) {
    const btn = document.getElementById('btnScrollRealTime');
    if (!btn || !this.candlesData || !this.candlesData.length) return;
    const r = range || (this.mainChart ? this.mainChart.timeScale().getVisibleLogicalRange() : null);
    if (r && r.to < this.candlesData.length - 3) {
      btn.classList.remove('hidden');
    } else {
      btn.classList.add('hidden');
    }
  },

  scrollToRealTimeNow() {
    if (!this.mainChart) return;
    try {
      if (this.activeIndicators.ichimoku && this.candlesData && this.candlesData.length > 0 && typeof this.mainChart.timeScale().setVisibleLogicalRange === 'function') {
        const lastIdx = this.candlesData.length - 1;
        const opts = this.mainChart.timeScale().options ? this.mainChart.timeScale().options() : {};
        const bs = Math.max(4, Number(opts.barSpacing || this.savedBarSpacing || 10));
        const ro = Math.max(1, Number(opts.rightOffset || this.savedRightOffset || 6));
        const cw = (document.getElementById('lwMainChart')?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 800) || 400) - 70;
        const visBars = Math.max(18, Math.floor(Math.max(200, cw) / bs));
        this.mainChart.timeScale().setVisibleLogicalRange({
          from: Math.max(0, lastIdx - visBars + ro),
          to: lastIdx + ro
        });
      } else {
        this.mainChart.timeScale().scrollToRealTime();
      }
      const mobTopMargin = (typeof window !== 'undefined' && window.innerWidth <= 768) ? 0.16 : 0.08;
      this.mainChart.priceScale('right').applyOptions({
        autoScale: true,
        scaleMargins: { top: mobTopMargin, bottom: 0.22 }
      });
      this.saveChartViewPrefs({ autoScale: true, scrollPos: 0 });
      const btn = document.getElementById('btnScrollRealTime');
      if (btn) btn.classList.add('hidden');
      this.redrawCanvas();
    } catch (e) {}
  },

  SUBTOOL_SVGS: {
    trendline: '<svg width="18" height="18" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="6.5" cy="21.5" r="2.5" fill="currentColor"/><circle cx="21.5" cy="6.5" r="2.5" fill="currentColor"/><path d="M8.5 19.5l11-11" stroke-linecap="round"/></svg>',
    ray: '<svg width="18" height="18" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="6.5" cy="21.5" r="2.5" fill="currentColor"/><path d="M8.5 19.5l14-14" stroke-linecap="round"/><path d="M17 5.5h5.5V11" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    hline: '<svg width="18" height="18" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="14" cy="14" r="2.5" fill="currentColor"/><path d="M3 14h22" stroke-linecap="round"/></svg>',
    vline: '<svg width="18" height="18" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="14" cy="14" r="2.5" fill="currentColor"/><path d="M14 3v22" stroke-linecap="round"/></svg>',
    channel: '<svg width="18" height="18" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 19l14-14M10 23l14-14" stroke-linecap="round"/><path d="M7 21l14-14" stroke-width="1.2" stroke-dasharray="2 2"/></svg>',
    fibonacci: '<svg width="18" height="18" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 6h20M4 11h20M4 17h20M4 22h20"/><circle cx="6" cy="22" r="2" fill="currentColor"/><circle cx="22" cy="6" r="2" fill="currentColor"/><path d="M6 22L22 6" stroke-width="1.2" stroke-dasharray="2 2"/></svg>',
    fib_ext: '<svg width="18" height="18" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 5h20M4 10h20M4 15h20M4 20h20M4 25h20"/><path d="M5 23l6-10 6 5 6-12" stroke-width="1.4"/></svg>',
    box: '<svg width="18" height="18" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="5" y="7" width="18" height="14" rx="1.5"/></svg>',
    circle: '<svg width="18" height="18" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8"><ellipse cx="14" cy="14" rx="10" ry="8"/></svg>',
    measure: '<svg width="18" height="18" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="6" width="20" height="16" rx="2" stroke-dasharray="2 2"/><path d="M4 14h20M14 6v16" stroke-width="1.2"/><path d="M8 11v3M20 11v3M11 9h3M11 19h3" stroke-width="1.2"/></svg>'
  },

  setTool(tool) {
    if (tool === 'cursor') tool = null;
    this.activeTool = this.activeTool === tool ? null : tool;
    this.tempDrawing = null;
    this.isDrawingAiming = false;
    this.isDrawingMouseDown = false;
    this.lastSnapPoint = null;
    document.querySelectorAll('.clt-group-wrap.hover-active').forEach(w => w.classList.remove('hover-active'));

    const toolGroups = {
      trendline: ['trendline', 'ray', 'hline', 'vline', 'channel'],
      fibonacci: ['fibonacci', 'fib_ext'],
      box: ['box', 'circle'],
      measure: ['measure']
    };
    document.querySelectorAll('.clt-tool-btn').forEach(b => {
      const dt = b.getAttribute('data-tool');
      if (dt === 'cursor') {
        b.classList.toggle('active', this.activeTool == null);
      } else {
        const isMatch = dt === this.activeTool || (toolGroups[dt] && toolGroups[dt].includes(this.activeTool));
        b.classList.toggle('active', Boolean(isMatch));
      }
    });

    if (!this._cachedCanvasSize || !this._cachedCanvasSize.w) {
      this.resizeDrawingCanvas();
    }
    const canvas = document.getElementById('chartDrawingCanvas');
    if (canvas) {
      canvas.style.pointerEvents = (this.activeTool || this.selectedDrawing) ? 'auto' : 'none';
      canvas.style.cursor = this.activeTool ? 'crosshair' : 'default';
    }
    this.redrawCanvas();
  },

  initDrawingCanvas() {
    let canvas = document.getElementById('chartDrawingCanvas');
    const wrapper = document.getElementById('customChartWrapper');
    const mainEl = document.getElementById('lwMainChart');
    if (!wrapper) return;

    if (mainEl && !document.getElementById('chartBgOverlayCanvas')) {
      const bgCanvas = document.createElement('canvas');
      bgCanvas.id = 'chartBgOverlayCanvas';
      bgCanvas.className = 'chart-bg-overlay-canvas';
      if (typeof bgCanvas.setAttribute === 'function') bgCanvas.setAttribute('aria-hidden', 'true');
      if (typeof mainEl.insertBefore === 'function') mainEl.insertBefore(bgCanvas, mainEl.firstChild);
      else if (typeof mainEl.appendChild === 'function') mainEl.appendChild(bgCanvas);
    }

    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.id = 'chartDrawingCanvas';
      canvas.className = 'chart-drawing-canvas';
      wrapper.appendChild(canvas);
    }

    this.resizeDrawingCanvas();
    this.setupDrawingEvents(canvas);

    // تفعيل فتح القوائم الفرعية للأدوات بالـ Hover السلس والمباشر مطابقاً لقائمة الفريم + دعم النقر للموبايل
    document.querySelectorAll('.clt-group-wrap').forEach(wrap => {
      if (wrap._hasFlyoutHover) return;
      wrap._hasFlyoutHover = true;
      let hideTimer = null;
      wrap.addEventListener('mouseenter', () => {
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
        wrap.classList.add('hover-active');
      });
      wrap.addEventListener('mouseleave', () => {
        hideTimer = setTimeout(() => {
          wrap.classList.remove('hover-active');
        }, 140);
      });

      // دعم النقر المباشر على سهم الزاوية للموبايل وشاشات اللمس
      const arrow = wrap.querySelector('.clt-arrow');
      if (arrow) {
        arrow.addEventListener('click', (e) => {
          e.stopPropagation();
          e.preventDefault();
          const isOpened = wrap.classList.contains('hover-active');
          document.querySelectorAll('.clt-group-wrap').forEach(w => w.classList.remove('hover-active'));
          if (!isOpened) wrap.classList.add('hover-active');
        });
      }
    });

    // إغلاق القوائم الفرعية عند النقر في أي مكان خارجها
    if (!document._hasCltOutsideDismiss) {
      document._hasCltOutsideDismiss = true;
      document.addEventListener('click', (e) => {
        if (!e.target.closest('.clt-group-wrap')) {
          document.querySelectorAll('.clt-group-wrap').forEach(w => w.classList.remove('hover-active'));
        }
      });
    }

    // تطبيق حالة الشريط الأولي المخزن
    const tb = document.getElementById('chartLeftToolbar');
    const btn = document.getElementById('cltToggleBtn');
    const sideTab = document.getElementById('cltSideTab');
    if (tb) tb.classList.toggle('collapsed', this.isLeftToolbarCollapsed);
    if (btn) btn.innerText = this.isLeftToolbarCollapsed ? '▶' : '◀';
    if (sideTab) sideTab.style.display = this.isLeftToolbarCollapsed ? 'flex' : 'none';

    const magnetBtn = document.querySelector('[data-tool="magnet"]');
    if (magnetBtn) magnetBtn.classList.toggle('active', this.isMagnetActive);

    const vpBtn = document.getElementById('btnToggleVolProfile');
    if (vpBtn) vpBtn.classList.toggle('active', this.isVolumeProfileActive);
  },

  resizeDrawingCanvas() {
    const canvas = document.getElementById('chartDrawingCanvas');
    const mainEl = document.getElementById('lwMainChart');
    if (!canvas || !mainEl) return;

    const w = mainEl.clientWidth || 800;
    const h = mainEl.clientHeight || 380;
    this._cachedCanvasSize = { w, h };
    const dpr = window.devicePixelRatio || 1;

    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';

    const ctx = canvas.getContext('2d');
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const bgCanvas = document.getElementById('chartBgOverlayCanvas');
    if (bgCanvas) {
      bgCanvas.width = w * dpr;
      bgCanvas.height = h * dpr;
      bgCanvas.style.width = w + 'px';
      bgCanvas.style.height = h + 'px';
      const bgCtx = bgCanvas.getContext('2d');
      if (bgCtx) bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  },

  // البحث السريع عن أقرب شمعة بالبحث الثنائي O(log N) لضمان سلاسة حركة الماوس 60fps
  findNearestCandle(targetTime, x) {
    const data = this.candlesData;
    if (!data || !data.length) return null;
    if (targetTime == null) {
      return data[data.length - 1];
    }
    const tVal = typeof targetTime === 'object' && targetTime !== null
      ? Math.floor(new Date(targetTime.year, targetTime.month - 1, targetTime.day).getTime() / 1000)
      : Number(targetTime);

    let low = 0, high = data.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const c = data[mid];
      const cTime = typeof c.time === 'object' && c.time !== null
        ? Math.floor(new Date(c.time.year, c.time.month - 1, c.time.day).getTime() / 1000)
        : Number(c.time);
      if (cTime === tVal) return c;
      if (cTime < tVal) low = mid + 1;
      else high = mid - 1;
    }
    let best = data[Math.min(Math.max(0, low), data.length - 1)];
    let minDiff = Infinity;
    for (let i = Math.max(0, low - 2); i <= Math.min(data.length - 1, low + 2); i++) {
      const c = data[i];
      const cTime = typeof c.time === 'object' && c.time !== null
        ? Math.floor(new Date(c.time.year, c.time.month - 1, c.time.day).getTime() / 1000)
        : Number(c.time);
      const diff = Math.abs(cTime - tVal);
      if (diff < minDiff) {
        minDiff = diff;
        best = c;
      }
    }
    return best;
  },

  // البحث عن أقرب نقطة شمعة مع المغناطيس Snap to OHLC
  getSnappedPoint(x, y) {
    const activeSeries = this.getActiveMainSeries();
    if (!activeSeries || !this.mainChart || !this.candlesData || !this.candlesData.length) {
      return { x, y, price: 0, time: null, logical: 0 };
    }

    const timeScale = this.mainChart.timeScale();
    const candlePrice = activeSeries.coordinateToPrice(y) || 0;
    const candleTime = timeScale.coordinateToTime(x);
    const logical = timeScale.coordinateToLogical(x);

    if (!this.isMagnetActive) {
      return { x, y, price: candlePrice, time: candleTime, logical: logical != null ? logical : 0 };
    }

    // المغناطيس نشط: إيجاد أقرب شمعة ومحاذاة السعر لأقرب مستوى من (Open, High, Low, Close)
    let bestCandle = null;
    let candleLogical = (logical != null && Number.isFinite(Number(logical)))
      ? Math.max(0, Math.min(this.candlesData.length - 1, Math.round(Number(logical))))
      : null;
    if (candleLogical != null && this.candlesData[candleLogical]) {
      bestCandle = this.candlesData[candleLogical];
    } else {
      bestCandle = this.findNearestCandle(candleTime, x);
      if (bestCandle) {
        const idxFound = this.candlesData.indexOf(bestCandle);
        if (idxFound !== -1) candleLogical = idxFound;
      }
    }

    if (!bestCandle) {
      return { x, y, price: candlePrice, time: candleTime, logical: logical != null ? logical : 0 };
    }

    let snappedX = candleLogical != null ? timeScale.logicalToCoordinate(candleLogical) : null;
    if (snappedX == null && bestCandle.time != null) snappedX = timeScale.timeToCoordinate(bestCandle.time);
    if (snappedX == null) snappedX = x;

    const ohlc = [bestCandle.open, bestCandle.high, bestCandle.low, bestCandle.close];
    let bestPrice = candlePrice;
    let bestY = null;
    let minPriceDist = Infinity;

    ohlc.forEach(p => {
      const cy = activeSeries.priceToCoordinate(p);
      if (cy != null) {
        const dist = Math.abs(cy - y);
        if (dist < minPriceDist) {
          minPriceDist = dist;
          bestPrice = p;
          bestY = cy;
        }
      }
    });

    const snappedY = bestY != null ? bestY : y;
    return {
      x: snappedX,
      y: snappedY,
      price: bestPrice,
      time: bestCandle.time,
      logical: candleLogical != null ? candleLogical : logical
    };
  },

  // تحويل إحداثيات الرسم ديناميكياً من الوقت والسعر لضمان تحرك الرسم والتصاقه بالشارت عند التحريك والزووم
  getDrawingCoordinates(d) {
    if (!d || !d.p1 || !d.p2) return null;
    let x1 = null, y1 = null, x2 = null, y2 = null;
    const activeSeries = this.getActiveMainSeries();

    if (this.mainChart && activeSeries) {
      const timeScale = this.mainChart.timeScale();
      // محاولة التحويل من التوقيت أولاً ثم من المعرف المنطقي للشمعة logical
      if (d.p1.time != null) x1 = timeScale.timeToCoordinate(d.p1.time);
      if (x1 == null && d.p1.logical != null) x1 = timeScale.logicalToCoordinate(d.p1.logical);

      if (d.p1.price != null) y1 = activeSeries.priceToCoordinate(d.p1.price);

      if (d.p2.time != null) x2 = timeScale.timeToCoordinate(d.p2.time);
      if (x2 == null && d.p2.logical != null) x2 = timeScale.logicalToCoordinate(d.p2.logical);

      if (d.p2.price != null) y2 = activeSeries.priceToCoordinate(d.p2.price);
    }

    if (x1 == null) x1 = d.p1.x;
    if (y1 == null) y1 = d.p1.y;
    if (x2 == null) x2 = d.p2.x;
    if (y2 == null) y2 = d.p2.y;

    if (x1 == null || y1 == null || x2 == null || y2 == null) return null;
    return { x1, y1, x2, y2 };
  },

  _normVisKey(tf) {
    const k = String(tf || '').trim();
    const u = k.toUpperCase();
    if (k === '1' || u === '1M_INT' || u === 'SESSION') return '1m';
    if (k === '5') return '5m';
    if (k === '15') return '15m';
    if (k === '60' || u === '1H') return '1h';
    if (u === '1D') return 'D';
    if (u === '1W') return 'W';
    return k;
  },

  _isDrawingVisible(d) {
    if (!d || !d.visibility) return true;
    const rawTf = String(this.activeInterval || '');
    if (!rawTf) return true;
    if (d.visibility[rawTf] === false) return false;
    const normTf = this._normVisKey(rawTf);
    if (normTf && d.visibility[normTf] === false) return false;
    return true;
  },

  // فحص ما إذا كان المؤشر فوق أحد مقابض التوجيه (TradingView Grab Handles) أو جسم الرسم
  hitTestHandles(x, y, d) {
    if (!d || !d.p1 || !d.p2) return null;
    const coords = this.getDrawingCoordinates(d);
    if (!coords) return null;

    if (d.tool === 'circle') {
      const minX = Math.min(coords.x1, coords.x2), maxX = Math.max(coords.x1, coords.x2);
      const minY = Math.min(coords.y1, coords.y2), maxY = Math.max(coords.y1, coords.y2);
      const midX = (minX + maxX) / 2, midY = (minY + maxY) / 2;
      if (Math.hypot(x - midX, y - minY) <= 15) return 'ct';
      if (Math.hypot(x - midX, y - maxY) <= 15) return 'cb';
      if (Math.hypot(x - minX, y - midY) <= 15) return 'cl';
      if (Math.hypot(x - maxX, y - midY) <= 15) return 'cr';
    } else if (d.tool === 'channel') {
      const chOff = d.channelOffset || 35;
      const midX = (coords.x1 + coords.x2) / 2;
      const midY = (coords.y1 + coords.y2) / 2 + chOff;
      if (Math.hypot(x - midX, y - midY) <= 15) return 'ch_off';
      if (Math.hypot(x - coords.x1, y - coords.y1) <= 15) return 'p1';
      if (Math.hypot(x - coords.x2, y - coords.y2) <= 15) return 'p2';
    } else {
      // مقبض النقطة الأولى p1 والنقطة الثانية p2
      if (Math.hypot(x - coords.x1, y - coords.y1) <= 15) return 'p1';
      if (Math.hypot(x - coords.x2, y - coords.y2) <= 15) return 'p2';
    }

    // مقابض زوايا المستطيل وحوافه الوسطية (Box / Rectangle)
    if (d.tool === 'box') {
      if (Math.hypot(x - coords.x2, y - coords.y1) <= 15) return 'tr';
      if (Math.hypot(x - coords.x1, y - coords.y2) <= 15) return 'bl';
      const midX = (coords.x1 + coords.x2) / 2;
      const midY = (coords.y1 + coords.y2) / 2;
      if (Math.hypot(x - midX, y - coords.y1) <= 15) return 'tm';
      if (Math.hypot(x - midX, y - coords.y2) <= 15) return 'bm';
      if (Math.hypot(x - coords.x1, y - midY) <= 15) return 'ml';
      if (Math.hypot(x - coords.x2, y - midY) <= 15) return 'mr';
    }

    // فحص جسم الرسم
    if (d.tool === 'trendline' || d.tool === 'ray' || d.tool === 'channel') {
      let dist = this.distToSegment({ x, y }, { x: coords.x1, y: coords.y1 }, { x: coords.x2, y: coords.y2 });
      if (d.tool === 'channel') {
        const chOff = d.channelOffset || 35;
        const dist2 = this.distToSegment({ x, y }, { x: coords.x1, y: coords.y1 + chOff }, { x: coords.x2, y: coords.y2 + chOff });
        dist = Math.min(dist, dist2);
        const dx = coords.x2 - coords.x1;
        const dy = coords.y2 - coords.y1;
        const len2 = dx * dx + dy * dy;
        if (len2 > 0) {
          const t = ((x - coords.x1) * dx + (y - coords.y1) * dy) / len2;
          if (t >= -0.05 && t <= 1.05) {
            const lineY = coords.y1 + t * dy;
            const minChY = Math.min(lineY, lineY + chOff) - 8;
            const maxChY = Math.max(lineY, lineY + chOff) + 8;
            if (y >= minChY && y <= maxChY) return 'body';
          }
        }
      }
      if (d.tool === 'ray' || d.extendRight) {
        const dxLine = coords.x2 - coords.x1;
        const dyLine = coords.y2 - coords.y1;
        const dot = (x - coords.x1) * dxLine + (y - coords.y1) * dyLine;
        if (dot >= 0) {
          const lineLen = Math.hypot(dxLine, dyLine);
          const perpDist = Math.abs(dyLine * x - dxLine * y + coords.x2 * coords.y1 - coords.y2 * coords.x1) / (lineLen || 1);
          dist = Math.min(dist, perpDist);
        }
      }
      if (d.extendLeft) {
        const dxLine = coords.x2 - coords.x1;
        const dyLine = coords.y2 - coords.y1;
        const dot = (x - coords.x1) * dxLine + (y - coords.y1) * dyLine;
        if (dot <= 0) {
          const lineLen = Math.hypot(dxLine, dyLine);
          const perpDist = Math.abs(dyLine * x - dxLine * y + coords.x2 * coords.y1 - coords.y2 * coords.x1) / (lineLen || 1);
          dist = Math.min(dist, perpDist);
        }
      }
      if (dist <= 18) return 'body';
    } else if (d.tool === 'hline') {
      if (Math.abs(y - coords.y1) <= 15) return 'body';
    } else if (d.tool === 'vline') {
      if (Math.abs(x - coords.x1) <= 15) return 'body';
    } else {
      const minX = Math.min(coords.x1, coords.x2) - 12;
      const maxX = Math.max(coords.x1, coords.x2) + 12;
      const minY = Math.min(coords.y1, coords.y2) - 12;
      const maxY = Math.max(coords.y1, coords.y2) + 12;
      if (x >= minX && x <= maxX && y >= minY && y <= maxY) return 'body';
    }
    return null;
  },

  setupDrawingEvents(canvas) {
    if (!canvas || canvas._hasDrawingEvents) return;
    canvas._hasDrawingEvents = true;
    let clickCount = 0;
    let clickStartTime = 0;
    let lastTouchTs = 0;
    let touchDragStart = null;
    let touchDragDist = 0;

    const getCanvasPos = (e) => {
      const rect = canvas.getBoundingClientRect();
      const touch = (e.touches && e.touches.length > 0) ? e.touches[0] : (e.changedTouches && e.changedTouches.length > 0 ? e.changedTouches[0] : null);
      const clientX = touch ? touch.clientX : (e.clientX ?? 0);
      const clientY = touch ? touch.clientY : (e.clientY ?? 0);
      return {
        x: clientX - rect.left,
        y: clientY - rect.top
      };
    };

    const finalizeDrawing = (pos) => {
      if (!this.tempDrawing) return;
      const p1 = this.tempDrawing.p1;
      const p2 = this.getSnappedPoint(pos.x, pos.y);
      const dx = Math.abs(p2.x - p1.x);
      const dy = Math.abs(p2.y - p1.y);

      if (dx > 3 || dy > 3 || this.tempDrawing.tool === 'hline' || this.tempDrawing.tool === 'vline') {
        const tool = this.tempDrawing.tool;
        const isExt = tool === 'fib_ext';
        const isFib = tool === 'fibonacci' || isExt;
        const newDrawing = {
          id: Date.now(),
          tool: tool,
          p1: { time: p1.time, price: p1.price, logical: p1.logical, x: p1.x, y: p1.y },
          p2: { time: p2.time, price: p2.price, logical: p2.logical, x: p2.x, y: p2.y },
          color: this.tempDrawing.color || '#2962ff',
          opacity: 100,
          lineWidth: 2,
          lineStyle: 'solid',
          isLocked: false,
          fillColor: '#2962ff',
          fillOpacity: 18,
          fillBg: true,
          showPrice: true,
          visibility: { '1m': true, '5m': true, '15m': true, '1h': true, 'D': true, 'W': true }
        };
        if (isFib) {
          newDrawing.fibLevels = isExt ? [
            { lvl: 0.0, label: '0.0', color: '#787b86', enabled: true },
            { lvl: 0.236, label: '0.236', color: '#f23645', enabled: true },
            { lvl: 0.382, label: '0.382', color: '#ff9800', enabled: true },
            { lvl: 0.5, label: '0.5', color: '#4caf50', enabled: true },
            { lvl: 0.618, label: '0.618', color: '#089981', enabled: true },
            { lvl: 0.786, label: '0.786', color: '#00bcd4', enabled: true },
            { lvl: 1.0, label: '1.0', color: '#787b86', enabled: true },
            { lvl: 1.272, label: '1.272', color: '#a855f7', enabled: true },
            { lvl: 1.414, label: '1.414', color: '#06b6d4', enabled: true },
            { lvl: 1.618, label: '1.618', color: '#2962ff', enabled: true },
            { lvl: 2.0, label: '2.0', color: '#eab308', enabled: true },
            { lvl: 2.618, label: '2.618', color: '#9c27b0', enabled: true }
          ] : [
            { lvl: 0.0, label: '0.0', color: '#787b86', enabled: true },
            { lvl: 0.236, label: '0.236', color: '#f23645', enabled: true },
            { lvl: 0.382, label: '0.382', color: '#ff9800', enabled: true },
            { lvl: 0.5, label: '0.5', color: '#4caf50', enabled: true },
            { lvl: 0.618, label: '0.618', color: '#089981', enabled: true },
            { lvl: 0.786, label: '0.786', color: '#00bcd4', enabled: true },
            { lvl: 1.0, label: '1.0', color: '#787b86', enabled: true },
            { lvl: 1.618, label: '1.618', color: '#2962ff', enabled: true },
            { lvl: 2.618, label: '2.618', color: '#9c27b0', enabled: true }
          ];
        }
        this.saveStateForUndo();
        this.drawings.push(newDrawing);
        this.saveDrawings();
        this.selectedDrawing = newDrawing;
        canvas.style.pointerEvents = 'auto';
        if (newDrawing.tool !== 'measure') {
          this.showContextBar(p2.x || p1.x, (p2.y || p1.y) - 45);
        } else {
          this.hideContextBar();
        }
      }

      this.tempDrawing = null;
      this.isDrawingAiming = false;
      this.isDrawingMouseDown = false;
      this.drawingDragDistance = 0;
      clickCount = 0;
      this.setTool(null);
      this.redrawCanvas();
    };

    const startHandleDrag = (pos, handleHit) => {
      const liveCoords = this.getDrawingCoordinates(this.selectedDrawing);
      this.draggingHandle = handleHit;
      this.isDraggingHandle = true;
      this.dragMoved = false;
      this.dragStartPos = pos;
      this.dragStartChannelOffset = this.selectedDrawing.channelOffset || 35;
      this.dragStartP1 = {
        ...this.selectedDrawing.p1,
        x: liveCoords ? liveCoords.x1 : this.selectedDrawing.p1.x,
        y: liveCoords ? liveCoords.y1 : this.selectedDrawing.p1.y
      };
      this.dragStartP2 = {
        ...this.selectedDrawing.p2,
        x: liveCoords ? liveCoords.x2 : this.selectedDrawing.p2.x,
        y: liveCoords ? liveCoords.y2 : this.selectedDrawing.p2.y
      };
    };

    const stepHandleDrag = (pos) => {
      if (!this.isDraggingHandle || !this.selectedDrawing || this.selectedDrawing.isLocked) return false;
      const moveDist = Math.hypot(pos.x - this.dragStartPos.x, pos.y - this.dragStartPos.y);
      if (!this.dragMoved && moveDist < 5) return true;
      this.dragMoved = true;
      const cur = this.getSnappedPoint(pos.x, pos.y);
      if (this.draggingHandle === 'p1') {
        this.selectedDrawing.p1 = { time: cur.time, price: cur.price, logical: cur.logical, x: cur.x, y: cur.y };
      } else if (this.draggingHandle === 'p2') {
        this.selectedDrawing.p2 = { time: cur.time, price: cur.price, logical: cur.logical, x: cur.x, y: cur.y };
      } else if (this.draggingHandle === 'tr') {
        this.selectedDrawing.p2 = { ...this.selectedDrawing.p2, time: cur.time, logical: cur.logical, x: cur.x };
        this.selectedDrawing.p1 = { ...this.selectedDrawing.p1, price: cur.price, y: cur.y };
      } else if (this.draggingHandle === 'bl') {
        this.selectedDrawing.p1 = { ...this.selectedDrawing.p1, time: cur.time, logical: cur.logical, x: cur.x };
        this.selectedDrawing.p2 = { ...this.selectedDrawing.p2, price: cur.price, y: cur.y };
      } else if (this.draggingHandle === 'tm' || this.draggingHandle === 'ct') {
        const useP1 = this.draggingHandle === 'tm' || this.dragStartP1.y <= this.dragStartP2.y;
        if (useP1) this.selectedDrawing.p1 = { ...this.selectedDrawing.p1, price: cur.price, y: cur.y };
        else this.selectedDrawing.p2 = { ...this.selectedDrawing.p2, price: cur.price, y: cur.y };
      } else if (this.draggingHandle === 'bm' || this.draggingHandle === 'cb') {
        const useP2 = this.draggingHandle === 'bm' || this.dragStartP2.y >= this.dragStartP1.y;
        if (useP2) this.selectedDrawing.p2 = { ...this.selectedDrawing.p2, price: cur.price, y: cur.y };
        else this.selectedDrawing.p1 = { ...this.selectedDrawing.p1, price: cur.price, y: cur.y };
      } else if (this.draggingHandle === 'ml' || this.draggingHandle === 'cl') {
        const useP1 = this.draggingHandle === 'ml' || this.dragStartP1.x <= this.dragStartP2.x;
        if (useP1) this.selectedDrawing.p1 = { ...this.selectedDrawing.p1, time: cur.time, logical: cur.logical, x: cur.x };
        else this.selectedDrawing.p2 = { ...this.selectedDrawing.p2, time: cur.time, logical: cur.logical, x: cur.x };
      } else if (this.draggingHandle === 'mr' || this.draggingHandle === 'cr') {
        const useP2 = this.draggingHandle === 'mr' || this.dragStartP2.x >= this.dragStartP1.x;
        if (useP2) this.selectedDrawing.p2 = { ...this.selectedDrawing.p2, time: cur.time, logical: cur.logical, x: cur.x };
        else this.selectedDrawing.p1 = { ...this.selectedDrawing.p1, time: cur.time, logical: cur.logical, x: cur.x };
      } else if (this.draggingHandle === 'ch_off') {
        const nextOff = (this.dragStartChannelOffset || 35) + (pos.y - this.dragStartPos.y);
        this.selectedDrawing.channelOffset = Math.abs(nextOff) < 4 ? (nextOff >= 0 ? 4 : -4) : nextOff;
      } else if (this.draggingHandle === 'body') {
        const dx = pos.x - this.dragStartPos.x;
        const dy = pos.y - this.dragStartPos.y;
        const snap1 = this.getSnappedPoint(this.dragStartP1.x + dx, this.dragStartP1.y + dy);
        const snap2 = this.getSnappedPoint(this.dragStartP2.x + dx, this.dragStartP2.y + dy);
        this.selectedDrawing.p1 = snap1;
        this.selectedDrawing.p2 = snap2;
      }
      this.redrawCanvas();
      return true;
    };

    // معالجة الضغط بالماوس أو اللمس بنظام النقر المزدوج أو السحب والإفلات
    canvas.addEventListener('mousedown', (e) => {
      if (Date.now() - lastTouchTs < 500) return;
      if (e.button !== 0) {
        // زر الفأرة الأيمن: إلغاء الرسم قيد التوجيه
        if (this.isDrawingAiming) {
          this.tempDrawing = null;
          this.isDrawingAiming = false;
          this.isDrawingMouseDown = false;
          this.drawingDragDistance = 0;
          this.setTool(null);
          this.redrawCanvas();
        }
        return;
      }
      const pos = getCanvasPos(e);
      clickStartTime = Date.now();

      // 1. إذا كنا في وضع توجيه النقطة الثانية (Click 2: تثبيت النقطة الثانية وإنهاء الرسم)
      if (this.isDrawingAiming && this.tempDrawing) {
        finalizeDrawing(pos);
        return;
      }

      // 1.5. النقر المزدوج المباشر على الرسم: يثبّت مكانه ويفتح نافذة الإعدادات فوراً دون بدء السحب
      if (e.detail >= 2 && !this.activeTool && !this.isDrawingAiming) {
        this.isDraggingHandle = false;
        this.draggingHandle = null;
        this.dragMoved = false;
        if (openSettingsOnDrawingHit(pos)) {
          e.preventDefault();
          return;
        }
      }

      // 2. إذا كان هناك رسم محدد وتم النقر على أحد المقابض p1 أو p2 أو جسم الخط
      if (this.selectedDrawing && !this.activeTool) {
        const handleHit = this.hitTestHandles(pos.x, pos.y, this.selectedDrawing);
        if (handleHit) {
          startHandleDrag(pos, handleHit);
          return;
        }
      }

      // 3. إذا كانت هناك أداة رسم نشطة (Click 1: وضع النقطة الأولى وبدء توجيه النقطة الثانية بحرية تامة، أو إنهاء فوري للخط الأفقي/الرأسي)
      if (this.activeTool) {
        const p1 = this.getSnappedPoint(pos.x, pos.y);
        this.tempDrawing = {
          tool: this.activeTool,
          p1: p1,
          p2: p1,
          color: '#2962ff',
          opacity: 100,
          lineWidth: 2,
          lineStyle: 'solid',
          fillColor: '#2962ff',
          fillOpacity: 18,
          fillBg: true
        };
        if (this.activeTool === 'hline' || this.activeTool === 'vline') {
          finalizeDrawing(p1);
          return;
        }
        this.isDrawingAiming = true;
        this.isDrawingMouseDown = true;
        this.drawingDragDistance = 0;
        clickCount = 1;
        canvas.style.pointerEvents = 'auto';
        this.redrawCanvas();
        return;
      }

      // 4. فحص النقر على أي رسم هندسي لتحديده
      const hit = this.hitTestDrawing(pos.x, pos.y);
      if (hit) {
        this.selectedDrawing = hit.drawing;
        canvas.style.pointerEvents = 'auto';
        this.redrawCanvas();
        if (hit.drawing.tool !== 'measure') {
          this.showContextBar(pos.x, pos.y - 45);
        } else {
          this.hideContextBar();
        }
      } else {
        // النقر في الفراغ: إزالة مسطرة القياس المؤقتة فوراً (سلوك TradingView القياسي)
        if (this.selectedDrawing && this.selectedDrawing.tool === 'measure') {
          this.drawings = this.drawings.filter(d => d.id !== this.selectedDrawing.id);
          this.saveDrawings();
        }
        this.selectedDrawing = null;
        this.hideContextBar();
        this.closeAlertBubble();
        this.closeDeleteAlertBubble();
        canvas.style.pointerEvents = 'none';
        this.redrawCanvas();
      }
    });

    // معالجة حركة الماوس الحرة وتحديث معاينة الرسم والمقابض
    window.addEventListener('mousemove', (e) => {
      if (Date.now() - lastTouchTs < 500) return;
      const pos = getCanvasPos(e);

      if (this.isDrawingMouseDown) {
        this.drawingDragDistance = (this.drawingDragDistance || 0) + Math.hypot(e.movementX || 0, e.movementY || 0);
      }

      // تحديث نقطة المغناطيس الذكي اللحظية لعرض النقطة الزرقاء المتوهجة
      if (this.isMagnetActive && (this.activeTool || this.isDrawingAiming)) {
        this.lastSnapPoint = this.getSnappedPoint(pos.x, pos.y);
      } else if (this.lastSnapPoint) {
        this.lastSnapPoint = null;
      }

      // الحالة الأولى: تحريك وتوجيه النقطة الثانية بحرية تامة مع الماوس بدون الحاجة للضغط المستمر
      if (this.isDrawingAiming && this.tempDrawing) {
        const cur = this.getSnappedPoint(pos.x, pos.y);
        this.tempDrawing.p2 = cur;
        this.redrawCanvas();
        return;
      }

      // الحالة الثانية: تعديل نقاط توجيه الرسم بسحب المقبض (p1 أو p2 أو زوايا المستطيل) أو تحريك الرسم بالكامل
      if (this.isDraggingHandle && this.selectedDrawing) {
        stepHandleDrag(pos);
        return;
      }

      // الحالة الثالثة: تحديث مؤشر الماوس عند التمرير فوق المقابض بعد الرسم
      if (this.selectedDrawing && !this.activeTool) {
        const handleHit = this.hitTestHandles(pos.x, pos.y, this.selectedDrawing);
        if (handleHit && handleHit !== 'body') {
          canvas.style.cursor = 'pointer';
        } else if (handleHit === 'body') {
          canvas.style.cursor = 'move';
        } else {
          canvas.style.cursor = 'default';
        }
      } else if (this.isMagnetActive && this.activeTool) {
        this.redrawCanvas();
      }
    });

    canvas.addEventListener('mouseleave', () => {
      if (this.lastSnapPoint) {
        this.lastSnapPoint = null;
        this.redrawCanvas();
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (Date.now() - lastTouchTs < 500) return;
      // إنهاء الرسم عند سحب الماوس والإفلات (Drag & Drop Mode)
      if (this.isDrawingAiming && this.tempDrawing && this.isDrawingMouseDown && (this.drawingDragDistance || 0) > 15) {
        this.isDrawingMouseDown = false;
        this.drawingDragDistance = 0;
        finalizeDrawing(getCanvasPos(e));
        return;
      }
      this.isDrawingMouseDown = false;
      this.drawingDragDistance = 0;

      // إنهاء تعديل المقبض وحفظ التعديلات في التاريخ للتراجع فقط إذا تحرك الرسم فعلياً
      if (this.isDraggingHandle && this.selectedDrawing) {
        const didMove = Boolean(this.dragMoved);
        this.isDraggingHandle = false;
        this.draggingHandle = null;
        this.dragMoved = false;
        if (didMove) {
          this.saveStateForUndo();
          this.saveDrawings();
          const coords = this.getDrawingCoordinates(this.selectedDrawing);
          if (coords) {
            this.showContextBar(coords.x2, coords.y2 - 45);
          }
        }
      }
    });

    // اختصارات لوحة المفاتيح القياسية لـ TradingView (Delete / Escape / Undo / Redo)
    window.addEventListener('keydown', (e) => {
      const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
      if (activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select') return;

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (this.selectedDrawing && !this.selectedDrawing.isLocked) {
          e.preventDefault();
          this.deleteSelectedDrawing();
        }
      } else if (e.key === 'Escape') {
        if (this.isDrawingAiming) {
          this.tempDrawing = null;
          this.isDrawingAiming = false;
          this.setTool(null);
          this.redrawCanvas();
        } else if (this.selectedDrawing) {
          this.selectedDrawing = null;
          this.hideContextBar();
          canvas.style.pointerEvents = 'none';
          this.redrawCanvas();
        }
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        if (e.shiftKey) {
          this.redoDrawing();
        } else {
          this.undoDrawing();
        }
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) {
        e.preventDefault();
        this.redoDrawing();
      }
    });

    // أحداث اللمس للموبايل Touch Events
    canvas.addEventListener('touchstart', (e) => {
      lastTouchTs = Date.now();
      const pos = getCanvasPos(e);
      if (!pos) return;
      touchDragStart = pos;
      touchDragDist = 0;

      // 1. إذا كنا في وضع توجيه النقطة الثانية (Click 2)
      if (this.isDrawingAiming && this.tempDrawing) {
        if (e.cancelable) e.preventDefault();
        finalizeDrawing(pos);
        return;
      }

      // 2. إذا كان هناك رسم محدد وتم لمس أحد المقابض أو جسم الخط
      if (this.selectedDrawing && !this.activeTool) {
        const handleHit = this.hitTestHandles(pos.x, pos.y, this.selectedDrawing);
        if (handleHit) {
          if (e.cancelable) e.preventDefault();
          startHandleDrag(pos, handleHit);
          return;
        }
      }

      // 3. إذا كانت هناك أداة رسم نشطة (Click 1 أو خط أفقي/رأسي فوري)
      if (this.activeTool) {
        if (e.cancelable) e.preventDefault();
        const p1 = this.getSnappedPoint(pos.x, pos.y);
        this.lastSnapPoint = this.isMagnetActive ? p1 : null;
        this.tempDrawing = {
          tool: this.activeTool,
          p1: p1,
          p2: p1,
          color: '#2962ff',
          opacity: 100,
          lineWidth: 2,
          lineStyle: 'solid',
          fillColor: '#2962ff',
          fillOpacity: 18,
          fillBg: true
        };
        if (this.activeTool === 'hline' || this.activeTool === 'vline') {
          finalizeDrawing(p1);
          return;
        }
        this.isDrawingAiming = true;
        canvas.style.pointerEvents = 'auto';
        this.redrawCanvas();
        return;
      }

      // 4. فحص لمس أي رسم هندسي لتحديده وإظهار شريط الأدوات العائم
      const hit = this.hitTestDrawing(pos.x, pos.y);
      if (hit) {
        if (e.cancelable) e.preventDefault();
        this.selectedDrawing = hit.drawing;
        canvas.style.pointerEvents = 'auto';
        this.redrawCanvas();
        if (hit.drawing.tool !== 'measure') {
          this.showContextBar(pos.x, pos.y - 45);
        } else {
          this.hideContextBar();
        }
      } else if (this.selectedDrawing) {
        if (this.selectedDrawing.tool === 'measure') {
          this.drawings = this.drawings.filter(d => d.id !== this.selectedDrawing.id);
          this.saveDrawings();
        }
        this.selectedDrawing = null;
        this.hideContextBar();
        this.closeAlertBubble();
        this.closeDeleteAlertBubble();
        canvas.style.pointerEvents = 'none';
        this.redrawCanvas();
      }
    }, { passive: false });

    window.addEventListener('touchmove', (e) => {
      if ((this.isDrawingAiming && this.tempDrawing) || (this.isDraggingHandle && this.selectedDrawing)) {
        if (e.cancelable) e.preventDefault();
      } else {
        return;
      }
      lastTouchTs = Date.now();
      const pos = getCanvasPos(e);
      if (!pos) return;
      if (touchDragStart) {
        touchDragDist = Math.max(touchDragDist, Math.hypot(pos.x - touchDragStart.x, pos.y - touchDragStart.y));
      }

      if (this.isDrawingAiming && this.tempDrawing) {
        const cur = this.getSnappedPoint(pos.x, pos.y);
        this.lastSnapPoint = this.isMagnetActive ? cur : null;
        this.tempDrawing.p2 = cur;
        this.redrawCanvas();
      } else if (this.isDraggingHandle && this.selectedDrawing) {
        stepHandleDrag(pos);
      }
    }, { passive: false });

    let lastTapAt = 0;
    let lastTapPos = null;
    let lastDblOpenAt = 0;

    const openSettingsOnDrawingHit = (pos) => {
      if (!pos || this.activeTool || this.isDrawingAiming) return false;
      const now = Date.now();
      if (now - lastDblOpenAt < 120) return false;
      const hit = this.hitTestDrawing(pos.x, pos.y);
      if (!hit || !hit.drawing) return false;
      lastDblOpenAt = now;
      this.selectedDrawing = hit.drawing;
      canvas.style.pointerEvents = 'auto';
      this.redrawCanvas();
      if (hit.drawing.tool !== 'measure') {
        this.openDrawingSettingsModal();
      }
      return true;
    };

    const wrapperEl = canvas.parentElement || document.getElementById('customChartWrapper');
    const onDblClick = (e) => {
      if (e.target && e.target.closest && e.target.closest('.tv-context-bar, .tv-modal-backdrop, .tv-color-picker-popup, .chart-unified-tv-header, .tv-drawing-toolbar, .tv-alert-popup')) {
        return;
      }
      const pos = getCanvasPos(e);
      if (openSettingsOnDrawingHit(pos)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    canvas.addEventListener('dblclick', onDblClick);
    if (wrapperEl && !wrapperEl._hasDrawingDblClick) {
      wrapperEl._hasDrawingDblClick = true;
      wrapperEl.addEventListener('dblclick', onDblClick);
    }

    window.addEventListener('touchend', (e) => {
      if (e.target === canvas || (wrapperEl && wrapperEl.contains(e.target))) {
        lastTouchTs = Date.now();
      }
      // إنهاء الرسم فوراً بالسحب والإفلات على الموبايل (مع دعم الرسم بنقرتين أيضاً عند عدم السحب)
      if (this.isDrawingAiming && this.tempDrawing && touchDragDist > 12) {
        if (e.cancelable) e.preventDefault();
        const endPos = getCanvasPos(e);
        touchDragStart = null;
        touchDragDist = 0;
        finalizeDrawing(endPos);
        return;
      }
      if (this.isDraggingHandle && this.selectedDrawing) {
        if (e.cancelable) e.preventDefault();
        const didMove = Boolean(this.dragMoved);
        this.isDraggingHandle = false;
        this.draggingHandle = null;
        this.dragMoved = false;
        if (didMove) {
          this.saveStateForUndo();
          this.saveDrawings();
          const coords = this.getDrawingCoordinates(this.selectedDrawing);
          if (coords) {
            this.showContextBar(coords.x2, coords.y2 - 45);
          }
          return;
        }
      }
      if (e.target === canvas || (wrapperEl && e.target instanceof Node && wrapperEl.contains(e.target))) {
        if (e.target && e.target.closest && e.target.closest('.tv-context-bar, .tv-modal-backdrop, .tv-color-picker-popup, .chart-unified-tv-header, .tv-drawing-toolbar, .tv-alert-popup')) {
          return;
        }
        const pos = getCanvasPos(e);
        const now = Date.now();
        if (lastTapAt && (now - lastTapAt <= 320) && lastTapPos && Math.hypot(pos.x - lastTapPos.x, pos.y - lastTapPos.y) <= 24) {
          if (openSettingsOnDrawingHit(pos)) {
            if (e.cancelable) e.preventDefault();
            lastTapAt = 0;
            lastTapPos = null;
            return;
          }
        }
        lastTapAt = now;
        lastTapPos = pos;
      }
    }, { passive: false });
  },

  // التحقق من النقر على الشارت: فحص التنبيهات، والرسومات، أو النقر في الفراغ
  handleChartClick(x, y) {
    // 1. فحص النقر على خط تنبيه نشط
    const alertHit = this.hitTestAlert(y);
    if (alertHit) {
      this.showDeleteAlertBubble(alertHit, y);
      return;
    }

    // 2. فحص النقر على رسم هندسي لتحديده
    const drawHit = this.hitTestDrawing(x, y);
    if (drawHit) {
      this.selectedDrawing = drawHit.drawing;
      const canvas = document.getElementById('chartDrawingCanvas');
      if (canvas) canvas.style.pointerEvents = 'auto';
      this.redrawCanvas();
      if (drawHit.drawing.tool !== 'measure') {
        this.showContextBar(x, y - 45);
      } else {
        this.hideContextBar();
      }
      return;
    }

    // 3. النقر في الفراغ: إلغاء تحديد الرسم وإزالة أداة المسطرة المؤقتة إن وجدت
    const hasMeasure = this.drawings.some(d => d.tool === 'measure');
    if (hasMeasure) {
      this.drawings = this.drawings.filter(d => d.tool !== 'measure');
      this.saveDrawings();
    }
    this.selectedDrawing = null;
    this.hideContextBar();
    this.closeAlertBubble();
    this.closeDeleteAlertBubble();
    const canvas = document.getElementById('chartDrawingCanvas');
    if (canvas && !this.activeTool) canvas.style.pointerEvents = 'none';
    this.redrawCanvas();
  },

  // فحص النقر على خطوط التنبيهات
  hitTestAlert(y) {
    const activeSeries = this.getActiveMainSeries();
    if (!this.alertLines || !this.alertLines.length || !activeSeries) return null;
    for (const a of this.alertLines) {
      const p = a.price != null ? a.price : a;
      const cy = activeSeries.priceToCoordinate(p);
      if (cy != null && Math.abs(y - cy) <= 10) {
        return a;
      }
    }
    return null;
  },

  // حساب أقصر مسافة بين نقطة وقطعة مستقيمة
  distToSegment(p, v, w) {
    const l2 = (v.x - w.x) * (v.x - w.x) + (v.y - w.y) * (v.y - w.y);
    if (l2 === 0) return Math.hypot(p.x - v.x, p.y - v.y);
    let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p.x - (v.x + t * (w.x - v.x)), p.y - (v.y + t * (w.y - v.y)));
  },

  // فحص النقر على الرسومات الهندسية على الكانفاس (من أي جزء من الرسم أو امتداده)
  hitTestDrawing(x, y) {
    if (!this.drawings || !this.drawings.length) return null;
    const canvasW = (this._cachedCanvasSize && this._cachedCanvasSize.w) || 2000;

    for (let i = this.drawings.length - 1; i >= 0; i--) {
      const d = this.drawings[i];
      if (!this._isDrawingVisible(d)) continue;
      const coords = this.getDrawingCoordinates(d);
      if (!coords) continue;

      const { x1, y1, x2, y2 } = coords;

      if (d.tool === 'trendline' || d.tool === 'ray' || d.tool === 'channel') {
        let dist = this.distToSegment({ x, y }, { x: x1, y: y1 }, { x: x2, y: y2 });

        if (d.tool === 'channel') {
          const chOff = d.channelOffset || 35;
          const dist2 = this.distToSegment({ x, y }, { x: x1, y: y1 + chOff }, { x: x2, y: y2 + chOff });
          dist = Math.min(dist, dist2);
          const dx = x2 - x1;
          const dy = y2 - y1;
          const len2 = dx * dx + dy * dy;
          if (len2 > 0) {
            const t = ((x - x1) * dx + (y - y1) * dy) / len2;
            if (t >= -0.05 && t <= 1.05) {
              const lineY = y1 + t * dy;
              const minChY = Math.min(lineY, lineY + chOff) - 8;
              const maxChY = Math.max(lineY, lineY + chOff) + 8;
              if (y >= minChY && y <= maxChY) return { drawing: d, index: i };
            }
          }
        }

        if (d.tool === 'ray' || d.extendRight || d.extendLeft) {
          const dxLine = x2 - x1;
          const dyLine = y2 - y1;
          const lineLen = Math.hypot(dxLine, dyLine) || 1;
          const perpDist = Math.abs(dyLine * x - dxLine * y + x2 * y1 - y2 * x1) / lineLen;
          const dot = (x - x1) * dxLine + (y - y1) * dyLine;
          if ((d.tool === 'ray' || d.extendRight) && dot >= 0) {
            dist = Math.min(dist, perpDist);
          }
          if (d.extendLeft && dot <= 0) {
            dist = Math.min(dist, perpDist);
          }
        }

        if (dist <= 14) return { drawing: d, index: i };
      } else if (d.tool === 'hline') {
        if (Math.abs(y - y1) <= 12) return { drawing: d, index: i };
      } else if (d.tool === 'vline') {
        if (Math.abs(x - x1) <= 12) return { drawing: d, index: i };
      } else if (d.tool === 'box' || d.tool === 'measure' || d.tool === 'circle') {
        const minX = Math.min(x1, x2) - 10;
        const maxX = Math.max(x1, x2) + 10;
        const minY = Math.min(y1, y2) - 10;
        const maxY = Math.max(y1, y2) + 10;
        if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
          return { drawing: d, index: i };
        }
      } else if (d.tool === 'fibonacci' || d.tool === 'fib_ext') {
        const minX = Math.min(x1, x2) - 10;
        const maxX = (d.fibExtendLines || d.extendRight) ? canvasW : (Math.max(x1, x2, minX + 90) + 10);
        const minY = Math.min(y1, y2) - 12;
        const maxY = Math.max(y1, y2) + 12;
        const segDist = this.distToSegment({ x, y }, { x: x1, y: y1 }, { x: x2, y: y2 });
        if (segDist <= 14 || (x >= minX && x <= maxX && y >= minY && y <= maxY)) {
          return { drawing: d, index: i };
        }
      } else if (d.tool === 'text') {
        const minX = Math.min(x1, x2) - 14;
        const maxX = Math.max(x1 + 140, x2 + 14);
        const minY = Math.min(y1, y2) - 22;
        const maxY = Math.max(y1 + 22, y2 + 14);
        if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
          return { drawing: d, index: i };
        }
      }
    }
    return null;
  },

  // إعادة رسم الكانفاس بالكامل
  redrawCanvas() {
    const canvas = document.getElementById('chartDrawingCanvas');
    if (!canvas || !this.mainChart || !this.getActiveMainSeries()) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = (this._cachedCanvasSize && this._cachedCanvasSize.w) || canvas.clientWidth || 800;
    const h = (this._cachedCanvasSize && this._cachedCanvasSize.h) || canvas.clientHeight || 380;
    ctx.clearRect(0, 0, w, h);

    const bgCanvas = document.getElementById('chartBgOverlayCanvas');
    const bgCtx = bgCanvas ? bgCanvas.getContext('2d') : null;
    if (bgCtx) bgCtx.clearRect(0, 0, w, h);

    // 1. رسم بروفايل الحجم والسيولة الأفقي خلف الشموع مباشرةً (مع تأجيل التسميات لمحرك منع التصادم)
    this._vpDrawLabels = null;
    if (this.isVolumeProfileActive) {
      this.drawVolumeProfile(bgCtx || ctx, w, h, true);
    } else {
      this._lastVpLevels = null;
    }
    this.drawVipOverlays(ctx, w, h, bgCtx);

    // 2. رسم الرسومات المحفوظة
    this.drawings.forEach(d => {
      this.renderSingleDrawing(ctx, d, false, d === this.selectedDrawing);
    });

    // 3. رسم العنصر الجاري سحبه
    if (this.tempDrawing) {
      this.renderSingleDrawing(ctx, this.tempDrawing, true, false);
    }

    // 4. رسم مؤشر المغناطيس الذكي التفاعلي المتوهج (TradingView Smart Magnet Snap Dot)
    if (this.isMagnetActive && this.lastSnapPoint && (this.activeTool || this.isDrawingAiming)) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(this.lastSnapPoint.x, this.lastSnapPoint.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#2962ff';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(this.lastSnapPoint.x, this.lastSnapPoint.y, 8, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(41, 98, 255, 0.45)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }
  },

  // تحويل كود اللون السداسي ونسبة الشفافية إلى صيغة RGBA
  hexToRgba(hex, alphaPercent = 100) {
    if (!hex) return 'rgba(41, 98, 255, 1)';
    if (hex.startsWith('rgba')) return hex;
    let clean = hex.replace('#', '');
    if (clean.length === 3) {
      clean = clean.split('').map(c => c + c).join('');
    }
    const num = parseInt(clean, 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    const a = Math.max(0, Math.min(1, alphaPercent / 100));
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  },

  renderSingleDrawing(ctx, d, isTemp = false, isSelected = false) {
    if (!d || !d.p1 || !d.p2) return;

    // فحص الظهور حسب الفريم الزمني النشط (TradingView Timeframe Visibility)
    if (!isTemp && !this._isDrawingVisible(d)) {
      return;
    }

    const coords = this.getDrawingCoordinates(d);
    if (!coords) return;

    const { x1, y1, x2, y2 } = coords;

    const canvasW = ctx.canvas.width / (window.devicePixelRatio || 1);
    const canvasH = ctx.canvas.height / (window.devicePixelRatio || 1);

    const baseColor = d.color || '#2962ff';
    const opacity = d.opacity != null ? d.opacity : 100;
    const strokeColor = this.hexToRgba(baseColor, opacity);
    const fillColor = d.fillColor ? this.hexToRgba(d.fillColor, d.fillOpacity != null ? d.fillOpacity : 18) : this.hexToRgba(baseColor, d.fillOpacity != null ? d.fillOpacity : 18);
    const lineWidth = d.lineWidth || 2;

    ctx.save();
    ctx.strokeStyle = strokeColor;
    ctx.fillStyle = strokeColor;
    ctx.lineWidth = lineWidth;

    // تطبيق نمط الخط (TradingView Line Styles)
    if (d.lineStyle === 'dashed') ctx.setLineDash([6, 6]);
    else if (d.lineStyle === 'dotted') ctx.setLineDash([2, 4]);
    else ctx.setLineDash([]);

    if (d.tool === 'trendline' || d.tool === 'ray') {
      let renderX2 = x2;
      let renderY2 = y2;
      if (d.tool === 'ray' || d.extendRight) {
        const dxR = x2 - x1;
        const dyR = y2 - y1;
        if (Math.abs(dxR) < 0.001) {
          renderX2 = x1;
          renderY2 = dyR >= 0 ? canvasH : 0;
        } else {
          const targetX = dxR < 0 ? 0 : canvasW;
          const slope = dyR / dxR;
          renderX2 = targetX;
          renderY2 = y1 + slope * (targetX - x1);
        }
      }
      let renderX1 = x1;
      let renderY1 = y1;
      if (d.extendLeft) {
        const dxL = x2 - x1;
        const dyL = y2 - y1;
        if (Math.abs(dxL) < 0.001) {
          renderX1 = x1;
          renderY1 = dyL >= 0 ? 0 : canvasH;
        } else {
          const targetLeftX = dxL < 0 ? canvasW : 0;
          const slope = dyL / dxL;
          renderX1 = targetLeftX;
          renderY1 = y1 + slope * (targetLeftX - x1);
        }
      }

      ctx.beginPath();
      ctx.moveTo(renderX1, renderY1);
      ctx.lineTo(renderX2, renderY2);
      ctx.stroke();

      if (d.text) {
        const fSize = d.fontSize || 12;
        ctx.font = `${d.textBold ? 'bold ' : ''}${fSize}px Inter, sans-serif`;
        ctx.fillStyle = strokeColor;
        ctx.fillText(d.text, Math.min(x1, x2) + 10, Math.min(y1, y2) - 6);
      }

    } else if (d.tool === 'hline') {
      ctx.beginPath();
      ctx.moveTo(0, y1);
      ctx.lineTo(canvasW, y1);
      ctx.stroke();

      const activeSeries = this.getActiveMainSeries();
      const priceVal = d.p1.price || (activeSeries ? activeSeries.coordinateToPrice(y1) : 0) || 0;
      if (d.showPrice !== false) {
        ctx.save();
        ctx.setLineDash([]);
        ctx.fillStyle = baseColor;
        const tagText = this.formatChartPrice(priceVal);
        ctx.font = 'bold 11px Inter, sans-serif';
        const tagW = ctx.measureText(tagText).width + 12;
        const tagX = Math.max(10, canvasW - tagW - 6);
        ctx.fillRect(tagX, y1 - 9, tagW, 18);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(tagText, tagX + 6, y1 + 4);
        ctx.restore();
      }

    } else if (d.tool === 'vline') {
      ctx.beginPath();
      ctx.moveTo(x1, 0);
      ctx.lineTo(x1, canvasH);
      ctx.stroke();

    } else if (d.tool === 'channel') {
      const channelOffset = d.channelOffset || 35;
      // الخط العلوي
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      // الخط السفلي الموازي
      ctx.beginPath();
      ctx.moveTo(x1, y1 + channelOffset);
      ctx.lineTo(x2, y2 + channelOffset);
      ctx.stroke();

      // الخط الأوسط المنقط (TradingView Median Line 50%)
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x1, y1 + channelOffset / 2);
      ctx.lineTo(x2, y2 + channelOffset / 2);
      ctx.stroke();
      ctx.restore();

      // تعبئة خلفية القناة الشفافة
      if (d.fillBg !== false) {
        ctx.fillStyle = fillColor;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x2, y2 + channelOffset);
        ctx.lineTo(x1, y1 + channelOffset);
        ctx.closePath();
        ctx.fill();
      }

    } else if (d.tool === 'box') {
      const minX = Math.min(x1, x2);
      const minY = Math.min(y1, y2);
      const bw = Math.abs(x2 - x1);
      const bh = Math.abs(y2 - y1);

      if (d.fillBg !== false) {
        ctx.fillStyle = fillColor;
        ctx.fillRect(minX, minY, bw, bh);
      }
      ctx.strokeRect(minX, minY, bw, bh);

      if (d.text) {
        const fSize = d.fontSize || 12;
        ctx.font = `${d.textBold ? 'bold ' : ''}${fSize}px Inter, sans-serif`;
        ctx.fillStyle = strokeColor;
        ctx.fillText(d.text, minX + 8, minY + 16);
      }

    } else if (d.tool === 'circle') {
      const minX = Math.min(x1, x2);
      const minY = Math.min(y1, y2);
      const rx = Math.abs(x2 - x1) / 2;
      const ry = Math.abs(y2 - y1) / 2;
      const cx = minX + rx;
      const cy = minY + ry;

      if (d.fillBg !== false) {
        ctx.fillStyle = fillColor;
        ctx.beginPath();
        ctx.ellipse(cx, cy, Math.max(rx, 2), Math.max(ry, 2), 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(rx, 2), Math.max(ry, 2), 0, 0, Math.PI * 2);
      ctx.stroke();

    } else if (d.tool === 'fibonacci' || d.tool === 'fib_ext') {
      const isExt = d.tool === 'fib_ext';
      const defaultRetracement = [
        { lvl: 0.0, label: '0.0', color: '#787b86', enabled: true },
        { lvl: 0.236, label: '0.236', color: '#f23645', enabled: true },
        { lvl: 0.382, label: '0.382', color: '#ff9800', enabled: true },
        { lvl: 0.5, label: '0.5', color: '#4caf50', enabled: true },
        { lvl: 0.618, label: '0.618', color: '#089981', enabled: true },
        { lvl: 0.786, label: '0.786', color: '#00bcd4', enabled: true },
        { lvl: 1.0, label: '1.0', color: '#787b86', enabled: true },
        { lvl: 1.618, label: '1.618', color: '#2962ff', enabled: true },
        { lvl: 2.618, label: '2.618', color: '#9c27b0', enabled: true }
      ];
      const defaultExtension = [
        { lvl: 0.0, label: '0.0', color: '#787b86', enabled: true },
        { lvl: 0.236, label: '0.236', color: '#f23645', enabled: true },
        { lvl: 0.382, label: '0.382', color: '#ff9800', enabled: true },
        { lvl: 0.5, label: '0.5', color: '#4caf50', enabled: true },
        { lvl: 0.618, label: '0.618', color: '#089981', enabled: true },
        { lvl: 0.786, label: '0.786', color: '#00bcd4', enabled: true },
        { lvl: 1.0, label: '1.0', color: '#787b86', enabled: true },
        { lvl: 1.272, label: '1.272', color: '#a855f7', enabled: true },
        { lvl: 1.414, label: '1.414', color: '#06b6d4', enabled: true },
        { lvl: 1.618, label: '1.618', color: '#2962ff', enabled: true },
        { lvl: 2.0, label: '2.0', color: '#eab308', enabled: true },
        { lvl: 2.618, label: '2.618', color: '#9c27b0', enabled: true }
      ];

      const levels = (d.fibLevels && d.fibLevels.length) ? d.fibLevels : (isExt ? defaultExtension : defaultRetracement);
      if (!d.fibLevels) d.fibLevels = JSON.parse(JSON.stringify(levels));

      const activeSeries = this.getActiveMainSeries();
      let p1Price = d.p1 && d.p1.price != null ? Number(d.p1.price) : (activeSeries ? activeSeries.coordinateToPrice(y1) : 0);
      let p2Price = d.p2 && d.p2.price != null ? Number(d.p2.price) : (activeSeries ? activeSeries.coordinateToPrice(y2) : 0);
      const hasValidPrices = (p1Price > 0 && p2Price > 0 && p1Price !== p2Price);

      const leftX = Math.min(x1, x2);
      const rightX = (d.fibExtendLines || d.extendRight) ? canvasW : Math.max(x1, x2, leftX + 80);

      const computedLevels = levels.map(item => {
        let lvlPrice = 0;
        let curY = 0;
        if (hasValidPrices && activeSeries) {
          if (isExt) {
            lvlPrice = p1Price + (p2Price - p1Price) * item.lvl;
          } else {
            lvlPrice = p2Price - (p2Price - p1Price) * item.lvl;
          }
          curY = activeSeries.priceToCoordinate(lvlPrice);
          if (curY == null) {
            curY = isExt ? (y1 + (y2 - y1) * item.lvl) : (y2 - (y2 - y1) * item.lvl);
          }
        } else {
          curY = isExt ? (y1 + (y2 - y1) * item.lvl) : (y2 - (y2 - y1) * item.lvl);
          lvlPrice = activeSeries ? (activeSeries.coordinateToPrice(curY) || 0) : 0;
        }
        return { ...item, curY, lvlPrice };
      });

      // رسم أشرطة الخلفية الملونة بين المستويات (Background Fill Bands)
      if (d.fibFillBg !== false && computedLevels.length >= 2) {
        for (let j = 0; j < computedLevels.length - 1; j++) {
          const l1 = computedLevels[j];
          const l2 = computedLevels[j + 1];
          if (l1.enabled !== false && l2.enabled !== false) {
            ctx.fillStyle = this.hexToRgba(l2.color, 10);
            ctx.fillRect(leftX, Math.min(l1.curY, l2.curY), rightX - leftX, Math.abs(l2.curY - l1.curY));
          }
        }
      }

      // خط الاتجاه الرئيسي بين النقطتين
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();

      // رسم خطوط المستويات والتسميات الدقيقة
      computedLevels.forEach(item => {
        if (item.enabled === false) return;
        ctx.strokeStyle = item.color;
        ctx.beginPath();
        ctx.moveTo(leftX, item.curY);
        ctx.lineTo(rightX, item.curY);
        ctx.stroke();

        ctx.font = 'bold 10px Inter, sans-serif';
        ctx.fillStyle = item.color;
        const priceStr = item.lvlPrice > 0 ? ` (${this.formatChartPrice(item.lvlPrice)})` : '';
        ctx.fillText(`Fib ${(item.lvl * 100).toFixed(1)}%${priceStr}`, leftX + 6, item.curY - 4);
      });

    } else if (d.tool === 'measure') {
      // أداة مسطرة القياس الرسمية لـ TradingView (Measure Tool 1:1)
      const minX = Math.min(x1, x2);
      const minY = Math.min(y1, y2);
      const bw = Math.abs(x2 - x1);
      const bh = Math.abs(y2 - y1);

      // الحسابات الكمية الدقيقة (السعر، النسبة، عدد الشموع، الوقت، والحجم الإجمالي)
      const activeSeries = this.getActiveMainSeries();
      const p1Val = d.p1.price || (activeSeries ? activeSeries.coordinateToPrice(y1) : 0) || 0;
      const p2Val = d.p2.price || (activeSeries ? activeSeries.coordinateToPrice(y2) : 0) || 0;
      const diff = p2Val - p1Val;
      const diffPct = p1Val > 0 ? (diff / p1Val) * 100 : 0;
      const isUp = diff >= 0;

      // 1. تظليل شفاف خفيف جداً (0.07) يضمن بقاء الشموع والظلال مرئية بنقاء 100% دون أي حجب
      ctx.save();
      ctx.fillStyle = isUp ? 'rgba(8, 153, 129, 0.07)' : 'rgba(242, 54, 69, 0.07)';
      ctx.fillRect(minX, minY, bw, bh);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = isUp ? 'rgba(8, 153, 129, 0.7)' : 'rgba(242, 54, 69, 0.7)';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(minX, minY, bw, bh);

      // خط الاتجاه القطري الداخلي
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = isUp ? 'rgba(8, 153, 129, 0.45)' : 'rgba(242, 54, 69, 0.45)';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();

      let barCount = 1;
      let totalVol = 0;
      let timeDiffStr = '';

      if (this.candlesData && this.candlesData.length) {
        const t1 = d.p1.time != null ? Number(d.p1.time) : 0;
        const t2 = d.p2.time != null ? Number(d.p2.time) : 0;
        const minT = Math.min(t1, t2);
        const maxT = Math.max(t1, t2);
        let idx1 = -1, idx2 = -1;
        for (let k = 0; k < this.candlesData.length; k++) {
          const ct = Number(this.candlesData[k].time);
          if (idx1 === -1 && ct >= minT) idx1 = k;
          if (ct <= maxT) idx2 = k;
        }
        if (idx1 !== -1 && idx2 !== -1 && idx2 >= idx1) {
          barCount = idx2 - idx1 + 1;
          for (let k = idx1; k <= idx2; k++) {
            totalVol += (this.candlesData[k].volume || 0);
          }
        }
        const secDiff = Math.abs(t2 - t1);
        if (secDiff >= 86400) {
          timeDiffStr = `${Math.round(secDiff / 86400)}d`;
        } else if (secDiff >= 3600) {
          const h = Math.floor(secDiff / 3600);
          const m = Math.floor((secDiff % 3600) / 60);
          timeDiffStr = `${h}h ${m}m`;
        } else if (secDiff > 0) {
          timeDiffStr = `${Math.round(secDiff / 60)}m`;
        }
      }

      // 2. بطاقة معلومات المسطرة العائمة المضغوطة (Floating Compact Measure HUD Badge)
      // في TradingView يتم وضع البطاقة عند نقطة النهاية P2 خارج المستطيل حتى لا تغطي الشموع إطلاقاً!
      const cardW = 152;
      const cardH = 46;
      let cardX = x2 - cardW / 2;
      cardX = Math.max(8, Math.min(canvasW - cardW - 8, cardX));

      let cardY = 0;
      if (y2 < y1) {
        // حركة صاعدة: وضع البطاقة أعلى نقطة النهاية P2 خارج مساحة الشموع
        cardY = y2 - cardH - 10;
        if (cardY < 8) cardY = y2 + 10;
      } else {
        // حركة هابطة: وضع البطاقة أسفل نقطة النهاية P2 خارج مساحة الشموع
        cardY = y2 + 10;
        if (cardY + cardH > canvasH - 8) cardY = y2 - cardH - 10;
      }

      ctx.save();
      ctx.setLineDash([]);
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;

      // خلفية زجاجية داكنة خفيفة وحافة ملونة ناعمة
      ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
      ctx.strokeStyle = isUp ? 'rgba(8, 153, 129, 0.6)' : 'rgba(242, 54, 69, 0.6)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(cardX, cardY, cardW, cardH, 6);
      else ctx.rect(cardX, cardY, cardW, cardH);
      ctx.fill();
      ctx.stroke();

      // إيقاف الظل وضبط الاتجاه القياسي LTR للأرقام لمنع قلب الإشارات والنسب
      ctx.shadowColor = 'transparent';
      ctx.direction = 'ltr';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';

      const sign = isUp ? '+' : '';
      const volText = totalVol >= 1e6 ? `${(totalVol / 1e6).toFixed(2)}M` : (totalVol >= 1e3 ? `${(totalVol / 1e3).toFixed(1)}K` : totalVol);

      // السطر الأول: التغير في السعر والنسبة المئوية
      ctx.font = 'bold 12px Inter, -apple-system, sans-serif';
      ctx.fillStyle = isUp ? '#00e676' : '#ff3b69';
      ctx.fillText(`${sign}${this.isEgxIndexSymbol() ? Math.round(diff) : diff.toFixed(2)} (${sign}${diffPct.toFixed(2)}%)`, cardX + 10, cardY + 16);

      // السطر الثاني: عدد الشموع والوقت والحجم
      ctx.font = '10px Inter, -apple-system, sans-serif';
      ctx.fillStyle = '#94a3b8';
      const durationText = timeDiffStr ? `, ${timeDiffStr}` : '';
      ctx.fillText(`${barCount} bars${durationText} | V: ${volText}`, cardX + 10, cardY + 32);

      ctx.restore();
    }

    // رسم مقابض التحكم الدائرية المطابقة تماماً لـ TradingView (Selection Grab Handles)
    // دائرة بيضاء صلبة بإطار أزرق #2962ff وظل ناعم
    if (isSelected && !isTemp) {
      const drawTvHandle = (hx, hy) => {
        ctx.save();
        ctx.setLineDash([]);
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = 4;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 1;
        ctx.beginPath();
        ctx.arc(hx, hy, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#2962ff';
        ctx.stroke();
        ctx.restore();
      };

      if (d.tool === 'box') {
        [
          { x: x1, y: y1 },
          { x: x2, y: y1 },
          { x: x2, y: y2 },
          { x: x1, y: y2 },
          { x: (x1 + x2) / 2, y: y1 },
          { x: (x1 + x2) / 2, y: y2 },
          { x: x1, y: (y1 + y2) / 2 },
          { x: x2, y: (y1 + y2) / 2 }
        ].forEach(pt => drawTvHandle(pt.x, pt.y));
      } else if (d.tool === 'circle') {
        const minX = Math.min(x1, x2), maxX = Math.max(x1, x2), minY = Math.min(y1, y2), maxY = Math.max(y1, y2);
        const midX = (minX + maxX) / 2, midY = (minY + maxY) / 2;
        [
          { x: midX, y: minY },
          { x: midX, y: maxY },
          { x: minX, y: midY },
          { x: maxX, y: midY }
        ].forEach(pt => drawTvHandle(pt.x, pt.y));
      } else if (d.tool === 'channel') {
        const chOff = d.channelOffset || 35;
        [
          { x: x1, y: y1 },
          { x: x2, y: y2 },
          { x: (x1 + x2) / 2, y: (y1 + y2) / 2 + chOff }
        ].forEach(pt => drawTvHandle(pt.x, pt.y));
      } else if (d.tool !== 'measure') {
        [ { x: x1, y: y1 }, { x: x2, y: y2 } ].forEach(pt => drawTvHandle(pt.x, pt.y));
      }
    }

    ctx.restore();
  },

  // ========================================================
  // الشريط العائم القابل للتحريك لتعديل الرسومات (Floating Context Bar)
  // ========================================================
  showContextBar(x, y) {
    const bar = document.getElementById('chartDrawingContextBar');
    if (!bar || !this.selectedDrawing || this.selectedDrawing.tool === 'measure') {
      this.hideContextBar();
      return;
    }

    this.initContextBar();
    bar.classList.remove('hidden');

    const d = this.selectedDrawing;
    const lineSwatch = document.getElementById('ctxLineColorSwatch');
    if (lineSwatch) lineSwatch.style.background = d.color || '#2962ff';

    const fillBtn = document.getElementById('ctxBtnFillColor');
    const fillSwatch = document.getElementById('ctxFillColorSwatch');
    const supportsFill = ['box', 'circle', 'channel', 'fibonacci', 'fib_ext'].includes(d.tool);
    if (fillBtn) {
      fillBtn.style.display = supportsFill ? 'inline-flex' : 'none';
      if (fillSwatch) {
        fillSwatch.style.background = this.hexToRgba(d.fillColor || d.color || '#2962ff', d.fillOpacity != null ? d.fillOpacity : 18);
      }
    }

    const thickLabel = document.getElementById('ctxThicknessLabel');
    if (thickLabel) thickLabel.innerText = `${d.lineWidth || 2}px`;

    const patPreview = document.getElementById('ctxPatternPreview');
    if (patPreview) {
      patPreview.innerText = d.lineStyle === 'dashed' ? '‒ ‒' : (d.lineStyle === 'dotted' ? '••••' : '━━');
    }

    const lockIcon = document.getElementById('ctxLockIcon');
    if (lockIcon) {
      lockIcon.innerHTML = d.isLocked
        ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>'
        : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 9.9-1"></path></svg>';
    }

    // تموضع الشريط العائم فوق الرسم دون الخروج من الحاوية على الكمبيوتر والموبايل
    const wrapper = document.getElementById('customChartWrapper');
    const wrapW = wrapper ? wrapper.clientWidth : window.innerWidth;
    const barW = bar.offsetWidth || 260;
    const clampX = Math.max(8, Math.min(x - (barW / 2), wrapW - barW - 8));
    const clampY = Math.max(42, Math.min(y, (wrapper ? wrapper.clientHeight : 400) - 48));

    bar.style.left = `${clampX}px`;
    bar.style.top = `${clampY}px`;
  },

  hideContextBar() {
    const bar = document.getElementById('chartDrawingContextBar');
    if (bar) bar.classList.add('hidden');
    const moreMenu = document.getElementById('tvCtxMoreMenu');
    if (moreMenu) moreMenu.classList.add('hidden');
    this.closeColorPicker();
  },

  initContextBar() {
    const bar = document.getElementById('chartDrawingContextBar');
    const handle = document.getElementById('ctxDragHandle');
    if (!bar || !handle || bar._isDragInit) return;
    bar._isDragInit = true;

    let isDragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    const onMouseDown = (e) => {
      isDragging = true;
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;
      startX = clientX;
      startY = clientY;
      origLeft = parseInt(bar.style.left, 10) || 100;
      origTop = parseInt(bar.style.top, 10) || 50;
      e.preventDefault();
    };

    const onMouseMove = (e) => {
      if (!isDragging) return;
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;
      const dx = clientX - startX;
      const dy = clientY - startY;
      bar.style.left = `${origLeft + dx}px`;
      bar.style.top = `${origTop + dy}px`;
    };

    const onMouseUp = () => { isDragging = false; };

    handle.addEventListener('mousedown', onMouseDown);
    handle.addEventListener('touchstart', onMouseDown, { passive: false });
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('touchmove', onMouseMove, { passive: true });
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('touchend', onMouseUp);
  },

  cycleDrawingThickness() {
    if (!this.selectedDrawing) return;
    const thicks = [1, 2, 3, 4];
    const cur = this.selectedDrawing.lineWidth || 2;
    const next = thicks[(thicks.indexOf(cur) + 1) % thicks.length];
    this.saveStateForUndo();
    this.selectedDrawing.lineWidth = next;
    const lbl = document.getElementById('ctxThicknessLabel');
    if (lbl) lbl.innerText = `${next}px`;
    this.redrawCanvas();
    this.saveDrawings();
  },

  cycleDrawingPattern() {
    if (!this.selectedDrawing) return;
    const patterns = ['solid', 'dashed', 'dotted'];
    const cur = this.selectedDrawing.lineStyle || 'solid';
    const next = patterns[(patterns.indexOf(cur) + 1) % patterns.length];
    this.saveStateForUndo();
    this.selectedDrawing.lineStyle = next;
    const prev = document.getElementById('ctxPatternPreview');
    if (prev) {
      prev.innerText = next === 'dashed' ? '‒ ‒' : (next === 'dotted' ? '••••' : '━━');
    }
    this.redrawCanvas();
    this.saveDrawings();
  },

  promptDrawingText() {
    if (!this.selectedDrawing) return;
    const cur = this.selectedDrawing.text || '';
    const txt = prompt('أدخل نصاً لعرضه على الرسم:', cur);
    if (txt !== null) {
      this.saveStateForUndo();
      this.selectedDrawing.text = txt.trim();
      this.redrawCanvas();
      this.saveDrawings();
    }
  },

  toggleDrawingLock() {
    if (!this.selectedDrawing) return;
    this.selectedDrawing.isLocked = !this.selectedDrawing.isLocked;
    const lockIcon = document.getElementById('ctxLockIcon');
    if (lockIcon) {
      lockIcon.innerHTML = this.selectedDrawing.isLocked
        ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>'
        : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 9.9-1"></path></svg>';
    }
    this.saveDrawings();
  },

  deleteSelectedDrawing() {
    if (!this.selectedDrawing) return;
    this.saveStateForUndo();
    this.drawings = this.drawings.filter(d => d !== this.selectedDrawing);
    this.selectedDrawing = null;
    this.hideContextBar();
    this.redrawCanvas();
    this.saveDrawings();
  },

  cloneSelectedDrawing() {
    if (!this.selectedDrawing) return;
    const moreMenu = document.getElementById('tvCtxMoreMenu');
    if (moreMenu) moreMenu.classList.add('hidden');
    const d = this.selectedDrawing;
    this.saveStateForUndo();
    const cloned = JSON.parse(JSON.stringify(d));
    cloned.id = Date.now();
    if (cloned.p1 && cloned.p1.price) cloned.p1.price *= 1.01;
    if (cloned.p2 && cloned.p2.price) cloned.p2.price *= 1.01;
    this.drawings.push(cloned);
    this.selectedDrawing = cloned;
    this.redrawCanvas();
    this.saveDrawings();
  },

  saveStateForUndo() {
    this.drawingHistory.push(JSON.stringify(this.drawings));
    if (this.drawingHistory.length > 30) this.drawingHistory.shift();
    this.drawingRedoHistory = [];
  },

  undoDrawing() {
    if (!this.drawingHistory.length) return;
    this.drawingRedoHistory.push(JSON.stringify(this.drawings));
    const prev = this.drawingHistory.pop();
    this.drawings = JSON.parse(prev);
    this.selectedDrawing = null;
    this.hideContextBar();
    this.redrawCanvas();
    this.saveDrawings();
  },

  redoDrawing() {
    if (!this.drawingRedoHistory.length) return;
    this.drawingHistory.push(JSON.stringify(this.drawings));
    const next = this.drawingRedoHistory.pop();
    this.drawings = JSON.parse(next);
    this.selectedDrawing = null;
    this.hideContextBar();
    this.redrawCanvas();
    this.saveDrawings();
  },

  // ========================================================
  // نافذة اختيار اللون والشفافية المنبثقة (TradingView 10x8 Palette with 0-100% Opacity)
  // ========================================================
  initColorPickerPopup() {
    const TV_PALETTE = [
      // Row 1: Grayscale (10 items)
      '#000000', '#131722', '#1e222d', '#2a2e39', '#363a45', '#50535e', '#787b86', '#b2b5be', '#d1d4dc', '#ffffff',
      // Row 2: Pure Vibrant Hues (10 items)
      '#e91e63', '#9c27b0', '#673ab7', '#2962ff', '#00b0ff', '#00bfa5', '#00c853', '#ffd600', '#ff6d00', '#d50000',
      // Row 3: Bright Tints
      '#f06292', '#ba68c8', '#9575cd', '#448aff', '#40c4ff', '#1de9b6', '#69f0ae', '#ffff00', '#ff9e80', '#ff5252',
      // Row 4: Pastel / Light Tints
      '#f8bbd0', '#e1bee7', '#d1c4e9', '#82b1ff', '#80d8ff', '#a7ffeb', '#b9f6ca', '#ffff8d', '#ffd180', '#ff8a80',
      // Row 5: Deep Shades
      '#c2185b', '#7b1fa2', '#512da8', '#1d4ed8', '#0288d1', '#00897b', '#2e7d32', '#f57f17', '#e65100', '#b71c1c',
      // Row 6: Dark Tones
      '#880e4f', '#4a148c', '#311b92', '#1e3a8a', '#01579b', '#004d40', '#1b5e20', '#e65100', '#bf360c', '#7f1d1d',
      // Row 7: Muted / Earthy
      '#fce4ec', '#f3e5f5', '#ede7f6', '#dbeafe', '#e0f2fe', '#e0f2f1', '#e8f5e9', '#fffde7', '#fff3e0', '#fee2e2',
      // Row 8: Soft Low-contrast
      '#4c1d95', '#581c87', '#3b0764', '#172554', '#082f49', '#042f2e', '#052e16', '#713f12', '#7c2d12', '#450a0a'
    ];

    ['tvCpSwatchesGrid', 'tvModalSwatchesGrid'].forEach(id => {
      const grid = document.getElementById(id);
      if (!grid || grid._isInit) return;
      grid._isInit = true;
      grid.innerHTML = TV_PALETTE.map(c => `
        <div class="tv-cp-swatch" style="background:${c};" data-color="${c}" onclick="CustomChartEngine.selectColorSwatch('${c}')"></div>
      `).join('');
    });
  },

  toggleContextColorPicker(event, target = 'stroke') {
    if (event) event.stopPropagation();
    const popup = document.getElementById('tvColorPickerPopup');
    if (!popup) return;

    if (!popup.classList.contains('hidden') && this.activeColorPickerTarget === target) {
      this.closeColorPicker();
      return;
    }

    this.initColorPickerPopup();
    this.activeColorPickerTarget = target;
    popup.classList.remove('hidden');

    const d = this.selectedDrawing;
    const curColor = d ? (target === 'fill' ? (d.fillColor || d.color || '#2962ff') : (d.color || '#2962ff')) : '#2962ff';
    const curOpacity = d ? (target === 'fill' ? (d.fillOpacity != null ? d.fillOpacity : 18) : (d.opacity != null ? d.opacity : 100)) : 100;

    this.selectColorSwatch(curColor, false);
    this.updateOpacityValue(curOpacity);

    // تموضع النافذة المنبثقة داخل حدود الشاشة تماماً تحت أو فوق الزر المضغوط دون أي قص
    const btn = target === 'fill' ? document.getElementById('ctxBtnFillColor') : document.getElementById('ctxBtnColor');
    if (btn) {
      const rect = btn.getBoundingClientRect();
      const popupW = popup.offsetWidth || 270;
      const popupH = popup.offsetHeight || 360;
      const leftPos = Math.max(10, Math.min(rect.left - 60, window.innerWidth - popupW - 12));
      let topPos = rect.bottom + 8;
      if (topPos + popupH > window.innerHeight - 12) {
        topPos = Math.max(10, rect.top - popupH - 8);
      }
      popup.style.left = `${Math.round(leftPos)}px`;
      popup.style.top = `${Math.round(topPos)}px`;
    }
  },

  closeColorPicker() {
    const popup = document.getElementById('tvColorPickerPopup');
    if (popup) popup.classList.add('hidden');
    this.activeColorPickerTarget = null;
  },

  selectColorSwatch(hex, applyToDrawing = true) {
    document.querySelectorAll('.tv-cp-swatch').forEach(s => {
      s.classList.toggle('active', s.getAttribute('data-color') === hex);
    });

    ['tvCpOpacitySlider', 'tvModalOpacitySlider'].forEach(id => {
      const slider = document.getElementById(id);
      if (slider) {
        slider.style.background = `linear-gradient(to right, transparent, ${hex})`;
      }
    });

    if (!applyToDrawing) return;

    const slider = document.getElementById('tvCpOpacitySlider') || document.getElementById('tvModalOpacitySlider');
    const opacity = slider ? parseInt(slider.value, 10) : 100;

    if (this.selectedDrawing) {
      this.saveStateForUndo();
      if (this.activeColorPickerTarget === 'fill') {
        this.selectedDrawing.fillColor = hex;
        this.selectedDrawing.fillOpacity = opacity;
        const fillSwatch = document.getElementById('ctxFillColorSwatch');
        if (fillSwatch) fillSwatch.style.background = this.hexToRgba(hex, opacity);
      } else {
        this.selectedDrawing.color = hex;
        this.selectedDrawing.opacity = opacity;
        const lineSwatch = document.getElementById('ctxLineColorSwatch');
        if (lineSwatch) lineSwatch.style.background = hex;
      }
      this.redrawCanvas();
      this.saveDrawings();
    }
  },

  onOpacitySliderChange(val) {
    this.updateOpacityValue(parseInt(val, 10));
  },

  onModalOpacitySliderChange(val) {
    this.updateOpacityValue(parseInt(val, 10));
  },

  updateOpacityValue(opacity) {
    ['tvCpOpacityVal', 'tvModalOpacityVal'].forEach(id => {
      const badge = document.getElementById(id);
      if (badge) badge.innerText = `%${opacity}`;
    });
    ['tvCpOpacitySlider', 'tvModalOpacitySlider'].forEach(id => {
      const slider = document.getElementById(id);
      if (slider && Number(slider.value) !== opacity) slider.value = opacity;
    });

    if (this.selectedDrawing) {
      if (this.activeColorPickerTarget === 'fill') {
        this.selectedDrawing.fillOpacity = opacity;
        const fillSwatch = document.getElementById('ctxFillColorSwatch');
        if (fillSwatch) fillSwatch.style.background = this.hexToRgba(this.selectedDrawing.fillColor || this.selectedDrawing.color || '#2962ff', opacity);
      } else {
        this.selectedDrawing.opacity = opacity;
      }
      this.redrawCanvas();
      this.saveDrawings();
    }
  },

  promptCustomColor() {
    const cur = (this.selectedDrawing && this.selectedDrawing.color) ? this.selectedDrawing.color : '#2962ff';
    const c = prompt('أدخل كود اللون السداسي (Hex Code):', cur);
    if (c && /^#([0-9a-fA-F]{3}){1,2}$/.test(c.trim())) {
      this.selectColorSwatch(c.trim());
    }
  },

  setThicknessFromPicker(thick) {
    document.querySelectorAll('.tv-cp-thick-btn').forEach(b => {
      b.classList.toggle('active', parseInt(b.getAttribute('data-thick'), 10) === thick);
    });
    if (this.selectedDrawing) {
      this.saveStateForUndo();
      this.selectedDrawing.lineWidth = thick;
      const lbl = document.getElementById('ctxThicknessLabel');
      if (lbl) lbl.innerText = `${thick}px`;
      this.redrawCanvas();
      this.saveDrawings();
    }
  },

  setPatternFromPicker(pattern) {
    document.querySelectorAll('.tv-cp-pattern-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-pattern') === pattern);
    });
    if (this.selectedDrawing) {
      this.saveStateForUndo();
      this.selectedDrawing.lineStyle = pattern;
      const prev = document.getElementById('ctxPatternPreview');
      if (prev) {
        prev.innerText = pattern === 'dashed' ? '‒ ‒' : (pattern === 'dotted' ? '••••' : '━━');
      }
      this.redrawCanvas();
      this.saveDrawings();
    }
  },

  toggleContextMoreMenu(e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById('tvCtxMoreMenu');
    if (!menu) return;
    menu.classList.toggle('hidden');
    if (!menu.classList.contains('hidden')) {
      const clampMenu = () => {
        if (menu.classList.contains('hidden')) return;
        menu.style.transform = '';
        const rect = menu.getBoundingClientRect();
        const boxW = Math.max(rect.width, menu.offsetWidth || 0);
        const boxH = Math.max(rect.height, menu.offsetHeight || 0);
        const rightEdge = rect.left + boxW;
        const bottomEdge = rect.top + boxH;
        let dx = 0;
        let dy = 0;
        if (rect.left < 8) dx = 8 - rect.left;
        else if (rightEdge > window.innerWidth - 8) dx = (window.innerWidth - 8) - rightEdge;
        if (rect.top < 8) dy = 8 - rect.top;
        else if (bottomEdge > window.innerHeight - 8) dy = (window.innerHeight - 8) - bottomEdge;
        if (dx !== 0 || dy !== 0) {
          menu.style.transform = `translate(${Math.round(dx)}px, ${Math.round(dy)}px)`;
        }
      };
      clampMenu();
      requestAnimationFrame(clampMenu);
      setTimeout(clampMenu, 220);
    }
  },

  bringSelectedDrawingToFront() {
    if (!this.selectedDrawing) return;
    this.saveStateForUndo();
    const idx = this.drawings.indexOf(this.selectedDrawing);
    if (idx > -1 && idx < this.drawings.length - 1) {
      this.drawings.splice(idx, 1);
      this.drawings.push(this.selectedDrawing);
      this.redrawCanvas();
      this.saveDrawings();
    }
    const menu = document.getElementById('tvCtxMoreMenu');
    if (menu) menu.classList.add('hidden');
  },

  sendSelectedDrawingToBack() {
    if (!this.selectedDrawing) return;
    this.saveStateForUndo();
    const idx = this.drawings.indexOf(this.selectedDrawing);
    if (idx > 0) {
      this.drawings.splice(idx, 1);
      this.drawings.unshift(this.selectedDrawing);
      this.redrawCanvas();
      this.saveDrawings();
    }
    const menu = document.getElementById('tvCtxMoreMenu');
    if (menu) menu.classList.add('hidden');
  },

  // ========================================================
  // نافذة إعدادات الرسم المتقدمة ذات التبويبات (TradingView Settings Modal)
  // ========================================================
  openDrawingSettingsModal() {
    if (!this.selectedDrawing) return;
    const modal = document.getElementById('tvDrawingSettingsModal');
    if (!modal) return;

    this.hideContextBar();
    this.initColorPickerPopup();
    modal.classList.remove('hidden');

    const d = this.selectedDrawing;
    this.selectColorSwatch(d.color || '#2962ff', false);
    this.updateOpacityValue(d.opacity != null ? d.opacity : 100);

    const titleEl = document.getElementById('tvDrawingSettingsTitle');
    const toolTitles = {
      trendline: 'إعدادات خط الاتجاه (Trendline)',
      ray: 'إعدادات الشعاع (Ray)',
      hline: 'إعدادات الخط الأفقي (Horizontal Line)',
      vline: 'إعدادات الخط الرأسي (Vertical Line)',
      fibonacci: 'إعدادات ارتداد فيبوناتشي (Fibonacci Retracement)',
      fib_ext: 'إعدادات امتداد فيبوناتشي (Fibonacci Extension)',
      box: 'إعدادات المستطيل / منطقة الدعم والمقاومة (Rectangle)',
      channel: 'إعدادات القناة السعرية المتوازية (Parallel Channel)',
      circle: 'إعدادات الدائرة (Circle)',
      measure: 'إعدادات مسطرة القياس (Measure)',
      text: 'إعدادات النص والتسمية (Text Label)'
    };
    if (titleEl) titleEl.innerText = toolTitles[d.tool] || 'إعدادات أداة الرسم';

    // إظهار أو إخفاء تبويب فيبوناتشي حسب نوع الأداة
    const tabBtnFib = document.getElementById('tabBtnFib');
    const isFib = d.tool === 'fibonacci' || d.tool === 'fib_ext';
    if (tabBtnFib) tabBtnFib.style.display = isFib ? 'inline-block' : 'none';

    // إظهار أو إخفاء تبويب النص
    const tabBtnText = document.getElementById('tabBtnText');
    const hasText = Boolean(d.text) || d.tool === 'text' || d.tool === 'box' || d.tool === 'trendline';
    if (tabBtnText) tabBtnText.style.display = hasText ? 'inline-block' : 'none';

    // تعبئة خيارات فيبوناتشي إذا كانت الأداة فيبوناتشي
    if (isFib) {
      this.populateFibSettings(d);
    }

    const extL = document.getElementById('tvSetExtendLeft');
    const extR = document.getElementById('tvSetExtendRight');
    if (extL) extL.checked = Boolean(d.extendLeft);
    if (extR) extR.checked = Boolean(d.extendRight);

    // خيارات الخلفية وإظهار الأسعار
    const fillCheck = document.getElementById('tvSetFillCheck');
    const fillSlider = document.getElementById('tvSetFillOpacitySlider');
    const fillVal = document.getElementById('tvSetFillOpacityVal');
    const fillRow = document.getElementById('tvSetFillRow');
    const fillOpRow = document.getElementById('tvSetFillOpacityRow');
    const supportsFill = ['box', 'circle', 'channel', 'fibonacci', 'fib_ext'].includes(d.tool);
    if (fillRow) fillRow.style.display = supportsFill ? 'flex' : 'none';
    if (fillOpRow) fillOpRow.style.display = supportsFill ? 'flex' : 'none';
    if (fillCheck) fillCheck.checked = d.fillBg !== false;
    if (fillSlider) {
      fillSlider.value = d.fillOpacity != null ? d.fillOpacity : 18;
      if (fillVal) fillVal.innerText = `%${fillSlider.value}`;
    }

    const showPriceCheck = document.getElementById('tvSetShowPrice');
    if (showPriceCheck) showPriceCheck.checked = d.showPrice !== false;

    const txtInput = document.getElementById('tvSetTextInput');
    const txtInputPane = document.getElementById('tvSetTextInputPane');
    if (txtInput) txtInput.value = d.text || '';
    if (txtInputPane) txtInputPane.value = d.text || '';

    const fontSizeSelect = document.getElementById('tvSetFontSize');
    if (fontSizeSelect && d.fontSize) fontSizeSelect.value = String(d.fontSize);

    const textBoldCheck = document.getElementById('tvSetTextBold');
    if (textBoldCheck) textBoldCheck.checked = Boolean(d.textBold);

    const p1Input = document.getElementById('tvSetPrice1');
    const p2Input = document.getElementById('tvSetPrice2');
    if (p1Input) p1Input.value = d.p1 && d.p1.price ? Number(d.p1.price).toFixed(2) : '';
    if (p2Input) p2Input.value = d.p2 && d.p2.price ? Number(d.p2.price).toFixed(2) : '';

    // تعبئة فريمات الظهور (Visibility)
    ['1m', '5m', '15m', '1h', 'D', 'W'].forEach(tf => {
      const cb = document.getElementById(`vis${tf}`);
      if (cb) {
        cb.checked = !d.visibility || d.visibility[tf] !== false;
      }
    });

    this.switchSettingsTab(isFib ? 'fib' : 'style');
  },

  populateFibSettings(d) {
    const rowsCont = document.getElementById('tvFibLevelsRows');
    const fillBgCheck = document.getElementById('tvFibFillBg');
    const extLinesCheck = document.getElementById('tvFibExtendLines');

    if (fillBgCheck) fillBgCheck.checked = d.fibFillBg !== false;
    if (extLinesCheck) extLinesCheck.checked = Boolean(d.fibExtendLines || d.extendRight);

    if (!rowsCont) return;

    const isExt = d.tool === 'fib_ext';
    const defaultRetracement = [
      { lvl: 0.0, label: '0.0', color: '#787b86', enabled: true },
      { lvl: 0.236, label: '0.236', color: '#f23645', enabled: true },
      { lvl: 0.382, label: '0.382', color: '#ff9800', enabled: true },
      { lvl: 0.5, label: '0.5', color: '#4caf50', enabled: true },
      { lvl: 0.618, label: '0.618', color: '#089981', enabled: true },
      { lvl: 0.786, label: '0.786', color: '#00bcd4', enabled: true },
      { lvl: 1.0, label: '1.0', color: '#787b86', enabled: true },
      { lvl: 1.618, label: '1.618', color: '#2962ff', enabled: true },
      { lvl: 2.618, label: '2.618', color: '#9c27b0', enabled: true }
    ];
    const defaultExtension = [
      { lvl: 0.0, label: '0.0', color: '#787b86', enabled: true },
      { lvl: 0.236, label: '0.236', color: '#f23645', enabled: true },
      { lvl: 0.382, label: '0.382', color: '#ff9800', enabled: true },
      { lvl: 0.5, label: '0.5', color: '#4caf50', enabled: true },
      { lvl: 0.618, label: '0.618', color: '#089981', enabled: true },
      { lvl: 0.786, label: '0.786', color: '#00bcd4', enabled: true },
      { lvl: 1.0, label: '1.0', color: '#787b86', enabled: true },
      { lvl: 1.272, label: '1.272', color: '#a855f7', enabled: true },
      { lvl: 1.414, label: '1.414', color: '#06b6d4', enabled: true },
      { lvl: 1.618, label: '1.618', color: '#2962ff', enabled: true },
      { lvl: 2.0, label: '2.0', color: '#eab308', enabled: true },
      { lvl: 2.618, label: '2.618', color: '#9c27b0', enabled: true }
    ];

    if (!d.fibLevels || !d.fibLevels.length) {
      d.fibLevels = JSON.parse(JSON.stringify(isExt ? defaultExtension : defaultRetracement));
    }

    rowsCont.innerHTML = d.fibLevels.map((item, idx) => `
      <div class="tv-fib-level-row">
        <div class="tv-fib-right-group">
          <input type="checkbox" ${item.enabled !== false ? 'checked' : ''} id="fibCheck_${idx}" onchange="CustomChartEngine.onFibCheckChange(${idx}, this.checked)" title="تفعيل / تعطيل المستوى">
          <input type="color" value="${item.color}" class="tv-fib-color-box" id="fibColor_${idx}" onchange="CustomChartEngine.onFibColorChange(${idx}, this.value)" title="تغيير لون الخط">
          <input type="number" step="0.001" value="${item.lvl}" class="tv-fib-val-input" id="fibInput_${idx}" oninput="CustomChartEngine.onFibLevelValueChange(${idx}, this.value)" title="تعديل نسبة فيبوناتشي">
        </div>
        <div style="display:flex;align-items:center;gap:5px;">
          <span class="tv-fib-pct-badge" id="fibBadge_${idx}">${(item.lvl * 100).toFixed(1)}%</span>
          <button type="button" class="tv-fib-del-btn" onclick="CustomChartEngine.removeFibLevel(${idx})" title="حذف هذا المستوى">✕</button>
        </div>
      </div>
    `).join('');
  },

  onFibLevelValueChange(idx, val) {
    if (!this.selectedDrawing || !this.selectedDrawing.fibLevels || !this.selectedDrawing.fibLevels[idx]) return;
    const num = parseFloat(val);
    if (isNaN(num)) return;
    this.selectedDrawing.fibLevels[idx].lvl = num;
    this.selectedDrawing.fibLevels[idx].label = String(num);

    const badge = document.getElementById(`fibBadge_${idx}`);
    if (badge) badge.innerText = `${(num * 100).toFixed(1)}%`;

    this.redrawCanvas();
  },

  addFibLevel() {
    if (!this.selectedDrawing) return;
    if (!this.selectedDrawing.fibLevels) this.selectedDrawing.fibLevels = [];
    const colors = ['#089981', '#2962ff', '#f23645', '#ff9800', '#9c27b0', '#00bcd4', '#eab308'];
    const randomColor = colors[this.selectedDrawing.fibLevels.length % colors.length];

    const existing = new Set(this.selectedDrawing.fibLevels.map(item => Number(item.lvl)));
    const candidates = [0.705, 0.886, 1.13, 1.272, 1.414, 0.65, 0.75, 3.618];
    const newLvl = candidates.find(c => !existing.has(c)) || (this.selectedDrawing.fibLevels.length ? Number((this.selectedDrawing.fibLevels[this.selectedDrawing.fibLevels.length - 1].lvl + 0.5).toFixed(3)) : 0.5);

    this.selectedDrawing.fibLevels.push({
      lvl: newLvl,
      label: String(newLvl),
      color: randomColor,
      enabled: true
    });
    this.selectedDrawing.fibLevels.sort((a, b) => a.lvl - b.lvl);
    this.populateFibSettings(this.selectedDrawing);
    this.redrawCanvas();
  },

  removeFibLevel(idx) {
    if (!this.selectedDrawing || !this.selectedDrawing.fibLevels || !this.selectedDrawing.fibLevels[idx]) return;
    if (this.selectedDrawing.fibLevels.length <= 1) return;
    this.selectedDrawing.fibLevels.splice(idx, 1);
    this.populateFibSettings(this.selectedDrawing);
    this.redrawCanvas();
  },

  onFibColorChange(idx, color) {
    if (this.selectedDrawing && this.selectedDrawing.fibLevels && this.selectedDrawing.fibLevels[idx]) {
      this.selectedDrawing.fibLevels[idx].color = color;
      this.redrawCanvas();
    }
  },

  onFibCheckChange(idx, enabled) {
    if (this.selectedDrawing && this.selectedDrawing.fibLevels && this.selectedDrawing.fibLevels[idx]) {
      this.selectedDrawing.fibLevels[idx].enabled = enabled;
      this.redrawCanvas();
    }
  },

  closeDrawingSettingsModal() {
    const modal = document.getElementById('tvDrawingSettingsModal');
    if (modal) modal.classList.add('hidden');
    this.closeColorPicker();
  },

  switchSettingsTab(tabName) {
    document.querySelectorAll('.tv-tab-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-tab') === tabName);
    });
    document.querySelectorAll('.tv-tab-pane').forEach(p => {
      p.classList.remove('active');
    });
    const targetPane = document.getElementById(`pane${tabName.charAt(0).toUpperCase() + tabName.slice(1)}`);
    if (targetPane) targetPane.classList.add('active');
  },

  applyDrawingSettings() {
    if (!this.selectedDrawing) {
      this.closeDrawingSettingsModal();
      return;
    }
    this.saveStateForUndo();
    const d = this.selectedDrawing;

    const extL = document.getElementById('tvSetExtendLeft');
    const extR = document.getElementById('tvSetExtendRight');
    if (extL) d.extendLeft = extL.checked;
    if (extR) d.extendRight = extR.checked;

    const fillCheck = document.getElementById('tvSetFillCheck');
    const fillSlider = document.getElementById('tvSetFillOpacitySlider');
    if (fillCheck) d.fillBg = fillCheck.checked;
    if (fillSlider) d.fillOpacity = parseInt(fillSlider.value, 10);

    const showPriceCheck = document.getElementById('tvSetShowPrice');
    if (showPriceCheck) d.showPrice = showPriceCheck.checked;

    const txtInput = document.getElementById('tvSetTextInput');
    const txtInputPane = document.getElementById('tvSetTextInputPane');
    const textVal = (txtInputPane && txtInputPane.value) ? txtInputPane.value.trim() : (txtInput ? txtInput.value.trim() : '');
    d.text = textVal;

    const fontSizeSelect = document.getElementById('tvSetFontSize');
    if (fontSizeSelect) d.fontSize = parseInt(fontSizeSelect.value, 10);

    const textBoldCheck = document.getElementById('tvSetTextBold');
    if (textBoldCheck) d.textBold = textBoldCheck.checked;

    const fillBgCheck = document.getElementById('tvFibFillBg');
    if (fillBgCheck) d.fibFillBg = fillBgCheck.checked;

    const extLinesCheck = document.getElementById('tvFibExtendLines');
    if (extLinesCheck) d.fibExtendLines = extLinesCheck.checked;

    // حفظ مستويات ونسب فيبوناتشي المعدلة
    if (d.fibLevels && Array.isArray(d.fibLevels)) {
      d.fibLevels.forEach((item, idx) => {
        const inp = document.getElementById(`fibInput_${idx}`);
        if (inp && inp.value) {
          const val = parseFloat(inp.value);
          if (!isNaN(val)) {
            item.lvl = val;
            item.label = String(val);
          }
        }
        const chk = document.getElementById(`fibCheck_${idx}`);
        if (chk) item.enabled = chk.checked;
        const col = document.getElementById(`fibColor_${idx}`);
        if (col && col.value) item.color = col.value;
      });
      d.fibLevels.sort((a, b) => a.lvl - b.lvl);
    }

    const p1Input = document.getElementById('tvSetPrice1');
    const p2Input = document.getElementById('tvSetPrice2');
    if (p1Input && p1Input.value) d.p1.price = parseFloat(p1Input.value);
    if (p2Input && p2Input.value) d.p2.price = parseFloat(p2Input.value);

    // حفظ خيارات الظهور حسب الفريمات الزمنية
    d.visibility = {
      '1m': document.getElementById('vis1m') ? document.getElementById('vis1m').checked : true,
      '5m': document.getElementById('vis5m') ? document.getElementById('vis5m').checked : true,
      '15m': document.getElementById('vis15m') ? document.getElementById('vis15m').checked : true,
      '1h': document.getElementById('vis1h') ? document.getElementById('vis1h').checked : true,
      'D': document.getElementById('visD') ? document.getElementById('visD').checked : true,
      'W': document.getElementById('visW') ? document.getElementById('visW').checked : true
    };

    this.redrawCanvas();
    this.saveDrawings();
    this.closeDrawingSettingsModal();
  },

  // ========================================================
  // التنبيهات المباشرة باللمس / النقر (+) وإدارتها وحذفها
  // ========================================================
  updatePriceScalePlus(y) {
    const plusBtn = document.getElementById('chartScalePlusBadge');
    const activeSeries = this.getActiveMainSeries();
    if (!plusBtn || !activeSeries) return;

    if (this._plusHideTimeout) {
      clearTimeout(this._plusHideTimeout);
      this._plusHideTimeout = null;
    }

    plusBtn.style.top = `${y - 11}px`;
    plusBtn.classList.remove('hidden');

    if (!plusBtn._hasHoverBound) {
      plusBtn._hasHoverBound = true;
      plusBtn.addEventListener('mouseenter', () => {
        this._isHoveringPlusBadge = true;
        if (this._plusHideTimeout) clearTimeout(this._plusHideTimeout);
      });
      plusBtn.addEventListener('mouseleave', () => {
        this._isHoveringPlusBadge = false;
        this.hidePriceScalePlus();
      });
    }

    plusBtn.onclick = (e) => {
      e.stopPropagation();
      const s = this.getActiveMainSeries();
      const price = s ? s.coordinateToPrice(y) : 0;
      if (price && price > 0) {
        this.openQuickAlertBubble(price, y);
      }
    };
  },

  hidePriceScalePlus() {
    if (this._isHoveringPlusBadge) return;
    if (this._plusHideTimeout) clearTimeout(this._plusHideTimeout);
    this._plusHideTimeout = setTimeout(() => {
      if (!this._isHoveringPlusBadge) {
        const plusBtn = document.getElementById('chartScalePlusBadge');
        if (plusBtn) plusBtn.classList.add('hidden');
      }
    }, 900);
  },


  // إدارة قوائم الهيدر المنسدلة المدمجة (Hover للكمبيوتر / Click & Touch للموبايل)
  initHeaderDropdowns() {
    const isFinePointer = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

    // 1. قائمة الفريم الزمني
    const tfWrap = document.getElementById('tvTfDropdownWrap');
    const tfMenu = document.getElementById('tvTfDropdownMenu');
    if (tfWrap && tfMenu && !tfWrap._hasHoverBound && isFinePointer) {
      tfWrap._hasHoverBound = true;
      tfWrap.addEventListener('mouseenter', () => tfMenu.classList.remove('hidden'));
      tfWrap.addEventListener('mouseleave', () => {
        if (!tfMenu.classList.contains('force-open')) tfMenu.classList.add('hidden');
      });
    }

    // 2. قائمة نوع الشموع
    const cndWrap = document.getElementById('tvCandleDropdownWrap');
    const cndMenu = document.getElementById('tvCandleDropdownMenu');
    if (cndWrap && cndMenu && !cndWrap._hasHoverBound && isFinePointer) {
      cndWrap._hasHoverBound = true;
      cndWrap.addEventListener('mouseenter', () => cndMenu.classList.remove('hidden'));
      cndWrap.addEventListener('mouseleave', () => {
        if (!cndMenu.classList.contains('force-open')) cndMenu.classList.add('hidden');
      });
    }

    if (!window._tvHeaderDropdownClickBound) {
      window._tvHeaderDropdownClickBound = true;
      window.addEventListener('click', (e) => {
        if (tfWrap && tfMenu && !tfWrap.contains(e.target)) {
          tfMenu.classList.add('hidden');
          tfMenu.classList.remove('force-open');
        }
        if (cndWrap && cndMenu && !cndWrap.contains(e.target)) {
          cndMenu.classList.add('hidden');
          cndMenu.classList.remove('force-open');
        }
      });
    }
  },

  // إدارة قائمة الفريم الزمني المنسدلة المدمجة (TradingView-style Interval Dropdown)
  setTimeframeLabel(tf) {
    this.activeInterval = tf;
    const lbl = document.getElementById('tvCurrentTfLabel');
    const tfMap = {
      'SESSION': 'تريند الجلسة',
      '1': '1د',
      '5': '5د',
      '15': '15د',
      '60': '1س',
      'D': 'يومي',
      'W': 'أسبوعي',
      'M': 'شهري',
      '1M': 'شهري'
    };
    if (lbl) lbl.innerText = tfMap[tf] || tf;

    document.querySelectorAll('#tvTfDropdownMenu .tv-tf-menu-item').forEach(el => {
      const dataTf = el.getAttribute('data-tf');
      const isMatch = (dataTf === tf) || (tf === 'M' && dataTf === '1M') || (tf === '1M' && dataTf === 'M');
      el.classList.toggle('active', isMatch);
    });
    this.updateWatermark(this.currentSymbol);
    this.closeTfMenu();
  },

  closeTfMenu() {
    const menu = document.getElementById('tvTfDropdownMenu');
    if (menu) {
      menu.classList.add('hidden');
      menu.classList.remove('force-open');
      menu.style.position = '';
      menu.style.top = '';
      menu.style.right = '';
      menu.style.left = '';
    }
  },

  _positionAlertBubble(bubble, y) {
    if (!bubble) return;
    const isMob = typeof window !== 'undefined' && window.innerWidth <= 768;
    const mainEl = typeof document !== 'undefined' ? document.getElementById('lwMainChart') : null;
    if (typeof document !== 'undefined' && document.body && bubble.parentElement !== document.body) {
      document.body.appendChild(bubble);
    }
    if (isMob) {
      bubble.classList.add('is-mobile-sheet');
      bubble.style.position = '';
      bubble.style.top = '';
      bubble.style.left = '';
      bubble.style.right = '';
      bubble.style.bottom = '';
    } else {
      bubble.classList.remove('is-mobile-sheet');
      const rect = mainEl ? mainEl.getBoundingClientRect() : { top: 80, right: window.innerWidth - 20, height: 380 };
      const hostTop = rect.top || 80;
      const hostH = rect.height || (mainEl && mainEl.clientHeight) || 380;
      const clampBubblePos = () => {
        const bh = bubble.offsetHeight || 135;
        const clampedLocalTop = Math.max(12, Math.min(Math.max(12, hostH - bh - 12), Number(y || 25) - 25));
        bubble.style.position = 'fixed';
        bubble.style.top = `${Math.round(hostTop + clampedLocalTop)}px`;
        bubble.style.right = `${Math.max(16, Math.round((typeof window !== 'undefined' ? window.innerWidth : 1280) - (rect.right || 1260) + 78))}px`;
        bubble.style.left = 'auto';
        bubble.style.bottom = 'auto';
        bubble.style.zIndex = '20100';
      };
      clampBubblePos();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(clampBubblePos);
      }
    }
  },

  openQuickAlertBubble(price, y) {
    const bubble = document.getElementById('tvAlertQuickBubble');
    if (!bubble) return;

    this.pendingAlertPrice = price;
    const sym = this.currentSymbol;
    const title = document.getElementById('tvAlertTitleText');
    if (title) title.innerText = `${sym} عند ${this.formatChartPrice(price, sym, true)} ${this.isEgxIndexSymbol(sym) ? 'نقطة' : 'ج.م'}`;

    const step1 = document.getElementById('tvAlertBubbleStep1');
    const step2 = document.getElementById('tvAlertBubbleStep2');
    if (step1) step1.classList.remove('hidden');
    if (step2) step2.classList.add('hidden');

    bubble.classList.remove('hidden');
    this._positionAlertBubble(bubble, y);
  },

  proceedToAlertSetup() {
    const step1 = document.getElementById('tvAlertBubbleStep1');
    const step2 = document.getElementById('tvAlertBubbleStep2');
    if (step1) step1.classList.add('hidden');
    if (step2) step2.classList.remove('hidden');

    const bubble = document.getElementById('tvAlertQuickBubble');
    if (bubble) {
      const curTop = parseFloat(bubble.style.top) || 60;
      this._positionAlertBubble(bubble, curTop + 25);
    }

    const sym = this.currentSymbol;
    const price = this.pendingAlertPrice || 0;
    const confirmText = document.getElementById('tvAlertConfirmText');
    if (confirmText) confirmText.innerText = `إنشاء تنبيه سعر لـ ${sym} عند ${this.formatChartPrice(price, sym, true)} ${this.isEgxIndexSymbol(sym) ? 'نقطة' : 'ج.م'}؟`;

    const input = document.getElementById('tvAlertCustomPriceInput');
    if (input) {
      input.value = this.formatChartPrice(price, sym, false);
      setTimeout(() => {
        input.focus();
        input.select();
      }, 50);
    }
  },

  selectAlertType(type) {
    this.selectedAlertType = type;
    const btnOnce = document.getElementById('tvTypeOnce');
    const btnRecur = document.getElementById('tvTypeRecur');
    if (btnOnce) btnOnce.classList.toggle('active', type === 'once');
    if (btnRecur) btnRecur.classList.toggle('active', type === 'recur');
  },

  executeCreateAlert() {
    const input = document.getElementById('tvAlertCustomPriceInput');
    const customP = input ? parseFloat(input.value) : null;
    const price = (customP && !isNaN(customP) && customP > 0) ? customP : this.pendingAlertPrice;

    if (!price) {
      this.closeAlertBubble();
      return;
    }
    const sym = this.currentSymbol;
    const isRecurring = this.selectedAlertType === 'recur';

    if (typeof addTargetAlertDirectly === 'function') {
      addTargetAlertDirectly(sym, price, isRecurring);
    } else {
      const activeSeries = this.getActiveMainSeries();
      if (activeSeries) {
        const line = activeSeries.createPriceLine({
          price: price,
          color: 'rgba(245, 158, 11, 0.72)',
          lineWidth: 1,
          lineStyle: LightweightCharts.LineStyle.Dotted,
          axisLabelVisible: false,
          title: '⚠️',
          axisLabelColor: '#ea580c',
          axisLabelTextColor: '#ffffff'
        });
        this.alertLines.push({ price, line, series: activeSeries, recurring: isRecurring });
      }
    }

    this.closeAlertBubble();
  },

  closeAlertBubble() {
    const bubble = document.getElementById('tvAlertQuickBubble');
    if (bubble) bubble.classList.add('hidden');
    this.pendingAlertPrice = null;
  },

  showDeleteAlertBubble(alertObj, y) {
    const bubble = document.getElementById('tvAlertDeleteBubble');
    if (!bubble) return;

    this.pendingDeleteAlert = alertObj;
    const sym = this.currentSymbol;
    const p = alertObj.price != null ? alertObj.price : alertObj;
    const title = document.getElementById('tvAlertDeleteTitle');
    if (title) title.innerText = `حذف تنبيه السعر لـ ${sym} عند ${this.formatChartPrice(p, sym, true)} ${this.isEgxIndexSymbol(sym) ? 'نقطة' : 'ج.م'}؟`;

    bubble.classList.remove('hidden');
    this._positionAlertBubble(bubble, y);
  },

  executeDeleteAlert() {
    if (!this.pendingDeleteAlert) {
      this.closeDeleteAlertBubble();
      return;
    }
    const alertObj = this.pendingDeleteAlert;
    const p = alertObj.price != null ? alertObj.price : alertObj;

    this._removePriceLineSafe(alertObj);

    this.alertLines = this.alertLines.filter(a => a !== alertObj);

    if (typeof onChartAlertDelete === 'function') {
      onChartAlertDelete(this.currentSymbol, p);
    }

    this.closeDeleteAlertBubble();
  },

  closeAlertDeleteBubble() {
    this.closeDeleteAlertBubble();
  },

  closeDeleteAlertBubble() {
    const bubble = document.getElementById('tvAlertDeleteBubble');
    if (bubble) bubble.classList.add('hidden');
    this.pendingDeleteAlert = null;
  },

  // ========================================================
  // القائمة الفرعية لشريط الأدوات اليساري والقائمة المجمعة للمؤشرات [ 7 ˅ ]
  // ========================================================
  selectSubTool(group, subTool) {
    this.setTool(subTool);
    const groupIconIds = {
      lines: 'iconGroupLines',
      fib: 'iconGroupFib',
      shapes: 'iconGroupShapes'
    };
    const iconEl = document.getElementById(groupIconIds[group]);
    if (iconEl && this.SUBTOOL_SVGS && this.SUBTOOL_SVGS[subTool]) {
      iconEl.innerHTML = this.SUBTOOL_SVGS[subTool];
    }
    document.querySelectorAll('.clt-flyout-menu').forEach(m => m.classList.remove('active'));
    document.querySelectorAll('.clt-group-wrap.hover-active').forEach(w => w.classList.remove('hover-active'));
  },

  // رسم بروفايل الحجم والسيولة الأفقي (Volume Profile / POC) — مدعوم من Worker
  drawVolumeProfile(ctx, w, h, deferLabels = false) {
    const activeSeries = this.getActiveMainSeries();
    if (!this.candlesData || this.candlesData.length < 5 || !this.mainChart || !activeSeries) return;

    const visibleRange = this.mainChart.timeScale().getVisibleRange();
    if (!visibleRange) return;

    const visibleCandles = this.candlesData.filter(c => c.time >= visibleRange.from && c.time <= visibleRange.to);
    if (visibleCandles.length < 2) return;

    const lastVis = visibleCandles[visibleCandles.length - 1];
    const lastVisSig = `${lastVis.time}_${lastVis.high}_${lastVis.low}_${lastVis.close}_${lastVis.volume || 0}`;
    const vpKey = `${this.currentSymbol}_${visibleCandles.length}_${visibleCandles[0].time}_${lastVisSig}`;
    let vpRes = this._workerVpCache.get(vpKey);
    if (vpRes) {
      this._workerVpReqId = ++this._workerReqId;
      this._workerVpPendingKey = null;
    } else if (this.quantWorker) {
      const reqId = ++this._workerReqId;
      this._workerVpReqId = reqId;
      this._workerVpPendingKey = vpKey;
      try {
        this.quantWorker.postMessage({
          id: reqId,
          type: 'CALC_VOLUME_PROFILE',
          payload: { candles: visibleCandles, binsCount: 28 }
        });
      } catch (_) {}
    }

    let minPrice, maxPrice, step, bins, maxBinVol, pocIdx, vahIdx, valIdx;
    const binsCount = 28;
    if (vpRes) {
      ({ minP: minPrice, maxP: maxPrice, step, bins, maxBinVol, pocIdx, vahIdx, valIdx } = vpRes);
    } else {
      minPrice = Infinity;
      maxPrice = -Infinity;
      for (const c of visibleCandles) {
        if (c.low < minPrice) minPrice = c.low;
        if (c.high > maxPrice) maxPrice = c.high;
      }
      if (minPrice >= maxPrice || minPrice === Infinity) return;
      step = (maxPrice - minPrice) / binsCount;
      bins = new Array(binsCount).fill(0);
      let totalVol = 0;
      for (const c of visibleCandles) {
        const v = Number(c.volume) || 1;
        totalVol += v;
        const cLow = Math.min(Number(c.low), Number(c.high));
        const cHigh = Math.max(Number(c.low), Number(c.high));
        const startIdx = Math.min(binsCount - 1, Math.max(0, Math.floor((cLow - minPrice) / step)));
        const endIdx = Math.min(binsCount - 1, Math.max(startIdx, Math.floor((cHigh - minPrice) / step)));
        const vPerBin = v / (endIdx - startIdx + 1);
        for (let b = startIdx; b <= endIdx; b++) bins[b] += vPerBin;
      }
      maxBinVol = Math.max(...bins, 1);
      pocIdx = bins.indexOf(maxBinVol);
      const targetVa = totalVol * 0.70;
      let vaVol = bins[pocIdx] || 0;
      valIdx = pocIdx;
      vahIdx = pocIdx;
      while (vaVol < targetVa && (valIdx > 0 || vahIdx < binsCount - 1)) {
        const prevV = valIdx > 0 ? bins[valIdx - 1] : -1;
        const nextV = vahIdx < binsCount - 1 ? bins[vahIdx + 1] : -1;
        if (nextV >= prevV && vahIdx < binsCount - 1) vaVol += bins[++vahIdx];
        else if (valIdx > 0) vaVol += bins[--valIdx];
        else break;
      }
    }
    const priceScaleW = (typeof window !== 'undefined' && window.innerWidth <= 768) ? 62 : 75;
    const maxPlotW = Math.max(40, w - priceScaleW);
    const maxBarW = Math.min(180, w * 0.28);
    const pocPrice = minPrice + (pocIdx + 0.5) * step;
    const vahPrice = minPrice + (vahIdx + 1) * step;
    const valPrice = minPrice + valIdx * step;
    this._lastVpLevels = { poc: pocPrice, vah: vahPrice, val: valPrice };
    const deferredLabels = [];

    ctx.save();
    for (let i = 0; i < binsCount; i++) {
      const binBottomPrice = minPrice + i * step;
      const binTopPrice = binBottomPrice + step;
      const yBottom = activeSeries.priceToCoordinate(binBottomPrice);
      const yTop = activeSeries.priceToCoordinate(binTopPrice);
      if (yBottom == null || yTop == null) continue;

      const barH = Math.max(2, Math.abs(yBottom - yTop) - 1);
      const barY = Math.min(yBottom, yTop);
      const barW = (bins[i] / maxBinVol) * maxBarW;

      const isPoc = (i === pocIdx);
      const inValueArea = typeof valIdx === 'number' && typeof vahIdx === 'number' && i >= valIdx && i <= vahIdx;
      if (isPoc) {
        ctx.fillStyle = 'rgba(245, 158, 11, 0.50)';
      } else if (inValueArea) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.20)';
      } else {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.10)';
      }

      ctx.fillRect(maxPlotW - barW, barY, barW, barH);

      // خط مستوى الـ POC الممتد بعرض الشارت
      if (isPoc) {
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.72)';
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(0, barY + barH / 2);
        ctx.lineTo(maxPlotW, barY + barH / 2);
        ctx.stroke();

        const pocLbl = `POC ${this.formatChartPrice(pocPrice)}`;
        if (deferLabels) {
          deferredLabels.push({ text: pocLbl, y: barY + barH / 2, color: '#fbbf24' });
        } else {
          ctx.font = 'bold 10px Inter, sans-serif';
          ctx.fillStyle = '#fbbf24';
          ctx.fillText(pocLbl, Math.max(6, maxPlotW - 85), barY - 2);
        }
      } else if (i === vahIdx || i === valIdx) {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.36)';
        ctx.lineWidth = 0.9;
        ctx.setLineDash([3, 5]);
        const lineY = i === vahIdx ? barY : (barY + barH);
        ctx.beginPath();
        ctx.moveTo(Math.max(0, maxPlotW - maxBarW - 30), lineY);
        ctx.lineTo(maxPlotW, lineY);
        ctx.stroke();
        const lbl = i === vahIdx ? `VAH ${this.formatChartPrice(binTopPrice)}` : `VAL ${this.formatChartPrice(binBottomPrice)}`;
        if (deferLabels) {
          deferredLabels.push({ text: lbl, y: lineY, color: '#7dd3fc' });
        } else {
          ctx.font = '600 9px Inter, sans-serif';
          ctx.fillStyle = 'rgba(125, 211, 252, 0.85)';
          ctx.fillText(lbl, Math.max(6, maxPlotW - maxBarW - 27), i === vahIdx ? (lineY - 2) : (lineY + 9));
        }
      }
    }
    ctx.restore();
    if (deferLabels) {
      this._vpDrawLabels = deferredLabels;
    }
  },

  // حفظ واستعادة الرسومات بحسب رمز السهم
  saveDrawings() {
    try {
      const key = 'egx_drawings_' + (this.currentSymbol || 'COMI');
      localStorage.setItem(key, JSON.stringify(this.drawings));
    } catch(e) {}
  },

  loadDrawings() {
    try {
      const key = 'egx_drawings_' + (this.currentSymbol || 'COMI');
      const saved = localStorage.getItem(key);
      this.drawings = saved ? JSON.parse(saved) : [];
      this.redrawCanvas();
    } catch(e) {
      this.drawings = [];
    }
  },

  clearAllDrawings() {
    this.drawings = [];
    this.saveDrawings();
    this.drawnLines.forEach(l => this._removePriceLineSafe(l));
    this.alertLines.forEach(l => this._removePriceLineSafe(l));
    this.drawnLines = [];
    this.alertLines = [];
    this.redrawCanvas();
  },

  // التقاط صورة عالية الدقة للشارت وحفظها ونسخها للحافظة (Snapshot 📸)
  takeChartSnapshot() {
    if (!this.mainChart) return;
    try {
      const mainCanvas = this.mainChart.takeScreenshot();
      if (!mainCanvas) return;

      const subCanvas = (this.subChart && this.hasSubIndicators()) ? this.subChart.takeScreenshot() : null;
      const bgCanvas = document.getElementById('chartBgOverlayCanvas');
      const drawCanvas = document.getElementById('chartDrawingCanvas');

      const totalW = mainCanvas.width;
      const headerH = 45;
      const totalH = mainCanvas.height + (subCanvas ? subCanvas.height : 0) + headerH;

      const outCanvas = document.createElement('canvas');
      outCanvas.width = totalW;
      outCanvas.height = totalH;
      const ctx = outCanvas.getContext('2d');

      // خلفية راقية
      ctx.fillStyle = '#060a12';
      ctx.fillRect(0, 0, totalW, totalH);

      // هيدر المنصة الرسمي
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, totalW, headerH);
      ctx.fillStyle = '#38bdf8';
      ctx.font = 'bold 16px Inter, sans-serif';
      ctx.fillText('EGX PRO | ' + this.currentSymbol + ' (' + (this.activeInterval || 'D') + ')', 20, 28);

      ctx.fillStyle = '#94a3b8';
      ctx.font = '12px Inter, sans-serif';
      const cairoNow = new Date().toLocaleString('ar-EG', { timeZone: 'Africa/Cairo' });
      ctx.fillText(cairoNow, totalW - 220, 28);

      // رسم العلامة المائية ثم طبقة الخلفية (السيولة/البروفايل) ثم الشموع ثم الرسومات والشارات الأمامية
      ctx.save();
      ctx.fillStyle = 'rgba(203, 213, 225, 0.06)';
      ctx.font = 'bold 28px Cairo, Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${this.currentSymbol} · ${this.activeInterval || '1D'}`, totalW / 2, headerH + mainCanvas.height * 0.5);
      ctx.restore();

      if (bgCanvas) {
        ctx.drawImage(bgCanvas, 0, headerH, mainCanvas.width, mainCanvas.height);
      }

      ctx.drawImage(mainCanvas, 0, headerH);

      // دمج الرسومات التفاعلية
      if (drawCanvas) {
        ctx.drawImage(drawCanvas, 0, headerH, mainCanvas.width, mainCanvas.height);
      }

      // رسم شارت المذبذبات الفرعي
      if (subCanvas) {
        ctx.drawImage(subCanvas, 0, headerH + mainCanvas.height);
      }

      outCanvas.toBlob((blob) => {
        if (!blob) return;

        // نسخ تلقائي للحافظة Clipboard
        if (navigator.clipboard && navigator.clipboard.write) {
          try {
            navigator.clipboard.write([
              new ClipboardItem({ 'image/png': blob })
            ]);
          } catch(e) {}
        }

        // تحميل كملف PNG
        const snapUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = snapUrl;
        a.download = `EGX_PRO_${this.currentSymbol}_${Date.now()}.png`;
        a.click();
        setTimeout(() => { try { URL.revokeObjectURL(snapUrl); } catch (_) {} }, 3000);

        if (typeof showToast === 'function') {
          showToast('📸 تم التقاط وحفظ لقطة الشارت ونسخها للحافظة بنجاح!');
        } else {
          alert('📸 تم حفظ لقطة الشارت بنجاح!');
        }
      });
    } catch(e) {
      console.warn('Snapshot error:', e);
    }
  },

  removePriceAlert(targetPrice) {
    if (!this.getActiveMainSeries()) return;
    const idx = this.alertLines.findIndex(a => Math.abs((a.price || a) - targetPrice) < 0.02);
    if (idx !== -1) {
      const removed = this.alertLines[idx];
      this._removePriceLineSafe(removed);
      this.alertLines.splice(idx, 1);
    }
  },

  syncSymbolAlerts(alerts) {
    this._lastAlertsList = Array.isArray(alerts) ? alerts : [];
    const activeSeries = this.getActiveMainSeries();
    if (!activeSeries) return;
    this.alertLines.forEach(a => this._removePriceLineSafe(a));
    this.alertLines = [];

    if (!Array.isArray(alerts)) return;
    alerts.forEach(a => {
      if (a.triggered) return;
      const numPrice = Number(a.target);
      if (isNaN(numPrice) || numPrice <= 0) return;
      const line = activeSeries.createPriceLine({
        price: numPrice,
        color: 'rgba(245, 158, 11, 0.72)',
        lineWidth: 1,
        lineStyle: LightweightCharts.LineStyle.Dotted,
        axisLabelVisible: false,
        title: '⚠️',
        axisLabelColor: '#ea580c',
        axisLabelTextColor: '#ffffff'
      });
      this.alertLines.push({ id: a.id, price: numPrice, line, series: activeSeries });
    });
  },

  // ========================================================
  // الخوارزميات الرياضية للمؤشرات الفنية
  // ========================================================
  calcEMA(data, period) {
    const res = [];
    const k = 2 / (period + 1);
    let prev = 0;
    for (let i = 0; i < data.length; i++) {
      if (i < period - 1) {
        prev += data[i].val;
        continue;
      }
      if (i === period - 1) {
        prev = (prev + data[i].val) / period;
        res.push({ time: data[i].time, value: prev });
      } else {
        const val = data[i].val * k + prev * (1 - k);
        prev = val;
        res.push({ time: data[i].time, value: val });
      }
    }
    return res;
  },

  calcVWAP(candles) {
    const res = [];
    let cumVol = 0;
    let cumVolPrice = 0;
    let currentDay = null;

    for (const c of candles) {
      const d = this.getCairoPartsFrontend(c.time).dateStr;
      if (d !== currentDay) {
        currentDay = d;
        cumVol = 0;
        cumVolPrice = 0;
      }
      const typical = (Number(c.high) + Number(c.low) + Number(c.close)) / 3;
      if (!Number.isFinite(typical)) continue;
      const v = Math.max(1, Number(c.volume) || 0);
      cumVol += v;
      cumVolPrice += typical * v;
      res.push({ time: c.time, value: cumVol > 0 ? cumVolPrice / cumVol : typical });
    }
    return res;
  },

  calcMVWAP(candles, maxDays = 5) {
    const res = [];
    const dayQueue = [];
    const dayMap = new Map();
    for (const c of (candles || [])) {
      const dKey = this.getCairoPartsFrontend(c.time).dateStr;
      if (!dayMap.has(dKey)) {
        dayMap.set(dKey, { pv: 0, v: 0 });
        dayQueue.push(dKey);
        if (dayQueue.length > maxDays) {
          const oldK = dayQueue.shift();
          dayMap.delete(oldK);
        }
      }
      const tp = (Number(c.high) + Number(c.low) + Number(c.close)) / 3;
      if (!Number.isFinite(tp)) continue;
      const v = Math.max(1, Number(c.volume) || 0);
      const ds = dayMap.get(dKey);
      ds.pv += tp * v;
      ds.v += v;
      let totalPv = 0, totalV = 0;
      for (const k of dayQueue) {
        const x = dayMap.get(k);
        totalPv += x.pv;
        totalV += x.v;
      }
      res.push({ time: c.time, value: totalV > 0 ? totalPv / totalV : tp });
    }
    return res;
  },

  calcSupertrend(candles, period = 10, multiplier = 3) {
    const res = [];
    if (!candles || candles.length < period) return res;

    // True Range
    const tr = [];
    for (let i = 0; i < candles.length; i++) {
      if (i === 0) {
        tr.push(candles[i].high - candles[i].low);
      } else {
        const hl = candles[i].high - candles[i].low;
        const hc = Math.abs(candles[i].high - candles[i - 1].close);
        const lc = Math.abs(candles[i].low - candles[i - 1].close);
        tr.push(Math.max(hl, hc, lc));
      }
    }

    // ATR
    let atr = 0;
    for (let i = 0; i < period; i++) atr += tr[i];
    atr /= period;

    let inUptrend = true;
    let prevLower = (candles[period - 1].high + candles[period - 1].low) / 2 - multiplier * atr;
    let prevUpper = (candles[period - 1].high + candles[period - 1].low) / 2 + multiplier * atr;

    for (let i = period; i < candles.length; i++) {
      atr = (atr * (period - 1) + tr[i]) / period;
      const c = candles[i];
      const hl2 = (c.high + c.low) / 2;
      let lower = hl2 - multiplier * atr;
      let upper = hl2 + multiplier * atr;

      if (candles[i - 1].close > prevLower) lower = Math.max(lower, prevLower);
      if (candles[i - 1].close < prevUpper) upper = Math.min(upper, prevUpper);

      if (c.close > prevUpper) inUptrend = true;
      else if (c.close < prevLower) inUptrend = false;

      prevLower = lower;
      prevUpper = upper;

      res.push({
        time: c.time,
        value: inUptrend ? lower : upper
      });
    }
    return res;
  },

  calcIchimoku(candles, tenkanP = 9, kijunP = 26, spanBP = 52) {
    const tenkan = [];
    const kijun = [];
    const spanA = [];
    const spanB = [];
    if (!candles || !candles.length) return { tenkan, kijun, spanA, spanB };

    const getHighLow = (start, end) => {
      let maxH = -Infinity;
      let minL = Infinity;
      for (let i = start; i <= end; i++) {
        if (candles[i].high > maxH) maxH = candles[i].high;
        if (candles[i].low < minL) minL = candles[i].low;
      }
      return (maxH + minL) / 2;
    };

    const diffs = [];
    for (let k = Math.max(1, candles.length - 15); k < candles.length; k++) {
      const d = Number(candles[k].time) - Number(candles[k - 1].time);
      if (d > 0) diffs.push(d);
    }
    diffs.sort((a, b) => a - b);
    const stepSec = diffs.length ? diffs[Math.floor(diffs.length / 2)] : 86400;
    const displacement = Math.max(1, Number(kijunP) || 26);
    const lastIdx = candles.length - 1;
    const lastTime = Number(candles[lastIdx].time);
    const getShiftedTime = (targetIdx) => {
      if (targetIdx <= lastIdx) return Number(candles[targetIdx].time);
      return lastTime + (targetIdx - lastIdx) * stepSec;
    };

    for (let i = 0; i < candles.length; i++) {
      if (i >= tenkanP - 1) {
        tenkan.push({ time: Number(candles[i].time), value: getHighLow(i - (tenkanP - 1), i) });
      }
      if (i >= kijunP - 1) {
        kijun.push({ time: Number(candles[i].time), value: getHighLow(i - (kijunP - 1), i) });
      }
      const futureTime = getShiftedTime(i + displacement);
      if (i >= kijunP - 1 && tenkan.length && kijun.length) {
        const lastT = tenkan[tenkan.length - 1].value;
        const lastK = kijun[kijun.length - 1].value;
        spanA.push({ time: futureTime, value: (lastT + lastK) / 2 });
      }
      if (i >= spanBP - 1) {
        spanB.push({ time: futureTime, value: getHighLow(i - (spanBP - 1), i) });
      }
    }

    return { tenkan, kijun, spanA, spanB };
  },

  calcBollingerBands(data, period, mult = 2) {
    const upper = [], lower = [], mid = [];
    for (let i = period - 1; i < data.length; i++) {
      let sum = 0;
      for (let j = 0; j < period; j++) sum += data[i - j].val;
      const avg = sum / period;
      let variance = 0;
      for (let j = 0; j < period; j++) variance += Math.pow(data[i - j].val - avg, 2);
      const sd = Math.sqrt(variance / period);

      mid.push({ time: data[i].time, value: avg });
      upper.push({ time: data[i].time, value: avg + sd * mult });
      lower.push({ time: data[i].time, value: avg - sd * mult });
    }
    return { upper, lower, mid };
  },

  calcRSI(data, period = 14) {
    const res = [];
    if (data.length <= period) return res;

    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
      const diff = data[i].val - data[i - 1].val;
      if (diff >= 0) gains += diff;
      else losses -= diff;
    }

    let avgGain = gains / period;
    let avgLoss = losses / period;

    let rsiVal = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - (100 / (1 + avgGain / avgLoss));
    res.push({ time: data[period].time, value: rsiVal });

    for (let i = period + 1; i < data.length; i++) {
      const diff = data[i].val - data[i - 1].val;
      const currentGain = diff >= 0 ? diff : 0;
      const currentLoss = diff < 0 ? -diff : 0;

      avgGain = (avgGain * (period - 1) + currentGain) / period;
      avgLoss = (avgLoss * (period - 1) + currentLoss) / period;

      rsiVal = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - (100 / (1 + avgGain / avgLoss));
      res.push({ time: data[i].time, value: rsiVal });
    }
    return res;
  },

  calcMACD(data, fastPeriod = 12, slowPeriod = 26, signalPeriod = 9) {
    const fastEMA = this.calcEMA(data, fastPeriod);
    const slowEMA = this.calcEMA(data, slowPeriod);

    const slowMap = new Map(slowEMA.map(d => [d.time, d.value]));
    const macdRaw = [];

    fastEMA.forEach(f => {
      if (slowMap.has(f.time)) {
        macdRaw.push({ time: f.time, val: f.value - slowMap.get(f.time) });
      }
    });

    const signalRaw = this.calcEMA(macdRaw, signalPeriod);
    const signalMap = new Map(signalRaw.map(s => [s.time, s.value]));

    const macdLine = [];
    const signalLine = [];
    const hist = [];

    macdRaw.forEach(m => {
      macdLine.push({ time: m.time, value: m.val });
      if (signalMap.has(m.time)) {
        const sigVal = signalMap.get(m.time);
        signalLine.push({ time: m.time, value: sigVal });
        const hVal = m.val - sigVal;
        hist.push({
          time: m.time,
          value: hVal,
          color: hVal >= 0 ? '#10b981' : '#ef4444'
        });
      }
    });

    return { macdLine, signalLine, hist };
  },

  setQuantOverlayData(analysis) {
    this.quantOverlayData = analysis || null;
    this._liquidityZonesCache = null;
    this.updateIndicatorsLegend();
    this.redrawCanvas();
  },

  toggleTradeSetupOverlay() {
    this.showTradeSetupOverlay = !this.showTradeSetupOverlay;
    this.setTradeSetupOverlay(this.activeTradeSetup);
    return this.showTradeSetupOverlay;
  },

  setTradeSetupOverlay(setup) {
    this._lastTradeSetup = setup || null;
    const isBeLocked = Boolean(
      setup && (
        setup.tp1Reached ||
        setup.lifecycleStatus === 'TP1' ||
        (Number(setup.trailingSl || 0) >= Number(setup.entry || 0) - 1e-6 && Number(setup.trailingSl || 0) > Number(setup.sl || 0))
      )
    );
    const effSl = setup ? Number(setup.trailingSl || setup.sl || 0) : 0;
    const newSig = (setup && this.showTradeSetupOverlay)
      ? `${this.currentSymbol}_${setup.signalTime || 0}_${setup.entry}_${setup.tp1}_${setup.tp2}_${effSl}_${setup.lifecycleStatus || ''}_${setup.tp1Reached ? 1 : 0}_${setup.tp2Reached ? 1 : 0}_${setup.netTp1Pct}_${setup.rrRatio}_${setup.riskPct}`
      : 'NONE';
    this.activeTradeSetup = setup || null;
    if (newSig === this._lastTradeOverlaySig && this.tradePriceLines && this.tradePriceLines.length > 0) {
      this.redrawCanvas();
      return;
    }
    this._lastTradeOverlaySig = newSig;

    if (Array.isArray(this.tradePriceLines)) {
      this.tradePriceLines.forEach(l => this._removePriceLineSafe(l));
    }
    this.tradePriceLines = [];

    const activeSeries = this.getActiveMainSeries();
    if (activeSeries && setup && this.showTradeSetupOverlay) {
      // الاحتفاظ ببيانات الخطوط برمجياً بدون بطاقات Lightweight Charts المكررة (يتم الرسم بنظام مضاد للتصادم على الكانفاس)
      const specs = [
        { price: setup.entry, color: '#38bdf8', title: 'ENTRY', style: 0 },
        { price: setup.tp1, color: '#10b981', title: 'TP1', style: 2 },
        { price: setup.tp2, color: '#22c55e', title: 'TP2', style: 2 },
        { price: effSl, color: isBeLocked ? '#f59e0b' : '#ef4444', title: isBeLocked ? 'BE' : 'SL', style: 2 }
      ];
      specs.forEach(sp => {
        if (sp.price > 0) {
          const line = activeSeries.createPriceLine({
            price: Number(sp.price),
            color: sp.color,
            lineWidth: 1,
            lineStyle: sp.style,
            lineVisible: false,
            axisLabelVisible: false,
            title: sp.title
          });
          this.tradePriceLines.push({ line, series: activeSeries });
        }
      });
    }
    this.redrawCanvas();
  },

  _getCairoDateStr(unixSec) {
    const raw = Number(unixSec || 0);
    if (!Number.isFinite(raw) || raw <= 0) return '';
    const sec = raw > 1e11 ? Math.floor(raw / 1000) : Math.floor(raw);
    try {
      if (!this._cairoDateOnlyDtf) {
        this._cairoDateOnlyDtf = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Africa/Cairo',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit'
        });
      }
      return this._cairoDateOnlyDtf.format(new Date(sec * 1000));
    } catch (e) {
      return new Date(sec * 1000 + 7200000).toISOString().slice(0, 10);
    }
  },

  _getEgxWeekStart(dateStr) {
    if (!dateStr || dateStr.length < 10) return '';
    const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
    if (!y || !m || !d) return '';
    const dt = new Date(Date.UTC(y, m - 1, d));
    const dow = dt.getUTCDay(); // Sun=0..Thu=4 in EGX week
    dt.setUTCDate(dt.getUTCDate() - dow);
    return dt.toISOString().slice(0, 10);
  },

  _candleContainsEntry(bar, entryPrice, isSession = false) {
    if (!bar || !Number.isFinite(entryPrice) || entryPrice <= 0) return true;
    const hi = Number(bar.high ?? bar.close ?? 0);
    const lo = Number(bar.low ?? bar.close ?? 0);
    const cl = Number(bar.close ?? 0);
    const tol = Math.max(entryPrice * 0.0006, 0.005);
    if (lo > 0 && hi > 0 && entryPrice >= lo - tol && entryPrice <= hi + tol) return true;
    if (isSession && cl > 0 && Math.abs(cl - entryPrice) <= Math.max(entryPrice * 0.002, 0.01)) return true;
    return false;
  },

  resolveSignalStartCandle(st) {
    const candles = this.candlesData || [];
    const nBars = candles.length;
    if (!nBars) return { startLogical: 0, isExactCandleInView: false };

    let effectiveSignalSec = Number(st?.signalTime || (st?.createdAt ? Math.floor(Number(st.createdAt) / 1000) : 0));
    const createdSec = Number(st?.createdAt || 0) > 0 ? Math.floor(Number(st.createdAt) / 1000) : 0;
    if (createdSec > 0) {
      const createdDate = this._getCairoDateStr(createdSec);
      const rawDate = effectiveSignalSec > 0 ? this._getCairoDateStr(effectiveSignalSec) : '';
      const targetDate = st?.sessionDate || createdDate;
      if (!effectiveSignalSec) effectiveSignalSec = createdSec;
      else if (targetDate && rawDate !== targetDate && createdDate === targetDate) effectiveSignalSec = createdSec;
      else if (rawDate === createdDate && Math.abs(createdSec - effectiveSignalSec) > 60) effectiveSignalSec = createdSec;
    }

    if (effectiveSignalSec <= 0) {
      return { startLogical: nBars - 1, isExactCandleInView: true };
    }

    const tfOrig = String(this.activeInterval || 'D').trim();
    const tfRaw = tfOrig.toUpperCase();
    const isSession = tfRaw === 'SESSION';
    const isMonthly = tfOrig === 'M' || tfOrig === '1M' || tfRaw === '1MO';
    const isWeekly = tfRaw === 'W' || tfRaw === '1W' || tfRaw === '1WK';
    const isDaily = tfRaw === 'D' || tfRaw === '1D';
    const stepMap = { SESSION: 60, '1': 60, '1M': 60, '5': 300, '5M': 300, '15': 900, '15M': 900, '60': 3600, '1H': 3600 };
    const stepSec = stepMap[tfRaw] || 900;

    const sigDateCairo = st?.sessionDate || this._getCairoDateStr(effectiveSignalSec);
    const sigMonth = sigDateCairo ? sigDateCairo.slice(0, 7) : '';
    const sigWeek = sigDateCairo ? this._getEgxWeekStart(sigDateCairo) : '';
    const firstT = Number(candles[0].time || 0);
    const firstDate = this._getCairoDateStr(firstT);
    const entryPrice = Number(st?.entry || 0);

    // تحقق مسبق مما إذا كانت شمعة صدور التوصية تقع قبل بداية الشموع المعروضة
    let preWindow = false;
    if (isMonthly) {
      preWindow = Boolean(sigMonth && firstDate && sigMonth < firstDate.slice(0, 7));
    } else if (isWeekly) {
      preWindow = Boolean(sigWeek && firstDate && sigWeek < this._getEgxWeekStart(firstDate));
    } else if (isDaily) {
      preWindow = Boolean(sigDateCairo && firstDate && sigDateCairo < firstDate);
    } else if (isSession) {
      preWindow = Boolean(sigDateCairo && firstDate && sigDateCairo !== firstDate);
    } else {
      preWindow = effectiveSignalSec < (firstT - stepSec);
    }
    if (preWindow) {
      return { startLogical: 0, isExactCandleInView: false };
    }

    let matchedIdx = -1;
    if (isMonthly && sigMonth) {
      for (let i = nBars - 1; i >= 0; i--) {
        if (this._getCairoDateStr(candles[i].time).slice(0, 7) === sigMonth) {
          matchedIdx = i;
          break;
        }
      }
    } else if (isWeekly && sigWeek) {
      for (let i = nBars - 1; i >= 0; i--) {
        if (this._getEgxWeekStart(this._getCairoDateStr(candles[i].time)) === sigWeek) {
          matchedIdx = i;
          break;
        }
      }
    } else if (isDaily && sigDateCairo) {
      for (let i = nBars - 1; i >= 0; i--) {
        if (this._getCairoDateStr(candles[i].time) === sigDateCairo) {
          matchedIdx = i;
          break;
        }
      }
    }

    if (matchedIdx === -1) {
      for (let i = nBars - 1; i >= 0; i--) {
        if (Number(candles[i].time || 0) <= effectiveSignalSec) {
          matchedIdx = i;
          break;
        }
      }
      if (matchedIdx === -1) matchedIdx = 0;

      // تصحيح العبور إلى أول شمعة في نفس يوم التوصية إذا كانت الشمعة السابقة من جلسة أقدم
      if (!isDaily && !isWeekly && !isMonthly && sigDateCairo) {
        const matchedDate = this._getCairoDateStr(candles[matchedIdx].time);
        if (matchedDate !== sigDateCairo && matchedIdx + 1 < nBars) {
          const nextBar = candles[matchedIdx + 1];
          if (this._getCairoDateStr(nextBar.time) === sigDateCairo && Math.abs(Number(nextBar.time) - effectiveSignalSec) <= Math.max(stepSec * 2, 1800)) {
            matchedIdx = matchedIdx + 1;
          }
        }
      }
    }

    // التحقق أن الشمعة المختارة تمر بسعر التوصية الفعلي أو أقرب شمعة مجاورة في نفس جلسة التوصية
    if (entryPrice > 0 && matchedIdx >= 0 && !this._candleContainsEntry(candles[matchedIdx], entryPrice, isSession)) {
      const targetBarDate = this._getCairoDateStr(candles[matchedIdx].time) || sigDateCairo;
      let bestCandidate = -1;
      let bestDist = Infinity;
      const maxTimeDist = (isDaily || isWeekly || isMonthly) ? 0 : Math.max(stepSec * 2, 900);
      if (maxTimeDist > 0) {
        for (const offset of [1, -1, 2, -2]) {
          const cIdx = matchedIdx + offset;
          if (cIdx < 0 || cIdx >= nBars) continue;
          const cand = candles[cIdx];
          if (sigDateCairo && this._getCairoDateStr(cand.time) !== (targetBarDate || sigDateCairo)) continue;
          const tDist = Math.abs(Number(cand.time || 0) - effectiveSignalSec);
          if (tDist <= maxTimeDist && this._candleContainsEntry(cand, entryPrice, isSession)) {
            if (tDist < bestDist) {
              bestDist = tDist;
              bestCandidate = cIdx;
            }
          }
        }
      }
      if (bestCandidate >= 0) matchedIdx = bestCandidate;
    }

    return {
      startLogical: matchedIdx >= 0 ? matchedIdx : (nBars - 1),
      isExactCandleInView: matchedIdx >= 0
    };
  },

  _getOverlaySafeBox(isMobile, w, h, maxPlotX) {
    let x1 = 0;
    let y1 = 0;
    let x2 = Math.min(maxPlotX, isMobile ? Math.round(maxPlotX * 0.96) : Math.round(Math.min(maxPlotX * 0.62, 520)));
    let y2 = isMobile ? 74 : 52;
    try {
      const ov = typeof document !== 'undefined' ? document.getElementById('tvCanvasOverlay') : null;
      if (ov && ov.offsetHeight > 0) {
        const left = Number(ov.offsetLeft || 0);
        const top = Number(ov.offsetTop || 8);
        const ow = Number(ov.offsetWidth || 0);
        const oh = Number(ov.offsetHeight || 0);
        x1 = Math.max(0, left - 4);
        y1 = 0;
        if (ow > 0) x2 = Math.min(maxPlotX, left + ow + 6);
        y2 = Math.max(y2, top + oh + 6);
      }
    } catch (e) {}
    y2 = Math.min(Math.max(46, Math.round(h * 0.40)), y2);
    return { x1, y1, x2, y2 };
  },

  _getOverlaySafeRects(isMobile, w, h, maxPlotX, fallbackBox) {
    const rects = [];
    const maxY2 = Math.min(h, Math.max(46, Math.round(h * 0.40)));
    try {
      if (typeof document !== 'undefined') {
        const host = document.getElementById('lwMainChart');
        const ov = document.getElementById('tvCanvasOverlay');
        if (host && ov && typeof host.getBoundingClientRect === 'function' && typeof ov.getBoundingClientRect === 'function') {
          const hr = host.getBoundingClientRect();
          if (hr.width > 0 && hr.height > 0) {
            const pushRect = (el, padX = 4, padY = 2) => {
              if (!el || typeof el.getBoundingClientRect !== 'function') return;
              const r = el.getBoundingClientRect();
              if (!(r.width > 1 && r.height > 1)) return;
              const rx1 = Math.max(0, r.left - hr.left - padX);
              const ry1 = Math.max(0, r.top - hr.top - padY);
              const rx2 = Math.min(maxPlotX, r.right - hr.left + padX);
              const ry2 = Math.min(maxY2, r.bottom - hr.top + padY);
              if (rx2 > rx1 && ry2 > ry1) {
                rects.push({ x1: rx1, y1: ry1, x2: rx2, y2: ry2 });
              }
            };
            const ohlcEl = document.getElementById('lwOhlcBar');
            if (ohlcEl) pushRect(ohlcEl, 4, 4);
            const legEl = document.getElementById('chartIndicatorsLegend');
            if (legEl && legEl.children && legEl.children.length) {
              for (let i = 0; i < legEl.children.length; i++) {
                pushRect(legEl.children[i], 4, 2);
              }
            } else if (legEl) {
              pushRect(legEl, 4, 2);
            }
          }
        }
      }
    } catch (e) {}
    return rects.length ? rects : [fallbackBox];
  },

  _buildCandleObstacleMap(candles, timeScale, activeSeries, w, h, maxPlotX) {
    const colW = 6;
    const nBuckets = Math.max(2, Math.ceil(maxPlotX / colW) + 2);
    const minY = new Float32Array(nBuckets);
    const maxY = new Float32Array(nBuckets);
    for (let i = 0; i < nBuckets; i++) {
      minY[i] = Infinity;
      maxY[i] = -Infinity;
    }
    if (!Array.isArray(candles) || !candles.length || !timeScale || !activeSeries) {
      return { colW, nBuckets, minY, maxY, lastCandleX: -1, globalMinY: h, globalMaxY: 0, hasCandles: false };
    }

    let visFrom = 0;
    let visTo = candles.length - 1;
    try {
      const vr = timeScale.getVisibleLogicalRange && timeScale.getVisibleLogicalRange();
      if (vr && Number.isFinite(vr.from) && Number.isFinite(vr.to)) {
        visFrom = Math.max(0, Math.floor(vr.from) - 2);
        visTo = Math.min(candles.length - 1, Math.ceil(vr.to) + 2);
      }
    } catch (e) {}

    const isLineMode = Boolean(this.sessionLineSeries && activeSeries === this.sessionLineSeries);
    const barStep = Math.max(4, Math.min(28, Number(this.savedBarSpacing || 10)));
    const halfSpan = Math.max(4, Math.min(16, barStep * 0.55));
    const vPad = isLineMode ? 7 : 5;
    let lastCandleX = -1;
    let globalMinY = h;
    let globalMaxY = 0;
    let hasCandles = false;

    for (let i = visFrom; i <= visTo; i++) {
      const c = candles[i];
      if (!c) continue;
      let cx = timeScale.logicalToCoordinate ? timeScale.logicalToCoordinate(i) : null;
      if (cx == null && timeScale.timeToCoordinate) cx = timeScale.timeToCoordinate(c.time);
      if (cx == null || !Number.isFinite(cx) || cx < -24 || cx > maxPlotX + 24) continue;

      if (cx > lastCandleX) lastCandleX = cx;
      const hiVal = isLineMode ? Number(c.close || 0) : Math.max(Number(c.high || 0), Number(c.open || 0), Number(c.close || 0));
      const loVal = isLineMode ? Number(c.close || 0) : Math.min(Number(c.low || 0), Number(c.open || 0), Number(c.close || 0));
      if (!(hiVal > 0 && loVal > 0)) continue;

      const yHi = activeSeries.priceToCoordinate(hiVal);
      const yLo = activeSeries.priceToCoordinate(loVal);
      if (yHi == null || yLo == null || !Number.isFinite(yHi) || !Number.isFinite(yLo)) continue;

      const topY = Math.min(yHi, yLo) - vPad;
      const botY = Math.max(yHi, yLo) + vPad;
      if (cx >= -4 && cx <= maxPlotX + 4) {
        if (topY < globalMinY) globalMinY = topY;
        if (botY > globalMaxY) globalMaxY = botY;
        hasCandles = true;
      }
      const b0 = Math.max(0, Math.floor((cx - halfSpan) / colW));
      const b1 = Math.min(nBuckets - 1, Math.floor((cx + halfSpan) / colW));
      for (let b = b0; b <= b1; b++) {
        if (topY < minY[b]) minY[b] = topY;
        if (botY > maxY[b]) maxY[b] = botY;
      }
    }

    return { colW, nBuckets, minY, maxY, lastCandleX, globalMinY, globalMaxY, hasCandles };
  },

  _rectHitsCandles(rect, env, pad = 2) {
    if (!env || !env.hasCandles || !rect) return false;
    const b0 = Math.max(0, Math.floor((rect.x1 - pad) / env.colW));
    const b1 = Math.min(env.nBuckets - 1, Math.floor((rect.x2 + pad) / env.colW));
    const y1 = rect.y1 - pad;
    const y2 = rect.y2 + pad;
    for (let b = b0; b <= b1; b++) {
      if (env.minY[b] <= y2 && env.maxY[b] >= y1) return true;
    }
    return false;
  },

  _rectHitsRects(rect, rects, pad = 2) {
    if (!Array.isArray(rects) || !rect) return false;
    const x1 = rect.x1 - pad;
    const y1 = rect.y1 - pad;
    const x2 = rect.x2 + pad;
    const y2 = rect.y2 + pad;
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (!r) continue;
      if (x1 < r.x2 && x2 > r.x1 && y1 < r.y2 && y2 > r.y1) return true;
    }
    return false;
  },

  _findClearPillPos(candidates, pillW, pillH, env, occupiedRects, maxPlotX, safeTopY, safeBotY, avoidCandles = true, pad = 2) {
    let minX = 4;
    try {
      const tb = typeof document !== 'undefined' ? document.getElementById('chartLeftToolbar') : null;
      if (tb && !this.isLeftToolbarCollapsed && tb.offsetWidth > 0 && !(tb.classList && tb.classList.contains('collapsed'))) {
        minX = Math.max(4, Math.min(Math.round(maxPlotX * 0.25), (tb.offsetLeft || 8) + tb.offsetWidth + 4));
      }
    } catch (e) {}
    const maxX = Math.max(minX, maxPlotX - pillW - 4);
    const minY = Math.max(4, safeTopY);
    const maxY = Math.max(minY, safeBotY - pillH);
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y)) continue;
      const x = Math.round(Math.max(minX, Math.min(maxX, c.x)));
      const y = Math.round(Math.max(minY, Math.min(maxY, c.y)));
      const rect = { x1: x, y1: y, x2: x + pillW, y2: y + pillH };
      if (this._rectHitsRects(rect, occupiedRects, pad)) continue;
      if (avoidCandles && this._rectHitsCandles(rect, env, pad)) continue;
      return { x, y, rect, mode: c.mode || 'auto' };
    }
    return null;
  },

  _drawSmartTagPill(fgCtx, x, y, pillW, pillH, text, color, bgAlpha = 0.78, fontSpec = '700 9.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace') {
    this._drawPatternRoundedPill(fgCtx, x, y, pillW, pillH, 4);
    fgCtx.fillStyle = `rgba(6, 10, 18, ${bgAlpha})`;
    fgCtx.fill();
    fgCtx.lineWidth = 0.9;
    fgCtx.strokeStyle = this._hexToRgba(color, 0.62);
    fgCtx.stroke();
    fgCtx.direction = 'ltr';
    fgCtx.textAlign = 'center';
    fgCtx.textBaseline = 'middle';
    fgCtx.font = fontSpec;
    fgCtx.fillStyle = color;
    fgCtx.fillText(text, x + pillW * 0.5, y + pillH * 0.5 + 0.4, Math.max(12, pillW - 6));
  },

  _packMonotonicPartition(items, partTop, partBot, preferredPitch, minPitch, prop = 'axisY') {
    const n = items.length;
    if (!n) return;
    const safeTop = Number.isFinite(partTop) ? partTop : 8;
    const safeBot = Math.max(safeTop, Number.isFinite(partBot) ? partBot : safeTop);
    if (n === 1) {
      items[0][prop] = Math.max(safeTop, Math.min(safeBot, items[0].rawY));
      return;
    }
    const avail = Math.max(0, safeBot - safeTop);
    const pitch = (n - 1) * preferredPitch > avail
      ? Math.max(minPitch, avail / (n - 1))
      : preferredPitch;

    // 1. ترتيب من الأعلى للأسفل (الأعلى سعراً فوق دائماً)
    for (let i = 0; i < n; i++) {
      let y = Math.max(safeTop, Math.min(safeBot, items[i].rawY));
      if (i > 0) y = Math.max(y, items[i - 1][prop] + pitch);
      items[i][prop] = y;
    }

    // 2. تصحيح الحد السفلي من الأسفل للأعلى لمنع عبور السعر الحي أو حافة المحور
    if (items[n - 1][prop] > safeBot) {
      items[n - 1][prop] = safeBot;
      for (let i = n - 2; i >= 0; i--) {
        items[i][prop] = Math.min(items[i][prop], items[i + 1][prop] - pitch);
      }
    }

    // 3. تقليص المسافات غير اللازمة عند الازدحام الشديد مع حفظ الترتيب الصارم
    if (items[0][prop] < safeTop) {
      const tightPitch = avail > 0 ? Math.max(minPitch * 0.85, avail / (n - 1)) : minPitch * 0.85;
      items[0][prop] = safeTop;
      for (let i = 1; i < n; i++) {
        items[i][prop] = items[i - 1][prop] + tightPitch;
      }
    }

    // 4. سحب كل شارة لأقرب إحداثي سعري حقيقي (rawY) دون كسر الجيران أو الحدود
    for (let iter = 0; iter < 2; iter++) {
      for (let i = 0; i < n; i++) {
        const lo = i === 0 ? safeTop : (items[i - 1][prop] + pitch);
        const hi = i === n - 1 ? safeBot : (items[i + 1][prop] - pitch);
        if (hi >= lo) {
          items[i][prop] = Math.max(lo, Math.min(hi, items[i].rawY));
        }
      }
    }
  },

  _solveUnifiedAxisLadder(badges, livePrice, livePriceY, topBound, bottomBound, isMobile) {
    const valid = (Array.isArray(badges) ? badges : []).filter(b =>
      b && Number.isFinite(Number(b.price)) && Number(b.price) > 0 && Number.isFinite(Number(b.rawY))
    );
    if (!valid.length) return [];

    const badgeH = isMobile ? 14 : 15;
    const preferredPitch = isMobile ? 15.5 : 17;
    const minPitch = isMobile ? 13 : 14;
    const liveHalfGap = isMobile ? 17.5 : 18.5;
    const byPriceDesc = (a, b) => (Number(b.price) - Number(a.price)) || ((a.priority || 9) - (b.priority || 9));

    const hasLiveAnchor = Number.isFinite(livePrice) && livePrice > 0 && livePriceY != null && Number.isFinite(livePriceY);
    if (!hasLiveAnchor) {
      valid.sort(byPriceDesc);
      this._packMonotonicPartition(valid, topBound, bottomBound, preferredPitch, minPitch, 'axisY');
      valid.forEach(b => { b.badgeH = badgeH; });
      return valid;
    }

    const above = [];
    const below = [];
    for (let i = 0; i < valid.length; i++) {
      const b = valid[i];
      const diff = Number(b.price) - livePrice;
      if (diff > 1e-6 || (Math.abs(diff) <= 1e-6 && b.preferAbove)) {
        above.push(b);
      } else {
        below.push(b);
      }
    }

    above.sort(byPriceDesc);
    below.sort(byPriceDesc);

    const aboveCeil = topBound;
    const aboveFloor = Math.max(topBound, Math.min(bottomBound, livePriceY - liveHalfGap));
    const belowCeil = Math.min(bottomBound, Math.max(topBound, livePriceY + liveHalfGap));
    const belowFloor = bottomBound;

    if (above.length) {
      const maxFitAbove = Math.max(0, aboveFloor - aboveCeil);
      const effFloor = maxFitAbove < (above.length - 1) * (minPitch * 0.85) ? Math.min(aboveFloor, livePriceY - (isMobile ? 14 : 15)) : aboveFloor;
      this._packMonotonicPartition(above, Math.min(aboveCeil, effFloor), effFloor, preferredPitch, minPitch, 'axisY');
    }
    if (below.length) {
      this._packMonotonicPartition(below, belowCeil, Math.max(belowCeil, belowFloor), preferredPitch, minPitch, 'axisY');
    }

    // دمج الترتيب النهائي (من الأعلى سعراً للأسفل) وحساب الارتفاع الفعلي للشارات المتزاحمة
    const merged = above.concat(below);
    for (let i = 0; i < merged.length; i++) {
      let localH = badgeH;
      if (i > 0) {
        const gPrev = Math.abs(merged[i].axisY - merged[i - 1].axisY);
        if (gPrev < localH + 1) localH = Math.max(12, Math.floor(gPrev - 1));
      }
      if (i < merged.length - 1) {
        const gNext = Math.abs(merged[i + 1].axisY - merged[i].axisY);
        if (gNext < localH + 1) localH = Math.max(12, Math.floor(gNext - 1));
      }
      merged[i].badgeH = localH;
    }
    return merged;
  },

  _renderUnifiedAxisLadder(ctx, solvedBadges, w, h, maxPlotX, priceScaleW, isMobile, livePriceY = null) {
    if (!Array.isArray(solvedBadges) || !solvedBadges.length || priceScaleW < 40) return;

    const axisPillX = maxPlotX + 2;
    const axisPillW = Math.max(38, priceScaleW - 3);
    const axisFontSz = isMobile ? 9 : 9.8;
    const tagFontSz = isMobile ? 7 : 7.5;
    const liveHalfBand = isMobile ? 9.5 : 10;

    ctx.save();
    ctx.setLineDash([]);

    // 1. تجميع الشارات المتقاربة في لوحة Obsidian موحّدة لإخفاء أرقام المحور المقصوصة جزئياً (34.00 / 32.00 / 28.00)
    const clusters = [];
    for (let i = 0; i < solvedBadges.length; i++) {
      const b = solvedBadges[i];
      const top = b.axisY - (b.badgeH || 14) * 0.5;
      const bot = b.axisY + (b.badgeH || 14) * 0.5;
      const crossesLive = (curBot, nextTop) => (
        livePriceY != null && Number.isFinite(livePriceY) &&
        curBot < (livePriceY + liveHalfBand) && nextTop > (livePriceY - liveHalfBand)
      );
      if (clusters.length && (top - clusters[clusters.length - 1].bot) <= 10 && !crossesLive(clusters[clusters.length - 1].bot, top)) {
        clusters[clusters.length - 1].bot = Math.max(clusters[clusters.length - 1].bot, bot);
        clusters[clusters.length - 1].count++;
      } else {
        clusters.push({ top, bot, count: 1 });
      }
    }

    clusters.forEach((cl) => {
      const padV = cl.count > 1 ? 3 : 2.5;
      const bx = maxPlotX;
      const by = Math.max(2, Math.round(cl.top - padV) + 0.5);
      const bh = Math.min(h - by - 2, Math.round((cl.bot - cl.top) + padV * 2));
      const bw = Math.max(40, priceScaleW);
      this._drawPatternRoundedPill(ctx, bx, by, bw, bh, 4);
      ctx.fillStyle = 'rgba(4, 8, 16, 0.96)';
      ctx.fill();
      if (cl.count > 1) {
        ctx.lineWidth = 0.75;
        ctx.strokeStyle = 'rgba(148, 176, 212, 0.16)';
        ctx.stroke();
      }
    });

    // 2. خطوط ربط منحنية ناعمة (S-Curve Bezier) من السعر الحقيقي إلى موضع الشارة المرتبة
    solvedBadges.forEach((b) => {
      const ay = Math.round(b.axisY) + 0.5;
      const rawSnap = Math.round(Math.max(4, Math.min(h - 4, b.rawY))) + 0.5;
      if (Math.abs(ay - rawSnap) < 2) return;
      const col = b.color || '#38bdf8';
      ctx.save();
      ctx.globalAlpha = b.isDimmed ? 0.30 : (b.isFocused ? 0.95 : 0.72);
      ctx.strokeStyle = this._hexToRgba(col, 0.9);
      ctx.lineWidth = b.isFocused ? 1.2 : 0.85;
      ctx.beginPath();
      ctx.moveTo(maxPlotX - 3, rawSnap);
      ctx.bezierCurveTo(maxPlotX - 0.5, rawSnap, maxPlotX - 0.5, ay, axisPillX, ay);
      ctx.stroke();
      ctx.restore();
    });

    // 3. رسم الشارات الزجاجية الموحدة (صفر fillRect/strokeRect — مسارات دائرية بالكامل)
    solvedBadges.forEach((b) => {
      if (!b.priceText || b.priceText === '--') return;
      const col = b.color || '#38bdf8';
      const bh = b.badgeH || (isMobile ? 14 : 15);
      const ay = Math.round(b.axisY) + 0.5;
      const py = ay - bh * 0.5;

      ctx.save();
      ctx.globalAlpha = b.isDimmed ? 0.42 : 1;

      this._drawPatternRoundedPill(ctx, axisPillX, py, axisPillW, bh, 3.5);
      ctx.fillStyle = (b.kind === 'pattern' || b.kind === 'liq')
        ? this._hexToRgba(col, b.isFocused ? 0.28 : 0.18)
        : (b.kind === 'alert' ? 'rgba(245, 158, 11, 0.16)' : 'rgba(8, 13, 22, 0.97)');
      ctx.fill();
      if (b.kind !== 'trade') {
        // طبقة عازلة خفيفة لمنع تسرب أرقام المحور الخلفية عبر الشارة
        ctx.fillStyle = 'rgba(4, 8, 16, 0.62)';
        ctx.fill();
        this._drawPatternRoundedPill(ctx, axisPillX, py, axisPillW, bh, 3.5);
        ctx.fillStyle = (b.kind === 'pattern' || b.kind === 'liq')
          ? this._hexToRgba(col, b.isFocused ? 0.28 : 0.18)
          : (b.kind === 'alert' ? 'rgba(245, 158, 11, 0.18)' : 'rgba(15, 23, 42, 0.65)');
        ctx.fill();
      }
      ctx.lineWidth = b.isFocused ? 1.3 : 0.95;
      ctx.strokeStyle = this._hexToRgba(col, b.isFocused ? 1 : 0.78);
      ctx.stroke();

      // شريط لوني متوهج موحّد على الحافة اليسرى لكل شارة
      this._drawPatternRoundedPill(ctx, axisPillX + 1, py + 2, 2.5, Math.max(4, bh - 4), 1);
      ctx.fillStyle = col;
      ctx.fill();

      const priceFont = `700 ${axisFontSz}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      const tagFont = `800 ${tagFontSz}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      ctx.font = priceFont;
      const priceW = Math.ceil(ctx.measureText(b.priceText).width);
      ctx.font = tagFont;
      const tagTxt = b.tag ? String(b.tag) : '';
      const tagW = tagTxt ? Math.ceil(ctx.measureText(tagTxt).width) : 0;
      const showTag = Boolean(tagTxt && (tagW + priceW + 13) <= axisPillW);

      ctx.direction = 'ltr';
      ctx.textBaseline = 'middle';
      if (showTag) {
        ctx.font = tagFont;
        ctx.textAlign = 'left';
        ctx.fillStyle = (b.kind === 'pattern' || b.kind === 'liq') ? '#e6edf7' : col;
        ctx.fillText(tagTxt, axisPillX + 5.5, ay + 0.3);

        ctx.font = priceFont;
        ctx.textAlign = 'right';
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(b.priceText, axisPillX + axisPillW - 3.5, ay + 0.3);
      } else {
        ctx.font = priceFont;
        ctx.textAlign = 'center';
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(b.priceText, axisPillX + axisPillW * 0.5 + 1.5, ay + 0.3, Math.max(20, axisPillW - 6));
      }
      ctx.restore();
    });

    ctx.restore();
  },

  drawVipOverlays(ctx, w, h, bgCtx = null) {
    const activeSeries = this.getActiveMainSeries();
    if (!activeSeries || !this.mainChart) return;
    ctx.save();

    const zoneCtx = bgCtx || ctx;
    const occupiedTradeYs = [];
    const occupiedAxisYs = [];
    const axisBadges = [];
    const occupiedRects = [];
    const isMobile = window.innerWidth <= 768;
    const priceScaleW = isMobile ? 62 : 75;
    const maxPlotX = Math.max(40, w - priceScaleW);
    const timeScale = this.mainChart.timeScale();
    const safeOverlayBox = this._getOverlaySafeBox(isMobile, w, h, maxPlotX);
    const safeOverlayRects = this._getOverlaySafeRects(isMobile, w, h, maxPlotX, safeOverlayBox);
    for (let i = 0; i < safeOverlayRects.length; i++) occupiedRects.push(safeOverlayRects[i]);
    const candleEnv = this._buildCandleObstacleMap(this.candlesData, timeScale, activeSeries, w, h, maxPlotX);
    const hudPayload = { patterns: [], liqZones: [], paList: [], heatZones: [], smc: null, footprint: null, vp: this._lastVpLevels || null };
    const lastBarForAxis = (this.candlesData && this.candlesData.length) ? this.candlesData[this.candlesData.length - 1] : null;
    const liveCloseForAxis = lastBarForAxis ? Number(lastBarForAxis.close || 0) : 0;
    const livePriceYForAxis = liveCloseForAxis > 0 ? activeSeries.priceToCoordinate(liveCloseForAxis) : null;

    // A. رسم الصفقة المدمج: بداية دقيقة عند شمعة التوصية + تلاشي ذكي فوق الشموع + مدرج العائد/المخاطرة بالهامش الأيمن
    if (this.activeTradeSetup && this.showTradeSetupOverlay && this.candlesData && this.candlesData.length > 0) {
      const st = this.activeTradeSetup;
      const isTp1Done = Boolean(st.tp1Reached || st.lifecycleStatus === 'TP1' || st.tp2Reached || st.lifecycleStatus === 'TP2');
      const isTp2Done = Boolean(st.tp2Reached || st.lifecycleStatus === 'TP2');
      const isBeLocked = Boolean(
        isTp1Done ||
        (Number(st.trailingSl || 0) >= Number(st.entry || 0) - 1e-6 && Number(st.trailingSl || 0) > Number(st.sl || 0))
      );
      const effSlPrice = Number(st.trailingSl || st.sl || 0);

      const yEntry = activeSeries.priceToCoordinate(Number(st.entry));
      const yTp1 = activeSeries.priceToCoordinate(Number(st.tp1));
      const yTp2 = st.tp2 > 0 ? activeSeries.priceToCoordinate(Number(st.tp2)) : null;
      const ySl = effSlPrice > 0 ? activeSeries.priceToCoordinate(effSlPrice) : null;

      // تثبيت البداية الدقيقة على شمعة صدور التوصية عبر جميع الفريمات مع التحقق من ملامسة السعر
      const nBars = this.candlesData.length;
      const { startLogical, isExactCandleInView } = this.resolveSignalStartCandle(st);

      let rawX1 = isExactCandleInView ? timeScale.logicalToCoordinate(startLogical) : 2;
      if (isExactCandleInView && rawX1 == null && this.candlesData[startLogical]) {
        rawX1 = timeScale.timeToCoordinate(this.candlesData[startLogical].time);
      }

      if (rawX1 != null && rawX1 < maxPlotX - 12) {
        const lineStartX = isExactCandleInView
          ? Math.max(2, Math.min(rawX1, maxPlotX - 24))
          : 2;
        const lastIdx = nBars - 1;
        let lastCandleX = timeScale.logicalToCoordinate(lastIdx);
        if (lastCandleX == null && this.candlesData[lastIdx]) {
          lastCandleX = timeScale.timeToCoordinate(this.candlesData[lastIdx].time);
        }
        let barStep = 8;
        if (lastIdx > 0 && lastCandleX != null) {
          const prevX = timeScale.logicalToCoordinate(lastIdx - 1);
          if (prevX != null && Number.isFinite(lastCandleX - prevX) && Math.abs(lastCandleX - prevX) >= 2) {
            barStep = Math.abs(lastCandleX - prevX);
          }
        }
        const candleZoneEndX = lastCandleX != null
          ? Math.max(lineStartX, Math.min(maxPlotX, lastCandleX + Math.max(4, barStep * 0.45)))
          : lineStartX;

        const marginSpace = maxPlotX - Math.max(lineStartX, candleZoneEndX);
        const hasMarginGauge = Boolean(marginSpace >= (isMobile ? 28 : 42) && yEntry != null && Number.isFinite(yEntry));
        const gaugeX = hasMarginGauge ? (maxPlotX - (isMobile ? 7 : 9)) : maxPlotX;
        const lineEndX = gaugeX;
        const lineSpan = lineEndX - lineStartX;

        if (lineSpan >= 18) {
          const hexToRgba = (hex, alpha) => {
            const cleanHex = String(hex || '#38bdf8').replace('#', '');
            if (cleanHex.length !== 6) return `rgba(56, 189, 248, ${alpha})`;
            const r = parseInt(cleanHex.slice(0, 2), 16) || 0;
            const g = parseInt(cleanHex.slice(2, 4), 16) || 0;
            const b = parseInt(cleanHex.slice(4, 6), 16) || 0;
            return `rgba(${r}, ${g}, ${b}, ${alpha})`;
          };

          const fmtTradePrice = (p) => {
            const n = Number(p || 0);
            return n > 0 ? n.toFixed(n < 2 ? 3 : 2) : '--';
          };

          const drawRoundedPill = (rx, ry, rw, rh, rad) => {
            const r = Math.min(rad, rw * 0.5, rh * 0.5);
            ctx.beginPath();
            ctx.moveTo(rx + r, ry);
            ctx.lineTo(rx + rw - r, ry);
            ctx.quadraticCurveTo(rx + rw, ry, rx + rw, ry + r);
            ctx.lineTo(rx + rw, ry + rh - r);
            ctx.quadraticCurveTo(rx + rw, ry + rh, rx + rw - r, ry + rh);
            ctx.lineTo(rx + r, ry + rh);
            ctx.quadraticCurveTo(rx, ry + rh, rx, ry + rh - r);
            ctx.lineTo(rx, ry + r);
            ctx.quadraticCurveTo(rx, ry, rx + r, ry);
            ctx.closePath();
          };

          ctx.save();
          ctx.beginPath();
          ctx.rect(0, 0, maxPlotX, h);
          ctx.clip();

          // 1. منارة الانطلاق أسفل ذيل شمعة التوصية وشعاع عمودي خفيف نحو نقطة الدخول ونقطة الارتكاز
          const sigCandle = this.candlesData[startLogical];
          const sigLowCoord = sigCandle && Number(sigCandle.low || 0) > 0
            ? activeSeries.priceToCoordinate(Number(sigCandle.low))
            : null;
          if (isExactCandleInView && rawX1 >= 4 && rawX1 <= maxPlotX - 6 && yEntry != null && Number.isFinite(yEntry)) {
            const baseCandleY = (sigLowCoord != null && Number.isFinite(sigLowCoord))
              ? Math.max(sigLowCoord, yEntry)
              : yEntry;
            const beaconY = Math.min(h - 10, Math.max(14, baseCandleY + 11));
            const triX = Math.round(rawX1) + 0.5;
            ctx.save();
            if (beaconY - 6 > yEntry + 2 && yEntry >= 2 && beaconY <= h - 2) {
              const stemGrad = ctx.createLinearGradient(triX, beaconY - 6, triX, yEntry);
              stemGrad.addColorStop(0, 'rgba(16, 185, 129, 0.55)');
              stemGrad.addColorStop(1, 'rgba(56, 189, 248, 0.14)');
              ctx.strokeStyle = stemGrad;
              ctx.lineWidth = 1;
              ctx.setLineDash([2, 2]);
              ctx.beginPath();
              ctx.moveTo(triX, beaconY - 6);
              ctx.lineTo(triX, yEntry);
              ctx.stroke();
            }
            ctx.setLineDash([]);
            ctx.fillStyle = '#10b981';
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
            ctx.lineWidth = 0.8;
            ctx.beginPath();
            ctx.moveTo(triX, beaconY - 6);
            ctx.lineTo(triX - 4.5, beaconY + 1);
            ctx.lineTo(triX + 4.5, beaconY + 1);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();

            if (yEntry >= 2 && yEntry <= h - 2) {
              ctx.fillStyle = '#38bdf8';
              ctx.strokeStyle = '#020617';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.arc(triX, Math.round(yEntry) + 0.5, 2.6, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            }
            ctx.restore();
          }

          // 2. خطوط المستويات بتلاشي ذكي فوق الشموع (22%) ثم سطوع كامل بالهامش الفارغ يمينها
          const buildSmartFadeStroke = (snapY, hexColor) => {
            if (lineSpan < 16) return hexColor;
            const grad = ctx.createLinearGradient(lineStartX, snapY, lineEndX, snapY);
            if (candleZoneEndX > lineStartX + 24 && lineEndX > candleZoneEndX + 14) {
              const sFadeIn = Math.max(0.05, Math.min(0.45, 18 / lineSpan));
              const sCandleEnd = Math.max(sFadeIn + 0.02, Math.min(0.82, ((candleZoneEndX - lineStartX) + 8) / lineSpan));
              const sBright = Math.max(sCandleEnd + 0.02, Math.min(0.95, ((candleZoneEndX - lineStartX) + 26) / lineSpan));
              grad.addColorStop(0, hexToRgba(hexColor, 0.88));
              grad.addColorStop(sFadeIn, hexToRgba(hexColor, 0.22));
              grad.addColorStop(sCandleEnd, hexToRgba(hexColor, 0.24));
              grad.addColorStop(sBright, hexToRgba(hexColor, 0.90));
              grad.addColorStop(1, hexToRgba(hexColor, 1.0));
            } else {
              grad.addColorStop(0, hexToRgba(hexColor, 0.85));
              grad.addColorStop(1, hexToRgba(hexColor, 1.0));
            }
            return grad;
          };

          // 3. المدرج الرأسي للعائد والمخاطرة في الهامش الأيمن فقط (بدون أي مربعات أو تغطية للشموع)
          if (hasMarginGauge) {
            const gX = Math.round(gaugeX) + 0.5;
            const clampY = (y) => Math.max(4, Math.min(h - 4, y));
            const yTopTarget = (yTp2 != null && Number.isFinite(yTp2)) ? yTp2 : yTp1;
            ctx.save();
            ctx.lineCap = 'butt';
            ctx.setLineDash([]);
            if (yTopTarget != null && Number.isFinite(yTopTarget) && yTopTarget < yEntry - 2) {
              ctx.strokeStyle = 'rgba(16, 185, 129, 0.88)';
              ctx.lineWidth = 3.5;
              ctx.beginPath();
              ctx.moveTo(gX, clampY(yTopTarget));
              ctx.lineTo(gX, clampY(yEntry));
              ctx.stroke();

              ctx.lineWidth = 1.2;
              [yTopTarget, yTp1].forEach(yt => {
                if (yt != null && Number.isFinite(yt) && yt >= 4 && yt <= h - 4) {
                  const sy = Math.round(yt) + 0.5;
                  ctx.beginPath();
                  ctx.moveTo(gX - 4, sy);
                  ctx.lineTo(gX + 2, sy);
                  ctx.stroke();
                }
              });
            }
            if (ySl != null && Number.isFinite(ySl) && Math.abs(ySl - yEntry) > 2) {
              ctx.strokeStyle = isBeLocked ? 'rgba(245, 158, 11, 0.92)' : 'rgba(239, 68, 68, 0.88)';
              ctx.lineWidth = 3.5;
              ctx.beginPath();
              ctx.moveTo(gX, clampY(yEntry));
              ctx.lineTo(gX, clampY(ySl));
              ctx.stroke();

              const sySl = Math.round(clampY(ySl)) + 0.5;
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.moveTo(gX - 4, sySl);
              ctx.lineTo(gX + 2, sySl);
              ctx.stroke();
            }
            const syEn = Math.round(clampY(yEntry)) + 0.5;
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(gX - 5, syEn);
            ctx.lineTo(gX + 3, syEn);
            ctx.stroke();
            ctx.restore();
          }

          // 4. تجميع المستويات وحساب الترتيب السعري الحقيقي ومنع أي تصادم رأسي أو مع السعر الحي
          const entryRr = st.rrRatio != null && Number(st.rrRatio) > 0
            ? (isMobile ? ` ${st.rrRatio}x` : ` · 1:${st.rrRatio}`)
            : '';
          const entryLabel = `ENTRY${entryRr}`;
          const tp1Base = st.netTp1Pct != null ? `TP1 +${st.netTp1Pct}%` : 'TP1';
          const tp1Label = isTp1Done ? `${tp1Base} ✓` : tp1Base;
          const slLabel = isBeLocked
            ? 'SL→BE'
            : (st.riskPct != null ? `SL -${st.riskPct}%` : 'SL');
          const tp2Base = st.tp2 > 0 ? 'TP2' : '';
          const tp2Label = (tp2Base && isTp2Done) ? `${tp2Base} ✓` : tp2Base;

          const levels = [];
          const pushLevel = (key, rawY, priceVal, color, textColor, lineW, dashArr, label, tag, preferAbove = false) => {
            if (rawY == null || !Number.isFinite(rawY) || rawY < 4 || rawY > h - 4) return;
            levels.push({
              key,
              tag,
              price: Number(priceVal || 0),
              rawY,
              labelY: rawY,
              axisY: rawY,
              priceText: fmtTradePrice(priceVal),
              color,
              textColor,
              lineW,
              dashArr,
              label,
              preferAbove
            });
          };

          if (st.tp2 > 0) pushLevel('tp2', yTp2, st.tp2, '#22c55e', '#4ade80', 1.0, [3, 3], tp2Label, 'T2', true);
          pushLevel('tp1', yTp1, st.tp1, '#10b981', '#34d399', 1.1, [5, 3], tp1Label, 'T1', true);
          pushLevel('sl', ySl, effSlPrice, isBeLocked ? '#f59e0b' : '#ef4444', isBeLocked ? '#fbbf24' : '#fb7185', 1.1, [5, 3], slLabel, isBeLocked ? 'BE' : 'SL', false);
          pushLevel('entry', yEntry, st.entry, '#38bdf8', '#7dd3fc', 1.25, [], entryLabel, 'E', true);

          // رسم خطوط المستويات الأفقية عند إحداثياتها الدقيقة
          levels.forEach((lv) => {
            const snapY = Math.round(lv.rawY) + 0.5;
            ctx.save();
            ctx.strokeStyle = buildSmartFadeStroke(snapY, lv.color);
            ctx.lineWidth = lv.lineW;
            ctx.setLineDash(lv.dashArr);
            ctx.beginPath();
            ctx.moveTo(lineStartX, snapY);
            ctx.lineTo(lineEndX, snapY);
            ctx.stroke();
            ctx.restore();
          });

          // ترتيب المستويات تصاعدياً حسب Y (الأعلى سعراً فوق والأدنى أسفل) لمنع تقاطع ENTRY و BE
          levels.sort((a, b) => (Number(b.price) - Number(a.price)) || (a.rawY - b.rawY));

          const inlinePitch = isMobile ? 16 : 18;
          this._packMonotonicPartition(levels, 12, Math.max(24, h - 22), inlinePitch, isMobile ? 14 : 15, 'labelY');

          // 5. رسم الشارات الزجاجية المدمجة داخل الهامش الأيمن بدون حجب الشموع
          if (lineSpan >= 52) {
            const labelX = hasMarginGauge ? (gaugeX - 8) : (lineEndX - 6);
            const pillH = isMobile ? 14 : 15;
            const fontSize = isMobile ? 9.5 : 10;
            ctx.save();
            ctx.setLineDash([]);
            ctx.font = `700 ${fontSize}px Inter, sans-serif`;
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            ctx.direction = 'ltr';

            levels.forEach((lv) => {
              if (!lv.label) return;
              const finalY = Math.round(lv.labelY) + 0.5;
              occupiedTradeYs.push(finalY);
              const snapRawY = Math.round(lv.rawY) + 0.5;
              if (Math.abs(finalY - snapRawY) >= 2.5) {
                ctx.strokeStyle = hexToRgba(lv.color, 0.55);
                ctx.lineWidth = 0.85;
                ctx.beginPath();
                ctx.moveTo(gaugeX - 1.5, snapRawY);
                ctx.lineTo(labelX + 2, finalY);
                ctx.stroke();
              }

              const tw = Math.ceil(ctx.measureText(lv.label).width);
              const padX = 5;
              const pillW = tw + padX * 2 + 2;
              const pillX = labelX - pillW;
              const pillY = finalY - pillH * 0.5;
              if (pillX < 4) return;
              occupiedRects.push({ x1: pillX, y1: pillY, x2: pillX + pillW, y2: pillY + pillH });

              drawRoundedPill(pillX, pillY, pillW, pillH, 4);
              ctx.fillStyle = 'rgba(4, 8, 15, 0.88)';
              ctx.fill();
              ctx.lineWidth = 0.9;
              ctx.strokeStyle = hexToRgba(lv.color, 0.58);
              ctx.stroke();

              // شريط لوني جانبي رفيع للتمييز الفوري للمستوى
              drawRoundedPill(pillX + pillW - 2.5, pillY + 2, 2, pillH - 4, 1);
              ctx.fillStyle = lv.color;
              ctx.fill();

              ctx.fillStyle = lv.textColor;
              ctx.fillText(lv.label, labelX - padX - 1, finalY + 0.25);
            });
            ctx.restore();
          }

          ctx.restore(); // إنهاء قص منطقة الرسم قبل إضافة بطاقات الأسعار لسلم المحور الموحد

          // 6. إدراج مستويات الصفقة داخل سلم المحور الرأسي الموحد (ضمان الترتيب السعري الصارم فوق/أسفل السعر الحي)
          levels.forEach((lv) => {
            if (!lv.priceText || lv.priceText === '--') return;
            axisBadges.push({
              kind: 'trade',
              tag: lv.tag,
              price: lv.price,
              rawY: lv.rawY,
              priceText: lv.priceText,
              color: lv.color,
              preferAbove: lv.preferAbove,
              priority: 1
            });
          });
        }
      }
    }

    const pendingLabels = [];
    const safeTopY = isMobile ? 10 : 8;
    const safeBotY = Math.max(safeTopY + 24, h - 20);

    // B. VIP Heat-Zones (Persistent Bid/Ask Walls) — التظليل خلف الشموع بالكامل، التسميات خارج الشموع
    if (this.activeIndicators.vip_heat_zones && this.quantOverlayData?.book?.heatZones?.length) {
      const hzCfg = this.getIndicatorSettings('vip_heat_zones');
      const maxZ = Math.max(1, Number(hzCfg.maxZones || 6));
      const bidCol = hzCfg.bidColor || '#10b981';
      const askCol = hzCfg.askColor || '#ef4444';
      const hzAlpha = Math.max(0.06, Math.min(0.32, (Number(hzCfg.opacity ?? 16) || 16) / 100));
      const hzSlice = this.quantOverlayData.book.heatZones.slice(0, maxZ);
      hudPayload.heatZones = hzSlice;
      for (const hz of hzSlice) {
        const y = activeSeries.priceToCoordinate(hz.price);
        if (y == null) continue;
        const isBid = hz.side === 'BID';
        const col = isBid ? bidCol : askCol;
        zoneCtx.save();
        zoneCtx.fillStyle = this._hexToRgba(col, hzAlpha);
        zoneCtx.fillRect(0, y - 4, maxPlotX, 8);
        zoneCtx.restore();
        pendingLabels.push({
          text: `${hz.side} ${this.formatChartPrice(hz.price)} (${Math.round((hz.avgQty || 0) / 1000)}k)`,
          y: y - 14,
          color: col,
          anchorX: maxPlotX - 6
        });
      }
    }

    // C. VIP SMC (FVG & Order Blocks) — التظليل خلف الشموع بالكامل، التسميات خارج الشموع
    if (this.activeIndicators.vip_smc && this.quantOverlayData?.smc) {
      const smcCfg = this.getIndicatorSettings('vip_smc');
      const fvgCol = smcCfg.color || '#38bdf8';
      const obCol = smcCfg.obColor || '#fbbf24';
      const smcAlpha = Math.max(0.06, Math.min(0.30, (Number(smcCfg.opacity ?? 14) || 14) / 100));
      const smc = this.quantOverlayData.smc;
      hudPayload.smc = smc;
      for (const fvg of (smc.fvgZones || [])) {
        const yTop = activeSeries.priceToCoordinate(fvg.top);
        const yBot = activeSeries.priceToCoordinate(fvg.bottom);
        if (yTop == null || yBot == null) continue;
        const zTop = Math.min(yTop, yBot);
        const zH = Math.max(3, Math.abs(yBot - yTop));
        const col = fvg.type === 'bullish' ? fvgCol : '#f43f5e';
        zoneCtx.save();
        zoneCtx.fillStyle = this._hexToRgba(col, smcAlpha);
        zoneCtx.fillRect(w * 0.45, zTop, Math.max(10, maxPlotX - w * 0.45), zH);
        zoneCtx.restore();
        pendingLabels.push({ text: 'FVG', y: zTop + zH * 0.5 - 7, color: col, anchorX: maxPlotX - 4 });
      }
      for (const ob of (smc.orderBlocks || [])) {
        const yTop = activeSeries.priceToCoordinate(ob.top);
        const yBot = activeSeries.priceToCoordinate(ob.bottom);
        if (yTop == null || yBot == null) continue;
        const zTop = Math.min(yTop, yBot);
        const zH = Math.max(4, Math.abs(yBot - yTop));
        zoneCtx.save();
        zoneCtx.strokeStyle = this._hexToRgba(obCol, 0.62);
        zoneCtx.lineWidth = 1;
        zoneCtx.strokeRect(w * 0.35, zTop, Math.max(10, maxPlotX - w * 0.35), zH);
        zoneCtx.restore();
        pendingLabels.push({ text: 'OB', y: zTop - 15, color: obCol, anchorX: maxPlotX - 4 });
      }
    }

    // D. VIP Footprint Divergence (لا يُثبت فوق شريط OHLC أو الشموع)
    if (this.activeIndicators.vip_footprint && this.quantOverlayData?.tape?.cvdDivergence && this.quantOverlayData.tape.cvdDivergence !== 'none') {
      const fpCfg = this.getIndicatorSettings('vip_footprint');
      const divType = this.quantOverlayData.tape.cvdDivergence;
      const isBull = divType === 'bullish';
      hudPayload.footprint = { type: divType, label: isBull ? 'امتصاص شرائي CVD' : 'تصريف بيعي CVD' };
      pendingLabels.push({
        text: isBull ? 'Footprint: CVD +' : 'Footprint: CVD -',
        y: safeOverlayBox.y2 + 6,
        color: isBull ? (fpCfg.color || '#10b981') : '#f43f5e',
        anchorX: Math.max(8, safeOverlayBox.x1 + 4)
      });
    }

    // D1. أولوية 1: VIP Classical Chart Patterns & Measured-Move Targets (تظليل وهيكل خلف الشموع + كبسولة خارج الشموع + محور)
    if (this.activeIndicators.vip_chart_patterns && this.candlesData && this.candlesData.length >= 16) {
      hudPayload.patterns = this.drawClassicalPatternsOverlay(
        ctx, zoneCtx, w, h, maxPlotX, priceScaleW, timeScale, activeSeries,
        occupiedTradeYs, occupiedRects, candleEnv, occupiedAxisYs, safeOverlayBox, axisBadges
      ) || [];
    }

    // D2. أولوية 2: VIP Liquidity Zones (مناطق خلف الشموع + إبراز الأقرب أعلى وأسفل الشمعة الحالية + كبسولات ومحور)
    if (this.activeIndicators.vip_liquidity && this.candlesData && this.candlesData.length >= 8) {
      hudPayload.liqZones = this.drawLiquidityZonesOverlay(
        ctx, w, h, maxPlotX, timeScale, activeSeries, zoneCtx,
        occupiedTradeYs, occupiedRects, candleEnv, safeOverlayBox, axisBadges
      ) || [];
    }

    // D3. أولوية 3: VIP Price Action Candlestick Patterns (لا ترسم أسهم أو تسميات فوق النماذج أو السيولة أو الشموع)
    if (this.activeIndicators.vip_price_action && this.candlesData && this.candlesData.length >= 5) {
      hudPayload.paList = this.drawPriceActionOverlay(
        ctx, w, h, maxPlotX, timeScale, activeSeries,
        occupiedRects, candleEnv, safeOverlayBox
      ) || [];
    }

    // D4. تسميات Volume Profile / Heat-Zones / SMC / Footprint في المساحات الفارغة فقط خارج الشموع
    const deferredVp = Array.isArray(this._vpDrawLabels) ? this._vpDrawLabels : [];
    for (const vpl of deferredVp) {
      pendingLabels.push({ text: vpl.text, y: vpl.y - 7, color: vpl.color, anchorX: maxPlotX - 6 });
    }
    if (pendingLabels.length > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, maxPlotX, h);
      ctx.clip();
      const tagFont = `700 ${isMobile ? 8.5 : 9.5}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      for (const lbl of pendingLabels) {
        if (!lbl || !lbl.text) continue;
        ctx.font = tagFont;
        const tw = Math.ceil(ctx.measureText(lbl.text).width);
        const pillW = Math.min(maxPlotX - 12, tw + 10);
        const pillH = isMobile ? 14 : 15;
        const cands = [];
        if (candleEnv.lastCandleX >= 0 && candleEnv.lastCandleX + 8 + pillW <= maxPlotX - 4) {
          cands.push({ x: maxPlotX - pillW - 4, y: lbl.y });
          cands.push({ x: candleEnv.lastCandleX + 8, y: lbl.y });
        }
        cands.push({ x: lbl.anchorX - pillW, y: lbl.y });
        cands.push({ x: 6, y: lbl.y });
        for (let sx = maxPlotX - pillW - 6; sx >= 6; sx -= 22) {
          cands.push({ x: sx, y: lbl.y });
        }
        const placed = this._findClearPillPos(cands, pillW, pillH, candleEnv, occupiedRects, maxPlotX, safeTopY, safeBotY, true, 2);
        if (!placed) continue;
        occupiedRects.push(placed.rect);
        this._drawSmartTagPill(ctx, placed.x, placed.y, pillW, pillH, lbl.text, lbl.color, 0.76, tagFont);
      }
      ctx.restore();
    }

    // D5. جمع تنبيهات السعر وخط افتتاح الجلسة ثم رسم سلم المحور الرأسي الموحّد والمرتب سعرياً بالكامل
    if (Array.isArray(this.alertLines) && this.alertLines.length) {
      this.alertLines.forEach((a) => {
        const p = Number(a && a.price != null ? a.price : a);
        if (!(p > 0)) return;
        const ay = activeSeries.priceToCoordinate(p);
        if (ay == null || !Number.isFinite(ay) || ay < 4 || ay > h - 4) return;
        axisBadges.push({
          kind: 'alert',
          tag: '!',
          price: p,
          rawY: ay,
          priceText: this.formatChartPrice(p),
          color: '#f59e0b',
          preferAbove: false,
          priority: 3
        });
      });
    }
    if (this._sessionRefPriceVal > 0 && this.sessionLineSeries && activeSeries === this.sessionLineSeries) {
      const oy = activeSeries.priceToCoordinate(this._sessionRefPriceVal);
      if (oy != null && Number.isFinite(oy) && oy >= 4 && oy <= h - 4) {
        axisBadges.push({
          kind: 'open',
          tag: 'OP',
          price: this._sessionRefPriceVal,
          rawY: oy,
          priceText: this.formatChartPrice(this._sessionRefPriceVal),
          color: '#94a3b8',
          preferAbove: false,
          priority: 4
        });
      }
    }
    if (axisBadges.length > 0) {
      const sortedAxis = this._solveUnifiedAxisLadder(
        axisBadges,
        liveCloseForAxis,
        livePriceYForAxis,
        isMobile ? 10 : 10,
        Math.max(24, h - (isMobile ? 26 : 24)),
        isMobile
      );
      sortedAxis.forEach((b) => occupiedAxisYs.push(b.axisY));
      this._renderUnifiedAxisLadder(ctx, sortedAxis, w, h, maxPlotX, priceScaleW, isMobile, livePriceYForAxis);
    }

    // تحديث شريط البيانات الخارجي أسفل الشارت بدون أي تغطية للشموع
    this.updateOverlaysHud(hudPayload);

    // E. خط السعر الحالي المميز (Laser Current Price Line + Live Beacon) وبطاقة السعر الاحترافية على المقياس
    this.drawDistinctCurrentPriceLine(ctx, w, h, maxPlotX, priceScaleW);

    ctx.restore();
  },

  _hexToRgba(hex, alpha = 1) {
    const clean = String(hex || '#10b981').replace('#', '');
    if (clean.length === 3) {
      const r = parseInt(clean[0] + clean[0], 16) || 16;
      const g = parseInt(clean[1] + clean[1], 16) || 185;
      const b = parseInt(clean[2] + clean[2], 16) || 129;
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    const num = parseInt(clean.slice(0, 6), 16);
    if (!Number.isFinite(num)) return `rgba(16, 185, 129, ${alpha})`;
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  },

  computeLiquidityZones(candles, cfg = {}) {
    if (!Array.isArray(candles) || candles.length < 8) return [];
    const n = candles.length;
    const last = candles[n - 1];
    const reqLen = Math.max(3, Math.min(30, parseInt(cfg.swingLen) || 10));
    const maxZones = Math.max(1, Math.min(12, parseInt(cfg.maxZones) || 5));
    const zoneMult = Math.max(0.3, Math.min(3.0, parseFloat(cfg.zoneMult) || 1.0));
    const mitigationMode = String(cfg.mitigationMode || 'Wick');
    const sideMode = String(cfg.sideMode || 'Both');

    const liveBuyCacheTag = this.quantOverlayData?.tape?.buyPct ?? 'n';
    const cacheKey = `${this.currentSymbol || ''}|${this.activeInterval || ''}|${n}|${last.time}|${last.high}|${last.low}|${last.close}|${last.volume}|${reqLen}|${maxZones}|${zoneMult}|${mitigationMode}|${sideMode}|${liveBuyCacheTag}`;
    if (this._liquidityZonesCache && this._liquidityZonesCache.key === cacheKey) {
      return this._liquidityZonesCache.zones;
    }

    // التكيّف الذكي مع عدد الشموع والفريم الزمني الحالي
    const effLen = Math.max(3, Math.min(reqLen, Math.floor((n - 2) / 4)));
    const atrPeriod = Math.min(14, n - 1);
    const atrArr = new Float64Array(n);
    const barBull = new Float64Array(n);
    const barBear = new Float64Array(n);

    for (let i = 0; i < n; i++) {
      const c = candles[i];
      const hi = Number(c.high);
      const lo = Number(c.low);
      const op = Number(c.open);
      const cl = Number(c.close);
      const vol = Math.max(0, Number(c.volume) || 0);
      const prevCl = i > 0 ? Number(candles[i - 1].close) : op;
      const tr = Math.max(hi - lo, Math.abs(hi - prevCl), Math.abs(lo - prevCl));
      atrArr[i] = i === 0 ? tr : ((atrArr[i - 1] * (atrPeriod - 1) + tr) / atrPeriod);

      // تفكيك الحجم الداخلي للشمعة بدقة مؤسسية (CLV + Body + Live Matched Tape إن وجد)
      if (Number(c.buyVolume) > 0 || Number(c.sellVolume) > 0) {
        const bv = Number(c.buyVolume) || 0;
        const sv = Number(c.sellVolume) || 0;
        barBull[i] = bv;
        barBear[i] = sv;
      } else if (vol > 0) {
        const rng = hi - lo;
        let buyRatio = cl >= op ? 0.65 : 0.35;
        if (rng > 1e-9) {
          const clv = (cl - lo) / rng;
          const bodySkew = (cl - op) / rng;
          buyRatio = Math.max(0.06, Math.min(0.94, 0.72 * clv + 0.28 * (0.5 + 0.5 * bodySkew)));
        }
        barBull[i] = vol * buyRatio;
        barBear[i] = vol * (1 - buyRatio);
      }
    }

    // تعديل آخر شمعة ببيانات تدفق الصفقات اللحظية الحقيقية إن توفرت
    const liveBuyPct = this.quantOverlayData?.tape?.buyPct;
    if (liveBuyPct != null && Number.isFinite(Number(liveBuyPct)) && (barBull[n - 1] + barBear[n - 1]) > 0) {
      const totLast = barBull[n - 1] + barBear[n - 1];
      const p = Math.max(0.05, Math.min(0.95, Number(liveBuyPct) / 100));
      barBull[n - 1] = totLast * p;
      barBear[n - 1] = totLast * (1 - p);
    }

    const candidates = [];
    for (let i = effLen; i < n - Math.max(2, Math.floor(effLen / 2)); i++) {
      const hi = Number(candles[i].high);
      const lo = Number(candles[i].low);
      let isPivotHigh = true;
      let isPivotLow = true;
      let hasDropRight = false;
      let hasBounceRight = false;
      const rightLim = Math.min(n - 1, i + effLen);
      for (let k = i - effLen; k <= rightLim; k++) {
        if (k === i) continue;
        const kHi = Number(candles[k].high);
        const kLo = Number(candles[k].low);
        if (k < i ? kHi >= hi : kHi > hi) isPivotHigh = false;
        if (k < i ? kLo <= lo : kLo < lo) isPivotLow = false;
        if (k > i && kHi < hi) hasDropRight = true;
        if (k > i && kLo > lo) hasBounceRight = true;
        if (!isPivotHigh && !isPivotLow) break;
      }
      if (!hasDropRight) isPivotHigh = false;
      if (!hasBounceRight) isPivotLow = false;

      const atrVal = Math.max(atrArr[i] || ((hi - lo) || hi * 0.01), hi * 0.002);
      const thickness = Math.max((hi - lo) * 0.35, atrVal * 0.55 * zoneMult);

      const processCandidate = (kind, top, bottom) => {
        if (!(top > bottom)) return;
        let bullSum = 0;
        let bearSum = 0;
        let endIdx = n - 1;
        const zSpan = top - bottom;

        for (let j = i; j < n; j++) {
          const bHi = Number(candles[j].high);
          const bLo = Number(candles[j].low);
          const bCl = Number(candles[j].close);
          if (j > i && mitigationMode !== 'Off') {
            const breached = kind === 'HIGH'
              ? (mitigationMode === 'Close' ? bCl > top : bHi > top)
              : (mitigationMode === 'Close' ? bCl < bottom : bLo < bottom);
            if (breached) {
              return;
            }
          }
          const ov = Math.min(top, bHi) - Math.max(bottom, bLo);
          if (ov > 0) {
            const bRng = Math.max(1e-9, bHi - bLo);
            const weight = Math.max(0.22, Math.min(1.0, ov / Math.min(zSpan, bRng)));
            bullSum += barBull[j] * weight;
            bearSum += barBear[j] * weight;
          }
        }

        const totalVol = bullSum + bearSum;
        if (totalVol <= 0) return;
        const bullPct = (bullSum / totalVol) * 100;
        const bearPct = 100 - bullPct;
        const netDelta = bullSum - bearSum;

        if (sideMode === 'Bull' && netDelta < 0) return;
        if (sideMode === 'Bear' && netDelta >= 0) return;

        candidates.push({
          kind,
          startIdx: i,
          endIdx,
          startTime: Number(candles[i].time),
          endTime: Number(candles[endIdx].time),
          top,
          bottom,
          mid: (top + bottom) / 2,
          bullVol: bullSum,
          bearVol: bearSum,
          totalVol,
          bullPct,
          bearPct,
          netDelta
        });
      };

      if (isPivotHigh) {
        processCandidate('HIGH', hi, Math.max(lo, hi - thickness));
      }
      if (isPivotLow) {
        processCandidate('LOW', Math.min(hi, lo + thickness), lo);
      }
    }

    // ترتيب الأحدث أولاً مع استبعاد أي منطقة تم اختراقها أو كسرها
    candidates.sort((a, b) => b.startIdx - a.startIdx);
    const selected = [];
    for (const z of candidates) {
      // تجنب تداخل النطاقات المتطابقة سعرياً حتى تكون المناطق واضحة ومقروءة
      const overlaps = selected.some(s => Math.abs(s.mid - z.mid) < Math.max(s.top - s.bottom, z.top - z.bottom) * 0.9);
      if (!overlaps) {
        selected.push(z);
        if (selected.length >= maxZones) break;
      }
    }

    this._liquidityZonesCache = { key: cacheKey, zones: selected };
    return selected;
  },

  _formatLiquidityDelta(val) {
    const abs = Math.abs(Number(val) || 0);
    const sign = val < 0 ? '-' : '';
    if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
    return `${sign}${Math.round(abs)}`;
  },

  _resolveNearestLiquidityZones(zones, refPrice) {
    if (!Array.isArray(zones) || !zones.length || !Number.isFinite(refPrice) || !(refPrice > 0)) {
      return { aboveIdx: -1, belowIdx: -1 };
    }
    let aboveIdx = -1;
    let aboveDist = Infinity;
    let belowIdx = -1;
    let belowDist = Infinity;

    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (!z) continue;
      const top = Number(z.top);
      const bot = Number(z.bottom);
      if (!(top > bot)) continue;
      const mid = Number.isFinite(Number(z.mid)) ? Number(z.mid) : (top + bot) * 0.5;
      if (bot >= refPrice) {
        const dist = bot - refPrice;
        if (dist < aboveDist) {
          aboveDist = dist;
          aboveIdx = i;
        }
      } else if (top <= refPrice) {
        const dist = refPrice - top;
        if (dist < belowDist) {
          belowDist = dist;
          belowIdx = i;
        }
      } else {
        // المنطقة تحيط بالسعر الحالي: تُصنف حسب نوعها/منتصفها بمسافة صفر دون شغل الخانتين معاً
        const preferAbove = z.kind === 'HIGH' ? true : (z.kind === 'LOW' ? false : mid >= refPrice);
        if (preferAbove) {
          if (0 < aboveDist) {
            aboveDist = 0;
            aboveIdx = i;
          }
        } else if (0 < belowDist) {
          belowDist = 0;
          belowIdx = i;
        }
      }
    }
    return { aboveIdx, belowIdx };
  },

  drawLiquidityZonesOverlay(fgCtx, w, h, maxPlotX, timeScale, activeSeries, bgCtx = null, occupiedTradeYs = [], occupiedRects = [], candleEnv = null, safeOverlayBox = null, axisBadges = null) {
    const cfg = this.getIndicatorSettings('vip_liquidity');
    const zones = this.computeLiquidityZones(this.candlesData, cfg);
    if (!zones.length) return [];

    const zoneCtx = bgCtx || fgCtx;
    const isMobile = w < 520;
    const bullCol = cfg.bullColor || '#10b981';
    const bearCol = cfg.bearColor || '#ef4444';
    const opPct = Math.max(10, Math.min(90, Number(cfg.opacity ?? 35) || 35));
    const fillAlpha = opPct / 100;
    const highlightMode = cfg.highlightMode === 'All' ? 'All' : 'Nearest';
    const isNearestMode = highlightMode === 'Nearest';

    // الشفافية الباهتة المعتادة لباقي المناطق (تبقى كما هي بدون تغيير بصري)
    const effFill = Math.min(0.26, fillAlpha * 0.48);
    const effTint = effFill * 0.24;
    const bullTint = this._hexToRgba(bullCol, effTint);
    const bullFill = this._hexToRgba(bullCol, effFill);
    const bearTint = this._hexToRgba(bearCol, effTint);
    const bearFill = this._hexToRgba(bearCol, effFill);

    // شفافية أوضح ومتزنة لأقرب منطقة أعلى وأقرب منطقة أسفل الشمعة الحالية (أو المنطقة المحددة بالـ hover)
    const focusFill = Math.min(0.46, Math.max(0.28, fillAlpha * 0.96));
    const focusTint = Math.min(0.18, Math.max(0.08, focusFill * 0.36));
    const bullFocusTint = this._hexToRgba(bullCol, focusTint);
    const bullFocusFill = this._hexToRgba(bullCol, focusFill);
    const bearFocusTint = this._hexToRgba(bearCol, focusTint);
    const bearFocusFill = this._hexToRgba(bearCol, focusFill);
    const extFillAlpha = Math.min(0.13, focusFill * 0.28);

    const hl = this._highlightedOverlay;
    const hasLiqHighlight = Boolean(hl && hl.type === 'liq');

    const drawLiqRoundedPill = (c2d, rx, ry, rw, rh, rad) => {
      const r = Math.min(rad, rw * 0.5, rh * 0.5);
      c2d.beginPath();
      c2d.moveTo(rx + r, ry);
      c2d.lineTo(rx + rw - r, ry);
      c2d.quadraticCurveTo(rx + rw, ry, rx + rw, ry + r);
      c2d.lineTo(rx + rw, ry + rh - r);
      c2d.quadraticCurveTo(rx + rw, ry + rh, rx + rw - r, ry + rh);
      c2d.lineTo(rx + r, ry + rh);
      c2d.quadraticCurveTo(rx, ry + rh, rx, ry + rh - r);
      c2d.lineTo(rx, ry + r);
      c2d.quadraticCurveTo(rx, ry, rx + r, ry);
      c2d.closePath();
    };

    const lastIdx = this.candlesData.length - 1;
    const lastBar = this.candlesData[lastIdx];
    const refPrice = lastBar ? (Number(lastBar.close || 0) > 0 ? Number(lastBar.close) : Number(lastBar.open || 0)) : 0;
    const nearest = this._resolveNearestLiquidityZones(zones, refPrice);

    let lastCandleX = (candleEnv && candleEnv.lastCandleX >= 0) ? candleEnv.lastCandleX : timeScale.logicalToCoordinate(lastIdx);
    if (lastCandleX == null && lastBar) {
      lastCandleX = timeScale.timeToCoordinate(lastBar.time);
    }
    const hasActiveTrade = Boolean(this.activeTradeSetup && this.showTradeSetupOverlay);
    const pillW = isMobile ? 64 : 82;
    const pillH = isMobile ? 20 : 22;
    const maxPillRight = maxPlotX - (hasActiveTrade ? (isMobile ? 16 : 18) : 4);
    const safeTopY = 8;
    const safeBotY = Math.max(safeTopY + pillH + 4, h - 20);
    const placedZones = [];
    const zoneEntries = [];

    for (let zIdx = 0; zIdx < zones.length; zIdx++) {
      const z = zones[zIdx];
      const yTop = activeSeries.priceToCoordinate(z.top);
      const yBot = activeSeries.priceToCoordinate(z.bottom);
      if (yTop == null || yBot == null) continue;
      let yMin = Math.min(yTop, yBot);
      let yMax = Math.max(yTop, yBot);
      if (yMax < 8 || yMin > h - 18) continue;

      const liqCode = `L${zIdx + 1}`;
      const isNearestAbove = zIdx === nearest.aboveIdx;
      const isNearestBelow = zIdx === nearest.belowIdx;
      const isNearest = isNearestAbove || isNearestBelow;
      const role = isNearestAbove ? 'above' : (isNearestBelow ? 'below' : '');

      // عند تمرير الفأرة/التركيز على بطاقة معينة: نُبرزها هي ونُبهّت البقية.
      // في الوضع الافتراضي (Nearest): نُبرز أقرب أعلى وأقرب أسفل الشمعة الحالية، وتبقى البقية بالشكل الباهت كما هي.
      const isFocused = hasLiqHighlight ? (hl.index === zIdx) : (isNearestMode ? isNearest : false);
      const isDimmed = hasLiqHighlight && hl.index !== zIdx;
      const showProminent = isFocused;
      const shouldDrawPill = hasLiqHighlight ? (hl.index === zIdx) : (isNearestMode ? isNearest : true);
      const shouldAddAxisBadge = hasLiqHighlight ? (hl.index === zIdx) : (isNearestMode ? isNearest : false);

      const minBandPx = isMobile ? (showProminent ? 14 : 12) : (showProminent ? 18 : 16);
      if ((yMax - yMin) < minBandPx) {
        const yCenter = (yMin + yMax) / 2;
        yMin = yCenter - minBandPx / 2;
        yMax = yCenter + minBandPx / 2;
      }
      const bandH = yMax - yMin;
      const halfH = bandH / 2;
      const yMid = yMin + halfH;

      let x1 = timeScale.logicalToCoordinate(z.startIdx);
      if (x1 == null) x1 = timeScale.timeToCoordinate(z.startTime);
      let x2 = timeScale.logicalToCoordinate(z.endIdx);
      if (x2 == null) x2 = timeScale.timeToCoordinate(z.endTime);
      if (x1 == null || x2 == null) continue;
      if (x2 < 4 || x1 > maxPlotX - 4) continue;

      const boxLeft = Math.max(2, Math.min(x1, maxPlotX - 14));
      const boxRight = Math.max(boxLeft + 10, Math.min(x2, maxPlotX - 4));
      const boxW = boxRight - boxLeft;
      const dominantCol = z.netDelta >= 0 ? bullCol : bearCol;

      placedZones.push({
        code: liqCode,
        index: zIdx,
        top: z.top,
        bottom: z.bottom,
        mid: Number.isFinite(Number(z.mid)) ? Number(z.mid) : (Number(z.top) + Number(z.bottom)) * 0.5,
        netDelta: z.netDelta,
        bullPct: z.bullPct,
        bearPct: z.bearPct,
        isBullDom: z.netDelta >= 0,
        role,
        isNearest,
        highlightMode
      });

      zoneEntries.push({
        z,
        zIdx,
        liqCode,
        role,
        isNearestAbove,
        isNearestBelow,
        isNearest,
        isFocused,
        isDimmed,
        showProminent,
        shouldDrawPill,
        shouldAddAxisBadge,
        yMin,
        yMax,
        yMid,
        halfH,
        bandH,
        boxLeft,
        boxRight,
        boxW,
        dominantCol
      });
    }

    // 1. رسم نطاقات السيولة على الطبقة الخلفية (#chartBgOverlayCanvas) خلف الشموع تماماً:
    //    الباهتة أولاً حتى لا تغطي أبداً حدود المنطقتين البارزتين (أقرب أعلى وأقرب أسفل) أو المنطقة المميزة بـ hover.
    const bgOrdered = zoneEntries.slice().sort((a, b) => Number(a.showProminent) - Number(b.showProminent));
    for (const item of bgOrdered) {
      const { z, yMin, yMax, yMid, halfH, bandH, boxLeft, boxRight, boxW, dominantCol, isDimmed, showProminent, role } = item;
      const extRight = Math.max(boxRight, maxPlotX - 2);
      const hasRightExt = showProminent && (extRight - boxRight) > 6;

      zoneCtx.save();
      zoneCtx.globalAlpha = isDimmed ? 0.30 : (showProminent ? 1 : 0.92);
      zoneCtx.beginPath();
      zoneCtx.rect(0, 0, maxPlotX, h);
      zoneCtx.clip();

      zoneCtx.fillStyle = showProminent ? bullFocusTint : bullTint;
      zoneCtx.fillRect(boxLeft, yMin, boxW, halfH);
      zoneCtx.fillStyle = showProminent ? bullFocusFill : bullFill;
      zoneCtx.fillRect(boxLeft, yMin, Math.max(4, boxW * (z.bullPct / 100)), halfH);

      zoneCtx.fillStyle = showProminent ? bearFocusTint : bearTint;
      zoneCtx.fillRect(boxLeft, yMid, boxW, halfH);
      zoneCtx.fillStyle = showProminent ? bearFocusFill : bearFill;
      zoneCtx.fillRect(boxLeft, yMid, Math.max(4, boxW * (z.bearPct / 100)), halfH);

      // امتداد بصري خفيف للهامش الأيمن نحو محور الأسعار للمناطق البارزة فقط (بدون أي نص على bgCtx)
      if (hasRightExt) {
        zoneCtx.fillStyle = this._hexToRgba(dominantCol, extFillAlpha);
        zoneCtx.fillRect(boxRight, yMin, extRight - boxRight, bandH);
      }

      // شريط ارتكاز جانبي يوضح فوراً حدود أقرب منطقة أعلى وأقرب منطقة أسفل
      if (showProminent) {
        zoneCtx.fillStyle = this._hexToRgba(dominantCol, 0.92);
        zoneCtx.fillRect(boxLeft, yMin, 3, bandH);
      }

      // الحدود العلوية والسفلية: الحد المواجه للسعر الحالي أكثر سطوعاً وحسماً
      const topLineW = showProminent ? (role === 'below' ? 1.55 : 1.15) : 0.75;
      const botLineW = showProminent ? (role === 'above' ? 1.55 : 1.15) : 0.75;
      const topAlpha = showProminent ? (role === 'below' ? 0.95 : 0.76) : 0.28;
      const botAlpha = showProminent ? (role === 'above' ? 0.95 : 0.76) : 0.28;

      zoneCtx.strokeStyle = this._hexToRgba(bullCol, topAlpha);
      zoneCtx.lineWidth = topLineW;
      zoneCtx.beginPath();
      zoneCtx.moveTo(boxLeft, Math.round(yMin) + 0.5);
      zoneCtx.lineTo(boxRight, Math.round(yMin) + 0.5);
      zoneCtx.stroke();

      zoneCtx.strokeStyle = this._hexToRgba(bearCol, botAlpha);
      zoneCtx.lineWidth = botLineW;
      zoneCtx.beginPath();
      zoneCtx.moveTo(boxLeft, Math.round(yMax) + 0.5);
      zoneCtx.lineTo(boxRight, Math.round(yMax) + 0.5);
      zoneCtx.stroke();

      if (hasRightExt) {
        zoneCtx.setLineDash([5, 4]);
        zoneCtx.lineWidth = 0.95;
        zoneCtx.strokeStyle = this._hexToRgba(bullCol, 0.52);
        zoneCtx.beginPath();
        zoneCtx.moveTo(boxRight, Math.round(yMin) + 0.5);
        zoneCtx.lineTo(extRight, Math.round(yMin) + 0.5);
        zoneCtx.stroke();
        zoneCtx.strokeStyle = this._hexToRgba(bearCol, 0.52);
        zoneCtx.beginPath();
        zoneCtx.moveTo(boxRight, Math.round(yMax) + 0.5);
        zoneCtx.lineTo(extRight, Math.round(yMax) + 0.5);
        zoneCtx.stroke();
        zoneCtx.setLineDash([]);
      }

      if (cfg.showMidline !== false || showProminent) {
        zoneCtx.strokeStyle = this._hexToRgba(dominantCol, showProminent ? 0.90 : 0.42);
        zoneCtx.lineWidth = showProminent ? 1.3 : 0.9;
        zoneCtx.setLineDash(showProminent ? [4, 3] : [4, 4]);
        zoneCtx.beginPath();
        zoneCtx.moveTo(boxLeft, Math.round(yMid) + 0.5);
        zoneCtx.lineTo(hasRightExt ? extRight : boxRight, Math.round(yMid) + 0.5);
        zoneCtx.stroke();
        zoneCtx.setLineDash([]);
      }

      // رمز تعريف المنطقة يظهر داخل الكبسولة الأمامية والشريط السفلي والمحور لمنع أي نص خلف الشموع
      zoneCtx.restore();
    }

    // 2. إدراج شارة منتصف أقرب منطقتين (أو المنطقة المحددة بـ hover) ضمن سلم المحور الرأسي الموحّد والمرتب سعرياً
    if (Array.isArray(axisBadges)) {
      for (const item of zoneEntries) {
        if (!item.shouldAddAxisBadge) continue;
        const midPrice = Number.isFinite(Number(item.z.mid)) ? Number(item.z.mid) : (Number(item.z.top) + Number(item.z.bottom)) * 0.5;
        if (!(midPrice > 0)) continue;
        axisBadges.push({
          kind: 'liq',
          tag: item.liqCode,
          price: midPrice,
          rawY: item.yMid,
          priceText: this.formatChartPrice(midPrice),
          color: item.dominantCol,
          isDimmed: false,
          isFocused: true,
          preferAbove: item.isNearestAbove || (refPrice > 0 ? midPrice >= refPrice : true),
          priority: 3.5
        });
      }
    }

    // 3. كبسولات القياس الأمامية: أولوية قصوى للمناطق البارزة (أقرب أعلى ثم أقرب أسفل أو المنطقة عليها hover)
    //    تُرسم حصراً في المساحات الفارغة خارج الشموع وخارج كبسولات النماذج — وإلا تبقى كاملةً في الشريط السفلي
    if (cfg.showDeltaBox !== false) {
      const placedPillYs = [];
      const fgOrdered = zoneEntries
        .filter(item => item.shouldDrawPill)
        .sort((a, b) => (Number(b.showProminent) - Number(a.showProminent)) || (Number(b.isNearestAbove) - Number(a.isNearestAbove)) || (a.zIdx - b.zIdx));

      for (const item of fgOrdered) {
        const { z, liqCode, role, yMid, boxLeft, boxRight, dominantCol, isDimmed, showProminent } = item;
        const deltaTxt = `Δ ${this._formatLiquidityDelta(z.netDelta)}`;
        const codeTxt = showProminent && role && !isMobile
          ? `${liqCode} ${role === 'above' ? '↑' : '↓'}`
          : liqCode;
        fgCtx.font = `700 ${isMobile ? 8 : 9}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
        const dTxtW = Math.ceil(fgCtx.measureText(deltaTxt).width);
        fgCtx.font = `700 ${isMobile ? 6.5 : 7.5}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
        const cTxtW = Math.ceil(fgCtx.measureText(codeTxt).width);
        const effPillW = Math.max(pillW, Math.min(isMobile ? 92 : 124, dTxtW + cTxtW + 20));
        const baseY = Math.round(yMid - pillH * 0.5);
        const cands = [];
        const rightGapX = (lastCandleX != null && Number.isFinite(lastCandleX)) ? (lastCandleX + 8) : -1;
        if (rightGapX > 0 && rightGapX + effPillW <= maxPillRight) {
          cands.push({ x: maxPillRight - effPillW, y: baseY, mode: 'right' });
          cands.push({ x: maxPillRight - effPillW, y: baseY - (pillH + 4), mode: 'right' });
          cands.push({ x: maxPillRight - effPillW, y: baseY + (pillH + 4), mode: 'right' });
          cands.push({ x: rightGapX, y: baseY, mode: 'right' });
          cands.push({ x: maxPillRight - effPillW, y: baseY - 2 * (pillH + 4), mode: 'right' });
          cands.push({ x: maxPillRight - effPillW, y: baseY + 2 * (pillH + 4), mode: 'right' });
        }
        if (boxLeft - effPillW - 6 >= 4) {
          cands.push({ x: boxLeft - effPillW - 6, y: baseY, mode: 'left' });
        }
        const yOffsets = [0, -(pillH + 4), (pillH + 4), -2 * (pillH + 4), 2 * (pillH + 4)];
        for (const yo of yOffsets) {
          for (let sx = maxPillRight - effPillW; sx >= 6; sx -= 18) {
            cands.push({ x: sx, y: baseY + yo, mode: 'pocket' });
          }
        }

        const placed = this._findClearPillPos(
          cands, effPillW, pillH, candleEnv, occupiedRects, maxPillRight + 4, safeTopY, safeBotY, true, 2
        );
        if (!placed) continue;

        const dX = placed.x;
        const dY = placed.y + 0.5;
        const placedMidY = dY + pillH * 0.5;
        if (placedPillYs.some(py => Math.abs(py - placedMidY) < pillH + 2)) continue;
        placedPillYs.push(placedMidY);
        occupiedRects.push(placed.rect);
        const isBullDom = z.netDelta >= 0;

        fgCtx.save();
        fgCtx.globalAlpha = isDimmed ? 0.35 : 1;
        fgCtx.beginPath();
        fgCtx.rect(0, 0, maxPlotX, h);
        fgCtx.clip();

        // خط ربط متقطع خفيف بين المنطقة والكبسولة في المساحة الفارغة
        if (dX > boxRight + 3 || Math.abs(placedMidY - yMid) > 6 || (dX + effPillW) < boxLeft - 3) {
          const anchorX = dX >= boxRight ? boxRight : (dX + effPillW <= boxLeft ? boxLeft : Math.max(boxLeft, Math.min(boxRight, dX + effPillW * 0.5)));
          const targetEdgeX = dX >= anchorX ? dX : (dX + effPillW <= anchorX ? dX + effPillW : dX + effPillW * 0.5);
          fgCtx.strokeStyle = this._hexToRgba(dominantCol, showProminent ? 0.68 : 0.40);
          fgCtx.lineWidth = showProminent ? 1.0 : 0.8;
          fgCtx.setLineDash([2, 2]);
          fgCtx.beginPath();
          fgCtx.moveTo(anchorX, Math.round(yMid) + 0.5);
          fgCtx.lineTo(targetEdgeX, Math.round(placedMidY) + 0.5);
          fgCtx.stroke();
          fgCtx.setLineDash([]);
        }

        // الكبسولة الزجاجية المرسومة بالمسار (أكثر وضوحاً للمنطقتين البارزتين)
        drawLiqRoundedPill(fgCtx, dX, dY, effPillW, pillH, 4);
        fgCtx.fillStyle = showProminent ? 'rgba(6, 10, 18, 0.92)' : 'rgba(6, 10, 18, 0.78)';
        fgCtx.fill();
        fgCtx.lineWidth = showProminent ? 1.3 : 0.9;
        fgCtx.strokeStyle = this._hexToRgba(dominantCol, showProminent ? 0.92 : 0.55);
        fgCtx.stroke();

        // شريط لوني جانبي واضح للتمييز اللحظي
        drawLiqRoundedPill(fgCtx, dX + 1, dY + 2, showProminent ? 3 : 2.5, pillH - 4, 1);
        fgCtx.fillStyle = dominantCol;
        fgCtx.fill();

        // شريط نسبة مصغّر في قاع الكبسولة (Bull أخضر / Bear أحمر)
        const barInnerW = effPillW - 10;
        const bullRatioW = Math.max(2, barInnerW * (z.bullPct / 100));
        drawLiqRoundedPill(fgCtx, dX + 6.5, dY + pillH - 3, barInnerW, 1.8, 1);
        fgCtx.fillStyle = this._hexToRgba(bearCol, 0.76);
        fgCtx.fill();
        drawLiqRoundedPill(fgCtx, dX + 6.5, dY + pillH - 3, bullRatioW, 1.8, 1);
        fgCtx.fillStyle = this._hexToRgba(bullCol, 0.95);
        fgCtx.fill();

        // الصف العلوي: صافي الدلتا + رمز المنطقة واتجاهها (L1 ↑ / L2 ↓) باتجاه LTR معزول
        fgCtx.direction = 'ltr';
        fgCtx.textAlign = 'left';
        fgCtx.textBaseline = 'top';
        fgCtx.font = `700 ${isMobile ? 8 : 9}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
        fgCtx.fillStyle = isBullDom ? '#34d399' : '#fb7185';
        fgCtx.fillText(deltaTxt, dX + 6.5, dY + 2);
        if (!isMobile || effPillW >= 62) {
          fgCtx.textAlign = 'right';
          fgCtx.font = `700 ${isMobile ? 6.5 : 7.5}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
          fgCtx.fillStyle = showProminent ? '#e6edf7' : this._hexToRgba(dominantCol, 0.88);
          fgCtx.fillText(codeTxt, dX + effPillW - 4, dY + 2.5);
          fgCtx.textAlign = 'left';
        }

        // الصف السفلي: نسبة الشراء / البيع المختصرة
        const pctFontSz = isMobile ? 7.2 : 8;
        fgCtx.font = `600 ${pctFontSz}px Inter, sans-serif`;
        const bTxt = `${Math.round(z.bullPct)}%`;
        const sepTxt = ' / ';
        const sTxt = `${Math.round(z.bearPct)}%`;
        const bW = fgCtx.measureText(bTxt).width;
        const sepW = fgCtx.measureText(sepTxt).width;
        const pctY = dY + (isMobile ? 10.5 : 11.5);
        fgCtx.fillStyle = '#6ee7b7';
        fgCtx.fillText(bTxt, dX + 6.5, pctY);
        fgCtx.fillStyle = '#64748b';
        fgCtx.fillText(sepTxt, dX + 6.5 + bW, pctY);
        fgCtx.fillStyle = '#fda4af';
        fgCtx.fillText(sTxt, dX + 6.5 + bW + sepW, pctY);

        fgCtx.restore();
      }
    }
    return placedZones;
  },

  drawDistinctCurrentPriceLine(ctx, w, h, maxPlotX, priceScaleW) {
    const badgeEl = document.getElementById('livePriceScaleBadge');
    const valEl = document.getElementById('livePriceScaleVal');
    const iconEl = document.getElementById('livePriceScaleIcon');
    const activeSeries = this.getActiveMainSeries();

    if (!activeSeries || !this.mainChart || !this.candlesData || !this.candlesData.length) {
      if (badgeEl) badgeEl.classList.add('hidden');
      return;
    }

    const lastIdx = this.candlesData.length - 1;
    const lastCandle = this.candlesData[lastIdx];
    const curPrice = Number(lastCandle.close || 0);
    if (curPrice <= 0) {
      if (badgeEl) badgeEl.classList.add('hidden');
      return;
    }

    const yPrice = activeSeries.priceToCoordinate(curPrice);
    if (yPrice == null || yPrice < 6 || yPrice > h - 22) {
      if (badgeEl) badgeEl.classList.add('hidden');
      return;
    }

    const isBull = Number(lastCandle.close) >= Number(lastCandle.open);
    const timeScale = this.mainChart.timeScale();
    let candleX = timeScale.logicalToCoordinate(lastIdx);
    if (candleX == null) candleX = timeScale.timeToCoordinate(lastCandle.time);
    const yLine = Math.round(yPrice) + 0.5;

    ctx.save();
    // خط سعر رفيع وهادئ لا يطغى على الشموع أو ذيولها، مع تمييز خفيف في الهامش الأيمن
    const chartEndX = (candleX != null && candleX < maxPlotX) ? Math.min(candleX, maxPlotX) : maxPlotX;
    ctx.strokeStyle = isBull ? 'rgba(52, 211, 153, 0.30)' : 'rgba(251, 113, 133, 0.32)';
    ctx.lineWidth = 0.75;
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(0, yLine);
    ctx.lineTo(chartEndX, yLine);
    ctx.stroke();

    if (candleX != null && candleX < maxPlotX) {
      const barHalfW = Math.max(4, Math.round((this.savedBarSpacing || 10) * 0.55));
      const lineStartX = Math.min(maxPlotX - 4, Math.max(0, candleX + barHalfW));

      ctx.strokeStyle = isBull ? 'rgba(16, 185, 129, 0.52)' : 'rgba(244, 63, 94, 0.54)';
      ctx.lineWidth = 0.85;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(lineStartX, yLine);
      ctx.lineTo(maxPlotX, yLine);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.fillStyle = isBull ? 'rgba(16, 185, 129, 0.72)' : 'rgba(244, 63, 94, 0.72)';
      ctx.beginPath();
      ctx.arc(Math.max(lineStartX + 2, maxPlotX - 4), yLine, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();

    // 5. تحديث موضع وتصميم بطاقة السعر الاحترافية على عمود الأسعار الأيمن
    if (badgeEl && valEl) {
      badgeEl.classList.remove('hidden');
      badgeEl.classList.toggle('is-bull', isBull);
      badgeEl.classList.toggle('is-bear', !isBull);
      badgeEl.style.top = `${Math.round(yPrice)}px`;
      badgeEl.style.width = `${Math.max(46, priceScaleW - 3)}px`;
      if (iconEl) iconEl.innerText = isBull ? '▲' : '▼';
      valEl.innerText = this.isEgxIndexSymbol()
        ? Math.round(curPrice).toLocaleString('en-US')
        : (curPrice >= 1000 ? curPrice.toFixed(1) : curPrice.toFixed(curPrice < 2 ? 3 : 2));
    }
  },

  _getPatternEngine() {
    if (typeof window !== 'undefined' && window.EGXPatternEngine) return window.EGXPatternEngine;
    if (typeof globalThis !== 'undefined' && globalThis.EGXPatternEngine) return globalThis.EGXPatternEngine;
    return null;
  },

  computePriceActionPatternsCached(candles, cfg = {}) {
    const eng = this._getPatternEngine();
    if (!eng || !Array.isArray(candles) || candles.length < 5) return [];
    const n = candles.length;
    const last = candles[n - 1];
    const cacheKey = `${this.currentSymbol || ''}|${this.activeInterval || ''}|${n}|${last.time}|${last.high}|${last.low}|${last.close}|${last.volume}|${cfg.sensitivity || 'balanced'}|${cfg.maxPatterns || 12}|${cfg.sideMode || 'Both'}|${cfg.requireContext !== false}`;
    if (this._priceActionCache && this._priceActionCache.key === cacheKey) {
      return this._priceActionCache.patterns;
    }
    const patterns = eng.detectPriceActionPatterns(candles, cfg);
    this._priceActionCache = { key: cacheKey, patterns };
    return patterns;
  },

  computeClassicalPatternsCached(candles, cfg = {}) {
    const eng = this._getPatternEngine();
    if (!eng || !Array.isArray(candles) || candles.length < 16) return [];
    const n = candles.length;
    const last = candles[n - 1];
    const cacheKey = `${this.currentSymbol || ''}|${this.activeInterval || ''}|${n}|${last.time}|${last.high}|${last.low}|${last.close}|${last.volume}|${cfg.sensitivity || 'balanced'}|${cfg.maxPatterns || 2}|${cfg.showForming !== false}`;
    if (this._classicalPatternsCache && this._classicalPatternsCache.key === cacheKey) {
      return this._classicalPatternsCache.patterns;
    }
    const patterns = eng.detectClassicalPatterns(candles, cfg);
    this._classicalPatternsCache = { key: cacheKey, patterns };
    return patterns;
  },

  _drawPatternRoundedPill(c2d, rx, ry, rw, rh, rad) {
    const r = Math.min(rad, rw * 0.5, rh * 0.5);
    c2d.beginPath();
    c2d.moveTo(rx + r, ry);
    c2d.lineTo(rx + rw - r, ry);
    c2d.quadraticCurveTo(rx + rw, ry, rx + rw, ry + r);
    c2d.lineTo(rx + rw, ry + rh - r);
    c2d.quadraticCurveTo(rx + rw, ry + rh, rx + rw - r, ry + rh);
    c2d.lineTo(rx + r, ry + rh);
    c2d.quadraticCurveTo(rx, ry + rh, rx, ry + rh - r);
    c2d.lineTo(rx, ry + r);
    c2d.quadraticCurveTo(rx, ry, rx + r, ry);
    c2d.closePath();
  },

  _getOverlaySafeTopY(isMobile, h) {
    let top = isMobile ? 74 : 52;
    try {
      const ov = typeof document !== 'undefined' ? document.getElementById('tvCanvasOverlay') : null;
      if (ov && ov.offsetHeight > 0) {
        top = Math.max(top, (ov.offsetTop || 8) + ov.offsetHeight + 8);
      }
    } catch (e) {}
    return Math.min(Math.max(48, Math.round(h * 0.42)), top);
  },

  drawClassicalPatternsOverlay(fgCtx, zoneCtx, w, h, maxPlotX, priceScaleW, timeScale, activeSeries, occupiedTradeYs = [], occupiedRects = [], candleEnv = null, occupiedAxisYs = [], safeOverlayBox = null, axisBadges = null) {
    const cfg = this.getIndicatorSettings('vip_chart_patterns');
    const patterns = this.computeClassicalPatternsCached(this.candlesData, cfg);
    if (!patterns.length) return [];

    const bgTarget = zoneCtx || fgCtx;
    const isMobile = w < 520;
    const opPct = Math.max(8, Math.min(45, Number(cfg.opacity ?? 14) || 14));
    const fillAlpha = opPct / 100;
    const bullCol = cfg.bullColor || '#10b981';
    const bearCol = cfg.bearColor || '#f43f5e';
    const accCol = cfg.accentColor || '#38bdf8';
    const hl = this._highlightedOverlay;
    const hasPatHighlight = Boolean(hl && hl.type === 'pat');

    const idxToX = (idx) => {
      const clamped = Math.max(0, Math.min(this.candlesData.length - 1, Math.round(idx)));
      let x = timeScale.logicalToCoordinate(clamped);
      if (x == null && this.candlesData[clamped]) {
        x = timeScale.timeToCoordinate(this.candlesData[clamped].time);
      }
      return x;
    };

    const lastIdx = this.candlesData.length - 1;
    const lastPrice = Number(this.candlesData[lastIdx]?.close || 0);
    const liveBadgeY = lastPrice > 0 ? activeSeries.priceToCoordinate(lastPrice) : null;
    const placedAxisBadgeYs = Array.isArray(occupiedAxisYs) ? occupiedAxisYs.slice() : [];
    const safeTopY = 8;
    const safeBotY = Math.max(safeTopY + 28, h - 20);
    const hudPatterns = [];

    for (let pIdx = 0; pIdx < patterns.length; pIdx++) {
      const pat = patterns[pIdx];
      const patCode = `P${pIdx + 1}`;
      const isBull = pat.dir === 'bull';
      const dirCol = isBull ? bullCol : bearCol;
      const isDimmed = hasPatHighlight && hl.index !== pIdx;
      const isFocused = hasPatHighlight && hl.index === pIdx;
      const xStart = idxToX(pat.startIdx);
      const xEnd = idxToX(pat.endIdx);
      const xBrk = idxToX(pat.breakoutIdx);
      if (xStart == null || xEnd == null || xBrk == null) continue;
      if (Math.max(xEnd, xBrk) < 4 || xStart > maxPlotX - 4) continue;

      const yBrk = activeSeries.priceToCoordinate(pat.breakoutPrice);
      const yTarg = activeSeries.priceToCoordinate(pat.targetPrice);
      const yInv = pat.invalidationPrice != null ? activeSeries.priceToCoordinate(pat.invalidationPrice) : null;
      if (yBrk == null || yTarg == null) continue;

      const targetStr = this.formatChartPrice(pat.targetPrice);
      const brkStr = this.formatChartPrice(pat.breakoutPrice);
      const invStr = pat.invalidationPrice != null ? this.formatChartPrice(pat.invalidationPrice) : '';
      const statusTxt = pat.status === 'BREAKOUT' ? 'اخترق' : (pat.status === 'TARGET_HIT' ? 'تحقق الهدف' : 'قيد التكوّن');
      const signPct = pat.targetPct >= 0 ? '+' : '';

      hudPatterns.push({
        code: patCode,
        index: pIdx,
        nameAr: pat.nameAr,
        status: pat.status,
        statusTxt,
        dir: pat.dir,
        targetStr,
        targetPct: `${signPct}${pat.targetPct}%`,
        brkStr,
        invStr
      });

      // 1. رسم التظليل الهندسي وهيكل النموذج ونقاط الارتكاز كاملةً على الطبقة الخلفية (خلف الشموع z=2)
      bgTarget.save();
      bgTarget.globalAlpha = isDimmed ? 0.34 : 1;
      bgTarget.beginPath();
      bgTarget.rect(0, 0, maxPlotX, h);
      bgTarget.clip();

      // منطقة المستهدف المتوقع كشريط متدرج خفيف خلف الشموع
      if (cfg.showTargets !== false) {
        const zoneLeft = Math.max(2, Math.min(maxPlotX - 8, xBrk));
        const zoneRight = maxPlotX - 2;
        if (zoneRight > zoneLeft + 4) {
          const zTop = Math.min(yBrk, yTarg);
          const zH = Math.max(4, Math.abs(yTarg - yBrk));
          const grad = bgTarget.createLinearGradient(zoneLeft, yBrk, zoneLeft, yTarg);
          grad.addColorStop(0, this._hexToRgba(dirCol, Math.min(0.14, fillAlpha * (isFocused ? 0.55 : 0.32))));
          grad.addColorStop(1, this._hexToRgba(dirCol, Math.min(0.22, fillAlpha * (isFocused ? 1.05 : 0.72))));
          bgTarget.fillStyle = grad;
          bgTarget.fillRect(zoneLeft, zTop, zoneRight - zoneLeft, zH);
        }
      }

      // تظليل مضلع النمط (مثلث / وتد / علم / كوب وعروة / رأس وكتفين)
      if (pat.upperLine && pat.lowerLine && pat.upperLine.length >= 2 && pat.lowerLine.length >= 2) {
        const u0x = idxToX(pat.upperLine[0].index);
        const u1x = idxToX(pat.upperLine[1].index);
        const l0x = idxToX(pat.lowerLine[0].index);
        const l1x = idxToX(pat.lowerLine[1].index);
        const u0y = activeSeries.priceToCoordinate(pat.upperLine[0].price);
        const u1y = activeSeries.priceToCoordinate(pat.upperLine[1].price);
        const l0y = activeSeries.priceToCoordinate(pat.lowerLine[0].price);
        const l1y = activeSeries.priceToCoordinate(pat.lowerLine[1].price);
        if (u0x != null && u1x != null && l0x != null && l1x != null && u0y != null && u1y != null && l0y != null && l1y != null) {
          bgTarget.fillStyle = this._hexToRgba(accCol, fillAlpha * (isFocused ? 0.90 : 0.58));
          bgTarget.beginPath();
          bgTarget.moveTo(u0x, u0y);
          bgTarget.lineTo(u1x, u1y);
          bgTarget.lineTo(l1x, l1y);
          bgTarget.lineTo(l0x, l0y);
          bgTarget.closePath();
          bgTarget.fill();

          bgTarget.strokeStyle = this._hexToRgba(accCol, isFocused ? 0.95 : 0.72);
          bgTarget.lineWidth = isFocused ? 1.8 : 1.3;
          bgTarget.beginPath();
          bgTarget.moveTo(u0x, u0y);
          bgTarget.lineTo(u1x, u1y);
          bgTarget.moveTo(l0x, l0y);
          bgTarget.lineTo(l1x, l1y);
          bgTarget.stroke();
        }
      }

      if (pat.poleLine && pat.poleLine.length >= 2) {
        const px0 = idxToX(pat.poleLine[0].index);
        const px1 = idxToX(pat.poleLine[1].index);
        const py0 = activeSeries.priceToCoordinate(pat.poleLine[0].price);
        const py1 = activeSeries.priceToCoordinate(pat.poleLine[1].price);
        if (px0 != null && px1 != null && py0 != null && py1 != null) {
          bgTarget.strokeStyle = this._hexToRgba(dirCol, 0.80);
          bgTarget.lineWidth = 1.8;
          bgTarget.beginPath();
          bgTarget.moveTo(px0, py0);
          bgTarget.lineTo(px1, py1);
          bgTarget.stroke();
        }
      }

      if (pat.cupCurve && pat.cupCurve.length >= 5) {
        const pts = pat.cupCurve.map(pt => ({
          x: idxToX(pt.index),
          y: activeSeries.priceToCoordinate(pt.price)
        }));
        if (pts.every(p => p.x != null && p.y != null)) {
          bgTarget.fillStyle = this._hexToRgba(accCol, fillAlpha * 0.62);
          bgTarget.beginPath();
          bgTarget.moveTo(pts[0].x, pts[0].y);
          bgTarget.quadraticCurveTo(pts[1].x, pts[2].y, pts[2].x, pts[2].y);
          bgTarget.quadraticCurveTo(pts[3].x, pts[2].y, pts[4].x, pts[4].y);
          bgTarget.closePath();
          bgTarget.fill();

          bgTarget.strokeStyle = this._hexToRgba(accCol, 0.82);
          bgTarget.lineWidth = 1.5;
          bgTarget.beginPath();
          bgTarget.moveTo(pts[0].x, pts[0].y);
          bgTarget.quadraticCurveTo(pts[1].x, pts[2].y, pts[2].x, pts[2].y);
          bgTarget.quadraticCurveTo(pts[3].x, pts[2].y, pts[4].x, pts[4].y);
          bgTarget.stroke();
        }
      }

      if (pat.handlePoints && pat.handlePoints.length >= 3) {
        const hPts = pat.handlePoints.map(pt => ({
          x: idxToX(pt.index),
          y: activeSeries.priceToCoordinate(pt.price)
        }));
        if (hPts.every(p => p.x != null && p.y != null)) {
          bgTarget.strokeStyle = this._hexToRgba(dirCol, 0.72);
          bgTarget.lineWidth = 1.3;
          bgTarget.setLineDash([3, 3]);
          bgTarget.beginPath();
          bgTarget.moveTo(hPts[0].x, hPts[0].y);
          bgTarget.lineTo(hPts[1].x, hPts[1].y);
          bgTarget.lineTo(hPts[2].x, hPts[2].y);
          bgTarget.stroke();
          bgTarget.setLineDash([]);
        }
      }

      if ((pat.code === 'HEAD_AND_SHOULDERS' || pat.code === 'INVERSE_HEAD_AND_SHOULDERS' || pat.code === 'DOUBLE_TOP' || pat.code === 'DOUBLE_BOTTOM') && Array.isArray(pat.points) && pat.points.length >= 3) {
        const pCoords = pat.points.map(pt => ({
          x: idxToX(pt.index),
          y: activeSeries.priceToCoordinate(pt.price)
        }));
        if (pCoords.every(p => p.x != null && p.y != null)) {
          bgTarget.fillStyle = this._hexToRgba(accCol, fillAlpha * 0.56);
          bgTarget.beginPath();
          bgTarget.moveTo(pCoords[0].x, pCoords[0].y);
          for (let j = 1; j < pCoords.length; j++) {
            bgTarget.lineTo(pCoords[j].x, pCoords[j].y);
          }
          bgTarget.closePath();
          bgTarget.fill();

          bgTarget.strokeStyle = this._hexToRgba(accCol, 0.80);
          bgTarget.lineWidth = 1.4;
          bgTarget.beginPath();
          bgTarget.moveTo(pCoords[0].x, pCoords[0].y);
          for (let j = 1; j < pCoords.length; j++) {
            bgTarget.lineTo(pCoords[j].x, pCoords[j].y);
          }
          bgTarget.stroke();
        }
      }

      if (pat.neckline && pat.neckline.length >= 2) {
        const nx0 = idxToX(pat.neckline[0].index);
        const nx1 = idxToX(pat.neckline[1].index);
        const ny0 = activeSeries.priceToCoordinate(pat.neckline[0].price);
        const ny1 = activeSeries.priceToCoordinate(pat.neckline[1].price);
        if (nx0 != null && nx1 != null && ny0 != null && ny1 != null) {
          bgTarget.strokeStyle = this._hexToRgba(dirCol, 0.82);
          bgTarget.lineWidth = 1.3;
          bgTarget.setLineDash([5, 4]);
          bgTarget.beginPath();
          bgTarget.moveTo(nx0, ny0);
          bgTarget.lineTo(Math.max(nx1, xBrk), ny1);
          bgTarget.stroke();
          bgTarget.setLineDash([]);
        }
      }

      // قياس الارتفاع المرجعي وإسقاط المستهدف الدقيق
      const arrowX = Math.max(8, Math.min(maxPlotX - (isMobile ? 16 : 22), xBrk));
      if (cfg.showTargets !== false) {
        if (pat.measureFrom && pat.measureTo) {
          const mx0 = idxToX(pat.measureFrom.index);
          const my0 = activeSeries.priceToCoordinate(pat.measureFrom.price);
          const my1 = activeSeries.priceToCoordinate(pat.measureTo.price);
          if (mx0 != null && my0 != null && my1 != null) {
            bgTarget.strokeStyle = 'rgba(251, 191, 36, 0.58)';
            bgTarget.lineWidth = 1;
            bgTarget.setLineDash([2, 3]);
            bgTarget.beginPath();
            bgTarget.moveTo(mx0, my0);
            bgTarget.lineTo(mx0, my1);
            bgTarget.stroke();
            bgTarget.setLineDash([]);
          }
        }

        // سهم الإسقاط من الاختراق للمستهدف
        bgTarget.strokeStyle = this._hexToRgba(dirCol, 0.78);
        bgTarget.lineWidth = 1.25;
        bgTarget.setLineDash([3, 3]);
        bgTarget.beginPath();
        bgTarget.moveTo(arrowX, yBrk);
        bgTarget.lineTo(arrowX, yTarg);
        bgTarget.stroke();
        bgTarget.setLineDash([]);

        const dirSign = yTarg < yBrk ? 1 : -1;
        bgTarget.fillStyle = dirCol;
        bgTarget.beginPath();
        bgTarget.moveTo(arrowX, yTarg);
        bgTarget.lineTo(arrowX - 3.5, yTarg + dirSign * 5.5);
        bgTarget.lineTo(arrowX + 3.5, yTarg + dirSign * 5.5);
        bgTarget.closePath();
        bgTarget.fill();

        const yTargLine = Math.round(yTarg) + 0.5;
        bgTarget.strokeStyle = this._hexToRgba(dirCol, isFocused ? 1 : 0.85);
        bgTarget.lineWidth = isFocused ? 1.8 : 1.3;
        bgTarget.setLineDash([6, 4]);
        bgTarget.beginPath();
        bgTarget.moveTo(Math.max(4, xBrk), yTargLine);
        bgTarget.lineTo(maxPlotX, yTargLine);
        bgTarget.stroke();
        bgTarget.setLineDash([]);
      }

      if (cfg.showInvalidation !== false && yInv != null && Number.isFinite(yInv)) {
        const yInvLine = Math.round(yInv) + 0.5;
        bgTarget.strokeStyle = 'rgba(148, 163, 184, 0.45)';
        bgTarget.lineWidth = 1;
        bgTarget.setLineDash([2, 4]);
        bgTarget.beginPath();
        bgTarget.moveTo(Math.max(4, xStart), yInvLine);
        bgTarget.lineTo(Math.min(maxPlotX, Math.max(xEnd, xBrk) + 28), yInvLine);
        bgTarget.stroke();
        bgTarget.setLineDash([]);
      }

      // نقاط الارتكاز تُرسم خلف الشموع حتى لا تغطي أي ذيل أو جسم شمعة
      if (Array.isArray(pat.points)) {
        for (const pt of pat.points) {
          const px = idxToX(pt.index);
          const py = activeSeries.priceToCoordinate(pt.price);
          if (px == null || py == null || px < 2 || px > maxPlotX - 2) continue;
          bgTarget.fillStyle = 'rgba(6, 10, 18, 0.92)';
          bgTarget.strokeStyle = accCol;
          bgTarget.lineWidth = 1.25;
          bgTarget.beginPath();
          bgTarget.arc(px, py, 2.8, 0, Math.PI * 2);
          bgTarget.fill();
          bgTarget.stroke();
        }
      }

      bgTarget.restore();

      // 2. كبسولة النموذج المدمجة أحادية السطر — فصل العربي عن الإنجليزي والأرقام لمنع أي تداخل bidi، وتُوضع حصراً خارج الشموع
      const compactPct = isMobile ? `${signPct}${Number(pat.targetPct).toFixed(1)}%` : `${signPct}${pat.targetPct}%`;
      const targOnlyTxt = `🎯 ${targetStr} (${compactPct})`;
      const nameOnlyTxt = isMobile ? '' : String(pat.nameAr || '');
      const pillFont = `700 ${isMobile ? 8.5 : 9.5}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      const nameFont = `700 ${isMobile ? 8.5 : 9.5}px Cairo, Inter, sans-serif`;
      const codeFont = `800 ${isMobile ? 7.5 : 8}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;

      fgCtx.save();
      fgCtx.font = pillFont;
      const targW = Math.ceil(fgCtx.measureText(targOnlyTxt).width);
      fgCtx.font = nameFont;
      const nameW = nameOnlyTxt ? Math.ceil(fgCtx.measureText(nameOnlyTxt).width) : 0;
      const sepGap = nameW > 0 ? 10 : 0;
      const codeBadgeW = isMobile ? 16 : 18;
      const pillW = Math.min(maxPlotX - 10, codeBadgeW + targW + nameW + sepGap + 16);
      const pillH = isMobile ? 18 : 20;

      const cands = [];
      // أولوية 1: الهامش الأيمن الفارغ يمين آخر شمعة بالكامل
      const rightFreeX = (candleEnv && candleEnv.lastCandleX >= 0) ? (candleEnv.lastCandleX + 8) : -1;
      if (rightFreeX > 0 && rightFreeX + pillW <= maxPlotX - 4) {
        cands.push({ x: maxPlotX - pillW - 4, y: yTarg - pillH * 0.5, mode: 'right' });
        cands.push({ x: maxPlotX - pillW - 4, y: yTarg - pillH - 4, mode: 'right' });
        cands.push({ x: maxPlotX - pillW - 4, y: yTarg + 4, mode: 'right' });
      }
      // أولوية 2: السماء الفارغة أعلى الشموع
      if (candleEnv && candleEnv.hasCandles) {
        const skyMaxY = candleEnv.globalMinY - pillH - 6;
        const ovBot = safeOverlayBox ? safeOverlayBox.y2 : safeTopY;
        const skyYs = [
          Math.max(safeTopY, Math.min(skyMaxY, yTarg - pillH * 0.5)),
          skyMaxY,
          ovBot + 6,
          safeTopY
        ];
        for (const sy of skyYs) {
          if (sy >= safeTopY - 1 && sy <= skyMaxY + 1) {
            cands.push({ x: arrowX - pillW * 0.5, y: sy, mode: 'sky' });
            cands.push({ x: maxPlotX - pillW - 6, y: sy, mode: 'sky' });
            for (let sx = Math.max(6, Math.round(maxPlotX - pillW - 8)); sx >= 6; sx -= 24) {
              cands.push({ x: sx, y: sy, mode: 'sky' });
            }
          }
        }
        // أولوية 3: الفراغ أسفل الشموع
        const floorMinY = candleEnv.globalMaxY + 6;
        if (floorMinY + pillH <= safeBotY) {
          cands.push({ x: arrowX - pillW * 0.5, y: floorMinY, mode: 'floor' });
          cands.push({ x: 6, y: floorMinY, mode: 'floor' });
          for (let sx = Math.max(6, Math.round(maxPlotX - pillW - 8)); sx >= 6; sx -= 24) {
            cands.push({ x: sx, y: floorMinY, mode: 'floor' });
          }
        }
      }
      // أولوية 4: جيب أفقي فارغ على نفس مستوى خط الهدف أو أعلاه/أسفله قليلاً (يسار الاختراق / وسط الشارت)
      const bandYs = [yTarg - pillH * 0.5, yTarg - pillH - 5, yTarg + 5];
      for (const by of bandYs) {
        if (xBrk - pillW - 8 >= 6) cands.push({ x: xBrk - pillW - 8, y: by, mode: 'left' });
        if (xStart - pillW - 6 >= 6) cands.push({ x: xStart - pillW - 6, y: by, mode: 'left' });
        for (let sx = maxPlotX - pillW - 6; sx >= 6; sx -= 18) {
          cands.push({ x: sx, y: by, mode: 'pocket' });
        }
      }

      const placed = this._findClearPillPos(cands, pillW, pillH, candleEnv, occupiedRects, maxPlotX, safeTopY, safeBotY, true, 2);

      fgCtx.globalAlpha = isDimmed ? 0.35 : 1;
      fgCtx.beginPath();
      fgCtx.rect(0, 0, maxPlotX, h);
      fgCtx.clip();

      if (placed) {
        const pillX = placed.x;
        const pillY = placed.y + 0.5;
        occupiedRects.push(placed.rect);
        occupiedTradeYs.push(pillY + pillH * 0.5);

        // خط ربط متقطع ناعم إن كانت الكبسولة مزاحة عن محور خط الهدف/الاختراق
        const distY = Math.abs((pillY + pillH * 0.5) - yTarg);
        if (distY > pillH * 0.7 || pillX + pillW < arrowX - 8 || pillX > arrowX + 8) {
          const lx1 = Math.max(pillX + 4, Math.min(pillX + pillW - 4, arrowX));
          const ly1 = (pillY + pillH * 0.5) < yTarg ? (pillY + pillH) : pillY;
          fgCtx.strokeStyle = this._hexToRgba(dirCol, 0.45);
          fgCtx.lineWidth = 0.85;
          fgCtx.setLineDash([2, 3]);
          fgCtx.beginPath();
          fgCtx.moveTo(lx1, ly1);
          fgCtx.lineTo(Math.max(4, Math.min(maxPlotX - 4, arrowX)), Math.round(yTarg) + 0.5);
          fgCtx.stroke();
          fgCtx.setLineDash([]);
        }

        // الكبسولة الزجاجية الشفافة (path بدون fillRect/strokeRect)
        this._drawPatternRoundedPill(fgCtx, pillX, pillY, pillW, pillH, 4);
        fgCtx.fillStyle = 'rgba(6, 10, 18, 0.78)';
        fgCtx.fill();
        fgCtx.lineWidth = isFocused ? 1.35 : 0.9;
        fgCtx.strokeStyle = this._hexToRgba(dirCol, isFocused ? 0.95 : 0.65);
        fgCtx.stroke();

        // شارة الرقم اللونية (P1 / P2) المطابقة للشريط السفلي
        const cbX = pillX + 3;
        const cbY = pillY + 3;
        const cbH = pillH - 6;
        this._drawPatternRoundedPill(fgCtx, cbX, cbY, codeBadgeW, cbH, 3);
        fgCtx.fillStyle = dirCol;
        fgCtx.fill();

        fgCtx.direction = 'ltr';
        fgCtx.textAlign = 'center';
        fgCtx.textBaseline = 'middle';
        fgCtx.font = codeFont;
        fgCtx.fillStyle = '#020408';
        fgCtx.fillText(patCode, cbX + codeBadgeW * 0.5, cbY + cbH * 0.5 + 0.4);

        if (nameW > 0) {
          const contentLeft = cbX + codeBadgeW + 6;
          const contentRight = pillX + pillW - 6;
          const availW = Math.max(24, contentRight - contentLeft);
          const drawNameW = Math.min(nameW, Math.floor(availW * 0.44));
          const drawTargW = Math.max(24, availW - drawNameW - 8);
          fgCtx.direction = 'ltr';
          fgCtx.textAlign = 'left';
          fgCtx.textBaseline = 'middle';
          fgCtx.font = pillFont;
          fgCtx.fillStyle = isBull ? '#6ee7b7' : '#fda4af';
          fgCtx.fillText(targOnlyTxt, contentLeft, pillY + pillH * 0.5 + 0.4, drawTargW);

          fgCtx.strokeStyle = this._hexToRgba(dirCol, 0.35);
          fgCtx.lineWidth = 0.8;
          fgCtx.beginPath();
          fgCtx.moveTo(contentRight - drawNameW - 4, pillY + 4);
          fgCtx.lineTo(contentRight - drawNameW - 4, pillY + pillH - 4);
          fgCtx.stroke();

          fgCtx.direction = 'rtl';
          fgCtx.textAlign = 'right';
          fgCtx.font = nameFont;
          fgCtx.fillStyle = '#e6edf7';
          fgCtx.fillText(nameOnlyTxt, contentRight, pillY + pillH * 0.5 + 0.4, drawNameW);
        } else {
          fgCtx.direction = 'ltr';
          fgCtx.textAlign = 'center';
          fgCtx.textBaseline = 'middle';
          fgCtx.font = pillFont;
          fgCtx.fillStyle = isBull ? '#6ee7b7' : '#fda4af';
          fgCtx.fillText(targOnlyTxt, cbX + codeBadgeW + (pillW - codeBadgeW - 4) * 0.5, pillY + pillH * 0.5 + 0.4, Math.max(20, pillW - codeBadgeW - 10));
        }
      } else {
        // احتياطي نظيف جداً في الشاشات المزدحمة كلياً: شارة رمز صغيرة (P1) عند حافة خط الهدف فقط دون تغطية أي شمعة
        const miniW = 20;
        const miniH = 14;
        const miniX = Math.max(4, maxPlotX - miniW - 2);
        const miniY = Math.max(safeTopY, Math.min(safeBotY - miniH, Math.round(yTarg - miniH * 0.5))) + 0.5;
        occupiedRects.push({ x1: miniX, y1: miniY, x2: miniX + miniW, y2: miniY + miniH });
        this._drawPatternRoundedPill(fgCtx, miniX, miniY, miniW, miniH, 3);
        fgCtx.fillStyle = dirCol;
        fgCtx.fill();
        fgCtx.direction = 'ltr';
        fgCtx.textAlign = 'center';
        fgCtx.textBaseline = 'middle';
        fgCtx.font = codeFont;
        fgCtx.fillStyle = '#020408';
        fgCtx.fillText(patCode, miniX + miniW * 0.5, miniY + miniH * 0.5 + 0.4);
      }
      fgCtx.restore();

      // 3. إدراج سعر المستهدف ضمن سلم المحور الرأسي الموحّد والمرتب سعرياً (مع احتياطي آمن عند الاستدعاء المعزول)
      if (cfg.showTargets !== false && priceScaleW >= 40) {
        if (Array.isArray(axisBadges)) {
          axisBadges.push({
            kind: 'pattern',
            tag: patCode,
            price: Number(pat.targetPrice || 0),
            rawY: yTarg,
            priceText: targetStr,
            color: dirCol,
            isDimmed,
            isFocused,
            preferAbove: isBull,
            priority: 2
          });
        } else {
          const singleSolved = this._solveUnifiedAxisLadder([{
            kind: 'pattern',
            tag: patCode,
            price: Number(pat.targetPrice || 0),
            rawY: yTarg,
            priceText: targetStr,
            color: dirCol,
            isDimmed,
            isFocused,
            preferAbove: isBull,
            priority: 2
          }], lastPrice, liveBadgeY, 12, Math.max(24, h - 24), isMobile);
          this._renderUnifiedAxisLadder(fgCtx, singleSolved, w, h, maxPlotX, priceScaleW, isMobile, liveBadgeY);
        }
      }
    }
    return hudPatterns;
  },

  drawPriceActionOverlay(fgCtx, w, h, maxPlotX, timeScale, activeSeries, occupiedRects = [], candleEnv = null, safeOverlayBox = null) {
    const cfg = this.getIndicatorSettings('vip_price_action');
    const patterns = this.computePriceActionPatternsCached(this.candlesData, cfg);
    if (!patterns.length) return [];

    const isMobile = w < 520;
    const bullCol = cfg.bullColor || '#10b981';
    const bearCol = cfg.bearColor || '#f43f5e';
    const neuCol = cfg.color || '#38bdf8';
    const showLabels = cfg.showLabels !== false;
    const safeTopY = 8;
    const safeBotY = Math.max(safeTopY + 20, h - 18);
    const minLabelGapX = isMobile ? 54 : 44;

    let visFrom = 0;
    let visTo = this.candlesData.length - 1;
    try {
      const vr = timeScale.getVisibleLogicalRange && timeScale.getVisibleLogicalRange();
      if (vr && Number.isFinite(vr.from) && Number.isFinite(vr.to)) {
        visFrom = Math.max(0, Math.floor(vr.from) - 2);
        visTo = Math.min(this.candlesData.length - 1, Math.ceil(vr.to) + 2);
      }
    } catch (e) {}

    fgCtx.save();
    fgCtx.beginPath();
    fgCtx.rect(0, 0, maxPlotX, h);
    fgCtx.clip();

    let lastLabelXTop = -999;
    let lastLabelXBot = -999;
    const recentPa = [];

    for (let i = 0; i < patterns.length; i++) {
      const pat = patterns[i];
      if (pat.index >= visFrom && pat.index <= visTo) {
        recentPa.push({
          nameAr: pat.nameAr,
          shortAr: pat.shortAr || pat.nameAr,
          dir: pat.dir,
          strength: pat.strength || 1,
          priceStr: this.formatChartPrice(pat.dir === 'bear' ? pat.high : pat.low),
          time: pat.time
        });
      }
      if (pat.index < visFrom || pat.index > visTo) continue;
      let cx = timeScale.logicalToCoordinate(pat.index);
      if (cx == null) cx = timeScale.timeToCoordinate(pat.time);
      if (cx == null || cx < 8 || cx > maxPlotX - 8) continue;

      const isBull = pat.dir === 'bull';
      const isBear = pat.dir === 'bear';
      const col = isBull ? bullCol : (isBear ? bearCol : neuCol);
      const anchorPrice = isBear ? pat.high : pat.low;
      const py = activeSeries.priceToCoordinate(anchorPrice);
      if (py == null || !Number.isFinite(py)) continue;

      const triX = Math.round(cx) + 0.5;
      const markerY = isBear
        ? Math.max(safeTopY + 6, py - 11)
        : Math.min(safeBotY - 6, py + 11);

      // فحص التصادم قبل رسم السهم نفسه حتى لا يشقّ أي شارة نموذج أو سيولة أو شريط OHLC أبداً!
      const triRect = { x1: triX - 5, y1: markerY - 5, x2: triX + 5, y2: markerY + 5 };
      if (this._rectHitsRects(triRect, occupiedRects, 2)) continue;
      occupiedRects.push(triRect);

      // رسم السهم أو المعين الصغير بدقة بعيداً عن طرف الذيل
      fgCtx.fillStyle = col;
      fgCtx.strokeStyle = 'rgba(2, 4, 8, 0.9)';
      fgCtx.lineWidth = 0.9;
      fgCtx.beginPath();
      if (isBull) {
        fgCtx.moveTo(triX, markerY - 3.8);
        fgCtx.lineTo(triX - 4, markerY + 3.2);
        fgCtx.lineTo(triX + 4, markerY + 3.2);
      } else if (isBear) {
        fgCtx.moveTo(triX, markerY + 3.8);
        fgCtx.lineTo(triX - 4, markerY - 3.2);
        fgCtx.lineTo(triX + 4, markerY - 3.2);
      } else {
        fgCtx.moveTo(triX, markerY - 3.8);
        fgCtx.lineTo(triX + 3.8, markerY);
        fgCtx.lineTo(triX, markerY + 3.8);
        fgCtx.lineTo(triX - 3.8, markerY);
      }
      fgCtx.closePath();
      fgCtx.fill();
      fgCtx.stroke();

      if (!showLabels) continue;

      const lastX = isBear ? lastLabelXTop : lastLabelXBot;
      if (Math.abs(triX - lastX) < minLabelGapX) continue;

      const txt = pat.shortAr || pat.nameAr;
      fgCtx.font = `700 ${isMobile ? 8 : 9}px Cairo, Inter, sans-serif`;
      const txtW = fgCtx.measureText(txt).width;
      const pillW = Math.ceil(txtW + 10);
      const pillH = isMobile ? 14 : 15;
      const basePillX = Math.max(4, Math.min(maxPlotX - pillW - 4, triX - pillW * 0.5));
      const basePillY = isBear ? (markerY - pillH - 4) : (markerY + 5);

      // تجربة 3 مستويات رأسية بعيداً عن الشموع والتسميات الأخرى — لا تُرسم فوق أي شمعة أبداً
      const cands = [
        { x: basePillX, y: basePillY, mode: 't1' },
        { x: basePillX, y: isBear ? (basePillY - pillH - 3) : (basePillY + pillH + 3), mode: 't2' },
        { x: basePillX, y: isBear ? (basePillY - (pillH + 3) * 2) : (basePillY + (pillH + 3) * 2), mode: 't3' }
      ];
      const placed = this._findClearPillPos(cands, pillW, pillH, candleEnv, occupiedRects, maxPlotX, safeTopY, safeBotY, true, 2);
      if (!placed) continue;

      if (isBear) lastLabelXTop = triX;
      else lastLabelXBot = triX;
      occupiedRects.push(placed.rect);

      // خط إشارة رفيع إن أُزيحت التسمية لمستوى أبعد من السهم
      if (placed.mode !== 't1') {
        fgCtx.strokeStyle = this._hexToRgba(col, 0.45);
        fgCtx.lineWidth = 0.75;
        fgCtx.beginPath();
        fgCtx.moveTo(triX, isBear ? (markerY - 4) : (markerY + 4));
        fgCtx.lineTo(triX, isBear ? (placed.y + pillH) : placed.y);
        fgCtx.stroke();
      }

      this._drawPatternRoundedPill(fgCtx, placed.x, placed.y, pillW, pillH, 4);
      fgCtx.fillStyle = 'rgba(6, 10, 18, 0.78)';
      fgCtx.fill();
      fgCtx.lineWidth = 0.8;
      fgCtx.strokeStyle = this._hexToRgba(col, 0.58);
      fgCtx.stroke();

      fgCtx.direction = 'rtl';
      fgCtx.textAlign = 'center';
      fgCtx.textBaseline = 'middle';
      fgCtx.fillStyle = col;
      fgCtx.fillText(txt, placed.x + pillW * 0.5, placed.y + pillH * 0.5 + 0.4);
    }

    fgCtx.restore();
    return recentPa.slice(-3).reverse();
  },

  updateOverlaysHud(payload = {}) {
    const hudEl = typeof document !== 'undefined' ? document.getElementById('chartOverlaysHud') : null;
    if (!hudEl) return;

    const pats = Array.isArray(payload.patterns) ? payload.patterns : [];
    const liqs = Array.isArray(payload.liqZones) ? payload.liqZones : [];
    const pas = Array.isArray(payload.paList) ? payload.paList : [];
    const hzs = Array.isArray(payload.heatZones) ? payload.heatZones : [];
    const smc = payload.smc || null;
    const fp = payload.footprint || null;
    const vp = payload.vp || null;

    const smcFvgCount = smc && Array.isArray(smc.fvgZones) ? smc.fvgZones.length : 0;
    const smcObCount = smc && Array.isArray(smc.orderBlocks) ? smc.orderBlocks.length : 0;
    const totalCount = pats.length + liqs.length + pas.length + (hzs.length > 0 ? Math.min(2, hzs.length) : 0) + (smcFvgCount + smcObCount > 0 ? 1 : 0) + (fp ? 1 : 0) + (vp ? 1 : 0);

    const collapsed = Boolean(this.isOverlaysHudCollapsed);
    const sig = JSON.stringify({
      sym: this.currentSymbol || '',
      tf: this.activeInterval || '',
      col: collapsed,
      pats,
      liqs: liqs.map(z => [z.code, Math.round(z.netDelta), Math.round(z.bullPct), Math.round(z.bearPct), z.top, z.bottom, z.role || '', z.highlightMode || 'Nearest']),
      pas: pas.map(p => [p.nameAr, p.dir, p.strength, p.priceStr]),
      hzs: hzs.slice(0, 2).map(h => [h.side, h.price, Math.round((h.avgQty || 0) / 1000)]),
      smc: [smcFvgCount, smcObCount],
      fp: fp ? fp.type : '',
      vp: vp ? [vp.poc, vp.vah, vp.val] : null
    });

    if (sig === this._lastOverlaysHudSig) return;
    this._lastOverlaysHudSig = sig;

    if (!totalCount) {
      hudEl.classList.add('hidden');
      hudEl.innerHTML = '';
      return;
    }

    hudEl.classList.remove('hidden');
    hudEl.classList.toggle('is-collapsed', collapsed);

    const esc = (s) => this.escapeHtml(String(s ?? ''));
    const chips = [];
    const summaryParts = [];
    if (pats.length) summaryParts.push(`${pats.length} نماذج`);
    if (liqs.length) summaryParts.push(`${liqs.length} سيولة`);
    if (pas.length) summaryParts.push(`${pas.length} شموع`);
    if (vp) summaryParts.push('حجم');
    if (hzs.length) summaryParts.push(`${hzs.length} جدران`);
    if (smcFvgCount + smcObCount > 0) summaryParts.push('SMC');
    if (fp) summaryParts.push('CVD');

    pats.forEach((p) => {
      const cls = p.dir === 'bull' ? 'is-bull' : 'is-bear';
      const valCls = p.dir === 'bull' ? 'is-up' : 'is-down';
      const isAct = this._highlightedOverlay && this._highlightedOverlay.type === 'pat' && this._highlightedOverlay.index === p.index;
      chips.push(`
        <button type="button" class="coh-chip ${cls}${isAct ? ' is-active' : ''}" data-ov-type="pat" data-ov-idx="${p.index}"
          onmouseenter="CustomChartEngine.setHighlightedOverlay('pat', ${p.index})"
          onmouseleave="CustomChartEngine.setHighlightedOverlay(null)"
          onfocus="CustomChartEngine.setHighlightedOverlay('pat', ${p.index})"
          onblur="CustomChartEngine.setHighlightedOverlay(null)"
          onclick="CustomChartEngine.openIndicatorSettings('vip_chart_patterns')"
          title="فتح إعدادات النماذج الكلاسيكية">
          <span class="coh-code">${esc(p.code)}</span>
          <span class="coh-body">
            <span class="coh-name">${esc(p.nameAr)}</span>
            <span class="coh-status">${esc(p.statusTxt)}</span>
            <span class="coh-metric ${valCls}">${esc(p.targetStr)} (${esc(p.targetPct)})</span>
            <span class="coh-metric is-muted">كسر ${esc(p.brkStr)}</span>
            ${p.invStr ? `<span class="coh-metric is-muted">إلغاء ${esc(p.invStr)}</span>` : ''}
          </span>
        </button>
      `);
    });

    liqs.forEach((z) => {
      const cls = z.isBullDom ? 'is-bull' : 'is-bear';
      const valCls = z.isBullDom ? 'is-up' : 'is-down';
      const bPct = Math.max(0, Math.min(100, Math.round(z.bullPct)));
      const sPct = Math.max(0, Math.min(100, Math.round(z.bearPct)));
      const isAct = this._highlightedOverlay && this._highlightedOverlay.type === 'liq' && this._highlightedOverlay.index === z.index;
      const isNearestMode = z.highlightMode !== 'All';
      const isNearestLiq = Boolean(isNearestMode && z.isNearest);
      const isSecondaryLiq = Boolean(isNearestMode && !z.isNearest);
      const roleTxt = z.role === 'above' ? 'أقرب أعلى' : (z.role === 'below' ? 'أقرب أسفل' : '');
      const roleHtml = (isNearestLiq && roleTxt) ? `<span class="coh-status">${roleTxt}</span>` : '';
      const liqStateCls = `${isNearestLiq ? ' is-nearest' : ''}${isSecondaryLiq ? ' is-secondary-liq' : ''}`;
      const liqTitle = roleTxt ? `${roleTxt} الشمعة الحالية - فتح إعدادات مناطق السيولة` : 'فتح إعدادات مناطق السيولة';
      chips.push(`
        <button type="button" class="coh-chip ${cls}${liqStateCls}${isAct ? ' is-active' : ''}" data-ov-type="liq" data-ov-idx="${z.index}"
          onmouseenter="CustomChartEngine.setHighlightedOverlay('liq', ${z.index})"
          onmouseleave="CustomChartEngine.setHighlightedOverlay(null)"
          onfocus="CustomChartEngine.setHighlightedOverlay('liq', ${z.index})"
          onblur="CustomChartEngine.setHighlightedOverlay(null)"
          onclick="CustomChartEngine.openIndicatorSettings('vip_liquidity')"
          title="${liqTitle}">
          <span class="coh-code">${esc(z.code)}</span>
          <span class="coh-body">
            ${roleHtml}
            <span class="coh-metric ${valCls}">Δ ${esc(this._formatLiquidityDelta(z.netDelta))}</span>
            <span class="coh-ratio-bar" aria-hidden="true"><span class="coh-ratio-bull" style="width:${bPct}%"></span><span class="coh-ratio-bear" style="width:${sPct}%"></span></span>
            <span class="coh-metric is-muted">${bPct}%/${sPct}%</span>
            <span class="coh-metric is-muted">${esc(this.formatChartPrice(z.bottom))}-${esc(this.formatChartPrice(z.top))}</span>
          </span>
        </button>
      `);
    });

    pas.forEach((p, idx) => {
      const cls = p.dir === 'bull' ? 'is-bull' : (p.dir === 'bear' ? 'is-bear' : 'is-accent');
      const arrow = p.dir === 'bull' ? '↑' : (p.dir === 'bear' ? '↓' : '◆');
      const stars = '★'.repeat(Math.max(1, Math.min(3, p.strength || 1)));
      chips.push(`
        <button type="button" class="coh-chip ${cls}"
          onclick="CustomChartEngine.openIndicatorSettings('vip_price_action')"
          title="فتح إعدادات أنماط الشموع">
          <span class="coh-code">PA${idx + 1}</span>
          <span class="coh-body">
            <span class="coh-name">${esc(p.nameAr)} ${arrow}</span>
            <span class="coh-stars">${stars}</span>
            <span class="coh-metric is-muted">${esc(p.priceStr)}</span>
          </span>
        </button>
      `);
    });

    if (vp) {
      chips.push(`
        <button type="button" class="coh-chip is-amber"
          onclick="CustomChartEngine.toggleVolumeProfile()"
          title="إخفاء أو إظهار بروفايل الحجم">
          <span class="coh-code">VP</span>
          <span class="coh-body">
            <span class="coh-metric is-up">POC ${esc(this.formatChartPrice(vp.poc))}</span>
            <span class="coh-metric is-muted">VAH ${esc(this.formatChartPrice(vp.vah))}</span>
            <span class="coh-metric is-muted">VAL ${esc(this.formatChartPrice(vp.val))}</span>
          </span>
        </button>
      `);
    }

    hzs.slice(0, 2).forEach((hz, idx) => {
      const isBid = hz.side === 'BID';
      chips.push(`
        <button type="button" class="coh-chip ${isBid ? 'is-bull' : 'is-bear'}"
          onclick="CustomChartEngine.openIndicatorSettings('vip_heat_zones')"
          title="فتح إعدادات الجدران السعرية">
          <span class="coh-code">H${idx + 1}</span>
          <span class="coh-body">
            <span class="coh-metric ${isBid ? 'is-up' : 'is-down'}">${esc(hz.side)}</span>
            <span class="coh-metric">${esc(this.formatChartPrice(hz.price))}</span>
            <span class="coh-metric is-muted">${Math.round((hz.avgQty || 0) / 1000)}k</span>
          </span>
        </button>
      `);
    });

    if (smcFvgCount + smcObCount > 0) {
      chips.push(`
        <button type="button" class="coh-chip is-accent"
          onclick="CustomChartEngine.openIndicatorSettings('vip_smc')"
          title="فتح إعدادات هيكل السوق">
          <span class="coh-code">SMC</span>
          <span class="coh-body">
            <span class="coh-metric">FVG ${smcFvgCount}</span>
            <span class="coh-metric is-muted">OB ${smcObCount}</span>
          </span>
        </button>
      `);
    }

    if (fp) {
      chips.push(`
        <button type="button" class="coh-chip ${fp.type === 'bullish' ? 'is-bull' : 'is-bear'}"
          onclick="CustomChartEngine.openIndicatorSettings('vip_footprint')"
          title="فتح إعدادات التدفق">
          <span class="coh-code">FP</span>
          <span class="coh-body">
            <span class="coh-name">${esc(fp.label)}</span>
          </span>
        </button>
      `);
    }

    const summaryBadges = summaryParts.map(p => `<span class="coh-head-count">${esc(p)}</span>`).join('');
    hudEl.innerHTML = `
      <div class="coh-head">
        <div class="coh-head-info">
          <span class="coh-head-title">قراءات المؤشرات النشطة</span>
          ${summaryBadges}
        </div>
        <button type="button" class="coh-toggle-btn" onclick="CustomChartEngine.toggleOverlaysHudCollapse()" aria-expanded="${collapsed ? 'false' : 'true'}">
          <span>${collapsed ? 'إظهار' : 'طي'}</span>
        </button>
      </div>
      <div class="coh-track">${chips.join('')}</div>
    `;
  }
};

window.CustomChartEngine = CustomChartEngine;
