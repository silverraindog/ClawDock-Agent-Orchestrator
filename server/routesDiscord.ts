/**
 * Per-agent Discord webhook health, webhook test, bot gateway status, env sync, and bot token verification routes.
 */

import fs from 'node:fs';
import path from 'node:path';
import express, { type Router } from 'express';
import { ENV_FILES_MASK } from './routesEnvFiles';

export interface DiscordRouterDeps {
  DISCORD_TEST_AGENT_IDS: Set<string>;
  getAgentStates: () => Record<string, any>;
  checkLiveRuntimeDiscordTokenSyncServer: (...args: any[]) => any;
  getAgentConfigData: (agentId: string) => any;
  getAgentDiscordBotTokenKeys: (...args: any[]) => any;
  handleDiscordWebhookHealth: (...args: any[]) => any;
  inspectZeroClawTomlDiscordServer: (...args: any[]) => any;
  isRealLiteralSecretValue: (...args: any[]) => any;
  loadClawdockPersistence: () => any;
  maskTokenRefForStatusServer: (...args: any[]) => any;
  normalizeDiscordBotTokenServer: (...args: any[]) => any;
  readAgentEnvMapServer: (...args: any[]) => any;
  resolveAgentDiscordBotToken: (...args: any[]) => any;
  resolveSavedHermesWebhookUrl: (...args: any[]) => any;
  syncAgentDiscordEnvVarsServer: (...args: any[]) => any;
  upsertAgentEnvVarsServer: (...args: any[]) => any;
  validateDiscordWebhookTarget: (...args: any[]) => any;
}

export function createDiscordRouter(deps: DiscordRouterDeps): Router {
  const {
    DISCORD_TEST_AGENT_IDS,
    checkLiveRuntimeDiscordTokenSyncServer,
    getAgentConfigData,
    getAgentDiscordBotTokenKeys,
    handleDiscordWebhookHealth,
    inspectZeroClawTomlDiscordServer,
    isRealLiteralSecretValue,
    loadClawdockPersistence,
    maskTokenRefForStatusServer,
    normalizeDiscordBotTokenServer,
    readAgentEnvMapServer,
    resolveAgentDiscordBotToken,
    resolveSavedHermesWebhookUrl,
    syncAgentDiscordEnvVarsServer,
    upsertAgentEnvVarsServer,
    validateDiscordWebhookTarget,
  } = deps;
  const router = express.Router();

router.get('/api/agents/:agentId/discord/webhook-health', async (req, res) => {
  return handleDiscordWebhookHealth(req, res, false);
});

router.post('/api/agents/:agentId/discord/webhook-health', async (req, res) => {
  return handleDiscordWebhookHealth(req, res, true);
});

router.post('/api/agents/:agentId/discord/test-webhook', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const agentId = String(req.params.agentId || '').trim();
  if (!DISCORD_TEST_AGENT_IDS.has(agentId)) {
    return res.status(400).json({ success: false, error: 'Unsupported agent identifier.' });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const suppliedUrl = typeof body.webhookUrl === 'string' ? body.webhookUrl.trim() : '';
  let resolvedFallback = '';
  if (agentId === 'hermes-agent') {
    resolvedFallback = resolveSavedHermesWebhookUrl();
  } else {
    const envMap = readAgentEnvMapServer(agentId);
    if (envMap['DISCORD_WEBHOOK_URL'] && envMap['DISCORD_WEBHOOK_URL'].trim()) {
      resolvedFallback = envMap['DISCORD_WEBHOOK_URL'].trim();
    }
    if (!resolvedFallback) {
      try {
        const persisted = loadClawdockPersistence();
        const cfgUrl = persisted?.configs?.[agentId]?.channels?.discord?.webhookUrl;
        if (typeof cfgUrl === 'string' && cfgUrl.trim() && cfgUrl.trim() !== ENV_FILES_MASK && !cfgUrl.startsWith('env:')) {
          resolvedFallback = cfgUrl.trim();
        }
      } catch {}
    }
  }

  const effectiveUrl =
    suppliedUrl && suppliedUrl !== ENV_FILES_MASK && !suppliedUrl.startsWith('env:') ? suppliedUrl : resolvedFallback;

  const validation = validateDiscordWebhookTarget(effectiveUrl);
  if (!validation.valid || !validation.targetUrl) {
    return res.status(400).json({
      success: false,
      error: validation.error || 'Invalid Discord webhook URL.',
    });
  }

  const rawMsg = typeof body.message === 'string' ? body.message.trim() : '';
  const agentDisplayName =
    agentId === 'hermes-agent'
      ? 'Hermes-Agent'
      : agentId === 'openclaw'
      ? 'OpenClaw'
      : agentId === 'zeroclaw'
      ? 'ZeroClaw'
      : 'PicoClaw';
  const messageText = (
    rawMsg ||
    `**${agentDisplayName} Notification**\n> Discord channel webhook test delivered successfully.\n- Timestamp: \`${new Date().toISOString()}\``
  ).slice(0, 2000);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  try {
    const upstream = await fetch(validation.targetUrl, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        content: messageText,
        username: `${agentDisplayName} (ClawDock)`,
      }),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (upstream.status >= 300 && upstream.status < 400) {
      return res.status(502).json({
        success: false,
        status: upstream.status,
        maskedTarget: validation.maskedTarget,
        error: 'Discord webhook endpoint returned an unexpected redirect.',
      });
    }

    if (upstream.status === 200 || upstream.status === 204) {
      if (isRealLiteralSecretValue(suppliedUrl)) {
        upsertAgentEnvVarsServer(agentId, [{ key: 'DISCORD_WEBHOOK_URL', value: suppliedUrl, enabled: true }]);
      }
      let data: any = null;
      if (upstream.status === 200) {
        data = await upstream.json().catch(() => null);
      }
      if (deps.getAgentStates()[agentId]) {
        deps.getAgentStates()[agentId].logs.push(
          `${new Date().toISOString()} [${agentDisplayName} Discord] Test message delivered to ${validation.maskedTarget} (HTTP ${upstream.status}).`
        );
      }
      return res.json({
        success: true,
        status: upstream.status,
        messageId: typeof data?.id === 'string' ? data.id : null,
        channelId: typeof data?.channel_id === 'string' ? data.channel_id : null,
        maskedTarget: validation.maskedTarget,
        message: 'Test message sent to Discord channel webhook.',
      });
    }

    const errJson = await upstream.json().catch(() => null);
    const discordReason =
      typeof errJson?.message === 'string'
        ? errJson.message
        : `Discord API responded with HTTP ${upstream.status}.`;
    return res.status(upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502).json({
      success: false,
      status: upstream.status,
      maskedTarget: validation.maskedTarget,
      error: `Discord webhook rejected the test message: ${discordReason}`,
    });
  } catch (err: any) {
    clearTimeout(timeoutId);
    const timedOut = err?.name === 'AbortError';
    return res.status(502).json({
      success: false,
      maskedTarget: validation.maskedTarget,
      error: timedOut
        ? 'Timed out while contacting the Discord webhook endpoint.'
        : 'Could not reach the Discord webhook endpoint from the backend.',
    });
  }
});

