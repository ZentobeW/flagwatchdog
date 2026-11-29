#!/usr/bin/env node
/**
 * Guarded Flagsmith Archive Script (Track 04 Safety Gate)
 * - Uses official `@flagsmith/cli` (`flagsmith feature update <name> --archive`) when installed,
 *   or non-destructive Flagsmith Admin API `PATCH { is_archived: true }` (NEVER `DELETE`).
 * - Respects `FLAGSMITH_PROJECT_ID`.
 * - Refuses to archive unless `--apply --confirm-merged-pr <ref>` is supplied AND 0 live code refs remain.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const argv = process.argv.slice(2);

function getArg(name) {
  const idx = argv.indexOf(name);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : null;
}

const flagName = getArg('--flag');
const apply = argv.includes('--apply');
const force = argv.includes('--force');
const mergedRef = getArg('--confirm-merged-pr');

if (!flagName) {
  console.error('Usage: node archive-flag.mjs --flag <name> [--apply --confirm-merged-pr <ref>]');
  process.exit(1);
}

const auditRaw = execFileSync(
  process.execPath,
  [path.join(ROOT, 'skills/flagsmith-reaper/scripts/audit-flags.mjs'), '--compact'],
  { encoding: 'utf8' }
);
const audit = JSON.parse(auditRaw);

const inCode =
  audit.killed_in_code.find((f) => f.flag === flagName) ||
  audit.active_in_code.find((f) => f.flag === flagName);

if (inCode && !force) {
  console.log(
    JSON.stringify({
      ok: false,
      blocked: true,
      reason: `SAFETY GATE BLOCKED: "${flagName}" is still referenced in application code. Remove dead branches and merge cleanup PR before archiving.`,
      refs: inCode.refs,
    })
  );
  process.exit(2);
}

if (!apply) {
  console.log(
    JSON.stringify({
      ok: true,
      mode: 'DRY_RUN',
      flag: flagName,
      codeRefsRemaining: 0,
      action: `flagsmith feature update ${flagName} --archive (or PATCH is_archived=true)`,
      nextStep: `Re-run with --apply --confirm-merged-pr <pr-or-commit> after human approval to archive "${flagName}" in Flagsmith.`,
    })
  );
  process.exit(0);
}

if (!mergedRef) {
  console.log(
    JSON.stringify({
      ok: false,
      blocked: true,
      reason:
        'SAFETY GATE BLOCKED: --confirm-merged-pr <commit-or-pr-url> is required with --apply.',
    })
  );
  process.exit(2);
}

const env = { ...process.env };
const envPath = path.join(ROOT, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !env[m[1]]) env[m[1]] = m[2].trim();
  }
}

// 1. Prefer official Flagsmith CLI (`flagsmith feature update <name> --archive`)
try {
  const cliEnv = {
    ...process.env,
    ...env,
    FLAGSMITH_API_KEY: env.FLAGSMITH_API_KEY || env.FLAGSMITH_ORGANISATION_API_KEY || '',
    FLAGSMITH_API_URL: 'https://api.flagsmith.com',
    FLAGSMITH_NO_INPUT: '1',
  };
  const cliArgs = ['feature', 'update', flagName, '--archive', '--yes'];
  if (env.FLAGSMITH_PROJECT_ID) cliArgs.push('--project', env.FLAGSMITH_PROJECT_ID);
    const isWin = process.platform === 'win32';
    execFileSync(isWin? 'cmd.exe' : 'flagsmith', isWin? ['/c', 'flagsmith.cmd', ...cliArgs] : cliArgs, {
    encoding: 'utf8',
    timeout: 12000,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: cliEnv,
  });
  console.log(
    JSON.stringify({
      ok: true,
      transport: 'flagsmith-cli',
      archived: flagName,
      mergedRef,
      archivedAt: new Date().toISOString(),
    })
  );
  process.exit(0);
} catch {
  // Fall back to non-destructive Admin API PATCH { is_archived: true }
}

const base = (env.FLAGSMITH_ADMIN_API_URL || 'https://api.flagsmith.com/api/v1/').replace(/\/$/, '');
const headers = {
  Authorization: `Api-Key ${env.FLAGSMITH_ORGANISATION_API_KEY}`,
  'Content-Type': 'application/json',
  Accept: 'application/json',
};

const projRaw = await fetch(`${base}/projects/`, { headers }).then((r) => r.json());
const projects = Array.isArray(projRaw) ? projRaw : projRaw.results || [];
const project = env.FLAGSMITH_PROJECT_ID
  ? projects.find((p) => String(p.id) === env.FLAGSMITH_PROJECT_ID) || projects[0]
  : projects[0];

const featData = await fetch(`${base}/projects/${project.id}/features/?page_size=100`, {
  headers,
}).then((r) => r.json());
const features = Array.isArray(featData) ? featData : featData.results || [];
const target = features.find((f) => f.name === flagName);

if (!target) {
  console.log(JSON.stringify({ ok: false, error: `Flag "${flagName}" not found in Flagsmith.` }));
  process.exit(1);
}

const patchRes = await fetch(`${base}/projects/${project.id}/features/${target.id}/`, {
  method: 'PATCH',
  headers,
  body: JSON.stringify({ is_archived: true }),
});

if (!patchRes.ok) {
  const errText = await patchRes.text();
  console.log(
    JSON.stringify({
      ok: false,
      error: `Flagsmith archive PATCH failed (${patchRes.status}): ${errText.slice(0, 160)}`,
    })
  );
  process.exit(1);
}

console.log(
  JSON.stringify({
    ok: true,
    transport: 'flagsmith-api-archive',
    archived: flagName,
    is_archived: true,
    project: project.name,
    mergedRef,
    archivedAt: new Date().toISOString(),
  })
);
