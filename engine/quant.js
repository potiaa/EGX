const { fastCairoParts, getCairoOffsetSec } = require('./infra');
const QUANT_MEMO_CACHE = new Map();
// ============================================================================
// EGX PRO — Phase 2 Quantitative Microstructure & Institutional Indicators Engine
// ============================================================================
// 100% deterministic Node.js math (0 AI API cost, <5ms execution):
// - CVD & Divergence, Order Splitting (TWAP), Multi-Level Sweep
// - Ask Liquidity Vacuum, Wall Erosion vs Pulling, Persistent Heat-Zones
// - MVWAP Closing Predictor, Circuit Breaker Limit Trap
// - TTM Squeeze, VWAP ±1σ/±2σ Bands, SMC (BOS/CHoCH/FVG), RS vs EGX30
// - Confluence Score (0-100) + Net-Profit Breakeven Guard + Entry/TP1/TP2/SL
// ============================================================================

const DEFAULT_BREAKEVEN_PCT = Number(process.env.EGX_BREAKEVEN_PCT || 0.55);

// ----------------------------------------------------------------------------
// 1. Technical Indicators & Volatility Math
// ----------------------------------------------------------------------------
function calcEMAValues(closes, period) {
  if (!closes || closes.length < period) return [];
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += closes[i];
  let prev = sum / period;
  const out = new Array(closes.length).fill(null);
  out[period - 1] = prev;
  for (let i = period; i < closes.length; i++) {
    prev = closes[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function calcRSIValue(closes, period = 14) {
  const cleanCloses = Array.isArray(closes) ? closes.map(Number).filter(Number.isFinite) : [];
  if (cleanCloses.length <= period) return null;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = cleanCloses[i] - cleanCloses[i - 1];
    if (d >= 0) gains += d;
    else losses -= d;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < cleanCloses.length; i++) {
    const d = cleanCloses[i] - cleanCloses[i - 1];
    avgGain = (avgGain * (period - 1) + (d >= 0 ? d : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (d < 0 ? -d : 0)) / period;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(2));
}

function calcATR(candles, period = 14) {
  if (!candles || candles.length < period + 1) return 0;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - p.close),
      Math.abs(c.low - p.close)
    );
    trs.push(tr);
  }
  let atr = trs.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

function calcVWAPAndBands(candles) {
  if (!candles || candles.length === 0) {
    return { vwap: 0, upper1: 0, lower1: 0, upper2: 0, lower2: 0, mvwap: 0 };
  }
  const dayBuckets = new Map();
  let lastDayStr = '';
  for (const c of candles) {
    if (!c || !c.time) continue;
    const dStr = fastCairoParts(Number(c.time)).dateStr;
    lastDayStr = dStr;
    if (!dayBuckets.has(dStr)) dayBuckets.set(dStr, []);
    dayBuckets.get(dStr).push(c);
  }
  const targetCandles = (lastDayStr && dayBuckets.get(lastDayStr)?.length)
    ? dayBuckets.get(lastDayStr)
    : candles;

  let cumVol = 0;
  let cumPV = 0;
  let cumPV2 = 0;
  for (const c of targetCandles) {
    const tp = (Number(c.high) + Number(c.low) + Number(c.close)) / 3;
    if (!Number.isFinite(tp)) continue;
    const v = Math.max(1, Number(c.volume) || 0);
    cumVol += v;
    cumPV += tp * v;
    cumPV2 += tp * tp * v;
  }
  const vwap = cumVol > 0 ? cumPV / cumVol : Number(candles[candles.length - 1].close || 0);
  const variance = cumVol > 0 ? Math.max(0, cumPV2 / cumVol - vwap * vwap) : 0;
  const sd = Math.sqrt(variance);

  // True Multi-Session VWAP (MVWAP) across up to last 5 Cairo trading days
  const recentDays = Array.from(dayBuckets.keys()).slice(-5);
  let mCumVol = 0;
  let mCumPV = 0;
  for (const dKey of recentDays) {
    for (const c of dayBuckets.get(dKey)) {
      const tp = (Number(c.high) + Number(c.low) + Number(c.close)) / 3;
      if (!Number.isFinite(tp)) continue;
      const v = Math.max(1, Number(c.volume) || 0);
      mCumVol += v;
      mCumPV += tp * v;
    }
  }
  const mvwap = (mCumVol > 0 && recentDays.length > 1) ? (mCumPV / mCumVol) : vwap;

  return {
    vwap: Number(vwap.toFixed(2)),
    mvwap: Number(mvwap.toFixed(2)),
    sd: Number(sd.toFixed(3)),
    upper1: Number((vwap + sd).toFixed(2)),
    lower1: Number((vwap - sd).toFixed(2)),
    upper2: Number((vwap + 2 * sd).toFixed(2)),
    lower2: Number((vwap - 2 * sd).toFixed(2))
  };
}

function calcTrendRegime(candlesDaily = [], candlesIntraday = [], curPrice = 0) {
  const dailyCloses = (candlesDaily || []).map(c => Number(c.close)).filter(n => Number.isFinite(n) && n > 0);
  const intraCloses = (candlesIntraday || []).map(c => Number(c.close)).filter(n => Number.isFinite(n) && n > 0);

  let closes = null;
  let timeframe = 'NONE';
  if (dailyCloses.length >= 50) {
    closes = dailyCloses;
    timeframe = 'DAILY';
  } else if (intraCloses.length >= 50) {
    closes = intraCloses;
    timeframe = 'INTRADAY';
  }

  if (!closes) {
    return { trendRegime: 'SIDEWAYS', ema20: null, ema50: null, timeframe };
  }

  const ema20Arr = calcEMAValues(closes, 20);
  const ema50Arr = calcEMAValues(closes, 50);
  const ema20 = ema20Arr[ema20Arr.length - 1];
  const ema50 = ema50Arr[ema50Arr.length - 1];
  const refPrice = Number(curPrice || closes[closes.length - 1] || 0);

  if (!Number.isFinite(ema20) || !Number.isFinite(ema50) || refPrice <= 0) {
    return { trendRegime: 'SIDEWAYS', ema20: null, ema50: null, timeframe };
  }

  let trendRegime = 'SIDEWAYS';
  if (refPrice > ema20 && ema20 > ema50) {
    trendRegime = 'UPTREND';
  } else if (refPrice < ema20 && ema20 < ema50) {
    trendRegime = 'DOWNTREND';
  }

  return {
    trendRegime,
    ema20: Number(ema20.toFixed(2)),
    ema50: Number(ema50.toFixed(2)),
    timeframe
  };
}

function resolveFactorWeights(customWeights = null) {
  if (customWeights && typeof customWeights === 'object') return customWeights;
  try {
    const mod = require('./learner');
    if (mod && mod.LearnerStore && typeof mod.LearnerStore.getWeights === 'function') {
      return mod.LearnerStore.getWeights();
    }
  } catch (e) {}
  return {};
}

function calcTTMSqueeze(candles, period = 20, bbMult = 2.0, kcMult = 1.5) {
  if (!candles || candles.length < period + 2) {
    return { isSqueezed: false, fired: false, momentum: 0 };
  }
  const slice = candles.slice(-period);
  const closes = slice.map(c => Number(c.close));
  const sma = closes.reduce((s, v) => s + v, 0) / period;
  const variance = closes.reduce((s, v) => s + Math.pow(v - sma, 2), 0) / period;
  const sd = Math.sqrt(variance);
  const bbUpper = sma + bbMult * sd;
  const bbLower = sma - bbMult * sd;

  const atr = calcATR(candles.slice(-(period + 5)), period) || (sd * 0.8);
  const kcUpper = sma + kcMult * atr;
  const kcLower = sma - kcMult * atr;

  const isSqueezed = bbUpper < kcUpper && bbLower > kcLower;
  const lastClose = closes[closes.length - 1];
  let maxHigh = -Infinity;
  let minLow = Infinity;
  for (let i = 0; i < slice.length; i++) {
    const h = Number(slice[i].high);
    const l = Number(slice[i].low);
    if (h > maxHigh) maxHigh = h;
    if (l < minLow) minLow = l;
  }
  const midHL = (maxHigh + minLow) / 2;
  const momentum = Number((lastClose - (midHL + sma) / 2).toFixed(3));

  return { isSqueezed, squeezeOn: isSqueezed, fired: !isSqueezed && Math.abs(momentum) > 0, momentum };
}

function calcSMC(candles) {
  if (!candles || candles.length < 15) {
    return { trend: 'neutral', bos: null, choch: null, fvgZones: [], orderBlocks: [] };
  }
  const recent = candles.slice(-40);
  const swingsHigh = [];
  const swingsLow = [];

  for (let i = 2; i < recent.length - 2; i++) {
    const h = recent[i].high;
    const l = recent[i].low;
    if (h > recent[i - 1].high && h > recent[i - 2].high && h > recent[i + 1].high && h > recent[i + 2].high) {
      swingsHigh.push({ idx: i, price: h, time: recent[i].time });
    }
    if (l < recent[i - 1].low && l < recent[i - 2].low && l < recent[i + 1].low && l < recent[i + 2].low) {
      swingsLow.push({ idx: i, price: l, time: recent[i].time });
    }
  }

  const last = recent[recent.length - 1];
  const prevSwingH = swingsHigh.length ? swingsHigh[swingsHigh.length - 1] : null;
  const prevSwingL = swingsLow.length ? swingsLow[swingsLow.length - 1] : null;

  let trend = 'neutral';
  let bos = null;
  let choch = null;

  if (prevSwingH && last.close > prevSwingH.price) {
    trend = 'bullish';
    bos = { type: 'BULLISH_BOS', level: Number(prevSwingH.price.toFixed(2)), time: last.time };
    if (swingsHigh.length >= 2 && swingsHigh[swingsHigh.length - 2].price > prevSwingH.price) {
      choch = { type: 'BULLISH_CHOCH', level: Number(prevSwingH.price.toFixed(2)), time: last.time };
    }
  } else if (prevSwingL && last.close < prevSwingL.price) {
    trend = 'bearish';
    bos = { type: 'BEARISH_BOS', level: Number(prevSwingL.price.toFixed(2)), time: last.time };
    if (
      (swingsLow.length >= 2 && swingsLow[swingsLow.length - 2].price < prevSwingL.price) ||
      (swingsHigh.length >= 2 && swingsHigh[swingsHigh.length - 1].price > swingsHigh[swingsHigh.length - 2].price)
    ) {
      choch = { type: 'BEARISH_CHOCH', level: Number(prevSwingL.price.toFixed(2)), time: last.time };
    }
  }

  // Fair Value Gaps (FVG) in last 20 bars
  const fvgZones = [];
  for (let i = Math.max(2, recent.length - 20); i < recent.length; i++) {
    const c0 = recent[i - 2];
    const c2 = recent[i];
    if (c2.low > c0.high) {
      fvgZones.push({ type: 'bullish', top: Number(c2.low.toFixed(2)), bottom: Number(c0.high.toFixed(2)), time: c2.time });
    } else if (c2.high < c0.low) {
      fvgZones.push({ type: 'bearish', top: Number(c0.low.toFixed(2)), bottom: Number(c2.high.toFixed(2)), time: c2.time });
    }
  }

  // Last Bullish & Bearish Order Blocks (impulsive displacement candles)
  const orderBlocks = [];
  for (let i = recent.length - 3; i >= 2; i--) {
    const c = recent[i];
    const next = recent[i + 1];
    if (c.close < c.open && next.close > next.open && (next.close - next.open) > Math.max(0.001, c.open - c.close) * 1.5) {
      orderBlocks.push({ type: 'bullish', top: Number(c.high.toFixed(2)), bottom: Number(c.low.toFixed(2)), time: c.time });
    } else if (c.close > c.open && next.close < next.open && (next.open - next.close) > Math.max(0.001, c.close - c.open) * 1.5) {
      orderBlocks.push({ type: 'bearish', top: Number(c.high.toFixed(2)), bottom: Number(c.low.toFixed(2)), time: c.time });
    }
    if (orderBlocks.length >= 3) break;
  }

  return { trend, bos, choch, fvgZones: fvgZones.slice(-3), orderBlocks };
}

function calcVolumeProfile(candles = [], binsCount = 24) {
  if (!Array.isArray(candles) || candles.length < 10) return null;
  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of candles) {
    if (!c) continue;
    const l = Number(c.low);
    const h = Number(c.high);
    if (Number.isFinite(l) && l < minP) minP = l;
    if (Number.isFinite(h) && h > maxP) maxP = h;
  }
  if (!Number.isFinite(minP) || !Number.isFinite(maxP) || minP >= maxP) return null;
  const step = (maxP - minP) / binsCount;
  const bins = new Array(binsCount).fill(0);
  let totalVol = 0;
  for (const c of candles) {
    if (!c) continue;
    const v = Math.max(1, Number(c.volume || 1));
    totalVol += v;
    const sIdx = Math.min(binsCount - 1, Math.max(0, Math.floor((Number(c.low) - minP) / step)));
    const eIdx = Math.min(binsCount - 1, Math.max(sIdx, Math.floor((Number(c.high) - minP) / step)));
    const per = v / (eIdx - sIdx + 1);
    for (let b = sIdx; b <= eIdx; b++) bins[b] += per;
  }
  let pocIdx = 0;
  for (let b = 1; b < binsCount; b++) if (bins[b] > bins[pocIdx]) pocIdx = b;
  const targetVa = totalVol * 0.70;
  let vaVol = bins[pocIdx];
  let lo = pocIdx;
  let hi = pocIdx;
  while (vaVol < targetVa && (lo > 0 || hi < binsCount - 1)) {
    const nLo = lo > 0 ? bins[lo - 1] : -1;
    const nHi = hi < binsCount - 1 ? bins[hi + 1] : -1;
    if (nHi >= nLo && hi < binsCount - 1) {
      hi++;
      vaVol += bins[hi];
    } else if (lo > 0) {
      lo--;
      vaVol += bins[lo];
    } else {
      break;
    }
  }
  return {
    pocPrice: Number((minP + (pocIdx + 0.5) * step).toFixed(3)),
    valPrice: Number((minP + lo * step).toFixed(3)),
    vahPrice: Number((minP + (hi + 1) * step).toFixed(3))
  };
}