router.get('/api/agents/:agentId/discord/status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const agentId = String(req.params.agentId || '').trim();
  if (!DISCORD_TEST_AGENT_IDS.has(agentId)) {
    return res.status(400).json({ success: false, error: 'Unsupported agent identifier.' });
  }

  const envMap = readAgentEnvMapServer(agentId);
  const { token: resolvedToken, source: tokenSource } = resolveAgentDiscordBotToken(agentId);
  const cfgData = getAgentConfigData(agentId);
  const dcCfg = cfgData?.configSchema?.channels?.discord || {};

  let nativeDiscordEnabled = Boolean(dcCfg.enabled);
  let configHasDiscordChannel = true;
  let runtimeTokenResolved = Boolean(resolvedToken);
  let runtimeTokenMatchesEnv = true;
  let legacyUnaliasedZeroClaw = false;
  let missingAgentBinding = false;
  let activeDiscordAlias = agentId === 'zeroclaw' ? 'main' : '';
  let tokenReferenceInConfig = maskTokenRefForStatusServer(String(dcCfg.botToken || ''));
  if (agentId === 'picoclaw') {
    configHasDiscordChannel = false;
    const candidates: Array<[string, boolean]> = [
      ['/home/picoclaw/.picoclaw/config.json', true],
      ['/opt/bots/home/picoclaw/.picoclaw/config.json', true],
    ];
    let inspectedFile = false;
    for (const [cand, isRuntime] of candidates) {
      if (fs.existsSync(cand)) {
        try {
          const parsedNative = JSON.parse(fs.readFileSync(cand, 'utf8'));
          const dcNative = parsedNative?.channel_list?.discord;
          inspectedFile = true;
          if (dcNative && typeof dcNative === 'object') {
            configHasDiscordChannel = true;
            nativeDiscordEnabled = Boolean(dcNative.enabled);
            const rawTok = String(dcNative.settings?.token || '').trim();
            tokenReferenceInConfig = maskTokenRefForStatusServer(rawTok);
            if (isRuntime) {
              const normLive = normalizeDiscordBotTokenServer(rawTok);
              const envPicoTok = normalizeDiscordBotTokenServer(envMap['PICOCLAW_CHANNELS_DISCORD_TOKEN']);
              runtimeTokenResolved = Boolean(normLive || envPicoTok);
              if (normLive && resolvedToken && normLive !== resolvedToken) {
                runtimeTokenMatchesEnv = false;
                runtimeTokenResolved = false;
              }
            }
          } else {
            nativeDiscordEnabled = false;
            runtimeTokenResolved = false;
          }
          break;
        } catch {}
      }
    }
    if (!inspectedFile) {
      try {
        const parsedNative = JSON.parse(cfgData.nativeContent || '{}');
        const dcNative = parsedNative?.channel_list?.discord;
        if (dcNative && typeof dcNative === 'object') {
          configHasDiscordChannel = true;
          nativeDiscordEnabled = Boolean(dcNative.enabled);
          tokenReferenceInConfig = maskTokenRefForStatusServer(String(dcNative.settings?.token || ''));
        } else {
          nativeDiscordEnabled = false;
        }
      } catch {}
    }
  } else if (agentId === 'zeroclaw') {
    configHasDiscordChannel = false;
    const candidates: Array<[string, boolean]> = [
      ['/home/zeroclaw/config.toml', true],
      ['/opt/bots/home/zeroclaw/config.toml', true],
      ['/data/clawdock/zeroclaw.toml', false],
      [path.join('data', 'clawdock', 'zeroclaw.toml'), false],
    ];
    for (const [cand, isRuntime] of candidates) {
      if (fs.existsSync(cand)) {
        try {
          const insp = inspectZeroClawTomlDiscordServer(fs.readFileSync(cand, 'utf8'));
          activeDiscordAlias = insp.selectedAlias || 'main';
          if (insp.aliases.length > 0) {
            configHasDiscordChannel = true;
            const aliasCfg = insp.selectedCfg || {};
            nativeDiscordEnabled = Boolean(aliasCfg.enabled);
            const rawTok = insp.selectedBotToken;
            tokenReferenceInConfig = maskTokenRefForStatusServer(rawTok);
            if (insp.agentHasChannelsKey && nativeDiscordEnabled && !insp.hasAnyDiscordBinding) {
              missingAgentBinding = true;
            }
            if (isRuntime) {
              if (rawTok.startsWith('enc2:')) {
                runtimeTokenResolved = true;
              } else {
                const normLive = normalizeDiscordBotTokenServer(rawTok);
                runtimeTokenResolved = Boolean(normLive);
                if (normLive && resolvedToken && normLive !== resolvedToken) {
                  runtimeTokenMatchesEnv = false;
                  runtimeTokenResolved = false;
                }
              }
            }
          } else if (insp.legacyUnaliased) {
            legacyUnaliasedZeroClaw = true;
            const aliasCfg = insp.selectedCfg || {};
            nativeDiscordEnabled = Boolean(aliasCfg.enabled);
            runtimeTokenResolved = false;
          } else {
            nativeDiscordEnabled = false;
            runtimeTokenResolved = false;
          }
          break;
        } catch {}
      }
    }
  } else if (agentId === 'openclaw') {
    configHasDiscordChannel = false;
    const candidates: Array<[string, boolean]> = [
      ['/home/openclaw/.openclaw/openclaw.json', true],
      ['/home/openclaw/openclaw.json', true],
      ['/opt/bots/home/openclaw/.openclaw/openclaw.json', true],
      ['/opt/bots/home/openclaw/openclaw.json', true],
      ['/data/clawdock/openclaw.json', false],
      [path.join('data', 'clawdock', 'openclaw.json'), false],
    ];
    for (const [cand, isRuntime] of candidates) {
      if (fs.existsSync(cand)) {
        try {
          const parsedNative = JSON.parse(fs.readFileSync(cand, 'utf8'));
          const dcNative = parsedNative?.channels?.discord;
          if (dcNative && typeof dcNative === 'object') {
            configHasDiscordChannel = true;
            nativeDiscordEnabled = Boolean(dcNative.enabled);
            const rawTok = String(dcNative.token || dcNative.botToken || '').trim();
            tokenReferenceInConfig = maskTokenRefForStatusServer(rawTok);
            if (isRuntime) {
              const normLive = normalizeDiscordBotTokenServer(rawTok);
              runtimeTokenResolved = Boolean(normLive);
              if (normLive && resolvedToken && normLive !== resolvedToken) {
                runtimeTokenMatchesEnv = false;
                runtimeTokenResolved = false;
              }
            }
          } else {
            nativeDiscordEnabled = false;
            runtimeTokenResolved = false;
          }
          break;
        } catch {}
      }
    }
  }

  const webhookConfigured = Boolean(
    (envMap['DISCORD_WEBHOOK_URL'] && envMap['DISCORD_WEBHOOK_URL'].trim()) ||
    (dcCfg.webhookUrl && String(dcCfg.webhookUrl).trim())
  );
  const botTokenPresent = Boolean(resolvedToken);

  const issues: string[] = [];
  if (!botTokenPresent) {
    issues.push(
      'No Discord Bot Token is saved in .env. Webhook URLs only send one-way outbound notifications; a Bot Token from the Discord Developer Portal is required for the agent to connect to Discord.'
    );
  }
  if (legacyUnaliasedZeroClaw) {
    issues.push('ZeroClaw config.toml uses a legacy [channels.discord] section instead of an aliased [channels.discord.main] block. Click Save & Apply to upgrade it.');
  } else if (!configHasDiscordChannel) {
    const sectionHint =
      agentId === 'picoclaw'
        ? 'channel_list.discord in config.json'
        : agentId === 'openclaw'
          ? 'channels.discord in openclaw.json'
          : `[channels.discord.${activeDiscordAlias || 'main'}] in config.toml`;
    issues.push(`Discord channel section (${sectionHint}) is missing. Enable Discord Gateway and click Save & Apply to write it.`);
  } else if (missingAgentBinding) {
    issues.push(`ZeroClaw config.toml is missing 'discord.${activeDiscordAlias}' inside [agents.<name>].channels, so ZeroClaw will not activate Discord. Click Save & Apply to bind it.`);
  } else if (!nativeDiscordEnabled) {
    issues.push('Discord Gateway is disabled in the agent configuration.');
  } else if (botTokenPresent && !runtimeTokenMatchesEnv) {
    const targetLabel =
      agentId === 'zeroclaw'
        ? `[channels.discord.${activeDiscordAlias || 'main'}] in config.toml`
        : agentId === 'openclaw'
          ? 'channels.discord in openclaw.json'
          : 'channel_list.discord in config.json';
    issues.push(`The bot token inside ${targetLabel} does not match the Bot Token in .env (causing 401 Unauthorized on Discord gateway/bot). Click Save & Apply to sync and restart ${agentId}.`);
  } else if (botTokenPresent && !runtimeTokenResolved) {
    issues.push(`The container runtime config for ${agentId} still contains an unresolved or empty token instead of the bot token. Click Save & Apply to sync and recreate the container.`);
  }

  return res.json({
    success: true,
    agentId,
    webhookConfigured,
    botEnabled: nativeDiscordEnabled,
    botTokenPresent,
    tokenSource,
    configHasDiscordChannel,
    runtimeTokenResolved,
    runtimeTokenMatchesEnv,
    activeDiscordAlias: activeDiscordAlias || null,
    tokenReferenceInConfig,
    ready:
      botTokenPresent &&
      configHasDiscordChannel &&
      nativeDiscordEnabled &&
      runtimeTokenResolved &&
      runtimeTokenMatchesEnv &&
      !missingAgentBinding,
    issues,
  });
});

