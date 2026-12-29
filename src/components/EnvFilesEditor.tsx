import { useState, useEffect, useCallback, useMemo } from "react";
import {
  AlertCircle,
  RefreshCw,
  Eye,
  EyeOff,
  Save,
  X,
  Plus,
  Trash2,
  Check,
  Pencil,
  RotateCcw,
  FileText,
} from "lucide-react";
import { apiFetch } from "../utils/api/core";

export interface EnvCatalogEntry {
  id: string;
  label: string;
  agent: string;
  path: string;
  exists: boolean;
}

export interface EnvVarLine {
  line: number;
  kind: "var";
  key: string;
  enabled: boolean;
  secret: boolean;
  value: string;
}

export interface EnvRawLine {
  line: number;
  kind: "raw";
  text: string;
}

export type EnvLine = EnvVarLine | EnvRawLine;

export interface EnvFileSnapshot {
  id: string;
  label: string;
  exists: boolean;
  revision: string;
  lines: EnvLine[];
}

interface EnvFilesEditorProps {
  agentId: string;
  onSuccess?: () => void;
}

const VALID_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const HERMES_DISCORD_TEMPLATE_KEYS: Array<{ key: string; value: string }> = [
  { key: "DISCORD_BOT_TOKEN", value: "" },
  { key: "DISCORD_WEBHOOK_URL", value: "" },
  { key: "DISCORD_ALLOWED_USERS", value: "" },
  { key: "DISCORD_ALLOWED_CHANNELS", value: "" },
  { key: "DISCORD_FREE_RESPONSE_CHANNELS", value: "" },
  { key: "DISCORD_REQUIRE_MENTION", value: "true" },
  { key: "DISCORD_AUTO_THREAD", value: "true" },
  { key: "DISCORD_IGNORE_NO_MENTION", value: "true" },
];

const PICOCLAW_DISCORD_TEMPLATE_KEYS: Array<{ key: string; value: string }> = [
  { key: "DISCORD_BOT_TOKEN", value: "" },
  { key: "PICOCLAW_CHANNELS_DISCORD_BOT_TOKEN", value: "" },
  { key: "PICOCLAW_DISCORD_TOKEN", value: "" },
  { key: "DISCORD_WEBHOOK_URL", value: "" },
  { key: "DISCORD_GUILD_ID", value: "" },
  { key: "DISCORD_ALLOWED_USERS", value: "" },
  { key: "DISCORD_REQUIRE_MENTION", value: "true" },
];

const ZEROCLAW_DISCORD_TEMPLATE_KEYS: Array<{ key: string; value: string }> = [
  { key: "DISCORD_BOT_TOKEN", value: "" },
  { key: "ZEROCLAW_CHANNELS_DISCORD_BOT_TOKEN", value: "" },
  { key: "ZEROCLAW_DISCORD_TOKEN", value: "" },
  { key: "DISCORD_WEBHOOK_URL", value: "" },
  { key: "DISCORD_GUILD_ID", value: "" },
  { key: "DISCORD_ALLOWED_USERS", value: "" },
  { key: "DISCORD_REQUIRE_MENTION", value: "true" },
];

const OPENCLAW_DISCORD_TEMPLATE_KEYS: Array<{ key: string; value: string }> = [
  { key: "DISCORD_BOT_TOKEN", value: "" },
  { key: "OPENCLAW_DISCORD_TOKEN", value: "" },
  { key: "OPENCLAW_TELEGRAM_TOKEN", value: "" },
  { key: "DISCORD_WEBHOOK_URL", value: "" },
  { key: "DISCORD_GUILD_ID", value: "" },
  { key: "DISCORD_ALLOWED_USERS", value: "" },
  { key: "DISCORD_REQUIRE_MENTION", value: "true" },
];

