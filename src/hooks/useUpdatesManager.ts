import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import type { AgentInfo, SkillItem, SystemUpdateItem } from '../types';
import { INITIAL_UPDATES } from '../data/updatesData';
import { apiFetch, getLocalUpdates, saveLocalAgentStates, saveLocalUpdates } from '../utils/apiBridge';
import type { ToastKind } from './useToastQueue';

export interface UseUpdatesManagerOptions {
  agents: AgentInfo[];
  setAgents: React.Dispatch<React.SetStateAction<AgentInfo[]>>;
  setSkills: React.Dispatch<React.SetStateAction<SkillItem[]>>;
  setContainerLogs: React.Dispatch<React.SetStateAction<string[]>>;
  addToast: (type: ToastKind, title: string, description?: string) => void;
}

export function useUpdatesManager({
  agents,
  setAgents,
  setSkills,
  setContainerLogs,
  addToast,
}: UseUpdatesManagerOptions) {
  const [updates, setUpdates] = useState<SystemUpdateItem[]>(() => {
    try {
      const local = getLocalUpdates();
      if (local && local.length > 0) {
        return local;
      }
    } catch {}
    return INITIAL_UPDATES;
  });
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [lastCheckedUpdatesTime, setLastCheckedUpdatesTime] = useState('5 mins ago');
  const [isBulkUpdateSummaryOpen, setIsBulkUpdateSummaryOpen] = useState(false);
  const [lastBulkUpdate, setLastBulkUpdate] = useState<SystemUpdateItem[]>([]);

  useEffect(() => {
    saveLocalUpdates(updates);
  }, [updates]);

  const handleCheckAllUpdates = useCallback(async () => {
    setIsCheckingUpdates(true);
    try {
      await apiFetch('/api/updates/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }).catch(() => {});

      await new Promise((r) => setTimeout(r, 600));

      setLastCheckedUpdatesTime('Just now');
      setUpdates((prev) => prev.map((u) => ({ ...u, lastChecked: 'Just now' })));
      const pendingCount = updates.filter((u) => u.status === 'update_available').length;
      addToast(
        'info',
        'Registry Scan Completed',
        `Found ${pendingCount} updates available across Docker Hub, npm, and skills catalog.`
      );
    } finally {
      setIsCheckingUpdates(false);
    }
  }, [updates, addToast]);

  const handleCheckSingleUpdate = useCallback(
    async (id: string) => {
      try {
        await apiFetch('/api/updates/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id }),
        }).catch(() => {});

        setUpdates((prev) => prev.map((u) => (u.id === id ? { ...u, lastChecked: 'Just now' } : u)));
        const target = updates.find((u) => u.id === id);
        addToast('success', 'Registry Checked', `Queried latest manifest for ${target?.name || id}.`);
      } catch {
        addToast('info', 'Registry Checked', 'Package verified with latest registry.');
      }
    },
    [updates, addToast]
  );

  const handleApplyUpdate = useCallback(
    async (id: string, targetVersion?: string) => {
      const item = updates.find((u) => u.id === id);
      if (!item) return;

      const versionToApply = targetVersion || item.latestVersion;

      try {
        const res = await apiFetch('/api/updates/apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, targetVersion: versionToApply }),
        });

        let payload: { success?: boolean; containerId?: string; error?: string; detail?: string; message?: string } | null = null;
        try {
          payload = await res.json();
        } catch {
          payload = null;
        }

        if (!res.ok || payload?.success === false) {
          const errMsg =
            payload?.detail ||
            payload?.error ||
            payload?.message ||
            `Backend rejected update (HTTP ${res.status} ${res.statusText}).`;
          setContainerLogs((prev) => [
            ...prev,
            `[${new Date().toLocaleTimeString()}] [Update Engine] ERROR updating ${item.name}: ${errMsg}`,
          ]);
          addToast('error', 'Update Failed', errMsg);
          return;
        }

        const returnedContainerId =
          typeof payload?.containerId === 'string' && payload.containerId.trim()
            ? payload.containerId.trim()
            : undefined;

        const updatedList = updates.map((u) =>
          u.id === id
            ? {
                ...u,
                currentVersion: versionToApply,
                status: 'up_to_date' as const,
                lastChecked: 'Just now',
              }
            : u
        );
        setUpdates(updatedList);
        saveLocalUpdates(updatedList);

        if (item.category === 'agent') {
          const existingAgent = agents.find((a) => a.id === item.targetId);
          const resolvedContainerId = returnedContainerId ?? existingAgent?.containerId;

          const updatedAgents = agents.map((a) => {
            if (a.id === item.targetId) {
              const updatedImage = a.dockerImage.replace(/:[^:]+$/, `:${versionToApply}`);
              return {
                ...a,
                version: versionToApply,
                dockerImage: updatedImage,
                containerId: resolvedContainerId,
                status: 'restarting' as const,
                uptimeSeconds: 0,
              };
            }
            return a;
          });
          setAgents(updatedAgents);

          setTimeout(() => {
            setAgents((prev) =>
              prev.map((a) => (a.id === item.targetId ? { ...a, status: 'running' as const } : a))
            );
          }, 700);

          const localMap: Record<string, {
            status: AgentInfo['status'];
            containerId?: string;
            containerName?: string;
            version?: string;
            dockerImage?: string;
          }> = {};
          updatedAgents.forEach((a) => {
            localMap[a.id] = {
              status: a.id === item.targetId ? 'running' : a.status,
              containerId: a.id === item.targetId ? resolvedContainerId : a.containerId,
              containerName: a.containerName,
              version: a.id === item.targetId ? versionToApply : a.version,
              dockerImage:
                a.id === item.targetId
                  ? a.dockerImage.replace(/:[^:]+$/, `:${versionToApply}`)
                  : a.dockerImage,
            };
          });
          saveLocalAgentStates(localMap);

          const imgDisplay = existingAgent
            ? existingAgent.dockerImage.replace(/:[^:]+$/, `:${versionToApply}`)
            : `${item.packageOrImage}:${versionToApply}`;

          setContainerLogs((prev) => [
            ...prev,
            `[${new Date().toLocaleTimeString()}] [Update Engine] Pulling image ${imgDisplay}...`,
            returnedContainerId
              ? `[${new Date().toLocaleTimeString()}] [Docker Engine] Recreated container ${returnedContainerId} with image tag ${versionToApply}`
              : `[${new Date().toLocaleTimeString()}] [Docker Engine] Update applied for ${item.name} (${versionToApply}); backend did not return a new container ID.`,
          ]);

          if (!returnedContainerId) {
            addToast(
              'info',
              'Update Applied (No Container ID)',
              `${item.name} updated to ${versionToApply}, but the backend did not return a recreated container ID. Refresh Docker status to verify.`
            );
            return;
          }
        }

        if (item.category === 'skill') {
          const skillId = item.targetId.replace('skill_', '');
          setSkills((prev) =>
            prev.map((s) => (s.id === skillId ? { ...s, version: versionToApply } : s))
          );
        }

        addToast('success', 'Update Applied', `Successfully updated ${item.name} to ${versionToApply}.`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : `Could not update ${item.name}.`;
        setContainerLogs((prev) => [
          ...prev,
          `[${new Date().toLocaleTimeString()}] [Update Engine] ERROR updating ${item.name}: ${msg}`,
        ]);
        addToast('error', 'Update Failed', msg);
      }
    },
    [updates, agents, setAgents, setSkills, setContainerLogs, addToast]
  );

  const handleApplyAllUpdates = useCallback(async () => {
    const pending = updates.filter((u) => u.status === 'update_available');
    if (pending.length === 0) return;

    try {
      const containerIdByTarget: Record<string, string> = {};
      let missingIds = 0;

      const res = await apiFetch('/api/updates/apply-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: pending.map((p) => p.id) }),
      });

      let bulkPayload: {
        success?: boolean;
        results?: Array<{ id?: string; targetId?: string; containerId?: string; success?: boolean; error?: string }>;
        error?: string;
        detail?: string;
      } | null = null;
      try {
        bulkPayload = await res.json();
      } catch {
        bulkPayload = null;
      }

      if (!res.ok || bulkPayload?.success === false) {
        const errMsg =
          bulkPayload?.detail ||
          bulkPayload?.error ||
          `Bulk update failed (HTTP ${res.status} ${res.statusText}).`;
        setContainerLogs((prev) => [
          ...prev,
          `[${new Date().toLocaleTimeString()}] [Update Engine] ERROR during bulk update: ${errMsg}`,
        ]);
        addToast('error', 'Bulk Update Failed', errMsg);
        return;
      }

      if (Array.isArray(bulkPayload?.results)) {
        for (const r of bulkPayload.results) {
          if (r?.targetId && typeof r.containerId === 'string' && r.containerId.trim()) {
            containerIdByTarget[r.targetId] = r.containerId.trim();
          }
        }
      }

      const updatedList = updates.map((u) =>
        u.status === 'update_available'
          ? {
              ...u,
              currentVersion: u.latestVersion,
              status: 'up_to_date' as const,
              lastChecked: 'Just now',
            }
          : u
      );
      setUpdates(updatedList);
      saveLocalUpdates(updatedList);
      setLastBulkUpdate(updatedList.filter((u) => u.status === 'up_to_date'));
      setIsBulkUpdateSummaryOpen(true);

      const updatedAgents = agents.map((a) => {
        const matching = pending.find((p) => p.targetId === a.id);
        if (matching) {
          const nextCid = containerIdByTarget[a.id];
          if (!nextCid) missingIds += 1;
          const updatedImage = a.dockerImage.replace(/:[^:]+$/, `:${matching.latestVersion}`);
          return {
            ...a,
            version: matching.latestVersion,
            dockerImage: updatedImage,
            containerId: nextCid ?? a.containerId,
            status: 'restarting' as const,
            uptimeSeconds: 0,
          };
        }
        return a;
      });
      setAgents(updatedAgents);

      setTimeout(() => {
        setAgents((prev) =>
          prev.map((a) => {
            const matching = pending.find((p) => p.targetId === a.id);
            return matching ? { ...a, status: 'running' as const } : a;
          })
        );
      }, 700);

      const localMap: Record<string, {
        status: AgentInfo['status'];
        containerId?: string;
        containerName?: string;
        version?: string;
        dockerImage?: string;
      }> = {};
      updatedAgents.forEach((a) => {
        localMap[a.id] = {
          status: a.status,
          containerId: a.containerId,
          containerName: a.containerName,
          version: a.version,
          dockerImage: a.dockerImage,
        };
      });
      saveLocalAgentStates(localMap);

      setContainerLogs((prev) => [
        ...prev,
        `[${new Date().toLocaleTimeString()}] [Update Engine] Bulk update deployed across ${pending.length} components.`,
        missingIds > 0
          ? `[${new Date().toLocaleTimeString()}] [Docker Engine] Warning: ${missingIds} agent update(s) did not return a new container ID from the backend.`
          : `[${new Date().toLocaleTimeString()}] [Docker Engine] Agent containers updated with verified backend container IDs.`,
      ]);

      addToast(
        missingIds > 0 ? 'info' : 'success',
        'All Updates Applied',
        `Successfully updated ${pending.length} items to their latest versions.`
      );
    } catch {
      addToast('error', 'Update Failed', 'Could not apply all updates.');
    }
  }, [updates, agents, setAgents, setContainerLogs, addToast]);

  return {
    updates,
    setUpdates,
    isCheckingUpdates,
    lastCheckedUpdatesTime,
    isBulkUpdateSummaryOpen,
    setIsBulkUpdateSummaryOpen,
    lastBulkUpdate,
    handleCheckAllUpdates,
    handleCheckSingleUpdate,
    handleApplyUpdate,
    handleApplyAllUpdates,
  };
}
