import { useRef, useState } from 'react';
import type React from 'react';
import * as YAML from 'js-yaml';
import type {
  AgentFullConfig,
  AgentId,
  AgentInfo,
  LastKnownGoodConfigSnapshot,
} from '../types';
import { DEFAULT_CONFIGS, DEFAULT_NATIVE_FILES } from '../data/defaults';
import type { MainTab } from '../config/navigation';
import type { SaveConfirmationState } from '../components/AuthorizeContainerModal';
import type { InjectionStatusInfo } from '../components/ConfigInjectionAlert';
import type { VerboseLogData } from '../components/VerboseLogInspector';
import {
  commitState,
  getApiAuthHeaders,
  getLocalPersistence,
  restartAgentContainer,
  saveLocalLastKnownGoodConfig,
  saveLocalPersistence,
} from '../utils/apiBridge';
import {
  evaluateSaveReview,
  getLatestConfigSnapshot,
  saveConfigSnapshot,
  unwrapConfigSnapshot,
} from '../utils/configDiff';
import {
  detectOpenClawConfigFormat,
  enhanceConfigWithNative,
  generateHermesYaml,
  generateOpenClawJson,
  generatePicoClawJson,
  generateZeroClawToml,
  sanitizeConfigString,
  sanitizeOpenClawNativeObject,
  sanitizePicoClawNativeObject,
} from '../utils/configParser';
import {
  NetworkTransportError,
  SchemaValidationError,
  validateAgentConfig,
} from '../utils/configValidator';
import { validateModelAgainstCatalog } from '../utils/modelValidation';

