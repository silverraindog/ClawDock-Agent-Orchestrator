import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  CloudDownload,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { applyAgentUpdate } from '../utils/agentUpdate';
import type { AgentId } from '../types';
import { ConfirmActionModal, useConfirmDialog } from './ConfirmActionModal';
import { apiFetch } from '../utils/api/core';

type UpdateAgentKey = 'hermes' | 'zeroclaw' | 'openclaw' | 'picoclaw';

interface RegistryCheckItem {
  agentId: AgentId;
  updateId: string;
  name: string;
  image: string;
  tag: string;
  localDigest: string | null;
  remoteDigest: string | null;
  updateAvailable: boolean;
  status: 'up-to-date' | 'update-available' | 'not-pulled' | 'error';
  error?: string;
  checkedAt: string;
}

const AGENT_KEY_MAP: Record<AgentId, UpdateAgentKey> = {
  'hermes-agent': 'hermes',
  zeroclaw: 'zeroclaw',
  openclaw: 'openclaw',
  picoclaw: 'picoclaw',
};

const NAME_MAP: Record<UpdateAgentKey, string> = {
  hermes: 'Hermes',
  zeroclaw: 'ZeroClaw',
  openclaw: 'OpenClaw',
  picoclaw: 'PicoClaw',
};

const DEFAULT_AGENT_ROWS: Array<{ agentId: AgentId; name: string; image: string; key: UpdateAgentKey }> = [
  { agentId: 'hermes-agent', name: 'Hermes', image: 'docker.io/nousresearch/hermes-agent:latest', key: 'hermes' },
  { agentId: 'zeroclaw', name: 'ZeroClaw', image: 'ghcr.io/zeroclaw-labs/zeroclaw:latest', key: 'zeroclaw' },
  { agentId: 'openclaw', name: 'OpenClaw', image: 'ghcr.io/openclaw/openclaw:latest', key: 'openclaw' },
  { agentId: 'picoclaw', name: 'PicoClaw', image: 'sipeed/picoclaw:launcher', key: 'picoclaw' },
];

function shortDigest(digest: string | null | undefined): string {
  if (!digest) return '—';
  const cleaned = digest.replace(/^sha256:/i, '');
  return `sha256:${cleaned.slice(0, 12)}`;
}

function formatCheckedTime(iso: string | null): string {
  if (!iso) return 'Not checked yet';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return iso;
  }
}

