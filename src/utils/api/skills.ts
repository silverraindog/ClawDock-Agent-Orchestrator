import type { AgentId, AgentInstalledSkill, SkillItem } from '../../types';
import { DEFAULT_AGENT_INSTALLED_SKILLS } from '../../data/agentDefaultSkills';
import { getApiAuthHeaders } from './core';

export interface AgentInstalledSkillsSummary {
  totalInstalled: number;
  updatesAvailable: number;
  upToDateCount: number;
}

export interface AgentInstalledSkillsResponse {
  success: boolean;
  agentId: AgentId;
  source: string;
  skills: AgentInstalledSkill[];
  summary: AgentInstalledSkillsSummary;
  lastSyncedAt: string;
  error?: string;
}

export interface AgentSkillMutationResponse {
  success: boolean;
  agentId: AgentId;
  skill?: AgentInstalledSkill;
  skills?: AgentInstalledSkill[];
  summary?: AgentInstalledSkillsSummary;
  upgradedCount?: number;
  removedSkillId?: string;
  logLines?: string[];
  message?: string;
  error?: string;
}

function summarizeSkillsList(skills: AgentInstalledSkill[]): AgentInstalledSkillsSummary {
  const updatesAvailable = skills.filter(s => s.updateAvailable).length;
  return {
    totalInstalled: skills.length,
    updatesAvailable,
    upToDateCount: Math.max(0, skills.length - updatesAvailable),
  };
}

export async function fetchAgentInstalledSkills(agentId: AgentId): Promise<AgentInstalledSkillsResponse> {
  try {
    const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/installed-skills`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.success && Array.isArray(data.skills)) {
      return {
        success: true,
        agentId,
        source: data.source || 'agent_registry_store',
        skills: data.skills as AgentInstalledSkill[],
        summary: data.summary || summarizeSkillsList(data.skills),
        lastSyncedAt: data.lastSyncedAt || new Date().toISOString(),
      };
    }
    const fallback = DEFAULT_AGENT_INSTALLED_SKILLS[agentId] || [];
    return {
      success: false,
      agentId,
      source: 'local_fallback',
      skills: fallback,
      summary: summarizeSkillsList(fallback),
      lastSyncedAt: new Date().toISOString(),
      error: data?.error || `HTTP ${res.status}`,
    };
  } catch (err: unknown) {
    const fallback = DEFAULT_AGENT_INSTALLED_SKILLS[agentId] || [];
    return {
      success: false,
      agentId,
      source: 'local_fallback',
      skills: fallback,
      summary: summarizeSkillsList(fallback),
      lastSyncedAt: new Date().toISOString(),
      error: err instanceof Error ? err.message : 'Failed to fetch agent installed skills',
    };
  }
}

export async function upgradeAgentSkill(
  agentId: AgentId,
  skillId: string,
  targetVersion?: string
): Promise<AgentSkillMutationResponse> {
  try {
    const res = await fetch(
      `/api/agents/${encodeURIComponent(agentId)}/installed-skills/${encodeURIComponent(skillId)}/upgrade`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
        body: JSON.stringify(targetVersion ? { targetVersion } : {}),
      }
    );
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      skill: data?.skill,
      skills: Array.isArray(data?.skills) ? data.skills : undefined,
      summary: data?.summary,
      logLines: Array.isArray(data?.logLines) ? data.logLines : undefined,
      message: data?.message,
      error: data?.error || (!res.ok ? `Upgrade failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: unknown) {
    return {
      success: false,
      agentId,
      error: err instanceof Error ? err.message : 'Skill upgrade request failed',
    };
  }
}

export async function reinstallAgentSkill(
  agentId: AgentId,
  skillId: string
): Promise<AgentSkillMutationResponse> {
  try {
    const res = await fetch(
      `/api/agents/${encodeURIComponent(agentId)}/installed-skills/${encodeURIComponent(skillId)}/reinstall`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
      }
    );
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      skill: data?.skill,
      skills: Array.isArray(data?.skills) ? data.skills : undefined,
      summary: data?.summary,
      logLines: Array.isArray(data?.logLines) ? data.logLines : undefined,
      message: data?.message,
      error: data?.error || (!res.ok ? `Reinstall failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: unknown) {
    return {
      success: false,
      agentId,
      error: err instanceof Error ? err.message : 'Skill reinstall request failed',
    };
  }
}

export async function upgradeAllAgentSkills(agentId: AgentId): Promise<AgentSkillMutationResponse> {
  try {
    const res = await fetch(
      `/api/agents/${encodeURIComponent(agentId)}/installed-skills/upgrade-all`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
      }
    );
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      upgradedCount: typeof data?.upgradedCount === 'number' ? data.upgradedCount : 0,
      skills: Array.isArray(data?.skills) ? data.skills : undefined,
      summary: data?.summary,
      logLines: Array.isArray(data?.logLines) ? data.logLines : undefined,
      message: data?.message,
      error: data?.error || (!res.ok ? `Batch upgrade failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: unknown) {
    return {
      success: false,
      agentId,
      error: err instanceof Error ? err.message : 'Batch skill upgrade request failed',
    };
  }
}

export async function installSkillForAgent(
  agentId: AgentId,
  skill: Partial<SkillItem> & { id: string }
): Promise<AgentSkillMutationResponse> {
  try {
    const res = await fetch(
      `/api/agents/${encodeURIComponent(agentId)}/installed-skills/${encodeURIComponent(skill.id)}/install`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
        body: JSON.stringify({
          name: skill.name,
          category: skill.category,
          description: skill.description,
          version: skill.version,
          author: skill.author,
          builtIn: skill.builtIn,
          requiresDocker: skill.requiresDocker,
          skillMdContent: skill.skillMdContent,
        }),
      }
    );
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      skill: data?.skill,
      skills: Array.isArray(data?.skills) ? data.skills : undefined,
      summary: data?.summary,
      message: data?.message,
      error: data?.error || (!res.ok ? `Install failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: unknown) {
    return {
      success: false,
      agentId,
      error: err instanceof Error ? err.message : 'Install skill request failed',
    };
  }
}

export async function uninstallSkillForAgent(
  agentId: AgentId,
  skillId: string
): Promise<AgentSkillMutationResponse> {
  try {
    const res = await fetch(
      `/api/agents/${encodeURIComponent(agentId)}/installed-skills/${encodeURIComponent(skillId)}`,
      {
        method: 'DELETE',
        headers: { Accept: 'application/json', ...getApiAuthHeaders() },
      }
    );
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      removedSkillId: data?.removedSkillId || skillId,
      skills: Array.isArray(data?.skills) ? data.skills : undefined,
      summary: data?.summary,
      message: data?.message,
      error: data?.error || (!res.ok ? `Uninstall failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: unknown) {
    return {
      success: false,
      agentId,
      removedSkillId: undefined,
      skills: undefined,
      error: err instanceof Error ? err.message : 'Uninstall skill request failed',
    };
  }
}

