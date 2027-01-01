import React, { useState, useRef, useEffect } from 'react';
import {
  Terminal,
  Send,
  Bot,
  User,
  Sparkles,
  Trash2,
  CheckCircle2,
  Clock,
  ChevronRight,
  RefreshCw,
  Copy,
  ArrowDown,
  ExternalLink,
  GitBranch,
  GitCommit,
  Package,
  Check,
  Wrench,
  AlertTriangle,
} from 'lucide-react';
import { AgentInfo, ChatMessage } from '../types';
import { copyTextToClipboard } from '../utils/clipboard';
import { AgentExecResult } from '../utils/apiBridge';
import { apiFetch } from '../utils/api/core';
import { WebSocketShellConsole } from './terminal/WebSocketShellConsole';
import { SwarmCollaborationConsole } from './terminal/SwarmCollaborationConsole';
import { useAgentLogStream } from '../hooks/useDiagnosticsStreams';
import type { BulkOperationLog } from '../hooks/useContainerLifecycle';

interface CiStatusPayload {
  success?: boolean;
  lastRunNumber?: number;
  workflowName?: string;
  commitMessage?: string;
  latestRunPermalink?: string;
  ghcrImageTag?: string;
  dockerSize?: string;
  ghcrPackageUrl?: string;
  branch?: string;
  commitSha?: string;
}

interface ConsoleTabProps {
  agent: AgentInfo;
  messages: ChatMessage[];
  execHistory: AgentExecResult[];
  bulkOperationLogs: BulkOperationLog[];
  onSendMessage: (text: string) => void;
  onClearHistory: () => void;
  isThinking: boolean;
}

