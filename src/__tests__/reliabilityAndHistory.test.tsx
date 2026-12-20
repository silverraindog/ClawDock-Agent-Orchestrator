import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIGS } from '../data/defaults';
import type { AgentFullConfig, LastKnownGoodConfigSnapshot } from '../types';
import { TabErrorBoundary } from '../components/TabErrorBoundary';
import { UnsavedChangesModal } from '../components/UnsavedChangesModal';
import { ConfigSnapshotHistoryModal } from '../components/ConfigSnapshotHistoryModal';
import { ConfigDiffViewer } from '../components/ConfigDiffViewer';
import {
  deleteConfigSnapshot,
  loadConfigSnapshots,
  saveConfigSnapshot,
  type ConfigDiffEntry,
  type ConfigSnapshotRecord,
} from '../utils/configDiff';
import { validateMcpRunPayload } from '../../server/routesMcp';
import { resolvePythonBackendBaseUrl } from '../../server/routesParity';

function makeMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

function cloneConfig(base: AgentFullConfig, mutate?: (cfg: AgentFullConfig) => void): AgentFullConfig {
  const copy = JSON.parse(JSON.stringify(base)) as AgentFullConfig;
  if (mutate) mutate(copy);
  return copy;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TabErrorBoundary', () => {
  it('renders children when healthy', () => {
    const html = renderToStaticMarkup(
      <TabErrorBoundary tabLabel="Diagnostics">
        <div data-testid="healthy-child">All systems nominal</div>
      </TabErrorBoundary>
    );
    expect(html).toContain('healthy-child');
    expect(html).toContain('All systems nominal');
    expect(html).not.toContain('tab-error-boundary');
  });

  it('classifies generic errors and chunk load failures accurately', () => {
    const generic = TabErrorBoundary.getDerivedStateFromError(new Error('Boom in chart'));
    expect(generic).toEqual({
      hasError: true,
      errorMessage: 'Boom in chart',
      isChunkError: false,
    });

    const chunkByName = new Error('Loading failed');
    chunkByName.name = 'ChunkLoadError';
    expect(TabErrorBoundary.getDerivedStateFromError(chunkByName).isChunkError).toBe(true);

    const chunkByMessage = new Error('Failed to fetch dynamically imported module: /assets/Tab.js');
    expect(TabErrorBoundary.getDerivedStateFromError(chunkByMessage).isChunkError).toBe(true);
  });

  it('renders fallback recovery actions when in error state', () => {
    const boundary = new TabErrorBoundary({
      tabLabel: 'Skills Hub',
      onGoHome: () => {},
      children: <div>hidden</div>,
    });
    boundary.state = TabErrorBoundary.getDerivedStateFromError(new Error('Render crash'));
    const html = renderToStaticMarkup(boundary.render() as React.ReactElement);

    expect(html).toContain('data-testid="tab-error-boundary"');
    expect(html).toContain('Something went wrong in Skills Hub');
    expect(html).toContain('Render crash');
    expect(html).toContain('Retry View');
    expect(html).toContain('Return to Dashboard');
    expect(html).toContain('Reload Page');
  });

  it('renders chunk-specific recovery copy for dynamic import errors', () => {
    const boundary = new TabErrorBoundary({
      tabLabel: 'Memory Hub',
      children: <div>hidden</div>,
    });
    boundary.state = TabErrorBoundary.getDerivedStateFromError(
      new Error('Failed to fetch dynamically imported module')
    );
    const html = renderToStaticMarkup(boundary.render() as React.ReactElement);
    expect(html).toContain('Could not load Memory Hub');
    expect(html).not.toContain('Return to Dashboard');
  });
});