router.post('/api/agents/:agentId/discord/sync-env', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const agentId = String(req.params.agentId || '').trim();
  if (!DISCORD_TEST_AGENT_IDS.has(agentId)) {
    return res.status(400).json({ success: false, error: 'Unsupported agent identifier.' });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const result = syncAgentDiscordEnvVarsServer(agentId, body, { ensureTemplateKeys: true });
  return res.json({
    success: true,
    agentId,
    syncedKeys: result.syncedKeys,
    envFiles: result.envFiles,
  });
});

router.post('/api/agents/:agentId/discord/test-bot', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const agentId = String(req.params.agentId || '').trim();
  if (!DISCORD_TEST_AGENT_IDS.has(agentId)) {
    return res.status(400).json({ success: false, error: 'Unsupported agent identifier.' });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const suppliedToken = typeof body.botToken === 'string' ? body.botToken.trim() : '';
  const { token, source } = resolveAgentDiscordBotToken(agentId, suppliedToken);

  if (!token) {
    return res.status(400).json({
      success: false,
      error:
        'No Discord Bot Token configured. A webhook URL only delivers outbound messages—paste your Discord Bot Token from Discord Developer Portal -> Bot and try again.',
    });
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);
  try {
    const meRes = await fetch('https://discord.com/api/v10/users/@me', {
      headers: {
        Authorization: `Bot ${token}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    const meData: any = await meRes.json().catch(() => ({}));
    if (!meRes.ok) {
      const reason = typeof meData?.message === 'string' ? meData.message : `Discord API HTTP ${meRes.status}`;
      return res.status(meRes.status === 401 ? 401 : 502).json({
        success: false,
        status: meRes.status,
        error: `Discord rejected the Bot Token: ${reason}. Verify you pasted a Bot Token (not a webhook token or client secret).`,
      });
    }

    const gwController = new AbortController();
    const gwTimeoutId = setTimeout(() => gwController.abort(), 8000);
    let gwRes: Response;
    try {
      gwRes = await fetch('https://discord.com/api/v10/gateway/bot', {
        headers: {
          Authorization: `Bot ${token}`,
          Accept: 'application/json',
        },
        signal: gwController.signal,
      });
    } finally {
      clearTimeout(gwTimeoutId);
    }

    if (!gwRes.ok) {
      const gwErr: any = await gwRes.json().catch(() => ({}));
      const gwReason = typeof gwErr?.message === 'string' ? gwErr.message : `HTTP ${gwRes.status}`;
      return res.status(gwRes.status === 401 ? 401 : 502).json({
        success: false,
        status: gwRes.status,
        gatewayVerified: false,
        error: `Discord Gateway (/api/v10/gateway/bot) rejected the Bot Token: ${gwReason}. Verify you pasted a Bot Token (not an OAuth client secret or webhook token).`,
      });
    }

    // Persist verified bot token into agent .env files if supplied directly
    if (source === 'supplied') {
      const upserts = getAgentDiscordBotTokenKeys(agentId).map((key) => ({
        key,
        value: token,
        enabled: true,
      }));
      upsertAgentEnvVarsServer(agentId, upserts);
    }

    let guildCount: number | null = null;
    try {
      const gRes = await fetch('https://discord.com/api/v10/users/@me/guilds', {
        headers: { Authorization: `Bot ${token}`, Accept: 'application/json' },
      });
      if (gRes.ok) {
        const gList = await gRes.json().catch(() => null);
        if (Array.isArray(gList)) guildCount = gList.length;
      }
    } catch {}

    const { synced: liveConfigSynced, issue: liveIssue } = checkLiveRuntimeDiscordTokenSyncServer(agentId, token);
    const botHandle = meData?.discriminator && meData.discriminator !== '0'
      ? `${meData.username}#${meData.discriminator}`
      : String(meData?.username || 'Discord Bot');
    const suffix = guildCount !== null ? ` (${guildCount} server${guildCount === 1 ? '' : 's'})` : '';
    const message = liveConfigSynced
      ? `Verified Discord Bot @${botHandle}${suffix} on Discord Gateway (/gateway/bot). If you changed settings, click Save & Apply to reload ${agentId}.`
      : `Verified Discord Bot @${botHandle}${suffix} on Discord Gateway (/gateway/bot), but ${agentId} cannot log in yet: ${liveIssue} Click Save & Apply to push it and restart ${agentId}.`;

    return res.json({
      success: true,
      agentId,
      botId: meData?.id || null,
      botUsername: botHandle,
      guildCount,
      gatewayVerified: true,
      liveConfigSynced,
      tokenSavedToEnv: true,
      message,
    });
  } catch (err: any) {
    clearTimeout(timeoutId);
    return res.status(502).json({
      success: false,
      error: err?.name === 'AbortError'
        ? 'Timed out connecting to Discord API (gateway/bot).'
        : 'Could not reach Discord API from backend.',
    });
  }
});

  return router;
}
