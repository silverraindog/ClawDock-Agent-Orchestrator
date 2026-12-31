import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  apiFetch,
  setApiClientToken,
  setOperatorSessionToken,
} from '../utils/api/core';

const rootDir = path.resolve(__dirname, '..', '..');

function readRel(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

afterEach(() => {
  setApiClientToken('');
  setOperatorSessionToken('');
  vi.restoreAllMocks();
});

describe('apiFetch helper', () => {
  it('merges client and operator auth headers without overriding explicit headers', async () => {
    setApiClientToken('tok_client_123');
    setOperatorSessionToken('tok_op_456');

    const mockFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', mockFetch);

    await apiFetch('/api/everos/config', {
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer explicit_override',
      },
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [, init] = mockFetch.mock.calls[0];
    const headers = new Headers(init.headers);
    expect(headers.get('X-ClawDock-Token')).toBe('tok_client_123');
    expect(headers.get('Authorization')).toBe('Bearer explicit_override');
    expect(headers.get('Content-Type')).toBe('application/json');
  });

  it('rejects with a readable timeout message when timeoutMs expires', async () => {
    const mockFetch = vi.fn((_url: unknown, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason || new Error('aborted'));
        });
      });
    });
    vi.stubGlobal('fetch', mockFetch);

    await expect(apiFetch('/api/everos/status', { timeoutMs: 25 })).rejects.toThrow(/Request timed out/);
  });

  it('propagates external AbortSignal cancellation when timeoutMs is set', async () => {
    const external = new AbortController();
    const mockFetch = vi.fn((_url: unknown, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Cancelled by caller', 'AbortError'));
        });
      });
    });
    vi.stubGlobal('fetch', mockFetch);

    const promise = apiFetch('/api/everos/status', { timeoutMs: 5000, signal: external.signal });
    external.abort('caller-cancelled');
    await expect(promise).rejects.toThrow(/Cancelled by caller/);
  });
});

function walkSourceFiles(relDir: string): string[] {
  const absDir = path.join(rootDir, relDir);
  const results: string[] = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const rel = path.join(relDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      results.push(...walkSourceFiles(rel));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(rel);
    }
  }
  return results;
}

describe('Auth header & safety regression guards', () => {
  it('routes every component, hook, and API utility fetch call through apiFetch', () => {
    const allowedDirectFetch = new Set([
      'src/utils/api/core.ts',
      'src/utils/nativeSchema.ts',
    ]);
    const files = [
      ...walkSourceFiles('src/components'),
      ...walkSourceFiles('src/hooks'),
      ...walkSourceFiles('src/utils'),
    ];
    expect(files.length).toBeGreaterThan(50);

    for (const relPath of files) {
      if (allowedDirectFetch.has(relPath)) continue;
      const content = readRel(relPath);
      expect(content, `${relPath} should use apiFetch instead of raw fetch()`).not.toMatch(/(?:^|[^\w.])fetch\s*\(/m);
    }
  });

  it('wraps OperationsTab playbook evaluation and SecurityVaultTab logout/lock in try/catch error handlers', () => {
    const opsContent = readRel('src/components/OperationsTab.tsx');
    expect(opsContent).toContain('await opsApi.evaluatePlaybooks()');
    expect(opsContent).toContain("onAddToast?.(\n                      'error',\n                      'Playbook Evaluation Failed'");

    const vaultContent = readRel('src/components/SecurityVaultTab.tsx');
    expect(vaultContent).toContain('await rbacApi.logout()');
    expect(vaultContent).toContain("'Sign Out Failed'");
    expect(vaultContent).toContain('await vaultApi.lock()');
    expect(vaultContent).toContain("'Lock Vault Failed'");
  });

  it('removes the negative successRate bug and random throughput drift in EverOSMcpLiveMonitorCard', () => {
    const content = readRel('src/components/everos/EverOSMcpLiveMonitorCard.tsx');
    expect(content).not.toContain('-(prev - 2.0)');
    expect(content).not.toContain('Math.random()');
    expect(content).not.toContain('animate-pulse');
  });

  it('reports an error toast instead of false success on Docker path verification failure', () => {
    const content = readRel('src/components/DockerPathsTab.tsx');
    const testPathSection = content.slice(content.indexOf('const handleTestPath'));
    const catchBlock = testPathSection.slice(
      testPathSection.indexOf('} catch'),
      testPathSection.indexOf('} finally')
    );
    expect(catchBlock).toContain("onAddToast('error'");
    expect(catchBlock).not.toContain("onAddToast('success'");
  });

  it('guards /api/docker/cleanup with a non-destructive dryRun branch before pruning', () => {
    const content = readRel('server/routesDocker.ts');
    const dryRunIdx = content.indexOf('if (isDryRun) {');
    const pruneIdx = content.indexOf("runDockerFileAsync(['system', 'prune', '-f']");
    expect(dryRunIdx).toBeGreaterThan(-1);
    expect(pruneIdx).toBeGreaterThan(dryRunIdx);
  });
});
