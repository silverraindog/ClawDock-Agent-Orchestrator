import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ConfirmActionModal } from '../components/ConfirmActionModal';
import { AuthorizeContainerModal } from '../components/AuthorizeContainerModal';
import { ZeroClawRepair } from '../components/ZeroClawRepair';
import { PicoClawSettings } from '../components/PicoClawSettings';
import { VerifiedUpdatesTab } from '../components/VerifiedUpdatesTab';
import {
  computeConfigDiff,
  evaluateSaveReview,
  saveConfigSnapshot,
  unwrapConfigSnapshot,
  type ConfigSnapshotRecord,
} from '../utils/configDiff';
import { runConfigPreflight } from '../utils/configPreflight';
import { DEFAULT_CONFIGS } from '../data/defaults';
import type { AgentFullConfig, LastKnownGoodConfigSnapshot } from '../types';

const cleanOpenClawConfig = {
  model: {
    provider: 'ollama',
    model: 'qwen3:8b',
    baseUrl: 'http://127.0.0.1:11434',
    apiKey: '',
  },
  gateway: {
    mode: 'local',
    port: 18789,
  },
  channels: {
    discord: { enabled: false },
  },
  storage: {
    memoryBackend: 'sqlite',
  },
};

describe('ConfirmActionModal', () => {
  it('renders nothing when closed', () => {
    const html = renderToStaticMarkup(
      <ConfirmActionModal
        isOpen={false}
        title="Delete model"
        message="This cannot be undone."
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    expect(html).toBe('');
  });

  it('renders accessible dialog attributes, custom labels, details list, and busy state', () => {
    const html = renderToStaticMarkup(
      <ConfirmActionModal
        isOpen={true}
        title="Restart gateway"
        message="Active sessions will briefly disconnect."
        details={['Agent: PicoClaw', 'Action: restart']}
        confirmLabel="Restart Now"
        cancelLabel="Keep Running"
        tone="danger"
        busy={true}
        testId="picoclaw-confirm-modal"
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );

    expect(html).toContain('data-testid="picoclaw-confirm-modal"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby=');
    expect(html).toContain('aria-describedby=');
    expect(html).toContain('Restart gateway');
    expect(html).toContain('Active sessions will briefly disconnect.');
    expect(html).toContain('Agent: PicoClaw');
    expect(html).toContain('Action: restart');
    expect(html).toContain('Keep Running');
    expect(html).toContain('Working…');
    expect(html).not.toContain('Restart Now');
    expect(html).toContain('bg-rose-600');
  });

  it('applies warning and default tone classes', () => {
    const warningHtml = renderToStaticMarkup(
      <ConfirmActionModal
        isOpen={true}
        title="Warning"
        message="Proceed carefully."
        tone="warning"
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    const defaultHtml = renderToStaticMarkup(
      <ConfirmActionModal
        isOpen={true}
        title="Confirm"
        message="Apply standard action."
        tone="default"
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );

    expect(warningHtml).toContain('bg-amber-600');
    expect(defaultHtml).toContain('bg-indigo-600');
  });
});

describe('unwrapConfigSnapshot and saveConfigSnapshot', () => {
  it('unwraps LastKnownGoodConfigSnapshot and ConfigSnapshotRecord wrappers without mutating source', () => {
    const inner = JSON.parse(JSON.stringify(DEFAULT_CONFIGS.openclaw)) as AgentFullConfig;
    inner.model.model = 'llama3.3:70b';

    const lkgWrapper: LastKnownGoodConfigSnapshot = {
      id: 'lkg-1',
      agentId: 'openclaw',
      timestamp: new Date().toISOString(),
      displayTime: '12:00:00',
      model: 'llama3.3:70b',
      provider: 'ollama',
      config: inner,
    };

    const unwrappedLkg = unwrapConfigSnapshot(lkgWrapper);
    expect(unwrappedLkg?.model.model).toBe('llama3.3:70b');
    expect((unwrappedLkg as unknown as Record<string, unknown>)?.displayTime).toBeUndefined();

    if (unwrappedLkg) {
      unwrappedLkg.model.model = 'mutated-model';
    }
    expect(lkgWrapper.config.model.model).toBe('llama3.3:70b');

    const recordWrapper: ConfigSnapshotRecord = {
      id: 'snap-1',
      agentId: 'openclaw',
      createdAt: new Date().toISOString(),
      label: 'Pre-save',
      config: inner,
    };
    expect(unwrapConfigSnapshot(recordWrapper)?.model.model).toBe('llama3.3:70b');

    const direct = unwrapConfigSnapshot(inner);
    expect(direct?.model.model).toBe('llama3.3:70b');
    expect(direct).not.toBe(inner);

    expect(unwrapConfigSnapshot(null)).toBeNull();
    expect(unwrapConfigSnapshot(undefined)).toBeNull();
  });

  it('deduplicates consecutive identical snapshots in localStorage', () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, val: string) => {
          store.set(key, val);
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
      },
    };
    try {
      const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIGS.zeroclaw)) as AgentFullConfig;
      const first = saveConfigSnapshot('zeroclaw', cfg, 'First');
      const second = saveConfigSnapshot('zeroclaw', cfg, 'Duplicate');
      expect(first).toHaveLength(1);
      expect(second).toHaveLength(1);
      expect(second[0].id).toBe(first[0].id);

      const changed = JSON.parse(JSON.stringify(cfg)) as AgentFullConfig;
      changed.model.model = 'mistral:7b';
      const third = saveConfigSnapshot('zeroclaw', changed, 'Updated');
      expect(third).toHaveLength(2);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    }
  });
});

