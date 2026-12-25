import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Bot, Clock, Command, Search, Sparkles, X } from 'lucide-react';
import type { AgentId, AgentInfo } from '../types';
import type { MainTab } from '../config/navigation';
import { useModalEscape } from '../utils/useModalEscape';

const RECENT_COMMANDS_STORAGE_KEY = 'clawdock_cmd_palette_recent_v1';
const MAX_RECENT_COMMANDS = 5;

export interface CommandPaletteAction {
  id: string;
  label: string;
  subtitle?: string;
  group: 'Agents' | 'Navigation' | 'Actions';
  keywords?: string;
  shortcut?: string;
  onSelect: () => void;
}

interface CommandPaletteModalProps {
  isOpen: boolean;
  onClose: () => void;
  agents: AgentInfo[];
  selectedAgentId: AgentId;
  onSelectAgent: (agentId: AgentId) => void;
  onNavigateTab: (tab: MainTab) => void;
  extraActions?: CommandPaletteAction[];
}

const NAV_COMMANDS: Array<{ id: MainTab; label: string; subtitle: string; keywords?: string }> = [
  { id: 'dashboard', label: 'Dashboard', subtitle: 'Fleet overview & pre-flight matrix', keywords: 'home metrics' },
  { id: 'fleet', label: 'Fleet Matrix', subtitle: 'Health matrix, drift diffs & bulk actions', keywords: 'overview status' },
  { id: 'gateway', label: 'Gateway', subtitle: 'Gateway modes & routing', keywords: 'port bind onboard' },
  { id: 'config', label: 'Configuration', subtitle: 'Model, channels & native schema editor', keywords: 'settings yaml json toml' },
  { id: 'presets', label: 'Presets', subtitle: 'Reusable model & MoA snapshots', keywords: 'templates' },
  { id: 'memory-backend', label: 'Memory Backend', subtitle: 'Embeddings & vector storage', keywords: 'sqlite chroma redis' },
  { id: 'everos', label: 'EverOS Service', subtitle: 'EverOS knowledge hub & memories', keywords: 'mrag graph topology' },
  { id: 'skills', label: 'Skills Catalog', subtitle: 'Browse & toggle shared skills', keywords: 'plugins tools' },
  { id: 'agent-skills', label: 'Installed Agent Skills', subtitle: 'Manage per-container skill packages', keywords: 'upgrade reinstall' },
  { id: 'mcp', label: 'MCP Servers', subtitle: 'Registry & server toggles', keywords: 'model context protocol' },
  { id: 'docker-paths', label: 'Docker Paths', subtitle: 'Host volume & env bindings', keywords: 'mounts env files' },
  { id: 'docker', label: 'Docker Engine', subtitle: 'Containers, images & cleanup', keywords: 'daemon prune ps' },
  { id: 'console', label: 'Console', subtitle: 'Interactive shell & output', keywords: 'exec cli dry-run' },
  { id: 'agent-logs', label: 'Agent Logs', subtitle: 'Live stream, regex filter & copy tools', keywords: 'sse stdout stderr' },
  { id: 'updates', label: 'Updates', subtitle: 'Verified container release checks', keywords: 'version digest' },
  { id: 'export', label: 'Codebase Export', subtitle: 'Browse & copy generated configs', keywords: 'compose manifest' },
  { id: 'diagnostics', label: 'API Diagnostics', subtitle: 'Backend parity & latency probes', keywords: 'doctor health requests' },
  { id: 'operations', label: 'Operations & Anomalies', subtitle: 'Playbooks, cluster federation, webhooks & historical metrics', keywords: 'ops federation' },
  { id: 'pipelines', label: 'Pipeline Builder', subtitle: 'Visual drag-and-drop MCP agent workflow DAG', keywords: 'dag workflow' },
  { id: 'security', label: 'Security, Vault & RBAC', subtitle: 'Encrypted secrets, accounts, backups & compliance exports', keywords: 'vault audit rbac' },
];

