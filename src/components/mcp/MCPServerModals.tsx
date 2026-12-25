import React, { useId, useRef, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Settings2,
  Sparkles,
} from 'lucide-react';
import type { MCPServerConfig } from '../../types';
import { useModalEscape } from '../../utils/useModalEscape';

export interface ConfigureServerModalProps {
  server: MCPServerConfig | null;
  onClose: () => void;
  onSave: (e: React.FormEvent) => void;
  configuredArgs: string;
  setConfiguredArgs: (args: string) => void;
  configuredEnv: Record<string, string>;
  setConfiguredEnv: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  selectedAgentId: string;
}

export const ConfigureServerModal: React.FC<ConfigureServerModalProps> = ({
  server,
  onClose,
  onSave,
  configuredArgs,
  setConfiguredArgs,
  configuredEnv,
  setConfiguredEnv,
  selectedAgentId,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const isOpen = Boolean(server);
  useModalEscape(isOpen, onClose, false, dialogRef);
  const [showSecrets, setShowSecrets] = useState<Record<string, boolean>>({});

  if (!server) return null;

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl bg-white dark:bg-slate-900 border border-slate-300/80 dark:border-slate-700/80 rounded-2xl p-6 shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-start justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-500/30 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
              <Settings2 className="w-5 h-5" />
            </div>
            <div>
              <h3 id={titleId} className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                Configure {server.name}
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {server.vendor} • {server.packageOrRepo || server.category}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close configure MCP server modal"
            onClick={onClose}
            className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white text-lg p-1 cursor-pointer"
          >
            ✕
          </button>
        </div>

        <form onSubmit={onSave} className="space-y-4">
          {/* Command & Arguments */}
          <div className="space-y-3 bg-slate-50 dark:bg-slate-950 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                Execution Command
              </label>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 border border-slate-200 dark:border-slate-800">
                {server.transport.toUpperCase()}
              </span>
            </div>
            <div className="font-mono text-xs text-amber-700 dark:text-amber-300 bg-white dark:bg-slate-900 p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
              {server.command || 'npx'}
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider block mb-1">
                Command Arguments
              </label>
              <input
                type="text"
                value={configuredArgs}
                onChange={(e) => setConfiguredArgs(e.target.value)}
                placeholder="Arguments separated by spaces"
                className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5 text-xs font-mono text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
              <span className="text-[10px] text-slate-500 mt-1 block">
                You can customize paths (e.g. workspace mount) or flags.
              </span>
            </div>
          </div>

          {/* Environment Variables */}
          {server.envRequirements && server.envRequirements.length > 0 && (
            <div className="space-y-3 bg-slate-50 dark:bg-slate-950 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
              <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 uppercase tracking-wider block">
                Required Credentials &amp; Environment Variables
              </label>

              {(server.envRequirements || []).map((req) => (
                <div key={req.name} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-mono font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                      {req.name}
                      {req.required && (
                        <span className="text-amber-600 dark:text-amber-400 text-[10px]">*required</span>
                      )}
                    </span>
                    <span className="text-[10px] text-slate-600 dark:text-slate-400">{req.description}</span>
                  </div>

                  <div className="relative">
                    <input
                      type={showSecrets[req.name] ? 'text' : 'password'}
                      required={req.required}
                      value={configuredEnv[req.name] || ''}
                      onChange={(e) => setConfiguredEnv(prev => ({ ...prev, [req.name]: e.target.value }))}
                      placeholder={req.placeholder || 'Enter value...'}
                      className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5 pr-10 text-xs font-mono text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSecrets(prev => ({ ...prev, [req.name]: !prev[req.name] }))}
                      className="absolute right-3 top-2.5 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
                    >
                      {showSecrets[req.name] ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-5 py-2.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow-lg shadow-indigo-500/20 transition-all flex items-center gap-2 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Save to mcpServers ({selectedAgentId})</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export interface AddCustomServerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
  newServerName: string;
  setNewServerName: (s: string) => void;
  newServerCategory: string;
  setNewServerCategory: (s: string) => void;
  newServerCommand: string;
  setNewServerCommand: (s: string) => void;
  newServerArgs: string;
  setNewServerArgs: (s: string) => void;
  newServerTransport: 'stdio' | 'sse' | 'http';
  setNewServerTransport: (t: 'stdio' | 'sse' | 'http') => void;
  newServerUrl: string;
  setNewServerUrl: (s: string) => void;
}

export const AddCustomServerModal: React.FC<AddCustomServerModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
  newServerName,
  setNewServerName,
  newServerCategory,
  setNewServerCategory,
  newServerCommand,
  setNewServerCommand,
  newServerArgs,
  setNewServerArgs,
  newServerTransport,
  setNewServerTransport,
  newServerUrl,
  setNewServerUrl,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalEscape(isOpen, onClose, false, dialogRef);

  if (!isOpen) return null;

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-300/80 dark:border-slate-700/80 rounded-2xl p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
          <h3 id={titleId} className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            Register Custom MCP Server into mcpServers
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            Cancel
          </button>
        </div>

        <form onSubmit={onSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider block mb-1">
                Server Name
              </label>
              <input
                type="text"
                required
                placeholder="e.g. My Internal Tool Server"
                value={newServerName}
                onChange={(e) => setNewServerName(e.target.value)}
                className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5 text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </div>
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider block mb-1">
                Category
              </label>
              <input
                type="text"
                placeholder="e.g. Custom / Internal"
                value={newServerCategory}
                onChange={(e) => setNewServerCategory(e.target.value)}
                className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5 text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </div>
          </div>

          <div>
            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider block mb-1">
              Transport Protocol
            </label>
            <select
              value={newServerTransport}
              onChange={(e) => setNewServerTransport(e.target.value as 'stdio' | 'sse' | 'http')}
              className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5 text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            >
              <option value="http">http (Streamable HTTP / MCP endpoint)</option>
              <option value="sse">sse (Server-Sent Events HTTP endpoint)</option>
              <option value="stdio">stdio (Standard Input/Output process)</option>
            </select>
          </div>

          {newServerTransport === 'stdio' ? (
            <>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider block mb-1">
                  Command / Binary
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. npx -y @modelcontextprotocol/server-postgres or uvx"
                  value={newServerCommand}
                  onChange={(e) => setNewServerCommand(e.target.value)}
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5 text-xs font-mono text-indigo-700 dark:text-indigo-300 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider block mb-1">
                  Arguments (space separated)
                </label>
                <input
                  type="text"
                  placeholder="e.g. -y @modelcontextprotocol/server-name --flag"
                  value={newServerArgs}
                  onChange={(e) => setNewServerArgs(e.target.value)}
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5 text-xs font-mono text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
              </div>
            </>
          ) : (
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider block mb-1">
                HTTP / SSE Endpoint URL
              </label>
              <input
                type="url"
                required
                placeholder="http://everos-mcp:8765/mcp"
                value={newServerUrl}
                onChange={(e) => setNewServerUrl(e.target.value)}
                className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5 text-xs font-mono text-cyan-700 dark:text-cyan-300 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-500 shadow-sm cursor-pointer"
            >
              Register Server into mcpServers
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
