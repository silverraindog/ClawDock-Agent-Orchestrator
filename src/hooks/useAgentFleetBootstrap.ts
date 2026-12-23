import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import type {
  AgentFullConfig,
  AgentId,
  AgentInfo,
  LastKnownGoodConfigSnapshot,
  SystemUpdateItem,
} from '../types';
import { INITIAL_AGENTS } from '../data/defaults';
import {
  AgentExecResult,
  fetchAllAgentConfigs,
  fetchCheckpointHistory,
  fetchLastKnownGoodConfigs,
  fetchRuntimeAgentStates,
  fetchSystemUpdates,
  type LocalAgentStateSnapshot,
  saveLocalAgentStates,
  saveLocalPersistence,
  saveLocalUpdates,
} from '../utils/apiBridge';
import { useFleetStatusStream, type StreamedFleetPayload } from './useDiagnosticsStreams';

export interface UseAgentFleetBootstrapDeps {
  agents: AgentInfo[];
  agentsRef: React.MutableRefObject<AgentInfo[]>;
  configs: Record<AgentId, AgentFullConfig>;
  execHistory: AgentExecResult[];
  setAgents: React.Dispatch<React.SetStateAction<AgentInfo[]>>;
  setConfigs: React.Dispatch<React.SetStateAction<Record<AgentId, AgentFullConfig>>>;
  setSavedConfigs: React.Dispatch<React.SetStateAction<Record<AgentId, AgentFullConfig>>>;
  setUpdates: React.Dispatch<React.SetStateAction<SystemUpdateItem[]>>;
  setCheckpointHistoryMap: React.Dispatch<React.SetStateAction<Record<AgentId, LastKnownGoodConfigSnapshot[]>>>;
  setLastKnownGoodConfigs: React.Dispatch<React.SetStateAction<Record<AgentId, LastKnownGoodConfigSnapshot>>>;
  refreshDockerStatus: () => Promise<unknown>;
}

