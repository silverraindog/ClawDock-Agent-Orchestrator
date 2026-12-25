import React from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import type { EverOSSkillItem } from '../../types';

export interface EverOSSkillsViewProps {
  skills: EverOSSkillItem[];
  isConsolidating: boolean;
  isOfflineSample?: boolean;
  onTriggerConsolidation: () => void;
}

export const EverOSSkillsView: React.FC<EverOSSkillsViewProps> = ({
  skills,
  isConsolidating,
  isOfflineSample = false,
  onTriggerConsolidation,
}) => {
  return (
    <div className="space-y-6">
      {isOfflineSample && (
        <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs">
          <strong className="font-semibold">Offline Sample:</strong> EverOS daemon is unreachable. Displaying local sample skills until live sync resumes.
        </div>
      )}
      <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              Self-Evolving Skills Engine (Case-to-Skill Consolidation)
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
              EverOS continuously observes autonomous agent trajectories across Hermes, ZeroClaw, OpenClaw, and PicoClaw. Recurring problem-solving sequences are automatically distilled into procedurally reusable skills.
            </p>
          </div>
          <button
            type="button"
            onClick={onTriggerConsolidation}
            disabled={isConsolidating}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-2 shadow-lg shadow-emerald-600/20 disabled:opacity-50 shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isConsolidating ? 'animate-spin' : ''}`} />
            {isConsolidating ? 'Synthesizing...' : 'Distill Trajectory Cases Now'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {skills.map((skill) => (
          <div
            key={skill.id}
            className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-400/60 dark:hover:border-emerald-500/30 transition-all space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-500/20">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                    {skill?.name || skill?.id}
                  </h4>
                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    Synthesized by {skill.sourceBot} &bull; {skill.createdAt}
                  </span>
                </div>
              </div>

              <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold tabular-nums bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-500/30">
                {Math.round(skill.confidence * 100)}% Confidence
              </span>
            </div>

            <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              {skill.description}
            </p>

            {/* Pattern flow */}
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800/80 text-xs">
              <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-1">
                Distilled Execution Pattern:
              </span>
              <div className="font-mono text-indigo-700 dark:text-indigo-300 text-[11px]">
                {skill.pattern}
              </div>
            </div>

            {/* Cases Source and Applied Counter */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 pt-1">
              <div className="flex items-center gap-1.5 font-mono text-[11px] flex-wrap">
                <span>Extracted from:</span>
                {skill.distilledFromCases.map((c, i) => (
                  <span
                    key={i}
                    className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px]"
                  >
                    {c}
                  </span>
                ))}
              </div>

              <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Applied <strong className="text-slate-900 dark:text-white">{skill.timesApplied}</strong> times
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
