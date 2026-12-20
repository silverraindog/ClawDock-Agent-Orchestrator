import type { AgentFullConfig, AgentId } from '../types';
import { isSupportedAgentId, SUPPORTED_AGENT_IDS } from './configPreflight';

export const CONFIG_BUNDLE_SCHEMA_VERSION = 1 as const;
export const REDACTED_SECRET_MARKER = '[REDACTED]';

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SENSITIVE_KEY_RE =
  /(token|secret|apikey|api_key|password|authorization|auth_token|private_key)/i;
const WEBHOOK_KEY_RE = /webhook_?url/i;
const WEBHOOK_SECRET_URL_RE = /\/api\/webhooks\//i;
const MAX_BUNDLE_BYTES = 2 * 1024 * 1024;
const MAX_PRESETS = 200;

export interface ClawDockConfigBundle {
  schemaVersion: typeof CONFIG_BUNDLE_SCHEMA_VERSION;
  exportedAt: string;
  appVersion?: string;
  agents: Partial<Record<AgentId, AgentFullConfig>>;
  presets?: unknown[];
  everos?: Record<string, unknown>;
  redactedFields: string[];
}

export interface ExportConfigBundleResult {
  bundle: ClawDockConfigBundle;
  redactedCount: number;
  agentCount: number;
  presetCount: number;
}

export type ParseConfigBundleResult =
  | { ok: true; bundle: ClawDockConfigBundle }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isEnvReference(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith('env:') || (trimmed.startsWith('${') && trimmed.endsWith('}'));
}

function shouldRedactLeaf(key: string, value: string): boolean {
  if (!value.trim() || isEnvReference(value)) return false;
  if (SENSITIVE_KEY_RE.test(key)) return true;
  if (WEBHOOK_KEY_RE.test(key) && WEBHOOK_SECRET_URL_RE.test(value)) return true;
  return false;
}

function cloneAndRedact(
  value: unknown,
  pathPrefix: string,
  redactedFields: string[],
  depth = 0
): unknown {
  if (depth > 20 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item, idx) =>
      cloneAndRedact(item, `${pathPrefix}[${idx}]`, redactedFields, depth + 1)
    );
  }
  if (!isPlainObject(value)) return value;

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(key)) continue;
    const childPath = pathPrefix ? `${pathPrefix}.${key}` : key;
    if (typeof entry === 'string' && shouldRedactLeaf(key, entry)) {
      out[key] = '';
      redactedFields.push(childPath);
    } else if (Array.isArray(entry) && SENSITIVE_KEY_RE.test(key)) {
      out[key] = [];
      if (entry.length > 0) redactedFields.push(childPath);
    } else {
      out[key] = cloneAndRedact(entry, childPath, redactedFields, depth + 1);
    }
  }
  return out;
}

function stripUnsafeDeep(value: unknown, depth = 0): unknown {
  if (depth > 20 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripUnsafeDeep(item, depth + 1));
  }
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(key)) continue;
    out[key] = stripUnsafeDeep(entry, depth + 1);
  }
  return out;
}

export function exportConfigBundle(input: {
  configs: Partial<Record<AgentId, AgentFullConfig>>;
  presets?: unknown[];
  everos?: Record<string, unknown> | null;
  appVersion?: string;
}): ExportConfigBundleResult {
  const redactedFields: string[] = [];
  const agents: Partial<Record<AgentId, AgentFullConfig>> = {};
  let agentCount = 0;

  for (const agentId of SUPPORTED_AGENT_IDS) {
    const cfg = input.configs?.[agentId];
    if (!cfg || !isPlainObject(cfg)) continue;
    agents[agentId] = cloneAndRedact(cfg, `agents.${agentId}`, redactedFields) as AgentFullConfig;
    agentCount += 1;
  }

  const bundle: ClawDockConfigBundle = {
    schemaVersion: CONFIG_BUNDLE_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    ...(input.appVersion ? { appVersion: input.appVersion } : {}),
    agents,
    redactedFields,
  };

  let presetCount = 0;
  if (Array.isArray(input.presets) && input.presets.length > 0) {
    const cleanedPresets = input.presets
      .slice(0, MAX_PRESETS)
      .map((preset, idx) => cloneAndRedact(preset, `presets[${idx}]`, redactedFields));
    bundle.presets = cleanedPresets;
    presetCount = cleanedPresets.length;
  }

  if (input.everos && isPlainObject(input.everos)) {
    bundle.everos = cloneAndRedact(input.everos, 'everos', redactedFields) as Record<string, unknown>;
  }

  return {
    bundle,
    redactedCount: redactedFields.length,
    agentCount,
    presetCount,
  };
}

