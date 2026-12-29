import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  parsePipelineTemplateJson,
  exportPipelineTemplateJson,
  type PipelineNodeItem,
  type PipelineEdgeItem,
} from '../utils/pipelineHelpers';
import { createPipelinesStore } from '../../server/pipelinesStore';
import { SwarmCollaborationConsole } from '../components/terminal/SwarmCollaborationConsole';
import { SwarmFleetCommandWidget } from '../components/dashboard/SwarmFleetCommandWidget';

describe('Swarm & Autonomous Pipeline Self-Healing', () => {
  it('supports everos and policy node kinds in pipeline templates roundtrip', () => {
    const nodes: PipelineNodeItem[] = [
      { id: 'n_trig', label: 'Trigger', kind: 'trigger', x: 50, y: 100, config: {} },
      { id: 'n_mem', label: 'EverOS Memory', kind: 'everos', x: 250, y: 100, config: { action: 'search', alpha: 0.75 } },
      { id: 'n_heal', label: 'Policy Watchdog', kind: 'policy', x: 500, y: 100, config: { rule: 'restart-on-unhealthy' } },
    ];
    const edges: PipelineEdgeItem[] = [
      { id: 'e1', from: 'n_trig', to: 'n_mem', label: 'query' },
      { id: 'e2', from: 'n_mem', to: 'n_heal', label: 'verify' },
    ];

    const json = exportPipelineTemplateJson('Swarm Self-Healing Flow', 'Tests everos and policy', nodes, edges);
    const parsed = parsePipelineTemplateJson(json);

    expect(parsed.ok).toBe(true);
    if (parsed.ok && 'nodes' in parsed) {
      expect(parsed.nodes).toHaveLength(3);
      expect(parsed.nodes.some((n) => n.kind === 'everos')).toBe(true);
      expect(parsed.nodes.some((n) => n.kind === 'policy')).toBe(true);
    }
  });

  it('executes live everos and policy node hooks in pipelinesStore', async () => {
    const tmpDir = path.join(os.tmpdir(), `clawdock-pipeline-test-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });

    try {
      const store = createPipelinesStore(tmpDir);
      const list = store.list();
      const swarmPipe = list.find((p) => p.id === 'pipe_swarm_orchestration');
      expect(swarmPipe).toBeDefined();
      expect(swarmPipe?.nodes.some((n) => n.kind === 'everos')).toBe(true);
      expect(swarmPipe?.nodes.some((n) => n.kind === 'policy')).toBe(true);

      const queryEverosSpy = vi.fn().mockResolvedValue({ ok: true, output: 'BM25 + LanceDB match: agent memory matrix nominal' });
      const enforcePolicySpy = vi.fn().mockResolvedValue({ ok: true, output: 'Verified 4/4 containers healthy' });

      const runResult = await store.runLive('pipe_swarm_orchestration', 'Initial swarm task payload', {
        queryEveros: queryEverosSpy,
        enforcePolicy: enforcePolicySpy,
        runAgentPrompt: async (id, prompt) => ({ ok: true, output: `${id} processed: ${prompt.slice(0, 30)}` }),
      });

      expect(runResult.ok).toBe(true);
      if (runResult.ok) {
        expect(queryEverosSpy).toHaveBeenCalled();
        expect(enforcePolicySpy).toHaveBeenCalled();
        expect(runResult.steps.some((s) => s.kind === 'everos' && s.status === 'ok')).toBe(true);
        expect(runResult.steps.some((s) => s.kind === 'policy' && s.status === 'ok')).toBe(true);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('renders SwarmCollaborationConsole with turn-taking agent personas and presets', () => {
    const html = renderToStaticMarkup(<SwarmCollaborationConsole />);
    expect(html).toContain('Multi-Agent Swarm Collaborative Console');
    expect(html).toContain('Hermes Agent');
    expect(html).toContain('OpenClaw');
    expect(html).toContain('ZeroClaw');
    expect(html).toContain('PicoClaw');
    expect(html).toContain('Suggested Swarm Goals:');
    expect(html).toContain('Self-Healing Audit &amp; Memory Sync');
  });

  it('renders SwarmFleetCommandWidget with Throttle and Self-Heal actions', () => {
    const mockAgents: any[] = [
      { id: 'hermes-agent', name: 'Hermes Agent', status: 'running' },
      { id: 'zeroclaw', name: 'ZeroClaw', status: 'running' },
    ];
    const mockConfigs: any = {
      'hermes-agent': { model: { provider: 'anthropic', model: 'claude-3-5-sonnet' } },
      zeroclaw: { model: { provider: 'ollama', model: 'deepseek-r1' } },
    };

    const html = renderToStaticMarkup(
      <SwarmFleetCommandWidget
        agents={mockAgents}
        configs={mockConfigs}
        onNavigateTab={() => {}}
      />
    );

    expect(html).toContain('Swarm Fleet Command');
    expect(html).toContain('Swarm Console');
    expect(html).toContain('Throttle');
    expect(html).toContain('Self-Heal');
  });
});
