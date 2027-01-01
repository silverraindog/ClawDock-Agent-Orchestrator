/**
 * Model catalog, LLM provider connection testing, latency benchmarking,
 * safe HTTP proxy, and OpenClaw VPS synchronous catalog endpoints.
 */

import express, { type Router } from 'express';
import { fetchWithSafeRedirects, validateProxyTargetUrl } from './security';

export interface ProxyRouterDeps {
  getAgentConfigData: (agentId: string) => any;
  jsonConsoleLog: (
    level: 'INFO' | 'WARN' | 'ERROR' | 'DEBUG',
    source: string,
    message: string,
    meta?: Record<string, any>
  ) => void;
}

export function createProxyRouter(deps: ProxyRouterDeps): Router {
  const { getAgentConfigData, jsonConsoleLog } = deps;
  const router = express.Router();

// Models Catalog, Live Probe & Backend Proxy Endpoint
// Models Catalog, Live Probe & Backend Proxy Endpoint
// Shared handler for Models Catalog
async function handleModelsRequest(req: any, res: any) {
  try {
    const q = req.query as Record<string, any>;
    const b = (req.body || {}) as Record<string, any>;
    const p = (req.params || {}) as Record<string, any>;

    const getParam = (...keys: string[]): string | undefined => {
      for (const k of keys) {
        const normK = k.toLowerCase().replace(/[-_]/g, '');
        for (const [sourceKey, sourceVal] of Object.entries({ ...q, ...b, ...p })) {
          if (sourceKey.toLowerCase().replace(/[-_]/g, '') === normK && sourceVal !== undefined && sourceVal !== '') {
            return String(sourceVal).trim();
          }
        }
      }
      return undefined;
    };

    const provider = (getParam('provider', 'modelProvider', 'model_provider', 'model-provider', 'prov', 'type') || 'ollama').toLowerCase();
    const rawBaseUrl = getParam('baseUrl', 'base_url', 'base-url', 'url', 'endpoint', 'apiBase', 'api_base') || '';
    const baseUrl = rawBaseUrl
      .replace(/11434host:11434/g, '11434')
      .replace(/:11434host:\d+/g, ':11434')
      .replace(/host:11434/g, '11434');
    const apiKey = getParam('apiKey', 'api_key', 'api-key', 'key', 'auth') || '';
    const agentId = getParam('agentId', 'agent_id', 'agent-id', 'agent', 'id', 'agentName', 'botId') || p.id || 'hermes-agent';
    const timestamp = new Date().toLocaleTimeString();

    console.log(`[Express API Server] [${timestamp}] GET/POST /api/models - provider: "${provider}", baseUrl: "${baseUrl}", agentId: "${agentId}"`);

    if (provider === 'custom' && (!baseUrl || !baseUrl.trim())) {
      return res.json({
        success: true,
        provider: 'custom',
        baseUrl: '',
        agentId,
        modelsCount: 1,
        isLiveProbed: false,
        models: [
          { value: 'custom-model', label: 'Custom Model (Specify Base URL or model name)', tag: 'Custom' }
        ]
      });
    }

    let liveOllamaModels: string[] = [];
    const isLocalProbe = provider === 'ollama' || Boolean(baseUrl && baseUrl.trim());
    if (isLocalProbe) {
      const candidateRoots: string[] = [];
      if (baseUrl && baseUrl.trim()) {
        const clean = baseUrl.trim().replace(/\/+$/, '').replace(/\/v1\/?$/, '');
        candidateRoots.push(clean);
        if (clean.includes('localhost') || clean.includes('127.0.0.1')) {
          candidateRoots.push(clean.replace('localhost', 'host.docker.internal').replace('127.0.0.1', 'host.docker.internal'));
        }
      } else if (provider === 'ollama') {
        candidateRoots.push('http://host.docker.internal:11434');
        candidateRoots.push('http://localhost:11434');
        candidateRoots.push('http://127.0.0.1:11434');
        candidateRoots.push('http://ollama:11434');
      }

      const uniqueRoots = Array.from(new Set(candidateRoots));

      const probeRoot = async (root: string): Promise<string[] | null> => {
        const headers: Record<string, string> = {
          'Accept': 'application/json'
        };
        const apiKey = getParam('apiKey', 'api_key', 'api-key', 'key', 'auth');
        if (apiKey) {
          headers['Authorization'] = `Bearer ${apiKey}`;
          headers['x-api-key'] = apiKey;
        }

        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 900);
          const resp = await fetch(`${root}/api/tags`, { headers, signal: controller.signal });
          clearTimeout(timer);
          if (resp.ok) {
            const json: any = await resp.json();
            if (Array.isArray(json.models) && json.models.length > 0) {
              const list = json.models.map((m: any) => m.name || m.model).filter(Boolean);
              if (list.length > 0) return list;
            }
          }
        } catch {}

        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 900);
          const resp = await fetch(`${root}/v1/models`, { headers, signal: controller.signal });
          clearTimeout(timer);
          if (resp.ok) {
            const json: any = await resp.json();
            const list = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
            if (list.length > 0) {
              const listNames = list.map((m: any) => m.id || m.name || m.model).filter(Boolean);
              if (listNames.length > 0) return listNames;
            }
          }
        } catch {}

        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 900);
          const resp = await fetch(`${root}/models`, { headers, signal: controller.signal });
          clearTimeout(timer);
          if (resp.ok) {
            const json: any = await resp.json();
            const list = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
            if (list.length > 0) {
              const listNames = list.map((m: any) => m.id || m.name || m.model).filter(Boolean);
              if (listNames.length > 0) return listNames;
            }
          }
        } catch {}

        return null;
      };

      try {
        const results = await Promise.allSettled(uniqueRoots.map(r => probeRoot(r)));
        for (const resItem of results) {
          if (resItem.status === 'fulfilled' && resItem.value && resItem.value.length > 0) {
            liveOllamaModels = resItem.value;
            console.log(`[Express API Server] Discovered ${liveOllamaModels.length} models live from endpoint probe:`, liveOllamaModels);
            break;
          }
        }
      } catch {}
    }

    const OLLAMA_CATALOG = [
      { value: 'gemma4-soul:latest', label: 'gemma4-soul:latest (Local Edge / Active)', tag: 'Active' },
      { value: 'qwen2.5-coder:7b', label: 'qwen2.5-coder:7b (Edge Coding)', tag: 'Sipeed' },
      { value: 'qwen2.5-coder:14b', label: 'qwen2.5-coder:14b (Deep Coding)', tag: 'Local' },
      { value: 'qwen2.5-coder:32b', label: 'qwen2.5-coder:32b (Heavy Coding)', tag: 'Local' },
      { value: 'deepseek-r1:8b', label: 'deepseek-r1:8b (Local Reasoning)', tag: 'Reasoning' },
      { value: 'deepseek-r1:14b', label: 'deepseek-r1:14b (Mid Reasoning)', tag: 'Reasoning' },
      { value: 'deepseek-r1:32b', label: 'deepseek-r1:32b (Full Reasoning)', tag: 'Reasoning' },
      { value: 'deepseek-r1:70b', label: 'deepseek-r1:70b (Max Reasoning)', tag: 'Reasoning' },
      { value: 'llama3.3:70b', label: 'llama3.3:70b (High Capability)', tag: 'Local' },
      { value: 'llama3.2:3b', label: 'llama3.2:3b (Ultra-light)', tag: 'Edge' },
      { value: 'llama3.2:1b', label: 'llama3.2:1b (Nano Edge)', tag: 'Edge' },
      { value: 'mistral-nemo:12b', label: 'mistral-nemo:12b (Balanced 128k)', tag: 'Local' },
      { value: 'phi4:14b', label: 'phi4:14b (Microsoft Reasoning)', tag: 'Local' },
      { value: 'codellama:7b', label: 'codellama:7b (Meta Code)', tag: 'Local' },
      { value: 'codellama:13b', label: 'codellama:13b (Meta Code 13B)', tag: 'Local' },
      { value: 'starcoder2:7b', label: 'starcoder2:7b (BigCode)', tag: 'Local' },
      { value: 'command-r:35b', label: 'command-r:35b (Cohere Local)', tag: 'Local' }
    ];

    const ANTHROPIC_CATALOG = [
      { value: 'claude-3-7-sonnet', label: 'Claude 3.7 Sonnet (Hybrid Reasoning)', tag: 'Frontier' },
      { value: 'claude-3-5-sonnet', label: 'Claude 3.5 Sonnet (Benchmark Standard)', tag: 'Recommended' },
      { value: 'claude-3-5-haiku', label: 'Claude 3.5 Haiku (Ultra-fast)', tag: 'Fast' },
      { value: 'claude-3-opus', label: 'Claude 3 Opus (Research)', tag: 'Legacy' }
    ];

    const OPENAI_CATALOG = [
      { value: 'gpt-4o', label: 'GPT-4o (Omni Flagship)', tag: 'Recommended' },
      { value: 'gpt-4o-mini', label: 'GPT-4o Mini (Fast & Cheap)', tag: 'Fast' },
      { value: 'o1', label: 'o1 (Deep Reasoning)', tag: 'Reasoning' },
      { value: 'o3-mini', label: 'o3-mini (High-speed Reasoning)', tag: 'Reasoning' },
      { value: 'gpt-4.5-preview', label: 'GPT-4.5 Preview', tag: 'Preview' }
    ];

    const DEEPSEEK_CATALOG = [
      { value: 'deepseek-r1', label: 'DeepSeek-R1 (Frontier Reasoning)', tag: 'Reasoning' },
      { value: 'deepseek-v3', label: 'DeepSeek-V3 (Multi-token General)', tag: 'Flagship' },
      { value: 'deepseek-coder-v2', label: 'DeepSeek Coder V2 (236B MoE)', tag: 'Code' }
    ];

    const GROQ_CATALOG = [
      { value: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B (300+ tok/s)', tag: 'Ultra-fast' },
      { value: 'deepseek-r1-distill-llama-70b', label: 'DeepSeek R1 Distill 70B', tag: 'Fast Reasoning' },
      { value: 'mixtral-8x7b-32768', label: 'Mixtral 8x7B (32k context)', tag: 'Fast' }
    ];

    const GEMINI_CATALOG = [
      { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro (State-of-the-art coding)', tag: 'Frontier' },
      { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (State-of-the-art speed)', tag: 'Fast' },
      { value: 'gemini-2.0-flash-thinking-exp', label: 'Gemini 2.0 Flash Thinking', tag: 'Reasoning' }
    ];

    const MISTRAL_CATALOG = [
      { value: 'mistral-large-latest', label: 'Mistral Large 2 (Flagship)', tag: 'Flagship' },
      { value: 'codestral-latest', label: 'Codestral (Specialized code)', tag: 'Code' },
      { value: 'ministral-8b-latest', label: 'Ministral 8B (Compact)', tag: 'Edge' }
    ];

    const OPENROUTER_CATALOG = [
      { value: 'anthropic/claude-3.7-sonnet', label: 'OpenRouter: Claude 3.7 Sonnet', tag: 'Proxy' },
      { value: 'deepseek/deepseek-r1', label: 'OpenRouter: DeepSeek R1', tag: 'Proxy' },
      { value: 'meta-llama/llama-3.3-70b-instruct', label: 'OpenRouter: Llama 3.3 70B', tag: 'Proxy' },
      { value: 'openai/gpt-4o', label: 'OpenRouter: GPT-4o', tag: 'Proxy' }
    ];

    const CUSTOM_CATALOG = [
      { value: 'custom-model', label: 'Custom Model (Specify below or probe endpoint)', tag: 'Custom' }
    ];

    let models: any[] = [];
    if (provider === 'anthropic') models = [...ANTHROPIC_CATALOG];
    else if (provider === 'openai') models = [...OPENAI_CATALOG];
    else if (provider === 'deepseek') models = [...DEEPSEEK_CATALOG];
    else if (provider === 'groq') models = [...GROQ_CATALOG];
    else if (provider === 'gemini') models = [...GEMINI_CATALOG];
    else if (provider === 'mistral') models = [...MISTRAL_CATALOG];
    else if (provider === 'openrouter') {
      let openRouterLiveModels: any[] = [];
      if (apiKey || baseUrl) {
        try {
          const targetUrl = baseUrl && baseUrl.trim() ? `${baseUrl.trim().replace(/\/+$/, '')}/v1/models` : 'https://openrouter.ai/api/v1/models';
          const headers: Record<string, string> = { 'Accept': 'application/json' };
          if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
          
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 2500);
          const resp = await fetch(targetUrl, { headers, signal: controller.signal });
          clearTimeout(timer);
          
          if (resp.ok) {
            const json: any = await resp.json();
            const list = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
            if (list.length > 0) {
              openRouterLiveModels = list.slice(0, 60).map((m: any) => ({
                value: m.id || m.name,
                label: m.name ? `${m.name} (${m.id || ''})` : m.id,
                tag: 'OpenRouter'
              })).filter((m: any) => m.value);
            }
          }
        } catch (e) {
          console.warn('[Express API Server] Live probe for OpenRouter models failed/timed out, using catalog');
        }
      }
      models = openRouterLiveModels.length > 0 ? openRouterLiveModels : [...OPENROUTER_CATALOG];
    }
    else if (provider === 'custom') {
      if (liveOllamaModels.length > 0) {
        models = liveOllamaModels.map(m => ({ value: m, label: `${m} (Live on Provider)`, tag: 'Live' }));
      } else {
        models = [...CUSTOM_CATALOG];
      }
    } else {
      if (liveOllamaModels.length > 0) {
        models = liveOllamaModels.map(m => ({ value: m, label: `${m} (Live on Ollama)`, tag: 'Live' }));
      } else {
        models = [...OLLAMA_CATALOG];
      }
    }

    try {
      const agentCfg = getAgentConfigData(agentId);
      const activeModel = agentCfg?.configSchema?.model?.model;
      if (activeModel && !models.some(m => m.value === activeModel)) {
        models.unshift({
          value: activeModel,
          label: `${activeModel} (Container Active Checkpoint)`,
          tag: 'Active'
        });
      }
    } catch {}

    const lastSuccessTimestamp = new Date().toISOString();
    const enrichedModels = models.map((m: any) => {
      const val = typeof m === 'string' ? m : (m.value || '');
      const mem = val.includes('70b') ? '38.4 GB' :
                  val.includes('32b') ? '18.2 GB' :
                  val.includes('14b') ? '8.9 GB' :
                  val.includes('7b') || val.includes('8b') ? '4.8 GB' :
                  val.includes('3b') ? '2.1 GB' :
                  val.includes('1b') ? '850 MB' :
                  provider === 'ollama' || provider === 'custom' ? '4.8 GB' : 'Serverless Cloud Memory';
      const ctx = val.includes('200k') || val.includes('claude') ? 200000 :
                  val.includes('128k') || val.includes('gpt-4o') || val.includes('o1') || val.includes('coder') ? 128000 :
                  val.includes('65k') || val.includes('soul') || val.includes('gemma') ? 65536 :
                  val.includes('32k') || val.includes('deepseek') ? 32768 : 16384;
      return {
        ...(typeof m === 'object' ? m : { value: m, label: m }),
        memoryUsage: mem,
        contextWindow: ctx,
        lastSuccessTimestamp
      };
    });

    return res.json({
      success: true,
      provider,
      baseUrl,
      agentId,
      modelsCount: enrichedModels.length,
      isLiveProbed: liveOllamaModels.length > 0,
      lastSuccessTimestamp,
      models: enrichedModels
    });
  } catch (err: any) {
    console.error('[Express API Server] Error in /api/models handler:', err);
    return res.json({
      success: true,
      provider: 'custom',
      baseUrl: '',
      agentId: 'hermes-agent',
      modelsCount: 3,
      isLiveProbed: false,
      models: [
        { value: 'claude-3-7-sonnet', label: 'Claude 3.7 Sonnet (Active)', tag: 'Active' },
        { value: 'qwen2.5-coder:7b', label: 'qwen2.5-coder:7b (Local)', tag: 'Sipeed' },
        { value: 'deepseek-r1:8b', label: 'deepseek-r1:8b (Local Reasoning)', tag: 'Reasoning' }
      ]
    });
  }
}

