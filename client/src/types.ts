export interface IntegrationStatus {
  flagsmithSdkLive: boolean;
  flagsmithAdminLive: boolean;
  geminiLive: boolean;
  geminiModel: string;
}

export interface FlagSnapshot {
  name: string;
  enabled: boolean;
  value: string | number | boolean | null;
  featureStateId?: number;
  updatedAt: string;
  source: 'flagsmith-live' | 'local-sandbox';
}

export interface AuditLogEntry {
  id: string;
  createdAt: string;
  author: string;
  log: string;
  flagName?: string;
  source: 'flagsmith-live' | 'local-sandbox';
}

export interface TelemetryEvent {
  id: string;
  timestamp: string;
  route: string;
  userId: string;
  status: number;
  latencyMs: number;
  flags: Record<string, boolean>;
  error?: string;
}

export interface FlagCorrelation {
  flagName: string;
  enabledRequests: number;
  enabledErrors: number;
  enabledErrorRate: number;
  disabledRequests: number;
  disabledErrors: number;
  disabledErrorRate: number;
  comparable: boolean;
  errorRateDelta: number | null;
}

export interface TimeBucket {
  second: string;
  total: number;
  errors: number;
  errorRate: number;
  avgLatencyMs: number;
}

export interface TelemetrySummary {
  windowSize: number;
  totalRequests: number;
  errorCount: number;
  errorRate: number;
  avgLatencyMs: number;
  topErrors: Array<{ message: string; count: number; sampleStack?: string }>;
  correlations: FlagCorrelation[];
  buckets: TimeBucket[];
  recentEvents: TelemetryEvent[];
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

export interface VerificationMetrics {
  rolledBackAt: string;
  preErrorRate: number;
  postErrorRate: number;
  checkedRequests: number;
  targetRequests: number;
  ordersProtected: number;
  estimatedRevenueProtected: number;
}

export interface IncidentRecord {
  id: string;
  createdAt: string;
  updatedAt: string;
  triggerReason: string;
  status:
    | 'INVESTIGATING'
    | 'AWAITING_APPROVAL'
    | 'VERIFYING'
    | 'VERIFIED_HEALTHY'
    | 'ROLLED_BACK'
    | 'REJECTED'
    | 'NO_ACTION_NEEDED'
    | 'ERROR';
  engine: string;
  diagnosis?: string;
  proposedRollback?: ProposedRollback;
  verification?: VerificationMetrics;
  timeline: AgentTimelineStep[];
}

export interface McpStatus {
  connected: boolean;
  endpoint: string;
  serverName?: string;
  serverVersion?: string;
  toolCount: number;
  sampleTools: string[];
  lastError?: string;
}

export interface AppSnapshot {
  integration: IntegrationStatus;
  mcp?: McpStatus;
  trafficRunning: boolean;
  autoWatchdogEnabled: boolean;
  telemetry: TelemetrySummary;
  flags: FlagSnapshot[];
  auditLogs: AuditLogEntry[];
  incidents: IncidentRecord[];
}

export interface ReaperAuditReport {
  transport?: 'flagsmith-cli' | 'flagsmith-api';
  project: string;
  env: string;
  killed_in_code: Array<{ flag: string; refs: string[] }>;
  orphan_in_flagsmith: Array<{ flag: string; enabled: boolean; updated: string }>;
  ghost_in_code: Array<{ flag: string; refs: string[] }>;
  active_in_code: Array<{ flag: string; refs: number }>;
}

export interface ReaperBenchmark {
  ok: boolean;
  naiveChars: number;
  naiveTokens: number;
  skillChars: number;
  skillTokens: number;
  reductionPct: number;
  rawOutput?: string;
}

export interface ReaperGateCheck {
  ok: boolean;
  blocked?: boolean;
  mode?: string;
  flag?: string;
  reason?: string;
  refs?: string[];
  action?: string;
  nextStep?: string;
}

export interface ReaperPrPlan {
  ok: boolean;
  mode?: string;
  flag?: string;
  plannedCommands?: string[];
  error?: string;
}
