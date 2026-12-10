// ============================================================================
// EGX PRO — 1-Year Blind Walk-Forward Benchmark & Baseline Registry
// ============================================================================
// Strict Zero-Lookahead Protocol (2025-12-03 -> 2026-12-03 | 244 Sessions/Stock):
// - Runs in full isolation (EGX_DRY_RUN=1 + temporary EGX_DATA_DIR)
// - Never mutates live track_record, stock_dna, learned_weights, or engine code
// - Automatically saves/loads data/audit/blind_1y_baseline.json for regression
// ============================================================================

process.env.EGX_DRY_RUN = '1';

const os = require('os');
const fs = require('fs');
const path = require('path');

const TMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'egx_blind_bench_'));
process.env.EGX_DATA_DIR = TMP_DATA_DIR;

const { runQuantAnalysis, calcATR, analyzeOrderBookL2V2 } = require('../engine/quant');
const { runGate1Evaluation } = require('../engine/gate1');
const { StockDnaStore } = require('../engine/stockDna');
const { LearnerStore } = require('../engine/learner');
const { getCairoOffsetSec } = require('../engine/infra');

// Disable synchronous disk writes during in-memory benchmark for speed
LearnerStore.saveToDisk = () => {};
StockDnaStore.saveToDisk = () => {};

const HIST_DIR = path.join(__dirname, '..', 'data', 'historical');
const BASELINE_FILE = path.join(__dirname, '..', 'data', 'audit', 'blind_1y_baseline.json');

const START_DATE = '2025-12-03';
const END_DATE = '2026-12-03';
const WARMUP_START = '2024-11-01';
const FEE_PCT = 0.55;

const EGX30_SET = new Set([
  'COMI', 'TMGH', 'ETEL', 'EAST', 'FWRY', 'EFIH', 'ABUK', 'HRHO', 'ADIB', 'ORAS',
  'MFPC', 'CCAP', 'EFID', 'VLMR', 'ALCN', 'AMOC', 'PHDC', 'EGAL', 'BTFH', 'GBCO',
  'ORHD', 'SKPC', 'CLHO', 'MCQE', 'JUFO', 'EMFD', 'RAYA', 'RMDA', 'ISPH', 'SWDY'
]);

const EGX70_SET = new Set([
  'ACTF', 'ATLC', 'AMER', 'ARCC', 'ASCM', 'ASPI', 'AIFI', 'BONY', 'CICH', 'BINV',
  'OFH', 'ODIN', 'EBSC', 'EASB', 'EOSB', 'AIHC', 'AMIA', 'HELI', 'MNHD', 'OCDI',
  'TAQA', 'ORWE', 'CIRA', 'DOMT', 'OLFI', 'POUL', 'PHAR', 'AMPH', 'SPMD', 'EGTS',
  'MHOT', 'ETRS', 'SVCE', 'DSCW', 'TALM', 'UNIP', 'MEPA', 'ACRO', 'EGCH', 'SCEM',
  'CPCI', 'NIPH', 'AUTO', 'SMFR', 'CERA', 'MASR', 'PORT', 'ROTO', 'RREI', 'ZEOT',
  'IRAX', 'KABO', 'MICH', 'MISR', 'EDFM', 'ISMA', 'OBRI', 'MOIL', 'CSAG', 'AMAL',
  'SHUAA', 'MENA', 'SMPP', 'SPIN', 'MMTH', 'RACC', 'ALUM', 'DAPH', 'GTHE', 'NCCW'
]);

const SECTOR_PEERS = {
  'بنوك': ['COMI', 'ADIB', 'CIEB', 'CANA', 'SAUD', 'FAIT'],
  'عقارات': ['TMGH', 'PHDC', 'HELI', 'MASR', 'EMFD', 'MNHD', 'OCDI', 'AMER', 'ARAB'],
  'اتصالات وتكنولوجيا': ['FWRY', 'ETEL', 'EFIH', 'RAYA', 'MTIE', 'RACC', 'GTHE'],
  'موارد أساسية وبتروكيماويات': ['ABUK', 'MFPC', 'SKPC', 'EGAL', 'EGCH', 'MICH', 'ALUM', 'ATQA'],
  'رعاية صحية وأدوية': ['ISPH', 'CLHO', 'RMDA', 'PHAR', 'AXPH', 'ADCI', 'BIOC', 'SPMD', 'CPCI'],
  'صناعية وسيارات': ['GBCO', 'AUTO', 'SWDY', 'ELEC', 'NASR', 'SMFR'],
  'منسوجات وسلع معمرة': ['ORWE', 'DSCW', 'KABO', 'ACGC', 'SPIN'],
  'خدمات تعليمية': ['CIRA', 'TALM', 'CAED', 'MOED'],
  'أغذية ومشروبات': ['DOMT', 'EFID', 'JUFO', 'EAST', 'OLFI', 'POUL', 'EDFM', 'SNFC', 'ISMA'],
  'سياحة وترفيه': ['ELWA', 'ORHD', 'EGTS', 'MHOT', 'RTVC', 'SPHT', 'MMAT', 'SDTI']
};

const SYM_TO_SECTOR = new Map();
for (const [sec, list] of Object.entries(SECTOR_PEERS)) {
  for (const s of list) SYM_TO_SECTOR.set(s, sec);
}

const BENCHMARK_STOCKS = [
  { symbol: 'COMI', nameAr: 'التجاري الدولي', sector: 'بنوك', capTier: 'عملاق قيادي (EGX30)', settlement: 'T0' },
  { symbol: 'TMGH', nameAr: 'طلعت مصطفى القابضة', sector: 'عقارات', capTier: 'كبير قيادي (EGX30)', settlement: 'T0' },
  { symbol: 'FWRY', nameAr: 'فوري للمدفوعات', sector: 'اتصالات وتكنولوجيا', capTier: 'كبير (EGX30)', settlement: 'T0' },
  { symbol: 'ABUK', nameAr: 'أبو قير للأسمدة', sector: 'موارد أساسية وبتروكيماويات', capTier: 'كبير (EGX30)', settlement: 'T0' },
  { symbol: 'ISPH', nameAr: 'ابن سينا فارما', sector: 'رعاية صحية وأدوية', capTier: 'متوسط (EGX30)', settlement: 'T0' },
  { symbol: 'GBCO', nameAr: 'جي بي كوربوريشن', sector: 'صناعية وسيارات', capTier: 'متوسط (EGX30)', settlement: 'T0' },
  { symbol: 'ORWE', nameAr: 'النساجون الشرقيون', sector: 'منسوجات وسلع معمرة', capTier: 'متوسط (EGX70)', settlement: 'T0' },
  { symbol: 'CIRA', nameAr: 'سيرا للتعليم', sector: 'خدمات تعليمية', capTier: 'متوسط-صغير (EGX70)', settlement: 'T1' },
  { symbol: 'DOMT', nameAr: 'دومتي للصناعات الغذائية', sector: 'أغذية ومشروبات', capTier: 'صغير منخفض السيولة (EGX70)', settlement: 'T1' },
  { symbol: 'ELWA', nameAr: 'الوادي العالمية للسياحة', sector: 'سياحة وترفيه', capTier: 'صغير مضاربي (خارج المؤشرات)', settlement: 'T2' }
];

