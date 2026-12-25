import React, { useMemo, useState } from 'react';
import {
  ArrowUpCircle,
  Boxes,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileCode2,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  Search,
  Terminal,
  Trash2,
} from 'lucide-react';
import { AgentId, AgentInfo, AgentInstalledSkill } from '../types';
import { getAgentSkillBaseDir } from '../data/agentDefaultSkills';
import { ContainerHealthDot } from './ContainerHealthDot';
import { handleAriaTabListKeyDown } from '../utils/tabKeyboard';

interface AgentSkillsTabProps {
  agents: AgentInfo[];
  selectedAgentId: AgentId;
  onSelectAgent: (agentId: AgentId) => void;
  skills: AgentInstalledSkill[];
  allAgentSkillsMap?: Partial<Record<AgentId, AgentInstalledSkill[]>>;
  isLoading?: boolean;
  busyAction?: {
    agentId: AgentId;
    skillId: string;
    type: 'upgrade' | 'reinstall' | 'upgrade-all' | 'remove';
  } | null;
  operationLogs?: string[];
  onRefreshSkills: (agentId: AgentId) => Promise<void> | void;
  onUpgradeSkill: (agentId: AgentId, skillId: string) => Promise<void> | void;
  onUpgradeAllSkills: (agentId: AgentId) => Promise<void> | void;
  onReinstallSkill: (agentId: AgentId, skillId: string) => Promise<void> | void;
  onRemoveSkill: (agentId: AgentId, skillId: string) => Promise<void> | void;
  onNavigateMarketplace?: () => void;
}

type SkillStatusFilter = 'all' | 'updates' | 'uptodate';

