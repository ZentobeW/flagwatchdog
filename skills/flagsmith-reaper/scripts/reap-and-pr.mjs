#!/usr/bin/env node
/**
 * Track 04 — Guarded Branch, Test & PR Opening Helper
 * Chains `git`, `npm test`, `npm run build`, and `gh pr create` after dead-code removal.
 * Defaults to `--dry-run`; pass `--apply` only after explicit human approval.
 */
import { execFileSync } from 'node:child_process';

const argv = process.argv.slice(2);
const idx = argv.indexOf('--flag');
const flagName = idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : null;
const apply = argv.includes('--apply');

if (!flagName || !/^[a-zA-Z0-9_-]+$/.test(flagName)) {
  console.error('Usage: node reap-and-pr.mjs --flag <flag_name> [--apply]');
  process.exit(1);
}

const branch = `chore/reap-flag-${flagName}`;
const prTitle = `chore(flags): remove stale Flagsmith flag ${flagName}`;
const prBody = [
  `## Flag Cleanup: \`${flagName}\``,
  '- Removed unreachable feature-flag branch verified by FlagReaper audit.',
  '- Verified `npm test` and `npm run build` pass cleanly.',
  '- **Post-merge step:** Archive the flag in Flagsmith via `flagsmith feature update ' +
    flagName +
    ' --archive` (or `archive-flag.mjs --flag ' +
    flagName +
    ' --apply --confirm-merged-pr <PR_URL>`).',
].join('\n');

if (!apply) {
  console.log(
    JSON.stringify({
      ok: true,
      mode: 'DRY_RUN',
      flag: flagName,
      plannedCommands: [
        `git checkout -b ${branch}`,
        'npm test',
        'npm run build',
        `git add -A && git commit -m "${prTitle}"`,
        `git push -u origin ${branch}`,
        `gh pr create --title "${prTitle}" --body "..."`,
      ],
    })
  );
  process.exit(0);
}

function run(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: 'pipe' }).trim();
}

try {
  run('git', ['checkout', '-b', branch]);
  run('npm', ['test']);
  run('npm', ['run', 'build']);
  run('git', ['add', '-A']);
  run('git', ['commit', '-m', prTitle]);
  run('git', ['push', '-u', 'origin', branch]);
  const prUrl = run('gh', ['pr', 'create', '--title', prTitle, '--body', prBody]);
  console.log(JSON.stringify({ ok: true, branch, prUrl }));
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      error: err instanceof Error ? err.message : 'PR workflow failed',
    })
  );
  process.exit(1);
}
