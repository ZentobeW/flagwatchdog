#!/usr/bin/env node
/**
 * Token Efficiency Benchmark for FlagSmith Reaper (Track 04)
 * Compares raw Flagsmith API payload size vs. FlagReaper compact audit output.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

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

const estimateTokens = (text) => Math.ceil(text.length / 4);

async function main() {
  const env = loadEnv();
  const orgKey = env.FLAGSMITH_ORGANISATION_API_KEY;
  const base = (env.FLAGSMITH_ADMIN_API_URL || 'https://api.flagsmith.com/api/v1/').replace(
    /\/$/,
    ''
  );
  if (!orgKey) throw new Error('FLAGSMITH_ORGANISATION_API_KEY missing in .env');

  const headers = { Authorization: `Api-Key ${orgKey}`, Accept: 'application/json' };
  const projRaw = await fetch(`${base}/projects/`, { headers }).then((r) => r.text());
  const projects = JSON.parse(projRaw);
  const project = Array.isArray(projects) ? projects[0] : projects.results[0];

  const envRaw = await fetch(`${base}/environments/?project=${project.id}`, { headers }).then((r) =>
    r.text()
  );
  const envs = JSON.parse(envRaw).results || JSON.parse(envRaw);
  const devEnv = envs.find((e) => /dev/i.test(e.name)) || envs[0];

  const [featuresRaw, statesRaw] = await Promise.all([
    fetch(`${base}/projects/${project.id}/features/?page_size=100`, { headers }).then((r) =>
      r.text()
    ),
    fetch(
      `${base}/environments/${encodeURIComponent(devEnv.api_key)}/featurestates/?page_size=100`,
      { headers }
    ).then((r) => r.text()),
  ]);

  const naivePayload = `${projRaw}\n${envRaw}\n${featuresRaw}\n${statesRaw}`;
  const skillOutput = execFileSync(
    process.execPath,
    [path.join(ROOT, 'skills/flagsmith-reaper/scripts/audit-flags.mjs'), '--compact'],
    { encoding: 'utf8' }
  ).trim();

  const naiveTokens = estimateTokens(naivePayload);
  const skillTokens = estimateTokens(skillOutput);
  const savingsPct = Number((((naiveTokens - skillTokens) / naiveTokens) * 100).toFixed(1));

  console.log('\n=== FlagSmith Reaper — Token Efficiency Benchmark ===');
  console.log(`Naive raw Flagsmith JSON:   ${naivePayload.length} chars (~${naiveTokens} tokens)`);
  console.log(`FlagReaper compact audit:   ${skillOutput.length} chars (~${skillTokens} tokens)`);
  console.log(`Token reduction:            ${savingsPct}% fewer tokens\n`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
