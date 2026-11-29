import { useCallback, useEffect, useState } from 'react';
import type {
  AppSnapshot,
  IncidentRecord,
  ReaperAuditReport,
  ReaperBenchmark,
  ReaperGateCheck,
} from './types';

function formatTime(iso: string) {
  return new Date(iso).toLocaleTimeString('en-US', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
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
        ? '## Surgical Rollback Proposal (Rejected by Operator)'
        : inc.status === 'AWAITING_APPROVAL'
          ? '## Surgical Rollback Proposal (Awaiting Approval)'
          : '## Surgical Rollback Action (Human-Approved)';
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

function statusChipClass(status: IncidentRecord['status']) {
  switch (status) {
    case 'AWAITING_APPROVAL':
      return 'chip danger';
    case 'VERIFIED_HEALTHY':
    case 'ROLLED_BACK':
      return 'chip healthy';
    case 'INVESTIGATING':
    case 'VERIFYING':
      return 'chip warn';
    case 'REJECTED':
    case 'ERROR':
      return 'chip danger';
    default:
      return 'chip';
  }
}

function traceTagLabel(title: string): { label: string; cls: string } {
  if (title.includes('MCP ->')) {
    return { label: `[${title.replace('Flagsmith ', '')}]`, cls: 'trace-tag mcp' };
  }
  if (title.includes('Rollback staged')) {
    return { label: '[INTERLOCK PAUSED]', cls: 'trace-tag interlock' };
  }
  if (title.includes('Rollback executed')) {
    return { label: '[ADMIN v2 ROLLBACK]', cls: 'trace-tag mcp' };
  }
  if (title.includes('Telemetry')) {
    return { label: '[TELEMETRY]', cls: 'trace-tag' };
  }
  if (title.includes('version history')) {
    return { label: '[ADMIN v2 LEDGER]', cls: 'trace-tag' };
  }
  if (title.startsWith('Tool:')) {
    return { label: `[${title.replace('Tool: ', 'CALL ')}]`, cls: 'trace-tag' };
  }
  return { label: `[${title.toUpperCase().slice(0, 22)}]`, cls: 'trace-tag' };
}

/* Custom Oscilloscope-Threshold Brand Logo (adapts cleanly to Daylight & Night Ops) */
function FlagWatchdogLogo() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 120 120"
      width="28"
      height="28"
      fill="none"
      aria-hidden="true"
    >
      <rect x="8" y="8" width="104" height="104" rx="10" stroke="currentColor" strokeWidth="4.5" />
      <line
        x1="18"
        y1="36"
        x2="102"
        y2="36"
        stroke="var(--hairline)"
        strokeWidth="1.5"
        strokeDasharray="2 3"
      />
      <line
        x1="18"
        y1="60"
        x2="102"
        y2="60"
        stroke="var(--hairline)"
        strokeWidth="1"
        strokeDasharray="2 3"
      />
      <line
        x1="18"
        y1="84"
        x2="102"
        y2="84"
        stroke="var(--hairline)"
        strokeWidth="1.5"
        strokeDasharray="2 3"
      />
      <line
        x1="18"
        y1="46"
        x2="102"
        y2="46"
        stroke="var(--signal-danger)"
        strokeWidth="3"
        strokeDasharray="4 3"
      />
      <path
        d="M22 76H38L52 32L66 76L76 56H98"
        stroke="currentColor"
        strokeWidth="5"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
      <circle
        cx="52"
        cy="32"
        r="6"
        fill="var(--signal-danger)"
        stroke="currentColor"
        strokeWidth="2.5"
      />
      <circle cx="52" cy="32" r="1.6" fill="var(--on-accent)" />
    </svg>
  );
}

/* Monoline 1.6px Inline Hardware Icons */
function IconSun() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
      <circle cx="8" cy="8" r="3" />
      <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4" />
    </svg>
  );
}

function IconMoon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
      <path d="M13 9.8A5.5 5.5 0 0 1 6.2 3a5.5 5.5 0 1 0 6.8 6.8Z" />
    </svg>
  );
}

function IconLock() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="3" y="7" width="10" height="7" rx="1" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

function IconCopy() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="5" y="5" width="9" height="9" rx="1" />
      <path d="M11 5V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h2" />
    </svg>
  );
}

