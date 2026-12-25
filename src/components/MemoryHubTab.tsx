import React from 'react';
import { Brain, Database } from 'lucide-react';
import { AgentFullConfig, AgentId, AgentInfo, StorageConfig } from '../types';
import { MemoryBackendTab } from './MemoryBackendTab';
import { EverOSTab } from './EverOSTab';
import { handleAriaTabListKeyDown } from '../utils/tabKeyboard';

export type MemoryHubSection = 'memory-backend' | 'everos';

interface MemoryHubTabProps {
  activeSection: MemoryHubSection;
  onChangeSection: (section: MemoryHubSection) => void;
  agents: AgentInfo[];
  selectedAgentId: AgentId;
  onSelectAgent: (agentId: AgentId) => void;
  configs: Record<AgentId, AgentFullConfig>;
  onUpdateAgentStorage: (agentId: AgentId, storage: StorageConfig) => void;
  onUpdateFleetStorage: (updatedMap: Record<AgentId, StorageConfig>) => void;
  onSaveAgentConfig: (restart?: boolean) => void;
  onAddToast: (type: 'success' | 'error' | 'info' | 'warning', title: string, message: string) => void;
  onOpenAgentConfig: (agentId: AgentId) => void;
}

export const MemoryHubTab: React.FC<MemoryHubTabProps> = ({
  activeSection,
  onChangeSection,
  agents,
  selectedAgentId,
  onSelectAgent,
  configs,
  onUpdateAgentStorage,
  onUpdateFleetStorage,
  onSaveAgentConfig,
  onAddToast,
  onOpenAgentConfig,
}) => {
  return (
    <div data-testid="memory-hub-tab" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/70 px-4 py-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">Memory</h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Configure fleet memory backends, embeddings, and EverOS knowledge services in one place.
          </p>
        </div>
        <div
          role="tablist"
          aria-label="Memory sections"
          onKeyDown={(e) =>
            handleAriaTabListKeyDown(e, ['memory-backend', 'everos'] as const, activeSection, onChangeSection)
          }
          className="inline-flex items-center rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-1 gap-1"
        >
          <button
            type="button"
            role="tab"
            data-testid="memory-hub-backend-btn"
            aria-selected={activeSection === 'memory-backend'}
            tabIndex={activeSection === 'memory-backend' ? 0 : -1}
            onClick={() => onChangeSection('memory-backend')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
              activeSection === 'memory-backend'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/70'
            }`}
          >
            <Database className="w-3.5 h-3.5" />
            <span>Backend Settings</span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="memory-hub-everos-btn"
            aria-selected={activeSection === 'everos'}
            tabIndex={activeSection === 'everos' ? 0 : -1}
            onClick={() => onChangeSection('everos')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
              activeSection === 'everos'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/70'
            }`}
          >
            <Brain className="w-3.5 h-3.5" />
            <span>EverOS Service</span>
          </button>
        </div>
      </div>

      <div key={activeSection} className="animate-subtab-panel-enter">
        {activeSection === 'everos' ? (
          <EverOSTab onOpenAgentConfig={onOpenAgentConfig} />
        ) : (
          <MemoryBackendTab
            agents={agents}
            selectedAgentId={selectedAgentId}
            onSelectAgent={onSelectAgent}
            configs={configs}
            onUpdateAgentStorage={onUpdateAgentStorage}
            onUpdateFleetStorage={onUpdateFleetStorage}
            onSaveAgentConfig={onSaveAgentConfig}
            onAddToast={onAddToast}
            onNavigateEverOS={() => onChangeSection('everos')}
          />
        )}
      </div>
    </div>
  );
};

export default MemoryHubTab;
