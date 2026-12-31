import type { InspectorPreset } from './mcpSchemaHelpers';

export type PipelineNodeKind = 'trigger' | 'agent' | 'mcp' | 'skill' | 'router' | 'webhook' | 'everos' | 'policy';

export interface PipelineNodeItem {
  id: string;
  label: string;
  kind: PipelineNodeKind;
  x: number;
  y: number;
  config: Record<string, string | number | boolean>;
}

export interface PipelineEdgeItem {
  id: string;
  from: string;
  to: string;
  label?: string;
}

export interface PipelineStepTrace {
  step: number;
  nodeId: string;
  label: string;
  durationMs: number;
  outputSummary: string;
  status?: string;
}

export interface PipelineRunRecord {
  id: string;
  pipelineId: string;
  pipelineName: string;
  mode: 'dry-run' | 'live';
  executedAt: string;
  totalDurationMs: number;
  steps: PipelineStepTrace[];
}

export interface PipelineStepDiffEntry {
  nodeId: string;
  label: string;
  change: 'added' | 'removed' | 'changed' | 'unchanged';
  prevStatus?: string;
  nextStatus?: string;
  prevDurationMs?: number;
  nextDurationMs?: number;
  durationDeltaMs: number;
  outputChanged: boolean;
}

export interface PipelineTopologyAnalysis {
  totalNodes: number;
  totalEdges: number;
  mcpNodeCount: number;
  unboundMcpNodes: string[];
  orphanNodeIds: string[];
  maxDepth: number;
  hasCycle: boolean;
  warnings: string[];
}

