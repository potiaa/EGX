const fs = require('fs');
const path = require('path');
const { runQuantAnalysis } = require('../engine/quant');
const { StockDnaStore } = require('../engine/stockDna');

const DOWNLOADS_DIR = process.env.EGX_BACKTEST_DATA_DIR || path.join(__dirname, '..', 'data', 'backtest');
const STOCKS_META = [
  { symbol: 'COMI', nameAr: 'التجاري الدولي', sector: 'بنوك', liquidityTier: 'سيولة عالية جداً (EGX30)', settlement: 'T0' },
  { symbol: 'TMGH', nameAr: 'طلعت مصطفى', sector: 'عقارات', liquidityTier: 'سيولة عالية (EGX30)', settlement: 'T0' },
  { symbol: 'FWRY', nameAr: 'فوري', sector: 'اتصالات وتكنولوجيا', liquidityTier: 'سيولة عالية (EGX30)', settlement: 'T0' },
  { symbol: 'ABUK', nameAr: 'أبو قير للأسمدة', sector: 'موارد أساسية', liquidityTier: 'سيولة متوسطة-عالية (EGX30)', settlement: 'T0' },
  { symbol: 'EAST', nameAr: 'الشرقية للدخان', sector: 'أغذية ومشروبات', liquidityTier: 'سيولة متوسطة-عالية (EGX30)', settlement: 'T0' },
  { symbol: 'ORWE', nameAr: 'النساجون الشرقيون', sector: 'منسوجات وسلع معمرة', liquidityTier: 'سيولة متوسطة (EGX70)', settlement: 'T1' },
  { symbol: 'ARCC', nameAr: 'العربية للأسمنت', sector: 'مواد البناء', liquidityTier: 'سيولة متوسطة-منخفضة (EGX70)', settlement: 'T1' },
  { symbol: 'SNFC', nameAr: 'الشرقية للأمن الغذائي', sector: 'أغذية ومشروبات', liquidityTier: 'سيولة مضاربية (خارج المؤشرات)', settlement: 'T2' },
  { symbol: 'AMER', nameAr: 'عامر جروب', sector: 'سياحة وترفيه', liquidityTier: 'سيولة مضاربية منخفضة السعر (EGX70)', settlement: 'T1' }
];

const BREAKEVEN_PCT = 0.55; // EGX round-trip brokerage + fees

function loadHistoricalCandles(symbol) {
  const fp = path.join(DOWNLOADS_DIR, `${symbol}.json`);
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const candles = (raw.candles || [])
    .filter(c => c && c.d && Number(c.c) > 0 && Number(c.v) > 0)
    .map(c => {
      const ts = Math.floor(new Date(`${c.d}T10:00:00+02:00`).getTime() / 1000);
      const o = Number(c.o) || Number(c.c);
      const cPrice = Number(c.c);
      const h = Math.max(Number(c.h) || cPrice, o, cPrice);
      const l = Math.min(Number(c.l) > 0 ? Number(c.l) : cPrice, o, cPrice);
      return {
        date: c.d,
        time: ts,
        open: o,
        high: h,
        low: l,
        close: cPrice,
        volume: Number(c.v) || 0
      };
    });
  return { meta: raw, candles };
}

