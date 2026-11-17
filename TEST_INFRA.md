# E2E Test Infra: PRO EGX Trading Platform

## Test Philosophy
- **Opaque-Box & Requirement-Driven**: Tests are derived strictly from `ORIGINAL_REQUEST.md` and user-facing requirements (`R1` through `R6`), treating the server and client interfaces as opaque systems without depending on internal implementation details.
- **Methodology**: Systematic 4-tier design incorporating:
  1. **Category-Partitioning**: Equivalence class testing across features.
  2. **Boundary Value Analysis (BVA)**: Limits, empty payloads, maximum values, malformed inputs.
  3. **Pairwise Combinatorial Testing**: Major feature-to-feature interactions under concurrent state.
  4. **Real-World Workload Testing**: Multi-step realistic EGX trading sessions simulating full market cycles (pre-session, continuous trading, post-session auction).

## Feature Inventory & Test Mapping
| # | Feature | Requirement Source | Tier 1 | Tier 2 | Tier 3 |
|---|---------|-------------------|:------:|:------:|:------:|
| 1 | Stock Universe Data Alignment (545 stocks, 17 Hermes sectors, T+0/1/2) | R5, AC-1 | 5 | 5 | ✓ |
| 2 | Automated Test Suites Green (phase1-4 stability, timeout resilience) | AC-1 | 5 | 5 | ✓ |
| 3 | Render Memory Bound (512MB RAM cap, circular buffer bounds) | Baseline 3, R6 | 5 | 5 | ✓ |
| 4 | V39 Matching Engine Integrity (consumedVolume, tick rules, future bounds) | R2, AC-1 | 5 | 5 | ✓ |
| 5 | Dual Data Feed & Failover (Hermes Lightstreamer 0ms + Halan failover) | R2, AC-1 | 5 | 5 | ✓ |
| 6 | Market Depth & IEP Algorithm (ISIN active orders, price level aggregation) | R2, AC-1 | 5 | 5 | ✓ |
| 7 | Gate 1 & Gate 2 Institutional Discipline (Drawdown, Exposure, Wick traps) | R2, R4, AC-2 | 5 | 5 | ✓ |
| 8 | Tick-by-Tick Live Trades Backend (low-latency streaming/ingestion) | R4, AC-2 | 5 | 5 | ✓ |
| 9 | DOM Duplicate IDs Fix (resolve duplicate element IDs) | R1, R3 | 5 | 5 | ✓ |
| 10 | Pinned Top Market Status Bar (EGX30, EGX70, liquidity, connection) | R3, AC-2 | 5 | 5 | ✓ |
| 11 | Secondary Control Bar (PRO EGX branding, system controls, admin actions) | R3 | 5 | 5 | ✓ |
| 12 | Repositioned Favorites Bar (pinned adjacent to chart, cloud-synchronized) | R3 | 5 | 5 | ✓ |
| 13 | Auction Session Clean Integration (exploration bar, no clutter) | R3 | 5 | 5 | ✓ |
| 14 | Mobile Touch Ergonomics (touch-action, scroll conflicts, no canvas lock) | R3, AC-2 | 5 | 5 | ✓ |
| 15 | Mobile Responsive Overflow (360px-390px zero horizontal overflow) | R3, AC-2 | 5 | 5 | ✓ |
| 16 | Transparent Chart Header (ticker/timeframe not obscuring candles) | R3, AC-2 | 5 | 5 | ✓ |
| 17 | Hover Date/Time Display (Cairo timestamp display on hover) | R3, AC-2 | 5 | 5 | ✓ |
| 18 | Semi-Transparent Price Badge (Y-axis live price with backdrop blur) | R3, AC-2 | 5 | 5 | ✓ |
| 19 | Chart RAF Optimization (single animation frame loop, 60fps) | R5, AC-3 | 5 | 5 | ✓ |
| 20 | In-Chart Price Alert Interaction (gesture conflict free alert dragging) | R3, AC-2 | 5 | 5 | ✓ |
| 21 | Tick-by-Tick Live Trades UI (animated prepend without innerHTML wipe) | R4, AC-2 | 5 | 5 | ✓ |
| 22 | AI Radar Stabilization UI (hysteresis, Gate 1 & 2 badges, no flicker) | R4, AC-2 | 5 | 5 | ✓ |

## Test Architecture
- **Directory Layout**:
  ```
  tests/e2e/
  ├── harness.js                # Core testing harness, assertions, HTTP/DOM helpers
  ├── runner.js                 # Unified CLI runner with tier filtering & summary report
  ├── tier1_features.test.js    # Tier 1: 110 Feature Coverage tests (5 x 22 features)
  ├── tier2_boundaries.test.js  # Tier 2: 110 Boundary & Corner Case tests (5 x 22 features)
  ├── tier3_combinations.test.js# Tier 3: 25 Cross-Feature Pairwise Interaction tests
  └── tier4_scenarios.test.js   # Tier 4: 12 Real-World Application Trading Scenarios
  ```
- **Execution & Invocations**:
  * Full E2E Suite: `node tests/e2e/runner.js`
  * Specific Tier: `node tests/e2e/runner.js --tier=1` (or `2`, `3`, `4`)
  * Filter by Feature: `node tests/e2e/runner.js --feature=V39`
- **Pass/Fail Semantics**:
  * Exit Code `0`: All assertions across executed tests passed cleanly.
  * Exit Code `1`: Any assertion failure, unhandled promise rejection, or timeout.
  * Summary Output: Total tests, passed, failed, duration, coverage breakdown per tier.

## Real-World Application Scenarios (Tier 4)
| # | Scenario | Features Exercised | Complexity |
|---|----------|--------------------|------------|
| 1 | Full Pre-Market to Continuous Session Opening | F1, F5, F6, F10, F13 | High |
| 2 | High-Volatility Morning Shakeout & Order Matching | F4, F6, F8, F21 | High |
| 3 | Institutional Signal Lifecycle (Scan -> Gate 1/2 -> Alert -> Execution) | F7, F20, F22 | High |
| 4 | Live Feed Failover under Active Trading (Younit to Halan V39) | F4, F5, F8, F10 | Critical |
| 5 | Cross-Device Desktop to Mobile State Synchronization | F12, F14, F15 | Medium |
| 6 | Heavy Order Book Auction Clearing & Fair Price (IEP) | F4, F6, F13 | High |
| 7 | Sustained Tick-by-Tick Flood at 60fps Chart Rendering | F8, F19, F21 | High |
| 8 | Multi-Stock Sector Scan & Liquidity Outflow Detection | F1, F7, F10, F22 | High |
| 9 | Memory Conservation Under 10,000 Rapid Tick Ingestion | F3, F5, F8 | Critical |
| 10 | Interactive Chart Exploration & Price Alert Drag on Mobile | F14, F16, F17, F20 | Medium |
| 11 | Post-Session Archive & Performance Ledger Persistence | F1, F3, F7 | Medium |
| 12 | End-to-End Trader Workflow with Multi-Window Inspection | F10, F11, F12, F18, F22 | High |

## Coverage Thresholds
- **Tier 1 (Feature Coverage)**: ≥5 tests per feature × 22 features = **110 tests**
- **Tier 2 (Boundary & Corner Cases)**: ≥5 tests per feature × 22 features = **110 tests**
- **Tier 3 (Cross-Feature Combinations)**: Pairwise interactions of major features = **25 tests**
- **Tier 4 (Real-World Application Scenarios)**: Realistic trading workloads = **12 scenarios**
- **Total Minimum Target**: **257 comprehensive E2E tests**