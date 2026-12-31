import http from 'http';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildJsonRpcToolCallEnvelope,
  buildSamplePayloadFromSchema,
  evaluateInspectorAssertions,
  extractSchemaFieldDescriptors,
  extractSchemaParameterRows,
  validatePayloadAgainstSchema,
} from '../utils/mcpSchemaHelpers';
import {
  buildStdioMcpToolCallStdin,
  createMcpRouter,
  parseStdioMcpProbeStdout,
  parseStdioMcpToolCallStdout,
  validateInspectorPresetPayload,
  validateMcpToolCallPayload,
} from '../../server/routesMcp';
import { MCPToolSchemaInspectorView } from '../components/mcp/MCPToolSchemaInspectorView';
import type { MCPServerConfig } from '../types';

async function listen(app: express.Express): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

describe('mcpSchemaHelpers', () => {
  const sampleSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      query: { type: 'string', minLength: 2, description: 'Search text' },
      top_k: { type: 'integer', minimum: 1, maximum: 20, default: 5, description: 'Result count' },
      mode: { type: 'string', enum: ['hybrid', 'bm25', 'vector'], description: 'Search mode' },
      include_meta: { type: 'boolean', description: 'Include metadata' },
    },
    required: ['query'],
  };

  it('builds a sample JSON payload using defaults, enums, and required fields', () => {
    const sample = buildSamplePayloadFromSchema(sampleSchema);
    expect(sample).toEqual({
      query: 'sample_query',
      top_k: 5,
      mode: 'hybrid',
      include_meta: true,
    });
  });

  it('extracts structured parameter rows with types, required flags, and constraints', () => {
    const rows = extractSchemaParameterRows(sampleSchema);
    expect(rows).toHaveLength(4);
    const queryRow = rows.find((r) => r.name === 'query');
    expect(queryRow?.required).toBe(true);
    expect(queryRow?.typeLabel).toBe('string');
    expect(queryRow?.constraints).toContain('minLen: 2');
    const topKRow = rows.find((r) => r.name === 'top_k');
    expect(topKRow?.constraints).toContain('default: 5');
    expect(topKRow?.constraints).toContain('min: 1');
    expect(topKRow?.constraints).toContain('max: 20');
  });

  it('validates JSON syntax, required fields, types, enums, bounds, and additionalProperties', () => {
    expect(validatePayloadAgainstSchema('{bad', sampleSchema).jsonError).toContain('Invalid JSON');
    expect(validatePayloadAgainstSchema('[1, 2]', sampleSchema).jsonError).toContain('JSON object');

    const ok = validatePayloadAgainstSchema(
      JSON.stringify({ query: 'everos', top_k: 10, mode: 'hybrid', include_meta: false }),
      sampleSchema
    );
    expect(ok.valid).toBe(true);
    expect(ok.fieldErrors).toHaveLength(0);

    const invalid = validatePayloadAgainstSchema(
      JSON.stringify({ top_k: 99, mode: 'unknown', extraField: true }),
      sampleSchema
    );
    expect(invalid.valid).toBe(false);
    expect(invalid.fieldErrors.map((e) => e.path)).toEqual(
      expect.arrayContaining(['query', 'top_k', 'mode', 'extraField'])
    );
  });

  it('builds a JSON-RPC 2.0 tools/call envelope', () => {
    expect(buildJsonRpcToolCallEnvelope('everos_search', { query: 'test' }, 7)).toEqual({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'everos_search', arguments: { query: 'test' } },
    });
  });
});

