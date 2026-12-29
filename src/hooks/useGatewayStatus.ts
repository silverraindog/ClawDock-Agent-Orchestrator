import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentFullConfig, AgentId, GatewayOnboardingStatus } from '../types';
import { DEFAULT_CONFIGS } from '../data/defaults';
import { apiFetch, getLocalPersistence, saveLocalPersistence } from '../utils/apiBridge';
import type { ToastKind } from './useToastQueue';

export interface GatewaySetupOptions {
  mode?: string;
  port?: number;
  bind?: string;
  authToken?: string;
  auto?: boolean;
}

export interface UseGatewayStatusOptions {
  configsRef: React.MutableRefObject<Record<AgentId, AgentFullConfig>>;
  setConfigs: React.Dispatch<React.SetStateAction<Record<AgentId, AgentFullConfig>>>;
  setSavedConfigs: React.Dispatch<React.SetStateAction<Record<AgentId, AgentFullConfig>>>;
  setContainerLogs: React.Dispatch<React.SetStateAction<string[]>>;
  addToast: (type: ToastKind, title: string, description?: string) => void;
}

export function useGatewayStatus({
  configsRef,
  setConfigs,
  setSavedConfigs,
  setContainerLogs,
  addToast,
}: UseGatewayStatusOptions) {
  const [gatewayStatus, setGatewayStatus] = useState<GatewayOnboardingStatus>({
    checked: false,
    modeExists: false,
    needsSetup: false,
    mode: undefined,
    port: 8082,
    bind: 'lan',
    message: 'Verifying gateway.mode in persistence.json...',
  });
  const [isSettingUpGateway, setIsSettingUpGateway] = useState(false);

  interface GatewayCandidate {
    mode?: string;
    port?: number;
    bind?: string;
    auth?: { mode?: string; token?: string };
    onboardedAt?: string;
    [key: string]: unknown;
  }

  interface PersistenceGatewayEnvelope {
    gateway?: GatewayCandidate;
    configs?: {
      openclaw?: {
        gateway?: GatewayCandidate;
      };
    };
    [key: string]: unknown;
  }

  const logPersistenceStateForGatewayWrite = useCallback(
    async (
      contextLabel: string,
      _attemptedPayload?: unknown
    ): Promise<PersistenceGatewayEnvelope | null> => {
      let backendPersistence: PersistenceGatewayEnvelope | null = null;
      try {
        const res = await apiFetch('/api/persistence', { headers: { Accept: 'application/json' } });
        if (res.ok) {
          const json = (await res.json().catch(() => null)) as
            | { data?: PersistenceGatewayEnvelope }
            | PersistenceGatewayEnvelope
            | null;
          backendPersistence =
            json && typeof json === 'object' && 'data' in json && json.data
              ? (json.data as PersistenceGatewayEnvelope)
              : (json as PersistenceGatewayEnvelope | null) ?? {};
        }
      } catch (err) {
        console.warn(`[Gateway Defensive Check] [${contextLabel}] Failed to fetch /api/persistence:`, err);
      }

      const localSnapshot = getLocalPersistence() as PersistenceGatewayEnvelope;
      const topMode = backendPersistence?.gateway?.mode;
      const ocMode = backendPersistence?.configs?.openclaw?.gateway?.mode;
      const isMissingOrClobbered =
        !backendPersistence ||
        ((typeof topMode !== 'string' || !topMode.trim()) &&
          (typeof ocMode !== 'string' || !ocMode.trim()));

      const logFn = isMissingOrClobbered ? console.warn : console.info;
      logFn(
        `[Gateway Defensive Check] ${contextLabel} | topGateway.mode=${JSON.stringify(topMode ?? null)} | openclaw.gateway.mode=${JSON.stringify(ocMode ?? null)} | local.mode=${JSON.stringify(localSnapshot?.gateway?.mode ?? null)}`
      );

      return backendPersistence;
    },
    []
  );

  const handleSetupGateway = useCallback(
    async (options?: GatewaySetupOptions) => {
      const mode = (options?.mode || 'local').trim() || 'local';
      const port = Number(options?.port) || 8082;
      const bind = (options?.bind || 'lan').trim() || 'lan';
      const authToken = options?.authToken || '';
      const auto = Boolean(options?.auto);

      setIsSettingUpGateway(true);
      try {
        const gatewayPayload = {
          mode,
          port,
          bind,
          auth: { mode: 'token', token: authToken },
          onboardedAt: new Date().toISOString(),
        };

        await logPersistenceStateForGatewayWrite('handleSetupGateway (BEFORE write)', gatewayPayload);

        const res = await apiFetch('/api/gateway/onboard', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...gatewayPayload, auto }),
        });

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}: Failed to onboard gateway`);
        }

        const data = await res.json().catch(() => ({}));
        const savedGateway = data?.gateway || gatewayPayload;

        const latestConfigs = configsRef.current || DEFAULT_CONFIGS;
        const nextOpenClawCfg: AgentFullConfig = {
          ...(latestConfigs.openclaw || DEFAULT_CONFIGS.openclaw),
          gateway: {
            ...((latestConfigs.openclaw as AgentFullConfig)?.gateway || {}),
            ...savedGateway,
          },
        };
        const nextConfigsSnapshot = { ...latestConfigs, openclaw: nextOpenClawCfg };
        const persistSyncRes = await apiFetch('/api/persistence', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            gateway: savedGateway,
            configs: nextConfigsSnapshot,
          }),
        });
        if (!persistSyncRes.ok) {
          console.warn(`[handleSetupGateway] /api/persistence PUT returned HTTP ${persistSyncRes.status}`);
        }

        await logPersistenceStateForGatewayWrite('handleSetupGateway (AFTER write)', savedGateway);

        saveLocalPersistence('gateway', savedGateway);
        setConfigs((prev) => {
          const nextOpenClaw: AgentFullConfig = {
            ...(prev.openclaw || DEFAULT_CONFIGS.openclaw),
            gateway: {
              ...((prev.openclaw as AgentFullConfig)?.gateway || {}),
              ...savedGateway,
            },
          };
          const nextConfigs = { ...prev, openclaw: nextOpenClaw };
          saveLocalPersistence('configs', nextConfigs);
          return nextConfigs;
        });
        setSavedConfigs((savedPrev) => {
          const baseOpenClaw = (savedPrev.openclaw || DEFAULT_CONFIGS.openclaw) as AgentFullConfig;
          return {
            ...savedPrev,
            openclaw: JSON.parse(
              JSON.stringify({
                ...baseOpenClaw,
                gateway: { ...(baseOpenClaw.gateway || {}), ...savedGateway },
              })
            ),
          };
        });

        setGatewayStatus({
          checked: true,
          modeExists: true,
          needsSetup: false,
          validationFailed: false,
          clobbered: false,
          mode: savedGateway.mode,
          port: savedGateway.port,
          bind: savedGateway.bind,
          autoOnboarded: auto,
          message: auto
            ? `Auto-onboarded gateway.mode="${savedGateway.mode}" in persistence.json and OpenClaw config.`
            : `Gateway initialized with mode="${savedGateway.mode}" (port ${savedGateway.port}, bind ${savedGateway.bind}).`,
          lastCheckedAt: new Date().toISOString(),
        });

        setContainerLogs((prev) => [
          ...prev,
          `[${new Date().toLocaleTimeString()}] [gateway] ${auto ? 'Auto-onboarded' : 'Setup'} OpenClaw gateway.mode=${savedGateway.mode} (port=${savedGateway.port}, bind=${savedGateway.bind})`,
        ]);

        addToast(
          'success',
          auto ? 'Gateway Auto-Onboarded' : 'Gateway Initialized',
          `Persisted gateway.mode="${savedGateway.mode}" to persistence.json and OpenClaw config.`
        );
      } catch (err: unknown) {
        const errMsg =
          err instanceof Error ? err.message : 'Unable to initialize gateway configuration';
        setGatewayStatus((prev) => ({
          ...prev,
          checked: true,
          modeExists: false,
          needsSetup: true,
          validationFailed: true,
          clobbered: true,
          error: errMsg,
          message:
            "Gateway validation failed or configuration was clobbered. Click 'Reset/Re-onboard' in Diagnostics to restore gateway.mode='local'.",
          lastCheckedAt: new Date().toISOString(),
        }));
        addToast('error', 'Gateway Onboarding Required', errMsg);
      } finally {
        setIsSettingUpGateway(false);
      }
    },
    [configsRef, setConfigs, setSavedConfigs, setContainerLogs, addToast, logPersistenceStateForGatewayWrite]
  );

  const checkGatewayOnboarding = useCallback(
    async (autoOnboardIfMissing = false) => {
      const VALID_GATEWAY_MODES = new Set(['local', 'remote', 'gateway']);

      try {
        const [persistRes, statusRes] = await Promise.all([
          apiFetch('/api/persistence', { headers: { Accept: 'application/json' } }),
          apiFetch('/api/gateway/status', { headers: { Accept: 'application/json' } }).catch(() => null),
        ]);

        if (!persistRes.ok) {
          throw new Error(`HTTP ${persistRes.status}: Failed to read persistence.json`);
        }

        const payload = await persistRes.json();
        const persistedData = payload?.data || {};
        const topGateway = persistedData?.gateway;
        const openclawGateway = persistedData?.configs?.openclaw?.gateway;
        const statusPayload = statusRes && statusRes.ok ? await statusRes.json().catch(() => null) : null;

        const pickGatewayWithMode = (...candidates: unknown[]): GatewayCandidate | null => {
          const objects = candidates.filter(
            (c): c is GatewayCandidate => Boolean(c && typeof c === 'object' && !Array.isArray(c))
          );
          return objects.find((c) => typeof c.mode === 'string' && c.mode.trim().length > 0) || objects[0] || null;
        };
        const resolvedGateway = pickGatewayWithMode(topGateway, openclawGateway, statusPayload?.gateway);

        const modeValue = typeof resolvedGateway?.mode === 'string' ? resolvedGateway.mode.trim() : '';
        const hasMode = modeValue.length > 0;
        const isModeValid = hasMode && VALID_GATEWAY_MODES.has(modeValue);
        const isPortValid =
          resolvedGateway?.port === undefined ||
          (Number.isFinite(Number(resolvedGateway.port)) &&
            Number(resolvedGateway.port) > 0 &&
            Number(resolvedGateway.port) <= 65535);
        const backendReportedMissing = Boolean(
          statusPayload?.needsSetup ||
            statusPayload?.clobbered ||
            statusPayload?.containerLogBlocked ||
            (Array.isArray(statusPayload?.missingFiles) && statusPayload.missingFiles.length > 0)
        );
        const isConfigClobbered = !hasMode || !isModeValid || !isPortValid || backendReportedMissing;

        if (!isConfigClobbered) {
          setGatewayStatus({
            checked: true,
            modeExists: true,
            needsSetup: false,
            validationFailed: false,
            clobbered: false,
            mode: modeValue,
            port: Number(resolvedGateway?.port) || 8082,
            bind: resolvedGateway?.bind || 'lan',
            message: `Gateway mode "${modeValue}" verified in persistence.json and OpenClaw config.`,
            lastCheckedAt: new Date().toISOString(),
          });
          setConfigs((prev) => ({
            ...prev,
            openclaw: {
              ...(prev.openclaw || DEFAULT_CONFIGS.openclaw),
              gateway: {
                ...((prev.openclaw as AgentFullConfig)?.gateway || {}),
                ...resolvedGateway,
              },
            },
          }));
          setSavedConfigs((savedPrev) => {
            const baseOpenClaw = (savedPrev.openclaw || DEFAULT_CONFIGS.openclaw) as AgentFullConfig;
            return {
              ...savedPrev,
              openclaw: JSON.parse(
                JSON.stringify({
                  ...baseOpenClaw,
                  gateway: { ...(baseOpenClaw.gateway || {}), ...resolvedGateway },
                })
              ),
            };
          });
          return;
        }

        const missingFilesList: string[] = Array.isArray(statusPayload?.missingFiles)
          ? statusPayload.missingFiles
          : [];
        const failureReason = !hasMode
          ? "Missing 'gateway.mode' in persistence.json (configuration may be clobbered)."
          : !isModeValid
            ? `Invalid gateway.mode="${modeValue}" detected in persistence.json.`
            : !isPortValid
              ? `Invalid gateway.port="${resolvedGateway?.port}" detected in persistence.json.`
              : statusPayload?.containerLogBlocked
                ? 'OpenClaw container logs report "Gateway start blocked: existing config is missing gateway.mode".'
                : missingFilesList.length > 0
                  ? `OpenClaw config file(s) missing gateway.mode: ${missingFilesList.join(', ')}`
                  : 'OpenClaw gateway configuration needs onboarding.';

        setGatewayStatus({
          checked: true,
          modeExists: hasMode && !backendReportedMissing,
          needsSetup: true,
          validationFailed: true,
          clobbered: true,
          mode: hasMode ? modeValue : undefined,
          port: Number(resolvedGateway?.port) || 8082,
          bind: resolvedGateway?.bind || 'lan',
          missingFiles: missingFilesList,
          containerLogBlocked: Boolean(statusPayload?.containerLogBlocked),
          error: failureReason,
          message: `${failureReason} Use 'Reset/Re-onboard' to re-initialize gateway.mode='local'.`,
          lastCheckedAt: new Date().toISOString(),
        });

        if (autoOnboardIfMissing) {
          addToast(
            'info',
            'Gateway Auto-Onboarding Triggered',
            "gateway.mode was missing or clobbered in OpenClaw config — initializing gateway.mode='local'."
          );
          await handleSetupGateway({
            mode: isModeValid ? modeValue : 'local',
            port: Number(resolvedGateway?.port) || 8082,
            bind: resolvedGateway?.bind || 'lan',
            auto: true,
          });
        }
      } catch (err: unknown) {
        setGatewayStatus({
          checked: true,
          modeExists: false,
          needsSetup: true,
          validationFailed: true,
          clobbered: true,
          port: 8082,
          bind: 'lan',
          error: err instanceof Error ? err.message : 'Could not inspect persistence.json',
          message:
            "Gateway validation failed while inspecting persistence.json. Click 'Reset/Re-onboard' to initialize gateway.mode='local'.",
          lastCheckedAt: new Date().toISOString(),
        });
      }
    },
    [setConfigs, setSavedConfigs, addToast, handleSetupGateway]
  );

  const checkRef = useRef(checkGatewayOnboarding);
  checkRef.current = checkGatewayOnboarding;

  useEffect(() => {
    void checkRef.current(true);
  }, []);

  return {
    gatewayStatus,
    setGatewayStatus,
    isSettingUpGateway,
    logPersistenceStateForGatewayWrite,
    handleSetupGateway,
    checkGatewayOnboarding,
  };
}
