import type { AgentFullConfig, AgentId, LastKnownGoodConfigSnapshot } from '../types';
import { PreflightReport, runConfigPreflight } from './configPreflight';

export type ConfigDiffKind = 'added' | 'removed' | 'changed';

export interface ConfigDiffEntry {
  path: string;
  kind: ConfigDiffKind;
  before: string;
  after: string;
  sensitive: boolean;
}

export interface ConfigSnapshotRecord {
  id: string;
  agentId: AgentId;
  createdAt: string;
  label: string;
  config: AgentFullConfig;
}

const SNAPSHOT_STORAGE_PREFIX = 'clawdock_config_snapshots_v1_';
export const MAX_SNAPSHOTS_PER_AGENT = 6;

const SENSITIVE_KEY_RE = /(token|secret|apikey|api_key|password|authorization|auth_token)/i;

function isSensitivePath(path: string): boolean {
  const leaf = path.split('.').pop() || path;
  return SENSITIVE_KEY_RE.test(leaf);
}

function formatValue(value: unknown, sensitive: boolean): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'string') {
    if (!value) return '""';
    if (sensitive && !value.startsWith('env:') && !value.startsWith('${')) {
      if (value.length <= 6) return '••••••';
      return `${value.slice(0, 3)}••••${value.slice(-2)}`;
    }
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function walkDiff(
  prev: unknown,
  next: unknown,
  path: string,
  out: ConfigDiffEntry[]
): void {
  if (Object.is(prev, next)) return;

  if (Array.isArray(prev) && Array.isArray(next)) {
    const prevJson = JSON.stringify(prev);
    const nextJson = JSON.stringify(next);
    if (prevJson !== nextJson) {
      const sensitive = isSensitivePath(path);
      out.push({
        path,
        kind: 'changed',
        before: formatValue(prev, sensitive),
        after: formatValue(next, sensitive),
        sensitive,
      });
    }
    return;
  }

  if (isPlainObject(prev) && isPlainObject(next)) {
    const keys = Array.from(new Set([...Object.keys(prev), ...Object.keys(next)])).sort();
    for (const key of keys) {
      const childPath = path ? `${path}.${key}` : key;
      const hasPrev = Object.prototype.hasOwnProperty.call(prev, key);
      const hasNext = Object.prototype.hasOwnProperty.call(next, key);
      if (!hasPrev && hasNext) {
        const sensitive = isSensitivePath(childPath);
        out.push({
          path: childPath,
          kind: 'added',
          before: '—',
          after: formatValue(next[key], sensitive),
          sensitive,
        });
      } else if (hasPrev && !hasNext) {
        const sensitive = isSensitivePath(childPath);
        out.push({
          path: childPath,
          kind: 'removed',
          before: formatValue(prev[key], sensitive),
          after: '—',
          sensitive,
        });
      } else {
        walkDiff(prev[key], next[key], childPath, out);
      }
    }
    return;
  }

  const sensitive = isSensitivePath(path);
  out.push({
    path,
    kind: prev === undefined ? 'added' : next === undefined ? 'removed' : 'changed',
    before: formatValue(prev, sensitive),
    after: formatValue(next, sensitive),
    sensitive,
  });
}

export function computeConfigDiff(
  previous: Partial<AgentFullConfig> | Record<string, unknown> | null | undefined,
  next: Partial<AgentFullConfig> | Record<string, unknown> | null | undefined
): ConfigDiffEntry[] {
  const entries: ConfigDiffEntry[] = [];
  walkDiff(previous || {}, next || {}, '', entries);
  return entries;
}

function getStorageKey(agentId: AgentId): string {
  return `${SNAPSHOT_STORAGE_PREFIX}${agentId}`;
}

export function loadConfigSnapshots(agentId: AgentId): ConfigSnapshotRecord[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(getStorageKey(agentId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveConfigSnapshot(
  agentId: AgentId,
  config: AgentFullConfig,
  label = 'Pre-save snapshot'
): ConfigSnapshotRecord[] {
  const existing = loadConfigSnapshots(agentId);
  const serialized = JSON.stringify(config);
  if (existing.length > 0) {
    try {
      if (JSON.stringify(existing[0].config) === serialized) {
        return existing;
      }
    } catch {
      // Proceed to save a fresh snapshot if existing record cannot be serialized
    }
  }
  const snapshot: ConfigSnapshotRecord = {
    id: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    agentId,
    createdAt: new Date().toISOString(),
    label,
    config: JSON.parse(serialized) as AgentFullConfig,
  };
  const next = [snapshot, ...existing].slice(0, MAX_SNAPSHOTS_PER_AGENT);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(getStorageKey(agentId), JSON.stringify(next));
    } catch {
      // Ignore quota errors cleanly
    }
  }
  return next;
}

export function getLatestConfigSnapshot(agentId: AgentId): ConfigSnapshotRecord | null {
  const snaps = loadConfigSnapshots(agentId);
  return snaps.length > 0 ? snaps[0] : null;
}

export function deleteConfigSnapshot(
  agentId: AgentId,
  snapshotId: string
): ConfigSnapshotRecord[] {
  const next = loadConfigSnapshots(agentId).filter((snap) => snap.id !== snapshotId);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(getStorageKey(agentId), JSON.stringify(next));
    } catch {
      // Ignore quota errors cleanly
    }
  }
  return next;
}