export function fuzzyScoreMatch(rawQuery: string, targetText: string): number {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return 0;
  const target = targetText.toLowerCase();
  if (!target) return -1;

  if (target === query) return 220;
  if (target.startsWith(query)) return 160 - Math.min(40, target.length - query.length);

  const subIdx = target.indexOf(query);
  if (subIdx >= 0) {
    const isWordBoundary = subIdx === 0 || /[\s\-_/:.]/.test(target[subIdx - 1]);
    return (isWordBoundary ? 125 : 95) - Math.min(35, subIdx);
  }

  let qi = 0;
  let score = 0;
  let consecutive = 0;
  let firstMatchIdx = -1;

  for (let ti = 0; ti < target.length && qi < query.length; ti += 1) {
    if (target[ti] === query[qi]) {
      if (firstMatchIdx === -1) firstMatchIdx = ti;
      consecutive += 1;
      const boundary = ti === 0 || /[\s\-_/:.]/.test(target[ti - 1]);
      score += 10 + consecutive * 6 + (boundary ? 8 : 0);
      qi += 1;
    } else {
      consecutive = 0;
    }
  }

  if (qi < query.length) return -1;
  return Math.max(1, score - Math.floor((firstMatchIdx > 0 ? firstMatchIdx : 0) * 0.5));
}

export function scoreCommandPaletteAction(query: string, action: CommandPaletteAction): number {
  const q = query.trim();
  if (!q) return 0;
  const labelScore = fuzzyScoreMatch(q, action.label);
  const subtitleScore = action.subtitle ? fuzzyScoreMatch(q, action.subtitle) : -1;
  const keywordsScore = action.keywords ? fuzzyScoreMatch(q, action.keywords) : -1;
  const groupScore = fuzzyScoreMatch(q, action.group);
  const combinedText = `${action.label} ${action.subtitle || ''} ${action.keywords || ''} ${action.group}`;
  const combinedScore = fuzzyScoreMatch(q, combinedText);

  const best = Math.max(
    labelScore >= 0 ? labelScore + 40 : -1,
    keywordsScore >= 0 ? keywordsScore + 20 : -1,
    subtitleScore >= 0 ? subtitleScore + 10 : -1,
    groupScore,
    combinedScore >= 0 ? Math.floor(combinedScore * 0.7) : -1
  );
  return best;
}

function loadRecentCommandIds(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_COMMANDS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string').slice(0, MAX_RECENT_COMMANDS) : [];
  } catch {
    return [];
  }
}

