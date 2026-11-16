// ============================================================================
// EGX PRO — Real EGX Market Data Replay Backtest & Optimization
// Uses 7 real EGX session tapes (17,670 real trades): COMI, TMGH, ABUK, SNFC, ETEL, ISPH, ARAB
// ============================================================================
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const { runQuantAnalysis } = require('../engine/quant');
const { runGate1Evaluation } = require('../engine/gate1');

const DOWNLOADS_DIR = path.join(__dirname, '..', '..', 'downloads');

const REAL_STOCKS = [
  { symbol: 'COMI', settlement: 'T0', file: 'COMI_tape.json' },
  { symbol: 'TMGH', settlement: 'T0', file: 'TMGH_tape.json' },
  { symbol: 'ABUK', settlement: 'T0', file: 'ABUK_tape.json' },
  { symbol: 'SNFC', settlement: 'T1', file: 'SNFC_tape.json' },
  { symbol: 'ETEL', settlement: 'T1', file: 'ETEL_tape.json' },
  { symbol: 'ISPH', settlement: 'T1', file: 'ISPH_tape.json' },
  { symbol: 'ARAB', settlement: 'T2', file: 'ARAB_tape.json' }
];

function parseHhmmssToSec(hhmmss) {
  const s = String(hhmmss || '100000').padStart(6, '0');
  const hh = Number(s.slice(0, 2)) + 2; // UTC+2 Cairo offset from Halan UTC timestamp
  const mm = Number(s.slice(2, 4));
  const ss = Number(s.slice(4, 6));
  const base = Math.floor(new Date('2026-11-15T00:00:00Z').getTime() / 1000);
  return base + hh * 3600 + mm * 60 + ss;
}

function loadAndBuildBars(stock) {
  const raw = JSON.parse(fs.readFileSync(path.join(DOWNLOADS_DIR, stock.file), 'utf8'));
  const trades = (raw.trades || []).map(t => ({
    orderNumber: String(t.ticketNumber || ''),
    timeSec: parseHhmmssToSec(t.time),
    time: parseHhmmssToSec(t.time) * 1000,
    price: Number(t.price),
    qty: Number(t.volume),
    value: Number(t.price) * Number(t.volume),
    type: String(t.side || 'BUY').toUpperCase()
  })).filter(t => t.price > 0 && t.qty > 0).sort((a, b) => a.timeSec - b.timeSec);

  // Build 1-minute OHLCV bars from real trades
  const barMap = new Map();
  for (const t of trades) {
    const bucket = Math.floor(t.timeSec / 60) * 60;
    let b = barMap.get(bucket);
    if (!b) {
      b = { time: bucket, open: t.price, high: t.price, low: t.price, close: t.price, volume: t.qty, trades: [] };
      barMap.set(bucket, b);
    } else {
      if (t.price > b.high) b.high = t.price;
      if (t.price < b.low) b.low = t.price;
      b.close = t.price;
      b.volume += t.qty;
    }
    b.trades.push(t);
  }
  const bars = Array.from(barMap.values()).sort((a, b) => a.time - b.time);
  return { trades, bars };
}

