import fs from 'node:fs';
import path from 'node:path';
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
      error:
        'Webhook URL must use HTTPS on an official Discord host (discord.com, ptb.discord.com, canary.discord.com, or discordapp.com).',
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
    const matched = aliasedEntries.find(([k]) => boundAliases.includes(k)) || aliasedEntries[0];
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
      if (expectedToken && normLive !== expectedToken) {
        return { synced: false, issue: 'OpenClaw runtime openclaw.json holds a different token than the verified .env Bot Token.' };
      }
      return { synced: true, issue: '' };
    }
    return { synced: false, issue: 'OpenClaw runtime openclaw.json was not found on disk.' };
  }
  return { synced: true, issue: '' };
}
