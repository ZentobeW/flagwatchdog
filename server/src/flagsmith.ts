import { Flagsmith } from 'flagsmith-nodejs';
import { config } from './config.js';

export interface FlagSnapshot {
  name: string;
  enabled: boolean;
  value: string | number | boolean | null;
  featureId?: number;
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

interface AdminContext {
  projectId: number;
  environmentId: number;
  environmentApiKey: string;
  environmentName: string;
  useV2Versioning: boolean;
}

const DEMO_FLAGS: Array<{ name: string; initialValue: string; defaultEnabled: boolean }> = [
  { name: 'dynamic_pricing_v2', initialValue: 'v2_aggressive_discount', defaultEnabled: false },
  { name: 'ai_fraud_check', initialValue: 'standard', defaultEnabled: true },
  { name: 'express_checkout', initialValue: 'enabled', defaultEnabled: true },
];

interface SandboxFlag extends FlagSnapshot {
  source: 'local-sandbox';
}

const sandboxFlags = new Map<string, SandboxFlag>([
  [
    'dynamic_pricing_v2',
    {
      name: 'dynamic_pricing_v2',
      enabled: false,
      value: 'v2_aggressive_discount',
      featureStateId: 101,
      updatedAt: new Date(Date.now() - 1000 * 60 * 18).toISOString(),
      source: 'local-sandbox',
    },
  ],
  [
    'ai_fraud_check',
    {
      name: 'ai_fraud_check',
      enabled: true,
      value: 'standard',
      featureStateId: 102,
      updatedAt: new Date(Date.now() - 1000 * 60 * 95).toISOString(),
      source: 'local-sandbox',
    },
  ],
  [
    'express_checkout',
    {
      name: 'express_checkout',
      enabled: true,
      value: 'enabled',
      featureStateId: 103,
      updatedAt: new Date(Date.now() - 1000 * 60 * 240).toISOString(),
      source: 'local-sandbox',
    },
  ],
]);

const sandboxAuditLog: AuditLogEntry[] = [
  {
    id: 'aud-1',
    createdAt: new Date(Date.now() - 1000 * 60 * 95).toISOString(),
    author: 'release-bot@demo.dev',
    log: 'Flag state updated for feature ai_fraud_check (enabled=true)',
    flagName: 'ai_fraud_check',
    source: 'local-sandbox',
  },
  {
    id: 'aud-2',
    createdAt: new Date(Date.now() - 1000 * 60 * 18).toISOString(),
    author: 'deploy@demo.dev',
    log: 'Created flag dynamic_pricing_v2 (enabled=false, value=v2_aggressive_discount)',
    flagName: 'dynamic_pricing_v2',
    source: 'local-sandbox',
  },
];

let sdkClient: Flagsmith | null = null;
let cachedAdminCtx: AdminContext | null = null;
let resolvingAdminCtx: Promise<AdminContext | null> | null = null;
let demoFlagsBootstrapped = false;

function adminHeaders(): Record<string, string> {
  return {
    Authorization: `Api-Key ${config.flagsmithOrgApiKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

function adminBase(): string {
  return config.flagsmithAdminApiUrl.replace(/\/$/, '');
}

function getSdkClient(): Flagsmith | null {
  if (!config.flagsmithEnvKey) return null;
  if (!sdkClient) {
    sdkClient = new Flagsmith({
      environmentKey: config.flagsmithEnvKey,
      apiUrl: config.flagsmithApiUrl,
    });
  }
  return sdkClient;
}

/**
 * Automatically resolves the Flagsmith project ID, environment ID, client-side
 * environment API key, and v2 feature-versioning flag using the Organisation API Key.
 * Works whether FLAGSMITH_ENVIRONMENT_KEY is a server-side (`ser.`) or client-side key.
 */
export async function getAdminContextInfo(): Promise<AdminContext | null> {
  return resolveAdminContext();
}

async function resolveAdminContext(): Promise<AdminContext | null> {
  if (!config.flagsmithOrgApiKey) return null;
  if (cachedAdminCtx) return cachedAdminCtx;
  if (resolvingAdminCtx) return resolvingAdminCtx;

  resolvingAdminCtx = (async () => {
    try {
      const projRes = await fetch(`${adminBase()}/projects/`, { headers: adminHeaders() });
      if (!projRes.ok) return null;
      const projRaw = (await projRes.json()) as
        | Array<{ id: number; name: string }>
        | { results?: Array<{ id: number; name: string }> };
      const projects = Array.isArray(projRaw) ? projRaw : projRaw.results || [];
      if (projects.length === 0) return null;

      const project = config.flagsmithProjectId
        ? projects.find((p) => String(p.id) === config.flagsmithProjectId) || projects[0]
        : projects[0];

      const envRes = await fetch(`${adminBase()}/environments/?project=${project.id}`, {
        headers: adminHeaders(),
      });
      if (!envRes.ok) return null;
      const envRaw = (await envRes.json()) as
        | Array<{ id: number; name: string; api_key: string; use_v2_feature_versioning?: boolean }>
        | {
            results?: Array<{
              id: number;
              name: string;
              api_key: string;
              use_v2_feature_versioning?: boolean;
            }>;
          };
      const envs = Array.isArray(envRaw) ? envRaw : envRaw.results || [];
      if (envs.length === 0) return null;

      let matched = envs.find((e) => e.api_key === config.flagsmithEnvKey);

      if (!matched && config.flagsmithEnvKey.startsWith('ser.')) {
        for (const env of envs) {
          const keyRes = await fetch(`${adminBase()}/environments/${env.api_key}/api-keys/`, {
            headers: adminHeaders(),
          });
          if (keyRes.ok) {
            const keys = (await keyRes.json()) as Array<{ key?: string; prefix?: string }>;
            if (
              Array.isArray(keys) &&
              keys.some(
                (k) =>
                  k.key === config.flagsmithEnvKey ||
                  (k.prefix && config.flagsmithEnvKey.startsWith(k.prefix))
              )
            ) {
              matched = env;
              break;
            }
          }
        }
      }

      const chosen = matched || envs.find((e) => /dev/i.test(e.name)) || envs[0];
      cachedAdminCtx = {
        projectId: project.id,
        environmentId: chosen.id,
        environmentApiKey: chosen.api_key,
        environmentName: chosen.name,
        useV2Versioning: Boolean(chosen.use_v2_feature_versioning),
      };
      console.log(
        `[Flagsmith Admin] Resolved project=${project.name} (${project.id}), env=${chosen.name} (${chosen.id}), v2=${cachedAdminCtx.useV2Versioning}`
      );
      return cachedAdminCtx;
    } catch (err) {
      console.error('[Flagsmith Admin] Failed to resolve admin context:', err);
      return null;
    } finally {
      resolvingAdminCtx = null;
    }
  })();

  return resolvingAdminCtx;
}

async function fetchProjectFeatures(
  projectId: number
): Promise<Array<{ id: number; name: string; type?: string }>> {
  const res = await fetch(`${adminBase()}/projects/${projectId}/features/?page_size=100`, {
    headers: adminHeaders(),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as
    | Array<{ id: number; name: string; type?: string }>
    | { results?: Array<{ id: number; name: string; type?: string }> };
  return Array.isArray(data) ? data : data.results || [];
}

/**
 * Ensures the 3 FlagWatchdog demo flags exist in the connected Flagsmith project
 * so the demo works immediately without manual flag creation.
 */
export async function ensureDemoFlags(): Promise<void> {
  if (demoFlagsBootstrapped) return;
  const ctx = await resolveAdminContext();
  if (!ctx) return;

  try {
    const existing = await fetchProjectFeatures(ctx.projectId);
    const existingNames = new Set(existing.map((f) => f.name));

    for (const def of DEMO_FLAGS) {
      if (!existingNames.has(def.name)) {
        const res = await fetch(`${adminBase()}/projects/${ctx.projectId}/features/`, {
          method: 'POST',
          headers: adminHeaders(),
          body: JSON.stringify({
            name: def.name,
            type: 'STANDARD',
            default_enabled: def.defaultEnabled,
            initial_value: def.initialValue,
            description: `FlagWatchdog demo flag (${def.name})`,
          }),
        });
        if (res.ok) {
          console.log(`[Flagsmith Admin] Auto-created demo flag: ${def.name}`);
        } else {
          console.warn(
            `[Flagsmith Admin] Could not auto-create ${def.name}: ${res.status} ${(await res.text()).slice(0, 140)}`
          );
        }
      }
    }
    demoFlagsBootstrapped = true;
  } catch (err) {
    console.error('[Flagsmith Admin] ensureDemoFlags error:', err);
  }
}

export async function evaluateFlagsForUser(
  userId: string
): Promise<Record<string, { enabled: boolean; value: string | number | boolean | null }>> {
  const client = getSdkClient();
  if (client) {
    try {
      const flags = await client.getIdentityFlags(userId);
      const tracked = ['dynamic_pricing_v2', 'ai_fraud_check', 'express_checkout'];
      const result: Record<string, { enabled: boolean; value: string | number | boolean | null }> =
        {};
      for (const name of tracked) {
        result[name] = {
          enabled: flags.isFeatureEnabled(name),
          value: flags.getFeatureValue(name) ?? null,
        };
      }
      return result;
    } catch (err) {
      console.error('[Flagsmith SDK] Fallback to sandbox due to SDK error:', err);
    }
  }

  const fallback: Record<string, { enabled: boolean; value: string | number | boolean | null }> = {};
  for (const [name, flag] of sandboxFlags.entries()) {
    fallback[name] = { enabled: flag.enabled, value: flag.value };
  }
  return fallback;
}

export async function listFlagStates(): Promise<FlagSnapshot[]> {
  const ctx = await resolveAdminContext();
  if (ctx) {
    try {
      await ensureDemoFlags();
      const [features, statesRes] = await Promise.all([
        fetchProjectFeatures(ctx.projectId),
        fetch(
          `${adminBase()}/environments/${encodeURIComponent(ctx.environmentApiKey)}/featurestates/?page_size=100`,
          { headers: adminHeaders() }
        ),
      ]);

      if (statesRes.ok) {
        const featureNameById = new Map(features.map((f) => [f.id, f.name]));
        const data = (await statesRes.json()) as {
          results?: Array<{
            id: number;
            enabled: boolean;
            feature_state_value: string | number | boolean | null;
            updated_at?: string;
            feature: number | { id?: number; name?: string };
            feature_segment?: number | null;
            identity?: number | null;
          }>;
        };

        const items = (data.results || []).filter(
          (item) => !item.feature_segment && !item.identity
        );

        const snapshots: FlagSnapshot[] = [];
        for (const item of items) {
          const featureId = typeof item.feature === 'number' ? item.feature : item.feature?.id;
          const name =
            (typeof item.feature === 'object' ? item.feature?.name : undefined) ||
            (featureId ? featureNameById.get(featureId) : undefined);
          if (!name) continue;
          snapshots.push({
            name,
            enabled: Boolean(item.enabled),
            value: item.feature_state_value ?? null,
            featureId,
            featureStateId: item.id,
            updatedAt: item.updated_at || new Date().toISOString(),
            source: 'flagsmith-live',
          });
        }

        // Put the 3 demo flags first so they're always prominent in the console
        const priority = new Map(DEMO_FLAGS.map((d, idx) => [d.name, idx]));
        snapshots.sort((a, b) => {
          const pa = priority.has(a.name) ? priority.get(a.name)! : 99;
          const pb = priority.has(b.name) ? priority.get(b.name)! : 99;
          return pa - pb || a.name.localeCompare(b.name);
        });

        if (snapshots.length > 0) {
          return snapshots;
        }
      }
    } catch (err) {
      console.error('[Flagsmith Admin] Failed to list feature states:', err);
    }
  }

  return Array.from(sandboxFlags.values());
}

const liveMutationLog: AuditLogEntry[] = [];

export async function getRecentAuditLogs(limit = 12): Promise<AuditLogEntry[]> {
  const ctx = await resolveAdminContext();
  if (ctx) {
    try {
      const features = await fetchProjectFeatures(ctx.projectId);
      const tracked = features.slice(0, 8);
      const entries: AuditLogEntry[] = [...liveMutationLog];

      await Promise.all(
        tracked.map(async (feat) => {
          const url = `${adminBase()}/environments/${ctx.environmentId}/features/${feat.id}/versions/?page_size=3`;
          const res = await fetch(url, { headers: adminHeaders() });
          if (!res.ok) return;
          const data = (await res.json()) as {
            results?: Array<{
              uuid: string;
              created_at: string;
              updated_at: string;
              live_from?: string | null;
              is_live?: boolean;
              published?: boolean;
              published_by?: number | null;
            }>;
          };
          for (const v of data.results || []) {
            entries.push({
              id: `ver-${v.uuid}`,
              createdAt: v.live_from || v.updated_at || v.created_at,
              author: v.published_by ? `flagsmith-user#${v.published_by}` : 'flagsmith-api',
              log: `Published version ${v.uuid.slice(0, 8)} for ${feat.name}${v.is_live ? ' (LIVE)' : ''}`,
              flagName: feat.name,
              source: 'flagsmith-live',
            });
          }
        })
      );

      entries.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      if (entries.length > 0) {
        return entries.slice(0, limit);
      }
    } catch (err) {
      console.error('[Flagsmith Admin] Failed to fetch v2 version history:', err);
    }
  }

  return [...sandboxAuditLog].slice(0, limit);
}

