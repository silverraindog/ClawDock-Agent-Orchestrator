import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Check,
  Code2,
  Eye,
  EyeOff,
  FileText,
  Send,
} from 'lucide-react';
import { AgentId } from '../types';
import {
  checkDiscordWebhookHandshake,
  type DiscordWebhookLivenessState,
} from '../utils/apiBridge';
import { DiscordWebhookStatusBadge } from './DiscordWebhookStatusBadge';
import { apiFetch } from '../utils/api/core';

const CLIENT_DISCORD_WEBHOOK_RE =
  /^https:\/\/(discord\.com|ptb\.discord\.com|canary\.discord\.com|discordapp\.com)\/api\/(?:v\d{1,2}\/)?webhooks\/\d{15,22}\/[A-Za-z0-9._-]{20,120}\/?$/i;
const HANDSHAKE_REFRESH_INTERVAL_MS = 30_000;

function isWebhookPlaceholder(raw: string): boolean {
  const trimmed = raw.trim();
  return (
    !trimmed ||
    trimmed === '••••••••' ||
    trimmed.startsWith('env:') ||
    (trimmed.startsWith('${') && trimmed.endsWith('}'))
  );
}

interface HandshakeSnapshot {
  state: DiscordWebhookLivenessState;
  latencyMs: number | null;
  webhookName: string | null;
  maskedTarget: string | null;
  message: string | null;
  checkedAtLabel: string | null;
  configured: boolean;
}

export interface DiscordWebhookTestCardProps {
  agentId: AgentId;
  agentLabel: string;
  webhookUrl: string;
  onChangeWebhookUrl: (nextUrl: string) => void;
  savedInEnvMasked?: boolean;
  disabled?: boolean;
  testIdPrefix?: string;
  onResult?: (type: 'success' | 'error', message: string) => void;
}