const ALLOWED_NODE_KINDS = new Set<PipelineNodeKind>([
  'trigger',
  'agent',
  'mcp',
  'skill',
  'router',
  'webhook',
  'everos',
  'policy',
]);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_NODE_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export function buildMcpNodeFromPreset(
  preset: InspectorPreset,
  existingCount: number
): PipelineNodeItem {
  const safeId = `n_mcp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  return {
    id: safeId,
    label: preset.name.slice(0, 48) || preset.toolName,
    kind: 'mcp',
    x: 120 + ((existingCount * 48) % 620),
    y: 72 + ((existingCount * 40) % 240),
    config: {
      presetId: preset.id,
      toolName: preset.toolName,
      agentId: preset.agentId === 'all' ? 'hermes-agent' : preset.agentId,
      transport: preset.transport,
      command: preset.command || 'everos-mcp',
      args: Array.isArray(preset.args) ? preset.args.join(' ') : '',
      url: preset.url || '',
      payloadText: preset.payloadText || '{}',
    },
  };
}

export function exportPipelineTemplateJson(
  name: string,
  description: string,
  nodes: PipelineNodeItem[],
  edges: PipelineEdgeItem[]
): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      name: (name || 'Pipeline').slice(0, 120),
      description: (description || '').slice(0, 400),
      nodes,
      edges,
    },
    null,
    2
  );
}

export function parsePipelineTemplateJson(rawJson: string):
  | {
      ok: true;
      name: string;
      description: string;
      nodes: PipelineNodeItem[];
      edges: PipelineEdgeItem[];
    }
  | { ok: false; error: string } {
  const trimmed = (rawJson || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Template JSON is empty.' };
  }
  if (trimmed.length > 256000) {
    return { ok: false, error: 'Template JSON exceeds 256 KB limit.' };
  }

  let parsed: any;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err: any) {
    return { ok: false, error: `Invalid JSON: ${err?.message || 'syntax error'}` };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Template root must be a JSON object.' };
  }
  if (!Array.isArray(parsed.nodes) || parsed.nodes.length === 0) {
    return { ok: false, error: 'Template must include a non-empty nodes array.' };
  }
  if (parsed.nodes.length > 64) {
    return { ok: false, error: 'Template cannot exceed 64 nodes.' };
  }

  const nodes: PipelineNodeItem[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < parsed.nodes.length; i += 1) {
    const raw = parsed.nodes[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `Node at index ${i} must be an object.` };
    }
    const rawId = typeof raw.id === 'string' && SAFE_NODE_ID_RE.test(raw.id) ? raw.id : `n_${i + 1}`;
    if (seenIds.has(rawId)) continue;
    seenIds.add(rawId);
    const kind: PipelineNodeKind = ALLOWED_NODE_KINDS.has(raw.kind) ? raw.kind : 'agent';
    const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 80) : `${kind.toUpperCase()} ${i + 1}`;
    const x = Number.isFinite(Number(raw.x)) ? Math.max(12, Math.min(980, Math.round(Number(raw.x)))) : 80 + i * 180;
    const y = Number.isFinite(Number(raw.y)) ? Math.max(12, Math.min(360, Math.round(Number(raw.y)))) : 120;
    const config: Record<string, string | number | boolean> = {};
    if (raw.config && typeof raw.config === 'object' && !Array.isArray(raw.config)) {
      for (const [k, v] of Object.entries(raw.config)) {
        if (UNSAFE_KEYS.has(k)) continue;
        if (typeof v === 'string') config[k] = v.slice(0, 16000);
        else if (typeof v === 'number' && Number.isFinite(v)) config[k] = v;
        else if (typeof v === 'boolean') config[k] = v;
      }
    }
    nodes.push({ id: rawId, label, kind, x, y, config });
  }

  const edges: PipelineEdgeItem[] = [];
  const rawEdges = Array.isArray(parsed.edges) ? parsed.edges : [];
  for (let i = 0; i < Math.min(rawEdges.length, 128); i += 1) {
    const raw = rawEdges[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const from = typeof raw.from === 'string' ? raw.from : '';
    const to = typeof raw.to === 'string' ? raw.to : '';
    if (!seenIds.has(from) || !seenIds.has(to) || from === to) continue;
    const edgeId = typeof raw.id === 'string' && SAFE_NODE_ID_RE.test(raw.id) ? raw.id : `e_${i + 1}`;
    edges.push({
      id: edgeId,
      from,
      to,
      ...(typeof raw.label === 'string' && raw.label.trim() ? { label: raw.label.trim().slice(0, 40) } : {}),
    });
  }

  return {
    ok: true,
    name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim().slice(0, 120) : 'Imported Pipeline',
    description: typeof parsed.description === 'string' ? parsed.description.trim().slice(0, 400) : '',
    nodes,
    edges,
  };
}

export function computePipelineStepDiff(
  prevSteps: PipelineStepTrace[],
  nextSteps: PipelineStepTrace[]
): PipelineStepDiffEntry[] {
  const prevMap = new Map(prevSteps.map((s) => [s.nodeId, s]));
  const nextMap = new Map(nextSteps.map((s) => [s.nodeId, s]));
  const orderedIds = Array.from(new Set([...nextSteps.map((s) => s.nodeId), ...prevSteps.map((s) => s.nodeId)]));

  return orderedIds.map((nodeId) => {
    const prev = prevMap.get(nodeId);
    const next = nextMap.get(nodeId);
    if (!prev && next) {
      return {
        nodeId,
        label: next.label,
        change: 'added',
        nextStatus: next.status || 'ok',
        nextDurationMs: next.durationMs,
        durationDeltaMs: next.durationMs,
        outputChanged: true,
      };
    }
    if (prev && !next) {
      return {
        nodeId,
        label: prev.label,
        change: 'removed',
        prevStatus: prev.status || 'ok',
        prevDurationMs: prev.durationMs,
        durationDeltaMs: -prev.durationMs,
        outputChanged: true,
      };
    }
    const prevStatus = prev!.status || 'ok';
    const nextStatus = next!.status || 'ok';
    const outputChanged = prev!.outputSummary !== next!.outputSummary;
    const statusChanged = prevStatus !== nextStatus;
    return {
      nodeId,
      label: next!.label,
      change: outputChanged || statusChanged ? 'changed' : 'unchanged',
      prevStatus,
      nextStatus,
      prevDurationMs: prev!.durationMs,
      nextDurationMs: next!.durationMs,
      durationDeltaMs: next!.durationMs - prev!.durationMs,
      outputChanged,
    };
  });
}

export function analyzePipelineTopology(
  nodes: PipelineNodeItem[],
  edges: PipelineEdgeItem[]
): PipelineTopologyAnalysis {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const incoming = new Map<string, number>();
  const adj = new Map<string, string[]>();
  const connected = new Set<string>();

  for (const n of nodes) {
    incoming.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of edges) {
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to)) continue;
    adj.get(e.from)!.push(e.to);
    incoming.set(e.to, (incoming.get(e.to) || 0) + 1);
    connected.add(e.from);
    connected.add(e.to);
  }

  // Kahn's algorithm for cycle detection & critical path depth
  const queue: string[] = [];
  const depth = new Map<string, number>();
  for (const [id, deg] of incoming.entries()) {
    if (deg === 0) {
      queue.push(id);
      depth.set(id, 1);
    }
  }
  let visited = 0;
  let maxDepth = 0;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited += 1;
    const curDepth = depth.get(cur) || 1;
    if (curDepth > maxDepth) maxDepth = curDepth;
    for (const nxt of adj.get(cur) || []) {
      const candidateDepth = curDepth + 1;
      if (candidateDepth > (depth.get(nxt) || 0)) depth.set(nxt, candidateDepth);
      const nextDeg = (incoming.get(nxt) || 1) - 1;
      incoming.set(nxt, nextDeg);
      if (nextDeg === 0) queue.push(nxt);
    }
  }

  const hasCycle = nodes.length > 0 && visited < nodes.length;
  const mcpNodes = nodes.filter((n) => n.kind === 'mcp');
  const unboundMcpNodes = mcpNodes
    .filter((n) => !(typeof n.config?.toolName === 'string' && n.config.toolName.trim()))
    .map((n) => n.label);
  const orphanNodeIds = nodes.length > 1
    ? nodes.filter((n) => !connected.has(n.id)).map((n) => n.id)
    : [];

  const warnings: string[] = [];
  if (hasCycle) {
    warnings.push('Cycle detected in edges — remove a loop before running live.');
  }
  if (unboundMcpNodes.length > 0) {
    warnings.push(`MCP node(s) missing tool binding: ${unboundMcpNodes.join(', ')}.`);
  }
  if (orphanNodeIds.length > 0) {
    warnings.push(`${orphanNodeIds.length} disconnected node(s) are not linked into the DAG.`);
  }
  if (nodes.length === 0) {
    warnings.push('Add at least one node to analyze pipeline topology.');
  }

  return {
    totalNodes: nodes.length,
    totalEdges: edges.length,
    mcpNodeCount: mcpNodes.length,
    unboundMcpNodes,
    orphanNodeIds,
    maxDepth,
    hasCycle,
    warnings,
  };
}

export const PIPELINE_RUN_HISTORY_KEY = 'clawdock_pipeline_run_history_v1';

export function loadPipelineRunHistory(): PipelineRunRecord[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(PIPELINE_RUN_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 25) : [];
  } catch {
    return [];
  }
}

export function savePipelineRunHistory(records: PipelineRunRecord[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(PIPELINE_RUN_HISTORY_KEY, JSON.stringify(records.slice(0, 25)));
  } catch {
    // ignore storage quota errors
  }
}
