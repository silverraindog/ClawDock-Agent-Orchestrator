import { useCallback, useRef, useState } from 'react';
import type { AgentFullConfig, AgentId } from '../types';

export interface AgentHistoryStack {
  past: AgentFullConfig[];
  future: AgentFullConfig[];
}

export interface ConfigHistoryStackInfo {
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
}

export type ConfigHistoryMap = Partial<Record<AgentId, AgentHistoryStack>>;

const MAX_HISTORY_ENTRIES = 40;

function cloneConfig<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function stableSignature(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

export function pushHistoryEntry(
  history: ConfigHistoryMap,
  agentId: AgentId,
  previousConfig: AgentFullConfig,
  nextConfig: AgentFullConfig,
  maxEntries = MAX_HISTORY_ENTRIES
): ConfigHistoryMap {
  if (stableSignature(previousConfig) === stableSignature(nextConfig)) {
    return history;
  }
  const current = history[agentId] || { past: [], future: [] };
  const nextPast = [...current.past, cloneConfig(previousConfig)];
  if (nextPast.length > maxEntries) {
    nextPast.splice(0, nextPast.length - maxEntries);
  }
  return {
    ...history,
    [agentId]: {
      past: nextPast,
      future: [],
    },
  };
}

export function popUndoEntry(
  history: ConfigHistoryMap,
  agentId: AgentId,
  currentConfig: AgentFullConfig,
  maxEntries = MAX_HISTORY_ENTRIES
): { history: ConfigHistoryMap; restored: AgentFullConfig | null } {
  const current = history[agentId];
  if (!current || current.past.length === 0) {
    return { history, restored: null };
  }
  const nextPast = current.past.slice(0, -1);
  const restored = cloneConfig(current.past[current.past.length - 1]);
  const nextFuture = [cloneConfig(currentConfig), ...current.future].slice(0, maxEntries);
  return {
    history: {
      ...history,
      [agentId]: {
        past: nextPast,
        future: nextFuture,
      },
    },
    restored,
  };
}

export function popRedoEntry(
  history: ConfigHistoryMap,
  agentId: AgentId,
  currentConfig: AgentFullConfig,
  maxEntries = MAX_HISTORY_ENTRIES
): { history: ConfigHistoryMap; restored: AgentFullConfig | null } {
  const current = history[agentId];
  if (!current || current.future.length === 0) {
    return { history, restored: null };
  }
  const [nextItem, ...restFuture] = current.future;
  const nextPast = [...current.past, cloneConfig(currentConfig)];
  if (nextPast.length > maxEntries) {
    nextPast.splice(0, nextPast.length - maxEntries);
  }
  return {
    history: {
      ...history,
      [agentId]: {
        past: nextPast,
        future: restFuture,
      },
    },
    restored: cloneConfig(nextItem),
  };
}

export function useConfigHistory(maxEntries = MAX_HISTORY_ENTRIES) {
  const [historyMap, setHistoryMap] = useState<ConfigHistoryMap>({});
  const historyRef = useRef<ConfigHistoryMap>(historyMap);
  historyRef.current = historyMap;

  const recordChange = useCallback(
    (agentId: AgentId, previousConfig: AgentFullConfig, nextConfig: AgentFullConfig) => {
      const next = pushHistoryEntry(historyRef.current, agentId, previousConfig, nextConfig, maxEntries);
      if (next === historyRef.current) return;
      historyRef.current = next;
      setHistoryMap(next);
    },
    [maxEntries]
  );

  const undo = useCallback(
    (agentId: AgentId, currentConfig: AgentFullConfig): AgentFullConfig | null => {
      const result = popUndoEntry(historyRef.current, agentId, currentConfig, maxEntries);
      if (!result.restored) return null;
      historyRef.current = result.history;
      setHistoryMap(result.history);
      return result.restored;
    },
    [maxEntries]
  );

  const redo = useCallback(
    (agentId: AgentId, currentConfig: AgentFullConfig): AgentFullConfig | null => {
      const result = popRedoEntry(historyRef.current, agentId, currentConfig, maxEntries);
      if (!result.restored) return null;
      historyRef.current = result.history;
      setHistoryMap(result.history);
      return result.restored;
    },
    [maxEntries]
  );

  const clearAgentHistory = useCallback((agentId: AgentId) => {
    if (!historyRef.current[agentId]) return;
    const next = { ...historyRef.current };
    delete next[agentId];
    historyRef.current = next;
    setHistoryMap(next);
  }, []);

  const getStackInfo = useCallback(
    (agentId: AgentId) => {
      const stack = historyMap[agentId];
      const undoCount = stack?.past.length || 0;
      const redoCount = stack?.future.length || 0;
      return {
        canUndo: undoCount > 0,
        canRedo: redoCount > 0,
        undoCount,
        redoCount,
      };
    },
    [historyMap]
  );

  return {
    historyMap,
    recordChange,
    undo,
    redo,
    clearAgentHistory,
    getStackInfo,
  };
}
