# AGENTS.md — Global Agent Rules & Architectural Sync

This repository hosts the **EGX Pro Trading Platform** and REA engine at `C:\Users\cavo center\Desktop\REA`.

## 1. Absolute Constraints (User Rules)
- **Direct Desktop Path Only:** STRICTLY `C:\Users\cavo center\Desktop\REA`. Never touch or reference OneDrive.
- **RTL Arabic Output:** All user-facing communications must be in Right-to-Left Arabic with code terms enclosed in backticks `` `code` ``.
- **Tool Summaries (Pure Arabic RTL Safety):** Always write `toolSummary` and `focus` strictly in pure Arabic WITHOUT mixing ASCII/English words inside the Arabic sentence (transliterate names like `ريندر`, `جيت هاب`, `يونيت`, `حالا`, e.g. `قراءة حالة البث ومزامنة ريندر من الخادم الحي`) so Antigravity's `Ran ...` UI row never splits or reverses the RTL phrase. Never write conversational status text before running tools.
- **Physical UI & Ergonomics Audits (Full Hallmark Workflow):** For any UI/UX design or modification, always execute the full `hallmark` skill workflow (including `references/redesign.md`, `The Floor` rules, and `sloplint --render` verification) alongside `tests/ui_ergonomics_audit.js` and E2E suites.

## 2. Active AI Architecture (Latest Baseline)
- **Primary AI Provider:** Coarena Model API (`OpenAI`: `https://coarena.ai/api/v1`, `Anthropic`: `https://coarena.ai/api`)
  - **Copilot Model:** `gpt-6-luna`
  - **Fast Scalping Summaries:** `gemini-3-8-flash`
  - **Fallback Model:** `deepseek-v4-1-flash-1017`
  - **Feedback Loop Endpoint:** `POST https://coarena.ai/api/v1/feedback` via `/api/ai/feedback`
- **Fallback Hierarchy:** `Coarena Model API` -> `Google Gemini API` -> `Deterministic Local Quant Engine`.
- **UI Feedback:** Interactive rating buttons (`👍 دقيق` / `👎 غير دقيق`) embedded in Copilot message cards.
- **Git State & Backups:** Synchronized with `origin/main` on `https://github.com/potiaa/EGX.git` (`?v=26.8` Hybrid fading-ladder + right-margin R:R gauge anchored to recommendation candle + `?v=26.7` Hybrid `Younit L1` + `Halan L2..Ln` order book + `?v=26.5` extra depth rows + high-liquidity anti-freeze `f7f6409`; latest approved manual backup: `C:\Users\cavo center\Desktop\REA_Backups\REA_Backup_2026-12-07_f7f6409.zip`).

## 3. Canonical EGX Schedule, Security, Quant & Runtime Constraints
- **Official EGX Hours (`Africa/Cairo` DST-aware) & Live Trade Timing:** Pre-Open `09:00–10:00`, Continuous Trading `10:00–14:15`, Closing Auction (IEP) `14:15–14:30` (Sun–Thu). Younit Lightstreamer `m_LastUpdated` is always UTC and parsed via `parseYounitTradeTimestampMs` (`engine/younit.js`, anchored to Cairo trading day with no `+86400s` evening wrap) and sorted deterministically with `compareTradesDesc` (`extractTicketNum` fast numeric tie-break) + `_finalizeSnapshot`/`onSnapshot` before streaming over `/api/realtime/stream` (`SSE` `0ms` push + `40ms` `trades_batch` coalescing + `rAF` UI batching, enforcing `trades.length <= 6000` even mid-snapshot without emitting `onTrade` snapshot storms; Anti-Regression `#15` & `#17`). Watchlists use lightweight `subscribeMarketQuotes` (`sy` MERGE) instead of `ensureSubscribed`; `orderFlowOnly` runs deferred at concurrency `1`; `calculateIEP` consumes `aggBids`/`aggAsks` while byte-protected `HalanBrokerage` methods (`calculateIEP`, `aggregateOrders`, `getTrades` in `server.js`) remain untouched byte-for-byte (Anti-Regression `#16`).
- **Unified Quant Pipeline & Fast Alpha Scanner:** All endpoints and scanners flow through `evaluateStockUnified` -> `Gate 1` institutional discipline -> `LearnerStore` adaptive weights; `/api/ai/alpha-scanner` uses `preferLocalDaily`, bounded `15m` timeout (`4200ms`), and single-flight caching (`?force=1`) with full `dnaSummary`.
- **Multi-Timeframe Historical & Stock DNA (`D + 15m + 5m`):** `engine/historicalStore.js` (LRU `<= 25` reader/merger over `data/historical/*.json`) + `engine/stockDna.js` (`309` stocks, `242` active stocks with `D+15m+5m` up to `2026-12-03`, `470.8 KB`) actively consumed by `engine/quant.js` (ToD-normalized `RVOL`, `vwapRespectPct`, `dnaWindow`, `preCloseDna`, `dnaSignals`), `engine/aiAnalyst.js`, `/api/ai/alpha-scanner`, and `scripts/sync_historical_and_dna.js`.
- **Security & Auth:** Bearer token authentication (`PIN: 2210` verified via `/api/verify-pin`, stored as token only), strict `CORS` allowlist, fail-closed `CRON_SECRET` enforcement.
- **Render 512MB RAM & Test Isolation:** `MAX_TRADES_BUFFER = 6000`, `--max-old-space-size=384`, static `Gzip` caching, and mandatory isolated testing (`EGX_DATA_DIR` temp dir + `EGX_DRY_RUN=1`) so real `data/*.json` and `halan_token.json` remain untouched.

## 4. Reference Documentation & Mandatory Cross-Chat Continuity Rule
- **MUST READ FIRST in any new conversation:** Read `PLATFORM_HANDOFF_HISTORY.md`, `PROJECT_SYNC_STATUS.md`, `AGENTS.md`, `GEMINI.md`, and `AUDIT_FIX_CHECKLIST.md` before any investigation or edit so any new chat operates identically to prior chats with zero lost context or regressions.
- **Mandatory Living Docs & Anti-Regression Update Rule:** After EVERY important code fix, feature, UI update, data sync, or milestone — automatically update `PLATFORM_HANDOFF_HISTORY.md` (history + Anti-Regression rules + commit hashes + test counts), `PROJECT_SYNC_STATUS.md` (current baseline + quick commands), and `AGENTS.md` (if architecture or constraints changed), plus offer an on-demand backup in `C:\Users\cavo center\Desktop\REA_Backups` after major milestones. Use `[skip render]` when committing documentation-only updates.
