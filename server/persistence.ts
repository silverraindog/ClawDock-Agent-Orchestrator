/**
 * Server-side persistence helpers for ClawDock configs, gateway state,
 * directory permission checks, and gateway-clobber defensive merges.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  SqliteSchemaMigrator,
  convertLegacyVersionToInt,
  sanitizeConfigPreSave,
} from '../src/utils/backendConfigMigration';

export const PERSISTENCE_FILE_PATH = path.join(process.cwd(), 'data', 'clawdock', 'persistence.json');

export function isDirWritableOrCreatableServer(dirPath: string): boolean {
  try {
    let cur = path.resolve(dirPath);
    while (true) {
      if (fs.existsSync(cur)) {
        if (!fs.statSync(cur).isDirectory()) return false;
        fs.accessSync(cur, fs.constants.W_OK | fs.constants.X_OK);
        return true;
      }
      const parent = path.dirname(cur);
      if (parent === cur) return false;
      cur = parent;
    }
  } catch {
    return false;
  }
}

export function getPersistenceTargetPaths(): string[] {
  const localPath = path.resolve(PERSISTENCE_FILE_PATH);
  const mountPath = path.resolve('/data/clawdock/persistence.json');
  const paths: string[] = [];
  if (fs.existsSync('/data/clawdock') && isDirWritableOrCreatableServer('/data/clawdock')) {
    paths.push(mountPath);
  }
  if (localPath !== mountPath && isDirWritableOrCreatableServer(path.dirname(localPath))) {
    paths.push(localPath);
  }
  if (paths.length === 0) {
    paths.push(localPath);
  }
  return paths;
}

export function logServerPersistenceGatewayAudit(
  phase: 'PRE_WRITE' | 'POST_WRITE' | 'CLOBBER_PREVENTED',
  contextLabel: string,
  persistState: Record<string, any>,
  targetPaths: string[]
): void {
  const topMode = typeof persistState?.gateway?.mode === 'string' ? persistState.gateway.mode : null;
  const ocMode =
    typeof persistState?.configs?.openclaw?.gateway?.mode === 'string'
      ? persistState.configs.openclaw.gateway.mode
      : null;
  const agentKeys =
    persistState?.configs && typeof persistState.configs === 'object' ? Object.keys(persistState.configs) : [];
  const logFn = phase === 'CLOBBER_PREVENTED' || (!topMode && !ocMode) ? console.warn : console.log;
  logFn(
    `[Express API Server][Gateway Defensive Audit][${phase}] context="${contextLabel}" paths=${JSON.stringify(targetPaths)} topLevelGatewayMode=${JSON.stringify(topMode)} openclawConfigGatewayMode=${JSON.stringify(ocMode)} configAgents=${JSON.stringify(agentKeys)}`
  );
}

export function loadClawdockPersistence(): Record<string, any> {
  for (const pFile of getPersistenceTargetPaths()) {
    try {
      if (fs.existsSync(pFile)) {
        const parsed = JSON.parse(fs.readFileSync(pFile, 'utf8'));
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch (e) {
      console.error(`Failed to load persistence data from ${pFile}:`, e);
    }
  }
  return {};
}

export function mergePersistenceSafelyServer(
  existingInput: Record<string, any>,
  patchInput: Record<string, any>,
  contextLabel: string
): { next: Record<string, any>; isGatewayWrite: boolean; clobberPrevented: boolean } {
  const existing =
    existingInput && typeof existingInput === 'object' ? JSON.parse(JSON.stringify(existingInput)) : {};
  const patch = patchInput && typeof patchInput === 'object' ? JSON.parse(JSON.stringify(patchInput)) : {};

  const prevTopGw = existing.gateway && typeof existing.gateway === 'object' ? existing.gateway : null;
  const prevOcGw =
    existing.configs?.openclaw?.gateway && typeof existing.configs.openclaw.gateway === 'object'
      ? existing.configs.openclaw.gateway
      : null;
  const prevValidMode =
    typeof prevTopGw?.mode === 'string' && prevTopGw.mode.trim()
      ? prevTopGw.mode.trim()
      : typeof prevOcGw?.mode === 'string' && prevOcGw.mode.trim()
        ? prevOcGw.mode.trim()
        : '';

  const next: Record<string, any> = { ...existing, ...patch };
  let clobberPrevented = false;

  if (patch.configs && typeof patch.configs === 'object') {
    next.configs = {
      ...(existing.configs && typeof existing.configs === 'object' ? existing.configs : {}),
      ...patch.configs,
    };
    if (existing.configs?.openclaw && next.configs.openclaw && typeof next.configs.openclaw === 'object') {
      const mergedOc = {
        ...existing.configs.openclaw,
        ...next.configs.openclaw,
      };
      const incomingOcGw = next.configs.openclaw.gateway;
      if (!incomingOcGw || typeof incomingOcGw !== 'object' || !String(incomingOcGw.mode || '').trim()) {
        if (prevOcGw || prevTopGw) {
          mergedOc.gateway = {
            ...(prevTopGw || {}),
            ...(prevOcGw || {}),
            ...(incomingOcGw && typeof incomingOcGw === 'object' ? incomingOcGw : {}),
            mode: prevValidMode || 'local',
          };
          clobberPrevented = true;
        }
      }
      next.configs.openclaw = mergedOc;
    }
  }

  const incomingTopGw = patch.gateway;
  if (incomingTopGw !== undefined) {
    if (!incomingTopGw || typeof incomingTopGw !== 'object' || !String(incomingTopGw.mode || '').trim()) {
      if (prevTopGw || prevOcGw) {
        next.gateway = {
          ...(prevOcGw || {}),
          ...(prevTopGw || {}),
          ...(incomingTopGw && typeof incomingTopGw === 'object' ? incomingTopGw : {}),
          mode: prevValidMode || 'local',
        };
        clobberPrevented = true;
      }
    } else {
      next.gateway = {
        ...(prevTopGw || {}),
        ...incomingTopGw,
      };
    }
  } else if (!next.gateway && (next.configs?.openclaw?.gateway || prevTopGw)) {
    next.gateway = next.configs?.openclaw?.gateway || prevTopGw;
  }

  const authoritativeGw =
    (next.gateway && typeof next.gateway === 'object' && String(next.gateway.mode || '').trim() ? next.gateway : null) ||
    (next.configs?.openclaw?.gateway &&
    typeof next.configs.openclaw.gateway === 'object' &&
    String(next.configs.openclaw.gateway.mode || '').trim()
      ? next.configs.openclaw.gateway
      : null);

  if (authoritativeGw) {
    next.gateway = authoritativeGw;
    if (!next.configs || typeof next.configs !== 'object') next.configs = {};
    next.configs.openclaw = {
      ...(next.configs.openclaw && typeof next.configs.openclaw === 'object'
        ? next.configs.openclaw
        : { agentId: 'openclaw' }),
      agentId: 'openclaw',
      gateway: {
        ...(next.configs.openclaw?.gateway && typeof next.configs.openclaw.gateway === 'object'
          ? next.configs.openclaw.gateway
          : {}),
        ...authoritativeGw,
      },
    };
  }

  const isGatewayWrite = Boolean(
    patch.gateway !== undefined ||
      patch.configs?.openclaw !== undefined ||
      contextLabel.toLowerCase().includes('gateway') ||
      contextLabel.toLowerCase().includes('openclaw')
  );

  if (clobberPrevented) {
    logServerPersistenceGatewayAudit('CLOBBER_PREVENTED', contextLabel, next, getPersistenceTargetPaths());
  }

  return { next, isGatewayWrite, clobberPrevented };
}

export function normalizePersistenceVersionsAndSecrets(data: Record<string, any>): {
  sanitizedData: Record<string, any>;
  sanitizedFields: string[];
} {
  const { sanitized, sanitizedFields } = sanitizeConfigPreSave(data, 'clawdock');
  const nextObj = sanitized && typeof sanitized === 'object' ? { ...sanitized } : {};

  if (nextObj.configs && typeof nextObj.configs === 'object') {
    const nextConfigs = { ...nextObj.configs };
    for (const aid of ['picoclaw', 'zeroclaw'] as const) {
      const cfg = nextConfigs[aid];
      if (cfg && typeof cfg === 'object' && typeof cfg.version === 'string') {
        nextConfigs[aid] = {
          ...cfg,
          version: convertLegacyVersionToInt(cfg.version, aid),
        };
      }
    }
    nextObj.configs = nextConfigs;
  }

  return { sanitizedData: nextObj, sanitizedFields };
}

export function saveClawdockPersistenceWithMigrator(
  configMigrator: SqliteSchemaMigrator | null,
  data: Record<string, any>,
  contextLabel = 'saveClawdockPersistence',
  forceGatewayAudit = false
): void {
  const { sanitizedData, sanitizedFields } = normalizePersistenceVersionsAndSecrets(data);
  const targetPaths = getPersistenceTargetPaths();
  const shouldAudit =
    forceGatewayAudit ||
    Boolean(sanitizedData?.gateway || sanitizedData?.configs?.openclaw?.gateway) ||
    contextLabel.toLowerCase().includes('gateway') ||
    contextLabel.toLowerCase().includes('openclaw');
  if (shouldAudit) {
    logServerPersistenceGatewayAudit('PRE_WRITE', contextLabel, loadClawdockPersistence(), targetPaths);
  }
  const serialized = JSON.stringify(sanitizedData, null, 2);
  for (const pFile of targetPaths) {
    try {
      fs.mkdirSync(path.dirname(pFile), { recursive: true });
      fs.writeFileSync(pFile, serialized, 'utf8');
    } catch (e) {
      console.error(`Failed to save persistence data to ${pFile}:`, e);
    }
  }
  if (configMigrator && sanitizedFields.length > 0) {
    try {
      configMigrator.recordRuntimeSanitization('persistence', targetPaths[0] || 'persistence.json', sanitizedFields);
    } catch {}
  }
  if (shouldAudit) {
    logServerPersistenceGatewayAudit('POST_WRITE', contextLabel, loadClawdockPersistence(), targetPaths);
  }
}