export function unwrapConfigSnapshot(
  candidate:
    | LastKnownGoodConfigSnapshot
    | ConfigSnapshotRecord
    | Partial<AgentFullConfig>
    | Record<string, unknown>
    | null
    | undefined
): AgentFullConfig | null {
  if (!candidate || typeof candidate !== 'object') return null;
  const raw =
    'config' in candidate && candidate.config && typeof candidate.config === 'object'
      ? (candidate.config as AgentFullConfig)
      : (candidate as AgentFullConfig);
  if (!raw || typeof raw !== 'object') return null;
  try {
    return JSON.parse(JSON.stringify(raw)) as AgentFullConfig;
  } catch {
    return { ...raw };
  }
}

export type SaveReviewReason =
  | 'running-restart'
  | 'preflight-blockers'
  | 'preflight-warnings'
  | 'config-changed'
  | 'no-changes';

export interface SaveReviewInput {
  agentId: AgentId;
  nextConfig: Partial<AgentFullConfig> | Record<string, unknown>;
  baselineConfig?:
    | LastKnownGoodConfigSnapshot
    | ConfigSnapshotRecord
    | Partial<AgentFullConfig>
    | Record<string, unknown>
    | null;
  manualNativeContent?: string;
  baselineNativeContent?: string;
  isContainerRunning: boolean;
  restartContainer: boolean;
}

export interface SaveReviewDecision {
  shouldPrompt: boolean;
  reason: SaveReviewReason;
  preflightReport: PreflightReport;
  configDiff: ConfigDiffEntry[];
}

export function evaluateSaveReview(input: SaveReviewInput): SaveReviewDecision {
  const {
    agentId,
    nextConfig,
    baselineConfig,
    manualNativeContent,
    baselineNativeContent,
    isContainerRunning,
    restartContainer,
  } = input;

  const unwrappedBaseline = unwrapConfigSnapshot(baselineConfig) || {};
  const preflightReport = runConfigPreflight(agentId, nextConfig, {
    manualNativeContent,
    source: 'client',
  });
  const configDiff = computeConfigDiff(unwrappedBaseline, nextConfig);

  const hasNativeChange =
    typeof manualNativeContent === 'string' &&
    manualNativeContent.trim().length > 0 &&
    (baselineNativeContent === undefined || manualNativeContent !== baselineNativeContent);

  if (hasNativeChange) {
    configDiff.push({
      path: 'nativeConfig (raw)',
      kind: 'changed',
      before:
        baselineNativeContent !== undefined
          ? `${baselineNativeContent.length} chars`
          : 'Previous native file',
      after: `${manualNativeContent.length} chars`,
      sensitive: false,
    });
  }

  if (isContainerRunning && restartContainer) {
    return { shouldPrompt: true, reason: 'running-restart', preflightReport, configDiff };
  }
  if (preflightReport.blockers.length > 0) {
    return { shouldPrompt: true, reason: 'preflight-blockers', preflightReport, configDiff };
  }
  if (preflightReport.warnings.length > 0) {
    return { shouldPrompt: true, reason: 'preflight-warnings', preflightReport, configDiff };
  }
  if (configDiff.length > 0) {
    return { shouldPrompt: true, reason: 'config-changed', preflightReport, configDiff };
  }
  return { shouldPrompt: false, reason: 'no-changes', preflightReport, configDiff };
}

export function formatConfigDiffSummary(entries: ConfigDiffEntry[]): string {
  if (entries.length === 0) return 'No configuration changes detected.';
  const added = entries.filter((e) => e.kind === 'added').length;
  const removed = entries.filter((e) => e.kind === 'removed').length;
  const changed = entries.filter((e) => e.kind === 'changed').length;
  const parts: string[] = [];
  if (changed) parts.push(`${changed} changed`);
  if (added) parts.push(`${added} added`);
  if (removed) parts.push(`${removed} removed`);
  return parts.join(' · ');
}
