import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookmarkCheck,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  History,
  Layers,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import { MCPServerConfig } from '../../types';
import { copyTextToClipboard } from '../../utils/clipboard';
import { getApiAuthHeaders } from '../../utils/api/core';
import {
  buildJsonRpcToolCallEnvelope,
  buildSamplePayloadFromSchema,
  evaluateInspectorAssertions,
  extractSchemaParameterRows,
  loadLocalInspectorHistory,
  loadLocalInspectorPresets,
  saveLocalInspectorHistory,
  saveLocalInspectorPresets,
  validatePayloadAgainstSchema,
  type InspectorAssertion,
  type InspectorPreset,
} from '../../utils/mcpSchemaHelpers';
import { InspectorPayloadForm } from './InspectorPayloadForm';
import { InspectorPresetsPanel, type SuiteRunRecord } from './InspectorPresetsPanel';

interface MCPToolSchemaInspectorViewProps {
  mcpServers: MCPServerConfig[];
  catalogServers: MCPServerConfig[];
  selectedAgentId: string;
}

type ToolSourceKind = 'live' | 'installed' | 'catalog';
type InspectorTab = 'schema' | 'payload' | 'response' | 'suite' | 'history';
type PayloadEditorMode = 'form' | 'json';
type TransportMode = 'stdio' | 'http';

interface InspectorToolEntry {
  key: string;
  toolName: string;
  serverName: string;
  serverId: string;
  description: string;
  transport: TransportMode;
  command: string;
  args: string[];
  url: string;
  source: ToolSourceKind;
  hasLiveSchema: boolean;
  inputSchema: Record<string, any>;
}

interface DiscoveryState {
  running: boolean;
  ok: boolean | null;
  transport: TransportMode;
  target: string;
  latencyMs: number | null;
  protocolVersion: string | null;
  serverInfo: { name: string; version: string | null } | null;
  discoveredCount: number;
  message: string;
  error: string | null;
}

interface ToolCallResponsePayload {
  success: boolean;
  reachable: boolean;
  isError: boolean;
  transport: TransportMode;
  agentId: string;
  containerName: string | null;
  containerRunning: boolean;
  httpStatus: number | null;
  latencyMs: number;
  protocolVersion: string | null;
  serverInfo: { name: string; version: string | null } | null;
  rpcRequest: Record<string, any>;
  rpcResponse: Record<string, any> | null;
  rawStdout: string;
  rawStderr: string;
  message: string;
  error: string | null;
  calledAt: string;
}

interface CallHistoryEntry {
  id: string;
  timestamp: string;
  toolName: string;
  serverName: string;
  agentId: string;
  transport: TransportMode;
  payloadText: string;
  response: ToolCallResponsePayload;
}

const AGENT_OPTIONS = [
  { id: 'hermes-agent', label: 'hermes-agent (Python)' },
  { id: 'zeroclaw', label: 'zeroclaw (Rust)' },
  { id: 'openclaw', label: 'openclaw (Node.js)' },
  { id: 'picoclaw', label: 'picoclaw (RISC-V)' },
] as const;

const FALLBACK_INSTALLED_SCHEMA: Record<string, any> = {
  type: 'object',
  properties: {
    query: { type: 'string', description: 'Primary query or input string' },
    options: { type: 'object', description: 'Optional parameters object' },
  },
  required: ['query'],
};

const FALLBACK_CATALOG_SCHEMA: Record<string, any> = {
  type: 'object',
  properties: {
    path: { type: 'string', description: 'Resource path or identifier' },
    payload: { type: 'string', description: 'Optional payload content' },
  },
};

