import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { config } from './config.js';
import {
  getAdminContextInfo,
  getRecentAuditLogs,
  listFlagStates,
  setFlagEnabled,
} from './flagsmith.js';
import { callFlagsmithMcpTool, getMcpStatus } from './flagsmithMcp.js';
import { getEventsSince, getTelemetrySummary, notifyStateChange } from './telemetry.js';

const INCIDENTS_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../.watchdog-incidents.json'
);

export type IncidentStatus =
  | 'INVESTIGATING'
  | 'AWAITING_APPROVAL'
  | 'VERIFYING'
  | 'VERIFIED_HEALTHY'
  | 'ROLLED_BACK'
  | 'REJECTED'
  | 'NO_ACTION_NEEDED'
  | 'ERROR';

export interface VerificationMetrics {
  rolledBackAt: string;
  preErrorRate: number;
  postErrorRate: number;
  checkedRequests: number;
  targetRequests: number;
  ordersProtected: number;
  estimatedRevenueProtected: number;
}

export interface AgentTimelineStep {
  timestamp: string;
  kind: 'tool_call' | 'tool_result' | 'analysis' | 'decision' | 'action';
  title: string;
  detail: string;
}

export interface ProposedRollback {
  flagName: string;
  targetEnabled: boolean;
  confidence: number;
  summary: string;
  evidence: string[];
}

export interface IncidentRecord {
  id: string;
  createdAt: string;
  updatedAt: string;
  triggerReason: string;
  status: IncidentStatus;
  engine: string;
  diagnosis?: string;
  proposedRollback?: ProposedRollback;
  verification?: VerificationMetrics;
  timeline: AgentTimelineStep[];
}

function loadPersistedIncidents(): IncidentRecord[] {
  try {
    if (fs.existsSync(INCIDENTS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(INCIDENTS_FILE, 'utf8'));
      if (Array.isArray(parsed)) return parsed.slice(0, 15) as IncidentRecord[];
    }
  } catch {
    // ignore corrupt local cache
  }
  return [];
}

function saveIncidents(list: IncidentRecord[]): void {
  try {
    fs.writeFileSync(INCIDENTS_FILE, JSON.stringify(list.slice(0, 15), null, 2), 'utf8');
  } catch {
    // non-fatal persistence failure
  }
}

const incidents: IncidentRecord[] = loadPersistedIncidents();
let activeInvestigation = false;
let lastRollbackTimestampMs = 0;

export function getLastRollbackTimestampMs(): number {
  return lastRollbackTimestampMs;
}

export function listIncidents(): IncidentRecord[] {
  return incidents;
}

export function getActiveIncident(): IncidentRecord | undefined {
  return incidents.find(
    (inc) =>
      inc.status === 'INVESTIGATING' ||
      inc.status === 'AWAITING_APPROVAL' ||
      inc.status === 'VERIFYING'
  );
}

function pushStep(incident: IncidentRecord, step: Omit<AgentTimelineStep, 'timestamp'>): void {
  incident.timeline.push({
    ...step,
    timestamp: new Date().toISOString(),
  });
  incident.updatedAt = new Date().toISOString();
  saveIncidents(incidents);
  notifyStateChange();
}

const AGENT_SYSTEM_INSTRUCTION = `You are FlagWatchdog, an autonomous production release-safety agent connected to Flagsmith.
When alerted to an error spike:
1. Call get_telemetry_summary to inspect live error rates, stack traces, and per-flag error correlation.
2. Call get_flagsmith_states and get_flagsmith_audit_logs to identify recently toggled or guilty flags.
3. Cross-reference stack traces, correlation deltas, and Flagsmith version/audit timestamps.
4. ONLY call propose_flag_rollback if the guilty flag is CURRENTLY enabled (enabled: true) in get_flagsmith_states. Never propose disabling a flag that is already disabled. Never claim you already rolled back the flag—human approval is mandatory.
5. Finish with a concise, plain-text root-cause diagnosis (2-3 sentences, no markdown headings).`;

