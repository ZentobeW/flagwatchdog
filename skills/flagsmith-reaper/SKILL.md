---
name: flagsmith-reaper
description: Token-efficient Flagsmith CLI flag lifecycle & debt-reaper skill. Chains `@flagsmith/cli` v2 (`flagsmith feature list --json`, `flagsmith feature update --archive`), `git`, `gh`, and `npm test` to audit killed/orphan/ghost flags with ~90%+ fewer tokens, remove dead branches safely, open a cleanup PR, and archive flags non-destructively only after merge.
---

# FlagSmith Reaper — Zero-Debt Flag Lifecycle Skill (Track 04)

Use this skill whenever a user asks to audit Flagsmith flags, clean up rolled-back or stale flags, detect orphan/ghost flags, open a cleanup PR, or safely archive flags after an incident rollback.

## Prerequisites & CLI Integration
- Official Flagsmith CLI v2: `npm install -g @flagsmith/cli` (`flagsmith feature list --json`, `flagsmith feature update <flag> --archive`).
- `git` + GitHub CLI (`gh pr create`) for opening cleanup PRs.
- All bundled scripts automatically use `flagsmith` CLI first and fall back to Flagsmith Admin API if the CLI binary is unavailable.

## Core Rules
1. **Token Efficiency First:** Never dump raw `flagsmith feature list --json` output directly into LLM context. Always filter via `--jq` or run `audit-flags.mjs --compact` (~90%+ token reduction).
2. **Human Safety Gate (Mandatory):** Present a compact dry-run plan and wait for explicit human approval before editing files, creating PRs, or archiving flags.
3. **Non-Destructive Archiving Only After Merge:** Never permanently delete flags and never archive a flag while live application code still references it.

---

## 4-Phase Workflow

### Phase 1 — Token-Efficient Audit (Read-Only)
Run the bundled audit script (prefers `flagsmith feature list --json` and scans application code while ignoring UI labels & filenames):

```bash
node skills/flagsmith-reaper/scripts/audit-flags.mjs --compact
```

Or directly via `@flagsmith/cli` v2 with `--jq` projection:
```bash
flagsmith feature list --json --jq '[.[] | select(.is_archived == false) | {id, name, enabled: .default_enabled}]'
```

Benchmark exact token savings vs. raw Flagsmith JSON:
```bash
node skills/flagsmith-reaper/scripts/benchmark-tokens.mjs
```

### Phase 2 — Plan & Human Approval Gate (STOP HERE)
Present a concise table of `KILLED_IN_CODE`, `ORPHAN_IN_FLAGSMITH`, and `GHOST_IN_CODE` flags with exact `file:line` locations and risk level. **Stop and ask the human which flag(s) to reap.**

### Phase 3 — Clean Dead Branch, Run Tests & Open Cleanup PR
1. Remove the unreachable branch for the approved `KILLED_IN_CODE` flag while keeping the safe fallback intact.
2. Preview the branch/test/PR plan (`--dry-run` default), then execute after confirmation:
```bash
# Dry-run preview
node skills/flagsmith-reaper/scripts/reap-and-pr.mjs --flag <flag_name>

# Run git branch + npm test + npm run build + gh pr create
node skills/flagsmith-reaper/scripts/reap-and-pr.mjs --flag <flag_name> --apply
```

### Phase 4 — Post-Merge Non-Destructive Archive (Guarded)
Only after the cleanup PR is merged (or for confirmed `ORPHAN_IN_FLAGSMITH` flags with 0 code refs), run:

```bash
# Always preview safety gate first (blocks if any code references remain)
node skills/flagsmith-reaper/scripts/archive-flag.mjs --flag <flag_name>

# Archives non-destructively via `flagsmith feature update <flag> --archive` (or PATCH is_archived=true)
node skills/flagsmith-reaper/scripts/archive-flag.mjs --flag <flag_name> --apply --confirm-merged-pr <pr-url-or-sha>
```
