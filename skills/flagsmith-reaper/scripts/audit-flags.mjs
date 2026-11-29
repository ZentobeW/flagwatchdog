#!/usr/bin/env node
/**
 * Token-efficient Flagsmith + Codebase Audit Script
 * Cross-references live Flagsmith flags against repository source files
 * and outputs compact, LLM-ready JSON (85-95% smaller than raw API/CLI dumps).
 */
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

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'build', 'coverage', 'skills']);
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py']);

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (CODE_EXTS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function scanCodebaseForFlags(knownFlagNames) {
  const files = walkFiles(ROOT);
  const refsByFlag = new Map();
  const detectedGhostCandidates = new Set();

  const patterns = [
    /isFeatureEnabled\(\s*['"]([a-zA-Z0-9_-]+)['"]\s*\)/g,
    /getFeatureValue\(\s*['"]([a-zA-Z0-9_-]+)['"]\s*\)/g,
    /flags\.([a-z][a-z0-9_]{2,})\b/g,
  ];

  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);

    lines.forEach((line, idx) => {
      for (const name of knownFlagNames) {
        if (line.includes(name)) {
          if (!refsByFlag.has(name)) refsByFlag.set(name, []);
          const arr = refsByFlag.get(name);
          if (arr.length < 8) arr.push(`${rel}:${idx + 1}`);
        }
      }

      for (const re of patterns) {
        re.lastIndex = 0;
        let match;
        while ((match = re.exec(line)) !== null) {
          const candidate = match[1];
          if (
            candidate &&
            !['length', 'map', 'filter', 'find', 'forEach', 'entries', 'keys', 'values'].includes(
              candidate
            )
          ) {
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

async function fetchLiveFlags(env) {
  const orgKey = env.FLAGSMITH_ORGANISATION_API_KEY;
  const envKey = env.FLAGSMITH_ENVIRONMENT_KEY || '';
  const base = (env.FLAGSMITH_ADMIN_API_URL || 'https://api.flagsmith.com/api/v1/').replace(
    /\/$/,
    ''
  );
  if (!orgKey) {
    throw new Error('FLAGSMITH_ORGANISATION_API_KEY is required in .env or environment.');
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
    fetch(`${base}/environments/${encodeURIComponent(targetEnv.api_key)}/featurestates/?page_size=100`, {
      headers,
    }),
  ]);
  const featRaw = await featRes.json();
  const stateRaw = await stateRes.json();
  const features = Array.isArray(featRaw) ? featRaw : featRaw.results || [];
  const states = (stateRaw.results || []).filter((s) => !s.feature_segment && !s.identity);

  const nameById = new Map(features.map((f) => [f.id, f.name]));
  const flags = states
    .map((s) => {
      const fid = typeof s.feature === 'number' ? s.feature : s.feature?.id;
      const name = (typeof s.feature === 'object' ? s.feature?.name : null) || nameById.get(fid);
      if (!name) return null;
      return {
        id: fid,
        name,
        enabled: Boolean(s.enabled),
        updated: (s.updated_at || '').slice(0, 10),
      };
    })
    .filter(Boolean);

  return {
    project: project.name,
    environment: targetEnv.name,
    flags,
    rawBytes: JSON.stringify(featRaw).length + JSON.stringify(stateRaw).length,
  };
}

async function main() {
  const env = loadEnv();
  const live = await fetchLiveFlags(env);
  const knownNames = new Set(live.flags.map((f) => f.name));
  const { refsByFlag, detectedGhostCandidates } = scanCodebaseForFlags(knownNames);

  const report = {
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
      report.orphan_in_flagsmith.push({ flag: flag.name, enabled: flag.enabled, updated: flag.updated });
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

main().catch((err) => {
  console.error(JSON.stringify({ error: err.message }));
  process.exit(1);
});
