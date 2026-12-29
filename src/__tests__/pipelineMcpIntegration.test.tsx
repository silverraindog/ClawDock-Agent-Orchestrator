import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  analyzePipelineTopology,
  buildMcpNodeFromPreset,
  computePipelineStepDiff,
  exportPipelineTemplateJson,
  parsePipelineTemplateJson,
  type PipelineEdgeItem,
  type PipelineNodeItem,
  type PipelineRunRecord,
  type PipelineStepTrace,
} from '../utils/pipelineHelpers';
import type { InspectorPreset } from '../utils/mcpSchemaHelpers';
import { PipelineRunHistoryPanel } from '../components/pipelines/PipelineRunHistoryPanel';
import { PipelineMcpPresetPicker } from '../components/pipelines/PipelineMcpPresetPicker';

const samplePreset: InspectorPreset = {
  id: 'preset_search_1',
  name: 'Search EverOS Memory',
  toolName: 'search_memory',
  agentId: 'all',
  transport: 'stdio',
  command: 'everos-mcp',
  args: ['--readonly', '--json'],
  url: '',
  payloadText: '{"query":"incident"}',
  assertions: [],
  updatedAt: '2026-12-29T10:00:00.000Z',
};

describe('pipelineHelpers', () => {
  it('builds an MCP pipeline node from a saved inspector preset', () => {
    const node = buildMcpNodeFromPreset(samplePreset, 2);

    expect(node.kind).toBe('mcp');
    expect(node.label).toBe('Search EverOS Memory');
    expect(node.config.presetId).toBe('preset_search_1');
    expect(node.config.toolName).toBe('search_memory');
    expect(node.config.agentId).toBe('hermes-agent');
    expect(node.config.transport).toBe('stdio');
    expect(node.config.command).toBe('everos-mcp');
    expect(node.config.args).toBe('--readonly --json');
    expect(node.config.url).toBe('');
    expect(node.config.payloadText).toBe('{"query":"incident"}');
  });

  it('round-trips exported pipeline templates and sanitizes imported nodes and edges', () => {
    const nodes: PipelineNodeItem[] = [
      { id: 'n_1', label: 'Trigger', kind: 'trigger', x: 80, y: 120, config: { cron: '*/5 * * * *' } },
      { id: 'n_2', label: 'MCP Tool', kind: 'mcp', x: 320, y: 120, config: { toolName: 'search_memory' } },
    ];
    const edges: PipelineEdgeItem[] = [
      { id: 'e_1', from: 'n_1', to: 'n_2', label: 'next' },
    ];

    const exported = exportPipelineTemplateJson('Triage Flow', 'Runs memory search', nodes, edges);
    const parsed = parsePipelineTemplateJson(exported);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.name).toBe('Triage Flow');
    expect(parsed.description).toBe('Runs memory search');
    expect(parsed.nodes).toHaveLength(2);
    expect(parsed.edges).toEqual([{ id: 'e_1', from: 'n_1', to: 'n_2', label: 'next' }]);

    const adversarial = JSON.stringify({
      name: 'Sanitized',
      nodes: [
        {
          id: 'ok_1',
          label: 'Node A',
          kind: 'agent',
          x: -50,
          y: 9999,
          config: JSON.parse('{"__proto__":{"polluted":true},"constructor":"bad","prototype":"bad","safe":"value","num":3,"flag":true}'),
        },
        { id: 'ok_2', label: 'Node B', kind: 'invalid_kind', x: 400, y: 100, config: {} },
      ],
      edges: [
        { id: 'e_valid', from: 'ok_1', to: 'ok_2' },
        { id: 'e_self', from: 'ok_1', to: 'ok_1' },
        { id: 'e_dangling', from: 'ok_1', to: 'missing_node' },
      ],
    });

    const sanitized = parsePipelineTemplateJson(adversarial);
    expect(sanitized.ok).toBe(true);
    if (!sanitized.ok) return;
    expect(sanitized.nodes[0].x).toBe(12);
    expect(sanitized.nodes[0].y).toBe(360);
    expect(Object.prototype.hasOwnProperty.call(sanitized.nodes[0].config, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(sanitized.nodes[0].config, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(sanitized.nodes[0].config, 'prototype')).toBe(false);
    expect(sanitized.nodes[0].config).toEqual({ safe: 'value', num: 3, flag: true });
    expect(sanitized.nodes[1].kind).toBe('agent');
    expect(sanitized.edges).toEqual([{ id: 'e_valid', from: 'ok_1', to: 'ok_2' }]);
  });

  it('rejects empty, invalid, non-object, and oversized pipeline templates', () => {
    expect(parsePipelineTemplateJson('').ok).toBe(false);
    expect(parsePipelineTemplateJson('{bad json').ok).toBe(false);
    expect(parsePipelineTemplateJson('[]').ok).toBe(false);
    expect(parsePipelineTemplateJson(JSON.stringify({ nodes: [] })).ok).toBe(false);

    const tooManyNodes = Array.from({ length: 65 }, (_, i) => ({
      id: `n_${i}`,
      label: `Node ${i}`,
      kind: 'agent',
      x: 50,
      y: 50,
      config: {},
    }));
    expect(parsePipelineTemplateJson(JSON.stringify({ nodes: tooManyNodes })).ok).toBe(false);

    const oversized = JSON.stringify({
      nodes: [{ id: 'n_1', label: 'Big', kind: 'agent', config: { blob: 'x'.repeat(260000) } }],
    });
    expect(parsePipelineTemplateJson(oversized).ok).toBe(false);
  });

  it('computes step-by-step run diffs across added, removed, changed, and unchanged stages', () => {
    const prev: PipelineStepTrace[] = [
      { step: 1, nodeId: 'n_keep', label: 'Trigger', durationMs: 10, outputSummary: 'ok', status: 'ok' },
      { step: 2, nodeId: 'n_change', label: 'MCP Tool', durationMs: 50, outputSummary: 'v1', status: 'ok' },
      { step: 3, nodeId: 'n_drop', label: 'Old Step', durationMs: 25, outputSummary: 'old', status: 'ok' },
    ];
    const next: PipelineStepTrace[] = [
      { step: 1, nodeId: 'n_keep', label: 'Trigger', durationMs: 14, outputSummary: 'ok', status: 'ok' },
      { step: 2, nodeId: 'n_change', label: 'MCP Tool', durationMs: 80, outputSummary: 'v2', status: 'ok' },
      { step: 3, nodeId: 'n_new', label: 'Webhook', durationMs: 30, outputSummary: 'sent', status: 'ok' },
    ];

    const diffs = computePipelineStepDiff(prev, next);
    const byId = new Map(diffs.map((d) => [d.nodeId, d]));

    expect(byId.get('n_keep')).toMatchObject({
      change: 'unchanged',
      durationDeltaMs: 4,
      outputChanged: false,
    });
    expect(byId.get('n_change')).toMatchObject({
      change: 'changed',
      durationDeltaMs: 30,
      outputChanged: true,
    });
    expect(byId.get('n_new')).toMatchObject({
      change: 'added',
      durationDeltaMs: 30,
      outputChanged: true,
    });
    expect(byId.get('n_drop')).toMatchObject({
      change: 'removed',
      durationDeltaMs: -25,
      outputChanged: true,
    });
  });

  it('analyzes DAG topology for depth, cycles, unbound MCP nodes, and orphans', () => {
    const acyclic = analyzePipelineTopology(
      [
        { id: 'a', label: 'Start', kind: 'trigger', x: 0, y: 0, config: {} },
        { id: 'b', label: 'Bound MCP', kind: 'mcp', x: 100, y: 0, config: { toolName: 'ping' } },
        { id: 'c', label: 'Unbound MCP', kind: 'mcp', x: 200, y: 0, config: {} },
        { id: 'd', label: 'Orphan', kind: 'webhook', x: 300, y: 0, config: {} },
      ],
      [
        { id: 'e1', from: 'a', to: 'b' },
        { id: 'e2', from: 'b', to: 'c' },
      ]
    );
    expect(acyclic.hasCycle).toBe(false);
    expect(acyclic.maxDepth).toBe(3);
    expect(acyclic.unboundMcpNodes).toEqual(['Unbound MCP']);
    expect(acyclic.orphanNodeIds).toEqual(['d']);
    expect(acyclic.warnings.length).toBeGreaterThanOrEqual(2);

    const cyclic = analyzePipelineTopology(
      [
        { id: 'x', label: 'X', kind: 'agent', x: 0, y: 0, config: {} },
        { id: 'y', label: 'Y', kind: 'agent', x: 100, y: 0, config: {} },
      ],
      [
        { id: 'e1', from: 'x', to: 'y' },
        { id: 'e2', from: 'y', to: 'x' },
      ]
    );
    expect(cyclic.hasCycle).toBe(true);
    expect(cyclic.warnings.some((w) => w.toLowerCase().includes('cycle'))).toBe(true);
  });
});

describe('Pipeline MCP components (SSR)', () => {
  it('renders PipelineRunHistoryPanel with tabular-nums and step diff labels', () => {
    const runs: PipelineRunRecord[] = [
      {
        id: 'run_2',
        pipelineId: 'p1',
        pipelineName: 'Triage Flow',
        mode: 'live',
        executedAt: '2026-12-29T10:05:00.000Z',
        totalDurationMs: 120,
        steps: [
          { step: 1, nodeId: 'n1', label: 'Trigger', durationMs: 20, outputSummary: 'ok', status: 'ok' },
          { step: 2, nodeId: 'n2', label: 'Search MCP', durationMs: 100, outputSummary: 'updated', status: 'ok' },
        ],
      },
      {
        id: 'run_1',
        pipelineId: 'p1',
        pipelineName: 'Triage Flow',
        mode: 'dry-run',
        executedAt: '2026-12-29T10:00:00.000Z',
        totalDurationMs: 90,
        steps: [
          { step: 1, nodeId: 'n1', label: 'Trigger', durationMs: 20, outputSummary: 'ok', status: 'ok' },
          { step: 2, nodeId: 'n2', label: 'Search MCP', durationMs: 70, outputSummary: 'initial', status: 'ok' },
        ],
      },
    ];

    const html = renderToStaticMarkup(<PipelineRunHistoryPanel runs={runs} onClear={() => {}} />);
    expect(html).toContain('Run History &amp; Step Diff (2)');
    expect(html).toContain('tabular-nums');
    expect(html).toContain('Search MCP');
    expect(html).toContain('changed');
    expect(html).toContain('+30ms');
  });

  it('renders PipelineMcpPresetPicker with accessible dialog attributes when open', () => {
    const closedHtml = renderToStaticMarkup(
      <PipelineMcpPresetPicker isOpen={false} onClose={() => {}} onImportPreset={() => {}} />
    );
    expect(closedHtml).toBe('');

    const openHtml = renderToStaticMarkup(
      <PipelineMcpPresetPicker isOpen={true} onClose={() => {}} onImportPreset={() => {}} />
    );
    expect(openHtml).toContain('role="dialog"');
    expect(openHtml).toContain('aria-modal="true"');
    expect(openHtml).toContain('aria-label="Import saved MCP preset into pipeline"');
    expect(openHtml).toContain('Import MCP Inspector Preset');
  });
});
