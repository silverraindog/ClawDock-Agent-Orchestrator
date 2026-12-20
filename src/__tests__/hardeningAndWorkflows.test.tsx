import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SimulationModeBanner } from '../components/SimulationModeBanner';
import { KeyboardShortcutsModal } from '../components/KeyboardShortcutsModal';
import { ConfigBundleModal } from '../components/ConfigBundleModal';
import { RestartConfirmModal } from '../components/RestartConfirmModal';
import { VerifiedUpdatesTab } from '../components/VerifiedUpdatesTab';
import { FleetOverviewTab } from '../components/FleetOverviewTab';
import { DiagnosticsTab } from '../components/DiagnosticsTab';
import {
  exportConfigBundle,
  mergeImportedAgentConfig,
  parseConfigBundle,
} from '../utils/configBundle';
import {
  buildDiagnosticSupportBundle,
  DIAGNOSTIC_BUNDLE_SCHEMA_VERSION,
  redactTextSecrets,
} from '../utils/diagnosticBundle';
import { getNextFocusTarget } from '../utils/useModalEscape';
import { isEditableTarget } from '../hooks/useKeyboardShortcuts';
import {
  popRedoEntry,
  popUndoEntry,
  pushHistoryEntry,
  type ConfigHistoryMap,
} from '../hooks/useConfigHistory';
import { parseCorsOrigins, validateProxyTargetUrl } from '../../server/security';
import {
  createApiRateLimiter,
  redactSensitiveData,
  resolveRequestId,
  securityHeadersMiddleware,
} from '../../server/middleware';
import { createDiagnosticsRouter } from '../../server/routesDiagnostics';
import {
  checkSingleAgentImageUpdate,
  OFFICIAL_AGENT_IMAGES,
  parseImageRef,
} from '../../server/registryChecks';
import { createEverOSRouter } from '../../server/routesEverOS';
import { DEFAULT_CONFIGS, INITIAL_AGENTS } from '../data/defaults';
import type { AgentFullConfig, AgentId, DockerSystemInfo } from '../types';

function makeMinimalConfig(agentId: AgentId, apiKey = 'sk-secret-123'): AgentFullConfig {
  return {
    agentId,
    llm: {
      provider: 'openai',
      model: 'gpt-4o-mini',
      apiKey,
      baseUrl: 'https://api.openai.com/v1',
      temperature: 0.2,
      maxTokens: 2048,
    },
    channels: {
      discord: { enabled: true, token: 'discord-bot-secret-token' },
      telegram: { enabled: false, token: 'env:TELEGRAM_TOKEN' },
    },
  } as unknown as AgentFullConfig;
}

describe('Workflow components SSR', () => {
  it('renders SimulationModeBanner only when simulated', () => {
    const hidden = renderToStaticMarkup(<SimulationModeBanner isSimulated={false} />);
    expect(hidden).toBe('');

    const visible = renderToStaticMarkup(
      <SimulationModeBanner isSimulated={true} socketPath="/var/run/docker.sock" />
    );
    expect(visible).toContain('simulation-mode-banner');
    expect(visible).toContain('/var/run/docker.sock');
  });

  it('renders KeyboardShortcutsModal with Quick Jump and overlay actions', () => {
    const html = renderToStaticMarkup(
      <KeyboardShortcutsModal isOpen={true} onClose={() => {}} />
    );
    expect(html).toContain('Quick Jump');
    expect(html).toContain('Keyboard Shortcuts');
  });

  it('renders ConfigBundleModal when open', () => {
    const configs = {
      'hermes-agent': makeMinimalConfig('hermes-agent'),
      zeroclaw: makeMinimalConfig('zeroclaw'),
      openclaw: makeMinimalConfig('openclaw'),
      picoclaw: makeMinimalConfig('picoclaw'),
    };
    const html = renderToStaticMarkup(
      <ConfigBundleModal
        isOpen={true}
        onClose={() => {}}
        configs={configs}
        onImportConfigs={() => {}}
      />
    );
    expect(html).toContain('Export');
    expect(html).toContain('Import');
  });

  it('renders RestartConfirmModal when open', () => {
    const html = renderToStaticMarkup(
      <RestartConfirmModal
        state={{
          isOpen: true,
          agentId: 'openclaw',
          agentName: 'OpenClaw',
          containerName: 'openclaw-hub',
          command: 'docker restart -t 5 openclaw-hub',
        }}
        onCancel={() => {}}
        onConfirm={() => {}}
      />
    );
    expect(html).toContain('openclaw-hub');
    expect(html).toContain('Execute Restart');
  });

  it('renders VerifiedUpdatesTab safely on SSR', () => {
    const html = renderToStaticMarkup(<VerifiedUpdatesTab selectedAgentId="openclaw" />);
    expect(html.length).toBeGreaterThan(50);
  });
});

