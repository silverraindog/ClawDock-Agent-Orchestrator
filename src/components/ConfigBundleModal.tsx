import React, { useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  FileJson,
  Lock,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import type { AgentFullConfig, AgentId } from '../types';
import { copyTextToClipboard } from '../utils/clipboard';
import {
  ClawDockConfigBundle,
  exportConfigBundle,
  mergeImportedAgentConfig,
  parseConfigBundle,
} from '../utils/configBundle';
import { computeConfigDiff } from '../utils/configDiff';
import { useModalEscape } from '../utils/useModalEscape';
import { ConfigDiffViewer } from './ConfigDiffViewer';

const AGENT_LABELS: Record<AgentId, string> = {
  'hermes-agent': 'Hermes Agent',
  zeroclaw: 'ZeroClaw',
  openclaw: 'OpenClaw',
  picoclaw: 'PicoClaw',
};

export interface ConfigBundleModalProps {
  isOpen: boolean;
  onClose: () => void;
  configs: Record<AgentId, AgentFullConfig>;
  presets?: unknown[];
  appVersion?: string;
  onImportConfigs: (mergedAgents: Partial<Record<AgentId, AgentFullConfig>>, bundle: ClawDockConfigBundle) => void;
}

export const ConfigBundleModal: React.FC<ConfigBundleModalProps> = ({
  isOpen,
  onClose,
  configs,
  presets,
  appVersion,
  onImportConfigs,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  useModalEscape(isOpen, onClose, false, dialogRef);

  const [mode, setMode] = useState<'export' | 'import'>('export');
  const [copied, setCopied] = useState(false);
  const [rawImport, setRawImport] = useState('');
  const [selectedImportAgents, setSelectedImportAgents] = useState<Record<string, boolean>>({});
  const [previewAgentId, setPreviewAgentId] = useState<AgentId | null>(null);

  const exportResult = useMemo(
    () => exportConfigBundle({ configs, presets, appVersion }),
    [configs, presets, appVersion]
  );
  const serializedExport = useMemo(() => JSON.stringify(exportResult.bundle, null, 2), [exportResult]);

  const parsedImport = useMemo(() => {
    if (!rawImport.trim()) return null;
    return parseConfigBundle(rawImport);
  }, [rawImport]);

  const importedAgentIds = useMemo<AgentId[]>(() => {
    if (!parsedImport || !parsedImport.ok) return [];
    return Object.keys(parsedImport.bundle.agents) as AgentId[];
  }, [parsedImport]);

  const activePreviewAgent: AgentId | null = useMemo(() => {
    if (previewAgentId && importedAgentIds.includes(previewAgentId)) return previewAgentId;
    return importedAgentIds[0] || null;
  }, [previewAgentId, importedAgentIds]);

  const previewDiffEntries = useMemo(() => {
    if (!parsedImport || !parsedImport.ok || !activePreviewAgent) return [];
    const incoming = parsedImport.bundle.agents[activePreviewAgent];
    if (!incoming) return [];
    const merged = mergeImportedAgentConfig(
      activePreviewAgent,
      configs[activePreviewAgent],
      incoming,
      parsedImport.bundle.redactedFields
    );
    return computeConfigDiff(configs[activePreviewAgent], merged);
  }, [parsedImport, activePreviewAgent, configs]);

  if (!isOpen) return null;

  const isAgentChecked = (id: AgentId) => selectedImportAgents[id] !== false;

  const handleLoadImportText = (text: string) => {
    setRawImport(text);
    const check = parseConfigBundle(text);
    if (check.ok) {
      const nextSel: Record<string, boolean> = {};
      for (const id of Object.keys(check.bundle.agents)) {
        nextSel[id] = true;
      }
      setSelectedImportAgents(nextSel);
      setPreviewAgentId((Object.keys(check.bundle.agents)[0] as AgentId) || null);
    }
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      handleLoadImportText(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.readAsText(file);
    event.target.value = '';
  };

  const handleDownloadJson = () => {
    const blob = new Blob([serializedExport], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `clawdock-config-backup-${dateStamp}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyJson = async () => {
    const ok = await copyTextToClipboard(serializedExport);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleApplyImport = () => {
    if (!parsedImport || !parsedImport.ok) return;
    const mergedAgents: Partial<Record<AgentId, AgentFullConfig>> = {};
    for (const id of importedAgentIds) {
      if (!isAgentChecked(id)) continue;
      const incoming = parsedImport.bundle.agents[id];
      if (!incoming) continue;
      mergedAgents[id] = mergeImportedAgentConfig(
        id,
        configs[id],
        incoming,
        parsedImport.bundle.redactedFields
      );
    }
    if (Object.keys(mergedAgents).length === 0) return;
    onImportConfigs(mergedAgents, parsedImport.bundle);
    setRawImport('');
    onClose();
  };

  const checkedCount = importedAgentIds.filter((id) => isAgentChecked(id)).length;

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="config-bundle-modal"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden"
      >
        <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-500/20">
              <FileJson className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            </div>
            <div>
              <h3 id={titleId} className="text-sm font-bold text-slate-900 dark:text-white">
                Portable Configuration Backup
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-slate-400">
                Export secret-redacted JSON snapshots or import into the editor for review
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close config backup modal"
            onClick={onClose}
            className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white p-1.5 hover:bg-slate-200/70 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-4 flex items-center gap-2 border-b border-slate-200/80 dark:border-slate-800/80 pb-3">
          <button
            type="button"
            onClick={() => setMode('export')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              mode === 'export'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100/90 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
            }`}
          >
            <Download className="w-3.5 h-3.5" />
            Export Backup
          </button>
          <button
            type="button"
            onClick={() => setMode('import')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              mode === 'import'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100/90 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            Import Backup
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {mode === 'export' ? (
            <>
              <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-start gap-2.5 text-xs text-emerald-800 dark:text-emerald-200">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold text-emerald-100">Secrets automatically redacted.</span>{' '}
                  Raw API keys, tokens, passwords, and webhook secrets are stripped from the export ({exportResult.redactedCount}{' '}
                  field{exportResult.redactedCount === 1 ? '' : 's'} cleared). Environment references such as{' '}
                  <code className="font-mono text-emerald-700 dark:text-emerald-300">env:OPENAI_API_KEY</code> and{' '}
                  <code className="font-mono text-emerald-700 dark:text-emerald-300">{'${TOKEN}'}</code> are preserved.
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">{exportResult.agentCount}</div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">Agents</div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">{exportResult.presetCount}</div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">Presets</div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="text-lg font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {exportResult.redactedCount}
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">Secrets Redacted</div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-hidden">
                <div className="px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
                  <span className="font-mono">clawdock-config-backup.json</span>
                  <span className="tabular-nums">{(serializedExport.length / 1024).toFixed(1)} KB</span>
                </div>
                <pre className="p-3.5 max-h-60 overflow-auto text-[11px] font-mono text-slate-700 dark:text-slate-300 leading-relaxed">
                  {serializedExport}
                </pre>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-700 dark:text-slate-300">
                  Choose a backup <code className="font-mono text-slate-800 dark:text-slate-200">.json</code> file or paste its contents below.
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Select JSON File
                </button>
              </div>

              <textarea
                value={rawImport}
                onChange={(e) => handleLoadImportText(e.target.value)}
                rows={5}
                placeholder='{"schemaVersion": 1, "agents": { ... }}'
                aria-label="Paste configuration backup JSON"
                className="w-full rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus:border-indigo-500 focus:outline-none p-3 font-mono text-xs text-slate-800 dark:text-slate-200 placeholder:text-slate-600"
              />

              {parsedImport && 'error' in parsedImport && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{parsedImport.error}</span>
                </div>
              )}

              {parsedImport && parsedImport.ok && (
                <div className="space-y-3">
                  <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/25 flex items-start gap-2 text-xs text-indigo-800 dark:text-indigo-200">
                    <Lock className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                    <span>
                      Valid backup containing {importedAgentIds.length} agent
                      {importedAgentIds.length === 1 ? '' : 's'}. Existing local API keys and tokens are kept when omitted in the backup. Imported edits stay unsaved until you press{' '}
                      <strong className="text-slate-900 dark:text-white">Save &amp; Review</strong>.
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider">
                      Agents to load into editor
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {importedAgentIds.map((id) => {
                        const checked = isAgentChecked(id);
                        const isPreviewing = activePreviewAgent === id;
                        return (
                          <div
                            key={id}
                            className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs ${
                              isPreviewing
                                ? 'bg-indigo-500/10 border-indigo-500/40'
                                : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800'
                            }`}
                          >
                            <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setSelectedImportAgents((prev) => ({ ...prev, [id]: e.target.checked }))
                                }
                                className="rounded border-slate-600 bg-white dark:bg-slate-900 text-indigo-500 focus:ring-indigo-500"
                              />
                              <span className="font-medium text-slate-900 dark:text-white truncate">{AGENT_LABELS[id] || id}</span>
                            </label>
                            <button
                              type="button"
                              onClick={() => setPreviewAgentId(id)}
                              className="text-[11px] font-medium text-indigo-700 dark:text-indigo-300 hover:text-indigo-800 dark:hover:text-indigo-200 cursor-pointer shrink-0"
                            >
                              {isPreviewing ? 'Previewing' : 'Preview diff'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {activePreviewAgent && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                        Diff preview for {AGENT_LABELS[activePreviewAgent] || activePreviewAgent}
                      </div>
                      <ConfigDiffViewer entries={previewDiffEntries} />
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer"
          >
            Close
          </button>
          {mode === 'export' ? (
            <>
              <button
                type="button"
                onClick={handleCopyJson}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-800 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied JSON' : 'Copy JSON'}
              </button>
              <button
                type="button"
                onClick={handleDownloadJson}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Download JSON Backup
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={!parsedImport || !parsedImport.ok || checkedCount === 0}
              onClick={handleApplyImport}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Apply to Editor ({checkedCount})
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