function replayStock(stock, trades, bars, cfg) {
  const closedTrades = [];
  let i = 22;
  let totalQuantMs = 0;
  let calls = 0;
  const avgBarVol = bars.reduce((s, b) => s + b.volume, 0) / Math.max(1, bars.length);

  while (i < bars.length - 3) {
    const windowBars = bars.slice(0, i + 1);
    const curBar = bars[i];
    const cutoffMs = (curBar.time + 59) * 1000;
    const tradesUpToNow = trades.filter(t => t.time <= cutoffMs).slice(-250).reverse(); // newest-first as server.js
    const cumVol = windowBars.reduce((s, b) => s + b.volume, 0);
    const openSession = bars[0].open;
    const chgPct = Number((((curBar.close - openSession) / openSession) * 100).toFixed(2));

    const t0 = performance.now();
    const quant = runQuantAnalysis({
      symbol: `${stock.symbol}_${cfg.name}_${i}`,
      stockMeta: {
        price: curBar.close,
        volume: cumVol,
        change: chgPct,
        settlement: stock.settlement
      },
      candlesIntraday: windowBars,
      candlesDaily: windowBars,
      trades: tradesUpToNow,
      stockDna: { avgSessionVolume: avgBarVol * bars.length * 0.85 },
      egx30ChangePct: 0.3
    });

    const g1 = runGate1Evaluation({
      symbol: stock.symbol,
      candlesIntraday: windowBars,
      candlesDaily: windowBars,
      curPrice: curBar.close,
      egx30ChangePct: 0.3,
      signalsHistory: closedTrades,
      hasActiveSignal: false,
      quant
    });
    totalQuantMs += (performance.now() - t0);
    calls++;

    const extraPass = (!cfg.minScore || quant.score >= cfg.minScore)
      && (!cfg.requirePositiveCvd || (quant.tape && quant.tape.cvd > 0))
      && (!cfg.minBuyPct || (quant.tape && quant.tape.buyPct >= cfg.minBuyPct));

    if (g1.gate1Passed && quant.signalAction === 'BUY' && quant.tradeSetup && extraPass) {
      const setup = quant.tradeSetup;
      let exitPnl = 0;
      let outcome = 'TIME_EXIT';
      let exitIdx = bars.length - 1;
      let trailingSl = setup.sl;
      const halfWay = setup.entry + (setup.tp1 - setup.entry) * 0.5;

      for (let j = i + 1; j < bars.length; j++) {
        const b = bars[j];
        if (b.low <= trailingSl) {
          const isBe = trailingSl >= setup.entry;
          exitPnl = ((trailingSl - setup.entry) / setup.entry) * 100 - 0.55;
          outcome = isBe ? 'BE_EXIT' : 'SL';
          exitIdx = j;
          break;
        }
        if (b.high >= setup.tp1) {
          exitPnl = ((setup.tp1 - setup.entry) / setup.entry) * 100 - 0.55;
          outcome = 'TP1';
          exitIdx = j;
          break;
        }
        if (b.high >= halfWay && trailingSl < setup.entry) {
          trailingSl = setup.entry;
        }
      }
      if (outcome === 'TIME_EXIT') {
        const lastP = bars[bars.length - 1].close;
        exitPnl = ((lastP - setup.entry) / setup.entry) * 100 - 0.55;
      }

      closedTrades.push({
        symbol: stock.symbol,
        lifecycleStatus: outcome === 'SL' ? 'SL' : (outcome === 'TP1' ? 'TP1' : 'Closed'),
        pnlPct: Number(exitPnl.toFixed(2)),
        outcome,
        entry: setup.entry,
        sl: setup.sl,
        tp1: setup.tp1,
        closedAt: bars[exitIdx].time * 1000
      });
      i = exitIdx + 1;
    } else {
      i++;
    }
  }

  const wins = closedTrades.filter(t => t.pnlPct > 0);
  const losses = closedTrades.filter(t => t.pnlPct <= 0);
  const gw = wins.reduce((s, t) => s + t.pnlPct, 0);
  const gl = Math.abs(losses.reduce((s, t) => s + t.pnlPct, 0));

  return {
    symbol: stock.symbol,
    settlement: stock.settlement,
    barsCount: bars.length,
    tradesCount: trades.length,
    signals: closedTrades.length,
    wins: wins.length,
    winRate: closedTrades.length ? Number(((wins.length / closedTrades.length) * 100).toFixed(1)) : 0,
    profitFactor: gl > 0 ? Number((gw / gl).toFixed(2)) : (gw > 0 ? 9.99 : 0),
    netPnlPct: Number(closedTrades.reduce((s, t) => s + t.pnlPct, 0).toFixed(2)),
    avgMsPerEval: Number((totalQuantMs / Math.max(1, calls)).toFixed(4))
  };
}

const CONFIGS = [
  { name: 'A_Current_DualGate', minScore: 75, requirePositiveCvd: false, minBuyPct: 0 },
  { name: 'B_HighConviction_78_CVD', minScore: 78, requirePositiveCvd: true, minBuyPct: 55 },
  { name: 'C_Sniper_80_Buy58', minScore: 80, requirePositiveCvd: true, minBuyPct: 58 }
];

const datasets = REAL_STOCKS.map(st => ({ stock: st, ...loadAndBuildBars(st) }));

const summary = [];
for (const cfg of CONFIGS) {
  const perStock = datasets.map(d => replayStock(d.stock, d.trades, d.bars, cfg));
  const totSig = perStock.reduce((s, x) => s + x.signals, 0);
  const totWins = perStock.reduce((s, x) => s + x.wins, 0);
  const totNet = Number(perStock.reduce((s, x) => s + x.netPnlPct, 0).toFixed(2));
  const avgMs = Number((perStock.reduce((s, x) => s + x.avgMsPerEval, 0) / perStock.length).toFixed(4));
  summary.push({
    config: cfg.name,
    totalSignals: totSig,
    totalWins: totWins,
    winRate: totSig ? Number(((totWins / totSig) * 100).toFixed(1)) : 0,
    totalNetPnlPct: totNet,
    avgMsPerEval: avgMs,
    perStock
  });
}

console.log(JSON.stringify(summary, null, 2));
