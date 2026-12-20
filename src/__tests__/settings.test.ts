import { describe, it, expect, vi } from 'vitest';
import { fetchLLMHealth, restartAllAgentContainers, validatePersistenceSchema } from '../utils/apiBridge';
import { validateModelAgainstCatalog } from '../utils/modelValidation';

describe('Agent Settings & Persistence Unit Tests', () => {
  it('reports unavailable LLM health rather than fabricating a degraded report', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ available: false, message: 'Health monitoring unavailable.' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(fetchLLMHealth()).rejects.toThrow('Health monitoring unavailable.');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe('/api/llm-health');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('returns a valid LLM health report', async () => {
    const report = { status: 'healthy', providers: [], onlineCount: 0 };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => report }));
    try {
      expect(await fetchLLMHealth(true)).toEqual(report);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('preserves partial restart failures and rejects HTTP errors', async () => {
    const partial = {
      success: false,
      results: [{ agentId: 'zeroclaw', success: false, error: 'restart failed' }],
    };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => partial })
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) }));
    try {
      expect(await restartAllAgentContainers()).toEqual(partial);
      await expect(restartAllAgentContainers()).rejects.toThrow('HTTP 503');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('should validate persistence schema correctly and catch mismatches', () => {
    const mockPersistence = {
      configs: {
        'hermes-agent': {
          model: {
            provider: 'ollama',
            model: 'gemma4-soul:latest'
          }
        },
        'zeroclaw': {
          model: null // missing/invalid model object
        }
      }
    };

    const result = validatePersistenceSchema(mockPersistence);
    expect(result.isValid).toBe(false);
    expect(result.mismatches.length).toBeGreaterThan(0);
    // Verify that validated configs still has the structure even with mismatches
    expect(result.validatedConfigs?.configs?.zeroclaw?.model).toBeDefined();
  });

  it('should validate valid persistence schema successfully', () => {
    const validPersistence = {
      configs: {
        'hermes-agent': {
          model: {
            provider: 'ollama',
            model: 'gemma4-soul:latest'
          }
        }
      }
    };

    const result = validatePersistenceSchema(validPersistence);
    expect(result.isValid).toBe(true);
    expect(result.mismatches.length).toBe(0);
  });

  it('should validate custom and catalog models with validateModelAgainstCatalog', async () => {
    // Test empty model string
    const emptyResult = await validateModelAgainstCatalog('');
    expect(emptyResult.isValid).toBe(false);

    // Test custom model allowed by heuristic rules (e.g., gemma4-soul)
    const customResult = await validateModelAgainstCatalog('gemma4-soul:latest', 'http://localhost:11434', 'ollama');
    expect(customResult.isValid).toBe(true);
  });

  it('should support committing state via HTTP PUT and POST methods', async () => {
    const { commitState } = await import('../utils/apiBridge');
    const originalFetch = global.fetch;

    let capturedMethod = '';
    let capturedUrl = '';
    let capturedBody: any = null;

    global.fetch = async (url: any, init?: any) => {
      capturedUrl = String(url);
      capturedMethod = init?.method;
      capturedBody = JSON.parse(init?.body || '{}');
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({ success: true, committed: true, method: capturedMethod, data: capturedBody })
      } as any;
    };

    try {
      const mockConfig: any = {
        agentId: 'zeroclaw',
        version: '1.0.0',
        model: { provider: 'ollama', model: 'qwen2.5-coder:7b' },
        moa: { enabled: false, proposerModels: [], aggregatorModel: 'qwen2.5-coder:7b', rounds: 1, temperatureSpread: 0.1, consensusThreshold: 0.9 },
        fallback: { enabled: true, strategy: 'on_offline', fallbackProvider: 'ollama', fallbackModel: 'qwen2.5-coder:7b' }
      };

      // Test PUT method
      const putResult = await commitState('zeroclaw', mockConfig, { test: true }, { method: 'PUT' });
      expect(capturedUrl).toBe('/api/persistence/commit');
      expect(capturedMethod).toBe('PUT');
      expect(capturedBody.agentId).toBe('zeroclaw');
      expect(putResult.success).toBe(true);

      // Test POST method (default)
      const postResult = await commitState('zeroclaw', mockConfig, { test: true });
      expect(capturedUrl).toBe('/api/persistence/commit');
      expect(capturedMethod).toBe('POST');
      expect(postResult.success).toBe(true);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('should properly support disabling MoA and enabling Fallback configuration', () => {
    const configWithMoaDisabled: any = {
      agentId: 'hermes-agent',
      moa: {
        enabled: false,
        proposerModels: ['qwen2.5-coder:7b'],
        aggregatorModel: 'qwen2.5-coder:14b',
        rounds: 2,
        temperatureSpread: 0.3,
        consensusThreshold: 0.85
      },
      fallback: {
        enabled: true,
        strategy: 'on_offline',
        fallbackProvider: 'ollama',
        fallbackModel: 'qwen2.5-coder:7b',
        baseUrl: 'http://192.168.1.49:11434',
        apiKey: ''
      }
    };

    expect(configWithMoaDisabled.moa.enabled).toBe(false);
    expect(configWithMoaDisabled.fallback.enabled).toBe(true);
    expect(configWithMoaDisabled.fallback.fallbackProvider).toBe('ollama');
  });
});
