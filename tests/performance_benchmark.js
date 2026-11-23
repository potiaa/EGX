const http = require('http');
const os = require('os');
const { spawn, execSync } = require('child_process');
const { performance } = require('perf_hooks');
const fs = require('fs');
const path = require('path');

const TMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'egx-bench-'));
process.env.EGX_DATA_DIR = TMP_DATA_DIR;
process.env.EGX_DRY_RUN = '1';
const { runQuantAnalysis, calcVWAPAndBands, calcSMC, calcTTMSqueeze } = require('../engine/quant');
const { StockDnaStore } = require('../engine/stockDna');
const { OrderFlowAnalyzer } = require('../engine/infra');

// Generate realistic 1,800 intraday 15m candles + 500 daily candles + 400 trades + depth
function generateRealisticDataset() {
  const nowSec = Math.floor(Date.now() / 1000);
  const candles15m = [];
  let p = 11.20;
  for (let i = 1800; i >= 1; i--) {
    const t = nowSec - i * 900;
    const delta = (Math.sin(i * 0.17) * 0.08) + (Math.cos(i * 0.05) * 0.04);
    const open = Number(p.toFixed(2));
    const close = Number(Math.max(1, p + delta).toFixed(2));
    const high = Number((Math.max(open, close) + 0.06).toFixed(2));
    const low = Number((Math.min(open, close) - 0.05).toFixed(2));
    candles15m.push({ time: t, open, high, low, close, volume: 15000 + (i % 17) * 2500 });
    p = close;
  }
  const candlesDaily = candles15m.slice(-500);
  const trades = [];
  const baseMs = Date.now() - 600000;
  for (let i = 0; i < 400; i++) {
    trades.push({
      orderNumber: String(10000 + i),
      time: baseMs + i * 1200,
      timeStr: '11:30:15',
      price: Number((11.20 + (i % 5) * 0.02).toFixed(2)),
      qty: 2500 + (i % 8) * 1000,
      value: 30000,
      type: i % 3 === 0 ? 'SELL' : 'BUY',
      tick: i % 3 === 0 ? -1 : 1,
      count: 1
    });
  }
  const depthData = {
    bestBid: 11.24,
    bestAsk: 11.26,
    spread: 0.02,
    spreadPct: 0.18,
    totalBidQty: 450000,
    totalAskQty: 210000,
    aggBids: [
      { price: 11.24, qty: 180000, count: 14 },
      { price: 11.22, qty: 150000, count: 11 },
      { price: 11.20, qty: 120000, count: 9 }
    ],
    aggAsks: [
      { price: 11.26, qty: 75000, count: 6 },
      { price: 11.28, qty: 65000, count: 5 },
      { price: 11.30, qty: 70000, count: 8 }
    ]
  };
  return { candles15m, candlesDaily, trades, depthData };
}

function httpGet(port, urlPath, acceptGzip = true) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method: 'GET',
      headers: acceptGzip ? { 'Accept-Encoding': 'gzip' } : {}
    }, (res) => {
      let bytes = 0;
      const chunks = [];
      res.on('data', (c) => { bytes += c.length; chunks.push(c); });
      res.on('end', () => {
        const ms = performance.now() - t0;
        resolve({ status: res.statusCode, ms, bytes, encoding: res.headers['content-encoding'] || 'none', raw: Buffer.concat(chunks) });
      });
    });
    req.on('error', (e) => resolve({ status: 0, ms: performance.now() - t0, bytes: 0, error: e.message }));
    req.end();
  });
}

