import type { LLMHealthReport } from '../../types';
import { DEFAULT_LOCAL_MODELS, DEFAULT_PROVIDER_MODELS, getApiAuthHeaders, type ModelOptionItem } from './core';
import { fetchOfficialMcpCatalog } from './catalog';

export async function fetchProxyModels(
  baseUrl?: string,
  provider?: string,
  apiKey?: string,
  agentId?: string
): Promise<{
  success: boolean;
  models: ModelOptionItem[];
  rawModelNames: string[];
  isLiveProbed?: boolean;
  error?: string;
}> {
  const cleanProvider = (provider || 'ollama').toLowerCase();
  const fallback = DEFAULT_PROVIDER_MODELS[cleanProvider] || DEFAULT_LOCAL_MODELS;
  try {
    const res = await fetch('/api/proxy/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
      body: JSON.stringify({ baseUrl, provider: cleanProvider, apiKey, agentId })
    });
    if (!res.ok) {
      return {
        success: false,
        models: fallback,
        rawModelNames: fallback.map(m => m.value),
        isLiveProbed: false,
        error: `HTTP ${res.status}`
      };
    }
    const data = await res.json();
    interface RawProxyModelItem {
      value?: string;
      id?: string;
      label?: string;
      name?: string;
      tag?: string;
      memoryUsage?: string;
      contextWindow?: number;
    }
    const rawModels: unknown[] = Array.isArray(data?.models) ? data.models : [];
    const modelsList: ModelOptionItem[] = rawModels.length > 0
      ? rawModels.map((item) => {
          if (typeof item === 'string') {
            return { value: item, label: item };
          }
          const m = (item && typeof item === 'object' ? item : {}) as RawProxyModelItem;
          const val = m.value || m.id || '';
          return {
            value: val,
            label: m.label || m.name || val,
            tag: m.tag,
            memoryUsage: m.memoryUsage,
            contextWindow: m.contextWindow,
          };
        })
      : fallback;
    return {
      success: Boolean(data?.success ?? true),
      models: modelsList,
      rawModelNames: modelsList.map(m => m.value).filter(Boolean),
      isLiveProbed: Boolean(data?.isLiveProbed)
    };
  } catch (err: unknown) {
    return {
      success: false,
      models: fallback,
      rawModelNames: fallback.map(m => m.value),
      isLiveProbed: false,
      error: err instanceof Error ? err.message : 'Unable to fetch proxy models'
    };
  }
}

export async function testLLMConnection(
  provider: string,
  apiKey?: string,
  baseUrl?: string
): Promise<{ success: boolean; message?: string; error?: string; errorType?: string }> {
  try {
    const res = await fetch('/api/test-conn-v2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
      body: JSON.stringify({ provider, apiKey, baseUrl })
    });
    const data = await res.json();
    return {
      success: Boolean(data?.success),
      message: data?.message,
      error: data?.error || (data?.success ? undefined : data?.message),
      errorType: data?.errorType
    };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Connection test failed',
    };
  }
}

/**
 * Synchronize skills and MCP server registry from /api/openclaw/skills-sync.
 */

export async function fetchLLMHealth(forceRefresh: boolean = false): Promise<LLMHealthReport> {
  const qs = forceRefresh ? '?refresh=true' : '';
  const result = await fetch(`/api/llm-health${qs}`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json' }
  });
  if (!result.ok) throw new Error(`LLM health request failed (HTTP ${result.status}).`);
  const data = await result.json();
  if (data?.available === false) throw new Error(data.message || 'LLM provider health monitoring is unavailable.');
  if (!data || !['healthy', 'degraded', 'critical'].includes(data.status) || !Array.isArray(data.providers)) {
    throw new Error('LLM health returned an invalid report.');
  }
  return data as LLMHealthReport;
}

/**
 * Validate a model against the official catalog asynchronously.
 */
export interface CatalogModelRef {
  id?: string;
  value?: string;
  model?: string;
}

export async function validateModelAgainstCatalog(
  model: CatalogModelRef | string | null | undefined
): Promise<{ valid: boolean; message?: string }> {
  if (!model || typeof model !== 'object') {
    return { valid: false, message: 'Invalid model object' };
  }

  try {
    const res = await fetchOfficialMcpCatalog();
    const catalog = res.models || [];
    if (catalog.length === 0) {
      return { valid: true, message: 'Catalog unavailable; skipped validation.' };
    }
    const modelId = model.id || model.value || model.model || '';
    const isValid = catalog.some((cat) => (cat.id || cat.value) === modelId);
    return {
      valid: isValid,
      message: isValid ? 'Model is in the official catalog' : 'Model not found in catalog'
    };
  } catch {
    return { valid: true, message: 'Catalog check skipped' };
  }
}

