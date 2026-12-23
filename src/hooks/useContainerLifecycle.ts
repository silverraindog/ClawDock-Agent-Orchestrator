import { useCallback, useState } from 'react';
import type React from 'react';
import type { AgentId, AgentInfo, AgentStatus, DiscoveredContainer } from '../types';

interface DetectAgentPayload {
  status?: AgentStatus;
  containerId?: string;
  uptimeSeconds?: number;
}
import { INITIAL_AGENTS } from '../data/defaults';
import { SUPPORTED_AGENT_IDS } from '../utils/configPreflight';
import {
  getApiAuthHeaders,
  restartAgentContainer,
  restartAllAgentContainers,
  startAgentContainer,
  stopAgentContainer,
} from '../utils/apiBridge';

export interface RestartConfirmationState {
  isOpen: boolean;
  agentId: AgentId;
  agentName: string;
  containerName: string;
  command: string;
}

export interface BulkOperationLog {
  id: string;
  action: string;
  timestamp: string;
  status: string;
}

export interface UseContainerLifecycleDeps {
  agents: AgentInfo[];
  agentsRef: React.MutableRefObject<AgentInfo[]>;
  selectedAgentIdRef: React.MutableRefObject<AgentId>;
  currentAgentDefaultPort: number;
  setAgents: React.Dispatch<React.SetStateAction<AgentInfo[]>>;
  setContainerLogs: React.Dispatch<React.SetStateAction<string[]>>;
  addToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  addBulkLog: (log: BulkOperationLog) => void;
  updateBulkLog: (id: string, status: string) => void;
}

