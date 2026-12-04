import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyAgentUpdate } from './agentUpdate';

afterEach(() => vi.unstubAllGlobals());

describe('applyAgentUpdate', () => {
  it('updates the Hermes agent container', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ success: true, containerId: '0123456789ab' })
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(applyAgentUpdate('hermes')).resolves.toBe('0123456789ab');
    expect(fetchMock).toHaveBeenCalledWith('/api/updates/apply', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ id: 'update-agent-hermes', targetVersion: 'latest' })
    }));
  });

  it('updates the ZeroClaw agent container', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ success: true, containerId: 'abcdef012345' })
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(applyAgentUpdate('zeroclaw')).resolves.toBe('abcdef012345');
    expect(fetchMock).toHaveBeenCalledWith('/api/updates/apply', expect.objectContaining({
      body: JSON.stringify({ id: 'update-agent-zeroclaw', targetVersion: 'latest' })
    }));
  });

  it('updates the OpenClaw agent container', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ success: true, containerId: '0123456789ab' })
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(applyAgentUpdate('openclaw')).resolves.toBe('0123456789ab');
    expect(fetchMock).toHaveBeenCalledWith('/api/updates/apply', expect.objectContaining({
      body: JSON.stringify({ id: 'update-agent-openclaw', targetVersion: 'latest' })
    }));
  });

  it('updates the PicoClaw agent container', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ success: true, containerId: 'fedcba987654' })
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(applyAgentUpdate('picoclaw')).resolves.toBe('fedcba987654');
    expect(fetchMock).toHaveBeenCalledWith('/api/updates/apply', expect.objectContaining({
      body: JSON.stringify({ id: 'update-agent-picoclaw', targetVersion: 'latest' })
    }));
  });

  it('surfaces backend errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false, json: async () => ({ detail: 'Complete migration first.' })
    }));
    await expect(applyAgentUpdate('hermes')).rejects.toThrow('Complete migration first.');
  });

  it('rejects an unconfirmed success', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ success: true })
    }));
    await expect(applyAgentUpdate('hermes')).rejects.toThrow('did not confirm');
  });

  it('surfaces connection failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network unavailable')));
    await expect(applyAgentUpdate('hermes')).rejects.toThrow('Network unavailable');
  });
});