async function runBenchmark(label = 'baseline') {
  const ds = generateRealisticDataset();

  // 1. CPU & Engine Micro-benchmarks (50 iterations of Quant + StockDNA + VWAP)
  const cpuStart = process.cpuUsage();
  const tQuant0 = performance.now();
  let dna = null;
  for (let i = 0; i < 20; i++) {
    dna = StockDnaStore.buildFromCandles('SNFC', ds.candles15m, ds.candlesDaily, null);
  }
  const dnaAvgMs = (performance.now() - tQuant0) / 20;

  const tQ0 = performance.now();
  let lastQ = null;
  for (let i = 0; i < 50; i++) {
    lastQ = runQuantAnalysis({
      symbol: 'SNFC',
      stockMeta: { price: 11.25, volume: 1850000, change: 2.1, settlement: 'T0' },
      candlesIntraday: ds.candles15m,
      candlesDaily: ds.candlesDaily,
      depthData: ds.depthData,
      depthSnapshots: [],
      trades: ds.trades,
      orderFlowStats: { fillRatePct: 68.5, spoofIndexPct: 12.0 },
      stockDna: dna,
      egx30ChangePct: 0.45
    });
  }
  const quantAvgMs = (performance.now() - tQ0) / 50;
  const cpuUsed = process.cpuUsage(cpuStart);

  // 2. Live HTTP Server Benchmarks (Isolated Sequential + Concurrent Stress Load)
  const PORT = 3588;
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), EGX_DATA_DIR: TMP_DATA_DIR, EGX_DRY_RUN: '1', APP_PIN: '2210', NO_OPEN_BROWSER: '1' }
  });

  await new Promise((r) => setTimeout(r, 1800));

  try {
    // Measure individual endpoints
    const mHealth = await httpGet(PORT, '/api/health');
    const mSummary = await httpGet(PORT, '/api/market-summary');
    const mTrack = await httpGet(PORT, '/api/ai/track-record');
    const mAlpha = await httpGet(PORT, '/api/ai/alpha-scanner');
    const mDepth = await httpGet(PORT, '/api/halan/depth?symbol=SNFC');
    const mTrades = await httpGet(PORT, '/api/halan/trades?symbol=SNFC');
    const mCandles = await httpGet(PORT, '/api/candles?symbol=SNFC&interval=15&count=300');
    const mQuant = await httpGet(PORT, '/api/ai/quant-analysis?symbol=SNFC');

    // Measure 30 Concurrent mixed requests (Stress & Concurrency test)
    const tConc0 = performance.now();
    const concPromises = [];
    for (let i = 0; i < 10; i++) {
      concPromises.push(httpGet(PORT, '/api/market-summary'));
      concPromises.push(httpGet(PORT, '/api/ai/track-record'));
      concPromises.push(httpGet(PORT, '/api/halan/depth?symbol=COMI'));
    }
    const concResults = await Promise.all(concPromises);
    const concTotalMs = performance.now() - tConc0;
    const concErrors = concResults.filter(r => r.status !== 200).length;

    const healthAfter = await httpGet(PORT, '/api/health', false);
    let memInfo = { rss: 0, heapUsed: 0 };
    try {
      const parsedH = JSON.parse(healthAfter.raw.toString('utf8'));
      if (parsedH.memoryMB) memInfo = parsedH.memoryMB;
    } catch (e) {}

    const report = {
      label,
      timestamp: new Date().toISOString(),
      engineMetrics: {
        stockDnaBuildAvgMs: Number(dnaAvgMs.toFixed(2)),
        quantAnalysisAvgMs: Number(quantAvgMs.toFixed(2)),
        cpuUserMs: Number((cpuUsed.user / 1000).toFixed(2)),
        cpuSystemMs: Number((cpuUsed.system / 1000).toFixed(2)),
        sampleScore: lastQ.score,
        sampleGrade: lastQ.grade
      },
      apiLatenciesMs: {
        health: Number(mHealth.ms.toFixed(2)),
        marketSummary: Number(mSummary.ms.toFixed(2)),
        trackRecord: Number(mTrack.ms.toFixed(2)),
        alphaScanner: Number(mAlpha.ms.toFixed(2)),
        depth: Number(mDepth.ms.toFixed(2)),
        trades: Number(mTrades.ms.toFixed(2)),
        candles: Number(mCandles.ms.toFixed(2)),
        quantAnalysisEndpoint: Number(mQuant.ms.toFixed(2))
      },
      payloadBytes: {
        marketSummary: mSummary.bytes,
        depth: mDepth.bytes,
        trades: mTrades.bytes
      },
      concurrencyTest30Reqs: {
        totalMs: Number(concTotalMs.toFixed(2)),
        avgPerReqMs: Number((concTotalMs / 30).toFixed(2)),
        errorCount: concErrors
      },
      serverMemoryMB: memInfo
    };

    console.log(JSON.stringify(report, null, 2));
    const outDir = process.env.WRITE_BENCHMARK === '1' ? __dirname : TMP_DATA_DIR;
    fs.writeFileSync(path.join(outDir, `benchmark_${label}.json`), JSON.stringify(report, null, 2), 'utf8');
  } finally {
    try {
      if (process.platform === 'win32' && srv.pid) execSync(`taskkill /F /T /PID ${srv.pid}`, { stdio: 'ignore' });
      else srv.kill('SIGKILL');
    } catch (_) {}
    try { fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true }); } catch (_) {}
  }
}

runBenchmark(process.argv[2] || 'baseline');