async function parseJsonResponse<T>(res: Response, fallbackError: string): Promise<T> {
  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    if (!res.ok) {
      throw new Error(`${fallbackError} (HTTP ${res.status})`);
    }
    throw new Error("Environment files backend is not available in this runtime.");
  }
  const data = await res.json();
  if (!res.ok) {
    const detail =
      (typeof data?.detail === "string" && data.detail) ||
      (typeof data?.error === "string" && data.error) ||
      (typeof data?.message === "string" && data.message) ||
      `${fallbackError} (HTTP ${res.status})`;
    throw new Error(detail);
  }
  return data as T;
}

export function EnvFilesEditor({ agentId, onSuccess }: EnvFilesEditorProps) {
  const [catalog, setCatalog] = useState<EnvCatalogEntry[]>([]);
  const [selectedFileId, setSelectedFileId] = useState<string>("");
  const [fileData, setFileData] = useState<EnvFileSnapshot | null>(null);
  const [reveal, setReveal] = useState(false);

  const [isLoadingCatalog, setIsLoadingCatalog] = useState(true);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isRecreating, setIsRecreating] = useState(false);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [recreateError, setRecreateError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [lineEdits, setLineEdits] = useState<Record<number, { value?: string; enabled?: boolean }>>({});
  const [deletedLines, setDeletedLines] = useState<Set<number>>(new Set());
  const [additions, setAdditions] = useState<Array<{ tempId: string; key: string; value: string }>>([]);

  const [editingLine, setEditingLine] = useState<number | null>(null);
  const [editValue, setEditValue] = useState("");
  const [showAddForm, setShowAddForm] = useState(false);
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  const [addFormError, setAddFormError] = useState<string | null>(null);
  const [showAllAgents, setShowAllAgents] = useState(false);

  const agentFiles = useMemo(() => {
    if (showAllAgents) return catalog;
    const matching = catalog.filter((entry) => entry.agent === agentId);
    return matching.length > 0 ? matching : catalog;
  }, [catalog, agentId, showAllAgents]);

  const selectedEntry = useMemo(
    () => catalog.find((entry) => entry.id === selectedFileId) || null,
    [catalog, selectedFileId]
  );

  const resetDrafts = useCallback(() => {
    setLineEdits({});
    setDeletedLines(new Set());
    setAdditions([]);
    setEditingLine(null);
    setEditValue("");
    setShowAddForm(false);
    setNewKey("");
    setNewValue("");
    setAddFormError(null);
  }, []);

  const fetchCatalog = useCallback(async () => {
    setIsLoadingCatalog(true);
    setLoadError(null);
    try {
      const res = await apiFetch("/api/env-files", { cache: "no-store" });
      const data = await parseJsonResponse<{ files?: EnvCatalogEntry[] }>(
        res,
        "Failed to load environment files catalog"
      );
      const files = Array.isArray(data.files) ? data.files : [];
      setCatalog(files);
      const matching = showAllAgents ? files : files.filter((entry) => entry.agent === agentId);
      const pool = matching.length > 0 ? matching : files;
      setSelectedFileId((prev) => {
        if (prev && pool.some((entry) => entry.id === prev)) return prev;
        return pool[0]?.id || "";
      });
    } catch (err) {
      setCatalog([]);
      setSelectedFileId("");
      setFileData(null);
      setLoadError(err instanceof Error ? err.message : "Failed to load environment files catalog.");
    } finally {
      setIsLoadingCatalog(false);
    }
  }, [agentId, showAllAgents]);

  const fetchFile = useCallback(
    async (fileId: string, revealSecrets: boolean) => {
      if (!fileId) return;
      setIsLoadingFile(true);
      setLoadError(null);
      try {
        const res = await apiFetch(
          `/api/env-files/${encodeURIComponent(fileId)}?reveal=${revealSecrets ? "true" : "false"}`,
          { cache: "no-store" }
        );
        const snapshot = await parseJsonResponse<EnvFileSnapshot>(
          res,
          "Failed to load environment file"
        );
        setFileData(snapshot);
        resetDrafts();
      } catch (err) {
        setFileData(null);
        setLoadError(err instanceof Error ? err.message : "Failed to load environment file.");
      } finally {
        setIsLoadingFile(false);
      }
    },
    [resetDrafts]
  );

  useEffect(() => {
    void fetchCatalog();
  }, [fetchCatalog]);

  useEffect(() => {
    if (!selectedFileId) {
      setFileData(null);
      return;
    }
    void fetchFile(selectedFileId, reveal);
  }, [selectedFileId, reveal, fetchFile]);

  const handleStartEdit = useCallback(
    (lineObj: EnvVarLine) => {
      const pending = lineEdits[lineObj.line];
      const currentVal =
        pending?.value !== undefined
          ? pending.value
          : lineObj.secret && !reveal
            ? ""
            : lineObj.value;
      setEditingLine(lineObj.line);
      setEditValue(currentVal);
    },
    [lineEdits, reveal]
  );

  const handleCommitEdit = useCallback(() => {
    if (editingLine === null) return;
    setLineEdits((prev) => ({
      ...prev,
      [editingLine]: {
        ...prev[editingLine],
        value: editValue,
      },
    }));
    setEditingLine(null);
    setEditValue("");
  }, [editingLine, editValue]);

  const handleCancelEdit = useCallback(() => {
    setEditingLine(null);
    setEditValue("");
  }, []);

  const handleToggleEnabled = useCallback((lineObj: EnvVarLine) => {
    setLineEdits((prev) => {
      const current = prev[lineObj.line]?.enabled ?? lineObj.enabled;
      return {
        ...prev,
        [lineObj.line]: {
          ...prev[lineObj.line],
          enabled: !current,
        },
      };
    });
  }, []);

  const handleDeleteLine = useCallback((lineNumber: number) => {
    setDeletedLines((prev) => {
      const next = new Set(prev);
      next.add(lineNumber);
      return next;
    });
    if (editingLine === lineNumber) {
      setEditingLine(null);
      setEditValue("");
    }
  }, [editingLine]);

  const handleRestoreLine = useCallback((lineNumber: number) => {
    setDeletedLines((prev) => {
      const next = new Set(prev);
      next.delete(lineNumber);
      return next;
    });
  }, []);

  const handleAddVariable = useCallback(() => {
    const trimmedKey = newKey.trim();
    if (!VALID_KEY_RE.test(trimmedKey)) {
      setAddFormError("Variable name must start with a letter or underscore and contain only letters, numbers, or underscores.");
      return;
    }
    setAdditions((prev) => [
      ...prev,
      {
        tempId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        key: trimmedKey,
        value: newValue,
      },
    ]);
    setNewKey("");
    setNewValue("");
    setAddFormError(null);
    setShowAddForm(false);
  }, [newKey, newValue]);

  const handleRemoveAddition = useCallback((tempId: string) => {
    setAdditions((prev) => prev.filter((item) => item.tempId !== tempId));
  }, []);

  const handleStageDiscordVars = useCallback(() => {
    if (!fileData) return;
    const effectiveAgent = selectedEntry?.agent || agentId;
    const templateKeys =
      effectiveAgent === "picoclaw"
        ? PICOCLAW_DISCORD_TEMPLATE_KEYS
        : effectiveAgent === "zeroclaw"
          ? ZEROCLAW_DISCORD_TEMPLATE_KEYS
          : effectiveAgent === "openclaw"
            ? OPENCLAW_DISCORD_TEMPLATE_KEYS
            : HERMES_DISCORD_TEMPLATE_KEYS;
    const existingKeys = new Set(
      fileData.lines
        .filter((l): l is EnvVarLine => l.kind === "var")
        .map((l) => l.key)
    );
    setAdditions((prev) => {
      const stagedKeys = new Set(prev.map((p) => p.key));
      const toAdd = templateKeys.filter(
        (item) => !existingKeys.has(item.key) && !stagedKeys.has(item.key)
      ).map((item, idx) => ({
        tempId: `discord-${Date.now()}-${idx}`,
        key: item.key,
        value: item.value,
      }));
      return toAdd.length > 0 ? [...prev, ...toAdd] : prev;
    });
  }, [fileData, selectedEntry, agentId]);

  const hasUnsavedChanges = useMemo(() => {
    return (
      Object.keys(lineEdits).length > 0 ||
      deletedLines.size > 0 ||
      additions.length > 0 ||
      editingLine !== null
    );
  }, [lineEdits, deletedLines, additions, editingLine]);

  const handleSave = async () => {
    if (!fileData) return;

    const effectiveEdits: Record<number, { value?: string; enabled?: boolean }> = { ...lineEdits };
    if (editingLine !== null) {
      effectiveEdits[editingLine] = {
        ...effectiveEdits[editingLine],
        value: editValue,
      };
    }

    const edits: Array<{ line: number; value?: string; enabled?: boolean }> = [];
    for (const line of fileData.lines) {
      if (line.kind !== "var" || deletedLines.has(line.line)) continue;
      const pending = effectiveEdits[line.line];
      if (!pending) continue;
      const patch: { line: number; value?: string; enabled?: boolean } = { line: line.line };
      let changed = false;
      if (pending.value !== undefined && pending.value !== line.value) {
        patch.value = pending.value;
        changed = true;
      }
      if (pending.enabled !== undefined && pending.enabled !== line.enabled) {
        patch.enabled = pending.enabled;
        changed = true;
      }
      if (changed) edits.push(patch);
    }

    const deletes = Array.from(deletedLines);
    const existingByKey = new Map<string, EnvVarLine>();
    for (const line of fileData.lines) {
      if (line.kind === "var" && !deletedLines.has(line.line) && !existingByKey.has(line.key)) {
        existingByKey.set(line.key, line);
      }
    }
    const additionItems: Array<{ key: string; value: string }> = [];
    for (const item of additions) {
      const match = existingByKey.get(item.key);
      if (match) {
        edits.push({ line: match.line, value: item.value, enabled: true });
      } else {
        additionItems.push({ key: item.key, value: item.value });
      }
    }

    setIsSaving(true);
    setSaveError(null);
    setStatusMessage(null);
    try {
      const res = await apiFetch(`/api/env-files/${encodeURIComponent(fileData.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revision: fileData.revision,
          edits,
          deletes,
          additions: additionItems,
        }),
      });
      const result = await parseJsonResponse<{ message?: string; revision?: string }>(
        res,
        "Failed to save environment changes"
      );
      setStatusMessage(result.message || "Environment file saved.");
      await fetchFile(fileData.id, reveal);
      onSuccess?.();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to save environment changes.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleRecreate = async () => {
    if (!fileData) return;
    setIsRecreating(true);
    setRecreateError(null);
    setStatusMessage(null);
    try {
      const res = await apiFetch(`/api/env-files/${encodeURIComponent(fileData.id)}/recreate`, {
        method: "POST",
      });
      const result = await parseJsonResponse<{ message?: string }>(
        res,
        "Failed to recreate agent"
      );
      setStatusMessage(result.message || "Agent container recreated.");
      await fetchFile(fileData.id, reveal);
      onSuccess?.();
    } catch (err) {
      setRecreateError(err instanceof Error ? err.message : "Failed to recreate agent.");
    } finally {
      setIsRecreating(false);
    }
  };

  const isBusy = isLoadingCatalog || isLoadingFile || isSaving || isRecreating;

  return (
    <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <FileText className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span>Environment Files</span>
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Inspect and update agent `.env` variables without editing host files manually.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void (selectedFileId ? fetchFile(selectedFileId, reveal) : fetchCatalog())}
            disabled={isBusy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingCatalog || isLoadingFile ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm((prev) => !prev)}
            disabled={isBusy || !fileData}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-indigo-700 dark:text-indigo-300 border border-slate-300 dark:border-slate-700 disabled:opacity-50 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Variable</span>
          </button>
          {(agentId === "hermes-agent" ||
            agentId === "picoclaw" ||
            agentId === "zeroclaw" ||
            agentId === "openclaw" ||
            selectedEntry?.agent === "hermes-agent" ||
            selectedEntry?.agent === "picoclaw" ||
            selectedEntry?.agent === "zeroclaw" ||
            selectedEntry?.agent === "openclaw") && (
            <button
              type="button"
              onClick={handleStageDiscordVars}
              disabled={isBusy || !fileData}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-cyan-700 dark:text-cyan-300 border border-slate-300 dark:border-slate-700 disabled:opacity-50 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Stage Discord Vars</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={isBusy || !fileData || !hasUnsavedChanges}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{isSaving ? "Saving..." : "Save Changes"}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleRecreate()}
            disabled={isBusy || !fileData}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRecreating ? "animate-spin" : ""}`} />
            <span>{isRecreating ? "Recreating..." : "Recreate Agent"}</span>
          </button>
        </div>
      </div>

      {agentFiles.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {agentFiles.map((entry) => {
                const active = entry.id === selectedFileId;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => setSelectedFileId(entry.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                      active
                        ? "bg-indigo-600/25 border-indigo-500/50 text-indigo-800 dark:text-indigo-200"
                        : "bg-slate-50/80 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 dark:hover:border-slate-700"
                    }`}
                  >
                    <span>{entry.label}</span>
                    {!entry.exists && (
                      <span className="ml-1.5 text-[10px] text-amber-600 dark:text-amber-400">(new)</span>
                    )}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => setShowAllAgents((v) => !v)}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              {showAllAgents ? "Current Agent Only" : "Show All Agents (.env)"}
            </button>
          </div>
          {selectedEntry && (
            <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
              Path: <span className="text-slate-700 dark:text-slate-300">{selectedEntry.path}</span>
            </div>
          )}
        </div>
      )}

      {statusMessage && (
        <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60 p-3 rounded-xl text-xs">
          <Check className="w-4 h-4 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {(loadError || saveError || recreateError) && (
        <div className="flex items-center gap-2 text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 p-3 rounded-xl text-xs">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{loadError || saveError || recreateError}</span>
        </div>
      )}

      {showAddForm && (
        <div className="bg-slate-50/90 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              placeholder="VARIABLE_NAME"
              aria-label="New variable key"
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500"
            />
            <input
              type="text"
              value={newValue}
              onChange={(e) => setNewValue(e.target.value)}
              placeholder="Value"
              aria-label="New variable value"
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 sm:col-span-2"
            />
          </div>
          {addFormError && <p className="text-xs text-rose-600 dark:text-rose-400">{addFormError}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setShowAddForm(false);
                setAddFormError(null);
              }}
              className="px-2.5 py-1 rounded-lg text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-slate-100 dark:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleAddVariable}
              className="px-2.5 py-1 rounded-lg text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 cursor-pointer"
            >
              Stage Variable
            </button>
          </div>
        </div>
      )}

      {(isLoadingCatalog || isLoadingFile) && !fileData ? (
        <div className="p-6 text-center text-xs text-slate-600 dark:text-slate-400">Loading environment variables...</div>
      ) : fileData ? (
        <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-slate-50/75 dark:bg-slate-950/40">
          <table className="w-full text-xs">
            <thead className="bg-white/90 dark:bg-slate-900/90 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
              <tr>
                <th className="px-4 py-2.5 text-left font-semibold">Key</th>
                <th className="px-4 py-2.5 text-left font-semibold">Value</th>
                <th className="px-4 py-2.5 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
              {fileData.lines.map((line) => {
                if (line.kind === "raw") {
                  return (
                    <tr key={`raw-${line.line}`} className="text-slate-500">
                      <td colSpan={3} className="px-4 py-1.5 font-mono text-[11px] truncate">
                        {line.text || "[blank line]"}
                      </td>
                    </tr>
                  );
                }

                const isDeleted = deletedLines.has(line.line);
                const pending = lineEdits[line.line];
                const effectiveEnabled = pending?.enabled ?? line.enabled;
                const effectiveValue =
                  pending?.value !== undefined ? pending.value : line.value;
                const isEditing = editingLine === line.line;

                return (
                  <tr
                    key={`var-${line.line}`}
                    className={`${isDeleted ? "opacity-45 bg-rose-50 dark:bg-rose-950/20" : "hover:bg-slate-100/50 dark:hover:bg-slate-900/50"}`}
                  >
                    <td className="px-4 py-2.5 font-mono text-slate-800 dark:text-slate-200">
                      <div className="flex items-center gap-2">
                        <span className={isDeleted ? "line-through" : ""}>{line.key}</span>
                        {!effectiveEnabled && !isDeleted && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-amber-700 dark:text-amber-300 text-[10px]">
                            disabled
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-700 dark:text-slate-300">
                      {isEditing ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={editValue}
                            onChange={(e) => setEditValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") handleCommitEdit();
                              else if (e.key === "Escape") handleCancelEdit();
                            }}
                            aria-label={`Edit value for ${line.key}`}
                            className="w-full max-w-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 rounded px-2 py-1 text-xs text-slate-900 dark:text-white"
                            autoFocus
                          />
                          <button
                            type="button"
                            onClick={handleCommitEdit}
                            className="text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/60 p-1 rounded cursor-pointer"
                            title="Apply edit"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={handleCancelEdit}
                            className="text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800 p-1 rounded cursor-pointer"
                            title="Cancel edit"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <span className={isDeleted ? "line-through" : ""}>
                          {effectiveValue === "" ? "(empty)" : effectiveValue}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center justify-end gap-1">
                        {isDeleted ? (
                          <button
                            type="button"
                            onClick={() => handleRestoreLine(line.line)}
                            className="text-amber-700 dark:text-amber-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 px-2 py-1 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer"
                            title="Restore line"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Restore</span>
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => handleToggleEnabled(line)}
                              className="text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 px-2 py-1 rounded text-[11px] cursor-pointer"
                            >
                              {effectiveEnabled ? "Disable" : "Enable"}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleStartEdit(line)}
                              className="text-indigo-600 dark:text-indigo-400 hover:bg-slate-200/70 dark:hover:bg-slate-800 p-1 rounded cursor-pointer"
                              title={`Edit ${line.key}`}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteLine(line.line)}
                              className="text-rose-600 dark:text-rose-400 hover:bg-slate-200/70 dark:hover:bg-slate-800 p-1 rounded cursor-pointer"
                              title={`Delete ${line.key}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}

              {additions.map((item) => (
                <tr key={item.tempId} className="bg-emerald-50 dark:bg-emerald-950/20">
                  <td className="px-4 py-2.5 font-mono text-emerald-700 dark:text-emerald-300">
                    {item.key}
                    <span className="ml-2 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200 text-[10px]">
                      staged
                    </span>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-slate-800 dark:text-slate-200">
                    {item.value === "" ? "(empty)" : item.value}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => handleRemoveAddition(item.tempId)}
                      className="text-rose-600 dark:text-rose-400 hover:bg-slate-200/70 dark:hover:bg-slate-800 p-1 rounded cursor-pointer"
                      title={`Remove staged ${item.key}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}

              {fileData.lines.length === 0 && additions.length === 0 && (
                <tr>
                  <td colSpan={3} className="px-4 py-6 text-center text-slate-500">
                    No environment variables defined yet. Use "Add Variable" to add one.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <button
          type="button"
          onClick={() => setReveal((prev) => !prev)}
          className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
        >
          {reveal ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
          <span>{reveal ? "Hide secrets" : "Show secrets"}</span>
        </button>
        <span className="text-[11px] text-slate-500">
          Changes require recreating the agent container to take effect.
        </span>
      </div>
    </div>
  );
}
