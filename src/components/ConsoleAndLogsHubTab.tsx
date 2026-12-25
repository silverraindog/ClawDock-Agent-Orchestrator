import React from 'react';
import { Terminal, Layers } from 'lucide-react';
import type { AgentId, AgentInfo, ChatMessage } from '../types';
import type { AgentExecResult } from '../utils/apiBridge';
import type { BulkOperationLog } from '../hooks/useContainerLifecycle';
import { ConsoleTab } from './ConsoleTab';
import { AgentLogsTab } from './AgentLogsTab';
import { handleAriaTabListKeyDown } from '../utils/tabKeyboard';

export interface ConsoleAndLogsHubTabProps {
  activeSection: 'console' | 'agent-logs';
  onChangeSection: (section: 'console' | 'agent-logs') => void;
  agent: AgentInfo;
  agents: AgentInfo[];
  selectedAgentId: AgentId;
  onSelectAgent: (id: AgentId) => void;
  messages: ChatMessage[];
  execHistory: AgentExecResult[];
  bulkOperationLogs: BulkOperationLog[];
  onSendMessage: (text: string) => void;
  onClearHistory: () => void;
  isThinking: boolean;
}

export const ConsoleAndLogsHubTab: React.FC<ConsoleAndLogsHubTabProps> = ({
  activeSection,
  onChangeSection,
  agent,
  agents,
  selectedAgentId,
  onSelectAgent,
  messages,
  execHistory,
  bulkOperationLogs,
  onSendMessage,
  onClearHistory,
  isThinking,
}) => {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80">
        <div
          role="tablist"
          aria-label="Console and runtime log sections"
          onKeyDown={(e) =>
            handleAriaTabListKeyDown(e, ['console', 'agent-logs'] as const, activeSection, onChangeSection)
          }
          className="flex items-center gap-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeSection === 'console'}
            tabIndex={activeSection === 'console' ? 0 : -1}
            onClick={() => onChangeSection('console')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
              activeSection === 'console'
                ? 'bg-indigo-600 text-white border-indigo-500'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
            }`}
          >
            <Terminal className="w-3.5 h-3.5" />
            Interactive Console &amp; WebSocket Shell
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSection === 'agent-logs'}
            tabIndex={activeSection === 'agent-logs' ? 0 : -1}
            onClick={() => onChangeSection('agent-logs')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
              activeSection === 'agent-logs'
                ? 'bg-indigo-600 text-white border-indigo-500'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            Agent Runtime Logs &amp; Fleet Search
          </button>
        </div>
        <span className="text-[11px] text-slate-500 font-mono">
          Target: {agent?.name || selectedAgentId}
        </span>
      </div>

      <div key={activeSection} className="animate-subtab-panel-enter">
        {activeSection === 'console' ? (
          <ConsoleTab
            agent={agent}
            messages={messages}
            execHistory={execHistory}
            bulkOperationLogs={bulkOperationLogs}
            onSendMessage={onSendMessage}
            onClearHistory={onClearHistory}
            isThinking={isThinking}
          />
        ) : (
          <AgentLogsTab
            agents={agents}
            selectedAgentId={selectedAgentId}
            onSelectAgent={(id) => onSelectAgent(id as AgentId)}
          />
        )}
      </div>
    </div>
  );
};

export default ConsoleAndLogsHubTab;
