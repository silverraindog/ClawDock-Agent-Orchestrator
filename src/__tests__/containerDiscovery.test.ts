import { describe, it, expect } from 'vitest';
import {
  buildAgentSelectionMap,
  normalizeDiscoveredContainers,
} from '../utils/containerDiscovery';
import { AgentId } from '../types';

const LINKABLE_AGENTS: { id: AgentId }[] = [
  { id: 'hermes-agent' },
  { id: 'zeroclaw' },
  { id: 'openclaw' },
  { id: 'picoclaw' },
];

describe('Container Discovery Normalization & Per-Row Selection', () => {
  it('assigns unique ids and names when backend returns containerId/containerName without id/name', () => {
    const rawContainers = [
      { containerId: 'abc123def456', containerName: 'openclaw-gateway', image: 'ghcr.io/openclaw/openclaw:latest', status: 'running' },
      { containerId: 'def456abc123', containerName: 'zeroclaw', image: 'ghcr.io/zeroclaw-labs/zeroclaw:latest', status: 'running' },
      { containerName: 'picoclaw-launcher', image: 'sipeed/picoclaw:launcher', status: 'exited' },
      { image: 'custom/agent:latest', status: 'stopped' },
    ];

    const normalized = normalizeDiscoveredContainers(rawContainers);

    expect(normalized).toHaveLength(4);
    expect(normalized.map((c) => c.id)).toEqual([
      'abc123def456',
      'def456abc123',
      'picoclaw-launcher',
      'container-3',
    ]);
    expect(normalized[0].name).toBe('openclaw-gateway');
    expect(normalized[0].suggestedAgentId).toBe('openclaw');
    expect(normalized[1].suggestedAgentId).toBe('zeroclaw');
    expect(normalized[2].suggestedAgentId).toBe('picoclaw');
    expect(normalized[2].status).toBe('exited');
    expect(new Set(normalized.map((c) => c.id)).size).toBe(4);
  });

  it('keeps Link-to dropdown selections independent per container and strips undefined keys', () => {
    const containers = normalizeDiscoveredContainers([
      { containerId: 'id-1', containerName: 'openclaw-gateway', image: 'openclaw:latest', status: 'running' },
      { containerId: 'id-2', containerName: 'zeroclaw', image: 'zeroclaw:latest', status: 'running' },
      { containerId: 'id-3', containerName: 'picoclaw-launcher', image: 'picoclaw:latest', status: 'running' },
      { containerId: 'id-4', containerName: 'hermes-agent', image: 'hermes:latest', status: 'running' },
    ]);

    const initial = buildAgentSelectionMap(containers, LINKABLE_AGENTS, {
      undefined: 'hermes-agent',
    });

    expect(initial).toEqual({
      'id-1': 'openclaw',
      'id-2': 'zeroclaw',
      'id-3': 'picoclaw',
      'id-4': 'hermes-agent',
    });
    expect(Object.prototype.hasOwnProperty.call(initial, 'undefined')).toBe(false);

    // Changing one row's selection only changes that row's entry on subsequent re-builds
    const afterUserChange: Record<string, AgentId> = {
      ...initial,
      'id-2': 'hermes-agent',
    };
    const nextMap = buildAgentSelectionMap(containers, LINKABLE_AGENTS, afterUserChange);

    expect(nextMap['id-1']).toBe('openclaw');
    expect(nextMap['id-2']).toBe('hermes-agent');
    expect(nextMap['id-3']).toBe('picoclaw');
    expect(nextMap['id-4']).toBe('hermes-agent');
  });
});
