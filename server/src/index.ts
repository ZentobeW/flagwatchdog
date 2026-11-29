import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import cors from 'cors';
import express from 'express';
import { executeCheckout } from './checkoutApp.js';
import { config, getIntegrationStatus } from './config.js';
import { getRecentAuditLogs, listFlagStates, setFlagEnabled } from './flagsmith.js';
import { getMcpStatus, initFlagsmithMcp } from './flagsmithMcp.js';
import {
  clearTelemetry,
  getEventsSince,
  getTelemetrySummary,
  notifyStateChange,
  subscribeTelemetry,
} from './telemetry.js';
import {
  approveIncidentRollback,
  evaluatePostRollbackVerification,
  getActiveIncident,
  getLastRollbackTimestampMs,
  listIncidents,
  rejectIncidentRollback,
  runWatchdogInvestigation,
} from './watchdogAgent.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const app = express();
app.use(cors());
app.use(express.json());

// Traffic generator state
let trafficInterval: NodeJS.Timeout | null = null;
let autoWatchdogEnabled = true;

async function buildSnapshot() {
  const [flags, auditLogs] = await Promise.all([listFlagStates(), getRecentAuditLogs(10)]);
  return {
    integration: getIntegrationStatus(),
    mcp: getMcpStatus(),
    trafficRunning: Boolean(trafficInterval),
    autoWatchdogEnabled,
    telemetry: getTelemetrySummary(60),
    flags,
    auditLogs,
    incidents: listIncidents(),
  };
}

function checkAutoTrigger() {
  evaluatePostRollbackVerification();

  if (!autoWatchdogEnabled) return;
  if (getActiveIncident()) return;

  // Only inspect fresh requests AFTER the most recent rollback so stale 500s never re-trigger
  const sinceMs = getLastRollbackTimestampMs();
  const recent = getEventsSince(sinceMs, 20);
  const errorCount = recent.filter((e) => e.status >= 500).length;
  const errorRate = recent.length > 0 ? Number(((errorCount / recent.length) * 100).toFixed(1)) : 0;

  if (recent.length >= 8 && errorRate >= 35) {
    void runWatchdogInvestigation(
      `Checkout 500 error rate spiked to ${errorRate}% (${errorCount}/${recent.length} recent requests)`
    );
  }
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, integration: getIntegrationStatus(), mcp: getMcpStatus() });
});

app.get('/api/state', async (_req, res) => {
  res.json(await buildSnapshot());
});

// Server-Sent Events stream for real-time dashboard updates
app.get('/api/stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let sending = false;
  const push = async () => {
    if (sending) return;
    sending = true;
    try {
      const snapshot = await buildSnapshot();
      res.write(`data: ${JSON.stringify(snapshot)}\n\n`);
    } finally {
      sending = false;
    }
  };

  await push();
  const unsubscribe = subscribeTelemetry(() => {
    void push();
  });

  const heartbeat = setInterval(() => {
    void push();
  }, 2000);

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

// Target Flagsmith-gated Checkout API
app.post('/api/checkout', async (req, res) => {
  const result = await executeCheckout(req.body || {});
  checkAutoTrigger();
  res.status(result.status).json(result);
});

// Traffic simulator controls
app.post('/api/traffic/start', (_req, res) => {
  if (!trafficInterval) {
    trafficInterval = setInterval(() => {
      const hasPromo = Math.random() < 0.12;
      void executeCheckout({
        userId: `shopper_${Math.floor(Math.random() * 9000 + 1000)}`,
        cartTotal: Number((Math.random() * 180 + 25).toFixed(2)),
        promoCode: hasPromo ? 'SAVE10' : undefined,
      }).then(() => {
        checkAutoTrigger();
      });
    }, 650);
    notifyStateChange();
  }
  res.json({ trafficRunning: true });
});

app.post('/api/traffic/stop', (_req, res) => {
  if (trafficInterval) {
    clearInterval(trafficInterval);
    trafficInterval = null;
    notifyStateChange();
  }
  res.json({ trafficRunning: false });
});

app.post('/api/telemetry/clear', (_req, res) => {
  clearTelemetry();
  res.json({ ok: true });
});

app.post('/api/watchdog/auto', (req, res) => {
  autoWatchdogEnabled = Boolean(req.body?.enabled);
  notifyStateChange();
  res.json({ autoWatchdogEnabled });
});

app.post('/api/watchdog/investigate', async (_req, res) => {
  const summary = getTelemetrySummary(30);
  const incident = await runWatchdogInvestigation(
    `Manual Watchdog trigger — current error rate ${summary.errorRate}% (${summary.errorCount}/${summary.totalRequests} requests)`
  );
  res.json({ incident });
});

app.post('/api/flags/:name/toggle', async (req, res) => {
  const flagName = req.params.name;
  const enabled = Boolean(req.body?.enabled);
  const result = await setFlagEnabled(flagName, enabled, 'operator@flagwatchdog.dev');
  notifyStateChange();
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json(result);
});

app.post('/api/incidents/:id/approve', async (req, res) => {
  const result = await approveIncidentRollback(req.params.id);
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json(result);
});

app.post('/api/incidents/:id/reject', (req, res) => {
  const result = rejectIncidentRollback(req.params.id);
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json(result);
});

// Track 04 — Live FlagReaper Agent Skill endpoints (runs bundled deterministic scripts)
app.get('/api/reaper/audit', async (_req, res) => {
  try {
    const scriptPath = path.join(REPO_ROOT, 'skills/flagsmith-reaper/scripts/audit-flags.mjs');
    const { stdout } = await execFileAsync(process.execPath, [scriptPath, '--compact'], {
      cwd: REPO_ROOT,
      timeout: 15000,
    });
    const report = JSON.parse(stdout.trim());
    res.json({ ok: true, report, outputChars: stdout.trim().length });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to run FlagReaper audit script',
    });
  }
});

