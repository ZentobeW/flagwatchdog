import { config } from './config.js';

export interface McpStatus {
  connected: boolean;
  endpoint: string;
  serverName?: string;
  serverVersion?: string;
  toolCount: number;
  sampleTools: string[];
  lastError?: string;
}

const MCP_ENDPOINT = process.env.FLAGSMITH_MCP_URL?.trim() || 'https://mcp.flagsmith.com';

let sessionId: string | null = null;
let rpcId = 1;
let cachedStatus: McpStatus = {
  connected: false,
  endpoint: MCP_ENDPOINT,
  toolCount: 0,
  sampleTools: [],
};

function parseMcpBody(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    return JSON.parse(trimmed) as Record<string, unknown>;
  }
  const dataLine = trimmed
    .split(/\r?\n/)
    .find((line) => line.startsWith('data:'));
  if (!dataLine) {
    throw new Error(`Unexpected MCP response: ${trimmed.slice(0, 160)}`);
  }
  return JSON.parse(dataLine.replace(/^data:\s*/, '')) as Record<string, unknown>;
}

function mcpHeaders(includeSession = true): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Api-Key ${config.flagsmithOrgApiKey}`,
  };
  if (includeSession && sessionId) {
    headers['mcp-session-id'] = sessionId;
  }
  return headers;
}

export async function initFlagsmithMcp(): Promise<McpStatus> {
  if (!config.flagsmithOrgApiKey) {
    cachedStatus = {
      connected: false,
      endpoint: MCP_ENDPOINT,
      toolCount: 0,
      sampleTools: [],
      lastError: 'FLAGSMITH_ORGANISATION_API_KEY not configured',
    };
    return cachedStatus;
  }

  try {
    const initRes = await fetch(MCP_ENDPOINT, {
      method: 'POST',
      headers: mcpHeaders(false),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: rpcId++,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'flagwatchdog', version: '1.0.0' },
        },
      }),
    });

    if (!initRes.ok) {
      const errText = await initRes.text();
      throw new Error(`MCP initialize HTTP ${initRes.status}: ${errText.slice(0, 140)}`);
    }

    sessionId = initRes.headers.get('mcp-session-id');
    const initJson = parseMcpBody(await initRes.text()) as {
      result?: { serverInfo?: { name?: string; version?: string } };
    };

    // Complete MCP handshake
    await fetch(MCP_ENDPOINT, {
      method: 'POST',
      headers: mcpHeaders(true),
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      }),
    });

    // Discover available tools via tools/list
    const listRes = await fetch(MCP_ENDPOINT, {
      method: 'POST',
      headers: mcpHeaders(true),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: rpcId++,
        method: 'tools/list',
        params: {},
      }),
    });

    const listJson = parseMcpBody(await listRes.text()) as {
      result?: { tools?: Array<{ name: string }> };
    };
    const tools = listJson.result?.tools || [];

    cachedStatus = {
      connected: true,
      endpoint: MCP_ENDPOINT,
      serverName: initJson.result?.serverInfo?.name || 'Flagsmith',
      serverVersion: initJson.result?.serverInfo?.version || 'unknown',
      toolCount: tools.length,
      sampleTools: tools.slice(0, 8).map((t) => t.name),
    };

    console.log(
      `[Flagsmith MCP] Connected to ${MCP_ENDPOINT} (${cachedStatus.serverName} v${cachedStatus.serverVersion}, ${cachedStatus.toolCount} tools)`
    );
    return cachedStatus;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown MCP error';
    console.warn('[Flagsmith MCP] Connection failed (will use REST fallback):', message);
    cachedStatus = {
      connected: false,
      endpoint: MCP_ENDPOINT,
      toolCount: 0,
      sampleTools: [],
      lastError: message,
    };
    sessionId = null;
    return cachedStatus;
  }
}

export function getMcpStatus(): McpStatus {
  return cachedStatus;
}

export async function callFlagsmithMcpTool(
  toolName: string,
  args: Record<string, unknown> = {}
): Promise<{ ok: boolean; text?: string; error?: string }> {
  if (!config.flagsmithOrgApiKey) {
    return { ok: false, error: 'Missing FLAGSMITH_ORGANISATION_API_KEY' };
  }

  if (!sessionId || !cachedStatus.connected) {
    const status = await initFlagsmithMcp();
    if (!status.connected) {
      return { ok: false, error: status.lastError || 'MCP not connected' };
    }
  }

  try {
    const res = await fetch(MCP_ENDPOINT, {
      method: 'POST',
      headers: mcpHeaders(true),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: rpcId++,
        method: 'tools/call',
        params: {
          name: toolName,
          arguments: args,
        },
      }),
    });

    if (res.status === 400 || res.status === 404) {
      // Session expired — re-initialize once and retry
      sessionId = null;
      const reinit = await initFlagsmithMcp();
      if (!reinit.connected) {
        return { ok: false, error: reinit.lastError || 'MCP session re-init failed' };
      }
      const retry = await fetch(MCP_ENDPOINT, {
        method: 'POST',
        headers: mcpHeaders(true),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: rpcId++,
          method: 'tools/call',
          params: { name: toolName, arguments: args },
        }),
      });
      const retryData = parseMcpBody(await retry.text()) as {
        result?: { content?: Array<{ type?: string; text?: string }>; isError?: boolean };
        error?: { message?: string };
      };
      if (retryData.error) return { ok: false, error: retryData.error.message };
      const txt = retryData.result?.content?.map((c) => c.text || '').join('\n') || '';
      return { ok: !retryData.result?.isError, text: txt };
    }

    const data = parseMcpBody(await res.text()) as {
      result?: { content?: Array<{ type?: string; text?: string }>; isError?: boolean };
      error?: { message?: string };
    };

    if (data.error) {
      return { ok: false, error: data.error.message || 'MCP RPC error' };
    }
    const txt = data.result?.content?.map((c) => c.text || '').join('\n') || '';
    return { ok: !data.result?.isError, text: txt };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'MCP call failed',
    };
  }
}
