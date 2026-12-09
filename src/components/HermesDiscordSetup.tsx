import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Code2,
  Copy,
  Eye,
  EyeOff,
  ExternalLink,
  FileText,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { AgentFullConfig } from '../types';

interface EnvSnapshotLine {
  line: number;
  kind: 'var' | 'raw';
  key?: string;
  enabled?: boolean;
  secret?: boolean;
  value?: string;
  text?: string;
}

interface EnvSnapshot {
  id: string;
  label: string;
  exists: boolean;
  revision: string;
  lines: EnvSnapshotLine[];
}

interface HermesDiscordSetupProps {
  config: AgentFullConfig;
  onChangeConfig: (cfg: AgentFullConfig) => void;
  onSaveConfig?: (restartContainer?: boolean) => Promise<void> | void;
}

type TargetEnvScope = 'all' | 'hermes-home' | 'hermes-dot-env' | 'hermes-compose' | 'both';

const HERMES_DISCORD_ENV_OPTIONS: Array<{ id: TargetEnvScope; label: string; desc: string }> = [
  { id: 'all', label: 'All Hermes .env files (Recommended)', desc: 'Sync HERMES_HOME + ~/.hermes/.env + .env.hermes' },
  { id: 'hermes-home', label: '/home/hermes-agent/.env', desc: 'Container HERMES_HOME .env' },
  { id: 'hermes-dot-env', label: '~/.hermes/.env', desc: 'Hermes user home .env' },
  { id: 'hermes-compose', label: 'Compose .env.hermes', desc: 'Docker Compose env_file' },
  { id: 'both', label: '~/.hermes/.env + .env.hermes', desc: 'Sync both files' },
];

const DISCORD_SNOWFLAKE_RE = /^\d{15,22}$/;
const DISCORD_PERMISSIONS_INT = '274877975552';