export function parseConfigBundle(rawJson: string): ParseConfigBundleResult {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return { ok: false, error: 'Paste or select a JSON backup file to continue.' };
  }
  if (rawJson.length > MAX_BUNDLE_BYTES) {
    return { ok: false, error: 'Backup file exceeds the 2 MB size limit.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'Invalid JSON syntax. Verify the backup file was not truncated.' };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Backup root must be a JSON object.' };
  }

  if (parsed.schemaVersion !== CONFIG_BUNDLE_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Unsupported backup schemaVersion "${String(parsed.schemaVersion ?? 'missing')}". Expected ${CONFIG_BUNDLE_SCHEMA_VERSION}.`,
    };
  }

  if (!isPlainObject(parsed.agents)) {
    return { ok: false, error: 'Backup must include an "agents" object.' };
  }

  const agents: Partial<Record<AgentId, AgentFullConfig>> = {};
  for (const [key, value] of Object.entries(parsed.agents)) {
    if (UNSAFE_KEYS.has(key) || !isSupportedAgentId(key)) continue;
    if (!isPlainObject(value)) continue;
    agents[key] = stripUnsafeDeep(value) as AgentFullConfig;
  }

  if (Object.keys(agents).length === 0) {
    return {
      ok: false,
      error: 'Backup contains no supported agent configurations (hermes-agent, zeroclaw, openclaw, picoclaw).',
    };
  }

  const redactedFields = Array.isArray(parsed.redactedFields)
    ? parsed.redactedFields
        .filter((item): item is string => typeof item === 'string' && item.length <= 256)
        .slice(0, 1000)
    : [];

  const bundle: ClawDockConfigBundle = {
    schemaVersion: CONFIG_BUNDLE_SCHEMA_VERSION,
    exportedAt:
      typeof parsed.exportedAt === 'string' && parsed.exportedAt.trim()
        ? parsed.exportedAt.trim()
        : new Date().toISOString(),
    ...(typeof parsed.appVersion === 'string' ? { appVersion: parsed.appVersion.slice(0, 64) } : {}),
    agents,
    redactedFields,
  };

  if (Array.isArray(parsed.presets)) {
    bundle.presets = parsed.presets.slice(0, MAX_PRESETS).map((item) => stripUnsafeDeep(item));
  }
  if (isPlainObject(parsed.everos)) {
    bundle.everos = stripUnsafeDeep(parsed.everos) as Record<string, unknown>;
  }

  return { ok: true, bundle };
}

function isRedactedOrBlank(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' || trimmed === REDACTED_SECRET_MARKER;
  }
  return false;
}

function mergeNodePreservingSecrets(
  existing: unknown,
  imported: unknown,
  agentPath: string,
  redactedSet: Set<string>,
  depth = 0
): unknown {
  if (depth > 20) return imported;
  if (!isPlainObject(imported)) return imported;

  const base = isPlainObject(existing) ? existing : {};
  const result: Record<string, unknown> = { ...(stripUnsafeDeep(base) as Record<string, unknown>) };

  for (const [key, nextVal] of Object.entries(imported)) {
    if (UNSAFE_KEYS.has(key)) continue;
    const prevVal = Object.prototype.hasOwnProperty.call(base, key) ? base[key] : undefined;
    const fullPath = `${agentPath}.${key}`;
    const isSensitive =
      redactedSet.has(fullPath) ||
      SENSITIVE_KEY_RE.test(key) ||
      (WEBHOOK_KEY_RE.test(key) && typeof prevVal === 'string' && WEBHOOK_SECRET_URL_RE.test(prevVal));

    if (isSensitive && isRedactedOrBlank(nextVal) && typeof prevVal === 'string' && prevVal.trim() !== '') {
      result[key] = prevVal;
      continue;
    }

    if (isSensitive && Array.isArray(nextVal) && nextVal.length === 0 && Array.isArray(prevVal) && prevVal.length > 0) {
      result[key] = prevVal;
      continue;
    }

    if (isPlainObject(nextVal) && isPlainObject(prevVal)) {
      result[key] = mergeNodePreservingSecrets(prevVal, nextVal, fullPath, redactedSet, depth + 1);
      continue;
    }

    result[key] = stripUnsafeDeep(nextVal, depth + 1);
  }

  return result;
}

export function mergeImportedAgentConfig(
  agentId: AgentId,
  existing: AgentFullConfig | undefined,
  imported: AgentFullConfig,
  redactedFields: string[] = []
): AgentFullConfig {
  const redactedSet = new Set(redactedFields);
  return mergeNodePreservingSecrets(
    existing || {},
    imported,
    `agents.${agentId}`,
    redactedSet
  ) as AgentFullConfig;
}
