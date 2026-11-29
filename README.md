# TRIPWIRE — Release Safety & Zero-Debt Flag Lifecycle for Flagsmith

**Live Demo:** https://flag-hackathon-production.up.railway.app

Built for **Toggle Wars: The Flagsmith Experimentation Hackathon** covering **Track 02 (AI Agents and Feature Flags)** and **Track 04 (Flagsmith Agent Skills)**.

---

## The Problem
Feature flags let teams ship fast, but create two painful operational risks:
1. **Production Outages (Track 02):** When a newly toggled flag spikes HTTP 500s, engineers waste critical minutes hunting through logs and dashboards—yet giving an AI agent unchecked write access to production flags is unsafe.
2. **Permanent Flag Debt (Track 04):** After a flag is rolled back or retired, dead code branches and orphan flags linger forever, and naive coding agents burn thousands of context tokens dumping raw Flagsmith JSON.

---

## The Unified Architecture

### 1. Track 02 — *TRIPWIRE Guard* (Autonomous Release Guardrail Agent)
* **Real Flagsmith SDK Evaluation:** Every `POST /api/checkout` request evaluates live flags (`dynamic_pricing_v2`, `ai_fraud_check`, `express_checkout`) via `flagsmith-nodejs`.
* **Real Per-Flag Error Correlation:** Live telemetry computes the actual HTTP 500 error-rate delta between requests with each flag `ON` vs `OFF`.
* **Gemini + Official Flagsmith MCP (`https://mcp.flagsmith.com`):** When 500s breach 35%, the Gemini agent (`@google/genai` Interactions API) calls live **Flagsmith MCP** tools (`list_project_features`, `get_feature_health_events`, 54 tools discovered) plus **Flagsmith v2 Feature Version History**.
* **Human-in-the-Loop Rollback Gate + Auto-Verification:** The agent stages a surgical rollback (`AWAITING_APPROVAL`) instead of mutating production blindly. One click executes the live Flagsmith v2 version publish, automatically verifies the next 10 requests (`VERIFYING` → `VERIFIED_HEALTHY`), estimates protected orders/revenue, and exports a **1-Click Markdown Post-Mortem**.

### 2. Track 04 — *FlagReaper* (`skills/flagsmith-reaper/SKILL.md`)
A spec-compliant, token-efficient Agent Skill that finishes the lifecycle once a flag is rolled back or retired:
* **4-Way Codebase + Flagsmith Audit** (`skills/flagsmith-reaper/scripts/audit-flags.mjs`): Detects `KILLED_IN_CODE`, `ORPHAN_IN_FLAGSMITH`, `GHOST_IN_CODE`, and `ACTIVE_IN_CODE` flags with exact `file:line` references.
* **Measured 91.9% Token Reduction** (`skills/flagsmith-reaper/scripts/benchmark-tokens.mjs`):
  | Approach | Output Size | Est. Tokens | Reduction |
  | :--- | ---: | ---: | ---: |
  | Naive raw Flagsmith JSON dump | 6,738 chars | ~1,685 tokens | — |
  | **FlagReaper compact audit** | **543 chars** | **~136 tokens** | **91.9% fewer tokens** |
* **Flagsmith CLI v2 + Guarded Archive & PR Chain** (`skills/flagsmith-reaper/scripts/archive-flag.mjs`, `reap-and-pr.mjs`): Prefers official `@flagsmith/cli` v2 (`flagsmith feature list --json`, `flagsmith feature update <name> --archive`) with non-destructive `PATCH { is_archived: true }` fallback, blocks archiving any flag still referenced in application code, and chains `git` + `npm test` + `gh pr create`.

---

## Quick Start

### 1. Install dependencies
```bash
npm install
npm run install:all
```

### 2. Configure environment variables
Copy `.env.example` to `.env` and add your keys:
```bash
cp .env.example .env
```
* `FLAGSMITH_ENVIRONMENT_KEY` — Server-side SDK key from Flagsmith (*Settings → Keys*).
* `FLAGSMITH_ORGANISATION_API_KEY` — Organisation API key (*Organisation Settings → API Keys*) for Flagsmith MCP (`https://mcp.flagsmith.com`), v2 Version History, and approved rollbacks.
* `GEMINI_API_KEY` — Google AI Studio API key.
* `GEMINI_MODEL` — e.g. `gemini-3.5-flash-lite` or `gemini-4-hydrogen`.

### 3. Run Track 02 (*FlagWatchdog* Console)
```bash
npm run dev
```
* Guardrail Console UI: `http://localhost:5173`
* Express API & Checkout Service: `http://localhost:4000`

### 4. Run Track 04 (*FlagReaper* Skill Scripts)
```bash
# Compact LLM-ready audit (92% fewer tokens)
node skills/flagsmith-reaper/scripts/audit-flags.mjs --compact

# Reproduce the live token-efficiency benchmark
node skills/flagsmith-reaper/scripts/benchmark-tokens.mjs

# Verify the production safety gate (blocks archiving a flag still in code)
node skills/flagsmith-reaper/scripts/archive-flag.mjs --flag dynamic_pricing_v2
```

## License
MIT — see [LICENSE](./LICENSE).