describe('Secret-redacted config bundle', () => {
  it('redacts sensitive fields to empty string while keeping env references and preserving secrets on merge', () => {
    const original = makeMinimalConfig('openclaw', 'sk-live-secret');
    const exported = exportConfigBundle({
      configs: { openclaw: original },
    });

    expect(exported.agentCount).toBe(1);
    expect(exported.redactedCount).toBeGreaterThanOrEqual(2);
    const exportedOpenClaw = exported.bundle.agents.openclaw as Record<string, any>;
    expect(exportedOpenClaw.llm.apiKey).toBe('');
    expect(exportedOpenClaw.channels.discord.token).toBe('');
    expect(exportedOpenClaw.channels.telegram.token).toBe('env:TELEGRAM_TOKEN');

    const parsed = parseConfigBundle(JSON.stringify(exported.bundle));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const importedOpenClaw = parsed.bundle.agents.openclaw as unknown as Record<string, any>;
    const merged = mergeImportedAgentConfig(
      'openclaw',
      original,
      {
        ...importedOpenClaw,
        llm: {
          ...importedOpenClaw.llm,
          model: 'gpt-4.1',
        },
      } as unknown as AgentFullConfig,
      parsed.bundle.redactedFields
    ) as unknown as Record<string, any>;

    expect(merged.llm.apiKey).toBe('sk-live-secret');
    expect(merged.channels.discord.token).toBe('discord-bot-secret-token');
    expect(merged.llm.model).toBe('gpt-4.1');
  });
});

describe('Backend security helpers', () => {
  it('blocks cloud metadata endpoints and non-HTTP schemes while allowing localhost and public HTTPS', () => {
    expect(validateProxyTargetUrl('http://169.254.169.254/latest/meta-data/').ok).toBe(false);
    expect(validateProxyTargetUrl('http://metadata.google.internal/computeMetadata/v1/').ok).toBe(false);
    expect(validateProxyTargetUrl('file:///etc/passwd').ok).toBe(false);
    expect(validateProxyTargetUrl('http://[::ffff:169.254.169.254]/').ok).toBe(false);
    expect(validateProxyTargetUrl('http://localhost:11434/api/tags').ok).toBe(true);
    expect(validateProxyTargetUrl('https://api.openai.com/v1/models').ok).toBe(true);
  });

  it('parses CORS origins cleanly', () => {
    expect(parseCorsOrigins(undefined)).toEqual({ allowAll: true, origins: [] });
    expect(parseCorsOrigins('*')).toEqual({ allowAll: true, origins: [] });
    expect(parseCorsOrigins('https://app.example.com/, https://admin.example.com')).toEqual({
      allowAll: false,
      origins: ['https://app.example.com', 'https://admin.example.com'],
    });
  });
});

describe('Registry update checks', () => {
  it('parses Docker Hub and GHCR image references', () => {
    const hub = parseImageRef('ollama/ollama:latest');
    expect(hub.registry).toBe('registry-1.docker.io');
    expect(hub.repository).toBe('ollama/ollama');
    expect(hub.tag).toBe('latest');

    const ghcr = parseImageRef('ghcr.io/nousresearch/hermes-agent:v1.2.3');
    expect(ghcr.registry).toBe('ghcr.io');
    expect(ghcr.repository).toBe('nousresearch/hermes-agent');
    expect(ghcr.tag).toBe('v1.2.3');
  });

  it('detects available updates by comparing normalized digests', async () => {
    const spec = OFFICIAL_AGENT_IMAGES[0];
    const result = await checkSingleAgentImageUpdate(spec, {
      hasDocker: true,
      getLocalDigest: () => 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
      fetchDigest: async () => 'sha256:2222222222222222222222222222222222222222222222222222222222222222',
    });
    expect(result.status).toBe('update-available');
    expect(result.updateAvailable).toBe(true);
  });
});

