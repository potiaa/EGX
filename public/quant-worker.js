// ============================================================================
// EGX PRO — Phase 3 Web Worker (Offloads heavy chart calculations for 60fps UI)
// ============================================================================

const WORKER_CAIRO_DF = (() => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch (e) {
    return null;
  }
})();

function getCairoDateKeyWorker(secOrMs) {
  const ms = Number(secOrMs) > 1e11 ? Number(secOrMs) : Number(secOrMs) * 1000;
  try {
    if (WORKER_CAIRO_DF) return WORKER_CAIRO_DF.format(new Date(ms));
  } catch (e) {}
  return new Date(ms).toISOString().slice(0, 10);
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
      let totalVol = 0;
      for (const c of candles) {
        const v = Number(c.volume) || 1;
        totalVol += v;
        const cLow = Math.min(Number(c.low), Number(c.high));
        const cHigh = Math.max(Number(c.low), Number(c.high));
        if (!Number.isFinite(cLow) || !Number.isFinite(cHigh) || cHigh <= cLow) {
          const idx = Math.min(binsCount - 1, Math.max(0, Math.floor((Number(c.close) - minP) / step)));
          bins[idx] += v;
        } else {
          const startIdx = Math.min(binsCount - 1, Math.max(0, Math.floor((cLow - minP) / step)));
          const endIdx = Math.min(binsCount - 1, Math.max(startIdx, Math.floor((cHigh - minP) / step)));
          const span = endIdx - startIdx + 1;
          const vPerBin = v / span;
          for (let b = startIdx; b <= endIdx; b++) {
            bins[b] += vPerBin;
          }
        }
      }
      const maxBinVol = Math.max(...bins, 1);
      const pocIdx = bins.indexOf(maxBinVol);
      const pocPrice = minP + (pocIdx + 0.5) * step;

      // 70% Institutional Value Area (VAH / VAL) expansion around POC
      const targetVaVol = totalVol * 0.70;
      let vaVol = bins[pocIdx] || 0;
      let lowIdx = pocIdx;
      let highIdx = pocIdx;
      while (vaVol < targetVaVol && (lowIdx > 0 || highIdx < binsCount - 1)) {
        const nextLowVol = lowIdx > 0 ? bins[lowIdx - 1] : -1;
        const nextHighVol = highIdx < binsCount - 1 ? bins[highIdx + 1] : -1;
        if (nextHighVol >= nextLowVol && highIdx < binsCount - 1) {
          highIdx++;
          vaVol += bins[highIdx];
        } else if (lowIdx > 0) {
          lowIdx--;
          vaVol += bins[lowIdx];
        } else {
          break;
        }
      }
      const valPrice = minP + lowIdx * step;
      const vahPrice = minP + (highIdx + 1) * step;

      self.postMessage({
        id,
        type,
        result: { minP, maxP, step, bins, maxBinVol, pocIdx, pocPrice, vahIdx: highIdx, valIdx: lowIdx, vahPrice, valPrice }
      });
    } else if (type === 'CALC_VIP_SERIES') {
      const { candles = [], egx30ReturnPct = 0, sqzPeriod = 20, rvolSpike = 2.0, colors = {} } = payload || {};
      const cvdUpColor = colors.cvdUp || 'rgba(16, 185, 129, 0.7)';
      const cvdDownColor = colors.cvdDown || 'rgba(239, 68, 68, 0.7)';
      const rvolSpikeColor = colors.rvolSpikeColor || '#fbbf24';
      const sqzUpColor = colors.sqzUpColor || '#10b981';
      const sqzDownColor = colors.sqzDownColor || '#ef4444';
      const cvd = [];
      const rvol = [];
      const squeeze = [];
      const rs = [];
      const mvwap = [];

      let runningCvd = 0;
      const vols = candles.map(c => Number(c.volume || 0));
      const rvolPeriod = 20;
      let rvolPrevSum = 0;
      const latestDayKey = candles.length ? getCairoDateKeyWorker(Number(candles[candles.length - 1].time)) : '';
      let latestDayBaseClose = 0;
      let latestDayFirstIdx = Math.max(0, candles.length - 1);
      for (let k = 0; k < candles.length; k++) {
        if (getCairoDateKeyWorker(Number(candles[k].time)) === latestDayKey) {
          latestDayFirstIdx = k;
          latestDayBaseClose = k > 0
            ? Number(candles[k - 1].close || candles[k].open || candles[k].close || 0)
            : Number(candles[k].open || candles[k].close || 0);
          break;
        }
      }
      const latestDaySpan = Math.max(1, (candles.length - 1) - latestDayFirstIdx);
      const dayQueue = [];
      const dayStats = new Map();
      let trSumInit = 0;
      let runningAtr = 0;

      for (let i = 0; i < candles.length; i++) {
        const c = candles[i];
        const tSec = Number(c.time);
        const hiBar = Number(c.high);
        const loBar = Number(c.low);
        const clBar = Number(c.close);
        const prevClBar = i > 0 ? Number(candles[i - 1].close) : clBar;
        const barTr = Math.max(hiBar - loBar, Math.abs(hiBar - prevClBar), Math.abs(loBar - prevClBar));
        if (i < sqzPeriod) {
          trSumInit += barTr;
          if (i === sqzPeriod - 1) runningAtr = trSumInit / sqzPeriod;
        } else {
          runningAtr = (runningAtr * (sqzPeriod - 1) + barTr) / sqzPeriod;
        }
        const range = Math.max(0.0001, hiBar - loBar);
        const bodyRatio = (clBar - Number(c.open)) / range;
        const delta = Math.round(Number(c.volume || 0) * bodyRatio);
        runningCvd += delta;

        cvd.push({
          time: tSec,
          value: runningCvd,
          color: delta >= 0 ? cvdUpColor : cvdDownColor
        });

        const prevWinLen = Math.min(i, rvolPeriod);
        const rollingAvgVol = prevWinLen > 0 ? (rvolPrevSum / prevWinLen) : vols[i];
        const rv = rollingAvgVol > 0 ? Number((vols[i] / rollingAvgVol).toFixed(2)) : 1;
        rvolPrevSum += vols[i];
        if (i >= rvolPeriod) rvolPrevSum -= vols[i - rvolPeriod];
        rvol.push({
          time: tSec,
          value: rv,
          color: rv >= rvolSpike ? rvolSpikeColor : (rv >= 1.2 ? '#38bdf8' : 'rgba(148, 163, 184, 0.45)')
        });

        const dKey = getCairoDateKeyWorker(tSec);
        let rsVal = 0;
        if (dKey === latestDayKey && latestDayBaseClose > 0) {
          const curDayRet = ((clBar - latestDayBaseClose) / latestDayBaseClose) * 100;
          const dayProgress = candles.length - 1 > latestDayFirstIdx ? ((i - latestDayFirstIdx) / latestDaySpan) : 1;
          rsVal = curDayRet - (Number(egx30ReturnPct || 0) * dayProgress);
        } else {
          const baseBar = i > 0 ? Number(candles[i - 1].close || c.open || clBar) : Number(c.open || clBar);
          rsVal = baseBar > 0 ? (((clBar - baseBar) / baseBar) * 100) : 0;
        }
        rs.push({
          time: tSec,
          value: Number(rsVal.toFixed(2))
        });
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
          const startIdx = i - sqzPeriod + 1;
          let sumClose = 0;
          let maxHigh = -Infinity;
          let minLow = Infinity;
          for (let j = startIdx; j <= i; j++) {
            const cj = candles[j];
            const cl = Number(cj.close);
            const hi = Number(cj.high);
            const lo = Number(cj.low);
            sumClose += cl;
            if (hi > maxHigh) maxHigh = hi;
            if (lo < minLow) minLow = lo;
          }
          const sma = sumClose / sqzPeriod;
          let variance = 0;
          for (let j = startIdx; j <= i; j++) {
            const d = Number(candles[j].close) - sma;
            variance += d * d;
          }
          variance /= sqzPeriod;
          const sd = Math.sqrt(variance);
          const atr = sqzPeriod > 1 ? runningAtr : sd;
          const isSqueezed = (sma + 2 * sd) < (sma + 1.5 * atr) && (sma - 2 * sd) > (sma - 1.5 * atr);
          const midHL = (maxHigh + minLow) / 2;
          const mom = Number((Number(c.close) - (midHL + sma) / 2).toFixed(3));
          squeeze.push({
            time: tSec,
            value: mom,
            isSqueezed,
            color: mom >= 0 ? sqzUpColor : sqzDownColor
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
