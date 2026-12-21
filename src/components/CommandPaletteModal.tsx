import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Bot, Command, Search, Sparkles, X } from 'lucide-react';
import type { AgentId, AgentInfo } from '../types';
import type { MainTab } from '../config/navigation';
import { useModalEscape } from '../utils/useModalEscape';

export interface CommandPaletteAction {
  id: string;
  label: string;
  subtitle?: string;
  group: 'Agents' | 'Navigation' | 'Actions';
  keywords?: string;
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

const NAV_COMMANDS: Array<{ id: MainTab; label: string; subtitle: string }> = [
  { id: 'dashboard', label: 'Dashboard', subtitle: 'Fleet overview & pre-flight matrix' },
  { id: 'fleet', label: 'Fleet Matrix', subtitle: 'Health matrix, drift diffs & bulk actions' },
  { id: 'gateway', label: 'Gateway', subtitle: 'Gateway modes & routing' },
  { id: 'config', label: 'Configuration', subtitle: 'Model, channels & native schema editor' },
  { id: 'presets', label: 'Presets', subtitle: 'Reusable model & MoA snapshots' },
  { id: 'memory-backend', label: 'Memory Backend', subtitle: 'Embeddings & vector storage' },
  { id: 'everos', label: 'EverOS Service', subtitle: 'EverOS knowledge hub & memories' },
  { id: 'skills', label: 'Skills Catalog', subtitle: 'Browse & toggle shared skills' },
  { id: 'agent-skills', label: 'Installed Agent Skills', subtitle: 'Manage per-container skill packages' },
  { id: 'mcp', label: 'MCP Servers', subtitle: 'Registry & server toggles' },
  { id: 'docker-paths', label: 'Docker Paths', subtitle: 'Host volume & env bindings' },
  { id: 'docker', label: 'Docker Engine', subtitle: 'Containers, images & cleanup' },
  { id: 'console', label: 'Console', subtitle: 'Interactive shell & output' },
  { id: 'agent-logs', label: 'Agent Logs', subtitle: 'Live stream, regex filter & copy tools' },
  { id: 'updates', label: 'Updates', subtitle: 'Verified container release checks' },
  { id: 'export', label: 'Codebase Export', subtitle: 'Browse & copy generated configs' },
  { id: 'diagnostics', label: 'API Diagnostics', subtitle: 'Backend parity & latency probes' },
  { id: 'operations', label: 'Operations & Anomalies', subtitle: 'Playbooks, cluster federation, webhooks & historical metrics' },
  { id: 'pipelines', label: 'Pipeline Builder', subtitle: 'Visual drag-and-drop MCP agent workflow DAG' },
  { id: 'security', label: 'Security, Vault & RBAC', subtitle: 'Encrypted secrets, accounts, backups & compliance exports' },
];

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
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalEscape(isOpen, onClose, false, dialogRef);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [isOpen]);

  const commands = useMemo<CommandPaletteAction[]>(() => {
    const agentItems: CommandPaletteAction[] = agents.map((agent) => ({
      id: `agent-${agent.id}`,
      label: `Switch to ${agent.name}`,
      subtitle: agent.id === selectedAgentId ? 'Currently selected' : `${agent.status} · port ${agent.defaultPort}`,
      group: 'Agents',
      keywords: `${agent.id} ${agent.framework} ${agent.language}`,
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
      keywords: nav.id,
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

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (cmd) =>
        cmd.label.toLowerCase().includes(q) ||
        (cmd.subtitle || '').toLowerCase().includes(q) ||
        (cmd.keywords || '').toLowerCase().includes(q) ||
        cmd.group.toLowerCase().includes(q)
    );
  }, [commands, query]);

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
      filtered[activeIndex].onSelect();
    }
  };

  return (
    <div
      ref={dialogRef}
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
            placeholder="Jump to an agent, tab, or action..."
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
              return (
                <button
                  key={cmd.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={cmd.onSelect}
                  className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-left transition-colors cursor-pointer ${
                    active
                      ? 'bg-indigo-600/25 border border-indigo-400/40 text-slate-900 dark:text-white'
                      : 'border border-transparent text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {cmd.group === 'Agents' ? (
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
                    <span className="text-[9px] font-mono uppercase tracking-wider text-slate-500">
                      {cmd.group}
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