function calcKaufmanER(candles = [], period = 20) {
  if (!Array.isArray(candles) || candles.length <= period) return 0.5;
  const sl = candles.slice(-(period + 1));
  const netMove = Math.abs(Number(sl[period].close || 0) - Number(sl[0].close || 0));
  let pathSum = 0;
  for (let k = 1; k <= period; k++) {
    pathSum += Math.abs(Number(sl[k].close || 0) - Number(sl[k - 1].close || 0));
  }
  return pathSum > 0 ? Number((netMove / pathSum).toFixed(4)) : 0.5;
}

function analyzeOrderBookL2V2(depthData, depthSnapshots = [], trades = [], nowMs = Date.now()) {
  const isBboOnly = Boolean(depthData && depthData.isBboOnly);
  const aggBids = (depthData && (depthData.aggBids || depthData.bids)) || [];
  const aggAsks = (depthData && (depthData.aggAsks || depthData.asks)) || [];
  const b0 = aggBids[0];
  const a0 = aggAsks[0];
  let microprice = 0;
  let microSkewPct = 0;

  if (!isBboOnly && b0 && a0 && (Number(b0.qty || 0) + Number(a0.qty || 0)) > 0 && Number(a0.price) > Number(b0.price)) {
    const weights = [1, 0.5, 0.25];
    let wBid = 0;
    let wAsk = 0;
    for (let k = 0; k < 3; k++) {
      if (aggBids[k]) wBid += Number(aggBids[k].qty || 0) * weights[k];
      if (aggAsks[k]) wAsk += Number(aggAsks[k].qty || 0) * weights[k];
    }
    const imb = (wBid + wAsk) > 0 ? (wBid / (wBid + wAsk)) : 0.5;
    microprice = imb * Number(a0.price) + (1 - imb) * Number(b0.price);
    const mid = 0.5 * (Number(a0.price) + Number(b0.price));
    microSkewPct = Number((((microprice - mid) / (Number(a0.price) - Number(b0.price))) * 100).toFixed(1));
  }

  let ofi = 0;
  if (!isBboOnly && Array.isArray(depthSnapshots) && depthSnapshots.length >= 2) {
    for (let k = 1; k < depthSnapshots.length; k++) {
      const p = depthSnapshots[k - 1];
      const c = depthSnapshots[k];
      if (!p || !c) continue;
      ofi += ((Number(c.bestBid) >= Number(p.bestBid) ? Number(c.totalBidQty || 0) : 0) - (Number(c.bestBid) <= Number(p.bestBid) ? Number(p.totalBidQty || 0) : 0))
        - ((Number(c.bestAsk) <= Number(p.bestAsk) ? Number(c.totalAskQty || 0) : 0) - (Number(c.bestAsk) >= Number(p.bestAsk) ? Number(p.totalAskQty || 0) : 0));
    }
  }

  let iceberg = 'NONE';
  if (!isBboOnly && Array.isArray(depthSnapshots) && depthSnapshots.length >= 2 && Array.isArray(trades) && trades.length >= 4) {
    const prevSnap = depthSnapshots[depthSnapshots.length - 2];
    const prevSnapTs = Number(prevSnap?.t || 0);
    const isInSnapWindow = (t) => {
      if (!t) return false;
      if (!(prevSnapTs > 0)) return true;
      let tMs = Number(t.time || 0);
      if (tMs <= 0) return false;
      if (tMs < 1e11) tMs *= 1000;
      if (t.source !== 'YOUNIT_LIVE' && !t._timeNormalized && tMs > nowMs + 1800000) {
        tMs -= getCairoOffsetSec(tMs) * 1000;
      }
      return tMs >= prevSnapTs - 5000;
    };
    const pa = prevSnap?.topAsks?.[0] || prevSnap?.topAsk;
    const pb = prevSnap?.topBids?.[0] || prevSnap?.topBid;
    if (pa && Number(pa.qty) > 0 && a0 && Number(a0.price) <= Number(pa.price)) {
      const buyAtAsk = trades
        .filter(t => isInSnapWindow(t) && String(t?.type || t?.side || '').toUpperCase() === 'BUY' && Math.abs(Number(t.price) - Number(pa.price)) <= 0.001)
        .reduce((s, t) => s + Number(t.qty || t.volume || 0), 0);
      if (buyAtAsk >= Number(pa.qty) * 1.65 && Number(a0.qty || 0) >= Number(pa.qty) * 0.4) {
        iceberg = 'SELL_ICE';
      }
    }
    if (pb && Number(pb.qty) > 0 && b0 && Number(b0.price) >= Number(pb.price)) {
      const sellAtBid = trades
        .filter(t => isInSnapWindow(t) && String(t?.type || t?.side || '').toUpperCase() === 'SELL' && Math.abs(Number(t.price) - Number(pb.price)) <= 0.001)
        .reduce((s, t) => s + Number(t.qty || t.volume || 0), 0);
      if (sellAtBid >= Number(pb.qty) * 1.65 && Number(b0.qty || 0) >= Number(pb.qty) * 0.4) {
        iceberg = 'BUY_ICE';
      }
    }
  }

  let vpin = 0;
  let vpinSignedFlow = 0;
  if (Array.isArray(trades) && trades.length >= 10) {
    const tv = trades.reduce((s, t) => s + Math.max(0, Number(t?.qty || t?.volume || 0)), 0);
    if (tv > 0) {
      const numBuckets = 5;
      const bucketSize = tv / numBuckets;
      let acc = 0;
      let bBuy = 0;
      let bSell = 0;
      let imbalanceSum = 0;
      let bucketsCount = 0;
      for (let i = trades.length - 1; i >= 0; i--) {
        const t = trades[i];
        if (!t) continue;
        let rem = Math.max(0, Number(t.qty || t.volume || 0));
        if (rem <= 0) continue;
        const isBuy = String(t.type || t.side || '').toUpperCase() === 'BUY';
        while (rem > 1e-9 && bucketsCount < numBuckets) {
          const take = Math.min(rem, bucketSize - acc);
          if (isBuy) bBuy += take;
          else bSell += take;
          acc += take;
          rem -= take;
          if (acc >= bucketSize - 1e-9) {
            imbalanceSum += Math.abs(bBuy - bSell);
            vpinSignedFlow += (bBuy - bSell);
            bucketsCount++;
            acc = 0;
            bBuy = 0;
            bSell = 0;
          }
        }
      }
      if (acc > 1e-6 && bucketsCount < numBuckets) {
        imbalanceSum += Math.abs(bBuy - bSell);
        vpinSignedFlow += (bBuy - bSell);
        bucketsCount++;
      }
      const denom = Math.max(1e-9, Math.min(tv, bucketsCount * bucketSize));
      if (bucketsCount > 0) {
        vpin = Number(Math.max(0, Math.min(1, imbalanceSum / denom)).toFixed(3));
      }
    }
  }

  return {
    microprice: Number(microprice.toFixed(3)),
    microSkewPct,
    ofi: Math.round(ofi),
    iceberg,
    vpin,
    vpinSignedFlow: Math.round(vpinSignedFlow),
    toxicSellFlow: vpin >= 0.62 && vpinSignedFlow < 0
  };
}

