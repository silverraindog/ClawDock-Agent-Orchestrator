import type express from 'express';
import fs from 'fs';
import path from 'path';
import * as TOML from 'smol-toml';
import {
  ENV_FILES_MASK,
  ENV_KEY_RE,
  ENV_MAX_FILE_BYTES,
  getEnvCatalog,
  parseEnvLine,
  readEnvBufferSafe,
  renderEnvLine,
  splitEnvLines,
  validateEnvValue,
} from './routesEnvFiles';

export const DISCORD_WEBHOOK_ALLOWED_HOSTS = new Set([
  'discord.com',
  'ptb.discord.com',
  'canary.discord.com',
  'discordapp.com',
]);

const DISCORD_WEBHOOK_PATH_RE =
  /^\/api\/(?:v\d{1,2}\/)?webhooks\/(\d{15,22})\/([A-Za-z0-9._-]{20,120})\/?$/;

export const DISCORD_TEST_AGENT_IDS = new Set(['hermes-agent', 'openclaw', 'zeroclaw', 'picoclaw']);

export interface ZeroClawDiscordTomlInspection {
  boundAliases: string[];
  agentHasChannelsKey: boolean;
  hasAnyDiscordBinding: boolean;
  aliases: string[];
  legacyUnaliased: boolean;
  selectedAlias: string;
  selectedCfg: Record<string, any> | null;
  selectedBotToken: string;
}

export function getAgentEnvFileIds(agentId: string): string[] {
  const short = agentId === 'hermes-agent' ? 'hermes' : agentId;
  if (agentId === 'hermes-agent') return ['hermes-home', 'hermes-dot-env', 'hermes-compose'];
  return [`${short}-compose`, `${short}-home`];
}

export function isEnvPlaceholderOrMaskServer(raw: unknown): boolean {
  if (typeof raw !== 'string') return true;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (
    trimmed === ENV_FILES_MASK ||
    trimmed === '[REDACTED]' ||
    trimmed === 'REDACTED' ||
    trimmed === '***' ||
    trimmed === '<redacted>' ||
    trimmed === 'undefined' ||
    trimmed === 'null'
  ) {
    return true;
  }
  if (trimmed.startsWith('env:') || trimmed.startsWith('enc2:')) return true;
  if (/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(trimmed)) return true;
  return false;
}

export function isUnresolvedEnvPlaceholderServer(rawVal: unknown): boolean {
  if (rawVal === undefined || rawVal === null) return true;
  const s = String(rawVal).trim();
  if (!s) return true;
  return isEnvPlaceholderOrMaskServer(s);
}

export function normalizeDiscordBotTokenServer(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let val = raw.trim();
  if (
    val.length >= 2 &&
    ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
  ) {
    val = val.slice(1, -1).trim();
  }
  if (/^bot\s+/i.test(val)) {
    val = val.replace(/^bot\s+/i, '').trim();
  }
  if (isEnvPlaceholderOrMaskServer(val)) return '';
  return val;
}

export function readAgentEnvMapServer(agentId: string): Record<string, string> {
  const catalog = getEnvCatalog();
  const out: Record<string, string> = {};
  for (const fileId of getAgentEnvFileIds(agentId)) {
    const entry = catalog[fileId];
    if (!entry) continue;
    const read = readEnvBufferSafe(entry.filePath);
    if (!read.data) continue;
    const lines = splitEnvLines(read.data.toString('utf8'));
    for (const raw of lines) {
      const parsed = parseEnvLine(raw);
      if (parsed && parsed.enabled && parsed.key) {
        const val = parsed.value.trim();
        if (!val) continue;
        const prev = out[parsed.key];
        if (prev === undefined || (isEnvPlaceholderOrMaskServer(prev) && !isEnvPlaceholderOrMaskServer(val))) {
          out[parsed.key] = val;
        }
      }
    }
  }
  return out;
}

export function isRealLiteralSecretValue(raw: unknown): raw is string {
  return typeof raw === 'string' && !isEnvPlaceholderOrMaskServer(raw);
}

export function upsertAgentEnvVarsServer(
  agentId: string,
  upserts: Array<{ key: string; value: string; enabled: boolean; onlyIfMissing?: boolean }>
): void {
  if (!upserts.length) return;
  const catalog = getEnvCatalog();
  for (const fileId of getAgentEnvFileIds(agentId)) {
    const entry = catalog[fileId];
    if (!entry) continue;
    const read = readEnvBufferSafe(entry.filePath);
    if (read.error) continue;
    const lines = splitEnvLines((read.data || Buffer.alloc(0)).toString('utf8'));
    const result = [...lines];

    for (const item of upserts) {
      if (!ENV_KEY_RE.test(item.key)) continue;
      const checked = validateEnvValue(item.value);
      if (checked === null) continue;
      let matchedIdx = -1;
      let matchedParsed: { isExport: boolean; key: string; value: string; enabled: boolean } | null = null;
      for (let i = 0; i < result.length; i++) {
        const p = parseEnvLine(result[i]);
        if (p && p.key === item.key) {
          matchedIdx = i;
          matchedParsed = p;
          break;
        }
      }
      if (matchedIdx >= 0 && matchedParsed) {
        if (item.onlyIfMissing) continue;
        const suffix = result[matchedIdx].endsWith('\r') ? '\r' : '';
        result[matchedIdx] = renderEnvLine(matchedParsed, item.key, checked, item.enabled) + suffix;
      } else {
        result.push(`${item.enabled ? '' : '# '}${item.key}=${checked}`);
      }
    }

    const outBuf = Buffer.from(result.length > 0 ? `${result.join('\n')}\n` : '', 'utf8');
    if (outBuf.length > ENV_MAX_FILE_BYTES) continue;
    try {
      fs.mkdirSync(path.dirname(entry.filePath), { recursive: true, mode: 0o750 });
      const fd = fs.openSync(
        entry.filePath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW,
        0o600
      );
      try {
        fs.writeFileSync(fd, outBuf);
      } finally {
        fs.closeSync(fd);
      }
      fs.chmodSync(entry.filePath, 0o600);
    } catch {}
  }
}