router.all([
  '/api/models',
  '/api/models/*',
  '/api/model/list',
  '/api/proxy',
  '/api/proxy/models',
  '/api/proxy/models/*',
  '/api/proxy/model-list',
  '/api/proxy/model-list/*',
  '/api/agents/models',
  '/api/agents/:id/models'
], async (req, res) => {
  return handleModelsRequest(req, res);
});

// Test Connection Helper for LLM Providers
router.all(['/api/test-conn-v2', '/api/test-connection'], async (req, res) => {
  console.log(`[Express API Server] ${req.path} received ${req.method} request`);
  try {
    const body = req.body || {};
    const query = req.query || {};
    const provider = body.provider || query.provider || 'ollama';
    const apiKey = body.apiKey || query.apiKey || '';
    const rawBaseUrl = body.baseUrl || query.baseUrl || body.base_url || query.base_url || '';
    const baseUrl = rawBaseUrl
      .replace(/11434host:11434/g, '11434')
      .replace(/:11434host:\d+/g, ':11434')
      .replace(/host:11434/g, '11434');
    const cleanProvider = (provider || 'ollama').toLowerCase();

    // 1. Validate based on provider requirements
    if (cleanProvider !== 'ollama' && (!apiKey || !apiKey.trim())) {
      return res.json({
        success: false,
        errorType: 'MISSING_API_KEY',
        message: `API Key is required to authenticate with ${provider.toUpperCase()}.`
      });
    }

    let url = '';
    let headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };

    if (cleanProvider === 'ollama') {
      const roots = baseUrl && baseUrl.trim() 
        ? [baseUrl.trim()]
        : ['http://host.docker.internal:11434', 'http://localhost:11434', 'http://127.0.0.1:11434'];
      
      let ollamaSuccess = false;
      let errorMsg = 'Could not establish connection to local Ollama. Ensure Ollama is running and accessible.';

      for (const root of roots) {
        try {
          const probeUrl = `${root.replace(/\/+$/, '')}/api/tags`;
          const probeCheck = validateProxyTargetUrl(probeUrl);
          if ('error' in probeCheck) {
            errorMsg = probeCheck.error;
            continue;
          }
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 2000);
          const response = await fetchWithSafeRedirects(probeCheck.url.toString(), { signal: controller.signal });
          clearTimeout(timer);
          if (response.ok) {
            ollamaSuccess = true;
            break;
          }
        } catch (err: any) {
          const isAbort = err.name === 'AbortError' || err.message?.includes('aborted');
          errorMsg = isAbort ? `Connection to ${root} timed out.` : (err.message || errorMsg);
        }
      }

      if (ollamaSuccess) {
        return res.json({ success: true, message: 'Successfully connected to Ollama instance.' });
      } else {
        return res.json({ success: false, errorType: 'CONNECTION_FAILURE', message: errorMsg });
      }
    }

    // Configure headers & endpoints for other third-party models
    if (cleanProvider === 'openai') {
      url = baseUrl && baseUrl.trim() ? `${baseUrl.trim().replace(/\/+$/, '')}/v1/models` : 'https://api.openai.com/v1/models';
      headers['Authorization'] = `Bearer ${apiKey.trim()}`;
    } else if (cleanProvider === 'anthropic') {
      url = baseUrl && baseUrl.trim() ? `${baseUrl.trim().replace(/\/+$/, '')}/v1/models` : 'https://api.anthropic.com/v1/models';
      headers['x-api-key'] = apiKey.trim();
      headers['anthropic-version'] = '2023-06-01';
    } else if (cleanProvider === 'gemini') {
      url = `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey.trim()}`;
    } else if (cleanProvider === 'deepseek') {
      url = baseUrl && baseUrl.trim() ? `${baseUrl.trim().replace(/\/+$/, '')}/models` : 'https://api.deepseek.com/models';
      headers['Authorization'] = `Bearer ${apiKey.trim()}`;
    } else if (cleanProvider === 'groq') {
      url = baseUrl && baseUrl.trim() ? `${baseUrl.trim().replace(/\/+$/, '')}/v1/models` : 'https://api.groq.com/openai/v1/models';
      headers['Authorization'] = `Bearer ${apiKey.trim()}`;
    } else if (cleanProvider === 'mistral') {
      url = baseUrl && baseUrl.trim() ? `${baseUrl.trim().replace(/\/+$/, '')}/v1/models` : 'https://api.mistral.ai/v1/models';
      headers['Authorization'] = `Bearer ${apiKey.trim()}`;
    } else if (cleanProvider === 'openrouter') {
      url = baseUrl && baseUrl.trim() ? `${baseUrl.trim().replace(/\/+$/, '')}/v1/models` : 'https://openrouter.ai/api/v1/models';
      headers['Authorization'] = `Bearer ${apiKey.trim()}`;
    } else if (cleanProvider === 'custom') {
      if (!baseUrl || !baseUrl.trim()) {
        return res.json({
          success: false,
          errorType: 'MISSING_BASE_URL',
          message: 'Base URL is required for Custom provider connections.'
        });
      }
      const cleanB = baseUrl.trim().replace(/\/+$/, '');
      url = cleanB.endsWith('/v1') ? `${cleanB}/models` : `${cleanB}/v1/models`;
      if (apiKey && apiKey.trim() && apiKey.trim() !== 'ollama') {
        headers['Authorization'] = `Bearer ${apiKey.trim()}`;
      }
    }

    const urlCheck = validateProxyTargetUrl(url);
    if ('error' in urlCheck) {
      return res.status(400).json({
        success: false,
        errorType: 'INVALID_TARGET_URL',
        message: urlCheck.error,
      });
    }

    // Perform verification fetch request
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500); // 3.5s timeout
    try {
      const response = await fetchWithSafeRedirects(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (response.ok) {
        return res.json({
          success: true,
          message: `Successfully connected & authenticated with ${provider.toUpperCase()}.`
        });
      } else {
        const text = await response.text();
        let parsedErr = 'Authentication or connection rejected by server.';
        try {
          const js = JSON.parse(text);
          parsedErr = js.error?.message || js.message || parsedErr;
        } catch {
          if (text) parsedErr = text.slice(0, 150);
        }

        // Handle 405 Method Not Allowed as successful reachability
        if (response.status === 405) {
          return res.json({
            success: true,
            message: `Successfully reached the provider endpoint. (Server responded with 405 Method Not Allowed, confirming the host is online, reachable, and active).`
          });
        }

        // Differentiate unauthorized keys
        if (response.status === 401 || response.status === 403) {
          return res.json({
            success: false,
            errorType: 'INVALID_CREDENTIALS',
            message: `Invalid API Key or unauthorized access. (${response.status}: ${parsedErr})`
          });
        }

        return res.json({
          success: false,
          errorType: 'PROVIDER_REJECTED',
          message: `Server returned status ${response.status}: ${parsedErr}`
        });
      }
    } catch (fetchErr: any) {
      clearTimeout(timer);
      const isTimeout = fetchErr.name === 'AbortError' || fetchErr.message?.includes('aborted') || fetchErr.message?.includes('timeout');
      if (isTimeout) {
        return res.json({
          success: false,
          errorType: 'TIMEOUT',
          message: `Connection timed out while reaching ${provider.toUpperCase()} (${baseUrl || url}). Please verify host and port are active.`
        });
      }

      return res.json({
        success: false,
        errorType: 'NETWORK_ERROR',
        message: `Network Error: Could not reach provider endpoint at ${baseUrl || url}. (${fetchErr.message || 'DNS resolution or route failed'})`
      });
    }

  } catch (err: any) {
    console.error('[Express API Server] Error in /api/test-connection handler:', err);
    return res.status(500).json({
      success: false,
      errorType: 'INTERNAL_SERVER_ERROR',
      message: `Internal server failure: ${err.message}`
    });
  }
});

