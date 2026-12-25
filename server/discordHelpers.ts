import type express from 'express';
import * as TOML from 'smol-toml';
import {
  ENV_FILES_MASK,
  getEnvCatalog,
  parseEnvLine,
  readEnvBufferSafe,
  splitEnvLines,
} from './routesEnvFiles';
import {
  DISCORD_TEST_AGENT_IDS,
  DISCORD_WEBHOOK_ALLOWED_HOSTS,
  ZeroClawDiscordTomlInspection,
  checkLiveRuntimeDiscordTokenSyncServer,
  getAgentDiscordBotTokenKeys,
  getAgentEnvFileIds,
  inspectZeroClawTomlDiscordServer,
  isDiscordWebhookPlaceholder,
  isEnvPlaceholderOrMaskServer,
  isRealLiteralSecretValue,
  isUnresolvedEnvPlaceholderServer,
  maskTokenRefForStatusServer,
  normalizeDiscordBotTokenServer,
  readAgentEnvMapServer,
  resolveDiscordEnvValueServer,
  resolveRuntimeConfigSecrets,
  upsertAgentEnvVarsServer,
  validateDiscordWebhookTarget,
} from './discordTokenResolver';

export {
  DISCORD_TEST_AGENT_IDS,
  DISCORD_WEBHOOK_ALLOWED_HOSTS,
  checkLiveRuntimeDiscordTokenSyncServer,
  getAgentDiscordBotTokenKeys,
  getAgentEnvFileIds,
  inspectZeroClawTomlDiscordServer,
  isDiscordWebhookPlaceholder,
  isEnvPlaceholderOrMaskServer,
  isRealLiteralSecretValue,
  isUnresolvedEnvPlaceholderServer,
  maskTokenRefForStatusServer,
  normalizeDiscordBotTokenServer,
  readAgentEnvMapServer,
  resolveDiscordEnvValueServer,
  resolveRuntimeConfigSecrets,
  upsertAgentEnvVarsServer,
  validateDiscordWebhookTarget,
  type ZeroClawDiscordTomlInspection,
};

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
