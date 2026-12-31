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
import { fetchAndInjectConfigHelper } from './configPersistence/injectConfigHelper';
import {
  apiFetch,
  commitState,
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
  generateHermesYaml,
  generateOpenClawJson,
  generatePicoClawJson,
  generateZeroClawToml,
  sanitizeConfigString,
  sanitizeOpenClawNativeObject,
  sanitizePicoClawNativeObject,
} from '../utils/configParser';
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
  logPersistenceStateForGatewayWrite: (contextLabel: string, expectedGateway?: unknown) => Promise<void>;
  addToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  stagedNativeDraftsRef?: React.MutableRefObject<Partial<Record<AgentId, string>>>;
  onClearStagedNativeDraft?: (agentId: AgentId) => void;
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
  stagedNativeDraftsRef,
  onClearStagedNativeDraft,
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
    await fetchAndInjectConfigHelper({
      agentId,
      setConfigs,
      setSavedConfigs,
      setInjectionAlert,
      setInjectionVerboseLogForAgent,
      addToast,
    });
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
      const res = await apiFetch('/api/test-conn-v2', {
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
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Network error during connection test';
      setConnectionStatus({
        status: 'error',
        message: msg,
      });
      addToast('error', 'Connection Test Error', msg);
      return { success: false, error: msg };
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

    const stagedManualNative =
      selectedAgentId !== 'zeroclaw' ? stagedNativeDraftsRef?.current?.[selectedAgentId] : undefined;
    const effectiveManualNative =
      manualNativeContent !== undefined ? manualNativeContent : stagedManualNative;
    const baselineNativeContent =
      savedLkgc?.nativeContent ?? getLocalPersistence()?.nativeFiles?.[selectedAgentId];

    if (!skipConfirm) {
      let isRunning = currentAgent.status === 'running';
      let containerId = currentAgent.containerId;
      if (restartContainer) {
        try {
          const detectRes = await apiFetch(`/api/agents/${selectedAgentId}/detect`);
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
        manualNativeContent: effectiveManualNative,
        baselineNativeContent,
        isContainerRunning: isRunning,
        restartContainer,
      });

      if (review.shouldPrompt) {
        setSaveConfirmationState({
          isOpen: true,
          restartContainer,
          isContainerRunning: isRunning,
          reviewReason: review.reason,
          manualNativeContent: effectiveManualNative,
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

    const workingConfig: AgentFullConfig = JSON.parse(JSON.stringify(currentConfig));
    workingConfig.model.baseUrl = sanitize(workingConfig.model.baseUrl, workingConfig.model.provider);
    if (workingConfig.fallback) {
      workingConfig.fallback.baseUrl = sanitize(
        workingConfig.fallback.baseUrl,
        workingConfig.fallback.provider
      );
    }

    try {
      if (!workingConfig.model || !workingConfig.model.model || workingConfig.model.model.trim() === '') {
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
            workingConfig.model.model,
            workingConfig.model.baseUrl,
            workingConfig.model.provider
          ),
          timeoutPromise,
        ]);
        if (!modelValidation.isValid) {
          console.info('[handleSaveConfig] Model catalog advisory:', modelValidation.message);
        }
      } catch (valErr) {
        console.warn('[handleSaveConfig] Model catalog validation advisory warning:', valErr);
      }

      interface DetectContainerPayload {
        status?: string;
        containerId?: string;
        containerName?: string;
      }
      let containerIsRunning = true;
      let detectData: DetectContainerPayload | null = null;
      if (restartContainer) {
        try {
          const detectRes = await apiFetch(`/api/agents/${selectedAgentId}/detect`);
          if (detectRes.ok) {
            detectData = (await detectRes.json()) as DetectContainerPayload;
            containerIsRunning = detectData.status === 'running';
          }
        } catch (err: unknown) {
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
        workingConfig.model.provider === 'ollama' || workingConfig.model.provider === 'custom';
      const existingWebhook = workingConfig.channels?.webhook || {
        enabled: true,
        port: 8080,
        authToken: '',
        corsOrigin: '*',
      };
      let normalizedConfig = {
        ...workingConfig,
        ...(typeof webhookNotificationsOverride === 'boolean'
          ? {
              channels: {
                ...workingConfig.channels,
                webhook: {
                  ...existingWebhook,
                  enabled: webhookNotificationsOverride,
                },
              },
            }
          : {}),
        model: {
          ...workingConfig.model,
          baseUrl: workingConfig.model.baseUrl || (isLocalOrCustom ? STATIC_OLLAMA_ENDPOINT : ''),
        },
        fallback: workingConfig.fallback || {
          enabled: false,
          strategy: 'on_offline',
        },
        moa: {
          enabled: Boolean(workingConfig.moa?.enabled),
          proposerModels: workingConfig.moa?.proposerModels || [],
          aggregatorModel: workingConfig.moa?.aggregatorModel || '',
          rounds: workingConfig.moa?.rounds ?? 1,
          temperatureSpread: workingConfig.moa?.temperatureSpread ?? 0.2,
          consensusThreshold: workingConfig.moa?.consensusThreshold ?? 0.7,
          ...workingConfig.moa,
          proposerEndpoints: { ...(workingConfig.moa?.proposerEndpoints || {}) },
          providerEndpoints: { ...(workingConfig.moa?.providerEndpoints || {}) },
          providerMapping: { ...(workingConfig.moa?.providerMapping || {}) },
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

      const currentAgg: unknown =
        normalizedConfig.moa.aggregatorModel || normalizedConfig.model.model || 'gemma4-soul:latest';
      const currentAggObj =
        typeof currentAgg === 'object' && currentAgg !== null
          ? (currentAgg as { model?: string })
          : null;
      let cleanAgg =
        typeof currentAgg === 'string' && currentAgg !== 'default' && currentAgg
          ? currentAgg
          : currentAggObj?.model
            ? currentAggObj.model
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

      normalizedConfig.moa.proposerModels = (
        normalizedConfig.moa.proposerModels as Array<string | { model?: string; name?: string }>
      )
        .map((proposer) => {
          let propName =
            typeof proposer === 'string' ? proposer : proposer?.model || proposer?.name || '';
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

      let nativeContent = effectiveManualNative;
      if (!nativeContent) {
        const nativeInfo = DEFAULT_NATIVE_FILES[selectedAgentId] || DEFAULT_NATIVE_FILES['hermes-agent'];
        try {
          if (nativeInfo.format === 'yaml') {
            if (selectedAgentId === 'hermes-agent') {
              const existingLocalNative = getLocalPersistence()?.nativeFiles?.['hermes-agent'];
              nativeContent = generateHermesYaml(normalizedConfig, existingLocalNative);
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

      const rawGateway =
        (selectedAgentId === 'openclaw' ? normalizedConfig.gateway : null) ||
        (configs.openclaw as AgentFullConfig)?.gateway ||
        getLocalPersistence()?.gateway ||
        DEFAULT_CONFIGS.openclaw.gateway;
      const preservedOpenClawGateway: import('../types').GatewayConfig = {
        mode: String(rawGateway?.mode || 'local').trim() || 'local',
        port: typeof rawGateway?.port === 'number' ? rawGateway.port : 8082,
        bind: typeof rawGateway?.bind === 'string' ? rawGateway.bind : 'lan',
        ...(rawGateway?.auth ? { auth: rawGateway.auth } : {}),
      };
      const updatedConfigs: Record<AgentId, AgentFullConfig> = {
        ...configs,
        [selectedAgentId]: normalizedConfig,
        ...(configs.openclaw || preservedOpenClawGateway
          ? {
              openclaw: {
                ...(configs.openclaw || DEFAULT_CONFIGS.openclaw),
                ...(selectedAgentId === 'openclaw' ? normalizedConfig : {}),
                gateway: preservedOpenClawGateway,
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
        Boolean(normalizedConfig.gateway) ||
        Boolean(preservedOpenClawGateway);

      try {
        const persistBodyObj: {
          configs: Record<AgentId, AgentFullConfig>;
          gateway?: typeof preservedOpenClawGateway;
        } = {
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
        const persistPutRes = await apiFetch('/api/persistence', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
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
        ...((selectedAgentId === 'zeroclaw' || selectedAgentId === 'picoclaw') && !effectiveManualNative
          ? {}
          : { nativeContent }),
        restartContainer,
      };

      const rawStringBeforeReplacement = JSON.stringify(payloadObject);
      const generatedJsonPayload = sanitizeJsonEndpoints(rawStringBeforeReplacement);
      console.info(
        `[handleSaveConfig] Saving configuration for ${selectedAgentId} (restart=${String(restartContainer)})`
      );

      const saveTimeoutMs = 60000;
      let res: Response;
      try {
        res = await apiFetch(`/api/agents/${selectedAgentId}/config`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: generatedJsonPayload,
          timeoutMs: saveTimeoutMs,
        });
      } catch (fetchErr: unknown) {
        const rawMsg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr || '');
        const isAbort =
          (fetchErr instanceof Error && fetchErr.name === 'AbortError') ||
          /timed out|aborted without reason/i.test(rawMsg);
        if (isAbort) {
          throw new Error(
            `Save request timed out after ${saveTimeoutMs / 1000}s while syncing or restarting ${currentAgent.name}. The configuration file may already have been written—check container status before retrying.`
          );
        }
        throw fetchErr;
      }

      interface SaveAgentConfigResponse {
        success?: boolean;
        error?: string;
        message?: string;
        nativeContent?: string;
        containerRestarted?: boolean;
        restarted?: boolean;
        simulated?: boolean;
        containerName?: string;
        containerId?: string;
        execLogs?: string[];
      }
      let data: SaveAgentConfigResponse = {};
      try {
        data = (await res.json()) as SaveAgentConfigResponse;
      } catch {
        if (!res.ok) {
          throw new Error(`Server returned HTTP ${res.status} ${res.statusText}`);
        }
      }

      if (!res.ok || (data && data.success === false)) {
        throw new Error(data?.error || `Failed to commit configuration to container (HTTP ${res.status})`);
      }

      const persistedNativeContent =
        typeof data.nativeContent === 'string' && data.nativeContent.trim().length > 0
          ? data.nativeContent
          : nativeContent;
      if (persistedNativeContent !== nativeContent) {
        nativeContent = persistedNativeContent;
        try {
          const current = getLocalPersistence();
          if (!current.nativeFiles) current.nativeFiles = {};
          current.nativeFiles[selectedAgentId] = persistedNativeContent;
          localStorage.setItem('clawdock_persistence_v2', JSON.stringify(current));
        } catch {}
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
            manualNativeContent: !!effectiveManualNative,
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
        } catch (restartErr: unknown) {
          execLogs.push(
            `[Fallback Restart] Failed: ${restartErr instanceof Error ? restartErr.message : 'unknown error'}`
          );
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
      onClearStagedNativeDraft?.(selectedAgentId);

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
          apiFetch('/api/persistence', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: 'checkpointHistory', value: nextMap }),
          }).catch(() => {});
        } catch {}
        return nextMap;
      });
    } catch (err: unknown) {
      console.error('[handleSaveConfig] Save operation error:', err);
      const rawErrMessage = err instanceof Error ? err.message : '';
      const errMessage =
        !rawErrMessage || /aborted without reason/i.test(rawErrMessage)
          ? `Save request for ${currentAgent.name} was interrupted or timed out. Check container connectivity and try again.`
          : rawErrMessage;
      addToast('error', 'Save Failed', errMessage);
      setInjectionAlertsMap((prev) => ({
        ...prev,
        [selectedAgentId]: {
          status: 'error',
          agentId: selectedAgentId,
          title: 'Configuration Save Failed',
          message: errMessage,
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