const AGENT_TOOLS = [
  {
    type: 'function' as const,
    name: 'get_telemetry_summary',
    description:
      'Returns live HTTP error rates, top error stack traces, and per-flag error correlation statistics.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'get_flagsmith_states',
    description: 'Lists current Flagsmith feature flags, enabled status, and values.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'get_flagsmith_audit_logs',
    description: 'Fetches recent Flagsmith audit log entries showing who changed which flag and when.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'propose_flag_rollback',
    description:
      'Stages a surgical rollback of a guilty Flagsmith flag for explicit human-in-the-loop approval.',
    parameters: {
      type: 'object',
      properties: {
        flagName: {
          type: 'string',
          description: 'Exact Flagsmith feature flag name to roll back.',
        },
        targetEnabled: {
          type: 'boolean',
          description: 'Target enabled state (usually false to disable the faulty rollout).',
        },
        confidence: {
          type: 'number',
          description: 'Confidence score from 0 to 100.',
        },
        summary: {
          type: 'string',
          description: 'One-sentence explanation of why this rollback stops the incident.',
        },
        evidence: {
          type: 'array',
          items: { type: 'string' },
          description: '2-4 concrete evidence bullet points from telemetry and Flagsmith audit logs.',
        },
      },
      required: ['flagName', 'targetEnabled', 'confidence', 'summary', 'evidence'],
    },
  },
];

async function runTool(
  name: string,
  args: Record<string, unknown>,
  incident: IncidentRecord
): Promise<string> {
  pushStep(incident, {
    kind: 'tool_call',
    title: `Tool: ${name}`,
    detail: Object.keys(args).length ? JSON.stringify(args) : 'No arguments',
  });

  if (name === 'get_telemetry_summary') {
    const summary = getTelemetrySummary(60);
    const compact = {
      totalRequests: summary.totalRequests,
      errorCount: summary.errorCount,
      errorRatePercent: summary.errorRate,
      topErrors: summary.topErrors.map((e) => ({
        message: e.message,
        count: e.count,
      })),
      correlations: summary.correlations,
    };
    const topCorr = compact.correlations.find((c) => c.comparable) || compact.correlations[0];
    pushStep(incident, {
      kind: 'tool_result',
      title: 'Telemetry collected',
      detail: `Error rate ${compact.errorRatePercent}% (${compact.errorCount}/${compact.totalRequests} reqs). Top correlation: ${topCorr?.flagName ?? 'none'} (${topCorr?.comparable ? `+${topCorr.errorRateDelta}%` : 'always-on baseline'}).`,
    });
    return JSON.stringify(compact);
  }

  if (name === 'get_flagsmith_states') {
    const flags = await listFlagStates();
    const ctx = await getAdminContextInfo();
    let mcpUsed = false;
    let mcpDetail = '';

    if (ctx && getMcpStatus().connected) {
      const mcpRes = await callFlagsmithMcpTool('list_project_features', {
        project_pk: ctx.projectId,
        environment: ctx.environmentId,
        page_size: 20,
      });
      if (mcpRes.ok && mcpRes.text) {
        mcpUsed = true;
        mcpDetail = ` [MCP ok: ${mcpRes.text.length} chars]`;
      } else {
        mcpDetail = ` [MCP fallback: ${mcpRes.error || 'unknown error'}]`;
      }
    }

    pushStep(incident, {
      kind: 'tool_result',
      title: mcpUsed
        ? 'Flagsmith MCP -> list_project_features'
        : 'Flagsmith states fetched (REST fallback)',
      detail: flags.map((f) => `${f.name}=${f.enabled ? 'ON' : 'OFF'}`).join(', ') + mcpDetail,
    });
    return JSON.stringify({
      transport: mcpUsed ? 'flagsmith-mcp (https://mcp.flagsmith.com)' : 'flagsmith-rest',
      flags,
    });
  }

  if (name === 'get_flagsmith_audit_logs') {
    const logs = await getRecentAuditLogs(8);
    const ctx = await getAdminContextInfo();
    let healthSummary: string | undefined;

    if (ctx && getMcpStatus().connected) {
      const mcpHealth = await callFlagsmithMcpTool('get_feature_health_events', {
        project_pk: String(ctx.projectId),
      });
      if (mcpHealth.ok && mcpHealth.text) {
        healthSummary = mcpHealth.text.slice(0, 300);
        pushStep(incident, {
          kind: 'tool_result',
          title: 'Flagsmith MCP -> get_feature_health_events',
          detail: healthSummary || 'Queried Flagsmith Feature Health events via MCP.',
        });
      } else {
        pushStep(incident, {
          kind: 'tool_result',
          title: 'Flagsmith MCP -> get_feature_health_events (error)',
          detail: mcpHealth.error || 'MCP call failed',
        });
      }
    }

    pushStep(incident, {
      kind: 'tool_result',
      title: 'Flagsmith v2 version history fetched',
      detail: logs[0] ? `Latest: "${logs[0].log}" by ${logs[0].author}` : 'No recent audit logs.',
    });
    return JSON.stringify({ auditLogs: logs, mcpHealthEvents: healthSummary });
  }

  if (name === 'propose_flag_rollback') {
    const proposed: ProposedRollback = {
      flagName: String(args.flagName || ''),
      targetEnabled: Boolean(args.targetEnabled),
      confidence: Number(args.confidence || 90),
      summary: String(args.summary || 'Disable faulty flag to stop 500 error spike.'),
      evidence: Array.isArray(args.evidence) ? args.evidence.map(String) : [],
    };
    incident.proposedRollback = proposed;
    incident.status = 'AWAITING_APPROVAL';
    pushStep(incident, {
      kind: 'decision',
      title: `Rollback staged: ${proposed.flagName} -> ${proposed.targetEnabled ? 'ON' : 'OFF'}`,
      detail: `Paused at Human-in-the-Loop approval gate (${proposed.confidence}% confidence).`,
    });
    return JSON.stringify({
      staged: true,
      status: 'AWAITING_HUMAN_APPROVAL',
      message: 'Rollback proposal recorded and awaiting operator click.',
    });
  }

  return JSON.stringify({ error: `Unknown tool ${name}` });
}