app.get('/api/reaper/benchmark', async (_req, res) => {
  try {
    const scriptPath = path.join(REPO_ROOT, 'skills/flagsmith-reaper/scripts/benchmark-tokens.mjs');
    const { stdout } = await execFileAsync(process.execPath, [scriptPath], {
      cwd: REPO_ROOT,
      timeout: 15000,
    });
    const naiveMatch = stdout.match(/Naive raw Flagsmith JSON:\s+(\d+)\s+chars\s+\(~(\d+)\s+tokens\)/);
    const skillMatch = stdout.match(/FlagReaper compact audit:\s+(\d+)\s+chars\s+\(~(\d+)\s+tokens\)/);
    const pctMatch = stdout.match(/Token reduction:\s+([\d.]+)%/);
    res.json({
      ok: true,
      rawOutput: stdout.trim(),
      naiveChars: naiveMatch ? Number(naiveMatch[1]) : 0,
      naiveTokens: naiveMatch ? Number(naiveMatch[2]) : 0,
      skillChars: skillMatch ? Number(skillMatch[1]) : 0,
      skillTokens: skillMatch ? Number(skillMatch[2]) : 0,
      reductionPct: pctMatch ? Number(pctMatch[1]) : 0,
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to run token benchmark',
    });
  }
});

app.post('/api/reaper/check-gate', async (req, res) => {
  const flag = String(req.body?.flag || '').trim();
  if (!flag || !/^[a-zA-Z0-9_-]+$/.test(flag)) {
    res.status(400).json({ ok: false, error: 'Invalid flag name' });
    return;
  }
  const scriptPath = path.join(REPO_ROOT, 'skills/flagsmith-reaper/scripts/archive-flag.mjs');
  try {
    const { stdout } = await execFileAsync(process.execPath, [scriptPath, '--flag', flag], {
      cwd: REPO_ROOT,
      timeout: 15000,
    });
    res.json(JSON.parse(stdout.trim()));
  } catch (err: unknown) {
    const stdout = (err as { stdout?: string })?.stdout?.trim();
    if (stdout && stdout.startsWith('{')) {
      res.json(JSON.parse(stdout));
      return;
    }
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Safety gate check failed',
    });
  }
});

// Read-only: preview the cleanup branch/test/PR plan. Never passes --apply.
app.post('/api/reaper/pr-plan', async (req, res) => {
  const flag = String(req.body?.flag || '').trim();
  if (!flag || !/^[a-zA-Z0-9_-]+$/.test(flag)) {
    res.status(400).json({ ok: false, error: 'Invalid flag name' });
    return;
  }
  const scriptPath = path.join(REPO_ROOT, 'skills/flagsmith-reaper/scripts/reap-and-pr.mjs');
  try {
    const { stdout } = await execFileAsync(process.execPath, [scriptPath, '--flag', flag], {
      cwd: REPO_ROOT,
      timeout: 15000,
    });
    res.json(JSON.parse(stdout.trim()));
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Could not build the PR plan',
    });
  }
});

app.post('/api/traffic/burst', async (_req, res) => {
  for (let i = 0; i < 6; i++) {
    await executeCheckout({
      userId: `burst_${Math.floor(Math.random() * 9000 + 1000)}`,
      cartTotal: Number((Math.random() * 180 + 25).toFixed(2)),
      promoCode: Math.random() < 0.1 ? 'SAVE10' : undefined,
    });
  }
  checkAutoTrigger();
  res.json({ ok: true, count: 6 });
});

// Serve built React client in production (single-service deploy for Railway/Render)
const CLIENT_DIST = path.join(REPO_ROOT, 'client/dist');
if (fs.existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST));
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
}

app.listen(config.port, () => {
  const status = getIntegrationStatus();
  console.log(`\n[FlagWatchdog API] Listening on http://localhost:${config.port}`);
  console.log(
    `  Flagsmith SDK:   ${status.flagsmithSdkLive ? 'LIVE' : 'LOCAL SANDBOX (set FLAGSMITH_ENVIRONMENT_KEY)'}`
  );
  console.log(
    `  Flagsmith Admin: ${status.flagsmithAdminLive ? 'LIVE' : 'LOCAL SANDBOX (set FLAGSMITH_ORGANISATION_API_KEY)'}`
  );
  console.log(
    `  Gemini Agent:    ${status.geminiLive ? `LIVE (${status.geminiModel})` : 'HEURISTIC FALLBACK (set GEMINI_API_KEY)'}\n`
  );
  void initFlagsmithMcp().then(() => notifyStateChange());
});
