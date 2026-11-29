import { useCallback, useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  Check,
  ChevronRight,
  Copy,
  GitPullRequest,
  Moon,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Square,
  Sun,
  TriangleAlert,
  Zap,
} from 'lucide-react';
import type {
  AgentTimelineStep,
  AppSnapshot,
  IncidentRecord,
  ReaperAuditReport,
  ReaperBenchmark,
  ReaperGateCheck,
  ReaperPrPlan,
} from './types';

/* ---------- Formatting ---------- */

function formatTime(iso: string) {
  return new Date(iso).toLocaleTimeString('en-US', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

const numberFmt = new Intl.NumberFormat('en-US');
const moneyFmt = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

function plural(n: number, one: string, many = `${one}s`) {
  return `${numberFmt.format(n)} ${n === 1 ? one : many}`;
}

function cleanDiagnosis(text: string): string {
  return text
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

function buildPostMortemMarkdown(inc: IncidentRecord): string {
  const lines: string[] = [
    `# Incident Post-Mortem — ${inc.id}`,
    '',
    `- **Status:** ${inc.status}`,
    `- **Detected:** ${inc.createdAt}`,
    `- **Agent Engine:** ${inc.engine}`,
    `- **Trigger:** ${inc.triggerReason}`,
    '',
    '## Root-Cause Diagnosis',
    cleanDiagnosis(inc.diagnosis || 'No diagnosis recorded.'),
  ];

  if (inc.proposedRollback) {
    const rollbackHeading =
      inc.status === 'REJECTED'
        ? '## Rollback Proposal (Declined by Operator)'
        : inc.status === 'AWAITING_APPROVAL'
          ? '## Rollback Proposal (Awaiting Approval)'
          : '## Rollback (Human-Approved)';
    lines.push(
      '',
      rollbackHeading,
      `- **Flagsmith Flag:** \`${inc.proposedRollback.flagName}\``,
      `- **Target State:** \`${inc.proposedRollback.targetEnabled ? 'ENABLED' : 'DISABLED'}\``,
      `- **Confidence:** ${inc.proposedRollback.confidence}%`,
      `- **Summary:** ${inc.proposedRollback.summary}`,
      '',
      '### Evidence',
      ...inc.proposedRollback.evidence.map((e) => `- ${e}`)
    );
  }

  if (inc.verification) {
    lines.push(
      '',
      '## Post-Rollback Verification',
      `- **Error Rate Recovery:** ${inc.verification.preErrorRate}% -> ${inc.verification.postErrorRate}%`,
      `- **Verified Requests:** ${inc.verification.checkedRequests}/${inc.verification.targetRequests}`,
      `- **Orders Protected:** ${inc.verification.ordersProtected} (~$${inc.verification.estimatedRevenueProtected} est. revenue)`
    );
  }

  lines.push(
    '',
    '## Agent Investigation Timeline',
    ...inc.timeline.map((s) => `- **[${formatTime(s.timestamp)}] ${s.title}:** ${s.detail}`)
  );

  return lines.join('\n');
}

const STATUS: Record<IncidentRecord['status'], { label: string; tone: '' | 'ok' | 'warn' | 'bad' }> = {
  INVESTIGATING: { label: 'Investigating', tone: 'warn' },
  AWAITING_APPROVAL: { label: 'Needs approval', tone: 'bad' },
  VERIFYING: { label: 'Verifying', tone: 'warn' },
  VERIFIED_HEALTHY: { label: 'Resolved', tone: 'ok' },
  ROLLED_BACK: { label: 'Still failing', tone: 'bad' },
  REJECTED: { label: 'Declined', tone: '' },
  NO_ACTION_NEEDED: { label: 'No action', tone: '' },
  ERROR: { label: 'Error', tone: 'bad' },
};

const STEP_KIND: Record<AgentTimelineStep['kind'], string> = {
  tool_call: 'Call',
  tool_result: 'Result',
  analysis: 'Analysis',
  decision: 'Decision',
  action: 'Action',
};

/* ---------- Color scheme (follows system, with a two-state override) ---------- */

type Scheme = 'light' | 'dark';
const SCHEME_KEY = 'color-scheme';
const darkQuery = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function readStoredScheme(): Scheme | null {
  try {
    const v = localStorage.getItem(SCHEME_KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

function applyScheme(stored: Scheme | null) {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) meta.content = stored ?? 'light dark';
}

function useColorScheme() {
  const [system, setSystem] = useState<Scheme>(darkQuery?.matches ? 'dark' : 'light');
  const [stored, setStored] = useState<Scheme | null>(readStoredScheme);

  useEffect(() => {
    const onSystem = (e: MediaQueryListEvent) => setSystem(e.matches ? 'dark' : 'light');
    const onStorage = (e: StorageEvent) => {
      if (e.key !== SCHEME_KEY) return;
      const next = readStoredScheme();
      setStored(next);
      applyScheme(next);
    };
    darkQuery?.addEventListener('change', onSystem);
    window.addEventListener('storage', onStorage);
    return () => {
      darkQuery?.removeEventListener('change', onSystem);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const rendered: Scheme = stored ?? system;

  const toggle = useCallback(() => {
    const target: Scheme = rendered === 'dark' ? 'light' : 'dark';
    const next = target === system ? null : target;
    try {
      if (next) localStorage.setItem(SCHEME_KEY, next);
      else localStorage.removeItem(SCHEME_KEY);
    } catch {
      // Storage blocked: still apply for this visit
    }
    setStored(next);
    applyScheme(next);
  }, [rendered, system]);

  return { rendered, toggle };
}

/* ---------- Small pieces ---------- */

function Logo() {
  return (
    <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="currentColor" />
      <path
        d="M7 18h4l3-8 4 13 3-7h4"
        fill="none"
        stroke="var(--surface)"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function StatusBadge({ status }: { status: IncidentRecord['status'] }) {
  const s = STATUS[status];
  return <span className={`badge ${s.tone}`}>{s.label}</span>;
}

type Mode = 'watchdog' | 'reaper';
const MODES: Array<{ id: Mode; label: string }> = [
  { id: 'watchdog', label: 'Watchdog' },
  { id: 'reaper', label: 'Flag cleanup' },
];

/* ---------- App ---------- */

export default function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [mode, setMode] = useState<Mode>('watchdog');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const { rendered: scheme, toggle: toggleScheme } = useColorScheme();

  const [reaperAudit, setReaperAudit] = useState<ReaperAuditReport | null>(null);
  const [reaperBench, setReaperBench] = useState<ReaperBenchmark | null>(null);
  const [reaperGate, setReaperGate] = useState<ReaperGateCheck | null>(null);
  const [gateFlag, setGateFlag] = useState<string>('dynamic_pricing_v2');
  const [reaperLoading, setReaperLoading] = useState(false);
  const [prPlan, setPrPlan] = useState<ReaperPrPlan | null>(null);

  useEffect(() => {
    const es = new EventSource('/api/stream');
    es.onmessage = (ev) => {
      try {
        setSnapshot(JSON.parse(ev.data) as AppSnapshot);
      } catch {
        // ignore heartbeat parse issues
      }
    };

    fetch('/api/state')
      .then((r) => r.json())
      .then((data: AppSnapshot) => setSnapshot(data))
      .catch(() => undefined);

    return () => es.close();
  }, []);

  const callApi = useCallback(
    async (url: string, body?: Record<string, unknown>, actionKey?: string) => {
      setBannerError(null);
      if (actionKey) setBusyAction(actionKey);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        });
        const data = await res.json();
        if (!res.ok) {
          setBannerError(data.error || `Request failed (${res.status})`);
        }
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : 'Network error');
      } finally {
        setBusyAction(null);
      }
    },
    []
  );

  const loadReaperData = useCallback(async () => {
    setReaperLoading(true);
    setBannerError(null);
    try {
      const [auditRes, benchRes, gateRes] = await Promise.all([
        fetch('/api/reaper/audit').then((r) => r.json()),
        fetch('/api/reaper/benchmark').then((r) => r.json()),
        fetch('/api/reaper/check-gate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ flag: 'dynamic_pricing_v2' }),
        }).then((r) => r.json()),
      ]);
      if (auditRes.ok) setReaperAudit(auditRes.report);
      else setBannerError(auditRes.error || 'The audit script failed.');
      if (benchRes.ok) setReaperBench(benchRes);
      if (gateRes) {
        setReaperGate(gateRes);
        setGateFlag('dynamic_pricing_v2');
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to load the cleanup audit');
    } finally {
      setReaperLoading(false);
    }
  }, []);

  useEffect(() => {
    if (mode === 'reaper' && !reaperAudit && !reaperLoading) {
      void loadReaperData();
    }
  }, [mode, reaperAudit, reaperLoading, loadReaperData]);

  const pendingIncident = snapshot?.incidents.find((i) => i.status === 'AWAITING_APPROVAL');
  const activeVerifyIncident = snapshot?.incidents.find(
    (i) => i.status === 'VERIFYING' || i.status === 'VERIFIED_HEALTHY'
  );
  const investigatingIncident = snapshot?.incidents.find((i) => i.status === 'INVESTIGATING');

  // Enter approves the pending rollback (only when focus isn't on another control)
  useEffect(() => {
    if (!pendingIncident || mode !== 'watchdog') return;
    const onKey = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (e.key === 'Enter' && !e.repeat && tag !== 'BUTTON' && tag !== 'INPUT' && tag !== 'SUMMARY') {
        void callApi(`/api/incidents/${pendingIncident.id}/approve`, undefined, 'approve');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingIncident, mode, callApi]);

  async function copyPostMortem(inc: IncidentRecord) {
    try {
      await navigator.clipboard.writeText(buildPostMortemMarkdown(inc));
      setCopiedId(inc.id);
      setTimeout(() => setCopiedId((prev) => (prev === inc.id ? null : prev)), 2000);
    } catch {
      setBannerError('Could not copy the post-mortem to the clipboard.');
    }
  }

  async function previewPrPlan(flagName: string) {
    setBusyAction('pr-plan');
    try {
      const res = await fetch('/api/reaper/pr-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flag: flagName }),
      });
      setPrPlan((await res.json()) as ReaperPrPlan);
    } catch (err) {
      setPrPlan({ ok: false, error: err instanceof Error ? err.message : 'Network error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function testGateForFlag(flagName: string) {
    setGateFlag(flagName);
    setPrPlan(null);
    setBusyAction(`gate-${flagName}`);
    try {
      const res = await fetch('/api/reaper/check-gate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flag: flagName }),
      });
      setReaperGate((await res.json()) as ReaperGateCheck);
    } finally {
      setBusyAction(null);
    }
  }

  function onTabKey(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const idx = MODES.findIndex((m) => m.id === mode);
    const next = MODES[(idx + (e.key === 'ArrowRight' ? 1 : MODES.length - 1)) % MODES.length];
    setMode(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  }

  const systemTone = pendingIncident
    ? 'bad'
    : investigatingIncident || activeVerifyIncident?.status === 'VERIFYING'
      ? 'warn pulse'
      : 'ok';
  const systemLabel = pendingIncident
    ? 'Needs approval'
    : investigatingIncident
      ? 'Investigating'
      : activeVerifyIncident?.status === 'VERIFYING'
        ? 'Verifying'
        : 'Healthy';

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <Logo />
            FlagWatchdog
          </div>

          <div className="tabs" role="tablist" aria-label="Views" onKeyDown={onTabKey}>
            {MODES.map((m) => (
              <button
                key={m.id}
                id={`tab-${m.id}`}
                type="button"
                role="tab"
                className="tab"
                aria-selected={mode === m.id}
                tabIndex={mode === m.id ? 0 : -1}
                onClick={() => setMode(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="topbar-end">
            {snapshot && (
              <div className="conn" aria-label="Connections">
                <span className="conn-item">
                  <span className={`dot ${systemTone}`} aria-hidden="true" />
                  {systemLabel}
                </span>
                <span className="conn-item">
                  <span
                    className={`dot ${snapshot.integration.flagsmithSdkLive ? 'ok' : ''}`}
                    aria-hidden="true"
                  />
                  {snapshot.integration.flagsmithSdkLive ? 'Flagsmith' : 'Sandbox'}
                </span>
                <span className="conn-item conn-extra">
                  <span className={`dot ${snapshot.mcp?.connected ? 'ok' : ''}`} aria-hidden="true" />
                  {snapshot.mcp?.connected ? `MCP · ${snapshot.mcp.toolCount} tools` : 'MCP offline'}
                </span>
                <span className="conn-item conn-extra">
                  <span
                    className={`dot ${snapshot.integration.geminiLive ? 'ok' : ''}`}
                    aria-hidden="true"
                  />
                  {snapshot.integration.geminiLive ? snapshot.integration.geminiModel : 'Rule-based agent'}
                </span>
              </div>
            )}
            <button
              type="button"
              className="btn ghost icon"
              onClick={toggleScheme}
              aria-label={scheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={scheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {scheme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </button>
          </div>
        </div>
      </header>

      <main
        className="page"
        role="tabpanel"
        aria-labelledby={`tab-${mode}`}
        id={`panel-${mode}`}
      >
        {bannerError && (
          <div className="alert" role="alert">
            <span>{bannerError}</span>
            <button type="button" className="btn sm" onClick={() => setBannerError(null)}>
              Dismiss
            </button>
          </div>
        )}

        {!snapshot ? (
          <div className="card">
            <div className="empty">Connecting to the API on port 4000…</div>
          </div>
        ) : mode === 'watchdog' ? (
          <WatchdogView
            snapshot={snapshot}
            busyAction={busyAction}
            copiedId={copiedId}
            pendingIncident={pendingIncident}
            activeVerifyIncident={activeVerifyIncident}
            callApi={callApi}
            copyPostMortem={copyPostMortem}
          />
        ) : (
          <ReaperView
            audit={reaperAudit}
            bench={reaperBench}
            gate={reaperGate}
            gateFlag={gateFlag}
            loading={reaperLoading}
            busyAction={busyAction}
            prPlan={prPlan}
            onReload={() => void loadReaperData()}
            onCheck={(f) => void testGateForFlag(f)}
            onPreviewPr={(f) => void previewPrPlan(f)}
          />
        )}
      </main>
    </>
  );
}

/* ---------- Watchdog ---------- */

interface WatchdogProps {
  snapshot: AppSnapshot;
  busyAction: string | null;
  copiedId: string | null;
  pendingIncident?: IncidentRecord;
  activeVerifyIncident?: IncidentRecord;
  callApi: (url: string, body?: Record<string, unknown>, actionKey?: string) => Promise<void>;
  copyPostMortem: (inc: IncidentRecord) => void;
}

function WatchdogView({
  snapshot,
  busyAction,
  copiedId,
  pendingIncident,
  activeVerifyIncident,
  callApi,
  copyPostMortem,
}: WatchdogProps) {
  const { telemetry, flags, auditLogs, incidents } = snapshot;
  const correlationByFlag = new Map(telemetry.correlations.map((c) => [c.flagName, c]));
  const proposal = pendingIncident?.proposedRollback;
  const guiltyCorr = proposal ? correlationByFlag.get(proposal.flagName) : undefined;
  const verification = activeVerifyIncident?.verification;
  const verified = activeVerifyIncident?.status === 'VERIFIED_HEALTHY';

  return (
    <>
      {pendingIncident && proposal && (
        <section className="card approval" aria-labelledby="approval-title">
          <div className="approval-top">
            <ShieldAlert size={16} aria-hidden="true" />
            The agent wants to change a flag. Nothing happens until you approve.
          </div>
          <div className="approval-main">
            <div>
              <h2 id="approval-title">
                Turn {proposal.targetEnabled ? 'on' : 'off'}{' '}
                <span className="mono">{proposal.flagName}</span>?
              </h2>
              <p className="approval-summary">{proposal.summary}</p>
              <div className="facts">
                <div>
                  <div className="fact-label">Confidence</div>
                  <div className="fact-value">{proposal.confidence}%</div>
                </div>
                {guiltyCorr &&
                  (guiltyCorr.comparable ? (
                    <div>
                      <div className="fact-label">Error rate with flag on / off</div>
                      <div className="fact-value">
                        {guiltyCorr.enabledErrorRate}% / {guiltyCorr.disabledErrorRate}%
                      </div>
                    </div>
                  ) : (
                    <div>
                      <div className="fact-label">Error rate with flag on</div>
                      <div className="fact-value">
                        {guiltyCorr.enabledErrorRate}%{' '}
                        <span className="subtle" style={{ fontWeight: 400 }}>
                          (no “off” traffic to compare)
                        </span>
                      </div>
                    </div>
                  ))}
                <div>
                  <div className="fact-label">Incident</div>
                  <div className="fact-value mono">{pendingIncident.id}</div>
                </div>
              </div>
              {proposal.evidence.length > 0 && (
                <ul className="evidence">
                  {proposal.evidence.map((ev, idx) => (
                    <li key={idx}>{ev}</li>
                  ))}
                </ul>
              )}
            </div>
            <div className="approval-actions">
              <button
                type="button"
                className="btn danger"
                disabled={busyAction === 'approve'}
                onClick={() => callApi(`/api/incidents/${pendingIncident.id}/approve`, undefined, 'approve')}
              >
                Turn {proposal.targetEnabled ? 'on' : 'off'} flag <kbd>Enter</kbd>
              </button>
              <button
                type="button"
                className="btn"
                disabled={busyAction === 'reject'}
                onClick={() => callApi(`/api/incidents/${pendingIncident.id}/reject`, undefined, 'reject')}
              >
                Leave it as is
              </button>
            </div>
          </div>
        </section>
      )}

      {activeVerifyIncident && verification && (
        <div className={`recovery ${verified ? 'ok' : ''}`} role="status">
          <div className="recovery-left">
            <span className="segments" aria-hidden="true">
              {Array.from({ length: verification.targetRequests }).map((_, idx) => (
                <i key={idx} className={idx < verification.checkedRequests ? 'on' : ''} />
              ))}
            </span>
            <span>
              {verified ? (
                <>
                  <strong>Recovered.</strong> Error rate {verification.preErrorRate}% →{' '}
                  {verification.postErrorRate}% · {plural(verification.ordersProtected, 'order')} completed (
                  {moneyFmt.format(verification.estimatedRevenueProtected)})
                </>
              ) : (
                <>
                  <strong>Checking the rollback.</strong> {verification.checkedRequests} of{' '}
                  {verification.targetRequests} requests checked
                </>
              )}
            </span>
          </div>
          <button type="button" className="btn sm" onClick={() => copyPostMortem(activeVerifyIncident)}>
            {copiedId === activeVerifyIncident.id ? <Check size={14} /> : <Copy size={14} />}
            {copiedId === activeVerifyIncident.id ? 'Copied' : 'Copy post-mortem'}
          </button>
        </div>
      )}

      <div className="split">
        <div className="stack">
          <section className="card stats" aria-label="Checkout health">
            <div className="stat">
              <div className="stat-label">Error rate</div>
              <div className={`stat-value ${telemetry.errorRate >= 20 ? 'bad' : ''}`}>
                {telemetry.errorRate.toFixed(1)}%
              </div>
              <div className="stat-sub">HTTP 500s, last {telemetry.windowSize} requests</div>
            </div>
            <div className="stat">
              <div className="stat-label">Failed requests</div>
              <div className="stat-value">{numberFmt.format(telemetry.errorCount)}</div>
              <div className="stat-sub">of {numberFmt.format(telemetry.totalRequests)}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Avg latency</div>
              <div className="stat-value">{telemetry.avgLatencyMs} ms</div>
              <div className="stat-sub">POST /api/checkout</div>
            </div>
            <div className="stat">
              <div className="stat-label">Traffic</div>
              <div className="stat-value">{snapshot.trafficRunning ? '1.5/s' : 'Off'}</div>
              <div className="stat-sub">{snapshot.trafficRunning ? 'Simulated shoppers' : 'Start it on the right'}</div>
            </div>
          </section>

          <section className="card" aria-labelledby="chart-title">
            <div className="card-head">
              <h2 className="card-title" id="chart-title">
                Checkout errors
              </h2>
              <div className="legend" aria-hidden="true">
                <span>
                  <i className="dot ok" /> OK
                </span>
                <span>
                  <i className="dot warn" /> Some errors
                </span>
                <span>
                  <i className="dot bad" /> Over 35%
                </span>
                <span>
                  <i className="dash" /> Agent starts
                </span>
              </div>
            </div>
            <div className="card-body">
              <div className="chart" role="img" aria-label={`Error rate per 2-second window. Current rate ${telemetry.errorRate}%.`}>
                <div className="threshold" aria-hidden="true" />
                {telemetry.buckets.map((b, i) => {
                  const cls =
                    b.total === 0 ? 'idle' : b.errorRate >= 35 ? 'bad' : b.errors > 0 ? 'warn' : '';
                  return (
                    <div
                      key={i}
                      className="chart-col"
                      title={`${b.second} · ${b.errors}/${b.total} errors (${b.errorRate}%)`}
                    >
                      <div
                        className={`bar ${cls}`}
                        style={{ height: b.total === 0 ? '3%' : `${Math.max(6, b.errorRate)}%` }}
                      />
                    </div>
                  );
                })}
              </div>
              <div className="chart-axis">
                <span>40 s ago</span>
                <span>Now</span>
              </div>
            </div>
          </section>

          <section className="card" aria-labelledby="incidents-title">
            <div className="card-head">
              <h2 className="card-title" id="incidents-title">
                Incidents
              </h2>
              <span className="subtle">
                {snapshot.mcp?.connected
                  ? `Flagsmith MCP v${snapshot.mcp.serverVersion}`
                  : 'Flagsmith REST'}
              </span>
            </div>
            {incidents.length === 0 ? (
              <div className="empty">
                No incidents yet. Start traffic and turn on{' '}
                <span className="mono">dynamic_pricing_v2</span> to see the agent work.
              </div>
            ) : (
              <div className="incidents" style={{ marginTop: 8 }}>
                {incidents.map((inc, idx) => (
                  <details key={inc.id} className="incident" open={idx === 0}>
                    <summary>
                      <span className="incident-id">{inc.id}</span>
                      <StatusBadge status={inc.status} />
                      <span className="incident-meta">
                        {formatTime(inc.createdAt)} · {inc.engine}
                      </span>
                      <ChevronRight size={16} className="incident-chevron" aria-hidden="true" />
                    </summary>
                    <div className="incident-body">
                      <p className="incident-trigger">{inc.triggerReason}</p>
                      {inc.diagnosis && <p className="diagnosis">{cleanDiagnosis(inc.diagnosis)}</p>}
                      <ol className="timeline" aria-label="Agent steps">
                        {inc.timeline.map((step, i) => (
                          <li key={i}>
                            <time dateTime={step.timestamp}>{formatTime(step.timestamp)}</time>
                            <span className={`step-kind ${step.kind}`}>{STEP_KIND[step.kind]}</span>
                            <div>
                              <div className="step-title">{step.title.replace(/^Tool: /, '')}</div>
                              {step.detail && step.detail !== 'No arguments' && (
                                <div className="step-detail">{step.detail}</div>
                              )}
                            </div>
                          </li>
                        ))}
                      </ol>
                      {inc.proposedRollback && (
                        <details className="raw">
                          <summary>Proposed change (JSON)</summary>
                          <pre>{JSON.stringify(inc.proposedRollback, null, 2)}</pre>
                        </details>
                      )}
                      <div className="incident-foot">
                        <button type="button" className="btn sm" onClick={() => copyPostMortem(inc)}>
                          {copiedId === inc.id ? <Check size={14} /> : <Copy size={14} />}
                          {copiedId === inc.id ? 'Copied' : 'Copy post-mortem'}
                        </button>
                      </div>
                    </div>
                  </details>
                ))}
              </div>
            )}
          </section>

          <section className="card" aria-labelledby="requests-title">
            <div className="card-head">
              <h2 className="card-title" id="requests-title">
                Recent requests
              </h2>
              <span className="subtle">{plural(telemetry.recentEvents.length, 'request')}</span>
            </div>
            <div className="card-body">
              {telemetry.recentEvents.length === 0 ? (
                <div className="empty">Requests appear here once traffic is running.</div>
              ) : (
                <div className="requests">
                  {telemetry.recentEvents.map((ev) => {
                    const failed = ev.status >= 500;
                    return (
                      <div key={ev.id} className={`req ${failed ? 'err' : ''}`}>
                        <time dateTime={ev.timestamp}>{formatTime(ev.timestamp)}</time>
                        <span className={`badge ${failed ? 'bad' : 'ok'}`}>{ev.status}</span>
                        <span className="lat">{ev.latencyMs} ms</span>
                        <span className="msg" title={ev.error || `${ev.userId} · checkout OK`}>
                          {ev.error ? ev.error : `${ev.userId} · checkout OK`}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>

        <aside className="stack">
          <section className="card" aria-labelledby="traffic-title">
            <div className="card-head">
              <h2 className="card-title" id="traffic-title">
                Simulated traffic
              </h2>
            </div>
            <div className="card-body controls">
              <div className="controls-row">
                {snapshot.trafficRunning ? (
                  <button
                    type="button"
                    className="btn"
                    disabled={busyAction === 'traffic'}
                    onClick={() => callApi('/api/traffic/stop', undefined, 'traffic')}
                  >
                    <Square size={14} /> Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busyAction === 'traffic'}
                    onClick={() => callApi('/api/traffic/start', undefined, 'traffic')}
                  >
                    <Play size={14} /> Start
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  disabled={busyAction === 'burst'}
                  onClick={() => callApi('/api/traffic/burst', undefined, 'burst')}
                  title="Send 6 checkout requests now"
                >
                  <Zap size={14} /> Send 6
                </button>
              </div>
              <div className="controls-row">
                <button
                  type="button"
                  className="btn"
                  disabled={busyAction === 'investigate'}
                  onClick={() => callApi('/api/watchdog/investigate', undefined, 'investigate')}
                >
                  <Search size={14} /> Investigate
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busyAction === 'clear'}
                  onClick={() => callApi('/api/telemetry/clear', undefined, 'clear')}
                >
                  <RotateCcw size={14} /> Clear data
                </button>
              </div>
              <label className="setting">
                <span className="setting-text">
                  <span>Auto-investigate</span>
                  <span className="setting-hint">Run the agent when errors pass 35%</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  {...({ switch: '' } as Record<string, string>)}
                  checked={snapshot.autoWatchdogEnabled}
                  onChange={(e) => callApi('/api/watchdog/auto', { enabled: e.target.checked })}
                />
              </label>
            </div>
          </section>

          <section className="card" aria-labelledby="flags-title">
            <div className="card-head">
              <h2 className="card-title" id="flags-title">
                Flags
              </h2>
              <span className="subtle">
                {snapshot.integration.flagsmithSdkLive ? 'Development' : 'Sandbox'}
              </span>
            </div>
            <div className="card-body">
              <ul className="flag-list">
                {flags.map((flag) => {
                  const corr = correlationByFlag.get(flag.name);
                  const comparable = Boolean(corr?.comparable);
                  const delta = comparable ? (corr?.errorRateDelta ?? null) : null;
                  const hot = delta !== null && delta >= 20;
                  return (
                    <li key={flag.name} className="flag">
                      <label>
                        <span className="flag-name">{flag.name}</span>
                        <input
                          type="checkbox"
                          role="switch"
                          {...({ switch: '' } as Record<string, string>)}
                          checked={flag.enabled}
                          disabled={busyAction === `flag-${flag.name}`}
                          onChange={(e) =>
                            callApi(
                              `/api/flags/${encodeURIComponent(flag.name)}/toggle`,
                              { enabled: e.target.checked },
                              `flag-${flag.name}`
                            )
                          }
                        />
                      </label>
                      <div className="flag-stats">
                        <span>
                          {!corr
                            ? 'No traffic yet'
                            : comparable
                              ? `Errors: ${corr.enabledErrorRate}% on · ${corr.disabledErrorRate}% off`
                              : corr.enabledRequests > 0
                                ? `Always on · ${corr.enabledErrorRate}% errors`
                                : `Always off · ${corr.disabledErrorRate}% errors`}
                        </span>
                        {delta !== null && delta !== 0 ? (
                          <span className={hot ? 'hot' : ''}>
                            {delta > 0 ? '+' : ''}
                            {delta}%
                          </span>
                        ) : (
                          corr &&
                          !comparable && (
                            <span title="This flag hasn't been both on and off in the current window, so there is nothing to compare">
                              No baseline
                            </span>
                          )
                        )}
                      </div>
                      {comparable && corr && (
                        <div className="meter" aria-hidden="true">
                          <i
                            className={hot ? 'hot' : ''}
                            style={{ width: `${Math.min(100, Math.max(0, corr.enabledErrorRate))}%` }}
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          </section>

          <section className="card" aria-labelledby="history-title">
            <div className="card-head">
              <h2 className="card-title" id="history-title">
                Change history
              </h2>
            </div>
            <div className="card-body">
              {auditLogs.length === 0 ? (
                <div className="empty">No changes recorded.</div>
              ) : (
                <ul className="history">
                  {auditLogs.slice(0, 6).map((row) => (
                    <li key={row.id}>
                      <div>{row.log}</div>
                      <div className="history-meta">
                        <span>{row.author}</span>
                        <time dateTime={row.createdAt}>{formatTime(row.createdAt)}</time>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </aside>
      </div>
    </>
  );
}

/* ---------- Flag cleanup (Reaper) ---------- */

interface ReaperProps {
  audit: ReaperAuditReport | null;
  bench: ReaperBenchmark | null;
  gate: ReaperGateCheck | null;
  gateFlag: string;
  loading: boolean;
  busyAction: string | null;
  prPlan: ReaperPrPlan | null;
  onReload: () => void;
  onCheck: (flag: string) => void;
  onPreviewPr: (flag: string) => void;
}

function ReaperView({
  audit,
  bench,
  gate,
  gateFlag,
  loading,
  busyAction,
  prPlan,
  onReload,
  onCheck,
  onPreviewPr,
}: ReaperProps) {
  const candidates = audit
    ? Array.from(
        new Set([
          ...audit.killed_in_code.map((f) => f.flag),
          ...audit.orphan_in_flagsmith.map((f) => f.flag),
          ...audit.active_in_code.map((f) => f.flag),
        ])
      )
    : ['dynamic_pricing_v2'];

  const groups = audit
    ? [
        {
          key: 'killed',
          title: 'Off, still in code',
          desc: 'Disabled in Flagsmith but the code still checks it. The dead branch can go.',
          tone: 'bad',
          items: audit.killed_in_code.map((f) => ({ flag: f.flag, refs: f.refs, note: '' })),
        },
        {
          key: 'orphan',
          title: 'Unused in code',
          desc: 'In Flagsmith with no references in the code. Safe to archive.',
          tone: 'warn',
          items: audit.orphan_in_flagsmith.map((f) => ({
            flag: f.flag,
            refs: [] as string[],
            note: `Updated ${f.updated}`,
          })),
        },
        {
          key: 'ghost',
          title: 'Missing from Flagsmith',
          desc: 'Referenced in code but not defined in Flagsmith, so it silently uses defaults.',
          tone: 'bad',
          items: audit.ghost_in_code.map((f) => ({ flag: f.flag, refs: f.refs, note: '' })),
        },
        {
          key: 'active',
          title: 'Active',
          desc: 'Enabled and in use. Nothing to do.',
          tone: 'ok',
          items: audit.active_in_code.map((f) => ({
            flag: f.flag,
            refs: [] as string[],
            note: plural(f.refs, 'reference'),
          })),
        },
      ]
    : [];

  const skillPct = bench
    ? Math.max(2, Math.round((bench.skillTokens / Math.max(1, bench.naiveTokens)) * 100))
    : 0;

  return (
    <>
      <div className="reaper-top">
        <section className="card" aria-labelledby="tokens-title">
          <div className="card-head">
            <h2 className="card-title" id="tokens-title">
              Token use
            </h2>
            <button type="button" className="btn sm" disabled={loading} onClick={onReload}>
              <RefreshCw size={14} /> {loading ? 'Running…' : 'Run again'}
            </button>
          </div>
          <div className="card-body">
            {bench ? (
              <>
                <div className="big-number">{bench.reductionPct}% fewer</div>
                <p className="muted">
                  The compact audit gives the agent the same answer as the raw Flagsmith API, in a fraction of the
                  context.
                </p>
                <div className="compare">
                  <div>
                    <div className="compare-head">
                      <span>Raw Flagsmith API JSON</span>
                      <span className="num subtle">
                        ~{numberFmt.format(bench.naiveTokens)} tokens · {numberFmt.format(bench.naiveChars)} chars
                      </span>
                    </div>
                    <div className="compare-track">
                      <i style={{ width: '100%' }} />
                    </div>
                  </div>
                  <div>
                    <div className="compare-head">
                      <span>Compact audit</span>
                      <span className="num subtle">
                        ~{numberFmt.format(bench.skillTokens)} tokens · {numberFmt.format(bench.skillChars)} chars
                      </span>
                    </div>
                    <div className="compare-track">
                      <i className="good" style={{ width: `${skillPct}%` }} />
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div className="empty">{loading ? 'Measuring against live Flagsmith…' : 'No benchmark yet.'}</div>
            )}
          </div>
        </section>

        <section className="card" aria-labelledby="gate-title">
          <div className="card-head">
            <h2 className="card-title" id="gate-title">
              Archive check
            </h2>
            <span className="subtle">Dry run</span>
          </div>
          <div className="card-body">
            <p className="muted" style={{ marginBottom: 12 }}>
              A flag can only be archived once no code uses it. Pick one to check.
            </p>
            <div className="chips" role="group" aria-label="Flags">
              {candidates.map((f) => (
                <button
                  key={f}
                  type="button"
                  className="chip-btn"
                  aria-pressed={gateFlag === f && !!gate}
                  disabled={busyAction === `gate-${f}`}
                  onClick={() => onCheck(f)}
                >
                  {f}
                </button>
              ))}
            </div>
            {gate && (
              <div className={`gate-result ${gate.blocked ? 'blocked' : gate.ok ? 'clear' : ''}`} role="status">
                <div className="gate-title">
                  {gate.blocked ? <TriangleAlert size={16} /> : <ShieldCheck size={16} />}
                  {gate.blocked ? 'Blocked: still used in code' : `Ready to archive ${gate.flag ?? gateFlag}`}
                </div>
                <p className="gate-text">
                  {gate.blocked
                    ? 'Remove these references and merge the change first.'
                    : 'After the cleanup PR is merged, this archives the flag (it is not deleted):'}
                </p>
                {!gate.blocked && gate.action && <code className="cmd">{gate.action}</code>}
                {gate.blocked && gate.refs && gate.refs.length > 0 && (
                  <div className="refs">
                    {gate.refs.map((r) => (
                      <span key={r} className="ref">
                        {r}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
            {gate?.blocked && (
              <div className="pr-plan">
                <div className="pr-plan-head">
                  <span className="muted">Next: remove the dead code and open a PR.</span>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busyAction === 'pr-plan'}
                    onClick={() => onPreviewPr(gate.flag ?? gateFlag)}
                  >
                    <GitPullRequest size={14} />
                    {busyAction === 'pr-plan' ? 'Planning…' : 'Preview PR steps'}
                  </button>
                </div>
                {prPlan &&
                  (prPlan.ok && prPlan.plannedCommands ? (
                    <>
                      <ol className="steps">
                        {prPlan.plannedCommands.map((c) => (
                          <li key={c}>
                            <code>{c}</code>
                          </li>
                        ))}
                      </ol>
                      <p className="setting-hint">
                        Dry run only. The skill runs these after a person approves (
                        <code>reap-and-pr.mjs --apply</code>).
                      </p>
                    </>
                  ) : (
                    <p className="gate-text">{prPlan.error || 'Could not build the plan.'}</p>
                  ))}
              </div>
            )}
          </div>
        </section>
      </div>

      <section className="card" aria-labelledby="audit-title">
        <div className="card-head">
          <h2 className="card-title" id="audit-title">
            Flags vs. code
          </h2>
          <span className="subtle">
            {audit
              ? [
                  audit.project,
                  audit.env,
                  audit.transport === 'flagsmith-cli'
                    ? 'via Flagsmith CLI'
                    : audit.transport === 'flagsmith-api'
                      ? 'via Flagsmith API'
                      : null,
                ]
                  .filter(Boolean)
                  .join(' · ')
              : ''}
          </span>
        </div>
        {audit ? (
          <div className="audit-grid" style={{ marginTop: 6 }}>
            {groups.map((g) => (
              <div key={g.key} className="audit-col">
                <div className="audit-col-head">
                  <h3 className="card-title">{g.title}</h3>
                  <span className={`audit-count ${g.items.length > 0 && g.tone !== 'ok' ? '' : 'subtle'}`}>
                    {g.items.length}
                  </span>
                </div>
                <p className="audit-desc">{g.desc}</p>
                {g.items.length > 0 && (
                  <ul className="audit-items">
                    {g.items.map((item) => (
                      <li key={item.flag}>
                        <span className="flag-name">{item.flag}</span>
                        {item.note && <div className="ref">{item.note}</div>}
                        {item.refs.length > 0 && (
                          <div className="refs">
                            {item.refs.slice(0, 4).map((r) => (
                              <span key={r} className="ref">
                                {r}
                              </span>
                            ))}
                            {item.refs.length > 4 && (
                              <span className="ref">+{item.refs.length - 4} more</span>
                            )}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="empty">{loading ? 'Scanning Flagsmith and the repository…' : 'No audit yet.'}</div>
        )}
      </section>

      {audit && (
        <section className="card">
          <div className="card-body">
            <details className="raw" style={{ marginTop: 0 }}>
              <summary>Script output</summary>
              <pre>
                {`$ node skills/flagsmith-reaper/scripts/audit-flags.mjs --compact\n${JSON.stringify(audit)}${
                  bench?.rawOutput
                    ? `\n\n$ node skills/flagsmith-reaper/scripts/benchmark-tokens.mjs\n${bench.rawOutput}`
                    : ''
                }`}
              </pre>
            </details>
          </div>
        </section>
      )}
    </>
  );
}
