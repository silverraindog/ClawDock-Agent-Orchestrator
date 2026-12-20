import React from 'react';
import type { AgentFullConfig, AgentId, LastKnownGoodConfigSnapshot } from '../../types';
import { applySingleFix, type ConfigValidationResult } from '../../utils/configValidator';
import { parseNativeConfigToSchema } from '../../utils/configParser';
import { InlineDiagnosticsEditor } from '../InlineDiagnosticsEditor';
import { ZeroClawRepair } from '../ZeroClawRepair';
import { YamlEditor } from '../YamlEditor';

export interface ConfigNativeSubTabProps {
  agentId: AgentId;
  safeConfig: AgentFullConfig;
  fileName: string;
  nativeFormat: 'yaml' | 'toml' | 'json';
  nativeContent: string;
  diagnostics: ConfigValidationResult;
  lastKnownGoodSnapshot: LastKnownGoodConfigSnapshot | null;
  onManualContentChange: (value: string) => void;
  onSyncFromLiveFile: () => Promise<void> | void;
  onRefreshTomlPreview: () => void;
  onRegenerateFromUi: () => void;
  onChangeConfig: (next: AgentFullConfig) => void;
  onRestoreLastKnownGood?: (agentId?: AgentId) => void;
}

export const ConfigNativeSubTab: React.FC<ConfigNativeSubTabProps> = ({
  agentId,
  safeConfig,
  fileName,
  nativeFormat,
  nativeContent,
  diagnostics,
  lastKnownGoodSnapshot,
  onManualContentChange,
  onSyncFromLiveFile,
  onRefreshTomlPreview,
  onRegenerateFromUi,
  onChangeConfig,
  onRestoreLastKnownGood,
}) => {
  return (
    <div className="space-y-4">
      {(agentId === 'zeroclaw' || agentId === 'openclaw') && <ZeroClawRepair key={agentId} agent={agentId} />}
      {agentId === 'zeroclaw' && (
        <div className="bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="text-xs text-slate-700 dark:text-slate-300 font-semibold">
              Generated <code className="text-indigo-700 dark:text-indigo-300 font-mono">config.toml</code> Preview from UI Settings
            </div>
            <button
              type="button"
              onClick={onRefreshTomlPreview}
              className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-indigo-700 dark:text-indigo-300 border border-slate-200 dark:border-slate-700 cursor-pointer"
            >
              Refresh TOML Preview
            </button>
          </div>
          <pre className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] font-mono text-slate-800 dark:text-slate-300 overflow-x-auto max-h-80">
            {nativeContent}
          </pre>
        </div>
      )}
      {agentId !== 'zeroclaw' && (
        <>
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="text-xs text-slate-600 dark:text-slate-400">
              Live editing <code className="text-indigo-700 dark:text-indigo-300 font-mono">{fileName}</code> ({nativeFormat.toUpperCase()})
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onSyncFromLiveFile}
                className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Pull From Disk
              </button>
              <button
                type="button"
                onClick={onRegenerateFromUi}
                className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-indigo-700 dark:text-indigo-300 border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Regenerate from UI
              </button>
            </div>
          </div>

          {nativeFormat === 'yaml' && (
            <YamlEditor
              initialYaml={nativeContent}
              onChange={onManualContentChange}
              height="320px"
            />
          )}

          <InlineDiagnosticsEditor
            content={nativeContent}
            onChangeContent={onManualContentChange}
            format={nativeFormat}
            rawMode="native"
            fileName={fileName || 'config'}
            issues={diagnostics.issues}
            lineIssuesMap={diagnostics.lineIssuesMap}
            schemaConfig={safeConfig}
            syntaxDetail={diagnostics.syntaxDetail}
            onApplyFix={(issue) => {
              const fixed = applySingleFix(nativeContent, issue, safeConfig, nativeFormat);
              onManualContentChange(fixed);
            }}
            onAutoFixSyntax={onRegenerateFromUi}
            onSyncNativeToSchema={() => {
              const parsed = parseNativeConfigToSchema(agentId, nativeContent, nativeFormat);
              if (parsed.model) {
                onChangeConfig({
                  ...safeConfig,
                  model: {
                    ...safeConfig.model,
                    ...Object.fromEntries(
                      Object.entries(parsed.model).filter(([, v]) => v !== undefined && v !== '')
                    ),
                  },
                });
              }
            }}
            rawError={diagnostics.syntaxDetail?.primaryError || null}
            lastKnownGoodSnapshot={lastKnownGoodSnapshot}
            onRestoreLastKnownGood={() => onRestoreLastKnownGood?.(agentId)}
          />
        </>
      )}
    </div>
  );
};
