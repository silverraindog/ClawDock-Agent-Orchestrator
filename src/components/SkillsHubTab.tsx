import React from 'react';
import { Boxes, PackageCheck } from 'lucide-react';
import { AgentId, AgentInfo, AgentInstalledSkill, SkillItem } from '../types';
import { SkillsTab } from './SkillsTab';
import { AgentSkillsTab } from './AgentSkillsTab';
import { handleAriaTabListKeyDown } from '../utils/tabKeyboard';

export type SkillsHubSection = 'skills' | 'agent-skills';

interface SkillsHubTabProps {
  activeSection: SkillsHubSection;
  onChangeSection: (section: SkillsHubSection) => void;
  agents: AgentInfo[];
  selectedAgentId: AgentId;
  onSelectAgent: (agentId: AgentId) => void;
  installedSkills: AgentInstalledSkill[];
  allAgentSkillsMap: Record<AgentId, AgentInstalledSkill[]>;
  isLoadingInstalled: boolean;
  busyAction: {
    agentId: AgentId;
    skillId: string;
    type: 'upgrade' | 'reinstall' | 'upgrade-all' | 'remove';
  } | null;
  operationLogs: string[];
  onRefreshSkills: (agentId: AgentId) => Promise<void> | void;
  onUpgradeSkill: (agentId: AgentId, skillId: string) => Promise<void> | void;
  onUpgradeAllSkills: (agentId: AgentId) => Promise<void> | void;
  onReinstallSkill: (agentId: AgentId, skillId: string) => Promise<void> | void;
  onRemoveSkill: (agentId: AgentId, skillId: string) => Promise<void> | void;
  catalogSkills: SkillItem[];
  onToggleSkill: (skillId: string) => void;
  onBatchToggleSkills: (skillIds: string[], install: boolean) => void;
  onAddCustomSkill: (skill: SkillItem) => void;
  onSyncOpenClawRemote: () => void;
  isSyncingRemote: boolean;
  selectedAgentName: string;
}

export const SkillsHubTab: React.FC<SkillsHubTabProps> = ({
  activeSection,
  onChangeSection,
  agents,
  selectedAgentId,
  onSelectAgent,
  installedSkills,
  allAgentSkillsMap,
  isLoadingInstalled,
  busyAction,
  operationLogs,
  onRefreshSkills,
  onUpgradeSkill,
  onUpgradeAllSkills,
  onReinstallSkill,
  onRemoveSkill,
  catalogSkills,
  onToggleSkill,
  onBatchToggleSkills,
  onAddCustomSkill,
  onSyncOpenClawRemote,
  isSyncingRemote,
  selectedAgentName,
}) => {
  return (
    <div data-testid="skills-hub-tab" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/70 px-4 py-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">Skills</h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Browse the shared skills catalog or manage installed skills per agent container.
          </p>
        </div>
        <div
          role="tablist"
          aria-label="Skills sections"
          onKeyDown={(e) =>
            handleAriaTabListKeyDown(e, ['skills', 'agent-skills'] as const, activeSection, onChangeSection)
          }
          className="inline-flex items-center rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-1 gap-1"
        >
          <button
            type="button"
            role="tab"
            data-testid="skills-hub-catalog-btn"
            aria-selected={activeSection === 'skills'}
            tabIndex={activeSection === 'skills' ? 0 : -1}
            onClick={() => onChangeSection('skills')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
              activeSection === 'skills'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/70'
            }`}
          >
            <Boxes className="w-3.5 h-3.5" />
            <span>Catalog</span>
            <span className="ml-0.5 rounded-md bg-white/90 dark:bg-slate-900/70 px-1.5 py-0.5 text-[10px] font-mono tabular-nums">
              {catalogSkills.filter((s) => s.installed).length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="skills-hub-installed-btn"
            aria-selected={activeSection === 'agent-skills'}
            tabIndex={activeSection === 'agent-skills' ? 0 : -1}
            onClick={() => onChangeSection('agent-skills')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
              activeSection === 'agent-skills'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/70'
            }`}
          >
            <PackageCheck className="w-3.5 h-3.5" />
            <span>Installed ({selectedAgentName})</span>
            <span className="ml-0.5 rounded-md bg-white/90 dark:bg-slate-900/70 px-1.5 py-0.5 text-[10px] font-mono tabular-nums">
              {installedSkills.length}
            </span>
          </button>
        </div>
      </div>

      <div key={activeSection} className="animate-subtab-panel-enter">
        {activeSection === 'agent-skills' ? (
          <AgentSkillsTab
            agents={agents}
            selectedAgentId={selectedAgentId}
            onSelectAgent={onSelectAgent}
            skills={installedSkills}
            allAgentSkillsMap={allAgentSkillsMap}
            isLoading={isLoadingInstalled}
            busyAction={busyAction}
            operationLogs={operationLogs}
            onRefreshSkills={onRefreshSkills}
            onUpgradeSkill={onUpgradeSkill}
            onUpgradeAllSkills={onUpgradeAllSkills}
            onReinstallSkill={onReinstallSkill}
            onRemoveSkill={onRemoveSkill}
            onNavigateMarketplace={() => onChangeSection('skills')}
          />
        ) : (
          <SkillsTab
            skills={catalogSkills}
            onToggleSkill={onToggleSkill}
            onBatchToggleSkills={onBatchToggleSkills}
            onAddCustomSkill={onAddCustomSkill}
            onSyncOpenClawRemote={onSyncOpenClawRemote}
            isSyncingRemote={isSyncingRemote}
            selectedAgentName={selectedAgentName}
            onOpenAgentSkills={() => onChangeSection('agent-skills')}
          />
        )}
      </div>
    </div>
  );
};

export default SkillsHubTab;
