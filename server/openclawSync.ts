import fs from 'node:fs';
import path from 'node:path';
import {
  assertSafeGatewayMode,
  isSafeContainerPath,
  isSafeContainerRef,
  runDockerFileSync,
} from './dockerExec';
import {
  isEnvPlaceholderOrMaskServer,
  isUnresolvedEnvPlaceholderServer,
} from './discordHelpers';

export const OPENCLAW_HOST_CONFIG_CANDIDATES: string[] = [
  path.join(process.cwd(), 'data', 'clawdock', 'openclaw.json'),
  '/data/clawdock/openclaw.json',
  '/data/configs/openclaw.json',
  '/home/openclaw/.openclaw/openclaw.json',
  '/home/openclaw/.openclaw/config.json',
  '/home/openclaw/openclaw.json',
  '/home/openclaw/config.json',
  '/opt/bots/home/openclaw/.openclaw/openclaw.json',
  '/opt/bots/home/openclaw/.openclaw/config.json',
  '/opt/bots/home/openclaw/openclaw.json',
  '/opt/bots/home/openclaw/config.json',
];

export const OPENCLAW_DISALLOWED_ROOT_KEYS_SERVER = new Set([
  'agentId',
  'agent_id',
  'version',
  'schemaVersion',
  'openclawFormatVersion',
  'model',
  'system',
  'security',
  'storage',
  'customEnv',
  'moa',
  'fallback',
  'providerMapping',
  'agent_name',
  'persona',
  'name',
  'port',
  'logLevel',
  'mode',
]);

export function isOpenClawRuntimePathServer(filePath: string): boolean {
  const norm = String(filePath || '').replace(/\\/g, '/');
  return norm.startsWith('/home/openclaw') || norm.startsWith('/opt/bots/home/openclaw');
}

export interface OpenClawSyncDeps {
  DEFAULT_NATIVE_FILES: Record<string, { fileName: string; format: string; content: string }>;
  getAgentStates: () => Record<string, { containerName?: string; containerId?: string }>;
  AGENT_CONTAINER_MAPPING: Record<string, string[]>;
  hasDockerControlChannel: () => boolean;
  getDockerExecEnv: () => NodeJS.ProcessEnv;
  resolveOpenClawRuntimeObjServer: (obj: any) => any;
}

