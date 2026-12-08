import { useState, useEffect, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, RefreshCw, Eye, EyeOff, Save, X, Plus, Trash2, Check, AlertTriangle } from "lucide-react";

interface EnvFile {
  id: string;
  name: string;
  path: string;
  exists: boolean;
  revision: string;
  lines: Array<{ key: string; value: string | null; enabled: boolean; line: number; kind: "var" | "raw" }>;
}

interface EnvFilesEditorProps {
  agentId: string;
  onSuccess?: () => void;
}

const SECRET_PATTERNS = [
  /TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE|CREDENTIAL|AUTH|KEY/i,
];

const MASK = "********";

function maskValue(value: string | null): string {
  if (!value) return "";
  const match = SECRET_PATTERNS.find((re) => re.test(value));
  if (match) return MASK;
  return value;
}

export function EnvFilesEditor({ agentId, onSuccess }: EnvFilesEditorProps) {
  const queryClient = useQueryClient();
  const [reveal, setReveal] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [editingLine, setEditingLine] = useState<number | null>(null);
  const [editValue, setEditValue] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [recreateError, setRecreateError] = useState<string | null>(null);

  const { data: files, isLoading } = useQuery({
    queryKey: ["env-files", agentId],
    queryFn: () => fetch(`/api/env-files/${agentId}`).then((r) => r.json()),
  });

  const saveMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: any }) =>
      fetch(`/api/env-files/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["env-files", agentId] });
      setSaveError(null);
      onSuccess?.();
    },
    onError: (err: any) => {
      const msg = err?.response?.data?.detail || "Failed to save changes.";
      setSaveError(msg);
    },
  });

  const recreateMutation = useMutation({
    mutationFn: ({ id }: { id: string }) =>
      fetch(`/api/env-files/${id}/recreate`, {
        method: "POST",
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["env-files", agentId] });
      setRecreateError(null);
      onSuccess?.();
    },
    onError: (err) => {
      const msg = err.message || "Failed to recreate agent.";
      setRecreateError(msg);
    },
  });

  useEffect(() => {
    if (!files) return;
    const newDrafts: Record<string, string> = {};
    for (const line of files.lines) {
      if (line.kind === "var" && line.value) {
        newDrafts[line.key] = line.value;
      }
    }
    setDrafts(newDrafts);
  }, [files]);

  const handleEdit = useCallback(
    (line: number, key: string) => {
      setEditingLine(line);
      setEditValue(drafts[key] || "");
    },
    [drafts]
  );

  const handleSaveEdit = () => {
    if (!editingLine || !editValue.trim()) return;
    setDrafts((d) => ({ ...d, [files?.lines[editingLine]?.key]: editValue }));
    setEditingLine(null);
  };

  const handleCancelEdit = () => {
    setEditingLine(null);
    setEditValue("");
  };

  const handleEnable = useCallback(
    (line: number, key: string) => {
      setDrafts((d) => ({ ...d, [key]: d[key] || "" }));
    },
    []
  );

  const handleDelete = useCallback(
    (line: number, key: string) => {
      setDrafts((d) => { delete d[key]; return d; });
    },
    []
  );

  const handleAdd = useCallback(() => {
    const key = prompt("Variable name:");
    if (!key || !key.trim()) return;
    const value = prompt("Value (leave empty for unset):", "");
    setDrafts((d) => ({ ...d, [key]: value }));
  }, []);

  const handleSave = () => {
    if (!files) return;
    const edits: Array<{ line: number; value?: string; enabled?: boolean }> = [];
    const deletes: number[] = [];
    const additions: Array<{ key: string; value: string }> = [];

    for (const line of files.lines) {
      if (line.kind === "var") {
        if (drafts[line.key] !== line.value) {
          edits.push({ line, value: drafts[line.key] });
        } else if (!line.enabled && drafts[line.key]) {
          edits.push({ line, enabled: true });
        }
      } else if (line.kind === "raw") {
        if (drafts[line.key]) {
          edits.push({ line, value: drafts[line.key] });
        }
      }
    }

    for (const key of Object.keys(drafts)) {
      const line = files.lines.find((l) => l.key === key);
      if (!line || line.kind !== "var") continue;
      if (drafts[key] !== line.value) {
        edits.push({ line, value: drafts[key] });
      } else if (!line.enabled && drafts[key]) {
        edits.push({ line, enabled: true });
      }
    }

    for (const key of Object.keys(drafts)) {
      const line = files.lines.find((l) => l.key === key);
      if (!line || line.kind !== "var") continue;
      if (drafts[key] === null && line.value) {
        deletes.push(line.line);
      }
    }

    for (const [key, value] of Object.entries(drafts)) {
      if (value === null) continue;
      const existing = files.lines.find((l) => l.key === key);
      if (!existing || existing.kind !== "var") {
        additions.push({ key, value: String(value) });
      }
    }

    saveMutation.mutate({ id: files.id, payload: { edits, deletes, additions } });
  };

  const handleRecreate = () => {
    recreateMutation.mutate({ id: files.id });
  };

  if (isLoading) return <div className="p-4 text-center text-gray-500">Loading...</div>;
  if (!files) return null;

  const isSecret = (key: string) => SECRET_PATTERNS.some((re) => re.test(key));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Environment Variables</h3>
        <div className="flex gap-2">
          <button
            onClick={handleSave}
            disabled={saveMutation.isPending || saveError}
            className="flex items-center gap-1 px-3 py-1.5 bg-green-600 text-white rounded-md hover:bg-green-700 disabled:opacity-50"
          >
            <Save size={14} /> Save
          </button>
          <button
            onClick={handleRecreate}
            disabled={recreateMutation.isPending || recreateError}
            className="flex items-center gap-1 px-3 py-1.5 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:opacity-50"
          >
            <RefreshCw size={14} /> Recreate Agent
          </button>
        </div>
      </div>

      {saveError && (
        <div className="flex items-center gap-2 text-red-600 bg-red-50 p-3 rounded-md">
          <AlertCircle size={16} />
          <span>{saveError}</span>
        </div>
      )}

      {recreateError && (
        <div className="flex items-center gap-2 text-red-600 bg-red-50 p-3 rounded-md">
          <AlertCircle size={16} />
          <span>{recreateError}</span>
        </div>
      )}

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b">
            <tr>
              <th className="px-4 py-2 text-left">Key</th>
              <th className="px-4 py-2 text-left">Value</th>
              <th className="px-4 py-2 text-center">Actions</th>
            </tr>
          </thead>
          <tbody>
            {files.lines.map((line, idx) => (
              <tr key={idx} className="border-t hover:bg-gray-50">
                <td className="px-4 py-2 font-mono text-xs">{line.key}</td>
                <td className="px-4 py-2">
                  {line.kind === "raw" ? (
                    <span className="text-gray-400 italic">[raw line]</span>
                  ) : (
                    <div className="flex items-center gap-2">
                      {!line.enabled && (
                        <button
                          onClick={() => handleEnable(line.line, line.key)}
                          className="text-xs text-green-600 hover:underline"
                        >
                          Enable
                        </button>
                      )}
                      {isSecret(line.key) ? (
                        <span className="font-mono text-xs">{maskValue(line.value)}</span>
                      ) : (
                        <span className="font-mono text-xs">{line.value || "(unset)"}</span>
                      )}
                    </div>
                  )}
                </td>
                <td className="px-4 py-2">
                  {editingLine === line.line ? (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        onBlur={handleSaveEdit}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleSaveEdit();
                          else if (e.key === "Escape") handleCancelEdit();
                        }}
                        className="w-40 border rounded px-1 text-xs"
                        autoFocus
                      />
                      <button onClick={handleSaveEdit} className="text-green-600 hover:bg-green-50 p-1 rounded">
                        <Check size={14} />
                      </button>
                      <button onClick={handleCancelEdit} className="text-red-600 hover:bg-red-50 p-1 rounded">
                        <X size={14} />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => handleEdit(line.line, line.key)}
                        className="text-blue-600 hover:bg-blue-50 p-1 rounded"
                        title="Edit"
                      >
                        <Edit size={14} />
                      </button>
                      <button
                        onClick={() => handleDelete(line.line, line.key)}
                        className="text-red-600 hover:bg-red-50 p-1 rounded"
                        title="Delete"
                      >
                        <Trash2 size={14} />
                      </button>
                      <button
                        onClick={() => handleAdd()}
                        className="text-green-600 hover:bg-green-50 p-1 rounded"
                        title="Add new variable"
                      >
                        <Plus size={14} />
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between">
        <button
          onClick={() => setReveal(!reveal)}
          className="text-sm text-gray-500 hover:text-gray-700"
        >
          {reveal ? "Hide secrets" : "Show secrets"}
        </button>
        <span className="text-xs text-gray-400">
          Changes require agent recreation to take effect.
        </span>
      </div>
    </div>
  );
}

function Edit({ size = 16 }: { size?: number }) {
  return <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></svg>;
}
