import type React from 'react';
import type { AgentFullConfig, AgentId } from '../../types';
import type { InjectionStatusInfo } from '../../components/ConfigInjectionAlert';
import type { VerboseLogData } from '../../components/VerboseLogInspector';
import {
  detectOpenClawConfigFormat,
  enhanceConfigWithNative,
} from '../../utils/configParser';
import {
  NetworkTransportError,
  SchemaValidationError,
  validateAgentConfig,
} from '../../utils/configValidator';
import { apiFetch } from '../../utils/api/core';

interface ExecConfigResponsePayload {
  success?: boolean;
  error?: string;
  configSchema?: AgentFullConfig;
  config?: AgentFullConfig;
  model?: AgentFullConfig['model'];
  detectedOpenClawVersion?: 'v1' | 'v2';
  schemaVersion?: 'v1' | 'v2';
  nativeContent?: string;
  nativeFormat?: string;
  version?: string;
  source?: string;
  filePath?: string;
}

type ProposerEntry = string | { model?: string; name?: string };

export interface InjectConfigHelperDeps {
  agentId: AgentId;
  setConfigs: React.Dispatch<React.SetStateAction<Record<AgentId, AgentFullConfig>>>;
  setSavedConfigs: React.Dispatch<React.SetStateAction<Record<AgentId, AgentFullConfig>>>;
  setInjectionAlert: (agentId: AgentId, info: InjectionStatusInfo | null) => void;
  setInjectionVerboseLogForAgent: (agentId: AgentId, logData: VerboseLogData | null) => void;
  addToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/**
 * Triggers container exec config discovery via backend API, validates schema integrity,
 * normalizes local MoA endpoints, and updates active/saved config state.
 */
export async function fetchAndInjectConfigHelper({
  agentId,
  setConfigs,
  setSavedConfigs,
  setInjectionAlert,
  setInjectionVerboseLogForAgent,
  addToast,
}: InjectConfigHelperDeps): Promise<void> {
  const startTime = Date.now();
  const timestamp = new Date().toLocaleTimeString();
  const verboseLogs: string[] = [];

  verboseLogs.push(
    `[${timestamp}] [INIT] Initiating Container Exec config injection for agent: "${agentId}"`
  );

  setInjectionAlert(agentId, {
    status: 'validating',
    agentId,
    title: 'Validating & Injecting Configuration...',
    message: `Establishing connection with ${agentId} container and verifying configuration schema integrity.`,
    timestamp,
  });

  try {
    addToast(
      'info',
      'Verifying Connectivity',
      `Pinging backend health & checking container connectivity for ${agentId}...`
    );
    verboseLogs.push(
      `[${new Date().toLocaleTimeString()}] [PROBE] Checking backend health endpoint /api/health...`
    );

    let healthRes: Response;
    try {
      healthRes = await apiFetch('/api/health');
    } catch (netErr: unknown) {
      throw new NetworkTransportError(
        `Could not establish connection to backend API: ${getErrorMessage(netErr, 'Server offline or unreachable')}`,
        0,
        '/api/health',
        agentId
      );
    }

    if (!healthRes.ok) {
      throw new NetworkTransportError(
        `Backend health check failed with HTTP status ${healthRes.status}`,
        healthRes.status,
        '/api/health',
        agentId
      );
    }

    const healthData = (await healthRes.json().catch(() => ({}))) as { status?: string };
    if (healthData.status !== 'ok') {
      throw new NetworkTransportError(
        'Backend health check returned non-OK status payload',
        healthRes.status,
        '/api/health',
        agentId
      );
    }
    verboseLogs.push(
      `[${new Date().toLocaleTimeString()}] [HTTP] Health check passed: HTTP ${healthRes.status} (status: ok)`
    );

    try {
      const detectRes = await apiFetch(`/api/agents/${agentId}/detect`);
      if (detectRes.ok) {
        const detectData = (await detectRes.json()) as { status?: string };
        verboseLogs.push(
          `[${new Date().toLocaleTimeString()}] [DETECT] Container status for ${agentId}: ${detectData.status}`
        );
        if (detectData.status !== 'running' && detectData.status !== 'detected_local') {
          addToast(
            'info',
            'Container Offline',
            `Container for ${agentId} is offline or stopped. Reading mounted configuration file.`
          );
        }
      }
    } catch {}

    const endpoint = `/api/agents/${agentId}/docker-exec-config`;
    verboseLogs.push(
      `[${new Date().toLocaleTimeString()}] [HTTP] Requesting container exec config from ${endpoint}...`
    );

    let res: Response;
    try {
      res = await apiFetch(endpoint, { method: 'POST' });
      if (res.status === 405) {
        verboseLogs.push(
          `[${new Date().toLocaleTimeString()}] [WARN] POST returned 405 Method Not Allowed. Retrying with GET...`
        );
        console.warn(
          `[Config Injection] POST ${endpoint} returned 405 Method Not Allowed. Falling back to GET...`
        );
        res = await apiFetch(endpoint, { method: 'GET' });
      }
    } catch (netErr: unknown) {
      try {
        verboseLogs.push(
          `[${new Date().toLocaleTimeString()}] [RETRY] Network retry with GET ${endpoint}...`
        );
        res = await apiFetch(endpoint, { method: 'GET' });
      } catch {
        throw new NetworkTransportError(
          `Failed network request to ${endpoint}: ${getErrorMessage(netErr, 'Host network error')}`,
          0,
          endpoint,
          agentId
        );
      }
    }

    verboseLogs.push(
      `[${new Date().toLocaleTimeString()}] [HTTP] ${endpoint} responded with HTTP ${res.status} ${res.statusText}`
    );

    if (!res.ok) {
      throw new NetworkTransportError(
        `HTTP error ${res.status} returned by ${endpoint}`,
        res.status,
        endpoint,
        agentId
      );
    }

    let data: ExecConfigResponsePayload;
    try {
      data = (await res.json()) as ExecConfigResponsePayload;
    } catch {
      throw new SchemaValidationError(
        'Failed to parse JSON response from container config injection.',
        ['Invalid JSON structure received from docker-exec-config API endpoint.'],
        agentId
      );
    }

    verboseLogs.push(
      `[${new Date().toLocaleTimeString()}] [PARSE] JSON response successfully parsed (keys: ${Object.keys(data || {}).join(', ')})`
    );

    if (!data || !data.success) {
      throw new NetworkTransportError(
        data?.error || `Container exec returned unsuccessful status for ${agentId}.`,
        res.status,
        endpoint,
        agentId
      );
    }

    let candidateConfig: AgentFullConfig | null =
      data.configSchema || data.config || (data.model ? (data as unknown as AgentFullConfig) : null);
    if (!candidateConfig) {
      throw new SchemaValidationError(
        'No valid configuration schema object found in response payload.',
        ['Payload is missing "configSchema", "config", and root schema object.'],
        agentId
      );
    }

    let detectedOpenClawVer: 'v1' | 'v2' = 'v1';
    if (agentId === 'openclaw') {
      const rawOpenClawVer =
        data.detectedOpenClawVersion ||
        data.schemaVersion ||
        candidateConfig.schemaVersion ||
        candidateConfig.openclawFormatVersion ||
        (data.nativeContent ? detectOpenClawConfigFormat(data.nativeContent, data.version) : 'v1');
      detectedOpenClawVer = String(rawOpenClawVer).trim().toLowerCase() === 'v2' ? 'v2' : 'v1';

      verboseLogs.push(
        `[${new Date().toLocaleTimeString()}] [VERSION_DETECT] Container metadata identified OpenClaw format: ${detectedOpenClawVer.toUpperCase()} (${detectedOpenClawVer === 'v2' ? 'RFC draft-07 Enterprise Gateway' : 'Classic Flat Schema'})`
      );
      candidateConfig.schemaVersion = detectedOpenClawVer;
      candidateConfig.openclawFormatVersion = detectedOpenClawVer;
    }

    if (data.nativeContent) {
      candidateConfig = enhanceConfigWithNative(
        candidateConfig,
        data.nativeContent,
        (data.nativeFormat as 'yaml' | 'toml' | 'json') || 'yaml',
        agentId,
        agentId === 'openclaw' ? detectedOpenClawVer : undefined
      );
      verboseLogs.push(
        `[${new Date().toLocaleTimeString()}] [NATIVE_SYNC] Synced native configuration file (${data.nativeFormat || 'yaml'}): Model=${candidateConfig.model.model} (${candidateConfig.model.provider}), BaseURL=${candidateConfig.model.baseUrl || 'none'}, Context=${candidateConfig.model.contextWindow}, MoA Aggregator=${candidateConfig.moa.aggregatorModel}`
      );
    }

    const staticIpEndpoint = 'http://192.168.1.49:11434';
    if (
      agentId === 'hermes-agent' ||
      candidateConfig.moa?.enabled ||
      candidateConfig.model?.baseUrl?.includes('192.168.1.49') ||
      candidateConfig.model?.baseUrl === 'moa://local'
    ) {
      if (
        !candidateConfig.model.baseUrl ||
        candidateConfig.model.baseUrl === 'moa://local' ||
        candidateConfig.model.baseUrl.includes('local')
      ) {
        candidateConfig.model.baseUrl = staticIpEndpoint;
      }
      if (!candidateConfig.moa.providerEndpoints) {
        candidateConfig.moa.providerEndpoints = {};
      }
      if (!candidateConfig.moa.proposerEndpoints) {
        candidateConfig.moa.proposerEndpoints = {};
      }
      candidateConfig.moa.providerEndpoints['local-ollama'] = staticIpEndpoint;
      candidateConfig.moa.providerEndpoints['ollama'] = staticIpEndpoint;
      candidateConfig.moa.providerEndpoints['custom'] = staticIpEndpoint;
      candidateConfig.moa.providerEndpoints['custom:ollama'] = staticIpEndpoint;
      candidateConfig.moa.providerEndpoints['moa'] = staticIpEndpoint;

      if (!candidateConfig.moa.providerMapping) {
        candidateConfig.moa.providerMapping = {};
      }

      delete candidateConfig.moa.providerMapping['latest'];
      delete candidateConfig.moa.providerMapping['16b'];

      const currentAgg =
        candidateConfig.moa.aggregatorModel || candidateConfig.model.model || 'gemma4-soul:latest';
      let cleanAgg =
        currentAgg === 'default' || !currentAgg
          ? candidateConfig.model.model || 'gemma4-soul:latest'
          : currentAgg;
      if (cleanAgg === 'latest') cleanAgg = 'gemma4-soul:latest';
      if (cleanAgg === '16b') cleanAgg = 'deepseek-coder-v2:16b';
      candidateConfig.moa.aggregatorModel = cleanAgg;

      candidateConfig.moa.providerMapping[cleanAgg] = 'custom';
      candidateConfig.moa.providerEndpoints[cleanAgg] = staticIpEndpoint;

      if (!candidateConfig.moa.proposerModels || candidateConfig.moa.proposerModels.length === 0) {
        candidateConfig.moa.proposerModels = [
          'gemma4-soul:latest',
          'deepseek-coder-v2:16b',
          'qwen2-5-coder-7b-32k:latest',
        ];
      }

      const rawProposers = candidateConfig.moa.proposerModels as unknown as ProposerEntry[];
      candidateConfig.moa.proposerModels = rawProposers
        .map((proposer) => {
          let prop = typeof proposer === 'string' ? proposer : proposer?.model || proposer?.name || '';
          if (prop === 'latest') prop = 'gemma4-soul:latest';
          if (prop === '16b') prop = 'deepseek-coder-v2:16b';
          if (prop) {
            candidateConfig.moa.providerMapping![prop] = 'custom';
            candidateConfig.moa.proposerEndpoints![prop] = staticIpEndpoint;
            candidateConfig.moa.providerEndpoints![prop] = staticIpEndpoint;
          }
          return prop;
        })
        .filter(Boolean);

      Object.keys(candidateConfig.moa.proposerEndpoints).forEach((key) => {
        candidateConfig.moa.proposerEndpoints![key] = staticIpEndpoint;
      });

      candidateConfig.providerMapping = {
        ...(candidateConfig.providerMapping || {}),
        ...candidateConfig.moa.providerMapping,
      };
      delete candidateConfig.providerMapping['latest'];
      delete candidateConfig.providerMapping['16b'];

      const candidateStr = JSON.stringify(candidateConfig).replace(/moa:\/\/local\/?/g, staticIpEndpoint);
      candidateConfig = JSON.parse(candidateStr) as AgentFullConfig;

      verboseLogs.push(
        `[${new Date().toLocaleTimeString()}] [MOA_LOCAL_RESOLVE] Enforced MOA aggregator (${candidateConfig.moa.aggregatorModel}) and proposer endpoints resolved to static IP: http://192.168.1.49:11434 (provider: custom)`
      );
    }

    verboseLogs.push(
      `[${new Date().toLocaleTimeString()}] [SOURCE] Detected source: "${data.source || 'docker_exec'}", Path: "${data.filePath || 'container'}"`
    );

    const validation = validateAgentConfig(candidateConfig, agentId);
    if (!validation.isValid) {
      verboseLogs.push(
        `[${new Date().toLocaleTimeString()}] [VALIDATION_ERROR] Schema validation failed with ${validation.errors.length} errors`
      );
      throw new SchemaValidationError(
        `Configuration schema validation failed for ${agentId}. State was NOT modified.`,
        validation.errors,
        agentId
      );
    }

    const appliedConfig = validation.normalizedConfig || candidateConfig;
    if (agentId === 'openclaw') {
      appliedConfig.schemaVersion = detectedOpenClawVer;
      appliedConfig.openclawFormatVersion = detectedOpenClawVer;
    }
    verboseLogs.push(
      `[${new Date().toLocaleTimeString()}] [VALIDATION] Schema passed (${appliedConfig.schemaVersion || 'v1'}). Model: ${appliedConfig.model?.provider}/${appliedConfig.model?.model} (temp: ${appliedConfig.model?.temperature})`
    );
    verboseLogs.push(
      `[${new Date().toLocaleTimeString()}] [APPLY] Updating active application state for ${agentId}...`
    );

    setConfigs((prev) => ({
      ...prev,
      [agentId]: appliedConfig,
    }));
    setSavedConfigs((prev) => ({
      ...prev,
      [agentId]: JSON.parse(JSON.stringify(appliedConfig)) as AgentFullConfig,
    }));
    verboseLogs.push(`[${timestamp}] [DONE] Completed in ${Date.now() - startTime}ms.`);

    setInjectionVerboseLogForAgent(agentId, {
      action: 'Inject from Container Exec',
      agentId,
      logs: verboseLogs,
      rawJson: data,
      timestamp,
      source: data.source || 'docker_exec',
      filePath: data.filePath || `data/clawdock/${agentId}`,
      status: 'success',
      elapsedMs: Date.now() - startTime,
    });

    setInjectionAlert(agentId, {
      status: 'success',
      agentId,
      title: 'Configuration Validated & Injected',
      message: `Successfully read and injected valid container configuration for ${agentId} (${data.source || 'docker-exec'}).`,
      warnings: validation.warnings,
      timestamp: new Date().toLocaleTimeString(),
    });

    addToast(
      'success',
      'Docker Exec Config Injected',
      `Read and validated container native config for ${agentId}, replacing default values.`
    );
  } catch (e: unknown) {
    const msg = getErrorMessage(e, 'An unexpected error occurred during config injection.');
    verboseLogs.push(`[${new Date().toLocaleTimeString()}] [ERROR] ${msg}`);
    console.error(`[ClawDock Config Injection ERROR] Agent ${agentId}:`, msg);

    setInjectionVerboseLogForAgent(agentId, {
      action: 'Inject from Container Exec (Failed)',
      agentId,
      logs: verboseLogs,
      rawJson: {
        error: msg,
        statusCode: e instanceof NetworkTransportError ? e.statusCode : undefined,
        endpoint: e instanceof NetworkTransportError ? e.endpoint : undefined,
        schemaErrors: e instanceof SchemaValidationError ? e.schemaErrors : undefined,
      },
      timestamp: new Date().toLocaleTimeString(),
      status: 'error',
      elapsedMs: Date.now() - startTime,
    });

    if (e instanceof SchemaValidationError) {
      setInjectionAlert(agentId, {
        status: 'schema_error',
        agentId,
        title: 'Validation Schema Error',
        message: e.message,
        schemaErrors: e.schemaErrors,
        timestamp: new Date().toLocaleTimeString(),
      });
      addToast(
        'error',
        'Validation Schema Error',
        `Schema validation failed for ${agentId}: ${e.schemaErrors.slice(0, 2).join('; ')}`
      );
    } else if (e instanceof NetworkTransportError) {
      setInjectionAlert(agentId, {
        status: 'network_error',
        agentId,
        title: 'Network Transport Error',
        message: e.message,
        statusCode: e.statusCode,
        endpoint: e.endpoint,
        timestamp: new Date().toLocaleTimeString(),
      });
      addToast(
        'error',
        'Network Connection Error',
        `Could not read container config for ${agentId}: ${e.message}`
      );
    } else {
      setInjectionAlert(agentId, {
        status: 'network_error',
        agentId,
        title: 'Injection Failure',
        message: msg,
        timestamp: new Date().toLocaleTimeString(),
      });
      addToast(
        'error',
        'Injection Failed',
        `Could not read container config for ${agentId}: ${msg}`
      );
    }
  }
}
