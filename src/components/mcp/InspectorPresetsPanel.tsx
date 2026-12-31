import React, { useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AssertionEvalSummary,
  InspectorAssertion,
  InspectorAssertionKind,
  InspectorPreset,
} from '../../utils/mcpSchemaHelpers';

export interface SuiteRunRecord {
  presetId: string;
  presetName: string;
  toolName: string;
  agentId: string;
  latencyMs: number;
  isError: boolean;
  summary: AssertionEvalSummary;
  message: string;
}

interface InspectorPresetsPanelProps {
  presets: InspectorPreset[];
  currentToolName: string;
  currentTargetAgent: string;
  currentTransport: 'stdio' | 'http';
  currentPayloadValid: boolean;
  isSavingPreset: boolean;
  isRunningSuite: boolean;
  suiteResults: SuiteRunRecord[];
  onSavePreset: (name: string, assertions: InspectorAssertion[]) => Promise<void>;
  onLoadPreset: (preset: InspectorPreset) => void;
  onDeletePreset: (presetId: string) => Promise<void>;
  onRunPreset: (preset: InspectorPreset) => Promise<void>;
  onRunAllPresets: () => Promise<void>;
}

const ASSERTION_LABELS: Record<InspectorAssertionKind, string> = {
  not_error: 'No error returned',
  contains_text: 'Response contains text',
  max_latency_ms: 'Max latency (ms)',
  json_key_exists: 'JSON key exists (dot path)',
};

