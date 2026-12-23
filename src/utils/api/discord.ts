import type { AgentId } from '../../types';
import { getApiAuthHeaders } from './core';

export interface DiscordGatewayStatusResponse {
  success: boolean;
  agentId: string;
  webhookConfigured: boolean;
  botEnabled: boolean;
  botTokenPresent: boolean;
  tokenSource: 'supplied' | 'env' | 'persistence' | 'none';
  configHasDiscordChannel: boolean;
  runtimeTokenResolved?: boolean;
  runtimeTokenMatchesEnv?: boolean;
  activeDiscordAlias?: string | null;
  tokenReferenceInConfig?: string;
  ready: boolean;
  issues: string[];
  error?: string;
}

export interface DiscordBotTestResponse {
  success: boolean;
  agentId: string;
  botId?: string | null;
  botUsername?: string;
  guildCount?: number | null;
  gatewayVerified?: boolean;
  liveConfigSynced?: boolean;
  tokenSavedToEnv?: boolean;
  message?: string;
  error?: string;
}

export async function fetchDiscordGatewayStatus(
  agentId: AgentId
): Promise<DiscordGatewayStatusResponse | null> {
  try {
    const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/discord/status`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function testDiscordBotToken(
  agentId: AgentId,
  botToken?: string
): Promise<DiscordBotTestResponse> {
  try {
    const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/discord/test-bot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...getApiAuthHeaders() },
      body: JSON.stringify({ botToken: botToken || '' }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      botId: data?.botId,
      botUsername: data?.botUsername,
      guildCount: data?.guildCount ?? null,
      gatewayVerified: typeof data?.gatewayVerified === 'boolean' ? data.gatewayVerified : undefined,
      liveConfigSynced: typeof data?.liveConfigSynced === 'boolean' ? data.liveConfigSynced : undefined,
      tokenSavedToEnv: Boolean(data?.tokenSavedToEnv),
      message: data?.message,
      error: data?.error || data?.detail || (!res.ok ? `Bot verification failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: unknown) {
    return {
      success: false,
      agentId,
      error: err instanceof Error ? err.message : 'Failed to verify Discord Bot Token.',
    };
  }
}

export type DiscordWebhookLivenessState =
  | 'live'
  | 'checking'
  | 'unauthorized'
  | 'degraded'
  | 'invalid'
  | 'unreachable'
  | 'unconfigured';

export interface DiscordWebhookHandshakeResponse {
  success: boolean;
  agentId: string;
  configured: boolean;
  live: boolean;
  state: DiscordWebhookLivenessState;
  source: 'supplied' | 'env' | 'persistence' | 'none';
  maskedTarget: string | null;
  webhookId: string | null;
  webhookName: string | null;
  channelId: string | null;
  guildId: string | null;
  httpStatus: number | null;
  latencyMs: number | null;
  checkedAt: string;
  message?: string;
  error?: string;
}

export async function checkDiscordWebhookHandshake(
  agentId: AgentId,
  webhookUrl?: string,
  signal?: AbortSignal
): Promise<DiscordWebhookHandshakeResponse> {
  const checkedAt = new Date().toISOString();
  try {
    const trimmed = (webhookUrl || '').trim();
    const res = await fetch(
      `/api/agents/${encodeURIComponent(agentId)}/discord/webhook-health`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...getApiAuthHeaders() },
        body: JSON.stringify({ webhookUrl: trimmed }),
        signal,
      }
    );
    const data = await res.json().catch(() => ({}));
    const validStates: DiscordWebhookLivenessState[] = [
      'live',
      'checking',
      'unauthorized',
      'degraded',
      'invalid',
      'unreachable',
      'unconfigured',
    ];
    const resolvedState: DiscordWebhookLivenessState = validStates.includes(data?.state)
      ? data.state
      : res.status === 400
      ? 'invalid'
      : res.ok && data?.live
      ? 'live'
      : 'unreachable';

    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      configured: Boolean(data?.configured),
      live: Boolean(res.ok && data?.live),
      state: resolvedState,
      source:
        data?.source === 'supplied' ||
        data?.source === 'env' ||
        data?.source === 'persistence'
          ? data.source
          : 'none',
      maskedTarget: typeof data?.maskedTarget === 'string' ? data.maskedTarget : null,
      webhookId: typeof data?.webhookId === 'string' ? data.webhookId : null,
      webhookName: typeof data?.webhookName === 'string' ? data.webhookName : null,
      channelId: typeof data?.channelId === 'string' ? data.channelId : null,
      guildId: typeof data?.guildId === 'string' ? data.guildId : null,
      httpStatus: typeof data?.httpStatus === 'number' ? data.httpStatus : null,
      latencyMs: typeof data?.latencyMs === 'number' ? data.latencyMs : null,
      checkedAt: typeof data?.checkedAt === 'string' ? data.checkedAt : checkedAt,
      message: typeof data?.message === 'string' ? data.message : undefined,
      error:
        typeof data?.error === 'string'
          ? data.error
          : typeof data?.detail === 'string'
          ? data.detail
          : !res.ok
          ? `Webhook handshake failed (HTTP ${res.status}).`
          : undefined,
    };
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    return {
      success: false,
      agentId,
      configured: Boolean((webhookUrl || '').trim()),
      live: false,
      state: 'unreachable',
      source: 'none',
      maskedTarget: null,
      webhookId: null,
      webhookName: null,
      channelId: null,
      guildId: null,
      httpStatus: null,
      latencyMs: null,
      checkedAt,
      message: 'Could not reach the backend webhook handshake endpoint.',
      error: 'Could not reach the backend webhook handshake endpoint.',
    };
  }
}

export interface DiscordSyncEnvResponse {
  success: boolean;
  agentId: string;
  syncedKeys: string[];
  envFiles: string[];
  error?: string;
}

export async function syncAgentDiscordEnvVars(
  agentId: AgentId,
  discord: {
    enabled?: boolean;
    botToken?: string;
    webhookUrl?: string;
    guildIds?: string;
    allowedUsers?: string;
    clientId?: string;
    requireMention?: boolean;
  }
): Promise<DiscordSyncEnvResponse> {
  try {
    const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/discord/sync-env`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...getApiAuthHeaders() },
      body: JSON.stringify(discord),
    });
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      syncedKeys: Array.isArray(data?.syncedKeys) ? data.syncedKeys : [],
      envFiles: Array.isArray(data?.envFiles) ? data.envFiles : [],
      error: data?.error || data?.detail || (!res.ok ? `Sync failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: unknown) {
    return {
      success: false,
      agentId,
      syncedKeys: [],
      envFiles: [],
      error: err instanceof Error ? err.message : 'Failed to sync Discord environment variables.',
    };
  }
}

