// ============================================================================
// EGX PRO — Phase 3 Web Worker (Offloads heavy chart calculations for 60fps UI)
// ============================================================================

self.onmessage = function (e) {
  const { id, type, payload } = e.data || {};
  if (!type) return;

  try {
    if (type === 'CALC_VOLUME_PROFILE') {
      const { candles, binsCount = 28 } = payload || {};
      if (!Array.isArray(candles) || candles.length < 2) {
        self.postMessage({ id, type, result: null });
        return;
      }
      let minP = Infinity;
      let maxP = -Infinity;
      for (const c of candles) {
        if (c.low < minP) minP = c.low;
        if (c.high > maxP) maxP = c.high;
      }
      if (minP >= maxP || minP === Infinity) {
        self.postMessage({ id, type, result: null });
        return;
      }
      const step = (maxP - minP) / binsCount;
      const bins = new Array(binsCount).fill(0);
      for (const c of candles) {
        const v = Number(c.volume) || 1;
        const idx = Math.min(binsCount - 1, Math.max(0, Math.floor((c.close - minP) / step)));
        bins[idx] += v;
      }
      const maxBinVol = Math.max(...bins, 1);
      const pocIdx = bins.indexOf(maxBinVol);
      self.postMessage({
        id,
        type,
        result: { minP, maxP, step, bins, maxBinVol, pocIdx }
      });
    } else if (type === 'CALC_VIP_SERIES') {
      const { candles = [], egx30ReturnPct = 0 } = payload || {};
      const cvd = [];
      const rvol = [];
      const squeeze = [];
      const rs = [];

      let runningCvd = 0;
      const vols = candles.map(c => Number(c.volume || 0));
      const avgVol = vols.length ? vols.reduce((s, v) => s + v, 0) / vols.length : 1;
      const firstClose = candles.length ? Number(candles[0].close || 1) : 1;

      for (let i = 0; i < candles.length; i++) {
        const c = candles[i];
        const range = Math.max(0.0001, Number(c.high) - Number(c.low));
        const bodyRatio = (Number(c.close) - Number(c.open)) / range;
        const delta = Math.round(Number(c.volume || 0) * bodyRatio);
        runningCvd += delta;

        cvd.push({
          time: Number(c.time),
          value: runningCvd,
          color: delta >= 0 ? 'rgba(16, 185, 129, 0.7)' : 'rgba(239, 68, 68, 0.7)'
        });

        const rv = avgVol > 0 ? Number((Number(c.volume || 0) / avgVol).toFixed(2)) : 1;
        rvol.push({
          time: Number(c.time),
          value: rv,
          color: rv >= 2.0 ? '#fbbf24' : (rv >= 1.2 ? '#38bdf8' : 'rgba(148, 163, 184, 0.45)')
        });

        const curPct = firstClose > 0 ? ((Number(c.close) - firstClose) / firstClose) * 100 : 0;
        rs.push({
          time: Number(c.time),
          value: Number((curPct - egx30ReturnPct).toFixed(2))
        });

        if (i >= 19) {
          const slice = candles.slice(i - 19, i + 1);
          const closes = slice.map(x => Number(x.close));
          const sma = closes.reduce((s, v) => s + v, 0) / 20;
          const midHL = (Math.max(...slice.map(x => x.high)) + Math.min(...slice.map(x => x.low))) / 2;
          const mom = Number((Number(c.close) - (midHL + sma) / 2).toFixed(3));
          squeeze.push({
            time: Number(c.time),
            value: mom,
            color: mom >= 0 ? '#10b981' : '#ef4444'
          });
        }
      }

      self.postMessage({
        id,
        type,
        result: { cvd, rvol, squeeze, rs }
      });
    }
  } catch (err) {
    self.postMessage({ id, type, error: err.message });
  }
};
