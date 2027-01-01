import { useCallback } from 'react';
import type React from 'react';
import type {
  AgentFullConfig,
  AgentId,
  AgentInfo,
  ChatMessage,
  LastKnownGoodConfigSnapshot,
} from '../types';
import { DEFAULT_NATIVE_FILES } from '../data/defaults';
import {
  AgentExecResult,
  apiFetch,
  deleteLocalCheckpointSnapshot,
  executeAgentCommand,
  getLocalPersistence,
  saveLocalLastKnownGoodConfig,
} from '../utils/apiBridge';
import type { InjectionStatusInfo } from '../components/ConfigInjectionAlert';

export interface UseAgentConsoleAndActionsDeps {
  selectedAgentId: AgentId;
  currentAgent: AgentInfo;
  currentConfig: AgentFullConfig;
  agents: AgentInfo[];
  configs: Record<AgentId, AgentFullConfig>;
  lastKnownGoodConfigs: Record<AgentId, LastKnownGoodConfigSnapshot>;
  checkpointHistoryMap: Record<AgentId, LastKnownGoodConfigSnapshot[]>;
  installedSkillsCount: number;
  updateAgentConfigWithHistory: (agentId: AgentId, nextCfg: AgentFullConfig) => void;
  setInjectionAlert: (agentId: AgentId, info: InjectionStatusInfo | null) => void;
  setInjectionAlertsMap: React.Dispatch<React.SetStateAction<Partial<Record<AgentId, InjectionStatusInfo>>>>;
  setLastKnownGoodConfigs: React.Dispatch<React.SetStateAction<Record<AgentId, LastKnownGoodConfigSnapshot>>>;
  setCheckpointHistoryMap: React.Dispatch<React.SetStateAction<Record<AgentId, LastKnownGoodConfigSnapshot[]>>>;
  setExecHistory: React.Dispatch<React.SetStateAction<AgentExecResult[]>>;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setIsThinking: React.Dispatch<React.SetStateAction<boolean>>;
  addToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export function useAgentConsoleAndActions({
  selectedAgentId,
  currentAgent,
  currentConfig,
  agents,
  configs,
  lastKnownGoodConfigs,
  checkpointHistoryMap,
  installedSkillsCount,
  updateAgentConfigWithHistory,
  setInjectionAlert,
  setInjectionAlertsMap,
  setLastKnownGoodConfigs,
  setCheckpointHistoryMap,
  setExecHistory,
  setMessages,
  setIsThinking,
  addToast,
}: UseAgentConsoleAndActionsDeps) {
  const handleRestoreLastKnownGoodConfig = useCallback(
    async (agentId: AgentId = selectedAgentId) => {
      const snapshot = lastKnownGoodConfigs[agentId];
      if (!snapshot || !snapshot.config) {
        addToast(
          'error',
          'No Last Known Good Config Found',
          `No saved checkpoint found for ${currentAgent.name}. Save a working configuration first to establish a checkpoint.`
        );
        return;
      }

      try {
        const restoredConfig = JSON.parse(JSON.stringify(snapshot.config));
        updateAgentConfigWithHistory(agentId, restoredConfig);

        if (snapshot.nativeContent) {
          try {
            const current = getLocalPersistence();
            if (!current.nativeFiles) current.nativeFiles = {};
            current.nativeFiles[agentId] = snapshot.nativeContent;
            localStorage.setItem('clawdock_persistence_v2', JSON.stringify(current));
          } catch (e) {
            console.warn('[handleRestoreLKGC] Local native file sync warning:', e);
          }
        }

        setInjectionAlert(agentId, null);

        addToast(
          'success',
          'Restored Last Known Good Config',
          `Reverted ${currentAgent.name} to configuration checkpoint from ${snapshot.displayTime} (${snapshot.model}). Click 'Save' to apply to container if desired.`
        );
      } catch (err: unknown) {
        addToast(
          'error',
          'Restore Failed',
          err instanceof Error ? err.message : 'Failed to restore configuration from snapshot.'
        );
      }
    },
    [selectedAgentId, lastKnownGoodConfigs, currentAgent.name, updateAgentConfigWithHistory, setInjectionAlert, addToast]
  );

  const handleRestoreSpecificCheckpoint = useCallback(
    async (snapshot: LastKnownGoodConfigSnapshot) => {
      if (!snapshot || !snapshot.config) {
        addToast('error', 'Invalid Checkpoint', 'Snapshot contains no configuration payload.');
        return;
      }

      const agentId = snapshot.agentId;
      const targetAgent = agents.find((a) => a.id === agentId) || currentAgent;

      try {
        const restoredConfig = JSON.parse(JSON.stringify(snapshot.config));
        updateAgentConfigWithHistory(agentId, restoredConfig);

        if (snapshot.nativeContent) {
          try {
            const current = getLocalPersistence();
            if (!current.nativeFiles) current.nativeFiles = {};
            current.nativeFiles[agentId] = snapshot.nativeContent;
            localStorage.setItem('clawdock_persistence_v2', JSON.stringify(current));
          } catch (e) {
            console.warn('[handleRestoreCheckpoint] Local native file sync warning:', e);
          }
        }

        setInjectionAlert(agentId, null);

        addToast(
          'success',
          'Checkpoint Restored',
          `Restored ${targetAgent.name} configuration to checkpoint from ${snapshot.displayTime} (${snapshot.model}). Click 'Save' to apply to container if desired.`
        );
      } catch (err: unknown) {
        addToast(
          'error',
          'Restore Failed',
          err instanceof Error ? err.message : 'Failed to restore configuration from checkpoint.'
        );
      }
    },
    [agents, currentAgent, updateAgentConfigWithHistory, setInjectionAlert, addToast]
  );

  const handleDeleteCheckpoint = useCallback(
    (agentId: AgentId, checkpointId: string) => {
      deleteLocalCheckpointSnapshot(agentId, checkpointId);
      setCheckpointHistoryMap((prev) => {
        const nextList = (prev[agentId] || []).filter((s) => s.id !== checkpointId);
        const nextMap = { ...prev, [agentId]: nextList };
        try {
          apiFetch('/api/persistence', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: 'checkpointHistory', value: nextMap }),
          }).catch(() => {});
        } catch {}
        return nextMap;
      });
      setLastKnownGoodConfigs((prev) => {
        const list = (checkpointHistoryMap[agentId] || []).filter((s) => s.id !== checkpointId);
        return { ...prev, [agentId]: list[0] || null };
      });
      addToast('info', 'Checkpoint Removed', 'Selected snapshot removed from history.');
    },
    [checkpointHistoryMap, setCheckpointHistoryMap, setLastKnownGoodConfigs, addToast]
  );

  const handleSaveLastKnownGoodCheckpoint = useCallback(
    (agentId: AgentId = selectedAgentId, note: string = 'Manually pinned checkpoint') => {
      const activeCfg = configs[agentId] || currentConfig;
      const nativeInfo = DEFAULT_NATIVE_FILES[agentId] || DEFAULT_NATIVE_FILES['hermes-agent'];
      let nativeText = '';
      try {
        const current = getLocalPersistence();
        nativeText = current.nativeFiles?.[agentId] || '';
      } catch {}

      const lkgcSnapshot: LastKnownGoodConfigSnapshot = {
        id: `ckpt-${agentId}-${Date.now()}`,
        agentId,
        timestamp: new Date().toISOString(),
        displayTime: new Date().toLocaleTimeString(),
        model: activeCfg.model?.model || 'unknown',
        provider: activeCfg.model?.provider || 'unknown',
        config: JSON.parse(JSON.stringify(activeCfg)),
        nativeContent: nativeText,
        format: nativeInfo.format,
        note,
      };

      saveLocalLastKnownGoodConfig(lkgcSnapshot);

      setLastKnownGoodConfigs((prev) => ({
        ...prev,
        [agentId]: lkgcSnapshot,
      }));

      setCheckpointHistoryMap((prev) => {
        const currentList = prev[agentId] || [];
        const nextList = [lkgcSnapshot, ...currentList.filter((s) => s.id !== lkgcSnapshot.id)].slice(0, 25);
        const nextMap = { ...prev, [agentId]: nextList };
        try {
          const persistData = getLocalPersistence();
          persistData.checkpointHistory = nextMap;
          persistData.lastKnownGoodConfigs = { ...(persistData.lastKnownGoodConfigs || {}), [agentId]: lkgcSnapshot };
          localStorage.setItem('clawdock_persistence_v2', JSON.stringify(persistData));
          apiFetch('/api/persistence', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: 'checkpointHistory', value: nextMap }),
          }).catch(() => {});
        } catch {}
        return nextMap;
      });

      addToast(
        'success',
        'Checkpoint Saved',
        `Pinned current ${currentAgent.name} configuration (${activeCfg.model?.model || 'default'}) as a Last Known Good baseline.`
      );
    },
    [selectedAgentId, configs, currentConfig, currentAgent.name, setLastKnownGoodConfigs, setCheckpointHistoryMap, addToast]
  );

  const handleExecuteAgentCommand = useCallback(
    async (command: string) => {
      setInjectionAlertsMap((prev) => ({
        ...prev,
        [selectedAgentId]: {
          status: 'executing',
          agentId: selectedAgentId,
          title: 'Executing Command via docker exec',
          message: `Running '${command}' inside ${currentAgent.name} container...`,
          isExecuting: true,
          lastCommand: command,
          timestamp: new Date().toLocaleTimeString(),
        },
      }));

      try {
        const result = await executeAgentCommand(selectedAgentId, command);
        setExecHistory((prev) => [result, ...prev]);
        if (result.success) {
          addToast('success', 'Command Executed', `Finished: ${command}`);
          setInjectionAlertsMap((prev) => ({
            ...prev,
            [selectedAgentId]: {
              status: 'command_output',
              agentId: selectedAgentId,
              title: `Command Output (${result.container || selectedAgentId})`,
              message: `Command executed with exit code ${result.exitCode ?? 0}`,
              lastCommand: command,
              commandOutput: result.output,
              isExecuting: false,
              timestamp: new Date().toLocaleTimeString(),
            },
          }));
        } else {
          addToast('error', 'Command Failed', result.error || result.output);
          setInjectionAlertsMap((prev) => ({
            ...prev,
            [selectedAgentId]: {
              status: 'network_error',
              agentId: selectedAgentId,
              title: 'Command Execution Error',
              message: result.error || result.output,
              lastCommand: command,
              commandOutput: result.output,
              isExecuting: false,
              timestamp: new Date().toLocaleTimeString(),
            },
          }));
        }
      } catch (err: unknown) {
        addToast('error', 'Execution Error', err instanceof Error ? err.message : 'Unable to execute command.');
      }
    },
    [selectedAgentId, currentAgent.name, setInjectionAlertsMap, setExecHistory, addToast]
  );

  const handleSendMessage = useCallback(
    async (text: string) => {
      if (text.startsWith('/')) {
        const command = text.slice(1).trim();
        if (command) {
          setIsThinking(true);
          try {
            const result = await executeAgentCommand(selectedAgentId, command);
            setExecHistory((prev) => [result, ...prev].slice(0, 100));

            const systemMsg: ChatMessage = {
              id: 'exec_' + Date.now(),
              sender: 'system',
              agentId: selectedAgentId,
              content: `Executed: ${command}\nOutput: ${result.output.slice(0, 500)}${result.output.length > 500 ? '...' : ''}`,
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            };
            setMessages((prev) => [...prev, systemMsg]);
            return;
          } catch (err) {
            console.error('Exec failed:', err);
          } finally {
            setIsThinking(false);
          }
        }
      }

      const userMsg: ChatMessage = {
        id: 'msg_' + Date.now(),
        sender: 'user',
        agentId: selectedAgentId,
        content: text,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };

      const streamMsgId = 'msg_stream_' + (Date.now() + 1);
      const placeholderMsg: ChatMessage = {
        id: streamMsgId,
        sender: 'agent',
        agentId: selectedAgentId,
        content: '',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        reasoningSteps: [],
        toolCalls: [],
        isStreaming: true,
      };

      setMessages((prev) => [...prev, userMsg, placeholderMsg]);
      setIsThinking(true);

      const updateStreamMsg = (updater: (msg: ChatMessage) => ChatMessage) => {
        setMessages((prev) => prev.map((m) => (m.id === streamMsgId ? updater(m) : m)));
      };

      let receivedDone = false;
      try {
        const res = await apiFetch('/api/chat/stream', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
          body: JSON.stringify({ agentId: selectedAgentId, message: text }),
        });

        const contentType = res.headers?.get?.('content-type') || '';
        if (res.ok && res.body && contentType.includes('text/event-stream')) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          const handleSseBlock = (block: string) => {
            const lines = block.split('\n');
            let eventName = 'message';
            const dataLines: string[] = [];
            for (const line of lines) {
              if (line.startsWith('event:')) {
                eventName = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trim());
              }
            }
            if (dataLines.length === 0) return;
            const rawData = dataLines.join('\n');
            let parsed: Record<string, unknown> = {};
            try {
              parsed = JSON.parse(rawData) as Record<string, unknown>;
            } catch {
              return;
            }

            if (eventName === 'tool_call') {
              const tcId = typeof parsed.id === 'string' ? parsed.id : undefined;
              const tcName = typeof parsed.tool === 'string' ? parsed.tool : 'tool';
              const tcArgs =
                parsed.args && typeof parsed.args === 'object'
                  ? (parsed.args as Record<string, unknown>)
                  : {};
              updateStreamMsg((msg) => {
                const existing = msg.toolCalls || [];
                const idx = existing.findIndex((t) => (tcId && t.id === tcId) || t.tool === tcName);
                const nextEntry = {
                  id: tcId,
                  tool: tcName,
                  args: tcArgs,
                  status: 'running' as const,
                };
                const nextTools =
                  idx >= 0
                    ? existing.map((t, i) => (i === idx ? { ...t, ...nextEntry } : t))
                    : [...existing, nextEntry];
                return { ...msg, toolCalls: nextTools };
              });
            } else if (eventName === 'tool_result') {
              const tcId = typeof parsed.id === 'string' ? parsed.id : undefined;
              const tcName = typeof parsed.tool === 'string' ? parsed.tool : 'tool';
              const tcArgs =
                parsed.args && typeof parsed.args === 'object'
                  ? (parsed.args as Record<string, unknown>)
                  : {};
              const tcResult = typeof parsed.result === 'string' ? parsed.result : undefined;
              const tcDuration = typeof parsed.durationMs === 'number' ? parsed.durationMs : undefined;
              updateStreamMsg((msg) => {
                const existing = msg.toolCalls || [];
                const idx = existing.findIndex((t) => (tcId && t.id === tcId) || t.tool === tcName);
                const nextEntry = {
                  id: tcId,
                  tool: tcName,
                  args: tcArgs,
                  result: tcResult,
                  durationMs: tcDuration,
                  status: 'completed' as const,
                };
                const nextTools =
                  idx >= 0
                    ? existing.map((t, i) => (i === idx ? { ...t, ...nextEntry } : t))
                    : [...existing, nextEntry];
                return { ...msg, toolCalls: nextTools };
              });
            } else if (eventName === 'delta') {
              const chunk = typeof parsed.chunk === 'string' ? parsed.chunk : '';
              if (chunk) {
                updateStreamMsg((msg) => ({ ...msg, content: `${msg.content}${chunk}` }));
              }
            } else if (eventName === 'done') {
              receivedDone = true;
              const finalContent = typeof parsed.content === 'string' ? parsed.content : undefined;
              const finalReasoning = Array.isArray(parsed.reasoningSteps)
                ? parsed.reasoningSteps.filter((s): s is string => typeof s === 'string')
                : undefined;
              const finalTools = Array.isArray(parsed.toolCalls)
                ? (parsed.toolCalls as ChatMessage['toolCalls'])
                : undefined;
              updateStreamMsg((msg) => ({
                ...msg,
                id: typeof parsed.id === 'string' ? parsed.id : msg.id,
                content: finalContent ?? msg.content,
                timestamp: typeof parsed.timestamp === 'string' ? parsed.timestamp : msg.timestamp,
                reasoningSteps: finalReasoning ?? msg.reasoningSteps,
                toolCalls: finalTools ?? msg.toolCalls,
                isStreaming: false,
              }));
            } else if (eventName === 'error') {
              const errMsg = typeof parsed.message === 'string' ? parsed.message : 'Stream error';
              updateStreamMsg((msg) => ({
                ...msg,
                content: msg.content || errMsg,
                isStreaming: false,
              }));
            }
          };

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
            let sepIdx = buffer.indexOf('\n\n');
            while (sepIdx !== -1) {
              const block = buffer.slice(0, sepIdx).trim();
              buffer = buffer.slice(sepIdx + 2);
              if (block) handleSseBlock(block);
              sepIdx = buffer.indexOf('\n\n');
            }
          }
          if (buffer.trim()) {
            handleSseBlock(buffer.trim());
          }
          updateStreamMsg((msg) => (msg.isStreaming ? { ...msg, isStreaming: false } : msg));
          setIsThinking(false);
          return;
        }
      } catch {
        // Fall through to standard POST /api/chat
      }

      try {
        const res = await apiFetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agentId: selectedAgentId, message: text }),
        });
        const data = (await res.json()) as ChatMessage;
        setMessages((prev) =>
          prev.map((m) => (m.id === streamMsgId ? { ...data, isStreaming: false } : m))
        );
      } catch {
        updateStreamMsg((msg) => ({
          ...msg,
          id: 'msg_res_' + Date.now(),
          content:
            msg.content ||
            `Received instruction. Unable to reach live backend chat endpoint for **${currentConfig.model.model}**; inspect Diagnostics if the container is offline.`,
          reasoningSteps:
            msg.reasoningSteps && msg.reasoningSteps.length > 0
              ? msg.reasoningSteps
              : [
                  `1. Parse input: "${text.slice(0, 40)}"`,
                  `2. Query active SKILL.md repository (${installedSkillsCount} loaded)`,
                  '3. Streaming backend unavailable; returned local fallback',
                ],
          isStreaming: false,
        }));
      } finally {
        setIsThinking(false);
      }
    },
    [selectedAgentId, currentConfig.model.model, installedSkillsCount, setExecHistory, setMessages, setIsThinking]
  );

  return {
    handleRestoreLastKnownGoodConfig,
    handleRestoreSpecificCheckpoint,
    handleDeleteCheckpoint,
    handleSaveLastKnownGoodCheckpoint,
    handleExecuteAgentCommand,
    handleSendMessage,
  };
}
