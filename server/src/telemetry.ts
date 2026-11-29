export interface TelemetryEvent {
  id: string;
  timestamp: string;
  route: string;
  userId: string;
  status: number;
  latencyMs: number;
  flags: Record<string, boolean>;
  error?: string;
  stack?: string;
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

const MAX_EVENTS = 240;
const events: TelemetryEvent[] = [];
const listeners = new Set<() => void>();

export function subscribeTelemetry(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyStateChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function recordTelemetryEvent(event: TelemetryEvent): void {
  events.unshift(event);
  if (events.length > MAX_EVENTS) {
    events.length = MAX_EVENTS;
  }
  notifyStateChange();
}

export function clearTelemetry(): void {
  events.length = 0;
  notifyStateChange();
}

export function getEventsSince(sinceMs: number, limit = 60): TelemetryEvent[] {
  return events.filter((e) => new Date(e.timestamp).getTime() > sinceMs).slice(0, limit);
}

export function getTelemetrySummary(windowCount = 60): TelemetrySummary {
  const slice = events.slice(0, windowCount);
  const totalRequests = slice.length;
  const errorEvents = slice.filter((e) => e.status >= 500);
  const errorCount = errorEvents.length;
  const errorRate = totalRequests > 0 ? Number(((errorCount / totalRequests) * 100).toFixed(1)) : 0;
  const avgLatencyMs =
    totalRequests > 0
      ? Math.round(slice.reduce((acc, e) => acc + e.latencyMs, 0) / totalRequests)
      : 0;

  // Group top error messages
  const errorMap = new Map<string, { count: number; sampleStack?: string }>();
  for (const ev of errorEvents) {
    const msg = ev.error || 'Unknown 500 error';
    const existing = errorMap.get(msg);
    if (existing) {
      existing.count += 1;
    } else {
      errorMap.set(msg, { count: 1, sampleStack: ev.stack });
    }
  }
  const topErrors = Array.from(errorMap.entries())
    .map(([message, info]) => ({ message, count: info.count, sampleStack: info.sampleStack }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  // Per-flag correlation over full ring buffer so we capture both before/after states
  const allFlagNames = new Set<string>();
  for (const ev of events) {
    for (const key of Object.keys(ev.flags)) {
      allFlagNames.add(key);
    }
  }

  const correlations: FlagCorrelation[] = [];
  for (const flagName of allFlagNames) {
    let enabledRequests = 0;
    let enabledErrors = 0;
    let disabledRequests = 0;
    let disabledErrors = 0;

    for (const ev of events) {
      const isEnabled = Boolean(ev.flags[flagName]);
      const isErr = ev.status >= 500;
      if (isEnabled) {
        enabledRequests += 1;
        if (isErr) enabledErrors += 1;
      } else {
        disabledRequests += 1;
        if (isErr) disabledErrors += 1;
      }
    }

    const enabledErrorRate =
      enabledRequests > 0 ? Number(((enabledErrors / enabledRequests) * 100).toFixed(1)) : 0;
    const disabledErrorRate =
      disabledRequests > 0 ? Number(((disabledErrors / disabledRequests) * 100).toFixed(1)) : 0;
    const comparable = enabledRequests > 0 && disabledRequests > 0;

    correlations.push({
      flagName,
      enabledRequests,
      enabledErrors,
      enabledErrorRate,
      disabledRequests,
      disabledErrors,
      disabledErrorRate,
      comparable,
      errorRateDelta: comparable ? Number((enabledErrorRate - disabledErrorRate).toFixed(1)) : null,
    });
  }

  correlations.sort((a, b) => {
    if (a.comparable !== b.comparable) return a.comparable ? -1 : 1;
    return (b.errorRateDelta ?? -999) - (a.errorRateDelta ?? -999);
  });

  // 2-second time buckets for the last 40 seconds
  const now = Date.now();
  const bucketMs = 2000;
  const bucketCount = 20;
  const buckets: TimeBucket[] = [];

  for (let i = bucketCount - 1; i >= 0; i--) {
    const start = now - (i + 1) * bucketMs;
    const end = now - i * bucketMs;
    const inBucket = events.filter((e) => {
      const t = new Date(e.timestamp).getTime();
      return t >= start && t < end;
    });
    const bTotal = inBucket.length;
    const bErrors = inBucket.filter((e) => e.status >= 500).length;
    const bAvgLat =
      bTotal > 0 ? Math.round(inBucket.reduce((s, e) => s + e.latencyMs, 0) / bTotal) : 0;

    buckets.push({
      second: new Date(end).toLocaleTimeString('en-US', {
        hour12: false,
        minute: '2-digit',
        second: '2-digit',
      }),
      total: bTotal,
      errors: bErrors,
      errorRate: bTotal > 0 ? Math.round((bErrors / bTotal) * 100) : 0,
      avgLatencyMs: bAvgLat,
    });
  }

  return {
    windowSize: windowCount,
    totalRequests,
    errorCount,
    errorRate,
    avgLatencyMs,
    topErrors,
    correlations,
    buckets,
    recentEvents: events.slice(0, 18),
  };
}