export function VerifiedUpdatesTab({ selectedAgentId }: { selectedAgentId: AgentId }) {
  const [updating, setUpdating] = useState<UpdateAgentKey | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const [checkingRegistry, setCheckingRegistry] = useState(false);
  const [registryError, setRegistryError] = useState<string | null>(null);
  const [registryResults, setRegistryResults] = useState<Record<string, RegistryCheckItem>>({});
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const [rollbackRow, setRollbackRow] = useState<{ agentId: AgentId; name: string; image: string } | null>(null);
  const [rollbackTag, setRollbackTag] = useState('0.29.0');
  const [rollbackBusy, setRollbackBusy] = useState(false);
  const { openConfirm, confirmProps } = useConfirmDialog(updating !== null || rollbackBusy);

  const agent = AGENT_KEY_MAP[selectedAgentId] || 'hermes';
  const name = NAME_MAP[agent];

  const executeUpdateAgent = async (targetAgent: UpdateAgentKey, targetName: string) => {
    setUpdating(targetAgent);
    setMessage('');
    setError(false);
    try {
      const containerId = await applyAgentUpdate(targetAgent);
      setMessage(
        `${targetName} was recreated with the pulled latest image (container ${containerId}). Application health was not verified.`
      );
    } catch (e) {
      setError(true);
      setMessage(e instanceof Error ? e.message : 'Update failed.');
    } finally {
      setUpdating(null);
    }
  };

  const promptUpdateAgent = (targetAgent: UpdateAgentKey, targetName: string) => {
    openConfirm({
      title: `Update ${targetName} to latest`,
      message: `Pull the official ${targetName} latest image and recreate its container? This interrupts ${targetName} and will start it if stopped. Back up its data first; updates may migrate state.`,
      confirmLabel: `Update ${targetName}`,
      tone: 'warning',
      onConfirm: () => executeUpdateAgent(targetAgent, targetName),
    });
  };

  const handleCheckRegistryUpdates = async () => {
    setCheckingRegistry(true);
    setRegistryError(null);
    try {
      const res = await apiFetch('/api/updates/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({}),
        timeoutMs: 20000,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || data?.detail || `Registry check failed (HTTP ${res.status}).`);
      }
      const list: RegistryCheckItem[] = Array.isArray(data?.results)
        ? data.results
        : Array.isArray(data?.updates)
          ? data.updates
          : [];
      const nextMap: Record<string, RegistryCheckItem> = {};
      for (const item of list) {
        if (item?.agentId) {
          nextMap[item.agentId] = item;
        }
      }
      setRegistryResults(nextMap);
      setLastCheckedAt(typeof data?.checkedAt === 'string' ? data.checkedAt : new Date().toISOString());
    } catch (e) {
      setRegistryError(e instanceof Error ? e.message : 'Unable to check container registries.');
    } finally {
      setCheckingRegistry(false);
    }
  };

  const handleRollback = async (dryRun: boolean) => {
    if (!rollbackRow) return;
    const tag = rollbackTag.trim();
    if (!tag) return;
    setRollbackBusy(true);
    setMessage('');
    setError(false);
    try {
      const res = await apiFetch(`/api/agents/${rollbackRow.agentId}/rollback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          tag,
          version: tag.startsWith('v') ? tag : `v${tag}`,
          dryRun,
        }),
        timeoutMs: 30000,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.detail || data?.message || data?.error || `Rollback failed (HTTP ${res.status}).`);
      }
      setMessage(data?.message || `${rollbackRow.name} rollback to ${tag} completed.`);
      if (!dryRun) {
        setRollbackRow(null);
      }
    } catch (e) {
      setError(true);
      setMessage(e instanceof Error ? e.message : 'Rollback request failed.');
    } finally {
      setRollbackBusy(false);
    }
  };

  const renderStatusBadge = (item: RegistryCheckItem | undefined) => {
    if (!item) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300/60 dark:border-slate-700/60">
          Unchecked
        </span>
      );
    }
    if (item.status === 'up-to-date') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
          <CheckCircle2 className="w-3 h-3" />
          Up to date
        </span>
      );
    }
    if (item.status === 'update-available') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-200 border border-amber-500/35">
          <ArrowUpCircle className="w-3 h-3" />
          Update available
        </span>
      );
    }
    if (item.status === 'not-pulled') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30">
          <CloudDownload className="w-3 h-3" />
          Local digest unavailable
        </span>
      );
    }
    return (
      <span
        title={item.error || 'Registry lookup failed'}
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/30"
      >
        <AlertCircle className="w-3 h-3" />
        Check failed
      </span>
    );
  };

  return (
    <div className="space-y-6">
      <section className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">System Updates</h2>
            <p className="text-sm text-slate-700 dark:text-slate-300">
              Update {name} after migration to this Compose project. This pulls the official latest image
              and recreates the container, starting it if stopped.
              Back up data first; application health and rollback are not automatic.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              data-testid="check-registry-updates-btn"
              onClick={handleCheckRegistryUpdates}
              disabled={checkingRegistry || updating !== null}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-sm font-semibold disabled:opacity-50 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${checkingRegistry ? 'animate-spin' : ''}`} />
              <span>{checkingRegistry ? 'Checking registries…' : 'Check for Updates'}</span>
            </button>
            <button
              type="button"
              onClick={() => promptUpdateAgent(agent, name)}
              disabled={updating !== null}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold disabled:opacity-50 transition-colors cursor-pointer"
            >
              {updating
                ? updating === agent
                  ? `Updating ${name}…`
                  : 'Another update is running…'
                : `Update ${name} to latest`}
            </button>
          </div>
        </div>
        {message && (
          <p role={error ? 'alert' : 'status'} className={`text-sm ${error ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
            {message}
          </p>
        )}
      </section>

      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Official Agent Image Digests</h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Compares local Docker image digests against Docker Hub and GitHub Container Registry manifests.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-600 dark:text-slate-400 tabular-nums">
            Last checked: {formatCheckedTime(lastCheckedAt)}
          </span>
        </div>

        {registryError && (
          <div role="alert" className="mx-6 mt-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{registryError}</span>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50/80 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-600 dark:text-slate-400">
              <tr>
                <th className="px-6 py-3 font-semibold">Agent</th>
                <th className="px-4 py-3 font-semibold">Official Image</th>
                <th className="px-4 py-3 font-semibold">Local Digest</th>
                <th className="px-4 py-3 font-semibold">Registry Digest</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-6 py-3 font-semibold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
              {DEFAULT_AGENT_ROWS.map((row) => {
                const item = registryResults[row.agentId];
                const isSelected = row.agentId === selectedAgentId;
                return (
                  <tr
                    key={row.agentId}
                    className={isSelected ? 'bg-indigo-500/5' : 'hover:bg-slate-200/70 dark:hover:bg-slate-800/30 transition-colors'}
                  >
                    <td className="px-6 py-3.5 font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <span>{row.name}</span>
                        {isSelected && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30">
                            Active
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3.5 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">{row.image}</td>
                    <td
                      className="px-4 py-3.5 font-mono text-slate-600 dark:text-slate-400 tabular-nums whitespace-nowrap"
                      title={item?.localDigest || undefined}
                    >
                      {shortDigest(item?.localDigest)}
                    </td>
                    <td
                      className="px-4 py-3.5 font-mono text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap"
                      title={item?.remoteDigest || undefined}
                    >
                      {shortDigest(item?.remoteDigest)}
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <div className="space-y-1">
                        {renderStatusBadge(item)}
                        {item?.status === 'error' && item.error && (
                          <div className="text-[10px] text-rose-400/90 max-w-xs truncate" title={item.error}>
                            {item.error}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-3.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          data-testid={`rollback-agent-btn-${row.agentId}`}
                          disabled={updating !== null || rollbackBusy}
                          onClick={() => setRollbackRow({ agentId: row.agentId, name: row.name, image: row.image })}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 disabled:opacity-50 cursor-pointer"
                          title={`Roll back ${row.name} container image to an earlier tag`}
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Rollback</span>
                        </button>
                        <button
                          type="button"
                          disabled={updating !== null}
                          onClick={() => promptUpdateAgent(row.key, row.name)}
                          className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-colors disabled:opacity-50 cursor-pointer ${
                            item?.updateAvailable
                              ? 'bg-indigo-600 hover:bg-indigo-500 text-white'
                              : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700'
                          }`}
                        >
                          {updating === row.key ? 'Updating…' : 'Update'}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {rollbackRow && (
        <section
          data-testid="image-rollback-panel"
          className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-amber-500/35 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <RotateCcw className="w-4 h-4 text-amber-500" />
                <span>Roll Back {rollbackRow.name} Image</span>
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 font-mono">
                Target repository: {rollbackRow.image.split(':')[0]}:{rollbackTag || 'tag'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setRollbackRow(null)}
              className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300 flex items-center gap-2">
              <span>Target Image Tag:</span>
              <input
                type="text"
                value={rollbackTag}
                onChange={(e) => setRollbackTag(e.target.value)}
                placeholder="0.29.0"
                className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono text-xs text-slate-900 dark:text-slate-100 w-36"
              />
            </label>
            <button
              type="button"
              onClick={() => void handleRollback(true)}
              disabled={rollbackBusy || !rollbackTag.trim()}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 disabled:opacity-50 cursor-pointer"
            >
              {rollbackBusy ? 'Running…' : 'Preview Dry Run'}
            </button>
            <button
              type="button"
              onClick={() => void handleRollback(false)}
              disabled={rollbackBusy || !rollbackTag.trim()}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-600 hover:bg-amber-500 text-white disabled:opacity-50 cursor-pointer"
            >
              {rollbackBusy ? 'Rolling Back…' : 'Execute Rollback'}
            </button>
          </div>
        </section>
      )}

      <ConfirmActionModal {...confirmProps} testId="verified-update-confirm-modal" />
    </div>
  );
}
