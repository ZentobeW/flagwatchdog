import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Flag,
  History,
  Play,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { AppSnapshot, IncidentRecord } from './types';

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

function statusBadgeClass(status: IncidentRecord['status']) {
  switch (status) {
    case 'AWAITING_APPROVAL':
      return 'badge warn';
    case 'VERIFIED_HEALTHY':
    case 'ROLLED_BACK':
      return 'badge on';
    case 'INVESTIGATING':
    case 'VERIFYING':
      return 'badge info';
    case 'REJECTED':
    case 'ERROR':
      return 'badge hot';
    default:
      return 'badge off';
  }
}

export default function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function copyPostMortem(inc: IncidentRecord) {
    try {
      await navigator.clipboard.writeText(buildPostMortemMarkdown(inc));
      setCopiedId(inc.id);
      setTimeout(() => setCopiedId((prev) => (prev === inc.id ? null : prev)), 2000);
    } catch {
      setBannerError('Could not copy post-mortem to clipboard.');
    }
  }

  useEffect(() => {
    const es = new EventSource('/api/stream');
    es.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data) as AppSnapshot;
        setSnapshot(parsed);
      } catch {
        // ignore malformed heartbeat
      }
    };
    es.onerror = () => {
      // EventSource automatically reconnects
    };

    // Fallback initial fetch
    fetch('/api/state')
      .then((r) => r.json())
      .then((data: AppSnapshot) => setSnapshot(data))
      .catch(() => undefined);

    return () => es.close();
  }, []);

  async function callApi(url: string, body?: Record<string, unknown>, actionKey?: string) {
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
  }

  if (!snapshot) {
    return (
      <div className="app-shell">
        <div className="empty-state">Connecting to FlagWatchdog API on port 4000...</div>
      </div>
    );
  }

  const { integration, telemetry, flags, auditLogs, incidents } = snapshot;
  const pendingIncident = incidents.find((i) => i.status === 'AWAITING_APPROVAL');
  const correlationByFlag = new Map(telemetry.correlations.map((c) => [c.flagName, c]));

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <ShieldAlert size={20} />
          </div>
          <div>
            <h1>FlagWatchdog</h1>
            <p>Autonomous Release Guardrail &amp; Human-in-the-Loop Rollback Console</p>
          </div>
        </div>

        <div className="status-pills">
          <span className={`pill ${integration.flagsmithSdkLive ? 'live' : 'sandbox'}`}>
            <span className="dot" />
            Flagsmith SDK: {integration.flagsmithSdkLive ? 'LIVE' : 'SANDBOX'}
          </span>
          <span
            className={`pill ${snapshot.mcp?.connected ? 'live' : 'sandbox'}`}
            title={
              snapshot.mcp?.connected
                ? `Connected to ${snapshot.mcp.endpoint} (${snapshot.mcp.serverName} v${snapshot.mcp.serverVersion})`
                : snapshot.mcp?.lastError || 'Connecting to Flagsmith MCP...'
            }
          >
            <span className="dot" />
            Flagsmith MCP:{' '}
            {snapshot.mcp?.connected ? `LIVE (${snapshot.mcp.toolCount} tools)` : 'OFFLINE'}
          </span>
          <span className={`pill ${integration.geminiLive ? 'live' : 'sandbox'}`}>
            <span className="dot" />
            Agent: {integration.geminiLive ? integration.geminiModel : 'FALLBACK'}
          </span>
        </div>
      </header>

      {bannerError && (
        <div
          className="approval-banner"
          style={{ borderColor: 'rgba(239,68,68,0.6)', background: 'rgba(239,68,68,0.1)' }}
        >
          <div>
            <h2 style={{ color: '#fca5a5' }}>
              <AlertTriangle size={16} /> Action Error
            </h2>
            <p>{bannerError}</p>
          </div>
          <button onClick={() => setBannerError(null)}>Dismiss</button>
        </div>
      )}

      <section className="controls-bar">
        <div className="controls-group">
          {snapshot.trafficRunning ? (
            <button
              className="danger"
              disabled={busyAction === 'traffic'}
              onClick={() => callApi('/api/traffic/stop', undefined, 'traffic')}
            >
              <Square size={14} /> Stop Checkout Traffic
            </button>
          ) : (
            <button
              className="primary"
              disabled={busyAction === 'traffic'}
              onClick={() => callApi('/api/traffic/start', undefined, 'traffic')}
            >
              <Play size={14} /> Start Checkout Traffic
            </button>
          )}

          <button
            disabled={busyAction === 'investigate'}
            onClick={() => callApi('/api/watchdog/investigate', undefined, 'investigate')}
          >
            <Bot size={15} /> Run Watchdog Agent Now
          </button>

          <button
            disabled={busyAction === 'clear'}
            onClick={() => callApi('/api/telemetry/clear', undefined, 'clear')}
          >
            <Trash2 size={14} /> Clear Telemetry
          </button>
        </div>

        <div className="controls-group">
          <button
            onClick={() =>
              callApi('/api/watchdog/auto', { enabled: !snapshot.autoWatchdogEnabled })
            }
          >
            <ShieldCheck size={15} />
            Auto-Trigger on 35% Spike:{' '}
            <strong className="mono">{snapshot.autoWatchdogEnabled ? 'ON' : 'OFF'}</strong>
          </button>
        </div>
      </section>

      {pendingIncident?.proposedRollback && (
        <section className="approval-banner">
          <div style={{ flex: 1, minWidth: 280 }}>
            <h2>
              <AlertTriangle size={18} />
              HUMAN APPROVAL REQUIRED — {pendingIncident.id} (
              {pendingIncident.proposedRollback.confidence}% confidence)
            </h2>
            <p>
              <strong>Proposed Action:</strong> Set Flagsmith flag{' '}
              <code className="mono">{pendingIncident.proposedRollback.flagName}</code> to{' '}
              <span className="badge hot">
                {pendingIncident.proposedRollback.targetEnabled ? 'ENABLED' : 'DISABLED'}
              </span>{' '}
              — {pendingIncident.proposedRollback.summary}
            </p>
            {pendingIncident.proposedRollback.evidence.length > 0 && (
              <ul className="evidence-list">
                {pendingIncident.proposedRollback.evidence.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            )}
          </div>

          <div className="approval-actions">
            <button
              className="approve"
              disabled={busyAction === 'approve'}
              onClick={() =>
                callApi(`/api/incidents/${pendingIncident.id}/approve`, undefined, 'approve')
              }
            >
              <CheckCircle2 size={16} /> Approve Surgical Rollback
            </button>
            <button
              disabled={busyAction === 'reject'}
              onClick={() =>
                callApi(`/api/incidents/${pendingIncident.id}/reject`, undefined, 'reject')
              }
            >
              <XCircle size={16} /> Reject
            </button>
          </div>
        </section>
      )}

      <main className="workspace-grid">
        <div className="stack">
          {/* Telemetry Panel */}
          <section className="panel">
            <div className="panel-header">
              <h3>
                <Activity size={15} /> Checkout Service Telemetry (POST /api/checkout)
              </h3>
              <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Window: last {telemetry.windowSize} reqs
              </span>
            </div>
            <div className="panel-body">
              <div className="kpi-row">
                <div className="kpi">
                  <div className="kpi-label">HTTP 500 Error Rate</div>
                  <div
                    className={`kpi-value mono ${
                      telemetry.errorRate >= 20 ? 'danger' : 'ok'
                    }`}
                  >
                    {telemetry.errorRate}%
                  </div>
                </div>
                <div className="kpi">
                  <div className="kpi-label">Avg Latency</div>
                  <div className="kpi-value mono">{telemetry.avgLatencyMs}ms</div>
                </div>
                <div className="kpi">
                  <div className="kpi-label">Errors / Requests</div>
                  <div className="kpi-value mono">
                    {telemetry.errorCount}/{telemetry.totalRequests}
                  </div>
                </div>
              </div>

              <div className="chart-wrap">
                <div className="chart-bars">
                  {telemetry.buckets.map((b, i) => {
                    const heightPct = Math.max(4, b.errorRate);
                    const isHot = b.errorRate >= 25;
                    const color =
                      b.total === 0
                        ? '#1f2632'
                        : isHot
                          ? 'var(--danger)'
                          : b.errors > 0
                            ? 'var(--warn)'
                            : 'var(--ok)';
                    return (
                      <div
                        key={i}
                        className="chart-bar-col"
                        title={`${b.second} | ${b.errors}/${b.total} errors (${b.errorRate}%)`}
                      >
                        <div
                          className="chart-bar"
                          style={{
                            height: b.total === 0 ? '4%' : `${Math.max(12, heightPct)}%`,
                            background: color,
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
                <div className="chart-caption mono">
                  <span>-40s</span>
                  <span>2s buckets (green = healthy, red = 500 spike)</span>
                  <span>now</span>
                </div>
              </div>
            </div>
          </section>

          {/* Flagsmith Flags + Correlation Matrix */}
          <section className="panel">
            <div className="panel-header">
              <h3>
                <Flag size={15} /> Flagsmith Flags &amp; Real-Time Error Correlation
              </h3>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Toggle <code className="mono">dynamic_pricing_v2</code> ON to trigger real 500s
              </span>
            </div>
            <div className="panel-body" style={{ paddingTop: 6, paddingBottom: 6 }}>
              <table className="flag-table">
                <thead>
                  <tr>
                    <th>Flag Name</th>
                    <th>State</th>
                    <th>Error Rate (ON vs OFF)</th>
                    <th>Delta</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {flags.map((flag) => {
                    const corr = correlationByFlag.get(flag.name);
                    const delta = corr?.errorRateDelta ?? 0;
                    return (
                      <tr key={flag.name}>
                        <td className="mono">{flag.name}</td>
                        <td>
                          <span className={`badge ${flag.enabled ? 'on' : 'off'}`}>
                            {flag.enabled ? 'ENABLED' : 'DISABLED'}
                          </span>
                        </td>
                        <td className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                          {corr
                            ? `${corr.enabledErrorRate}% vs ${corr.disabledErrorRate}%`
                            : 'No traffic yet'}
                        </td>
                        <td>
                          <span className={`badge ${delta >= 20 ? 'hot' : 'off'}`}>
                            {delta > 0 ? `+${delta}%` : `${delta}%`}
                          </span>
                        </td>
                        <td>
                          <button
                            className="toggle-btn"
                            disabled={busyAction === `flag-${flag.name}`}
                            onClick={() =>
                              callApi(
                                `/api/flags/${encodeURIComponent(flag.name)}/toggle`,
                                { enabled: !flag.enabled },
                                `flag-${flag.name}`
                              )
                            }
                          >
                            {flag.enabled ? 'Disable' : 'Enable'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Recent Checkout Requests */}
          <section className="panel">
            <div className="panel-header">
              <h3>Live Request Stream</h3>
              <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Latest {telemetry.recentEvents.length}
              </span>
            </div>
            <div className="panel-body">
              {telemetry.recentEvents.length === 0 ? (
                <div className="empty-state">
                  Click <strong>Start Checkout Traffic</strong> above to fire real requests.
                </div>
              ) : (
                <div className="log-list mono">
                  {telemetry.recentEvents.map((ev) => (
                    <div key={ev.id} className={`log-row ${ev.status >= 500 ? 'err' : ''}`}>
                      <span style={{ color: 'var(--text-muted)' }}>{formatTime(ev.timestamp)}</span>
                      <span className={`badge ${ev.status >= 500 ? 'hot' : 'on'}`}>
                        {ev.status}
                      </span>
                      <span style={{ color: 'var(--text-muted)' }}>{ev.latencyMs}ms</span>
                      <span className="truncate" title={ev.error || 'Checkout OK'}>
                        {ev.error ? ev.error : `${ev.userId} — Checkout OK`}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>

        <div className="stack">
          {/* Watchdog Agent Investigations */}
          <section className="panel">
            <div className="panel-header">
              <h3>
                <Bot size={15} /> FlagWatchdog Agent Investigations
              </h3>
              <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {incidents.length} total
              </span>
            </div>
            <div className="panel-body">
              {incidents.length === 0 ? (
                <div className="empty-state">
                  No incidents yet. Start traffic and enable{' '}
                  <code className="mono">dynamic_pricing_v2</code> to watch Gemini diagnose and
                  stage a rollback.
                </div>
              ) : (
                incidents.map((inc) => (
                  <div key={inc.id} className="incident-card">
                    <div className="incident-head">
                      <span className="mono" style={{ fontWeight: 600 }}>
                        {inc.id}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className={statusBadgeClass(inc.status)}>{inc.status}</span>
                        <button
                          className="toggle-btn"
                          onClick={() => copyPostMortem(inc)}
                          title="Copy Markdown Post-Mortem"
                        >
                          {copiedId === inc.id ? (
                            <>
                              <Check size={12} /> Copied
                            </>
                          ) : (
                            <>
                              <ClipboardCopy size={12} /> Post-Mortem
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>
                      {inc.engine} · {formatTime(inc.createdAt)}
                    </div>
                    <div style={{ fontSize: 13, marginBottom: 8 }}>{inc.triggerReason}</div>
                    {inc.verification && (
                      <div
                        className="mono"
                        style={{
                          fontSize: 12,
                          padding: '8px 10px',
                          borderRadius: 6,
                          marginBottom: 8,
                          border:
                            inc.status === 'VERIFIED_HEALTHY'
                              ? '1px solid rgba(34,197,94,0.4)'
                              : '1px solid rgba(56,189,248,0.4)',
                          background:
                            inc.status === 'VERIFIED_HEALTHY'
                              ? 'rgba(34,197,94,0.1)'
                              : 'rgba(56,189,248,0.08)',
                          color: inc.status === 'VERIFIED_HEALTHY' ? '#86efac' : '#7dd3fc',
                        }}
                      >
                        {inc.status === 'VERIFIED_HEALTHY' ? (
                          <>
                            VERIFIED RECOVERY: {inc.verification.preErrorRate}% →{' '}
                            {inc.verification.postErrorRate}% · {inc.verification.ordersProtected}{' '}
                            orders (~${inc.verification.estimatedRevenueProtected}) protected
                          </>
                        ) : (
                          <>
                            VERIFYING ROLLBACK: {inc.verification.checkedRequests}/
                            {inc.verification.targetRequests} post-rollback requests (
                            {inc.verification.postErrorRate}% errors)
                          </>
                        )}
                      </div>
                    )}
                    {inc.diagnosis && (
                      <div
                        style={{
                          fontSize: 13,
                          padding: '8px 10px',
                          background: 'var(--bg)',
                          border: '1px solid var(--border)',
                          borderRadius: 6,
                          marginBottom: 8,
                        }}
                      >
                        {cleanDiagnosis(inc.diagnosis)}
                      </div>
                    )}
                    <div className="timeline">
                      {inc.timeline.map((step, idx) => (
                        <div key={idx} className="timeline-step">
                          <strong>
                            [{formatTime(step.timestamp)}] {step.title}
                          </strong>
                          <span>{step.detail}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Flagsmith Audit Logs */}
          <section className="panel">
            <div className="panel-header">
              <h3>
                <History size={15} /> Flagsmith Audit Log
              </h3>
            </div>
            <div className="panel-body">
              {auditLogs.length === 0 ? (
                <div className="empty-state">No audit log entries found.</div>
              ) : (
                auditLogs.map((row) => (
                  <div key={row.id} className="audit-row">
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <strong className="mono" style={{ fontSize: 11, color: 'var(--info)' }}>
                        {row.author}
                      </strong>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {formatTime(row.createdAt)}
                      </span>
                    </div>
                    <div style={{ marginTop: 3 }}>{row.log}</div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
