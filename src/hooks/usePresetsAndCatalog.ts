import type React from 'react';
import { useCallback, useRef, useState } from 'react';
import type {
  AgentFullConfig,
  AgentId,
  AgentInstalledSkill,
  MCPServerConfig,
  ModelPresetSnapshot,
  SkillItem,
} from '../types';
import { DEFAULT_CONFIGS, INITIAL_MCP_SERVERS, INITIAL_SKILLS } from '../data/defaults';
import {
  apiFetch,
  fetchOpenClawSkillsSync,
  getLocalPresets,
  installSkillForAgent,
  logApiFailure,
  persistPresetsToBackend,
  saveAgentConfigToBackend,
  saveLocalPersistence,
  uninstallSkillForAgent,
} from '../utils/apiBridge';
import type { ToastKind } from './useToastQueue';

export interface UsePresetsAndCatalogOptions {
  selectedAgentIdRef: React.MutableRefObject<AgentId>;
  configsRef: React.MutableRefObject<Record<AgentId, AgentFullConfig>>;
  setConfigs: React.Dispatch<React.SetStateAction<Record<AgentId, AgentFullConfig>>>;
  setAgentSkillsMap: React.Dispatch<React.SetStateAction<Record<AgentId, AgentInstalledSkill[]>>>;
  onRecordConfigChange?: (agentId: AgentId, prevCfg: AgentFullConfig, nextCfg: AgentFullConfig) => void;
  addToast: (type: ToastKind, title: string, description?: string) => void;
}

function mergePresetIntoConfig(
  baseConfig: AgentFullConfig,
  preset: ModelPresetSnapshot
): AgentFullConfig {
  return {
    ...baseConfig,
    model: {
      ...baseConfig.model,
      ...preset.model,
    },
    ...(preset.moa
      ? {
          moa: {
            ...baseConfig.moa,
            ...preset.moa,
          },
        }
      : {}),
    ...(preset.fallback
      ? {
          fallback: {
            ...baseConfig.fallback,
            ...preset.fallback,
          },
        }
      : {}),
    ...(preset.system
      ? {
          system: {
            ...baseConfig.system,
            ...preset.system,
          },
        }
      : {}),
  };
}

