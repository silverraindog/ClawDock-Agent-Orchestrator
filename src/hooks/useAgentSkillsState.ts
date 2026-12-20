import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import type { AgentId, AgentInstalledSkill } from '../types';
import type { MainTab } from '../config/navigation';
import {
  ALLOWED_SKILL_AGENT_IDS,
  DEFAULT_AGENT_INSTALLED_SKILLS,
} from '../data/agentDefaultSkills';
import {
  fetchAgentInstalledSkills,
  getLocalPersistence,
  reinstallAgentSkill,
  saveLocalPersistence,
  uninstallSkillForAgent,
  upgradeAgentSkill,
  upgradeAllAgentSkills,
} from '../utils/apiBridge';
import type { ToastKind } from './useToastQueue';

export interface BusySkillAction {
  agentId: AgentId;
  skillId: string;
  type: 'upgrade' | 'reinstall' | 'upgrade-all' | 'remove';
}

export interface UseAgentSkillsStateOptions {
  selectedAgentId: AgentId;
  selectedAgentIdRef: React.MutableRefObject<AgentId>;
  currentTab: MainTab;
  addToast: (type: ToastKind, title: string, description?: string) => void;
}

export function useAgentSkillsState({
  selectedAgentId,
  selectedAgentIdRef,
  currentTab,
  addToast,
}: UseAgentSkillsStateOptions) {
  const [agentSkillsMap, setAgentSkillsMap] = useState<Record<AgentId, AgentInstalledSkill[]>>(() => {
    try {
      const local = getLocalPersistence()?.agentSkills;
      if (local && typeof local === 'object') {
        return {
          ...DEFAULT_AGENT_INSTALLED_SKILLS,
          ...local,
        };
      }
    } catch {}
    return DEFAULT_AGENT_INSTALLED_SKILLS;
  });
  const [loadingAgentSkills, setLoadingAgentSkills] = useState(false);
  const [busySkillAction, setBusySkillAction] = useState<BusySkillAction | null>(null);
  const [skillOperationLogs, setSkillOperationLogs] = useState<Partial<Record<AgentId, string[]>>>({});

  const loadAgentInstalledSkills = useCallback(async (agentId: AgentId, showSpinner: boolean = false) => {
    if (showSpinner) setLoadingAgentSkills(true);
    try {
      const result = await fetchAgentInstalledSkills(agentId);
      if (result.skills) {
        setAgentSkillsMap((prev) => {
          const next = { ...prev, [agentId]: result.skills };
          saveLocalPersistence('agentSkills', next);
          return next;
        });
      }
    } finally {
      if (showSpinner) setLoadingAgentSkills(false);
    }
  }, []);

  useEffect(() => {
    ALLOWED_SKILL_AGENT_IDS.forEach((id) => {
      void loadAgentInstalledSkills(id, id === selectedAgentIdRef.current);
    });
  }, [loadAgentInstalledSkills, selectedAgentIdRef]);

  useEffect(() => {
    void loadAgentInstalledSkills(selectedAgentId, currentTab === 'agent-skills');
  }, [selectedAgentId, currentTab, loadAgentInstalledSkills]);

  const handleUpgradeAgentSkill = useCallback(
    async (agentId: AgentId, skillId: string) => {
      setBusySkillAction({ agentId, skillId, type: 'upgrade' });
      try {
        const res = await upgradeAgentSkill(agentId, skillId);
        if (res.success && res.skills) {
          setAgentSkillsMap((prev) => {
            const next = { ...prev, [agentId]: res.skills! };
            saveLocalPersistence('agentSkills', next);
            return next;
          });
          if (res.logLines?.length) {
            setSkillOperationLogs((prev) => ({
              ...prev,
              [agentId]: [...res.logLines!, ...(prev[agentId] || [])].slice(0, 30),
            }));
          }
          addToast('success', 'Skill Upgraded', res.message || `Upgraded ${skillId} on ${agentId}.`);
        } else {
          addToast('error', 'Upgrade Failed', res.error || `Could not upgrade ${skillId} on ${agentId}.`);
        }
      } finally {
        setBusySkillAction(null);
      }
    },
    [addToast]
  );

  const handleUpgradeAllAgentSkills = useCallback(
    async (agentId: AgentId) => {
      setBusySkillAction({ agentId, skillId: '__all__', type: 'upgrade-all' });
      try {
        const res = await upgradeAllAgentSkills(agentId);
        if (res.success && res.skills) {
          setAgentSkillsMap((prev) => {
            const next = { ...prev, [agentId]: res.skills! };
            saveLocalPersistence('agentSkills', next);
            return next;
          });
          if (res.logLines?.length) {
            setSkillOperationLogs((prev) => ({
              ...prev,
              [agentId]: [...res.logLines!, ...(prev[agentId] || [])].slice(0, 30),
            }));
          }
          addToast('success', 'Agent Skills Upgraded', res.message || `Upgraded outdated skills for ${agentId}.`);
        } else {
          addToast('error', 'Batch Upgrade Failed', res.error || `Could not upgrade skills for ${agentId}.`);
        }
      } finally {
        setBusySkillAction(null);
      }
    },
    [addToast]
  );

  const handleReinstallAgentSkill = useCallback(
    async (agentId: AgentId, skillId: string) => {
      setBusySkillAction({ agentId, skillId, type: 'reinstall' });
      try {
        const res = await reinstallAgentSkill(agentId, skillId);
        if (res.success && res.skills) {
          setAgentSkillsMap((prev) => {
            const next = { ...prev, [agentId]: res.skills! };
            saveLocalPersistence('agentSkills', next);
            return next;
          });
          if (res.logLines?.length) {
            setSkillOperationLogs((prev) => ({
              ...prev,
              [agentId]: [...res.logLines!, ...(prev[agentId] || [])].slice(0, 30),
            }));
          }
          addToast('success', 'Skill Reinstalled', res.message || `Reinstalled ${skillId} on ${agentId}.`);
        } else {
          addToast('error', 'Reinstall Failed', res.error || `Could not reinstall ${skillId} on ${agentId}.`);
        }
      } finally {
        setBusySkillAction(null);
      }
    },
    [addToast]
  );

  const handleRemoveAgentSkill = useCallback(
    async (agentId: AgentId, skillId: string) => {
      setBusySkillAction({ agentId, skillId, type: 'remove' });
      try {
        const res = await uninstallSkillForAgent(agentId, skillId);
        if (res.success && res.skills) {
          setAgentSkillsMap((prev) => {
            const next = { ...prev, [agentId]: res.skills! };
            saveLocalPersistence('agentSkills', next);
            return next;
          });
          addToast('info', 'Skill Removed', res.message || `Removed ${skillId} from ${agentId}.`);
        } else {
          addToast('error', 'Remove Failed', res.error || `Could not remove ${skillId} from ${agentId}.`);
        }
      } finally {
        setBusySkillAction(null);
      }
    },
    [addToast]
  );

  return {
    agentSkillsMap,
    setAgentSkillsMap,
    loadingAgentSkills,
    busySkillAction,
    skillOperationLogs,
    loadAgentInstalledSkills,
    handleUpgradeAgentSkill,
    handleUpgradeAllAgentSkills,
    handleReinstallAgentSkill,
    handleRemoveAgentSkill,
  };
}