export function getAgentDiscordBotTokenKeys(agentId: string): string[] {
  if (agentId === 'picoclaw') {
    return [
      'DISCORD_BOT_TOKEN',
      'PICOCLAW_CHANNELS_DISCORD_TOKEN',
      'PICOCLAW_CHANNELS_DISCORD_BOT_TOKEN',
      'PICOCLAW_DISCORD_TOKEN',
    ];
  }
  if (agentId === 'zeroclaw') {
    return [
      'DISCORD_BOT_TOKEN',
      'ZEROCLAW_CHANNELS_DISCORD_TOKEN',
      'ZEROCLAW_CHANNELS_DISCORD_BOT_TOKEN',
      'ZEROCLAW_DISCORD_TOKEN',
    ];
  }
  if (agentId === 'openclaw') {
    return [
      'DISCORD_BOT_TOKEN',
      'OPENCLAW_DISCORD_TOKEN',
      'OPENCLAW_CHANNELS_DISCORD_TOKEN',
      'OPENCLAW_CHANNELS_DISCORD_BOT_TOKEN',
    ];
  }
  return ['DISCORD_BOT_TOKEN'];
}

export function validateDiscordWebhookTarget(rawUrl: string): {
  valid: boolean;
  targetUrl?: string;
  handshakeUrl?: string;
  webhookId?: string;
  maskedTarget?: string;
  error?: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      valid: false,
      error: 'No Discord webhook URL configured. Enter a webhook URL or save DISCORD_WEBHOOK_URL first.',
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      error: 'Invalid Discord webhook URL format. Expected https://discord.com/api/webhooks/<id>/<token>.',
    };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    (parsed.port !== '' && parsed.port !== '443') ||
    !DISCORD_WEBHOOK_ALLOWED_HOSTS.has(hostname) ||
    parsed.pathname.includes('..') ||
    parsed.pathname.includes('\\')
  ) {
    return {
      valid: false,
      error: 'Webhook URL must use HTTPS on an official Discord host (discord.com, ptb.discord.com, canary.discord.com, or discordapp.com).',
    };
  }

  const pathMatch = DISCORD_WEBHOOK_PATH_RE.exec(parsed.pathname);
  if (!pathMatch) {
    return {
      valid: false,
      error: 'Webhook URL path must match /api/webhooks/<webhook_id>/<webhook_token>.',
    };
  }

  const webhookId = pathMatch[1];
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  const handshakeCanonical = new URL(`https://${hostname}${normalizedPath}`);
  const canonical = new URL(`https://${hostname}${normalizedPath}`);
  canonical.searchParams.set('wait', 'true');

  return {
    valid: true,
    targetUrl: canonical.toString(),
    handshakeUrl: handshakeCanonical.toString(),
    webhookId,
    maskedTarget: `https://${hostname}/api/webhooks/${webhookId}/****`,
  };
}

export function isDiscordWebhookPlaceholder(value: string): boolean {
  const trimmed = value.trim();
  return (
    !trimmed ||
    trimmed === ENV_FILES_MASK ||
    trimmed.startsWith('env:') ||
    (trimmed.startsWith('${') && trimmed.endsWith('}'))
  );
}

export function maskTokenRefForStatusServer(rawValue: string): string {
  const trimmed = (rawValue || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('env:') || /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('enc2:')) {
    return 'encrypted (enc2) in runtime config';
  }
  return 'resolved in runtime config';
}

export function inspectZeroClawTomlDiscordServer(rawToml: string): ZeroClawDiscordTomlInspection {
  const result: ZeroClawDiscordTomlInspection = {
    boundAliases: [],
    agentHasChannelsKey: false,
    hasAnyDiscordBinding: false,
    aliases: [],
    legacyUnaliased: false,
    selectedAlias: 'main',
    selectedCfg: null,
    selectedBotToken: '',
  };
  if (!rawToml || !rawToml.trim()) return result;
  let parsed: any;
  try {
    parsed = TOML.parse(rawToml);
  } catch {
    return result;
  }

  const agentsTbl = parsed?.agents;
  const boundAliases: string[] = [];
  if (agentsTbl && typeof agentsTbl === 'object' && !Array.isArray(agentsTbl)) {
    for (const agentCfg of Object.values(agentsTbl) as any[]) {
      if (!agentCfg || typeof agentCfg !== 'object' || Array.isArray(agentCfg)) continue;
      if (Array.isArray(agentCfg.channels)) {
        result.agentHasChannelsKey = true;
        for (const item of agentCfg.channels) {
          if (typeof item === 'string' && item.startsWith('discord.')) {
            result.hasAnyDiscordBinding = true;
            const al = item.slice('discord.'.length).trim();
            if (al && !boundAliases.includes(al)) {
              boundAliases.push(al);
            }
          }
        }
      }
    }
  }
  result.boundAliases = boundAliases;

  const dcTable = parsed?.channels?.discord;
  if (!dcTable || typeof dcTable !== 'object' || Array.isArray(dcTable)) {
    if (boundAliases.length > 0) result.selectedAlias = boundAliases[0];
    return result;
  }

  const aliasedEntries: Array<[string, Record<string, any>]> = Object.entries(dcTable).filter(
    ([k, v]) => Boolean(k) && Boolean(v) && typeof v === 'object' && !Array.isArray(v)
  ) as Array<[string, Record<string, any>]>;
  result.aliases = aliasedEntries.map(([k]) => k);

  if (aliasedEntries.length > 0) {
    const matched =
      aliasedEntries.find(([k]) => boundAliases.includes(k)) || aliasedEntries[0];
    result.selectedAlias = matched[0];
    result.selectedCfg = matched[1];
    result.selectedBotToken = String(matched[1].bot_token || '').trim();
  } else if ('enabled' in dcTable || 'bot_token' in dcTable) {
    result.legacyUnaliased = true;
    result.selectedAlias = boundAliases[0] || 'main';
    result.selectedCfg = dcTable as Record<string, any>;
    result.selectedBotToken = String(dcTable.bot_token || '').trim();
  } else if (boundAliases.length > 0) {
    result.selectedAlias = boundAliases[0];
  }
  return result;
}

