const fs = require('fs');
const path = require('path');
const { runQuantAnalysis, calcEMAValues, calcRSIValue, calcATR } = require('../engine/quant');

const DOWNLOADS_DIR = process.env.EGX_BACKTEST_DATA_DIR || path.join(__dirname, '..', 'data', 'backtest');
const STOCKS_META = [
  { symbol: 'COMI', nameAr: 'التجاري الدولي', sector: 'بنوك', settlement: 'T0' },
  { symbol: 'TMGH', nameAr: 'طلعت مصطفى', sector: 'عقارات', settlement: 'T0' },
  { symbol: 'FWRY', nameAr: 'فوري', sector: 'اتصالات وتكنولوجيا', settlement: 'T0' },
  { symbol: 'ABUK', nameAr: 'أبو قير للأسمدة', sector: 'موارد أساسية', settlement: 'T0' },
  { symbol: 'EAST', nameAr: 'الشرقية للدخان', sector: 'أغذية ودخان', settlement: 'T0' },
  { symbol: 'ORWE', nameAr: 'النساجون الشرقيون', sector: 'منسوجات', settlement: 'T1' },
  { symbol: 'ARCC', nameAr: 'العربية للأسمنت', sector: 'مواد البناء', settlement: 'T1' },
  { symbol: 'SNFC', nameAr: 'الشرقية للأمن الغذائي', sector: 'أغذية ومشروبات', settlement: 'T2' },
  { symbol: 'AMER', nameAr: 'عامر جروب', sector: 'سياحة وترفيه', settlement: 'T1' }
];

const BREAKEVEN_PCT = 0.55;

function loadHistoricalCandles(symbol) {
  const fp = path.join(DOWNLOADS_DIR, `${symbol}.json`);
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  return (raw.candles || [])
    .filter(c => c && c.d && Number(c.c) > 0 && Number(c.v) > 0)
    .map(c => {
      const ts = Math.floor(new Date(`${c.d}T10:00:00+02:00`).getTime() / 1000);
      const o = Number(c.o) || Number(c.c);
      const cPrice = Number(c.c);
      const h = Math.max(Number(c.h) || cPrice, o, cPrice);
      const l = Math.min(Number(c.l) > 0 ? Number(c.l) : cPrice, o, cPrice);
      return { date: c.d, time: ts, open: o, high: h, low: l, close: cPrice, volume: Number(c.v) || 0 };
    });
}

function buildCausalBarProxy(windowCandles) {
  const last = windowCandles[windowCandles.length - 1];
  const rng = Math.max(0.0001, last.high - last.low);
  const closePos = (last.close - last.low) / rng;
  const volAvg20 = windowCandles.slice(-21, -1).reduce((s, x) => s + x.volume, 0) / Math.max(1, Math.min(20, windowCandles.length - 1));
  const volRatio = volAvg20 > 0 ? last.volume / volAvg20 : 1;

  const trades = [];
  const recent10 = windowCandles.slice(-10);
  for (let k = 0; k < recent10.length; k++) {
    const bar = recent10[k];
    const bRng = Math.max(0.0001, bar.high - bar.low);
    const bPos = (bar.close - bar.low) / bRng;
    const buyQty = Math.round(bar.volume * bPos * 0.1);
    const sellQty = Math.round(bar.volume * (1 - bPos) * 0.1);
    if (buyQty > 0) trades.push({ orderNumber: `B_${k}`, time: bar.time * 1000, price: bar.close, qty: buyQty, value: bar.close * buyQty, type: 'BUY', tick: 1 });
    if (sellQty > 0) trades.push({ orderNumber: `S_${k}`, time: bar.time * 1000 + 100, price: bar.low, qty: sellQty, value: bar.low * sellQty, type: 'SELL', tick: -1 });
  }
  trades.reverse();

  const bidRatio = Math.min(82, Math.max(25, Math.round(35 + closePos * 35 + (volRatio > 1.3 ? 8 : 0))));
  const baseQty = Math.max(50000, Math.round(last.volume * 0.15));
  const bidQty = Math.round(baseQty * (bidRatio / 100));
  const askQty = Math.max(10000, baseQty - bidQty);
  return {
    trades,
    depthData: {
      bestBid: last.close,
      bestAsk: Number((last.close * 1.002).toFixed(2)),
      totalBidQty: bidQty,
      totalAskQty: askQty,
      aggBids: [{ price: last.close, qty: bidQty, count: 5 }],
      aggAsks: [{ price: Number((last.close * 1.002).toFixed(2)), qty: askQty, count: 4 }]
    },
    orderFlowStats: {
      fillRatePct: Math.min(90, Math.round(45 + closePos * 35)),
      spoofIndexPct: Math.max(5, Math.round(35 - closePos * 25))
    }
  };
}

