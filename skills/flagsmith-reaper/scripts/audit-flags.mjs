#!/usr/bin/env node
/**
 * Token-efficient Flagsmith + Codebase Audit Script (Track 04)
 * - Uses official Flagsmith CLI (`flagsmith feature list --json`) when available,
 *   falling back cleanly to Flagsmith Admin API.
 * - Scans application source code (`server/src/` or `src/`) for real flag evaluations,
 *   avoiding false positives from filenames (e.g. `audit-flags.mjs`) or dashboard UI labels.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const args = new Set(process.argv.slice(2));
const compact = args.has('--compact') || !args.has('--pretty');

function loadEnv() {
  const env = { ...process.env };
  const envPath = path.join(ROOT, '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  }
  return env;
}

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'build', 'coverage', 'skills', 'client']);
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py']);
const IGNORED_IDENTIFIERS = new Set([
  'length',
  'map',
  'filter',
  'find',
  'forEach',
  'entries',
  'keys',
  'values',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'js',
  'jsx',
  'json',
  'css',
  'md',
]);

function walkAppFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkAppFiles(full, out);
    } else if (CODE_EXTS.has(path.extname(entry.name)) && !entry.name.includes('.test.')) {
      out.push(full);
    }
  }
  return out;
}

export function scanCodebaseForFlags(rootDir, knownFlagNames) {
  const files = walkAppFiles(rootDir);
  const refsByFlag = new Map();
  const detectedGhostCandidates = new Set();

  const evalPatterns = [
    /isFeatureEnabled\(\s*['"]([a-zA-Z0-9_-]+)['"]\s*\)/g,
    /getFeatureValue\(\s*['"]([a-zA-Z0-9_-]+)['"]\s*\)/g,
    /(?<![a-zA-Z0-9_-])flags\.([a-z][a-z0-9_]{2,})\b/g,
  ];

  for (const file of files) {
    const rel = path.relative(rootDir, file).replace(/\\/g, '/');
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);

    lines.forEach((line, idx) => {
      for (const name of knownFlagNames) {
        const quotedOrProp = new RegExp(`(['"\`]${name}['"\`]|\\bflags\\.${name}\\b)`);
        if (quotedOrProp.test(line)) {
          if (!refsByFlag.has(name)) refsByFlag.set(name, []);
          const arr = refsByFlag.get(name);
          if (arr.length < 8) arr.push(`${rel}:${idx + 1}`);
        }
      }

      for (const re of evalPatterns) {
        re.lastIndex = 0;
        let match;
        while ((match = re.exec(line)) !== null) {
          const candidate = match[1];
          if (candidate && !IGNORED_IDENTIFIERS.has(candidate)) {
            detectedGhostCandidates.add(candidate);
            if (!knownFlagNames.has(candidate)) {
              if (!refsByFlag.has(candidate)) refsByFlag.set(candidate, []);
              const arr = refsByFlag.get(candidate);
              if (arr.length < 8) arr.push(`${rel}:${idx + 1}`);
            }
          }
        }
      }
    });
  }

  return { refsByFlag, detectedGhostCandidates };
}

function tryFetchViaFlagsmithCli(env) {
  try {
    const cliArgs = ['feature', 'list', '--json'];
    if (env.FLAGSMITH_PROJECT_ID) cliArgs.push('--project', env.FLAGSMITH_PROJECT_ID);
    const out = execFileSync('flagsmith', cliArgs, {
      encoding: 'utf8',
      timeout: 8000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, ...env },
    }).trim();
    const parsed = JSON.parse(out);
    const list = Array.isArray(parsed) ? parsed : parsed.results || [];
    if (list.length > 0) {
      return {
        transport: 'flagsmith-cli',
        project: env.FLAGSMITH_PROJECT_ID || 'default',
        environment: 'cli-active',
        flags: list
          .filter((f) => !f.is_archived)
          .map((f) => ({
            id: f.id,
            name: f.name,
            enabled: Boolean(f.default_enabled ?? f.enabled),
            updated: (f.created_date || '').slice(0, 10),
          })),
      };
    }
  } catch {
    // Flagsmith CLI not installed or not authenticated; fall back to Admin API
  }
  return null;
}

async function fetchLiveFlags(env) {
  const cliResult = tryFetchViaFlagsmithCli(env);
  if (cliResult) return cliResult;

  const orgKey = env.FLAGSMITH_ORGANISATION_API_KEY;
  const envKey = env.FLAGSMITH_ENVIRONMENT_KEY || '';
  const base = (env.FLAGSMITH_ADMIN_API_URL || 'https://api.flagsmith.com/api/v1/').replace(
    /\/$/,
    ''
  );
  if (!orgKey) {
    throw new Error('FLAGSMITH_ORGANISATION_API_KEY is required (or authenticate @flagsmith/cli).');
  }

  const headers = { Authorization: `Api-Key ${orgKey}`, Accept: 'application/json' };
  const projRes = await fetch(`${base}/projects/`, { headers });
  if (!projRes.ok) throw new Error(`Flagsmith /projects/ failed (${projRes.status})`);
  const projRaw = await projRes.json();
  const projects = Array.isArray(projRaw) ? projRaw : projRaw.results || [];
  const project = env.FLAGSMITH_PROJECT_ID
    ? projects.find((p) => String(p.id) === env.FLAGSMITH_PROJECT_ID) || projects[0]
    : projects[0];
  if (!project) throw new Error('No Flagsmith projects found.');

  const envRes = await fetch(`${base}/environments/?project=${project.id}`, { headers });
  const envRaw = await envRes.json();
  const envs = Array.isArray(envRaw) ? envRaw : envRaw.results || [];
  const targetEnv =
    envs.find((e) => e.api_key === envKey) || envs.find((e) => /dev/i.test(e.name)) || envs[0];
  if (!targetEnv) throw new Error('No Flagsmith environments found.');

  const [featRes, stateRes] = await Promise.all([
    fetch(`${base}/projects/${project.id}/features/?page_size=100`, { headers }),
    fetch(
      `${base}/environments/${encodeURIComponent(targetEnv.api_key)}/featurestates/?page_size=100`,
      { headers }
    ),
  ]);
  const featRaw = await featRes.json();
  const stateRaw = await stateRes.json();
  const features = (Array.isArray(featRaw) ? featRaw : featRaw.results || []).filter(
    (f) => !f.is_archived
  );
  const states = (stateRaw.results || []).filter((s) => !s.feature_segment && !s.identity);

  const nameById = new Map(features.map((f) => [f.id, f.name]));
  const flags = states
    .map((s) => {
      const fid = typeof s.feature === 'number' ? s.feature : s.feature?.id;
      const name = (typeof s.feature === 'object' ? s.feature?.name : null) || nameById.get(fid);
      if (!name || !nameById.has(fid)) return null;
      return {
        id: fid,
        name,
        enabled: Boolean(s.enabled),
        updated: (s.updated_at || '').slice(0, 10),
      };
    })
    .filter(Boolean);

  return {
    transport: 'flagsmith-api',
    project: project.name,
    environment: targetEnv.name,
    flags,
  };
}

async function main() {
  const env = loadEnv();
  const live = await fetchLiveFlags(env);
  const knownNames = new Set(live.flags.map((f) => f.name));
  const { refsByFlag, detectedGhostCandidates } = scanCodebaseForFlags(ROOT, knownNames);

  const report = {
    transport: live.transport,
    project: live.project,
    env: live.environment,
    killed_in_code: [],
    orphan_in_flagsmith: [],
    ghost_in_code: [],
    active_in_code: [],
  };

  for (const flag of live.flags) {
    const refs = refsByFlag.get(flag.name) || [];
    if (refs.length === 0) {
      report.orphan_in_flagsmith.push({
        flag: flag.name,
        enabled: flag.enabled,
        updated: flag.updated,
      });
    } else if (!flag.enabled) {
      report.killed_in_code.push({ flag: flag.name, refs });
    } else {
      report.active_in_code.push({ flag: flag.name, refs: refs.length });
    }
  }

  for (const candidate of detectedGhostCandidates) {
    if (!knownNames.has(candidate)) {
      report.ghost_in_code.push({ flag: candidate, refs: refsByFlag.get(candidate) || [] });
    }
  }

  console.log(compact ? JSON.stringify(report) : JSON.stringify(report, null, 2));
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

if (isDirectRun) {
  main().catch((err) => {
    console.error(JSON.stringify({ error: err.message }));
    process.exit(1);
  });
}