describe('evaluateSaveReview', () => {
  it('always prompts for running-container restarts even with no changes', () => {
    const decision = evaluateSaveReview({
      agentId: 'openclaw',
      nextConfig: cleanOpenClawConfig,
      baselineConfig: cleanOpenClawConfig,
      isContainerRunning: true,
      restartContainer: true,
    });
    expect(decision.shouldPrompt).toBe(true);
    expect(decision.reason).toBe('running-restart');
    expect(decision.configDiff).toEqual([]);
  });

  it('skips prompting when stopped with no changes and clean pre-flight', () => {
    const decision = evaluateSaveReview({
      agentId: 'openclaw',
      nextConfig: cleanOpenClawConfig,
      baselineConfig: cleanOpenClawConfig,
      isContainerRunning: false,
      restartContainer: true,
    });
    expect(decision.shouldPrompt).toBe(false);
    expect(decision.reason).toBe('no-changes');
    expect(decision.preflightReport.ok).toBe(true);
  });

  it('prompts when stopped and a configuration field changed', () => {
    const next = {
      ...cleanOpenClawConfig,
      model: { ...cleanOpenClawConfig.model, model: 'llama3.2:latest' },
    };
    const decision = evaluateSaveReview({
      agentId: 'openclaw',
      nextConfig: next,
      baselineConfig: cleanOpenClawConfig,
      isContainerRunning: false,
      restartContainer: true,
    });
    expect(decision.shouldPrompt).toBe(true);
    expect(decision.reason).toBe('config-changed');
    expect(decision.configDiff.some((entry) => entry.path === 'model.model')).toBe(true);
  });

  it('prompts with preflight-blockers for stopped file-only save with corrupted endpoint', () => {
    const broken = {
      ...cleanOpenClawConfig,
      model: { ...cleanOpenClawConfig.model, baseUrl: 'http://11434host:11434' },
    };
    const decision = evaluateSaveReview({
      agentId: 'openclaw',
      nextConfig: broken,
      baselineConfig: broken,
      isContainerRunning: false,
      restartContainer: false,
    });
    expect(decision.shouldPrompt).toBe(true);
    expect(decision.reason).toBe('preflight-blockers');
    expect(decision.preflightReport.canProceed).toBe(false);
  });

  it('prompts with preflight-warnings for running save-only mode with missing gateway.mode', () => {
    const warningCfg = {
      ...cleanOpenClawConfig,
      gateway: { port: 18789 },
    };
    const decision = evaluateSaveReview({
      agentId: 'openclaw',
      nextConfig: warningCfg,
      baselineConfig: warningCfg,
      isContainerRunning: true,
      restartContainer: false,
    });
    expect(decision.shouldPrompt).toBe(true);
    expect(decision.reason).toBe('preflight-warnings');
    expect(decision.preflightReport.warnings.length).toBeGreaterThan(0);
  });

  it('detects modified manualNativeContent when structured config is unchanged', () => {
    const decision = evaluateSaveReview({
      agentId: 'openclaw',
      nextConfig: cleanOpenClawConfig,
      baselineConfig: cleanOpenClawConfig,
      manualNativeContent: '{"gateway":{"mode":"local"}}',
      baselineNativeContent: '{"gateway":{"mode":"remote"}}',
      isContainerRunning: false,
      restartContainer: false,
    });
    expect(decision.shouldPrompt).toBe(true);
    expect(decision.reason).toBe('config-changed');
    expect(decision.configDiff.some((entry) => entry.path === 'nativeConfig (raw)')).toBe(true);
  });
});