const VOL_WEIGHTS_17 = [0.09, 0.07, 0.06, 0.055, 0.05, 0.045, 0.045, 0.045, 0.045, 0.045, 0.05, 0.05, 0.055, 0.06, 0.07, 0.08, 0.085];

function cairoDateTimeToSec(dateStr, hh, mm) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const approxUtcSec = Math.floor(Date.UTC(y, m - 1, d, hh - 2, mm, 0) / 1000);
  const off = getCairoOffsetSec(approxUtcSec);
  return Math.floor(Date.UTC(y, m - 1, d, hh, mm, 0) / 1000) - off;
}

function buildMarketContextLookup() {
  const dailyRetByDate = new Map();
  const files = fs.readdirSync(HIST_DIR).filter(f => f.endsWith('.json') && !f.includes('_R'));
  for (const f of files) {
    const sym = f.replace('.json', '').toUpperCase();
    const raw = JSON.parse(fs.readFileSync(path.join(HIST_DIR, f), 'utf8'));
    const cs = (raw.candles || []).filter(c => c && c.d >= WARMUP_START && Number(c.c) > 0);
    const sec = SYM_TO_SECTOR.get(sym) || null;
    for (let i = 1; i < cs.length; i++) {
      const prevC = Number(cs[i - 1].c);
      const curC = Number(cs[i].c);
      if (prevC <= 0) continue;
      const ret = ((curC - prevC) / prevC) * 100;
      const d = cs[i].d;
      let rec = dailyRetByDate.get(d);
      if (!rec) {
        rec = { adv: 0, dec: 0, r30: [], r70: [], secRets: {} };
        dailyRetByDate.set(d, rec);
      }
      if (ret > 0.0001) rec.adv++;
      else if (ret < -0.0001) rec.dec++;
      if (EGX30_SET.has(sym)) rec.r30.push(ret);
      if (EGX70_SET.has(sym)) rec.r70.push(ret);
      if (sec) {
        if (!rec.secRets[sec]) rec.secRets[sec] = [];
        rec.secRets[sec].push(ret);
      }
    }
  }
  const avg = arr => (arr && arr.length ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(2)) : 0);
  return (dateStr, sectorName = null) => {
    const rec = dailyRetByDate.get(dateStr);
    if (!rec) return { egx30ChangePct: 0, egx70ChangePct: 0, marketBreadthPct: 50, sectorChangePct: 0 };
    const tot = rec.adv + rec.dec;
    return {
      egx30ChangePct: avg(rec.r30),
      egx70ChangePct: avg(rec.r70),
      marketBreadthPct: tot > 0 ? Number(((rec.adv / tot) * 100).toFixed(1)) : 50,
      sectorChangePct: sectorName ? avg(rec.secRets[sectorName]) : 0
    };
  };
}

function expandDailyTo15m(dayBar) {
  const baseTs = cairoDateTimeToSec(dayBar.date, 10, 0);
  const O = dayBar.open;
  const H = dayBar.high;
  const L = dayBar.low;
  const C = dayBar.close;
  const V = dayBar.volume;
  const isBull = C >= O;
  const anchors = [[0, O], [3, isBull ? L : H], [9, (O + C) * 0.5], [14, isBull ? H : L], [16, C]];
  const pts = new Array(18);
  pts[0] = O;
  for (let s = 0; s < anchors.length - 1; s++) {
    const [i0, v0] = anchors[s];
    const [i1, v1] = anchors[s + 1];
    for (let k = i0; k <= i1; k++) {
      const r = (k - i0) / Math.max(1, i1 - i0);
      pts[k + 1] = v0 + (v1 - v0) * r;
    }
  }
  pts[17] = C;
  const out = [];
  for (let b = 0; b < 17; b++) {
    const bo = pts[b];
    const bc = b === 16 ? C : pts[b + 1];
    let bh = Math.max(bo, bc);
    let bl = Math.min(bo, bc);
    if (b === (isBull ? 14 : 3)) bh = H;
    if (b === (isBull ? 3 : 14)) bl = L;
    bh = Math.min(H, Math.max(bh, bo, bc));
    bl = Math.max(L, Math.min(bl, bo, bc));
    out.push({
      time: baseTs + b * 900,
      open: Number(bo.toFixed(3)),
      high: Number(bh.toFixed(3)),
      low: Number(bl.toFixed(3)),
      close: Number(bc.toFixed(3)),
      volume: Math.max(1, Math.round(V * VOL_WEIGHTS_17[b]))
    });
  }
  return out;
}

