import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import * as TOML from 'smol-toml';
import YAML from 'yaml';

export interface SanitizePreSaveResult<T = any> {
  sanitized: T;
  modified: boolean;
  sanitizedFields: string[];
}

export interface MigrationFileAction {
  migrationKey: string;
  agentId: string;
  filePath: string;
  action: 'version_converted' | 'secrets_sanitized' | 'schema_cleaned' | 'already_valid';
  convertedFields: Array<{
    field: string;
    previousValue: string;
    convertedValue: number;
  }>;
  sanitizedFields: string[];
}

export interface MigrationStatusReport {
  dbPath: string;
  appliedMigrations: Array<{
    migrationKey: string;
    description: string;
    appliedAt: string;
    status: string;
  }>;
  agentConfigVersions: Array<{
    agentId: string;
    filePath: string;
    fieldName: string;
    previousValue: string | null;
    convertedValue: number;
    migratedAt: string;
  }>;
  recentAuditLog: Array<{
    migrationKey: string;
    agentId: string;
    filePath: string;
    action: string;
    sanitizedFieldCount: number;
    sanitizedFields: string[];
    createdAt: string;
  }>;
}

const EXCLUDED_METADATA_KEY_RE =
  /(?:_mode|_type|_enabled|_ttl|_count|_url|_uri|_endpoint|_header|_prefix|^max_tokens$|^prompt_tokens$|^completion_tokens$|^total_tokens$|^context_window$|^token_limit$|^mode$|^type$|^enabled$|^label$|^title$|^description$|^name$)/i;

const SECRET_LEAF_KEY_RE =
  /(?:^|[_.-])(?:secret|token|credential|credentials|password|passwd|pwd|api[_.-]?keys?|auth[_.-]?token|auth[_.-]?key|bot[_.-]?token|webhook[_.-]?secret|signing[_.-]?secret|access[_.-]?token|refresh[_.-]?token|client[_.-]?secret|bearer[_.-]?token|private[_.-]?key)$/i;

const SECRET_PARENT_CONTAINER_RE = /^(?:auth|credentials|secrets)$/i;
const SECRET_CHILD_IN_CONTAINER_RE = /^(?:token|key|secret|password|passwd|value|auth)$/i;

const ENV_VAR_SECRET_NAME_RE =
  /(?:SECRET|TOKEN|CREDENTIAL|AUTH_KEY|AUTH_TOKEN|API_KEY|PASSWORD|PASSWD|PRIVATE_KEY)/i;

const SAFE_REFERENCE_RE =
  /^(?:env:[A-Z0-9_.-]+|\$\{[A-Z0-9_.-]+\}|%[A-Z0-9_.-]+%|\*\*\*MASKED\*\*\*|\[REDACTED\]|\[NOT_HERE\]|redacted|none)$/i;

const KNOWN_SECRET_PREFIX_RE =
  /^(?:sk-|sk-ant-|sk-proj-|ghp_|gho_|github_pat_|AIza|xoxb-|xoxp-|AKIA|glpat-|hf_|npm_|rk_live_|pk_live_|eyJ[A-Za-z0-9_-]{8,})/i;

const PLACEHOLDER_CREDENTIAL_RE =
  /^(?:your[_-].*(?:key|token|secret)|changeme|replace[_-]?me|insert[_-]?(?:key|token)|hardcoded[_-]?.*)/i;

const URL_USERINFO_SECRET_RE = /^https?:\/\/[^/\s:@]+:[^/\s@]+@/i;

const ALLOWED_MIGRATION_FILENAMES = new Set([
  'picoclaw.json',
  'picoclaw_config.json',
  'config.json',
  'zeroclaw.toml',
  'config.toml',
  'zeroclaw_config.json',
  'persistence.json',
]);

export const PICOCLAW_ALLOWED_TOP_LEVEL_KEYS = new Set([
  'version',
  'agents',
  'session',
  'model_list',
  'channel_list',
  'tools',
  'heartbeat',
  'devices',
  'voice',
  'hooks',
  'gateway',
  'isolation',
]);

export function convertLegacyVersionToInt(
  value: unknown,
  agentId: string = 'picoclaw'
): number {
  const defaultVersion = agentId === 'zeroclaw' ? 1 : 2;

  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return defaultVersion;

    if (/^\d+$/.test(trimmed)) {
      const parsed = parseInt(trimmed, 10);
      return parsed > 0 ? parsed : defaultVersion;
    }

    const semverMatch = trimmed.match(/^v?(\d+)\.(\d+)(?:\.(\d+))?(?:[-+].*)?$/i);
    if (semverMatch) {
      const major = parseInt(semverMatch[1], 10);
      const minor = parseInt(semverMatch[2], 10);
      if (agentId === 'picoclaw' && major === 1 && minor === 0) {
        return 2;
      }
      return major > 0 ? major : defaultVersion;
    }
  }

  return defaultVersion;
}

export function isSecretBearingKey(key: string, parentKey: string = ''): boolean {
  const normalizedKey = String(key || '').trim();
  if (!normalizedKey) return false;
  if (EXCLUDED_METADATA_KEY_RE.test(normalizedKey)) return false;
  if (SECRET_LEAF_KEY_RE.test(normalizedKey)) return true;
  if (
    SECRET_PARENT_CONTAINER_RE.test(String(parentKey || '').trim()) &&
    SECRET_CHILD_IN_CONTAINER_RE.test(normalizedKey)
  ) {
    return true;
  }
  return false;
}

