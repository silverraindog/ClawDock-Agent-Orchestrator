/**
 * Per-agent installed skills inspection, install, upgrade, reinstall, and removal routes.
 */

import express, { type Router } from 'express';
import type { AgentId, AgentInstalledSkill } from '../src/types';
import { compareSemver, normalizeSemver } from '../src/utils/semver';
import {
  DEFAULT_AGENT_INSTALLED_SKILLS,
  SAFE_SKILL_ID_RE,
  SAFE_SKILL_VERSION_RE,
  isValidSkillAgentId,
  normalizeAgentSkill,
} from '../src/data/agentDefaultSkills';

export interface InstalledSkillsRouterDeps {
  getAgentSkillsStore: () => Record<AgentId, AgentInstalledSkill[]>;
  getAgentStates: () => Record<string, any>;
  hasDockerControlChannel: () => boolean;
  savePersistentState: () => void;
  syncSkillManifestToHost: (...args: any[]) => any;
  trySyncSkillToRunningContainer: (...args: any[]) => any;
}

export function createInstalledSkillsRouter(deps: InstalledSkillsRouterDeps): Router {
  const {
    hasDockerControlChannel,
    savePersistentState,
    syncSkillManifestToHost,
    trySyncSkillToRunningContainer,
  } = deps;
  const router = express.Router();

// ============================================================
// Per-Agent Installed Skills Inspection, Upgrade & Reinstall
// ============================================================

function summarizeAgentSkills(skills: AgentInstalledSkill[]) {
  const updatesAvailable = skills.filter(s => s.updateAvailable).length;
  return {
    totalInstalled: skills.length,
    updatesAvailable,
    upToDateCount: Math.max(0, skills.length - updatesAvailable),
  };
}

router.get('/api/agents/:agentId/installed-skills', (req, res) => {
  const agentId = req.params.agentId;
  if (!isValidSkillAgentId(agentId)) {
    return res.status(400).json({ success: false, error: `Unknown agent "${agentId}".` });
  }
  const skills = (deps.getAgentSkillsStore()[agentId] || []).map(s => normalizeAgentSkill(agentId, s));
  deps.getAgentSkillsStore()[agentId] = skills;
  return res.json({
    success: true,
    agentId,
    source: hasDockerControlChannel() ? 'agent_container_sync' : 'agent_registry_store',
    skills,
    summary: summarizeAgentSkills(skills),
    lastSyncedAt: new Date().toISOString(),
  });
});

router.post('/api/agents/:agentId/installed-skills/upgrade-all', (req, res) => {
  const agentId = req.params.agentId;
  if (!isValidSkillAgentId(agentId)) {
    return res.status(400).json({ success: false, error: `Unknown agent "${agentId}".` });
  }
  const nowIso = new Date().toISOString();
  const list = deps.getAgentSkillsStore()[agentId] || [];
  let upgradedCount = 0;
  const logLines: string[] = [];

  deps.getAgentSkillsStore()[agentId] = list.map(existing => {
    if (!existing.updateAvailable && compareSemver(existing.latestVersion, existing.installedVersion) <= 0) {
      return existing;
    }
    const prevVer = existing.installedVersion;
    const nextSkill = normalizeAgentSkill(agentId, {
      ...existing,
      installedVersion: existing.latestVersion,
      latestVersion: existing.latestVersion,
      lastUpgradedAt: nowIso,
    });
    const { manifestPath, checksum } = syncSkillManifestToHost(agentId, nextSkill);
    const syncedContainer = trySyncSkillToRunningContainer(agentId, nextSkill, manifestPath);
    upgradedCount += 1;
    logLines.push(
      `[${new Date().toLocaleTimeString()}] [${agentId}] Upgraded "${nextSkill.name}" ${prevVer} -> ${nextSkill.installedVersion} (${checksum})${syncedContainer ? ' [container synced]' : ''}`
    );
    return nextSkill;
  });

  if (deps.getAgentStates()[agentId] && logLines.length > 0) {
    deps.getAgentStates()[agentId].logs.push(...logLines);
  }
  savePersistentState();

  return res.json({
    success: true,
    agentId,
    upgradedCount,
    skills: deps.getAgentSkillsStore()[agentId],
    summary: summarizeAgentSkills(deps.getAgentSkillsStore()[agentId]),
    logLines,
    message:
      upgradedCount > 0
        ? `Upgraded ${upgradedCount} skill${upgradedCount === 1 ? '' : 's'} for ${agentId}.`
        : `All installed skills for ${agentId} are already up to date.`,
  });
});

router.post('/api/agents/:agentId/installed-skills/:skillId/upgrade', (req, res) => {
  const { agentId, skillId } = req.params;
  if (!isValidSkillAgentId(agentId)) {
    return res.status(400).json({ success: false, error: `Unknown agent "${agentId}".` });
  }
  if (!SAFE_SKILL_ID_RE.test(skillId)) {
    return res.status(400).json({ success: false, error: 'Invalid skill identifier.' });
  }
  const requestedTarget = typeof req.body?.targetVersion === 'string' ? req.body.targetVersion.trim() : '';
  if (requestedTarget && !SAFE_SKILL_VERSION_RE.test(requestedTarget)) {
    return res.status(400).json({ success: false, error: 'Invalid targetVersion format.' });
  }

  const list = deps.getAgentSkillsStore()[agentId] || [];
  const idx = list.findIndex(s => s.id === skillId);
  if (idx === -1) {
    return res.status(404).json({ success: false, error: `Skill "${skillId}" is not installed on ${agentId}.` });
  }

  const current = list[idx];
  const prevVersion = current.installedVersion;
  const nextVersion = requestedTarget
    ? normalizeSemver(requestedTarget)
    : compareSemver(current.latestVersion, current.installedVersion) > 0
    ? current.latestVersion
    : current.installedVersion;
  const nowIso = new Date().toISOString();

  const updatedSkill = normalizeAgentSkill(agentId, {
    ...current,
    installedVersion: nextVersion,
    latestVersion: compareSemver(nextVersion, current.latestVersion) > 0 ? nextVersion : current.latestVersion,
    lastUpgradedAt: nowIso,
  });

  const { manifestPath, checksum } = syncSkillManifestToHost(agentId, updatedSkill);
  const syncedContainer = trySyncSkillToRunningContainer(agentId, updatedSkill, manifestPath);

  list[idx] = updatedSkill;
  deps.getAgentSkillsStore()[agentId] = [...list];

  const logLines = [
    `[${new Date().toLocaleTimeString()}] [Skills Upgrade] Agent ${agentId}: ${updatedSkill.name} ${prevVersion} -> v${updatedSkill.installedVersion}`,
    `[${new Date().toLocaleTimeString()}] [SKILL.md] Manifest written (${checksum}) -> ${updatedSkill.installPath}${syncedContainer ? ' (copied into container)' : ''}`,
  ];
  if (deps.getAgentStates()[agentId]) {
    deps.getAgentStates()[agentId].logs.push(...logLines);
  }
  savePersistentState();

  return res.json({
    success: true,
    agentId,
    skill: updatedSkill,
    skills: deps.getAgentSkillsStore()[agentId],
    summary: summarizeAgentSkills(deps.getAgentSkillsStore()[agentId]),
    logLines,
    message:
      prevVersion === updatedSkill.installedVersion
        ? `${updatedSkill.name} is already at v${updatedSkill.installedVersion} on ${agentId}; manifest re-verified.`
        : `Upgraded ${updatedSkill.name} from v${prevVersion} to v${updatedSkill.installedVersion} on ${agentId}.`,
  });
});

router.post('/api/agents/:agentId/installed-skills/:skillId/reinstall', (req, res) => {
  const { agentId, skillId } = req.params;
  if (!isValidSkillAgentId(agentId)) {
    return res.status(400).json({ success: false, error: `Unknown agent "${agentId}".` });
  }
  if (!SAFE_SKILL_ID_RE.test(skillId)) {
    return res.status(400).json({ success: false, error: 'Invalid skill identifier.' });
  }

  const list = deps.getAgentSkillsStore()[agentId] || [];
  const idx = list.findIndex(s => s.id === skillId);
  if (idx === -1) {
    return res.status(404).json({ success: false, error: `Skill "${skillId}" is not installed on ${agentId}.` });
  }

  const nowIso = new Date().toISOString();
  const current = list[idx];
  const reinstalledSkill = normalizeAgentSkill(agentId, {
    ...current,
    lastReinstalledAt: nowIso,
  });

  const { manifestPath, checksum } = syncSkillManifestToHost(agentId, reinstalledSkill);
  const syncedContainer = trySyncSkillToRunningContainer(agentId, reinstalledSkill, manifestPath);

  list[idx] = reinstalledSkill;
  deps.getAgentSkillsStore()[agentId] = [...list];

  const logLines = [
    `[${new Date().toLocaleTimeString()}] [Skills Reinstall] Reinstalling "${reinstalledSkill.name}" v${reinstalledSkill.installedVersion} on ${agentId}...`,
    `[${new Date().toLocaleTimeString()}] [SKILL.md] Rebuilt manifest (${checksum}) at ${reinstalledSkill.installPath}${syncedContainer ? ' (synced to live container)' : ''}`,
  ];
  if (deps.getAgentStates()[agentId]) {
    deps.getAgentStates()[agentId].logs.push(...logLines);
  }
  savePersistentState();

  return res.json({
    success: true,
    agentId,
    skill: reinstalledSkill,
    skills: deps.getAgentSkillsStore()[agentId],
    summary: summarizeAgentSkills(deps.getAgentSkillsStore()[agentId]),
    logLines,
    message: `Reinstalled ${reinstalledSkill.name} (v${reinstalledSkill.installedVersion}) on ${agentId}.`,
  });
});

router.post('/api/agents/:agentId/installed-skills/:skillId/install', (req, res) => {
  const { agentId, skillId } = req.params;
  if (!isValidSkillAgentId(agentId)) {
    return res.status(400).json({ success: false, error: `Unknown agent "${agentId}".` });
  }
  if (!SAFE_SKILL_ID_RE.test(skillId)) {
    return res.status(400).json({ success: false, error: 'Invalid skill identifier.' });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const list = deps.getAgentSkillsStore()[agentId] || [];
  const existingIdx = list.findIndex(s => s.id === skillId);
  const nowIso = new Date().toISOString();

  const candidate = normalizeAgentSkill(agentId, {
    id: skillId,
    name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : skillId,
    category: typeof body.category === 'string' && body.category.trim() ? body.category.trim() : 'coding',
    description:
      typeof body.description === 'string' && body.description.trim()
        ? body.description.trim()
        : `Installed skill ${skillId} for ${agentId}`,
    installedVersion:
      typeof body.version === 'string' && SAFE_SKILL_VERSION_RE.test(body.version)
        ? body.version
        : '1.0.0',
    latestVersion:
      typeof body.latestVersion === 'string' && SAFE_SKILL_VERSION_RE.test(body.latestVersion)
        ? body.latestVersion
        : typeof body.version === 'string' && SAFE_SKILL_VERSION_RE.test(body.version)
        ? body.version
        : '1.0.0',
    author: typeof body.author === 'string' && body.author.trim() ? body.author.trim() : 'ClawDock Registry',
    source: body.builtIn ? 'built-in' : 'registry',
    installedAt: existingIdx >= 0 ? list[existingIdx].installedAt : nowIso,
    lastReinstalledAt: existingIdx >= 0 ? nowIso : undefined,
    requiresDocker: Boolean(body.requiresDocker),
    skillMdContent: typeof body.skillMdContent === 'string' ? body.skillMdContent : undefined,
  });

  const { manifestPath } = syncSkillManifestToHost(agentId, candidate);
  trySyncSkillToRunningContainer(agentId, candidate, manifestPath);

  if (existingIdx >= 0) {
    list[existingIdx] = candidate;
  } else {
    list.unshift(candidate);
  }
  deps.getAgentSkillsStore()[agentId] = [...list];
  savePersistentState();

  return res.json({
    success: true,
    agentId,
    skill: candidate,
    skills: deps.getAgentSkillsStore()[agentId],
    summary: summarizeAgentSkills(deps.getAgentSkillsStore()[agentId]),
    message: `Installed ${candidate.name} (v${candidate.installedVersion}) on ${agentId}.`,
  });
});

router.delete('/api/agents/:agentId/installed-skills/:skillId', (req, res) => {
  const { agentId, skillId } = req.params;
  if (!isValidSkillAgentId(agentId)) {
    return res.status(400).json({ success: false, error: `Unknown agent "${agentId}".` });
  }
  if (!SAFE_SKILL_ID_RE.test(skillId)) {
    return res.status(400).json({ success: false, error: 'Invalid skill identifier.' });
  }
  const list = deps.getAgentSkillsStore()[agentId] || [];
  const existing = list.find(s => s.id === skillId);
  if (!existing) {
    return res.status(404).json({ success: false, error: `Skill "${skillId}" is not installed on ${agentId}.` });
  }
  deps.getAgentSkillsStore()[agentId] = list.filter(s => s.id !== skillId);
  if (deps.getAgentStates()[agentId]) {
    deps.getAgentStates()[agentId].logs.push(
      `[${new Date().toLocaleTimeString()}] [Skills Remove] Uninstalled "${existing.name}" from ${agentId}.`
    );
  }
  savePersistentState();

  return res.json({
    success: true,
    agentId,
    removedSkillId: skillId,
    skills: deps.getAgentSkillsStore()[agentId],
    summary: summarizeAgentSkills(deps.getAgentSkillsStore()[agentId]),
    message: `Removed ${existing.name} from ${agentId}.`,
  });
});

  return router;
}
