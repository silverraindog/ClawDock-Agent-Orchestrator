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
import { createSwarmStore } from '../../server/swarmStore';
import { createTelemetryThresholdsStore } from '../../server/telemetryThresholdsStore';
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

  it('executes live everos and policy node hooks and persists cron/webhook settings', async () => {
    const tmpDir = path.join(os.tmpdir(), `clawdock-pipeline-test-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });

    try {
      const store = createPipelinesStore(tmpDir);
      const list = store.list();
      const swarmPipe = list.find((p) => p.id === 'pipe_swarm_orchestration');
      expect(swarmPipe).toBeDefined();
      expect(swarmPipe?.nodes.some((n) => n.kind === 'everos')).toBe(true);
      expect(swarmPipe?.nodes.some((n) => n.kind === 'policy')).toBe(true);

      const saved = store.save({
        id: 'pipe_swarm_orchestration',
        name: swarmPipe!.name,
        description: swarmPipe!.description,
        nodes: swarmPipe!.nodes,
        edges: swarmPipe!.edges,
        scheduleCron: '*/5 * * * *',
        scheduleEnabled: true,
        webhookToken: 'whsec_test_123',
      });
      expect(saved.ok).toBe(true);
      if (saved.ok) {
        expect(saved.pipeline.scheduleCron).toBe('*/5 * * * *');
        expect(saved.pipeline.scheduleEnabled).toBe(true);
        expect(saved.pipeline.webhookToken).toBe('whsec_test_123');
      }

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

  it('persists swarm sessions, MCP JSON-RPC envelopes, checkpoint replay, and deletion', async () => {
    const tmpDir = path.join(os.tmpdir(), `clawdock-swarm-store-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    try {
      const swarmStore = createSwarmStore(tmpDir);
      const relaySpy = vi.fn().mockResolvedValue({ ok: true, summary: 'Container relayed RPC ok' });
      const created = await swarmStore.createAndRun(
        {
          prompt: 'Audit fleet health and sync EverOS blackboard',
          participants: ['hermes', 'openclaw', 'picoclaw'],
          tenantId: 'default',
        },
        {
          dispatchAgent: async (id, p) => ({ ok: true, output: `${id} ran ${p.slice(0, 24)}` }),
          queryBlackboard: async () => ({ ok: true, summary: '3 memories active' }),
          relayMcpTool: relaySpy,
        }
      );
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      expect(created.session.turns).toHaveLength(3);
      expect(created.session.turns[0].mcpEnvelope?.jsonrpc).toBe('2.0');
      expect(relaySpy).toHaveBeenCalledTimes(3);

      const replayed = await swarmStore.replayFromCheckpoint(
        created.session.id,
        1,
        {
          queryBlackboard: async () => ({ ok: true, summary: 'Refreshed 5 memories' }),
        },
        'Verify token alignment before container restart'
      );
      expect(replayed.ok).toBe(true);
      if (replayed.ok) {
        expect(replayed.session.turns[1].memoryContext).toBe('Refreshed 5 memories');
        expect(replayed.session.blackboardContext).toContain('Handoff: Verify token alignment before container restart');
      }

      expect(swarmStore.list('default')).toHaveLength(1);
      expect(swarmStore.remove(created.session.id)).toBe(true);
      expect(swarmStore.list('default')).toHaveLength(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('sanitizes and persists telemetry watchdog auto-throttle settings', () => {
    const tmpDir = path.join(os.tmpdir(), `clawdock-thresh-test-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    try {
      const store = createTelemetryThresholdsStore(tmpDir);
      const saved = store.save(
        {
          cpuWarn: 60,
          cpuCrit: 80,
          autoThrottleEnabled: true,
          autoSelfHealEnabled: true,
          cpuThrottleCap: 55,
          ramThrottleLimitMb: 2048,
        },
        'default'
      );
      expect(saved.autoThrottleEnabled).toBe(true);
      expect(saved.autoSelfHealEnabled).toBe(true);
      expect(saved.cpuThrottleCap).toBe(55);
      expect(saved.ramThrottleLimitMb).toBe(2048);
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