// Causal bar-level proxy for tape/depth when historical L2 snapshots are unavailable
function buildCausalBarProxy(windowCandles) {
  const last = windowCandles[windowCandles.length - 1];
  const prev = windowCandles[windowCandles.length - 2] || last;
  const rng = Math.max(0.0001, last.high - last.low);
  const closePos = (last.close - last.low) / rng; // 0..1 buying pressure in bar
  const volAvg20 = windowCandles.slice(-21, -1).reduce((s, x) => s + x.volume, 0) / Math.max(1, Math.min(20, windowCandles.length - 1));
  const volRatio = volAvg20 > 0 ? last.volume / volAvg20 : 1;

  // Build synthetic causal trades from the last 10 bars (strictly <= current bar)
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

  // Causal depth proxy reflecting bar close strength & volume confirmation
  const bidRatio = Math.min(82, Math.max(25, Math.round(35 + closePos * 35 + (volRatio > 1.3 ? 8 : 0))));
  const baseQty = Math.max(50000, Math.round(last.volume * 0.15));
  const bidQty = Math.round(baseQty * (bidRatio / 100));
  const askQty = Math.max(10000, baseQty - bidQty);
  const depthData = {
    bestBid: last.close,
    bestAsk: Number((last.close * 1.002).toFixed(2)),
    totalBidQty: bidQty,
    totalAskQty: askQty,
    aggBids: [{ price: last.close, qty: bidQty, count: 5 }],
    aggAsks: [{ price: Number((last.close * 1.002).toFixed(2)), qty: askQty, count: 4 }]
  };
  const orderFlowStats = {
    fillRatePct: Math.min(90, Math.round(45 + closePos * 35)),
    spoofIndexPct: Math.max(5, Math.round(35 - closePos * 25))
  };
  return { trades, depthData, orderFlowStats };
}