export function useAgentFleetBootstrap({
  agents,
  agentsRef,
  configs,
  execHistory,
  setAgents,
  setConfigs,
  setSavedConfigs,
  setUpdates,
  setCheckpointHistoryMap,
  setLastKnownGoodConfigs,
  refreshDockerStatus,
}: UseAgentFleetBootstrapDeps) {
  const [versionErrors, setVersionErrors] = useState<Record<string, boolean>>({});
  const [sidebarTransitionMap, setSidebarTransitionMap] = useState<Record<string, boolean>>({});
  const prevSidebarStatusMapRef = useRef<Record<string, string>>({});
  const consecutivePingFailuresRef = useRef<Map<string, number>>(new Map());

  // Track short-lived visual transition highlight when an agent's status flips
  useEffect(() => {
    const changedIds: string[] = [];
    for (const ag of agents) {
      const prev = prevSidebarStatusMapRef.current[ag.id];
      if (prev !== undefined && prev !== ag.status) {
        changedIds.push(ag.id);
      }
      prevSidebarStatusMapRef.current[ag.id] = ag.status;
    }
    if (changedIds.length === 0) return;

    setSidebarTransitionMap((prev) => {
      const next = { ...prev };
      for (const id of changedIds) next[id] = true;
      return next;
    });
    const timer = setTimeout(() => {
      setSidebarTransitionMap((prev) => {
        const next = { ...prev };
        for (const id of changedIds) delete next[id];
        return next;
      });
    }, 750);
    return () => clearTimeout(timer);
  }, [agents]);

  // Live 1s uptime ticker for running containers
  useEffect(() => {
    const interval = setInterval(() => {
      setAgents((prev) => {
        if (!prev.some((a) => a.status === 'running')) return prev;
        return prev.map((a) =>
          a.status === 'running' ? { ...a, uptimeSeconds: (a.uptimeSeconds || 0) + 1 } : a
        );
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [setAgents]);

  // Persist execHistory in localStorage
  useEffect(() => {
    try {
      localStorage.setItem('clawdock_exec_history', JSON.stringify(execHistory));
    } catch {}
  }, [execHistory]);

  const refreshAgentVersions = useCallback(
    async (targetId?: string) => {
      const agentIds = targetId ? [targetId] : ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'];
      for (const id of agentIds) {
        try {
          const url = `/api/agents/${id}/version`;
          const res = await fetch(url, {
            headers: { Accept: 'application/json' },
          });
          const contentType = res.headers.get('content-type') || '';
          if (res.ok && contentType.includes('application/json')) {
            const data = await res.json();
            if (data && data.success) {
              setVersionErrors((prev) => (prev[id] === false ? prev : { ...prev, [id]: false }));
              setAgents((prev) => {
                let changed = false;
                const next = prev.map((agent) => {
                  if (agent.id === id) {
                    const newVer = data.version || agent.version;
                    const newImg = data.dockerImage || agent.dockerImage;
                    if (agent.version !== newVer || agent.dockerImage !== newImg) {
                      changed = true;
                      return {
                        ...agent,
                        version: newVer,
                        dockerImage: newImg,
                      };
                    }
                  }
                  return agent;
                });
                return changed ? next : prev;
              });
            }
          } else {
            console.warn(
              `[App Version Poll] Endpoint ${url} returned status ${res.status} (Content-Type: ${contentType})`
            );
            setVersionErrors((prev) => (prev[id] === true ? prev : { ...prev, [id]: true }));
          }
        } catch (err: unknown) {
          console.warn(
            `[App Version Poll] Network or polling issue for agent "${id}":`,
            err instanceof Error ? err.message : err
          );
          setVersionErrors((prev) => (prev[id] === true ? prev : { ...prev, [id]: true }));
        }
      }
    },
    [setAgents]
  );

  // Initial hydration + 5s runtime polling + 30s version polling
  useEffect(() => {
    const arraysEqual = (a?: number[], b?: number[]) => {
      if (a === b) return true;
      if (!a || !b || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i += 1) {
        if (a[i] !== b[i]) return false;
      }
      return true;
    };

    const loadAgentStates = async () => {
      try {
        const agentStates = await fetchRuntimeAgentStates();
        if (agentStates && Object.keys(agentStates).length > 0) {
          setAgents((prev) => {
            const baseList: AgentInfo[] =
              prev.length > 0
                ? prev
                : INITIAL_AGENTS.filter((a) => agentStates[a.id] !== undefined);
            const effectiveList = baseList.length > 0 ? baseList : INITIAL_AGENTS;
            const existingIds = new Set(effectiveList.map((a) => a.id));
            const missingInitial = INITIAL_AGENTS.filter(
              (a) => !existingIds.has(a.id) && agentStates[a.id] !== undefined
            );
            const combinedList = [...effectiveList, ...missingInitial];

            let hasChanges = prev.length === 0 || missingInitial.length > 0;
            const updated = combinedList.map((a) => {
              const st = agentStates[a.id];
              if (st) {
                const ver = st.version || a.version;
                const img =
                  st.dockerImage ||
                  (ver ? a.dockerImage.replace(/:[^:]+$/, `:${ver}`) : a.dockerImage);
                const nextStatus = st.status || a.status;
                if (nextStatus === 'running') {
                  consecutivePingFailuresRef.current.set(a.id, 0);
                }
                const nextContainerId =
                  st.containerId !== undefined ? st.containerId : a.containerId;
                const nextUptimeHistory = st.uptimeHistory || a.uptimeHistory;
                const nextLatencyHistory = st.latencyHistory || a.latencyHistory;
                const nextUptimePct = st.uptimePct ?? a.uptimePct;
                const nextAvgLatencyMs = st.avgLatencyMs ?? a.avgLatencyMs;
                const serverUptime =
                  typeof st.uptimeSeconds === 'number'
                    ? st.uptimeSeconds
                    : undefined;
                const shouldSyncUptime =
                  serverUptime !== undefined &&
                  (nextStatus !== 'running' ||
                    a.status !== nextStatus ||
                    Math.abs((a.uptimeSeconds || 0) - serverUptime) > 3);
                const nextUptimeSeconds = shouldSyncUptime
                  ? nextStatus === 'running'
                    ? serverUptime
                    : 0
                  : a.uptimeSeconds;

                if (
                  a.status === nextStatus &&
                  a.containerId === nextContainerId &&
                  a.version === ver &&
                  a.dockerImage === img &&
                  a.uptimePct === nextUptimePct &&
                  a.avgLatencyMs === nextAvgLatencyMs &&
                  a.uptimeSeconds === nextUptimeSeconds &&
                  arraysEqual(a.uptimeHistory, nextUptimeHistory) &&
                  arraysEqual(a.latencyHistory, nextLatencyHistory)
                ) {
                  return a;
                }
                hasChanges = true;
                return {
                  ...a,
                  status: nextStatus,
                  containerId: nextContainerId,
                  version: ver,
                  dockerImage: img,
                  uptimeSeconds: nextUptimeSeconds,
                  uptimeHistory: nextUptimeHistory,
                  latencyHistory: nextLatencyHistory,
                  uptimePct: nextUptimePct,
                  avgLatencyMs: nextAvgLatencyMs,
                };
              }
              return a;
            });
            if (!hasChanges) {
              return prev;
            }
            const localMap: Record<string, LocalAgentStateSnapshot> = {};
            updated.forEach((a) => {
              localMap[a.id] = {
                status: a.status,
                containerId: a.containerId,
                containerName: a.containerName,
                version: a.version,
                dockerImage: a.dockerImage,
              };
            });
            saveLocalAgentStates(localMap);
            return updated;
          });
        }
      } catch (err: unknown) {
        console.warn(
          '[Clawdock Telemetry] /api/state sync check warning:',
          err instanceof Error ? err.message : err
        );
      }
    };

    loadAgentStates();

    fetchAllAgentConfigs()
      .then((loaded) => {
        if (loaded && Object.keys(loaded).length > 0) {
          const mergeLoaded = (prev: Record<AgentId, AgentFullConfig>) => {
            const merged: Record<string, AgentFullConfig> = { ...prev };
            for (const [key, cfg] of Object.entries(loaded)) {
              const prevCfg = prev[key as AgentId];
              merged[key] = {
                ...(prevCfg || {}),
                ...cfg,
                ...(prevCfg?.gateway || cfg.gateway
                  ? {
                      gateway:
                        prevCfg?.gateway && cfg.gateway
                          ? { ...prevCfg.gateway, ...cfg.gateway }
                          : cfg.gateway || prevCfg!.gateway,
                    }
                  : {}),
                fallback: {
                  ...(prevCfg?.fallback || {}),
                  ...(cfg.fallback || {}),
                  enabled: cfg.fallback?.enabled ?? prevCfg?.fallback?.enabled ?? false,
                  strategy: cfg.fallback?.strategy ?? prevCfg?.fallback?.strategy ?? 'on_error',
                  apiKey: cfg.fallback?.apiKey || prevCfg?.fallback?.apiKey || '',
                  baseUrl: cfg.fallback?.baseUrl || prevCfg?.fallback?.baseUrl || '',
                },
              };
            }
            return merged as Record<AgentId, AgentFullConfig>;
          };
          setConfigs(mergeLoaded);
          setSavedConfigs((prev) => JSON.parse(JSON.stringify(mergeLoaded(prev))));
        }
      })
      .catch((err) => {
        console.error('[Clawdock Config] fetchAllAgentConfigs failed:', err);
      });

    void refreshDockerStatus();

    fetchSystemUpdates()
      .then((serverUpdates) => {
        if (serverUpdates && serverUpdates.length > 0) {
          setUpdates((prev) => {
            const map = new Map(serverUpdates.map((u) => [u.id, u]));
            const merged = prev.map((u) => {
              const remote = map.get(u.id);
              if (remote) {
                return {
                  ...u,
                  currentVersion: remote.currentVersion || u.currentVersion,
                  latestVersion: remote.latestVersion || u.latestVersion,
                  status: remote.status || u.status,
                  lastChecked: remote.lastChecked || u.lastChecked,
                };
              }
              return u;
            });
            saveLocalUpdates(merged);
            return merged;
          });

          setAgents((prev) => {
            const updated = prev.map((a) => {
              const matching = serverUpdates.find((u) => u.targetId === a.id);
              if (matching && matching.status === 'up_to_date' && matching.currentVersion) {
                const updatedImage = a.dockerImage.replace(
                  /:[^:]+$/,
                  `:${matching.currentVersion}`
                );
                return {
                  ...a,
                  version: matching.currentVersion,
                  dockerImage: updatedImage,
                  status: a.status === 'stopped' ? 'running' : a.status,
                };
              }
              return a;
            });
            const localMap: Record<string, LocalAgentStateSnapshot> = {};
            updated.forEach((a) => {
              localMap[a.id] = {
                status: a.status,
                containerId: a.containerId,
                containerName: a.containerName,
                version: a.version,
                dockerImage: a.dockerImage,
              };
            });
            saveLocalAgentStates(localMap);
            return updated;
          });
        }
      })
      .catch((err) => {
        console.warn('[Clawdock Updates] Initial updates sync warning:', err);
      });

    fetchCheckpointHistory()
      .then((historyMap) => {
        if (historyMap && Object.keys(historyMap).length > 0) {
          setCheckpointHistoryMap(historyMap as Record<AgentId, LastKnownGoodConfigSnapshot[]>);
        }
      })
      .catch(() => {});

    fetchLastKnownGoodConfigs()
      .then((lkgcMap) => {
        if (lkgcMap && Object.keys(lkgcMap).length > 0) {
          setLastKnownGoodConfigs(lkgcMap as Record<AgentId, LastKnownGoodConfigSnapshot>);
        }
      })
      .catch(() => {});

    refreshAgentVersions();
  }, [
    refreshAgentVersions,
    refreshDockerStatus,
    setAgents,
    setCheckpointHistoryMap,
    setConfigs,
    setLastKnownGoodConfigs,
    setSavedConfigs,
    setUpdates,
  ]);

  useEffect(() => {
    saveLocalPersistence('configs', configs);
  }, [configs]);

  // 20-second lightweight Ping Mechanism verifying each agent container's responsiveness
  useEffect(() => {
    let disposed = false;
    let pingInFlight = false;
    const activeControllers = new Set<AbortController>();
    const FAILURE_THRESHOLD = 3;

    const pingAgentContainers = async () => {
      if (disposed || pingInFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const currentAgents = agentsRef.current || [];
      const targetAgents = currentAgents.filter(
        (a) => a.status === 'running' || a.status === 'warning'
      );
      if (targetAgents.length === 0) return;

      pingInFlight = true;
      try {
        const pingResults = await Promise.all(
          targetAgents.map(async (ag) => {
            const controller = new AbortController();
            activeControllers.add(controller);
            const timer = setTimeout(() => controller.abort(), 8000);
            try {
              const res = await fetch(`/api/agents/${encodeURIComponent(ag.id)}/logs?tail=1`, {
                method: 'GET',
                cache: 'no-store',
                signal: controller.signal,
              });
              return { id: ag.id, ok: res.ok || res.status === 200 || res.status === 304 };
            } catch {
              return { id: ag.id, ok: false };
            } finally {
              clearTimeout(timer);
              activeControllers.delete(controller);
            }
          })
        );

        if (disposed) return;

        const failures = consecutivePingFailuresRef.current;
        const warnIds = new Set<string>();
        const healthyIds = new Set<string>();

        for (const result of pingResults) {
          if (result.ok) {
            failures.set(result.id, 0);
            healthyIds.add(result.id);
          } else {
            const nextCount = (failures.get(result.id) || 0) + 1;
            failures.set(result.id, nextCount);
            if (nextCount >= FAILURE_THRESHOLD) {
              warnIds.add(result.id);
            }
          }
        }

        if (
          warnIds.size > 0 ||
          (healthyIds.size > 0 && currentAgents.some((a) => a.status === 'warning'))
        ) {
          setAgents((prev) => {
            let changed = false;
            const next = prev.map((a) => {
              if (warnIds.has(a.id) && a.status === 'running') {
                changed = true;
                return { ...a, status: 'warning' as const };
              }
              if (healthyIds.has(a.id) && a.status === 'warning') {
                changed = true;
                return { ...a, status: 'running' as const };
              }
              return a;
            });
            return changed ? next : prev;
          });
        }
      } finally {
        pingInFlight = false;
      }
    };

    void pingAgentContainers();
    return () => {
      disposed = true;
      activeControllers.forEach((c) => c.abort());
      activeControllers.clear();
    };
  }, [agentsRef, setAgents]);

  const handleFleetStream = useCallback(
    (payload: StreamedFleetPayload) => {
      const states = payload.agentStates;
      if (!states || typeof states !== 'object') return;
      setAgents((prev) => {
        let changed = false;
        const next = prev.map((agent) => {
          const incoming = states[agent.id];
          if (!incoming || typeof incoming !== 'object') return agent;
          const nextStatus =
            typeof incoming.status === 'string'
              ? (incoming.status as AgentInfo['status'])
              : agent.status;
          const nextCid =
            typeof incoming.containerId === 'string' && incoming.containerId.trim()
              ? incoming.containerId
              : agent.containerId;
          const nextVer =
            typeof incoming.version === 'string' && incoming.version.trim()
              ? incoming.version
              : agent.version;
          const nextCpu =
            typeof incoming.cpuUsagePct === 'number' ? incoming.cpuUsagePct : agent.cpuUsagePct;
          const nextMem =
            typeof incoming.memoryUsageMb === 'number' ? incoming.memoryUsageMb : agent.memoryUsageMb;
          if (
            nextStatus === agent.status &&
            nextCid === agent.containerId &&
            nextVer === agent.version &&
            nextCpu === agent.cpuUsagePct &&
            nextMem === agent.memoryUsageMb
          ) {
            return agent;
          }
          changed = true;
          return {
            ...agent,
            status: nextStatus,
            containerId: nextCid,
            version: nextVer,
            cpuUsagePct: nextCpu,
            memoryUsageMb: nextMem,
          };
        });
        return changed ? next : prev;
      });
    },
    [setAgents]
  );

  useFleetStatusStream(handleFleetStream);

  useEffect(() => {
    const localMap: Record<string, LocalAgentStateSnapshot> = {};
    agents.forEach((a) => {
      localMap[a.id] = {
        status: a.status,
        containerId: a.containerId,
        containerName: a.containerName,
        version: a.version,
      };
    });
    saveLocalAgentStates(localMap);
  }, [agents]);

  return {
    versionErrors,
    sidebarTransitionMap,
    refreshAgentVersions,
  };
}
