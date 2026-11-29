---
name: flagsmith-reaper
description: Token-efficient Flagsmith flag lifecycle & debt-reaper skill. Audits Flagsmith flags against a codebase (finding killed, orphan, and ghost flags with 85-95% fewer tokens than raw CLI/API dumps), enforces human approval & production safety gates, removes dead flag branches safely, verifies tests/builds, and only archives flags in Flagsmith after code cleanup is merged.
---

# FlagSmith Reaper — Zero-Debt Flag Lifecycle Skill

Use this skill whenever a user asks to audit feature flags, clean up stale or rolled-back Flagsmith flags, detect orphan/ghost flags, or safely archive flags after an incident rollback (such as a FlagWatchdog rollback).

## Core Principles
1. **Token Efficiency First:** Never dump raw Flagsmith CLI/API JSON into the conversation context. Always run the bundled deterministic scripts with `--compact` so only minimal, pre-joined fields enter context.
2. **Production Safety Gate (Mandatory):** Never modify code or mutate Flagsmith without presenting a concise dry-run plan and receiving explicit human confirmation.
3. **Never Archive Before Code Cleanup:** Never delete or archive a flag in Flagsmith while live code still references it—always clean code → verify build/tests → merge PR → archive flag.

---

## 4-Phase Workflow

### Phase 1 — Token-Efficient Audit (Read-Only)
Run the bundled audit script (auto-discovers Flagsmith project/environment from `.env` or Flagsmith CLI config and cross-references the repository):

```bash
node skills/flagsmith-reaper/scripts/audit-flags.mjs --compact
```

Interpret the 4 categories returned:
- `KILLED_IN_CODE`: Disabled in Flagsmith but still referenced in code (prime candidate for dead-branch removal, e.g. after an incident rollback).
- `ORPHAN_IN_FLAGSMITH`: Exists in Flagsmith with zero code references (safe to propose archiving).
- `GHOST_IN_CODE`: Referenced in code (`flags.<name>` or `isFeatureEnabled('<name>')`) but missing from Flagsmith (bug risk: silently falling back to defaults).
- `ACTIVE_IN_CODE`: Enabled and actively used in code (leave untouched unless 100% permanent rollout is requested).

To prove token savings to the user or in CI, run:
```bash
node skills/flagsmith-reaper/scripts/benchmark-tokens.mjs
```

### Phase 2 — Plan & Human Approval Gate (STOP HERE)
Present a compact table to the user containing:
- Flag name, category, and exact `file:line` references.
- Proposed action (`remove dead branch`, `archive orphan flag`, or `create missing flag`).
- Risk level (`LOW` for dev/orphan, `HIGH` for production code removal).

**Hard Stop:** Ask the user to confirm which flag(s) to reap before editing any file or calling Flagsmith write APIs.

### Phase 3 — Clean Code & Verify Build
For each approved `KILLED_IN_CODE` flag:
1. Remove only the unreachable branch guarded by the disabled flag, preserving the safe fallback path.
2. Run the project's build and test suite (`npm run build` / `npm test`).
3. If build or tests fail, revert the edit immediately and report the failure.
4. Create a clean git branch (`chore/reap-flag-<name>`) and stage/commit the cleanup diff for PR review.

### Phase 4 — Post-Merge Flagsmith Cleanup (Guarded)
**Only after** the cleanup commit/PR is merged (or for confirmed `ORPHAN_IN_FLAGSMITH` flags with 0 code refs), run the guarded archive script:

```bash
# Always preview first (dry-run is the default)
node skills/flagsmith-reaper/scripts/archive-flag.mjs --flag <flag_name>

# Execute only after explicit user confirmation + merge reference
node skills/flagsmith-reaper/scripts/archive-flag.mjs --flag <flag_name> --apply --confirm-merged-pr <commit-or-pr-url>
```

The script refuses to execute `--apply` if:
- `--confirm-merged-pr` is missing, OR
- The flag still has active references in the codebase (unless `--force` is explicitly approved by the human operator).