async function runHeuristicFallback(incident: IncidentRecord): Promise<void> {
  const telemetryJson = await runTool('get_telemetry_summary', {}, incident);
  await runTool('get_flagsmith_states', {}, incident);
  await runTool('get_flagsmith_audit_logs', {}, incident);

  const telemetry = JSON.parse(telemetryJson) as {
    errorRatePercent: number;
    topErrors: Array<{ message: string; count: number }>;
    correlations: Array<{
      flagName: string;
      enabledErrorRate: number;
      disabledErrorRate: number;
      comparable: boolean;
      errorRateDelta: number | null;
    }>;
  };

  // Prefer flags with true ON/OFF comparison delta, or explicitly named in stack trace
  const stackFlagMatch = telemetry.topErrors[0]?.message.match(/\[flag=([a-zA-Z0-9_-]+)\]/);
  const suspect =
    telemetry.correlations.find(
      (c) => c.comparable && c.errorRateDelta !== null && c.errorRateDelta >= 20
    ) ||
    (stackFlagMatch
      ? telemetry.correlations.find((c) => c.flagName === stackFlagMatch[1])
      : undefined);

  if (suspect) {
    const delta = suspect.errorRateDelta ?? suspect.enabledErrorRate;
    await runTool(
      'propose_flag_rollback',
      {
        flagName: suspect.flagName,
        targetEnabled: false,
        confidence: Math.min(99, Math.round(65 + delta * 0.35)),
        summary: `Disable ${suspect.flagName} immediately to halt the ${telemetry.errorRatePercent}% HTTP 500 spike.`,
        evidence: [
          suspect.comparable
            ? `Error rate with ${suspect.flagName}=ON is ${suspect.enabledErrorRate}% vs ${suspect.disabledErrorRate}% when OFF (+${suspect.errorRateDelta}% delta).`
            : `${suspect.flagName} was explicitly implicated in failing stack traces (${suspect.enabledErrorRate}% error rate).`,
          telemetry.topErrors[0]
            ? `Primary exception (${telemetry.topErrors[0].count}x): ${telemetry.topErrors[0].message}`
            : 'Elevated HTTP 500 responses on POST /api/checkout.',
        ],
      },
      incident
    );
    incident.diagnosis = `High-confidence correlation links the ${telemetry.errorRatePercent}% checkout error spike to flag "${suspect.flagName}". A surgical rollback has been staged for human approval.`;
  } else {
    incident.status = 'NO_ACTION_NEEDED';
    incident.diagnosis =
      'No single Flagsmith flag showed a statistically significant error correlation. Continue monitoring.';
  }

  pushStep(incident, {
    kind: 'analysis',
    title: 'Diagnosis complete',
    detail: incident.diagnosis,
  });
}