// ----------------------------------------------------------------------------
// 2. Tape & Order-Book Microstructure Engines
// ----------------------------------------------------------------------------
function analyzeTapeMicrostructure(trades = []) {
  // trades are sorted newest-first in server.js; iterate backwards for chronological CVD without cloning
  const len = Array.isArray(trades) ? trades.length : 0;
  let cvd = 0;
  let buyVol = 0;
  let sellVol = 0;
  let whaleBuyVal = 0;
  let whaleBuyQty = 0;
  let whaleSellVal = 0;
  let whaleSellQty = 0;

  const canCheckDiv = len >= 16;
  const mid = len >> 1;
  let minP1 = Infinity, minC1 = Infinity, maxP1 = -Infinity, maxC1 = -Infinity;
  let minP2 = Infinity, minC2 = Infinity, maxP2 = -Infinity, maxC2 = -Infinity;

  // Order Splitting (TWAP Algo Detection): consecutive same-side fills within 12s
  const splitClusters = [];
  let cluster = null;

  const finalizeCluster = (c) => {
    if (c && c.count >= 4 && (c.totalQty >= 20000 || c.totalVal >= 250000)) {
      splitClusters.push({
        side: c.isBuy ? 'BUY' : 'SELL',
        count: c.count,
        totalQty: c.totalQty,
        totalVal: Math.round(c.totalVal),
        levelsCleared: c.levels ? c.levels.size : 1,
        durationMs: c.lastTime - c.startTime
      });
    }
  };

  for (let i = len - 1, chronoIdx = 0; i >= 0; i--, chronoIdx++) {
    const t = trades[i];
    if (!t) continue;
    const q = Number(t.qty || 0);
    const p = Number(t.price || 0);
    const val = Number(t.value || p * q);
    const sideUpper = String(t.type || t.side || '').toUpperCase();
    const isBuy = sideUpper === 'BUY';

    if (isBuy) {
      cvd += q;
      buyVol += q;
      if (q >= 20000 || val >= 250000) {
        whaleBuyQty += q;
        whaleBuyVal += val;
      }
    } else {
      cvd -= q;
      sellVol += q;
      if (q >= 20000 || val >= 250000) {
        whaleSellQty += q;
        whaleSellVal += val;
      }
    }

    if (canCheckDiv) {
      if (chronoIdx < mid) {
        if (p < minP1) minP1 = p;
        if (p > maxP1) maxP1 = p;
        if (cvd < minC1) minC1 = cvd;
        if (cvd > maxC1) maxC1 = cvd;
      } else {
        if (p < minP2) minP2 = p;
        if (p > maxP2) maxP2 = p;
        if (cvd < minC2) minC2 = cvd;
        if (cvd > maxC2) maxC2 = cvd;
      }
    }

    const tMs = Number(t.time || 0);
    if (cluster && cluster.isBuy === isBuy && Math.abs(tMs - cluster.lastTime) <= 12000) {
      cluster.count++;
      cluster.totalQty += q;
      cluster.totalVal += p * q;
      cluster.lastTime = tMs;
      if (p !== cluster.firstPrice) {
        if (!cluster.levels) cluster.levels = new Set([cluster.firstPrice]);
        cluster.levels.add(p);
      }
    } else {
      finalizeCluster(cluster);
      cluster = { isBuy, count: 1, totalQty: q, totalVal: p * q, startTime: tMs, lastTime: tMs, firstPrice: p, levels: null };
    }
  }
  finalizeCluster(cluster);

  let cvdDivergence = 'none';
  if (canCheckDiv) {
    if (minP2 <= minP1 && minC2 > minC1) cvdDivergence = 'bullish';
    else if (maxP2 >= maxP1 && maxC2 < maxC1) cvdDivergence = 'bearish';
  }

  // Multi-Level Ask/Bid Sweep (sliding 3.5s window clearing >= 2 distinct price levels)
  const sweeps = [];
  for (let i = len - 1; i >= 0; i--) {
    const startT = trades[i];
    if (!startT) continue;
    const startMs = Number(startT.time || 0);
    if (sweeps.length && startMs - sweeps[sweeps.length - 1].endMs <= 3500) continue;
    const side = String(startT.type || startT.side || '').toUpperCase();
    const firstPrice = Number(startT.price || 0);
    let lvls = null;
    let secondPrice = NaN;
    let distinctCount = 1;
    let qtySum = Number(startT.qty || 0);
    let valSum = firstPrice * qtySum;
    let endMs = startMs;
    for (let j = i - 1; j >= 0; j--) {
      const curT = trades[j];
      if (!curT) continue;
      const curMs = Number(curT.time || 0);
      if (curMs - startMs > 3500) break;
      if (String(curT.type || curT.side || '').toUpperCase() !== side) break;
      const cp = Number(curT.price || 0);
      if (cp !== firstPrice) {
        if (distinctCount === 1) {
          secondPrice = cp;
          distinctCount = 2;
        } else if (cp !== secondPrice) {
          if (!lvls) lvls = new Set([firstPrice, secondPrice]);
          lvls.add(cp);
          distinctCount = lvls.size;
        }
      }
      const q = Number(curT.qty || 0);
      qtySum += q;
      valSum += cp * q;
      endMs = curMs;
    }
    const levelsCleared = lvls ? lvls.size : distinctCount;
    if (levelsCleared >= 2 && (qtySum >= 10000 || valSum >= 100000)) {
      sweeps.push({
        side,
        levelsCleared,
        totalQty: qtySum,
        totalVal: Math.round(valSum),
        durationMs: endMs - startMs,
        endMs
      });
    }
  }

  const totalVol = buyVol + sellVol;
  const buyPct = totalVol > 0 ? Number(((buyVol / totalVol) * 100).toFixed(1)) : 50;
  const whaleVWAP = whaleBuyQty > 0 ? Number((whaleBuyVal / whaleBuyQty).toFixed(2)) : 0;

  return {
    cvd,
    buyVol,
    sellVol,
    buyPct,
    cvdDivergence,
    whaleVWAP,
    whaleBuyQty,
    whaleSellQty,
    splitClusters: splitClusters.slice(-5),
    sweeps: sweeps.slice(-5)
  };
}

