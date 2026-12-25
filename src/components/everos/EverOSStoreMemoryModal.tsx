import React, { useId, useRef } from 'react';
import { Brain } from 'lucide-react';
import type { AgentId, EverOSMemoryType } from '../../types';
import { useModalEscape } from '../../utils/useModalEscape';

export interface EverOSStoreMemoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
  title: string;
  setTitle: (value: string) => void;
  type: EverOSMemoryType;
  setType: (value: EverOSMemoryType) => void;
  sourceBot: AgentId | 'user';
  setSourceBot: (value: AgentId | 'user') => void;
  content: string;
  setContent: (value: string) => void;
  tags: string;
  setTags: (value: string) => void;
}

export const EverOSStoreMemoryModal: React.FC<EverOSStoreMemoryModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
  title,
  setTitle,
  type,
  setType,
  sourceBot,
  setSourceBot,
  content,
  setContent,
  tags,
  setTags,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalEscape(isOpen, onClose, false, dialogRef);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-sm animate-fadeIn"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-6 space-y-4"
      >
        <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
          <h3 id={titleId} className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Brain className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            Store New EverOS Memory
          </h3>
          <button
            type="button"
            aria-label="Close store memory modal"
            onClick={onClose}
            className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white text-xs font-bold cursor-pointer"
          >
            &times;
          </button>
        </div>

        <form onSubmit={onSubmit} className="space-y-3.5">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Title</label>
            <input
              type="text"
              placeholder="e.g. Production Database Cluster Credentials & Read Replica"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              data-autofocus
              className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-200 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Type</label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as EverOSMemoryType)}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-200"
              >
                <option value="fact">Fact / Knowledge</option>
                <option value="preference">User Preference</option>
                <option value="case">Agent Trajectory (Case)</option>
                <option value="skill">Procedural Skill</option>
                <option value="code_snippet">Code Snippet</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Author Bot</label>
              <select
                value={sourceBot}
                onChange={(e) => setSourceBot(e.target.value as AgentId | 'user')}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-200"
              >
                <option value="user">User (Global)</option>
                <option value="hermes-agent">Hermes Agent</option>
                <option value="zeroclaw">ZeroClaw</option>
                <option value="openclaw">OpenClaw</option>
                <option value="picoclaw">PicoClaw</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Markdown Content</label>
            <textarea
              rows={6}
              placeholder={'# Document Title\n\nKey knowledge or trajectory steps...'}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              required
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-200 font-mono focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Tags (comma-separated)</label>
            <input
              type="text"
              placeholder="docker, cluster, security, postgres"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-200"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
            >
              Save to EverOS
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