export function resolveDiscordEnvValueServer(
  varName: string,
  envMap: Record<string, string>,
  agentId: string
): string {
  const direct = envMap[varName];
  const upper = varName.toUpperCase();
  if (upper.includes('DISCORD') && !upper.includes('WEBHOOK') && !upper.includes('CLIENT_ID') && !upper.includes('GUILD')) {
    const normDirect = normalizeDiscordBotTokenServer(direct);
    if (normDirect) return normDirect;
    for (const key of getAgentDiscordBotTokenKeys(agentId)) {
      const normVal = normalizeDiscordBotTokenServer(envMap[key]);
      if (normVal) return normVal;
    }
    const procNorm = normalizeDiscordBotTokenServer(process.env[varName]);
    if (procNorm) return procNorm;
    for (const key of getAgentDiscordBotTokenKeys(agentId)) {
      const procK = normalizeDiscordBotTokenServer(process.env[key]);
      if (procK) return procK;
    }
    return '';
  }
  if (upper.includes('TELEGRAM') && upper.includes('TOKEN')) {
    for (const tgKey of [varName, 'OPENCLAW_TELEGRAM_TOKEN', 'TELEGRAM_BOT_TOKEN']) {
      const tgVal = envMap[tgKey] || process.env[tgKey];
      if (typeof tgVal === 'string' && tgVal.trim() && !isEnvPlaceholderOrMaskServer(tgVal)) {
        return tgVal.trim();
      }
    }
    return '';
  }
  if (typeof direct === 'string' && direct.trim() && !isEnvPlaceholderOrMaskServer(direct)) {
    return direct.trim();
  }
  if (upper.includes('DISCORD') && upper.includes('WEBHOOK')) {
    const whVal = envMap['DISCORD_WEBHOOK_URL'];
    if (typeof whVal === 'string' && whVal.trim() && !isEnvPlaceholderOrMaskServer(whVal)) {
      return whVal.trim();
    }
  }
  const procVal = process.env[varName];
  if (typeof procVal === 'string' && procVal.trim() && !isEnvPlaceholderOrMaskServer(procVal)) {
    return procVal.trim();
  }
  return '';
}

export function resolveRuntimeConfigSecrets(
  rawJson: string,
  agentId: string,
  runtimeOverrides: Record<string, string> = {}
): string {
  if (!rawJson || !rawJson.trim().startsWith('{')) return rawJson;
  const envMap = {
    ...readAgentEnvMapServer(agentId),
    ...runtimeOverrides,
  };
  try {
    const parsed = JSON.parse(rawJson);
    const visit = (node: any): any => {
      if (typeof node === 'string') {
        const trimmed = node.trim();
        let varName = '';
        if (trimmed.startsWith('env:')) {
          varName = trimmed.slice(4).trim();
        } else {
          const brace = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(trimmed);
          if (brace) varName = brace[1];
        }
        if (varName) {
          const resolved = resolveDiscordEnvValueServer(varName, envMap, agentId);
          return resolved || node;
        }
        return node;
      }
      if (Array.isArray(node)) return node.map(visit);
      if (node && typeof node === 'object') {
        const out: Record<string, any> = {};
        for (const [k, v] of Object.entries(node)) {
          out[k] = visit(v);
        }
        return out;
      }
      return node;
    };
    return JSON.stringify(visit(parsed), null, 2);
  } catch {
    return rawJson;
  }
}

export function checkLiveRuntimeDiscordTokenSyncServer(
  agentId: string,
  expectedToken: string
): { synced: boolean; issue: string } {
  if (agentId === 'zeroclaw') {
    for (const cand of ['/home/zeroclaw/config.toml', '/opt/bots/home/zeroclaw/config.toml']) {
      if (!fs.existsSync(cand)) continue;
      let rawToml = '';
      try {
        rawToml = fs.readFileSync(cand, 'utf8');
      } catch {
        continue;
      }
      const insp = inspectZeroClawTomlDiscordServer(rawToml);
      if (insp.legacyUnaliased) {
        return {
          synced: false,
          issue: 'ZeroClaw config.toml uses legacy [channels.discord] instead of an aliased [channels.discord.<alias>] section.',
        };
      }
      if (insp.aliases.length === 0) {
        return {
          synced: false,
          issue: 'ZeroClaw config.toml is missing [channels.discord.<alias>].',
        };
      }
      const rawTok = insp.selectedBotToken;
      if (!rawTok || rawTok.startsWith('env:') || /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(rawTok)) {
        return {
          synced: false,
          issue: `ZeroClaw config.toml ([channels.discord.${insp.selectedAlias}]) still contains an unresolved placeholder instead of a live bot_token.`,
        };
      }
      if (rawTok.startsWith('enc2:')) {
        return { synced: true, issue: '' };
      }
      const normLive = normalizeDiscordBotTokenServer(rawTok);
      if (!normLive) {
        return {
          synced: false,
          issue: `ZeroClaw config.toml ([channels.discord.${insp.selectedAlias}]) has an invalid or empty bot_token.`,
        };
      }
      if (expectedToken && normLive !== expectedToken) {
        return {
          synced: false,
          issue: `ZeroClaw config.toml ([channels.discord.${insp.selectedAlias}]) holds a different token than the verified .env Bot Token.`,
        };
      }
      return { synced: true, issue: '' };
    }
    return { synced: false, issue: 'ZeroClaw runtime config.toml was not found on disk.' };
  }
  if (agentId === 'picoclaw') {
    for (const cand of ['/home/picoclaw/.picoclaw/config.json', '/opt/bots/home/picoclaw/.picoclaw/config.json']) {
      if (!fs.existsSync(cand)) continue;
      let parsedNative: any;
      try {
        parsedNative = JSON.parse(fs.readFileSync(cand, 'utf8'));
      } catch {
        continue;
      }
      const dcNative = parsedNative?.channel_list?.discord;
      if (!dcNative || typeof dcNative !== 'object') {
        return { synced: false, issue: 'PicoClaw runtime config.json is missing channel_list.discord.' };
      }
      const rawTok = String(dcNative?.settings?.token || '').trim();
      const envMap = readAgentEnvMapServer('picoclaw');
      const envPicoTok = normalizeDiscordBotTokenServer(envMap['PICOCLAW_CHANNELS_DISCORD_TOKEN']);
      if (rawTok.startsWith('env:') || /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(rawTok)) {
        if (envPicoTok && (!expectedToken || envPicoTok === expectedToken)) {
          return { synced: true, issue: '' };
        }
        return {
          synced: false,
          issue: 'PicoClaw runtime config.json has an unresolved token reference and PICOCLAW_CHANNELS_DISCORD_TOKEN is not synced.',
        };
      }
      const normLive = normalizeDiscordBotTokenServer(rawTok);
      if (!normLive) {
        return { synced: false, issue: 'PicoClaw runtime config.json has an empty channel_list.discord.settings.token.' };
      }
      if (expectedToken && normLive !== expectedToken) {
        return {
          synced: false,
          issue: 'PicoClaw runtime config.json holds a different token than the verified .env Bot Token.',
        };
      }
      return { synced: true, issue: '' };
    }
    return { synced: false, issue: 'PicoClaw runtime config.json was not found on disk.' };
  }
  if (agentId === 'openclaw') {
    for (const cand of [
      '/home/openclaw/.openclaw/openclaw.json',
      '/home/openclaw/openclaw.json',
      '/opt/bots/home/openclaw/.openclaw/openclaw.json',
      '/opt/bots/home/openclaw/openclaw.json',
    ]) {
      if (!fs.existsSync(cand)) continue;
      let parsedNative: any;
      try {
        parsedNative = JSON.parse(fs.readFileSync(cand, 'utf8'));
      } catch {
        continue;
      }
      const dcNative = parsedNative?.channels?.discord;
      if (!dcNative || typeof dcNative !== 'object') {
        return { synced: false, issue: 'OpenClaw runtime openclaw.json is missing channels.discord.' };
      }
      const rawTok = String(dcNative.token || dcNative.botToken || '').trim();
      if (!rawTok || rawTok.startsWith('env:') || /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(rawTok)) {
        return {
          synced: false,
          issue: "OpenClaw runtime openclaw.json contains an unresolved or empty channels.discord.token ('env:...' is not expanded by OpenClaw).",
        };
      }
      const normLive = normalizeDiscordBotTokenServer(rawTok);
      if (!normLive) {
        return { synced: false, issue: 'OpenClaw runtime openclaw.json has an invalid or empty channels.discord.token.' };
      }
      if (expectedToken && normLive != expectedToken) {
        return { synced: false, issue: 'OpenClaw runtime openclaw.json holds a different token than the verified .env Bot Token.' };
      }
      return { synced: true, issue: '' };
    }
    return { synced: false, issue: 'OpenClaw runtime openclaw.json was not found on disk.' };
  }
  return { synced: true, issue: '' };
}