function simulateStock(stockInfo, useEnhanced) {
  const candles = loadHistoricalCandles(stockInfo.symbol);
  let totalTrades = 0, tp1Hits = 0, tp2Hits = 0, slHits = 0, breakevenExits = 0;
  let netReturns = [];
  let equity = 100.0, peak = 100.0, maxDD = 0;
  let activeTrade = null;
  const minHoldDays = stockInfo.settlement === 'T0' ? 0 : (stockInfo.settlement === 'T1' ? 1 : 2);
  const maxHoldDays = 15;

  for (let i = 60; i < candles.length - 1; i++) {
    const today = candles[i];
    const windowCandles = candles.slice(Math.max(0, i - 120), i + 1);

    if (activeTrade) {
      const daysHeld = i - activeTrade.entryIdx;
      if (daysHeld >= minHoldDays) {
        if (today.low <= activeTrade.trailingSl) {
          const exitP = Math.min(today.open, activeTrade.trailingSl);
          const netPct = ((exitP - activeTrade.entry) / activeTrade.entry) * 100 - BREAKEVEN_PCT;
          if (activeTrade.tp1Hit) breakevenExits++; else slHits++;
          netReturns.push(netPct);
          equity *= (1 + netPct / 100);
          peak = Math.max(peak, equity);
          maxDD = Math.max(maxDD, ((peak - equity) / peak) * 100);
          activeTrade = null;
          continue;
        }
        if (today.high >= activeTrade.tp2) {
          const netPct = ((activeTrade.tp2 - activeTrade.entry) / activeTrade.entry) * 100 - BREAKEVEN_PCT;
          tp2Hits++;
          if (!activeTrade.tp1Hit) tp1Hits++;
          netReturns.push(netPct);
          equity *= (1 + netPct / 100);
          peak = Math.max(peak, equity);
          activeTrade = null;
          continue;
        }
        if (!activeTrade.tp1Hit && today.high >= activeTrade.tp1) {
          activeTrade.tp1Hit = true;
          tp1Hits++;
          activeTrade.trailingSl = Number((activeTrade.entry * (1 + BREAKEVEN_PCT / 100)).toFixed(2));
        }
        if (daysHeld >= maxHoldDays) {
          const netPct = ((today.close - activeTrade.entry) / activeTrade.entry) * 100 - BREAKEVEN_PCT;
          netReturns.push(netPct);
          equity *= (1 + netPct / 100);
          peak = Math.max(peak, equity);
          maxDD = Math.max(maxDD, ((peak - equity) / peak) * 100);
          activeTrade = null;
          continue;
        }
      }
      continue;
    }

    const prev = candles[i - 1];
    const chgPct = prev.close > 0 ? ((today.close - prev.close) / prev.close) * 100 : 0;
    const recent20 = candles.slice(i - 20, i);
    const avgVol20 = recent20.reduce((s, x) => s + x.volume, 0) / recent20.length;
    const proxy = buildCausalBarProxy(windowCandles);

    const q = runQuantAnalysis({
      symbol: stockInfo.symbol,
      stockMeta: { price: today.close, volume: today.volume, change: chgPct, settlement: stockInfo.settlement },
      candlesIntraday: windowCandles,
      candlesDaily: windowCandles,
      depthData: proxy.depthData,
      depthSnapshots: [],
      trades: proxy.trades,
      orderFlowStats: proxy.orderFlowStats,
      stockDna: { avgSessionVolume: avgVol20, dailyAtrPct: 2.5 },
      egx30ChangePct: 0
    });

    if (q.signalAction === 'BUY' && q.tradeSetup && q.score >= 75) {
      let entryScale = 1.0;
      let slRatio = q.tradeSetup.sl / q.tradeSetup.entry;
      let tp1Ratio = q.tradeSetup.tp1 / q.tradeSetup.entry;
      let tp2Ratio = q.tradeSetup.tp2 / q.tradeSetup.entry;

      if (useEnhanced) {
        // 1. Trend Filter: EMA20 > EMA50 and Close > EMA20 (or deep oversold RSI < 30 reversal)
        const closes = windowCandles.map(c => c.close);
        const ema20Arr = calcEMAValues(closes, 20);
        const ema50Arr = calcEMAValues(closes, 50);
        const e20 = ema20Arr[ema20Arr.length - 1];
        const e50 = ema50Arr[ema50Arr.length - 1];
        const rsi = calcRSIValue(closes, 14);
        const isUptrend = e20 && e50 && e20 > e50 && today.close > e20;
        const isDeepOversold = rsi !== null && rsi < 30;
        if (!isUptrend && !isDeepOversold) {
          continue; // Skip counter-trend false bounces
        }

        // 2. Flexible ATR-Based Stop Loss (prevents noise stop-outs on T+1/T+2 & volatile stocks)
        const atr = calcATR(windowCandles, 14) || (today.close * 0.02);
        const slMult = stockInfo.settlement === 'T0' ? 1.35 : 1.75;
        const flexSlDist = Math.min(today.close * 0.08, Math.max(today.close * 0.022, atr * slMult));
        const flexSl = today.close - flexSlDist;
        const flexTp1 = today.close + Math.max(flexSlDist * 1.6, today.close * 0.032);
        const flexTp2 = today.close + Math.max(flexSlDist * 2.8, today.close * 0.06);

        slRatio = flexSl / today.close;
        tp1Ratio = flexTp1 / today.close;
        tp2Ratio = flexTp2 / today.close;
      }

      const nextBar = candles[i + 1];
      const entryP = Number(nextBar.open || q.tradeSetup.entry) * entryScale;
      totalTrades++;
      activeTrade = {
        entryIdx: i + 1,
        entry: entryP,
        trailingSl: Number((entryP * slRatio).toFixed(2)),
        tp1: Number((entryP * tp1Ratio).toFixed(2)),
        tp2: Number((entryP * tp2Ratio).toFixed(2)),
        tp1Hit: false
      };
    }
  }

  const wins = netReturns.filter(r => r > 0);
  const losses = netReturns.filter(r => r <= 0);
  const grossWin = wins.reduce((s, r) => s + r, 0);
  const grossLoss = Math.abs(losses.reduce((s, r) => s + r, 0));
  return {
    symbol: stockInfo.symbol,
    trades: netReturns.length,
    tp1Pct: totalTrades > 0 ? Number(((tp1Hits / totalTrades) * 100).toFixed(1)) : 0,
    winRatePct: netReturns.length ? Number(((wins.length / netReturns.length) * 100).toFixed(1)) : 0,
    pf: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : (grossWin > 0 ? 9.99 : 0),
    totalRetPct: Number((equity - 100).toFixed(1)),
    maxDdPct: Number(maxDD.toFixed(1))
  };
}

