import React, { useState, useMemo } from 'react';
import { 
  Terminal, 
  Wrench, 
  Play, 
  CheckCircle2, 
  AlertTriangle, 
  RefreshCw, 
  Copy, 
  Check, 
  Cpu, 
  ShieldCheck,
  Code2,
  Layers,
  Database
} from 'lucide-react';
import { MCPServerConfig } from '../../types';
import { copyTextToClipboard } from '../../utils/clipboard';

interface MCPToolSchemaInspectorViewProps {
  mcpServers: MCPServerConfig[];
  catalogServers: MCPServerConfig[];
  selectedAgentId: string;
}

export const MCPToolSchemaInspectorView: React.FC<MCPToolSchemaInspectorViewProps> = ({
  mcpServers,
  catalogServers,
  selectedAgentId = 'hermes-agent'
}) => {
  const [targetAgent, setTargetAgent] = useState<string>(selectedAgentId || 'hermes-agent');
  const [selectedServerId, setSelectedServerId] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  
  // Flatten all available tools from installed and catalog servers
  const allTools = useMemo(() => {
    const list: Array<{
      toolName: string;
      serverName: string;
      serverId: string;
      description: string;
      transport: string;
      command?: string;
      isInstalled: boolean;
      schema: Record<string, any>;
    }> = [];

    const seenNames = new Set<string>();

    // Process installed servers
    for (const server of mcpServers) {
      if (!server) continue;
      const tools = Array.isArray(server.toolsProvided) && server.toolsProvided.length > 0 
        ? server.toolsProvided 
        : [`${server.name?.toLowerCase().replace(/[^a-z0-9]/g, '_')}_default`];
      
      for (const t of tools) {
        if (seenNames.has(t)) continue;
        seenNames.add(t);
        list.push({
          toolName: t,
          serverName: server.name || server.id,
          serverId: server.id,
          description: server.description || `Tool provided by ${server.name}`,
          transport: server.transport || 'stdio',
          command: server.command || 'npx',
          isInstalled: true,
          schema: {
            name: t,
            description: server.description || `Tool provided by ${server.name}`,
            inputSchema: {
              type: 'object',
              properties: {
                query: { type: 'string', description: 'Query string or argument for the tool' },
                options: { type: 'object', description: 'Additional options or parameters' }
              },
              required: ['query']
            }
          }
        });
      }
    }

    // Process catalog servers
    for (const server of catalogServers) {
      if (!server) continue;
      const tools = Array.isArray(server.toolsProvided) && server.toolsProvided.length > 0
        ? server.toolsProvided
        : [`${server.id}_run`];

      for (const t of tools) {
        if (seenNames.has(t)) continue;
        seenNames.add(t);
        list.push({
          toolName: t,
          serverName: server.name || server.id,
          serverId: server.id,
          description: server.description || `Official catalog tool from ${server.vendor || 'MCP'}`,
          transport: server.transport || 'stdio',
          command: server.command || 'npx',
          isInstalled: false,
          schema: {
            name: t,
            description: server.description || `Official catalog tool from ${server.vendor || 'MCP'}`,
            inputSchema: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'File path or identifier' },
                payload: { type: 'string', description: 'Payload content or parameters' }
              }
            }
          }
        });
      }
    }

    return list;
  }, [mcpServers, catalogServers]);

  const [selectedToolName, setSelectedToolName] = useState<string>(allTools[0]?.toolName || '');
  const [testPayload, setTestPayload] = useState<string>(
    JSON.stringify({ query: 'inspect_status', dryRun: true }, null, 2)
  );
  
  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [execResult, setExecResult] = useState<{
    success: boolean;
    status: number;
    latencyMs: number;
    stdout: string;
    stderr: string;
    parsedResult?: any;
    error?: string;
  } | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);

  const currentTool = useMemo(() => {
    return allTools.find(t => t.toolName === selectedToolName) || allTools[0];
  }, [allTools, selectedToolName]);

  const filteredTools = useMemo(() => {
    return allTools.filter(t => {
      const matchesServer = selectedServerId === 'all' || t.serverId === selectedServerId;
      if (!matchesServer) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase().trim();
      return t.toolName.toLowerCase().includes(q) ||
        t.serverName.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q);
    });
  }, [allTools, selectedServerId, searchQuery]);

  const handleExecuteToolTest = async () => {
    if (!currentTool) return;
    setIsExecuting(true);
    setExecResult(null);

    let parsedArgs: any = {};
    try {
      parsedArgs = JSON.parse(testPayload);
    } catch {
      parsedArgs = { rawQuery: testPayload };
    }

    try {
      const startedAt = Date.now();
      const res = await fetch('/api/mcp/probe-stdio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: targetAgent,
          command: currentTool.command || 'everos-mcp',
          args: [currentTool.toolName, JSON.stringify(parsedArgs)],
          timeoutMs: 5000
        })
      });
      const data = await res.json().catch(() => ({}));
      const latencyMs = Date.now() - startedAt;

      if (!res.ok || data?.success === false) {
        setExecResult({
          success: false,
          status: res.status,
          latencyMs,
          stdout: JSON.stringify(data, null, 2),
          stderr: data?.error || 'Tool execution request failed.',
          error: data?.error || 'Execution error'
        });
        return;
      }

      const containerResult = Array.isArray(data.results) && data.results.length > 0 
        ? data.results.find((r: any) => r.agentId === targetAgent || r.reachable) || data.results[0]
        : null;

      setExecResult({
        success: Boolean(containerResult?.reachable),
        status: 200,
        latencyMs: containerResult?.latencyMs || latencyMs,
        stdout: JSON.stringify(containerResult || data, null, 2),
        stderr: containerResult?.error || containerResult?.toolsError || '',
        parsedResult: containerResult
      });
    } catch (err: unknown) {
      setExecResult({
        success: false,
        status: 500,
        latencyMs: 150,
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        error: 'Network exception'
      });
    } finally {
      setIsExecuting(false);
    }
  };

  const copyToClipboard = (text: string, id: string) => {
    void copyTextToClipboard(text).then((ok) => {
      if (ok) {
        setCopiedId(id);
        setTimeout(() => setCopiedId(null), 1500);
      }
    });
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="p-5 rounded-2xl bg-gradient-to-r from-indigo-900 via-slate-900 to-indigo-950 text-white border border-indigo-500/30 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 shadow-xl">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center text-indigo-300">
              <Code2 className="w-4 h-4" />
            </div>
            <h3 className="text-base font-bold tracking-wide">
              Interactive Tool Schema Inspector &amp; Runtime Runner
            </h3>
          </div>
          <p className="text-xs text-indigo-200/80 max-w-2xl">
            Inspect MCP JSON schemas for any installed or catalog tool and execute live test calls directly against running agent containers (<code className="font-mono text-indigo-300">everos-mcp</code> stdio bridge).
          </p>
        </div>

        <div className="flex items-center gap-3 w-full md:w-auto">
          <div className="flex flex-col gap-1 w-full md:w-48">
            <label className="text-[10px] uppercase font-mono text-indigo-300">Target Container</label>
            <select
              id="inspector-target-agent"
              value={targetAgent}
              onChange={(e) => setTargetAgent(e.target.value)}
              className="px-3 py-2 rounded-xl bg-slate-950 border border-indigo-500/40 text-xs text-white font-mono"
            >
              <option value="hermes-agent">hermes-agent (Python)</option>
              <option value="zeroclaw">zeroclaw (Rust)</option>
              <option value="openclaw">openclaw (Node.js)</option>
              <option value="picoclaw">picoclaw (RISC-V)</option>
            </select>
          </div>
        </div>
      </div>

      {/* Main Grid: Tool Catalog on Left, Schema & Test Runner on Right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Tool List & Filter */}
        <div className="lg:col-span-5 space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Wrench className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                Discovered Tools ({allTools.length})
              </span>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
                {filteredTools.length} matching
              </span>
            </div>

            {/* Search Input */}
            <div className="relative">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search tool name or server..."
                className="w-full px-3.5 py-2 pl-9 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-200"
              />
              <Terminal className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            </div>

            {/* Tools Scrollable List */}
            <div className="space-y-2 max-h-[460px] overflow-y-auto pr-1">
              {filteredTools.map((tool) => {
                const isSelected = currentTool?.toolName === tool.toolName;
                return (
                  <button
                    key={tool.toolName}
                    onClick={() => {
                      setSelectedToolName(tool.toolName);
                      setTestPayload(JSON.stringify({ query: `test_${tool.toolName}`, params: {} }, null, 2));
                    }}
                    className={`w-full text-left p-3 rounded-xl border transition-all ${
                      isSelected
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                        : 'bg-slate-50 dark:bg-slate-950/60 hover:bg-slate-100 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-bold truncate">
                        {tool.toolName}
                      </span>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded font-mono shrink-0 ${
                        isSelected 
                          ? 'bg-white/20 text-white' 
                          : tool.isInstalled 
                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                            : 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30'
                      }`}>
                        {tool.isInstalled ? 'Installed' : 'Catalog'}
                      </span>
                    </div>
                    <div className={`text-[11px] mt-1 line-clamp-1 ${isSelected ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'}`}>
                      {tool.description}
                    </div>
                    <div className={`text-[10px] font-mono mt-1.5 flex items-center gap-2 ${isSelected ? 'text-indigo-200' : 'text-slate-400'}`}>
                      <span>Server: {tool.serverName}</span>
                      <span>•</span>
                      <span className="uppercase">{tool.transport}</span>
                    </div>
                  </button>
                );
              })}

              {filteredTools.length === 0 && (
                <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400 font-mono">
                  No tools found matching your search.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Column: Schema Inspector & Test Execution Runner */}
        <div className="lg:col-span-7 space-y-4">
          {currentTool ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4 shadow-sm">
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
                <div>
                  <h4 className="font-mono text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <Wrench className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    {currentTool.toolName}
                  </h4>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    {currentTool.description}
                  </p>
                </div>
                <button
                  onClick={() => copyToClipboard(JSON.stringify(currentTool.schema, null, 2), 'schema')}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono text-slate-700 dark:text-slate-300 flex items-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                >
                  {copiedId === 'schema' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedId === 'schema' ? 'Copied' : 'Copy Schema'}</span>
                </button>
              </div>

              {/* JSON Schema Display */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Code2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  Tool JSON Schema (Input Parameters)
                </label>
                <pre className="p-3.5 rounded-xl bg-slate-950 text-indigo-300 font-mono text-[11px] overflow-x-auto max-h-48 border border-slate-800">
                  {JSON.stringify(currentTool.schema, null, 2)}
                </pre>
              </div>

              {/* Interactive Payload Editor */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Terminal className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    Test Execution Payload (JSON Arguments)
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">
                    Target: <code className="text-indigo-600 dark:text-indigo-400">{targetAgent}</code>
                  </span>
                </label>
                <textarea
                  value={testPayload}
                  onChange={(e) => setTestPayload(e.target.value)}
                  rows={4}
                  className="w-full p-3 rounded-xl bg-slate-950 text-emerald-300 font-mono text-xs border border-slate-300 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  placeholder="Enter JSON test payload..."
                />
              </div>

              {/* Action Button */}
              <button
                id="execute-tool-test-btn"
                onClick={() => void handleExecuteToolTest()}
                disabled={isExecuting}
                className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold text-xs shadow-md shadow-indigo-600/20 flex items-center justify-center gap-2 transition-all cursor-pointer"
              >
                <Play className={`w-3.5 h-3.5 ${isExecuting ? 'animate-spin' : ''}`} />
                <span>{isExecuting ? 'Executing Test Call Against Container...' : `Run Test Call (${currentTool.toolName})`}</span>
              </button>

              {/* Execution Result Panel */}
              {execResult && (
                <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      {execResult.success ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 text-rose-500" />
                      )}
                      Execution Result ({execResult.latencyMs}ms)
                    </span>
                    <span className={`text-[10px] font-mono px-2 py-0.5 rounded border ${
                      execResult.success 
                        ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                        : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30'
                    }`}>
                      {execResult.success ? 'Success' : 'Error'}
                    </span>
                  </div>

                  <pre className="p-3.5 rounded-xl bg-slate-950 text-slate-200 font-mono text-[11px] overflow-x-auto max-h-56 border border-slate-800">
                    {execResult.stdout}
                  </pre>

                  {execResult.stderr && (
                    <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-800 dark:text-rose-300 text-[11px] font-mono">
                      {execResult.stderr}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="p-12 text-center text-xs text-slate-500 dark:text-slate-400 font-mono bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800">
              Select a tool from the left catalog to inspect and test.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