export function createDiscordHelpers(deps: {
  loadClawdockPersistence: () => any;
}) {
  const { loadClawdockPersistence } = deps;

  function resolveSavedHermesWebhookUrl(): string {
    const catalog = getEnvCatalog();
    for (const candidateId of ['hermes-home', 'hermes-dot-env', 'hermes-compose']) {
      const entry = catalog[candidateId];
      if (!entry) continue;
      const read = readEnvBufferSafe(entry.filePath);
      if (!read.exists || !read.data) continue;
      const lines = splitEnvLines(read.data.toString('utf8'));
      for (const raw of lines) {
        const parsed = parseEnvLine(raw);
        if (parsed && parsed.enabled && parsed.key === 'DISCORD_WEBHOOK_URL' && parsed.value.trim()) {
          return parsed.value.trim();
        }
      }
    }

    try {
      const persisted = loadClawdockPersistence();
      const cfgUrl = persisted?.configs?.['hermes-agent']?.channels?.discord?.webhookUrl;
      if (typeof cfgUrl === 'string' && cfgUrl.trim() && cfgUrl.trim() !== ENV_FILES_MASK) {
        return cfgUrl.trim();
      }
    } catch {}

    const envFallback = (process.env.DISCORD_WEBHOOK_URL || '').trim();
    return envFallback;
  }

  function resolveAgentDiscordWebhookUrlServer(
    agentId: string,
    suppliedUrl: string
  ): {
    effectiveUrl: string;
    source: 'supplied' | 'env' | 'persistence' | 'none';
  } {
    const trimmedSupplied = (suppliedUrl || '').trim();
    if (trimmedSupplied && !isDiscordWebhookPlaceholder(trimmedSupplied)) {
      return { effectiveUrl: trimmedSupplied, source: 'supplied' };
    }

    if (agentId === 'hermes-agent') {
      const catalog = getEnvCatalog();
      for (const candidateId of ['hermes-home', 'hermes-dot-env', 'hermes-compose']) {
        const entry = catalog[candidateId];
        if (!entry) continue;
        const read = readEnvBufferSafe(entry.filePath);
        if (!read.exists || !read.data) continue;
        const lines = splitEnvLines(read.data.toString('utf8'));
        for (const raw of lines) {
          const parsed = parseEnvLine(raw);
          if (
            parsed &&
            parsed.enabled &&
            parsed.key === 'DISCORD_WEBHOOK_URL' &&
            !isDiscordWebhookPlaceholder(parsed.value)
          ) {
            return { effectiveUrl: parsed.value.trim(), source: 'env' };
          }
        }
      }
      try {
        const persisted = loadClawdockPersistence();
        const cfgUrl = persisted?.configs?.['hermes-agent']?.channels?.discord?.webhookUrl;
        if (typeof cfgUrl === 'string' && !isDiscordWebhookPlaceholder(cfgUrl)) {
          return { effectiveUrl: cfgUrl.trim(), source: 'persistence' };
        }
      } catch {}
      const processFallback = (process.env.DISCORD_WEBHOOK_URL || '').trim();
      if (processFallback && !isDiscordWebhookPlaceholder(processFallback)) {
        return { effectiveUrl: processFallback, source: 'env' };
      }
      return { effectiveUrl: '', source: 'none' };
    }

    const envMap = readAgentEnvMapServer(agentId);
    if (envMap['DISCORD_WEBHOOK_URL'] && !isDiscordWebhookPlaceholder(envMap['DISCORD_WEBHOOK_URL'])) {
      return { effectiveUrl: envMap['DISCORD_WEBHOOK_URL'].trim(), source: 'env' };
    }
    try {
      const persisted = loadClawdockPersistence();
      const cfgUrl = persisted?.configs?.[agentId]?.channels?.discord?.webhookUrl;
      if (typeof cfgUrl === 'string' && !isDiscordWebhookPlaceholder(cfgUrl)) {
        return { effectiveUrl: cfgUrl.trim(), source: 'persistence' };
      }
    } catch {}
    return { effectiveUrl: '', source: 'none' };
  }

  async function handleDiscordWebhookHealth(
    req: express.Request,
    res: express.Response,
    allowBodyOverride: boolean
  ) {
    res.setHeader('Cache-Control', 'no-store');
    const agentId = String(req.params.agentId || '').trim();
    const checkedAt = new Date().toISOString();

    if (!DISCORD_TEST_AGENT_IDS.has(agentId)) {
      return res.status(400).json({
        success: false,
        configured: false,
        live: false,
        state: 'invalid',
        source: 'none',
        latencyMs: 0,
        checkedAt,
        error: 'Unsupported agent identifier.',
      });
    }

    const body = allowBodyOverride && req.body && typeof req.body === 'object' ? req.body : {};
    const suppliedUrl = typeof body.webhookUrl === 'string' ? body.webhookUrl.trim() : '';
    const { effectiveUrl, source } = resolveAgentDiscordWebhookUrlServer(agentId, suppliedUrl);

    if (!effectiveUrl) {
      return res.json({
        success: true,
        agentId,
        configured: false,
        live: false,
        state: 'unconfigured',
        source: 'none',
        maskedTarget: null,
        webhookId: null,
        webhookName: null,
        channelId: null,
        guildId: null,
        httpStatus: null,
        latencyMs: 0,
        checkedAt,
        message: 'No Discord webhook URL configured yet.',
      });
    }

    const validation = validateDiscordWebhookTarget(effectiveUrl);
    if (!validation.valid || !validation.handshakeUrl) {
      const reason = validation.error || 'Invalid Discord webhook URL.';
      return res.status(400).json({
        success: false,
        agentId,
        configured: true,
        live: false,
        state: 'invalid',
        source,
        maskedTarget: null,
        webhookId: null,
        webhookName: null,
        channelId: null,
        guildId: null,
        httpStatus: null,
        latencyMs: 0,
        checkedAt,
        error: reason,
        message: reason,
      });
    }

    const startedAt = Date.now();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);

    try {
      const upstream = await fetch(validation.handshakeUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      const latencyMs = Math.max(0, Date.now() - startedAt);

      if (upstream.status >= 300 && upstream.status < 400) {
        return res.json({
          success: true,
          agentId,
          configured: true,
          live: false,
          state: 'unreachable',
          source,
          maskedTarget: validation.maskedTarget,
          webhookId: validation.webhookId || null,
          webhookName: null,
          channelId: null,
          guildId: null,
          httpStatus: upstream.status,
          latencyMs,
          checkedAt,
          message: 'Discord webhook endpoint returned an unexpected redirect.',
        });
      }

      if (upstream.status === 200) {
        const data = await upstream.json().catch(() => null);
        const webhookId =
          typeof data?.id === 'string' && /^\d{15,22}$/.test(data.id)
            ? data.id
            : validation.webhookId || null;
        const webhookName =
          typeof data?.name === 'string' && data.name.trim()
            ? data.name.trim().slice(0, 120)
            : null;
        const channelId =
          typeof data?.channel_id === 'string' && /^\d{15,22}$/.test(data.channel_id)
            ? data.channel_id
            : null;
        const guildId =
          typeof data?.guild_id === 'string' && /^\d{15,22}$/.test(data.guild_id)
            ? data.guild_id
            : null;
        return res.json({
          success: true,
          agentId,
          configured: true,
          live: true,
          state: 'live',
          source,
          maskedTarget: validation.maskedTarget,
          webhookId,
          webhookName,
          channelId,
          guildId,
          httpStatus: 200,
          latencyMs,
          checkedAt,
          message: webhookName
            ? `Handshake verified with webhook "${webhookName}".`
            : 'Discord webhook handshake verified.',
        });
      }

      if (upstream.status === 401 || upstream.status === 403 || upstream.status === 404) {
        return res.json({
          success: true,
          agentId,
          configured: true,
          live: false,
          state: 'unauthorized',
          source,
          maskedTarget: validation.maskedTarget,
          webhookId: validation.webhookId || null,
          webhookName: null,
          channelId: null,
          guildId: null,
          httpStatus: upstream.status,
          latencyMs,
          checkedAt,
          message:
            upstream.status === 404
              ? 'Discord webhook was not found or has been deleted.'
              : 'Discord rejected the webhook token (invalid or revoked).',
        });
      }

      if (upstream.status === 429) {
        return res.json({
          success: true,
          agentId,
          configured: true,
          live: false,
          state: 'degraded',
          source,
          maskedTarget: validation.maskedTarget,
          webhookId: validation.webhookId || null,
          webhookName: null,
          channelId: null,
          guildId: null,
          httpStatus: 429,
          latencyMs,
          checkedAt,
          message: 'Discord rate-limited the handshake check. Retry shortly.',
        });
      }

      return res.json({
        success: true,
        agentId,
        configured: true,
        live: false,
        state: 'unreachable',
        source,
        maskedTarget: validation.maskedTarget,
        webhookId: validation.webhookId || null,
        webhookName: null,
        channelId: null,
        guildId: null,
        httpStatus: upstream.status,
        latencyMs,
        checkedAt,
        message: `Discord webhook endpoint responded with HTTP ${upstream.status}.`,
      });
    } catch (err: any) {
      clearTimeout(timeoutId);
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const timedOut = err?.name === 'AbortError';
      return res.json({
        success: true,
        agentId,
        configured: true,
        live: false,
        state: 'unreachable',
        source,
        maskedTarget: validation.maskedTarget,
        webhookId: validation.webhookId || null,
        webhookName: null,
        channelId: null,
        guildId: null,
        httpStatus: null,
        latencyMs,
        checkedAt,
        message: timedOut
          ? 'Timed out waiting for the Discord webhook handshake.'
          : 'Could not reach the Discord webhook endpoint from the backend.',
      });
    }
  }

  function resolveAgentDiscordBotToken(agentId: string, suppliedToken?: string): {
    token: string;
    source: 'supplied' | 'env' | 'persistence' | 'none';
  } {
    const cleanSupplied = normalizeDiscordBotTokenServer(suppliedToken);
    if (cleanSupplied) {
      return { token: cleanSupplied, source: 'supplied' };
    }
    const envMap = readAgentEnvMapServer(agentId);
    const candidateKeys = Array.from(
      new Set([
        ...getAgentDiscordBotTokenKeys(agentId),
        'OPENCLAW_DISCORD_TOKEN',
        'OPENCLAW_CHANNELS_DISCORD_TOKEN',
        'OPENCLAW_CHANNELS_DISCORD_BOT_TOKEN',
        'PICOCLAW_CHANNELS_DISCORD_TOKEN',
        'PICOCLAW_DISCORD_TOKEN',
        'PICOCLAW_CHANNELS_DISCORD_BOT_TOKEN',
        'ZEROCLAW_CHANNELS_DISCORD_TOKEN',
        'ZEROCLAW_DISCORD_TOKEN',
        'ZEROCLAW_CHANNELS_DISCORD_BOT_TOKEN',
      ])
    );
    for (const key of candidateKeys) {
      const cleanEnv = normalizeDiscordBotTokenServer(envMap[key]);
      if (cleanEnv) {
        return { token: cleanEnv, source: 'env' };
      }
    }
    for (const key of getAgentDiscordBotTokenKeys(agentId)) {
      const cleanProc = normalizeDiscordBotTokenServer(process.env[key]);
      if (cleanProc) {
        return { token: cleanProc, source: 'env' };
      }
    }
    try {
      const persisted = loadClawdockPersistence();
      const cfgTok = normalizeDiscordBotTokenServer(persisted?.configs?.[agentId]?.channels?.discord?.botToken);
      if (cfgTok) {
        return { token: cfgTok, source: 'persistence' };
      }
    } catch {}
    return { token: '', source: 'none' };
  }

  function resolveOpenClawRuntimeObjServer(
    nativeObj: any,
    runtimeOverrides: Record<string, string> = {},
    discordInput?: Record<string, any> | null
  ): Record<string, any> {
    if (!nativeObj || typeof nativeObj !== 'object' || Array.isArray(nativeObj)) return {};
    const envMap = {
      ...readAgentEnvMapServer('openclaw'),
      ...runtimeOverrides,
    };
    let out: Record<string, any>;
    try {
      out = JSON.parse(resolveRuntimeConfigSecrets(JSON.stringify(nativeObj), 'openclaw', runtimeOverrides));
    } catch {
      out = JSON.parse(JSON.stringify(nativeObj));
    }

    if (out.channels && typeof out.channels === 'object') {
      const dc = out.channels.discord;
      if (dc && typeof dc === 'object') {
        const appId = String(dc.applicationId || '').trim();
        if (!appId || appId === '1234567890' || isEnvPlaceholderOrMaskServer(appId)) {
          delete dc.applicationId;
        }
        const suppliedTok = String(discordInput?.botToken || '').trim();
        let resolvedDcTok = normalizeDiscordBotTokenServer(dc.token);
        if (!resolvedDcTok) {
          resolvedDcTok = getAgentDiscordBotTokenKeys('openclaw')
            .map((k) => normalizeDiscordBotTokenServer(runtimeOverrides[k]))
            .find(Boolean) || '';
        }
        if (!resolvedDcTok) {
          resolvedDcTok = resolveAgentDiscordBotToken('openclaw', suppliedTok).token;
        }
        if (resolvedDcTok) {
          dc.token = resolvedDcTok;
        } else {
          dc.enabled = false;
          delete dc.token;
        }
      }

      const tg = out.channels.telegram;
      if (tg && typeof tg === 'object') {
        const rawTg = String(tg.botToken || '').trim();
        if (isUnresolvedEnvPlaceholderServer(rawTg)) {
          const resolvedTg = ['OPENCLAW_TELEGRAM_TOKEN', 'TELEGRAM_BOT_TOKEN']
            .map((k) => String(envMap[k] || process.env[k] || '').trim())
            .find((v) => !isUnresolvedEnvPlaceholderServer(v));
          if (resolvedTg) {
            tg.botToken = resolvedTg;
          } else {
            tg.enabled = false;
            delete tg.botToken;
          }
        }
      }

      const sk = out.channels.slack;
      if (sk && typeof sk === 'object') {
        for (const skField of ['botToken', 'appToken', 'signingSecret']) {
          if (skField in sk && isUnresolvedEnvPlaceholderServer(sk[skField])) {
            delete sk[skField];
          }
        }
        if (sk.enabled && !sk.botToken) {
          sk.enabled = false;
        }
      }
    }
    return out;
  }

  function resolveOpenClawRuntimeContentServer(
    rawJson: string,
    runtimeOverrides: Record<string, string> = {},
    discordInput?: Record<string, any> | null
  ): string {
    if (!rawJson || !rawJson.trim().startsWith('{')) return rawJson;
    try {
      const parsed = JSON.parse(rawJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return rawJson;
      return JSON.stringify(resolveOpenClawRuntimeObjServer(parsed, runtimeOverrides, discordInput), null, 2);
    } catch {
      return rawJson;
    }
  }

  function ensurePicoclawDiscordChannelJsonServer(
    rawJson: string,
    discordInput: Record<string, any> | null | undefined,
    runtimeOverrides: Record<string, string> = {}
  ): string {
    if (!rawJson || !discordInput || typeof discordInput !== 'object') return rawJson;
    try {
      const parsed = JSON.parse(rawJson);
      if (!parsed || typeof parsed !== 'object') return rawJson;
      const overrideTok = getAgentDiscordBotTokenKeys('picoclaw')
        .map((k) => normalizeDiscordBotTokenServer(runtimeOverrides[k]))
        .find(Boolean) || '';
      const envTok = overrideTok || resolveAgentDiscordBotToken('picoclaw', String(discordInput.botToken || '')).token;
      const channelList = parsed.channel_list && typeof parsed.channel_list === 'object' ? { ...parsed.channel_list } : {};
      const existingDc = channelList.discord && typeof channelList.discord === 'object' ? channelList.discord : null;
      if (!existingDc && !(discordInput.enabled && envTok)) return rawJson;
      const allowSrc = String(discordInput.allowedUsers || '').trim();
      const allowFrom = 'allowedUsers' in discordInput
        ? (allowSrc ? allowSrc.split(',').map((s: string) => s.trim()).filter(Boolean) : [])
        : (Array.isArray(existingDc?.allow_from) ? existingDc.allow_from : []);
      let tokenPlaceholder = 'env:PICOCLAW_CHANNELS_DISCORD_TOKEN';
      if (!envTok && typeof existingDc?.settings?.token === 'string' && existingDc.settings.token.trim()) {
        tokenPlaceholder = existingDc.settings.token.trim();
      }
      channelList.discord = {
        ...(existingDc || {}),
        enabled: Boolean(discordInput.enabled),
        type: String(existingDc?.type || 'discord'),
        allow_from: allowFrom,
        settings: {
          ...(existingDc?.settings && typeof existingDc.settings === 'object' ? existingDc.settings : {}),
          token: tokenPlaceholder,
          ...(discordInput.requireMention !== undefined ? { mention_only: Boolean(discordInput.requireMention) } : {}),
        },
      };
      return JSON.stringify({ ...parsed, channel_list: channelList }, null, 2);
    } catch {
      return rawJson;
    }
  }

  function resolveZeroClawRuntimeTomlSecretsServer(
    rawToml: string,
    discordInput: Record<string, any>,
    runtimeOverrides: Record<string, string> = {},
    options: { preserveExistingIfEmpty?: boolean } = {}
  ): string {
    const overrideTok = getAgentDiscordBotTokenKeys('zeroclaw')
      .map((k) => normalizeDiscordBotTokenServer(runtimeOverrides[k]))
      .find(Boolean) || '';
    const resolvedTok = overrideTok || resolveAgentDiscordBotToken('zeroclaw', String(discordInput.botToken || '')).token;
    const preserveExistingIfEmpty = options.preserveExistingIfEmpty ?? true;
    const lines = rawToml ? rawToml.split(/\r?\n/) : [];
    const headerRe = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/;
    const keyRe = /^\s*([A-Za-z0-9_-]+)\s*=/;
    const managedKeys = new Set([
      'enabled',
      'bot_token',
      'guild_ids',
      'guild_id',
      'channel_ids',
      'mention_only',
      'require_mention',
      'allowed_users',
    ]);
    const sections: Array<{ name: string; start: number; end: number }> = [];
    let current: { name: string; start: number } | null = null;
    for (let i = 0; i < lines.length; i += 1) {
      const m = headerRe.exec(lines[i]);
      if (m) {
        if (current) sections.push({ ...current, end: i });
        current = { name: m[1].trim(), start: i };
      }
    }
    if (current) sections.push({ ...current, end: lines.length });

    const inspected = inspectZeroClawTomlDiscordServer(rawToml);
    const boundAliases = inspected.boundAliases;

    const aliasSpans: Array<{ alias: string; start: number; end: number }> = [];
    let bareSpan: { start: number; end: number } | null = null;
    for (const s of sections) {
      const am = /^channels\.discord\.([A-Za-z0-9_-]+)$/.exec(s.name);
      if (am) {
        aliasSpans.push({ alias: am[1], start: s.start, end: s.end });
      } else if (s.name === 'channels.discord' && !bareSpan) {
        bareSpan = { start: s.start, end: s.end };
      }
    }

    const chosenAliasEntry =
      aliasSpans.find((sp) => boundAliases.includes(sp.alias)) || aliasSpans[0] || null;
    const alias = chosenAliasEntry ? chosenAliasEntry.alias : (boundAliases[0] || 'main');
    const aliasSpan = chosenAliasEntry ? { start: chosenAliasEntry.start, end: chosenAliasEntry.end } : null;

    const preserved: string[] = [];
    let existingChannelIdsLine: string | null = null;
    let existingMentionOnly: boolean | null = null;
    let existingRawBotToken = '';
    const srcSpan = aliasSpan || bareSpan;
    if (srcSpan) {
      for (const line of lines.slice(srcSpan.start + 1, srcSpan.end)) {
        const km = keyRe.exec(line);
        if (km) {
          if (km[1] === 'channel_ids') existingChannelIdsLine = line;
          else if (km[1] === 'bot_token') {
            const rawRhs = line.split('=', 2)[1]?.split('#')[0]?.trim() || '';
            try {
              const parsedVal: any = TOML.parse(`v = ${rawRhs}`);
              existingRawBotToken = String(parsedVal?.v || '').trim();
            } catch {
              existingRawBotToken = rawRhs.replace(/^["'\s]+|["'\s]+$/g, '');
            }
          } else if (km[1] === 'mention_only' || km[1] === 'require_mention') {
            const valPart = (line.split('=', 2)[1]?.split('#')[0] || '').trim().toLowerCase();
            if (valPart === 'true' || valPart === 'false') {
              existingMentionOnly = valPart === 'true';
            }
          }
          if (managedKeys.has(km[1])) continue;
        }
        if (line.trim()) preserved.push(line);
      }
    }

    let effectiveBotToken = resolvedTok;
    if (!effectiveBotToken) {
      if (preserveExistingIfEmpty) {
        if (existingRawBotToken.startsWith('enc2:') || normalizeDiscordBotTokenServer(existingRawBotToken)) {
          effectiveBotToken = existingRawBotToken;
        } else {
          effectiveBotToken = '';
        }
      } else {
        effectiveBotToken = 'env:ZEROCLAW_DISCORD_TOKEN';
      }
    }

    const guildIds = (Array.isArray(discordInput.guildIds) ? discordInput.guildIds : String(discordInput.guildIds || '').split(','))
      .map((s: any) => String(s || '').trim())
      .filter((s: string) => Boolean(s) && s !== 'env:DISCORD_GUILD_ID');
    const channelIds = (Array.isArray(discordInput.allowedChannels) ? discordInput.allowedChannels : String(discordInput.allowedChannels || '').split(','))
      .map((s: any) => String(s || '').trim())
      .filter(Boolean);
    const mentionOnly =
      discordInput.requireMention !== undefined
        ? Boolean(discordInput.requireMention)
        : existingMentionOnly !== null
        ? existingMentionOnly
        : false;

    const block = [
      `[channels.discord.${alias}]`,
      `enabled = ${Boolean(discordInput.enabled) ? 'true' : 'false'}`,
      `bot_token = ${JSON.stringify(effectiveBotToken)}`,
      `guild_ids = ${JSON.stringify(guildIds)}`,
      ...(channelIds.length > 0
        ? [`channel_ids = ${JSON.stringify(channelIds)}`]
        : !('allowedChannels' in discordInput) && existingChannelIdsLine
        ? [existingChannelIdsLine]
        : []),
      `mention_only = ${mentionOnly ? 'true' : 'false'}`,
      ...preserved,
    ];

    const removeSpans = [aliasSpan, bareSpan].filter((s): s is { start: number; end: number } => Boolean(s));
    let out: string[] = [];
    if (removeSpans.length > 0) {
      const insertAt = aliasSpan ? aliasSpan.start : bareSpan!.start;
      let inserted = false;
      for (let i = 0; i < lines.length; ) {
        const hit = removeSpans.find((sp) => sp.start === i);
        if (hit) {
          if (i === insertAt && !inserted) {
            out.push(...block, '');
            inserted = true;
          }
          i = hit.end;
          continue;
        }
        out.push(lines[i]);
        i += 1;
      }
      if (!inserted) {
        if (out.length > 0 && out[out.length - 1].trim()) out.push('');
        out.push(...block);
      }
    } else {
      out = [...lines];
      if (out.length > 0 && out[out.length - 1].trim()) out.push('');
      out.push(...block);
    }

    if (effectiveBotToken && !isEnvPlaceholderOrMaskServer(effectiveBotToken)) {
      let inOtherDiscord = false;
      for (let i = 0; i < out.length; i += 1) {
        const sm = headerRe.exec(out[i]);
        if (sm) {
          const secName = sm[1].trim();
          inOtherDiscord = secName.startsWith('channels.discord.') && secName !== `channels.discord.${alias}`;
          continue;
        }
        if (inOtherDiscord) {
          const km = keyRe.exec(out[i]);
          if (km && km[1] === 'bot_token') {
            const rhsVal = (out[i].split('=', 2)[1]?.split('#')[0] || '').trim().replace(/^["'\s]+|["'\s]+$/g, '');
            if (!rhsVal || rhsVal.startsWith('env:') || /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(rhsVal)) {
              out[i] = `bot_token = ${JSON.stringify(effectiveBotToken)}`;
            }
          }
        }
      }
    }

    if (Boolean(discordInput.enabled) && inspected.agentHasChannelsKey && !inspected.hasAnyDiscordBinding) {
      let inAgentSec = false;
      for (let i = 0; i < out.length; i += 1) {
        const sm = headerRe.exec(out[i]);
        if (sm) {
          inAgentSec = /^agents\.[A-Za-z0-9_-]+$/.test(sm[1].trim());
          continue;
        }
        if (inAgentSec) {
          const km = keyRe.exec(out[i]);
          if (km && km[1] === 'channels') {
            try {
              const parsedCh: any = TOML.parse(out[i]);
              if (
                Array.isArray(parsedCh?.channels) &&
                !parsedCh.channels.some((c: unknown) => typeof c === 'string' && c.startsWith('discord.'))
              ) {
                out[i] = `channels = ${JSON.stringify([...parsedCh.channels, `discord.${alias}`])}`;
                break;
              }
            } catch {}
          }
        }
      }
    }

    return `${out.join('\n').trimEnd()}\n`;
  }

  function syncAgentDiscordEnvVarsServer(
    agentId: string,
    discordInput: Record<string, any> | null | undefined,
    options: { ensureTemplateKeys?: boolean } = {}
  ): { syncedKeys: string[]; runtimeOverrides: Record<string, string>; envFiles: string[] } {
    if (!discordInput || typeof discordInput !== 'object') {
      return { syncedKeys: [], runtimeOverrides: {}, envFiles: getAgentEnvFileIds(agentId) };
    }

    const runtimeOverrides: Record<string, string> = {};
    const existingEnvMap = readAgentEnvMapServer(agentId);
    const upserts: Array<{ key: string; value: string; enabled: boolean; onlyIfMissing?: boolean }> = [];

    const rawBotTok = normalizeDiscordBotTokenServer(discordInput.botToken);
    const botKeys = getAgentDiscordBotTokenKeys(agentId);
    const autoEnsureAgent = agentId === 'picoclaw' || agentId === 'zeroclaw' || agentId === 'openclaw';

    if (rawBotTok) {
      for (const k of botKeys) {
        upserts.push({ key: k, value: rawBotTok, enabled: true });
        runtimeOverrides[k] = rawBotTok;
      }
    } else if (options.ensureTemplateKeys || Boolean(discordInput.enabled) || autoEnsureAgent) {
      const existingDiscordTok = botKeys
        .map((k) => normalizeDiscordBotTokenServer(existingEnvMap[k]))
        .find(Boolean) || '';
      for (const k of botKeys) {
        if (existingDiscordTok) {
          runtimeOverrides[k] = existingDiscordTok;
          if (normalizeDiscordBotTokenServer(existingEnvMap[k]) !== existingDiscordTok) {
            upserts.push({ key: k, value: existingDiscordTok, enabled: true });
          }
        } else {
          upserts.push({ key: k, value: '', enabled: true, onlyIfMissing: true });
        }
      }
    }

    if (agentId === 'picoclaw' && (Boolean(discordInput.enabled) || 'enabled' in discordInput)) {
      upserts.push({
        key: 'PICOCLAW_CHANNELS_DISCORD_ENABLED',
        value: discordInput.enabled ? 'true' : 'false',
        enabled: true,
      });
    }

    const rawWebhookUrl = typeof discordInput.webhookUrl === 'string' ? discordInput.webhookUrl.trim() : '';
    if (isRealLiteralSecretValue(rawWebhookUrl)) {
      upserts.push({ key: 'DISCORD_WEBHOOK_URL', value: rawWebhookUrl, enabled: true });
      runtimeOverrides['DISCORD_WEBHOOK_URL'] = rawWebhookUrl;
    } else if (options.ensureTemplateKeys || Boolean(discordInput.enabled) || Boolean(rawWebhookUrl)) {
      upserts.push({ key: 'DISCORD_WEBHOOK_URL', value: '', enabled: true, onlyIfMissing: true });
    }

    const guildIds = typeof discordInput.guildIds === 'string' ? discordInput.guildIds.trim() : '';
    if (guildIds) {
      upserts.push({ key: 'DISCORD_GUILD_ID', value: guildIds, enabled: true });
    } else if (options.ensureTemplateKeys || Boolean(discordInput.enabled)) {
      upserts.push({ key: 'DISCORD_GUILD_ID', value: '', enabled: true, onlyIfMissing: true });
    }

    const allowedUsers = typeof discordInput.allowedUsers === 'string' ? discordInput.allowedUsers.trim() : '';
    if (allowedUsers) {
      upserts.push({ key: 'DISCORD_ALLOWED_USERS', value: allowedUsers, enabled: true });
    } else if (options.ensureTemplateKeys || Boolean(discordInput.enabled)) {
      upserts.push({ key: 'DISCORD_ALLOWED_USERS', value: '', enabled: true, onlyIfMissing: true });
    }

    const clientId = typeof discordInput.clientId === 'string' ? discordInput.clientId.trim() : '';
    if (clientId) {
      upserts.push({ key: 'DISCORD_CLIENT_ID', value: clientId, enabled: true });
    }

    if (discordInput.requireMention !== undefined) {
      upserts.push({
        key: 'DISCORD_REQUIRE_MENTION',
        value: Boolean(discordInput.requireMention) ? 'true' : 'false',
        enabled: true,
      });
      if (agentId === 'picoclaw') {
        upserts.push({
          key: 'PICOCLAW_CHANNELS_DISCORD_MENTION_ONLY',
          value: Boolean(discordInput.requireMention) ? 'true' : 'false',
          enabled: true,
        });
      }
    }

    if (upserts.length > 0) {
      upsertAgentEnvVarsServer(agentId, upserts);
    }
    return {
      syncedKeys: Array.from(new Set(upserts.map((u) => u.key))),
      runtimeOverrides,
      envFiles: getAgentEnvFileIds(agentId),
    };
  }

  return {
    resolveSavedHermesWebhookUrl,
    resolveAgentDiscordWebhookUrlServer,
    handleDiscordWebhookHealth,
    resolveAgentDiscordBotToken,
    resolveOpenClawRuntimeObjServer,
    resolveOpenClawRuntimeContentServer,
    ensurePicoclawDiscordChannelJsonServer,
    resolveZeroClawRuntimeTomlSecretsServer,
    syncAgentDiscordEnvVarsServer,
  };
}
