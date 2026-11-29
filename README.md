# FlagWatchdog — Autonomous Release Safety & Rollback Guardrail Agent

Built for **Toggle Wars: The Flagsmith Experimentation Hackathon (Track 02 — AI Agents and Feature Flags)**.

## The Problem
Feature flags let teams ship fast, but when a bad flag rollout triggers a production error spike, engineers waste critical minutes hunting through logs and dashboards to figure out *which* flag broke the app. At the same time, giving an AI agent unchecked permission to mutate production flags is dangerous.

## The Solution
**FlagWatchdog** pairs a real Flagsmith-gated Checkout service with a **Gemini 4 Hydrogen** incident-response agent kept on a strict **Human-in-the-Loop approval leash**:

1. **Real Flagsmith SDK Evaluation:** Every `POST /api/checkout` request evaluates live flags (`dynamic_pricing_v2`, `ai_fraud_check`, `express_checkout`) via `flagsmith-nodejs`.
2. **Real Per-Flag Error Correlation:** Live telemetry computes the actual HTTP 500 error-rate delta between requests with each flag `ON` vs `OFF`.
3. **Autonomous Gemini Investigation:** When the 500 rate breaches 35%, the Gemini agent (`@google/genai` Interactions API) calls structured tools to inspect telemetry, current Flagsmith states, and Flagsmith Audit Logs.
4. **Human-in-the-Loop Rollback Gate:** The agent cannot silently mutate production. It stages a surgical rollback (`AWAITING_APPROVAL`) with confidence score and evidence. One click from the operator executes the real Flagsmith Admin API `PATCH` and brings error rates back to 0%.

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
* `FLAGSMITH_ORGANISATION_API_KEY` — Organisation API key (*Organisation Settings → API Keys*) for Audit Logs & approved rollbacks.
* `GEMINI_API_KEY` — API key from Google AI Studio.

*(Works out-of-the-box in clearly badged Local Sandbox / Heuristic mode even before keys are added, and switches automatically to LIVE Flagsmith + Gemini 4 Hydrogen once `.env` is configured.)*

### 3. Run the full stack
```bash
npm run dev
```
* Guardrail Console UI: `http://localhost:5173`
* Express API & Checkout Service: `http://localhost:4000`

## Demo Flow (90 Seconds)
1. Click **Start Checkout Traffic** — watch healthy 200 OK traffic flow at 0% error rate.
2. Enable **`dynamic_pricing_v2`** (either in the console or directly in the Flagsmith dashboard) — real HTTP 500s spike immediately.
3. Watch **FlagWatchdog** auto-trigger, call its telemetry + Flagsmith tools, correlate the `+85%` error delta, and pause at **Human Approval Required**.
4. Click **Approve Surgical Rollback** — Flagsmith disables `dynamic_pricing_v2`, the Audit Log records the rollback, and error rates drop straight back to `0%`.