describe('UnsavedChangesModal', () => {
  const sampleEntries: ConfigDiffEntry[] = Array.from({ length: 8 }, (_, idx) => ({
    path: `model.option_${idx + 1}`,
    kind: idx === 0 ? 'added' : idx === 1 ? 'removed' : 'changed',
    before: 'old',
    after: 'new',
    sensitive: false,
  }));

  it('renders nothing when closed', () => {
    const html = renderToStaticMarkup(
      <UnsavedChangesModal
        isOpen={false}
        currentAgentName="OpenClaw"
        targetAgentName="ZeroClaw"
        changedEntries={sampleEntries}
        onCancel={() => {}}
        onKeepDraftAndSwitch={() => {}}
        onDiscardAndSwitch={() => {}}
        onSaveAndSwitch={() => {}}
      />
    );
    expect(html).toBe('');
  });

  it('renders accessible dialog with preview cap and all four actions', () => {
    const html = renderToStaticMarkup(
      <UnsavedChangesModal
        isOpen
        currentAgentName="OpenClaw"
        targetAgentName="ZeroClaw"
        changedEntries={sampleEntries}
        onCancel={() => {}}
        onKeepDraftAndSwitch={() => {}}
        onDiscardAndSwitch={() => {}}
        onSaveAndSwitch={() => {}}
      />
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('Unsaved changes on OpenClaw');
    expect(html).toContain('ZeroClaw');
    expect(html).toContain('model.option_6');
    expect(html).not.toContain('model.option_7');
    expect(html).toContain('+2 more modified fields');
    expect(html).toContain('Stay');
    expect(html).toContain('Discard &amp; Switch');
    expect(html).toContain('Keep Draft &amp; Switch');
    expect(html).toContain('Save &amp; Switch');
  });
});

describe('ConfigSnapshotHistoryModal and deleteConfigSnapshot', () => {
  const baseCfg = cloneConfig(DEFAULT_CONFIGS.openclaw);
  const olderCfg = cloneConfig(DEFAULT_CONFIGS.openclaw, (cfg) => {
    cfg.model = { ...cfg.model, model: 'claude-3-5-sonnet' };
  });
  const lkgCfg = cloneConfig(DEFAULT_CONFIGS.openclaw, (cfg) => {
    cfg.model = { ...cfg.model, model: 'gpt-4o-mini' };
  });

  const makeRecord = (id: string, label: string, config: AgentFullConfig): ConfigSnapshotRecord => ({
    id,
    agentId: 'openclaw',
    createdAt: '2026-10-01T12:00:00.000Z',
    label,
    config,
  });

  it('renders nothing when closed and shows empty state when no snapshots exist', () => {
    const closed = renderToStaticMarkup(
      <ConfigSnapshotHistoryModal
        isOpen={false}
        agentId="openclaw"
        agentName="OpenClaw"
        currentConfig={baseCfg}
        initialSnapshots={[]}
        onClose={() => {}}
        onRestoreSnapshot={() => {}}
      />
    );
    expect(closed).toBe('');

    const empty = renderToStaticMarkup(
      <ConfigSnapshotHistoryModal
        isOpen
        agentId="openclaw"
        agentName="OpenClaw"
        currentConfig={baseCfg}
        initialSnapshots={[]}
        onClose={() => {}}
        onRestoreSnapshot={() => {}}
      />
    );
    expect(empty).toContain('role="dialog"');
    expect(empty).toContain('No snapshots yet');
    expect(empty).toContain('disabled=""');
  });

  it('includes distinct Last Known Good snapshot and enables restore when diff exists', () => {
    const lkg: LastKnownGoodConfigSnapshot = {
      agentId: 'openclaw',
      model: 'gpt-4o-mini',
      provider: 'openai',
      config: lkgCfg,
      timestamp: '2026-09-30T10:00:00.000Z',
      displayTime: '10:00:00',
    };
    const html = renderToStaticMarkup(
      <ConfigSnapshotHistoryModal
        isOpen
        agentId="openclaw"
        agentName="OpenClaw"
        currentConfig={baseCfg}
        lastKnownGood={lkg}
        initialSnapshots={[makeRecord('snap-1', 'Before model upgrade', olderCfg)]}
        onClose={() => {}}
        onRestoreSnapshot={() => {}}
      />
    );
    expect(html).toContain('Before model upgrade');
    expect(html).toContain('Last Known Good Snapshot');
    expect(html).toContain('claude-3-5-sonnet');
    expect(html).toContain('Restore to Editor');
  });

  it('deduplicates Last Known Good snapshot when identical and disables restore when matching current', () => {
    const duplicateLkg: LastKnownGoodConfigSnapshot = {
      agentId: 'openclaw',
      model: baseCfg.model?.model || 'default',
      provider: baseCfg.model?.provider || 'openai',
      config: cloneConfig(baseCfg),
      timestamp: '2026-10-01T12:00:00.000Z',
      displayTime: '12:00:00',
    };
    const html = renderToStaticMarkup(
      <ConfigSnapshotHistoryModal
        isOpen
        agentId="openclaw"
        agentName="OpenClaw"
        currentConfig={baseCfg}
        lastKnownGood={duplicateLkg}
        initialSnapshots={[makeRecord('snap-same', 'Current baseline', cloneConfig(baseCfg))]}
        onClose={() => {}}
        onRestoreSnapshot={() => {}}
      />
    );
    expect(html).toContain('Current baseline');
    expect(html).not.toContain('Last Known Good Snapshot');
    expect(html).toContain('Matches Current');
  });

  it('deletes only the targeted snapshot from localStorage', () => {
    vi.stubGlobal('window', { localStorage: makeMemoryStorage() });
    const afterFirst = saveConfigSnapshot('openclaw', baseCfg, 'First');
    const afterSecond = saveConfigSnapshot('openclaw', olderCfg, 'Second');
    expect(afterSecond).toHaveLength(2);

    const removedId = afterFirst[0].id;
    const remaining = deleteConfigSnapshot('openclaw', removedId);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].label).toBe('Second');
    expect(loadConfigSnapshots('openclaw')).toHaveLength(1);
  });

  it('renders Browse History button in ConfigDiffViewer only when onOpenHistory is provided', () => {
    const withBtn = renderToStaticMarkup(<ConfigDiffViewer entries={[]} onOpenHistory={() => {}} />);
    const withoutBtn = renderToStaticMarkup(<ConfigDiffViewer entries={[]} />);
    expect(withBtn).toContain('config-diff-history-btn');
    expect(withBtn).toContain('Browse History');
    expect(withoutBtn).not.toContain('config-diff-history-btn');
  });
});

