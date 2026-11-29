#!/usr/bin/env node
/**
 * Guarded Flagsmith Archive Script (Track 04 Safety Gate)
 * Refuses to delete/archive a flag in Flagsmith unless:
 *   1. --apply is explicitly passed (defaults to safe --dry-run)
 *   2. --confirm-merged-pr <ref> is supplied
 *   3. Zero live code references remain (unless --force is explicitly passed)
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
      reason: `SAFETY GATE BLOCKED: "${flagName}" is still referenced in codebase. Remove code references and merge PR before archiving.`,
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
      reason: 'SAFETY GATE BLOCKED: --confirm-merged-pr <commit-or-pr-url> is required with --apply.',
    })
  );
  process.exit(2);
}

// Load .env and execute safe Flagsmith archive (DELETE /projects/{id}/features/{featureId}/)
const env = { ...process.env };
const envPath = path.join(ROOT, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !env[m[1]]) env[m[1]] = m[2].trim();
  }
}

const base = (env.FLAGSMITH_ADMIN_API_URL || 'https://api.flagsmith.com/api/v1/').replace(/\/$/, '');
const headers = { Authorization: `Api-Key ${env.FLAGSMITH_ORGANISATION_API_KEY}`, Accept: 'application/json' };

const projects = await fetch(`${base}/projects/`, { headers }).then((r) => r.json());
const project = Array.isArray(projects) ? projects[0] : projects.results[0];
const featData = await fetch(`${base}/projects/${project.id}/features/?page_size=100`, { headers }).then((r) => r.json());
const features = Array.isArray(featData) ? featData : featData.results || [];
const target = features.find((f) => f.name === flagName);

if (!target) {
  console.log(JSON.stringify({ ok: false, error: `Flag "${flagName}" not found in Flagsmith.` }));
  process.exit(1);
}

const delRes = await fetch(`${base}/projects/${project.id}/features/${target.id}/`, {
  method: 'DELETE',
  headers,
});

if (!delRes.ok) {
  console.log(JSON.stringify({ ok: false, error: `Flagsmith DELETE failed (${delRes.status})` }));
  process.exit(1);
}

console.log(
  JSON.stringify({
    ok: true,
    archived: flagName,
    project: project.name,
    mergedRef,
    archivedAt: new Date().toISOString(),
  })
);