function analyzeOrderBookMicrostructure(depthData, depthSnapshots = [], recentTrades = [], nowMs = Date.now()) {
  const isBboOnly = Boolean(depthData && depthData.isBboOnly);
  const aggBids = (depthData && (depthData.aggBids || depthData.bids)) || [];
  const aggAsks = (depthData && (depthData.aggAsks || depthData.asks)) || [];
  const bestBid = Number(depthData?.bestBid || (aggBids[0]?.price || 0));
  const bestAsk = Number(depthData?.bestAsk || (aggAsks[0]?.price || 0));

  // عند استخدام معاينة Younit L1 فقط (isBboOnly) نحافظ على bestBid/bestAsk/spreadPct دون تشويه نسب العمق أو الجدران
  const nearBidQty = isBboOnly ? 0 : aggBids.slice(0, 3).reduce((s, b) => s + Number(b.qty || 0), 0);
  const nearAskQty = isBboOnly ? 0 : aggAsks.slice(0, 3).reduce((s, a) => s + Number(a.qty || 0), 0);
  const nearSum = nearBidQty + nearAskQty;
  const nearBidRatio = nearSum > 0 ? Number(((nearBidQty / nearSum) * 100).toFixed(1)) : 50;

  const totalBidQty = isBboOnly ? 0 : Number(depthData?.totalBidQty || aggBids.reduce((s, b) => s + Number(b.qty || 0), 0));
  const totalAskQty = isBboOnly ? 0 : Number(depthData?.totalAskQty || aggAsks.reduce((s, a) => s + Number(a.qty || 0), 0));
  const totalSum = totalBidQty + totalAskQty;
  const totalBidRatio = totalSum > 0 ? Number(((totalBidQty / totalSum) * 100).toFixed(1)) : 50;

  let maxBidWall = { price: 0, qty: 0 };
  let maxAskWall = { price: 0, qty: 0 };
  if (!isBboOnly) {
    for (const b of aggBids) {
      if (Number(b.qty) > maxBidWall.qty) maxBidWall = { price: Number(b.price), qty: Number(b.qty) };
    }
    for (const a of aggAsks) {
      if (Number(a.qty) > maxAskWall.qty) maxAskWall = { price: Number(a.price), qty: Number(a.qty) };
    }
  }

  // Ask-Side Liquidity Vacuum: cost in EGP to lift asks by +1% and +2%
  let costToLift1Pct = 0;
  let costToLift2Pct = 0;
  const refP = bestAsk || bestBid || 0;
  if (!isBboOnly && refP > 0) {
    for (const a of aggAsks) {
      const p = Number(a.price);
      const q = Number(a.qty);
      if (p <= refP * 1.01) costToLift1Pct += p * q;
      if (p <= refP * 1.02) costToLift2Pct += p * q;
    }
  }
  const liquidityVacuum = !isBboOnly && refP > 0 && aggAsks.length > 0 && costToLift1Pct > 0 && costToLift1Pct < 150000;

  // Persistent Liquidity Heat-Zones (from depthSnapshots over >= 10 mins or >= 15 snapshots)
  const levelPersistence = new Map();
  for (const snap of depthSnapshots) {
    for (const b of (snap.topBids || [])) {
      if (b.qty >= 15000) {
        const k = `B_${b.price}`;
        const cur = levelPersistence.get(k) || { side: 'BID', price: b.price, hits: 0, avgQty: 0 };
        cur.hits++;
        cur.avgQty = Math.round((cur.avgQty * (cur.hits - 1) + b.qty) / cur.hits);
        levelPersistence.set(k, cur);
      }
    }
    for (const a of (snap.topAsks || [])) {
      if (a.qty >= 15000) {
        const k = `A_${a.price}`;
        const cur = levelPersistence.get(k) || { side: 'ASK', price: a.price, hits: 0, avgQty: 0 };
        cur.hits++;
        cur.avgQty = Math.round((cur.avgQty * (cur.hits - 1) + a.qty) / cur.hits);
        levelPersistence.set(k, cur);
      }
    }
  }
  const heatZones = Array.from(levelPersistence.values())
    .filter(z => z.hits >= Math.min(10, Math.max(3, Math.floor(depthSnapshots.length * 0.4))))
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 6);

  // Wall Erosion vs Pulling Check (comparing previous snapshot vs current)
  let wallEvent = 'none';
  if (depthSnapshots.length >= 2) {
    const prev = depthSnapshots[depthSnapshots.length - 2];
    const prevTopAsk = prev.topAsks && prev.topAsks[0];
    if (prevTopAsk && prevTopAsk.qty >= 20000) {
      const curAtPrice = aggAsks.find(a => Number(a.price) === Number(prevTopAsk.price));
      const curQty = curAtPrice ? Number(curAtPrice.qty) : 0;
      const dropped = prevTopAsk.qty - curQty;
      if (dropped >= 15000) {
        const recentExecAtPrice = recentTrades
          .filter(t => {
            if (Number(t.price) !== Number(prevTopAsk.price)) return false;
            let tMs = Number(t.time || 0);
            if (tMs <= 0) return false;
            if (tMs < 1e11) tMs *= 1000;
            if (t.source !== 'YOUNIT_LIVE' && !t._timeNormalized && tMs > nowMs + 1800000) {
              tMs -= getCairoOffsetSec(tMs) * 1000;
            }
            const ageMs = nowMs - tMs;
            return ageMs >= -15000 && ageMs < 120000;
          })
          .reduce((s, t) => s + Number(t.qty || 0), 0);
        wallEvent = recentExecAtPrice >= dropped * 0.5 ? 'REAL_WALL_CONSUMPTION' : 'FAKE_WALL_PULLING';
      }
    }
  }

  const l2v2 = analyzeOrderBookL2V2(depthData, depthSnapshots, recentTrades, nowMs);
  const avgBidLevelQty = (!isBboOnly && aggBids.length) ? Math.round(totalBidQty / aggBids.length) : 0;
  const avgAskLevelQty = (!isBboOnly && aggAsks.length) ? Math.round(totalAskQty / aggAsks.length) : 0;

  return {
    bestBid,
    bestAsk,
    nearBidRatio,
    totalBidRatio,
    maxBidWall,
    maxAskWall,
    avgBidLevelQty,
    avgAskLevelQty,
    costToLift1Pct: Math.round(costToLift1Pct),
    costToLift2Pct: Math.round(costToLift2Pct),
    liquidityVacuum,
    heatZones,
    wallEvent,
    l2v2
  };
}