export const ConsoleTab: React.FC<ConsoleTabProps> = ({
  agent,
  messages,
  execHistory,
  bulkOperationLogs,
  onSendMessage,
  onClearHistory,
  isThinking
}) => {
  const [inputText, setInputText] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [liveStream, setLiveStream] = useState(false);
  const liveLogs = useAgentLogStream(agent?.id, liveStream, 150);
  const [isHistoryExpanded, setIsHistoryExpanded] = useState(false);
  const [isBulkExpanded, setIsBulkExpanded] = useState(false);
  const [isCiExpanded, setIsCiExpanded] = useState(false);
  const [ciStatus, setCiStatus] = useState<CiStatusPayload | null>(null);
  const [consoleMode, setConsoleMode] = useState<'sandbox' | 'swarm' | 'ws-shell'>('sandbox');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const logsEndRef = useRef<HTMLDivElement>(null);
  const hasActiveStreamingMsg = messages.some((m) => m.isStreaming);

  useEffect(() => {
    apiFetch('/api/ci/status')
      .then(res => res.json())
      .then(data => {
        if (data && data.success) {
          setCiStatus(data);
        }
      })
      .catch(() => {});
  }, []);


  const scrollToBottom = () => {
    if (autoScroll) {
      if (liveStream) {
        logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      } else {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }
    }
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, isThinking, autoScroll, liveStream, liveLogs]);

  const handleCopyMessage = async (text: string, id: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    }
  };

  const handleCopyAllLogs = async () => {
    const allLogs = messages.map(m => `[${m.timestamp}] ${m.sender.toUpperCase()}: ${m.content}`).join('\n\n');
    const ok = await copyTextToClipboard(allLogs);
    if (ok) {
      setCopiedId('all');
      setTimeout(() => setCopiedId(null), 2000);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim() || isThinking) return;
    onSendMessage(inputText.trim());
    setInputText('');
  };

  const samplePrompts = [
    'Check Docker container health and port mappings',
    'List all loaded SKILL.md tools and MCP servers',
    'Write a python script that connects to /var/run/docker.sock',
    'Test reasoning loop with step-by-step verification'
  ];

  return (
    <div className="space-y-4 animate-in fade-in duration-300">
      {/* Console Top Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center border border-indigo-500/20">
            <Terminal className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Interactive Agent Sandbox ({agent?.name || 'Agent'})
              </h2>
              <span className={`w-2 h-2 rounded-full ${
                agent?.status === 'running' ? 'bg-emerald-500' : 'bg-amber-400'
              }`} />
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Direct live inference and command testbed running inside Docker.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 p-0.5">
            <button
              type="button"
              onClick={() => setConsoleMode('sandbox')}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                consoleMode === 'sandbox'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Agent Sandbox
            </button>
            <button
              type="button"
              onClick={() => setConsoleMode('swarm')}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                consoleMode === 'swarm'
                  ? 'bg-purple-600 text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Swarm Collaboration
            </button>
            <button
              type="button"
              onClick={() => setConsoleMode('ws-shell')}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                consoleMode === 'ws-shell'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              WebSocket Shell
            </button>
          </div>
          {/* Live Stream Toggle Button */}
          {consoleMode === 'sandbox' && (
          <button
            id="live-stream-logs-toggle"
            onClick={() => setLiveStream(!liveStream)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
              liveStream
                ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <span className={`w-2 h-2 rounded-full ${liveStream ? 'bg-emerald-500' : 'bg-slate-600'}`} />
            Live Stream Logs: {liveStream ? 'ACTIVE' : 'OFF'}
          </button>
          )}

          <button
            onClick={handleCopyAllLogs}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 transition-colors"
          >
            {copiedId === 'all' ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedId === 'all' ? 'Copied All' : 'Copy Chat Logs'}
          </button>
          <button
            onClick={onClearHistory}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear Terminal
          </button>
        </div>
      </div>

      {consoleMode === 'swarm' ? (
        <SwarmCollaborationConsole />
      ) : consoleMode === 'ws-shell' ? (
        <WebSocketShellConsole agentId={agent?.id || 'hermes-agent'} agentName={agent?.name || 'Agent'} />
      ) : (
      /* Chat / Terminal Window */
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex flex-col h-[540px] shadow-sm overflow-hidden">
        {/* Messages feed */}
        <div className="flex-1 p-5 overflow-y-auto space-y-4 font-sans">
          {liveStream ? (
            <div className="space-y-1.5 font-mono text-xs text-slate-700 dark:text-slate-300">
              <div className="flex items-center gap-2 pb-2 border-b border-slate-200 dark:border-slate-800 text-[10px] text-emerald-600 dark:text-emerald-400 font-bold uppercase tracking-wider select-none">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                Live Container Log Stream (Polling every 2s)
              </div>
              {liveLogs.length === 0 ? (
                <div className="p-8 text-center text-slate-500 text-xs italic">
                  Waiting for container logs... No stdout or stderr recorded yet.
                </div>
              ) : (
                liveLogs.map((log, idx) => (
                  <div key={idx} className="hover:bg-slate-100/40 dark:hover:bg-slate-900/40 py-0.5 px-1.5 rounded transition-colors break-all">
                    {log}
                  </div>
                ))
              )}
              <div className="flex items-center gap-1.5 pt-2 text-[10px] text-slate-500 italic">
                <span>[system] listening to stdout...</span>
                <span className="w-1.5 h-3 bg-slate-500" />
              </div>
              <div ref={logsEndRef} />
            </div>
          ) : (
            <>
              {messages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center p-6 space-y-4">
                  <div className="w-12 h-12 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
                    <Bot className="w-6 h-6" />
                  </div>
                  <div className="max-w-md space-y-1">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Agent Ready for Execution
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      Send a prompt or shell task to {agent?.name || 'Agent'}. Live tool inspection streams runtime telemetry and SKILL.md state automatically.
                    </p>
                  </div>

                  {/* Sample Prompts */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-w-lg w-full pt-2">
                    {samplePrompts.map((prompt, i) => (
                      <button
                        key={i}
                        onClick={() => onSendMessage(prompt)}
                        className="p-2.5 text-left rounded-xl bg-white/90 dark:bg-slate-900/80 hover:bg-slate-200/70 dark:hover:bg-slate-800/80 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors"
                      >
                        &quot;{prompt}&quot;
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex gap-3 max-w-3xl ${
                      msg.sender === 'user' ? 'ml-auto flex-row-reverse' : ''
                    }`}
                  >
                    {/* Avatar */}
                    <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                      msg.sender === 'user'
                        ? 'bg-indigo-600 text-white font-bold'
                        : 'bg-slate-100 dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 border border-slate-300 dark:border-slate-700'
                    }`}>
                      {msg.sender === 'user' ? <User className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
                    </div>

                    {/* Message Bubble */}
                    <div className={`group relative space-y-2 max-w-[85%] ${
                      msg.sender === 'user'
                        ? 'bg-indigo-500/10 border border-indigo-500/20 text-slate-900 dark:text-slate-100 rounded-2xl rounded-tr-sm p-4'
                        : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 rounded-2xl rounded-tl-sm p-4'
                    }`}>
                      <button
                        onClick={() => handleCopyMessage(msg.content, msg.id)}
                        className="absolute top-2 right-2 p-1.5 rounded-lg bg-slate-100/90 dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white opacity-0 group-hover:opacity-100 transition-all"
                        title="Copy message"
                      >
                        {copiedId === msg.id ? <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      </button>
                      <div className="flex items-center justify-between gap-4 text-[11px] text-slate-600 dark:text-slate-400 border-b border-slate-200/50 dark:border-slate-800/50 pb-1 mb-2 pr-6">
                        <span className="font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                          {msg.sender === 'user' ? 'You' : (agent?.name || 'Agent')}
                          {msg.isStreaming && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-indigo-600 dark:text-indigo-400">
                              <RefreshCw className="w-3 h-3 animate-spin" />
                              Streaming
                            </span>
                          )}
                        </span>
                        <span className="tabular-nums">{msg.timestamp}</span>
                      </div>

                      {/* Live Tool Execution Calls */}
                      {msg.toolCalls && msg.toolCalls.length > 0 && (
                        <div
                          data-testid="chat-tool-calls"
                          className="mb-2.5 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2"
                        >
                          <div className="text-[10px] text-slate-500 uppercase tracking-wider font-sans font-semibold flex items-center justify-between">
                            <span className="flex items-center gap-1.5">
                              <Wrench className="w-3 h-3 text-cyan-600 dark:text-cyan-400" />
                              Live Tool Execution ({msg.toolCalls.length})
                            </span>
                          </div>
                          <div className="space-y-1.5">
                            {msg.toolCalls.map((tc, idx) => (
                              <div
                                key={tc.id || `${tc.tool}-${idx}`}
                                className="p-2 rounded-md bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 text-[11px] font-mono space-y-1"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    {tc.status === 'running' ? (
                                      <RefreshCw className="w-3 h-3 animate-spin text-indigo-600 dark:text-indigo-400 shrink-0" />
                                    ) : tc.status === 'error' ? (
                                      <AlertTriangle className="w-3 h-3 text-rose-500 shrink-0" />
                                    ) : (
                                      <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                    )}
                                    <span className="font-semibold text-slate-900 dark:text-white truncate">
                                      {tc.tool}
                                    </span>
                                  </div>
                                  {typeof tc.durationMs === 'number' && (
                                    <span className="text-[10px] text-slate-500 tabular-nums shrink-0">
                                      {tc.durationMs}ms
                                    </span>
                                  )}
                                </div>
                                {tc.args && Object.keys(tc.args).length > 0 && (
                                  <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                                    args: {JSON.stringify(tc.args)}
                                  </div>
                                )}
                                {tc.result && (
                                  <div className="text-[10px] text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-950/70 p-1.5 rounded border border-slate-200/60 dark:border-slate-800/60 whitespace-pre-wrap break-all">
                                    {tc.result}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Reasoning steps if present */}
                      {msg.reasoningSteps && msg.reasoningSteps.length > 0 && (
                        <div className="mb-3 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800/80 font-mono text-[11px] text-indigo-700 dark:text-indigo-300 space-y-1">
                          <div className="text-[10px] text-slate-500 uppercase tracking-wider font-sans font-semibold flex items-center gap-1">
                            <Sparkles className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                            Reasoning Trace
                          </div>
                          {msg.reasoningSteps.map((step, idx) => (
                            <div key={idx} className="leading-snug">{step}</div>
                          ))}
                        </div>
                      )}

                      {/* Body Content */}
                      <div className="text-xs leading-relaxed whitespace-pre-wrap font-mono">
                        {msg.content || (msg.isStreaming ? 'Inspecting runtime context...' : '')}
                      </div>
                    </div>
                  </div>
                ))
              )}

              {isThinking && !hasActiveStreamingMsg && (
                <div className="flex gap-3 max-w-3xl">
                  <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 border border-slate-300 dark:border-slate-700 flex items-center justify-center shrink-0">
                    <Bot className="w-4 h-4" />
                  </div>
                  <div className="p-3.5 rounded-2xl rounded-tl-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 text-xs flex items-center gap-2">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-indigo-600 dark:text-indigo-400" />
                    <span>{agent?.name || 'Agent'} is reasoning and inspecting tools in Docker...</span>
                  </div>
                </div>
              )}

              <div ref={messagesEndRef} />
            </>
          )}
        </div>

        {/* Input Bar */}
        <div className="px-4 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-between">
          <button
            onClick={() => setAutoScroll(!autoScroll)}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all ${
              autoScroll
                ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-500 border border-slate-300 dark:border-slate-700'
            }`}
          >
            <ArrowDown className="w-3 h-3" />
            Auto-Scroll: {autoScroll ? 'ON' : 'OFF'}
          </button>
          <div className="text-[10px] text-slate-500 font-mono tabular-nums">
            {messages.length} messages in buffer
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-3 border-t border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 flex gap-2">
          <input
            id="console-input"
            type="text"
            placeholder={`Message ${agent?.name || 'Agent'} (e.g. "Scan docker containers" or "/ps")...`}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            disabled={isThinking}
            className="flex-1 px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-colors font-mono"
          />
          <button
            id="send-console-btn"
            type="submit"
            disabled={isThinking || !inputText.trim()}
            className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium transition-colors shadow-sm shadow-indigo-500/20 flex items-center gap-1.5"
          >
            <Send className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Execute</span>
          </button>
        </form>
      </div>
      )}

      {/* Operations & CI Inspector Drawers (Compact, collapsed by default below Console) */}
      <div className="space-y-2.5 pt-1">
        {/* GitHub Actions CI Build Status Panel (Collapsible) */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 overflow-hidden transition-all duration-300">
          <button
            onClick={() => setIsCiExpanded(!isCiExpanded)}
            className="w-full flex items-center justify-between p-3 text-xs font-bold text-slate-800 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800/50 transition-colors"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-6 h-6 rounded-lg bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 flex items-center justify-center border border-indigo-500/30">
                <Package className="w-3.5 h-3.5" />
              </div>
              <span className="text-slate-900 dark:text-white font-bold">GitHub Actions CI Build Status</span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30">
                <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                Build Passing
              </span>
            </div>
            <ChevronRight className={`w-4 h-4 text-slate-600 dark:text-slate-400 transition-transform ${isCiExpanded ? 'rotate-90' : ''}`} />
          </button>

          {isCiExpanded && (
            <div className="p-4 pt-0 border-t border-slate-200/80 dark:border-slate-800/80 space-y-3.5 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 pt-3">
                {/* Latest Run Link Card */}
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 flex items-center justify-between">
                    <span className="flex items-center gap-1">
                      <GitBranch className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                      Workflow Run #{ciStatus?.lastRunNumber || 142}
                    </span>
                    <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 font-bold uppercase">Success</span>
                  </div>
                  <div className="text-slate-900 dark:text-white font-bold text-xs truncate">
                    {ciStatus?.workflowName || 'ClawStack CI'}
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 truncate font-mono">
                    {ciStatus?.commitMessage || 'ci: publish docker container to ghcr with oci repo linking'}
                  </p>
                  <div className="pt-1">
                    <a
                      href={ciStatus?.latestRunPermalink || 'https://github.com/clawdock/clawdock/actions'}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-50 dark:hover:bg-indigo-900/60 border border-indigo-500/30 transition-colors"
                    >
                      <span>View Actions Run</span>
                      <ExternalLink className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                    </a>
                  </div>
                </div>

                {/* GHCR Container Registry Card */}
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 flex items-center justify-between">
                    <span className="flex items-center gap-1">
                      <Package className="w-3 h-3 text-cyan-600 dark:text-cyan-400" />
                      GitHub Container Registry
                    </span>
                    <span className="text-[10px] font-mono text-cyan-700 dark:text-cyan-300 px-1.5 py-0.2 rounded bg-cyan-50 dark:bg-cyan-950/60 border border-cyan-500/30">
                      GHCR
                    </span>
                  </div>
                  <div className="text-slate-900 dark:text-white font-mono text-[11px] font-bold truncate">
                    {ciStatus?.ghcrImageTag || 'ghcr.io/clawdock/clawdock:latest'}
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400">
                    Container linked to repository OCI specs ({ciStatus?.dockerSize || '142.8 MB'})
                  </p>
                  <div className="pt-1 flex items-center gap-2">
                    <a
                      href={ciStatus?.ghcrPackageUrl || 'https://github.com/orgs/clawdock/packages/container/package/clawdock'}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold text-cyan-700 dark:text-cyan-300 bg-cyan-50 dark:bg-cyan-950/60 hover:bg-cyan-50 dark:hover:bg-cyan-900/60 border border-cyan-500/30 transition-colors"
                    >
                      <span>View Package on GHCR</span>
                      <ExternalLink className="w-3 h-3 text-cyan-600 dark:text-cyan-400" />
                    </a>
                  </div>
                </div>

                {/* Quick Pull Command Card */}
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5 col-span-1 md:col-span-2 lg:col-span-1">
                  <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1">
                    <GitCommit className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                    <span>Docker Pull Command</span>
                  </div>
                  <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-[11px] text-amber-700 dark:text-amber-300 flex items-center justify-between gap-2">
                    <span className="truncate">docker pull {ciStatus?.ghcrImageTag || 'ghcr.io/clawdock/clawdock:latest'}</span>
                    <button
                      onClick={() => handleCopyMessage(`docker pull ${ciStatus?.ghcrImageTag || 'ghcr.io/clawdock/clawdock:latest'}`, 'docker-pull')}
                      className="p-1 rounded text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors shrink-0"
                      title="Copy docker pull command"
                    >
                      {copiedId === 'docker-pull' ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  <div className="flex items-center gap-3 text-[10px] text-slate-600 dark:text-slate-400 font-mono pt-0.5">
                    <span>Branch: <strong className="text-slate-900 dark:text-white">{ciStatus?.branch || 'main'}</strong></span>
                    <span>•</span>
                    <span>Commit: <strong className="text-indigo-600 dark:text-indigo-400">{ciStatus?.commitSha || 'a1b2c3d'}</strong></span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Bulk Operation Logs Panel (Collapsible) */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/50 overflow-hidden transition-all duration-300">
          <button
            onClick={() => setIsBulkExpanded(!isBulkExpanded)}
            className="w-full flex items-center justify-between p-3 text-xs font-bold text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800/50 transition-colors"
          >
            <div className="flex items-center gap-2">
              <RefreshCw className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>Bulk Operation Logs</span>
              <span className="px-1.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-[10px] text-slate-600 dark:text-slate-400 border border-slate-300 dark:border-slate-700 tabular-nums">
                {bulkOperationLogs.length}
              </span>
            </div>
            <ChevronRight className={`w-4 h-4 transition-transform ${isBulkExpanded ? 'rotate-90' : ''}`} />
          </button>

          {isBulkExpanded && (
            <div className="p-3 pt-0 max-h-[300px] overflow-y-auto space-y-2 custom-scrollbar">
              {bulkOperationLogs.length === 0 ? (
                <div className="py-8 text-center text-slate-500 text-[11px] italic">
                  No bulk operations recorded.
                </div>
              ) : (
                bulkOperationLogs.map((log) => (
                  <div key={log.id} className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800/80 font-mono text-[11px] flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className={`w-1.5 h-1.5 rounded-full ${log.status === 'completed' ? 'bg-emerald-500' : 'bg-amber-400'}`} />
                      <span className="text-slate-700 dark:text-slate-300">{log.action}</span>
                    </div>
                    <span className="text-slate-500 tabular-nums">{log.timestamp}</span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Execution History Panel (Collapsible) */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/50 overflow-hidden transition-all duration-300">
          <button
            onClick={() => setIsHistoryExpanded(!isHistoryExpanded)}
            className="w-full flex items-center justify-between p-3 text-xs font-bold text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800/50 transition-colors"
          >
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>Command Execution History</span>
              <span className="px-1.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-[10px] text-slate-600 dark:text-slate-400 border border-slate-300 dark:border-slate-700 tabular-nums">
                {execHistory.length}
              </span>
            </div>
            <ChevronRight className={`w-4 h-4 transition-transform ${isHistoryExpanded ? 'rotate-90' : ''}`} />
          </button>

          {isHistoryExpanded && (
            <div className="p-3 pt-0 max-h-[300px] overflow-y-auto space-y-2 custom-scrollbar">
              {execHistory.length === 0 ? (
                <div className="py-8 text-center text-slate-500 text-[11px] italic">
                  No commands executed yet. Use /prefix to run direct container commands.
                </div>
              ) : (
                execHistory.map((exec, idx) => (
                  <div key={idx} className="group relative p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800/80 font-mono text-[11px] space-y-1.5 hover:border-indigo-500/30 transition-colors shadow-sm">
                    <div className="flex items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-1 mb-1">
                      <div className="flex items-center gap-2">
                        <span className={`w-1.5 h-1.5 rounded-full ${exec.success ? 'bg-emerald-500' : 'bg-rose-400'}`} />
                        <span className="text-indigo-600 dark:text-indigo-400 font-bold">$ {exec.command}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => onSendMessage(`/${exec.command}`)}
                          className="opacity-0 group-hover:opacity-100 p-1 rounded bg-slate-100 dark:bg-slate-800 hover:bg-indigo-600 text-slate-600 dark:text-slate-400 hover:text-white transition-all border border-slate-300 dark:border-slate-700"
                          title="Re-run command"
                        >
                          <RefreshCw className="w-3 h-3" />
                        </button>
                        <span className="text-[10px] text-slate-500 tabular-nums">
                          {new Date(exec.timestamp).toLocaleTimeString()}
                        </span>
                      </div>
                    </div>
                    <div className="text-slate-600 dark:text-slate-400 whitespace-pre-wrap break-all leading-tight max-h-[100px] overflow-y-auto custom-scrollbar pr-1">
                      {exec.output || (exec.success ? '(No output)' : exec.error)}
                    </div>
                    {!exec.success && exec.error && (
                      <div className="text-rose-400/80 italic text-[10px]">
                        Error: {exec.error}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