describe('Backend route input guards', () => {
  it('validates MCP container run payloads and builds argv without shell strings', () => {
    const ok = validateMcpRunPayload(
      {
        name: 'git_server',
        image: 'ghcr.io/modelcontextprotocol/server-git:latest',
        env: { LOG_LEVEL: 'info', PORT: 3001 },
        args: ['--repo', '/workspace'],
      },
      1700000000000
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.containerName).toBe('mcp-git-server-1700000000000');
      expect(ok.dockerArgs).toEqual([
        'run',
        '-d',
        '--name',
        'mcp-git-server-1700000000000',
        '--network',
        'clawdock_default',
        '-e',
        'LOG_LEVEL=info',
        '-e',
        'PORT=3001',
        'ghcr.io/modelcontextprotocol/server-git:latest',
        '--repo',
        '/workspace',
      ]);
    }

    expect(
      validateMcpRunPayload({ name: 'ok', image: 'alpine; rm -rf /' }).ok
    ).toBe(false);
    expect(
      validateMcpRunPayload({ name: 'ok', image: 'alpine:latest', args: '--foo && id' }).ok
    ).toBe(false);
    expect(
      validateMcpRunPayload({ name: 'ok', image: 'alpine:latest', env: { 'BAD-KEY': '1' } }).ok
    ).toBe(false);
    expect(
      validateMcpRunPayload({ name: '../escape', image: 'alpine:latest' }).ok
    ).toBe(false);
  });

  it('restricts PYTHON_BACKEND_URL forwarding to loopback or single-label service hostnames', () => {
    expect(resolvePythonBackendBaseUrl('http://127.0.0.1:8000')).toBe('http://127.0.0.1:8000');
    expect(resolvePythonBackendBaseUrl('http://localhost:8000/api')).toBe('http://localhost:8000');
    expect(resolvePythonBackendBaseUrl('http://python-backend:8000')).toBe('http://python-backend:8000');
    expect(resolvePythonBackendBaseUrl('')).toBeNull();
    expect(resolvePythonBackendBaseUrl('http://169.254.169.254')).toBeNull();
    expect(resolvePythonBackendBaseUrl('http://user:pass@localhost:8000')).toBeNull();
    expect(resolvePythonBackendBaseUrl('file:///etc/passwd')).toBeNull();
  });
});

describe('Frontend hygiene and dialog accessibility guards', () => {
  const rootDir = process.cwd();
  const srcDir = path.join(rootDir, 'src');

  const walkRuntimeTs = (dir: string, out: string[] = []): string[] => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
        walkRuntimeTs(full, out);
      } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
        out.push(full);
      }
    }
    return out;
  };

  it('has no console.log/console.group calls or raw innerHTML sinks in src/ runtime files', () => {
    const logOffenders: string[] = [];
    const htmlOffenders: string[] = [];
    for (const file of walkRuntimeTs(srcDir)) {
      const rel = path.relative(rootDir, file).replace(/\\/g, '/');
      const content = fs.readFileSync(file, 'utf8');
      if (/\bconsole\.(log|group|groupEnd|groupCollapsed)\s*\(/.test(content)) {
        logOffenders.push(rel);
      }
      if (/\.innerHTML\b|dangerouslySetInnerHTML/.test(content)) {
        htmlOffenders.push(rel);
      }
    }
    expect(logOffenders).toEqual([]);
    expect(htmlOffenders).toEqual([]);
  });

  it('marks every fixed full-screen z-50 modal overlay in src/components/ with dialog ARIA attributes', () => {
    const offenders: string[] = [];
    const componentsDir = path.join(srcDir, 'components');
    const tagRe = /<div\b[^>]*className=["'][^"']*fixed inset-0[^"']*["'][^>]*>/gs;
    for (const file of walkRuntimeTs(componentsDir)) {
      const rel = path.relative(rootDir, file).replace(/\\/g, '/');
      const content = fs.readFileSync(file, 'utf8');
      let match: RegExpExecArray | null;
      while ((match = tagRe.exec(content)) !== null) {
        const tag = match[0];
        if (!tag.includes('z-50') || tag.includes('md:hidden')) continue;
        if (!tag.includes('role="dialog"') || !tag.includes('aria-modal="true"')) {
          offenders.push(rel);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
