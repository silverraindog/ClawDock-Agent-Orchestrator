import React from 'react';
import { AlertCircle, Code2, Download } from 'lucide-react';
import type { MCPServerConfig } from '../../types';

export interface MCPImportJsonPanelProps {
  jsonSnippet: string;
  jsonError: string | null;
  parsedImportServers: MCPServerConfig[];
  onChangeSnippet: (value: string) => void;
  onClear: () => void;
  onExecuteImport: () => void;
}

const MCP_JSON_PLACEHOLDER = `{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": {
        "GITHUB_PERSONAL_ACCESS_TOKEN": "<YOUR_GITHUB_PAT>"
      }
    },
    "postgres": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-postgres", "postgresql://localhost/mydb"]
    }
  }
}`;

export const MCPImportJsonPanel: React.FC<MCPImportJsonPanelProps> = ({
  jsonSnippet,
  jsonError,
  parsedImportServers,
  onChangeSnippet,
  onClear,
  onExecuteImport,
}) => {
  return (
    <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-4">
      <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Code2 className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            Import Model Context Protocol (MCP) JSON into mcpServers State
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Paste configuration snippets from{' '}
            <a
              href="https://mcpservers.org/official"
              target="_blank"
              rel="noreferrer"
              className="text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              mcpservers.org
            </a>
            , Claude Desktop (<code className="text-slate-700 dark:text-slate-300">claude_desktop_config.json</code>), or Cursor.
          </p>
        </div>
      </div>

      <div className="space-y-2">
        <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider block">
          MCP Configuration Snippet
        </label>
        <textarea
          rows={8}
          value={jsonSnippet}
          onChange={(e) => onChangeSnippet(e.target.value)}
          placeholder={MCP_JSON_PLACEHOLDER}
          className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 text-xs font-mono text-indigo-700 dark:text-indigo-300 placeholder-slate-400 dark:placeholder-slate-600 focus:outline-none focus:ring-1 focus:ring-indigo-500 leading-relaxed"
        />
      </div>

      {jsonError && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/20 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
          <span>{jsonError}</span>
        </div>
      )}

      {parsedImportServers.length > 0 && (
        <div className="space-y-3 pt-2">
          <div className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
            <span>Detected Servers to Import into mcpServers ({parsedImportServers.length})</span>
            <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-normal">Valid JSON structure</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {parsedImportServers.map((s) => (
              <div
                key={s.id}
                className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs flex items-center justify-between"
              >
                <div>
                  <div className="font-bold text-slate-900 dark:text-white">{s.name}</div>
                  <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-[200px]">
                    {s.command} {s.args?.join(' ')}
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded text-[10px] bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 font-mono">
                  {s.transport}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={onClear}
          className="px-3.5 py-1.5 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
        >
          Clear
        </button>
        <button
          type="button"
          onClick={onExecuteImport}
          disabled={parsedImportServers.length === 0}
          className="px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white shadow-sm shadow-indigo-500/20 transition-all flex items-center gap-2 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Install {parsedImportServers.length} Servers into mcpServers</span>
        </button>
      </div>
    </div>
  );
};