export async function runWatchdogInvestigation(triggerReason: string): Promise<IncidentRecord> {
  const existing = getActiveIncident();
  if (existing || activeInvestigation) {
    return existing!;
  }

  activeInvestigation = true;
  const incident: IncidentRecord = {
    id: `INC-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    triggerReason,
    status: 'INVESTIGATING',
    engine: config.geminiApiKey ? `Gemini (${config.geminiModel})` : 'Heuristic Fallback (No GEMINI_API_KEY)',
    timeline: [],
  };
  incidents.unshift(incident);
  if (incidents.length > 15) incidents.length = 15;
  notifyStateChange();

  try {
    if (!config.geminiApiKey) {
      await runHeuristicFallback(incident);
      return incident;
    }

    const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
    let response = await ai.interactions.create({
      model: config.geminiModel,
      system_instruction: AGENT_SYSTEM_INSTRUCTION,
      input: `Alert triggered: ${triggerReason}. Investigate using your tools and stage a rollback proposal if a Flagsmith flag is responsible.`,
      tools: AGENT_TOOLS,
    });

    // Multi-turn tool execution loop (max 6 turns to guarantee bounded latency/tokens)
    for (let turn = 0; turn < 6; turn++) {
      const steps = (response as unknown as { steps?: Array<Record<string, unknown>> }).steps || [];
      const functionCalls = steps.filter((s) => s.type === 'function_call');

      if (functionCalls.length === 0) {
        break;
      }

      const functionResults: Array<{
        type: 'function_result';
        name: string;
        call_id: string;
        result: string;
      }> = [];

      for (const call of functionCalls) {
        const name = String(call.name || '');
        const callId = String(call.id || '');
        const args = (call.arguments as Record<string, unknown>) || {};
        const resultStr = await runTool(name, args, incident);
        functionResults.push({
          type: 'function_result',
          name,
          call_id: callId,
          result: resultStr,
        });
      }

      response = await ai.interactions.create({
        model: config.geminiModel,
        previous_interaction_id: response.id,
        system_instruction: AGENT_SYSTEM_INSTRUCTION,
        tools: AGENT_TOOLS,
        input: functionResults,
      });
    }

    const finalText =
      (response as unknown as { output_text?: string | null }).output_text?.trim() ||
      'Investigation completed.';
    incident.diagnosis = finalText;
    if (incident.status === 'INVESTIGATING') {
      incident.status = incident.proposedRollback ? 'AWAITING_APPROVAL' : 'NO_ACTION_NEEDED';
    }
    pushStep(incident, {
      kind: 'analysis',
      title: 'Gemini diagnosis finalized',
      detail: finalText,
    });
  } catch (err) {
    console.error('[WatchdogAgent] Gemini run failed, falling back:', err);
    pushStep(incident, {
      kind: 'analysis',
      title: 'Gemini API error — running deterministic fallback',
      detail: err instanceof Error ? err.message : 'Unknown Gemini API error',
    });
    incident.engine = 'Heuristic Fallback (Gemini API error)';
    await runHeuristicFallback(incident);
  } finally {
    activeInvestigation = false;
    notifyStateChange();
  }

  return incident;
}

export async function approveIncidentRollback(
  incidentId: string
): Promise<{ ok: boolean; incident?: IncidentRecord; error?: string }> {
  const incident = incidents.find((i) => i.id === incidentId);
  if (!incident) return { ok: false, error: 'Incident not found' };
  if (!incident.proposedRollback) {
    return { ok: false, error: 'Incident has no proposed rollback' };
  }

  const { flagName, targetEnabled } = incident.proposedRollback;
  const result = await setFlagEnabled(flagName, targetEnabled, 'flagwatchdog-approved-rollback');
  if (!result.ok) {
    pushStep(incident, {
      kind: 'action',
      title: 'Rollback execution failed',
      detail: result.error || 'Flagsmith API rejected update',
    });
    return { ok: false, incident, error: result.error };
  }

  const preErrorRate = getTelemetrySummary(20).errorRate;
  const nowIso = new Date().toISOString();
  lastRollbackTimestampMs = Date.now();
  incident.status = 'VERIFYING';
  incident.verification = {
    rolledBackAt: nowIso,
    preErrorRate,
    postErrorRate: 0,
    checkedRequests: 0,
    targetRequests: 10,
    ordersProtected: 0,
    estimatedRevenueProtected: 0,
  };
  pushStep(incident, {
    kind: 'action',
    title: `Rollback executed: ${flagName} -> ${targetEnabled ? 'ON' : 'OFF'}`,
    detail: `Human operator approved rollback via ${result.flag?.source || 'flagsmith'}. Entering post-rollback verification (watching next 10 requests)...`,
  });
  return { ok: true, incident };
}

export function evaluatePostRollbackVerification(): void {
  const verifying = incidents.find((i) => i.status === 'VERIFYING' && i.verification);
  if (!verifying || !verifying.verification) return;

  const rolledBackMs = new Date(verifying.verification.rolledBackAt).getTime();
  const postEvents = getEventsSince(rolledBackMs, 50);
  const checked = postEvents.length;
  const postErrors = postEvents.filter((e) => e.status >= 500).length;
  const postOk = checked - postErrors;
  const postRate = checked > 0 ? Number(((postErrors / checked) * 100).toFixed(1)) : 0;

  verifying.verification.checkedRequests = Math.min(checked, verifying.verification.targetRequests);
  verifying.verification.postErrorRate = postRate;
  verifying.verification.ordersProtected = postOk;
  verifying.verification.estimatedRevenueProtected = Math.round(postOk * 115);
  verifying.updatedAt = new Date().toISOString();

  if (checked >= verifying.verification.targetRequests) {
    if (postRate <= 10) {
      verifying.status = 'VERIFIED_HEALTHY';
      pushStep(verifying, {
        kind: 'action',
        title: `Recovery verified (${verifying.verification.preErrorRate}% -> ${postRate}%)`,
        detail: `Passed health check across ${verifying.verification.targetRequests} post-rollback requests (${postOk} healthy orders protected, ~$${verifying.verification.estimatedRevenueProtected} revenue saved).`,
      });
    } else {
      verifying.status = 'ROLLED_BACK';
      pushStep(verifying, {
        kind: 'analysis',
        title: `Post-rollback errors persisted (${postRate}%)`,
        detail: `Flag rollback completed, but ${postErrors}/${checked} subsequent requests still failed. Manual inspection recommended.`,
      });
    }
  } else {
    notifyStateChange();
  }
}

export function rejectIncidentRollback(
  incidentId: string
): { ok: boolean; incident?: IncidentRecord; error?: string } {
  const incident = incidents.find((i) => i.id === incidentId);
  if (!incident) return { ok: false, error: 'Incident not found' };
  incident.status = 'REJECTED';
  pushStep(incident, {
    kind: 'action',
    title: 'Rollback rejected by operator',
    detail: 'Human-in-the-loop declined automatic flag change. No mutation sent to Flagsmith.',
  });
  return { ok: true, incident };
}