function shannonEntropy(input: string): number {
  if (!input) return 0;
  const counts = new Map<string, number>();
  for (const ch of input) {
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / input.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function isHardcodedCredentialLiteral(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (SAFE_REFERENCE_RE.test(trimmed)) return false;
  if (URL_USERINFO_SECRET_RE.test(trimmed)) return true;
  // Safe plain URLs without embedded credentials or query token params
  if (/^https?:\/\//i.test(trimmed) && !/[?&](?:token|key|secret|auth)=/i.test(trimmed)) {
    return false;
  }
  if (KNOWN_SECRET_PREFIX_RE.test(trimmed)) return true;
  if (/^Bearer\s+[A-Za-z0-9._~+/=-]{6,}$/i.test(trimmed)) return true;
  if (PLACEHOLDER_CREDENTIAL_RE.test(trimmed)) return true;
  if (trimmed.length >= 12 && shannonEntropy(trimmed) >= 2.6) return true;
  // Any hardcoded non-reference string of >= 6 chars assigned to a secret field
  if (trimmed.length >= 6 && !/\s/.test(trimmed)) return true;
  return trimmed.length > 0;
}

function toCanonicalEnvPlaceholder(
  agentId: string | undefined,
  fieldPath: string,
  insideEnvMap: boolean,
  leafKey: string
): string {
  if (insideEnvMap) {
    const envVar = leafKey
      .replace(/[^A-Za-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toUpperCase();
    return `\${${envVar || 'REDACTED_CREDENTIAL'}}`;
  }

  const normalizedAgent = String(agentId || 'CLAWDOCK')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  const normalizedPath = fieldPath
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  const varName = normalizedPath.startsWith(normalizedAgent)
    ? normalizedPath
    : `${normalizedAgent}_${normalizedPath}`;
  return `env:${varName || 'CLAWDOCK_CREDENTIAL'}`;
}

export function sanitizeConfigPreSave<T = any>(
  input: T,
  agentId?: string
): SanitizePreSaveResult<T> {
  const sanitizedFields: string[] = [];
  let modified = false;

  const visit = (
    node: any,
    currentPath: string,
    parentKey: string,
    inEnvMap: boolean
  ): any => {
    if (Array.isArray(node)) {
      return node.map((item, idx) => {
        const itemPath = `${currentPath}[${idx}]`;
        if (typeof item === 'string' && isSecretBearingKey(parentKey, '') && isHardcodedCredentialLiteral(item)) {
          sanitizedFields.push(itemPath);
          modified = true;
          return toCanonicalEnvPlaceholder(agentId, itemPath, inEnvMap, parentKey);
        }
        return visit(item, itemPath, parentKey, inEnvMap);
      });
    }

    if (node && typeof node === 'object') {
      const out: Record<string, any> = {};
      for (const [key, val] of Object.entries(node)) {
        const nextPath = currentPath ? `${currentPath}.${key}` : key;
        const childIsEnvMap =
          key === 'customEnv' ||
          key === 'vars' ||
          (key === 'env' && Boolean(val && typeof val === 'object' && !Array.isArray(val)));

        if (typeof val === 'string') {
          const isEnvSecret = inEnvMap && ENV_VAR_SECRET_NAME_RE.test(key);
          const isSecretKey = isSecretBearingKey(key, parentKey);

          if ((isEnvSecret || isSecretKey) && isHardcodedCredentialLiteral(val)) {
            out[key] = toCanonicalEnvPlaceholder(agentId, nextPath, inEnvMap, key);
            sanitizedFields.push(nextPath);
            modified = true;
            continue;
          }
        }

        out[key] = visit(val, nextPath, key, inEnvMap || childIsEnvMap);
      }
      return out;
    }

    return node;
  };

  const sanitized = visit(input, '', '', false);
  return { sanitized, modified, sanitizedFields };
}

function normalizeAllowFromServer(val: unknown, fallback: string[]): string[] {
  if (Array.isArray(val)) {
    const cleaned = val.map(v => String(v || '').trim()).filter(Boolean);
    return cleaned.length > 0 ? cleaned : fallback;
  }
  if (typeof val === 'string') {
    const cleaned = val.split(',').map(v => v.trim()).filter(Boolean);
    return cleaned.length > 0 ? cleaned : fallback;
  }
  return fallback;
}

export function sanitizePicoClawNativeObjectServer(
  inputObj: any,
  existingBase?: Record<string, any> | null
): { sanitized: Record<string, any>; removedUnknownFields: string[] } {
  const src = inputObj && typeof inputObj === 'object' && !Array.isArray(inputObj) ? inputObj : {};
  const base = existingBase && typeof existingBase === 'object' && !Array.isArray(existingBase) ? existingBase : {};
  const removedUnknownFields = Object.keys(src).filter(k => !PICOCLAW_ALLOWED_TOP_LEVEL_KEYS.has(k));

  const next: Record<string, any> = {};
  for (const key of PICOCLAW_ALLOWED_TOP_LEVEL_KEYS) {
    if (key in base && base[key] !== undefined) {
      next[key] = JSON.parse(JSON.stringify(base[key]));
    }
    if (key in src && src[key] !== undefined) {
      next[key] = JSON.parse(JSON.stringify(src[key]));
    }
  }
  next.version = convertLegacyVersionToInt(src.version ?? base.version, 'picoclaw');

  const modelObj = src.model && typeof src.model === 'object' ? src.model : null;
  const securityObj = src.security && typeof src.security === 'object' ? src.security : null;
  const channelsObj = src.channels && typeof src.channels === 'object' ? src.channels : null;

  const existingAgents = next.agents && typeof next.agents === 'object' ? next.agents : {};
  const existingDefaults = existingAgents.defaults && typeof existingAgents.defaults === 'object'
    ? existingAgents.defaults
    : {};

  const modelId = String(modelObj?.model || existingDefaults.model_name || 'qwen2.5-coder:7b').trim();
  const provider = String(modelObj?.provider || '').trim();
  const apiBase = String(modelObj?.baseUrl || modelObj?.base_url || '').trim();
  const apiKey = String(modelObj?.apiKey || modelObj?.api_key || '').trim();

  const workspaceDir =
    existingDefaults.workspace ||
    (Array.isArray(securityObj?.allowedDirectories) && securityObj.allowedDirectories[0]) ||
    '~/.picoclaw/workspace';

  const nextRestrictToWorkspace =
    securityObj?.sandboxMode !== undefined
      ? securityObj.sandboxMode !== 'unrestricted'
      : (existingDefaults.restrict_to_workspace ?? true);

  next.agents = {
    list: Array.isArray(existingAgents.list) ? existingAgents.list : [],
    dispatch: existingAgents.dispatch && typeof existingAgents.dispatch === 'object'
      ? existingAgents.dispatch
      : { rules: [] },
    ...existingAgents,
    defaults: {
      workspace: workspaceDir,
      model_name: modelId,
      max_tokens:
        modelObj?.maxTokens !== undefined
          ? Number(modelObj.maxTokens) || existingDefaults.max_tokens || 2048
          : (existingDefaults.max_tokens ?? 2048),
      context_window:
        modelObj?.contextWindow !== undefined
          ? Number(modelObj.contextWindow) || existingDefaults.context_window || 32000
          : (existingDefaults.context_window ?? 32000),
      temperature:
        modelObj?.temperature !== undefined
          ? Number(modelObj.temperature)
          : (existingDefaults.temperature ?? 0.4),
      ...existingDefaults,
      restrict_to_workspace: nextRestrictToWorkspace,
      ...(modelObj?.model ? { model_name: modelId } : {}),
      ...(modelObj?.maxTokens !== undefined ? { max_tokens: Number(modelObj.maxTokens) || 2048 } : {}),
      ...(modelObj?.contextWindow !== undefined ? { context_window: Number(modelObj.contextWindow) || 32000 } : {}),
      ...(modelObj?.temperature !== undefined ? { temperature: Number(modelObj.temperature) } : {}),
    },
  };

  const currentModelList = Array.isArray(next.model_list) ? [...next.model_list] : [];
  if (modelId) {
    const existingIdx = currentModelList.findIndex(
      (m: any) => m && (m.model_name === modelId || m.model === modelId)
    );
    if (existingIdx >= 0) {
      currentModelList[existingIdx] = {
        ...currentModelList[existingIdx],
        model_name: currentModelList[existingIdx].model_name || modelId,
        ...(provider ? { provider } : {}),
        model: modelId,
        ...(apiBase ? { api_base: apiBase } : {}),
        ...(apiKey ? { api_keys: [apiKey] } : {}),
      };
    } else if (currentModelList.length > 0 && modelObj) {
      currentModelList[0] = {
        ...currentModelList[0],
        model_name: modelId,
        model: modelId,
        ...(provider ? { provider } : {}),
        ...(apiBase ? { api_base: apiBase } : {}),
        ...(apiKey ? { api_keys: [apiKey] } : {}),
      };
    } else if (currentModelList.length === 0) {
      currentModelList.push({
        model_name: modelId,
        provider: provider || 'ollama',
        model: modelId,
        ...(apiBase ? { api_base: apiBase } : { api_base: 'http://localhost:11434' }),
        ...(apiKey ? { api_keys: [apiKey] } : {}),
      });
    }
  }
  next.model_list = currentModelList;

  const storageObj = src.storage && typeof src.storage === 'object' ? src.storage : null;
  if (storageObj?.autoSummarizeInterval !== undefined && Number(storageObj.autoSummarizeInterval) > 0) {
    next.agents.defaults.summarize_message_threshold = Number(storageObj.autoSummarizeInterval);
  }

  const hasBaseChannelList = Boolean(
    base.channel_list &&
    typeof base.channel_list === 'object' &&
    !Array.isArray(base.channel_list) &&
    Object.keys(base.channel_list).length > 0
  );
  const existingChannelList =
    next.channel_list && typeof next.channel_list === 'object' && !Array.isArray(next.channel_list)
      ? { ...next.channel_list }
      : {};
  if (!src.channel_list) {
    const tgTokenRaw = String(channelsObj?.telegram?.botToken || '').trim();
    const shouldSyncTelegram =
      Boolean(channelsObj?.telegram && typeof channelsObj.telegram === 'object') &&
      (!hasBaseChannelList ||
        Boolean(channelsObj?.telegram?.enabled) ||
        (Boolean(tgTokenRaw) && tgTokenRaw !== 'env:PICOCLAW_TELEGRAM_TOKEN'));

    if (shouldSyncTelegram && channelsObj?.telegram) {
      const prevTg = existingChannelList.telegram && typeof existingChannelList.telegram === 'object'
        ? existingChannelList.telegram
        : {};
      const prevSettings = prevTg.settings && typeof prevTg.settings === 'object' ? prevTg.settings : {};
      existingChannelList.telegram = {
        ...prevTg,
        enabled: Boolean(channelsObj.telegram.enabled),
        type: prevTg.type || 'telegram',
        allow_from: normalizeAllowFromServer(channelsObj.telegram.allowedUsers, prevTg.allow_from || ['@sipeed_user']),
        settings: {
          ...prevSettings,
          token: String(channelsObj.telegram.botToken || prevSettings.token || 'env:PICOCLAW_TELEGRAM_TOKEN'),
        },
      };
    }

    const dc = channelsObj?.discord;
    const discordTokenRaw = String(dc?.botToken || '').trim();
    const discordGuildsRaw = String(dc?.guildIds || '').trim();
    const discordWebhookRaw = String(dc?.webhookUrl || '').trim();
    const discordUsersRaw = String(dc?.allowedUsers || '').trim();
    const hasCustomDiscord =
      Boolean(existingChannelList.discord) ||
      (Boolean(discordTokenRaw) && discordTokenRaw !== 'env:DISCORD_BOT_TOKEN') ||
      (Boolean(discordGuildsRaw) && discordGuildsRaw !== 'env:DISCORD_GUILD_ID') ||
      Boolean(discordUsersRaw) ||
      Boolean(discordWebhookRaw);

    const shouldSyncDiscord =
      Boolean(dc && typeof dc === 'object') &&
      ((!hasBaseChannelList && Boolean(dc.enabled)) || hasCustomDiscord);

    if (shouldSyncDiscord && dc) {
      const prevDc = existingChannelList.discord && typeof existingChannelList.discord === 'object'
        ? existingChannelList.discord
        : {};
      const prevSettings = prevDc.settings && typeof prevDc.settings === 'object' ? prevDc.settings : {};
      const resolvedToken =
        discordTokenRaw && discordTokenRaw !== '********'
          ? discordTokenRaw
          : String(prevSettings.token || 'env:DISCORD_BOT_TOKEN');
      const allowSource = discordUsersRaw ? dc.allowedUsers : undefined;
      existingChannelList.discord = {
        ...prevDc,
        enabled: Boolean(dc.enabled),
        type: prevDc.type || 'discord',
        allow_from: normalizeAllowFromServer(allowSource, Array.isArray(prevDc.allow_from) ? prevDc.allow_from : []),
        settings: {
          ...prevSettings,
          token: resolvedToken,
          ...(dc.requireMention !== undefined ? { mention_only: Boolean(dc.requireMention) } : {}),
        },
      };
    }
  }
  if (Object.keys(existingChannelList).length > 0) {
    next.channel_list = existingChannelList;
  }

  const existingGw = next.gateway && typeof next.gateway === 'object' ? next.gateway : {};
  if (Object.keys(existingGw).length > 0 || src.port !== undefined || src.logLevel !== undefined) {
    next.gateway = {
      host: existingGw.host || 'localhost',
      port: Number(existingGw.port || src.port || 8083),
      hot_reload: existingGw.hot_reload ?? false,
      log_level: existingGw.log_level || src.logLevel || 'info',
    };
  }

  return { sanitized: next, removedUnknownFields };
}

function updateTomlVersionAndSecrets(
  rawToml: string,
  agentId: string
): { content: string; modified: boolean; convertedFields: Array<{ field: string; previousValue: string; convertedValue: number }>; sanitizedFields: string[] } {
  const parsed = TOML.parse(rawToml) as Record<string, any>;
  const convertedFields: Array<{ field: string; previousValue: string; convertedValue: number }> = [];
  let updated = rawToml;
  let modified = false;

  // Check top-level schema_version
  if (typeof parsed.schema_version === 'string') {
    const nextInt = convertLegacyVersionToInt(parsed.schema_version, agentId);
    convertedFields.push({
      field: 'schema_version',
      previousValue: String(parsed.schema_version),
      convertedValue: nextInt,
    });
    updated = updated.replace(
      /^(\s*schema_version\s*=\s*)(["'])[^"']*\2/m,
      `$1${nextInt}`
    );
    modified = true;
  } else if (parsed.schema_version === undefined && agentId === 'zeroclaw') {
    // Ensure top-level integer schema_version exists before the first [section]
    const inferredInt = convertLegacyVersionToInt(
      parsed.version ?? parsed.agent?.version,
      agentId
    );
    convertedFields.push({
      field: 'schema_version',
      previousValue: 'missing',
      convertedValue: inferredInt,
    });
    updated = `schema_version = ${inferredInt}\n\n${updated}`;
    modified = true;
  }

  // Check top-level version (if string like "1.0.0")
  if (typeof parsed.version === 'string') {
    const nextInt = convertLegacyVersionToInt(parsed.version, agentId);
    convertedFields.push({
      field: 'version',
      previousValue: String(parsed.version),
      convertedValue: nextInt,
    });
    updated = updated.replace(
      /^(\s*version\s*=\s*)(["'])[^"']*\2/m,
      `$1${nextInt}`
    );
    modified = true;
  }

  // Check [agent].version (if string like "1.0.0")
  if (parsed.agent && typeof parsed.agent === 'object' && typeof parsed.agent.version === 'string') {
    const nextInt = convertLegacyVersionToInt(parsed.agent.version, agentId);
    convertedFields.push({
      field: 'agent.version',
      previousValue: String(parsed.agent.version),
      convertedValue: nextInt,
    });
    updated = updated.replace(
      /(\[agent\][\s\S]*?^\s*version\s*=\s*)(["'])[^"']*\2/m,
      `$1${nextInt}`
    );
    modified = true;
  }

  // Sanitize any hardcoded secrets inside parsed TOML structure
  const sanitizedResult = sanitizeConfigPreSave(TOML.parse(updated), agentId);
  if (sanitizedResult.modified) {
    updated = TOML.stringify(sanitizedResult.sanitized as Record<string, any>);
    modified = true;
  }

  // Verify TOML parses cleanly after update
  TOML.parse(updated);

  return {
    content: updated,
    modified,
    convertedFields,
    sanitizedFields: sanitizedResult.sanitizedFields,
  };
}

export function sanitizeRawConfigContentPreSave(
  content: string,
  format: 'json' | 'toml' | 'yaml',
  agentId?: string
): { content: string; modified: boolean; sanitizedFields: string[] } {
  if (typeof content !== 'string' || !content.trim()) {
    return { content, modified: false, sanitizedFields: [] };
  }

  if (format === 'json') {
    try {
      const parsed = JSON.parse(content);
      let workingObj = parsed;
      let schemaChanged = false;
      if (agentId === 'picoclaw' && workingObj && typeof workingObj === 'object' && !Array.isArray(workingObj)) {
        const picoCleaned = sanitizePicoClawNativeObjectServer(workingObj);
        if (picoCleaned.removedUnknownFields.length > 0 || !workingObj.agents || !Array.isArray(workingObj.model_list)) {
          workingObj = picoCleaned.sanitized;
          schemaChanged = true;
        }
      }
      const { sanitized, modified, sanitizedFields } = sanitizeConfigPreSave(workingObj, agentId);
      let nextObj = sanitized;
      let versionChanged = false;
      if (
        (agentId === 'picoclaw' || agentId === 'zeroclaw') &&
        nextObj &&
        typeof nextObj === 'object' &&
        !Array.isArray(nextObj)
      ) {
        if (typeof nextObj.version === 'string') {
          nextObj = {
            ...nextObj,
            version: convertLegacyVersionToInt(nextObj.version, agentId),
          };
          versionChanged = true;
        }
        if (typeof nextObj.schema_version === 'string') {
          nextObj = {
            ...nextObj,
            schema_version: convertLegacyVersionToInt(nextObj.schema_version, agentId),
          };
          versionChanged = true;
        }
      }
      if (!modified && !versionChanged && !schemaChanged) {
        return { content, modified: false, sanitizedFields: [] };
      }
      return {
        content: JSON.stringify(nextObj, null, 2),
        modified: true,
        sanitizedFields,
      };
    } catch {
      return { content, modified: false, sanitizedFields: [] };
    }
  }

  if (format === 'toml') {
    try {
      const parsed = TOML.parse(content) as Record<string, any>;
      const sanitizedResult = sanitizeConfigPreSave(parsed, agentId);
      let nextObj = sanitizedResult.sanitized as Record<string, any>;
      let versionChanged = false;

      if (agentId === 'zeroclaw') {
        if (typeof nextObj.version === 'string') {
          nextObj.version = convertLegacyVersionToInt(nextObj.version, 'zeroclaw');
          versionChanged = true;
        }
        if (typeof nextObj.schema_version === 'string') {
          nextObj.schema_version = convertLegacyVersionToInt(nextObj.schema_version, 'zeroclaw');
          versionChanged = true;
        }
        if (nextObj.agent && typeof nextObj.agent === 'object' && typeof nextObj.agent.version === 'string') {
          nextObj.agent = {
            ...nextObj.agent,
            version: convertLegacyVersionToInt(nextObj.agent.version, 'zeroclaw'),
          };
          versionChanged = true;
        }
      }

      if (!sanitizedResult.modified && !versionChanged) {
        return { content, modified: false, sanitizedFields: [] };
      }
      return {
        content: TOML.stringify(nextObj),
        modified: true,
        sanitizedFields: sanitizedResult.sanitizedFields,
      };
    } catch {
      return { content, modified: false, sanitizedFields: [] };
    }
  }

  if (format === 'yaml') {
    try {
      const parsed = YAML.parse(content);
      if (!parsed || typeof parsed !== 'object') {
        return { content, modified: false, sanitizedFields: [] };
      }
      const { sanitized, modified, sanitizedFields } = sanitizeConfigPreSave(parsed, agentId);
      if (!modified) {
        return { content, modified: false, sanitizedFields: [] };
      }
      return {
        content: YAML.stringify(sanitized),
        modified: true,
        sanitizedFields,
      };
    } catch {
      return { content, modified: false, sanitizedFields: [] };
    }
  }

  return { content, modified: false, sanitizedFields: [] };
}

function confinePath(baseDir: string, fileName: string): string | null {
  if (!ALLOWED_MIGRATION_FILENAMES.has(fileName)) {
    return null;
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedFile = path.resolve(resolvedBase, fileName);
  const prefix = resolvedBase.endsWith(path.sep) ? resolvedBase : `${resolvedBase}${path.sep}`;
  if (!resolvedFile.startsWith(prefix)) {
    return null;
  }
  return resolvedFile;
}

export class SqliteSchemaMigrator {
  public readonly dbPath: string;
  private db: DatabaseSync;

  constructor(dbPath: string) {
    const resolvedDbPath = path.resolve(dbPath);
    fs.mkdirSync(path.dirname(resolvedDbPath), { recursive: true });
    this.dbPath = resolvedDbPath;
    this.db = new DatabaseSync(resolvedDbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS schema_migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        migration_key TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL,
        applied_at TEXT NOT NULL,
        status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_config_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id TEXT NOT NULL,
        file_path TEXT NOT NULL,
        field_name TEXT NOT NULL,
        previous_value TEXT,
        converted_value INTEGER NOT NULL,
        migrated_at TEXT NOT NULL,
        UNIQUE(agent_id, file_path, field_name)
      );

      CREATE TABLE IF NOT EXISTS migration_audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        migration_key TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        file_path TEXT NOT NULL,
        action TEXT NOT NULL,
        sanitized_field_count INTEGER NOT NULL DEFAULT 0,
        sanitized_fields_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );
    `);
  }

  private recordMigrationBaseline(migrationKey: string, description: string): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO schema_migrations (migration_key, description, applied_at, status)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(migration_key) DO UPDATE SET
        description = excluded.description,
        status = excluded.status
    `);
    stmt.run(migrationKey, description, now, 'applied');
  }

  private upsertVersionConversion(
    agentId: string,
    filePath: string,
    fieldName: string,
    previousValue: string,
    convertedValue: number
  ): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO agent_config_versions (
        agent_id, file_path, field_name, previous_value, converted_value, migrated_at
      )
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(agent_id, file_path, field_name) DO UPDATE SET
        previous_value = excluded.previous_value,
        converted_value = excluded.converted_value,
        migrated_at = excluded.migrated_at
    `);
    stmt.run(agentId, filePath, fieldName, previousValue, convertedValue, now);
  }

  private insertAuditLog(
    migrationKey: string,
    agentId: string,
    filePath: string,
    action: string,
    sanitizedFields: string[]
  ): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO migration_audit_log (
        migration_key, agent_id, file_path, action, sanitized_field_count, sanitized_fields_json, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      migrationKey,
      agentId,
      filePath,
      action,
      sanitizedFields.length,
      JSON.stringify(sanitizedFields),
      now
    );
  }

  public runMigrations(targetDirs: string[]): {
    success: boolean;
    dbPath: string;
    actions: MigrationFileAction[];
    migratedFilesCount: number;
    sanitizedFieldsCount: number;
  } {
    this.recordMigrationBaseline(
      '001_picoclaw_version_1_0_0_to_int',
      'Convert PicoClaw string version (e.g. 1.0.0) to integer schema version'
    );
    this.recordMigrationBaseline(
      '002_zeroclaw_version_1_0_0_to_int',
      'Convert ZeroClaw string version (e.g. 1.0.0) and schema_version to integer values'
    );
    this.recordMigrationBaseline(
      '003_persistence_agent_versions_to_int',
      'Normalize picoclaw and zeroclaw version fields in persistence.json to integers'
    );
    this.recordMigrationBaseline(
      '004_presave_secret_sanitization_baseline',
      'Sanitize hardcoded credential fields in agent configurations before persistence'
    );
    this.recordMigrationBaseline(
      '005_picoclaw_native_schema_cleanup',
      'Convert legacy ClawDock wrapper keys in picoclaw.json / config.json into valid PicoClaw native schema fields'
    );

    const actions: MigrationFileAction[] = [];
    const seenDirs = new Set<string>();

    for (const rawDir of targetDirs) {
      if (!rawDir) continue;
      const resolvedDir = path.resolve(rawDir);
      if (seenDirs.has(resolvedDir)) continue;
      seenDirs.add(resolvedDir);
      if (!fs.existsSync(resolvedDir)) continue;

      // 1. PicoClaw JSON files (strip unknown pkg/config/config.go fields on native picoclaw.json / config.json)
      for (const picoFile of ['picoclaw.json', 'picoclaw_config.json', 'config.json']) {
        if (picoFile === 'config.json' && !resolvedDir.toLowerCase().includes('picoclaw')) {
          continue;
        }
        const target = confinePath(resolvedDir, picoFile);
        if (!target || !fs.existsSync(target)) continue;
        const action = this.migrateJsonConfigFile(
          target,
          'picoclaw',
          picoFile === 'picoclaw_config.json'
            ? '001_picoclaw_version_1_0_0_to_int'
            : '005_picoclaw_native_schema_cleanup',
          picoFile !== 'picoclaw_config.json'
        );
        if (action) actions.push(action);
      }

      // 2. ZeroClaw TOML files
      for (const zeroToml of ['zeroclaw.toml', 'config.toml']) {
        const target = confinePath(resolvedDir, zeroToml);
        if (!target || !fs.existsSync(target)) continue;
        const action = this.migrateZeroClawTomlFile(
          target,
          '002_zeroclaw_version_1_0_0_to_int'
        );
        if (action) actions.push(action);
      }

      // 3. ZeroClaw JSON config store
      const zeroJson = confinePath(resolvedDir, 'zeroclaw_config.json');
      if (zeroJson && fs.existsSync(zeroJson)) {
        const action = this.migrateJsonConfigFile(
          zeroJson,
          'zeroclaw',
          '002_zeroclaw_version_1_0_0_to_int'
        );
        if (action) actions.push(action);
      }

      // 4. persistence.json
      const persistFile = confinePath(resolvedDir, 'persistence.json');
      if (persistFile && fs.existsSync(persistFile)) {
        const action = this.migratePersistenceFile(
          persistFile,
          '003_persistence_agent_versions_to_int'
        );
        if (action) actions.push(action);
      }
    }

    const migratedFilesCount = actions.filter(a => a.action !== 'already_valid').length;
    const sanitizedFieldsCount = actions.reduce((sum, a) => sum + a.sanitizedFields.length, 0);

    return {
      success: true,
      dbPath: this.dbPath,
      actions,
      migratedFilesCount,
      sanitizedFieldsCount,
    };
  }

  private migrateJsonConfigFile(
    filePath: string,
    agentId: 'picoclaw' | 'zeroclaw',
    migrationKey: string,
    enforceStrictPicoClawNative: boolean = false
  ): MigrationFileAction | null {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw.trim()) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

      const convertedFields: Array<{ field: string; previousValue: string; convertedValue: number }> = [];
      let modified = false;
      let schemaCleaned = false;
      let workingObj = parsed;

      if (typeof workingObj.version !== 'number' || !Number.isInteger(workingObj.version) || workingObj.version < 1) {
        const prev = workingObj.version === undefined ? 'missing' : String(workingObj.version);
        const nextInt = convertLegacyVersionToInt(workingObj.version, agentId);
        workingObj.version = nextInt;
        convertedFields.push({ field: 'version', previousValue: prev, convertedValue: nextInt });
        this.upsertVersionConversion(agentId, filePath, 'version', prev, nextInt);
        modified = true;
      }

      if (workingObj.schema_version !== undefined && (typeof workingObj.schema_version !== 'number' || !Number.isInteger(workingObj.schema_version))) {
        const prev = String(workingObj.schema_version);
        const nextInt = convertLegacyVersionToInt(workingObj.schema_version, agentId);
        workingObj.schema_version = nextInt;
        convertedFields.push({ field: 'schema_version', previousValue: prev, convertedValue: nextInt });
        this.upsertVersionConversion(agentId, filePath, 'schema_version', prev, nextInt);
        modified = true;
      }

      if (agentId === 'picoclaw' && enforceStrictPicoClawNative) {
        const cleaned = sanitizePicoClawNativeObjectServer(workingObj);
        if (cleaned.removedUnknownFields.length > 0 || !workingObj.agents || !Array.isArray(workingObj.model_list)) {
          workingObj = cleaned.sanitized;
          schemaCleaned = true;
          modified = true;
        }
      }

      const normalizedPath = path.resolve(filePath).replace(/\\/g, '/');
      const isRuntimeHomeConfig =
        normalizedPath.startsWith('/home/') ||
        normalizedPath.startsWith('/opt/bots/home/') ||
        normalizedPath.startsWith('/root/');

      let finalObj = workingObj;
      let secretsModified = false;
      let sanitizedFields: string[] = [];
      if (!isRuntimeHomeConfig) {
        const res = sanitizeConfigPreSave(workingObj, agentId);
        finalObj = res.sanitized;
        secretsModified = res.modified;
        sanitizedFields = res.sanitizedFields;
        if (secretsModified) modified = true;
      }

      if (modified) {
        fs.writeFileSync(filePath, JSON.stringify(finalObj, null, 2), 'utf8');
        if (isRuntimeHomeConfig) {
          try { fs.chmodSync(filePath, 0o600); } catch {}
        }
        const actionType =
          convertedFields.length > 0
            ? 'version_converted'
            : schemaCleaned
              ? 'schema_cleaned'
              : 'secrets_sanitized';
        this.insertAuditLog(migrationKey, agentId, filePath, actionType, sanitizedFields);
        return {
          migrationKey,
          agentId,
          filePath,
          action: actionType,
          convertedFields,
          sanitizedFields,
        };
      }

      this.upsertVersionConversion(
        agentId,
        filePath,
        'version',
        String(workingObj.version),
        Number(workingObj.version)
      );
      return {
        migrationKey,
        agentId,
        filePath,
        action: 'already_valid',
        convertedFields: [],
        sanitizedFields: [],
      };
    } catch {
      return null;
    }
  }

  private migrateZeroClawTomlFile(
    filePath: string,
    migrationKey: string
  ): MigrationFileAction | null {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw.trim()) return null;
      const parsed = TOML.parse(raw) as Record<string, any>;
      // If scanning generic config.toml, verify it belongs to ZeroClaw
      if (path.basename(filePath) === 'config.toml') {
        const idHint = String(parsed?.agent?.id || parsed?.agent_id || '').toLowerCase();
        if (idHint && idHint !== 'zeroclaw') return null;
      }

      const result = updateTomlVersionAndSecrets(raw, 'zeroclaw');
      for (const cf of result.convertedFields) {
        this.upsertVersionConversion(
          'zeroclaw',
          filePath,
          cf.field,
          cf.previousValue,
          cf.convertedValue
        );
      }

      if (result.modified) {
        fs.writeFileSync(filePath, result.content, 'utf8');
        const actionType =
          result.convertedFields.length > 0 ? 'version_converted' : 'secrets_sanitized';
        this.insertAuditLog(
          migrationKey,
          'zeroclaw',
          filePath,
          actionType,
          result.sanitizedFields
        );
        return {
          migrationKey,
          agentId: 'zeroclaw',
          filePath,
          action: actionType,
          convertedFields: result.convertedFields,
          sanitizedFields: result.sanitizedFields,
        };
      }

      const currentVer = Number(parsed.schema_version ?? parsed.agent?.version ?? 1);
      this.upsertVersionConversion(
        'zeroclaw',
        filePath,
        'schema_version',
        String(currentVer),
        currentVer
      );
      return {
        migrationKey,
        agentId: 'zeroclaw',
        filePath,
        action: 'already_valid',
        convertedFields: [],
        sanitizedFields: [],
      };
    } catch {
      return null;
    }
  }

  private migratePersistenceFile(
    filePath: string,
    migrationKey: string
  ): MigrationFileAction | null {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw.trim()) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

      const convertedFields: Array<{ field: string; previousValue: string; convertedValue: number }> = [];
      let modified = false;
      const sanitizedFields: string[] = [];

      if (parsed.configs && typeof parsed.configs === 'object') {
        for (const aid of ['picoclaw', 'zeroclaw'] as const) {
          const cfg = parsed.configs[aid];
          if (cfg && typeof cfg === 'object') {
            if (typeof cfg.version === 'string') {
              const prev = String(cfg.version);
              const nextInt = convertLegacyVersionToInt(cfg.version, aid);
              cfg.version = nextInt;
              convertedFields.push({
                field: `configs.${aid}.version`,
                previousValue: prev,
                convertedValue: nextInt,
              });
              this.upsertVersionConversion(aid, filePath, `configs.${aid}.version`, prev, nextInt);
              modified = true;
            }
            const res = sanitizeConfigPreSave(cfg, aid);
            if (res.modified) {
              parsed.configs[aid] = res.sanitized;
              sanitizedFields.push(...res.sanitizedFields.map(f => `configs.${aid}.${f}`));
              modified = true;
            }
          }
        }
        // Also sanitize other agent configs in persistence.json without altering their schemas
        for (const [aid, cfg] of Object.entries(parsed.configs)) {
          if (aid === 'picoclaw' || aid === 'zeroclaw' || !cfg || typeof cfg !== 'object') continue;
          const res = sanitizeConfigPreSave(cfg, aid);
          if (res.modified) {
            parsed.configs[aid] = res.sanitized;
            sanitizedFields.push(...res.sanitizedFields.map(f => `configs.${aid}.${f}`));
            modified = true;
          }
        }
      }

      if (parsed.gateway && typeof parsed.gateway === 'object') {
        const gwRes = sanitizeConfigPreSave(parsed.gateway, 'openclaw');
        if (gwRes.modified) {
          parsed.gateway = gwRes.sanitized;
          sanitizedFields.push(...gwRes.sanitizedFields.map(f => `gateway.${f}`));
          modified = true;
        }
      }

      if (modified) {
        fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2), 'utf8');
        const actionType =
          convertedFields.length > 0 ? 'version_converted' : 'secrets_sanitized';
        this.insertAuditLog(
          migrationKey,
          'picoclaw,zeroclaw',
          filePath,
          actionType,
          sanitizedFields
        );
        return {
          migrationKey,
          agentId: 'persistence',
          filePath,
          action: actionType,
          convertedFields,
          sanitizedFields,
        };
      }

      return {
        migrationKey,
        agentId: 'persistence',
        filePath,
        action: 'already_valid',
        convertedFields: [],
        sanitizedFields: [],
      };
    } catch {
      return null;
    }
  }

  public recordRuntimeSanitization(
    agentId: string,
    targetPath: string,
    sanitizedFields: string[]
  ): void {
    if (!sanitizedFields.length) return;
    this.insertAuditLog(
      '004_presave_secret_sanitization_baseline',
      agentId,
      targetPath,
      'secrets_sanitized',
      sanitizedFields
    );
  }

  public getMigrationStatus(): MigrationStatusReport {
    const appliedMigrations = this.db
      .prepare(
        `SELECT migration_key, description, applied_at, status FROM schema_migrations ORDER BY id ASC`
      )
      .all()
      .map((row: any) => ({
        migrationKey: String(row.migration_key),
        description: String(row.description),
        appliedAt: String(row.applied_at),
        status: String(row.status),
      }));

    const agentConfigVersions = this.db
      .prepare(
        `SELECT agent_id, file_path, field_name, previous_value, converted_value, migrated_at FROM agent_config_versions ORDER BY id ASC`
      )
      .all()
      .map((row: any) => ({
        agentId: String(row.agent_id),
        filePath: String(row.file_path),
        fieldName: String(row.field_name),
        previousValue: row.previous_value === null ? null : String(row.previous_value),
        convertedValue: Number(row.converted_value),
        migratedAt: String(row.migrated_at),
      }));

    const recentAuditLog = this.db
      .prepare(
        `SELECT migration_key, agent_id, file_path, action, sanitized_field_count, sanitized_fields_json, created_at FROM migration_audit_log ORDER BY id DESC LIMIT 50`
      )
      .all()
      .map((row: any) => {
        let parsedFields: string[] = [];
        try {
          parsedFields = JSON.parse(String(row.sanitized_fields_json || '[]'));
        } catch {
          parsedFields = [];
        }
        return {
          migrationKey: String(row.migration_key),
          agentId: String(row.agent_id),
          filePath: String(row.file_path),
          action: String(row.action),
          sanitizedFieldCount: Number(row.sanitized_field_count || 0),
          sanitizedFields: Array.isArray(parsedFields) ? parsedFields : [],
          createdAt: String(row.created_at),
        };
      });

    return {
      dbPath: this.dbPath,
      appliedMigrations,
      agentConfigVersions,
      recentAuditLog,
    };
  }

  public close(): void {
    this.db.close();
  }
}
