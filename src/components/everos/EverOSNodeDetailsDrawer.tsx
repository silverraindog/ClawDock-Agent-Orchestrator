import React, { useEffect, useState } from 'react';
import { Check, Edit3, Link2, Minus, Plus, Trash2, X } from 'lucide-react';
import type {
  AgentTaskItem,
  EverOSMemoryItem,
  EverOSMemoryType,
  MemoryTaskRelationship,
} from '../../types';
import type { D3GraphNode } from './relationshipVizTypes';
import { isMemoryNodeData } from './relationshipVizUtils';

export interface EverOSNodeDetailsDrawerProps {
  selectedNode: D3GraphNode;
  activeRelationships: MemoryTaskRelationship[];
  activeTasks: AgentTaskItem[];
  activeMemories: EverOSMemoryItem[];
  onClose: () => void;
  onUpdateMemory?: (
    id: string,
    patch: { title: string; content: string; type: EverOSMemoryType; tags: string[] }
  ) => Promise<void>;
  onReinforceRelationship?: (relId: string, delta: number) => Promise<void>;
  onDeleteRelationship?: (relId: string) => Promise<void>;
  onLinkRelationship?: (payload: {
    memoryId: string;
    taskId: string;
    weight: number;
    reason: string;
  }) => Promise<void>;
}

const MEMORY_TYPES: EverOSMemoryType[] = ['fact', 'case', 'skill', 'preference', 'code_snippet'];