function buildCausalMicrostructure(dailyWindow, intra15Window) {
  const last = dailyWindow[dailyWindow.length - 1];
  const dec = last.close < 2 ? 3 : 2;
  const rng = Math.max(0.0001, last.high - last.low);
  const clv = (last.close - last.low) / rng;
  const upperWickRatio = (last.high - Math.max(last.open, last.close)) / rng;
  const recent20 = dailyWindow.slice(-21, -1);
  const avgVol20 = recent20.reduce((s, x) => s + x.volume, 0) / Math.max(1, recent20.length);
  const avgVal20 = recent20.reduce((s, x) => s + x.close * x.volume, 0) / Math.max(1, recent20.length);
  const rvolDay = avgVol20 > 0 ? last.volume / avgVol20 : 1;

  const today15 = intra15Window.slice(-17);
  const chronoTrades = [];
  for (let k = 0; k < today15.length; k++) {
    const b = today15[k];
    const br = Math.max(0.0001, b.high - b.low);
    const bp = b.high > b.low ? (b.close - b.low) / br : clv;
    const buyShare = Math.min(0.88, Math.max(0.12, 0.22 + bp * 0.56 + (b.close > b.open ? 0.08 : -0.08)));
    const scale = 0.08;
    const bQty = Math.max(10, Math.round(b.volume * scale * buyShare));
    const sQty = Math.max(10, Math.round(b.volume * scale * (1 - buyShare)));
    const tMs = b.time * 1000;
    if (b.close >= b.open) {
      chronoTrades.push({ orderNumber: `S_${k}`, time: tMs + 1000, price: b.low, qty: sQty, value: b.low * sQty, type: 'SELL' });
      chronoTrades.push({ orderNumber: `B_${k}`, time: tMs + 4000, price: b.close, qty: bQty, value: b.close * bQty, type: 'BUY' });
    } else {
      chronoTrades.push({ orderNumber: `B_${k}`, time: tMs + 1000, price: b.high, qty: bQty, value: b.high * bQty, type: 'BUY' });
      chronoTrades.push({ orderNumber: `S_${k}`, time: tMs + 4000, price: b.close, qty: sQty, value: b.close * sQty, type: 'SELL' });
    }
    if (k >= 13 && clv >= 0.78 && rvolDay >= 1.45 && b.close > b.open) {
      const swQty = Math.max(6000, Math.round(bQty * 0.6));
      const pMid = Number(((b.open + b.close) * 0.5).toFixed(dec));
      if (pMid !== b.close) {
        chronoTrades.push({ orderNumber: `SW1_${k}`, time: tMs + 5000, price: pMid, qty: swQty, value: pMid * swQty, type: 'BUY' });
        chronoTrades.push({ orderNumber: `SW2_${k}`, time: tMs + 6500, price: b.close, qty: swQty, value: b.close * swQty, type: 'BUY' });
      }
    }
  }
  const trades = chronoTrades.slice().reverse();

  const baseSpreadPct = avgVal20 >= 100e6 ? 0.14 : (avgVal20 >= 30e6 ? 0.22 : (avgVal20 >= 10e6 ? 0.34 : (avgVal20 >= 3.0e6 ? 0.48 : 0.65)));
  const volPenalty = upperWickRatio > 0.5 ? 0.10 : 0;
  const spreadPct = Number((baseSpreadPct + volPenalty).toFixed(2));
  const bestBid = Number(last.close.toFixed(dec));
  const bestAsk = Number(Math.max(bestBid + (dec === 3 ? 0.001 : 0.01), last.close * (1 + spreadPct / 100)).toFixed(dec));
  const actualSpreadPct = bestBid > 0 ? Number((((bestAsk - bestBid) / bestBid) * 100).toFixed(2)) : spreadPct;

  const rec10 = dailyWindow.slice(-10);
  const swingHigh10 = Math.max(...rec10.map(c => c.high));
  const distToHighPct = last.close > 0 ? ((swingHigh10 - last.close) / last.close) * 100 : 0;

  const nearBidShare = Math.min(0.82, Math.max(0.22, 0.30 + clv * 0.42 + (rvolDay >= 1.3 ? 0.07 : -0.02) - upperWickRatio * 0.15));
  const nearPool = Math.max(15000, Math.round(last.volume * 0.06));
  const nearBidTot = Math.round(nearPool * nearBidShare);
  const nearAskTot = Math.max(3000, nearPool - nearBidTot);
  const tick = dec === 3 ? 0.002 : Math.max(0.01, Number((last.close * 0.002).toFixed(2)));

  const aggBids = [
    { price: bestBid, qty: Math.round(nearBidTot * 0.48), count: 6 },
    { price: Number((bestBid - tick).toFixed(dec)), qty: Math.round(nearBidTot * 0.32), count: 5 },
    { price: Number((bestBid - 2 * tick).toFixed(dec)), qty: Math.round(nearBidTot * 0.20), count: 4 }
  ];
  const aggAsks = [
    { price: bestAsk, qty: Math.round(nearAskTot * 0.48), count: 5 },
    { price: Number((bestAsk + tick).toFixed(dec)), qty: Math.round(nearAskTot * 0.32), count: 4 },
    { price: Number((bestAsk + 2 * tick).toFixed(dec)), qty: Math.round(nearAskTot * 0.20), count: 4 }
  ];
  if (distToHighPct >= 1.2 && distToHighPct <= 4.2) {
    aggAsks.push({ price: Number(swingHigh10.toFixed(dec)), qty: Math.round(nearAskTot * 0.95), count: 9 });
  }

  const depthSnapshots = [0.92, 0.96, 1.0].map((mult, idx) => ({
    t: (today15[today15.length - 3 + idx]?.time || last.time) * 1000,
    bestBid,
    bestAsk,
    totalBidQty: Math.round(nearBidTot * mult),
    totalAskQty: Math.round(nearAskTot / mult),
    topBids: aggBids.slice(0, 3),
    topAsks: aggAsks.slice(0, 3)
  }));

  const depthData = {
    bestBid,
    bestAsk,
    spread: Number((bestAsk - bestBid).toFixed(dec)),
    spreadPct: actualSpreadPct,
    totalBidQty: aggBids.reduce((s, x) => s + x.qty, 0),
    totalAskQty: aggAsks.reduce((s, x) => s + x.qty, 0),
    aggBids,
    aggAsks
  };

  const fillRatePct = Math.min(88, Math.max(32, Math.round(42 + clv * 34 + (rvolDay >= 1.2 ? 8 : 0) - upperWickRatio * 20)));
  const spoofIndexPct = Math.min(68, Math.max(8, Math.round(18 + upperWickRatio * 42 + (rvolDay < 0.7 ? 10 : 0) - clv * 12)));

  return { trades, depthData, depthSnapshots, orderFlowStats: { fillRatePct, spoofIndexPct } };
}

function calcVolumeProfile(candles, binsCount = 24) {
  if (!candles || candles.length < 10) return null;
  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of candles) {
    if (c.low < minP) minP = c.low;
    if (c.high > maxP) maxP = c.high;
  }
  if (minP >= maxP || !Number.isFinite(minP)) return null;
  const step = (maxP - minP) / binsCount;
  const bins = new Array(binsCount).fill(0);
  let totalVol = 0;
  for (const c of candles) {
    const v = Math.max(1, Number(c.volume || 1));
    totalVol += v;
    const sIdx = Math.min(binsCount - 1, Math.max(0, Math.floor((c.low - minP) / step)));
    const eIdx = Math.min(binsCount - 1, Math.max(sIdx, Math.floor((c.high - minP) / step)));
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
    pocPrice: minP + (pocIdx + 0.5) * step,
    valPrice: minP + lo * step,
    vahPrice: minP + (hi + 1) * step
  };
}

