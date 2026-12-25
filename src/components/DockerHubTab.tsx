import React, { useState } from 'react';
import { Container, FileCode2, FolderTree, Stethoscope } from 'lucide-react';
import type { AgentId, AgentInfo, DockerSystemInfo } from '../types';
import { DockerTab } from './DockerTab';
import { DockerPathsTab } from './DockerPathsTab';
import { ComposePreviewEditor } from './docker/ComposePreviewEditor';
import { OpenClawDoctorDrawer } from './diagnostics/OpenClawDoctorDrawer';
import { handleAriaTabListKeyDown } from '../utils/tabKeyboard';

export interface DockerHubTabProps {
  activeSection: 'docker' | 'docker-paths';
  onChangeSection: (section: 'docker' | 'docker-paths') => void;
  agents: AgentInfo[];
  selectedAgentId: AgentId;
  dockerInfo: DockerSystemInfo;
  containerLogs: string[];
  onStartAgent: (id: AgentId) => void;
  onStopAgent: (id: AgentId) => void;
  onRestartAgent: (id: AgentId) => void;
  onRestartAllContainers?: () => void;
  onInstallAgent: (id: AgentId) => void;
  onRefreshDetect: () => void;
  onOpenDiscovery: () => void;
  onOpenOpenClawDoctor?: () => void;
  onAddToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  activeTenantId?: string;
  isReadOnly?: boolean;
}

export const DockerHubTab: React.FC<DockerHubTabProps> = ({
  activeSection,
  onChangeSection,
  agents,
  selectedAgentId,
  dockerInfo,
  containerLogs,
  onStartAgent,
  onStopAgent,
  onRestartAgent,
  onRestartAllContainers,
  onInstallAgent,
  onRefreshDetect,
  onOpenDiscovery,
  onOpenOpenClawDoctor,
  onAddToast,
  activeTenantId,
  isReadOnly = false,
}) => {
  const [composePreviewActive, setComposePreviewActive] = useState(false);
  const [doctorDrawerOpen, setDoctorDrawerOpen] = useState(false);
  const currentView = composePreviewActive ? 'compose-preview' : activeSection;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80">
        <div
          role="tablist"
          aria-label="Docker hub sections"
          onKeyDown={(e) =>
            handleAriaTabListKeyDown(
              e,
              ['docker', 'docker-paths', 'compose-preview'] as const,
              currentView,
              (next) => {
                if (next === 'compose-preview') {
                  setComposePreviewActive(true);
                } else {
                  setComposePreviewActive(false);
                  onChangeSection(next);
                }
              }
            )
          }
          className="flex flex-wrap items-center gap-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={currentView === 'docker'}
            tabIndex={currentView === 'docker' ? 0 : -1}
            onClick={() => {
              setComposePreviewActive(false);
              onChangeSection('docker');
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
              currentView === 'docker'
                ? 'bg-indigo-600 text-white border-indigo-500'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
            }`}
          >
            <Container className="w-3.5 h-3.5" />
            Docker Containers &amp; Stats
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={currentView === 'docker-paths'}
            tabIndex={currentView === 'docker-paths' ? 0 : -1}
            onClick={() => {
              setComposePreviewActive(false);
              onChangeSection('docker-paths');
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
              currentView === 'docker-paths'
                ? 'bg-indigo-600 text-white border-indigo-500'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
            }`}
          >
            <FolderTree className="w-3.5 h-3.5" />
            Volume &amp; Compose Paths
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={currentView === 'compose-preview'}
            tabIndex={currentView === 'compose-preview' ? 0 : -1}
            onClick={() => setComposePreviewActive(true)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
              currentView === 'compose-preview'
                ? 'bg-indigo-600 text-white border-indigo-500'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
            }`}
          >
            <FileCode2 className="w-3.5 h-3.5" />
            Compose &amp; Diagnostics
          </button>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="docker-hub-doctor-btn"
            onClick={() => setDoctorDrawerOpen((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition-colors cursor-pointer"
          >
            <Stethoscope className="w-3.5 h-3.5" />
            OpenClaw Doctor
          </button>
          <span className="text-[11px] text-slate-500 font-mono">
            {dockerInfo.runningContainers}/{dockerInfo.totalContainers} running
          </span>
        </div>
      </div>

      <OpenClawDoctorDrawer
        isOpen={doctorDrawerOpen}
        onClose={() => setDoctorDrawerOpen(false)}
        autoStartPreview={false}
        isReadOnly={isReadOnly}
        variant="inline"
        onAddToast={onAddToast}
      />

      <div key={currentView} className="animate-subtab-panel-enter">
        {currentView === 'compose-preview' ? (
          <ComposePreviewEditor agents={agents} dockerInfo={dockerInfo} onAddToast={onAddToast} />
        ) : currentView === 'docker' ? (
          <DockerTab
            agents={agents}
            selectedAgentId={selectedAgentId}
            dockerInfo={dockerInfo}
            containerLogs={containerLogs}
            onStartAgent={onStartAgent}
            onStopAgent={onStopAgent}
            onRestartAgent={onRestartAgent}
            onRestartAllContainers={onRestartAllContainers}
            onInstallAgent={onInstallAgent}
            onRefreshDetect={onRefreshDetect}
            onOpenDiscovery={onOpenDiscovery}
            onOpenOpenClawDoctor={onOpenOpenClawDoctor}
            onAddToast={onAddToast}
            activeTenantId={activeTenantId}
            isReadOnly={isReadOnly}
          />
        ) : (
          <DockerPathsTab onAddToast={onAddToast} />
        )}
      </div>
    </div>
  );
};

export default DockerHubTab;