const DISCORD_MARKDOWN_TEMPLATES: Array<{ id: string; label: string; content: string }> = [
  {
    id: 'status',
    label: 'Status Ping',
    content: [
      '**Agent Status Report**',
      '> Container gateway is active and ready to receive prompts.',
      '- Channel: *Discord Notification Webhook*',
      '- Health: `online`',
    ].join('\n'),
  },
  {
    id: 'deploy',
    label: 'Deploy Notice',
    content: [
      '### Deployment Verified',
      '- **Orchestrator**: `ClawDock`',
      '- **Channel**: Discord Notification Webhook',
      '- **Result**: *Healthy & Connected*',
      '> Ready for incoming messages and commands',
    ].join('\n'),
  },
  {
    id: 'alert',
    label: 'JSON Telemetry',
    content: [
      '**Diagnostic Telemetry Ping**',
      '> Structured Markdown payload verification:',
      '```json',
      '{"status": "running", "discord": "ok", "webhook": "verified"}',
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
        <strong key={key++} className="font-semibold text-slate-900 dark:text-white">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      tokens.push(
        <code key={key++} className="px-1 py-0.5 rounded bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 font-mono text-[11px]">
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      tokens.push(
        <em key={key++} className="italic text-slate-800 dark:text-slate-200">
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

export function renderDiscordMarkdownPreview(markdown: string): React.ReactNode {
  const lines = markdown.split(/\r?\n/);
  const nodes: React.ReactNode[] = [];
  let inCodeBlock = false;
  let codeLines: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      if (inCodeBlock) {
        nodes.push(
          <pre key={`code-${i}`} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5 text-[11px] font-mono text-emerald-700 dark:text-emerald-300 overflow-x-auto my-1">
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
        <div key={i} className="text-xs font-bold text-slate-900 dark:text-white mt-0.5">
          {renderInlineMarkdown(line.replace(/^#{1,3}\s+/, ''))}
        </div>
      );
    } else if (/^>\s?/.test(line)) {
      nodes.push(
        <div key={i} className="pl-2.5 py-0.5 bg-white/90 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-800/80 rounded-md text-xs text-slate-700 dark:text-slate-300">
          {renderInlineMarkdown(line.replace(/^>\s?/, ''))}
        </div>
      );
    } else if (/^[-*]\s+/.test(line)) {
      nodes.push(
        <div key={i} className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 pl-1">
          <span className="text-indigo-600 dark:text-indigo-400 select-none">•</span>
          <span>{renderInlineMarkdown(line.replace(/^[-*]\s+/, ''))}</span>
        </div>
      );
    } else if (line.trim() === '') {
      nodes.push(<div key={i} className="h-1.5" />);
    } else {
      nodes.push(
        <div key={i} className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
          {renderInlineMarkdown(line)}
        </div>
      );
    }
  }

  if (inCodeBlock && codeLines.length > 0) {
    nodes.push(
      <pre key="code-tail" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5 text-[11px] font-mono text-emerald-700 dark:text-emerald-300 overflow-x-auto my-1">
        {codeLines.join('\n')}
      </pre>
    );
  }

  return nodes.length > 0 ? nodes : (
    <span className="text-xs text-slate-500">Enter a formatted Markdown notification message to preview.</span>
  );
}

export const DiscordWebhookTestCard: React.FC<DiscordWebhookTestCardProps> = ({
  agentId,
  agentLabel,
  webhookUrl,
  onChangeWebhookUrl,
  savedInEnvMasked = false,
  disabled = false,
  testIdPrefix,
  onResult,
}) => {
  const prefix = testIdPrefix || `${agentId}-discord`;
  const [showWebhookUrl, setShowWebhookUrl] = useState(false);
  const [activeTemplateId, setActiveTemplateId] = useState<string>('status');
  const [testMessage, setTestMessage] = useState<string>(() =>
    [
      `**${agentLabel} Status Report**`,
      '> Container gateway is active and ready to receive prompts.',
      `- Agent: \`${agentId}\``,
      '- Delivery: *Discord Channel Webhook*',
    ].join('\n')
  );
  const [previewMarkdown, setPreviewMarkdown] = useState(false);
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string; sentAt: string } | null>(null);
  const [handshake, setHandshake] = useState<HandshakeSnapshot>({
    state: 'unconfigured',
    latencyMs: null,
    webhookName: null,
    maskedTarget: null,
    message: null,
    checkedAtLabel: null,
    configured: Boolean(savedInEnvMasked || (webhookUrl || '').trim()),
  });

  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const hasMountedForTargetRef = useRef<string | null>(null);

  const runHandshakeCheck = useCallback(
    async (targetUrlOverride?: string, options?: { silent?: boolean }) => {
      const candidateUrl = (targetUrlOverride ?? webhookUrl ?? '').trim();
      const seq = ++requestSeqRef.current;
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      if (!options?.silent) {
        setHandshake((prev) => ({
          ...prev,
          state: 'checking',
        }));
      }

      try {
        const result = await checkDiscordWebhookHandshake(agentId, candidateUrl, controller.signal);
        if (seq !== requestSeqRef.current) return;
        setHandshake({
          state: result.state,
          latencyMs: result.latencyMs,
          webhookName: result.webhookName,
          maskedTarget: result.maskedTarget,
          message: result.message || result.error || null,
          checkedAtLabel: new Date(result.checkedAt).toLocaleTimeString(),
          configured: result.configured,
        });
      } catch (err: any) {
        if (err?.name === 'AbortError' || seq !== requestSeqRef.current) return;
        setHandshake((prev) => ({
          ...prev,
          state: 'unreachable',
          latencyMs: null,
          message: 'Could not reach the backend webhook handshake endpoint.',
          checkedAtLabel: new Date().toLocaleTimeString(),
        }));
      }
    },
    [agentId, webhookUrl]
  );

  useEffect(() => {
    const trimmed = (webhookUrl || '').trim();
    const isPlaceholder = isWebhookPlaceholder(trimmed);
    const agentKey = `${agentId}:${savedInEnvMasked ? '1' : '0'}`;
    const isInitialForAgent = hasMountedForTargetRef.current !== agentKey;
    hasMountedForTargetRef.current = agentKey;

    if (!isPlaceholder && !CLIENT_DISCORD_WEBHOOK_RE.test(trimmed)) {
      const timerId = window.setTimeout(() => {
        abortControllerRef.current?.abort();
        requestSeqRef.current += 1;
        setHandshake({
          state: 'invalid',
          latencyMs: null,
          webhookName: null,
          maskedTarget: null,
          message: 'Expected https://discord.com/api/webhooks/<id>/<token>.',
          checkedAtLabel: new Date().toLocaleTimeString(),
          configured: true,
        });
      }, 450);
      return () => window.clearTimeout(timerId);
    }

    const delayMs = isInitialForAgent ? 0 : 600;
    const timerId = window.setTimeout(() => {
      void runHandshakeCheck(trimmed, { silent: isInitialForAgent && !savedInEnvMasked && isPlaceholder });
    }, delayMs);

    return () => window.clearTimeout(timerId);
  }, [agentId, savedInEnvMasked, webhookUrl, runHandshakeCheck]);

  useEffect(() => {
    if (!handshake.configured || handshake.state === 'invalid' || handshake.state === 'unconfigured') {
      return;
    }
    const intervalId = window.setInterval(() => {
      void runHandshakeCheck(webhookUrl, { silent: true });
    }, HANDSHAKE_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(intervalId);
  }, [handshake.configured, handshake.state, webhookUrl, runHandshakeCheck]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const handleSelectTemplate = (tpl: { id: string; label: string; content: string }) => {
    setActiveTemplateId(tpl.id);
    setTestMessage(
      tpl.content
        .replace('**Agent Status Report**', `**${agentLabel} Status Report**`)
        .replace('{"status": "running"', `{"agent": "${agentId}", "status": "running"`)
    );
  };

  const handleSendTest = async () => {
    setSending(true);
    setFeedback(null);
    const startedAt = Date.now();
    try {
      const res = await apiFetch(`/api/agents/${encodeURIComponent(agentId)}/discord/test-webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          webhookUrl: (webhookUrl || '').trim(),
          message: testMessage.trim(),
        }),
      });
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      const ct = res.headers.get('content-type') || '';
      const data = ct.includes('application/json') ? await res.json().catch(() => ({})) : {};
      if (!res.ok || !data?.success) {
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          setHandshake((prev) => ({
            ...prev,
            state: 'unauthorized',
            latencyMs: elapsedMs,
            message: data?.error || 'Discord rejected the webhook token.',
            checkedAtLabel: new Date().toLocaleTimeString(),
            configured: true,
          }));
        }
        throw new Error(
          data?.error || data?.detail || `Discord webhook test failed (HTTP ${res.status}).`
        );
      }

      const nowLabel = new Date().toLocaleTimeString();
      setHandshake((prev) => ({
        ...prev,
        state: 'live',
        latencyMs: elapsedMs,
        maskedTarget: typeof data.maskedTarget === 'string' ? data.maskedTarget : prev.maskedTarget,
        message: 'Discord webhook handshake verified via test delivery.',
        checkedAtLabel: nowLabel,
        configured: true,
      }));

      const okMsg = `${data.message || 'Test message sent to Discord channel webhook.'}${
        data.maskedTarget ? ` (${data.maskedTarget})` : ''
      }${data.messageId ? ` · Message ID: ${data.messageId}` : ''}`;
      setFeedback({ ok: true, text: okMsg, sentAt: nowLabel });
      onResult?.('success', okMsg);
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : 'Failed to send test message to Discord webhook.';
      setFeedback({ ok: false, text: errMsg, sentAt: new Date().toLocaleTimeString() });
      onResult?.('error', errMsg);
    } finally {
      setSending(false);
    }
  };

  const isCheckingHandshake = handshake.state === 'checking';
  const isBusy = disabled || sending;

  return (
    <div
      data-testid={`${prefix}-webhook-card`}
      className="bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/80 rounded-xl p-4 space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h5 className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2">
            <span>Channel Webhook &amp; Markdown Test Notification</span>
            <code className="text-[10px] font-mono text-indigo-700 dark:text-indigo-300">DISCORD_WEBHOOK_URL</code>
          </h5>
          <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
            Compose or pick a formatted Markdown notification and send a test ping to {agentLabel}&apos;s connected Discord channel.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {savedInEnvMasked && !webhookUrl && (
            <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-mono">Saved in .env</span>
          )}
          <DiscordWebhookStatusBadge
            state={handshake.state}
            latencyMs={handshake.latencyMs}
            webhookName={handshake.webhookName}
            lastCheckedLabel={handshake.checkedAtLabel}
            disabled={disabled}
            testId={`${prefix}-webhook-status-badge`}
            onRefresh={() => void runHandshakeCheck()}
          />
        </div>
      </div>

      {handshake.message && handshake.state !== 'unconfigured' && (
        <div
          data-testid={`${prefix}-webhook-handshake-detail`}
          className={`flex flex-wrap items-center justify-between gap-2 text-[11px] px-2.5 py-1.5 rounded-lg border ${
            handshake.state === 'live'
              ? 'bg-emerald-50 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800/40 text-emerald-200/90'
              : handshake.state === 'checking'
              ? 'bg-indigo-50 dark:bg-indigo-950/25 border-indigo-200 dark:border-indigo-800/40 text-indigo-200/90'
              : handshake.state === 'invalid' || handshake.state === 'degraded'
              ? 'bg-amber-50 dark:bg-amber-950/25 border-amber-200 dark:border-amber-800/40 text-amber-200/90'
              : 'bg-rose-50 dark:bg-rose-950/25 border-rose-200 dark:border-rose-800/40 text-rose-200/90'
          }`}
        >
          <span className="truncate">
            {handshake.message}
            {handshake.maskedTarget ? ` (${handshake.maskedTarget})` : ''}
          </span>
          {handshake.checkedAtLabel && (
            <span className="text-[10px] font-mono tabular-nums opacity-70 shrink-0">
              {handshake.checkedAtLabel}
            </span>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-center">
        <div className="relative flex items-center">
          <input
            type={showWebhookUrl ? 'text' : 'password'}
            data-testid={`${prefix}-webhook-url`}
            aria-label="Discord Channel Webhook URL"
            value={webhookUrl || ''}
            onChange={(e) => onChangeWebhookUrl(e.target.value)}
            placeholder={
              savedInEnvMasked
                ? 'Already saved in .env (enter new webhook URL to override)'
                : 'https://discord.com/api/webhooks/<id>/<token>'
            }
            className="w-full pr-9 pl-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <button
            type="button"
            onClick={() => setShowWebhookUrl((v) => !v)}
            className="absolute right-2.5 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            title={showWebhookUrl ? 'Hide webhook URL' : 'Show webhook URL'}
          >
            {showWebhookUrl ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between md:justify-end gap-2">
          <div className="inline-flex items-center gap-1 p-1 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800">
            {DISCORD_MARKDOWN_TEMPLATES.map((tpl) => {
              const isSelected = activeTemplateId === tpl.id;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  data-testid={`${prefix}-template-${tpl.id}`}
                  onClick={() => handleSelectTemplate(tpl)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                  }`}
                >
                  {tpl.label}
                </button>
              );
            })}
          </div>

          <div className="inline-flex items-center gap-1 p-1 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              data-testid={`${prefix}-mode-edit`}
              onClick={() => setPreviewMarkdown(false)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                !previewMarkdown
                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <FileText className="w-3 h-3" />
              <span>Markdown</span>
            </button>
            <button
              type="button"
              data-testid={`${prefix}-mode-preview`}
              onClick={() => setPreviewMarkdown(true)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                previewMarkdown
                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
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
            data-testid={`${prefix}-markdown-preview`}
            className="w-full min-h-[84px] px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1"
          >
            {renderDiscordMarkdownPreview(testMessage)}
          </div>
        ) : (
          <textarea
            rows={3}
            maxLength={2000}
            data-testid={`${prefix}-test-message`}
            aria-label="Discord Webhook Formatted Markdown Notification"
            value={testMessage}
            onChange={(e) => {
              setActiveTemplateId('custom');
              setTestMessage(e.target.value);
            }}
            placeholder="Write a formatted Discord Markdown message (**bold**, *italic*, `code`, > quote)..."
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 resize-y min-h-[84px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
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
              className="px-2 py-1 rounded-md text-[11px] font-mono bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 cursor-pointer transition-colors"
              title="Insert bold Markdown syntax"
            >
              **Bold**
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTemplateId('custom');
                setPreviewMarkdown(false);
                setTestMessage((prev) => (prev ? `${prev} *italic*` : '*Italic emphasis*'));
              }}
              className="px-2 py-1 rounded-md text-[11px] font-mono bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 cursor-pointer transition-colors"
              title="Insert italic Markdown syntax"
            >
              *Italic*
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTemplateId('custom');
                setPreviewMarkdown(false);
                setTestMessage((prev) => (prev ? `${prev}\n> Status note` : '> Status note'));
              }}
              className="px-2 py-1 rounded-md text-[11px] font-mono bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 cursor-pointer transition-colors"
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
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-mono bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 cursor-pointer transition-colors"
              title="Insert inline code syntax"
            >
              <Code2 className="w-3 h-3" />
              <span>Code</span>
            </button>
            <span className="text-[11px] font-mono tabular-nums text-slate-500 pl-1">
              {testMessage.length}/2000 chars
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid={`${prefix}-check-handshake-btn`}
              onClick={() => void runHandshakeCheck()}
              disabled={disabled || isCheckingHandshake}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300/80 dark:border-slate-700/80 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/70"
            >
              <Activity className={`w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 ${isCheckingHandshake ? 'animate-pulse' : ''}`} />
              <span>{isCheckingHandshake ? 'Checking...' : 'Check Handshake'}</span>
            </button>

            <button
              type="button"
              data-testid={`${prefix}-test-webhook-btn`}
              onClick={() => void handleSendTest()}
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
            >
              <Send className={`w-3.5 h-3.5 ${sending ? 'animate-pulse' : ''}`} />
              <span>{sending ? 'Sending...' : 'Send Test Message'}</span>
            </button>
          </div>
        </div>
      </div>

      {feedback && (
        <div
          role={feedback.ok ? 'status' : 'alert'}
          data-testid={`${prefix}-test-feedback`}
          className={`flex items-center justify-between gap-2 text-xs p-2.5 rounded-lg border ${
            feedback.ok
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-700/50 text-emerald-800 dark:text-emerald-200'
              : 'bg-rose-50 dark:bg-rose-950/40 border-rose-700/50 text-rose-800 dark:text-rose-200'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {feedback.ok ? (
              <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
            )}
            <span className="truncate">{feedback.text}</span>
          </div>
          <span className="text-[10px] font-mono tabular-nums opacity-75 shrink-0">
            {feedback.sentAt}
          </span>
        </div>
      )}
    </div>
  );
};

export default DiscordWebhookTestCard;