export interface UseConfigPersistenceDeps {
  selectedAgentId: AgentId;
  currentAgent: AgentInfo;
  currentConfig: AgentFullConfig;
  configs: Record<AgentId, AgentFullConfig>;
  lastKnownGoodConfigs: Record<AgentId, LastKnownGoodConfigSnapshot>;
  switchAfterSaveRef: React.MutableRefObject<{ targetAgentId: AgentId; targetTab?: MainTab } | null>;
  setConfigs: React.Dispatch<React.SetStateAction<Record<AgentId, AgentFullConfig>>>;
  setSavedConfigs: React.Dispatch<React.SetStateAction<Record<AgentId, AgentFullConfig>>>;
  setAgents: React.Dispatch<React.SetStateAction<AgentInfo[]>>;
  setContainerLogs: React.Dispatch<React.SetStateAction<string[]>>;
  setSelectedAgentId: React.Dispatch<React.SetStateAction<AgentId>>;
  setCurrentTab: React.Dispatch<React.SetStateAction<MainTab>>;
  setLastKnownGoodConfigs: React.Dispatch<React.SetStateAction<Record<AgentId, LastKnownGoodConfigSnapshot>>>;
  setCheckpointHistoryMap: React.Dispatch<React.SetStateAction<Record<AgentId, LastKnownGoodConfigSnapshot[]>>>;
  setInjectionAlertsMap: React.Dispatch<React.SetStateAction<Partial<Record<AgentId, InjectionStatusInfo>>>>;
  setInjectionAlert: (agentId: AgentId, info: InjectionStatusInfo | null) => void;
  setInjectionVerboseLogForAgent: (agentId: AgentId, logData: VerboseLogData | null) => void;
  updateAgentConfigWithHistory: (agentId: AgentId, nextCfg: AgentFullConfig) => void;
  logPersistenceStateForGatewayWrite: (contextLabel: string, expectedGateway?: any) => Promise<void>;
  addToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export function useConfigPersistence({
  selectedAgentId,
  currentAgent,
  currentConfig,
  configs,
  lastKnownGoodConfigs,
  switchAfterSaveRef,
  setConfigs,
  setSavedConfigs,
  setAgents,
  setContainerLogs,
  setSelectedAgentId,
  setCurrentTab,
  setLastKnownGoodConfigs,
  setCheckpointHistoryMap,
  setInjectionAlertsMap,
  setInjectionAlert,
  setInjectionVerboseLogForAgent,
  updateAgentConfigWithHistory,
  logPersistenceStateForGatewayWrite,
  addToast,
}: UseConfigPersistenceDeps) {
  const [isSavingConfig, setIsSavingConfig] = useState(false);
  const [saveConfirmationState, setSaveConfirmationState] =
    useState<SaveConfirmationState | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<{
    status: 'testing' | 'connected' | 'error' | 'disconnected' | string;
    message: string;
  } | null>({
    status: 'disconnected',
    message: 'Not initialized',
  });

  // Trigger docker exec command via backend to read config file and inject into state
  const fetchAndInjectConfig = async (agentId: AgentId) => {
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
        healthRes = await fetch('/api/health');
      } catch (netErr: any) {
        throw new NetworkTransportError(
          `Could not establish connection to backend API: ${netErr.message || 'Server offline or unreachable'}`,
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

      const healthData = await healthRes.json().catch(() => ({}));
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
        const detectRes = await fetch(`/api/agents/${agentId}/detect`);
        if (detectRes.ok) {
          const detectData = await detectRes.json();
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
        res = await fetch(endpoint, { method: 'POST' });
        if (res.status === 405) {
          verboseLogs.push(
            `[${new Date().toLocaleTimeString()}] [WARN] POST returned 405 Method Not Allowed. Retrying with GET...`
          );
          console.warn(
            `[Config Injection] POST ${endpoint} returned 405 Method Not Allowed. Falling back to GET...`
          );
          res = await fetch(endpoint, { method: 'GET' });
        }
      } catch (netErr: any) {
        try {
          verboseLogs.push(
            `[${new Date().toLocaleTimeString()}] [RETRY] Network retry with GET ${endpoint}...`
          );
          res = await fetch(endpoint, { method: 'GET' });
        } catch {
          throw new NetworkTransportError(
            `Failed network request to ${endpoint}: ${netErr.message || 'Host network error'}`,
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

      let data: any;
      try {
        data = await res.json();
      } catch {
        throw new SchemaValidationError(
          'Failed to parse JSON response from container config injection.',
          ['Invalid JSON structure received from docker-exec-config API endpoint.'],
          agentId
        );
      }

      verboseLogs.push(
        `[${new Date().toLocaleTimeString()}] [PARSE] JSON response successfully parsed (keys: ${Object.keys(data).join(', ')})`
      );

      if (!data || !data.success) {
        throw new NetworkTransportError(
          data?.error || `Container exec returned unsuccessful status for ${agentId}.`,
          res.status,
          endpoint,
          agentId
        );
      }

      let candidateConfig = data.configSchema || data.config || (data.model ? data : null);
      if (!candidateConfig) {
        throw new SchemaValidationError(
          'No valid configuration schema object found in response payload.',
          ['Payload is missing "configSchema", "config", and root schema object.'],
          agentId
        );
      }

      let detectedOpenClawVer: 'v1' | 'v2' = 'v1';
      if (agentId === 'openclaw') {
        detectedOpenClawVer =
          data.detectedOpenClawVersion ||
          data.schemaVersion ||
          candidateConfig.schemaVersion ||
          candidateConfig.openclawFormatVersion ||
          (data.nativeContent ? detectOpenClawConfigFormat(data.nativeContent, data.version) : 'v1');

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
          data.nativeFormat || 'yaml',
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

        candidateConfig.moa.proposerModels = candidateConfig.moa.proposerModels
          .map((proposer: any) => {
            let prop =
              typeof proposer === 'string' ? proposer : proposer?.model || proposer?.name;
            if (prop === 'latest') prop = 'gemma4-soul:latest';
            if (prop === '16b') prop = 'deepseek-coder-v2:16b';
            if (prop) {
              candidateConfig.moa.providerMapping[prop] = 'custom';
              candidateConfig.moa.proposerEndpoints[prop] = staticIpEndpoint;
              candidateConfig.moa.providerEndpoints[prop] = staticIpEndpoint;
            }
            return prop;
          })
          .filter(Boolean);

        Object.keys(candidateConfig.moa.proposerEndpoints).forEach((key) => {
          candidateConfig.moa.proposerEndpoints[key] = staticIpEndpoint;
        });

        candidateConfig.providerMapping = {
          ...(candidateConfig.providerMapping || {}),
          ...candidateConfig.moa.providerMapping,
        };
        delete candidateConfig.providerMapping['latest'];
        delete candidateConfig.providerMapping['16b'];

        let candidateStr = JSON.stringify(candidateConfig);
        candidateStr = candidateStr.replace(/moa:\/\/local\/?/g, staticIpEndpoint);
        candidateConfig = JSON.parse(candidateStr);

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
        [agentId]: JSON.parse(JSON.stringify(appliedConfig)),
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
    } catch (e: any) {
      verboseLogs.push(`[${new Date().toLocaleTimeString()}] [ERROR] ${e.message}`);

      console.error(`[ClawDock Config Injection ERROR] Agent ${agentId}:`, e?.message || e);

      setInjectionVerboseLogForAgent(agentId, {
        action: 'Inject from Container Exec (Failed)',
        agentId,
        logs: verboseLogs,
        rawJson: {
          error: e.message,
          statusCode: e.statusCode,
          endpoint: e.endpoint,
          schemaErrors: e.schemaErrors,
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
          message: e.message || 'An unexpected error occurred during config injection.',
          timestamp: new Date().toLocaleTimeString(),
        });
        addToast(
          'error',
          'Injection Failed',
          `Could not read container config for ${agentId}: ${e.message || 'Network error'}`
        );
      }
    }
  };

  const handleTestConnection = async (provider?: string, apiKey?: string, baseUrl?: string) => {
    const activeProvider = provider || currentConfig.model.provider;
    const activeApiKey = apiKey !== undefined ? apiKey : currentConfig.model.apiKey || '';
    const activeBaseUrl = baseUrl !== undefined ? baseUrl : currentConfig.model.baseUrl || '';
    setConnectionStatus({
      status: 'testing',
      message: `Testing connection to ${activeProvider.toUpperCase()}...`,
    });

    try {
      const res = await fetch('/api/test-conn-v2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: activeProvider, apiKey: activeApiKey, baseUrl: activeBaseUrl }),
      });
      const data = await res.json();
      if (data.success) {
        setConnectionStatus({
          status: 'connected',
          message: data.message || `Successfully connected to ${activeProvider.toUpperCase()}`,
        });
        addToast(
          'success',
          'Connection Test Passed',
          `Successfully connected to ${activeProvider.toUpperCase()}`
        );
        return { success: true, message: data.message || 'Connected successfully' };
      } else {
        setConnectionStatus({
          status: 'error',
          message: data.error || 'Could not connect to model endpoint',
        });
        addToast('error', 'Connection Test Failed', data.error || 'Could not connect to model endpoint');
        return { success: false, error: data.error || 'Connection failed' };
      }
    } catch (err: any) {
      setConnectionStatus({
        status: 'error',
        message: err.message || 'Network error during connection test',
      });
      addToast(
        'error',
        'Connection Test Error',
        err.message || 'Network error during connection test'
      );
      return { success: false, error: err.message };
    }
  };

  const handleSaveConfig = async (
    restartContainer: boolean = true,
    manualNativeContent?: string,
    skipConfirm: boolean = false,
    webhookNotificationsOverride?: boolean
  ) => {
    const savedLkgc = lastKnownGoodConfigs[selectedAgentId];
    const baselineConfig =
      unwrapConfigSnapshot(savedLkgc) ||
      getLatestConfigSnapshot(selectedAgentId)?.config ||
      DEFAULT_CONFIGS[selectedAgentId];

    if (!skipConfirm) {
      let isRunning = currentAgent.status === 'running';
      let containerId = currentAgent.containerId;
      if (restartContainer) {
        try {
          const detectRes = await fetch(`/api/agents/${selectedAgentId}/detect`);
          if (detectRes.ok) {
            const detectData = await detectRes.json();
            if (detectData && typeof detectData.status === 'string') {
              isRunning = detectData.status === 'running';
              containerId = detectData.containerId || containerId;
            }
          }
        } catch (err) {
          console.warn('[handleSaveConfig] Detect check error:', err);
        }
      }

      const review = evaluateSaveReview({
        agentId: selectedAgentId,
        nextConfig: currentConfig,
        baselineConfig,
        manualNativeContent,
        baselineNativeContent: savedLkgc?.nativeContent,
        isContainerRunning: isRunning,
        restartContainer,
      });

      if (review.shouldPrompt) {
        setSaveConfirmationState({
          isOpen: true,
          restartContainer,
          isContainerRunning: isRunning,
          reviewReason: review.reason,
          manualNativeContent,
          agentId: selectedAgentId,
          agentName: currentAgent.name,
          model: currentConfig.model?.model || 'default',
          provider: currentConfig.model?.provider || 'default',
          containerId,
          webhookNotificationsEnabled: currentConfig.channels?.webhook?.enabled ?? true,
          preflightReport: review.preflightReport,
          configDiff: review.configDiff,
        });
        return;
      }
    }

    if (baselineConfig) {
      saveConfigSnapshot(selectedAgentId, baselineConfig, 'Pre-save snapshot');
    }

    setIsSavingConfig(true);

    const STATIC_OLLAMA_ENDPOINT = 'http://192.168.1.49:11434';

    const sanitize = (url: string | undefined, provider: string) => {
      if (!url || !url.trim()) {
        if (provider === 'ollama' || provider === 'custom') {
          return STATIC_OLLAMA_ENDPOINT;
        }
        return '';
      }
      let clean = sanitizeConfigString(url.trim());
      if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
        clean = 'http://' + clean;
      }
      return clean;
    };

    const sanitizeJsonEndpoints = (raw: string): string => {
      let result = sanitizeConfigString(raw);
      result = result.replace(/moa:\/\/local(?::\d+)?(?=\/|"|\s|$)/g, STATIC_OLLAMA_ENDPOINT);
      result = result.replace(/http:\/\/local(?::\d+)?(?=\/|"|\s|$)/g, STATIC_OLLAMA_ENDPOINT);
      return result;
    };

    currentConfig.model.baseUrl = sanitize(currentConfig.model.baseUrl, currentConfig.model.provider);
    if (currentConfig.fallback) {
      currentConfig.fallback.baseUrl = sanitize(
        currentConfig.fallback.baseUrl,
        currentConfig.fallback.provider
      );
    }

    try {
      if (!currentConfig.model || !currentConfig.model.model || currentConfig.model.model.trim() === '') {
        addToast(
          'error',
          'Invalid Model Configuration',
          'Model identifier cannot be empty. Please select or enter a valid model name (e.g. gemma4-soul:latest).'
        );
        setIsSavingConfig(false);
        return;
      }

      try {
        const timeoutPromise = new Promise<{ isValid: true; message: string }>((resolve) =>
          setTimeout(() => resolve({ isValid: true, message: 'Validation check timed out' }), 2500)
        );
        const modelValidation = await Promise.race([
          validateModelAgainstCatalog(
            currentConfig.model.model,
            currentConfig.model.baseUrl,
            currentConfig.model.provider
          ),
          timeoutPromise,
        ]);
        if (!modelValidation.isValid) {
          console.info('[handleSaveConfig] Model catalog advisory:', modelValidation.message);
        }
      } catch (valErr) {
        console.warn('[handleSaveConfig] Model catalog validation advisory warning:', valErr);
      }

      let containerIsRunning = true;
      let detectData: any = null;
      if (restartContainer) {
        try {
          const detectRes = await fetch(`/api/agents/${selectedAgentId}/detect`);
          if (detectRes.ok) {
            detectData = await detectRes.json();
            containerIsRunning = detectData.status === 'running';
          }
        } catch (err: any) {
          console.warn('[handleSaveConfig] Container pre-save detect check warning:', err);
        }

        if (!containerIsRunning) {
          console.info(
            `[handleSaveConfig] Container ${selectedAgentId} is offline; configuration will be written to disk/persistence without container CLI execution.`
          );
        } else {
          setInjectionAlertsMap((prev) => ({
            ...prev,
            [selectedAgentId]: {
              status: 'executing',
              agentId: selectedAgentId,
              title: `Executing 'Save to Agent' on ${currentAgent.name}`,
              message:
                selectedAgentId === 'hermes-agent'
                  ? `Injecting configuration and executing 'hermes config set' commands via docker exec...`
                  : `Writing ${DEFAULT_NATIVE_FILES[selectedAgentId]?.fileName || 'configuration'} and restarting ${currentAgent.name}...`,
              isExecuting: true,
              lastCommand:
                selectedAgentId === 'hermes-agent'
                  ? `docker exec ${detectData?.containerId || selectedAgentId} hermes config set model "${currentConfig.model.model}" && hermes config set provider "${currentConfig.model.provider}"`
                  : `docker restart -t 5 ${detectData?.containerName || detectData?.containerId || selectedAgentId}`,
              timestamp: new Date().toLocaleTimeString(),
            },
          }));
        }
      }

      const isLocalOrCustom =
        currentConfig.model.provider === 'ollama' || currentConfig.model.provider === 'custom';
      const existingWebhook = currentConfig.channels?.webhook || {
        enabled: true,
        port: 8080,
        authToken: '',
        corsOrigin: '*',
      };
      let normalizedConfig = {
        ...currentConfig,
        ...(typeof webhookNotificationsOverride === 'boolean'
          ? {
              channels: {
                ...currentConfig.channels,
                webhook: {
                  ...existingWebhook,
                  enabled: webhookNotificationsOverride,
                },
              },
            }
          : {}),
        model: {
          ...currentConfig.model,
          baseUrl: currentConfig.model.baseUrl || (isLocalOrCustom ? STATIC_OLLAMA_ENDPOINT : ''),
        },
        fallback: currentConfig.fallback || {
          enabled: false,
          strategy: 'on_offline',
        },
        moa: {
          enabled: Boolean(currentConfig.moa?.enabled),
          proposerModels: currentConfig.moa?.proposerModels || [],
          aggregatorModel: currentConfig.moa?.aggregatorModel || '',
          rounds: currentConfig.moa?.rounds ?? 1,
          temperatureSpread: currentConfig.moa?.temperatureSpread ?? 0.2,
          consensusThreshold: currentConfig.moa?.consensusThreshold ?? 0.7,
          ...currentConfig.moa,
          proposerEndpoints: { ...(currentConfig.moa?.proposerEndpoints || {}) },
          providerEndpoints: { ...(currentConfig.moa?.providerEndpoints || {}) },
          providerMapping: { ...(currentConfig.moa?.providerMapping || {}) },
        },
      };

      if (!normalizedConfig.moa.proposerEndpoints) {
        normalizedConfig.moa.proposerEndpoints = {};
      }
      if (!normalizedConfig.moa.providerEndpoints) {
        normalizedConfig.moa.providerEndpoints = {};
      }
      if (!normalizedConfig.moa.providerMapping) {
        normalizedConfig.moa.providerMapping = {};
      }

      normalizedConfig.moa.providerEndpoints['local-ollama'] = STATIC_OLLAMA_ENDPOINT;
      normalizedConfig.moa.providerEndpoints['ollama'] = STATIC_OLLAMA_ENDPOINT;
      normalizedConfig.moa.providerEndpoints['custom'] = STATIC_OLLAMA_ENDPOINT;

      const currentAgg =
        normalizedConfig.moa.aggregatorModel || normalizedConfig.model.model || 'gemma4-soul:latest';
      let cleanAgg =
        typeof currentAgg === 'string' && currentAgg !== 'default' && currentAgg
          ? currentAgg
          : typeof currentAgg === 'object' && (currentAgg as any).model
            ? (currentAgg as any).model
            : normalizedConfig.model.model || 'gemma4-soul:latest';
      if (cleanAgg === 'latest') cleanAgg = 'gemma4-soul:latest';
      if (cleanAgg === '16b') cleanAgg = 'deepseek-coder-v2:16b';
      normalizedConfig.moa.aggregatorModel = cleanAgg;

      const aggProv =
        normalizedConfig.model.provider ||
        (cleanAgg.includes('claude') ? 'anthropic' : cleanAgg.includes('gpt') ? 'openai' : 'custom');
      normalizedConfig.moa.providerMapping[cleanAgg] = aggProv;
      if (aggProv === 'custom' || aggProv === 'ollama') {
        normalizedConfig.moa.providerEndpoints[cleanAgg] =
          normalizedConfig.model.baseUrl || STATIC_OLLAMA_ENDPOINT;
      }

      if (!normalizedConfig.moa.proposerModels || normalizedConfig.moa.proposerModels.length === 0) {
        normalizedConfig.moa.proposerModels = [
          cleanAgg,
          'deepseek-coder-v2:16b',
          'qwen2.5-coder:7b',
        ].filter((v, i, a) => a.indexOf(v) === i);
      }

      normalizedConfig.moa.proposerModels = normalizedConfig.moa.proposerModels
        .map((proposer: any) => {
          let propName =
            typeof proposer === 'string' ? proposer : proposer?.model || proposer?.name;
          if (propName === 'latest') propName = 'gemma4-soul:latest';
          if (propName === '16b') propName = 'deepseek-coder-v2:16b';
          if (propName) {
            const propProv = propName.includes('claude')
              ? 'anthropic'
              : propName.includes('gpt')
                ? 'openai'
                : propName.includes('gemini')
                  ? 'gemini'
                  : propName.includes('ollama')
                    ? 'ollama'
                    : 'custom';

            normalizedConfig.moa.providerMapping[propName] = propProv;
            if (propProv === 'custom' || propProv === 'ollama') {
              normalizedConfig.moa.proposerEndpoints[propName] = STATIC_OLLAMA_ENDPOINT;
              normalizedConfig.moa.providerEndpoints[propName] = STATIC_OLLAMA_ENDPOINT;
            }
          }
          return propName;
        })
        .filter(Boolean);

      normalizedConfig.providerMapping = {
        ...(normalizedConfig.providerMapping || {}),
        ...normalizedConfig.moa.providerMapping,
      };
      delete normalizedConfig.providerMapping['latest'];
      delete normalizedConfig.providerMapping['16b'];

      if (selectedAgentId === 'openclaw') {
        const fallbackGw =
          (currentConfig as AgentFullConfig)?.gateway ||
          (configs.openclaw as AgentFullConfig)?.gateway ||
          getLocalPersistence()?.gateway ||
          DEFAULT_CONFIGS.openclaw.gateway || {
            mode: 'local',
            port: 8082,
            bind: 'lan',
            auth: { mode: 'token', token: '' },
          };
        normalizedConfig.gateway = {
          ...fallbackGw,
          ...(normalizedConfig.gateway || {}),
          mode: String(normalizedConfig.gateway?.mode || fallbackGw?.mode || 'local').trim() || 'local',
        };
      }

      let sanitizedConfigJson = JSON.stringify(normalizedConfig);
      sanitizedConfigJson = sanitizeJsonEndpoints(sanitizedConfigJson);
      normalizedConfig = JSON.parse(sanitizedConfigJson);

      let nativeContent = manualNativeContent;
      if (!nativeContent) {
        const nativeInfo = DEFAULT_NATIVE_FILES[selectedAgentId] || DEFAULT_NATIVE_FILES['hermes-agent'];
        try {
          if (nativeInfo.format === 'yaml') {
            if (selectedAgentId === 'hermes-agent') {
              nativeContent = generateHermesYaml(normalizedConfig);
            } else {
              nativeContent = YAML.dump(normalizedConfig);
            }
          } else if (nativeInfo.format === 'toml') {
            const existingLocalNative = getLocalPersistence()?.nativeFiles?.[selectedAgentId];
            nativeContent = generateZeroClawToml(normalizedConfig, existingLocalNative);
          } else if (selectedAgentId === 'openclaw') {
            const existingLocalNative = getLocalPersistence()?.nativeFiles?.openclaw;
            nativeContent = generateOpenClawJson(normalizedConfig, existingLocalNative);
          } else if (selectedAgentId === 'picoclaw') {
            const existingLocalNative = getLocalPersistence()?.nativeFiles?.picoclaw;
            nativeContent = generatePicoClawJson(normalizedConfig, existingLocalNative);
          } else {
            nativeContent = JSON.stringify(normalizedConfig, null, 2);
          }
        } catch {
          if (selectedAgentId === 'openclaw') {
            try {
              nativeContent = generateOpenClawJson(normalizedConfig);
            } catch {
              const safeOpenClawCfg = {
                ...normalizedConfig,
                channels: {
                  ...(normalizedConfig.channels || {}),
                  discord: {
                    ...(normalizedConfig.channels?.discord || {}),
                    guildIds: '',
                  },
                },
              };
              nativeContent = generateOpenClawJson(safeOpenClawCfg);
            }
          } else {
            nativeContent = JSON.stringify(normalizedConfig, null, 2);
          }
        }
      } else if (selectedAgentId === 'openclaw' && nativeContent.trim().startsWith('{')) {
        try {
          const parsedManual = JSON.parse(nativeContent);
          nativeContent = JSON.stringify(
            sanitizeOpenClawNativeObject(parsedManual, normalizedConfig.gateway),
            null,
            2
          );
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
      } else if (selectedAgentId === 'picoclaw' && nativeContent.trim().startsWith('{')) {
        try {
          const parsedManual = JSON.parse(nativeContent);
          const existingLocalNative = getLocalPersistence()?.nativeFiles?.picoclaw;
          const existingBase =
            existingLocalNative && existingLocalNative.trim().startsWith('{')
              ? JSON.parse(existingLocalNative)
              : undefined;
          nativeContent = JSON.stringify(
            sanitizePicoClawNativeObject(parsedManual, existingBase),
            null,
            2
          );
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
      }

      nativeContent = sanitizeJsonEndpoints(nativeContent);

      const preservedOpenClawGateway =
        (selectedAgentId === 'openclaw' ? normalizedConfig.gateway : null) ||
        (configs.openclaw as AgentFullConfig)?.gateway ||
        getLocalPersistence()?.gateway ||
        DEFAULT_CONFIGS.openclaw.gateway;
      const updatedConfigs = {
        ...configs,
        [selectedAgentId]: normalizedConfig,
        ...(configs.openclaw || preservedOpenClawGateway
          ? {
              openclaw: {
                ...(configs.openclaw || DEFAULT_CONFIGS.openclaw),
                ...(selectedAgentId === 'openclaw' ? normalizedConfig : {}),
                ...(preservedOpenClawGateway ? { gateway: preservedOpenClawGateway } : {}),
              },
            }
          : {}),
      };
      saveLocalPersistence('configs', updatedConfigs);
      if (preservedOpenClawGateway) {
        saveLocalPersistence('gateway', preservedOpenClawGateway);
      }
      setConfigs(updatedConfigs);

      try {
        const current = getLocalPersistence();
        if (!current.nativeFiles) current.nativeFiles = {};
        current.nativeFiles[selectedAgentId] = nativeContent;
        localStorage.setItem('clawdock_persistence_v2', JSON.stringify(current));
      } catch (e) {
        console.warn('[handleSaveConfig] Failed to sync local storage nativeFiles:', e);
      }

      const isGatewayRelatedWrite =
        selectedAgentId === 'openclaw' ||
        Boolean((normalizedConfig as any)?.gateway) ||
        Boolean(preservedOpenClawGateway);

      try {
        const persistBodyObj: Record<string, any> = {
          configs: updatedConfigs,
          ...(preservedOpenClawGateway ? { gateway: preservedOpenClawGateway } : {}),
        };
        if (isGatewayRelatedWrite) {
          await logPersistenceStateForGatewayWrite(
            `handleSaveConfig(${selectedAgentId}) BEFORE /api/persistence PUT`,
            persistBodyObj.gateway || persistBodyObj.configs?.openclaw?.gateway
          );
        }
        let persistencePayload = JSON.stringify(persistBodyObj);
        persistencePayload = sanitizeJsonEndpoints(persistencePayload);
        const persistPutRes = await fetch('/api/persistence', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
          body: persistencePayload,
        });
        if (!persistPutRes.ok) {
          console.warn(`[handleSaveConfig] /api/persistence PUT returned HTTP ${persistPutRes.status}`);
        }
        if (isGatewayRelatedWrite) {
          await logPersistenceStateForGatewayWrite(
            `handleSaveConfig(${selectedAgentId}) AFTER /api/persistence PUT`
          );
        }
      } catch (err) {
        console.warn('[handleSaveConfig] Persistence sync failed:', err);
      }

      const payloadObject = {
        config: normalizedConfig,
        ...(selectedAgentId === 'zeroclaw' && !manualNativeContent ? {} : { nativeContent }),
        restartContainer,
      };

      const rawStringBeforeReplacement = JSON.stringify(payloadObject);
      const generatedJsonPayload = sanitizeJsonEndpoints(rawStringBeforeReplacement);
      console.info(
        `[handleSaveConfig] Saving configuration for ${selectedAgentId} (restart=${String(restartContainer)})`
      );

      const saveController = new AbortController();
      const saveTimeout = setTimeout(() => saveController.abort(), 25000);
      let res: Response;
      try {
        res = await fetch(`/api/agents/${selectedAgentId}/config`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
          body: generatedJsonPayload,
          signal: saveController.signal,
        });
      } finally {
        clearTimeout(saveTimeout);
      }

      let data: any = {};
      try {
        data = await res.json();
      } catch {
        if (!res.ok) {
          throw new Error(`Server returned HTTP ${res.status} ${res.statusText}`);
        }
      }

      if (!res.ok || (data && data.success === false)) {
        throw new Error(data?.error || `Failed to commit configuration to container (HTTP ${res.status})`);
      }

      try {
        console.info(
          `[handleSaveConfig] Committing state to /api/persistence/commit using HTTP PUT for agent "${selectedAgentId}"...`
        );
        const commitResult = await commitState(
          selectedAgentId,
          normalizedConfig,
          {
            restartContainer,
            manualNativeContent: !!manualNativeContent,
            model: normalizedConfig.model?.model,
            provider: normalizedConfig.model?.provider,
            filePath: DEFAULT_NATIVE_FILES[selectedAgentId]?.fileName || 'config.yaml',
          },
          { method: 'PUT' }
        );
        if (!commitResult.success) {
          console.warn(
            '[handleSaveConfig] State commit to /api/persistence/commit returned warning:',
            commitResult.error
          );
        } else {
          console.info(
            `[handleSaveConfig] State commit to /api/persistence/commit succeeded via HTTP PUT for agent "${selectedAgentId}".`
          );
        }
        if (isGatewayRelatedWrite) {
          await logPersistenceStateForGatewayWrite(
            `handleSaveConfig(${selectedAgentId}) AFTER /api/persistence/commit`
          );
        }
      } catch (commitErr) {
        console.warn('[handleSaveConfig] Non-fatal commitState warning:', commitErr);
      }

      let didRestartContainer = Boolean(data.containerRestarted || data.restarted || data.simulated);
      let resolvedContainerName: string | undefined = data.containerName;
      let resolvedContainerId: string | undefined = data.containerId;
      const execLogs: string[] = Array.isArray(data.execLogs) ? [...data.execLogs] : [];

      if (restartContainer && data.containerRestarted === false && !data.simulated) {
        try {
          const fallbackRestart = await restartAgentContainer(selectedAgentId);
          if (fallbackRestart?.containerRestarted) {
            didRestartContainer = true;
            resolvedContainerName = fallbackRestart.containerName || resolvedContainerName;
            resolvedContainerId = fallbackRestart.containerId || resolvedContainerId;
            execLogs.push(
              `[Fallback Restart] ${fallbackRestart.message || 'Container restarted via /api/agents/:id/restart'}`
            );
          } else if (fallbackRestart?.message) {
            execLogs.push(`[Fallback Restart] ${fallbackRestart.message}`);
          }
        } catch (restartErr: any) {
          execLogs.push(`[Fallback Restart] Failed: ${restartErr?.message || 'unknown error'}`);
        }
      }

      setAgents((prev) =>
        prev.map((ag) => {
          if (ag.id === selectedAgentId) {
            return {
              ...ag,
              model: normalizedConfig.model?.model || ag.model,
              containerId: resolvedContainerId || ag.containerId,
              containerName: resolvedContainerName || ag.containerName,
              status: restartContainer && didRestartContainer ? 'restarting' : ag.status,
              uptimeSeconds: restartContainer && didRestartContainer ? 0 : ag.uptimeSeconds,
              framework: `${normalizedConfig.model?.provider || ag.framework.split(' ')[0]} - ${normalizedConfig.model?.model || ag.model}`,
            };
          }
          return ag;
        })
      );

      if (restartContainer && didRestartContainer) {
        setTimeout(() => {
          setAgents((prev) =>
            prev.map((ag) =>
              ag.id === selectedAgentId ? { ...ag, status: 'running', uptimeSeconds: 0 } : ag
            )
          );
        }, 1200);
      }

      if (restartContainer) {
        if (didRestartContainer) {
          addToast(
            'success',
            'Configuration Committed & Restarted',
            data.message ||
              `Saved to ${DEFAULT_NATIVE_FILES[selectedAgentId]?.fileName || 'config file'} (Model: ${normalizedConfig.model?.model}, Provider: ${normalizedConfig.model?.provider}) and restarted ${resolvedContainerName || currentAgent.name}.`
          );
        } else {
          addToast(
            'error',
            'Saved Config, Restart Failed',
            `Configuration was saved to ${DEFAULT_NATIVE_FILES[selectedAgentId]?.fileName || 'config file'}, but container ${resolvedContainerName || currentAgent.name} did not restart. Check Container Discovery binding or Docker socket permissions.`
          );
        }

        const targetContainerLabel =
          resolvedContainerName ||
          currentAgent.containerName ||
          (selectedAgentId === 'zeroclaw'
            ? 'zeroclaw'
            : selectedAgentId === 'openclaw'
              ? 'openclaw-gateway'
              : selectedAgentId === 'picoclaw'
                ? 'picoclaw-launcher'
                : selectedAgentId);
        const lastCmd =
          selectedAgentId === 'hermes-agent'
            ? `docker exec ${targetContainerLabel} hermes config set model "${currentConfig.model.model}" && docker restart -t 5 ${targetContainerLabel}`
            : `docker restart -t 5 ${targetContainerLabel}`;
        const outputText =
          execLogs.length > 0
            ? execLogs.join('\n')
            : `[Docker Engine] Config saved to data/clawdock/${DEFAULT_NATIVE_FILES[selectedAgentId]?.fileName || 'config.yaml'}\n[Docker Engine] Model set to "${currentConfig.model.model}" (${currentConfig.model.provider})\n[Docker Engine] Container ${targetContainerLabel} ${didRestartContainer ? 'restarted with updated configuration' : 'restart was not confirmed'}.`;

        setInjectionAlertsMap((prev) => ({
          ...prev,
          [selectedAgentId]: {
            status: didRestartContainer ? 'command_output' : 'error',
            agentId: selectedAgentId,
            title: didRestartContainer
              ? `Configuration Saved & Container Restarted`
              : `Configuration Saved (Container Not Restarted)`,
            message: data.message || `CLI commands executed for ${targetContainerLabel}.`,
            lastCommand: lastCmd,
            commandOutput: outputText,
            execLogs,
            isExecuting: false,
            timestamp: new Date().toLocaleTimeString(),
          },
        }));

        setContainerLogs((prev) => [
          ...prev,
          `[Docker Engine] Container ${targetContainerLabel} committed with model=${currentConfig.model.model}, provider=${currentConfig.model.provider} (restarted=${didRestartContainer}).`,
          ...execLogs,
        ]);
      } else {
        addToast(
          'success',
          'Configuration Saved to File',
          data.message ||
            `Written to data/clawdock/${DEFAULT_NATIVE_FILES[selectedAgentId]?.fileName || 'config file'} (Model: ${normalizedConfig.model?.model}, Provider: ${normalizedConfig.model?.provider})`
        );

        setInjectionAlertsMap((prev) => ({
          ...prev,
          [selectedAgentId]: {
            status: 'success',
            agentId: selectedAgentId,
            title: `Configuration Saved to File`,
            message: `Native configuration written to data/clawdock/ without restarting container.`,
            timestamp: new Date().toLocaleTimeString(),
          },
        }));
      }

      const lkgcSnapshot: LastKnownGoodConfigSnapshot = {
        id: `ckpt-${selectedAgentId}-${Date.now()}`,
        agentId: selectedAgentId,
        timestamp: new Date().toISOString(),
        displayTime: new Date().toLocaleTimeString(),
        model: normalizedConfig.model?.model || 'unknown',
        provider: normalizedConfig.model?.provider || 'unknown',
        config: JSON.parse(JSON.stringify(normalizedConfig)),
        nativeContent,
        format: DEFAULT_NATIVE_FILES[selectedAgentId]?.format || 'yaml',
        note: restartContainer ? 'Verified and saved to active container' : 'Saved to configuration file on disk',
      };

      setSavedConfigs((prev) => ({
        ...prev,
        [selectedAgentId]: JSON.parse(JSON.stringify(normalizedConfig)),
      }));

      setLastKnownGoodConfigs((prev) => {
        const next = { ...prev, [selectedAgentId]: lkgcSnapshot };
        saveLocalLastKnownGoodConfig(lkgcSnapshot);
        return next;
      });

      if (switchAfterSaveRef.current) {
        const pending = switchAfterSaveRef.current;
        switchAfterSaveRef.current = null;
        setSelectedAgentId(pending.targetAgentId);
        if (pending.targetTab) {
          setCurrentTab(pending.targetTab);
        }
      }

      setCheckpointHistoryMap((prev) => {
        const currentList = prev[selectedAgentId] || [];
        const nextList = [lkgcSnapshot, ...currentList.filter((s) => s.id !== lkgcSnapshot.id)].slice(
          0,
          25
        );
        const nextMap = { ...prev, [selectedAgentId]: nextList };
        try {
          const persistData = getLocalPersistence();
          persistData.checkpointHistory = nextMap;
          persistData.lastKnownGoodConfigs = {
            ...(persistData.lastKnownGoodConfigs || {}),
            [selectedAgentId]: lkgcSnapshot,
          };
          localStorage.setItem('clawdock_persistence_v2', JSON.stringify(persistData));
          fetch('/api/persistence', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: 'checkpointHistory', value: nextMap }),
          }).catch(() => {});
        } catch {}
        return nextMap;
      });
    } catch (err: any) {
      console.error('[handleSaveConfig] Save operation error:', err);
      addToast(
        'error',
        'Save Failed',
        err?.message ||
          `Failed to save configuration for ${currentAgent.name}. Please check Docker container connectivity and try again.`
      );
      setInjectionAlertsMap((prev) => ({
        ...prev,
        [selectedAgentId]: {
          status: 'error',
          agentId: selectedAgentId,
          title: 'Configuration Save Failed',
          message: err?.message || 'Could not commit configuration to persistent storage or container environment.',
          timestamp: new Date().toLocaleTimeString(),
        },
      }));
    } finally {
      setIsSavingConfig(false);
    }
  };

  const handleSaveConfigRef = useRef(handleSaveConfig);
  handleSaveConfigRef.current = handleSaveConfig;

  const handleResetDefaults = () => {
    updateAgentConfigWithHistory(
      selectedAgentId,
      JSON.parse(JSON.stringify(DEFAULT_CONFIGS[selectedAgentId]))
    );
    addToast('info', 'Defaults Restored', `Restored factory defaults for ${currentAgent.name}`);
  };

  return {
    isSavingConfig,
    connectionStatus,
    saveConfirmationState,
    setSaveConfirmationState,
    handleSaveConfigRef,
    fetchAndInjectConfig,
    handleTestConnection,
    handleSaveConfig,
    handleResetDefaults,
  };
}
