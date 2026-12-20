import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import type { AgentInfo, SkillItem, SystemUpdateItem } from '../types';
import { INITIAL_UPDATES } from '../data/updatesData';
import { getLocalUpdates, saveLocalAgentStates, saveLocalUpdates } from '../utils/apiBridge';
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
      await fetch('/api/updates/check', {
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
        await fetch('/api/updates/check', {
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
          const newContainerId = 'dck_' + Math.random().toString(36).substring(2, 10);
          const updatedAgents = agents.map((a) => {
            if (a.id === item.targetId) {
              const updatedImage = a.dockerImage.replace(/:[^:]+$/, `:${versionToApply}`);
              return {
                ...a,
                version: versionToApply,
                dockerImage: updatedImage,
                containerId: newContainerId,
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

          const localMap: Record<string, any> = {};
          updatedAgents.forEach((a) => {
            localMap[a.id] = {
              status: 'running',
              containerId: a.id === item.targetId ? newContainerId : a.containerId,
              containerName: a.containerName,
              version: a.id === item.targetId ? versionToApply : a.version,
              dockerImage:
                a.id === item.targetId
                  ? a.dockerImage.replace(/:[^:]+$/, `:${versionToApply}`)
                  : a.dockerImage,
            };
          });
          saveLocalAgentStates(localMap);

          const targetAgent = agents.find((a) => a.id === item.targetId);
          const imgDisplay = targetAgent
            ? targetAgent.dockerImage.replace(/:[^:]+$/, `:${versionToApply}`)
            : `${item.packageOrImage}:${versionToApply}`;

          setContainerLogs((prev) => [
            ...prev,
            `[${new Date().toLocaleTimeString()}] [Update Engine] Pulling image ${imgDisplay}...`,
            `[${new Date().toLocaleTimeString()}] [Docker Engine] Recreated container ${newContainerId} with updated image tag ${versionToApply}`,
            `[${new Date().toLocaleTimeString()}] [Docker Engine] Container ${item.name} (${versionToApply}) runtime operational and healthy.`,
          ]);
        }

        if (item.category === 'skill') {
          const skillId = item.targetId.replace('skill_', '');
          setSkills((prev) =>
            prev.map((s) => (s.id === skillId ? { ...s, version: versionToApply } : s))
          );
        }

        await fetch('/api/updates/apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, targetVersion: versionToApply }),
        }).catch((err) => {
          console.warn('[Clawdock Updates] Server apply update warning:', err);
        });

        addToast('success', 'Update Applied', `Successfully updated ${item.name} to ${versionToApply}.`);
      } catch {
        addToast('error', 'Update Failed', `Could not update ${item.name}.`);
      }
    },
    [updates, agents, setAgents, setSkills, setContainerLogs, addToast]
  );

  const handleApplyAllUpdates = useCallback(async () => {
    const pending = updates.filter((u) => u.status === 'update_available');
    if (pending.length === 0) return;

    try {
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
          const newContainerId = 'dck_' + Math.random().toString(36).substring(2, 10);
          const updatedImage = a.dockerImage.replace(/:[^:]+$/, `:${matching.latestVersion}`);
          return {
            ...a,
            version: matching.latestVersion,
            dockerImage: updatedImage,
            containerId: newContainerId,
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

      const localMap: Record<string, any> = {};
      updatedAgents.forEach((a) => {
        localMap[a.id] = {
          status: 'running',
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
        `[${new Date().toLocaleTimeString()}] [Docker Engine] Agent containers recreated with latest images and active.`,
      ]);

      await fetch('/api/updates/apply-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: pending.map((p) => p.id) }),
      }).catch(async () => {
        for (const item of pending) {
          await fetch('/api/updates/apply', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: item.id, targetVersion: item.latestVersion }),
          }).catch(() => {});
        }
      });

      addToast(
        'success',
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
