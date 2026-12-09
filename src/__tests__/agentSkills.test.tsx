import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AgentSkillsTab } from '../components/AgentSkillsTab';
import { INITIAL_AGENTS } from '../data/defaults';
import {
  ALLOWED_SKILL_AGENT_IDS,
  DEFAULT_AGENT_INSTALLED_SKILLS,
  compareSemver,
  getAgentSkillBaseDir,
  isValidSkillAgentId,
  normalizeAgentSkill,
} from '../data/agentDefaultSkills';

describe('Per-agent installed skills catalog & helpers', () => {
  it('validates allowed agent IDs and compares semver cleanly', () => {
    expect(isValidSkillAgentId('hermes-agent')).toBe(true);
    expect(isValidSkillAgentId('picoclaw')).toBe(true);
    expect(isValidSkillAgentId('unknown-agent')).toBe(false);
    expect(compareSemver('1.5.2', '1.4.0')).toBe(1);
    expect(compareSemver('2.1.0', '2.1.0')).toBe(0);
    expect(compareSemver('0.9.1', '0.9.5')).toBe(-1);
  });

  it('maintains distinct skill catalogs and container paths per agent', () => {
    const paths = new Set<string>();
    for (const agentId of ALLOWED_SKILL_AGENT_IDS) {
      const skills = DEFAULT_AGENT_INSTALLED_SKILLS[agentId];
      expect(skills.length).toBeGreaterThan(0);
      const expectedDir = getAgentSkillBaseDir(agentId);
      for (const skill of skills) {
        expect(skill.installPath.startsWith(`${expectedDir}/`)).toBe(true);
        paths.add(skill.installPath);
      }
    }
    expect(DEFAULT_AGENT_INSTALLED_SKILLS['picoclaw'].some(s => s.id === 'mqtt-hardware-bridge')).toBe(true);
    expect(DEFAULT_AGENT_INSTALLED_SKILLS['hermes-agent'].some(s => s.id === 'mqtt-hardware-bridge')).toBe(false);
    expect(DEFAULT_AGENT_INSTALLED_SKILLS['openclaw'].some(s => s.id === 'openclaw-vps-gateway')).toBe(true);
    expect(paths.size).toBeGreaterThanOrEqual(14);
  });

  it('normalizes updateAvailable state from installedVersion and latestVersion', () => {
    const outdated = normalizeAgentSkill('hermes-agent', {
      id: 'custom-probe',
      name: 'Custom Probe',
      installedVersion: '1.0.0',
      latestVersion: '1.2.3',
    });
    expect(outdated.updateAvailable).toBe(true);
    expect(outdated.installPath).toBe('/root/.hermes/skills/custom-probe/SKILL.md');
    expect(outdated.skillMdContent).toContain('version: 1.0.0');

    const current = normalizeAgentSkill('zeroclaw', {
      id: 'custom-probe',
      name: 'Custom Probe',
      installedVersion: '1.2.3',
      latestVersion: '1.2.3',
    });
    expect(current.updateAvailable).toBe(false);
    expect(current.installPath).toBe('/var/zeroclaw/skills/custom-probe/SKILL.md');
  });
});

describe('AgentSkillsTab UI', () => {
  it('renders Hermes Agent installed skills with Upgrade and Reinstall controls', () => {
    const html = renderToStaticMarkup(
      <AgentSkillsTab
        agents={INITIAL_AGENTS}
        selectedAgentId="hermes-agent"
        onSelectAgent={vi.fn()}
        skills={DEFAULT_AGENT_INSTALLED_SKILLS['hermes-agent']}
        allAgentSkillsMap={DEFAULT_AGENT_INSTALLED_SKILLS}
        onRefreshSkills={vi.fn()}
        onUpgradeSkill={vi.fn()}
        onUpgradeAllSkills={vi.fn()}
        onReinstallSkill={vi.fn()}
        onRemoveSkill={vi.fn()}
        onNavigateMarketplace={vi.fn()}
        operationLogs={[
          '[10:15:00] [Skills Reinstall] Reinstalled Sandboxed Bash Executor (v2.1.0) on hermes-agent',
        ]}
      />
    );

    expect(html).toContain('Hermes Agent Installed Skills');
    expect(html).toContain('/root/.hermes/skills');
    expect(html).toContain('Upgrade All (3)');
    expect(html).toContain('Upgrade to v1.5.2');
    expect(html).toContain('Reinstall');
    expect(html).toContain('SKILL.md');
    expect(html).toContain('Recent Skill Operations');
    expect(html).toContain('Reinstalled Sandboxed Bash Executor');
  });

  it('renders distinct skills and paths when switching to PicoClaw', () => {
    const html = renderToStaticMarkup(
      <AgentSkillsTab
        agents={INITIAL_AGENTS}
        selectedAgentId="picoclaw"
        onSelectAgent={vi.fn()}
        skills={DEFAULT_AGENT_INSTALLED_SKILLS['picoclaw']}
        allAgentSkillsMap={DEFAULT_AGENT_INSTALLED_SKILLS}
        onRefreshSkills={vi.fn()}
        onUpgradeSkill={vi.fn()}
        onUpgradeAllSkills={vi.fn()}
        onReinstallSkill={vi.fn()}
        onRemoveSkill={vi.fn()}
      />
    );

    expect(html).toContain('PicoClaw Installed Skills');
    expect(html).toContain('/etc/picoclaw/skills');
    expect(html).toContain('MQTT IoT &amp; Sensor Telemetry');
    expect(html).toContain('Upgrade to v0.9.5');
    expect(html).toContain('Upgrade All (1)');
    expect(html).toContain('Up to Date');
    expect(html).not.toContain('Episodic Memory Graph');
  });
});