describe('server MCP tool call helpers & inputSchema preservation', () => {
  it('validates stdio and http tool call payloads and rejects unsafe inputs', () => {
    const validStdio = validateMcpToolCallPayload({
      agentId: 'hermes-agent',
      transport: 'stdio',
      command: 'everos-mcp',
      args: ['--verbose'],
      toolName: 'everos_search',
      arguments: { query: 'memory', __proto__: { polluted: true } },
      requestId: 5,
    });
    expect(validStdio.ok).toBe(true);
    if (validStdio.ok) {
      expect(Object.prototype.hasOwnProperty.call(validStdio.toolArgs, '__proto__')).toBe(false);
      expect(validStdio.toolArgs.query).toBe('memory');
      expect(validStdio.requestId).toBe(5);
    }

    expect(
      validateMcpToolCallPayload({
        agentId: 'unknown-agent',
        transport: 'stdio',
        toolName: 'everos_search',
      }).ok
    ).toBe(false);

    expect(
      validateMcpToolCallPayload({
        agentId: 'hermes-agent',
        transport: 'stdio',
        command: 'everos-mcp; rm -rf /',
        toolName: 'everos_search',
      }).ok
    ).toBe(false);

    expect(
      validateMcpToolCallPayload({
        agentId: 'hermes-agent',
        transport: 'stdio',
        toolName: 'bad tool; name',
      }).ok
    ).toBe(false);

    expect(
      validateMcpToolCallPayload({
        agentId: 'hermes-agent',
        transport: 'http',
        url: 'http://169.254.169.254/latest/meta-data/',
        toolName: 'everos_search',
      }).ok
    ).toBe(false);
  });

  it('builds stdio JSON-RPC stdin and parses probe inputSchema + tool call response', () => {
    const { stdin, rpcRequest } = buildStdioMcpToolCallStdin('everos_search', { query: 'hello' }, 9);
    const lines = stdin.trim().split('\n').map((line) => JSON.parse(line));
    expect(lines).toHaveLength(3);
    expect(lines[0].method).toBe('initialize');
    expect(lines[1].method).toBe('notifications/initialized');
    expect(lines[2]).toEqual(rpcRequest);

    const probeStdout = [
      'startup log noise',
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: { protocolVersion: '2025-03-26', serverInfo: { name: 'everos-mcp', version: '1.2.0' } },
      }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        result: {
          tools: [
            {
              name: 'everos_search',
              description: 'Search memories',
              inputSchema: {
                type: 'object',
                properties: { query: { type: 'string' } },
                required: ['query'],
              },
            },
          ],
        },
      }),
    ].join('\n');
    const parsedProbe = parseStdioMcpProbeStdout(probeStdout);
    expect(parsedProbe.reachable).toBe(true);
    expect(parsedProbe.tools[0].inputSchema).toEqual({
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    });

    const callStdout = [
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: { protocolVersion: '2025-03-26', serverInfo: { name: 'everos-mcp', version: '1.2.0' } },
      }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 9,
        result: { content: [{ type: 'text', text: 'matched 2 memories' }], isError: false },
      }),
    ].join('\n');
    const parsedCall = parseStdioMcpToolCallStdout(callStdout, 9);
    expect(parsedCall.reachable).toBe(true);
    expect(parsedCall.rpcResponse?.result?.content[0]?.text).toBe('matched 2 memories');
  });
});

