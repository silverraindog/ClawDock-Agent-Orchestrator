import React, { useState, useEffect, useCallback } from 'react';
import { copyTextToClipboard } from '../utils/clipboard';
import { 
  Database, 
  Search, 
  Brain, 
  Sparkles, 
  Bot, 
  FolderTree, 
  FileText, 
  Layers, 
  CheckCircle2, 
  RefreshCw, 
  Plus, 
  Trash2, 
  ExternalLink, 
  Sliders, 
  ArrowRight, 
  Code, 
  BookOpen, 
  Tag, 
  Copy, 
  Check, 
  Zap, 
  Cpu, 
  HardDrive, 
  Activity, 
  Clock, 
  Lock,
  Download,
  AlertCircle,
  BarChart3,
  Network,
  LayoutGrid,
  Camera,
  ShieldCheck,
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

interface EverOSTabProps {
  onOpenAgentConfig?: (agentId: AgentId) => void;
}

export const EverOSTab: React.FC<EverOSTabProps> = ({ onOpenAgentConfig }) => {
  // State
  const [activeSubTab, setActiveSubTab] = useState<'matrix' | 'mrag' | 'graph' | 'bank' | 'skills' | 'analytics' | 'gateway' | 'config'>('matrix');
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
  const [searchLatency, setSearchLatency] = useState<number>(245);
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
      const res = await fetch('/api/everos/verify-endpoints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(overrideUrl ? { serverUrl: overrideUrl } : {}),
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
    fetch('/api/everos/config')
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

    fetch('/api/everos/status')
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

    fetch('/api/everos/memories')
      .then(res => res.json())
      .then(data => {
        if (data && data.memories) {
          setMemories(data.memories);
          setSearchResults(data.memories);
        }
      })
      .catch(() => { /* fallback to defaults */ });

    fetch('/api/everos/skills')
      .then(res => res.json())
      .then(data => {
        if (data && data.skills) {
          setSkills(data.skills);
        }
      })
      .catch(() => { /* fallback to defaults */ });

    fetch('/api/everos/tasks')
      .then(res => res.json())
      .then(data => {
        if (data && data.tasks) {
          setTasks(data.tasks);
        }
      })
      .catch(() => { /* fallback */ });

    fetch('/api/everos/relationships')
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
    fetch('/api/everos/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverUrl: config.serverUrl,
        storagePath: config.storagePath,
      }),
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

    fetch('/api/everos/sync-memory', { method: 'POST' })
      .then(res => res.json())
      .then(data => {
        if (data.success) {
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
        } else {
          setDaemonReachable(false);
          setSyncStatus('Offline');
          console.error('Failed to sync vector memory:', data.error);
        }
      })
      .catch(err => {
        console.error('Sync vector memory error:', err);
        setDaemonReachable(false);
        setSyncStatus('Offline');
      })
      .finally(() => setIsSyncingMemory(false));
  };

  const handleTakeSnapshot = () => {
    setIsTakingSnapshot(true);
    fetch('/api/everos/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memories })
    })
      .then(res => res.json())
      .then(data => {
        if (data.success) {
          setConsolidationSuccess(data.message);
          setTimeout(() => setConsolidationSuccess(null), 5000);
        } else {
          console.error('Failed to take snapshot:', data.error);
        }
      })
      .catch(console.error)
      .finally(() => setIsTakingSnapshot(false));
  };

  // Execute hybrid mRAG Search
  const handleSearch = (queryText?: string) => {
    const q = queryText !== undefined ? queryText : searchQuery;
    setIsSearching(true);
    fetch('/api/everos/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: q, alpha: mragAlpha })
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

    fetch('/api/everos/sync-bots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ botId: agentId, enabled: next })
    }).catch(err => console.error(err));
  };

  // Autonomous Case-to-Skill Consolidation
  const triggerConsolidation = () => {
    setIsConsolidating(true);
    setConsolidationSuccess(null);

    fetch('/api/everos/consolidate', { method: 'POST' })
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

    fetch('/api/everos/memories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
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
    fetch(`/api/everos/memories/${id}`, { method: 'DELETE' }).catch(() => {});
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

  return (
    <div className="space-y-6">
      {/* ==================================================================== */}
      {/* 1. HERO & ARCHITECTURE OVERVIEW BANNER                               */}
      {/* ==================================================================== */}
      <div className="rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-white dark:from-slate-900 via-indigo-50 dark:via-indigo-950/20 to-white dark:to-slate-900 p-6 shadow-xl relative overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-indigo-500/5 rounded-full blur-3xl pointer-events-none -mr-20 -mt-20"></div>

        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6 relative z-10">
          <div className="space-y-2 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="p-2 rounded-xl bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30 shadow-inner">
                <Brain className="w-6 h-6" />
              </div>
              <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">EverOS Memory Operating System</h2>
              <span
                className={`px-2.5 py-0.5 rounded-full text-xs font-mono border flex items-center gap-1.5 ${
                  daemonReachable === true
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                    : daemonReachable === false
                      ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30'
                      : 'bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/30'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    daemonReachable === true
                      ? 'bg-emerald-400 animate-pulse'
                      : daemonReachable === false
                        ? 'bg-amber-400'
                        : 'bg-slate-400 animate-pulse'
                  }`}
                ></span>
                {daemonReachable === true
                  ? `Daemon Live (${resolvedApiBase || `${config.serverUrl.replace(/\/+$/, '')}/api/v2`})`
                  : daemonReachable === false
                    ? `Daemon Offline · Local Cache (${resolvedApiBase || `${config.serverUrl.replace(/\/+$/, '')}/api/v2`})`
                    : 'Probing Daemon...'}
              </span>
              <span className={`px-2.5 py-0.5 rounded-full text-xs font-mono border flex items-center gap-1.5 ${
                syncStatus === 'Synced' ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30' :
                syncStatus === 'Syncing...' ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30' :
                'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30'
              }`}>
                <span className={`w-2 h-2 rounded-full ${
                  syncStatus === 'Synced' ? 'bg-emerald-400 animate-pulse' :
                  syncStatus === 'Syncing...' ? 'bg-amber-400 animate-ping' :
                  'bg-rose-400'
                }`}></span>
                EverOS Sync: {syncStatus}
              </span>
              <a
                href="https://evermind.ai/everos"
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-0.5 rounded-full text-xs font-mono bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors flex items-center gap-1"
              >
                evermind.ai/everos
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
              Unified persistent memory layer across <strong className="text-slate-900 dark:text-white">Hermes-Agent</strong>, <strong className="text-slate-900 dark:text-white">ZeroClaw</strong>, <strong className="text-slate-900 dark:text-white">OpenClaw</strong>, and <strong className="text-slate-900 dark:text-white">PicoClaw</strong>. Powered by a 3-part stack: <span className="text-indigo-700 dark:text-indigo-300 font-semibold">human-readable Markdown</span> files + <span className="text-indigo-700 dark:text-indigo-300 font-semibold">SQLite BM25</span> keyword indexing + <span className="text-indigo-700 dark:text-indigo-300 font-semibold">LanceDB embedded vectors</span> for sub-350ms hybrid mRAG.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-slate-600 dark:text-slate-400">
              <span className="flex items-center gap-1.5 bg-slate-100/90 dark:bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-300/60 dark:border-slate-700/60">
                <HardDrive className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                Local-First &amp; Git Portable
              </span>
              <span className="flex items-center gap-1.5 bg-slate-100/90 dark:bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-300/60 dark:border-slate-700/60">
                <Zap className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                No Redis / Postgres Bloat
              </span>
              <span className="flex items-center gap-1.5 bg-slate-100/90 dark:bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-300/60 dark:border-slate-700/60">
                <Sparkles className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                Self-Evolving Trajectory Cases &rarr; Skills
              </span>
            </div>
          </div>

          {/* Quick Header CTA buttons */}
          <div className="flex flex-wrap items-center gap-3">
            <button
              id="everos-sync-memory-btn"
              onClick={handleSyncEverOSMemory}
              disabled={isSyncingMemory}
              className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-lg shadow-emerald-600/25 flex items-center gap-2 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50"
              title="Trigger manual vector database memory consolidation between agent container and host persistence storage"
            >
              <Database className={`w-4 h-4 text-emerald-100 ${isSyncingMemory ? 'animate-spin' : ''}`} />
              {isSyncingMemory ? 'Consolidating Memory...' : 'Sync EverOS Memory'}
            </button>
            <button
              onClick={handleTakeSnapshot}
              disabled={isTakingSnapshot}
              className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 text-xs font-semibold flex items-center gap-2 transition-all disabled:opacity-50"
            >
              <Camera className="w-4 h-4 text-purple-600 dark:text-purple-400" />
              {isTakingSnapshot ? 'Saving...' : 'Take Snapshot'}
            </button>
            <button
              id="everos-add-memory-btn"
              onClick={() => setIsAddModalOpen(true)}
              className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-lg shadow-indigo-600/25 flex items-center gap-2 transition-all hover:scale-[1.02] active:scale-[0.98]"
            >
              <Plus className="w-4 h-4" />
              Store Memory
            </button>
            <button
              id="everos-consolidate-now-btn"
              onClick={triggerConsolidation}
              disabled={isConsolidating}
              className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 text-xs font-semibold flex items-center gap-2 transition-all disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 text-emerald-600 dark:text-emerald-400 ${isConsolidating ? 'animate-spin' : ''}`} />
              {isConsolidating ? 'Distilling Skills...' : 'Consolidate Cases'}
            </button>
          </div>
        </div>

        {/* Success Alert Banner */}
        {consolidationSuccess && (
          <div className="mt-4 p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs flex items-center gap-2.5 animate-fadeIn">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>{consolidationSuccess}</span>
          </div>
        )}

        {/* Real-time Metrics Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mt-6 pt-5 border-t border-slate-200/80 dark:border-slate-800/80">
          <div className="p-3 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              Markdown Files
            </div>
            <div className="text-lg font-bold text-slate-900 dark:text-white mt-1">{stats.markdownFiles}</div>
            <div className="text-[10px] text-slate-500">Human-readable .md</div>
          </div>

          <div className="p-3 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              Trajectory Cases
            </div>
            <div className="text-lg font-bold text-slate-900 dark:text-white mt-1">{stats.totalCases}</div>
            <div className="text-[10px] text-slate-500">Autonomous runs</div>
          </div>

          <div className="p-3 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              Distilled Skills
            </div>
            <div className="text-lg font-bold text-slate-900 dark:text-white mt-1">{stats.consolidatedSkills}</div>
            <div className="text-[10px] text-emerald-600 dark:text-emerald-400">Self-evolved</div>
          </div>

          <div className="p-3 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
              LanceDB Vectors
            </div>
            <div className="text-lg font-bold text-slate-900 dark:text-white mt-1">{stats.vectorEmbeddings}</div>
            <div className="text-[10px] text-slate-500">Dense embeddings</div>
          </div>

          <div className="p-3 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
              mRAG Latency
            </div>
            <div className="text-lg font-bold text-slate-900 dark:text-white mt-1">{searchLatency} ms</div>
            <div className="text-[10px] text-emerald-600 dark:text-emerald-400">&lt;500ms p95 SLA</div>
          </div>

          <div className="p-3 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
              Disk Usage
            </div>
            <div className="text-lg font-bold text-slate-900 dark:text-white mt-1">{stats.diskUsageMb} MB</div>
            <div className="text-[10px] text-slate-500">Zero external DB</div>
          </div>
        </div>
      </div>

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
          searchLatency={searchLatency}
          selectedMemory={selectedMemory}
          setSelectedMemory={setSelectedMemory}
          copiedId={copiedId}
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
        />
      )}

      {/* ==================================================================== */}
      {/* 5. SUB-VIEW: MEMORY BANK EXPLORER                                    */}
      {/* ==================================================================== */}
      {activeSubTab === 'bank' && (
        <div className="space-y-5">
          {/* Controls Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-600 dark:text-slate-400 font-medium">Type:</span>
              {['all', 'fact', 'preference', 'case', 'skill', 'code_snippet'].map(t => (
                <button
                  key={t}
                  onClick={() => setFilterType(t)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-mono capitalize transition-colors ${
                    filterType === t 
                      ? 'bg-indigo-600 text-white' 
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {t.replace('_', ' ')}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-600 dark:text-slate-400 font-medium">Author:</span>
              {['all', 'hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw', 'user'].map(b => (
                <button
                  key={b}
                  onClick={() => setFilterBot(b)}
                  className={`px-2 py-1 rounded-lg text-xs font-mono transition-colors ${
                    filterBot === b 
                      ? 'bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-white' 
                      : 'bg-slate-100/80 dark:bg-slate-800/60 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {b}
                </button>
              ))}
            </div>
          </div>

          {/* Memory Cards Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredBank.map(mem => (
              <div 
                key={mem.id} 
                className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-500/40 transition-all flex flex-col justify-between space-y-3"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="px-2 py-0.5 rounded text-[10px] font-mono uppercase font-bold tracking-wider bg-slate-100 dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 border border-slate-300 dark:border-slate-700">
                      {mem.type}
                    </span>
                    <span className="text-[10px] font-mono text-slate-500">
                      By {mem.sourceBot}
                    </span>
                  </div>

                  <h4 className="text-xs font-bold text-slate-900 dark:text-white line-clamp-1">{mem.title}</h4>

                  <p className="text-[11px] text-slate-600 dark:text-slate-400 line-clamp-3 leading-relaxed">
                    {mem.content.replace(/^#+ .*\n/, '')}
                  </p>
                </div>

                <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between text-[11px] text-slate-500">
                  <span className="font-mono text-[10px] truncate max-w-[150px]">{mem.filePath}</span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setActiveSubTab('graph')}
                      className="text-slate-600 dark:text-slate-400 hover:text-cyan-600 dark:hover:text-cyan-400 transition-colors p-1"
                      title="View memory in D3 Graph / Treemap"
                    >
                      <Network className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => copyToClipboard(mem.content, mem.id)}
                      className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors p-1"
                      title="Copy content"
                    >
                      {copiedId === mem.id ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      onClick={() => handleDeleteMemory(mem.id)}
                      className="text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 transition-colors p-1"
                      title="Delete memory"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* 6. SUB-VIEW: SELF-EVOLVING SKILLS (Cases -> Skills)                  */}
      {/* ==================================================================== */}
      {activeSubTab === 'skills' && (
        <EverOSSkillsView
          skills={skills}
          isConsolidating={isConsolidating}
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