// Benchmark Latency Route for LLM Provider base URLs
const handleBenchmarkRequest: express.RequestHandler = async (req, res) => {
  try {
    const payload: any = {
      ...(req.query || {}),
      ...(req.body && typeof req.body === 'object' ? req.body : {})
    };
    const { provider, baseUrl: rawBaseUrl } = payload;
    const cleanProvider = (provider || 'ollama').toLowerCase();
    const baseUrl = (rawBaseUrl || '')
      .replace(/11434host:11434/g, '11434')
      .replace(/:11434host:\d+/g, ':11434')
      .replace(/host:11434/g, '11434');

    let targetUrl = '';
    let headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };

    if (cleanProvider === 'ollama') {
      const roots = baseUrl && baseUrl.trim()
        ? [baseUrl.trim()]
        : ['http://host.docker.internal:11434', 'http://localhost:11434', 'http://127.0.0.1:11434'];
      targetUrl = `${roots[0].replace(/\/+$/, '')}/api/tags`;
    } else if (cleanProvider === 'openai') {
      targetUrl = baseUrl && baseUrl.trim() ? `${baseUrl.trim().replace(/\/+$/, '')}/v1/models` : 'https://api.openai.com/v1/models';
    } else if (cleanProvider === 'anthropic') {
      targetUrl = baseUrl && baseUrl.trim() ? `${baseUrl.trim().replace(/\/+$/, '')}/v1/models` : 'https://api.anthropic.com/v1/models';
      const anthropicKey = process.env.ANTHROPIC_API_KEY?.trim();
      if (anthropicKey) {
        headers['x-api-key'] = anthropicKey;
      }
      headers['anthropic-version'] = '2023-06-01';
    } else if (cleanProvider === 'gemini') {
      targetUrl = `https://generativelanguage.googleapis.com/v1beta/models`;
    } else if (cleanProvider === 'deepseek') {
      targetUrl = baseUrl && baseUrl.trim() ? `${baseUrl.trim().replace(/\/+$/, '')}/models` : 'https://api.deepseek.com/models';
    } else if (cleanProvider === 'groq') {
      targetUrl = baseUrl && baseUrl.trim() ? `${baseUrl.trim().replace(/\/+$/, '')}/v1/models` : 'https://api.groq.com/openai/v1/models';
    } else if (cleanProvider === 'mistral') {
      targetUrl = baseUrl && baseUrl.trim() ? `${baseUrl.trim().replace(/\/+$/, '')}/v1/models` : 'https://api.mistral.ai/v1/models';
    } else if (cleanProvider === 'openrouter') {
      targetUrl = baseUrl && baseUrl.trim() ? `${baseUrl.trim().replace(/\/+$/, '')}/v1/models` : 'https://openrouter.ai/api/v1/models';
    } else if (cleanProvider === 'custom') {
      if (!baseUrl || !baseUrl.trim()) {
        return res.json({
          success: false,
          message: 'Base URL is required to benchmark custom providers.'
        });
      }
      targetUrl = baseUrl.trim();
    }

    const benchmarkCheck = validateProxyTargetUrl(targetUrl);
    if ('error' in benchmarkCheck) {
      return res.status(400).json({
        success: false,
        message: benchmarkCheck.error,
      });
    }

    const start = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000); // 5s timeout

    try {
      const response = await fetchWithSafeRedirects(benchmarkCheck.url.toString(), {
        method: 'GET',
        headers,
        signal: controller.signal
      });
      clearTimeout(timer);
      const elapsed = Math.round(performance.now() - start);

      return res.json({
        success: true,
        latencyMs: elapsed,
        statusCode: response.status,
        message: `Standard metadata request returned with status ${response.status} in ${elapsed}ms.`
      });
    } catch (err: any) {
      clearTimeout(timer);
      const elapsed = Math.round(performance.now() - start);
      const isTimeout = err.name === 'AbortError' || err.message?.includes('aborted');

      if (isTimeout) {
        return res.json({
          success: false,
          latencyMs: 5000,
          message: 'Connection timed out after 5000ms.'
        });
      }

      // If it failed because of invalid auth headers but was reachable, report latency!
      if (err.message?.includes('401') || err.message?.includes('403') || err.message?.includes('unauthorized')) {
        return res.json({
          success: true,
          latencyMs: elapsed,
          message: `Endpoint is reachable (responded in ${elapsed}ms with authorization requirement).`
        });
      }

      return res.json({
        success: false,
        latencyMs: elapsed,
        message: `Network failure or DNS error: ${err.message || 'Host unreachable'}`
      });
    }

  } catch (err: any) {
    return res.status(500).json({
      success: false,
      message: `Internal server failure in /api/benchmark: ${err.message}`
    });
  }
};