export async function setFlagEnabled(
  flagName: string,
  enabled: boolean,
  actor = 'flagwatchdog-operator'
): Promise<{ ok: boolean; flag?: FlagSnapshot; error?: string }> {
  const ctx = await resolveAdminContext();
  if (ctx) {
    try {
      const states = await listFlagStates();
      const target = states.find((f) => f.name === flagName && f.source === 'flagsmith-live');
      if (!target || !target.featureStateId || !target.featureId) {
        return {
          ok: false,
          error: `Flag "${flagName}" not found in Flagsmith environment "${ctx.environmentName}".`,
        };
      }

      if (ctx.useV2Versioning) {
        // Feature Versioning v2 flow: create version with updated state and publish immediately
        const v2Url = `${adminBase()}/environments/${ctx.environmentId}/features/${target.featureId}/versions/`;
        const v2Res = await fetch(v2Url, {
          method: 'POST',
          headers: adminHeaders(),
          body: JSON.stringify({
            publish_immediately: true,
            feature_states_to_update: [
              {
                feature: target.featureId,
                enabled,
                feature_state_value:
                  typeof target.value === 'string'
                    ? { type: 'unicode', string_value: target.value }
                    : typeof target.value === 'number'
                      ? { type: 'int', integer_value: target.value }
                      : typeof target.value === 'boolean'
                        ? { type: 'bool', boolean_value: target.value }
                        : { type: 'unicode', string_value: null },
              },
            ],
          }),
        });

        if (!v2Res.ok) {
          const errText = await v2Res.text();
          return {
            ok: false,
            error: `Flagsmith v2 version publish failed (${v2Res.status}): ${errText.slice(0, 220)}`,
          };
        }
      } else {
        // Legacy v1 PATCH flow
        const v1Url = `${adminBase()}/environments/${encodeURIComponent(ctx.environmentApiKey)}/featurestates/${target.featureStateId}/`;
        const v1Res = await fetch(v1Url, {
          method: 'PATCH',
          headers: adminHeaders(),
          body: JSON.stringify({ enabled }),
        });
        if (!v1Res.ok) {
          const body = await v1Res.text();
          return {
            ok: false,
            error: `Flagsmith PATCH failed (${v1Res.status}): ${body.slice(0, 220)}`,
          };
        }
      }

      const updated: FlagSnapshot = {
        ...target,
        enabled,
        updatedAt: new Date().toISOString(),
        source: 'flagsmith-live',
      };
      liveMutationLog.unshift({
        id: `mut-${Date.now()}`,
        createdAt: updated.updatedAt,
        author: actor,
        log: `Set ${flagName} -> ${enabled ? 'ENABLED' : 'DISABLED'} in ${ctx.environmentName} (Flagsmith v2)`,
        flagName,
        source: 'flagsmith-live',
      });
      if (liveMutationLog.length > 25) liveMutationLog.length = 25;
      return { ok: true, flag: updated };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unknown Flagsmith API error',
      };
    }
  }

  const existing = sandboxFlags.get(flagName);
  if (!existing) {
    return { ok: false, error: `Flag "${flagName}" not found in sandbox.` };
  }
  const updated: SandboxFlag = {
    ...existing,
    enabled,
    updatedAt: new Date().toISOString(),
    source: 'local-sandbox',
  };
  sandboxFlags.set(flagName, updated);
  sandboxAuditLog.unshift({
    id: `aud-${Date.now()}`,
    createdAt: updated.updatedAt,
    author: actor,
    log: `Flag state updated for feature ${flagName} (enabled=${enabled})`,
    flagName,
    source: 'local-sandbox',
  });
  return { ok: true, flag: updated };
}
