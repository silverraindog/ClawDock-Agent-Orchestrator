import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AgentFullConfig, AgentId } from '../types';
import type { MainTab } from '../config/navigation';
import { DEFAULT_CONFIGS } from '../data/defaults';
import { computeConfigDiff, type ConfigDiffEntry } from '../utils/configDiff';

export interface PendingAgentSwitch {
  targetAgentId: AgentId;
  targetTab?: MainTab;
}

export interface UseUnsavedChangesOptions {
  configs: Record<AgentId, AgentFullConfig>;
  savedConfigs: Record<AgentId, AgentFullConfig>;
  stagedNativeDrafts?: Partial<Record<AgentId, string>>;
  selectedAgentId: AgentId;
  setSelectedAgentId: React.Dispatch<React.SetStateAction<AgentId>>;
  setCurrentTab: React.Dispatch<React.SetStateAction<MainTab>>;
}

export function useUnsavedChanges({
  configs,
  savedConfigs,
  stagedNativeDrafts,
  selectedAgentId,
  setSelectedAgentId,
  setCurrentTab,
}: UseUnsavedChangesOptions) {
  const [pendingAgentSwitch, setPendingAgentSwitch] = useState<PendingAgentSwitch | null>(null);

  const dirtyEntriesByAgent = useMemo(() => {
    const result = {} as Record<AgentId, ConfigDiffEntry[]>;
    const ids = Object.keys(DEFAULT_CONFIGS) as AgentId[];
    for (const id of ids) {
      const entries = computeConfigDiff(
        savedConfigs[id] || DEFAULT_CONFIGS[id],
        configs[id] || DEFAULT_CONFIGS[id]
      );
      const stagedNative = stagedNativeDrafts?.[id];
      if (typeof stagedNative === 'string' && stagedNative.trim().length > 0) {
        entries.push({
          path: 'nativeConfig (raw)',
          kind: 'changed',
          before: 'Saved config file',
          after: `${stagedNative.length} chars staged`,
          sensitive: false,
        });
      }
      result[id] = entries;
    }
    return result;
  }, [configs, savedConfigs, stagedNativeDrafts]);

  const dirtyAgentIds = useMemo(
    () => (Object.keys(dirtyEntriesByAgent) as AgentId[]).filter((id) => dirtyEntriesByAgent[id].length > 0),
    [dirtyEntriesByAgent]
  );

  const dirtyCountByAgent = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const key of Object.keys(dirtyEntriesByAgent) as AgentId[]) {
      counts[key] = dirtyEntriesByAgent[key]?.length || 0;
    }
    return counts;
  }, [dirtyEntriesByAgent]);

  const currentDirtyEntries = dirtyEntriesByAgent[selectedAgentId] || [];
  const isCurrentAgentDirty = currentDirtyEntries.length > 0;

  const handleRequestAgentSwitch = useCallback(
    (targetAgentId: AgentId, targetTab?: MainTab) => {
      if (targetAgentId === selectedAgentId) {
        if (targetTab) setCurrentTab(targetTab);
        return;
      }
      if ((dirtyEntriesByAgent[selectedAgentId] || []).length > 0) {
        setPendingAgentSwitch({ targetAgentId, targetTab });
        return;
      }
      setSelectedAgentId(targetAgentId);
      if (targetTab) setCurrentTab(targetTab);
    },
    [selectedAgentId, dirtyEntriesByAgent, setSelectedAgentId, setCurrentTab]
  );

  useEffect(() => {
    if (dirtyAgentIds.length === 0 || typeof window === 'undefined') return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirtyAgentIds.length]);

  return {
    dirtyEntriesByAgent,
    dirtyAgentIds,
    dirtyCountByAgent,
    currentDirtyEntries,
    isCurrentAgentDirty,
    pendingAgentSwitch,
    setPendingAgentSwitch,
    handleRequestAgentSwitch,
  };
}