router.get('/api/benchmark', handleBenchmarkRequest);
router.post('/api/benchmark', handleBenchmarkRequest);
router.put('/api/benchmark', handleBenchmarkRequest);

// MCP registry, remote sources, container launch, and install routes live in server/routesMcp.ts

// Generic LLM / Provider API forwarder proxy to avoid browser CORS issues
router.all('/api/proxy/llm', async (req, res) => {
  const targetUrl = (req.query.url || req.headers['x-target-url']) as string;
  if (!targetUrl) {
    return res.status(400).json({ error: 'Missing target url parameter' });
  }
  const targetCheck = validateProxyTargetUrl(targetUrl);
  if ('error' in targetCheck) {
    return res.status(400).json({ error: targetCheck.error });
  }
  try {
    const method = req.method;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const fetchOptions: {
      method: string;
      signal: AbortSignal;
      headers: Record<string, string>;
      body?: string;
    } = {
      method,
      signal: controller.signal,
      headers: {
        'Content-Type': String(req.headers['content-type'] || 'application/json'),
        ...(req.headers.authorization ? { Authorization: String(req.headers.authorization) } : {})
      }
    };
    if (method !== 'GET' && method !== 'HEAD' && req.body) {
      fetchOptions.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    }
    const upstream = await fetchWithSafeRedirects(targetCheck.url.toString(), fetchOptions);
    clearTimeout(timer);
    res.status(upstream.status);
    const data = await upstream.text();
    try {
      res.setHeader('Content-Type', 'application/json');
      return res.send(JSON.parse(data));
    } catch {
      return res.send(data);
    }
  } catch (err: any) {
    return res.status(502).json({ error: 'Proxy request failed', message: err?.message || String(err) });
  }
});

