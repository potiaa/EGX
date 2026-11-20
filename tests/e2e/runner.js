#!/usr/bin/env node
/**
 * PRO EGX Trading Platform - Unified E2E Test Runner
 * tests/e2e/runner.js
 * 
 * CLI runner detecting and executing 4-tier E2E suites:
 * - Tier 1: tier1_features.test.js
 * - Tier 2: tier2_boundaries.test.js
 * - Tier 3: tier3_combinations.test.js
 * - Tier 4: tier4_scenarios.test.js
 * 
 * Supports CLI flags:
 *   --tier=N, -t N        Run specific tier (1, 2, 3, or 4)
 *   --feature=STR, -f STR Filter tests/suites matching string
 *   --verbose, -v         Verbose per-test output
 *   --bail, -b            Stop execution on first test failure
 *   --help, -h            Show usage help
 * 
 * Exit codes:
 *   0: All tests passed (or 0 tests if tier files not yet created)
 *   1: Any test assertion failed or error thrown
 */

const fs = require('fs');
const path = require('path');
const harness = require('./harness');

// Ensure harness is in runner-managed mode
harness.setRunnerManaged(true);

// ============================================================================
// 1. CLI ARGUMENT PARSING
// ============================================================================

function parseArgs(argv) {
  const options = {
    tier: null,
    feature: null,
    verbose: false,
    bail: false,
    help: false
  };

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg.startsWith('--tier=')) {
      options.tier = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--tier' || arg === '-t') {
      options.tier = parseInt(argv[++i], 10);
    } else if (arg.startsWith('-t=')) {
      options.tier = parseInt(arg.split('=')[1], 10);
    } else if (arg.startsWith('--feature=')) {
      options.feature = arg.split('=')[1];
    } else if (arg === '--feature' || arg === '-f') {
      options.feature = argv[++i];
    } else if (arg.startsWith('-f=')) {
      options.feature = arg.split('=')[1];
    } else if (arg === '--verbose' || arg === '-v') {
      options.verbose = true;
    } else if (arg === '--bail' || arg === '-b') {
      options.bail = true;
    }
  }

  return options;
}

function printHelp() {
  console.log(`
PRO EGX Trading Platform - E2E Test Runner
==========================================

Usage:
  node tests/e2e/runner.js [options]

Options:
  --tier=N, -t N         Run only Tier N (1, 2, 3, or 4)
  --feature=STR, -f STR  Filter tests by name or feature substring
  --verbose, -v          Show detailed test progress and timing
  --bail, -b             Abort run immediately on first failure
  --help, -h             Display this help message

Examples:
  node tests/e2e/runner.js
  node tests/e2e/runner.js --tier=1 --verbose
  node tests/e2e/runner.js --feature=V39 --bail
  node tests/e2e/runner.js --tier=4
`);
}

// ============================================================================
// 2. TIER DEFINITION & DISCOVERY
// ============================================================================

const TIER_SPECS = [
  {
    tier: 1,
    file: 'tier1_features.test.js',
    name: 'Tier 1: Feature Coverage (Category-Partitioning)',
    targetMin: 110
  },
  {
    tier: 2,
    file: 'tier2_boundaries.test.js',
    name: 'Tier 2: Boundary & Corner Cases (BVA)',
    targetMin: 110
  },
  {
    tier: 3,
    file: 'tier3_combinations.test.js',
    name: 'Tier 3: Pairwise Combinations & Interactions',
    targetMin: 25
  },
  {
    tier: 4,
    file: 'tier4_scenarios.test.js',
    name: 'Tier 4: Real-World Workload Scenarios',
    targetMin: 12
  },
  {
    tier: 5,
    file: 'tier5_ergonomics.test.js',
    name: 'Tier 5: UI Physical & Ergonomic Verification',
    targetMin: 15
  }
];

// ANSI colors with fallback
const c = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  blue: '\x1b[34m',
  gray: '\x1b[90m'
};

// ============================================================================
// 3. MAIN RUNNER EXECUTION
// ============================================================================