describe('AuthorizeContainerModal review modes', () => {
  it('renders stopped-container review mode without duplicate Save to File Only button', () => {
    const diff = computeConfigDiff(cleanOpenClawConfig, {
      ...cleanOpenClawConfig,
      model: { ...cleanOpenClawConfig.model, model: 'gemma3:12b' },
    });
    const html = renderToStaticMarkup(
      <AuthorizeContainerModal
        state={{
          isOpen: true,
          restartContainer: true,
          isContainerRunning: false,
          reviewReason: 'config-changed',
          agentId: 'openclaw',
          agentName: 'OpenClaw',
          model: 'gemma3:12b',
          provider: 'ollama',
          containerId: 'openclaw-gateway',
          webhookNotificationsEnabled: false,
          preflightReport: runConfigPreflight('openclaw', cleanOpenClawConfig),
          configDiff: diff,
        }}
        onClose={() => {}}
        onToggleWebhookNotifications={() => {}}
        onSaveFileOnly={() => {}}
        onAuthorizeAndExecute={() => {}}
      />
    );

    expect(html).toContain('Review Configuration Before Saving');
    expect(html).toContain('STOPPED');
    expect(html).toContain('Save to Disk Only (No Restart)');
    expect(html).toContain('Save Configuration');
    expect(html).not.toContain('Save to File Only');
    expect(html).not.toContain('Authorize &amp; Execute');
  });

  it('disables primary button and shows Resolve Blockers First when stopped save has a blocker', () => {
    const blockerReport = runConfigPreflight('openclaw', {
      ...cleanOpenClawConfig,
      model: { ...cleanOpenClawConfig.model, model: '' },
    });
    const html = renderToStaticMarkup(
      <AuthorizeContainerModal
        state={{
          isOpen: true,
          restartContainer: true,
          isContainerRunning: false,
          reviewReason: 'preflight-blockers',
          agentId: 'openclaw',
          agentName: 'OpenClaw',
          model: '',
          provider: 'ollama',
          containerId: 'openclaw-gateway',
          webhookNotificationsEnabled: false,
          preflightReport: blockerReport,
        }}
        onClose={() => {}}
        onToggleWebhookNotifications={() => {}}
        onSaveFileOnly={() => {}}
        onAuthorizeAndExecute={() => {}}
      />
    );

    expect(html).toContain('Resolve Blockers First');
    expect(html).toMatch(/id="confirm-authorize-container-btn"[^>]*disabled=""/);
  });

  it('renders SAVE ONLY mode when container is running and restartContainer is false', () => {
    const html = renderToStaticMarkup(
      <AuthorizeContainerModal
        state={{
          isOpen: true,
          restartContainer: false,
          isContainerRunning: true,
          reviewReason: 'config-changed',
          agentId: 'openclaw',
          agentName: 'OpenClaw',
          model: 'qwen3:8b',
          provider: 'ollama',
          containerId: 'openclaw-gateway',
          webhookNotificationsEnabled: true,
        }}
        onClose={() => {}}
        onToggleWebhookNotifications={() => {}}
        onSaveFileOnly={() => {}}
        onAuthorizeAndExecute={() => {}}
      />
    );

    expect(html).toContain('SAVE ONLY');
    expect(html).toContain('Save Configuration');
    expect(html).not.toContain('Save to File Only');
  });
});

describe('Updated components SSR smoke checks', () => {
  it('renders ZeroClawRepair, PicoClawSettings, and VerifiedUpdatesTab without crashing', () => {
    expect(renderToStaticMarkup(<ZeroClawRepair agent="zeroclaw" />)).toBeTruthy();
    expect(renderToStaticMarkup(<ZeroClawRepair agent="openclaw" />)).toBeTruthy();
    expect(
      renderToStaticMarkup(<PicoClawSettings config={DEFAULT_CONFIGS.picoclaw} />)
    ).toBeTruthy();
    expect(
      renderToStaticMarkup(<VerifiedUpdatesTab selectedAgentId="openclaw" />)
    ).toBeTruthy();
  });
});
