import React from 'react';
import {
  Check,
  Copy,
  Filter,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { MCPServerConfig } from '../../types';

export interface MCPInstalledServersViewProps {
  mcpServers: MCPServerConfig[];
  filteredInstalled: MCPServerConfig[];
  searchQuery: string;
  selectedCategory: string;
  selectedCapability: string;
  installedCategories: string[];
  installedCategoryCounts: Record<string, number>;
  availableCapabilities: string[];
  copiedId: string | null;
  onChangeSearch: (value: string) => void;
  onSelectCategory: (category: string) => void;
  onSelectCapability: (capability: string) => void;
  onExportMcpJson: () => void;
  onBrowseCatalog: () => void;
  onTestServer: (serverId: string) => void;
  onToggleServer: (serverId: string) => void;
  onConfigureServer: (server: MCPServerConfig) => void;
  onDeleteServer?: (serverId: string) => void;
  renderCategoryIcon: (category: string) => React.ReactNode;
}

export const MCPInstalledServersView: React.FC<MCPInstalledServersViewProps> = ({
  mcpServers,
  filteredInstalled,
  searchQuery,
  selectedCategory,
  selectedCapability,
  installedCategories,
  installedCategoryCounts,
  availableCapabilities,
  copiedId,
  onChangeSearch,
  onSelectCategory,
  onSelectCapability,
  onExportMcpJson,
  onBrowseCatalog,
  onTestServer,
  onToggleServer,
  onConfigureServer,
  onDeleteServer,
  renderCategoryIcon,
}) => {
  return (
    <>
      {/* Search Input, Category Filter, and Export Bar */}
      <div className="space-y-3.5">
        <div className="flex flex-col sm:flex-row items-center gap-3">
          <div className="relative flex-1 w-full">
            <input
              id="mcp-installed-search-input"
              type="text"
              placeholder="Search installed MCP servers in mcpServers state..."
              value={searchQuery}
              onChange={(e) => onChangeSearch(e.target.value)}
              className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl pl-10 pr-24 py-3 text-sm text-slate-900 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all shadow-inner"
            />
            <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 top-3.5" />
            <div className="absolute right-3 top-2.5 flex items-center gap-1.5">
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => onChangeSearch('')}
                  className="px-1.5 py-1 text-[11px] rounded-md bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-800 flex items-center gap-1 transition-colors cursor-pointer"
                  title="Clear search"
                >
                  <X className="w-3 h-3" />
                  <span>Clear</span>
                </button>
              )}
              <span className="text-[10px] font-mono tabular-nums px-2 py-1 rounded bg-slate-100 dark:bg-slate-900/80 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800/80">
                {filteredInstalled.length} / {mcpServers.length}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 self-start sm:self-auto">
            <button
              type="button"
              id="export-mcp-json-btn"
              onClick={onExportMcpJson}
              className="flex items-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
              title="Copy mcpServers JSON configuration to clipboard"
            >
              {copiedId === 'exported-mcp-json' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="text-emerald-600 dark:text-emerald-400">Copied JSON!</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                  <span>Export JSON</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onBrowseCatalog}
              className="flex items-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 border border-indigo-200 dark:border-indigo-500/30 transition-colors cursor-pointer"
              title="Open Official mcpservers.org Catalog"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>Browse Catalog</span>
            </button>
          </div>
        </div>

        {/* Category Filter Pills */}
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider shrink-0 pl-1 hidden md:flex">
            <Filter className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Category:</span>
          </div>
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1.5 scrollbar-none text-xs w-full">
            {installedCategories.map((cat) => {
              const isSelected = selectedCategory === cat;
              const count = installedCategoryCounts[cat] ?? 0;
              return (
                <button
                  type="button"
                  key={cat}
                  id={`mcp-installed-category-${cat.toLowerCase().replace(/[^a-z0-9]/g, '-')}`}
                  onClick={() => onSelectCategory(cat)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-medium whitespace-nowrap transition-all border cursor-pointer ${
                    isSelected
                      ? 'bg-emerald-600 text-white border-emerald-500 shadow-sm shadow-emerald-500/20'
                      : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 border-slate-200 dark:border-slate-800/80 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  {renderCategoryIcon(cat)}
                  <span>{cat}</span>
                  <span
                    className={`px-1.5 py-0.2 rounded-md text-[10px] font-mono tabular-nums ${
                      isSelected
                        ? 'bg-emerald-700/80 text-white'
                        : 'bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Tool Capability Filter Pills */}
        {availableCapabilities.length > 1 && (
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider shrink-0 pl-1 hidden md:flex">
              <Wrench className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>Capability:</span>
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1.5 scrollbar-none text-xs w-full">
              {availableCapabilities.map((cap) => {
                const isSelected = selectedCapability === cap;
                return (
                  <button
                    type="button"
                    key={cap}
                    id={`mcp-capability-filter-${cap.toLowerCase().replace(/[^a-z0-9]/g, '-')}`}
                    onClick={() => onSelectCapability(cap)}
                    className={`flex items-center gap-1 px-2.5 py-1 rounded-lg font-mono text-[11px] whitespace-nowrap transition-all border cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-600 text-white border-indigo-500 shadow-sm shadow-indigo-500/20'
                        : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <span>{cap}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Active Filter Chips */}
        {(selectedCategory !== 'All' || selectedCapability !== 'All' || searchQuery.trim()) && (
          <div className="flex items-center gap-2 text-xs bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800/80 px-3 py-2 rounded-xl text-slate-700 dark:text-slate-300 flex-wrap">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">Active filters:</span>
            {selectedCategory !== 'All' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 font-medium text-[11px]">
                {renderCategoryIcon(selectedCategory)}
                <span>{selectedCategory}</span>
                <button type="button" onClick={() => onSelectCategory('All')} className="hover:text-slate-900 dark:hover:text-white p-0.5 cursor-pointer" title="Clear category filter">
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {selectedCapability !== 'All' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-500/30 font-mono text-[11px]">
                <Wrench className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                <span>{selectedCapability}</span>
                <button type="button" onClick={() => onSelectCapability('All')} className="hover:text-slate-900 dark:hover:text-white p-0.5 cursor-pointer" title="Clear capability filter">
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {searchQuery.trim() && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 font-medium text-[11px]">
                <Search className="w-3 h-3 text-slate-500 dark:text-slate-400" />
                <span>&quot;{searchQuery}&quot;</span>
                <button type="button" onClick={() => onChangeSearch('')} className="hover:text-slate-900 dark:hover:text-white p-0.5 cursor-pointer" title="Clear search query">
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                onSelectCategory('All');
                onSelectCapability('All');
                onChangeSearch('');
              }}
              className="ml-auto text-emerald-700 dark:text-emerald-400 hover:underline text-[11px] font-medium cursor-pointer"
            >
              Clear filters
            </button>
          </div>
        )}
      </div>

      {/* Installed Servers Grid */}
      {filteredInstalled.length === 0 ? (
        <div className="p-12 text-center border border-dashed border-slate-300 dark:border-slate-800 rounded-2xl bg-slate-50/70 dark:bg-slate-950/40 space-y-3">
          <Server className="w-10 h-10 text-slate-400 dark:text-slate-600 mx-auto" />
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">No MCP Servers Found</h3>
          <p className="text-xs text-slate-600 dark:text-slate-400 max-w-md mx-auto">
            {searchQuery || selectedCategory !== 'All'
              ? `No installed servers match your filters (${selectedCategory !== 'All' ? `Category: ${selectedCategory}` : ''}${searchQuery ? ` Query: "${searchQuery}"` : ''}).`
              : 'The mcpServers state is empty. Open the Secondary Source (Official mcpservers.org) to install verified servers.'}
          </p>
          <div className="flex items-center justify-center gap-2 pt-1">
            {(searchQuery || selectedCategory !== 'All') && (
              <button
                type="button"
                onClick={() => {
                  onSelectCategory('All');
                  onChangeSearch('');
                }}
                className="px-3.5 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold border border-slate-300 dark:border-slate-700 transition-all cursor-pointer"
              >
                Reset Filters
              </button>
            )}
            <button
              type="button"
              onClick={onBrowseCatalog}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm transition-all cursor-pointer"
            >
              Browse Official mcpservers.org Registry
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredInstalled.map((server) => (
            <div
              key={server.id}
              className={`bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex flex-col justify-between transition-all ${
                server.enabled ? 'border-l-4 border-l-indigo-500 shadow-md shadow-indigo-950/10 dark:shadow-indigo-950/20' : 'opacity-70 hover:opacity-100'
              }`}
            >
              <div className="space-y-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                        server.enabled
                          ? 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                      }`}
                    >
                      <Server className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-tight">
                          {server?.name || server?.id || 'MCP Server'}
                        </h3>
                        {server.isOfficial && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[9px] font-semibold bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-500/30">
                            <ShieldCheck className="w-2.5 h-2.5 text-indigo-600 dark:text-indigo-400" />
                            mcpservers.org
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 mt-1">
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800">
                          {server.transport}
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">{server.category}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      id={`test-mcp-${server.id}`}
                      onClick={() => onTestServer(server.id)}
                      className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      title="Test JSON-RPC handshake"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${server.status === 'testing' ? 'animate-spin text-indigo-600 dark:text-indigo-400' : ''}`} />
                    </button>

                    <label className="relative inline-flex items-center cursor-pointer">
                      <input
                        id={`toggle-mcp-switch-${server.id}`}
                        type="checkbox"
                        checked={server.enabled}
                        onChange={() => onToggleServer(server.id)}
                        className="sr-only peer"
                      />
                      <div className="w-9 h-5 bg-slate-300 dark:bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-indigo-600" />
                    </label>
                  </div>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed line-clamp-2">
                  {server.description}
                </p>

                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800/80 font-mono text-[11px] text-indigo-700 dark:text-indigo-300 truncate">
                  {server.url ? (
                    <div className="flex items-center gap-1.5 truncate">
                      <span className="text-cyan-700 dark:text-cyan-400 font-bold text-[10px] px-1.5 py-0.5 rounded bg-cyan-50 dark:bg-cyan-950/60 border border-cyan-200 dark:border-cyan-500/30 shrink-0">
                        {server.transport?.toUpperCase() || 'SSE'}
                      </span>
                      <span className="text-cyan-800 dark:text-cyan-200 truncate">{server.url}</span>
                    </div>
                  ) : (
                    <div className="truncate">
                      <span className="text-slate-400 dark:text-slate-500">$ </span>
                      <span className="text-amber-700 dark:text-amber-300">{server.command || 'mcp-server'}</span>
                      {Array.isArray(server.args) && server.args.length > 0 && (
                        <span className="text-slate-600 dark:text-slate-400"> {server.args.join(' ')}</span>
                      )}
                    </div>
                  )}
                </div>

                {server.env && Object.keys(server.env).length > 0 && (
                  <div className="text-[11px] text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
                    <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Env:</span>
                    <span className="font-mono text-[10px] text-slate-700 dark:text-slate-300">
                      {Object.keys(server.env).join(', ')}
                    </span>
                  </div>
                )}

                <div>
                  <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1.5 flex items-center gap-1">
                    <Wrench className="w-3 h-3 text-slate-400 dark:text-slate-500" />
                    Tools ({(server.toolsProvided || []).length})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(server.toolsProvided || []).map((tool) => (
                      <span
                        key={tool}
                        className="px-2 py-0.5 rounded-md text-[10px] font-mono bg-slate-100 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800"
                      >
                        {tool}
                      </span>
                    ))}
                    {(!server.toolsProvided || server.toolsProvided.length === 0) && (
                      <span className="text-[10px] text-slate-500 italic">No tools advertised</span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between pt-3.5 mt-3.5 border-t border-slate-200 dark:border-slate-800 text-[11px]">
                <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      server.status === 'connected' ? 'bg-emerald-500 dark:bg-emerald-400' : 'bg-slate-400 dark:bg-slate-500'
                    }`}
                  />
                  <span>{server.status === 'connected' ? 'Ready & Bound' : 'Inactive'}</span>
                </span>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onConfigureServer(server)}
                    className="px-2.5 py-1 rounded-lg text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-medium transition-colors cursor-pointer"
                  >
                    Settings
                  </button>

                  {onDeleteServer && (
                    <button
                      type="button"
                      onClick={() => onDeleteServer(server.id)}
                      className="p-1 rounded-lg text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 transition-colors cursor-pointer"
                      title="Remove server from mcpServers state"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
};
