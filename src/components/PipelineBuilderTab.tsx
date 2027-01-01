import React, { useEffect, useRef, useState } from 'react';
import {
  Workflow,
  Plus,
  Save,
  Play,
  Trash2,
  Download,
  Link2,
  CheckCircle2,
  Zap,
  Bot,
  Server,
  Boxes,
  GitBranch,
  Webhook,
  X,
  Cpu,
  RefreshCw,
  Upload,
  AlertTriangle,
  Brain,
  ShieldCheck,
  Clock,
  Copy,
  Pause,
  SkipBack,
  SkipForward,
  RotateCcw,
  Bug,
} from 'lucide-react';
import { opsApi } from '../utils/api/enterprise';
import { apiFetch } from '../utils/api/core';
import { copyTextToClipboard } from '../utils/clipboard';
import { useModalEscape } from '../utils/useModalEscape';
import type { InspectorPreset } from '../utils/mcpSchemaHelpers';
import {
  analyzePipelineTopology,
  buildMcpNodeFromPreset,
  exportPipelineTemplateJson,
  loadPipelineRunHistory,
  parsePipelineTemplateJson,
  savePipelineRunHistory,
  type PipelineRunRecord,
  type PipelineTopologyAnalysis,
} from '../utils/pipelineHelpers';
import { PipelineMcpPresetPicker } from './pipelines/PipelineMcpPresetPicker';
import { PipelineRunHistoryPanel } from './pipelines/PipelineRunHistoryPanel';

type NodeKind = 'trigger' | 'agent' | 'mcp' | 'skill' | 'router' | 'webhook' | 'everos' | 'policy';

interface PipelineNode {
  id: string;
  label: string;
  kind: NodeKind;
  x: number;
  y: number;
  config: Record<string, string | number | boolean>;
}

interface PipelineEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
}

interface PipelineRecord {
  id: string;
  name: string;
  description: string;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  updatedAt: string;
  lastRunAt: string | null;
  scheduleCron?: string;
  scheduleEnabled?: boolean;
  webhookToken?: string;
}

