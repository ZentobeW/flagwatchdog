import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  clearTelemetry,
  getTelemetrySummary,
  recordTelemetryEvent,
} from '../server/dist/telemetry.js';
import { scanCodebaseForFlags } from '../skills/flagsmith-reaper/scripts/audit-flags.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('always-ON flag returns comparable=false and errorRateDelta=null', () => {
  clearTelemetry();

  // 4 healthy baseline requests: ai_fraud_check=ON, dynamic_pricing_v2=OFF
  for (let i = 0; i < 4; i++) {
    recordTelemetryEvent({
      id: `ok-${i}`,
      timestamp: new Date().toISOString(),
      route: 'POST /api/checkout',
      userId: `u_${i}`,
      status: 200,
      latencyMs: 40,
      flags: { ai_fraud_check: true, dynamic_pricing_v2: false },
    });
  }

  // 4 failing requests: ai_fraud_check=ON, dynamic_pricing_v2=ON
  for (let i = 0; i < 4; i++) {
    recordTelemetryEvent({
      id: `err-${i}`,
      timestamp: new Date().toISOString(),
      route: 'POST /api/checkout',
      userId: `u_err_${i}`,
      status: 500,
      latencyMs: 55,
      flags: { ai_fraud_check: true, dynamic_pricing_v2: true },
      error: "TypeError: Cannot read properties of undefined [flag=dynamic_pricing_v2]",
    });
  }

  const summary = getTelemetrySummary(20);
  const alwaysOn = summary.correlations.find((c) => c.flagName === 'ai_fraud_check');
  const guilty = summary.correlations.find((c) => c.flagName === 'dynamic_pricing_v2');

  assert.ok(alwaysOn, 'ai_fraud_check correlation should exist');
  assert.equal(alwaysOn.comparable, false);
  assert.equal(alwaysOn.errorRateDelta, null);

  assert.ok(guilty, 'dynamic_pricing_v2 correlation should exist');
  assert.equal(guilty.comparable, true);
  assert.equal(guilty.errorRateDelta, 100);
});

test('FlagReaper codebase scanner avoids mjs ghost flag and UI label false positives', () => {
  const known = new Set([
    'dynamic_pricing_v2',
    'ai_fraud_check',
    'express_checkout',
    'show_demo_button',
  ]);
  const { refsByFlag, detectedGhostCandidates } = scanCodebaseForFlags(REPO_ROOT, known);

  assert.equal(detectedGhostCandidates.has('mjs'), false, 'Should never detect filename .mjs as ghost flag');
  assert.equal(
    (refsByFlag.get('show_demo_button') || []).length,
    0,
    'Dashboard UI button label for show_demo_button must not count as app code usage'
  );
  assert.ok(
    (refsByFlag.get('dynamic_pricing_v2') || []).some((r) => r.startsWith('server/src/checkoutApp.ts')),
    'Should detect dynamic_pricing_v2 in server/src/checkoutApp.ts'
  );
});