function parseArgsInput(raw: string): string[] {
  return raw
    .split(/\s+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function formatTimeShort(iso: string): string {
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return iso;
    return dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return iso;
  }
}

function normalizeCallResult(
  data: any,
  resOk: boolean,
  resStatus: number,
  fallback: { transport: TransportMode; agentId: string; rpcRequest: Record<string, any>; elapsed: number }
): ToolCallResponsePayload {
  const hasRpcError = Boolean(data?.rpcResponse?.error);
  const hasResultError = Boolean(data?.rpcResponse?.result?.isError);
  return {
    success: Boolean(resOk && data?.success),
    reachable: Boolean(data?.reachable),
    isError: !resOk || hasRpcError || hasResultError || Boolean(data?.isError ?? !data?.success),
    transport: data?.transport === 'http' ? 'http' : fallback.transport,
    agentId: typeof data?.agentId === 'string' ? data.agentId : fallback.agentId,
    containerName: typeof data?.containerName === 'string' ? data.containerName : null,
    containerRunning: Boolean(data?.containerRunning),
    httpStatus: typeof data?.httpStatus === 'number' ? data.httpStatus : resOk ? null : resStatus,
    latencyMs: typeof data?.latencyMs === 'number' ? data.latencyMs : fallback.elapsed,
    protocolVersion: typeof data?.protocolVersion === 'string' ? data.protocolVersion : null,
    serverInfo: data?.serverInfo && typeof data.serverInfo === 'object' ? data.serverInfo : null,
    rpcRequest: data?.rpcRequest && typeof data.rpcRequest === 'object' ? data.rpcRequest : fallback.rpcRequest,
    rpcResponse: data?.rpcResponse && typeof data.rpcResponse === 'object' ? data.rpcResponse : null,
    rawStdout: typeof data?.rawStdout === 'string' ? data.rawStdout : '',
    rawStderr: typeof data?.rawStderr === 'string' ? data.rawStderr : '',
    message:
      typeof data?.message === 'string' && data.message
        ? data.message
        : resOk
          ? 'Request completed.'
          : `Request failed (HTTP ${resStatus}).`,
    error: typeof data?.error === 'string' ? data.error : null,
    calledAt: typeof data?.calledAt === 'string' ? data.calledAt : new Date().toISOString(),
  };
}

export const MCPToolSchemaInspectorView: React.FC<MCPToolSchemaInspectorViewProps> = ({
  mcpServers,
  catalogServers,
  selectedAgentId = 'hermes-agent',
}) => {
  const normalizedInitialAgent = AGENT_OPTIONS.some((a) => a.id === selectedAgentId)
    ? selectedAgentId
    : 'hermes-agent';

  const [targetAgent, setTargetAgent] = useState<string>(normalizedInitialAgent);
  const [transport, setTransport] = useState<TransportMode>('stdio');
  const [commandInput, setCommandInput] = useState<string>('everos-mcp');
  const [argsInput, setArgsInput] = useState<string>('');
  const [endpointUrl, setEndpointUrl] = useState<string>('http://everos-mcp:8765/mcp');

  const [sourceFilter, setSourceFilter] = useState<'all' | ToolSourceKind>('all');
  const [selectedServerId, setSelectedServerId] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeTab, setActiveTab] = useState<InspectorTab>('schema');
  const [payloadEditorMode, setPayloadEditorMode] = useState<PayloadEditorMode>('form');

  const [liveTools, setLiveTools] = useState<InspectorToolEntry[]>([]);
  const [discovery, setDiscovery] = useState<DiscoveryState | null>(null);

  const [selectedToolKey, setSelectedToolKey] = useState<string>('');
  const [testPayload, setTestPayload] = useState<string>('{}');
  const [nextRequestId, setNextRequestId] = useState<number>(2);
  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [isExecutingFleet, setIsExecutingFleet] = useState<boolean>(false);
  const [execResult, setExecResult] = useState<ToolCallResponsePayload | null>(null);
  const [fleetResults, setFleetResults] = useState<ToolCallResponsePayload[]>([]);

  const [history, setHistory] = useState<CallHistoryEntry[]>(() =>
    loadLocalInspectorHistory<CallHistoryEntry>()
  );
  const [presets, setPresets] = useState<InspectorPreset[]>(() => loadLocalInspectorPresets());
  const [isSavingPreset, setIsSavingPreset] = useState<boolean>(false);
  const [isRunningSuite, setIsRunningSuite] = useState<boolean>(false);
  const [suiteResults, setSuiteResults] = useState<SuiteRunRecord[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (AGENT_OPTIONS.some((a) => a.id === selectedAgentId)) {
      setTargetAgent(selectedAgentId);
    }
  }, [selectedAgentId]);

  useEffect(() => {
    saveLocalInspectorHistory(history);
  }, [history]);

  useEffect(() => {
    let active = true;
    fetch('/api/mcp/inspector-presets', { headers: getApiAuthHeaders() })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !Array.isArray(data?.presets)) return;
        setPresets(data.presets);
        saveLocalInspectorPresets(data.presets);
      })
      .catch(() => {
        // Keep localStorage presets when backend is unavailable
      });
    return () => {
      active = false;
    };
  }, []);

  const allTools = useMemo<InspectorToolEntry[]>(() => {
    const entries: InspectorToolEntry[] = [];
    const seenNames = new Set<string>();

    for (const live of liveTools) {
      if (seenNames.has(live.toolName)) continue;
      seenNames.add(live.toolName);
      entries.push(live);
    }

    for (const server of mcpServers) {
      if (!server) continue;
      const names =
        Array.isArray(server.toolsProvided) && server.toolsProvided.length > 0
          ? server.toolsProvided
          : [`${(server.name || server.id).toLowerCase().replace(/[^a-z0-9]/g, '_')}_default`];
      const serverTransport: TransportMode =
        server.transport === 'http' || server.transport === 'sse' ? 'http' : 'stdio';

      for (const name of names) {
        if (!name || seenNames.has(name)) continue;
        seenNames.add(name);
        entries.push({
          key: `installed:${server.id}:${name}`,
          toolName: name,
          serverName: server.name || server.id,
          serverId: server.id,
          description: server.description || `Tool provided by ${server.name || server.id}`,
          transport: serverTransport,
          command: server.command || 'everos-mcp',
          args: Array.isArray(server.args) ? server.args : [],
          url: server.url || 'http://everos-mcp:8765/mcp',
          source: 'installed',
          hasLiveSchema: false,
          inputSchema: FALLBACK_INSTALLED_SCHEMA,
        });
      }
    }

    for (const server of catalogServers) {
      if (!server) continue;
      const names =
        Array.isArray(server.toolsProvided) && server.toolsProvided.length > 0
          ? server.toolsProvided
          : [`${server.id}_run`];
      const serverTransport: TransportMode =
        server.transport === 'http' || server.transport === 'sse' ? 'http' : 'stdio';

      for (const name of names) {
        if (!name || seenNames.has(name)) continue;
        seenNames.add(name);
        entries.push({
          key: `catalog:${server.id}:${name}`,
          toolName: name,
          serverName: server.name || server.id,
          serverId: server.id,
          description: server.description || `Catalog tool from ${server.vendor || 'MCP'}`,
          transport: serverTransport,
          command: server.command || 'npx',
          args: Array.isArray(server.args) ? server.args : [],
          url: server.url || 'http://everos-mcp:8765/mcp',
          source: 'catalog',
          hasLiveSchema: false,
          inputSchema: FALLBACK_CATALOG_SCHEMA,
        });
      }
    }

    return entries;
  }, [liveTools, mcpServers, catalogServers]);

  const serverFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const tool of allTools) {
      if (!map.has(tool.serverId)) {
        map.set(tool.serverId, tool.serverName);
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [allTools]);

  useEffect(() => {
    if (selectedServerId !== 'all' && !serverFilterOptions.some((o) => o.id === selectedServerId)) {
      setSelectedServerId('all');
    }
  }, [selectedServerId, serverFilterOptions]);

  const filteredTools = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allTools.filter((tool) => {
      if (sourceFilter !== 'all' && tool.source !== sourceFilter) return false;
      if (selectedServerId !== 'all' && tool.serverId !== selectedServerId) return false;
      if (!q) return true;
      return (
        tool.toolName.toLowerCase().includes(q) ||
        tool.serverName.toLowerCase().includes(q) ||
        tool.description.toLowerCase().includes(q)
      );
    });
  }, [allTools, sourceFilter, selectedServerId, searchQuery]);

  const currentTool = useMemo(() => {
    return (
      allTools.find((t) => t.key === selectedToolKey) ||
      filteredTools[0] ||
      allTools[0] ||
      null
    );
  }, [allTools, filteredTools, selectedToolKey]);

  useEffect(() => {
    if (!currentTool) return;
    if (!selectedToolKey) {
      setSelectedToolKey(currentTool.key);
      const sample = buildSamplePayloadFromSchema(currentTool.inputSchema);
      setTestPayload(JSON.stringify(sample, null, 2));
    }
  }, [currentTool, selectedToolKey]);

  const sourceCounts = useMemo(() => {
    let live = 0;
    let installed = 0;
    let catalog = 0;
    for (const t of allTools) {
      if (t.source === 'live') live += 1;
      else if (t.source === 'installed') installed += 1;
      else catalog += 1;
    }
    return { all: allTools.length, live, installed, catalog };
  }, [allTools]);

  const validation = useMemo(
    () => validatePayloadAgainstSchema(testPayload, currentTool?.inputSchema),
    [testPayload, currentTool]
  );

  const parameterRows = useMemo(
    () => extractSchemaParameterRows(currentTool?.inputSchema),
    [currentTool]
  );

  const requestEnvelopePreview = useMemo(() => {
    if (!currentTool) return null;
    return buildJsonRpcToolCallEnvelope(
      currentTool.toolName,
      validation.parsedArgs || {},
      nextRequestId
    );
  }, [currentTool, validation.parsedArgs, nextRequestId]);

  const handleSelectTool = (tool: InspectorToolEntry) => {
    setSelectedToolKey(tool.key);
    const sample = buildSamplePayloadFromSchema(tool.inputSchema);
    setTestPayload(JSON.stringify(sample, null, 2));
    if (tool.source === 'live') {
      setTransport(tool.transport);
      if (tool.transport === 'stdio') {
        setCommandInput(tool.command || 'everos-mcp');
        setArgsInput(tool.args.join(' '));
      } else {
        setEndpointUrl(tool.url || 'http://everos-mcp:8765/mcp');
      }
    } else if (tool.transport === 'http' && tool.url) {
      setEndpointUrl(tool.url);
    } else if (tool.transport === 'stdio' && tool.command && tool.command !== 'npx') {
      setCommandInput(tool.command);
      setArgsInput(tool.args.join(' '));
    }
  };

  const handleCopy = (text: string, id: string) => {
    void copyTextToClipboard(text).then((ok) => {
      if (ok) {
        setCopiedId(id);
        setTimeout(() => setCopiedId(null), 1500);
      }
    });
  };

  const handleGenerateSample = () => {
    if (!currentTool) return;
    const sample = buildSamplePayloadFromSchema(currentTool.inputSchema);
    setTestPayload(JSON.stringify(sample, null, 2));
  };

  const handleFormatJson = () => {
    if (!validation.parsedArgs) return;
    setTestPayload(JSON.stringify(validation.parsedArgs, null, 2));
  };

  const handleDiscoverLiveTools = async () => {
    const parsedArgs = parseArgsInput(argsInput);
    const targetLabel =
      transport === 'stdio'
        ? `${targetAgent} (${commandInput.trim() || 'everos-mcp'})`
        : endpointUrl.trim();

    setDiscovery({
      running: true,
      ok: null,
      transport,
      target: targetLabel,
      latencyMs: null,
      protocolVersion: null,
      serverInfo: null,
      discoveredCount: 0,
      message: 'Running initialize handshake and tools/list…',
      error: null,
    });

    try {
      const headers = {
        'Content-Type': 'application/json',
        ...getApiAuthHeaders(),
      };

      if (transport === 'stdio') {
        const command = commandInput.trim() || 'everos-mcp';
        const res = await fetch('/api/mcp/probe-stdio', {
          method: 'POST',
          headers,
          body: JSON.stringify({ agentId: targetAgent, command, args: parsedArgs, timeoutMs: 5000 }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.success === false) {
          setDiscovery({
            running: false,
            ok: false,
            transport: 'stdio',
            target: targetLabel,
            latencyMs: null,
            protocolVersion: null,
            serverInfo: null,
            discoveredCount: 0,
            message: `Discovery failed (HTTP ${res.status}).`,
            error: typeof data?.error === 'string' ? data.error : 'Unable to probe container over stdio.',
          });
          return;
        }

        const agentResult =
          Array.isArray(data?.results) && data.results.length > 0
            ? data.results.find((item: any) => item?.agentId === targetAgent) || data.results[0]
            : null;
        const rawTools = Array.isArray(agentResult?.tools) ? agentResult.tools : [];
        const serverLabel = agentResult?.serverInfo?.name || command;
        const mapped: InspectorToolEntry[] = rawTools
          .filter((item: any) => typeof item?.name === 'string' && item.name.trim())
          .map((item: any) => ({
            key: `live:stdio:${targetAgent}:${command}:${item.name}`,
            toolName: item.name,
            serverName: serverLabel,
            serverId: `live-${targetAgent}-${command}`,
            description: typeof item.description === 'string' ? item.description : '',
            transport: 'stdio' as const,
            command,
            args: parsedArgs,
            url: '',
            source: 'live' as const,
            hasLiveSchema: Boolean(item.inputSchema && typeof item.inputSchema === 'object'),
            inputSchema:
              item.inputSchema && typeof item.inputSchema === 'object'
                ? item.inputSchema
                : { type: 'object', properties: {} },
          }));

        if (mapped.length > 0) {
          setLiveTools((prev) => {
            const incomingNames = new Set(mapped.map((m) => m.toolName));
            return [...mapped, ...prev.filter((p) => !incomingNames.has(p.toolName))];
          });
          setSelectedToolKey(mapped[0].key);
          setTestPayload(JSON.stringify(buildSamplePayloadFromSchema(mapped[0].inputSchema), null, 2));
          setSourceFilter('live');
        }

        setDiscovery({
          running: false,
          ok: Boolean(agentResult?.reachable),
          transport: 'stdio',
          target: agentResult?.containerName || targetLabel,
          latencyMs: typeof agentResult?.latencyMs === 'number' ? agentResult.latencyMs : null,
          protocolVersion: agentResult?.protocolVersion || null,
          serverInfo: agentResult?.serverInfo || null,
          discoveredCount: mapped.length,
          message: agentResult?.message || 'Stdio discovery completed.',
          error: agentResult?.error || agentResult?.toolsError || null,
        });
      } else {
        const url = endpointUrl.trim();
        const res = await fetch('/api/mcp/probe', {
          method: 'POST',
          headers,
          body: JSON.stringify({ url }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.success === false) {
          setDiscovery({
            running: false,
            ok: false,
            transport: 'http',
            target: url,
            latencyMs: null,
            protocolVersion: null,
            serverInfo: null,
            discoveredCount: 0,
            message: `HTTP discovery failed (HTTP ${res.status}).`,
            error: typeof data?.error === 'string' ? data.error : 'Invalid or unreachable endpoint URL.',
          });
          return;
        }

        const rawTools = Array.isArray(data?.tools) ? data.tools : [];
        const serverLabel = data?.serverInfo?.name || 'HTTP MCP Server';
        const probedUrl = typeof data?.probedUrl === 'string' ? data.probedUrl : url;
        const mapped: InspectorToolEntry[] = rawTools
          .filter((item: any) => typeof item?.name === 'string' && item.name.trim())
          .map((item: any) => ({
            key: `live:http:${probedUrl}:${item.name}`,
            toolName: item.name,
            serverName: serverLabel,
            serverId: `live-http-${probedUrl}`,
            description: typeof item.description === 'string' ? item.description : '',
            transport: 'http' as const,
            command: '',
            args: [],
            url: probedUrl,
            source: 'live' as const,
            hasLiveSchema: Boolean(item.inputSchema && typeof item.inputSchema === 'object'),
            inputSchema:
              item.inputSchema && typeof item.inputSchema === 'object'
                ? item.inputSchema
                : { type: 'object', properties: {} },
          }));

        if (mapped.length > 0) {
          setLiveTools((prev) => {
            const incomingNames = new Set(mapped.map((m) => m.toolName));
            return [...mapped, ...prev.filter((p) => !incomingNames.has(p.toolName))];
          });
          setSelectedToolKey(mapped[0].key);
          setTestPayload(JSON.stringify(buildSamplePayloadFromSchema(mapped[0].inputSchema), null, 2));
          setSourceFilter('live');
        }

        setDiscovery({
          running: false,
          ok: Boolean(data?.reachable),
          transport: 'http',
          target: probedUrl,
          latencyMs: typeof data?.latencyMs === 'number' ? data.latencyMs : null,
          protocolVersion: data?.protocolVersion || null,
          serverInfo: data?.serverInfo || null,
          discoveredCount: mapped.length,
          message: data?.message || 'HTTP discovery completed.',
          error: data?.toolsError || null,
        });
      }
    } catch (err: unknown) {
      setDiscovery({
        running: false,
        ok: false,
        transport,
        target: targetLabel,
        latencyMs: null,
        protocolVersion: null,
        serverInfo: null,
        discoveredCount: 0,
        message: 'Network error while discovering tools.',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const executeToolRequest = async (opts: {
    agentId: string;
    transport: TransportMode;
    toolName: string;
    argsObj: Record<string, unknown>;
    command: string;
    args: string[];
    url: string;
    requestId: number;
  }): Promise<{ result: ToolCallResponsePayload; fleet: ToolCallResponsePayload[] }> => {
    const rpcRequest = buildJsonRpcToolCallEnvelope(opts.toolName, opts.argsObj, opts.requestId);
    const bodyPayload: Record<string, any> = {
      agentId: opts.agentId,
      transport: opts.transport,
      toolName: opts.toolName,
      arguments: opts.argsObj,
      requestId: opts.requestId,
      timeoutMs: 8000,
    };
    if (opts.transport === 'stdio') {
      bodyPayload.command = opts.command || 'everos-mcp';
      bodyPayload.args = opts.args;
    } else {
      bodyPayload.url = opts.url;
    }

    const startedAt = Date.now();
    try {
      const res = await fetch('/api/mcp/call-tool', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getApiAuthHeaders(),
        },
        body: JSON.stringify(bodyPayload),
      });
      const data = await res.json().catch(() => ({}));
      const elapsed = Math.max(1, Date.now() - startedAt);

      if (data?.fleetMode && Array.isArray(data.results)) {
        const mapped = data.results.map((item: any) =>
          normalizeCallResult(item, res.ok, res.status, {
            transport: opts.transport,
            agentId: item?.agentId || opts.agentId,
            rpcRequest,
            elapsed,
          })
        );
        const firstPrimary = mapped.find((r: ToolCallResponsePayload) => !r.isError) || mapped[0];
        return {
          result:
            firstPrimary ||
            normalizeCallResult(data, res.ok, res.status, {
              transport: opts.transport,
              agentId: 'all',
              rpcRequest,
              elapsed,
            }),
          fleet: mapped,
        };
      }

      return {
        result: normalizeCallResult(data, res.ok, res.status, {
          transport: opts.transport,
          agentId: opts.agentId,
          rpcRequest,
          elapsed,
        }),
        fleet: [],
      };
    } catch (err: unknown) {
      return {
        result: {
          success: false,
          reachable: false,
          isError: true,
          transport: opts.transport,
          agentId: opts.agentId,
          containerName: null,
          containerRunning: false,
          httpStatus: null,
          latencyMs: Math.max(1, Date.now() - startedAt),
          protocolVersion: null,
          serverInfo: null,
          rpcRequest,
          rpcResponse: null,
          rawStdout: '',
          rawStderr: '',
          message: 'Network error sending tools/call request.',
          error: err instanceof Error ? err.message : String(err),
          calledAt: new Date().toISOString(),
        },
        fleet: [],
      };
    }
  };

  const handleSendToolCall = async (runOnAll = false) => {
    if (!currentTool || !validation.parsedArgs || isExecuting || isExecutingFleet) return;

    const reqId = nextRequestId;
    setNextRequestId((prev) => prev + 1);
    if (runOnAll) setIsExecutingFleet(true);
    else setIsExecuting(true);
    setActiveTab('response');

    try {
      const { result, fleet } = await executeToolRequest({
        agentId: runOnAll ? 'all' : targetAgent,
        transport,
        toolName: currentTool.toolName,
        argsObj: validation.parsedArgs,
        command: commandInput.trim() || 'everos-mcp',
        args: parseArgsInput(argsInput),
        url: endpointUrl.trim(),
        requestId: reqId,
      });

      setExecResult(result);
      setFleetResults(fleet);
      setHistory((prev) => [
        {
          id: `${reqId}-${Date.now()}`,
          timestamp: result.calledAt,
          toolName: currentTool.toolName,
          serverName: currentTool.serverName,
          agentId: runOnAll ? 'all' : result.agentId,
          transport: result.transport,
          payloadText: testPayload,
          response: result,
        },
        ...prev.slice(0, 29),
      ]);
    } finally {
      setIsExecuting(false);
      setIsExecutingFleet(false);
    }
  };

  const handleSavePreset = async (name: string, assertions: InspectorAssertion[]) => {
    if (!currentTool || !validation.parsedArgs) return;
    setIsSavingPreset(true);
    const localPreset: InspectorPreset = {
      id: `preset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      toolName: currentTool.toolName,
      agentId: targetAgent,
      transport,
      command: commandInput.trim() || 'everos-mcp',
      args: parseArgsInput(argsInput),
      url: endpointUrl.trim(),
      payloadText: testPayload,
      assertions,
      updatedAt: new Date().toISOString(),
    };

    try {
      const res = await fetch('/api/mcp/inspector-presets', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getApiAuthHeaders(),
        },
        body: JSON.stringify(localPreset),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (Array.isArray(data?.presets)) {
          setPresets(data.presets);
          saveLocalInspectorPresets(data.presets);
          return;
        }
      }
    } catch {
      // Fallback to localStorage below
    } finally {
      setIsSavingPreset(false);
    }

    setPresets((prev) => {
      const next = [localPreset, ...prev.filter((p) => p.id !== localPreset.id)].slice(0, 50);
      saveLocalInspectorPresets(next);
      return next;
    });
  };

  const handleDeletePreset = async (presetId: string) => {
    try {
      const res = await fetch(`/api/mcp/inspector-presets/${encodeURIComponent(presetId)}`, {
        method: 'DELETE',
        headers: getApiAuthHeaders(),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (Array.isArray(data?.presets)) {
          setPresets(data.presets);
          saveLocalInspectorPresets(data.presets);
          return;
        }
      }
    } catch {
      // Fallback to localStorage
    }
    setPresets((prev) => {
      const next = prev.filter((p) => p.id !== presetId);
      saveLocalInspectorPresets(next);
      return next;
    });
  };

  const handleLoadPreset = (preset: InspectorPreset) => {
    const matched = allTools.find((t) => t.toolName === preset.toolName);
    if (matched) setSelectedToolKey(matched.key);
    if (AGENT_OPTIONS.some((a) => a.id === preset.agentId)) {
      setTargetAgent(preset.agentId);
    }
    setTransport(preset.transport);
    if (preset.transport === 'stdio') {
      setCommandInput(preset.command || 'everos-mcp');
      setArgsInput((preset.args || []).join(' '));
    } else {
      setEndpointUrl(preset.url || 'http://everos-mcp:8765/mcp');
    }
    setTestPayload(preset.payloadText);
    setActiveTab('payload');
  };

  const runPresetsList = async (items: InspectorPreset[]) => {
    if (items.length === 0 || isRunningSuite) return;
    setIsRunningSuite(true);
    const records: SuiteRunRecord[] = [];
    let reqId = nextRequestId;

    try {
      for (const preset of items) {
        let parsedArgs: Record<string, unknown> = {};
        try {
          const raw = JSON.parse(preset.payloadText);
          if (raw && typeof raw === 'object' && !Array.isArray(raw)) parsedArgs = raw;
        } catch {
          parsedArgs = {};
        }

        const { result } = await executeToolRequest({
          agentId: preset.agentId === 'all' ? 'all' : preset.agentId,
          transport: preset.transport,
          toolName: preset.toolName,
          argsObj: parsedArgs,
          command: preset.command || 'everos-mcp',
          args: preset.args || [],
          url: preset.url || '',
          requestId: reqId++,
        });

        records.push({
          presetId: preset.id,
          presetName: preset.name,
          toolName: preset.toolName,
          agentId: result.agentId,
          latencyMs: result.latencyMs,
          isError: result.isError,
          summary: evaluateInspectorAssertions(result, preset.assertions || []),
          message: result.message,
        });
      }
      setNextRequestId(reqId);
      setSuiteResults(records);
    } finally {
      setIsRunningSuite(false);
    }
  };

  const responseContentBlocks = Array.isArray(execResult?.rpcResponse?.result?.content)
    ? execResult.rpcResponse.result.content
    : null;

  return (
    <div className="space-y-5">
      {/* Connection & Live Discovery Bar */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 md:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Code2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              Tool Schema Inspector
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Discover live <code className="font-mono text-slate-800 dark:text-slate-200">inputSchema</code> definitions, edit arguments via form or JSON, compare responses across all 4 containers, and save smoke test suites.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-950 p-1 text-xs">
              <button
                type="button"
                id="inspector-transport-stdio"
                onClick={() => setTransport('stdio')}
                className={`px-3 py-1 rounded-lg font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  transport === 'stdio'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                stdio
              </button>
              <button
                type="button"
                id="inspector-transport-http"
                onClick={() => setTransport('http')}
                className={`px-3 py-1 rounded-lg font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  transport === 'http'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                http
              </button>
            </div>

            <button
              type="button"
              id="inspector-discover-btn"
              onClick={() => void handleDiscoverLiveTools()}
              disabled={Boolean(discovery?.running)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-indigo-600 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${discovery?.running ? 'animate-spin' : ''}`} />
              <span>{discovery?.running ? 'Discovering…' : 'Discover Live Tools'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-3 space-y-1">
            <label
              htmlFor="inspector-target-agent"
              className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
            >
              Target Container
            </label>
            <select
              id="inspector-target-agent"
              value={targetAgent}
              onChange={(e) => setTargetAgent(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              {AGENT_OPTIONS.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.label}
                </option>
              ))}
            </select>
          </div>

          {transport === 'stdio' ? (
            <>
              <div className="md:col-span-4 space-y-1">
                <label
                  htmlFor="inspector-stdio-command"
                  className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
                >
                  stdio Command
                </label>
                <input
                  id="inspector-stdio-command"
                  type="text"
                  value={commandInput}
                  onChange={(e) => setCommandInput(e.target.value)}
                  placeholder="everos-mcp"
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div className="md:col-span-5 space-y-1">
                <label
                  htmlFor="inspector-stdio-args"
                  className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
                >
                  Command Arguments (optional, space-separated)
                </label>
                <input
                  id="inspector-stdio-args"
                  type="text"
                  value={argsInput}
                  onChange={(e) => setArgsInput(e.target.value)}
                  placeholder="--transport stdio"
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </>
          ) : (
            <div className="md:col-span-9 space-y-1">
              <label
                htmlFor="inspector-http-url"
                className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
              >
                MCP Streamable HTTP Endpoint URL
              </label>
              <input
                id="inspector-http-url"
                type="url"
                value={endpointUrl}
                onChange={(e) => setEndpointUrl(e.target.value)}
                placeholder="http://everos-mcp:8765/mcp"
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          )}
        </div>

        {discovery && (
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-start gap-2 min-w-0">
              {discovery.running ? (
                <RefreshCw className="w-4 h-4 text-indigo-600 dark:text-indigo-400 animate-spin shrink-0 mt-0.5" />
              ) : discovery.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 space-y-0.5">
                <p className="text-slate-800 dark:text-slate-200 font-medium break-words">
                  {discovery.message}
                </p>
                {discovery.error && (
                  <p className="text-[11px] font-mono text-rose-700 dark:text-rose-300 break-words">
                    {discovery.error}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
              <span>{discovery.target}</span>
              {discovery.protocolVersion && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>MCP {discovery.protocolVersion}</span>
                </>
              )}
              {discovery.serverInfo?.name && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {discovery.serverInfo.name}
                    {discovery.serverInfo.version ? ` v${discovery.serverInfo.version}` : ''}
                  </span>
                </>
              )}
              {discovery.latencyMs !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{discovery.latencyMs}ms</span>
                </>
              )}
              {!discovery.running && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{discovery.discoveredCount} live</span>
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Catalog Pane */}
        <aside className="lg:col-span-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Wrench className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              Tool Catalog
            </h4>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
              {filteredTools.length} of {allTools.length}
            </span>
          </div>

          <div className="space-y-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                aria-label="Search MCP tools"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search tool or server…"
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <select
              aria-label="Filter tools by server"
              value={selectedServerId}
              onChange={(e) => setSelectedServerId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="all">All servers ({serverFilterOptions.length})</option>
              {serverFilterOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.name}
                </option>
              ))}
            </select>

            <div className="grid grid-cols-4 gap-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 p-1 text-[11px]">
              {(
                [
                  { id: 'all', label: 'All', count: sourceCounts.all },
                  { id: 'live', label: 'Live', count: sourceCounts.live },
                  { id: 'installed', label: 'Installed', count: sourceCounts.installed },
                  { id: 'catalog', label: 'Catalog', count: sourceCounts.catalog },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSourceFilter(item.id)}
                  className={`py-1 px-1 rounded-lg font-medium whitespace-nowrap transition-colors cursor-pointer tabular-nums ${
                    sourceFilter === item.id
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {item.label} <span className="opacity-70">{item.count}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5 max-h-[540px] overflow-y-auto pr-1">
            {filteredTools.map((tool) => {
              const isSelected = currentTool?.key === tool.key;
              return (
                <button
                  key={tool.key}
                  type="button"
                  onClick={() => handleSelectTool(tool)}
                  className={`w-full text-left px-3 py-2.5 rounded-xl border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-indigo-600 border-indigo-600 text-white'
                      : 'bg-slate-50/70 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800/70 text-slate-900 dark:text-slate-100'
                  }`}
                >
                  <div className="font-mono text-xs font-semibold truncate">{tool.toolName}</div>
                  <div
                    className={`mt-0.5 text-[11px] line-clamp-1 ${
                      isSelected ? 'text-indigo-100' : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {tool.description || 'No description provided'}
                  </div>
                  <div
                    className={`mt-1 text-[10px] font-mono flex items-center gap-1.5 truncate ${
                      isSelected ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    <span className="capitalize">{tool.source}</span>
                    <span aria-hidden="true">·</span>
                    <span className="uppercase">{tool.transport}</span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{tool.serverName}</span>
                  </div>
                </button>
              );
            })}

            {filteredTools.length === 0 && (
              <div className="py-10 px-4 text-center space-y-2">
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  No tools match your current filters.
                </p>
                {(searchQuery || sourceFilter !== 'all' || selectedServerId !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setSourceFilter('all');
                      setSelectedServerId('all');
                    }}
                    className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                  >
                    Reset filters
                  </button>
                )}
              </div>
            )}
          </div>
        </aside>

        {/* Right Schema & JSON-RPC Runner Pane */}
        <section className="lg:col-span-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {currentTool ? (
            <>
              {/* Tool Header + Action */}
              <div className="p-4 md:p-5 border-b border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <h4 className="font-mono text-sm font-bold text-slate-900 dark:text-white break-all">
                      {currentTool.toolName}
                    </h4>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      {currentTool.description || 'No description provided by server.'}
                    </p>
                    <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      {currentTool.hasLiveSchema ? 'Live inputSchema' : 'Fallback schema'}
                      {' · '}
                      {currentTool.serverName}
                      {' · '}
                      {transport.toUpperCase()}
                      {' · '}
                      {transport === 'stdio' ? targetAgent : endpointUrl.trim() || 'no URL'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy(
                          JSON.stringify(
                            {
                              name: currentTool.toolName,
                              description: currentTool.description,
                              inputSchema: currentTool.inputSchema,
                            },
                            null,
                            2
                          ),
                          'schema'
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {copiedId === 'schema' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedId === 'schema' ? 'Copied' : 'Copy Schema'}</span>
                    </button>

                    <button
                      type="button"
                      id="execute-tool-fleet-btn"
                      onClick={() => void handleSendToolCall(true)}
                      disabled={isExecuting || isExecutingFleet || !validation.parsedArgs}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-indigo-600/40 bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 disabled:opacity-50 text-indigo-700 dark:text-indigo-200 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                    >
                      {isExecutingFleet ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Layers className="w-3.5 h-3.5" />
                      )}
                      <span>{isExecutingFleet ? 'Running All…' : 'Run on All 4'}</span>
                    </button>

                    <button
                      type="button"
                      id="execute-tool-test-btn"
                      onClick={() => void handleSendToolCall(false)}
                      disabled={isExecuting || isExecutingFleet || !validation.parsedArgs}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                    >
                      {isExecuting ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      <span>{isExecuting ? 'Calling…' : 'Send tools/call'}</span>
                    </button>
                  </div>
                </div>

                {/* Inspector Sub-Tabs */}
                <div className="flex items-center gap-1 overflow-x-auto pt-1">
                  {(
                    [
                      { id: 'schema', label: 'Schema', icon: Code2 },
                      { id: 'payload', label: 'Payload', icon: Terminal },
                      { id: 'response', label: 'Response', icon: CheckCircle2 },
                      { id: 'suite', label: `Suite (${presets.length})`, icon: BookmarkCheck },
                      { id: 'history', label: `History (${history.length})`, icon: History },
                    ] as const
                  ).map((tab) => {
                    const Icon = tab.icon;
                    const active = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        id={`inspector-tab-${tab.id}`}
                        onClick={() => setActiveTab(tab.id)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer tabular-nums ${
                          active
                            ? 'bg-slate-900 dark:bg-indigo-600 text-white'
                            : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{tab.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="p-4 md:p-5">
                {/* SCHEMA TAB */}
                {activeTab === 'schema' && (
                  <div className="space-y-4">
                    {!currentTool.hasLiveSchema && (
                      <div className="rounded-xl border border-amber-300/70 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-950/25 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                        <span>
                          Showing a placeholder schema because this tool has not been discovered from a live MCP server yet. Click{' '}
                          <strong>Discover Live Tools</strong> above to fetch the real <code className="font-mono">inputSchema</code>.
                        </span>
                      </div>
                    )}

                    <div className="space-y-2">
                      <h5 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Input Parameters ({parameterRows.length})
                      </h5>
                      {parameterRows.length > 0 ? (
                        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                          <table className="w-full text-left border-collapse text-xs">
                            <thead className="bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                              <tr>
                                <th className="py-2 px-3 font-medium">Name</th>
                                <th className="py-2 px-3 font-medium">Type</th>
                                <th className="py-2 px-3 font-medium">Required</th>
                                <th className="py-2 px-3 font-medium">Constraints / Default</th>
                                <th className="py-2 px-3 font-medium">Description</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                              {parameterRows.map((row) => (
                                <tr key={row.name} className="align-top">
                                  <td className="py-2 px-3 font-mono font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                    {row.name}
                                  </td>
                                  <td className="py-2 px-3 font-mono text-indigo-700 dark:text-indigo-300 whitespace-nowrap">
                                    {row.typeLabel}
                                  </td>
                                  <td className="py-2 px-3 whitespace-nowrap text-slate-700 dark:text-slate-300">
                                    {row.required ? 'Yes' : 'No'}
                                  </td>
                                  <td className="py-2 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                                    {row.constraints}
                                  </td>
                                  <td className="py-2 px-3 text-slate-600 dark:text-slate-400">
                                    {row.description || '—'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <p className="text-xs text-slate-600 dark:text-slate-400 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3">
                          This tool accepts an empty arguments object (<code className="font-mono">{'{}'}</code>).
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <h5 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          Raw JSON Schema
                        </h5>
                        <button
                          type="button"
                          onClick={() =>
                            handleCopy(JSON.stringify(currentTool.inputSchema, null, 2), 'raw-schema')
                          }
                          className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          {copiedId === 'raw-schema' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedId === 'raw-schema' ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                      <pre className="p-3.5 rounded-xl bg-slate-950 text-slate-100 font-mono text-[11px] leading-relaxed overflow-x-auto max-h-72 border border-slate-800">
                        {JSON.stringify(currentTool.inputSchema, null, 2)}
                      </pre>
                    </div>
                  </div>
                )}

                {/* PAYLOAD TAB */}
                {activeTab === 'payload' && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          Arguments (<code className="font-mono font-normal">params.arguments</code>)
                        </span>
                        <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-950 p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setPayloadEditorMode('form')}
                            className={`px-2.5 py-0.5 rounded-md font-medium cursor-pointer ${
                              payloadEditorMode === 'form'
                                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            Form
                          </button>
                          <button
                            type="button"
                            onClick={() => setPayloadEditorMode('json')}
                            className={`px-2.5 py-0.5 rounded-md font-medium cursor-pointer ${
                              payloadEditorMode === 'json'
                                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            JSON
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleGenerateSample}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap cursor-pointer"
                        >
                          <Sparkles className="w-3 h-3" />
                          <span>Generate Sample</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleFormatJson}
                          disabled={!validation.parsedArgs}
                          className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 text-[11px] font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap cursor-pointer"
                        >
                          Format
                        </button>
                        <button
                          type="button"
                          onClick={() => setTestPayload('{}')}
                          className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap cursor-pointer"
                        >
                          Reset
                        </button>
                      </div>
                    </div>

                    {payloadEditorMode === 'form' ? (
                      <InspectorPayloadForm
                        inputSchema={currentTool.inputSchema}
                        parsedArgs={validation.parsedArgs}
                        onChangeArgs={(nextArgs) => setTestPayload(JSON.stringify(nextArgs, null, 2))}
                        onSwitchToJson={() => setPayloadEditorMode('json')}
                      />
                    ) : (
                      <textarea
                        id="inspector-payload-editor"
                        aria-label="Tool arguments JSON"
                        value={testPayload}
                        onChange={(e) => setTestPayload(e.target.value)}
                        rows={8}
                        spellCheck={false}
                        className="w-full p-3.5 rounded-xl bg-slate-950 text-emerald-300 font-mono text-xs border border-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        placeholder="{}"
                      />
                    )}

                    {/* Inline Validation Feedback */}
                    {validation.jsonError ? (
                      <div className="rounded-xl border border-rose-300 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                        <span className="font-mono">{validation.jsonError}</span>
                      </div>
                    ) : validation.fieldErrors.length > 0 ? (
                      <div className="rounded-xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-950/25 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                        <div className="font-semibold flex items-center gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                          <span>
                            {validation.fieldErrors.length} schema warning
                            {validation.fieldErrors.length === 1 ? '' : 's'} (you can still send to test server validation)
                          </span>
                        </div>
                        <ul className="list-disc list-inside space-y-0.5 font-mono text-[11px]">
                          {validation.fieldErrors.map((err, idx) => (
                            <li key={`${err.path}-${idx}`}>
                              <span className="font-semibold">{err.path}</span>: {err.message}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : (
                      <p className="text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Payload matches inputSchema constraints.</span>
                      </p>
                    )}

                    {/* Request Envelope Preview */}
                    {requestEnvelopePreview && (
                      <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                        <div className="flex items-center justify-between">
                          <h5 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            JSON-RPC 2.0 Request Preview
                          </h5>
                          <button
                            type="button"
                            onClick={() =>
                              handleCopy(JSON.stringify(requestEnvelopePreview, null, 2), 'req-preview')
                            }
                            className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                          >
                            {copiedId === 'req-preview' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                            <span>{copiedId === 'req-preview' ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                        <pre className="p-3.5 rounded-xl bg-slate-950 text-slate-200 font-mono text-[11px] leading-relaxed overflow-x-auto max-h-56 border border-slate-800">
                          {JSON.stringify(requestEnvelopePreview, null, 2)}
                        </pre>
                      </div>
                    )}
                  </div>
                )}

                {/* RESPONSE TAB */}
                {activeTab === 'response' && (
                  <div className="space-y-4">
                    {isExecuting || isExecutingFleet ? (
                      <div className="py-12 text-center space-y-2 text-xs text-slate-600 dark:text-slate-400">
                        <RefreshCw className="w-5 h-5 mx-auto animate-spin text-indigo-600 dark:text-indigo-400" />
                        <p>
                          Sending JSON-RPC <code className="font-mono">tools/call</code> to{' '}
                          <span className="font-mono text-slate-900 dark:text-slate-100">
                            {isExecutingFleet
                              ? 'all 4 agent containers'
                              : transport === 'stdio'
                                ? targetAgent
                                : endpointUrl.trim()}
                          </span>
                          …
                        </p>
                      </div>
                    ) : execResult ? (
                      <>
                        {/* Fleet Comparison Table when Run on All 4 was used */}
                        {fleetResults.length > 0 && (
                          <div className="space-y-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                            <h5 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                              Fleet Comparison ({fleetResults.filter((r) => !r.isError).length}/{fleetResults.length} succeeded)
                            </h5>
                            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                              <table className="w-full text-left border-collapse text-xs">
                                <thead className="bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                                  <tr>
                                    <th className="py-2 px-3 font-medium">Agent</th>
                                    <th className="py-2 px-3 font-medium">Status</th>
                                    <th className="py-2 px-3 font-medium">Latency</th>
                                    <th className="py-2 px-3 font-medium">Summary</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                                  {fleetResults.map((row) => {
                                    const active = execResult.agentId === row.agentId;
                                    return (
                                      <tr
                                        key={row.agentId}
                                        onClick={() => setExecResult(row)}
                                        className={`cursor-pointer transition-colors ${
                                          active
                                            ? 'bg-indigo-50/70 dark:bg-indigo-950/30'
                                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                                        }`}
                                      >
                                        <td className="py-2 px-3 font-mono font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                          {row.agentId}
                                        </td>
                                        <td className="py-2 px-3 whitespace-nowrap">
                                          <span
                                            className={`inline-flex items-center gap-1 font-medium ${
                                              !row.isError
                                                ? 'text-emerald-700 dark:text-emerald-400'
                                                : 'text-rose-700 dark:text-rose-400'
                                            }`}
                                          >
                                            {!row.isError ? (
                                              <CheckCircle2 className="w-3.5 h-3.5" />
                                            ) : (
                                              <AlertTriangle className="w-3.5 h-3.5" />
                                            )}
                                            {!row.isError ? 'OK' : 'Error'}
                                          </span>
                                        </td>
                                        <td className="py-2 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                          {row.latencyMs}ms
                                        </td>
                                        <td className="py-2 px-3 text-slate-600 dark:text-slate-400 truncate max-w-xs">
                                          {row.message}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}

                        <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                          <div className="flex items-start gap-2 min-w-0">
                            {!execResult.isError ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                            ) : (
                              <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                            )}
                            <div className="min-w-0 space-y-0.5">
                              <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                                {!execResult.isError
                                  ? 'Tool call succeeded'
                                  : execResult.rpcResponse?.error
                                    ? 'JSON-RPC error'
                                    : execResult.rpcResponse?.result?.isError
                                      ? 'Tool returned isError=true'
                                      : 'Call failed'}
                              </p>
                              <p className="text-xs text-slate-600 dark:text-slate-400 break-words">
                                {execResult.message}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                            <span>{execResult.transport}</span>
                            <span aria-hidden="true">·</span>
                            <span>{execResult.containerName || execResult.agentId}</span>
                            {execResult.httpStatus !== null && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>HTTP {execResult.httpStatus}</span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span>{execResult.latencyMs}ms</span>
                          </div>
                        </div>

                        {execResult.error && (
                          <div className="rounded-xl border border-rose-300 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs font-mono text-rose-800 dark:text-rose-200 break-words">
                            {execResult.error}
                          </div>
                        )}

                        {responseContentBlocks && responseContentBlocks.length > 0 && (
                          <div className="space-y-2">
                            <h5 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                              Result Content ({responseContentBlocks.length})
                            </h5>
                            <div className="space-y-2">
                              {responseContentBlocks.map((block: any, idx: number) => (
                                <div
                                  key={idx}
                                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-1"
                                >
                                  <div className="text-[10px] font-mono uppercase text-slate-500 dark:text-slate-400">
                                    {typeof block?.type === 'string' ? block.type : 'content'}
                                  </div>
                                  {block?.type === 'text' && typeof block.text === 'string' ? (
                                    <pre className="text-xs font-mono text-slate-900 dark:text-slate-100 whitespace-pre-wrap break-words overflow-x-auto">
                                      {block.text}
                                    </pre>
                                  ) : (
                                    <pre className="text-[11px] font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words overflow-x-auto">
                                      {JSON.stringify(block, null, 2)}
                                    </pre>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <h5 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                              JSON-RPC 2.0 Response
                            </h5>
                            <button
                              type="button"
                              onClick={() =>
                                handleCopy(
                                  JSON.stringify(execResult.rpcResponse ?? execResult, null, 2),
                                  'rpc-response'
                                )
                              }
                              className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                            >
                              {copiedId === 'rpc-response' ? (
                                <Check className="w-3 h-3" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              <span>{copiedId === 'rpc-response' ? 'Copied' : 'Copy'}</span>
                            </button>
                          </div>
                          <pre className="p-3.5 rounded-xl bg-slate-950 text-slate-100 font-mono text-[11px] leading-relaxed overflow-x-auto max-h-72 border border-slate-800">
                            {JSON.stringify(
                              execResult.rpcResponse ??
                                (execResult.rawStdout
                                  ? { rawStdout: execResult.rawStdout }
                                  : { error: execResult.error || 'No JSON-RPC response emitted' }),
                              null,
                              2
                            )}
                          </pre>
                        </div>

                        {execResult.rawStderr && (
                          <div className="space-y-1.5">
                            <h5 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                              stderr Output
                            </h5>
                            <pre className="p-3 rounded-xl bg-slate-950 text-rose-300 font-mono text-[11px] overflow-x-auto max-h-40 border border-slate-800 whitespace-pre-wrap break-words">
                              {execResult.rawStderr}
                            </pre>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="py-12 text-center space-y-2">
                        <p className="text-xs text-slate-600 dark:text-slate-400">
                          No tool calls executed yet. Configure arguments in the{' '}
                          <button
                            type="button"
                            onClick={() => setActiveTab('payload')}
                            className="text-indigo-600 dark:text-indigo-400 font-medium hover:underline cursor-pointer"
                          >
                            Payload
                          </button>{' '}
                          tab and click <strong>Send tools/call</strong> or <strong>Run on All 4</strong>.
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {/* SUITE TAB */}
                {activeTab === 'suite' && (
                  <InspectorPresetsPanel
                    presets={presets}
                    currentToolName={currentTool.toolName}
                    currentTargetAgent={targetAgent}
                    currentTransport={transport}
                    currentPayloadValid={Boolean(validation.parsedArgs)}
                    isSavingPreset={isSavingPreset}
                    isRunningSuite={isRunningSuite}
                    suiteResults={suiteResults}
                    onSavePreset={handleSavePreset}
                    onLoadPreset={handleLoadPreset}
                    onDeletePreset={handleDeletePreset}
                    onRunPreset={(preset) => runPresetsList([preset])}
                    onRunAllPresets={() => runPresetsList(presets)}
                  />
                )}

                {/* HISTORY TAB */}
                {activeTab === 'history' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h5 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Persistent Call History ({history.length})
                      </h5>
                      {history.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setHistory([])}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Clear</span>
                        </button>
                      )}
                    </div>

                    {history.length > 0 ? (
                      <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                        {history.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setTestPayload(item.payloadText);
                              setExecResult(item.response);
                              setFleetResults([]);
                              setActiveTab('response');
                            }}
                            className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors flex flex-wrap items-center justify-between gap-2 cursor-pointer"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {!item.response.isError ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              ) : (
                                <AlertTriangle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                              )}
                              <span className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {item.toolName}
                              </span>
                            </div>

                            <div className="flex items-center gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                              <span>{item.agentId}</span>
                              <span aria-hidden="true">·</span>
                              <span className="uppercase">{item.transport}</span>
                              <span aria-hidden="true">·</span>
                              <span>{item.response.latencyMs}ms</span>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1">
                                <Clock className="w-3 h-3" />
                                {formatTimeShort(item.timestamp)}
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="py-10 text-center text-xs text-slate-600 dark:text-slate-400">
                        Executed tool calls are saved locally so you can replay payloads and compare responses across sessions.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="p-12 text-center text-xs text-slate-600 dark:text-slate-400">
              Select a tool from the catalog or click Discover Live Tools to inspect schemas.
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