// ----------------------------------------------------------------------------
// 3. Master Confluence Engine + Trade Setup (Entry / TP1 / TP2 / SL)
// ----------------------------------------------------------------------------
function parseTimeToMin(timeStr) {
  const parts = String(timeStr || '').split(':');
  if (parts.length < 2) return -1;
  const hh = Number(parts[0]);
  const mi = Number(parts[1]);
  return (Number.isFinite(hh) && Number.isFinite(mi)) ? (hh * 60 + mi) : -1;
}

function getExpectedVolumeShare(curve, cairoTimeStr) {
  if (!curve || typeof curve !== 'object') return 1.0;
  if (!cairoTimeStr || cairoTimeStr < '10:05' || cairoTimeStr >= '14:15') return 1.0;
  const curMin = parseTimeToMin(cairoTimeStr);
  if (curMin < 10 * 60 + 5 || curMin >= 14 * 60 + 15) return 1.0;

  const points = [{ min: 10 * 60, share: 0 }];
  for (const [k, v] of Object.entries(curve)) {
    const m = parseTimeToMin(k);
    const val = Number(v);
    if (m >= 10 * 60 && m <= 14 * 60 + 15 && Number.isFinite(val)) {
      points.push({ min: m, share: Math.max(0, Math.min(1, val)) });
    }
  }
  if (points.length <= 1) return 1.0;
  if (!points.some(p => p.min === 14 * 60 + 15)) {
    points.push({ min: 14 * 60 + 15, share: 1.0 });
  }
  points.sort((a, b) => a.min - b.min);

  let prev = points[0];
  for (let i = 1; i < points.length; i++) {
    const next = points[i];
    if (curMin <= next.min) {
      const span = Math.max(1, next.min - prev.min);
      const ratio = (curMin - prev.min) / span;
      const interp = prev.share + ratio * (next.share - prev.share);
      return Math.max(0.08, Math.min(1.0, Number(interp.toFixed(4))));
    }
    prev = next;
  }
  return 1.0;
}

function findActiveMakerWindow(stockDna, cairoTimeStr) {
  if (!stockDna || !cairoTimeStr) return null;
  const curMin = parseTimeToMin(cairoTimeStr);
  if (curMin < 10 * 60 || curMin > 14 * 60 + 14) return null;

  for (const w of (Array.isArray(stockDna.bestScalp5mWindows) ? stockDna.bestScalp5mWindows : [])) {
    if (!w || Number(w.bullishPct || 0) < 45) continue;
    const wm = parseTimeToMin(w.window);
    if (wm >= 0 && curMin >= wm && curMin < wm + 5) {
      return { window: w.window, bullishPct: Number(w.bullishPct), granularity: '5m' };
    }
  }
  for (const w of (Array.isArray(stockDna.topTimeWindows) ? stockDna.topTimeWindows : [])) {
    if (!w || Number(w.bullishPct || 0) < 45) continue;
    const wm = parseTimeToMin(w.window);
    if (wm >= 0 && curMin >= wm && curMin < wm + 15) {
      return { window: w.window, bullishPct: Number(w.bullishPct), granularity: '15m' };
    }
  }
  return null;
}

function cloneQuantResult(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (typeof structuredClone === 'function') {
    try { return structuredClone(obj); } catch (_) {}
  }
  return JSON.parse(JSON.stringify(obj));
}