const NODE_STYLE: Record<NodeKind, { icon: React.ComponentType<{ className?: string }>; badge: string; border: string }> = {
  trigger: { icon: Zap, badge: 'bg-amber-500/15 text-amber-700 dark:text-amber-300', border: 'border-amber-500/40' },
  agent: { icon: Bot, badge: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300', border: 'border-indigo-500/40' },
  mcp: { icon: Server, badge: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300', border: 'border-cyan-500/40' },
  skill: { icon: Boxes, badge: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300', border: 'border-emerald-500/40' },
  router: { icon: GitBranch, badge: 'bg-violet-500/15 text-violet-700 dark:text-violet-300', border: 'border-violet-500/40' },
  webhook: { icon: Webhook, badge: 'bg-rose-500/15 text-rose-700 dark:text-rose-300', border: 'border-rose-500/40' },
  everos: { icon: Brain, badge: 'bg-purple-500/15 text-purple-700 dark:text-purple-300', border: 'border-purple-500/40' },
  policy: { icon: ShieldCheck, badge: 'bg-teal-500/15 text-teal-700 dark:text-teal-300', border: 'border-teal-500/40' },
};

const NODE_W = 164;
const NODE_H = 66;

interface PipelineBuilderTabProps {
  activeTenantId?: string;
  onAddToast?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  isReadOnly?: boolean;
}

export const PipelineBuilderTab: React.FC<PipelineBuilderTabProps> = ({ activeTenantId, onAddToast, isReadOnly = false }) => {
  const [pipelines, setPipelines] = useState<PipelineRecord[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [nodes, setNodes] = useState<PipelineNode[]>([]);
  const [edges, setEdges] = useState<PipelineEdge[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [connectFromId, setConnectFromId] = useState<string | null>(null);
  const [dryRunSteps, setDryRunSteps] = useState<Array<{ step: number; nodeId: string; label: string; durationMs: number; outputSummary: string; status?: string }>>([]);
  const [executionMode, setExecutionMode] = useState<'dry-run' | 'live'>('dry-run');
  const [runInputText, setRunInputText] = useState('Inspect PR diff and sync telemetry memory');
  const [runningLive, setRunningLive] = useState(false);
  const [highlightedNodeId, setHighlightedNodeId] = useState<string | null>(null);
  const [breakpoints, setBreakpoints] = useState<Record<string, boolean>>({});
  const [debugStepIndex, setDebugStepIndex] = useState<number | null>(null);
  const [debugPlaying, setDebugPlaying] = useState(false);
  const [debugInspectorOpen, setDebugInspectorOpen] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showAllTenants, setShowAllTenants] = useState(false);
  const [showHelmModal, setShowHelmModal] = useState(false);
  const [showProfilerModal, setShowProfilerModal] = useState(false);
  const [showPresetPicker, setShowPresetPicker] = useState(false);
  const [showTriggersPanel, setShowTriggersPanel] = useState(false);
  const [scheduleCron, setScheduleCron] = useState('*/15 * * * *');
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [webhookToken, setWebhookToken] = useState('');
  const [triggeringWebhook, setTriggeringWebhook] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [topologyResult, setTopologyResult] = useState<PipelineTopologyAnalysis | null>(null);
  const [runHistory, setRunHistory] = useState<PipelineRunRecord[]>(() => loadPipelineRunHistory());
  const [nodeTestResult, setNodeTestResult] = useState<{
    nodeId: string;
    loading: boolean;
    ok: boolean | null;
    latencyMs: number | null;
    message: string;
    preview: string;
  } | null>(null);

  const dragRef = useRef<{ nodeId: string; offsetX: number; offsetY: number } | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const importFileRef = useRef<HTMLInputElement>(null);

  useModalEscape(showHelmModal, () => setShowHelmModal(false));
  useModalEscape(showProfilerModal, () => setShowProfilerModal(false));

  useEffect(() => {
    savePipelineRunHistory(runHistory);
  }, [runHistory]);

  const effectiveTenantId = showAllTenants ? 'all' : (activeTenantId || 'default');

  const loadPipelines = async (tenantScope = effectiveTenantId) => {
    try {
      const data = await opsApi.pipelines(tenantScope);
      const list: PipelineRecord[] = Array.isArray(data.pipelines) ? data.pipelines : [];
      setPipelines(list);
      if (list.length > 0 && (!activeId || !list.some((p) => p.id === activeId))) {
        selectPipeline(list[0]);
      } else if (list.length === 0) {
        setActiveId('');
        setName('Workspace Pipeline');
        setDescription('Scoped agent workflow');
        setNodes([]);
        setEdges([]);
        setScheduleCron('*/15 * * * *');
        setScheduleEnabled(false);
        setWebhookToken('');
      }
    } catch (err: any) {
      onAddToast?.('error', 'Pipeline Load Failed', err?.message);
    }
  };

  const selectPipeline = (p: PipelineRecord) => {
    setActiveId(p.id);
    setName(p.name);
    setDescription(p.description);
    setNodes(p.nodes);
    setEdges(p.edges);
    setScheduleCron(p.scheduleCron || '*/15 * * * *');
    setScheduleEnabled(Boolean(p.scheduleEnabled));
    setWebhookToken(p.webhookToken || '');
    setSelectedNodeId(null);
    setConnectFromId(null);
    setDryRunSteps([]);
    setHighlightedNodeId(null);
    setDebugStepIndex(null);
    setDebugPlaying(false);
  };

  useEffect(() => {
    void loadPipelines(effectiveTenantId);
  }, [effectiveTenantId]);

  useEffect(() => {
    if (!debugPlaying || dryRunSteps.length === 0) return;
    const currentIdx = debugStepIndex ?? -1;
    const nextIdx = currentIdx + 1;
    if (nextIdx >= dryRunSteps.length) {
      setDebugPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      const nextStep = dryRunSteps[nextIdx];
      setDebugStepIndex(nextIdx);
      setHighlightedNodeId(nextStep.nodeId);
      if (breakpoints[nextStep.nodeId]) {
        setDebugPlaying(false);
        onAddToast?.('info', 'Breakpoint Hit', `Paused at step ${nextStep.step}: ${nextStep.label}`);
      }
    }, 650);
    return () => window.clearTimeout(timer);
  }, [debugPlaying, debugStepIndex, dryRunSteps, breakpoints]);

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const nx = Math.max(12, Math.min(980, e.clientX - rect.left - dragRef.current.offsetX));
    const ny = Math.max(12, Math.min(360, e.clientY - rect.top - dragRef.current.offsetY));
    const id = dragRef.current.nodeId;
    setNodes((prev) => prev.map((n) => (n.id === id ? { ...n, x: Math.round(nx), y: Math.round(ny) } : n)));
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const addNode = (kind: NodeKind) => {
    const id = `n_${Date.now().toString(36)}`;
    const next: PipelineNode = {
      id,
      label: `New ${kind.toUpperCase()}`,
      kind,
      x: 80 + ((nodes.length * 42) % 600),
      y: 60 + ((nodes.length * 36) % 240),
      config: {},
    };
    setNodes((prev) => [...prev, next]);
    setSelectedNodeId(id);
  };

  const handlePortClick = (nodeId: string) => {
    if (!connectFromId) {
      setConnectFromId(nodeId);
      return;
    }
    if (connectFromId === nodeId) {
      setConnectFromId(null);
      return;
    }
    const exists = edges.some((e) => e.from === connectFromId && e.to === nodeId);
    if (!exists) {
      setEdges((prev) => [...prev, { id: `e_${Date.now().toString(36)}`, from: connectFromId, to: nodeId }]);
    }
    setConnectFromId(null);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await opsApi.savePipeline({
        id: activeId || undefined,
        name,
        description,
        nodes,
        edges,
        scheduleCron: scheduleCron.trim(),
        scheduleEnabled,
        webhookToken: webhookToken.trim(),
        tenantId: activeTenantId || 'default',
      });
      onAddToast?.('success', 'Pipeline Saved', `Validated ${nodes.length} nodes and ${edges.length} links.`);
      setActiveId(res.pipeline.id);
      await loadPipelines(effectiveTenantId);
    } catch (err: any) {
      onAddToast?.('error', 'Save Blocked', err?.message);
    } finally {
      setSaving(false);
    }
  };

  const handleTestWebhook = async () => {
    if (!activeId) return;
    setTriggeringWebhook(true);
    try {
      await opsApi.savePipeline({
        id: activeId,
        name,
        description,
        nodes,
        edges,
        scheduleCron: scheduleCron.trim(),
        scheduleEnabled,
        webhookToken: webhookToken.trim(),
        tenantId: activeTenantId || 'default',
      });
      const res = await opsApi.triggerPipelineWebhook(activeId, runInputText, webhookToken.trim() || undefined);
      const steps = Array.isArray(res.steps) ? res.steps : [];
      setExecutionMode('live');
      setDryRunSteps(steps);
      recordRun('live', steps);
      onAddToast?.('success', 'Webhook Triggered', `Pipeline ran ${steps.length} stages via webhook ingress.`);
    } catch (err: unknown) {
      onAddToast?.('error', 'Webhook Failed', err instanceof Error ? err.message : 'Unable to trigger pipeline webhook.');
    } finally {
      setTriggeringWebhook(false);
    }
  };

  const recordRun = (mode: 'dry-run' | 'live', steps: Array<{ step: number; nodeId: string; label: string; durationMs: number; outputSummary: string; status?: string }>) => {
    const totalDurationMs = steps.reduce((sum, s) => sum + (Number(s.durationMs) || 0), 0);
    const entry: PipelineRunRecord = {
      id: `run-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      pipelineId: activeId || 'unsaved',
      pipelineName: name || 'Pipeline',
      mode,
      executedAt: new Date().toISOString(),
      totalDurationMs,
      steps,
    };
    setRunHistory((prev) => [entry, ...prev.slice(0, 24)]);
  };

  const handleDryRun = async () => {
    if (!activeId) return;
    try {
      await opsApi.savePipeline({
        id: activeId,
        name,
        description,
        nodes,
        edges,
        scheduleCron: scheduleCron.trim(),
        scheduleEnabled,
        webhookToken: webhookToken.trim(),
        tenantId: activeTenantId || 'default',
      });
      const res = await opsApi.dryRunPipeline(activeId);
      const steps = Array.isArray(res.steps) ? res.steps : [];
      setExecutionMode('dry-run');
      setDryRunSteps(steps);
      setDebugStepIndex(steps.length > 0 ? 0 : null);
      setDebugPlaying(false);
      recordRun('dry-run', steps);
      steps.forEach((st: any, idx: number) => {
        window.setTimeout(() => setHighlightedNodeId(st.nodeId), idx * 450);
      });
      window.setTimeout(() => setHighlightedNodeId(null), steps.length * 450 + 500);
      onAddToast?.('success', 'Pipeline Dry-Run Complete', `Executed ${steps.length} topological stages.`);
    } catch (err: any) {
      onAddToast?.('error', 'Dry-Run Failed', err?.message);
    }
  };

  const handleRunLive = async () => {
    if (!activeId) return;
    setRunningLive(true);
    try {
      await opsApi.savePipeline({
        id: activeId,
        name,
        description,
        nodes,
        edges,
        scheduleCron: scheduleCron.trim(),
        scheduleEnabled,
        webhookToken: webhookToken.trim(),
        tenantId: activeTenantId || 'default',
      });
      const res = await opsApi.runPipeline(activeId, runInputText);
      const steps = Array.isArray(res.steps) ? res.steps : [];
      setExecutionMode('live');
      setDryRunSteps(steps);
      setDebugStepIndex(steps.length > 0 ? 0 : null);
      setDebugPlaying(false);
      recordRun('live', steps);
      steps.forEach((st: any, idx: number) => {
        window.setTimeout(() => setHighlightedNodeId(st.nodeId), idx * 450);
      });
      window.setTimeout(() => setHighlightedNodeId(null), steps.length * 450 + 500);
      onAddToast?.('success', 'Live Pipeline Executed', `Completed ${steps.length} live stages.`);
    } catch (err: any) {
      onAddToast?.('error', 'Live Run Failed', err?.message);
    } finally {
      setRunningLive(false);
    }
  };

  const toggleBreakpoint = (nodeId: string) => {
    setBreakpoints((prev) => ({ ...prev, [nodeId]: !prev[nodeId] }));
  };

  const handleDebugStepTo = (nextIdx: number) => {
    if (dryRunSteps.length === 0) return;
    const clamped = Math.max(0, Math.min(dryRunSteps.length - 1, nextIdx));
    setDebugPlaying(false);
    setDebugStepIndex(clamped);
    setHighlightedNodeId(dryRunSteps[clamped].nodeId);
  };

  const handleReplayFromStep = () => {
    if (dryRunSteps.length === 0) return;
    const startIdx = debugStepIndex ?? 0;
    const target = dryRunSteps[startIdx];
    setDebugStepIndex(startIdx);
    setHighlightedNodeId(target.nodeId);
    setDebugPlaying(true);
    onAddToast?.('info', 'Replaying from Checkpoint', `Starting step playback at #${target.step} (${target.label}).`);
  };

  const handleExportJson = () => {
    const json = exportPipelineTemplateJson(name, description, nodes, edges);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'pipeline'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportTemplateFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parsePipelineTemplateJson(text);
      if (!parsed.ok && 'error' in parsed) {
        onAddToast?.('error', 'Invalid Template', parsed.error);
        return;
      }
      setActiveId('');
      setName(parsed.name);
      setDescription(parsed.description);
      setNodes(parsed.nodes);
      setEdges(parsed.edges);
      setSelectedNodeId(parsed.nodes[0]?.id || null);
      onAddToast?.('success', 'Template Imported', `Loaded ${parsed.nodes.length} nodes and ${parsed.edges.length} links.`);
    } catch (err: any) {
      onAddToast?.('error', 'Import Failed', err?.message || 'Unable to read template file.');
    }
  };

  const handleImportMcpPreset = (preset: InspectorPreset) => {
    const nextNode = buildMcpNodeFromPreset(preset, nodes.length);
    setNodes((prev) => [...prev, nextNode]);
    setSelectedNodeId(nextNode.id);
    onAddToast?.('success', 'MCP Preset Added', `Added node "${nextNode.label}" bound to ${preset.toolName}.`);
  };

  const handleTestMcpNode = async (node: PipelineNode) => {
    const toolName = typeof node.config?.toolName === 'string' ? node.config.toolName.trim() : '';
    if (!toolName) {
      setNodeTestResult({
        nodeId: node.id,
        loading: false,
        ok: false,
        latencyMs: null,
        message: 'Set a tool name before testing this MCP node.',
        preview: '',
      });
      return;
    }

    const transport = node.config?.transport === 'http' ? 'http' : 'stdio';
    const agentId = typeof node.config?.agentId === 'string' && node.config.agentId.trim()
      ? node.config.agentId.trim()
      : 'hermes-agent';
    const rawPayload = typeof node.config?.payloadText === 'string' ? node.config.payloadText : '{}';
    let parsedArgs: Record<string, unknown> = {};
    try {
      const candidate = JSON.parse(rawPayload);
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsedArgs = candidate;
      } else {
        throw new Error('Payload must be a JSON object.');
      }
    } catch (err: any) {
      setNodeTestResult({
        nodeId: node.id,
        loading: false,
        ok: false,
        latencyMs: null,
        message: err?.message || 'Invalid JSON arguments.',
        preview: '',
      });
      return;
    }

    setNodeTestResult({
      nodeId: node.id,
      loading: true,
      ok: null,
      latencyMs: null,
      message: `Calling ${toolName} (${transport}/${agentId})…`,
      preview: '',
    });

    try {
      const bodyPayload: Record<string, any> = {
        agentId,
        transport,
        toolName,
        arguments: parsedArgs,
        timeoutMs: 8000,
      };
      if (transport === 'stdio') {
        bodyPayload.command = typeof node.config?.command === 'string' && node.config.command.trim()
          ? node.config.command.trim()
          : 'everos-mcp';
        const argsStr = typeof node.config?.args === 'string' ? node.config.args.trim() : '';
        bodyPayload.args = argsStr ? argsStr.split(/\s+/).filter(Boolean) : [];
      } else {
        bodyPayload.url = typeof node.config?.url === 'string' ? node.config.url.trim() : '';
      }

      const res = await apiFetch('/api/mcp/call-tool', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });
      const data = await res.json().catch(() => ({}));
      const ok = Boolean(res.ok && data?.success && !data?.isError);
      setNodeTestResult({
        nodeId: node.id,
        loading: false,
        ok,
        latencyMs: typeof data?.latencyMs === 'number' ? data.latencyMs : null,
        message: typeof data?.message === 'string' ? data.message : ok ? 'Succeeded.' : `HTTP ${res.status}`,
        preview: JSON.stringify(data?.rpcResponse ?? data?.error ?? data, null, 2).slice(0, 600),
      });
    } catch (err: any) {
      setNodeTestResult({
        nodeId: node.id,
        loading: false,
        ok: false,
        latencyMs: null,
        message: err?.message || 'Network error testing MCP node.',
        preview: '',
      });
    }
  };

  const handleRunTopologyCheck = () => {
    setTopologyResult(analyzePipelineTopology(nodes, edges));
    setShowProfilerModal(true);
  };

  const selectedNode = nodes.find((n) => n.id === selectedNodeId) || null;
  const nodeMap = new Map<string, PipelineNode>(nodes.map((n) => [n.id, n]));

  return (
    <div className="space-y-4">
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
            <Workflow className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">MCP Agent Pipeline Visualizer</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Drag nodes to arrange, click link icons to wire stages, and validate DAG execution order.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isReadOnly && (
            <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[11px] font-mono font-semibold">
              Read-Only Viewer
            </span>
          )}
          {activeTenantId && (
            <button
              type="button"
              onClick={() => setShowAllTenants((v) => !v)}
              className="px-2.5 py-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 text-[11px] font-medium text-indigo-700 dark:text-indigo-300 cursor-pointer"
              title="Toggle workspace-scoped pipelines vs all workspaces"
            >
              Scope: {showAllTenants ? 'All Workspaces' : activeTenantId}
            </button>
          )}
          <select
            value={activeId}
            onChange={(e) => {
              const found = pipelines.find((p) => p.id === e.target.value);
              if (found) selectPipeline(found);
            }}
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-200"
          >
            {pipelines.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={isReadOnly}
            onClick={() => {
              setActiveId('');
              setName('New Agent Pipeline');
              setDescription('');
              setNodes([{ id: 'n_start', label: 'Trigger', kind: 'trigger', x: 80, y: 140, config: {} }]);
              setEdges([]);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <Plus className="w-3.5 h-3.5" />
            New
          </button>
          <input
            ref={importFileRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => void handleImportTemplateFile(e)}
          />
          <button
            type="button"
            disabled={isReadOnly}
            onClick={() => setShowPresetPicker(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 disabled:opacity-45 text-indigo-700 dark:text-indigo-300 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Server className="w-3.5 h-3.5" />
            MCP Preset
          </button>
          <button
            type="button"
            disabled={isReadOnly}
            onClick={() => importFileRef.current?.click()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45"
          >
            <Upload className="w-3.5 h-3.5" />
            Import
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            JSON
          </button>
          <button
            type="button"
            onClick={() => setShowHelmModal(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-700 dark:text-cyan-300 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Server className="w-3.5 h-3.5" />
            Helm
          </button>
          <button
            type="button"
            onClick={handleRunTopologyCheck}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-violet-500/40 bg-violet-500/10 hover:bg-violet-500/20 text-violet-700 dark:text-violet-300 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Cpu className="w-3.5 h-3.5" />
            Check DAG
          </button>
          <button
            type="button"
            onClick={handleDryRun}
            disabled={!activeId || isReadOnly}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-45 disabled:cursor-not-allowed text-emerald-700 dark:text-emerald-300 text-xs font-semibold"
          >
            <Play className="w-3.5 h-3.5" />
            Dry-Run
          </button>
          <button
            type="button"
            onClick={handleRunLive}
            disabled={!activeId || runningLive || isReadOnly}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-semibold"
          >
            <Zap className="w-3.5 h-3.5" />
            {runningLive ? 'Running...' : 'Run Live'}
          </button>
          <button
            type="button"
            onClick={() => setShowTriggersPanel((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
              showTriggersPanel || scheduleEnabled
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                : 'border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            {scheduleEnabled ? 'Scheduled' : 'Triggers'}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || isReadOnly}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-semibold"
          >
            <Save className="w-3.5 h-3.5" />
            Save
          </button>
        </div>
      </div>

      {showTriggersPanel && (
        <div className="p-4 rounded-2xl border border-amber-500/30 bg-amber-50/70 dark:bg-slate-900/90 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-amber-500" />
                Cron Schedule Trigger
              </span>
              <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  disabled={isReadOnly}
                  checked={scheduleEnabled}
                  onChange={(e) => setScheduleEnabled(e.target.checked)}
                />
                <span>{scheduleEnabled ? 'Enabled' : 'Paused'}</span>
              </label>
            </div>
            <div className="flex items-center gap-2">
              <select
                aria-label="Cron preset"
                disabled={isReadOnly}
                value={['*/5 * * * *', '*/15 * * * *', '0 * * * *', '0 0 * * *'].includes(scheduleCron) ? scheduleCron : 'custom'}
                onChange={(e) => {
                  if (e.target.value !== 'custom') setScheduleCron(e.target.value);
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="*/5 * * * *">Every 5 mins</option>
                <option value="*/15 * * * *">Every 15 mins</option>
                <option value="0 * * * *">Hourly</option>
                <option value="0 0 * * *">Daily</option>
                <option value="custom">Custom Cron</option>
              </select>
              <input
                type="text"
                disabled={isReadOnly}
                value={scheduleCron}
                onChange={(e) => setScheduleCron(e.target.value)}
                placeholder="*/15 * * * *"
                className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
              <Webhook className="w-3.5 h-3.5 text-rose-500" />
              Webhook Ingress Endpoint
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-950 text-emerald-300 font-mono text-[11px] truncate border border-slate-800">
                /api/pipelines/{activeId || '<save-first>'}/webhook
              </code>
              <button
                type="button"
                disabled={!activeId}
                onClick={() => {
                  const url = `${window.location.origin}/api/pipelines/${activeId}/webhook`;
                  void copyTextToClipboard(url).then((ok) => {
                    if (ok) {
                      setCopiedWebhook(true);
                      window.setTimeout(() => setCopiedWebhook(false), 1800);
                    }
                  });
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 inline-flex items-center gap-1"
              >
                <Copy className="w-3 h-3" />
                {copiedWebhook ? 'Copied' : 'Copy'}
              </button>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                disabled={isReadOnly}
                value={webhookToken}
                onChange={(e) => setWebhookToken(e.target.value)}
                placeholder="Optional webhook secret token (x-clawdock-webhook-token)"
                className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px]"
              />
              <button
                type="button"
                disabled={!activeId || triggeringWebhook || isReadOnly}
                onClick={() => void handleTestWebhook()}
                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-45 text-white font-semibold"
              >
                {triggeringWebhook ? 'Testing…' : 'Test Webhook'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={runInputText}
          onChange={(e) => setRunInputText(e.target.value)}
          placeholder="Live execution prompt / payload input"
          className="flex-1 min-w-[260px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-200"
        />
      </div>

      {/* Node Palette & Metadata */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Pipeline name"
          className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold text-slate-900 dark:text-white w-64"
        />
        <span className="text-[11px] text-slate-500 font-medium ml-2">Add Node:</span>
        {(['trigger', 'agent', 'mcp', 'skill', 'router', 'webhook', 'everos', 'policy'] as NodeKind[]).map((kind) => {
          const Icon = NODE_STYLE[kind].icon;
          return (
            <button
              key={kind}
              type="button"
              onClick={() => addNode(kind)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-indigo-400 text-xs font-medium capitalize text-slate-700 dark:text-slate-200"
            >
              <Icon className="w-3.5 h-3.5" />
              {kind}
            </button>
          );
        })}
        {connectFromId && (
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 text-[11px] font-medium">
            <Link2 className="w-3 h-3" />
            Select destination node to connect
            <button type="button" onClick={() => setConnectFromId(null)} className="ml-1">
              <X className="w-3 h-3" />
            </button>
          </span>
        )}
      </div>

      {/* Canvas + Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-4 gap-4">
        <div
          ref={canvasRef}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerUp}
          className="xl:col-span-3 relative h-[440px] rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-auto select-none"
        >
          <div className="relative min-w-[1160px] h-[420px]">
            <svg className="absolute inset-0 w-full h-full pointer-events-none">
              <defs>
                <marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto">
                  <path d="M0,0 L0,6 L7,3 z" fill="#6366f1" />
                </marker>
              </defs>
              {edges.map((edge) => {
                const a = nodeMap.get(edge.from);
                const b = nodeMap.get(edge.to);
                if (!a || !b) return null;
                const x1 = a.x + NODE_W;
                const y1 = a.y + NODE_H / 2;
                const x2 = b.x;
                const y2 = b.y + NODE_H / 2;
                const mx = (x1 + x2) / 2;
                return (
                  <g key={edge.id}>
                    <path
                      d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                      fill="none"
                      stroke={highlightedNodeId === edge.to ? '#10b981' : '#6366f1'}
                      strokeWidth={highlightedNodeId === edge.to ? 3 : 2}
                      strokeOpacity={0.75}
                      markerEnd="url(#arrow)"
                    />
                    {edge.label && (
                      <text x={mx} y={(y1 + y2) / 2 - 6} textAnchor="middle" className="fill-slate-500 text-[10px] font-mono">
                        {edge.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>

            {nodes.map((node) => {
              const style = NODE_STYLE[node.kind] || NODE_STYLE.agent;
              const Icon = style.icon;
              const isSelected = selectedNodeId === node.id;
              const activeDebugNodeId = debugStepIndex !== null ? dryRunSteps[debugStepIndex]?.nodeId : null;
              const isActive = highlightedNodeId === node.id || activeDebugNodeId === node.id;
              const isLinkSource = connectFromId === node.id;
              const hasBreakpoint = Boolean(breakpoints[node.id]);
              return (
                <div
                  key={node.id}
                  style={{ left: node.x, top: node.y, width: NODE_W, height: NODE_H }}
                  onPointerDown={(e) => {
                    if ((e.target as HTMLElement).closest('button')) return;
                    if (!canvasRef.current) return;
                    const rect = canvasRef.current.getBoundingClientRect();
                    dragRef.current = {
                      nodeId: node.id,
                      offsetX: e.clientX - rect.left - node.x,
                      offsetY: e.clientY - rect.top - node.y,
                    };
                    setSelectedNodeId(node.id);
                  }}
                  className={`absolute rounded-xl border bg-white dark:bg-slate-900 p-2.5 shadow-sm cursor-grab active:cursor-grabbing transition-shadow ${
                    isActive
                      ? 'ring-2 ring-emerald-500 border-emerald-500 shadow-lg shadow-emerald-500/25 scale-[1.03] z-10'
                      : hasBreakpoint
                        ? 'ring-2 ring-rose-500/70 border-rose-500/70'
                        : isSelected
                          ? 'ring-2 ring-indigo-500 border-indigo-500'
                          : isLinkSource
                            ? 'ring-2 ring-amber-400 border-amber-400'
                            : style.border
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 mb-1">
                    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-mono font-bold uppercase ${style.badge}`}>
                      <Icon className="w-2.5 h-2.5" />
                      {node.kind}
                    </span>
                    <div className="flex items-center gap-0.5">
                      {isActive && (
                        <span className="flex h-2 w-2 relative mr-0.5">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label={`${hasBreakpoint ? 'Remove' : 'Set'} breakpoint on ${node.label}`}
                        title={hasBreakpoint ? 'Remove breakpoint' : 'Set step breakpoint'}
                        onClick={() => toggleBreakpoint(node.id)}
                        className={`p-0.5 rounded cursor-pointer ${
                          hasBreakpoint ? 'text-rose-500 hover:text-rose-400' : 'text-slate-400 hover:text-rose-500'
                        }`}
                      >
                        <span className={`block w-2.5 h-2.5 rounded-full border ${hasBreakpoint ? 'bg-rose-500 border-rose-500' : 'border-current'}`} />
                      </button>
                      <button
                        type="button"
                        title={connectFromId ? 'Connect to this node' : 'Start connection from this node'}
                        onClick={() => handlePortClick(node.id)}
                        className="p-0.5 rounded hover:bg-indigo-500/20 text-slate-400 hover:text-indigo-500 cursor-pointer"
                      >
                        <Link2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">{node.label}</div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Inspector */}
        <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80 space-y-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Node Inspector</h3>
          {selectedNode ? (
            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Label</label>
                <input
                  type="text"
                  value={selectedNode.label}
                  onChange={(e) =>
                    setNodes((prev) => prev.map((n) => (n.id === selectedNode.id ? { ...n, label: e.target.value } : n)))
                  }
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Outgoing Edges</label>
                <div className="space-y-1">
                  {edges.filter((e) => e.from === selectedNode.id).length === 0 ? (
                    <div className="text-[11px] text-slate-400 italic">No outgoing links</div>
                  ) : (
                    edges
                      .filter((e) => e.from === selectedNode.id)
                      .map((e) => (
                        <div key={e.id} className="flex items-center justify-between px-2 py-1 rounded bg-slate-100 dark:bg-slate-800">
                          <span className="truncate">→ {nodeMap.get(e.to)?.label || e.to}</span>
                          <button
                            type="button"
                            onClick={() => setEdges((prev) => prev.filter((item) => item.id !== e.id))}
                            className="text-rose-500 hover:text-rose-400 ml-2"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ))
                  )}
                </div>
              </div>
              {selectedNode.kind === 'mcp' && (
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                    MCP Tool Binding
                  </div>
                  <input
                    type="text"
                    aria-label="MCP tool name"
                    value={String(selectedNode.config?.toolName || '')}
                    onChange={(e) =>
                      setNodes((prev) =>
                        prev.map((n) =>
                          n.id === selectedNode.id
                            ? { ...n, config: { ...n.config, toolName: e.target.value } }
                            : n
                        )
                      )
                    }
                    placeholder="everos_search"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px] text-slate-900 dark:text-white"
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      aria-label="MCP target agent"
                      value={String(selectedNode.config?.agentId || 'hermes-agent')}
                      onChange={(e) =>
                        setNodes((prev) =>
                          prev.map((n) =>
                            n.id === selectedNode.id
                              ? { ...n, config: { ...n.config, agentId: e.target.value } }
                              : n
                          )
                        )
                      }
                      className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[10px] text-slate-800 dark:text-slate-200"
                    >
                      <option value="hermes-agent">hermes-agent</option>
                      <option value="zeroclaw">zeroclaw</option>
                      <option value="openclaw">openclaw</option>
                      <option value="picoclaw">picoclaw</option>
                    </select>
                    <select
                      aria-label="MCP transport"
                      value={String(selectedNode.config?.transport || 'stdio')}
                      onChange={(e) =>
                        setNodes((prev) =>
                          prev.map((n) =>
                            n.id === selectedNode.id
                              ? { ...n, config: { ...n.config, transport: e.target.value } }
                              : n
                          )
                        )
                      }
                      className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[10px] text-slate-800 dark:text-slate-200"
                    >
                      <option value="stdio">stdio</option>
                      <option value="http">http</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(nodeTestResult?.nodeId === selectedNode.id && nodeTestResult.loading)}
                    onClick={() => void handleTestMcpNode(selectedNode)}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                  >
                    {nodeTestResult?.nodeId === selectedNode.id && nodeTestResult.loading ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    <span>Test MCP Node</span>
                  </button>
                  {nodeTestResult && nodeTestResult.nodeId === selectedNode.id && !nodeTestResult.loading && (
                    <div
                      className={`p-2 rounded-lg border text-[10px] font-mono space-y-1 ${
                        nodeTestResult.ok
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-200'
                          : 'bg-rose-500/10 border-rose-500/30 text-rose-800 dark:text-rose-200'
                      }`}
                    >
                      <div className="font-semibold">
                        {nodeTestResult.ok ? 'OK' : 'Error'}
                        {nodeTestResult.latencyMs !== null ? ` · ${nodeTestResult.latencyMs}ms` : ''}
                      </div>
                      <div className="break-words">{nodeTestResult.message}</div>
                      {nodeTestResult.preview && (
                        <pre className="p-1.5 rounded bg-slate-950 text-slate-200 overflow-x-auto max-h-28 whitespace-pre-wrap break-words">
                          {nodeTestResult.preview}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              )}

              {selectedNode.kind === 'everos' && (
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-purple-700 dark:text-purple-300">
                    <Brain className="w-3.5 h-3.5" />
                    EverOS Memory Configuration
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-500 mb-0.5">Memory Action</label>
                    <select
                      aria-label="EverOS action"
                      value={String(selectedNode.config?.action || 'search')}
                      onChange={(e) =>
                        setNodes((prev) =>
                          prev.map((n) =>
                            n.id === selectedNode.id
                              ? { ...n, config: { ...n.config, action: e.target.value } }
                              : n
                          )
                        )
                      }
                      className="w-full px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px] text-slate-800 dark:text-slate-200"
                    >
                      <option value="search">search (Hybrid mRAG Recall)</option>
                      <option value="store">store (Save Context Memory)</option>
                      <option value="consolidate">consolidate (LanceDB Index & Re-rank)</option>
                      <option value="sync">sync (Cross-Agent Memory Matrix)</option>
                    </select>
                  </div>
                  <div>
                    <div className="flex justify-between text-[10px] text-slate-500 mb-0.5">
                      <span>Hybrid Alpha (BM25 vs Vector)</span>
                      <span className="font-mono">{Number(selectedNode.config?.alpha ?? 0.7).toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.05"
                      aria-label="EverOS hybrid alpha"
                      value={Number(selectedNode.config?.alpha ?? 0.7)}
                      onChange={(e) =>
                        setNodes((prev) =>
                          prev.map((n) =>
                            n.id === selectedNode.id
                              ? { ...n, config: { ...n.config, alpha: parseFloat(e.target.value) } }
                              : n
                          )
                        )
                      }
                      className="w-full h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-purple-600"
                    />
                    <div className="flex justify-between text-[9px] text-slate-400">
                      <span>0.0 (BM25 Keyword)</span>
                      <span>1.0 (Dense Vector)</span>
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-500 mb-0.5">Target Agent Namespace</label>
                    <select
                      aria-label="EverOS target agent"
                      value={String(selectedNode.config?.agentId || 'openclaw')}
                      onChange={(e) =>
                        setNodes((prev) =>
                          prev.map((n) =>
                            n.id === selectedNode.id
                              ? { ...n, config: { ...n.config, agentId: e.target.value } }
                              : n
                          )
                        )
                      }
                      className="w-full px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px] text-slate-800 dark:text-slate-200"
                    >
                      <option value="openclaw">openclaw (Default Agent)</option>
                      <option value="hermes-agent">hermes-agent</option>
                      <option value="zeroclaw">zeroclaw</option>
                      <option value="picoclaw">picoclaw</option>
                      <option value="all">all (Cross-Agent Blackboard)</option>
                    </select>
                  </div>
                </div>
              )}

              {selectedNode.kind === 'policy' && (
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-teal-700 dark:text-teal-300">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Self-Healing & Health Policy Gate
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-500 mb-0.5">Policy Enforcement Rule</label>
                    <select
                      aria-label="Container policy rule"
                      value={String(selectedNode.config?.rule || 'restart-on-unhealthy')}
                      onChange={(e) =>
                        setNodes((prev) =>
                          prev.map((n) =>
                            n.id === selectedNode.id
                              ? { ...n, config: { ...n.config, rule: e.target.value } }
                              : n
                          )
                        )
                      }
                      className="w-full px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px] text-slate-800 dark:text-slate-200"
                    >
                      <option value="restart-on-unhealthy">restart-on-unhealthy (Self-Healing Restart)</option>
                      <option value="limit-memory-spike">limit-memory-spike (Dynamic Throttle)</option>
                      <option value="cpu-throttle-on-anomaly">cpu-throttle-on-anomaly (Cap CPU Quota)</option>
                      <option value="strict-mcp-whitelist">strict-mcp-whitelist (Isolate Network)</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <div>
                      <label className="block text-[10px] text-slate-500 mb-0.5">Max Retries</label>
                      <input
                        type="number"
                        min="1"
                        max="10"
                        aria-label="Policy max retries"
                        value={Number(selectedNode.config?.maxRetries ?? 3)}
                        onChange={(e) =>
                          setNodes((prev) =>
                            prev.map((n) =>
                              n.id === selectedNode.id
                                ? { ...n, config: { ...n.config, maxRetries: parseInt(e.target.value) || 1 } }
                                : n
                            )
                          )
                        }
                        className="w-full px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px] text-slate-800 dark:text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-500 mb-0.5">Target Scope</label>
                      <select
                        aria-label="Policy target scope"
                        value={String(selectedNode.config?.targetScope || 'all-agents')}
                        onChange={(e) =>
                          setNodes((prev) =>
                            prev.map((n) =>
                              n.id === selectedNode.id
                                ? { ...n, config: { ...n.config, targetScope: e.target.value } }
                                : n
                            )
                          )
                        }
                        className="w-full px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px] text-slate-800 dark:text-slate-200"
                      >
                        <option value="all-agents">all-agents</option>
                        <option value="hermes-agent">hermes-agent</option>
                        <option value="zeroclaw">zeroclaw</option>
                        <option value="openclaw">openclaw</option>
                        <option value="picoclaw">picoclaw</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  setNodes((prev) => prev.filter((n) => n.id !== selectedNode.id));
                  setEdges((prev) => prev.filter((e) => e.from !== selectedNode.id && e.to !== selectedNode.id));
                  setSelectedNodeId(null);
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/30 text-xs font-semibold cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete Node
              </button>
            </div>
          ) : (
            <p className="text-xs text-slate-500 italic">Click any node on the canvas to edit its label, test MCP bindings, inspect links, or delete it.</p>
          )}

          {dryRunSteps.length > 0 && (
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 min-w-0" data-testid="pipeline-step-debugger">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                  <Bug className="w-3.5 h-3.5" />
                  <span>{executionMode === 'live' ? 'Live Trace Debugger' : 'Dry-Run Step Debugger'}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setDebugInspectorOpen((v) => !v)}
                  className="text-[10px] font-mono text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                >
                  {debugInspectorOpen ? 'Hide JSON' : 'Show JSON'}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1 p-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  aria-label="Step Back"
                  onClick={() => handleDebugStepTo((debugStepIndex ?? 0) - 1)}
                  disabled={debugStepIndex === null || debugStepIndex <= 0}
                  className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
                >
                  <SkipBack className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label={debugPlaying ? 'Pause Debugger' : 'Play Debugger'}
                  onClick={() => {
                    if (debugPlaying) {
                      setDebugPlaying(false);
                    } else {
                      if (debugStepIndex === null || debugStepIndex >= dryRunSteps.length - 1) {
                        setDebugStepIndex(0);
                        setHighlightedNodeId(dryRunSteps[0]?.nodeId || null);
                      }
                      setDebugPlaying(true);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-semibold cursor-pointer"
                >
                  {debugPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  {debugPlaying ? 'Pause' : 'Play'}
                </button>
                <button
                  type="button"
                  aria-label="Step Forward"
                  onClick={() => handleDebugStepTo(debugStepIndex === null ? 0 : debugStepIndex + 1)}
                  disabled={debugStepIndex !== null && debugStepIndex >= dryRunSteps.length - 1}
                  className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Reset Debugger"
                  onClick={() => {
                    setDebugPlaying(false);
                    setDebugStepIndex(0);
                    setHighlightedNodeId(dryRunSteps[0]?.nodeId || null);
                  }}
                  className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleReplayFromStep}
                  className="ml-auto px-2 py-1 rounded border border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-[10px] font-semibold cursor-pointer"
                >
                  Replay from Step
                </button>
              </div>

              <div className="space-y-1 max-h-48 overflow-y-auto">
                {dryRunSteps.map((st, idx) => {
                  const isCurrent = debugStepIndex === idx;
                  const bpHit = Boolean(breakpoints[st.nodeId]);
                  return (
                    <button
                      type="button"
                      key={`${st.nodeId}-${st.step}`}
                      onClick={() => handleDebugStepTo(idx)}
                      className={`w-full text-left p-2 rounded border space-y-0.5 text-[11px] cursor-pointer transition-colors ${
                        isCurrent
                          ? 'bg-emerald-500/20 border-emerald-500/60'
                          : 'bg-emerald-500/5 border-emerald-500/20 hover:bg-emerald-500/10'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <span className="inline-flex items-center gap-1 truncate font-medium text-emerald-800 dark:text-emerald-200">
                          <CheckCircle2 className="w-3 h-3 shrink-0" />
                          {st.step}. {st.label}
                          {bpHit && (
                            <span className="ml-1 inline-block w-2 h-2 rounded-full bg-rose-500 shrink-0" title="Breakpoint set" />
                          )}
                        </span>
                        <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400 shrink-0">{st.durationMs}ms</span>
                      </div>
                      <div className="text-[10px] text-slate-600 dark:text-slate-300 break-words">{st.outputSummary}</div>
                    </button>
                  );
                })}
              </div>

              {debugInspectorOpen && debugStepIndex !== null && dryRunSteps[debugStepIndex] && (
                <pre className="p-2 rounded-lg bg-slate-950 border border-slate-800 text-[10px] font-mono text-emerald-300 overflow-x-auto max-h-40 whitespace-pre-wrap break-words">
                  {JSON.stringify(
                    {
                      step: dryRunSteps[debugStepIndex].step,
                      nodeId: dryRunSteps[debugStepIndex].nodeId,
                      label: dryRunSteps[debugStepIndex].label,
                      durationMs: dryRunSteps[debugStepIndex].durationMs,
                      status: dryRunSteps[debugStepIndex].status || 'ok',
                      outputSummary: dryRunSteps[debugStepIndex].outputSummary,
                      inputText: runInputText,
                      breakpointHit: Boolean(breakpoints[dryRunSteps[debugStepIndex].nodeId]),
                    },
                    null,
                    2
                  )}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>

      <PipelineRunHistoryPanel runs={runHistory} onClear={() => setRunHistory([])} />

      <PipelineMcpPresetPicker
        isOpen={showPresetPicker}
        onClose={() => setShowPresetPicker(false)}
        onImportPreset={handleImportMcpPreset}
      />

      {/* Helm Export Modal */}
      {showHelmModal && (
        <div role="dialog" aria-modal="true" aria-label="Helm chart export" className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-2xl w-full p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Server className="w-4 h-4 text-cyan-500" />
                Kubernetes Helm Chart Export ({name || 'Pipeline'})
              </h3>
              <button aria-label="Close Helm export" onClick={() => setShowHelmModal(false)} className="text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2">
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Helm chart metadata generated from DAG nodes and MCP bindings:
              </p>
              <pre className="p-3.5 rounded-xl bg-slate-950 text-cyan-300 font-mono text-[11px] overflow-x-auto max-h-72 border border-slate-800">
{`apiVersion: v2
name: ${name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'clawdock-pipeline'}
description: Helm chart for ${name} agent pipeline
version: 0.27.0
appVersion: "0.27.0"
dependencies:
  - name: everos
    version: "0.27.0"
  - name: clawdock-orchestrator
    version: "0.27.0"
nodesTotal: ${nodes.length}
edgesTotal: ${edges.length}
`}
              </pre>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setShowHelmModal(false)}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Deterministic DAG Topology Check Modal */}
      {showProfilerModal && topologyResult && (
        <div role="dialog" aria-modal="true" aria-label="Pipeline DAG topology analysis" className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-xl w-full p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Cpu className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                DAG Topology Check
              </h3>
              <button aria-label="Close topology check" onClick={() => setShowProfilerModal(false)} className="text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-3 gap-3 tabular-nums">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <span className="text-[10px] uppercase text-slate-500 block">Nodes / Edges</span>
                  <span className="text-lg font-bold font-mono text-slate-900 dark:text-white">
                    {topologyResult.totalNodes} / {topologyResult.totalEdges}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <span className="text-[10px] uppercase text-slate-500 block">Critical Depth</span>
                  <span className="text-lg font-bold font-mono text-slate-900 dark:text-white">
                    {topologyResult.maxDepth}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <span className="text-[10px] uppercase text-slate-500 block">MCP Nodes</span>
                  <span className="text-lg font-bold font-mono text-indigo-600 dark:text-indigo-400">
                    {topologyResult.mcpNodeCount}
                  </span>
                </div>
              </div>
              {topologyResult.warnings.length > 0 ? (
                <div className="rounded-xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-950/25 p-3 space-y-1 text-amber-900 dark:text-amber-200">
                  <div className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    <span>{topologyResult.warnings.length} issue{topologyResult.warnings.length === 1 ? '' : 's'} detected</span>
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5">
                    {topologyResult.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="rounded-xl border border-emerald-300 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/25 p-3 flex items-center gap-2 text-emerald-800 dark:text-emerald-200">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span>DAG is acyclic, connected, and all MCP nodes have tool bindings.</span>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setShowProfilerModal(false)}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