describe('POST /api/mcp/probe & POST /api/mcp/call-tool (HTTP)', () => {
  const servers: http.Server[] = [];
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve())))
    );
  });

  it('preserves inputSchema from tools/list and executes tools/call with session header', async () => {
    const fakeMcp = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        const rpc = raw ? JSON.parse(raw) : {};
        if (rpc.method === 'initialize') {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-abc' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                protocolVersion: '2025-03-26',
                serverInfo: { name: 'mock-mcp', version: '2.0.0' },
              },
            })
          );
          return;
        }
        if (rpc.method === 'notifications/initialized') {
          res.writeHead(202);
          res.end();
          return;
        }
        if (rpc.method === 'tools/list') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                tools: [
                  {
                    name: 'echo_tool',
                    description: 'Echoes text',
                    inputSchema: {
                      type: 'object',
                      properties: { text: { type: 'string', description: 'Message to echo' } },
                      required: ['text'],
                    },
                  },
                ],
              },
            })
          );
          return;
        }
        if (rpc.method === 'tools/call') {
          expect(req.headers['mcp-session-id']).toBe('sess-abc');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                content: [{ type: 'text', text: `echo:${rpc.params?.arguments?.text ?? ''}` }],
                isError: false,
              },
            })
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });
    await new Promise<void>((resolve) => fakeMcp.listen(0, '127.0.0.1', resolve));
    servers.push(fakeMcp);
    const mcpAddr = fakeMcp.address();
    if (!mcpAddr || typeof mcpAddr === 'string') throw new Error('Failed to bind fake MCP');
    const mcpUrl = `http://127.0.0.1:${mcpAddr.port}/mcp`;

    const app = express();
    app.use(express.json());
    app.use(
      createMcpRouter({
        loadPersistence: () => ({ configs: {} }),
        savePersistence: () => {},
        log: () => {},
      })
    );
    const api = await listen(app);
    servers.push(api.server);

    const probeRes = await fetch(`${api.baseUrl}/api/mcp/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: mcpUrl }),
    });
    const probeJson = await probeRes.json();
    expect(probeRes.status).toBe(200);
    expect(probeJson.tools[0].inputSchema).toEqual({
      type: 'object',
      properties: { text: { type: 'string', description: 'Message to echo' } },
      required: ['text'],
    });

    const callRes = await fetch(`${api.baseUrl}/api/mcp/call-tool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'openclaw',
        transport: 'http',
        url: mcpUrl,
        toolName: 'echo_tool',
        arguments: { text: 'ping' },
        requestId: 12,
      }),
    });
    const callJson = await callRes.json();
    expect(callRes.status).toBe(200);
    expect(callJson.success).toBe(true);
    expect(callJson.isError).toBe(false);
    expect(callJson.rpcResponse.id).toBe(12);
    expect(callJson.rpcResponse.result.content[0].text).toBe('echo:ping');
  });
});

describe('MCPToolSchemaInspectorView rendering', () => {
  it('renders discovery bar, server filter, parameter table, and sub-tabs without forbidden visual patterns', () => {
    const installed: MCPServerConfig[] = [
      {
        id: 'mcp-everos',
        name: 'everos',
        description: 'EverOS memory server',
        transport: 'stdio',
        command: 'everos-mcp',
        enabled: true,
        category: 'Memory & Knowledge',
        status: 'connected',
        toolsProvided: ['everos_search'],
      },
    ];
    const html = renderToStaticMarkup(
      <MCPToolSchemaInspectorView
        mcpServers={installed}
        catalogServers={[]}
        selectedAgentId="openclaw"
      />
    );

    expect(html).toContain('Tool Schema Inspector');
    expect(html).toContain('Discover Live Tools');
    expect(html).toContain('Send tools/call');
    expect(html).toContain('Run on All 4');
    expect(html).toContain('Suite (0)');
    expect(html).toContain('Filter tools by server');
    expect(html).toContain('Input Parameters');
    expect(html).toContain('everos_search');
    expect(html).not.toContain('border-l-4');
    expect(html).not.toContain('bg-gradient-to-r from-indigo-900');
  });
});