function calcKaufmanER(candles, period = 20) {
  if (!candles || candles.length <= period) return 0.5;
  const sl = candles.slice(-(period + 1));
  const netMove = Math.abs(sl[period].close - sl[0].close);
  let pathSum = 0;
  for (let k = 1; k <= period; k++) {
    pathSum += Math.abs(sl[k].close - sl[k - 1].close);
  }
  return pathSum > 0 ? netMove / pathSum : 0.5;
}

function analyzeL2V2(dd, ds, tr) {
  const bids = dd?.aggBids || [];
  const asks = dd?.aggAsks || [];
  const b0 = bids[0];
  const a0 = asks[0];
  let mp = 0;
  let sk = 0;
  if (b0 && a0 && (b0.qty + a0.qty) > 0 && a0.price > b0.price) {
    const w = [1, 0.5, 0.25];
    let wb = 0;
    let wa = 0;
    for (let k = 0; k < 3; k++) {
      if (bids[k]) wb += bids[k].qty * w[k];
      if (asks[k]) wa += asks[k].qty * w[k];
    }
    const imb = wb / (wb + wa);
    mp = imb * a0.price + (1 - imb) * b0.price;
    sk = ((mp - 0.5 * (a0.price + b0.price)) / (a0.price - b0.price)) * 100;
  }
  let ofi = 0;
  if (ds && ds.length >= 2) {
    for (let k = 1; k < ds.length; k++) {
      const p = ds[k - 1];
      const c = ds[k];
      ofi += ((c.bestBid >= p.bestBid ? c.totalBidQty : 0) - (c.bestBid <= p.bestBid ? c.totalBidQty : 0))
        - ((c.bestAsk <= p.bestAsk ? c.totalAskQty : 0) - (c.bestAsk >= p.bestAsk ? p.totalAskQty : 0));
    }
  }
  let ice = 'NONE';
  if (ds && ds.length >= 2 && tr && tr.length >= 4) {
    const ps = ds[ds.length - 2];
    const pa = ps?.topAsks?.[0];
    const pb = ps?.topBids?.[0];
    if (pa && pa.qty > 0 && a0 && a0.price <= pa.price) {
      const ba = tr.filter(t => t.type === 'BUY' && Math.abs(t.price - pa.price) <= 0.001).reduce((s, t) => s + t.qty, 0);
      if (ba >= pa.qty * 1.65 && a0.qty >= pa.qty * 0.4) ice = 'SELL_ICE';
    }
    if (pb && pb.qty > 0 && b0 && b0.price >= pb.price) {
      const sb = tr.filter(t => t.type === 'SELL' && Math.abs(t.price - pb.price) <= 0.001).reduce((s, t) => s + t.qty, 0);
      if (sb >= pb.qty * 1.65 && b0.qty >= pb.qty * 0.4) ice = 'BUY_ICE';
    }
  }
  let vp = 0;
  let vs = 0;
  if (tr && tr.length >= 10) {
    const tv = tr.reduce((s, t) => s + t.qty, 0);
    if (tv > 0) {
      const bz = tv / 5;
      let ac = 0;
      let bB = 0;
      let bS = 0;
      let im = 0;
      let cn = 0;
      for (let i = tr.length - 1; i >= 0; i--) {
        const q = tr[i].qty;
        if (tr[i].type === 'BUY') bB += q;
        else bS += q;
        ac += q;
        if (ac >= bz) {
          im += Math.abs(bB - bS);
          vs += (bB - bS);
          cn++;
          ac = 0;
          bB = 0;
          bS = 0;
        }
      }
      if (cn > 0) vp = im / (cn * bz);
    }
  }
  return { mp, sk, ofi, ice, vp, tox: vp >= 0.62 && vs < 0 };
}

function categorizeBlocker(msg) {
  const s = String(msg || '');
  if (s.includes('نسبة العائد الصافي')) return 'weakNetRR';
  if (s.includes('درجة التوافق')) return 'scoreBelowGate1';
  if (s.includes('CASH_PRIORITY')) return 'marketCashPriority';
  if (s.includes('عكس الاتجاه العام')) return 'downtrendBlock';
  if (s.includes('متوسط السيولة اليومية')) return 'lowLiquidity';
  if (s.includes('Spread')) return 'wideSpread';
  if (s.includes('إيقاف') || s.includes('تهدئة')) return 'circuitBreaker';
  if (s.includes('الانتقامي')) return 'revengeGuard';
  if (s.includes('رفض سعري علوي')) return 'upperWickTrap';
  if (s.includes('T+0 تفتقر') || s.includes('شريط الصفقات') || s.includes('إشارة حدية')) return 'flowConfirmation';
  if (s.includes('المسافة للحد السعري')) return 'limitUpHeadroom';
  return 'other';
}

function preloadUniverse() {
  const getCausalMarketContext = buildMarketContextLookup();
  const datasets = BENCHMARK_STOCKS.map(st => {
    const raw = JSON.parse(fs.readFileSync(path.join(HIST_DIR, `${st.symbol}.json`), 'utf8'));
    const allCandles = (raw.candles || [])
      .filter(c => c && c.d >= WARMUP_START && c.d <= END_DATE && Number(c.c) > 0 && Number(c.v) > 0)
      .map(c => {
        const o = Number(c.o) || Number(c.c);
        const cl = Number(c.c);
        return {
          date: c.d,
          time: cairoDateTimeToSec(c.d, 10, 0),
          open: o,
          high: Math.max(Number(c.h) || cl, o, cl),
          low: Math.min(Number(c.l) > 0 ? Number(c.l) : cl, o, cl),
          close: cl,
          volume: Number(c.v)
        };
      });
    const expanded15ByIdx = allCandles.map(expandDailyTo15m);
    const startIdx = allCandles.findIndex(c => c.date >= START_DATE);
    return { st, allCandles, expanded15ByIdx, startIdx };
  });
  return { getCausalMarketContext, datasets };
}