function saveRecentCommandId(id: string): string[] {
  const prev = loadRecentCommandIds().filter((item) => item !== id);
  const next = [id, ...prev].slice(0, MAX_RECENT_COMMANDS);
  try {
    localStorage.setItem(RECENT_COMMANDS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / sandbox errors
  }
  return next;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  isOpen,
  onClose,
  agents,
  selectedAgentId,
  onSelectAgent,
  onNavigateTab,
  extraActions = [],
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [recentIds, setRecentIds] = useState<string[]>(() => loadRecentCommandIds());
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalEscape(isOpen, onClose, false, dialogRef);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveIndex(0);
      setRecentIds(loadRecentCommandIds());
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [isOpen]);

  const commands = useMemo<CommandPaletteAction[]>(() => {
    const agentItems: CommandPaletteAction[] = agents.map((agent, idx) => ({
      id: `agent-${agent.id}`,
      label: `Switch to ${agent.name}`,
      subtitle: agent.id === selectedAgentId ? 'Currently selected' : `${agent.status} · port ${agent.defaultPort}`,
      group: 'Agents',
      keywords: `${agent.id} ${agent.framework} ${agent.language}`,
      shortcut: idx < 4 ? `⌥${idx + 1}` : undefined,
      onSelect: () => {
        onSelectAgent(agent.id);
        onClose();
      },
    }));

    const navItems: CommandPaletteAction[] = NAV_COMMANDS.map((nav) => ({
      id: `nav-${nav.id}`,
      label: nav.label,
      subtitle: nav.subtitle,
      group: 'Navigation',
      keywords: `${nav.id} ${nav.keywords || ''}`.trim(),
      onSelect: () => {
        onNavigateTab(nav.id);
        onClose();
      },
    }));

    const wrappedExtra = extraActions.map((act) => ({
      ...act,
      onSelect: () => {
        act.onSelect();
        onClose();
      },
    }));

    return [...agentItems, ...wrappedExtra, ...navItems];
  }, [agents, selectedAgentId, onSelectAgent, onNavigateTab, onClose, extraActions]);

  const recentSet = useMemo(() => new Set(recentIds), [recentIds]);

  const filtered = useMemo(() => {
    const q = query.trim();
    if (!q) {
      if (recentIds.length === 0) return commands;
      const byId = new Map(commands.map((cmd) => [cmd.id, cmd]));
      const recentCommands = recentIds
        .map((id) => byId.get(id))
        .filter((cmd): cmd is CommandPaletteAction => Boolean(cmd));
      const remaining = commands.filter((cmd) => !recentSet.has(cmd.id));
      return [...recentCommands, ...remaining];
    }

    return commands
      .map((cmd) => ({ cmd, score: scoreCommandPaletteAction(q, cmd) }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.cmd);
  }, [commands, query, recentIds, recentSet]);

  const executeCommand = (cmd: CommandPaletteAction) => {
    setRecentIds(saveRecentCommandId(cmd.id));
    cmd.onSelect();
  };

  if (!isOpen) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0));
    } else if (e.key === 'Enter' && filtered[activeIndex]) {
      e.preventDefault();
      executeCommand(filtered[activeIndex]);
    }
  };

  const showingRecentHeader = query.trim() === '' && recentIds.some((id) => commands.some((c) => c.id === id));

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      data-testid="command-palette-modal"
      className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-sm flex items-start justify-center pt-[12vh] px-4"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-slate-300/80 dark:border-slate-700/80 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
          <Search className="w-4 h-4 text-slate-600 dark:text-slate-400 shrink-0" />
          <input
            ref={inputRef}
            data-testid="command-palette-input"
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Fuzzy search agents, tabs, lifecycle & dry-run actions..."
            className="flex-1 bg-transparent text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="p-1 rounded-lg text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-2 space-y-1">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-600 dark:text-slate-400">
              No matching commands found.
            </div>
          ) : (
            filtered.map((cmd, idx) => {
              const active = idx === activeIndex;
              const isRecent = showingRecentHeader && recentSet.has(cmd.id);
              return (
                <button
                  key={cmd.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => executeCommand(cmd)}
                  className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-left transition-colors cursor-pointer ${
                    active
                      ? 'bg-indigo-600/25 border border-indigo-400/40 text-slate-900 dark:text-white'
                      : 'border border-transparent text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {isRecent ? (
                      <Clock className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : cmd.group === 'Agents' ? (
                      <Bot className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    ) : cmd.group === 'Actions' ? (
                      <Sparkles className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    ) : (
                      <Command className="w-4 h-4 text-slate-600 dark:text-slate-400 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{cmd.label}</div>
                      {cmd.subtitle && (
                        <div className="text-[10px] text-slate-600 dark:text-slate-400 truncate">{cmd.subtitle}</div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {cmd.shortcut && (
                      <kbd className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-300/70 dark:border-slate-700 text-[9px] font-mono text-slate-600 dark:text-slate-300">
                        {cmd.shortcut}
                      </kbd>
                    )}
                    <span className="text-[9px] font-mono uppercase tracking-wider text-slate-500">
                      {isRecent ? 'Recent' : cmd.group}
                    </span>
                    <ArrowRight className="w-3 h-3 text-slate-500" />
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex items-center justify-between text-[10px] text-slate-500 font-mono">
          <span>↑↓ navigate · Enter run · Esc close</span>
          <span>Ctrl/Cmd + K</span>
        </div>
      </div>
    </div>
  );
};

export default CommandPaletteModal;