function runStockBacktest(stockInfo, mode = 'ohlcv_proxy') {
  const { candles } = loadHistoricalCandles(stockInfo.symbol);
  if (candles.length < 120) return null;

  // Test across the full available history (after 60-day warmup)
  let totalTrades = 0;
  let tp1Hits = 0;
  let tp2Hits = 0;
  let slHits = 0;
  let breakevenExits = 0;
  let timeExits = 0;
  let netReturns = [];
  let holdDaysList = [];
  let maxDrawdownTradePct = 0;
  let equityCurve = 100.0;
  let peakEquity = 100.0;
  let maxPortfolioDrawdownPct = 0;

  let activeTrade = null;
  const minHoldDays = stockInfo.settlement === 'T0' ? 0 : (stockInfo.settlement === 'T1' ? 1 : 2);
  const maxHoldDays = 15; // Max swing holding window

  // Sample stats for pure OHLCV-only mode check
  let rawOhlcvMaxScore = 0;
  let rawOhlcvSignals75 = 0;
  let rawOhlcvSignals62 = 0;

  for (let i = 60; i < candles.length - 1; i++) {
    const today = candles[i];
    const windowCandles = candles.slice(Math.max(0, i - 120), i + 1);

    // 1. Manage open trade on today's OHLC (Conservative intra-bar check: SL checked before TP if both touched!)
    if (activeTrade) {
      const daysHeld = i - activeTrade.entryIdx;
      const canExit = daysHeld >= minHoldDays;

      if (canExit) {
        // Conservative worst-case check: if today's low <= current trailingSl, hit SL first
        if (today.low <= activeTrade.trailingSl) {
          const exitP = Math.min(today.open, activeTrade.trailingSl);
          const grossPct = ((exitP - activeTrade.entry) / activeTrade.entry) * 100;
          const netPct = grossPct - BREAKEVEN_PCT;
          if (activeTrade.tp1Hit) {
            breakevenExits++;
          } else {
            slHits++;
          }
          netReturns.push(netPct);
          holdDaysList.push(daysHeld);
          equityCurve *= (1 + netPct / 100);
          peakEquity = Math.max(peakEquity, equityCurve);
          maxPortfolioDrawdownPct = Math.max(maxPortfolioDrawdownPct, ((peakEquity - equityCurve) / peakEquity) * 100);
          maxDrawdownTradePct = Math.min(maxDrawdownTradePct, netPct);
          activeTrade = null;
          continue;
        }

        // Check TP2
        if (today.high >= activeTrade.tp2) {
          const grossPct = ((activeTrade.tp2 - activeTrade.entry) / activeTrade.entry) * 100;
          const netPct = grossPct - BREAKEVEN_PCT;
          tp2Hits++;
          if (!activeTrade.tp1Hit) tp1Hits++;
          netReturns.push(netPct);
          holdDaysList.push(daysHeld);
          equityCurve *= (1 + netPct / 100);
          peakEquity = Math.max(peakEquity, equityCurve);
          activeTrade = null;
          continue;
        }

        // Check TP1 -> Lock trailing SL at entry + breakeven
        if (!activeTrade.tp1Hit && today.high >= activeTrade.tp1) {
          activeTrade.tp1Hit = true;
          tp1Hits++;
          activeTrade.trailingSl = Number((activeTrade.entry * (1 + BREAKEVEN_PCT / 100)).toFixed(2));
        }

        // Max holding period exit
        if (daysHeld >= maxHoldDays) {
          const exitP = today.close;
          const grossPct = ((exitP - activeTrade.entry) / activeTrade.entry) * 100;
          const netPct = grossPct - BREAKEVEN_PCT;
          timeExits++;
          netReturns.push(netPct);
          holdDaysList.push(daysHeld);
          equityCurve *= (1 + netPct / 100);
          peakEquity = Math.max(peakEquity, equityCurve);
          maxPortfolioDrawdownPct = Math.max(maxPortfolioDrawdownPct, ((peakEquity - equityCurve) / peakEquity) * 100);
          activeTrade = null;
          continue;
        }
      }
      continue;
    }

    // 2. Evaluate new signal at day i close (using ONLY candles up to i)
    const prev = candles[i - 1];
    const chgPct = prev.close > 0 ? ((today.close - prev.close) / prev.close) * 100 : 0;
    const recent20 = candles.slice(i - 20, i);
    const avgVol20 = recent20.reduce((s, x) => s + x.volume, 0) / recent20.length;
    const dnaMock = { avgSessionVolume: avgVol20, dailyAtrPct: 2.5 };

    if (mode === 'raw_ohlcv') {
      const qRaw = runQuantAnalysis({
        symbol: stockInfo.symbol,
        stockMeta: { price: today.close, volume: today.volume, change: chgPct, settlement: stockInfo.settlement },
        candlesIntraday: windowCandles,
        candlesDaily: windowCandles,
        depthData: null,
        depthSnapshots: [],
        trades: [],
        orderFlowStats: null,
        stockDna: dnaMock,
        egx30ChangePct: 0
      });
      if (qRaw.score > rawOhlcvMaxScore) rawOhlcvMaxScore = qRaw.score;
      if (qRaw.score >= 75) rawOhlcvSignals75++;
      if (qRaw.score >= 62) rawOhlcvSignals62++;
      continue;
    }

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
      stockDna: dnaMock,
      egx30ChangePct: 0
    });

    if (q.signalAction === 'BUY' && q.tradeSetup && q.score >= 75) {
      // Enter at next day open (realistic next-bar execution, zero lookahead)
      const nextBar = candles[i + 1];
      const entryP = Number(nextBar.open || q.tradeSetup.entry);
      const slRatio = q.tradeSetup.sl / q.tradeSetup.entry;
      const tp1Ratio = q.tradeSetup.tp1 / q.tradeSetup.entry;
      const tp2Ratio = q.tradeSetup.tp2 / q.tradeSetup.entry;

      totalTrades++;
      activeTrade = {
        entryIdx: i + 1,
        entryDate: nextBar.date,
        entry: entryP,
        sl: Number((entryP * slRatio).toFixed(2)),
        trailingSl: Number((entryP * slRatio).toFixed(2)),
        tp1: Number((entryP * tp1Ratio).toFixed(2)),
        tp2: Number((entryP * tp2Ratio).toFixed(2)),
        tp1Hit: false
      };
    }
  }

  if (mode === 'raw_ohlcv') {
    return { symbol: stockInfo.symbol, bars: candles.length - 60, rawOhlcvMaxScore, rawOhlcvSignals75, rawOhlcvSignals62 };
  }

  const wins = netReturns.filter(r => r > 0);
  const losses = netReturns.filter(r => r <= 0);
  const grossWin = wins.reduce((s, r) => s + r, 0);
  const grossLoss = Math.abs(losses.reduce((s, r) => s + r, 0));
  const winRate = netReturns.length ? (wins.length / netReturns.length) * 100 : 0;
  const tp1ReachRate = totalTrades > 0 ? (tp1Hits / totalTrades) * 100 : 0;
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? 9.99 : 0);
  const avgNetPct = netReturns.length ? netReturns.reduce((s, r) => s + r, 0) / netReturns.length : 0;
  const avgHoldDays = holdDaysList.length ? holdDaysList.reduce((s, d) => s + d, 0) / holdDaysList.length : 0;
  const totalCompoundedPct = equityCurve - 100.0;

  return {
    symbol: stockInfo.symbol,
    nameAr: stockInfo.nameAr,
    sector: stockInfo.sector,
    liquidityTier: stockInfo.liquidityTier,
    settlement: stockInfo.settlement,
    dateRange: `${candles[0].date} → ${candles[candles.length - 1].date}`,
    barsAnalyzed: candles.length - 60,
    totalSignals: totalTrades,
    closedTrades: netReturns.length,
    tp1ReachRatePct: Number(tp1ReachRate.toFixed(1)),
    tp2Hits,
    slHits,
    breakevenExits,
    timeExits,
    winRatePct: Number(winRate.toFixed(1)),
    profitFactor: Number(profitFactor.toFixed(2)),
    avgNetReturnPct: Number(avgNetPct.toFixed(2)),
    totalReturnPct: Number(totalCompoundedPct.toFixed(1)),
    maxDrawdownPct: Number(maxPortfolioDrawdownPct.toFixed(1)),
    avgHoldDays: Number(avgHoldDays.toFixed(1))
  };
}