if (!fs.existsSync(DOWNLOADS_DIR) || !fs.existsSync(path.join(DOWNLOADS_DIR, 'COMI.json'))) {
  console.log(`SKIP: Backtest dataset directory not found (${DOWNLOADS_DIR}). Set EGX_BACKTEST_DATA_DIR to run A/B backtest.`);
  process.exit(0);
}

const comparison = STOCKS_META.map(s => {
  const base = simulateStock(s, false);
  const enh = simulateStock(s, true);
  return {
    Symbol: s.symbol,
    Settle: s.settlement,
    'Base Trades': base.trades,
    'New Trades': enh.trades,
    'Base Win%': base.winRatePct,
    'New Win%': enh.winRatePct,
    'Base PF': base.pf,
    'New PF': enh.pf,
    'Base Ret%': base.totalRetPct,
    'New Ret%': enh.totalRetPct,
    'Base DD%': base.maxDdPct,
    'New DD%': enh.maxDdPct
  };
});

console.table(comparison);

const sumBaseT = comparison.reduce((s, r) => s + r['Base Trades'], 0);
const sumNewT = comparison.reduce((s, r) => s + r['New Trades'], 0);
const wWinBase = comparison.reduce((s, r) => s + r['Base Win%'] * r['Base Trades'], 0) / sumBaseT;
const wWinNew = comparison.reduce((s, r) => s + r['New Win%'] * r['New Trades'], 0) / sumNewT;
const meanPfBase = comparison.reduce((s, r) => s + r['Base PF'], 0) / comparison.length;
const meanPfNew = comparison.reduce((s, r) => s + r['New PF'], 0) / comparison.length;
const meanRetBase = comparison.reduce((s, r) => s + r['Base Ret%'], 0) / comparison.length;
const meanRetNew = comparison.reduce((s, r) => s + r['New Ret%'], 0) / comparison.length;
const meanDdBase = comparison.reduce((s, r) => s + r['Base DD%'], 0) / comparison.length;
const meanDdNew = comparison.reduce((s, r) => s + r['New DD%'], 0) / comparison.length;

console.log(`\nAGGREGATE COMPARISON (9 STOCKS | 2020-2026):`);
console.log(`Trades:        Base=${sumBaseT}  -->  Enhanced=${sumNewT}`);
console.log(`Win Rate:      Base=${wWinBase.toFixed(1)}% -->  Enhanced=${wWinNew.toFixed(1)}%`);
console.log(`Profit Factor: Base=${meanPfBase.toFixed(2)}  -->  Enhanced=${meanPfNew.toFixed(2)}`);
console.log(`Mean Return:   Base=${meanRetBase.toFixed(1)}% -->  Enhanced=${meanRetNew.toFixed(1)}%`);
console.log(`Mean Max DD:   Base=${meanDdBase.toFixed(1)}% -->  Enhanced=${meanDdNew.toFixed(1)}%`);