export const InspectorPresetsPanel: React.FC<InspectorPresetsPanelProps> = ({
  presets,
  currentToolName,
  currentTargetAgent,
  currentTransport,
  currentPayloadValid,
  isSavingPreset,
  isRunningSuite,
  suiteResults,
  onSavePreset,
  onLoadPreset,
  onDeletePreset,
  onRunPreset,
  onRunAllPresets,
}) => {
  const [presetName, setPresetName] = useState<string>('');
  const [draftAssertions, setDraftAssertions] = useState<InspectorAssertion[]>([
    { id: 'default-not-err', kind: 'not_error', value: '' },
  ]);
  const [newKind, setNewKind] = useState<InspectorAssertionKind>('contains_text');
  const [newValue, setNewValue] = useState<string>('');

  const addAssertion = () => {
    if (newKind !== 'not_error' && !newValue.trim()) return;
    setDraftAssertions((prev) => [
      ...prev.slice(0, 11),
      { id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, kind: newKind, value: newValue.trim() },
    ]);
    setNewValue('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = presetName.trim();
    if (!trimmed || !currentToolName || !currentPayloadValid) return;
    await onSavePreset(trimmed, draftAssertions);
    setPresetName('');
  };

  const suitePassedCount = suiteResults.filter((r) => !r.isError && r.summary.allPassed).length;

  return (
    <div className="space-y-5">
      {/* Save Current Tool as Preset */}
      <form
        onSubmit={(e) => void handleSave(e)}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h5 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Save Current Request as Preset
            </h5>
            <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              {currentToolName || 'no tool'} · {currentTransport} · {currentTargetAgent}
            </p>
          </div>
          <button
            type="submit"
            disabled={isSavingPreset || !presetName.trim() || !currentToolName || !currentPayloadValid}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <BookmarkPlus className="w-3.5 h-3.5" />
            <span>{isSavingPreset ? 'Saving…' : 'Save Preset'}</span>
          </button>
        </div>

        <input
          type="text"
          aria-label="Preset name"
          value={presetName}
          onChange={(e) => setPresetName(e.target.value)}
          placeholder="e.g. EverOS memory search smoke test"
          maxLength={80}
          className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />

        {/* Assertion Builder */}
        <div className="space-y-2">
          <div className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
            Assertions ({draftAssertions.length})
          </div>
          {draftAssertions.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {draftAssertions.map((a) => (
                <span
                  key={a.id}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-mono text-slate-700 dark:text-slate-200"
                >
                  <span>
                    {ASSERTION_LABELS[a.kind]}
                    {a.value ? `: ${a.value}` : ''}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove assertion ${ASSERTION_LABELS[a.kind]}`}
                    onClick={() => setDraftAssertions((prev) => prev.filter((item) => item.id !== a.id))}
                    className="text-slate-400 hover:text-rose-500 cursor-pointer"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2">
            <select
              aria-label="Assertion type"
              value={newKind}
              onChange={(e) => setNewKind(e.target.value as InspectorAssertionKind)}
              className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-200"
            >
              {(Object.keys(ASSERTION_LABELS) as InspectorAssertionKind[]).map((k) => (
                <option key={k} value={k}>
                  {ASSERTION_LABELS[k]}
                </option>
              ))}
            </select>
            {newKind !== 'not_error' && (
              <input
                type="text"
                aria-label="Assertion value"
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
                placeholder={
                  newKind === 'max_latency_ms'
                    ? '2000'
                    : newKind === 'json_key_exists'
                      ? 'result.content'
                      : 'expected substring'
                }
                className="flex-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-slate-100"
              />
            )}
            <button
              type="button"
              onClick={addAssertion}
              className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add</span>
            </button>
          </div>
        </div>
      </form>

      {/* Saved Presets & Smoke Suite Controls */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h5 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Saved Presets &amp; Smoke Suite ({presets.length})
          </h5>
          <button
            type="button"
            id="inspector-run-suite-btn"
            disabled={isRunningSuite || presets.length === 0}
            onClick={() => void onRunAllPresets()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isRunningSuite ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            <span>{isRunningSuite ? 'Running Suite…' : 'Run All Presets'}</span>
          </button>
        </div>

        {presets.length > 0 ? (
          <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            {presets.map((preset) => (
              <div
                key={preset.id}
                className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {preset.name}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    {preset.toolName} · {preset.transport} · {preset.agentId} · {preset.assertions.length} assertion
                    {preset.assertions.length === 1 ? '' : 's'}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onLoadPreset(preset)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Upload className="w-3 h-3" />
                    <span>Load</span>
                  </button>
                  <button
                    type="button"
                    disabled={isRunningSuite}
                    onClick={() => void onRunPreset(preset)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-[11px] font-medium cursor-pointer"
                  >
                    <Play className="w-3 h-3" />
                    <span>Run</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete preset ${preset.name}`}
                    onClick={() => void onDeletePreset(preset.id)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400 border border-dashed border-slate-300 dark:border-slate-700 rounded-xl">
            No saved presets yet. Save a configured tool call above to build a reusable smoke suite.
          </p>
        )}
      </div>

      {/* Smoke Suite Run Results */}
      {suiteResults.length > 0 && (
        <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between text-xs">
            <h5 className="font-semibold text-slate-900 dark:text-slate-100">
              Latest Suite Run
            </h5>
            <span className="font-mono text-slate-600 dark:text-slate-400 tabular-nums">
              {suitePassedCount}/{suiteResults.length} passed
            </span>
          </div>
          <div className="space-y-2">
            {suiteResults.map((item) => {
              const ok = !item.isError && item.summary.allPassed;
              return (
                <div
                  key={`${item.presetId}-${item.latencyMs}`}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-1.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                      {ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
                      )}
                      <span>{item.presetName}</span>
                    </div>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                      {item.agentId} · {item.latencyMs}ms · {item.summary.passed}/{item.summary.total} assertions
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400">{item.message}</p>
                  {item.summary.details.length > 0 && (
                    <ul className="space-y-0.5 text-[11px] font-mono">
                      {item.summary.details.map((d) => (
                        <li
                          key={d.id}
                          className={
                            d.passed
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-rose-700 dark:text-rose-400'
                          }
                        >
                          {d.passed ? 'PASS' : 'FAIL'} · {ASSERTION_LABELS[d.kind]} — {d.reason}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
