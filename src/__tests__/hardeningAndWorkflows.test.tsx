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
import {
  exportConfigBundle,
  mergeImportedAgentConfig,
  parseConfigBundle,
} from '../utils/configBundle';
import { getNextFocusTarget } from '../utils/useModalEscape';
import { isEditableTarget } from '../hooks/useKeyboardShortcuts';
import { parseCorsOrigins, validateProxyTargetUrl } from '../../server/security';
import {
  checkSingleAgentImageUpdate,
  OFFICIAL_AGENT_IMAGES,
  parseImageRef,
} from '../../server/registryChecks';
import { createEverOSRouter } from '../../server/routesEverOS';
import type { AgentFullConfig, AgentId } from '../types';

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
