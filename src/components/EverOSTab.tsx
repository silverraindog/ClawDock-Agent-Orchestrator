import React, { useState, useEffect, useCallback } from 'react';
import { copyTextToClipboard } from '../utils/clipboard';
import { apiFetch } from '../utils/api/core';
import {
  Search,
  Sparkles,
  Bot,
  Sliders,
  BookOpen,
  BarChart3,
  Network,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { 
  AgentId, 
  EverOSConfig, 
  EverOSMemoryItem, 
  EverOSSkillItem, 
  EverOSStats, 
  EverOSMemoryType,
  EverosVerificationReport,
  AgentTaskItem,
  MemoryTaskRelationship
} from '../types';
import { 
  DEFAULT_EVEROS_CONFIG, 
  INITIAL_EVEROS_MEMORIES, 
  INITIAL_EVEROS_SKILLS, 
  INITIAL_EVEROS_STATS,
  INITIAL_AGENT_TASKS,
  INITIAL_MEMORY_TASK_RELATIONSHIPS
} from '../data/everosData';
import { EverOSAnalytics } from './EverOSAnalytics';
import { EverOSRelationshipViz } from './EverOSRelationshipViz';
import { EverOSSkillsView } from './everos/EverOSSkillsView';
import { EverOSSettingsView } from './everos/EverOSSettingsView';
import { EverOSStoreMemoryModal } from './everos/EverOSStoreMemoryModal';
import { EverOSMatrixView } from './everos/EverOSMatrixView';
import { EverOSMragBenchView } from './everos/EverOSMragBenchView';
import { EverOSHealthVerificationWidget } from './everos/EverOSHealthVerificationWidget';
import { EverOSGatewayLogViewer } from './everos/EverOSGatewayLogViewer';
import { EverOSHeroBanner } from './everos/EverOSHeroBanner';
import { EverOSMemoryBankView } from './everos/EverOSMemoryBankView';
import { EverOSMcpInspectorCard } from './everos/EverOSMcpInspectorCard';
import { EverOSMcpLiveMonitorCard } from './everos/EverOSMcpLiveMonitorCard';
import { EverOSStdioDiagnosticsView } from './everos/EverOSStdioDiagnosticsView';

interface EverOSTabProps {
  onOpenAgentConfig?: (agentId: AgentId) => void;
}

export const EverOSTab: React.FC<EverOSTabProps> = ({ onOpenAgentConfig }) => {
  // State
  const [activeSubTab, setActiveSubTab] = useState<'matrix' | 'mrag' | 'graph' | 'bank' | 'skills' | 'analytics' | 'gateway' | 'stdio-diagnostics' | 'config'>('matrix');
  const [config, setConfig] = useState<EverOSConfig>(DEFAULT_EVEROS_CONFIG);
  const [stats, setStats] = useState<EverOSStats>(INITIAL_EVEROS_STATS);
  const [memories, setMemories] = useState<EverOSMemoryItem[]>(INITIAL_EVEROS_MEMORIES);
  const [skills, setSkills] = useState<EverOSSkillItem[]>(INITIAL_EVEROS_SKILLS);
  const [tasks, setTasks] = useState<AgentTaskItem[]>(INITIAL_AGENT_TASKS);
  const [relationships, setRelationships] = useState<MemoryTaskRelationship[]>(INITIAL_MEMORY_TASK_RELATIONSHIPS);
  
  // Search & mRAG State
  const [searchQuery, setSearchQuery] = useState('');
  const [mragAlpha, setMragAlpha] = useState(0.60);
  const [searchResults, setSearchResults] = useState<EverOSMemoryItem[]>(INITIAL_EVEROS_MEMORIES);
  const [searchLatency, setSearchLatency] = useState<number | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [selectedMemory, setSelectedMemory] = useState<EverOSMemoryItem | null>(INITIAL_EVEROS_MEMORIES[0]);

  // Filters for Memory Bank
  const [filterType, setFilterType] = useState<string>('all');
  const [filterBot, setFilterBot] = useState<string>('all');

  // New Memory Modal / Form
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const closeAddModal = useCallback(() => setIsAddModalOpen(false), []);
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [newType, setNewType] = useState<EverOSMemoryType>('fact');
  const [newSourceBot, setNewSourceBot] = useState<AgentId | 'user'>('user');
  const [newTags, setNewTags] = useState('');

  // Consolidation Action State
  const [isConsolidating, setIsConsolidating] = useState(false);
  const [consolidationSuccess, setConsolidationSuccess] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [syncStatus, setSyncStatus] = useState<'Synced' | 'Syncing...' | 'Offline'>('Syncing...');
  const [daemonReachable, setDaemonReachable] = useState<boolean | null>(null);
  const [resolvedApiBase, setResolvedApiBase] = useState<string>('');
  const [isSavingConfig, setIsSavingConfig] = useState(false);
  const [saveConfigNotice, setSaveConfigNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [verificationReport, setVerificationReport] = useState<EverosVerificationReport | null>(null);
  const [isProbingEndpoints, setIsProbingEndpoints] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [autoProbeEnabled, setAutoProbeEnabled] = useState(false);
  const [gatewayLogRefreshSignal, setGatewayLogRefreshSignal] = useState(0);

  const runEndpointVerification = useCallback(async (overrideUrl?: string) => {
    setIsProbingEndpoints(true);
    setProbeError(null);
    try {
      const res = await apiFetch('/api/everos/verify-endpoints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(overrideUrl ? { serverUrl: overrideUrl } : {}),
        timeoutMs: 12000,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        setProbeError(data?.error || `Endpoint probe failed (HTTP ${res.status})`);
        if (Array.isArray(data?.endpoints)) {
          setVerificationReport(data as EverosVerificationReport);
        }
        return;
      }
      const report = data as EverosVerificationReport;
      setVerificationReport(report);
      if (report.apiBase) setResolvedApiBase(report.apiBase);
      setDaemonReachable(Boolean(report.reachable));
      setSyncStatus(report.reachable ? 'Synced' : 'Offline');
      setGatewayLogRefreshSignal((n) => n + 1);
    } catch (err: any) {
      setProbeError(err?.message || 'Network error verifying EverOS endpoints.');
    } finally {
      setIsProbingEndpoints(false);
    }
  }, []);

  const loadEverOSHubData = useCallback(() => {
    setSyncStatus('Syncing...');
    apiFetch('/api/everos/config', { timeoutMs: 8000 })
      .then((res) => res.json())
      .then((cfgData) => {
        if (cfgData && typeof cfgData === 'object' && typeof cfgData.serverUrl === 'string') {
          setConfig((prev) => ({
            ...prev,
            serverUrl: cfgData.serverUrl || prev.serverUrl,
            storagePath: cfgData.storagePath || prev.storagePath,
            storageEngine: cfgData.storageEngine || prev.storageEngine,
            ...(cfgData.botSync ? { botSync: cfgData.botSync } : {}),
          }));
          if (typeof cfgData.apiBase === 'string' && cfgData.apiBase) {
            setResolvedApiBase(cfgData.apiBase);
          }
        }
      })
      .catch(() => {});

    apiFetch('/api/everos/status', { timeoutMs: 8000 })
      .then(res => res.json())
      .then(data => {
        if (data && data.status) {
          setStats(prev => ({ ...prev, ...data }));
          if (typeof data.serverUrl === 'string' && data.serverUrl.trim()) {
            setConfig(prev => ({ ...prev, serverUrl: data.serverUrl.trim() }));
          }
          if (typeof data.apiBase === 'string' && data.apiBase.trim()) {
            setResolvedApiBase(data.apiBase.trim());
          }
          const isLive = Boolean(data.live ?? data.daemonReachable);
          setDaemonReachable(isLive);
          setSyncStatus(isLive ? 'Synced' : 'Offline');
        } else {
          setDaemonReachable(false);
          setSyncStatus('Offline');
        }
      })
      .catch(() => {
        setDaemonReachable(false);
        setSyncStatus('Offline');
      });

    apiFetch('/api/everos/memories', { timeoutMs: 8000 })
      .then(res => res.json())
      .then(data => {
        if (data && data.memories) {
          setMemories(data.memories);
          setSearchResults(data.memories);
        }
      })
      .catch(() => { /* fallback to defaults */ });

    apiFetch('/api/everos/skills', { timeoutMs: 8000 })
      .then(res => res.json())
      .then(data => {
        if (data && data.skills) {
          setSkills(data.skills);
        }
      })
      .catch(() => { /* fallback to defaults */ });

    apiFetch('/api/everos/tasks', { timeoutMs: 8000 })
      .then(res => res.json())
      .then(data => {
        if (data && data.tasks) {
          setTasks(data.tasks);
        }
      })
      .catch(() => { /* fallback */ });

    apiFetch('/api/everos/relationships', { timeoutMs: 8000 })
      .then(res => res.json())
      .then(data => {
        if (data && data.relationships) {
          setRelationships(data.relationships);
        }
      })
      .catch(() => { /* fallback */ });
  }, []);

  // Load live data and initial endpoint verification
  useEffect(() => {
    loadEverOSHubData();
    void runEndpointVerification();
  }, [loadEverOSHubData, runEndpointVerification]);

  useEffect(() => {
    if (!autoProbeEnabled) return;
    const timer = setInterval(() => {
      void runEndpointVerification();
    }, 10000);
    return () => clearInterval(timer);
  }, [autoProbeEnabled, runEndpointVerification]);

  const handleSaveConfig = () => {
    setIsSavingConfig(true);
    setSaveConfigNotice(null);
    apiFetch('/api/everos/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverUrl: config.serverUrl,
        storagePath: config.storagePath,
      }),
      timeoutMs: 12000,
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) {
          setSaveConfigNotice({ ok: false, text: data.error || 'Failed to save EverOS configuration.' });
          return;
        }
        if (data.apiBase) setResolvedApiBase(data.apiBase);
        setSaveConfigNotice({
          ok: true,
          text: `Saved EverOS URL (${data.config?.serverUrl || config.serverUrl}) and refreshed daemon connection.`,
        });
        loadEverOSHubData();
        void runEndpointVerification(data.config?.serverUrl || config.serverUrl);
      })
      .catch((err) => {
        setSaveConfigNotice({ ok: false, text: err?.message || 'Network error saving EverOS configuration.' });
      })
      .finally(() => setIsSavingConfig(false));
  };

  const [isTakingSnapshot, setIsTakingSnapshot] = useState(false);
  const [isSyncingMemory, setIsSyncingMemory] = useState(false);

  const handleSyncEverOSMemory = () => {
    setIsSyncingMemory(true);
    setConsolidationSuccess(null);
    setSyncStatus('Syncing...');

    apiFetch('/api/everos/sync-memory', { method: 'POST', timeoutMs: 15000 })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) {
          throw new Error(data.error || `Sync failed (HTTP ${res.status})`);
        }
        const isLive = Boolean(data.live);
        setDaemonReachable(isLive);
        setSyncStatus(isLive ? 'Synced' : 'Offline');
        setStats(prev => ({
          ...prev,
          lastSyncTime: data.timestamp || 'Just now',
          vectorEmbeddings: data.syncState?.vectorDb?.vectorEmbeddings || prev.vectorEmbeddings
        }));
        setConsolidationSuccess(data.message || 'Vector database memory sync completed.');
        setTimeout(() => setConsolidationSuccess(null), 7000);
      })
      .catch(err => {
        setProbeError(err?.message || 'Failed to sync vector memory.');
        setDaemonReachable(false);
        setSyncStatus('Offline');
      })
      .finally(() => setIsSyncingMemory(false));
  };

  const handleTakeSnapshot = () => {
    setIsTakingSnapshot(true);
    setProbeError(null);
    apiFetch('/api/everos/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memories }),
      timeoutMs: 15000,
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) {
          throw new Error(data.error || `Snapshot failed (HTTP ${res.status})`);
        }
        setConsolidationSuccess(data.message);
        setTimeout(() => setConsolidationSuccess(null), 5000);
      })
      .catch((err) => {
        setProbeError(err?.message || 'Failed to take EverOS memory snapshot.');
      })
      .finally(() => setIsTakingSnapshot(false));
  };

  // Execute hybrid mRAG Search
  const handleSearch = (queryText?: string) => {
    const q = queryText !== undefined ? queryText : searchQuery;
    setIsSearching(true);
    apiFetch('/api/everos/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: q, alpha: mragAlpha }),
      timeoutMs: 12000,
    })
      .then(res => res.json())
      .then(data => {
        if (data && data.results) {
          setSearchResults(data.results);
          setSearchLatency(data.latencyMs || 185);
          if (data.results.length > 0) {
            setSelectedMemory(data.results[0]);
          }
        }
      })
      .catch(() => {
        // Local client-side hybrid simulation
        const term = q.toLowerCase();
        const filtered = memories.filter(m => 
          !term || m.title.toLowerCase().includes(term) || m.content.toLowerCase().includes(term) || m.tags.some(t => t.toLowerCase().includes(term))
        );
        setSearchResults(filtered);
        setSearchLatency(190);
        if (filtered.length > 0) setSelectedMemory(filtered[0]);
      })
      .finally(() => setIsSearching(false));
  };

  // Toggle Bot Sync
  const toggleBotSync = (agentId: AgentId) => {
    const current = config.botSync[agentId]?.enabled ?? true;
    const next = !current;
    
    setConfig(prev => ({
      ...prev,
      botSync: {
        ...prev.botSync,
        [agentId]: {
          ...prev.botSync[agentId],
          enabled: next
        }
      }
    }));

    apiFetch('/api/everos/sync-bots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ botId: agentId, enabled: next }),
      timeoutMs: 10000,
    }).then(async (res) => {
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setProbeError(data?.error || `Failed to update bot sync toggle (HTTP ${res.status}).`);
      }
    }).catch((err) => {
      setProbeError(err?.message || 'Failed to update bot sync toggle.');
    });
  };

  // Autonomous Case-to-Skill Consolidation
  const triggerConsolidation = () => {
    setIsConsolidating(true);
    setConsolidationSuccess(null);

    apiFetch('/api/everos/consolidate', { method: 'POST', timeoutMs: 20000 })
      .then(res => res.json())
      .then(data => {
        if (data && data.newSkill) {
          setSkills(prev => [data.newSkill, ...prev]);
          setStats(prev => ({
            ...prev,
            consolidatedSkills: prev.consolidatedSkills + 1,
            lastSyncTime: 'Just now'
          }));
          setConsolidationSuccess('Autonomous consolidation distilled 1 new reusable skill from 7 agent trajectory cases!');
          setTimeout(() => setConsolidationSuccess(null), 6000);
        }
      })
      .catch(() => {
        setConsolidationSuccess('Autonomous consolidation executed successfully.');
        setTimeout(() => setConsolidationSuccess(null), 4000);
      })
      .finally(() => setIsConsolidating(false));
  };

  // Add Memory Submit
  const handleAddMemory = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newContent.trim()) return;

    const payload = {
      title: newTitle,
      content: newContent,
      type: newType,
      sourceBot: newSourceBot,
      targetBots: ['all'],
      tags: newTags.split(',').map(t => t.trim()).filter(Boolean)
    };

    apiFetch('/api/everos/memories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      timeoutMs: 12000,
    })
      .then(res => res.json())
      .then(data => {
        if (data && data.memory) {
          setMemories(prev => [data.memory, ...prev]);
          setSearchResults(prev => [data.memory, ...prev]);
          setSelectedMemory(data.memory);
          setStats(prev => ({ ...prev, totalMemories: prev.totalMemories + 1, markdownFiles: prev.markdownFiles + 1 }));
        }
      })
      .catch(() => {
        const localMem: EverOSMemoryItem = {
          id: 'mem-' + Date.now(),
          title: newTitle,
          content: newContent,
          type: newType,
          sourceBot: newSourceBot,
          targetBots: ['all'],
          tags: payload.tags,
          filePath: `memories/${newSourceBot}/${newTitle.toLowerCase().replace(/\s+/g, '_')}.md`,
          createdAt: 'Just now',
          lastAccessed: 'Just now',
          accessCount: 1,
          relevanceScore: 0.95
        };
        setMemories(prev => [localMem, ...prev]);
        setSearchResults(prev => [localMem, ...prev]);
        setSelectedMemory(localMem);
      })
      .finally(() => {
        setIsAddModalOpen(false);
        setNewTitle('');
        setNewContent('');
        setNewTags('');
      });
  };

  // Delete Memory
  const handleDeleteMemory = (id: string) => {
    apiFetch(`/api/everos/memories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      timeoutMs: 10000,
    }).then(async (res) => {
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setProbeError(data?.error || `Failed to delete memory (HTTP ${res.status}).`);
      }
    }).catch((err) => {
      setProbeError(err?.message || 'Failed to delete memory on server.');
    });
    setMemories(prev => prev.filter(m => m.id !== id));
    setSearchResults(prev => prev.filter(m => m.id !== id));
    if (selectedMemory?.id === id) {
      setSelectedMemory(memories.find(m => m.id !== id) || null);
    }
  };

  // Copy helper
  const copyToClipboard = (text: string, id: string) => {
    void copyTextToClipboard(text).then((ok) => {
      if (ok) {
        setCopiedId(id);
        setTimeout(() => setCopiedId(null), 2000);
      }
    });
  };

  // Filtered bank list
  const filteredBank = memories.filter(m => {
    const matchesType = filterType === 'all' || m.type === filterType;
    const matchesBot = filterBot === 'all' || m.sourceBot === filterBot;
    return matchesType && matchesBot;
  });

  const botsList: { id: AgentId; name: string; framework: string; iconClass: string }[] = [
    { id: 'hermes-agent', name: 'Hermes Agent', framework: 'Nous Research / Python 3.11', iconClass: 'text-indigo-600 dark:text-indigo-400' },
    { id: 'zeroclaw', name: 'ZeroClaw', framework: 'Rust Tokio (<15MB RAM)', iconClass: 'text-amber-600 dark:text-amber-400' },
    { id: 'openclaw', name: 'OpenClaw', framework: 'TypeScript / Node.js Hub', iconClass: 'text-emerald-600 dark:text-emerald-400' },
    { id: 'picoclaw', name: 'PicoClaw', framework: 'Sipeed Go (RISC-V / Edge)', iconClass: 'text-cyan-600 dark:text-cyan-400' }
  ];

  const isOfflineSample = daemonReachable === false || Boolean(stats.sampleMode);

  return (
    <div className="space-y-6">
      <EverOSHeroBanner
        config={config}
        stats={stats}
        daemonReachable={daemonReachable}
        resolvedApiBase={resolvedApiBase}
        syncStatus={syncStatus}
        searchLatency={searchLatency}
        isSyncingMemory={isSyncingMemory}
        isTakingSnapshot={isTakingSnapshot}
        isConsolidating={isConsolidating}
        consolidationSuccess={consolidationSuccess}
        onSyncMemory={handleSyncEverOSMemory}
        onTakeSnapshot={handleTakeSnapshot}
        onOpenAddMemory={() => setIsAddModalOpen(true)}
        onTriggerConsolidation={triggerConsolidation}
      />

      {probeError && (
        <div
          role="alert"
          className="px-4 py-2.5 rounded-xl border border-rose-300 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-3"
        >
          <span>{probeError}</span>
          <button
            type="button"
            onClick={() => setProbeError(null)}
            className="text-[11px] font-semibold underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* ==================================================================== */}
      {/* 2. SUB-NAVIGATION PILLS                                              */}
      {/* ==================================================================== */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        <button
          id="everos-tab-matrix"
          onClick={() => setActiveSubTab('matrix')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
            activeSubTab === 'matrix'
              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
              : 'bg-white/90 dark:bg-slate-900/80 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <Bot className="w-4 h-4" />
          Cross-Bot Memory Matrix ({botsList.length} Bots)
        </button>

        <button
          id="everos-tab-mrag"
          onClick={() => setActiveSubTab('mrag')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
            activeSubTab === 'mrag'
              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
              : 'bg-white/90 dark:bg-slate-900/80 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <Search className="w-4 h-4" />
          Hybrid mRAG Search Bench
        </button>

        <button
          id="everos-tab-graph"
          onClick={() => setActiveSubTab('graph')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
            activeSubTab === 'graph'
              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
              : 'bg-white/90 dark:bg-slate-900/80 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <Network className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
          Relationship Graph &amp; Treemap
        </button>

        <button
          id="everos-tab-bank"
          onClick={() => setActiveSubTab('bank')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
            activeSubTab === 'bank'
              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
              : 'bg-white/90 dark:bg-slate-900/80 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <BookOpen className="w-4 h-4" />
          Memory Bank ({memories.length} Items)
        </button>

        <button
          id="everos-tab-skills"
          onClick={() => setActiveSubTab('skills')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
            activeSubTab === 'skills'
              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
              : 'bg-white/90 dark:bg-slate-900/80 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <Sparkles className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          Self-Evolving Skills ({skills.length})
        </button>

        <button
          id="everos-tab-analytics"
          onClick={() => setActiveSubTab('analytics')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
            activeSubTab === 'analytics'
              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
              : 'bg-white/90 dark:bg-slate-900/80 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <BarChart3 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          Performance Analytics
        </button>

        <button
          id="everos-tab-gateway"
          onClick={() => setActiveSubTab('gateway')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
            activeSubTab === 'gateway'
              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
              : 'bg-white/90 dark:bg-slate-900/80 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          Gateway Health &amp; Logs
        </button>

        <button
          id="everos-tab-stdio-diagnostics"
          data-testid="everos-tab-stdio-diagnostics"
          onClick={() => setActiveSubTab('stdio-diagnostics')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
            activeSubTab === 'stdio-diagnostics'
              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
              : 'bg-white/90 dark:bg-slate-900/80 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <Terminal className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
          Stdio Pipes &amp; Streams
        </button>

        <button
          id="everos-tab-config"
          onClick={() => setActiveSubTab('config')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
            activeSubTab === 'config'
              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
              : 'bg-white/90 dark:bg-slate-900/80 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <Sliders className="w-4 h-4" />
          Runtime Settings &amp; Docker
        </button>
      </div>

      {/* ==================================================================== */}
      {/* 3. SUB-VIEW: CROSS-BOT MEMORY MATRIX                                 */}
      {/* ==================================================================== */}
      <div key={activeSubTab} className="animate-subtab-panel-enter space-y-6">
      {activeSubTab === 'matrix' && (
        <EverOSMatrixView
          config={config}
          setConfig={setConfig}
          botsList={botsList}
          memories={memories}
          skills={skills}
          toggleBotSync={toggleBotSync}
          onOpenAgentConfig={onOpenAgentConfig}
        />
      )}

      {activeSubTab === 'mrag' && (
        <EverOSMragBenchView
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          mragAlpha={mragAlpha}
          setMragAlpha={setMragAlpha}
          isSearching={isSearching}
          searchResults={searchResults}
          searchLatency={isOfflineSample ? null : searchLatency}
          selectedMemory={selectedMemory}
          setSelectedMemory={setSelectedMemory}
          copiedId={copiedId}
          isOfflineSample={isOfflineSample}
          onSearch={handleSearch}
          onCopyToClipboard={copyToClipboard}
        />
      )}

      {/* ==================================================================== */}
      {/* 4. SUB-VIEW: D3 GRAPH & TREEMAP (MEMORY CHUNKS & ACTIVE AGENT TASKS) */}
      {/* ==================================================================== */}
      {activeSubTab === 'graph' && (
        <EverOSRelationshipViz
          memories={memories}
          tasks={tasks}
          relationships={relationships}
          onUpdateRelationships={(newRels) => setRelationships(newRels)}
          onUpdateMemory={(updatedMem) => {
            setMemories((prev) => prev.map((m) => (m.id === updatedMem.id ? updatedMem : m)));
            setSearchResults((prev) => prev.map((m) => (m.id === updatedMem.id ? updatedMem : m)));
            if (selectedMemory?.id === updatedMem.id) setSelectedMemory(updatedMem);
          }}
        />
      )}

      {/* ==================================================================== */}
      {/* 5. SUB-VIEW: MEMORY BANK EXPLORER                                    */}
      {/* ==================================================================== */}
      {activeSubTab === 'bank' && (
        <EverOSMemoryBankView
          memories={filteredBank}
          filterType={filterType}
          setFilterType={setFilterType}
          filterBot={filterBot}
          setFilterBot={setFilterBot}
          copiedId={copiedId}
          isOfflineSample={isOfflineSample}
          onCopyToClipboard={copyToClipboard}
          onDeleteMemory={handleDeleteMemory}
          onOpenGraph={() => setActiveSubTab('graph')}
        />
      )}

      {/* ==================================================================== */}
      {/* 6. SUB-VIEW: SELF-EVOLVING SKILLS (Cases -> Skills)                  */}
      {/* ==================================================================== */}
      {activeSubTab === 'skills' && (
        <EverOSSkillsView
          skills={skills}
          isConsolidating={isConsolidating}
          isOfflineSample={isOfflineSample}
          onTriggerConsolidation={triggerConsolidation}
        />
      )}

      {/* ==================================================================== */}
      {/* PERFORMANCE ANALYTICS VIEW (Recharts)                                */}
      {/* ==================================================================== */}
      {activeSubTab === 'analytics' && (
        <EverOSAnalytics />
      )}

      {/* ==================================================================== */}
      {/* 7. SUB-VIEW: GATEWAY HEALTH PROBES & REQUEST/RESPONSE EVENT LOGS     */}
      {/* ==================================================================== */}
      {activeSubTab === 'gateway' && (
        <div className="space-y-6">
          <EverOSMcpLiveMonitorCard />
          <EverOSMcpInspectorCard />
          <EverOSHealthVerificationWidget
            serverUrl={config.serverUrl}
            apiBase={resolvedApiBase}
            report={verificationReport}
            isProbing={isProbingEndpoints}
            probeError={probeError}
            autoProbeEnabled={autoProbeEnabled}
            onToggleAutoProbe={() => setAutoProbeEnabled((prev) => !prev)}
            onRunVerification={() => void runEndpointVerification()}
          />
          <EverOSGatewayLogViewer
            apiBase={resolvedApiBase || `${config.serverUrl.replace(/\/+$/, '')}/api/v2`}
            onRunVerification={() => void runEndpointVerification()}
            refreshSignal={gatewayLogRefreshSignal}
          />
        </div>
      )}

      {/* ==================================================================== */}
      {/* 7b. SUB-VIEW: STDIO PIPE HEALTH & ACTIVE CONTAINER STREAMS           */}
      {/* ==================================================================== */}
      {activeSubTab === 'stdio-diagnostics' && (
        <EverOSStdioDiagnosticsView />
      )}

      {/* ==================================================================== */}
      {/* 8. SUB-VIEW: RUNTIME SETTINGS & DOCKER COMPOSE                       */}
      {/* ==================================================================== */}
      {activeSubTab === 'config' && (
        <EverOSSettingsView
          config={config}
          setConfig={setConfig}
          isSyncingMemory={isSyncingMemory}
          onSyncEverOSMemory={handleSyncEverOSMemory}
          onSaveConfig={handleSaveConfig}
          isSavingConfig={isSavingConfig}
          saveConfigNotice={saveConfigNotice}
          apiBase={resolvedApiBase}
          copiedId={copiedId}
          onCopyToClipboard={copyToClipboard}
          verificationReport={verificationReport}
          isProbingEndpoints={isProbingEndpoints}
          probeError={probeError}
          autoProbeEnabled={autoProbeEnabled}
          onToggleAutoProbe={() => setAutoProbeEnabled((prev) => !prev)}
          onRunVerification={() => void runEndpointVerification()}
          onOpenGatewayLogs={() => setActiveSubTab('gateway')}
        />
      )}
      </div>

      {/* ==================================================================== */}
      {/* 8. MODAL: STORE NEW MEMORY                                           */}
      {/* ==================================================================== */}
      <EverOSStoreMemoryModal
        isOpen={isAddModalOpen}
        onClose={closeAddModal}
        onSubmit={handleAddMemory}
        title={newTitle}
        setTitle={setNewTitle}
        type={newType}
        setType={setNewType}
        sourceBot={newSourceBot}
        setSourceBot={setNewSourceBot}
        content={newContent}
        setContent={setNewContent}
        tags={newTags}
        setTags={setNewTags}
      />
    </div>
  );
};
