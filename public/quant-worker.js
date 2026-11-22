// ============================================================================
// EGX PRO — Phase 3 Web Worker (Offloads heavy chart calculations for 60fps UI)
// ============================================================================

function getCairoDateKeyWorker(secOrMs) {
  const ms = Number(secOrMs) > 1e11 ? Number(secOrMs) : Number(secOrMs) * 1000;
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  } catch (e) {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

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
      const { candles = [], egx30ReturnPct = 0, sqzPeriod = 20, rvolSpike = 2.0 } = payload || {};
      const cvd = [];
      const rvol = [];
      const squeeze = [];
      const rs = [];
      const mvwap = [];

      let runningCvd = 0;
      const vols = candles.map(c => Number(c.volume || 0));
      const avgVol = vols.length ? vols.reduce((s, v) => s + v, 0) / vols.length : 1;
      const firstClose = candles.length ? Number(candles[0].close || 1) : 1;
      const dayQueue = [];
      const dayStats = new Map();

      for (let i = 0; i < candles.length; i++) {
        const c = candles[i];
        const tSec = Number(c.time);
        const range = Math.max(0.0001, Number(c.high) - Number(c.low));
        const bodyRatio = (Number(c.close) - Number(c.open)) / range;
        const delta = Math.round(Number(c.volume || 0) * bodyRatio);
        runningCvd += delta;

        cvd.push({
          time: tSec,
          value: runningCvd,
          color: delta >= 0 ? 'rgba(16, 185, 129, 0.7)' : 'rgba(239, 68, 68, 0.7)'
        });

        const rv = avgVol > 0 ? Number((Number(c.volume || 0) / avgVol).toFixed(2)) : 1;
        rvol.push({
          time: tSec,
          value: rv,
          color: rv >= rvolSpike ? '#fbbf24' : (rv >= 1.2 ? '#38bdf8' : 'rgba(148, 163, 184, 0.45)')
        });

        const curPct = firstClose > 0 ? ((Number(c.close) - firstClose) / firstClose) * 100 : 0;
        const progress = candles.length > 1 ? (i / (candles.length - 1)) : 1;
        rs.push({
          time: tSec,
          value: Number((curPct - (Number(egx30ReturnPct || 0) * progress)).toFixed(2))
        });

        // 5-Session Rolling MVWAP in Africa/Cairo
        const dKey = getCairoDateKeyWorker(tSec);
        if (!dayStats.has(dKey)) {
          dayStats.set(dKey, { pv: 0, v: 0 });
          dayQueue.push(dKey);
          if (dayQueue.length > 5) {
            const oldKey = dayQueue.shift();
            dayStats.delete(oldKey);
          }
        }
        const tp = (Number(c.high) + Number(c.low) + Number(c.close)) / 3;
        const cv = Math.max(1, Number(c.volume) || 1);
        const curDaySt = dayStats.get(dKey);
        curDaySt.pv += tp * cv;
        curDaySt.v += cv;
        let rollPv = 0, rollV = 0;
        for (const k of dayQueue) {
          const ds = dayStats.get(k);
          rollPv += ds.pv;
          rollV += ds.v;
        }
        mvwap.push({
          time: tSec,
          value: rollV > 0 ? Number((rollPv / rollV).toFixed(3)) : Number(c.close)
        });

        if (i >= sqzPeriod - 1) {
          const slice = candles.slice(i - sqzPeriod + 1, i + 1);
          const closes = slice.map(x => Number(x.close));
          const sma = closes.reduce((s, v) => s + v, 0) / sqzPeriod;
          const variance = closes.reduce((s, v) => s + Math.pow(v - sma, 2), 0) / sqzPeriod;
          const sd = Math.sqrt(variance);
          let trSum = 0;
          for (let j = 1; j < slice.length; j++) {
            const cur = slice[j], prev = slice[j - 1];
            trSum += Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close));
          }
          const atr = slice.length > 1 ? trSum / (slice.length - 1) : sd;
          const isSqueezed = (sma + 2 * sd) < (sma + 1.5 * atr) && (sma - 2 * sd) > (sma - 1.5 * atr);
          const midHL = (Math.max(...slice.map(x => x.high)) + Math.min(...slice.map(x => x.low))) / 2;
          const mom = Number((Number(c.close) - (midHL + sma) / 2).toFixed(3));
          squeeze.push({
            time: tSec,
            value: mom,
            isSqueezed,
            color: mom >= 0 ? (isSqueezed ? '#34d399' : '#10b981') : '#ef4444'
          });
        }
      }

      self.postMessage({
        id,
        type,
        result: { cvd, rvol, squeeze, rs, mvwap }
      });
    }
  } catch (err) {
    self.postMessage({ id, type, error: err.message });
  }
};