function runQuantAnalysis({
  symbol,
  stockMeta = {},
  candlesIntraday = [],
  candlesDaily = [],
  depthData = null,
  depthSnapshots = [],
  trades = [],
  orderFlowStats = null,
  stockDna = null,
  egx30ChangePct = 0,
  sectorChangePct = 0,
  breakevenPct = DEFAULT_BREAKEVEN_PCT,
  nowMs = Date.now(),
  factorWeights = null,
  skipMemo = false
}) {
  const hasCustomNow = arguments[0] && arguments[0].nowMs !== undefined;
  const isHistoricalSim = Boolean(hasCustomNow && Math.abs(nowMs - Date.now()) > 120000);
  const curPrice = Number(
    stockMeta.price ||
    (candlesIntraday.length ? candlesIntraday[candlesIntraday.length - 1].close : 0) ||
    (candlesDaily.length ? candlesDaily[candlesDaily.length - 1].close : 0) ||
    0
  );
  const lastI = candlesIntraday.length ? candlesIntraday[candlesIntraday.length - 1] : null;
  const lastD = candlesDaily.length ? candlesDaily[candlesDaily.length - 1] : null;
  const lastT = trades.length ? trades[0] : null;
  const settlementKey = stockMeta.settlement || 'T0';
  const nowMinBucket = Math.floor(nowMs / 60000);
  const dnaSig = stockDna
    ? `${stockDna.avgSessionVolume || 0}:${stockDna.morningShakeoutRatePct || 0}:${stockDna.preCloseSurgeRatePct || 0}:${stockDna.vwapRespectPct || 0}:${stockDna.lastSessionDate || ''}`
    : 'ndna';
  const ofSig = orderFlowStats ? `${orderFlowStats.fillRatePct}:${orderFlowStats.spoofIndexPct}` : 'nf';
  const depthSnapCount = Array.isArray(depthSnapshots) ? depthSnapshots.length : 0;
  const weightsMap = resolveFactorWeights(factorWeights);
  const weightsSig = Object.keys(weightsMap).sort().map(k => {
    const v = Number(weightsMap[k]);
    return `${k}:${Number.isFinite(v) ? Math.max(0.5, Math.min(1.5, v)).toFixed(2) : '1.00'}`;
  }).join(',');
  const depthSig = depthData ? `${depthData.isBboOnly ? 'b1' : 'l2'}:${depthData.bestBid}:${depthData.bestAsk}:${depthData.totalBidQty || 0}:${depthData.totalAskQty || 0}` : 'nd';
  const memoSig = `${symbol}_${curPrice}_${stockMeta.volume || 0}_${stockMeta.change || 0}_${stockMeta.maxPrice || 0}_${stockMeta.limitPct || 0}_${breakevenPct}_${settlementKey}_${candlesIntraday.length}_${lastI ? lastI.time + ":" + lastI.close : 0}_${candlesDaily.length}_${lastD ? lastD.close : 0}_${trades.length}_${lastT ? lastT.orderNumber + ":" + lastT.qty : 0}_${depthSig}_${depthSnapCount}_${ofSig}_${dnaSig}_${egx30ChangePct}_${sectorChangePct}_${weightsSig}_${nowMinBucket}`;
  if (!skipMemo && !isHistoricalSim) {
    const cachedQuant = QUANT_MEMO_CACHE.get(symbol);
    if (cachedQuant && cachedQuant.sig === memoSig && (Date.now() - cachedQuant.at < 15000)) {
      return { ...cloneQuantResult(cachedQuant.result), computedAt: Date.now(), fromIncrementalCache: true };
    }
  }

  const indicatorCandles = (candlesIntraday && candlesIntraday.length >= 15)
    ? candlesIntraday
    : (candlesDaily && candlesDaily.length >= 15 ? candlesDaily : candlesIntraday);
  const vwapSource = (candlesIntraday && candlesIntraday.length > 0)
    ? candlesIntraday.slice(-260)
    : (candlesDaily ? candlesDaily.slice(-20) : []);
  const vwapInfo = calcVWAPAndBands(vwapSource);
  const closes = indicatorCandles.map(c => Number(c.close));
  const rsi14 = calcRSIValue(closes, 14);
  const squeeze = calcTTMSqueeze(indicatorCandles);
  const smc = calcSMC(indicatorCandles);
  const atr = calcATR(indicatorCandles, 14) || (curPrice * 0.012);
  const trendInfo = calcTrendRegime(candlesDaily, candlesIntraday, curPrice);

  const tape = analyzeTapeMicrostructure(trades);
  const book = analyzeOrderBookMicrostructure(depthData, depthSnapshots, trades, nowMs);

  // Liquidity & Limit-Up metrics
  const recent20Daily = (candlesDaily || []).slice(-20);
  const avgDailyValueEgp = recent20Daily.length
    ? Math.round(recent20Daily.reduce((s, c) => s + (Number(c.close || 0) * Number(c.volume || 0)), 0) / recent20Daily.length)
    : Number(stockDna?.avgDailyValueEgp || stockMeta.avgDailyValueEgp || 0);
  const spreadPct = Number(
    (depthData && depthData.spreadPct != null)
      ? depthData.spreadPct
      : (book.bestBid > 0 && book.bestAsk > 0 ? (((book.bestAsk - book.bestBid) / book.bestBid) * 100).toFixed(2) : 0)
  );

  // Relative Strength vs EGX30
  const stockChgPct = Number(stockMeta.change || 0);
  const rsVsEgx30 = Number((stockChgPct - Number(egx30ChangePct || 0)).toFixed(2));

  // Distance to daily price ceiling (default +10%, or +20% / exchange maxPrice)
  let limitUpHeadroomPct = null;
  let dailyLimitPct = Number(stockMeta.limitPct || (stockChgPct > 10.5 ? 20 : 10));
  if (stockMeta.maxPrice > 0 && curPrice > 0) {
    limitUpHeadroomPct = Number(Math.max(0, ((stockMeta.maxPrice - curPrice) / curPrice) * 100).toFixed(2));
    if (!stockMeta.limitPct && stockChgPct > -99) {
      const approxRef = curPrice / (1 + stockChgPct / 100);
      if (approxRef > 0 && (((stockMeta.maxPrice - approxRef) / approxRef) * 100) >= 15) {
        dailyLimitPct = 20;
      }
    }
  } else {
    limitUpHeadroomPct = Number(Math.max(0, dailyLimitPct - stockChgPct).toFixed(2));
  }

  const cairoParts = fastCairoParts(nowMs);
  const cairoTimeStr = cairoParts ? cairoParts.timeStr : '00:00';

  // RVOL from Stock DNA (Time-of-Day normalized when cumulative curve is available)
  let rvol = 1.0;
  const rvolExpectedShare = getExpectedVolumeShare(stockDna?.volumeCurveByHour, cairoTimeStr);
  if (stockDna && stockDna.avgSessionVolume > 0 && stockMeta.volume > 0) {
    const expectedVolNow = Math.max(1, stockDna.avgSessionVolume * rvolExpectedShare);
    rvol = Number((stockMeta.volume / expectedVolNow).toFixed(2));
  }

  // Circuit Breaker / Limit-Up Trap Check (calibrated for both 10% and 20% daily limits)
  const nearLimitUp = (limitUpHeadroomPct != null && limitUpHeadroomPct <= 1.2)
    || (dailyLimitPct <= 10.5 ? stockChgPct >= 9.2 : stockChgPct >= 18.5);
  const limitTrapRisk = nearLimitUp && orderFlowStats && orderFlowStats.spoofIndexPct >= 40;

  // Learned Weights (safe bounds [0.5, 1.5]) — resolved earlier for memo cache isolation
  const w = (k) => {
    const v = Number(weightsMap[k]);
    return Number.isFinite(v) ? Math.max(0.5, Math.min(1.5, v)) : 1.0;
  };

  // Score Calculation (0 - 100)
  let score = 50;
  const reasons = [];
  const matchedFactors = [];
  const addPositiveFactor = (key, pts, label = '') => {
    score += Math.round(pts * w(key));
    matchedFactors.push(key);
    if (label) reasons.push(label);
  };

  if (trendInfo.trendRegime === 'UPTREND') {
    addPositiveFactor('trend', 4, 'اتجاه عام صاعد (EMA20 > EMA50)');
  } else if (trendInfo.trendRegime === 'DOWNTREND') {
    score -= 6;
    reasons.push('اتجاه عام هابط (EMA20 < EMA50)');
  }

  if (book.nearBidRatio >= 62) { addPositiveFactor('nearBid', 10, `ضغط طلب قريب قوي (${book.nearBidRatio}%)`); }
  else if (book.nearBidRatio <= 38) { score -= 12; reasons.push(`ضغط عرض قريب (${100 - book.nearBidRatio}%)`); }

  if (tape.buyPct >= 58) { addPositiveFactor('tapeBuy', 9, `تفوق شراء هجومي (${tape.buyPct}%)`); }
  else if (tape.buyPct <= 42) { score -= 10; reasons.push(`هيمنة بيع هجومي (${100 - tape.buyPct}%)`); }

  if (tape.cvdDivergence === 'bullish') { addPositiveFactor('cvdDiv', 11, 'انحراف إيجابي CVD (امتصاص شرائي)'); }
  else if (tape.cvdDivergence === 'bearish') { score -= 11; reasons.push('انحراف سلبي CVD (تصريف خفي)'); }
  else if (tape.cvd < -15000) { score -= 10; reasons.push('ضغط تصريف تراكمي CVD'); }

  if (tape.sweeps.some(s => s.side === 'BUY')) { addPositiveFactor('sweeps', 8, 'رصد كسح عروض متعدد المستويات'); }
  if (tape.splitClusters.some(s => s.side === 'BUY')) { addPositiveFactor('splits', 6, 'رصد أوامر حيتان مقسمة شرائياً'); }

  if (curPrice > 0 && vwapInfo.vwap > 0) {
    if (curPrice >= vwapInfo.vwap && curPrice <= vwapInfo.upper1) {
      addPositiveFactor('vwap', 6, `ارتكاز إيجابي فوق VWAP (${vwapInfo.vwap})`);
      if (Number(stockDna?.vwapRespectPct || 0) >= 60) {
        addPositiveFactor('vwap', 3, `احترام تاريخي مرتفع لـ VWAP (${stockDna.vwapRespectPct}%)`);
      } else if (Number(stockDna?.vwapRespectPct || 0) > 0 && Number(stockDna.vwapRespectPct) < 35) {
        score -= 2;
        reasons.push(`ضعف تاريخي في الحفاظ على VWAP (${stockDna.vwapRespectPct}%)`);
      }
    } else if (curPrice < vwapInfo.lower2) {
      addPositiveFactor('vwap', 4, `تشبع بيعي عند -2σ (${vwapInfo.lower2})`);
    } else if (curPrice < vwapInfo.vwap * 0.992) {
      score -= 6;
    }
  }

  const activeMakerWindow = findActiveMakerWindow(stockDna, cairoTimeStr);
  const hasLiveWindowMomentum = tape.buyPct >= 52 || (curPrice > 0 && vwapInfo.vwap > 0 && curPrice >= vwapInfo.vwap);
  if (activeMakerWindow && hasLiveWindowMomentum) {
    addPositiveFactor(
      'dnaWindow',
      4,
      `داخل نافذة اندفاع الميكر التاريخية (${activeMakerWindow.window} | نجاح ${activeMakerWindow.bullishPct}%)`
    );
  }

  let preCloseDnaBoost = false;
  if (
    cairoTimeStr >= '13:30' &&
    cairoTimeStr <= '14:12' &&
    Number(stockDna?.preCloseSurgeRatePct || 0) >= 40 &&
    (tape.buyPct >= 54 || book.nearBidRatio >= 58)
  ) {
    preCloseDnaBoost = true;
    addPositiveFactor(
      'preCloseDna',
      5,
      `نافذة اندفاع ما قبل الإغلاق حسب البصمة (${stockDna.preCloseSurgeRatePct}%)`
    );
  }

  if (book.wallEvent === 'REAL_WALL_CONSUMPTION') { addPositiveFactor('wallConsumption', 8, 'التهام حقيقي لجدار المقاومة'); }
  else if (book.wallEvent === 'FAKE_WALL_PULLING') { score -= 7; reasons.push('سحب جدار عرض وهمي'); }

  if (book.liquidityVacuum) { addPositiveFactor('liquidityVacuum', 5, 'فراغ عروض يسهل الانطلاق'); }
  if (rvol >= 1.8) { addPositiveFactor('rvol', 6, `سيولة زمنية مضاعفة RVOL=${rvol}x`); }
  if (rsVsEgx30 >= 1.0) { addPositiveFactor('rs', 5, `قوة نسبية أعلى من EGX30 (+${rsVsEgx30}%)`); }
  if (smc.bos?.type === 'BULLISH_BOS' || smc.choch?.type === 'BULLISH_CHOCH') { addPositiveFactor('smc', 6); }
  if (orderFlowStats && orderFlowStats.fillRatePct >= 60) { addPositiveFactor('fillRate', 4); }
  if (limitTrapRisk) { score -= 15; reasons.push('تحذير: مخاطر فخ التصفيرة وسحب الطلبات'); }

  // --------------------------------------------------------------------------
  // Feature: Disciplined Shakeout Dip Reversal Engine (no forced 88, no test bypass)
  // --------------------------------------------------------------------------
  let isShakeoutDipReversal = false;
  let shakeoutDipPct = 0;
  const isShakeoutWindow = cairoTimeStr >= '10:15' && cairoTimeStr <= '10:50';
  const hasShakeoutDna = Boolean(stockDna && Number(stockDna.morningShakeoutRatePct || 0) >= 45 && Number(stockDna.avgShakeoutDipPct || 0) > 0);
  const noSevereBookPressure = book.nearBidRatio >= 45 && (!orderFlowStats || Number(orderFlowStats.spoofIndexPct || 0) < 35);

  let dayOpenPrice = 0;
  if (candlesDaily && candlesDaily.length) {
    dayOpenPrice = Number(candlesDaily[candlesDaily.length - 1].open || 0);
  } else if (candlesIntraday && candlesIntraday.length) {
    const lastTs = Number(candlesIntraday[candlesIntraday.length - 1].time || 0);
    const latestDayStr = lastTs > 0 ? fastCairoParts(lastTs).dateStr : '';
    const firstTodayBar = latestDayStr
      ? candlesIntraday.find(c => c && c.time && fastCairoParts(Number(c.time)).dateStr === latestDayStr)
      : candlesIntraday[0];
    dayOpenPrice = Number((firstTodayBar || candlesIntraday[0]).open || 0);
  }

  if (isShakeoutWindow && hasShakeoutDna && noSevereBookPressure && trendInfo.trendRegime !== 'DOWNTREND' && dayOpenPrice > 0 && curPrice > 0) {
    shakeoutDipPct = Number((((dayOpenPrice - curPrice) / dayOpenPrice) * 100).toFixed(2));
    const targetDip = Number(stockDna.avgShakeoutDipPct);
    const isNearDipTarget = shakeoutDipPct > 0 && Math.abs(shakeoutDipPct - targetDip) <= 0.65;
    const hasBuyAbsorption = tape.buyPct >= 54 || tape.cvdDivergence === 'bullish' || tape.sweeps.some(s => s.side === 'BUY');

    if (isNearDipTarget && hasBuyAbsorption) {
      isShakeoutDipReversal = true;
      addPositiveFactor('shakeout', 8, `اقتناص قاع النفضة الصباحية (عمق -${shakeoutDipPct}% | ارتداد وامتصاص شرائي)`);
    }
  }

  score = Math.max(5, Math.min(98, Math.round(score)));

  // v2_ultimate: Efficiency Ratio, Live Sector Bleed Guard, L2 V2 Microstructure & Dormant MVWAP+Squeeze Veto
  const er20 = calcKaufmanER(candlesDaily, 20);
  if (Array.isArray(candlesDaily) && candlesDaily.length > 20 && er20 < 0.20 && rvol < 1.5) {
    score -= 8;
    reasons.push(`تذبذب عرضي منخفض الكفاءة (ER20=${er20.toFixed(2)})`);
  }
  const secChg = Number(sectorChangePct || 0);
  if (Number.isFinite(secChg) && secChg <= -0.90) {
    score -= 7;
    reasons.push(`ضغط نزيف قطاعي مباشر (${secChg.toFixed(2)}%)`);
  }
  if (book.l2v2) {
    if (book.l2v2.iceberg === 'SELL_ICE') {
      score -= 10;
      reasons.push('رصد جبل جليدي بيعي خفي عند المقاومة (Iceberg)');
    } else if (book.l2v2.iceberg === 'BUY_ICE' && trendInfo.trendRegime === 'UPTREND') {
      addPositiveFactor('icebergBuy', 3, 'رصد تجميع جبل جليدي شرائي مع الاتجاه');
    }
    if (book.l2v2.toxicSellFlow) {
      score -= 8;
      reasons.push(`سمّية تدفق بيعي مرتفعة (VPIN=${book.l2v2.vpin.toFixed(2)})`);
    }
    if (book.l2v2.microSkewPct <= -15 && book.l2v2.ofi < 0) {
      score -= 6;
      reasons.push('انحراف سلبي للسعر العادل وتدفق الأوامر (OFI)');
    }
  }
  const dailyClosesArr = (candlesDaily || []).map(c => Number(c?.close)).filter(n => Number.isFinite(n) && n > 0);
  let e50Slope20 = 0;
  if (dailyClosesArr.length >= 50) {
    const e50Arr = calcEMAValues(dailyClosesArr, 50);
    const e50Last = e50Arr[e50Arr.length - 1];
    const e50Prev20 = e50Arr[Math.max(0, e50Arr.length - 21)] || e50Last;
    if (Number.isFinite(e50Last) && Number.isFinite(e50Prev20) && e50Prev20 > 0) {
      e50Slope20 = ((e50Last - e50Prev20) / e50Prev20) * 100;
    }
  }
  if (
    trendInfo.trendRegime !== 'UPTREND' &&
    e50Slope20 < -2.5 &&
    vwapInfo.mvwap > 0 &&
    curPrice > 0 &&
    curPrice < vwapInfo.mvwap * 0.985 &&
    squeeze.momentum < 0 &&
    (rsi14 === null || rsi14 > 38)
  ) {
    score -= 7;
    reasons.push('ضغط هابط تحت MVWAP وزخم Squeeze سلبي');
  }

  score = Math.max(5, Math.min(98, Math.round(score)));

  let grade = 'C';
  if (score >= 85) grade = 'A+';
  else if (score >= 75) grade = 'A';
  else if (score >= 62) grade = 'B';

  let verdict = 'مراقبة وتوازن';
  let signalAction = 'WATCH';
  if (score >= 75) {
    verdict = tape.sweeps.length ? 'انطلاق سيولة وشراء هجومي' : 'تجميع مؤسسي مؤهل للشراء';
    signalAction = 'BUY';
  } else if (score <= 38) {
    verdict = 'ضغط بيعي وتصريف — تجنب الدخول';
    signalAction = 'AVOID';
  }

  // Trade Setup Calculation (Entry / SL / TP1 / TP2) with Daily-ATR Settlement Scaling + Smart L2 Walls + 60D Volume Profile VAH
  let tradeSetup = null;
  let volumeProfile60 = null;
  if (curPrice > 0 && signalAction === 'BUY') {
    const settlement = stockMeta.settlement || 'T0';
    const isT0Settlement = settlement === 'T0';
    const isT2Settlement = settlement === 'T2';
    const priceDec = curPrice < 2 ? 3 : 2;
    const validBestAsk = (book.bestAsk > 0 && book.bestAsk >= curPrice * 0.995) ? book.bestAsk : 0;
    const entry = Number((validBestAsk > 0 ? Math.min(curPrice, validBestAsk) : curPrice).toFixed(priceDec));

    const dailyAtr = (candlesDaily && candlesDaily.length >= 15)
      ? (calcATR(candlesDaily.slice(-25), 14) || curPrice * 0.025)
      : (atr || curPrice * 0.025);
    const dailyAtrPct = Number(((dailyAtr / curPrice) * 100).toFixed(2));
    const slMult = isT0Settlement ? 0.88 : (isT2Settlement ? 1.02 : 0.92);
    const slMinPct = isT0Settlement ? 1.45 : 2.30;
    const slMaxPct = isT0Settlement ? 2.55 : 4.50;
    const slPct = Math.min(slMaxPct, Math.max(slMinPct, dailyAtrPct * slMult));
    let sl = Number((entry * (1 - slPct / 100)).toFixed(priceDec));

    // Smart L2 Bid Mega-Wall Support Anchor (only >= 2.0x avg book depth inside valid ATR band)
    if (
      book.maxBidWall.price > 0 &&
      book.avgBidLevelQty > 0 &&
      book.maxBidWall.qty >= book.avgBidLevelQty * 2.0 &&
      book.maxBidWall.price < entry * 0.99
    ) {
      const wallSl = Number((book.maxBidWall.price * 0.995).toFixed(priceDec));
      if (wallSl >= entry * (1 - slMaxPct / 100) && wallSl <= entry * (1 - slMinPct / 100)) {
        sl = wallSl;
      }
    }

    const risk = Math.max(entry * 0.008, entry - sl);
    volumeProfile60 = calcVolumeProfile((candlesDaily || []).slice(-60));
    let rawTp1 = Number((entry + risk * (dailyAtrPct < 2.2 ? 1.88 : 2.0)).toFixed(priceDec));

    // Smart L2 Ask Mega-Wall Resistance Anchor (only >= 1.8x avg ask depth & preserves Net R:R >= 1.42)
    const minViableTp1 = entry * (1 + (breakevenPct + 1.42 * (((entry - sl) / entry) * 100 + breakevenPct)) / 100);
    if (
      book.maxAskWall.price > minViableTp1 &&
      book.avgAskLevelQty > 0 &&
      book.maxAskWall.qty >= book.avgAskLevelQty * 1.8 &&
      book.maxAskWall.price < rawTp1 * 1.02
    ) {
      rawTp1 = Number((book.maxAskWall.price * 0.997).toFixed(priceDec));
    }

    if (volumeProfile60 && volumeProfile60.vahPrice > entry * 1.015 && volumeProfile60.vahPrice < rawTp1 * 1.02) {
      rawTp1 = Number((volumeProfile60.vahPrice * 0.996).toFixed(priceDec));
    }

    const tp1 = Math.max(rawTp1, Number((entry * (1 + (breakevenPct + 0.65) / 100)).toFixed(priceDec)));
    const tp2 = Number((entry + Math.max(risk * 3.15, (tp1 - entry) * 1.65)).toFixed(priceDec));

    let suggestedLimitEntry = null;
    if (spreadPct >= 0.28 && book.l2v2 && book.l2v2.microSkewPct < 22) {
      suggestedLimitEntry = Number((entry * (1 - Math.min(0.0018, (spreadPct * 0.35) / 100))).toFixed(priceDec));
    }

    const grossTp1Pct = Number((((tp1 - entry) / entry) * 100).toFixed(2));
    const netTp1Pct = Number((grossTp1Pct - breakevenPct).toFixed(2));
    const riskPct = Number((((entry - sl) / entry) * 100).toFixed(2));
    const netRiskPct = Number((riskPct + breakevenPct).toFixed(2));
    const grossRrRatio = riskPct > 0 ? Number((grossTp1Pct / riskPct).toFixed(2)) : 0;
    const rrRatio = netRiskPct > 0 ? Number((netTp1Pct / netRiskPct).toFixed(2)) : 0;

    if (netTp1Pct >= 0.4) {
      const grossTp2Pct = Number((((tp2 - entry) / entry) * 100).toFixed(2));
      const netTp2Pct = Number((grossTp2Pct - breakevenPct).toFixed(2));

      let horizonType = 'SHORT_TERM_SWING';
      let horizonBadge = `📈 مضاربة قصيرة الأجل (${settlement} — احتفاظ 2 إلى 5 جلسات)`;
      let horizonShort = `📈 قصير الأجل (${settlement})`;
      let tp1Label = 'هدف أول (قصير الأجل)';
      let tp2Label = 'هدف ممتد (Swing)';

      if (isT0Settlement) {
        if (rvol >= 1.25 || tape.sweeps.length > 0 || book.nearBidRatio >= 62) {
          horizonType = 'T0_AND_SWING';
          horizonBadge = '⚡ مضاربة لحظية T+0 (نفس الجلسة) + قصير الأجل';
          horizonShort = '⚡ T+0 لحظي + قصير الأجل';
        } else {
          horizonType = 'T0_INTRADAY';
          horizonBadge = '⚡ مضاربة لحظية T+0 (خروج بنفس الجلسة)';
          horizonShort = '⚡ مضاربة لحظية T+0';
        }
        tp1Label = 'هدف لحظي T+0';
        tp2Label = 'هدف قصير الأجل (2-4 جلسات)';
      } else if (settlement === 'T1') {
        horizonBadge = '📈 قصير الأجل T+1 (تسوية الغد — 2 إلى 4 جلسات)';
        horizonShort = '📈 قصير الأجل (T+1)';
      }

      if (isShakeoutDipReversal) {
        const settleLabel = isT0Settlement ? 'T+0' : (settlement === 'T1' ? 'T+1' : (settlement === 'T2' ? 'T+2' : settlement));
        horizonType = 'SHAKEOUT_DIP_REVERSAL';
        horizonBadge = `⚡ قناص قاع النفضة (Shakeout Reversal ${settleLabel})`;
        horizonShort = `⚡ قناص النفضة ${settleLabel}`;
        tp1Label = `هدف قناص النفضة ${settleLabel}`;
      }

      const activeCandles = (candlesIntraday && candlesIntraday.length >= 3) ? candlesIntraday : (candlesDaily || []);
      const sigIdx = activeCandles.length ? activeCandles.length - 1 : -1;
      const signalTime = sigIdx >= 0 && activeCandles[sigIdx] ? Number(activeCandles[sigIdx].time || 0) : 0;

      tradeSetup = {
        side: 'BUY',
        signalTime,
        setupType: isShakeoutDipReversal ? 'SHAKEOUT_DIP_REVERSAL' : horizonType,
        isShakeoutDipReversal,
        entry,
        suggestedLimitEntry,
        dailyAtrPct,
        sl,
        tp1,
        tp2,
        grossTp1Pct,
        netTp1Pct,
        grossTp2Pct,
        netTp2Pct,
        riskPct,
        netRiskPct,
        grossRrRatio,
        rrRatio,
        breakevenPct,
        settlement,
        isT0: isT0Settlement,
        horizonType,
        horizonBadge,
        horizonShort,
        tp1Label,
        tp2Label,
        t0Note: !isT0Settlement
          ? `تنبيه تسوية (${settlement}): الصفقة قصيرة الأجل (بيع بعد التسوية أو بأسهم مبيتة)`
          : 'مؤهل للمضاربة اللحظية T+0 في نفس الجلسة وللاحتفاظ قصير الأجل',
        suggestedAllocationPct: grade === 'A+' ? 25 : 15
      };
    }
  }

  const finalResult = {
    symbol,
    price: curPrice,
    stockChgPct,
    settlement: stockMeta.settlement || 'T0',
    trendRegime: trendInfo.trendRegime,
    ema20: trendInfo.ema20,
    ema50: trendInfo.ema50,
    egx30ChangePct: Number(egx30ChangePct || 0),
    sectorChangePct: secChg,
    er20,
    volumeProfile: volumeProfile60,
    avgDailyValueEgp,
    spreadPct,
    limitUpHeadroomPct,
    matchedFactors,
    score,
    grade,
    verdict,
    signalAction,
    reasons,
    rvol,
    rsVsEgx30,
    rsi14,
    vwap: vwapInfo,
    squeeze,
    smc,
    tape,
    book,
    orderFlow: orderFlowStats,
    limitTrapRisk,
    dnaSignals: stockDna ? {
      lastSessionDate: stockDna.lastSessionDate || null,
      dataTimeframes: Array.isArray(stockDna.dataTimeframes) ? stockDna.dataTimeframes : [],
      rvolExpectedShare: Number(rvolExpectedShare.toFixed(2)),
      vwapRespectPct: Number(stockDna.vwapRespectPct || 0),
      avg5mRangePct: Number(stockDna.avg5mRangePct || 0),
      opening15mBreakoutWinPct: Number(stockDna.opening15mBreakoutWinPct || 0),
      inActiveMakerWindow: Boolean(activeMakerWindow),
      activeWindowLabel: activeMakerWindow ? activeMakerWindow.window : null,
      preCloseDnaBoost
    } : null,
    tradeSetup,
    computedAt: Date.now()
  };
  if (symbol && !skipMemo && !isHistoricalSim) {
    while (QUANT_MEMO_CACHE.size >= 60) {
      const firstKey = QUANT_MEMO_CACHE.keys().next().value;
      if (!firstKey) break;
      QUANT_MEMO_CACHE.delete(firstKey);
    }
    QUANT_MEMO_CACHE.set(symbol, { sig: memoSig, at: Date.now(), result: cloneQuantResult(finalResult) });
  }
  return finalResult;
}

module.exports = {
  calcEMAValues,
  calcRSIValue,
  calcATR,
  calcVWAPAndBands,
  calcTTMSqueeze,
  calcSMC,
  calcTrendRegime,
  calcVolumeProfile,
  calcKaufmanER,
  analyzeTapeMicrostructure,
  analyzeOrderBookMicrostructure,
  analyzeOrderBookL2V2,
  runQuantAnalysis
};