async function main() {
  const options = parseArgs(process.argv);

  if (options.help) {
    printHelp();
    process.exit(0);
  }

  console.log(`${c.bold}${c.cyan}================================================================================${c.reset}`);
  console.log(`${c.bold}${c.cyan}                      PRO EGX TRADING PLATFORM E2E RUNNER                       ${c.reset}`);
  console.log(`${c.bold}${c.cyan}================================================================================${c.reset}`);
  console.log(`${c.dim}Directory :${c.reset} ${path.resolve(__dirname)}`);
  console.log(`${c.dim}Filters   :${c.reset} Tier=${options.tier || 'ALL'}, Feature=${options.feature || 'ALL'}, Bail=${options.bail}, Verbose=${options.verbose}`);
  console.log(`${c.bold}${c.cyan}--------------------------------------------------------------------------------${c.reset}`);

  // Filter tiers if --tier was requested
  let activeTiers = TIER_SPECS;
  if (options.tier !== null && !isNaN(options.tier)) {
    activeTiers = TIER_SPECS.filter(t => t.tier === options.tier);
    if (activeTiers.length === 0) {
      console.error(`${c.red}[ERROR] Invalid tier: ${options.tier}. Supported tiers are 1, 2, 3, 4.${c.reset}`);
      process.exit(1);
    }
  }

  // Check file presence
  const detectedTiers = [];
  const missingTiers = [];

  for (const tierSpec of activeTiers) {
    const fullPath = path.join(__dirname, tierSpec.file);
    if (fs.existsSync(fullPath)) {
      detectedTiers.push({ ...tierSpec, fullPath });
    } else {
      missingTiers.push({ ...tierSpec, fullPath });
    }
  }

  // If no tier files are detected at all
  if (detectedTiers.length === 0) {
    console.log(`\n${c.yellow}No tier test files currently present in tests/e2e/:${c.reset}`);
    for (const t of activeTiers) {
      console.log(`  ${c.dim}[-] ${t.file} (Tier ${t.tier}): Not found yet${c.reset}`);
    }
    console.log(`\n${c.bold}Test Summary:${c.reset}`);
    console.log(`  Total Tests Executed : 0`);
    console.log(`  Total Passed         : 0`);
    console.log(`  Total Failed         : 0`);
    console.log(`  Total Duration       : 0ms`);
    console.log(`\n${c.green}[SUCCESS] Test runner infrastructure is operational and ready.${c.reset}`);
    console.log(`${c.bold}${c.cyan}================================================================================${c.reset}`);
    process.exit(0);
  }

  // Execute detected tiers
  const tierReports = [];
  const allFailures = [];
  let totalStartTime = process.hrtime.bigint();
  let stoppedDueToBail = false;

  for (const tier of detectedTiers) {
    if (stoppedDueToBail) break;

    console.log(`\n${c.bold}${c.blue}▶ Running ${tier.name}${c.reset} (${tier.file})`);

    // Reset harness registry for this tier file
    harness.resetRegistry();

    // Clear require cache to allow fresh execution
    delete require.cache[require.resolve(tier.fullPath)];

    try {
      require(tier.fullPath);
    } catch (loadErr) {
      console.error(`${c.red}[ERROR] Failed to load tier file ${tier.file}:${c.reset}`, loadErr);
      allFailures.push({
        fullName: `${tier.name} [File Load]`,
        suitePath: tier.name,
        status: 'FAIL',
        durationMs: 0,
        error: loadErr
      });
      tierReports.push({
        tier: tier.tier,
        name: tier.name,
        total: 1,
        passed: 0,
        failed: 1,
        skipped: 0,
        duration: 0
      });
      if (options.bail) {
        stoppedDueToBail = true;
        break;
      }
      continue;
    }

    // Execute tests in the loaded registry
    let currentSuiteTitle = '';
    const tierResult = await harness.executeRegistry({
      bail: options.bail,
      verbose: options.verbose,
      featureFilter: options.feature,
      onTestStart: (t) => {
        if (options.verbose) {
          const suiteName = t.suite ? t.suite.getFullName() : '';
          if (suiteName !== currentSuiteTitle) {
            currentSuiteTitle = suiteName;
            console.log(`  ${c.bold}${c.dim}[SUITE] ${currentSuiteTitle}${c.reset}`);
          }
        }
      },
      onTestEnd: (res) => {
        if (options.verbose || res.status === 'FAIL') {
          const sym = res.status === 'PASS'
            ? `${c.green}✔ PASS${c.reset}`
            : res.status === 'SKIP'
              ? `${c.yellow}↷ SKIP${c.reset}`
              : `${c.red}✖ FAIL${c.reset}`;
          console.log(`    ${sym} ${res.name} ${c.dim}(${res.durationMs}ms)${c.reset}`);
          if (res.error) {
            console.log(`       ${c.red}Error: ${res.error.message || res.error}${c.reset}`);
          }
        }
      }
    });

    tierReports.push({
      tier: tier.tier,
      name: tier.name,
      total: tierResult.total,
      passed: tierResult.passed,
      failed: tierResult.failed,
      skipped: tierResult.skipped,
      duration: tierResult.duration
    });

    for (const r of tierResult.results) {
      if (r.status === 'FAIL') {
        allFailures.push(r);
      }
    }

    if (tierResult.failed > 0 && options.bail) {
      stoppedDueToBail = true;
      console.log(`\n${c.yellow}[BAIL] Halting execution due to failure in ${tier.name}.${c.reset}`);
      break;
    }
  }

  let totalEndTime = process.hrtime.bigint();
  const overallDurationMs = Number((totalEndTime - totalStartTime) / 1000000n);

  // Print Summary Table
  console.log(`\n${c.bold}${c.cyan}================================================================================${c.reset}`);
  console.log(`${c.bold}${c.cyan}                            E2E TEST SUMMARY REPORT                             ${c.reset}`);
  console.log(`${c.bold}${c.cyan}================================================================================${c.reset}`);

  const colTier = 'Tier'.padEnd(36);
  const colTotal = 'Total'.padStart(8);
  const colPass = 'Passed'.padStart(8);
  const colFail = 'Failed'.padStart(8);
  const colSkip = 'Skip'.padStart(6);
  const colDur = 'Duration'.padStart(10);

  console.log(`${c.bold}${colTier} ${colTotal} ${colPass} ${colFail} ${colSkip} ${colDur}${c.reset}`);
  console.log(`${c.dim}--------------------------------------------------------------------------------${c.reset}`);

  let grandTotal = 0;
  let grandPassed = 0;
  let grandFailed = 0;
  let grandSkipped = 0;

  for (const report of tierReports) {
    grandTotal += report.total;
    grandPassed += report.passed;
    grandFailed += report.failed;
    grandSkipped += report.skipped;

    const tName = report.name.slice(0, 35).padEnd(36);
    const tTot = String(report.total).padStart(8);
    const tPass = `${c.green}${String(report.passed).padStart(8)}${c.reset}`;
    const tFail = report.failed > 0 ? `${c.red}${String(report.failed).padStart(8)}${c.reset}` : String(report.failed).padStart(8);
    const tSkip = String(report.skipped).padStart(6);
    const tDur = `${report.duration}ms`.padStart(10);

    console.log(`${tName} ${tTot} ${tPass} ${tFail} ${tSkip} ${tDur}`);
  }

  // Also mention any missing tier files in the summary
  for (const missing of missingTiers) {
    const tName = `${missing.name.slice(0, 26)} (Pending)`.padEnd(36);
    console.log(`${c.dim}${tName}        -        -        -      -          -${c.reset}`);
  }

  console.log(`${c.dim}--------------------------------------------------------------------------------${c.reset}`);
  const gTot = String(grandTotal).padStart(8);
  const gPass = `${c.green}${String(grandPassed).padStart(8)}${c.reset}`;
  const gFail = grandFailed > 0 ? `${c.red}${String(grandFailed).padStart(8)}${c.reset}` : String(grandFailed).padStart(8);
  const gSkip = String(grandSkipped).padStart(6);
  const gDur = `${overallDurationMs}ms`.padStart(10);
  console.log(`${c.bold}${'TOTAL'.padEnd(36)} ${gTot} ${gPass} ${gFail} ${gSkip} ${gDur}${c.reset}`);
  console.log(`${c.bold}${c.cyan}================================================================================${c.reset}`);

  // Print Failure Traces if any
  if (allFailures.length > 0) {
    console.log(`\n${c.bold}${c.red}================================================================================${c.reset}`);
    console.log(`${c.bold}${c.red}                         FAILURE DETAILS (${allFailures.length})                         ${c.reset}`);
    console.log(`${c.bold}${c.red}================================================================================${c.reset}`);

    allFailures.forEach((f, idx) => {
      console.log(`\n${c.bold}${idx + 1}) ${f.fullName}${c.reset}`);
      if (f.error) {
        if (f.error.actual !== undefined && f.error.expected !== undefined) {
          console.log(`   ${c.dim}Expected :${c.reset} ${JSON.stringify(f.error.expected)}`);
          console.log(`   ${c.dim}Actual   :${c.reset} ${JSON.stringify(f.error.actual)}`);
        }
        console.log(`   ${c.red}${f.error.stack || f.error.message || f.error}${c.reset}`);
      }
    });

    console.log(`\n${c.bold}${c.red}[FAILURE] E2E test run finished with ${allFailures.length} failure(s).${c.reset}`);
    process.exit(1);
  } else {
    console.log(`\n${c.bold}${c.green}[SUCCESS] All executed E2E tests passed cleanly (${grandPassed}/${grandTotal}).${c.reset}`);
    process.exit(0);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`\n${c.red}[UNHANDLED ERROR IN RUNNER]:${c.reset}`, err);
    process.exit(1);
  });
}

module.exports = { main, parseArgs, TIER_SPECS };