export const EverOSNodeDetailsDrawer: React.FC<EverOSNodeDetailsDrawerProps> = ({
  selectedNode,
  activeRelationships,
  activeTasks,
  activeMemories,
  onClose,
  onUpdateMemory,
  onReinforceRelationship,
  onDeleteRelationship,
  onLinkRelationship,
}) => {
  const memoryData = isMemoryNodeData(selectedNode.data) ? selectedNode.data : null;
  const taskData = !memoryData ? selectedNode.data : null;

  const [isEditingMemory, setIsEditingMemory] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editType, setEditType] = useState<EverOSMemoryType>('fact');
  const [editTags, setEditTags] = useState('');
  const [savingMemory, setSavingMemory] = useState(false);
  const [mutatingRelId, setMutatingRelId] = useState<string | null>(null);

  const [showLinkForm, setShowLinkForm] = useState(false);
  const [linkTargetId, setLinkTargetId] = useState('');
  const [linkWeightPct, setLinkWeightPct] = useState(85);
  const [linkReason, setLinkReason] = useState('Contextual mRAG trace reinforcement');
  const [linking, setLinking] = useState(false);

  useEffect(() => {
    setIsEditingMemory(false);
    setShowLinkForm(false);
    if (memoryData) {
      setEditTitle(memoryData.title);
      setEditContent(memoryData.content);
      setEditType(memoryData.type);
      setEditTags((memoryData.tags || []).join(', '));
      setLinkTargetId(activeTasks[0]?.id || '');
    } else {
      setLinkTargetId(activeMemories[0]?.id || '');
    }
  }, [selectedNode.id, memoryData, activeTasks, activeMemories]);

  const handleSaveMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memoryData || !onUpdateMemory) return;
    setSavingMemory(true);
    try {
      await onUpdateMemory(memoryData.id, {
        title: editTitle.trim() || memoryData.title,
        content: editContent.trim(),
        type: editType,
        tags: editTags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      });
      setIsEditingMemory(false);
    } finally {
      setSavingMemory(false);
    }
  };

  const handleEdgeDelta = async (relId: string, delta: number) => {
    if (!onReinforceRelationship) return;
    setMutatingRelId(relId);
    try {
      await onReinforceRelationship(relId, delta);
    } finally {
      setMutatingRelId(null);
    }
  };

  const handleDeleteEdge = async (relId: string) => {
    if (!onDeleteRelationship) return;
    setMutatingRelId(relId);
    try {
      await onDeleteRelationship(relId);
    } finally {
      setMutatingRelId(null);
    }
  };

  const handleLinkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onLinkRelationship || !linkTargetId) return;
    setLinking(true);
    try {
      const payload =
        selectedNode.type === 'memory'
          ? {
              memoryId: selectedNode.id,
              taskId: linkTargetId,
              weight: Math.max(0.1, Math.min(0.99, linkWeightPct / 100)),
              reason: linkReason.trim() || 'Linked via EverOS Knowledge Graph',
            }
          : {
              memoryId: linkTargetId,
              taskId: selectedNode.id,
              weight: Math.max(0.1, Math.min(0.99, linkWeightPct / 100)),
              reason: linkReason.trim() || 'Linked via EverOS Knowledge Graph',
            };
      await onLinkRelationship(payload);
      setShowLinkForm(false);
    } finally {
      setLinking(false);
    }
  };

  return (
    <div className="lg:col-span-4 p-5 rounded-2xl border border-indigo-500/40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-2xl space-y-4 animate-fadeIn">
      <div className="flex items-start justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <span className="px-2 py-0.5 rounded text-[10px] font-mono uppercase font-bold tracking-wider bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 inline-block">
            {selectedNode.type === 'memory'
              ? `Memory Chunk (${selectedNode.categoryOrType})`
              : 'Autonomous Agent Task'}
          </span>
          <h4 className="text-sm font-bold text-slate-900 dark:text-white">{selectedNode.title}</h4>
          <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
            {selectedNode.subtitle}
          </div>
        </div>

        <div className="flex items-center gap-1">
          {selectedNode.type === 'memory' && memoryData && onUpdateMemory && (
            <button
              type="button"
              onClick={() => setIsEditingMemory((v) => !v)}
              aria-label="Edit memory inline"
              title="Edit memory inline"
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                isEditingMemory
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <Edit3 className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close node inspector"
            className="p-1.5 rounded-lg text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {selectedNode.type === 'memory' && memoryData && (
        <div className="space-y-3">
          {isEditingMemory ? (
            <form onSubmit={handleSaveMemory} className="space-y-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-indigo-500/30 text-xs">
              <div>
                <label className="block text-[10px] font-mono uppercase text-slate-500 mb-1">Memory Title</label>
                <input
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[10px] font-mono uppercase text-slate-500 mb-1">Memory Type</label>
                <select
                  value={editType}
                  onChange={(e) => setEditType(e.target.value as EverOSMemoryType)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                >
                  {MEMORY_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] font-mono uppercase text-slate-500 mb-1">Content</label>
                <textarea
                  rows={4}
                  value={editContent}
                  onChange={(e) => setEditContent(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px] text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[10px] font-mono uppercase text-slate-500 mb-1">Tags (comma-separated)</label>
                <input
                  type="text"
                  value={editTags}
                  onChange={(e) => setEditTags(e.target.value)}
                  placeholder="docker, health, telemetry"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px] text-slate-900 dark:text-white"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setIsEditingMemory(false)}
                  className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingMemory}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold"
                >
                  <Check className="w-3.5 h-3.5" />
                  {savingMemory ? 'Saving…' : 'Save Chunk'}
                </button>
              </div>
            </form>
          ) : (
            <>
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-xs space-y-2">
                <div className="text-slate-600 dark:text-slate-400 text-[11px]">Storage File:</div>
                <div className="text-indigo-700 dark:text-indigo-300 text-[11px] break-all">
                  {memoryData.filePath}
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed max-h-[160px] overflow-y-auto">
                {memoryData.content}
              </div>

              {(memoryData.tags || []).length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {memoryData.tags.map((tag) => (
                    <span
                      key={tag}
                      className="px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20 text-[10px] font-mono"
                    >
                      #{tag}
                    </span>
                  ))}
                </div>
              )}
            </>
          )}

          <div className="space-y-2">
            <div className="text-xs font-bold text-slate-700 dark:text-slate-300 font-mono flex items-center justify-between">
              <span>Connected Agent Tasks:</span>
              {onLinkRelationship && activeTasks.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowLinkForm((v) => !v)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-indigo-500/30 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 text-[10px] cursor-pointer"
                >
                  <Link2 className="w-3 h-3" />
                  Link Task
                </button>
              )}
            </div>

            {showLinkForm && onLinkRelationship && (
              <form onSubmit={handleLinkSubmit} className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-indigo-500/30 space-y-2 text-[11px]">
                <select
                  value={linkTargetId}
                  onChange={(e) => setLinkTargetId(e.target.value)}
                  className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {activeTasks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.agentId}: {t.title}
                    </option>
                  ))}
                </select>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={linkReason}
                    onChange={(e) => setLinkReason(e.target.value)}
                    placeholder="Affinity reason"
                    className="flex-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                  <input
                    type="number"
                    min={10}
                    max={99}
                    value={linkWeightPct}
                    onChange={(e) => setLinkWeightPct(Number(e.target.value) || 80)}
                    className="w-16 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                  />
                </div>
                <button
                  type="submit"
                  disabled={linking}
                  className="w-full py-1 rounded bg-indigo-600 text-white font-semibold cursor-pointer"
                >
                  {linking ? 'Linking…' : 'Confirm Edge Link'}
                </button>
              </form>
            )}

            {activeRelationships
              .filter((r) => r.memoryId === selectedNode.id)
              .map((rel) => {
                const t = activeTasks.find((task) => task.id === rel.taskId);
                if (!t) return null;
                return (
                  <div
                    key={rel.id}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5 font-mono text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-900 dark:text-white text-[11px]">{t.title}</span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-bold shrink-0">
                        {Math.round(rel.weight * 100)}%
                      </span>
                    </div>
                    <p className="text-[10px] text-slate-600 dark:text-slate-400 leading-tight">{rel.reason}</p>
                    {(onReinforceRelationship || onDeleteRelationship) && (
                      <div className="flex items-center gap-1.5 pt-1 border-t border-slate-200/60 dark:border-slate-800/80">
                        {onReinforceRelationship && (
                          <>
                            <button
                              type="button"
                              disabled={mutatingRelId === rel.id}
                              onClick={() => void handleEdgeDelta(rel.id, 0.1)}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] hover:bg-emerald-500/20 cursor-pointer"
                              title="Reinforce affinity +10%"
                            >
                              <Plus className="w-2.5 h-2.5" />
                              10%
                            </button>
                            <button
                              type="button"
                              disabled={mutatingRelId === rel.id}
                              onClick={() => void handleEdgeDelta(rel.id, -0.1)}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600 dark:text-amber-400 text-[10px] hover:bg-amber-500/20 cursor-pointer"
                              title="Weaken affinity -10%"
                            >
                              <Minus className="w-2.5 h-2.5" />
                              10%
                            </button>
                          </>
                        )}
                        {onDeleteRelationship && (
                          <button
                            type="button"
                            disabled={mutatingRelId === rel.id}
                            onClick={() => void handleDeleteEdge(rel.id)}
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-500 text-[10px] hover:bg-rose-500/20 ml-auto cursor-pointer"
                            title="Prune relationship edge"
                          >
                            <Trash2 className="w-2.5 h-2.5" />
                            Prune
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {selectedNode.type === 'task' && taskData && (
        <div className="space-y-3">
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-xs space-y-2">
            <div className="text-slate-600 dark:text-slate-400 text-[11px]">Task Description:</div>
            <p className="text-slate-800 dark:text-slate-200 leading-relaxed text-xs">
              {taskData.description}
            </p>
            <div className="flex items-center gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-800/80 text-[10px] text-slate-600 dark:text-slate-400">
              <span>
                Status: <strong className="text-emerald-600 dark:text-emerald-400">{taskData.status}</strong>
              </span>
              <span>&bull;</span>
              <span>Started: {taskData.startedAt}</span>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-bold text-slate-700 dark:text-slate-300 font-mono flex items-center justify-between">
              <span>Associated Memory Chunks:</span>
              {onLinkRelationship && activeMemories.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowLinkForm((v) => !v)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-indigo-500/30 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 text-[10px] cursor-pointer"
                >
                  <Link2 className="w-3 h-3" />
                  Link Memory
                </button>
              )}
            </div>

            {showLinkForm && onLinkRelationship && (
              <form onSubmit={handleLinkSubmit} className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-indigo-500/30 space-y-2 text-[11px]">
                <select
                  value={linkTargetId}
                  onChange={(e) => setLinkTargetId(e.target.value)}
                  className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {activeMemories.map((m) => (
                    <option key={m.id} value={m.id}>
                      [{m.type}] {m.title}
                    </option>
                  ))}
                </select>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={linkReason}
                    onChange={(e) => setLinkReason(e.target.value)}
                    placeholder="Affinity reason"
                    className="flex-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                  <input
                    type="number"
                    min={10}
                    max={99}
                    value={linkWeightPct}
                    onChange={(e) => setLinkWeightPct(Number(e.target.value) || 80)}
                    className="w-16 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                  />
                </div>
                <button
                  type="submit"
                  disabled={linking}
                  className="w-full py-1 rounded bg-indigo-600 text-white font-semibold cursor-pointer"
                >
                  {linking ? 'Linking…' : 'Confirm Edge Link'}
                </button>
              </form>
            )}

            {activeRelationships
              .filter((r) => r.taskId === selectedNode.id)
              .map((rel) => {
                const m = activeMemories.find((mem) => mem.id === rel.memoryId);
                if (!m) return null;
                return (
                  <div
                    key={rel.id}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5 font-mono text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-900 dark:text-white text-[11px] line-clamp-1">
                        {m.title}
                      </span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-bold shrink-0">
                        {Math.round(rel.weight * 100)}%
                      </span>
                    </div>
                    <p className="text-[10px] text-slate-600 dark:text-slate-400 leading-tight">{rel.reason}</p>
                    {(onReinforceRelationship || onDeleteRelationship) && (
                      <div className="flex items-center gap-1.5 pt-1 border-t border-slate-200/60 dark:border-slate-800/80">
                        {onReinforceRelationship && (
                          <>
                            <button
                              type="button"
                              disabled={mutatingRelId === rel.id}
                              onClick={() => void handleEdgeDelta(rel.id, 0.1)}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] hover:bg-emerald-500/20 cursor-pointer"
                            >
                              <Plus className="w-2.5 h-2.5" />
                              10%
                            </button>
                            <button
                              type="button"
                              disabled={mutatingRelId === rel.id}
                              onClick={() => void handleEdgeDelta(rel.id, -0.1)}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600 dark:text-amber-400 text-[10px] hover:bg-amber-500/20 cursor-pointer"
                            >
                              <Minus className="w-2.5 h-2.5" />
                              10%
                            </button>
                          </>
                        )}
                        {onDeleteRelationship && (
                          <button
                            type="button"
                            disabled={mutatingRelId === rel.id}
                            onClick={() => void handleDeleteEdge(rel.id)}
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-500 text-[10px] hover:bg-rose-500/20 ml-auto cursor-pointer"
                          >
                            <Trash2 className="w-2.5 h-2.5" />
                            Prune
                          </button>
                        )}
                      </div>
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
