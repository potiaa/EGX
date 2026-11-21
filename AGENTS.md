# AGENTS.md — Global Agent Rules & Architectural Sync

This repository hosts the **EGX Pro Trading Platform** and REA engine at `C:\Users\cavo center\Desktop\REA`.

## 1. Absolute Constraints (User Rules)
- **Direct Desktop Path Only:** STRICTLY `C:\Users\cavo center\Desktop\REA`. Never touch or reference OneDrive.
- **RTL Arabic Output:** All user-facing communications must be in Right-to-Left Arabic with code terms enclosed in backticks `` `code` ``.
- **Tool Summaries:** Always write clear, descriptive Arabic summaries in `toolSummary`. Never write conversational status text (e.g. "جاري فحص...") before running tools.
- **Physical UI & Ergonomics Audits:** Always run `tests/ui_ergonomics_audit.js` and E2E suites after any UI/UX or styling modification.

## 2. Active AI Architecture (Latest Baseline)
- **Primary AI Provider:** Coarena Model API (`https://coarena.ai/api/v1`)
  - **Copilot Model:** `gpt-6-luna`
  - **Fast Scalping Summaries:** `gemini-3-8-flash`
  - **Fallback Model:** `deepseek-v4-1-flash-1017`
  - **Feedback Loop Endpoint:** `POST https://coarena.ai/api/v1/feedback` via `/api/ai/feedback`
- **Fallback Hierarchy:** `Coarena Model API` -> `Google Gemini API` -> `Deterministic Local Quant Engine`.
- **UI Feedback:** Interactive rating buttons (`👍 دقيق` / `👎 غير دقيق`) embedded in Copilot message cards.
- **Git State:** Synchronized with `origin/main` on `https://github.com/potiaa/EGX.git` (Commit `ddb780b`).

## 3. Reference Documentation
Consult `GEMINI.md` for complete architectural baselines, memory limits (512MB RAM on Render), and matching engine mechanics.