if (!fs.existsSync(DOWNLOADS_DIR) || !fs.existsSync(path.join(DOWNLOADS_DIR, 'COMI.json'))) {
  console.log(`SKIP: Backtest dataset directory not found (${DOWNLOADS_DIR}). Set EGX_BACKTEST_DATA_DIR to run walk-forward backtest.`);
  process.exit(0);
}

console.log('=== 1. Raw OHLCV-Only Audit (Without L2 Order Book / Tape) ===');
const rawChecks = STOCKS_META.map(s => runStockBacktest(s, 'raw_ohlcv'));
console.table(rawChecks);

console.log('\n=== 2. Full Walk-Forward Backtest (2020-2026 | 0.55% EGX Fees | Next-Day Open Entry | Conservative SL-First) ===');
const results = STOCKS_META.map(s => runStockBacktest(s, 'ohlcv_proxy')).filter(Boolean);
console.table(results.map(r => ({
  Symbol: r.symbol,
  Sector: r.sector,
  Settle: r.settlement,
  Signals: r.closedTrades,
  'TP1 Reach%': r.tp1ReachRatePct,
  'WinRate%': r.winRatePct,
  'PF': r.profitFactor,
  'AvgNet%': r.avgNetReturnPct,
  'TotalRet%': r.totalReturnPct,
  'MaxDD%': r.maxDrawdownPct,
  'AvgDays': r.avgHoldDays
})));

const totTrades = results.reduce((s, r) => s + r.closedTrades, 0);
const avgWinRate = results.reduce((s, r) => s + r.winRatePct * r.closedTrades, 0) / Math.max(1, totTrades);
const avgTp1Rate = results.reduce((s, r) => s + r.tp1ReachRatePct * r.closedTrades, 0) / Math.max(1, totTrades);
const avgPF = results.reduce((s, r) => s + r.profitFactor, 0) / results.length;
console.log(`\nSUMMARY ACROSS 9 STOCKS: Total Closed Trades=${totTrades} | Weighted WinRate=${avgWinRate.toFixed(1)}% | Weighted TP1 Reach=${avgTp1Rate.toFixed(1)}% | Mean Profit Factor=${avgPF.toFixed(2)}`);
fs.writeFileSync(path.join(__dirname, 'backtest_report.json'), JSON.stringify({ rawChecks, results }, null, 2), 'utf8');