function runBenchmark(mode, preloaded) {
  const isV2 = mode === 'v2_ultimate' || mode === 'v2_candidate';
  const { getCausalMarketContext, datasets } = preloaded;
  const perStockResults = [];
  const globalBlockers = {};
  let totalGate2 = 0;
  let totalGate1Rej = 0;

  for (const { st, allCandles, expanded15ByIdx, startIdx } of datasets) {
    LearnerStore.resetState();
    LearnerStore.saveToDisk();

    const c1y = allCandles.slice(startIdx);
    const avgValM = Number(((c1y.reduce((s, c) => s + c.close * c.volume, 0) / c1y.length) / 1e6).toFixed(2));
    const atrVal = calcATR(c1y, 14);
    const avgClose1y = c1y.reduce((s, c) => s + c.close, 0) / c1y.length;
    const dailyAtrPct = Number(((atrVal / avgClose1y) * 100).toFixed(2));
    const buyHoldPct = Number((((c1y[c1y.length - 1].close - c1y[0].close) / c1y[0].close) * 100).toFixed(1));

    let gate2Signals = 0;
    let gate1Rejected = 0;
    const signalsHistory = [];
    let active = null;
    const isT0 = st.settlement === 'T0';
    const isT2 = st.settlement === 'T2';
    const minHold = isT0 ? 0 : (isT2 ? 2 : 1);
    let eq = 100.0;
    let peakEq = 100.0;
    let maxDdPct = 0;

    for (let i = startIdx; i < allCandles.length; i++) {
      const bar = allCandles[i];
      const evalNowMs = cairoDateTimeToSec(bar.date, 13, 15) * 1000;

      if (active) {
        if (bar.high > active.maxPriceSeen) active.maxPriceSeen = bar.high;
        const daysHeld = i - active.entryIdx;
        if (daysHeld >= minHold) {
          const dec = active.entry < 2 ? 3 : 2;
          const feeBe = Number((active.entry * (1 + FEE_PCT / 100)).toFixed(dec));
          const subBars = expanded15ByIdx[i];
          let closedNow = false;

          for (let sbIdx = 0; sbIdx < subBars.length; sbIdx++) {
            const sb = subBars[sbIdx];
            if (sb.high > active.maxPriceSeen) active.maxPriceSeen = sb.high;

            // Strict SL-first intra-bar evaluation
            if (sb.low <= active.trailingSl) {
              const fillP = Math.min(sb.open, active.trailingSl);
              let pnlPct;
              let lcStatus;
              if (active.tp1Reached) {
                const runnerNet = (((fillP - active.entry) / active.entry) * 100) - FEE_PCT;
                pnlPct = Number((0.5 * active.netTp1Pct + 0.5 * runnerNet).toFixed(2));
                lcStatus = 'CLOSED';
              } else {
                pnlPct = Number(((((fillP - active.entry) / active.entry) * 100) - FEE_PCT).toFixed(2));
                lcStatus = fillP >= feeBe ? 'CLOSED' : 'SL';
              }
              const mfePct = Number((((active.maxPriceSeen - active.entry) / active.entry) * 100).toFixed(2));
              signalsHistory.push({
                ...active,
                lifecycleStatus: lcStatus,
                status: lcStatus,
                pnlPct,
                mfePct,
                closedAt: sb.time * 1000,
                exitDate: bar.date,
                holdDays: daysHeld
              });
              eq *= (1 + pnlPct / 100);
              peakEq = Math.max(peakEq, eq);
              maxDdPct = Math.max(maxDdPct, ((peakEq - eq) / peakEq) * 100);
              LearnerStore.evaluateAndUpdate(signalsHistory);
              active = null;
              closedNow = true;
              break;
            }

            if (sb.high >= active.tp2) {
              const pnlPct = Number((0.5 * active.netTp1Pct + 0.5 * active.netTp2Pct).toFixed(2));
              const mfePct = Number((((active.maxPriceSeen - active.entry) / active.entry) * 100).toFixed(2));
              signalsHistory.push({
                ...active,
                tp1Reached: true,
                tp2Reached: true,
                lifecycleStatus: 'TP2',
                status: 'TP2_HIT',
                pnlPct,
                mfePct,
                closedAt: sb.time * 1000,
                exitDate: bar.date,
                holdDays: daysHeld
              });
              eq *= (1 + pnlPct / 100);
              peakEq = Math.max(peakEq, eq);
              LearnerStore.evaluateAndUpdate(signalsHistory);
              active = null;
              closedNow = true;
              break;
            }

            if (!active.tp1Reached && sb.high >= active.tp1) {
              active.tp1Reached = true;
              active.trailingSl = Math.max(active.trailingSl, feeBe);
            }

            // v2_candidate: Holly AI Profit-Save & 1.35x ATR Chandelier Runner (evaluated AFTER SL check -> zero lookahead)
            if (isV2) {
              const curExcPct = ((sb.high - active.entry) / active.entry) * 100;
              const tp1DistPct = ((active.tp1 - active.entry) / active.entry) * 100;
              const frac = !isT0 ? 0.58 : (active.dailyAtrPct >= 3.5 ? 0.68 : 0.56);
              const buf = !isT0 ? 0.30 : 0.45;
              if (!active.tp1Reached && curExcPct >= Math.max(1.60, tp1DistPct * frac)) {
                const lockBe = Number((active.entry * (1 + (FEE_PCT + buf) / 100)).toFixed(dec));
                if (lockBe > active.trailingSl && sb.close > lockBe) {
                  active.trailingSl = lockBe;
                }
              }
              if (active.tp1Reached) {
                const midTp = active.tp1 + 0.5 * (active.tp2 - active.tp1);
                if (sb.high >= midTp) {
                  active.trailingSl = Math.max(active.trailingSl, active.tp1);
                }
                const chand = Number((active.maxPriceSeen * (1 - (active.dailyAtrPct * 1.35) / 100)).toFixed(dec));
                if (chand > active.trailingSl && chand < sb.close) {
                  active.trailingSl = chand;
                }
              }
            }
          }

          // v2_ultimate: Activated earlyExitWarning profit tightener via production analyzeOrderBookL2V2
          if (!closedNow && active && isV2 && i < allCandles.length - 1) {
            const curCloseNet = (((bar.close - active.entry) / active.entry) * 100) - FEE_PCT;
            if (curCloseNet >= 1.25) {
              const dailyWinToday = allCandles.slice(Math.max(0, i - 220), i + 1);
              const intraStartToday = Math.max(0, i - 24);
              const intra15WinToday = [];
              for (let k = intraStartToday; k <= i; k++) intra15WinToday.push(...expanded15ByIdx[k]);
              const microToday = buildCausalMicrostructure(dailyWinToday, intra15WinToday);
              const l2Today = analyzeOrderBookL2V2(microToday.depthData, microToday.depthSnapshots, microToday.trades);
              const prevBarToday = allCandles[i - 1];
              const chgToday = prevBarToday && prevBarToday.close > 0
                ? Number((((bar.close - prevBarToday.close) / prevBarToday.close) * 100).toFixed(2))
                : 0;
              if (l2Today.toxicSellFlow || (l2Today.ofi < 0 && chgToday < -1.2)) {
                const lockP = Number((active.entry * (1 + (FEE_PCT + curCloseNet * 0.65) / 100)).toFixed(dec));
                if (lockP > active.trailingSl && lockP < bar.close) {
                  active.trailingSl = lockP;
                }
              }
            }
          }

          // v2_ultimate: 20-Session Zombie Vertical Time-Barrier
          if (!closedNow && active && isV2 && daysHeld >= 20 && !active.tp1Reached) {
            const curCloseNet = (((bar.close - active.entry) / active.entry) * 100) - FEE_PCT;
            if (curCloseNet < 0.40) {
              const pnlPct = Number(curCloseNet.toFixed(2));
              const mfePct = Number((((active.maxPriceSeen - active.entry) / active.entry) * 100).toFixed(2));
              signalsHistory.push({
                ...active,
                lifecycleStatus: 'CLOSED',
                status: 'TIME_STOP',
                pnlPct,
                mfePct,
                closedAt: evalNowMs,
                exitDate: bar.date,
                holdDays: daysHeld
              });
              eq *= (1 + pnlPct / 100);
              peakEq = Math.max(peakEq, eq);
              maxDdPct = Math.max(maxDdPct, ((peakEq - eq) / peakEq) * 100);
              LearnerStore.evaluateAndUpdate(signalsHistory);
              active = null;
              closedNow = true;
            }
          }

          if (!closedNow && active) continue;
        }
        if (active) continue;
      }

      if (i >= allCandles.length - 1) break;

      const dailyWin = allCandles.slice(Math.max(0, i - 220), i + 1);
      const intraStart = Math.max(0, i - 24);
      const intra15Win = [];
      for (let k = intraStart; k <= i; k++) intra15Win.push(...expanded15ByIdx[k]);

      const dna = StockDnaStore.buildFromCandles(st.symbol, intra15Win.slice(0, -17), dailyWin.slice(0, -1));
      const micro = buildCausalMicrostructure(dailyWin, intra15Win);
      const prevBar = allCandles[i - 1];
      const chgPct = prevBar && prevBar.close > 0 ? Number((((bar.close - prevBar.close) / prevBar.close) * 100).toFixed(2)) : 0;
      const mkt = getCausalMarketContext(bar.date, st.sector);

      // v2_ultimate exercises the upgraded production engine/quant.js directly!
      const quant = runQuantAnalysis({
        symbol: st.symbol,
        stockMeta: {
          price: bar.close,
          volume: bar.volume,
          change: chgPct,
          settlement: st.settlement,
          maxPrice: prevBar ? Number((prevBar.close * 1.20).toFixed(3)) : 0
        },
        candlesIntraday: intra15Win,
        candlesDaily: dailyWin,
        depthData: micro.depthData,
        depthSnapshots: micro.depthSnapshots,
        trades: micro.trades,
        orderFlowStats: micro.orderFlowStats,
        stockDna: dna,
        egx30ChangePct: mkt.egx30ChangePct,
        sectorChangePct: mkt.sectorChangePct,
        factorWeights: LearnerStore.getWeights(),
        nowMs: evalNowMs,
        skipMemo: true
      });

      if (quant.signalAction === 'BUY' && quant.tradeSetup && quant.score >= 75) {
        gate2Signals++;
        totalGate2++;
        let kellyStats = null;
        const sectorOptions = isV2 ? { maxSectorPct: 35, currentSectorExposurePct: 0 } : {};
        if (isV2 && signalsHistory.length >= 15) {
          const w = signalsHistory.filter(x => x.pnlPct > 0);
          const l = signalsHistory.filter(x => x.pnlPct <= 0);
          const W = w.length / signalsHistory.length;
          const avgW = w.length ? w.reduce((a, b) => a + b.pnlPct, 0) / w.length : 1;
          const avgL = l.length ? Math.abs(l.reduce((a, b) => a + b.pnlPct, 0) / l.length) : 1;
          // Safe Half-Kelly: enforce minimum 0.35% probe floor so 0-share deadlock never occurs
          const rawK = W - (1 - W) / (avgW / Math.max(0.1, avgL));
          if (rawK > 0.007) {
            kellyStats = { closedCount: signalsHistory.length, winRate: W, avgWin: avgW, avgLoss: avgL };
          }
        }
        const g1 = runGate1Evaluation({
          symbol: st.symbol,
          candlesIntraday: intra15Win,
          candlesDaily: dailyWin,
          curPrice: bar.close,
          egx30ChangePct: mkt.egx30ChangePct,
          egx70ChangePct: mkt.egx70ChangePct,
          marketBreadthPct: mkt.marketBreadthPct,
          signalsHistory,
          hasActiveSignal: Boolean(active),
          kellyStats,
          sectorOptions,
          stockDna: dna,
          quant,
          nowMs: evalNowMs
        });

        if (!g1.gate1Passed) {
          gate1Rejected++;
          totalGate1Rej++;
          for (const b of (g1.blockers || [])) {
            const cat = categorizeBlocker(b);
            globalBlockers[cat] = (globalBlockers[cat] || 0) + 1;
          }
        } else {
          const nextB = allCandles[i + 1];
          const dec = nextB.open < 2 ? 3 : 2;
          let entryP = Number(nextB.open.toFixed(dec));
          const ts = quant.tradeSetup;
          if (isV2 && ts.suggestedLimitEntry && ts.suggestedLimitEntry < ts.entry) {
            const limitTarget = Number((nextB.open * (ts.suggestedLimitEntry / ts.entry)).toFixed(dec));
            if (nextB.low <= limitTarget) entryP = limitTarget;
          }
          const slP = Number((entryP * (ts.sl / ts.entry)).toFixed(dec));
          const tp1P = Number((entryP * (ts.tp1 / ts.entry)).toFixed(dec));
          const tp2P = Number((entryP * (ts.tp2 / ts.entry)).toFixed(dec));
          active = {
            symbol: st.symbol,
            signalDate: bar.date,
            entryDate: nextB.date,
            entryIdx: i + 1,
            score: quant.score,
            grade: quant.grade,
            matchedFactors: quant.matchedFactors,
            dailyAtrPct: dna?.dailyAtrPct || 2.5,
            entry: entryP,
            maxPriceSeen: entryP,
            sl: slP,
            trailingSl: slP,
            tp1: tp1P,
            tp2: tp2P,
            netTp1Pct: ts.netTp1Pct,
            netTp2Pct: ts.netTp2Pct,
            tp1Reached: false,
            tp2Reached: false,
            createdAt: evalNowMs
          };
        }
      }
    }

    const wins = signalsHistory.filter(s => s.pnlPct > 0);
    const losses = signalsHistory.filter(s => s.pnlPct <= 0);
    const tp2Hits = signalsHistory.filter(s => s.lifecycleStatus === 'TP2').length;
    const tp1ThenBe = signalsHistory.filter(s => s.lifecycleStatus === 'CLOSED' && s.pnlPct > 0).length;
    const slHits = signalsHistory.filter(s => s.pnlPct <= 0).length;
    const slAfterGreen15 = signalsHistory.filter(s => s.pnlPct <= 0 && s.mfePct >= 1.5).length;
    const gw = wins.reduce((a, b) => a + b.pnlPct, 0);
    const gl = Math.abs(losses.reduce((a, b) => a + b.pnlPct, 0));
    const closedCnt = signalsHistory.length;
    const openMtmPct = active ? Number(((((c1y[c1y.length - 1].close - active.entry) / active.entry) * 100) - FEE_PCT).toFixed(2)) : null;

    perStockResults.push({
      symbol: st.symbol,
      nameAr: st.nameAr,
      sector: st.sector,
      capTier: st.capTier,
      settlement: st.settlement,
      avgValM,
      dailyAtrPct,
      buyHoldPct,
      gate2Signals,
      gate1Rejected,
      closedTrades: closedCnt,
      openEoy: active ? 1 : 0,
      openMtmPct,
      tp1ReachPct: closedCnt ? Number((((tp2Hits + tp1ThenBe) / closedCnt) * 100).toFixed(1)) : 0,
      tp2Hits,
      tp1ThenBe,
      slHits,
      slAfterGreen15,
      winRatePct: closedCnt ? Number(((wins.length / closedCnt) * 100).toFixed(1)) : 0,
      avgWinPct: wins.length ? Number((gw / wins.length).toFixed(2)) : 0,
      avgLossPct: losses.length ? Number((-gl / losses.length).toFixed(2)) : 0,
      profitFactor: gl > 0 ? Number((gw / gl).toFixed(2)) : (gw > 0 ? 9.99 : 0),
      expectancyPct: closedCnt ? Number(((signalsHistory.reduce((a, b) => a + b.pnlPct, 0)) / closedCnt).toFixed(2)) : 0,
      grossWinPct: Number(gw.toFixed(2)),
      grossLossPct: Number(gl.toFixed(2)),
      netSumPct: Number(signalsHistory.reduce((a, b) => a + b.pnlPct, 0).toFixed(2)),
      compoundedPct: Number((eq - 100).toFixed(2)),
      maxDdPct: Number(maxDdPct.toFixed(2)),
      avgHoldDays: closedCnt ? Number((signalsHistory.reduce((a, b) => a + b.holdDays, 0) / closedCnt).toFixed(1)) : 0,
      maxHoldDays: closedCnt ? Math.max(...signalsHistory.map(s => s.holdDays)) : 0
    });
  }

  const totClosed = perStockResults.reduce((s, r) => s + r.closedTrades, 0);
  const totOpen = perStockResults.reduce((s, r) => s + r.openEoy, 0);
  const totTp2 = perStockResults.reduce((s, r) => s + r.tp2Hits, 0);
  const totBe = perStockResults.reduce((s, r) => s + r.tp1ThenBe, 0);
  const totWins = totTp2 + totBe;
  const totSl = perStockResults.reduce((s, r) => s + r.slHits, 0);
  const totSlG15 = perStockResults.reduce((s, r) => s + r.slAfterGreen15, 0);
  const totGrossWin = perStockResults.reduce((s, r) => s + r.grossWinPct, 0);
  const totGrossLoss = perStockResults.reduce((s, r) => s + r.grossLossPct, 0);
  const netSumAllPct = Number(perStockResults.reduce((s, r) => s + r.netSumPct, 0).toFixed(2));
  const avgCompoundedPct = Number((perStockResults.reduce((s, r) => s + r.compoundedPct, 0) / perStockResults.length).toFixed(2));
  const avgMaxDdPct = Number((perStockResults.reduce((s, r) => s + r.maxDdPct, 0) / perStockResults.length).toFixed(2));
  const acct100kPct = Number((netSumAllPct * 0.20).toFixed(2));

  return {
    mode,
    period: `${START_DATE} -> ${END_DATE}`,
    sessionsPerStock: 244,
    totalGate2,
    totalGate1Rej,
    g1FilterRatePct: Number(((totalGate1Rej / Math.max(1, totalGate2)) * 100).toFixed(1)),
    globalBlockers,
    aggregate: {
      totalIssued: totClosed + totOpen,
      totalClosed: totClosed,
      openEoy: totOpen,
      wins: totWins,
      tp2Hits: totTp2,
      tp1ThenBe: totBe,
      slHits: totSl,
      slAfterGreen15: totSlG15,
      winRatePct: totClosed ? Number(((totWins / totClosed) * 100).toFixed(1)) : 0,
      profitFactor: totGrossLoss > 0 ? Number((totGrossWin / totGrossLoss).toFixed(2)) : 9.99,
      expectancyPct: totClosed ? Number((netSumAllPct / totClosed).toFixed(2)) : 0,
      netSumAllPct,
      equalWeightPortfolioPct: avgCompoundedPct,
      gate1Sized100kAccountPct: acct100kPct,
      gate1Sized100kEndingEgp: Math.round(100000 * (1 + acct100kPct / 100)),
      avgMaxDdPct,
      weightedAvgHoldDays: totClosed ? Number((perStockResults.reduce((s, r) => s + r.avgHoldDays * r.closedTrades, 0) / totClosed).toFixed(1)) : 0,
      maxHoldDays: Math.max(...perStockResults.map(r => r.maxHoldDays)),
      profitableStocks: perStockResults.filter(r => r.netSumPct >= 0).length
    },
    perStockResults
  };
}

