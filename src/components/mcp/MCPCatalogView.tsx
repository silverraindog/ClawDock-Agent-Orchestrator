import React from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Database,
  Download,
  ExternalLink,
  Filter,
  Globe,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { MCPServerConfig } from '../../types';
import { OFFICIAL_MCP_CATEGORIES } from '../../data/officialMcpServers';

export interface MCPCatalogViewProps {
  catalogServers: MCPServerConfig[];
  filteredCatalog: MCPServerConfig[];
  remoteSources: { source: string; servers: MCPServerConfig[]; error?: string }[];
  catalogStats: { total: number; installed: number; ready: number };
  catalogCategoryCounts: Record<string, number>;
  searchQuery: string;
  selectedCategory: string;
  filterInstalledStatus: 'all' | 'ready' | 'installed';
  targetAgent: string;
  isRefreshingCatalog: boolean;
  copiedId: string | null;
  setSearchQuery: (q: string) => void;
  setSelectedCategory: (cat: string) => void;
  setFilterInstalledStatus: (status: 'all' | 'ready' | 'installed') => void;
  setTargetAgent: (agent: string) => void;
  isServerInstalled: (server: MCPServerConfig) => boolean;
  getInstalledServerConfig: (server: MCPServerConfig) => MCPServerConfig | undefined;
  onInstallEssentials: () => void;
  onManualRefreshCatalog: () => void;
  onOpenConfigure: (server: MCPServerConfig) => void;
  onInstallToMcpServers: (server: MCPServerConfig, targetBot?: string) => void;
  onTestServer: (serverId: string) => void;
  onDeleteServer?: (serverId: string) => void;
  onCopyToClipboard: (text: string, id: string) => void;
  renderCategoryIcon: (cat: string) => React.ReactNode;
}