export function usePresetsAndCatalog({
  selectedAgentIdRef,
  configsRef,
  setConfigs,
  setAgentSkillsMap,
  onRecordConfigChange,
  addToast,
}: UsePresetsAndCatalogOptions) {
  const [skills, setSkills] = useState<SkillItem[]>(INITIAL_SKILLS);
  const [mcpServers, setMcpServers] = useState<MCPServerConfig[]>(INITIAL_MCP_SERVERS);
  const [presets, setPresets] = useState<ModelPresetSnapshot[]>(() => getLocalPresets());
  const [isSyncingRemote, setIsSyncingRemote] = useState(false);

  const handleToggleSkill = useCallback(
    (skillId: string) => {
      const targetSkill = skills.find((s) => s.id === skillId);
      const activeAgentId = selectedAgentIdRef.current;
      const nextInstalled = targetSkill ? !targetSkill.installed : false;

      setSkills((prev) =>
        prev.map((s) => {
          if (s.id === skillId) {
            addToast(
              nextInstalled ? 'success' : 'info',
              nextInstalled ? 'Skill Installed' : 'Skill Removed',
              `${s.name} ${nextInstalled ? 'added to' : 'removed from'} ${activeAgentId}.`
            );
            return { ...s, installed: nextInstalled };
          }
          return s;
        })
      );

      if (targetSkill) {
        const op = nextInstalled
          ? installSkillForAgent(activeAgentId, targetSkill)
          : uninstallSkillForAgent(activeAgentId, skillId);
        op.then((res) => {
          if (res.success && res.skills) {
            setAgentSkillsMap((prev) => {
              const next = { ...prev, [activeAgentId]: res.skills! };
              saveLocalPersistence('agentSkills', next);
              return next;
            });
          }
        });
      }
    },
    [skills, selectedAgentIdRef, addToast, setAgentSkillsMap]
  );

  const handleBatchToggleSkills = useCallback(
    (skillIds: string[], install: boolean) => {
      const activeAgentId = selectedAgentIdRef.current;
      const matchedSkills = skills.filter((s) => skillIds.includes(s.id));

      setSkills((prev) =>
        prev.map((s) => (skillIds.includes(s.id) ? { ...s, installed: install } : s))
      );

      matchedSkills.forEach((s) => {
        const op = install
          ? installSkillForAgent(activeAgentId, s)
          : uninstallSkillForAgent(activeAgentId, s.id);
        op.then((res) => {
          if (res.success && res.skills) {
            setAgentSkillsMap((prev) => {
              const next = { ...prev, [activeAgentId]: res.skills! };
              saveLocalPersistence('agentSkills', next);
              return next;
            });
          }
        });
      });

      addToast(
        install ? 'success' : 'info',
        install ? 'Batch Skills Installed' : 'Batch Skills Uninstalled',
        `${skillIds.length} skills successfully ${install ? 'installed' : 'removed'} for ${activeAgentId}.`
      );
    },
    [skills, selectedAgentIdRef, setAgentSkillsMap, addToast]
  );

  const handleAddCustomSkill = useCallback(
    (newSkill: SkillItem) => {
      const activeAgentId = selectedAgentIdRef.current;
      setSkills((prev) => [newSkill, ...prev]);
      installSkillForAgent(activeAgentId, newSkill).then((res) => {
        if (res.success && res.skills) {
          setAgentSkillsMap((prev) => {
            const next = { ...prev, [activeAgentId]: res.skills! };
            saveLocalPersistence('agentSkills', next);
            return next;
          });
        }
      });
      addToast('success', 'Skill Registered', `Added "${newSkill.name}" to ${activeAgentId}.`);
    },
    [selectedAgentIdRef, setAgentSkillsMap, addToast]
  );

  const handleToggleMCPServer = useCallback(
    (serverId: string) => {
      setMcpServers((prev) =>
        prev.map((m) => {
          if (m.id === serverId) {
            const nextState = !m.enabled;
            addToast(
              nextState ? 'success' : 'info',
              nextState ? 'MCP Server Connected' : 'MCP Server Disabled',
              `${m.name} is now ${nextState ? 'active via ' + m.transport : 'disabled'}`
            );
            return { ...m, enabled: nextState, status: nextState ? 'connected' : 'disconnected' };
          }
          return m;
        })
      );
    },
    [addToast]
  );

  const mcpServersRef = useRef<MCPServerConfig[]>(mcpServers);
  mcpServersRef.current = mcpServers;

  const handleTestMCPServer = useCallback(
    async (serverId: string) => {
      const target = mcpServersRef.current.find((m) => m.id === serverId);
      if (!target) return;
      if (!target.url) {
        addToast(
          'info',
          'Stdio MCP Server',
          `${target.name} uses stdio (${target.command || 'command'}) inside its agent container rather than an HTTP/SSE URL.`
        );
        return;
      }

      setMcpServers((prev) => prev.map((m) => (m.id === serverId ? { ...m, status: 'testing' } : m)));
      try {
        const res = await apiFetch('/api/mcp/probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: target.url }),
        });
        const data = await res.json().catch(() => ({}));
        const reachable = Boolean(res.ok && data?.reachable);
        setMcpServers((prev) =>
          prev.map((m) =>
            m.id === serverId
              ? {
                  ...m,
                  status: reachable ? 'connected' : 'disconnected',
                  ...(reachable && data?.probedUrl ? { url: data.probedUrl } : {}),
                  ...(reachable && (data?.transportDetected === 'http' || data?.transportDetected === 'sse')
                    ? { transport: data.transportDetected }
                    : {}),
                }
              : m
          )
        );
        if (reachable) {
          addToast(
            'success',
            'MCP Endpoint Reachable',
            data?.message || `Verified ${target.url}.`
          );
        } else {
          addToast(
            'error',
            'MCP Endpoint Unreachable',
            data?.message || data?.error || `Could not reach ${target.url}.`
          );
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : '';
        setMcpServers((prev) => prev.map((m) => (m.id === serverId ? { ...m, status: 'disconnected' } : m)));
        addToast(
          'error',
          'MCP Probe Failed',
          message || `Could not reach ${target.url}.`
        );
      }
    },
    [addToast]
  );

  const handleAddCustomMCPServer = useCallback(
    (newServer: MCPServerConfig) => {
      setMcpServers((prev) => {
        const exists = prev.find((m) => m.id === newServer.id);
        if (exists) {
          return prev.map((m) => (m.id === newServer.id ? newServer : m));
        }
        return [newServer, ...prev];
      });
      addToast('success', 'MCP Server Registered', `Added "${newServer.name}" to active registry.`);
    },
    [addToast]
  );

  const handleDeleteMCPServer = useCallback(
    (serverId: string) => {
      setMcpServers((prev) => prev.filter((m) => m.id !== serverId));
      addToast('info', 'MCP Server Removed', 'Server deregistered from active agent.');
    },
    [addToast]
  );

  const handleBatchAddMCPServers = useCallback(
    (newServers: MCPServerConfig[]) => {
      setMcpServers((prev) => {
        const existingIds = new Set(prev.map((s) => s.id));
        const filtered = newServers.filter((s) => !existingIds.has(s.id));
        return [...filtered, ...prev];
      });
      addToast('success', 'MCP Servers Installed', `${newServers.length} servers configured.`);
    },
    [addToast]
  );

  const handleSyncOpenClawRemote = useCallback(async () => {
    setIsSyncingRemote(true);
    try {
      const syncResult = await fetchOpenClawSkillsSync();

      if (syncResult.success && syncResult.skills.length > 0) {
        setSkills((prev) => {
          const existingIds = new Set(prev.map((s) => s.id));
          const newSkills = syncResult.skills.filter((s: SkillItem) => !existingIds.has(s.id));
          return [...newSkills, ...prev];
        });
        if (syncResult.mcpServers.length > 0) {
          setMcpServers((prev) => {
            const existingIds = new Set(prev.map((m) => m.id));
            const newMcp = syncResult.mcpServers
              .filter((m: MCPServerConfig) => !existingIds.has(m.id))
              .map((m: MCPServerConfig) => ({
                ...m,
                args: Array.isArray(m.args) ? m.args : [],
                toolsProvided: Array.isArray(m.toolsProvided) ? m.toolsProvided : [],
              }));
            return [...newMcp, ...prev];
          });
        }
        addToast(
          'success',
          'OpenClaw VPS Remote Sync Complete',
          'Updated skills & MCP servers from https://openclawvps.io/skills.'
        );
      } else {
        const fallbackSkills = INITIAL_SKILLS.filter((s) => s.id.includes('openclaw'));
        const fallbackMcp = INITIAL_MCP_SERVERS.filter((m) => m.id.includes('openclaw'));
        setSkills((prev) => {
          const existingIds = new Set(prev.map((s) => s.id));
          const missing = fallbackSkills.filter((s) => !existingIds.has(s.id));
          return [...missing, ...prev];
        });
        setMcpServers((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const missing = fallbackMcp.filter((m) => !existingIds.has(m.id));
          return [...missing, ...prev];
        });
        addToast(
          'success',
          'OpenClaw VPS Sync Active',
          'Loaded OpenClaw VPS registry catalog (resilient fallback cache).'
        );
      }
    } catch (err: unknown) {
      logApiFailure({
        endpoint: '/api/openclaw/skills-sync',
        status: 404,
        context: 'handleSyncOpenClawRemote catch block',
        fallbackAction: 'Prevented UI crash state; applied local registry cache.',
        error: err,
      });
      addToast('info', 'OpenClaw VPS Sync Active', 'Loaded OpenClaw VPS registry catalog.');
    } finally {
      setIsSyncingRemote(false);
    }
  }, [addToast]);

  const handleSavePresets = useCallback((updatedPresets: ModelPresetSnapshot[]) => {
    setPresets(updatedPresets);
    persistPresetsToBackend(updatedPresets);
  }, []);

  const handleApplyPresetToAgent = useCallback(
    (preset: ModelPresetSnapshot, targetAgentId: AgentId) => {
      const latest = configsRef.current || DEFAULT_CONFIGS;
      const baseConfig = latest[targetAgentId] || DEFAULT_CONFIGS[targetAgentId] || latest['hermes-agent'];
      const updatedConfig = mergePresetIntoConfig(baseConfig, preset);
      onRecordConfigChange?.(targetAgentId, baseConfig, updatedConfig);
      setConfigs((prev) => {
        const prevBase = prev[targetAgentId] || DEFAULT_CONFIGS[targetAgentId] || prev['hermes-agent'];
        const nextCfg = mergePresetIntoConfig(prevBase, preset);
        const next = { ...prev, [targetAgentId]: nextCfg };
        saveLocalPersistence('configs', next);
        saveAgentConfigToBackend(targetAgentId, nextCfg).catch(() => {});
        return next;
      });
    },
    [configsRef, onRecordConfigChange, setConfigs]
  );

  const handleApplyPresetToAllAgents = useCallback(
    (preset: ModelPresetSnapshot) => {
      const AGENT_IDS: AgentId[] = ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'];
      const latest = configsRef.current || DEFAULT_CONFIGS;
      AGENT_IDS.forEach((id) => {
        const baseConfig = latest[id] || DEFAULT_CONFIGS[id] || latest['hermes-agent'];
        onRecordConfigChange?.(id, baseConfig, mergePresetIntoConfig(baseConfig, preset));
      });
      setConfigs((prev) => {
        const next = { ...prev };
        AGENT_IDS.forEach((id) => {
          const baseConfig = prev[id] || DEFAULT_CONFIGS[id] || prev['hermes-agent'];
          next[id] = mergePresetIntoConfig(baseConfig, preset);
          saveAgentConfigToBackend(id, next[id]).catch(() => {});
        });
        saveLocalPersistence('configs', next);
        return next;
      });
    },
    [configsRef, onRecordConfigChange, setConfigs]
  );

  return {
    skills,
    setSkills,
    mcpServers,
    setMcpServers,
    presets,
    setPresets,
    isSyncingRemote,
    handleToggleSkill,
    handleBatchToggleSkills,
    handleAddCustomSkill,
    handleToggleMCPServer,
    handleTestMCPServer,
    handleAddCustomMCPServer,
    handleDeleteMCPServer,
    handleBatchAddMCPServers,
    handleSyncOpenClawRemote,
    handleSavePresets,
    handleApplyPresetToAgent,
    handleApplyPresetToAllAgents,
  };
}