function formatShortTimestamp(iso?: string): string {
  if (!iso) return '—';
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return iso;
    return dt.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

export const AgentSkillsTab: React.FC<AgentSkillsTabProps> = ({
  agents,
  selectedAgentId,
  onSelectAgent,
  skills,
  allAgentSkillsMap,
  isLoading = false,
  busyAction = null,
  operationLogs = [],
  onRefreshSkills,
  onUpgradeSkill,
  onUpgradeAllSkills,
  onReinstallSkill,
  onRemoveSkill,
  onNavigateMarketplace,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<SkillStatusFilter>('all');
  const [expandedSkillIds, setExpandedSkillIds] = useState<Record<string, boolean>>({});

  const selectedAgent = useMemo(
    () => agents.find(a => a.id === selectedAgentId) || agents[0],
    [agents, selectedAgentId]
  );

  const updatesAvailableCount = useMemo(
    () => skills.filter(s => s.updateAvailable).length,
    [skills]
  );

  const upToDateCount = Math.max(0, skills.length - updatesAvailableCount);

  const filteredSkills = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return skills.filter(skill => {
      if (statusFilter === 'updates' && !skill.updateAvailable) return false;
      if (statusFilter === 'uptodate' && skill.updateAvailable) return false;
      if (!q) return true;
      return (
        skill.name.toLowerCase().includes(q) ||
        skill.id.toLowerCase().includes(q) ||
        skill.category.toLowerCase().includes(q) ||
        skill.description.toLowerCase().includes(q) ||
        skill.installPath.toLowerCase().includes(q)
      );
    });
  }, [skills, searchQuery, statusFilter]);

  const toggleManifestPreview = (skillId: string) => {
    setExpandedSkillIds(prev => ({
      ...prev,
      [skillId]: !prev[skillId],
    }));
  };

  const isUpgradingAll =
    busyAction?.agentId === selectedAgentId && busyAction?.type === 'upgrade-all';

  const baseDir = getAgentSkillBaseDir(selectedAgentId);

  return (
    <div className="space-y-6 animate-in fade-in duration-300" data-testid="agent-skills-tab">
      <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5">
        {/* Header & Primary Actions */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5 flex-wrap">
              <ContainerHealthDot status={selectedAgent?.status || 'stopped'} size="sm" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">
                {selectedAgent?.name || selectedAgentId} Installed Skills
              </h2>
              <span className="text-xs font-mono text-slate-600 dark:text-slate-400">
                {selectedAgent?.containerName || selectedAgentId}
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 flex items-center gap-1.5 flex-wrap">
              <FolderOpen className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>Skill Directory:</span>
              <code className="font-mono text-slate-700 dark:text-slate-300">{baseDir}</code>
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              data-testid="refresh-agent-skills-btn"
              onClick={() => onRefreshSkills(selectedAgentId)}
              disabled={isLoading || Boolean(busyAction)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 transition-colors whitespace-nowrap shrink-0 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>{isLoading ? 'Scanning...' : 'Refresh Scan'}</span>
            </button>

            <button
              type="button"
              data-testid="upgrade-all-agent-skills-btn"
              onClick={() => onUpgradeAllSkills(selectedAgentId)}
              disabled={updatesAvailableCount === 0 || Boolean(busyAction)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                updatesAvailableCount > 0
                  ? 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm shadow-indigo-500/20'
                  : 'bg-slate-100/90 dark:bg-slate-800/80 text-slate-500 border border-slate-200 dark:border-slate-800 cursor-not-allowed'
              }`}
            >
              <ArrowUpCircle className={`w-3.5 h-3.5 ${isUpgradingAll ? 'animate-spin' : ''}`} />
              <span>
                {isUpgradingAll
                  ? 'Upgrading All...'
                  : `Upgrade All (${updatesAvailableCount})`}
              </span>
            </button>

            {onNavigateMarketplace && (
              <button
                type="button"
                data-testid="browse-skills-marketplace-btn"
                onClick={onNavigateMarketplace}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-slate-50 dark:bg-slate-950 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-indigo-700 dark:text-indigo-300 border border-slate-200 dark:border-slate-800 transition-colors whitespace-nowrap shrink-0 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <Boxes className="w-3.5 h-3.5" />
                <span>Add from Skills Hub</span>
              </button>
            )}
          </div>
        </div>

        {/* Per-Agent Selector Tabs */}
        <div
          className="grid grid-cols-2 lg:grid-cols-4 gap-2.5"
          role="tablist"
          aria-label="Select agent to inspect installed skills"
          onKeyDown={(e) =>
            handleAriaTabListKeyDown(
              e,
              agents.map((a) => a.id),
              selectedAgentId,
              onSelectAgent
            )
          }
        >
          {agents.map(agent => {
            const isActive = agent.id === selectedAgentId;
            const agentList = isActive
              ? skills
              : allAgentSkillsMap?.[agent.id] || [];
            const agentUpdates = agentList.filter(s => s.updateAvailable).length;

            return (
              <button
                key={agent.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                data-testid={`agent-skills-selector-${agent.id}`}
                onClick={() => onSelectAgent(agent.id)}
                className={`text-left p-3 rounded-xl border transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                  isActive
                    ? 'bg-indigo-600/15 border-indigo-500/60 text-slate-900 dark:text-white'
                    : 'bg-slate-50/90 dark:bg-slate-950/70 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-900'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <ContainerHealthDot status={agent.status} size="xs" />
                    <span className="text-xs font-semibold truncate">{agent.name}</span>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400 shrink-0">
                    {agentList.length}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
                  <span className="truncate font-mono">{agent.containerName}</span>
                  {agentUpdates > 0 && (
                    <span className="text-amber-700 dark:text-amber-300 font-medium tabular-nums shrink-0 ml-2">
                      {agentUpdates} update{agentUpdates === 1 ? '' : 's'}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* Metrics & Search Controls */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="p-3.5 rounded-xl bg-slate-50/90 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <span className="text-xs text-slate-600 dark:text-slate-400">Installed on Agent</span>
            <span
              data-testid="agent-skills-total-count"
              className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white"
            >
              {skills.length}
            </span>
          </div>
          <div className="p-3.5 rounded-xl bg-slate-50/90 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <span className="text-xs text-slate-600 dark:text-slate-400">Updates Available</span>
            <span
              data-testid="agent-skills-updates-count"
              className={`text-lg font-bold font-mono tabular-nums ${
                updatesAvailableCount > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              {updatesAvailableCount}
            </span>
          </div>
          <div className="p-3.5 rounded-xl bg-slate-50/90 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <span className="text-xs text-slate-600 dark:text-slate-400">Up to Date</span>
            <span
              data-testid="agent-skills-uptodate-count"
              className="text-lg font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400"
            >
              {upToDateCount}
            </span>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-2.5" />
            <input
              type="text"
              data-testid="agent-skills-search-input"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder={`Filter skills installed on ${selectedAgent?.name || selectedAgentId}...`}
              className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl pl-10 pr-4 py-2 text-xs text-slate-800 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>

          <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-950 p-1 rounded-xl border border-slate-200 dark:border-slate-800 shrink-0">
            {[
              { id: 'all', label: `All (${skills.length})` },
              { id: 'updates', label: `Updates (${updatesAvailableCount})` },
              { id: 'uptodate', label: `Current (${upToDateCount})` },
            ].map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id as SkillStatusFilter)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium tabular-nums transition-colors whitespace-nowrap ${
                  statusFilter === tab.id
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Installed Skills List */}
        <div className="space-y-3" data-testid="agent-skills-list">
          {filteredSkills.map(skill => {
            const isUpgrading =
              busyAction?.agentId === selectedAgentId &&
              busyAction?.skillId === skill.id &&
              busyAction?.type === 'upgrade';
            const isReinstalling =
              busyAction?.agentId === selectedAgentId &&
              busyAction?.skillId === skill.id &&
              busyAction?.type === 'reinstall';
            const isRemoving =
              busyAction?.agentId === selectedAgentId &&
              busyAction?.skillId === skill.id &&
              busyAction?.type === 'remove';
            const isExpanded = Boolean(expandedSkillIds[skill.id]);

            return (
              <div
                key={`${selectedAgentId}-${skill.id}`}
                data-testid={`agent-skill-card-${skill.id}`}
                className={`rounded-xl border p-4 transition-colors ${
                  skill.updateAvailable
                    ? 'bg-slate-50/90 dark:bg-slate-950/90 border-amber-500/35'
                    : 'bg-slate-50/90 dark:bg-slate-950/70 border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                        {skill.name}
                      </h3>
                      <span className="text-xs font-mono text-slate-600 dark:text-slate-400">
                        {skill.id}
                      </span>
                      <span className="text-slate-700">·</span>
                      <span className="text-xs text-slate-600 dark:text-slate-400 capitalize">
                        {skill.category}
                      </span>
                      <span className="text-slate-700">·</span>
                      <span className="text-xs text-slate-600 dark:text-slate-400">
                        Source: <span className="text-slate-700 dark:text-slate-300">{skill.source}</span>
                      </span>
                    </div>

                    <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                      {skill.description}
                    </p>

                    {/* Version & File Metadata */}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600 dark:text-slate-400 pt-0.5">
                      <div className="flex items-center gap-1.5 font-mono tabular-nums">
                        <span className="text-slate-500">Installed:</span>
                        <span className="text-slate-800 dark:text-slate-200 font-semibold">
                          v{skill.installedVersion}
                        </span>
                        {skill.updateAvailable ? (
                          <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300 font-semibold">
                            → Latest v{skill.latestVersion}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-sans font-medium">
                            <CheckCircle2 className="w-3 h-3" />
                            Up to date
                          </span>
                        )}
                      </div>

                      <div className="font-mono text-slate-600 dark:text-slate-400 truncate max-w-full">
                        {skill.installPath}
                      </div>

                      <div className="font-mono text-slate-500">
                        {skill.checksum}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
                      <span>Installed {formatShortTimestamp(skill.installedAt)}</span>
                      {skill.lastUpgradedAt && (
                        <span>Upgraded {formatShortTimestamp(skill.lastUpgradedAt)}</span>
                      )}
                      {skill.lastReinstalledAt && (
                        <span>Reinstalled {formatShortTimestamp(skill.lastReinstalledAt)}</span>
                      )}
                    </div>
                  </div>

                  {/* Per-Skill Action Controls */}
                  <div className="flex items-center gap-2 flex-wrap lg:flex-nowrap shrink-0">
                    <button
                      type="button"
                      data-testid={`inspect-skill-btn-${skill.id}`}
                      onClick={() => toggleManifestPreview(skill.id)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 transition-colors whitespace-nowrap shrink-0 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <FileCode2 className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />
                      <span>SKILL.md</span>
                      {isExpanded ? (
                        <ChevronUp className="w-3 h-3" />
                      ) : (
                        <ChevronDown className="w-3 h-3" />
                      )}
                    </button>

                    <button
                      type="button"
                      data-testid={`upgrade-skill-btn-${skill.id}`}
                      onClick={() => onUpgradeSkill(selectedAgentId, skill.id)}
                      disabled={!skill.updateAvailable || Boolean(busyAction)}
                      title={
                        skill.updateAvailable
                          ? `Upgrade ${skill.name} to v${skill.latestVersion}`
                          : `${skill.name} is already on the latest version`
                      }
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                        skill.updateAvailable
                          ? 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm shadow-emerald-500/20'
                          : 'bg-white dark:bg-slate-900 text-slate-500 border border-slate-200 dark:border-slate-800 cursor-not-allowed'
                      }`}
                    >
                      <ArrowUpCircle className={`w-3.5 h-3.5 ${isUpgrading ? 'animate-spin' : ''}`} />
                      <span>
                        {isUpgrading
                          ? 'Upgrading...'
                          : skill.updateAvailable
                          ? `Upgrade to v${skill.latestVersion}`
                          : 'Up to Date'}
                      </span>
                    </button>

                    <button
                      type="button"
                      data-testid={`reinstall-skill-btn-${skill.id}`}
                      onClick={() => onReinstallSkill(selectedAgentId, skill.id)}
                      disabled={Boolean(busyAction)}
                      title={`Reinstall ${skill.name} manifest into ${selectedAgent?.name || selectedAgentId}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 transition-colors whitespace-nowrap shrink-0 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <RotateCcw className={`w-3.5 h-3.5 ${isReinstalling ? 'animate-spin' : ''}`} />
                      <span>{isReinstalling ? 'Reinstalling...' : 'Reinstall'}</span>
                    </button>

                    <button
                      type="button"
                      data-testid={`remove-skill-btn-${skill.id}`}
                      onClick={() => onRemoveSkill(selectedAgentId, skill.id)}
                      disabled={Boolean(busyAction)}
                      title={`Remove ${skill.name} from ${selectedAgent?.name || selectedAgentId}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/60 hover:text-rose-700 dark:hover:text-rose-300 hover:border-rose-500/30 disabled:opacity-50 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800 transition-colors whitespace-nowrap shrink-0 focus:outline-none focus:ring-2 focus:ring-rose-500"
                    >
                      <Trash2 className={`w-3.5 h-3.5 ${isRemoving ? 'animate-pulse' : ''}`} />
                      <span className="sr-only sm:not-sr-only">
                        {isRemoving ? 'Removing...' : 'Remove'}
                      </span>
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800">
                    <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400 mb-1.5 flex items-center justify-between">
                      <span>{skill.installPath}</span>
                      <span>v{skill.installedVersion}</span>
                    </div>
                    <pre className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] font-mono text-slate-700 dark:text-slate-300 overflow-x-auto max-h-56">
                      {skill.skillMdContent}
                    </pre>
                  </div>
                )}
              </div>
            );
          })}

          {filteredSkills.length === 0 && (
            <div className="p-8 text-center rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 space-y-2">
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {skills.length === 0
                  ? `No skills are currently installed on ${selectedAgent?.name || selectedAgentId}.`
                  : 'No installed skills match the active search or status filter.'}
              </p>
              {onNavigateMarketplace && skills.length === 0 && (
                <button
                  type="button"
                  onClick={onNavigateMarketplace}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition-colors"
                >
                  <Boxes className="w-3.5 h-3.5" />
                  <span>Install Skills from Marketplace</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Per-Agent Skill Operation Receipt */}
      {operationLogs.length > 0 && (
        <div
          className="bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-2.5"
          data-testid="agent-skills-operation-logs"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
            <Terminal className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            <span>Recent Skill Operations — {selectedAgent?.name || selectedAgentId}</span>
          </div>
          <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-3 font-mono text-[11px] text-slate-700 dark:text-slate-300 space-y-1 max-h-40 overflow-y-auto">
            {operationLogs.map((line, index) => (
              <div key={`${index}-${line.slice(0, 24)}`} className="leading-relaxed">
                {line}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default AgentSkillsTab;
