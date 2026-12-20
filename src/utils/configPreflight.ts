import { AgentFullConfig, AgentId } from '../types';

export type PreflightSeverity = 'pass' | 'warning' | 'blocker';

export interface PreflightCheck {
  id: string;
  label: string;
  severity: PreflightSeverity;
  message: string;
  field?: string;
  remediation?: string;
}

export interface PreflightReport {
  agentId: AgentId;
  ok: boolean;
  canProceed: boolean;
  blockers: PreflightCheck[];
  warnings: PreflightCheck[];
  checks: PreflightCheck[];
  checkedAt: string;
  source: 'client' | 'express' | 'python';
}

export interface PreflightOptions {
  manualNativeContent?: string;
  source?: 'client' | 'express' | 'python';
}

export const SUPPORTED_AGENT_IDS: readonly AgentId[] = [
  'hermes-agent',
  'zeroclaw',
  'openclaw',
  'picoclaw',
];

const VALID_AGENTS: ReadonlySet<string> = new Set(SUPPORTED_AGENT_IDS);

const OPENCLAW_DISALLOWED_CHANNEL_KEYS: Record<string, string[]> = {
  telegram: ['allowedUsers', 'mode'],
  discord: ['botToken', 'clientId', 'guildIds', 'allowedUsers'],
  slack: ['socketMode'],
  whatsapp: ['sessionId'],
  matrix: ['roomIds'],
};

const DUMMY_APP_IDS = new Set(['1234567890', '0000000000', '123456789', 'placeholder']);

function isEnvReference(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('env:') ||
    trimmed.startsWith('$') ||
    (trimmed.startsWith('${') && trimmed.endsWith('}')) ||
    trimmed.includes('***') ||
    trimmed.toUpperCase().startsWith('REDACTED')
  );
}

function isPlaceholderToken(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return true;
  if (
    trimmed === 'your_token_here' ||
    trimmed === 'your-token-here' ||
    trimmed === 'changeme' ||
    trimmed === 'placeholder' ||
    trimmed === 'todo'
  ) {
    return true;
  }
  if (trimmed.startsWith('env:') && trimmed.length <= 4) return true;
  return false;
}

function isCorruptedEndpoint(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  return (
    /\d{2,5}[a-zA-Z]+:\d{2,5}/.test(trimmed) ||
    trimmed.startsWith('moa://local') ||
    trimmed.startsWith('http://local:') ||
    trimmed === 'http://local'
  );
}

function isValidHttpUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function looksLikePlaintextSecret(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || isEnvReference(trimmed) || isPlaceholderToken(trimmed)) {
    return false;
  }
  // Common provider / bot token patterns
  return (
    trimmed.startsWith('sk-') ||
    trimmed.startsWith('sk-or-') ||
    trimmed.startsWith('sk-ant-') ||
    trimmed.startsWith('gsk_') ||
    trimmed.startsWith('xoxb-') ||
    trimmed.startsWith('xapp-') ||
    /^[MN][A-Za-z\d_-]{20,}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{25,}$/.test(trimmed) ||
    /^\d{8,12}:[A-Za-z0-9_-]{30,}$/.test(trimmed)
  );
}

function parseNativeJson(raw?: string): { data: Record<string, any> | null; error?: string } {
  if (!raw || !raw.trim()) return { data: null };
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return { data: null };
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { data: parsed as Record<string, any> };
    }
    return { data: null };
  } catch (err: any) {
    return {
      data: null,
      error: err?.message ? String(err.message) : 'Invalid JSON syntax',
    };
  }
}

export function isSupportedAgentId(agentId: string): agentId is AgentId {
  return VALID_AGENTS.has(agentId);
}