export default function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [mode, setMode] = useState<'watchdog' | 'reaper'>('watchdog');
  const [theme, setTheme] = useState<'daylight' | 'night'>('daylight');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Track 04 FlagReaper live state
  const [reaperAudit, setReaperAudit] = useState<ReaperAuditReport | null>(null);
  const [reaperBench, setReaperBench] = useState<ReaperBenchmark | null>(null);
  const [reaperGate, setReaperGate] = useState<ReaperGateCheck | null>(null);
  const [reaperLoading, setReaperLoading] = useState(false);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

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
      if (benchRes.ok) setReaperBench(benchRes);
      if (gateRes) setReaperGate(gateRes);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to load FlagReaper telemetry');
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

  // [ENTER] keyboard shortcut for guarded rollback interlock
  useEffect(() => {
    if (!pendingIncident || mode !== 'watchdog') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.repeat && document.activeElement?.tagName !== 'BUTTON') {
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
      setBannerError('Could not copy post-mortem to clipboard.');
    }
  }

  async function testGateForFlag(flagName: string) {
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

  if (!snapshot) {
    return (
      <div className="chassis">
        <div className="empty-note mono">INITIALIZING SSE LINK TO FLAGWATCHDOG (:4000)...</div>
      </div>
    );
  }

  const { integration, telemetry, flags, auditLogs, incidents } = snapshot;
  const correlationByFlag = new Map(telemetry.correlations.map((c) => [c.flagName, c]));

  const ledClass = pendingIncident
    ? 'hw-led danger'
    : investigatingIncident || activeVerifyIncident?.status === 'VERIFYING'
      ? 'hw-led warn'
      : 'hw-led';

  const guiltyCorr = pendingIncident?.proposedRollback
    ? correlationByFlag.get(pendingIncident.proposedRollback.flagName)
    : undefined;

  return (
    <>
      {/* 48px Fixed Top Instrument Bezel */}
      <header className="bezel">
        <div className="bezel-left">
          <FlagWatchdogLogo />
          <div className="wordmark">
            <span>FLAGWATCHDOG</span>
            <span className="wordmark-sep">//</span>
            <span className="wordmark-sub">RELEASE SAFETY INSTRUMENT</span>
          </div>
          <span
            className={ledClass}
            title={
              pendingIncident
                ? 'INTERLOCK ACTIVE: AWAITING HUMAN APPROVAL'
                : investigatingIncident
                  ? 'INVESTIGATING ANOMALY'
                  : 'SYSTEM NOMINAL'
            }
          />
        </div>

        <div className="bezel-center">
          <div className="heartbeat-readout tabular">
            <span className="heartbeat-live">SSE: LIVE</span>
            <span>·</span>
            <span>
              {snapshot.mcp?.connected ? `${snapshot.mcp.toolCount} MCP TOOLS` : 'MCP OFFLINE'}
            </span>
            <span>·</span>
            <span>
              {integration.geminiLive ? integration.geminiModel.toUpperCase() : 'FALLBACK'}
            </span>
            <span>·</span>
            <span>ENV: {integration.flagsmithSdkLive ? 'DEVELOPMENT' : 'SANDBOX'}</span>
          </div>
        </div>

        <div className="bezel-right">
          <div className="segmented" role="tablist" aria-label="Workspace Mode">
            <button
              role="tab"
              aria-selected={mode === 'watchdog'}
              className={`seg-btn ${mode === 'watchdog' ? 'active' : ''}`}
              onClick={() => setMode('watchdog')}
            >
              WATCHDOG [T02]
            </button>
            <button
              role="tab"
              aria-selected={mode === 'reaper'}
              className={`seg-btn ${mode === 'reaper' ? 'active' : ''}`}
              onClick={() => setMode('reaper')}
            >
              FLAGREAPER [T04]
            </button>
          </div>

          <button
            className="theme-btn"
            onClick={() => setTheme((t) => (t === 'daylight' ? 'night' : 'daylight'))}
            aria-label="Toggle Daylight and Night Ops theme"
          >
            {theme === 'daylight' ? <IconMoon /> : <IconSun />}
            {theme === 'daylight' ? 'NIGHT OPS' : 'DAYLIGHT'}
          </button>
        </div>
      </header>

      <main className="chassis">
        {bannerError && (
          <div className="interlock-bay">
            <div className="interlock-inner">
              <div>
                <div className="interlock-eyebrow">SYSTEM FAULT</div>
                <div className="mono">{bannerError}</div>
              </div>
              <button className="btn-hw" onClick={() => setBannerError(null)}>
                DISMISS
              </button>
            </div>
          </div>
        )}

        {/* Safety Interlock Bay — Activates ONLY when Gemini stages AWAITING_APPROVAL */}
        {mode === 'watchdog' && pendingIncident?.proposedRollback && (
          <section className="interlock-bay" aria-live="assertive">
            <div className="hazard-strip" />
            <div className="interlock-inner">
              <div>
                <div className="interlock-eyebrow">
                  <IconLock />
                  SAFETY INTERLOCK ENGAGED · {pendingIncident.id} · HUMAN AUTHORIZATION REQUIRED
                </div>
                <h2 className="interlock-title">
                  Stage Flagsmith v2 Rollback:{' '}
                  <span className="mono">{pendingIncident.proposedRollback.flagName}</span> →{' '}
                  {pendingIncident.proposedRollback.targetEnabled ? 'ON' : 'OFF'}
                </h2>
                <div className="interlock-metrics tabular">
                  <span className="interlock-chip hot">
                    CONFIDENCE: {pendingIncident.proposedRollback.confidence}%
                  </span>
                  {guiltyCorr && (
                    <span className="interlock-chip">
                      {guiltyCorr.comparable
                        ? `ERROR DELTA: ON ${guiltyCorr.enabledErrorRate}% vs OFF ${guiltyCorr.disabledErrorRate}% (+${guiltyCorr.errorRateDelta}%)`
                        : `ERROR RATE (ON): ${guiltyCorr.enabledErrorRate}% (NO OFF BASELINE)`}
                    </span>
                  )}
                  <span className="interlock-chip">ACTION: PUBLISH FLAGSMITH v2 VERSION</span>
                </div>
                {pendingIncident.proposedRollback.evidence.length > 0 && (
                  <ul className="interlock-evidence">
                    {pendingIncident.proposedRollback.evidence.map((ev, idx) => (
                      <li key={idx}>{ev}</li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="interlock-controls">
                <button
                  className="btn-interlock"
                  disabled={busyAction === 'approve'}
                  onClick={() =>
                    callApi(`/api/incidents/${pendingIncident.id}/approve`, undefined, 'approve')
                  }
                >
                  <span>AUTHORIZE SURGICAL ROLLBACK</span>
                  <span className="keycap">ENTER</span>
                </button>
                <button
                  className="btn-hw"
                  disabled={busyAction === 'reject'}
                  onClick={() =>
                    callApi(`/api/incidents/${pendingIncident.id}/reject`, undefined, 'reject')
                  }
                >
                  DECLINE &amp; HOLD FLAG STATE
                </button>
              </div>
            </div>
            <div className="hazard-strip" />
          </section>
        )}

        {mode === 'watchdog' ? (
          /* ================= TRACK 02: WATCHDOG CONTROL ROOM ================= */
          <div className="control-room">
            {/* LEFT RAIL (332px) — Signal Generator + Physical Flag Control Rack + v2 Ledger */}
            <aside className="column">
              <section className="panel">
                <div className="panel-head">
                  <h3 className="panel-label">01 / Signal Generator</h3>
                  <span className="panel-meta">
                    {snapshot.trafficRunning ? 'ACTIVE 1.5 RPS' : 'IDLE'}
                  </span>
                </div>
                <div className="panel-body">
                  <div className="siggen-grid">
                    <button
                      className={`btn-hw ${!snapshot.trafficRunning ? 'primary' : ''}`}
                      disabled={busyAction === 'traffic'}
                      onClick={() => callApi('/api/traffic/stop', undefined, 'traffic')}
                    >
                      IDLE
                    </button>
                    <button
                      className={`btn-hw ${snapshot.trafficRunning ? 'active-danger' : ''}`}
                      disabled={busyAction === 'traffic'}
                      onClick={() => callApi('/api/traffic/start', undefined, 'traffic')}
                    >
                      RUN TRAFFIC
                    </button>
                    <button
                      className="btn-hw"
                      disabled={busyAction === 'burst'}
                      onClick={() => callApi('/api/traffic/burst', undefined, 'burst')}
                    >
                      BURST x6
                    </button>
                  </div>
                  <div className="siggen-footer">
                    <button
                      className="btn-hw"
                      style={{ flex: 1 }}
                      disabled={busyAction === 'investigate'}
                      onClick={() => callApi('/api/watchdog/investigate', undefined, 'investigate')}
                    >
                      TRIGGER AGENT
                    </button>
                    <button
                      className="btn-hw"
                      disabled={busyAction === 'clear'}
                      onClick={() => callApi('/api/telemetry/clear', undefined, 'clear')}
                    >
                      RESET
                    </button>
                  </div>
                  <div className="siggen-footer" style={{ marginTop: 8 }}>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--mute)' }}>
                      AUTO-INTERLOCK (≥35%)
                    </span>
                    <button
                      className="btn-hw"
                      onClick={() =>
                        callApi('/api/watchdog/auto', { enabled: !snapshot.autoWatchdogEnabled })
                      }
                    >
                      {snapshot.autoWatchdogEnabled ? 'ARMED' : 'DISARMED'}
                    </button>
                  </div>
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <h3 className="panel-label">02 / Flag Control Rack</h3>
                  <span className="panel-meta">FLAGSMITH v2</span>
                </div>
                <div className="panel-body">
                  <div className="flag-rack">
                    {flags.map((flag) => {
                      const corr = correlationByFlag.get(flag.name);
                      const comparable = Boolean(corr?.comparable);
                      const delta = corr?.errorRateDelta ?? null;
                      const isHot = comparable && delta !== null && delta >= 20;
                      return (
                        <div key={flag.name} className={`flag-slot ${isHot ? 'fault' : ''}`}>
                          <div className="flag-slot-top">
                            <span className="flag-key">{flag.name}</span>
                            <button
                              className="rocker"
                              role="switch"
                              aria-checked={flag.enabled}
                              aria-label={`Toggle ${flag.name}`}
                              disabled={busyAction === `flag-${flag.name}`}
                              onClick={() =>
                                callApi(
                                  `/api/flags/${encodeURIComponent(flag.name)}/toggle`,
                                  { enabled: !flag.enabled },
                                  `flag-${flag.name}`
                                )
                              }
                            >
                              <span className={`rocker-half ${!flag.enabled ? 'active-off' : ''}`}>
                                OFF
                              </span>
                              <span
                                className={`rocker-half ${flag.enabled ? 'active-on' : ''} ${
                                  isHot ? 'hot' : ''
                                }`}
                              >
                                ON
                              </span>
                            </button>
                          </div>

                          <div className="flag-meta-row tabular">
                            <span>
                              {!corr
                                ? 'NO TRAFFIC YET'
                                : comparable
                                  ? `ON ${corr.enabledErrorRate}% · OFF ${corr.disabledErrorRate}%`
                                  : corr.enabledRequests > 0
                                    ? `ALWAYS ON (${corr.enabledErrorRate}% ERR)`
                                    : `ALWAYS OFF (${corr.disabledErrorRate}% ERR)`}
                            </span>
                            <span
                              style={{
                                fontWeight: 600,
                                color: isHot ? 'var(--signal-danger)' : 'var(--mute)',
                              }}
                            >
                              {comparable && delta !== null
                                ? `Δ ${delta > 0 ? `+${delta}%` : `${delta}%`}`
                                : 'Δ N/A'}
                            </span>
                          </div>
                          <div className="corr-track">
                            <div
                              className={`corr-fill ${isHot ? 'hot' : ''}`}
                              style={{
                                width: `${
                                  comparable
                                    ? Math.min(100, Math.max(0, corr?.enabledErrorRate ?? 0))
                                    : 0
                                }%`,
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <h3 className="panel-label">03 / Flagsmith v2 Ledger</h3>
                  <span className="panel-meta">{auditLogs.length} REVS</span>
                </div>
                <div className="panel-body" style={{ paddingTop: 6, paddingBottom: 6 }}>
                  {auditLogs.length === 0 ? (
                    <div className="empty-note">No version entries recorded.</div>
                  ) : (
                    auditLogs.slice(0, 6).map((row) => (
                      <div key={row.id} className="ledger-row">
                        <div
                          className="mono"
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            fontSize: 10.5,
                            color: 'var(--mute)',
                          }}
                        >
                          <span>{row.author}</span>
                          <span>{formatTime(row.createdAt)}</span>
                        </div>
                        <div style={{ marginTop: 2, color: 'var(--body)' }}>{row.log}</div>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </aside>

            {/* MAIN STAGE — Oscilloscope Telemetry + 10-LED Verification + Dark MCP Flight Recorder */}
            <section className="column">
              <div className="panel">
                <div className="panel-head">
                  <h3 className="panel-label">04 / Checkout Service Oscilloscope</h3>
                  <span className="panel-meta">POST /api/checkout · 2s BUCKETS</span>
                </div>

                <div className="scope-readouts tabular">
                  <div className="scope-cell">
                    <div className="scope-k">HTTP 500 Error Rate</div>
                    <div
                      className={`scope-v ${telemetry.errorRate >= 20 ? 'danger' : 'healthy'}`}
                    >
                      {telemetry.errorRate.toFixed(1)}%
                    </div>
                  </div>
                  <div className="scope-cell">
                    <div className="scope-k">Avg Latency</div>
                    <div className="scope-v">{telemetry.avgLatencyMs}ms</div>
                  </div>
                  <div className="scope-cell">
                    <div className="scope-k">Faults / Window</div>
                    <div className="scope-v">
                      {telemetry.errorCount}/{telemetry.totalRequests}
                    </div>
                  </div>
                </div>

                {/* 10-Segment Hardware LED Post-Rollback Verification Strip */}
                {activeVerifyIncident?.verification && (
                  <div
                    className={`verify-strip ${
                      activeVerifyIncident.status === 'VERIFIED_HEALTHY' ? 'healthy' : ''
                    }`}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                      <div className="led-row" aria-label="10-request verification LED bar">
                        {Array.from({ length: activeVerifyIncident.verification.targetRequests }).map(
                          (_, idx) => {
                            const filled = idx < activeVerifyIncident.verification!.checkedRequests;
                            const cls = !filled
                              ? 'led-seg'
                              : activeVerifyIncident.status === 'VERIFIED_HEALTHY'
                                ? 'led-seg lit-ok'
                                : 'led-seg lit-verify';
                            return <span key={idx} className={cls} />;
                          }
                        )}
                      </div>
                      <span className="mono tabular" style={{ fontSize: 12, fontWeight: 600 }}>
                        {activeVerifyIncident.status === 'VERIFIED_HEALTHY'
                          ? `VERIFIED_HEALTHY · ${activeVerifyIncident.verification.preErrorRate}% → ${activeVerifyIncident.verification.postErrorRate}% · ${activeVerifyIncident.verification.ordersProtected} ORDERS (~$${activeVerifyIncident.verification.estimatedRevenueProtected}) PROTECTED`
                          : `VERIFYING ROLLBACK · ${activeVerifyIncident.verification.checkedRequests}/${activeVerifyIncident.verification.targetRequests} HEALTHY REQS`}
                      </span>
                    </div>
                    <button
                      className="btn-hw"
                      onClick={() => copyPostMortem(activeVerifyIncident)}
                    >
                      <IconCopy />
                      {copiedId === activeVerifyIncident.id
                        ? 'COPIED POST-MORTEM'
                        : 'EXPORT POST-MORTEM (.MD)'}
                    </button>
                  </div>
                )}

                <div className="panel-body">
                  <div className="scope-well">
                    <div className="threshold-line">
                      <span className="threshold-tag">35% INTERLOCK THRESHOLD</span>
                    </div>
                    <div className="scope-bars">
                      {telemetry.buckets.map((b, i) => {
                        const cls =
                          b.total === 0
                            ? 'scope-bar idle'
                            : b.errorRate >= 35
                              ? 'scope-bar hot'
                              : b.errors > 0
                                ? 'scope-bar warn'
                                : 'scope-bar ok';
                        return (
                          <div
                            key={i}
                            className="scope-bar-col"
                            title={`${b.second} · ${b.errors}/${b.total} errors (${b.errorRate}%)`}
                          >
                            <div
                              className={cls}
                              style={{
                                height: b.total === 0 ? '4%' : `${Math.max(12, b.errorRate)}%`,
                              }}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <div className="scope-axis tabular">
                    <span>T-40s</span>
                    <span>THRESHOLD: 35% HTTP 500 · WINDOW: {telemetry.windowSize} REQS</span>
                    <span>T-0s (LIVE)</span>
                  </div>
                </div>
              </div>

              {/* Inverted Dark MCP & Gemini Flight Recorder Terminal */}
              <section className="terminal-island">
                <div className="terminal-head">
                  <div className="terminal-title">
                    <span>05 / MCP &amp; GEMINI FLIGHT RECORDER</span>
                    <span className="panel-meta" style={{ color: 'var(--terminal-mute)' }}>
                      {snapshot.mcp?.connected
                        ? `mcp.flagsmith.com v${snapshot.mcp.serverVersion}`
                        : 'REST FALLBACK'}
                    </span>
                  </div>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--terminal-mute)' }}>
                    {incidents.length} INCIDENT{incidents.length === 1 ? '' : 'S'}
                  </span>
                </div>

                <div className="terminal-body">
                  {incidents.length === 0 ? (
                    <div className="empty-note" style={{ color: 'var(--terminal-mute)' }}>
                      Flight recorder armed. Start traffic and flip{' '}
                      <strong>dynamic_pricing_v2</strong> ON to capture live MCP + Gemini trace.
                    </div>
                  ) : (
                    incidents.map((inc) => (
                      <div key={inc.id} className="inc-block">
                        <div className="inc-top">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <strong style={{ color: 'var(--terminal-ink)' }}>{inc.id}</strong>
                            <span className={statusChipClass(inc.status)}>{inc.status}</span>
                            <span style={{ color: 'var(--terminal-mute)', fontSize: 11 }}>
                              {inc.engine} · {formatTime(inc.createdAt)}
                            </span>
                          </div>
                          <button className="btn-hw" onClick={() => copyPostMortem(inc)}>
                            <IconCopy />
                            {copiedId === inc.id ? 'COPIED' : 'POST-MORTEM .MD'}
                          </button>
                        </div>

                        <div style={{ color: 'var(--terminal-mute)', fontSize: 11.5 }}>
                          TRIGGER: {inc.triggerReason}
                        </div>

                        {inc.diagnosis && (
                          <div className="inc-diagnosis">{cleanDiagnosis(inc.diagnosis)}</div>
                        )}

                        <div className="trace-list">
                          {inc.timeline.map((step, idx) => {
                            const tag = traceTagLabel(step.title);
                            return (
                              <div key={idx} className="trace-row">
                                <span className="trace-time">{formatTime(step.timestamp)}</span>
                                <span className={tag.cls} title={step.title}>
                                  {tag.label}
                                </span>
                                <span className="trace-detail">{step.detail}</span>
                              </div>
                            );
                          })}
                        </div>

                        {inc.proposedRollback && (
                          <details className="evidence-fold">
                            <summary>Inspect staged rollback JSON payload</summary>
                            <pre>{JSON.stringify(inc.proposedRollback, null, 2)}</pre>
                          </details>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* Live Checkout Request Stream */}
              <section className="panel">
                <div className="panel-head">
                  <h3 className="panel-label">06 / Live Request Stream</h3>
                  <span className="panel-meta">LATEST {telemetry.recentEvents.length}</span>
                </div>
                <div className="panel-body">
                  {telemetry.recentEvents.length === 0 ? (
                    <div className="empty-note">
                      Use the Signal Generator on the left to stream real Flagsmith-gated checkout
                      requests.
                    </div>
                  ) : (
                    <div className="stream-list">
                      {telemetry.recentEvents.map((ev) => (
                        <div key={ev.id} className={`stream-row ${ev.status >= 500 ? 'err' : ''}`}>
                          <span style={{ color: 'var(--mute)' }}>{formatTime(ev.timestamp)}</span>
                          <span className={`chip ${ev.status >= 500 ? 'danger' : 'healthy'}`}>
                            {ev.status}
                          </span>
                          <span style={{ color: 'var(--mute)' }}>{ev.latencyMs}ms</span>
                          <span className="truncate" title={ev.error || 'Checkout OK'}>
                            {ev.error ? ev.error : `${ev.userId} · Checkout OK`}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            </section>
          </div>
        ) : (
          /* ================= TRACK 04: FLAGREAPER AGENT SKILL VIEW ================= */
          <div className="reaper-grid">
            <div className="column">
              {/* Token Efficiency Gauge */}
              <section className="panel">
                <div className="panel-head">
                  <h3 className="panel-label">01 / Measured Token Efficiency Gauge</h3>
                  <button
                    className="btn-hw"
                    disabled={reaperLoading}
                    onClick={() => void loadReaperData()}
                  >
                    {reaperLoading ? 'RUNNING...' : 'RE-RUN BENCHMARK'}
                  </button>
                </div>
                <div className="panel-body">
                  {reaperBench ? (
                    <>
                      <div className="gauge-hero">
                        <div>
                          <div className="scope-k">Measured Context Savings (Live Flagsmith)</div>
                          <div className="gauge-pct tabular">-{reaperBench.reductionPct}% TOKENS</div>
                        </div>
                        <span className="chip healthy">skills/flagsmith-reaper/SKILL.md</span>
                      </div>
                      <div className="bar-compare">
                        <div>
                          <div className="bar-row-head tabular">
                            <span>RAW FLAGSMITH API/CLI JSON DUMP</span>
                            <span>
                              {reaperBench.naiveChars.toLocaleString()} chars (~
                              {reaperBench.naiveTokens.toLocaleString()} tokens)
                            </span>
                          </div>
                          <div className="bar-track">
                            <div className="bar-fill-naive" style={{ width: '100%' }} />
                          </div>
                        </div>
                        <div>
                          <div className="bar-row-head tabular">
                            <span style={{ color: 'var(--signal-healthy)', fontWeight: 600 }}>
                              FLAGREAPER COMPACT PROJECTION (--compact)
                            </span>
                            <span style={{ color: 'var(--signal-healthy)', fontWeight: 600 }}>
                              {reaperBench.skillChars.toLocaleString()} chars (~
                              {reaperBench.skillTokens.toLocaleString()} tokens)
                            </span>
                          </div>
                          <div className="bar-track">
                            <div
                              className="bar-fill-skill"
                              style={{
                                width: `${Math.max(
                                  4,
                                  Math.round((reaperBench.skillTokens / Math.max(1, reaperBench.naiveTokens)) * 100)
                                )}%`,
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="empty-note mono">Running live token-efficiency benchmark...</div>
                  )}
                </div>
              </section>

              {/* 4-Way Classification Matrix */}
              <section className="panel">
                <div className="panel-head">
                  <h3 className="panel-label">02 / 4-Way Flag Lifecycle Classification</h3>
                  <span className="panel-meta">
                    {reaperAudit ? `${reaperAudit.project} · ${reaperAudit.env}` : 'SCANNING'}
                  </span>
                </div>
                <div className="panel-body">
                  {reaperAudit ? (
                    <div className="class-grid">
                      <div className="class-box">
                        <div className="class-head">
                          <span className="chip danger">KILLED_IN_CODE</span>
                          <span className="mono">{reaperAudit.killed_in_code.length}</span>
                        </div>
                        {reaperAudit.killed_in_code.length === 0 ? (
                          <div className="panel-meta">None detected.</div>
                        ) : (
                          reaperAudit.killed_in_code.map((item) => (
                            <div key={item.flag} style={{ marginBottom: 8 }}>
                              <div className="flag-key" style={{ marginBottom: 4 }}>
                                {item.flag}
                              </div>
                              <div>
                                {item.refs.slice(0, 5).map((r) => (
                                  <span key={r} className="ref-pill">
                                    {r}
                                  </span>
                                ))}
                              </div>
                            </div>
                          ))
                        )}
                      </div>

                      <div className="class-box">
                        <div className="class-head">
                          <span className="chip warn">ORPHAN_IN_FLAGSMITH</span>
                          <span className="mono">{reaperAudit.orphan_in_flagsmith.length}</span>
                        </div>
                        {reaperAudit.orphan_in_flagsmith.length === 0 ? (
                          <div className="panel-meta">None detected.</div>
                        ) : (
                          reaperAudit.orphan_in_flagsmith.map((item) => (
                            <div key={item.flag} style={{ marginBottom: 8 }}>
                              <div className="flag-key">{item.flag}</div>
                              <div className="panel-meta">
                                0 code refs · updated {item.updated}
                              </div>
                            </div>
                          ))
                        )}
                      </div>

                      <div className="class-box">
                        <div className="class-head">
                          <span className="chip danger">GHOST_IN_CODE</span>
                          <span className="mono">{reaperAudit.ghost_in_code.length}</span>
                        </div>
                        {reaperAudit.ghost_in_code.length === 0 ? (
                          <div className="panel-meta">0 missing flags in codebase.</div>
                        ) : (
                          reaperAudit.ghost_in_code.map((item) => (
                            <div key={item.flag}>
                              <div className="flag-key">{item.flag}</div>
                            </div>
                          ))
                        )}
                      </div>

                      <div className="class-box">
                        <div className="class-head">
                          <span className="chip healthy">ACTIVE_IN_CODE</span>
                          <span className="mono">{reaperAudit.active_in_code.length}</span>
                        </div>
                        {reaperAudit.active_in_code.map((item) => (
                          <div
                            key={item.flag}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              marginBottom: 4,
                            }}
                          >
                            <span className="flag-key">{item.flag}</span>
                            <span className="panel-meta">{item.refs} refs</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="empty-note mono">Scanning Flagsmith + repository...</div>
                  )}
                </div>
              </section>
            </div>

            {/* Right Column — Physical Safety Lockout Tag + Terminal Output */}
            <div className="column">
              <section className="panel">
                <div className="panel-head">
                  <h3 className="panel-label">03 / Production Archive Lockout Gate</h3>
                  <span className="panel-meta">DRY-RUN DEFAULT</span>
                </div>
                <div className="panel-body">
                  <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                    <button
                      className="btn-hw"
                      disabled={busyAction === 'gate-dynamic_pricing_v2'}
                      onClick={() => void testGateForFlag('dynamic_pricing_v2')}
                    >
                      TEST GATE: dynamic_pricing_v2
                    </button>
                    <button
                      className="btn-hw"
                      disabled={busyAction === 'gate-show_demo_button'}
                      onClick={() => void testGateForFlag('show_demo_button')}
                    >
                      TEST GATE: show_demo_button
                    </button>
                  </div>

                  {reaperGate && (
                    <div
                      className="lockout-tag"
                      style={{
                        borderColor: reaperGate.blocked
                          ? 'var(--signal-danger)'
                          : 'var(--signal-healthy)',
                      }}
                    >
                      {reaperGate.blocked && <div className="hazard-strip" />}
                      <div className="lockout-body">
                        <div
                          className="mono"
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            letterSpacing: '0.06em',
                            color: reaperGate.blocked
                              ? 'var(--signal-danger)'
                              : 'var(--signal-healthy)',
                            marginBottom: 6,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                          }}
                        >
                          <IconLock />
                          {reaperGate.blocked
                            ? 'LOCKOUT ENGAGED · ARCHIVE BLOCKED'
                            : `DRY-RUN CLEARED · ${reaperGate.flag}`}
                        </div>
                        <div style={{ fontSize: 12.5, color: 'var(--body)' }}>
                          {reaperGate.reason || reaperGate.nextStep}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </section>

              <section className="terminal-island">
                <div className="terminal-head">
                  <span className="terminal-title">04 / FlagReaper CLI Output</span>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--terminal-mute)' }}>
                    --apply --confirm-merged-pr REQUIRED
                  </span>
                </div>
                <div className="terminal-body">
                  <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 11.5 }}>
                    {reaperAudit
                      ? `$ node skills/flagsmith-reaper/scripts/audit-flags.mjs --compact\n${JSON.stringify(
                          reaperAudit
                        )}\n\n$ node skills/flagsmith-reaper/scripts/benchmark-tokens.mjs\n${
                          reaperBench?.rawOutput || ''
                        }`
                      : 'Awaiting live FlagReaper script run...'}
                  </pre>
                </div>
              </section>
            </div>
          </div>
        )}
      </main>
    </>
  );
}
