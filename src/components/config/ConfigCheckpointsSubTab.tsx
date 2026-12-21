import React from 'react';
import { Check, Trash2 } from 'lucide-react';
import type { AgentId, LastKnownGoodConfigSnapshot } from '../../types';

export interface ConfigCheckpointsSubTabProps {
  agentId: AgentId;
  lastKnownGoodSnapshot: LastKnownGoodConfigSnapshot | null;
  checkpointHistory: LastKnownGoodConfigSnapshot[];
  onRestoreLastKnownGood?: (agentId?: AgentId) => void;
  onRestoreSpecificCheckpoint?: (snapshot: LastKnownGoodConfigSnapshot) => void;
  onDeleteCheckpoint?: (checkpointId: string) => void;
}

export const ConfigCheckpointsSubTab: React.FC<ConfigCheckpointsSubTabProps> = ({
  agentId,
  lastKnownGoodSnapshot,
  checkpointHistory,
  onRestoreLastKnownGood,
  onRestoreSpecificCheckpoint,
  onDeleteCheckpoint,
}) => {
  return (
    <div className="space-y-4">
      {lastKnownGoodSnapshot && (
        <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-500/30 flex items-center justify-between gap-4 flex-wrap">
          <div>
            <div className="text-xs font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
              <Check className="w-4 h-4" />
              Last Known Good Configuration Baseline
            </div>
            <div className="text-xs text-slate-700 dark:text-slate-300 mt-1">
              Model: <code className="font-mono text-slate-900 dark:text-white">{lastKnownGoodSnapshot.model}</code> ({lastKnownGoodSnapshot.provider}) • {lastKnownGoodSnapshot.displayTime}
            </div>
          </div>
          {onRestoreLastKnownGood && (
            <button
              type="button"
              onClick={() => onRestoreLastKnownGood(agentId)}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
            >
              Restore Baseline
            </button>
          )}
        </div>
      )}

      <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
        <h3 className="text-sm font-bold text-slate-900 dark:text-white">
          Saved Configuration Checkpoints ({checkpointHistory.length})
        </h3>
        {checkpointHistory.length === 0 ? (
          <p className="text-xs text-slate-600 dark:text-slate-400">
            No checkpoints captured yet. Save a configuration or click "Pin Checkpoint" above.
          </p>
        ) : (
          <div className="space-y-2">
            {checkpointHistory.map((ckpt, idx) => (
              <div
                key={ckpt.id || idx}
                className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 flex-wrap"
              >
                <div>
                  <div className="text-xs font-semibold text-slate-900 dark:text-white">
                    {ckpt.model} <span className="text-slate-600 dark:text-slate-400 font-mono">({ckpt.provider})</span>
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">
                    {ckpt.displayTime} • {ckpt.note || 'Checkpoint snapshot'}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {onRestoreSpecificCheckpoint && (
                    <button
                      type="button"
                      onClick={() => onRestoreSpecificCheckpoint(ckpt)}
                      className="px-2.5 py-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 text-xs font-medium cursor-pointer"
                    >
                      Restore
                    </button>
                  )}
                  {onDeleteCheckpoint && ckpt.id && (
                    <button
                      type="button"
                      onClick={() => onDeleteCheckpoint(ckpt.id!)}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-slate-900 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