describe('schema form descriptors and assertion evaluator', () => {
  it('maps JSON Schema properties to typed form controls', () => {
    const fields = extractSchemaFieldDescriptors({
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Query' },
        mode: { type: 'string', enum: ['fast', 'deep'] },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        dryRun: { type: 'boolean' },
        filters: { type: 'object' },
      },
      required: ['q'],
    });
    expect(fields.map((f) => [f.name, f.control, f.required])).toEqual([
      ['q', 'string', true],
      ['mode', 'enum', false],
      ['limit', 'integer', false],
      ['dryRun', 'boolean', false],
      ['filters', 'json', false],
    ]);
  });

  it('evaluates not_error, contains_text, max_latency_ms, and json_key_exists assertions', () => {
    const summary = evaluateInspectorAssertions(
      {
        isError: false,
        latencyMs: 120,
        rpcResponse: { jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'hello world' }] } },
        message: 'ok',
      },
      [
        { id: '1', kind: 'not_error', value: '' },
        { id: '2', kind: 'contains_text', value: 'hello world' },
        { id: '3', kind: 'max_latency_ms', value: '500' },
        { id: '4', kind: 'json_key_exists', value: 'result.content' },
        { id: '5', kind: 'json_key_exists', value: 'result.missing' },
      ]
    );
    expect(summary.total).toBe(5);
    expect(summary.passed).toBe(4);
    expect(summary.allPassed).toBe(false);
    expect(summary.details[4].passed).toBe(false);
  });
});

describe('MCP inspector presets CRUD & agentId=all fleet fan-out', () => {
  const servers: http.Server[] = [];
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve())))
    );
  });

  it('validates preset payloads and supports GET/POST/DELETE round-trip', async () => {
    expect(validateInspectorPresetPayload({ name: '', toolName: 'foo' }).ok).toBe(false);
    expect(
      validateInspectorPresetPayload({ name: 'bad json', toolName: 'foo', payloadText: '{nope' }).ok
    ).toBe(false);

    const store: Record<string, any> = {};
    const app = express();
    app.use(express.json());
    app.use(
      createMcpRouter({
        loadPersistence: () => store,
        savePersistence: (next) => Object.assign(store, next),
        log: () => {},
      })
    );
    const api = await listen(app);
    servers.push(api.server);

    const postRes = await fetch(`${api.baseUrl}/api/mcp/inspector-presets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'smoke-everos',
        name: 'EverOS Smoke',
        toolName: 'everos_search',
        agentId: 'all',
        transport: 'stdio',
        command: 'everos-mcp',
        args: [],
        payloadText: JSON.stringify({ query: 'ping' }),
        assertions: [{ id: 'a1', kind: 'not_error', value: '' }],
      }),
    });
    expect(postRes.status).toBe(200);
    const saved = await postRes.json();
    expect(saved.presets).toHaveLength(1);

    const listRes = await fetch(`${api.baseUrl}/api/mcp/inspector-presets`);
    const listed = await listRes.json();
    expect(listed.presets[0].name).toBe('EverOS Smoke');

    const delRes = await fetch(`${api.baseUrl}/api/mcp/inspector-presets/smoke-everos`, {
      method: 'DELETE',
    });
    const deleted = await delRes.json();
    expect(deleted.presets).toHaveLength(0);
  });

  it('fans out POST /api/mcp/call-tool across all 4 agents when agentId is all', async () => {
    const fakeMcp = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        const rpc = raw ? JSON.parse(raw) : {};
        if (rpc.method === 'initialize') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26' } }));
          return;
        }
        if (rpc.method === 'notifications/initialized') {
          res.writeHead(202);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: 'ok' }] } }));
      });
    });
    await new Promise<void>((resolve) => fakeMcp.listen(0, '127.0.0.1', resolve));
    servers.push(fakeMcp);
    const addr = fakeMcp.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind');

    const app = express();
    app.use(express.json());
    app.use(
      createMcpRouter({
        loadPersistence: () => ({ configs: {} }),
        savePersistence: () => {},
        log: () => {},
      })
    );
    const api = await listen(app);
    servers.push(api.server);

    const res = await fetch(`${api.baseUrl}/api/mcp/call-tool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'all',
        transport: 'http',
        url: `http://127.0.0.1:${addr.port}/mcp`,
        toolName: 'ping_tool',
        arguments: {},
      }),
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.fleetMode).toBe(true);
    expect(body.results).toHaveLength(4);
    expect(body.results.map((r: any) => r.agentId)).toEqual([
      'hermes-agent',
      'zeroclaw',
      'openclaw',
      'picoclaw',
    ]);
  });
});
