import { AgentId, AgentInstalledSkill } from '../types';

export const ALLOWED_SKILL_AGENT_IDS: readonly AgentId[] = [
  'hermes-agent',
  'zeroclaw',
  'openclaw',
  'picoclaw',
];

export const SAFE_SKILL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
export const SAFE_SKILL_VERSION_RE = /^v?\d+\.\d+\.\d+(-[a-z0-9.]+)?$/i;

export function isValidSkillAgentId(value: string): value is AgentId {
  return (ALLOWED_SKILL_AGENT_IDS as readonly string[]).includes(value);
}

export function normalizeSemver(version?: string): string {
  const cleaned = String(version || '1.0.0').trim().replace(/^v/i, '');
  return /^\d+\.\d+\.\d+/.test(cleaned) ? cleaned : '1.0.0';
}

export function compareSemver(a?: string, b?: string): number {
  const pa = normalizeSemver(a).split('-')[0].split('.').map(n => Number(n) || 0);
  const pb = normalizeSemver(b).split('-')[0].split('.').map(n => Number(n) || 0);
  for (let i = 0; i < 3; i += 1) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

export function getAgentSkillBaseDir(agentId: AgentId): string {
  switch (agentId) {
    case 'hermes-agent':
      return '/root/.hermes/skills';
    case 'zeroclaw':
      return '/var/zeroclaw/skills';
    case 'openclaw':
      return '/home/openclaw/skills';
    case 'picoclaw':
      return '/etc/picoclaw/skills';
    default:
      return '/workspace/skills';
  }
}

export function buildSkillManifestMarkdown(skill: {
  id: string;
  name: string;
  description: string;
  version: string;
  category?: string;
  author?: string;
  body?: string;
}): string {
  const v = normalizeSemver(skill.version);
  const body =
    skill.body?.trim() ||
    `# Instructions\nUse the ${skill.name} skill within your container runtime.\n`;
  return `---
id: ${skill.id}
name: ${skill.name}
version: ${v}
category: ${skill.category || 'coding'}
author: ${skill.author || 'ClawDock Registry'}
description: ${skill.description}
---

${body}
`;
}

export function normalizeAgentSkill(
  agentId: AgentId,
  raw: Partial<AgentInstalledSkill> & { id: string }
): AgentInstalledSkill {
  const installedVersion = normalizeSemver(raw.installedVersion || '1.0.0');
  const latestVersion = normalizeSemver(raw.latestVersion || installedVersion);
  const updateAvailable = compareSemver(latestVersion, installedVersion) > 0;
  const name = (raw.name || raw.id).trim();
  const description = (raw.description || 'Container skill manifest').trim();
  const category = raw.category || 'coding';
  const author = raw.author || 'ClawDock Registry';

  return {
    id: raw.id,
    name,
    category,
    description,
    installedVersion,
    latestVersion,
    updateAvailable,
    author,
    source: raw.source || 'built-in',
    installPath: raw.installPath || `${getAgentSkillBaseDir(agentId)}/${raw.id}/SKILL.md`,
    checksum: raw.checksum || 'sha256:verified',
    installedAt: raw.installedAt || '2026-12-01T08:00:00.000Z',
    lastUpgradedAt: raw.lastUpgradedAt,
    lastReinstalledAt: raw.lastReinstalledAt,
    requiresDocker: Boolean(raw.requiresDocker),
    skillMdContent:
      raw.skillMdContent ||
      buildSkillManifestMarkdown({
        id: raw.id,
        name,
        description,
        version: installedVersion,
        category,
        author,
      }),
  };
}

export const DEFAULT_AGENT_INSTALLED_SKILLS: Record<AgentId, AgentInstalledSkill[]> = {
  'hermes-agent': [
    normalizeAgentSkill('hermes-agent', {
      id: 'web-search-pro',
      name: 'Web Search & Intelligence',
      category: 'web',
      description: 'Perform real-time web searches, fetch webpage content, and synthesize cited research reports.',
      installedVersion: '1.4.0',
      latestVersion: '1.5.2',
      author: 'NousResearch',
      source: 'built-in',
      checksum: 'sha256:8a4f2c91b30e',
      installedAt: '2026-11-28T10:15:00.000Z',
      requiresDocker: false,
    }),
    normalizeAgentSkill('hermes-agent', {
      id: 'bash-exec',
      name: 'Sandboxed Bash Executor',
      category: 'system',
      description: 'Execute shell commands inside the isolated Docker container environment with timeout safeguards.',
      installedVersion: '2.1.0',
      latestVersion: '2.1.0',
      author: 'Sipeed / ClawDock',
      source: 'built-in',
      checksum: 'sha256:4e91d0c27f12',
      installedAt: '2026-11-28T10:15:00.000Z',
      requiresDocker: true,
    }),
    normalizeAgentSkill('hermes-agent', {
      id: 'fs-manipulator',
      name: 'File System & Code Surgery',
      category: 'coding',
      description: 'Read, write, edit, and diff files with syntax awareness and precise surgical replacements.',
      installedVersion: '1.8.2',
      latestVersion: '1.9.0',
      author: 'ClawCore',
      source: 'built-in',
      checksum: 'sha256:7c22a819e51d',
      installedAt: '2026-12-01T14:30:00.000Z',
      requiresDocker: false,
    }),
    normalizeAgentSkill('hermes-agent', {
      id: 'git-toolkit',
      name: 'Git Workflow & PR Review',
      category: 'git',
      description: 'Inspect git status, create branches, stage files, generate meaningful commits, and review diffs.',
      installedVersion: '1.2.0',
      latestVersion: '1.2.0',
      author: 'NousResearch',
      source: 'container',
      checksum: 'sha256:3b18f62a9d04',
      installedAt: '2026-12-02T09:00:00.000Z',
      requiresDocker: true,
    }),
    normalizeAgentSkill('hermes-agent', {
      id: 'memory-graph-rag',
      name: 'Episodic Memory Graph & RAG',
      category: 'memory',
      description: 'Extract semantic facts from user interactions, store them in Chroma/SQLite, and recall relevant context.',
      installedVersion: '2.0.0',
      latestVersion: '2.1.1',
      author: 'NousResearch',
      source: 'registry',
      checksum: 'sha256:9f04b77c21aa',
      installedAt: '2026-12-04T11:20:00.000Z',
      requiresDocker: false,
    }),
  ],
  'zeroclaw': [
    normalizeAgentSkill('zeroclaw', {
      id: 'bash-exec',
      name: 'Sandboxed Bash Executor',
      category: 'system',
      description: 'Execute shell commands inside the isolated Rust Tokio sandbox with strict memory limits.',
      installedVersion: '2.1.0',
      latestVersion: '2.1.0',
      author: 'Sipeed / ClawDock',
      source: 'built-in',
      checksum: 'sha256:1a94e0c8b211',
      installedAt: '2026-11-30T08:45:00.000Z',
      requiresDocker: true,
    }),
    normalizeAgentSkill('zeroclaw', {
      id: 'fs-manipulator',
      name: 'File System & Code Surgery',
      category: 'coding',
      description: 'Fast file inspection and surgical patch engine tuned for Rust & TypeScript codebases.',
      installedVersion: '1.8.2',
      latestVersion: '1.9.0',
      author: 'ClawCore',
      source: 'built-in',
      checksum: 'sha256:6d31f92c10be',
      installedAt: '2026-12-01T16:10:00.000Z',
      requiresDocker: false,
    }),
    normalizeAgentSkill('zeroclaw', {
      id: 'docker-engine-ops',
      name: 'Docker Container Control Hub',
      category: 'system',
      description: 'Inspect ZeroClaw daemon socket, inspect containers, and tail structured runtime logs.',
      installedVersion: '1.0.5',
      latestVersion: '1.1.0',
      author: 'Sipeed',
      source: 'container',
      checksum: 'sha256:2f78d310c4a9',
      installedAt: '2026-12-03T12:00:00.000Z',
      requiresDocker: true,
    }),
  ],
  'openclaw': [
    normalizeAgentSkill('openclaw', {
      id: 'openclaw-vps-gateway',
      name: 'OpenClaw VPS Multi-Channel Gateway',
      category: 'web',
      description: 'Handles multi-channel routing across Discord, Telegram, and Slack via openclawvps.io.',
      installedVersion: '2.3.1',
      latestVersion: '2.4.0',
      author: 'OpenClaw VPS Registry',
      source: 'registry',
      checksum: 'sha256:c4128a99e03f',
      installedAt: '2026-12-02T07:30:00.000Z',
      requiresDocker: false,
    }),
    normalizeAgentSkill('openclaw', {
      id: 'openclaw-vps-mrag',
      name: 'OpenClaw VPS Vector Memory Sync',
      category: 'memory',
      description: 'Syncs vector embeddings and episodic memory nodes with openclawvps.io VPS storage.',
      installedVersion: '2.1.0',
      latestVersion: '2.1.0',
      author: 'OpenClaw VPS Registry',
      source: 'registry',
      checksum: 'sha256:e7021c44a19d',
      installedAt: '2026-12-02T07:35:00.000Z',
      requiresDocker: false,
    }),
    normalizeAgentSkill('openclaw', {
      id: 'web-search-pro',
      name: 'Web Search & Intelligence',
      category: 'web',
      description: 'Perform real-time web searches, fetch webpage content, and synthesize cited research reports.',
      installedVersion: '1.4.0',
      latestVersion: '1.5.2',
      author: 'NousResearch',
      source: 'built-in',
      checksum: 'sha256:5b98e120f84c',
      installedAt: '2026-12-03T15:00:00.000Z',
      requiresDocker: false,
    }),
    normalizeAgentSkill('openclaw', {
      id: 'browser-headless',
      name: 'Headless Browser & Screen Scraper',
      category: 'web',
      description: 'Automate Puppeteer/Playwright browser sessions, click buttons, handle SPAs, and capture screenshots.',
      installedVersion: '1.0.4',
      latestVersion: '1.1.0',
      author: 'OpenClaw Team',
      source: 'container',
      checksum: 'sha256:90c33a18d7f2',
      installedAt: '2026-12-05T18:20:00.000Z',
      requiresDocker: true,
    }),
    normalizeAgentSkill('openclaw', {
      id: 'git-toolkit',
      name: 'Git Workflow & PR Review',
      category: 'git',
      description: 'Inspect git status, create branches, stage files, generate meaningful commits, and review diffs.',
      installedVersion: '1.2.0',
      latestVersion: '1.2.0',
      author: 'NousResearch',
      source: 'built-in',
      checksum: 'sha256:3b18f62a9d04',
      installedAt: '2026-12-05T18:25:00.000Z',
      requiresDocker: true,
    }),
  ],
  'picoclaw': [
    normalizeAgentSkill('picoclaw', {
      id: 'mqtt-hardware-bridge',
      name: 'MQTT IoT & Sensor Telemetry',
      category: 'iot',
      description: 'Publish and subscribe to MQTT topics for Sipeed LicheeRV, ESP32, and Raspberry Pi edge devices.',
      installedVersion: '0.9.1',
      latestVersion: '0.9.5',
      author: 'Sipeed',
      source: 'built-in',
      checksum: 'sha256:41f8c20b9e77',
      installedAt: '2026-11-29T13:10:00.000Z',
      requiresDocker: false,
    }),
    normalizeAgentSkill('picoclaw', {
      id: 'bash-exec',
      name: 'Sandboxed Bash Executor',
      category: 'system',
      description: 'Execute lightweight edge shell scripts inside the PicoClaw Go container.',
      installedVersion: '2.1.0',
      latestVersion: '2.1.0',
      author: 'Sipeed / ClawDock',
      source: 'built-in',
      checksum: 'sha256:71b2e90a4c15',
      installedAt: '2026-11-29T13:12:00.000Z',
      requiresDocker: true,
    }),
    normalizeAgentSkill('picoclaw', {
      id: 'docker-engine-ops',
      name: 'Docker Container Control Hub',
      category: 'system',
      description: 'Monitor edge container health, port bindings, and lightweight telemetry.',
      installedVersion: '1.1.0',
      latestVersion: '1.1.0',
      author: 'Sipeed',
      source: 'container',
      checksum: 'sha256:88a1c30d5f90',
      installedAt: '2026-12-01T11:00:00.000Z',
      requiresDocker: true,
    }),
  ],
};