export function runConfigPreflight(
  agentId: AgentId,
  config: Partial<AgentFullConfig> | Record<string, any> | null | undefined,
  options: PreflightOptions = {}
): PreflightReport {
  const checks: PreflightCheck[] = [];
  const cfg = (config || {}) as Record<string, any>;
  const model = (cfg.model && typeof cfg.model === 'object' ? cfg.model : {}) as Record<string, any>;
  const channels = (cfg.channels && typeof cfg.channels === 'object' ? cfg.channels : {}) as Record<string, any>;
  const storage = (cfg.storage && typeof cfg.storage === 'object' ? cfg.storage : {}) as Record<string, any>;
  const moa = (cfg.moa && typeof cfg.moa === 'object' ? cfg.moa : {}) as Record<string, any>;
  const gateway = (cfg.gateway && typeof cfg.gateway === 'object' ? cfg.gateway : {}) as Record<string, any>;
  const source = options.source || 'client';

  // 1. Model identifier & provider check (all agents)
  const modelName = typeof model.model === 'string' ? model.model.trim() : '';
  const provider = typeof model.provider === 'string' ? model.provider.trim() : '';
  if (!modelName) {
    checks.push({
      id: 'model-name',
      label: 'Model Identifier',
      severity: 'blocker',
      field: 'model.model',
      message: 'Model identifier is empty.',
      remediation: 'Select or enter a valid model name before saving.',
    });
  } else {
    checks.push({
      id: 'model-name',
      label: 'Model Identifier',
      severity: 'pass',
      field: 'model.model',
      message: `Target model set to ${modelName}${provider ? ` (${provider})` : ''}.`,
    });
  }

  // 2. Endpoint URL sanity check (all agents)
  const baseUrl = typeof model.baseUrl === 'string' ? model.baseUrl.trim() : '';
  if (baseUrl) {
    if (isCorruptedEndpoint(baseUrl)) {
      checks.push({
        id: 'model-base-url',
        label: 'Model Endpoint URL',
        severity: 'blocker',
        field: 'model.baseUrl',
        message: `Endpoint URL "${baseUrl}" appears malformed or uses an internal legacy alias.`,
        remediation: 'Replace with a valid http:// or https:// URL (for example http://192.168.1.49:11434).',
      });
    } else if (!isValidHttpUrl(baseUrl)) {
      checks.push({
        id: 'model-base-url',
        label: 'Model Endpoint URL',
        severity: 'blocker',
        field: 'model.baseUrl',
        message: `Endpoint URL "${baseUrl}" is missing a valid http:// or https:// scheme.`,
        remediation: 'Include http:// or https:// and a valid hostname.',
      });
    } else {
      checks.push({
        id: 'model-base-url',
        label: 'Model Endpoint URL',
        severity: 'pass',
        field: 'model.baseUrl',
        message: `Endpoint URL looks valid (${baseUrl}).`,
      });
    }
  } else if (provider === 'ollama' || provider === 'custom') {
    checks.push({
      id: 'model-base-url',
      label: 'Model Endpoint URL',
      severity: 'warning',
      field: 'model.baseUrl',
      message: `Provider "${provider}" has no explicit Base URL; default fallback endpoint will be used.`,
      remediation: 'Set an explicit Base URL to avoid unintended fallback routing.',
    });
  } else {
    checks.push({
      id: 'model-base-url',
      label: 'Model Endpoint URL',
      severity: 'pass',
      field: 'model.baseUrl',
      message: 'Using provider default endpoint.',
    });
  }

  // 3. Plaintext secret check across model & channels (all agents)
  const secretFindings: string[] = [];
  if (typeof model.apiKey === 'string' && looksLikePlaintextSecret(model.apiKey)) {
    secretFindings.push('model.apiKey');
  }
  const discord = (channels.discord && typeof channels.discord === 'object' ? channels.discord : {}) as Record<string, any>;
  if (typeof discord.botToken === 'string' && looksLikePlaintextSecret(discord.botToken)) {
    secretFindings.push('channels.discord.botToken');
  }
  const telegram = (channels.telegram && typeof channels.telegram === 'object' ? channels.telegram : {}) as Record<string, any>;
  if (typeof telegram.botToken === 'string' && looksLikePlaintextSecret(telegram.botToken)) {
    secretFindings.push('channels.telegram.botToken');
  }
  const slack = (channels.slack && typeof channels.slack === 'object' ? channels.slack : {}) as Record<string, any>;
  if (typeof slack.botToken === 'string' && looksLikePlaintextSecret(slack.botToken)) {
    secretFindings.push('channels.slack.botToken');
  }

  if (secretFindings.length > 0) {
    checks.push({
      id: 'plaintext-secrets',
      label: 'Secret Hygiene',
      severity: 'warning',
      field: secretFindings[0],
      message: `Plaintext token detected in ${secretFindings.join(', ')}.`,
      remediation: 'Prefer env:VAR_NAME references and store real tokens in the agent .env file.',
    });
  } else {
    checks.push({
      id: 'plaintext-secrets',
      label: 'Secret Hygiene',
      severity: 'pass',
      message: 'No plaintext API keys or bot tokens detected in config fields.',
    });
  }

  // 4. Discord channel token check (all agents)
  if (discord.enabled) {
    const token = typeof discord.botToken === 'string' ? discord.botToken.trim() : '';
    if (!token || isPlaceholderToken(token)) {
      checks.push({
        id: 'discord-token',
        label: 'Discord Token Readiness',
        severity: 'warning',
        field: 'channels.discord.botToken',
        message: 'Discord is enabled without a configured bot token or env reference.',
        remediation: 'Set channels.discord.botToken to env:OPENCLAW_DISCORD_TOKEN (or the agent env variable) or disable Discord.',
      });
    } else if (token.startsWith('env:')) {
      checks.push({
        id: 'discord-token',
        label: 'Discord Token Readiness',
        severity: 'pass',
        field: 'channels.discord.botToken',
        message: `Discord uses env reference ${token}.`,
      });
    } else {
      checks.push({
        id: 'discord-token',
        label: 'Discord Token Readiness',
        severity: 'pass',
        field: 'channels.discord.botToken',
        message: 'Discord bot token field is populated.',
      });
    }
  }

  // 5. EverOS / memory backend endpoint validation (all agents)
  if (storage.memoryBackend === 'everos') {
    const vectorUrl = typeof storage.vectorDbUrl === 'string' ? storage.vectorDbUrl.trim() : '';
    const embedUrl = typeof storage.embeddingBaseUrl === 'string' ? storage.embeddingBaseUrl.trim() : '';
    if (vectorUrl && !isValidHttpUrl(vectorUrl)) {
      checks.push({
        id: 'everos-url',
        label: 'EverOS Endpoint',
        severity: 'blocker',
        field: 'storage.vectorDbUrl',
        message: `EverOS endpoint "${vectorUrl}" is not a valid http:// or https:// URL.`,
        remediation: 'Update the EverOS endpoint URL (for example http://everos:8888).',
      });
    } else if (embedUrl && !isValidHttpUrl(embedUrl)) {
      checks.push({
        id: 'everos-url',
        label: 'EverOS Embedding Endpoint',
        severity: 'blocker',
        field: 'storage.embeddingBaseUrl',
        message: `EverOS embedding Base URL "${embedUrl}" is not a valid http:// or https:// URL.`,
        remediation: 'Provide a full http:// or https:// Base URL for embeddings.',
      });
    } else {
      checks.push({
        id: 'everos-url',
        label: 'EverOS Endpoint',
        severity: 'pass',
        field: 'storage.vectorDbUrl',
        message: vectorUrl
          ? `EverOS memory backend targets ${vectorUrl}.`
          : 'EverOS memory backend selected (uses default endpoint).',
      });
    }
  }

  // 6. Native manual config JSON parse check (if supplied)
  const nativeParse = parseNativeJson(options.manualNativeContent);
  if (nativeParse.error) {
    checks.push({
      id: 'native-json-syntax',
      label: 'Native Config Syntax',
      severity: 'blocker',
      message: `Manual native JSON contains a syntax error: ${nativeParse.error}`,
      remediation: 'Fix the JSON syntax error before applying to disk or restarting the container.',
    });
  }

  // 7. Agent-specific rules (all 4 agents covered equally)
  if (agentId === 'openclaw') {
    const gatewayMode = typeof gateway.mode === 'string' ? gateway.mode.trim() : '';
    if (!gatewayMode) {
      checks.push({
        id: 'openclaw-gateway-mode',
        label: 'OpenClaw Gateway Mode',
        severity: 'warning',
        field: 'gateway.mode',
        message: 'gateway.mode is missing; OpenClaw may block startup until gateway.mode is set to "local" or "remote".',
        remediation: 'Set gateway.mode to "local" (default) in Gateway or Configuration.',
      });
    } else {
      checks.push({
        id: 'openclaw-gateway-mode',
        label: 'OpenClaw Gateway Mode',
        severity: 'pass',
        field: 'gateway.mode',
        message: `gateway.mode is "${gatewayMode}".`,
      });
    }

    const clientId = typeof discord.clientId === 'string' ? discord.clientId.trim() : '';
    const appIdFromNative =
      nativeParse.data?.channels?.discord?.applicationId != null
        ? String(nativeParse.data.channels.discord.applicationId).trim()
        : '';
    if (DUMMY_APP_IDS.has(clientId) || DUMMY_APP_IDS.has(appIdFromNative)) {
      checks.push({
        id: 'openclaw-discord-appid',
        label: 'OpenClaw Discord App ID',
        severity: 'blocker',
        field: 'channels.discord.clientId',
        message: 'Placeholder Discord application/client ID ("1234567890") detected.',
        remediation: 'Clear the dummy ID or set your real Discord application ID.',
      });
    }

    const guildIds = typeof discord.guildIds === 'string' ? discord.guildIds.trim() : '';
    if (guildIds) {
      const invalidGuild = guildIds
        .split(',')
        .map((g) => g.trim())
        .filter(Boolean)
        .find((g) => !/^\d{5,25}$/.test(g));
      if (invalidGuild) {
        checks.push({
          id: 'openclaw-discord-guilds',
          label: 'OpenClaw Discord Guild IDs',
          severity: 'warning',
          field: 'channels.discord.guildIds',
          message: `Guild ID "${invalidGuild}" does not look like a numeric Discord snowflake.`,
          remediation: 'Use comma-separated numeric Discord server IDs.',
        });
      }
    }

    // Check native JSON for disallowed legacy OpenClaw channel keys
    if (nativeParse.data?.channels && typeof nativeParse.data.channels === 'object') {
      const offending: string[] = [];
      for (const [chName, badKeys] of Object.entries(OPENCLAW_DISALLOWED_CHANNEL_KEYS)) {
        const chObj = nativeParse.data.channels[chName];
        if (chObj && typeof chObj === 'object') {
          for (const key of badKeys) {
            if (Object.prototype.hasOwnProperty.call(chObj, key)) {
              offending.push(`channels.${chName}.${key}`);
            }
          }
        }
      }
      if (offending.length > 0) {
        checks.push({
          id: 'openclaw-legacy-keys',
          label: 'OpenClaw Schema Guard',
          severity: 'blocker',
          message: `Legacy disallowed channel properties found: ${offending.join(', ')}.`,
          remediation: 'Remove these keys or run schema sanitization before restarting OpenClaw.',
        });
      } else {
        checks.push({
          id: 'openclaw-legacy-keys',
          label: 'OpenClaw Schema Guard',
          severity: 'pass',
          message: 'No legacy disallowed OpenClaw channel keys detected.',
        });
      }
    }
  } else if (agentId === 'zeroclaw') {
    const port = gateway.port;
    if (port !== undefined && port !== null && (typeof port !== 'number' || port < 1 || port > 65535)) {
      checks.push({
        id: 'zeroclaw-gateway-port',
        label: 'ZeroClaw Port Range',
        severity: 'blocker',
        field: 'gateway.port',
        message: `Invalid port "${String(port)}" for ZeroClaw.`,
        remediation: 'Choose a TCP port between 1 and 65535.',
      });
    } else {
      checks.push({
        id: 'zeroclaw-runtime',
        label: 'ZeroClaw Schema Check',
        severity: 'pass',
        message: 'ZeroClaw core configuration fields are structurally valid.',
      });
    }
  } else if (agentId === 'picoclaw') {
    const versionVal = cfg.version;
    const numericVersion = typeof versionVal === 'number' ? versionVal : Number.parseInt(String(versionVal ?? ''), 10);
    if (versionVal !== undefined && Number.isNaN(numericVersion)) {
      checks.push({
        id: 'picoclaw-version',
        label: 'PicoClaw Config Version',
        severity: 'warning',
        field: 'version',
        message: `PicoClaw expects a numeric config version; got "${String(versionVal)}".`,
        remediation: 'Save through the dashboard to normalize version to an integer (e.g. 2).',
      });
    } else {
      checks.push({
        id: 'picoclaw-version',
        label: 'PicoClaw Config Version',
        severity: 'pass',
        field: 'version',
        message: 'PicoClaw config version is compatible.',
      });
    }
  } else if (agentId === 'hermes-agent') {
    if (moa.enabled) {
      const proposers = Array.isArray(moa.proposerModels) ? moa.proposerModels.filter((m: unknown) => typeof m === 'string' && m.trim()) : [];
      const aggregator = typeof moa.aggregatorModel === 'string' ? moa.aggregatorModel.trim() : '';
      if (proposers.length === 0 && !aggregator) {
        checks.push({
          id: 'hermes-moa-models',
          label: 'Hermes MoA Pipeline',
          severity: 'warning',
          field: 'moa.proposerModels',
          message: 'Mixture-of-Agents (MoA) is enabled without any proposer or aggregator models.',
          remediation: 'Add at least one proposer model and an aggregator model, or disable MoA.',
        });
      } else {
        checks.push({
          id: 'hermes-moa-models',
          label: 'Hermes MoA Pipeline',
          severity: 'pass',
          field: 'moa.proposerModels',
          message: `MoA configured with ${proposers.length} proposer(s)${aggregator ? ` and aggregator ${aggregator}` : ''}.`,
        });
      }
    } else {
      checks.push({
        id: 'hermes-runtime',
        label: 'Hermes Agent Schema Check',
        severity: 'pass',
        message: 'Hermes single-model configuration looks ready.',
      });
    }
  }

  const blockers = checks.filter((c) => c.severity === 'blocker');
  const warnings = checks.filter((c) => c.severity === 'warning');

  return {
    agentId,
    ok: blockers.length === 0 && warnings.length === 0,
    canProceed: blockers.length === 0,
    blockers,
    warnings,
    checks,
    checkedAt: new Date().toISOString(),
    source,
  };
}