const DISCORD_MARKDOWN_TEMPLATES: Array<{ id: string; label: string; content: string }> = [
  {
    id: 'status',
    label: 'Status Ping',
    content: [
      '**Hermes-Agent Status Report**',
      '> Container gateway is active and ready to receive prompts.',
      '- Agent: `hermes-agent`',
      '- Delivery: *Discord Channel Webhook*',
    ].join('\n'),
  },
  {
    id: 'deploy',
    label: 'Deploy Notice',
    content: [
      '### Hermes-Agent Deployment Verified',
      '- **Service**: `hermes-agent`',
      '- **Channel**: Discord Notification Webhook',
      '- **Result**: *Healthy & Connected*',
      '> Triggered from ClawDock Orchestrator',
    ].join('\n'),
  },
  {
    id: 'alert',
    label: 'JSON Telemetry',
    content: [
      '**Hermes-Agent Diagnostic Ping**',
      '> Structured Markdown payload verification:',
      '```json',
      '{"agent": "hermes-agent", "status": "running", "discord": "ok"}',
      '```',
    ].join('\n'),
  },
];

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIdx) {
      tokens.push(text.slice(lastIdx, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      tokens.push(
        <strong key={key++} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      tokens.push(
        <code key={key++} className="px-1 py-0.5 rounded bg-slate-900 text-indigo-300 font-mono text-[11px]">
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      tokens.push(
        <em key={key++} className="italic text-slate-200">
          {token.slice(1, -1)}
        </em>
      );
    }
    lastIdx = match.index + token.length;
  }
  if (lastIdx < text.length) {
    tokens.push(text.slice(lastIdx));
  }
  return tokens;
}

function renderDiscordMarkdownPreview(markdown: string): React.ReactNode {
  const lines = markdown.split(/\r?\n/);
  const nodes: React.ReactNode[] = [];
  let inCodeBlock = false;
  let codeLines: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      if (inCodeBlock) {
        nodes.push(
          <pre key={`code-${i}`} className="bg-slate-900 border border-slate-800 rounded-lg p-2.5 text-[11px] font-mono text-emerald-300 overflow-x-auto my-1">
            {codeLines.join('\n')}
          </pre>
        );
        codeLines = [];
        inCodeBlock = false;
      } else {
        inCodeBlock = true;
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(line);
      continue;
    }

    if (/^#{1,3}\s+/.test(line)) {
      nodes.push(
        <div key={i} className="text-xs font-bold text-white mt-0.5">
          {renderInlineMarkdown(line.replace(/^#{1,3}\s+/, ''))}
        </div>
      );
    } else if (/^>\s?/.test(line)) {
      nodes.push(
        <div key={i} className="pl-2.5 py-0.5 bg-slate-900/80 border border-slate-800/80 rounded-md text-xs text-slate-300">
          {renderInlineMarkdown(line.replace(/^>\s?/, ''))}
        </div>
      );
    } else if (/^[-*]\s+/.test(line)) {
      nodes.push(
        <div key={i} className="flex items-start gap-2 text-xs text-slate-300 pl-1">
          <span className="text-indigo-400 select-none">•</span>
          <span>{renderInlineMarkdown(line.replace(/^[-*]\s+/, ''))}</span>
        </div>
      );
    } else if (line.trim() === '') {
      nodes.push(<div key={i} className="h-1.5" />);
    } else {
      nodes.push(
        <div key={i} className="text-xs text-slate-200 leading-relaxed">
          {renderInlineMarkdown(line)}
        </div>
      );
    }
  }

  if (inCodeBlock && codeLines.length > 0) {
    nodes.push(
      <pre key="code-tail" className="bg-slate-900 border border-slate-800 rounded-lg p-2.5 text-[11px] font-mono text-emerald-300 overflow-x-auto my-1">
        {codeLines.join('\n')}
      </pre>
    );
  }

  return nodes.length > 0 ? nodes : (
    <span className="text-xs text-slate-500">Enter a formatted Markdown notification message to preview.</span>
  );
}

export const HermesDiscordSetup: React.FC<HermesDiscordSetupProps> = ({
  config,
  onChangeConfig,
  onSaveConfig,
}) => {
  const discord = config.channels.discord;
  const [targetEnv, setTargetEnv] = useState<TargetEnvScope>(
    (discord.targetEnvFile as TargetEnvScope) || 'all'
  );
  const [showToken, setShowToken] = useState(false);
  const [showWebhookUrl, setShowWebhookUrl] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [tokenInEnvMasked, setTokenInEnvMasked] = useState(false);
  const [webhookInEnvMasked, setWebhookInEnvMasked] = useState(false);
  const [testMessage, setTestMessage] = useState(DISCORD_MARKDOWN_TEMPLATES[0].content);
  const [activeTemplateId, setActiveTemplateId] = useState<string>('status');
  const [previewMarkdown, setPreviewMarkdown] = useState(false);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [loadingEnv, setLoadingEnv] = useState(false);
  const [savingEnv, setSavingEnv] = useState(false);
  const [recreating, setRecreating] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const updateDiscord = useCallback(
    (patch: Partial<AgentFullConfig['channels']['discord']>) => {
      onChangeConfig({
        ...config,
        channels: {
          ...config.channels,
          discord: {
            ...config.channels.discord,
            ...patch,
          },
        },
      });
    },
    [config, onChangeConfig]
  );

  const primaryFileId =
    targetEnv === 'all' ? 'hermes-home' : targetEnv === 'both' ? 'hermes-dot-env' : targetEnv;

  const loadFromEnv = useCallback(async () => {
    setLoadingEnv(true);
    setErrorMessage(null);
    try {
      const candidates =
        targetEnv === 'all'
          ? ['hermes-home', 'hermes-compose', 'hermes-dot-env']
          : [primaryFileId];
      let snap: EnvSnapshot | null = null;
      for (const candidate of candidates) {
        const res = await fetch(`/api/env-files/${encodeURIComponent(candidate)}?reveal=false`, {
          cache: 'no-store',
        });
        const ct = res.headers.get('content-type') || '';
        if (!res.ok || !ct.includes('application/json')) continue;
        const parsed: EnvSnapshot = await res.json();
        const hasDiscord = (parsed.lines || []).some(
          (row) => row.kind === 'var' && row.enabled && row.key?.startsWith('DISCORD_')
        );
        if (hasDiscord || !snap) {
          snap = parsed;
        }
        if (hasDiscord) break;
      }
      if (!snap) {
        setTokenInEnvMasked(false);
        setWebhookInEnvMasked(false);
        return;
      }
      const vars = new Map<string, EnvSnapshotLine>();
      for (const row of snap.lines || []) {
        if (row.kind === 'var' && row.key && row.enabled) {
          vars.set(row.key, row);
        }
      }
      const tokenRow = vars.get('DISCORD_BOT_TOKEN');
      setTokenInEnvMasked(Boolean(tokenRow && tokenRow.value));
      const webhookRow = vars.get('DISCORD_WEBHOOK_URL');
      setWebhookInEnvMasked(Boolean(webhookRow && webhookRow.value));

      const patch: Partial<AgentFullConfig['channels']['discord']> = {};
      if (webhookRow?.value && webhookRow.value !== '********') {
        patch.webhookUrl = webhookRow.value;
      }
      if (vars.has('DISCORD_ALLOWED_USERS')) {
        patch.allowedUsers = vars.get('DISCORD_ALLOWED_USERS')?.value || '';
      }
      if (vars.has('DISCORD_ALLOW_ALL_USERS')) {
        patch.allowAllUsers = vars.get('DISCORD_ALLOW_ALL_USERS')?.value === 'true';
      }
      if (vars.has('DISCORD_ALLOWED_ROLES')) {
        patch.allowedRoles = vars.get('DISCORD_ALLOWED_ROLES')?.value || '';
      }
      if (vars.has('DISCORD_ALLOWED_CHANNELS')) {
        patch.allowedChannels = vars.get('DISCORD_ALLOWED_CHANNELS')?.value || '';
      }
      if (vars.has('DISCORD_FREE_RESPONSE_CHANNELS')) {
        patch.freeResponseChannels = vars.get('DISCORD_FREE_RESPONSE_CHANNELS')?.value || '';
      }
      if (vars.has('DISCORD_HOME_CHANNEL')) {
        patch.homeChannel = vars.get('DISCORD_HOME_CHANNEL')?.value || '';
      }
      if (vars.has('DISCORD_REQUIRE_MENTION')) {
        patch.requireMention = vars.get('DISCORD_REQUIRE_MENTION')?.value !== 'false';
      }
      if (vars.has('DISCORD_AUTO_THREAD')) {
        patch.autoThread = vars.get('DISCORD_AUTO_THREAD')?.value !== 'false';
      }
      if (vars.has('DISCORD_IGNORE_NO_MENTION')) {
        patch.ignoreNoMention = vars.get('DISCORD_IGNORE_NO_MENTION')?.value !== 'false';
      }
      if (vars.has('DISCORD_PROXY')) {
        patch.proxy = vars.get('DISCORD_PROXY')?.value || '';
      }
      if (vars.has('DISCORD_COMMAND_SYNC_POLICY')) {
        patch.commandSyncPolicy = vars.get('DISCORD_COMMAND_SYNC_POLICY')?.value || '';
      }
      if (Object.keys(patch).length > 0) {
        updateDiscord(patch);
      }
    } catch {
      // Non-fatal in offline preview
    } finally {
      setLoadingEnv(false);
    }
  }, [primaryFileId]); // intentionally keyed by target env file

  useEffect(() => {
    void loadFromEnv();
  }, [loadFromEnv]);

  const buildUpserts = (): Array<{ key: string; value: string; enabled: boolean }> => {
    const cleanList = (v?: string) => (v || '').trim();
    const items: Array<{ key: string; value: string; enabled: boolean }> = [];

    const trimmedToken = (discord.botToken || '').trim();
    if (trimmedToken && trimmedToken !== '********') {
      items.push({ key: 'DISCORD_BOT_TOKEN', value: trimmedToken, enabled: true });
    }

    const trimmedWebhook = (discord.webhookUrl || '').trim();
    if (trimmedWebhook && trimmedWebhook !== '********') {
      items.push({ key: 'DISCORD_WEBHOOK_URL', value: trimmedWebhook, enabled: true });
    }

    const users = cleanList(discord.allowedUsers);
    items.push({ key: 'DISCORD_ALLOWED_USERS', value: users, enabled: Boolean(users) });

    if (discord.allowAllUsers) {
      items.push({ key: 'DISCORD_ALLOW_ALL_USERS', value: 'true', enabled: true });
    } else {
      items.push({ key: 'DISCORD_ALLOW_ALL_USERS', value: 'false', enabled: false });
    }

    const roles = cleanList(discord.allowedRoles);
    items.push({ key: 'DISCORD_ALLOWED_ROLES', value: roles, enabled: Boolean(roles) });

    const channels = cleanList(discord.allowedChannels);
    items.push({ key: 'DISCORD_ALLOWED_CHANNELS', value: channels, enabled: Boolean(channels) });

    const freeChannels = cleanList(discord.freeResponseChannels);
    items.push({
      key: 'DISCORD_FREE_RESPONSE_CHANNELS',
      value: freeChannels,
      enabled: Boolean(freeChannels),
    });

    const homeChannel = cleanList(discord.homeChannel);
    items.push({ key: 'DISCORD_HOME_CHANNEL', value: homeChannel, enabled: Boolean(homeChannel) });

    items.push({
      key: 'DISCORD_REQUIRE_MENTION',
      value: discord.requireMention === false ? 'false' : 'true',
      enabled: true,
    });
    items.push({
      key: 'DISCORD_AUTO_THREAD',
      value: discord.autoThread === false ? 'false' : 'true',
      enabled: true,
    });
    items.push({
      key: 'DISCORD_IGNORE_NO_MENTION',
      value: discord.ignoreNoMention === false ? 'false' : 'true',
      enabled: true,
    });

    const proxy = cleanList(discord.proxy);
    items.push({ key: 'DISCORD_PROXY', value: proxy, enabled: Boolean(proxy) });

    const syncPolicy = cleanList(discord.commandSyncPolicy);
    items.push({
      key: 'DISCORD_COMMAND_SYNC_POLICY',
      value: syncPolicy || 'safe',
      enabled: Boolean(syncPolicy),
    });

    return items;
  };

  const writeEnvFile = async (fileId: string, upserts: Array<{ key: string; value: string; enabled: boolean }>) => {
    const snapRes = await fetch(`/api/env-files/${encodeURIComponent(fileId)}?reveal=false`, {
      cache: 'no-store',
    });
    const snapCt = snapRes.headers.get('content-type') || '';
    if (!snapCt.includes('application/json')) {
      throw new Error('Environment files API returned a non-JSON response.');
    }
    const snapData = await snapRes.json();
    if (!snapRes.ok) {
      throw new Error(snapData?.detail || snapData?.error || `Failed to read ${fileId}.`);
    }

    const saveRes = await fetch(`/api/env-files/${encodeURIComponent(fileId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        revision: snapData.revision,
        upserts,
      }),
    });
    const saveCt = saveRes.headers.get('content-type') || '';
    if (!saveCt.includes('application/json')) {
      throw new Error('Environment files save endpoint returned a non-JSON response.');
    }
    const saveData = await saveRes.json();
    if (!saveRes.ok) {
      throw new Error(saveData?.detail || saveData?.error || `Failed to write ${fileId}.`);
    }
  };

  const handleWriteDiscordEnv = async (andRecreate = false) => {
    setSavingEnv(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const upserts = buildUpserts();
      const targetIds =
        targetEnv === 'all'
          ? ['hermes-home', 'hermes-compose', 'hermes-dot-env']
          : targetEnv === 'both'
          ? ['hermes-dot-env', 'hermes-compose']
          : [targetEnv];

      const writtenIds: string[] = [];
      let lastError: unknown = null;
      for (const fileId of targetIds) {
        try {
          await writeEnvFile(fileId, upserts);
          writtenIds.push(fileId);
        } catch (err) {
          if (targetEnv !== 'all') throw err;
          lastError = err;
        }
      }
      if (writtenIds.length === 0) {
        throw lastError instanceof Error ? lastError : new Error('Failed to write Hermes .env files.');
      }

      if (discord.botToken && discord.botToken.trim()) {
        setTokenInEnvMasked(true);
      }
      if (discord.webhookUrl && discord.webhookUrl.trim()) {
        setWebhookInEnvMasked(true);
      }

      if (onSaveConfig) {
        await onSaveConfig(false);
      }

      if (andRecreate) {
        setRecreating(true);
        const recRes = await fetch(`/api/env-files/${encodeURIComponent(writtenIds[0])}/recreate`, {
          method: 'POST',
        });
        const recData = await recRes.json().catch(() => ({}));
        if (!recRes.ok) {
          throw new Error(recData?.detail || recData?.error || 'Saved .env, but recreate failed.');
        }
        setStatusMessage(
          `Discord .env written (${writtenIds.join(', ')}) and ${recData?.message || 'Hermes container recreated.'}`
        );
      } else {
        setStatusMessage(
          `Discord configuration saved to ${writtenIds.join(' and ')} and synced with config.yaml.`
        );
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to apply Hermes Discord setup.');
    } finally {
      setSavingEnv(false);
      setRecreating(false);
    }
  };

  const inviteUrl = useMemo(() => {
    const cid = (discord.clientId || '').trim();
    if (!DISCORD_SNOWFLAKE_RE.test(cid)) return '';
    return `https://discord.com/oauth2/authorize?client_id=${cid}&scope=bot%20applications.commands&permissions=${DISCORD_PERMISSIONS_INT}`;
  }, [discord.clientId]);

  const handleCopyInvite = async () => {
    if (!inviteUrl || typeof navigator === 'undefined' || !navigator.clipboard) return;
    await navigator.clipboard.writeText(inviteUrl);
    setCopiedInvite(true);
    setTimeout(() => setCopiedInvite(false), 2000);
  };

  const handleTestDiscordWebhook = async () => {
    setTestingWebhook(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch('/api/agents/hermes-agent/discord/test-webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          webhookUrl: (discord.webhookUrl || '').trim(),
          message: testMessage.trim(),
        }),
      });
      const ct = res.headers.get('content-type') || '';
      const data = ct.includes('application/json') ? await res.json().catch(() => ({})) : {};
      if (!res.ok || !data?.success) {
        throw new Error(
          data?.error || data?.detail || `Discord webhook test failed (HTTP ${res.status}).`
        );
      }
      setStatusMessage(
        `${data.message || 'Test message sent to Discord channel webhook.'}${
          data.maskedTarget ? ` (${data.maskedTarget})` : ''
        }${data.messageId ? ` • Message ID: ${data.messageId}` : ''}`
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to send test message to Discord webhook.'
      );
    } finally {
      setTestingWebhook(false);
    }
  };

  const busy = loadingEnv || savingEnv || recreating || testingWebhook;

  return (
    <div className="md:col-span-2 bg-slate-900/70 border border-indigo-500/30 rounded-2xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <h4 className="text-sm font-bold text-white">Hermes Discord Gateway Setup</h4>
            <span className="px-2 py-0.5 rounded-md text-[10px] font-mono bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
              ~/.hermes/.env + config.yaml
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Configure Discord Bot credentials, allowed users/channels, mention/auto-thread behavior, and sync directly to Hermes .env.
          </p>
        </div>

        <label className="flex items-center gap-2 text-xs font-semibold text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={discord.enabled}
            onChange={(e) => updateDiscord({ enabled: e.target.checked })}
            className="h-4 w-4 accent-indigo-500"
          />
          <span>Enable Discord Gateway</span>
        </label>
      </div>

      {statusMessage && (
        <div role="status" className="flex items-center gap-2 text-xs text-emerald-300 bg-emerald-950/50 border border-emerald-800/60 p-3 rounded-xl">
          <Check className="w-4 h-4 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div role="alert" className="flex items-center gap-2 text-xs text-rose-300 bg-rose-950/50 border border-rose-800/60 p-3 rounded-xl">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Credentials & Target .env File */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="text-xs font-semibold text-slate-300">
              Bot Token <code className="text-indigo-300">DISCORD_BOT_TOKEN</code>
            </label>
            {tokenInEnvMasked && !discord.botToken && (
              <span className="text-[10px] text-emerald-400 font-mono">Saved in .env</span>
            )}
          </div>
          <div className="relative flex items-center">
            <input
              type={showToken ? 'text' : 'password'}
              value={discord.botToken}
              onChange={(e) => updateDiscord({ botToken: e.target.value })}
              placeholder={tokenInEnvMasked ? 'Already saved in .env (enter new token to rotate)' : 'Paste Discord Bot Token'}
              aria-label="Discord Bot Token"
              className="w-full pr-9 pl-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white placeholder-slate-500"
            />
            <button
              type="button"
              onClick={() => setShowToken((v) => !v)}
              className="absolute right-2.5 text-slate-400 hover:text-slate-200 cursor-pointer"
              title={showToken ? 'Hide token' : 'Show token'}
            >
              {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-slate-300">Target Hermes .env File</label>
          <select
            value={targetEnv}
            onChange={(e) => {
              const next = e.target.value as TargetEnvScope;
              setTargetEnv(next);
              updateDiscord({ targetEnvFile: next });
            }}
            aria-label="Target Hermes env file"
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white"
          >
            {HERMES_DISCORD_ENV_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label} — {opt.desc}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Access Control */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-slate-300">
            Allowed User IDs <code className="text-indigo-300">DISCORD_ALLOWED_USERS</code>
          </label>
          <input
            type="text"
            value={discord.allowedUsers || ''}
            onChange={(e) => updateDiscord({ allowedUsers: e.target.value })}
            placeholder="123456789012345678, 987654321098765432"
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white placeholder-slate-500"
          />
          <label className="flex items-center gap-2 text-[11px] text-slate-400 pt-0.5 cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(discord.allowAllUsers)}
              onChange={(e) => updateDiscord({ allowAllUsers: e.target.checked })}
              className="accent-indigo-500"
            />
            <span>Allow all users (<code>DISCORD_ALLOW_ALL_USERS=true</code>)</span>
          </label>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-slate-300">
            Allowed Channel IDs <code className="text-indigo-300">DISCORD_ALLOWED_CHANNELS</code>
          </label>
          <input
            type="text"
            value={discord.allowedChannels || ''}
            onChange={(e) => updateDiscord({ allowedChannels: e.target.value })}
            placeholder="Optional comma-separated channel IDs (blank = all)"
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white placeholder-slate-500"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-slate-300">
            Free-Response Channels <code className="text-indigo-300">DISCORD_FREE_RESPONSE_CHANNELS</code>
          </label>
          <input
            type="text"
            value={discord.freeResponseChannels || ''}
            onChange={(e) => updateDiscord({ freeResponseChannels: e.target.value })}
            placeholder="Channel IDs that reply without @mention"
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white placeholder-slate-500"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-slate-300">
            Home Channel ID <code className="text-indigo-300">DISCORD_HOME_CHANNEL</code>
          </label>
          <input
            type="text"
            value={discord.homeChannel || ''}
            onChange={(e) => updateDiscord({ homeChannel: e.target.value })}
            placeholder="Primary channel ID (e.g. 222222222222222222)"
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white placeholder-slate-500"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-slate-300">
            Allowed Role IDs <code className="text-indigo-300">DISCORD_ALLOWED_ROLES</code>
          </label>
          <input
            type="text"
            value={discord.allowedRoles || ''}
            onChange={(e) => updateDiscord({ allowedRoles: e.target.value })}
            placeholder="Optional comma-separated role IDs"
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white placeholder-slate-500"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-300">Application / Client ID</label>
            <input
              type="text"
              value={discord.clientId || ''}
              onChange={(e) => updateDiscord({ clientId: e.target.value })}
              placeholder="For invite URL"
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white placeholder-slate-500"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-300">Command Sync Policy</label>
            <select
              value={discord.commandSyncPolicy || 'safe'}
              onChange={(e) => updateDiscord({ commandSyncPolicy: e.target.value })}
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white"
            >
              <option value="safe">safe (recommended)</option>
              <option value="all">all</option>
              <option value="none">none</option>
            </select>
          </div>
        </div>
      </div>

      {/* Behavior Toggles */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-950/60 border border-slate-800/80 rounded-xl p-3">
        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={discord.requireMention !== false}
            onChange={(e) => updateDiscord({ requireMention: e.target.checked })}
            className="accent-indigo-500"
          />
          <span>Require `@mention`</span>
        </label>
        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={discord.autoThread !== false}
            onChange={(e) => updateDiscord({ autoThread: e.target.checked })}
            className="accent-indigo-500"
          />
          <span>Auto-thread on `@mention`</span>
        </label>
        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={discord.ignoreNoMention !== false}
            onChange={(e) => updateDiscord({ ignoreNoMention: e.target.checked })}
            className="accent-indigo-500"
          />
          <span>Ignore unmentioned msgs</span>
        </label>
      </div>

      {/* Optional Proxy */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
        <div className="space-y-1">
          <label className="text-xs font-semibold text-slate-300">
            HTTP Proxy <code className="text-indigo-300">DISCORD_PROXY</code> (optional)
          </label>
          <input
            type="text"
            value={discord.proxy || ''}
            onChange={(e) => updateDiscord({ proxy: e.target.value })}
            placeholder="http://proxy-host:8080"
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white placeholder-slate-500"
          />
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-4 md:pt-5">
          <button
            type="button"
            onClick={() => void loadFromEnv()}
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingEnv ? 'animate-spin' : ''}`} />
            <span>Load from .env</span>
          </button>
          <button
            type="button"
            onClick={() => void handleWriteDiscordEnv(false)}
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{savingEnv && !recreating ? 'Writing...' : 'Write Discord .env'}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleWriteDiscordEnv(true)}
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${recreating ? 'animate-spin' : ''}`} />
            <span>{recreating ? 'Recreating...' : 'Apply & Recreate Hermes'}</span>
          </button>
        </div>
      </div>

      {/* Channel Webhook & Interactive Markdown Test Notification */}
      <div className="bg-slate-950/60 border border-slate-800/80 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h5 className="text-xs font-bold text-slate-200 flex items-center gap-2">
              <span>Channel Webhook &amp; Markdown Test Notification</span>
              <code className="text-[10px] font-mono text-indigo-300">DISCORD_WEBHOOK_URL</code>
            </h5>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Compose or select a formatted Markdown notification and send it directly to Hermes-Agent&apos;s connected Discord channel.
            </p>
          </div>
          {webhookInEnvMasked && !discord.webhookUrl && (
            <span className="text-[10px] text-emerald-400 font-mono">Saved in .env</span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-center">
          <div className="relative flex items-center">
            <input
              type={showWebhookUrl ? 'text' : 'password'}
              data-testid="hermes-discord-webhook-url"
              aria-label="Discord Channel Webhook URL"
              value={discord.webhookUrl || ''}
              onChange={(e) => updateDiscord({ webhookUrl: e.target.value })}
              placeholder={
                webhookInEnvMasked
                  ? 'Already saved in .env (enter new webhook URL to override)'
                  : 'https://discord.com/api/webhooks/<id>/<token>'
              }
              className="w-full pr-9 pl-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white placeholder-slate-500"
            />
            <button
              type="button"
              onClick={() => setShowWebhookUrl((v) => !v)}
              className="absolute right-2.5 text-slate-400 hover:text-slate-200 cursor-pointer"
              title={showWebhookUrl ? 'Hide webhook URL' : 'Show webhook URL'}
            >
              {showWebhookUrl ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between md:justify-end gap-2">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-900 rounded-lg border border-slate-800">
              {DISCORD_MARKDOWN_TEMPLATES.map((tpl) => {
                const isSelected = activeTemplateId === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    data-testid={`hermes-discord-template-${tpl.id}`}
                    onClick={() => {
                      setActiveTemplateId(tpl.id);
                      setTestMessage(tpl.content);
                    }}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                    }`}
                  >
                    {tpl.label}
                  </button>
                );
              })}
            </div>

            <div className="inline-flex items-center gap-1 p-1 bg-slate-900 rounded-lg border border-slate-800">
              <button
                type="button"
                data-testid="hermes-discord-mode-edit"
                onClick={() => setPreviewMarkdown(false)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  !previewMarkdown
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <FileText className="w-3 h-3" />
                <span>Markdown</span>
              </button>
              <button
                type="button"
                data-testid="hermes-discord-mode-preview"
                onClick={() => setPreviewMarkdown(true)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  previewMarkdown
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Eye className="w-3 h-3" />
                <span>Preview</span>
              </button>
            </div>
          </div>
        </div>

        <div className="space-y-2">
          {previewMarkdown ? (
            <div
              data-testid="hermes-discord-markdown-preview"
              className="w-full min-h-[84px] px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1"
            >
              {renderDiscordMarkdownPreview(testMessage)}
            </div>
          ) : (
            <textarea
              rows={3}
              maxLength={2000}
              data-testid="hermes-discord-test-message"
              aria-label="Discord Webhook Formatted Markdown Notification"
              value={testMessage}
              onChange={(e) => {
                setActiveTemplateId('custom');
                setTestMessage(e.target.value);
              }}
              placeholder="Write a formatted Discord Markdown message (**bold**, *italic*, `code`, > quote)..."
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white placeholder-slate-500 resize-y min-h-[84px]"
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setActiveTemplateId('custom');
                  setPreviewMarkdown(false);
                  setTestMessage((prev) => (prev ? `${prev} **bold**` : '**Bold Heading**'));
                }}
                className="px-2 py-1 rounded-md text-[11px] font-mono bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 cursor-pointer transition-colors"
                title="Insert bold Markdown syntax"
              >
                **Bold**
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTemplateId('custom');
                  setPreviewMarkdown(false);
                  setTestMessage((prev) => (prev ? `${prev}\n> Status note` : '> Status note'));
                }}
                className="px-2 py-1 rounded-md text-[11px] font-mono bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 cursor-pointer transition-colors"
                title="Insert blockquote syntax"
              >
                &gt; Quote
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTemplateId('custom');
                  setPreviewMarkdown(false);
                  setTestMessage((prev) => (prev ? `${prev} \`inline-code\`` : '`inline-code`'));
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-mono bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 cursor-pointer transition-colors"
                title="Insert inline code syntax"
              >
                <Code2 className="w-3 h-3" />
                <span>Code</span>
              </button>
              <span className="text-[11px] font-mono tabular-nums text-slate-500 pl-1">
                {testMessage.length}/2000 chars
              </span>
            </div>

            <button
              type="button"
              data-testid="hermes-discord-test-webhook-btn"
              onClick={() => void handleTestDiscordWebhook()}
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
            >
              <Send className={`w-3.5 h-3.5 ${testingWebhook ? 'animate-pulse' : ''}`} />
              <span>{testingWebhook ? 'Sending...' : 'Send Test Message'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Invite URL & Setup Guide */}
      <div className="border-t border-slate-800 pt-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-300 hover:text-indigo-200 cursor-pointer"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{showGuide ? 'Hide Discord Portal Checklist' : 'Show Discord Portal Checklist & CLI'}</span>
          </button>

          {inviteUrl && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyInvite()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
              >
                {copiedInvite ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copiedInvite ? 'Invite URL Copied' : 'Copy OAuth2 Invite URL'}</span>
              </button>
              <a
                href={inviteUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-indigo-400 hover:text-indigo-300"
              >
                <span>Open</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          )}
        </div>

        {showGuide && (
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5 text-xs text-slate-300 space-y-2">
            <ol className="list-decimal list-inside space-y-1 text-slate-400">
              <li>
                In the Discord Developer Portal under <strong className="text-slate-200">Bot &rarr; Privileged Gateway Intents</strong>, enable{' '}
                <strong className="text-slate-200">Server Members Intent</strong> and <strong className="text-slate-200">Message Content Intent</strong>.
              </li>
              <li>
                Enter your <strong className="text-slate-200">Application / Client ID</strong> above to generate an OAuth2 invite link with{' '}
                <code>bot</code> + <code>applications.commands</code> scopes (View Channels, Send Messages, Threads, Read History, Embed Links).
              </li>
              <li>
                Set <code className="text-indigo-300">DISCORD_BOT_TOKEN</code> and at least one numeric Discord User ID in{' '}
                <code className="text-indigo-300">DISCORD_ALLOWED_USERS</code> (or check Allow All Users), then click{' '}
                <strong className="text-slate-200">Apply &amp; Recreate Hermes</strong>.
              </li>
            </ol>
            <div className="flex items-center gap-2 pt-1 text-[11px] font-mono text-slate-400">
              <Terminal className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span>CLI fallback inside container: hermes gateway setup &amp;&amp; hermes gateway restart</span>
            </div>
            <div className="mt-2 pt-2 border-t border-slate-800 space-y-1 text-[11px] text-slate-400">
              <p className="font-semibold text-amber-300">
                Troubleshooting &ldquo;WARNING gateway.run: No adapter available for discord&rdquo;:
              </p>
              <p>
                1. Verify <code className="text-indigo-300">discord.py</code> and{' '}
                <code className="text-indigo-300">plugins/platforms/discord/plugin.yaml</code> exist in the container (affected v0.15.x builds omit the manifest or messaging extra).
              </p>
              <p>
                2. Confirm <code className="text-indigo-300">DISCORD_BOT_TOKEN</code> is present in{' '}
                <code className="text-indigo-300">/home/hermes-agent/.env</code> (container <code>HERMES_HOME</code>) or{' '}
                <code className="text-indigo-300">.env.hermes</code>, and that <code className="text-indigo-300">config.yaml</code> has no restrictive{' '}
                <code className="text-indigo-300">plugins.enabled</code> whitelist excluding <code>discord</code>.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