export const MCPCatalogView: React.FC<MCPCatalogViewProps> = ({
  catalogServers,
  filteredCatalog,
  remoteSources,
  catalogStats,
  catalogCategoryCounts,
  searchQuery,
  selectedCategory,
  filterInstalledStatus,
  targetAgent,
  isRefreshingCatalog,
  copiedId,
  setSearchQuery,
  setSelectedCategory,
  setFilterInstalledStatus,
  setTargetAgent,
  isServerInstalled,
  getInstalledServerConfig,
  onInstallEssentials,
  onManualRefreshCatalog,
  onOpenConfigure,
  onInstallToMcpServers,
  onTestServer,
  onDeleteServer,
  onCopyToClipboard,
  renderCategoryIcon,
}) => {
  return (
    <div className="space-y-5">
      {/* Secondary Source Banner */}
      <div className="p-4 rounded-xl bg-gradient-to-r from-indigo-50 dark:from-indigo-950/60 via-white dark:via-slate-900 to-slate-50 dark:to-slate-950 border border-indigo-500/30 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-500/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5 text-indigo-700 dark:text-indigo-300" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-bold text-slate-900 dark:text-white">Secondary Source: mcpservers.org/official</span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 font-mono border border-indigo-500/30 flex items-center gap-1">
                <Sparkles className="w-2.5 h-2.5 text-indigo-600 dark:text-indigo-400" />
                Official Catalog
              </span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 font-mono">
                {catalogStats.installed} / {catalogStats.total} installed
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              Browse the official Model Context Protocol catalog and install servers directly into your active <code className="text-emerald-600 dark:text-emerald-400 font-mono">mcpServers</code> state.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0 self-start lg:self-auto">
          <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-950 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300">
            <span className="text-[11px] text-slate-600 dark:text-slate-400 font-medium">Install Target:</span>
            <select
              id="target-agent-select"
              value={targetAgent}
              onChange={(e) => setTargetAgent(e.target.value)}
              className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded px-2 py-0.5 text-xs text-indigo-700 dark:text-indigo-300 font-semibold focus:outline-none cursor-pointer"
            >
              <option value="openclaw">OpenClaw</option>
              <option value="zeroclaw">ZeroClaw</option>
              <option value="hermes-agent">Nous Hermes 3.11</option>
              <option value="picoclaw">PicoClaw</option>
            </select>
          </div>

          <button
            id="install-essentials-btn"
            onClick={onInstallEssentials}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 shadow-sm shadow-indigo-500/20 transition-all"
            title="Quick-install GitHub, Filesystem, Memory, and Fetch MCP servers"
          >
            <Download className="w-3 h-3" />
            <span>Quick Install Essentials</span>
          </button>

          <a
            href="https://mcpservers.org/official"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-slate-800 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 transition-colors"
          >
            <span>mcpservers.org</span>
            <ExternalLink className="w-3 h-3 text-slate-600 dark:text-slate-400" />
          </a>

          <button
            onClick={onManualRefreshCatalog}
            disabled={isRefreshingCatalog}
            className="p-2 rounded-lg text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 transition-colors"
            title="Refresh official registry"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingCatalog ? 'animate-spin text-indigo-600 dark:text-indigo-400' : ''}`} />
          </button>
        </div>
      </div>

      {/* Search and Category Filters */}
      <div className="space-y-3.5">
        <div className="flex flex-col sm:flex-row items-center gap-3">
          <div className="relative flex-1 w-full">
            <input
              id="mcp-catalog-search-input"
              type="text"
              placeholder="Search official servers by name, package (@modelcontextprotocol/...), tool (read_file, query), or vendor..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl pl-10 pr-24 py-3 text-xs sm:text-sm text-slate-800 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all shadow-inner"
            />
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5" />
            <div className="absolute right-3 top-2.5 flex items-center gap-1.5">
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="px-1.5 py-1 text-[11px] rounded-md bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-800 flex items-center gap-1 transition-colors"
                  title="Clear search query"
                >
                  <X className="w-3 h-3" />
                  <span>Clear</span>
                </button>
              )}
              <span className="text-[10px] font-mono px-2 py-1 rounded bg-white/90 dark:bg-slate-900/80 text-slate-600 dark:text-slate-400 border border-slate-200/80 dark:border-slate-800/80">
                {filteredCatalog.length} found
              </span>
            </div>
          </div>

          {/* Status Toggle Pills */}
          <div className="flex items-center bg-slate-50 dark:bg-slate-950 p-1 rounded-xl border border-slate-200 dark:border-slate-800 text-xs shrink-0 self-start sm:self-auto">
            <button
              onClick={() => setFilterInstalledStatus('all')}
              className={`px-3 py-1.5 rounded-lg font-medium transition-all ${
                filterInstalledStatus === 'all'
                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              All ({catalogStats.total})
            </button>
            <button
              onClick={() => setFilterInstalledStatus('ready')}
              className={`px-3 py-1.5 rounded-lg font-medium transition-all flex items-center gap-1.5 ${
                filterInstalledStatus === 'ready'
                  ? 'bg-indigo-600 text-white font-semibold shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <span>Ready</span>
              <span className="text-[10px] px-1 rounded bg-white/80 dark:bg-slate-900/60 text-slate-700 dark:text-slate-300">{catalogStats.ready}</span>
            </button>
            <button
              onClick={() => setFilterInstalledStatus('installed')}
              className={`px-3 py-1.5 rounded-lg font-medium transition-all flex items-center gap-1.5 ${
                filterInstalledStatus === 'installed'
                  ? 'bg-emerald-600 text-white font-semibold shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <span>Installed</span>
              <span className="text-[10px] px-1 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">{catalogStats.installed}</span>
            </button>
          </div>
        </div>

        {/* Category Filter Pills */}
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400 font-semibold uppercase tracking-wider shrink-0 pl-1 hidden md:flex">
            <Filter className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            <span>Category:</span>
          </div>
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1.5 scrollbar-none text-xs w-full">
            {OFFICIAL_MCP_CATEGORIES.map((cat) => {
              const isSelected = selectedCategory === cat;
              const count = catalogCategoryCounts[cat] ?? 0;
              return (
                <button
                  key={cat}
                  id={`mcp-catalog-category-${cat.toLowerCase().replace(/[^a-z0-9]/g, '-')}`}
                  onClick={() => setSelectedCategory(cat)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-medium whitespace-nowrap transition-all border ${
                    isSelected
                      ? 'bg-indigo-600 text-white border-indigo-500 shadow-sm shadow-indigo-500/20'
                      : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 border-slate-200/80 dark:border-slate-800/80 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  {renderCategoryIcon(cat)}
                  <span>{cat}</span>
                  <span className={`px-1.5 py-0.2 rounded-md text-[10px] font-mono ${
                    isSelected
                      ? 'bg-indigo-700/80 text-white'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800'
                  }`}>
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Active Filter Chips */}
        {(selectedCategory !== 'All' || searchQuery.trim() || filterInstalledStatus !== 'all') && (
          <div className="flex items-center gap-2 text-xs bg-slate-50/90 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800/80 px-3 py-2 rounded-xl text-slate-700 dark:text-slate-300 flex-wrap">
            <span className="text-[11px] text-slate-600 dark:text-slate-400 font-medium">Active filters:</span>
            {selectedCategory !== 'All' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 font-medium text-[11px]">
                {renderCategoryIcon(selectedCategory)}
                <span>{selectedCategory}</span>
                <button onClick={() => setSelectedCategory('All')} className="hover:text-slate-900 dark:hover:text-white p-0.5" title="Clear category filter">
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {searchQuery.trim() && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 font-medium text-[11px]">
                <Search className="w-3 h-3 text-slate-600 dark:text-slate-400" />
                <span>"{searchQuery}"</span>
                <button onClick={() => setSearchQuery('')} className="hover:text-slate-900 dark:hover:text-white p-0.5" title="Clear search query">
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {filterInstalledStatus !== 'all' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 font-medium text-[11px]">
                <span>Status: {filterInstalledStatus}</span>
                <button onClick={() => setFilterInstalledStatus('all')} className="hover:text-slate-900 dark:hover:text-white p-0.5" title="Reset status filter">
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
          </div>
        )}

        {/* Remote Sources Listing */}
        {remoteSources.length > 0 && (
          <div className="space-y-4 pt-4 border-t border-slate-200 dark:border-slate-800">
            <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider flex items-center gap-2">
              <Globe className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              Remote MCP Registries
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {remoteSources.map(rs => (
                <div key={rs.source} className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-bold text-sm text-slate-900 dark:text-white">{rs.source}</span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono">
                      {rs.servers.length} servers
                    </span>
                  </div>
                  {rs.error && <p className="text-[10px] text-rose-600 dark:text-rose-400">Error: {rs.error}</p>}
                  <div className="max-h-40 overflow-y-auto space-y-1 custom-scrollbar">
                    {rs.servers.map(s => (
                      <div key={s.id} className="text-[11px] text-slate-600 dark:text-slate-400 p-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-900 border border-transparent hover:border-slate-200 dark:hover:border-slate-800 flex justify-between">
                        <span className="truncate">{s.name}</span>
                        <button onClick={() => onInstallToMcpServers(s, targetAgent)} className="text-indigo-600 dark:text-indigo-400 font-bold hover:underline">
                          Install
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Official Servers Grouped by Category */}
      {filteredCatalog.length === 0 ? (
        <div className="p-10 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-2xl bg-slate-50/75 dark:bg-slate-950/40 space-y-3">
          <ShieldCheck className="w-8 h-8 text-slate-600 mx-auto" />
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">No Official Servers Found</h3>
          <p className="text-xs text-slate-600 dark:text-slate-400 max-w-md mx-auto">
            {searchQuery
              ? `No official servers match "${searchQuery}".`
              : filterInstalledStatus === 'ready'
                ? 'All catalog servers are currently installed in mcpServers.'
                : filterInstalledStatus === 'installed'
                  ? 'No official servers from this category are installed in mcpServers yet.'
                  : 'No servers found matching current filters.'}
          </p>
          {(searchQuery || selectedCategory !== 'All' || filterInstalledStatus !== 'all') && (
            <button
              onClick={() => {
                setSearchQuery('');
                setSelectedCategory('All');
                setFilterInstalledStatus('all');
              }}
              className="px-3.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-medium border border-slate-300 dark:border-slate-700"
            >
              Reset Filters
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-10">
          {/* Category Quick Navigation Bar */}
          <div className="p-3 bg-slate-50/90 dark:bg-slate-950/80 border border-slate-200/80 dark:border-slate-800/80 rounded-xl flex items-center gap-2 overflow-x-auto scrollbar-none shadow-sm">
            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider shrink-0 px-1">
              Jump to Category:
            </span>
            {OFFICIAL_MCP_CATEGORIES.filter(cat => cat !== 'All').map((cat) => {
              const count = catalogServers.filter(s => (s.category || 'Other') === cat).length;
              if (count === 0) return null;
              return (
                <a
                  key={cat}
                  href={`#mcp-cat-section-${cat.toLowerCase().replace(/[^a-z0-9]/g, '-')}`}
                  onClick={(e) => {
                    e.preventDefault();
                    setSelectedCategory(cat);
                    const el = document.getElementById(`mcp-cat-section-${cat.toLowerCase().replace(/[^a-z0-9]/g, '-')}`);
                    if (el) el.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-all border ${
                    selectedCategory === cat
                      ? 'bg-indigo-600 text-white border-indigo-500 shadow-sm'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-800'
                  }`}
                >
                  {renderCategoryIcon(cat)}
                  <span>{cat}</span>
                  <span className="text-[10px] font-mono px-1 rounded bg-slate-50/80 dark:bg-slate-950/60 text-slate-600 dark:text-slate-400">
                    {count}
                  </span>
                </a>
              );
            })}
            {selectedCategory !== 'All' && (
              <button
                onClick={() => setSelectedCategory('All')}
                className="ml-auto text-xs text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 underline shrink-0 px-2"
              >
                Show All Categories
              </button>
            )}
          </div>

          {OFFICIAL_MCP_CATEGORIES.filter(cat => cat !== 'All').map((category) => {
            const servers = filteredCatalog.filter(server => (server.category || 'Other') === category);
            if (servers.length === 0) return null;

            return (
              <div
                key={category}
                id={`mcp-cat-section-${category.toLowerCase().replace(/[^a-z0-9]/g, '-')}`}
                className="space-y-4 pt-2 scroll-mt-6"
              >
                <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2.5">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2.5">
                    <div className="w-7 h-7 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
                      {renderCategoryIcon(category)}
                    </div>
                    <span>{category}</span>
                    <span className="text-xs font-mono font-normal px-2 py-0.5 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                      {servers.length} servers
                    </span>
                  </h3>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {servers.map((server) => {
                    const isInstalled = isServerInstalled(server);
                    const installedConfig = getInstalledServerConfig(server);

                    return (
                      <div
                        key={server.id}
                        className={`bg-slate-50 dark:bg-slate-950 border rounded-2xl p-5 flex flex-col justify-between transition-all group ${
                          isInstalled
                            ? 'border-emerald-500/40 bg-gradient-to-b from-slate-50 dark:from-slate-950 to-emerald-50 dark:to-emerald-950/10'
                            : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-slate-50/90 dark:bg-slate-950/80'
                        }`}
                      >
                        <div className="space-y-3.5">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-center gap-3">
                              <div className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 border ${
                                isInstalled
                                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
                                  : 'bg-indigo-500/10 border-indigo-500/20 text-indigo-600 dark:text-indigo-400'
                              }`}>
                                {server.category?.includes('Database') ? (
                                  <Database className="w-5 h-5" />
                                ) : server.category?.includes('Web') ? (
                                  <Globe className="w-5 h-5" />
                                ) : server.category?.includes('Cloud') ? (
                                  <Cpu className="w-5 h-5" />
                                ) : (
                                  <Terminal className="w-5 h-5" />
                                )}
                              </div>
                              <div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <h3 className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-indigo-700 dark:group-hover:text-indigo-300 transition-colors">
                                    {server.name}
                                  </h3>
                                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[10px] font-semibold bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30">
                                    <ShieldCheck className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                                    Official
                                  </span>
                                </div>
                                <div className="flex items-center gap-2 mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
                                  <span className="font-medium text-slate-700 dark:text-slate-300">{server.vendor}</span>
                                  <span>•</span>
                                  <span className="text-slate-500">{server.category}</span>
                                </div>
                              </div>
                            </div>

                            {isInstalled && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 shrink-0">
                                <CheckCircle2 className="w-3 h-3" />
                                Installed in mcpServers
                              </span>
                            )}
                          </div>

                          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed line-clamp-2">
                            {server.description}
                          </p>

                          <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/80 font-mono text-[11px] text-indigo-700 dark:text-indigo-300 flex items-center justify-between gap-2">
                            <div className="truncate">
                              <span className="text-slate-500">$ </span>
                              <span className="text-amber-700 dark:text-amber-300">{server.command}</span>
                              <span className="text-slate-700 dark:text-slate-300"> {server.args?.join(' ')}</span>
                            </div>
                            <button
                              onClick={() => onCopyToClipboard(`${server.command} ${server.args?.join(' ')}`, server.id)}
                              className="text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 p-1 shrink-0"
                              title="Copy install command"
                            >
                              {copiedId === server.id ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>

                          <div>
                            <div className="text-[10px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider mb-1.5 flex items-center justify-between">
                              <span className="flex items-center gap-1">
                                <Wrench className="w-3 h-3 text-slate-500" />
                                Provided Tools ({(server.toolsProvided || []).length})
                              </span>
                              {server.docsUrl && (
                                <a
                                  href={server.docsUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 text-[10px] inline-flex items-center gap-1 normal-case font-normal"
                                >
                                  <BookOpen className="w-2.5 h-2.5" />
                                  Docs
                                </a>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {(server.toolsProvided || []).slice(0, 5).map((tool) => (
                                <span
                                  key={tool}
                                  className="px-2 py-0.5 rounded-md text-[10px] font-mono bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800"
                                >
                                  {tool}
                                </span>
                              ))}
                              {(server.toolsProvided || []).length > 5 && (
                                <span className="px-2 py-0.5 rounded-md text-[10px] font-mono bg-white dark:bg-slate-900 text-slate-500 border border-slate-200 dark:border-slate-800">
                                  +{(server.toolsProvided.length - 5)} more
                                </span>
                              )}
                            </div>
                          </div>

                          {server.envRequirements && server.envRequirements.length > 0 && (
                            <div className="text-[11px] text-slate-600 dark:text-slate-400 flex items-center gap-1.5 bg-white/80 dark:bg-slate-900/50 p-2 rounded-lg border border-slate-200/60 dark:border-slate-800/60">
                              <AlertCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                              <span className="truncate">
                                Requires: <code className="text-amber-700 dark:text-amber-300 font-mono text-[10px]">{server.envRequirements.map(r => r.name).join(', ')}</code>
                              </span>
                            </div>
                          )}
                        </div>

                        <div className="flex items-center justify-between pt-4 mt-4 border-t border-slate-200/80 dark:border-slate-800/80">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400 flex items-center gap-1.5 font-mono">
                            <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
                            {server.transport.toUpperCase()}
                          </span>

                          <div className="flex items-center gap-2">
                            {isInstalled ? (
                              <>
                                <button
                                  onClick={() => installedConfig && onTestServer(installedConfig.id)}
                                  className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-300 dark:border-slate-700 transition-colors flex items-center gap-1.5"
                                  title="Test JSON-RPC connection"
                                >
                                  <RefreshCw className="w-3 h-3 text-slate-600 dark:text-slate-400" />
                                  <span>Ping</span>
                                </button>

                                <button
                                  onClick={() => onOpenConfigure(server)}
                                  className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-900 dark:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 transition-colors flex items-center gap-1.5"
                                >
                                  <Settings2 className="w-3.5 h-3.5" />
                                  <span>Reconfigure</span>
                                </button>

                                {onDeleteServer && installedConfig && (
                                  <button
                                    onClick={() => onDeleteServer(installedConfig.id)}
                                    className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 border border-slate-200 dark:border-slate-800 hover:border-rose-500/30 transition-colors"
                                    title="Uninstall from mcpServers state"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </>
                            ) : (
                              <>
                                <button
                                  onClick={() => onOpenConfigure(server)}
                                  className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-300 dark:border-slate-700 transition-colors"
                                >
                                  Configure
                                </button>

                                <button
                                  id={`install-mcp-${server.id}`}
                                  onClick={() => onInstallToMcpServers(server, targetAgent)}
                                  className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 shadow-sm shadow-indigo-500/20 transition-all flex items-center gap-1.5"
                                  title={`Install server directly into ${targetAgent} configuration`}
                                >
                                  <Download className="w-3.5 h-3.5" />
                                  <span>1-Click Install to {targetAgent}</span>
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