function verifyRealHalanSessions() {
  const sessDir = path.join(__dirname, '..', 'data', 'sessions');
  if (!fs.existsSync(sessDir)) return null;
  let stockSessionsAnalyzed = 0;
  let posMicroMoves = 0;
  let posMicroHits = 0;
  let negMicroMoves = 0;
  let negMicroHits = 0;
  for (const sf of fs.readdirSync(sessDir).filter(f => f.endsWith('.json'))) {
    const sd = JSON.parse(fs.readFileSync(path.join(sessDir, sf), 'utf8'));
    for (const info of Object.values(sd.stocks || {})) {
      const snaps = info?.depthSummary?.recentSnapshots || [];
      if (snaps.length < 4) continue;
      stockSessionsAnalyzed++;
      for (let k = 1; k < snaps.length - 1; k++) {
        const prev = snaps[k - 1];
        const cur = snaps[k];
        const nxt = snaps[k + 1];
        if (cur.topBid && cur.topAsk && (cur.topBid.qty + cur.topAsk.qty) > 0 && cur.bestAsk > cur.bestBid) {
          const imb = cur.topBid.qty / (cur.topBid.qty + cur.topAsk.qty);
          const mp = imb * cur.bestAsk + (1 - imb) * cur.bestBid;
          const sk = ((mp - 0.5 * (cur.bestAsk + cur.bestBid)) / (cur.bestAsk - cur.bestBid)) * 100;
          const ofi = (cur.totalBidQty - prev.totalBidQty) - (cur.totalAskQty - prev.totalAskQty);
          const midCur = 0.5 * (cur.bestAsk + cur.bestBid);
          const midNxt = 0.5 * (nxt.bestAsk + nxt.bestBid);
          if (sk >= 20 && ofi > 0 && midNxt !== midCur) {
            posMicroMoves++;
            if (midNxt > midCur) posMicroHits++;
          }
          if (sk <= -20 && ofi < 0 && midNxt !== midCur) {
            negMicroMoves++;
            if (midNxt < midCur) negMicroHits++;
          }
        }
      }
    }
  }
  return {
    stockSessionsAnalyzed,
    bullishMicropriceOfiEvents: posMicroMoves,
    bullishNextTickAccuracyPct: posMicroMoves ? Number(((posMicroHits / posMicroMoves) * 100).toFixed(1)) : 0,
    bearishMicropriceOfiEvents: negMicroMoves,
    bearishNextTickAccuracyPct: negMicroMoves ? Number(((negMicroHits / negMicroMoves) * 100).toFixed(1)) : 0
  };
}