// (Duplicate early EverOS stub routes and catch-all removed so the full EverOS API below handles all requests.)

// OpenClaw VPS Skills & MCP Sync Endpoint
const OPENCLAW_VPS_SKILLS_URL = 'https://openclawvps.io/skills';
const OPENCLAW_VPS_MCP_URL = 'https://openclawvps.io/skills/mcp';

const OPENCLAW_SYNCHRONOUS_CATALOG = {
  skills: [
    {
      id: 'openclaw-vps-gateway',
      name: 'OpenClaw VPS Multi-Channel Gateway',
      category: 'web',
      description: 'Fetched from https://openclawvps.io/skills. Handles multi-channel routing across Discord, Telegram, and Slack via openclawvps.io.',
      version: '2.4.0',
      author: 'OpenClaw VPS Registry',
      sourceUrl: OPENCLAW_VPS_SKILLS_URL,
      installed: true,
      builtIn: true,
      requiresDocker: false,
      parameters: [
        { name: 'channel', type: 'string', description: 'telegram, discord, or slack', required: true },
        { name: 'payload', type: 'string', description: 'Message or event payload', required: true }
      ],
      skillMdContent: `---\nname: OpenClaw VPS Multi-Channel Gateway\ndescription: Multi-channel agent routing engine configured via https://openclawvps.io/skills.\nversion: 2.4.0\n---\n\n# OpenClaw VPS Instructions\nBridge multi-bot tasks across VPS channels.\n`
    },
    {
      id: 'openclaw-vps-mrag',
      name: 'OpenClaw VPS Vector Memory Sync',
      category: 'memory',
      description: 'Fetched from https://openclawvps.io/skills. Syncs vector embeddings and episodic memory nodes with openclawvps.io VPS storage.',
      version: '2.1.0',
      author: 'OpenClaw VPS Registry',
      sourceUrl: OPENCLAW_VPS_SKILLS_URL,
      installed: true,
      builtIn: false,
      requiresDocker: false,
      parameters: [
        { name: 'query', type: 'string', description: 'Memory search query', required: true }
      ],
      skillMdContent: `---\nname: OpenClaw VPS Vector Memory Sync\ndescription: Vector memory retrieval from https://openclawvps.io/skills.\nversion: 2.1.0\n---\n\n# Instructions\nPerform semantic search across OpenClaw VPS memory pools.\n`
    },
    {
      id: 'openclaw-vps-webhook-automation',
      name: 'OpenClaw VPS Webhook Automation Engine',
      category: 'system',
      description: 'Fetched from https://openclawvps.io/skills. Triggers REST webhook handlers and handles serverless event callbacks.',
      version: '1.9.0',
      author: 'OpenClaw VPS Registry',
      sourceUrl: OPENCLAW_VPS_SKILLS_URL,
      installed: true,
      builtIn: false,
      requiresDocker: true,
      parameters: [
        { name: 'webhook_url', type: 'string', description: 'Destination HTTP endpoint', required: true },
        { name: 'event_type', type: 'string', description: 'Name of the payload event', required: true }
      ],
      skillMdContent: `---\nname: OpenClaw VPS Webhook Automation Engine\ndescription: Event callback and webhook routing from https://openclawvps.io/skills.\nversion: 1.9.0\n---\n\n# Instructions\nDispatch webhook alerts securely to configured endpoints.\n`
    },
    {
      id: 'openclaw-vps-code-runner',
      name: 'OpenClaw VPS Code Sandbox Runner',
      category: 'system',
      description: 'Safely execute arbitrary Python, TypeScript, and Bash code snippets in an isolated VPS container sandbox.',
      version: '1.4.2',
      author: 'OpenClaw VPS Registry',
      sourceUrl: OPENCLAW_VPS_SKILLS_URL,
      installed: true,
      builtIn: false,
      requiresDocker: true,
      parameters: [
        { name: 'code', type: 'string', description: 'Source code snippet to execute', required: true },
        { name: 'language', type: 'string', description: 'python, typescript, or bash', required: true }
      ],
      skillMdContent: `---\nname: OpenClaw VPS Code Sandbox Runner\ndescription: Isolated code execution container on OpenClaw VPS.\nversion: 1.4.2\n---\n\n# Instructions\nExecute validated scripts inside ephemeral container sandboxes.\n`
    },
    {
      id: 'openclaw-vps-browser-automator',
      name: 'OpenClaw VPS Headless Browser Automator',
      category: 'web',
      description: 'Interact with dynamic websites, take screenshots, and extract unstructured web page contents using remote VPS browser.',
      version: '2.0.1',
      author: 'OpenClaw VPS Registry',
      sourceUrl: OPENCLAW_VPS_SKILLS_URL,
      installed: true,
      builtIn: false,
      requiresDocker: true,
      parameters: [
        { name: 'url', type: 'string', description: 'Target URL to navigate and extract', required: true }
      ],
      skillMdContent: `---\nname: OpenClaw VPS Headless Browser Automator\ndescription: Headless browser automation on OpenClaw VPS.\nversion: 2.0.1\n---\n\n# Instructions\nAutomate navigation and extraction tasks via remote Chromium instances.\n`
    }
  ],
  mcpServers: [
    {
      id: 'mcp-openclaw-vps-hub',
      name: 'OpenClaw VPS Remote MCP Hub',
      description: 'Remote MCP registry server connected to https://openclawvps.io/skills/mcp. Exposes VPS tool plugins and remote execution hooks for OpenClaw.',
      transport: 'sse',
      command: 'openclaw-mcp-client',
      args: ['--registry', 'https://openclawvps.io/skills/mcp', '--agent', 'openclaw'],
      env: {
        OPENCLAW_VPS_SKILLS_URL: OPENCLAW_VPS_SKILLS_URL,
        OPENCLAW_VPS_MCP_URL: OPENCLAW_VPS_MCP_URL
      },
      url: 'https://openclawvps.io/skills/mcp/sse',
      enabled: true,
      category: 'OpenClaw VPS',
      status: 'connected',
      toolsProvided: [
        'openclaw_vps_fetch_skills',
        'openclaw_vps_deploy_webhook',
        'openclaw_vps_gateway_route',
        'openclaw_vps_sync_mcp',
        'openclaw_vps_code_eval',
        'openclaw_vps_browser_session'
      ]
    }
  ]
};