describe('EverOS disk persistence round-trip', () => {
  it('persists updated EverOS config across router restarts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdock-everos-test-'));
    try {
      const first = createEverOSRouter({ dataDir: tmpDir });

      // Invoke POST /api/everos/config handler directly on the Express router stack
      const layer = (first.router as any).stack.find(
        (l: any) => l.route?.path === '/api/everos/config' && l.route?.methods?.post
      );
      expect(layer).toBeTruthy();
      const req = { body: { consolidationIntervalMin: 42 }, headers: {} };
      const res = {
        statusCode: 200,
        status(code: number) { this.statusCode = code; return this; },
        json() { return this; },
      };
      layer.route.stack[0].handle(req, res);

      const second = createEverOSRouter({ dataDir: tmpDir });
      expect(second.configStore.consolidationIntervalMin).toBe(42);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Focus trapping and shortcut guards', () => {
  it('identifies editable DOM targets', () => {
    expect(isEditableTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: 'BUTTON' } as unknown as EventTarget)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it('cycles focus targets forward and backward inside a container', () => {
    const btnA = { tagName: 'BUTTON', offsetParent: {}, hasAttribute: () => false, getAttribute: () => null } as unknown as HTMLElement;
    const btnB = { tagName: 'BUTTON', offsetParent: {}, hasAttribute: () => false, getAttribute: () => null } as unknown as HTMLElement;
    const container = {
      querySelectorAll: () => [btnA, btnB],
    } as unknown as ParentNode;

    expect(getNextFocusTarget(container, btnB, false)).toBe(btnA);
    expect(getNextFocusTarget(container, btnA, true)).toBe(btnB);
    expect(getNextFocusTarget(container, null, false)).toBe(btnA);
    expect(getNextFocusTarget(container, null, true)).toBe(btnB);
  });
});

describe('Fleet matrix and diagnostics bundle SSR', () => {
  const mockDockerInfo = {
    connected: false,
    version: 'Simulated',
    containersRunning: 1,
    containersTotal: 4,
    socketPath: '/var/run/docker.sock',
    imagesCount: 4,
  } as unknown as DockerSystemInfo;

  it('renders FleetOverviewTab safely on SSR', () => {
    const html = renderToStaticMarkup(
      <FleetOverviewTab
        agents={INITIAL_AGENTS}
        fallbackAgents={INITIAL_AGENTS}
        configs={DEFAULT_CONFIGS}
        savedConfigs={DEFAULT_CONFIGS}
        dockerInfo={mockDockerInfo}
        isSimulatedMode={true}
        onDetectAll={() => {}}
        onStartAgent={() => {}}
        onStopAgent={() => {}}
        onRestartAgent={() => {}}
        onRestartAllAgents={() => {}}
        onOpenAgentTab={() => {}}
        onOpenConfigBackup={() => {}}
        onDownloadSupportBundle={() => {}}
      />
    );
    expect(html).toContain('OpenClaw');
    expect(html).toContain('Hermes');
  });

  it('renders DiagnosticsTab support bundle bar safely on SSR', () => {
    const openclaw = INITIAL_AGENTS.find((a) => a.id === 'openclaw') || INITIAL_AGENTS[0];
    const html = renderToStaticMarkup(
      <DiagnosticsTab
        currentAgentId="openclaw"
        agent={openclaw}
        config={DEFAULT_CONFIGS.openclaw}
        onFixOpenClaw={() => {}}
        agents={INITIAL_AGENTS}
        configs={DEFAULT_CONFIGS}
        savedConfigs={DEFAULT_CONFIGS}
        dockerInfo={mockDockerInfo}
      />
    );
    expect(html).toContain('diagnostics-support-bundle-bar');
    expect(html).toContain('Download Support Bundle');
  });
});

describe('Express security middleware and diagnostics bundle route', () => {
  it('preserves valid request IDs and replaces invalid or CRLF values', () => {
    expect(resolveRequestId('req_abc-123.45')).toBe('req_abc-123.45');
    const replacedCrlf = resolveRequestId('bad\r\nX-Injected: 1');
    expect(replacedCrlf).toMatch(/^[0-9a-f-]{36}$/i);
    const replacedEmpty = resolveRequestId('');
    expect(replacedEmpty).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('applies standard security headers without X-Frame-Options and adds HSTS on HTTPS', () => {
    const headersHttp: Record<string, string> = {};
    let nextCalled = false;
    securityHeadersMiddleware(
      { headers: {}, secure: false } as any,
      { setHeader: (k: string, v: string) => { headersHttp[k] = v; } } as any,
      () => { nextCalled = true; }
    );
    expect(nextCalled).toBe(true);
    expect(headersHttp['X-Content-Type-Options']).toBe('nosniff');
    expect(headersHttp['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(headersHttp['Permissions-Policy']).toContain('camera=()');
    expect(headersHttp['X-DNS-Prefetch-Control']).toBe('off');
    expect(Object.keys(headersHttp).some((k) => k.toLowerCase() === 'x-frame-options')).toBe(false);
    expect(headersHttp['Strict-Transport-Security']).toBeUndefined();

    const headersHttps: Record<string, string> = {};
    securityHeadersMiddleware(
      { headers: { 'x-forwarded-proto': 'https' }, secure: false } as any,
      { setHeader: (k: string, v: string) => { headersHttps[k] = v; } } as any,
      () => {}
    );
    expect(headersHttps['Strict-Transport-Security']).toContain('max-age=');
  });

  it('enforces API and proxy rate limits while exempting health, docker status, and OPTIONS', () => {
    const limiter = createApiRateLimiter({ windowMs: 60_000, maxRequests: 2, proxyMaxRequests: 1 });
    try {
      const invoke = (method: string, reqPath: string, ip = '10.0.0.5') => {
        const headers: Record<string, string> = {};
        let statusCode = 200;
        let body: any = null;
        let passed = false;
        limiter.middleware(
          { method, path: reqPath, ip, requestId: 'req-test-1' } as any,
          {
            setHeader: (k: string, v: string) => { headers[k] = v; },
            status: (code: number) => { statusCode = code; return { json: (p: any) => { body = p; } }; },
          } as any,
          () => { passed = true; }
        );
        return { headers, statusCode, body, passed };
      };

      expect(invoke('GET', '/api/agents').passed).toBe(true);
      expect(invoke('GET', '/api/agents').passed).toBe(true);
      const blocked = invoke('GET', '/api/agents');
      expect(blocked.passed).toBe(false);
      expect(blocked.statusCode).toBe(429);
      expect(blocked.headers['Retry-After']).toBeTruthy();
      expect(blocked.body.requestId).toBe('req-test-1');

      // Exempt polling/health endpoints and OPTIONS preflight remain allowed
      expect(invoke('GET', '/api/health').passed).toBe(true);
      expect(invoke('GET', '/api/docker/status').passed).toBe(true);
      expect(invoke('OPTIONS', '/api/agents').passed).toBe(true);

      // Proxy endpoints use tighter separate bucket
      expect(invoke('POST', '/api/proxy/llm', '10.0.0.6').passed).toBe(true);
      expect(invoke('POST', '/api/proxy/llm', '10.0.0.6').statusCode).toBe(429);
    } finally {
      limiter.stop();
    }
  });

  it('redacts sensitive data while preserving env references and dropping unsafe keys', () => {
    const payload = JSON.parse(
      '{"apiKey":"sk-proj-1234567890abcdef","envKey":"env:OPENAI_KEY","authorization":"Bearer supersecrettoken123","note":"call with sk-ant-abcdef1234567890","__proto__":{"polluted":true}}'
    );
    const cleaned = redactSensitiveData(payload) as Record<string, any>;
    expect(cleaned.apiKey).toBe('[REDACTED]');
    expect(cleaned.envKey).toBe('env:OPENAI_KEY');
    expect(cleaned.authorization).toBe('[REDACTED]');
    expect(cleaned.note).not.toContain('abcdef1234567890');
    expect(Object.prototype.hasOwnProperty.call(cleaned, '__proto__')).toBe(false);
  });

  it('redacts GET /api/diagnostics/bundle and sets Cache-Control and attachment headers', () => {
    const router = createDiagnosticsRouter({
      apiLogsBuffer: [
        { method: 'GET', url: '/api/foo?api_key=rawkey999', status: 200, timestamp: '2026-01-01T00:00:00Z' },
      ],
      serverRequestLogs: [
        {
          id: '1',
          timestamp: '2026-01-01T00:00:00Z',
          method: 'POST',
          url: '/api/proxy/llm?token=tok123',
          pathname: '/api/proxy/llm',
          status: 200,
          durationMs: 12,
          clientIp: '127.0.0.1',
          requestHeaders: { authorization: 'Bearer verysecrettoken999' },
        },
      ],
      getAgentStates: () => ({
        openclaw: {
          status: 'running',
          logs: ['Connected with Bearer logsecrettoken888'],
        },
      }),
      loadPersistence: () => ({
        configs: { openclaw: { llm: { apiKey: 'sk-proj-supersecretvalue123' } } },
      }),
      hasDockerControlChannel: () => false,
      resolveDockerSocketPath: () => '/var/run/docker.sock',
    });

    const layer = (router as any).stack.find(
      (l: any) => l.route?.path === '/api/diagnostics/bundle' && l.route?.methods?.get
    );
    expect(layer).toBeTruthy();

    const headers: Record<string, string> = {};
    let body: any = null;
    layer.route.stack[0].handle(
      { query: { download: '1' }, requestId: 'diag-req-7' },
      {
        setHeader: (k: string, v: string) => { headers[k] = v; },
        json: (p: any) => { body = p; },
      }
    );

    expect(headers['Cache-Control']).toBe('no-store');
    expect(headers['Content-Disposition']).toContain('attachment;');
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('rawkey999');
    expect(serialized).not.toContain('tok123');
    expect(serialized).not.toContain('verysecrettoken999');
    expect(serialized).not.toContain('logsecrettoken888');
    expect(serialized).not.toContain('supersecretvalue123');
    expect(body.redacted).toBe(true);
    expect(body.requestId).toBe('diag-req-7');
  });
});

describe('Config editor undo/redo history', () => {
  it('dedupes identical edits, enforces max cap, clears redo on new edit, and round-trips per agent', () => {
    const c1 = makeMinimalConfig('openclaw', 'k1');
    const c2 = makeMinimalConfig('openclaw', 'k2');
    const c3 = makeMinimalConfig('openclaw', 'k3');
    const c4 = makeMinimalConfig('openclaw', 'k4');
    const h1 = makeMinimalConfig('hermes-agent', 'hk1');
    const h2 = makeMinimalConfig('hermes-agent', 'hk2');

    let history: ConfigHistoryMap = {};
    // Identical edit is ignored
    history = pushHistoryEntry(history, 'openclaw', c1, makeMinimalConfig('openclaw', 'k1'), 2);
    expect(history.openclaw).toBeUndefined();

    // Push 3 transitions with maxEntries=2 -> oldest (c1) is trimmed
    history = pushHistoryEntry(history, 'openclaw', c1, c2, 2);
    history = pushHistoryEntry(history, 'openclaw', c2, c3, 2);
    history = pushHistoryEntry(history, 'openclaw', c3, c4, 2);
    expect(history.openclaw?.past).toHaveLength(2);
    expect((history.openclaw?.past[0] as any).llm.apiKey).toBe('k2');

    // Separate agent stack stays independent
    history = pushHistoryEntry(history, 'hermes-agent', h1, h2, 2);
    expect(history['hermes-agent']?.past).toHaveLength(1);

    // Undo and redo round-trip
    const undone = popUndoEntry(history, 'openclaw', c4, 2);
    expect((undone.restored as any)?.llm.apiKey).toBe('k3');
    expect(undone.history.openclaw?.future).toHaveLength(1);

    const redone = popRedoEntry(undone.history, 'openclaw', c3, 2);
    expect((redone.restored as any)?.llm.apiKey).toBe('k4');
    expect(redone.history.openclaw?.future).toHaveLength(0);

    // New edit after undo clears redo branch
    const undoneAgain = popUndoEntry(redone.history, 'openclaw', c4, 2);
    const branched = pushHistoryEntry(undoneAgain.history, 'openclaw', c3, makeMinimalConfig('openclaw', 'k5'), 2);
    expect(branched.openclaw?.future).toEqual([]);
  });
});

describe('Client diagnostic support bundle', () => {
  it('redacts common secret patterns from raw text', () => {
    const sample = [
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
      'key=sk-proj-abcdefghijklmnopqrstuvwxyz1234',
      'discord MTIzNDU2Nzg5MDEyMzQ1Njc4OTA.AbCdEf.abcdefghijklmnopqrstuvwxyz12345',
      'telegram 123456789:ABCdefGHIjklMNOpqrSTUvwxYZ1234567890',
      'webhook https://discord.com/api/webhooks/12345/secretWebhookTokenValue',
      'url https://user:superPass123@example.com/path?api_key=querySecret99',
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEF\n-----END PRIVATE KEY-----',
    ].join('\n');

    const redacted = redactTextSecrets(sample);
    expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(redacted).not.toContain('abcdefghijklmnopqrstuvwxyz1234');
    expect(redacted).not.toContain('MTIzNDU2Nzg5MDEyMzQ1Njc4OTA');
    expect(redacted).not.toContain('ABCdefGHIjklMNOpqrSTUvwxYZ1234567890');
    expect(redacted).not.toContain('secretWebhookTokenValue');
    expect(redacted).not.toContain('superPass123');
    expect(redacted).not.toContain('querySecret99');
    expect(redacted).not.toContain('MIIEvQIBADANBgkqhkiG9w0BAQEF');
  });

  it('builds a redacted offline bundle with drift metadata and no raw secret values', async () => {
    const savedConfigs: Record<AgentId, AgentFullConfig> = {
      ...DEFAULT_CONFIGS,
      openclaw: makeMinimalConfig('openclaw', 'sk-saved-raw-secret-0000000000'),
    };
    const draftConfigs: Record<AgentId, AgentFullConfig> = {
      ...DEFAULT_CONFIGS,
      openclaw: makeMinimalConfig('openclaw', 'sk-draft-raw-secret-9999999999'),
    };

    const result = await buildDiagnosticSupportBundle({
      agents: INITIAL_AGENTS,
      configs: draftConfigs,
      savedConfigs,
      containerLogs: ['Boot log Bearer log-secret-token-77777'],
      includeServerBundle: false,
    });

    expect(result.bundle.schemaVersion).toBe(DIAGNOSTIC_BUNDLE_SCHEMA_VERSION);
    expect(result.bundle.redacted).toBe(true);
    expect(result.serverIncluded).toBe(false);
    expect(result.json).not.toContain('sk-saved-raw-secret-0000000000');
    expect(result.json).not.toContain('sk-draft-raw-secret-9999999999');
    expect(result.json).not.toContain('log-secret-token-77777');

    // Drift records metadata keys only (no raw values)
    const drift = result.bundle.unsavedDrift.openclaw;
    expect(drift && drift.count).toBeGreaterThanOrEqual(1);
    for (const field of drift?.fields || []) {
      expect(Object.keys(field).sort()).toEqual(['kind', 'path', 'sensitive']);
    }

    // Preflight covers all 4 supported agents
    expect(Object.keys(result.bundle.preflight).sort()).toEqual([
      'hermes-agent',
      'openclaw',
      'picoclaw',
      'zeroclaw',
    ]);
  });
});