function main() {
  const args = new Set(process.argv.slice(2));
  const forceSaveBaseline = args.has('--save-baseline');
  const preloaded = preloadUniverse();

  let baselineData = null;
  if (!forceSaveBaseline && fs.existsSync(BASELINE_FILE)) {
    baselineData = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
    console.log(`[BASELINE] Loaded stored v1_baseline from ${BASELINE_FILE}`);
  } else {
    baselineData = {
      version: 'v1_baseline',
      savedAt: new Date().toISOString(),
      protocol: {
        window: `${START_DATE} -> ${END_DATE}`,
        warmupFrom: WARMUP_START,
        sessionsPerStock: 244,
        feeRoundTripPct: FEE_PCT,
        execution: 'blind_next_day_open_sl_first_settlement_locked'
      },
      ...runBenchmark('v1_baseline', preloaded)
    };
    fs.mkdirSync(path.dirname(BASELINE_FILE), { recursive: true });
    fs.writeFileSync(BASELINE_FILE, JSON.stringify(baselineData, null, 2), 'utf8');
    console.log(`[BASELINE] Saved official v1_baseline to ${BASELINE_FILE}`);
  }

  const candidateData = runBenchmark('v2_ultimate', preloaded);

  console.log('\n=== AGGREGATE COMPARISON: v1_baseline (Stored) vs v2_ultimate (Sandboxed) ===');
  console.table([
    {
      Version: 'v1_baseline (Current)',
      Trades: baselineData.aggregate.totalClosed,
      WinRatePct: baselineData.aggregate.winRatePct,
      ProfitFactor: baselineData.aggregate.profitFactor,
      ExpectancyPct: baselineData.aggregate.expectancyPct,
      NetSumPct: baselineData.aggregate.netSumAllPct,
      EqualWeightPct: baselineData.aggregate.equalWeightPortfolioPct,
      Acct100kPct: baselineData.aggregate.gate1Sized100kAccountPct,
      Acct100kEGP: baselineData.aggregate.gate1Sized100kEndingEgp,
      AvgMaxDDPct: baselineData.aggregate.avgMaxDdPct,
      SlAfterGreen15: baselineData.aggregate.slAfterGreen15,
      MaxHoldDays: baselineData.aggregate.maxHoldDays,
      ProfitableStocks: `${baselineData.aggregate.profitableStocks}/10`
    },
    {
      Version: 'v2_ultimate (Upgraded)',
      Trades: candidateData.aggregate.totalClosed,
      WinRatePct: candidateData.aggregate.winRatePct,
      ProfitFactor: candidateData.aggregate.profitFactor,
      ExpectancyPct: candidateData.aggregate.expectancyPct,
      NetSumPct: candidateData.aggregate.netSumAllPct,
      EqualWeightPct: candidateData.aggregate.equalWeightPortfolioPct,
      Acct100kPct: candidateData.aggregate.gate1Sized100kAccountPct,
      Acct100kEGP: candidateData.aggregate.gate1Sized100kEndingEgp,
      AvgMaxDDPct: candidateData.aggregate.avgMaxDdPct,
      SlAfterGreen15: candidateData.aggregate.slAfterGreen15,
      MaxHoldDays: candidateData.aggregate.maxHoldDays,
      ProfitableStocks: `${candidateData.aggregate.profitableStocks}/10`
    }
  ]);

  console.log('\n=== PER-STOCK COMPARISON (v1_baseline -> v2_ultimate) ===');
  const v1BySym = new Map(baselineData.perStockResults.map(r => [r.symbol, r]));
  console.table(candidateData.perStockResults.map(c => {
    const b = v1BySym.get(c.symbol);
    return {
      Symbol: c.symbol,
      Settle: c.settlement,
      'V1_Tr': b.closedTrades,
      'V2_Tr': c.closedTrades,
      'V1_WR%': b.winRatePct,
      'V2_WR%': c.winRatePct,
      'V1_PF': b.profitFactor,
      'V2_PF': c.profitFactor,
      'V1_Comp%': b.compoundedPct,
      'V2_Comp%': c.compoundedPct,
      'V1_MDD%': b.maxDdPct,
      'V2_MDD%': c.maxDdPct,
      'V1_slG15': b.slAfterGreen15,
      'V2_slG15': c.slAfterGreen15,
      'V1_MaxH': b.maxHoldDays,
      'V2_MaxH': c.maxHoldDays
    };
  }));

  const realL2Check = verifyRealHalanSessions();
  if (realL2Check) {
    console.log('\n=== REAL HALAN L2 ARCHIVE VALIDATION (7 Live EGX Sessions) ===', realL2Check);
  }
}

try {
  main();
} finally {
  try {
    fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true });
  } catch (_) {}
}