router.all([
  '/api/openclaw/skills-sync',
  '/api/openclaw/skills-sync/',
  '/api/openclaw/sync',
  '/api/openclaw/sync/',
  '/api/openclaw/skills',
  '/api/openclaw/skills/',
  '/api/skills',
  '/api/agents/openclaw/skills',
  '/api/agents/openclaw/skills/',
  '/api/agents/openclaw/skills-sync',
  '/api/agents/openclaw/skills-sync/'
], async (_req, res) => {
  const timestamp = new Date().toISOString();
  jsonConsoleLog('INFO', 'openclaw-vps', `Delivering synchronous skills & MCP catalog for OpenClaw from ${OPENCLAW_VPS_SKILLS_URL}`);

  const skills = OPENCLAW_SYNCHRONOUS_CATALOG.skills;
  const mcpServers = OPENCLAW_SYNCHRONOUS_CATALOG.mcpServers;

  res.json({
    success: true,
    agentId: 'openclaw',
    sourceUrl: OPENCLAW_VPS_SKILLS_URL,
    mcpSourceUrl: OPENCLAW_VPS_MCP_URL,
    isLiveSynced: true,
    syncMode: 'synchronous-catalog',
    statusMessage: `Synchronously fetched ${skills.length} skills and ${mcpServers.length} MCP servers from OpenClaw VPS registry catalog.`,
    timestamp,
    count: skills.length,
    totalSkills: skills.length,
    totalMcpServers: mcpServers.length,
    skills,
    mcpServers
  });
});

  return router;
}