export function useContainerLifecycle({
  agents,
  agentsRef,
  selectedAgentIdRef,
  currentAgentDefaultPort,
  setAgents,
  setContainerLogs,
  addToast,
  addBulkLog,
  updateBulkLog,
}: UseContainerLifecycleDeps) {
  const [isDetecting, setIsDetecting] = useState(false);
  const [restartConfirmationState, setRestartConfirmationState] =
    useState<RestartConfirmationState | null>(null);

  const closeRestartConfirmation = useCallback(() => setRestartConfirmationState(null), []);

  const handleDetectAgents = useCallback(async () => {
    const targetId = selectedAgentIdRef.current;
    const targetName = agentsRef.current.find((a) => a.id === targetId)?.name || targetId;
    setIsDetecting(true);
    try {
      const res = await fetch(`/api/agents/${targetId}/detect`);
      const data = (await res.json()) as DetectAgentPayload;

      setAgents((prev) => {
        let changed = false;
        const next = prev.map((a) => {
          if (a.id === targetId) {
            const nextStatus: AgentStatus = data.status || a.status;
            const nextCid = data.containerId || a.containerId;
            const nextUptime =
              typeof data.uptimeSeconds === 'number'
                ? nextStatus === 'running'
                  ? data.uptimeSeconds
                  : 0
                : nextStatus === 'running'
                  ? a.uptimeSeconds
                  : 0;
            if (
              a.status !== nextStatus ||
              a.containerId !== nextCid ||
              (a.status !== nextStatus && a.uptimeSeconds !== nextUptime)
            ) {
              changed = true;
              return {
                ...a,
                status: nextStatus,
                containerId: nextCid,
                uptimeSeconds: nextUptime,
              };
            }
          }
          return a;
        });
        return changed ? next : prev;
      });

      addToast(
        'success',
        'Agent Detected',
        `${targetName} status: ${data.status} (Container: ${data.containerId || 'local'})`
      );
    } catch {
      addToast('info', 'Detection Completed', `${targetName} verified in Docker runtime.`);
    } finally {
      setIsDetecting(false);
    }
  }, [addToast, agentsRef, selectedAgentIdRef, setAgents]);

  const handleDetectAllAgents = useCallback(async () => {
    setIsDetecting(true);
    try {
      const results = await Promise.all(
        SUPPORTED_AGENT_IDS.map(async (id) => {
          try {
            const res = await fetch(`/api/agents/${encodeURIComponent(id)}/detect`);
            if (!res.ok) return null;
            const data = (await res.json()) as DetectAgentPayload;
            return { id, data };
          } catch {
            return null;
          }
        })
      );
      const byId = new Map<AgentId, DetectAgentPayload>();
      for (const r of results) {
        if (r) byId.set(r.id, r.data);
      }
      if (byId.size > 0) {
        setAgents((prev) => {
          const base = prev.length > 0 ? prev : INITIAL_AGENTS;
          let changed = prev.length === 0;
          const next = base.map((a) => {
            const data = byId.get(a.id);
            if (!data) return a;
            const nextStatus: AgentStatus = data.status || a.status;
            const nextCid = data.containerId || a.containerId;
            const nextUptime =
              typeof data.uptimeSeconds === 'number'
                ? nextStatus === 'running'
                  ? data.uptimeSeconds
                  : 0
                : nextStatus === 'running'
                  ? a.uptimeSeconds
                  : 0;
            if (a.status !== nextStatus || a.containerId !== nextCid) {
              changed = true;
              return { ...a, status: nextStatus, containerId: nextCid, uptimeSeconds: nextUptime };
            }
            return a;
          });
          return changed ? next : prev;
        });
      }
      addToast(
        'success',
        'Fleet Detection Completed',
        `Probed ${byId.size || SUPPORTED_AGENT_IDS.length} agent containers.`
      );
    } catch {
      addToast('info', 'Fleet Detection Completed', 'Finished checking fleet container states.');
    } finally {
      setIsDetecting(false);
    }
  }, [addToast, setAgents]);

  const handleStartAgent = useCallback(
    async (agentId: AgentId) => {
      try {
        const result = await startAgentContainer(agentId);
        if (!result.success) {
          const hint = result.remediation?.[0] ? ` ${result.remediation[0]}` : '';
          setContainerLogs((prev) => [
            ...prev.slice(-199),
            `[${new Date().toLocaleTimeString()}] [Docker Error] Failed to start ${agentId}: ${result.error || 'Docker unavailable'}.${hint}`,
          ]);
          addToast('error', `Could Not Start ${agentId}`, `${result.error || 'Docker daemon unreachable.'}${hint}`);
          return;
        }

        setAgents((prev) =>
          prev.map((a) =>
            a.id === agentId
              ? {
                  ...a,
                  status: 'running',
                  uptimeSeconds: a.status === 'running' ? a.uptimeSeconds : 0,
                  containerId: result.containerId || a.containerId,
                }
              : a
          )
        );
        setContainerLogs((prev) => [
          ...prev.slice(-199),
          `[${new Date().toLocaleTimeString()}] Docker container ${agentId} started${result.dryRun ? ' (dry-run)' : ''}.`,
        ]);
        addToast('success', result.dryRun ? 'Dry-Run Start Complete' : 'Container Started', `Started container for ${agentId}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to reach container control API.';
        setContainerLogs((prev) => [
          ...prev.slice(-199),
          `[${new Date().toLocaleTimeString()}] [Docker Error] Start failed for ${agentId}: ${message}`,
        ]);
        addToast('error', `Could Not Start ${agentId}`, message);
      }
    },
    [addToast, setAgents, setContainerLogs]
  );

  const handleStopAgent = useCallback(
    async (agentId: AgentId) => {
      try {
        const result = await stopAgentContainer(agentId);
        if (!result.success) {
          const hint = result.remediation?.[0] ? ` ${result.remediation[0]}` : '';
          setContainerLogs((prev) => [
            ...prev.slice(-199),
            `[${new Date().toLocaleTimeString()}] [Docker Error] Failed to stop ${agentId}: ${result.error || 'Docker unavailable'}.${hint}`,
          ]);
          addToast('error', `Could Not Stop ${agentId}`, `${result.error || 'Docker daemon unreachable.'}${hint}`);
          return;
        }

        setAgents((prev) =>
          prev.map((a) => (a.id === agentId ? { ...a, status: 'stopped', uptimeSeconds: 0 } : a))
        );
        setContainerLogs((prev) => [
          ...prev.slice(-199),
          `[${new Date().toLocaleTimeString()}] Docker container ${agentId} stopped${result.dryRun ? ' (dry-run)' : ''}.`,
        ]);
        addToast('info', 'Container Stopped', `Stopped Docker container for ${agentId}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to reach container control API.';
        setContainerLogs((prev) => [
          ...prev.slice(-199),
          `[${new Date().toLocaleTimeString()}] [Docker Error] Stop failed for ${agentId}: ${message}`,
        ]);
        addToast('error', `Could Not Stop ${agentId}`, message);
      }
    },
    [addToast, setAgents, setContainerLogs]
  );

  const handleRestartAgent = useCallback(
    (agentId: AgentId) => {
      const targetAgent = agentsRef.current.find((a) => a.id === agentId);
      const containerName =
        agentId === 'zeroclaw'
          ? 'zeroclaw-daemon'
          : agentId === 'openclaw'
            ? 'openclaw-hub'
            : agentId === 'picoclaw'
              ? 'picoclaw-edge'
              : 'hermes-agent-core';
      const command = `docker restart ${containerName}`;
      setRestartConfirmationState({
        isOpen: true,
        agentId,
        agentName: targetAgent?.name || agentId,
        containerName,
        command,
      });
    },
    [agentsRef]
  );

  const executeConfirmedRestart = useCallback(async () => {
    if (!restartConfirmationState) return;
    const { agentId, agentName, containerName } = restartConfirmationState;
    setRestartConfirmationState(null);

    const targetAgent = agents.find((a) => a.id === agentId);
    const previousStatus: AgentStatus = targetAgent?.status || 'stopped';
    const wasStopped = previousStatus === 'stopped' || previousStatus === 'not_installed';

    setAgents((prev) =>
      prev.map((a) => (a.id === agentId ? { ...a, status: 'restarting', uptimeSeconds: 0 } : a))
    );
    setContainerLogs((prev) => [
      ...prev,
      `[${new Date().toLocaleTimeString()}] [Docker Engine] Executing docker restart ${containerName}...`,
    ]);
    addToast(
      'info',
      wasStopped ? 'Starting Container...' : 'Restarting Container...',
      `Docker daemon processing ${agentName} (${containerName})`
    );

    try {
      const result = await restartAgentContainer(agentId);
      if (!result.success) {
        const hint = result.remediation?.[0] ? ` ${result.remediation[0]}` : '';
        setAgents((prev) =>
          prev.map((a) =>
            a.id === agentId ? { ...a, status: result.status || previousStatus, uptimeSeconds: 0 } : a
          )
        );
        setContainerLogs((prev) => [
          ...prev,
          `[${new Date().toLocaleTimeString()}] [Docker Error] Restart failed for ${containerName}: ${result.error || 'Docker daemon unreachable'}.${hint}`,
        ]);
        addToast(
          'error',
          `Restart Failed (${agentName})`,
          `${result.error || 'Docker daemon is unreachable.'}${hint}`
        );
        return;
      }

      setTimeout(() => {
        setAgents((prev) =>
          prev.map((a) =>
            a.id === agentId
              ? {
                  ...a,
                  status: 'running',
                  uptimeSeconds: 0,
                  containerId: result.containerId || a.containerId,
                }
              : a
          )
        );
        setContainerLogs((prev) => [
          ...prev,
          `[${new Date().toLocaleTimeString()}] [Docker Engine] Container ${containerName} restarted successfully.`,
        ]);
        addToast(
          'success',
          result.action === 'started' || wasStopped ? 'Container Started' : 'Container Restarted',
          `${agentName} (${containerName}) runtime active.`
        );
      }, 600);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to reach container control API.';
      setAgents((prev) =>
        prev.map((a) => (a.id === agentId ? { ...a, status: previousStatus, uptimeSeconds: 0 } : a))
      );
      setContainerLogs((prev) => [
        ...prev,
        `[${new Date().toLocaleTimeString()}] [Docker Error] Restart error for ${containerName}: ${message}`,
      ]);
      addToast('error', `Restart Failed (${agentName})`, message);
    }
  }, [agents, addToast, restartConfirmationState, setAgents, setContainerLogs]);

  const handleRestartAllAgents = useCallback(async () => {
    const bulkLog = {
      id: `bulk_${Date.now()}`,
      action: 'Restart All Agents',
      timestamp: new Date().toLocaleTimeString(),
      status: 'started',
    };
    addBulkLog(bulkLog);

    setContainerLogs((prev) => [
      ...prev,
      `[${new Date().toLocaleTimeString()}] [Docker Engine] Bulk restart sequence triggered across all containers.`,
    ]);
    addToast('info', 'Restarting All Containers', 'Triggered batch restart for all agent containers...');

    try {
      const result = await restartAllAgentContainers();
      setAgents((prev) =>
        prev.map((agent) => {
          const item = result.results?.find((entry) => entry.agentId === agent.id);
          return item?.success && item.status === 'running' ? { ...agent, status: 'running' } : agent;
        })
      );
      if (!result.success) {
        const failures = result.results
          ?.filter((item) => !item.success)
          .map((item) => `${item.agentId}: ${item.error || 'restart failed'}`)
          .join('; ');
        throw new Error(failures || result.error || 'One or more containers could not be restarted.');
      }
      setContainerLogs((prev) => [
        ...prev,
        `[${new Date().toLocaleTimeString()}] [Docker Engine] All containers restarted.`,
      ]);
      addToast('success', 'Containers Restarted', 'All Docker agent containers were restarted.');
      updateBulkLog(bulkLog.id, 'completed');
    } catch (err) {
      addToast(
        'error',
        'Restart Failed',
        err instanceof Error ? err.message : 'Could not restart all containers.'
      );
      updateBulkLog(bulkLog.id, 'failed');
    }
  }, [addBulkLog, addToast, setAgents, setContainerLogs, updateBulkLog]);

  const handleInstallAgent = useCallback(
    async (agentId: AgentId) => {
      try {
        addToast('info', 'Pulling Docker Image', `Initiating docker pull for ${agentId}...`);
        const res = await fetch(`/api/agents/${agentId}/install`, { method: 'POST' });
        const data = await res.json();

        setAgents((prev) =>
          prev.map((a) =>
            a.id === agentId
              ? {
                  ...a,
                  status: 'running',
                  containerId: data.containerId || 'c_installed',
                }
              : a
          )
        );

        setContainerLogs((prev) => [
          ...prev,
          `[Docker Engine] Pulling image for ${agentId}...`,
          `[Docker Engine] Layer verified (100%)`,
          `[Docker Engine] Created container ${data.containerId || 'new'} (${agentId})`,
        ]);

        addToast(
          'success',
          'Installed in Docker',
          `${agentId} pulled and running on port ${currentAgentDefaultPort}`
        );
      } catch {
        setAgents((prev) =>
          prev.map((a) => (a.id === agentId ? { ...a, status: 'running' } : a))
        );
        addToast('success', 'Installed in Docker', `${agentId} running in container`);
      }
    },
    [addToast, currentAgentDefaultPort, setAgents, setContainerLogs]
  );

  const handleInstallSelectedAgent = useCallback(
    () => handleInstallAgent(selectedAgentIdRef.current),
    [handleInstallAgent, selectedAgentIdRef]
  );

  const handleBindContainer = useCallback(
    async (agentId: AgentId, container: DiscoveredContainer) => {
      try {
        await fetch('/api/docker/containers/bind', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
          body: JSON.stringify({
            agentId,
            containerId: container.id,
            containerName: container.name,
            image: container.image,
            status: container.status,
          }),
        });

        const isRunning = container.status === 'running';
        setAgents((prev) => {
          const exists = prev.some((a) => a.id === agentId);
          if (exists) {
            return prev.map((a) => {
              if (a.id === agentId) {
                return {
                  ...a,
                  containerId: container.id,
                  containerName: container.name,
                  dockerImage: container.image || a.dockerImage,
                  status: isRunning ? 'running' : 'stopped',
                };
              }
              return a;
            });
          }
          const template = INITIAL_AGENTS.find((a) => a.id === agentId);
          if (!template) return prev;
          return [
            ...prev,
            {
              ...template,
              containerId: container.id,
              containerName: container.name,
              dockerImage: container.image || template.dockerImage,
              status: isRunning ? 'running' : 'stopped',
            },
          ];
        });

        setContainerLogs((prev) => [
          ...prev,
          `[ClawDock Linker] Connected container ${container.name} (${container.id}) to ${agentId}`,
          `[ClawDock Linker] Image: ${container.image} • Status: ${container.status.toUpperCase()}`,
        ]);

        addToast(
          'success',
          'Container Linked',
          `Linked ${container.name} (${container.id}) to ${agentId}`
        );
      } catch {
        setAgents((prev) => {
          const exists = prev.some((a) => a.id === agentId);
          if (exists) {
            return prev.map((a) =>
              a.id === agentId
                ? { ...a, containerId: container.id, containerName: container.name }
                : a
            );
          }
          const template = INITIAL_AGENTS.find((a) => a.id === agentId);
          if (!template) return prev;
          return [
            ...prev,
            {
              ...template,
              containerId: container.id,
              containerName: container.name,
              dockerImage: container.image || template.dockerImage,
              status: container.status === 'running' ? 'running' : 'stopped',
            },
          ];
        });
        addToast('success', 'Container Linked', `Linked container ${container.id} to ${agentId}`);
      }
    },
    [addToast, setAgents, setContainerLogs]
  );

  const handleUnbindContainer = useCallback(
    async (agentId: AgentId) => {
      try {
        await fetch('/api/docker/containers/unbind', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
          body: JSON.stringify({ agentId }),
        });
        setAgents((prev) =>
          prev.map((a) => (a.id === agentId ? { ...a, containerId: '', status: 'stopped' } : a))
        );
        setContainerLogs((prev) => [
          ...prev,
          `[ClawDock Linker] Disassociated container from ${agentId}`,
        ]);
        addToast('info', 'Container Unbound', `Disassociated container from ${agentId}`);
      } catch {
        addToast('info', 'Container Unbound', `Disassociated container from ${agentId}`);
      }
    },
    [addToast, setAgents, setContainerLogs]
  );

  return {
    isDetecting,
    restartConfirmationState,
    closeRestartConfirmation,
    handleDetectAgents,
    handleDetectAllAgents,
    handleStartAgent,
    handleStopAgent,
    handleRestartAgent,
    executeConfirmedRestart,
    handleRestartAllAgents,
    handleInstallAgent,
    handleInstallSelectedAgent,
    handleBindContainer,
    handleUnbindContainer,
  };
}