export function createOpenClawSyncHelpers(deps: OpenClawSyncDeps) {
  const {
    DEFAULT_NATIVE_FILES,
    getAgentStates,
    AGENT_CONTAINER_MAPPING,
    hasDockerControlChannel,
    getDockerExecEnv,
    resolveOpenClawRuntimeObjServer,
  } = deps;

  function discoverOpenClawContainerTargets(): Array<{ name: string; running: boolean; status: string }> {
    if (!hasDockerControlChannel()) return [];
    const agentStates = getAgentStates();
    const candidateSet = new Set<string>(
      [
        agentStates['openclaw']?.containerName,
        agentStates['openclaw']?.containerId,
        ...(AGENT_CONTAINER_MAPPING['openclaw'] || []),
        'openclaw-gateway',
        'openclaw',
      ].filter((v): v is string => Boolean(v && !String(v).startsWith('c_')))
    );

    try {
      const psOut = runDockerFileSync(['ps', '-a', '--format', '{{.Names}}'], {
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: getDockerExecEnv(),
      });
      for (const raw of psOut.split(/\r?\n/)) {
        const name = raw.trim();
        if (name && name.toLowerCase().includes('openclaw') && !name.toLowerCase().includes('clawdock')) {
          candidateSet.add(name);
        }
      }
    } catch {}

    const discovered: Array<{ name: string; running: boolean; status: string }> = [];
    const seenNames = new Set<string>();
    for (const cand of Array.from(candidateSet)) {
      if (!isSafeContainerRef(cand)) continue;
      try {
        const out = runDockerFileSync(['inspect', '-f', '{{.State.Running}},{{.State.Status}},{{.Name}}', cand], {
          timeout: 2000,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: getDockerExecEnv(),
        }).trim();
        if (!out) continue;
        const [runningStr, statusStr, rawName] = out.split(',');
        const resolvedName = (rawName || cand).replace(/^\//, '') || cand;
        if (seenNames.has(resolvedName)) continue;
        seenNames.add(resolvedName);
        discovered.push({
          name: resolvedName,
          running: runningStr === 'true',
          status: (statusStr || '').trim(),
        });
      } catch {}
    }
    return discovered;
  }

  function sanitizeOpenClawNativeObjectServer(inputObj: any, fallbackGateway?: Record<string, any>): Record<string, any> {
    let baselineTemplate: Record<string, any> = {};
    try {
      baselineTemplate = JSON.parse(DEFAULT_NATIVE_FILES['openclaw'].content);
    } catch {}

    const src =
      inputObj && typeof inputObj === 'object' && !Array.isArray(inputObj)
        ? JSON.parse(JSON.stringify(inputObj))
        : {};

    const cleaned: Record<string, any> = {};
    for (const [k, v] of Object.entries(src)) {
      if (!OPENCLAW_DISALLOWED_ROOT_KEYS_SERVER.has(k)) {
        cleaned[k] = v;
      }
    }

    if (!cleaned.$schema && baselineTemplate.$schema) cleaned.$schema = baselineTemplate.$schema;
    if (!cleaned.meta && baselineTemplate.meta) cleaned.meta = baselineTemplate.meta;

    if (!cleaned.plugins || typeof cleaned.plugins !== 'object') {
      cleaned.plugins = baselineTemplate.plugins
        ? JSON.parse(JSON.stringify(baselineTemplate.plugins))
        : { entries: { discord: { enabled: true }, ollama: { enabled: true } } };
    } else {
      cleaned.plugins.entries = {
        ...(baselineTemplate.plugins?.entries || { discord: { enabled: true }, ollama: { enabled: true } }),
        ...(cleaned.plugins.entries && typeof cleaned.plugins.entries === 'object' ? cleaned.plugins.entries : {}),
      };
    }

    if (!cleaned.agents || typeof cleaned.agents !== 'object') {
      cleaned.agents = baselineTemplate.agents ? JSON.parse(JSON.stringify(baselineTemplate.agents)) : {};
    }
    if (!cleaned.agents.defaults || typeof cleaned.agents.defaults !== 'object') {
      cleaned.agents.defaults = {};
    }
    delete cleaned.agents.defaults.tools;
    cleaned.agents.defaults.workspace = cleaned.agents.defaults.workspace || '/home/openclaw/.openclaw/workspace';
    cleaned.agents.defaults.sandbox = {
      ...(cleaned.agents.defaults.sandbox || {}),
      mode: 'off',
    };

    if (src.model && typeof src.model === 'object') {
      const prov = String(src.model.provider || 'openai').trim() || 'openai';
      const rawMod = String(src.model.model || src.model.default || 'gpt-4o').trim() || 'gpt-4o';
      const modelRef = rawMod.includes('/') ? rawMod : `${prov}/${rawMod}`;
      const shortModId = rawMod.includes('/') ? rawMod.split('/').slice(1).join('/') : rawMod;

      cleaned.agents.defaults.model = modelRef;
      if (cleaned.agents.entries?.openclaw && typeof cleaned.agents.entries.openclaw === 'object') {
        cleaned.agents.entries.openclaw.model = modelRef;
      }

      if (!cleaned.models || typeof cleaned.models !== 'object') {
        cleaned.models = { mode: 'merge', providers: {} };
      }
      if (!cleaned.models.providers || typeof cleaned.models.providers !== 'object') {
        cleaned.models.providers = {};
      }
      const existingProv =
        cleaned.models.providers[prov] && typeof cleaned.models.providers[prov] === 'object'
          ? cleaned.models.providers[prov]
          : {};
      let resolvedBaseUrl =
        src.model.baseUrl ||
        src.model.base_url ||
        existingProv.baseUrl ||
        (prov === 'openai'
          ? 'https://api.openai.com/v1'
          : prov === 'anthropic'
            ? 'https://api.anthropic.com/v1'
            : prov === 'ollama' || prov === 'custom'
              ? 'http://192.168.1.49:11434/v1'
              : undefined);
      if (
        resolvedBaseUrl &&
        (prov === 'ollama' ||
          prov === 'custom' ||
          String(resolvedBaseUrl).includes('11434') ||
          String(resolvedBaseUrl).includes('192.168.'))
      ) {
        const trimmedUrl = String(resolvedBaseUrl).replace(/\/+$/, '');
        resolvedBaseUrl = trimmedUrl.endsWith('/v1') ? trimmedUrl : `${trimmedUrl}/v1`;
      }
      cleaned.models.providers[prov] = {
        ...existingProv,
        ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
        api: existingProv.api || (prov === 'anthropic' ? 'anthropic-messages' : 'openai-completions'),
        ...(src.model.maxTokens ? { maxTokens: Number(src.model.maxTokens) } : {}),
        ...(src.model.apiKey || src.model.api_key ? { apiKey: src.model.apiKey || src.model.api_key } : {}),
        models:
          Array.isArray(existingProv.models) && existingProv.models.length > 0
            ? existingProv.models
            : [
                {
                  id: shortModId,
                  name: shortModId,
                  contextWindow: Number(src.model.contextWindow) || 128000,
                  maxTokens: Number(src.model.maxTokens) || 4096,
                },
              ],
      };
    }

    if (cleaned.models?.providers?.ollama && typeof cleaned.models.providers.ollama === 'object') {
      const oUrl = String(
        cleaned.models.providers.ollama.baseUrl ||
          cleaned.models.providers.ollama.base_url ||
          'http://192.168.1.49:11434/v1'
      ).replace(/\/+$/, '');
      cleaned.models.providers.ollama.baseUrl = oUrl.endsWith('/v1') ? oUrl : `${oUrl}/v1`;
      delete cleaned.models.providers.ollama.base_url;
      cleaned.models.providers.ollama.api = cleaned.models.providers.ollama.api || 'openai-completions';
    }

    if (src.system && typeof src.system === 'object') {
      if (!cleaned.agents.entries || typeof cleaned.agents.entries !== 'object') {
        cleaned.agents.entries = {};
      }
      cleaned.agents.entries.openclaw = {
        ...(cleaned.agents.entries.openclaw || {}),
        name: src.system.agentName || cleaned.agents.entries.openclaw?.name || 'OpenClaw Gateway',
        description:
          src.system.systemPrompt ||
          cleaned.agents.entries.openclaw?.description ||
          'Multi-channel cooperative assistant gateway and coordinator',
        workspace: cleaned.agents.entries.openclaw?.workspace || '/home/openclaw/.openclaw/workspace',
      };
    }

    const baseEnvVars = baselineTemplate?.env?.vars && typeof baselineTemplate.env.vars === 'object' ? baselineTemplate.env.vars : {};
    if (!cleaned.env || typeof cleaned.env !== 'object') {
      cleaned.env = baselineTemplate.env ? JSON.parse(JSON.stringify(baselineTemplate.env)) : { vars: {} };
    }
    const existingVars = cleaned.env.vars && typeof cleaned.env.vars === 'object' ? cleaned.env.vars : {};
    const incomingEnvVars =
      src.customEnv && typeof src.customEnv === 'object'
        ? Object.fromEntries(Object.entries(src.customEnv).map(([k, v]) => [k, String(v ?? '')]))
        : {};
    const sto = src.storage && typeof src.storage === 'object' ? src.storage : null;
    const everosActive = sto ? sto.memoryBackend === 'everos' || Boolean(sto.syncWithEverOS) : true;
    const rawStorageUrl = sto && typeof sto.vectorDbUrl === 'string' ? sto.vectorDbUrl.trim().replace(/\/+$/, '') : '';
    const rawIncomingUrl = typeof incomingEnvVars.EVEROS_BASE_URL === 'string' ? incomingEnvVars.EVEROS_BASE_URL.trim().replace(/\/+$/, '') : '';
    const everosUrl =
      (rawStorageUrl && rawStorageUrl !== 'http://everos:8888'
        ? rawStorageUrl
        : rawIncomingUrl ||
          rawStorageUrl ||
          String(existingVars.EVEROS_BASE_URL || existingVars.EVEROS_ENDPOINT || baseEnvVars.EVEROS_BASE_URL || 'http://everos:8888').trim().replace(/\/+$/, '')) ||
      'http://everos:8888';
    const everosUserId =
      String(incomingEnvVars.EVEROS_USER_ID || existingVars.EVEROS_USER_ID || baseEnvVars.EVEROS_USER_ID || 'openclaw').trim() ||
      'openclaw';
    const everosTransport =
      String(incomingEnvVars.EVEROS_MCP_TRANSPORT || existingVars.EVEROS_MCP_TRANSPORT || baseEnvVars.EVEROS_MCP_TRANSPORT || 'stdio').trim() ||
      'stdio';

    cleaned.env.vars = {
      ...baseEnvVars,
      ...existingVars,
      ...incomingEnvVars,
      ...(everosActive
        ? {
            EVEROS_BASE_URL: everosUrl,
            EVEROS_ENDPOINT: everosUrl,
            EVEROS_USER_ID: everosUserId,
            EVEROS_MCP_TRANSPORT: everosTransport,
          }
        : {}),
    };

    if (everosActive) {
      if (!cleaned.mcp || typeof cleaned.mcp !== 'object' || Array.isArray(cleaned.mcp)) {
        cleaned.mcp = {};
      }
      if (!cleaned.mcp.servers || typeof cleaned.mcp.servers !== 'object' || Array.isArray(cleaned.mcp.servers)) {
        cleaned.mcp.servers = {};
      }
      const prevEveros =
        cleaned.mcp.servers.everos && typeof cleaned.mcp.servers.everos === 'object' ? cleaned.mcp.servers.everos : null;
      const isHttpEveros = prevEveros?.transport === 'http' || (Boolean(prevEveros?.url) && !prevEveros?.command);
      if (isHttpEveros && prevEveros) {
        cleaned.mcp.servers.everos = {
          ...prevEveros,
          enabled: prevEveros.enabled !== false,
          env: {
            ...(prevEveros.env && typeof prevEveros.env === 'object' ? prevEveros.env : {}),
            EVEROS_BASE_URL: everosUrl,
            EVEROS_USER_ID: everosUserId,
          },
        };
      } else {
        const baselineEveros = baselineTemplate?.mcp?.servers?.everos || {};
        cleaned.mcp.servers.everos = {
          ...baselineEveros,
          ...(prevEveros || {}),
          enabled: prevEveros?.enabled !== false,
          transport: 'stdio',
          command: prevEveros?.command || baselineEveros.command || 'everos-mcp',
          args: Array.isArray(prevEveros?.args) ? prevEveros.args : (baselineEveros.args || []),
          env: {
            ...(baselineEveros.env && typeof baselineEveros.env === 'object' ? baselineEveros.env : {}),
            ...(prevEveros?.env && typeof prevEveros.env === 'object' ? prevEveros.env : {}),
            EVEROS_BASE_URL: everosUrl,
            EVEROS_USER_ID: everosUserId,
            EVEROS_MCP_TRANSPORT: everosTransport,
          },
        };
      }
    }

    if (cleaned.channels && typeof cleaned.channels === 'object') {
      if ('webhook' in cleaned.channels) delete cleaned.channels.webhook;

      if (cleaned.channels.telegram && typeof cleaned.channels.telegram === 'object') {
        const tg = cleaned.channels.telegram;
        if ('allowedUsers' in tg) {
          if (!Array.isArray(tg.allowFrom) || tg.allowFrom.length === 0) {
            if (Array.isArray(tg.allowedUsers)) {
              const parsed = tg.allowedUsers.map((v: any) => String(v || '').trim()).filter(Boolean);
              tg.allowFrom = parsed.length > 0 ? parsed : ['*'];
            } else if (typeof tg.allowedUsers === 'string' && tg.allowedUsers.trim()) {
              tg.allowFrom = tg.allowedUsers
                .split(',')
                .map((s: string) => s.trim())
                .filter(Boolean);
            } else {
              tg.allowFrom = ['*'];
            }
          }
          delete tg.allowedUsers;
        }
        if ('mode' in tg) {
          delete tg.mode;
        }
        if (tg.webhookUrl === null || tg.webhookUrl === '') {
          delete tg.webhookUrl;
        }
        if (!tg.dmPolicy) tg.dmPolicy = 'open';
        if (!Array.isArray(tg.allowFrom)) {
          tg.allowFrom =
            typeof tg.allowFrom === 'string' && tg.allowFrom.trim()
              ? tg.allowFrom
                  .split(',')
                  .map((s: string) => s.trim())
                  .filter(Boolean)
              : ['*'];
        }
      }

      if (cleaned.channels.discord && typeof cleaned.channels.discord === 'object') {
        const dc = cleaned.channels.discord;
        if ('botToken' in dc) {
          if (dc.botToken && !dc.token) dc.token = dc.botToken;
          delete dc.botToken;
        }
        if ('clientId' in dc) {
          const cid = String(dc.clientId || '').trim();
          if (cid && cid !== '1234567890' && !isEnvPlaceholderOrMaskServer(cid) && !dc.applicationId) {
            dc.applicationId = cid;
          }
          delete dc.clientId;
        }
        const appId = String(dc.applicationId || '').trim();
        if (!appId || appId === '1234567890' || isEnvPlaceholderOrMaskServer(appId)) {
          delete dc.applicationId;
        }
        if ('allowedUsers' in dc) {
          if (!Array.isArray(dc.allowFrom) || dc.allowFrom.length === 0) {
            if (Array.isArray(dc.allowedUsers)) {
              const parsed = dc.allowedUsers.map((v: any) => String(v || '').trim()).filter(Boolean);
              dc.allowFrom = parsed.length > 0 ? parsed : ['*'];
            } else if (typeof dc.allowedUsers === 'string' && dc.allowedUsers.trim()) {
              dc.allowFrom = dc.allowedUsers
                .split(',')
                .map((s: string) => s.trim())
                .filter(Boolean);
            } else {
              dc.allowFrom = ['*'];
            }
          }
          delete dc.allowedUsers;
        }
        if ('guildIds' in dc) {
          const rawGids =
            typeof dc.guildIds === 'string'
              ? dc.guildIds
                  .split(/[,\s]+/)
                  .map((s: string) => s.trim())
                  .filter((id: string) => /^\d+$/.test(id))
              : Array.isArray(dc.guildIds)
                ? dc.guildIds
                    .map((s: any) => String(s || '').trim())
                    .filter((id: string) => /^\d+$/.test(id))
                : [];
          if (rawGids.length > 0 && (!dc.guilds || typeof dc.guilds !== 'object' || Object.keys(dc.guilds).length === 0)) {
            dc.groupPolicy = 'allowlist';
            dc.guilds = Object.fromEntries(rawGids.map((id: string) => [id, {}]));
          }
          delete dc.guildIds;
        }
        for (const uiDcKey of [
          'webhookUrl',
          'allowAllUsers',
          'allowedRoles',
          'allowedChannels',
          'freeResponseChannels',
          'homeChannel',
          'requireMention',
          'autoThread',
          'ignoreNoMention',
          'commandSyncPolicy',
        ]) {
          delete dc[uiDcKey];
        }
        dc.intents = {
          messageContent: true,
          guildMembers: true,
          ...(dc.intents && typeof dc.intents === 'object' ? dc.intents : {}),
        };
        if (!Array.isArray(dc.allowFrom)) {
          dc.allowFrom =
            typeof dc.allowFrom === 'string' && dc.allowFrom.trim()
              ? dc.allowFrom
                  .split(',')
                  .map((s: string) => s.trim())
                  .filter(Boolean)
              : ['*'];
        }
      }

      if (cleaned.channels.slack && typeof cleaned.channels.slack === 'object') {
        const sk = cleaned.channels.slack;
        if ('socketMode' in sk) {
          if (!sk.mode) {
            sk.mode = sk.socketMode ? 'socket' : 'http';
          }
          delete sk.socketMode;
        }
      }

      if (cleaned.channels.whatsapp && typeof cleaned.channels.whatsapp === 'object') {
        delete cleaned.channels.whatsapp.sessionId;
        delete cleaned.channels.whatsapp.webhookUrl;
        const wa = cleaned.channels.whatsapp;
        if (!wa.enabled && !Object.entries(wa).some(([k, v]) => k !== 'enabled' && Boolean(v))) {
          delete cleaned.channels.whatsapp;
        }
      }

      if (cleaned.channels.matrix && typeof cleaned.channels.matrix === 'object') {
        delete cleaned.channels.matrix.roomIds;
        if (!cleaned.channels.matrix.enabled && !cleaned.channels.matrix.homeserver && !cleaned.channels.matrix.accessToken) {
          delete cleaned.channels.matrix;
        }
      }
    }

    const mergedGateway: Record<string, any> = {
      ...(baselineTemplate.gateway || {
        port: 8082,
        mode: 'local',
        bind: 'lan',
        auth: { mode: 'token', token: process.env.OPENCLAW_GATEWAY_TOKEN || '' },
      }),
      ...(fallbackGateway && typeof fallbackGateway === 'object' ? fallbackGateway : {}),
      ...(cleaned.gateway && typeof cleaned.gateway === 'object' ? cleaned.gateway : {}),
    };
    delete mergedGateway.onboardedAt;
    if (!mergedGateway.mode || typeof mergedGateway.mode !== 'string' || !mergedGateway.mode.trim()) {
      mergedGateway.mode = 'local';
    }
    cleaned.gateway = mergedGateway;

    if (!cleaned.logging && baselineTemplate.logging) {
      cleaned.logging = baselineTemplate.logging;
    }

    return cleaned;
  }

  function inspectOpenClawConfigFiles() {
    const checkedFiles: string[] = [];
    const validFiles: string[] = [];
    const missingGatewayFiles: string[] = [];
    const invalidSchemaFiles: string[] = [];
    const unresolvedRuntimeFiles: string[] = [];
    let containerLogBlocked = false;

    for (const filePath of OPENCLAW_HOST_CONFIG_CANDIDATES) {
      try {
        if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) continue;
        checkedFiles.push(filePath);
        const raw = fs.readFileSync(filePath, 'utf8').trim();
        if (!raw) {
          missingGatewayFiles.push(filePath);
          continue;
        }
        const parsed = JSON.parse(raw);
        const modeVal = typeof parsed?.gateway?.mode === 'string' ? parsed.gateway.mode.trim() : '';
        const hasDisallowedKeys = Boolean(
          parsed &&
            typeof parsed === 'object' &&
            (Object.keys(parsed).some((k) => OPENCLAW_DISALLOWED_ROOT_KEYS_SERVER.has(k)) ||
              (parsed.channels &&
                typeof parsed.channels === 'object' &&
                ('webhook' in parsed.channels ||
                  'allowedUsers' in (parsed.channels.telegram || {}) ||
                  'mode' in (parsed.channels.telegram || {}) ||
                  'botToken' in (parsed.channels.discord || {}) ||
                  'clientId' in (parsed.channels.discord || {}) ||
                  'guildIds' in (parsed.channels.discord || {}) ||
                  'allowedUsers' in (parsed.channels.discord || {}) ||
                  'socketMode' in (parsed.channels.slack || {}) ||
                  'sessionId' in (parsed.channels.whatsapp || {}) ||
                  'webhookUrl' in (parsed.channels.whatsapp || {}) ||
                  'roomIds' in (parsed.channels.matrix || {}))) ||
              (parsed.agents?.defaults && 'tools' in parsed.agents.defaults) ||
              (parsed.agents?.defaults?.sandbox?.mode && parsed.agents.defaults.sandbox.mode !== 'off') ||
              (parsed.gateway && typeof parsed.gateway === 'object' && 'onboardedAt' in parsed.gateway))
        );
        if (isOpenClawRuntimePathServer(filePath) && parsed?.channels && typeof parsed.channels === 'object') {
          const dcRt = parsed.channels.discord;
          const tgRt = parsed.channels.telegram;
          const dcUnresolved = Boolean(dcRt?.enabled) && isUnresolvedEnvPlaceholderServer(dcRt?.token);
          const dcDummyApp = String(dcRt?.applicationId || '').trim() === '1234567890';
          const tgUnresolved = Boolean(tgRt?.enabled) && isUnresolvedEnvPlaceholderServer(tgRt?.botToken);
          if (dcUnresolved || dcDummyApp || tgUnresolved) {
            unresolvedRuntimeFiles.push(filePath);
          }
        }
        if (hasDisallowedKeys) {
          invalidSchemaFiles.push(filePath);
        }
        if (modeVal && !hasDisallowedKeys) {
          validFiles.push(filePath);
        } else {
          missingGatewayFiles.push(filePath);
        }
      } catch {
        missingGatewayFiles.push(filePath);
      }
    }

    const containers = discoverOpenClawContainerTargets();
    for (const c of containers) {
      if (!isSafeContainerRef(c.name)) continue;
      try {
        const logs = runDockerFileSync(['logs', '--tail', '25', c.name], {
          timeout: 2000,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: getDockerExecEnv(),
        });
        const blockedRe =
          /missing gateway\.mode|Gateway start blocked|Invalid config at|Unrecognized keys|OpenClaw config is invalid|invalid config:|must not have additional properties/i;
        if (blockedRe.test(logs || '')) {
          const lines = (logs || '').split(/\r?\n/);
          const lastBlockedIdx = lines.reduce((acc, line, idx) => (blockedRe.test(line) ? idx : acc), -1);
          const lastStartedIdx = lines.reduce(
            (acc, line, idx) => (/listening on|Gateway started|ready on|gateway running/i.test(line) ? idx : acc),
            -1
          );
          if (lastBlockedIdx > lastStartedIdx) {
            containerLogBlocked = true;
          }
        }
      } catch {}
    }

    return {
      checkedFiles,
      validFiles,
      missingGatewayFiles,
      invalidSchemaFiles,
      unresolvedRuntimeFiles,
      containerLogBlocked,
    };
  }

  function syncOpenClawGatewayConfig(opts: {
    mode?: string;
    port?: number;
    bind?: string;
    auth?: any;
    restartIfNeeded?: boolean;
  }) {
    const mode = (opts.mode || 'local').trim() || 'local';
    const port = Number(opts.port) || 8082;
    const bind = (opts.bind || 'lan').trim() || 'lan';
    const auth =
      opts.auth && typeof opts.auth === 'object'
        ? opts.auth
        : { mode: 'token', token: process.env.OPENCLAW_GATEWAY_TOKEN || '' };
    const execLogs: string[] = [];

    let baselineTemplate: Record<string, any> = {};
    try {
      baselineTemplate = JSON.parse(DEFAULT_NATIVE_FILES['openclaw'].content);
    } catch {
      baselineTemplate = {};
    }

    const mergeGatewayIntoObj = (obj: any) => {
      const cleaned = sanitizeOpenClawNativeObjectServer(
        obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : baselineTemplate,
        { port, mode, bind, auth }
      );
      cleaned.gateway = {
        ...(cleaned.gateway || {}),
        port: opts.port ? port : cleaned.gateway?.port || port,
        mode,
        bind: opts.bind ? bind : cleaned.gateway?.bind || bind,
        auth: opts.auth ? auth : cleaned.gateway?.auth || auth,
      };
      delete cleaned.gateway.onboardedAt;
      return cleaned;
    };

    let bestExistingObj: Record<string, any> | null = null;
    for (const cand of [
      '/home/openclaw/.openclaw/openclaw.json',
      '/opt/bots/home/openclaw/.openclaw/openclaw.json',
      '/home/openclaw/openclaw.json',
      '/opt/bots/home/openclaw/openclaw.json',
      path.join(process.cwd(), 'data', 'clawdock', 'openclaw.json'),
      '/data/clawdock/openclaw.json',
    ]) {
      try {
        if (fs.existsSync(cand)) {
          const parsed = JSON.parse(fs.readFileSync(cand, 'utf8'));
          if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
            bestExistingObj = parsed;
            break;
          }
        }
      } catch {}
    }
    const mergedBaseline = mergeGatewayIntoObj(bestExistingObj || baselineTemplate);

    const shouldWriteTarget = (target: string): boolean => {
      if (fs.existsSync(target)) return true;
      if (target.startsWith('/home/openclaw')) return fs.existsSync('/home/openclaw');
      if (target.startsWith('/opt/bots/home/openclaw')) return fs.existsSync('/opt/bots/home/openclaw');
      if (target.startsWith('/data/configs')) return fs.existsSync('/data/configs');
      return true;
    };

    for (const target of OPENCLAW_HOST_CONFIG_CANDIDATES) {
      try {
        if (!shouldWriteTarget(target)) continue;
        let targetObj: Record<string, any> = mergedBaseline;
        if (fs.existsSync(target)) {
          try {
            const parsedTarget = JSON.parse(fs.readFileSync(target, 'utf8'));
            if (parsedTarget && typeof parsedTarget === 'object' && !Array.isArray(parsedTarget)) {
              targetObj = mergeGatewayIntoObj(parsedTarget);
            }
          } catch {
            targetObj = mergedBaseline;
          }
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const isRuntimeTarget = isOpenClawRuntimePathServer(target);
        const finalObj = isRuntimeTarget ? resolveOpenClawRuntimeObjServer(targetObj) : targetObj;
        fs.writeFileSync(target, JSON.stringify(finalObj, null, 2), 'utf8');
        if (isRuntimeTarget) {
          try {
            fs.chmodSync(target, 0o600);
          } catch {}
        }
        execLogs.push(`Synced gateway.mode="${mode}" to ${target}`);
      } catch {}
    }

    let containerOnboarded = false;
    let containerRestarted = false;
    let containerName = '';
    const containers = discoverOpenClawContainerTargets();
    for (const c of containers) {
      if (!isSafeContainerRef(c.name)) continue;
      containerName = c.name;
      let containerEnvTargets: string[] = [];
      let containerObj = mergedBaseline;
      try {
        const envOut = runDockerFileSync(['inspect', '-f', '{{range .Config.Env}}{{println .}}{{end}}', c.name], {
          timeout: 2000,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: getDockerExecEnv(),
        });
        for (const line of envOut.split(/\r?\n/)) {
          const idx = line.indexOf('=');
          if (idx <= 0) continue;
          const k = line.slice(0, idx).trim();
          const v = line.slice(idx + 1).trim();
          if (!v) continue;
          if (k === 'OPENCLAW_CONFIG_PATH') containerEnvTargets.push(v);
          if (k === 'OPENCLAW_STATE_DIR') containerEnvTargets.push(`${v.replace(/\/+$/, '')}/openclaw.json`);
          if (k === 'OPENCLAW_HOME' || k === 'HOME') {
            const base = v.replace(/\/+$/, '');
            containerEnvTargets.push(
              `${base}/.openclaw/openclaw.json`,
              `${base}/.openclaw/config.json`,
              `${base}/openclaw.json`
            );
          }
        }
      } catch {}

      const allContainerTargets = Array.from(
        new Set([
          '/home/openclaw/.openclaw/openclaw.json',
          '/home/openclaw/.openclaw/config.json',
          '/home/openclaw/openclaw.json',
          '/root/.openclaw/openclaw.json',
          '/root/.openclaw/config.json',
          ...containerEnvTargets,
        ])
      );

      const tmpInspectFile = `/tmp/openclaw_inspect_${process.pid}.json`;
      for (const probePath of allContainerTargets) {
        if (!isSafeContainerPath(probePath)) continue;
        try {
          runDockerFileSync(['cp', `${c.name}:${probePath}`, tmpInspectFile], {
            timeout: 2500,
            stdio: ['ignore', 'pipe', 'ignore'],
            env: getDockerExecEnv(),
          });
          const existingInContainer = JSON.parse(fs.readFileSync(tmpInspectFile, 'utf8'));
          if (existingInContainer && typeof existingInContainer === 'object') {
            containerObj = mergeGatewayIntoObj(existingInContainer);
            break;
          }
        } catch {}
      }
      try {
        if (fs.existsSync(tmpInspectFile)) fs.unlinkSync(tmpInspectFile);
      } catch {}

      const runtimeContainerObj = resolveOpenClawRuntimeObjServer(containerObj);
      const serializedForContainer = JSON.stringify(runtimeContainerObj, null, 2);
      const tmpStageFile = `/tmp/openclaw_sync_${process.pid}.json`;
      try {
        fs.writeFileSync(tmpStageFile, serializedForContainer, 'utf8');
        const safeMode = assertSafeGatewayMode(mode);
        if (c.running) {
          try {
            runDockerFileSync(
              [
                'exec',
                '-i',
                c.name,
                'sh',
                '-c',
                'mkdir -p /home/openclaw/.openclaw && cat > /home/openclaw/.openclaw/openclaw.json && (cp /home/openclaw/.openclaw/openclaw.json /home/openclaw/.openclaw/config.json 2>/dev/null || true) && (cp /home/openclaw/.openclaw/openclaw.json /home/openclaw/openclaw.json 2>/dev/null || true) && (mkdir -p /root/.openclaw /workspace 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /root/.openclaw/openclaw.json 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /root/.openclaw/config.json 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /workspace/openclaw.json 2>/dev/null || true)',
              ],
              {
                input: serializedForContainer,
                timeout: 4000,
                stdio: ['pipe', 'pipe', 'ignore'],
                env: getDockerExecEnv(),
              }
            );
            containerOnboarded = true;
            execLogs.push(`Wrote gateway.mode="${safeMode}" to running container ${c.name}`);
          } catch {}
          for (const extra of Array.from(new Set([...containerEnvTargets, '/home/openclaw/.openclaw/openclaw.json']))) {
            if (!isSafeContainerPath(extra)) continue;
            try {
              runDockerFileSync(['cp', tmpStageFile, `${c.name}:${extra}`], {
                timeout: 2500,
                stdio: ['ignore', 'pipe', 'ignore'],
                env: getDockerExecEnv(),
              });
              containerOnboarded = true;
            } catch {}
          }
          try {
            runDockerFileSync(
              [
                'exec',
                c.name,
                'sh',
                '-c',
                'openclaw config set gateway.mode "$1" >/dev/null 2>&1 || openclaw onboard --non-interactive --mode "$1" >/dev/null 2>&1 || openclaw onboard --mode "$1" >/dev/null 2>&1 || true',
                '--',
                safeMode,
              ],
              {
                timeout: 8000,
                stdio: ['ignore', 'pipe', 'ignore'],
                env: getDockerExecEnv(),
              }
            );
            execLogs.push(`Applied OpenClaw CLI gateway.mode=${safeMode} in ${c.name}`);
          } catch {}
          if (opts.restartIfNeeded) {
            try {
              runDockerFileSync(['restart', '-t', '5', c.name], {
                timeout: 15000,
                stdio: ['ignore', 'pipe', 'pipe'],
                env: getDockerExecEnv(),
              });
              containerRestarted = true;
              execLogs.push(`Restarted container ${c.name} with gateway.mode="${safeMode}"`);
            } catch {}
          }
        } else {
          for (const destPath of allContainerTargets) {
            if (!isSafeContainerPath(destPath)) continue;
            try {
              runDockerFileSync(['cp', tmpStageFile, `${c.name}:${destPath}`], {
                timeout: 2500,
                stdio: ['ignore', 'pipe', 'ignore'],
                env: getDockerExecEnv(),
              });
              containerOnboarded = true;
            } catch {}
          }
          if (containerOnboarded) {
            execLogs.push(`Copied gateway.mode="${safeMode}" config into stopped/restarting container ${c.name}`);
          }
          if (opts.restartIfNeeded) {
            try {
              const args = c.status === 'restarting' ? ['restart', '-t', '5', c.name] : ['start', c.name];
              runDockerFileSync(args, {
                timeout: 15000,
                stdio: ['ignore', 'pipe', 'pipe'],
                env: getDockerExecEnv(),
              });
              containerRestarted = true;
              execLogs.push(`Executed docker ${args.join(' ')} after injecting gateway.mode="${safeMode}"`);
            } catch (e: any) {
              execLogs.push(`Container start/restart warning for ${c.name}: ${e.message}`);
            }
          }
        }
      } finally {
        try {
          if (fs.existsSync(tmpStageFile)) fs.unlinkSync(tmpStageFile);
        } catch {}
      }
      break;
    }

    return { execLogs, containerOnboarded, containerRestarted, containerName };
  }

  return {
    discoverOpenClawContainerTargets,
    sanitizeOpenClawNativeObjectServer,
    inspectOpenClawConfigFiles,
    syncOpenClawGatewayConfig,
  };
}
