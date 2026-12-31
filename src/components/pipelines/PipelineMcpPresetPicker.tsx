import React, { useEffect, useState } from 'react';
import { Download, Plus, RefreshCw, Server, X } from 'lucide-react';
import { useModalEscape } from '../../utils/useModalEscape';
import { apiFetch } from '../../utils/api/core';
import {
  loadLocalInspectorPresets,
  type InspectorPreset,
} from '../../utils/mcpSchemaHelpers';

interface PipelineMcpPresetPickerProps {
  isOpen: boolean;
  onClose: () => void;
  onImportPreset: (preset: InspectorPreset) => void;
}

export const PipelineMcpPresetPicker: React.FC<PipelineMcpPresetPickerProps> = ({
  isOpen,
  onClose,
  onImportPreset,
}) => {
  const [presets, setPresets] = useState<InspectorPreset[]>([]);
  const [loading, setLoading] = useState(false);

  useModalEscape(isOpen, onClose);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    const local = loadLocalInspectorPresets();
    setPresets(local);
    setLoading(true);
    apiFetch('/api/mcp/inspector-presets')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !Array.isArray(data?.presets)) return;
        setPresets(data.presets);
      })
      .catch(() => {
        // Keep localStorage fallback presets
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Import saved MCP preset into pipeline"
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-xl w-full p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <Server className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              Import MCP Inspector Preset
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              Drop a saved MCP tool call directly onto the pipeline canvas with its arguments and target container.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close preset picker"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {loading && presets.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400 flex flex-col items-center gap-2">
            <RefreshCw className="w-5 h-5 animate-spin text-indigo-600 dark:text-indigo-400" />
            <span>Loading saved presets…</span>
          </div>
        ) : presets.length > 0 ? (
          <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden max-h-80 overflow-y-auto">
            {presets.map((preset) => (
              <div
                key={preset.id}
                className="px-3.5 py-3 flex items-center justify-between gap-3 bg-white dark:bg-slate-900"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {preset.name}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                    {preset.toolName} · {preset.transport} · {preset.agentId}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onImportPreset(preset);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Node</span>
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="py-10 px-4 text-center space-y-2 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-400">
            <Download className="w-5 h-5 mx-auto text-slate-400" />
            <p>
              No saved MCP presets found yet. Open <strong>MCP Catalog &amp; Stdio → Tool Inspector → Suite</strong> to save a preset first.
            </p>
          </div>
        )}

        <div className="flex justify-end pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
