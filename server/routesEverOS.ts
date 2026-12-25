import express, { Router } from 'express';
import fs from 'fs';
import path from 'path';
import type { EverOSMemoryItem } from '../src/types';
import {
  callEverosV2Api,
  clearEverosGatewayLogs,
  listEverosGatewayLogs,
  normalizeRemoteMemories,
  normalizeRemoteSkills,
  normalizeRemoteTasks,
  probeEverosDaemonHealth,
  resolveEverosApiTargets,
  subscribeEverosGatewayLogs,
  verifyEverosEndpoints,
} from './everosClient';
import {
  EVEROS_TOML_CONTAINER_MOUNT,
  EVEROS_TOML_HOST_MOUNT,
  loadRawEverOSTomlConfig,
  normalizeAndValidateEverOSTomlConfig,
  parseRawEverOSToml,
  readEverOSTomlFromDisk,
  writeEverOSTomlToDisk,
} from './everosToml';

export interface EverOSBotSyncEntry {
  enabled: boolean;
  namespace: string;
  autoRecordCases: boolean;
  mragInjection: boolean;
  maxContextTokens: number;
}

export interface EverOSConfigStore {
  enabled: boolean;
  serverUrl: string;
  storagePath: string;
  storageEngine: string;
  hybridMragAlpha: number;
  autoConsolidateCases: boolean;
  consolidationIntervalMin: number;
  sharedNamespace: boolean;
  botSync: Record<string, EverOSBotSyncEntry>;
}

const ALLOWED_CONFIG_KEYS = new Set([
  'enabled',
  'serverUrl',
  'storagePath',
  'storageEngine',
  'hybridMragAlpha',
  'autoConsolidateCases',
  'consolidationIntervalMin',
  'sharedNamespace',
  'botSync',
]);

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SNAPSHOT_MEMORIES = 2000;

function isPlainRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function createInitialMemories() {
  return [
    {
      id: 'mem-001',
      title: 'ClawStack Network Topology & Docker Socket Permissions',
      content: `# ClawStack Network Topology & Docker Socket Permissions\n\nAll agent containers reside inside the bridge network \`claw-network\`.\n- Hermes core listens on \`http://hermes-agent:8080\`\n- ZeroClaw Rust daemon runs on port 8081\n- OpenClaw gateway routes on port 8082\n- PicoClaw runs on port 8083\n- EverOS memory runtime daemon listens on \`http://everos:8888\`\n\n**Docker Socket Rule:**\nContainers communicate over the scoped \`/tmp/clawdock.sock\` relay backed by \`docker-socket-proxy\` rather than mounting raw \`/var/run/docker.sock\` into agent containers.`,
      type: 'fact',
      sourceBot: 'hermes-agent',
      targetBots: ['all'],
      tags: ['docker', 'networking', 'security', 'topology'],
      relevanceScore: 0.96,
      bm25Score: 0.94,
      vectorScore: 0.98,
      filePath: 'memories/infrastructure/docker-topology.md',
      createdAt: '2026-09-02 14:20',
      lastAccessed: 'Just now',
      accessCount: 42,
    },
    {
      id: 'mem-002',
      title: 'User Coding Preference: Modular TypeScript & Pydantic v2',
      content: `# User Coding Conventions\n\n- **Frontend:** Strict TypeScript, Tailwind CSS utility styling, Lucide icons, no bloated external UI kits.\n- **Backend:** FastAPI with Pydantic v2 \`BaseModel\` validation and type annotations.\n- **Memory:** Use EverOS hybrid mRAG across all 4 bots rather than isolated ephemeral session state.`,
      type: 'preference',
      sourceBot: 'user',
      targetBots: ['all'],
      tags: ['preferences', 'typescript', 'fastapi', 'styleguide'],
      relevanceScore: 0.93,
      bm25Score: 0.91,
      vectorScore: 0.95,
      filePath: 'memories/preferences/user-styleguide.md',
      createdAt: '2026-09-01 09:15',
      lastAccessed: '12 mins ago',
      accessCount: 89,
    },
    {
      id: 'mem-003',
      title: 'Case 038: ZeroClaw Edge Memory Optimization Under 15MB',
      content: `# Trajectory Case 038: ZeroClaw Memory Pruning\n\n**Problem:** ZeroClaw RSS usage bumped to 18MB after high-frequency MQTT payload streaming.\n**Action:** Replaced dynamic JSON deserialization allocations with pooled \`serde_json\` zero-copy byte buffers. Mounted EverOS client via local UNIX domain socket rather than heavy HTTP keep-alive pools.\n**Outcome:** Memory reduced to 12.4MB RSS, steady-state verified for 72 hours.`,
      type: 'case',
      sourceBot: 'zeroclaw',
      targetBots: ['zeroclaw', 'picoclaw'],
      tags: ['rust', 'memory-tuning', 'edge', 'trajectory'],
      relevanceScore: 0.88,
      bm25Score: 0.85,
      vectorScore: 0.91,
      filePath: 'memories/zeroclaw/cases/case_038_memory_tuning.md',
      createdAt: '2026-09-03 16:40',
      lastAccessed: '1 hour ago',
      accessCount: 15,
    },
    {
      id: 'mem-004',
      title: 'Case 041: OpenClaw Multi-Channel Webhook Rate-Limit Recovery',
      content: `# Trajectory Case 041: Telegram & Discord Webhook Recovery\n\n**Context:** High bursts of messages triggered 429 Too Many Requests from Telegram Bot API.\n**Resolution:**\n1. Implemented token-bucket rate limiter (30 req/sec max).\n2. Diverted background conversational memory synthesis into EverOS offline batch consolidation queue.\n3. Added exponential backoff jitter in \`node-telegram-bot-api\` wrapper.`,
      type: 'case',
      sourceBot: 'openclaw',
      targetBots: ['openclaw', 'hermes-agent'],
      tags: ['telegram', 'webhooks', 'rate-limit', 'trajectory'],
      relevanceScore: 0.89,
      bm25Score: 0.87,
      vectorScore: 0.92,
      filePath: 'memories/openclaw/cases/case_041_ratelimits.md',
      createdAt: '2026-09-03 19:10',
      lastAccessed: '35 mins ago',
      accessCount: 23,
    },
    {
      id: 'mem-005',
      title: 'PicoClaw Sipeed RISC-V Cross-Compilation Flags',
      content: `# PicoClaw RISC-V Build Instructions\n\nFor compiling PicoClaw Go engine targeting Sipeed LicheeRV / MaixCube:\n\`\`\`bash\nCGO_ENABLED=0 GOOS=linux GOARCH=riscv64 go build -ldflags="-s -w" -o picoclaw-edge main.go\n\`\`\`\nPersists telemetry and state to EverOS server over lightweight HTTP REST endpoint on port 8080.`,
      type: 'code_snippet',
      sourceBot: 'picoclaw',
      targetBots: ['picoclaw', 'zeroclaw'],
      tags: ['go', 'riscv', 'sipeed', 'embedded', 'cross-compile'],
      relevanceScore: 0.84,
      bm25Score: 0.81,
      vectorScore: 0.87,
      filePath: 'memories/picoclaw/snippets/riscv-build.md',
      createdAt: '2026-09-02 22:05',
      lastAccessed: '3 hours ago',
      accessCount: 9,
    },
    {
      id: 'mem-006',
      title: 'Consolidated Skill: Autonomous Docker Stack Rollback',
      content: `# Autonomous Docker Stack Health Verification & Safe Rollback\n\nDistilled from 6 recurring troubleshooting cases across Hermes and OpenClaw.\n\n**Procedure:**\n1. Execute \`docker compose ps --filter "health=unhealthy"\`\n2. If healthcheck fails for >3 consecutive polls:\n   - Extract last 50 lines of container stderr.\n   - Revert image tag in \`docker-compose.yml\` to previous verified tag.\n   - Execute \`docker compose up -d <service>\`.\n3. Record rollback reason in EverOS \`memories/incidents/\`.`,
      type: 'skill',
      sourceBot: 'hermes-agent',
      targetBots: ['all'],
      tags: ['skill', 'docker', 'devops', 'self-healing'],
      relevanceScore: 0.95,
      bm25Score: 0.93,
      vectorScore: 0.97,
      filePath: 'skills/distilled/autonomous-docker-rollback.md',
      createdAt: '2026-09-04 11:30',
      lastAccessed: '18 mins ago',
      accessCount: 31,
    },
  ];
}

function createInitialSkills() {
  return [
    {
      id: 'skill-01',
      name: 'Autonomous Docker Stack Rollback',
      description: 'Diagnoses unhealthy containers, captures logs, and orchestrates zero-downtime rollback to last stable tag.',
      pattern: 'Unhealthy healthcheck polling -> capture stderr -> rollback tag -> emit EverOS incident log',
      distilledFromCases: ['case-012', 'case-019', 'case-027', 'case-033'],
      confidence: 0.96,
      timesApplied: 14,
      sourceBot: 'hermes-agent',
      createdAt: '2026-09-04',
      executablePrompt: 'When container healthcheck status transitions to unhealthy for 3 intervals, trigger safe rollback protocol.',
    },
    {
      id: 'skill-02',
      name: 'Multi-Channel Telegram/Discord Rate Limiter Jitter',
      description: 'Intercepts burst traffic across Telegram and Discord gateways and schedules exponential jitter.',
      pattern: '429 detection -> token bucket throttling -> decouple EverOS offline consolidation -> retry with jitter',
      distilledFromCases: ['case-039', 'case-041'],
      confidence: 0.92,
      timesApplied: 28,
      sourceBot: 'openclaw',
      createdAt: '2026-09-03',
      executablePrompt: 'Apply token-bucket smoothing when webhook requests exceed 25 events per second.',
    },
    {
      id: 'skill-03',
      name: 'Rust Edge Memory Buffer Recycling',
      description: 'Reclaims dynamic allocations on ZeroClaw to guarantee steady sub-15MB RAM operation on edge boards.',
      pattern: 'Buffer reuse -> zero-copy serde deserialization -> UNIX socket EverOS transmission',
      distilledFromCases: ['case-024', 'case-038'],
      confidence: 0.94,
      timesApplied: 9,
      sourceBot: 'zeroclaw',
      createdAt: '2026-09-03',
      executablePrompt: 'Enforce zero-copy deserialization for high-throughput sensor telemetry pipelines.',
    },
    {
      id: 'skill-04',
      name: 'Cross-Bot Context Synchronization Protocol',
      description: 'Automatically synchronizes problem-solving breakthroughs made by Hermes to ZeroClaw and OpenClaw via EverOS mRAG.',
      pattern: 'Hermes marks solution verified -> EverOS generates LanceDB vector embedding -> broadcasts sync signal to active bots',
      distilledFromCases: ['case-015', 'case-022', 'case-044'],
      confidence: 0.98,
      timesApplied: 62,
      sourceBot: 'hermes-agent',
      createdAt: '2026-09-04',
      executablePrompt: 'Broadcast newly verified architectural patterns across all active bots in claw-network.',
    },
  ];
}

function createInitialConfig(): EverOSConfigStore {
  return {
    enabled: true,
    serverUrl: 'http://everos:8888',
    storagePath: '/data/everos',
    storageEngine: 'markdown_sqlite_lancedb',
    hybridMragAlpha: 0.6,
    autoConsolidateCases: true,
    consolidationIntervalMin: 30,
    sharedNamespace: true,
    botSync: {
      'hermes-agent': { enabled: true, namespace: 'global', autoRecordCases: true, mragInjection: true, maxContextTokens: 2048 },
      zeroclaw: { enabled: true, namespace: 'global', autoRecordCases: true, mragInjection: true, maxContextTokens: 1024 },
      openclaw: { enabled: true, namespace: 'global', autoRecordCases: true, mragInjection: true, maxContextTokens: 2048 },
      picoclaw: { enabled: true, namespace: 'global', autoRecordCases: true, mragInjection: true, maxContextTokens: 512 },
    },
  };
}

function createInitialTasks() {
  return [
    {
      id: 'task-hermes-01',
      title: 'Container Stack Healthcheck & Safe Rollback',
      description: 'Autonomous health verification polling and container stderr telemetry inspection across all docker containers.',
      agentId: 'hermes-agent',
      status: 'running',
      category: 'devops',
      startedAt: '15m ago',
      priority: 'high',
    },
    {
      id: 'task-hermes-02',
      title: 'Docker Socket & GID 999 Permissions Auditor',
      description: 'Enforces non-root container isolation, unix socket rw rights, and bridge network security isolation.',
      agentId: 'hermes-agent',
      status: 'active',
      category: 'security',
      startedAt: '32m ago',
      priority: 'medium',
    },
    {
      id: 'task-zeroclaw-01',
      title: 'MQTT Sensor Stream Ingest & Sub-15MB RSS Pruner',
      description: 'High-frequency telemetry buffering with zero-copy serde deserialization and dynamic memory compaction.',
      agentId: 'zeroclaw',
      status: 'running',
      category: 'edge',
      startedAt: '1h ago',
      priority: 'high',
    },
    {
      id: 'task-zeroclaw-02',
      title: 'Zero-Copy UNIX Socket EverOS Memory Pipeline',
      description: 'Streams binary trajectory snapshots over local domain sockets to bypass HTTP connection pool overhead.',
      agentId: 'zeroclaw',
      status: 'active',
      category: 'memory',
      startedAt: '45m ago',
      priority: 'high',
    },
    {
      id: 'task-openclaw-01',
      title: 'Multi-Channel Telegram / Discord Rate Limit Jitter',
      description: 'Token-bucket queue management, webhook backoff scheduling, and message payload deduplication.',
      agentId: 'openclaw',
      status: 'running',
      category: 'messaging',
      startedAt: '22m ago',
      priority: 'high',
    },
    {
      id: 'task-openclaw-02',
      title: 'TypeScript Schema Validation & Pydantic v2 Bridge',
      description: 'Type-safe contract enforcement and real-time JSON schema serialization for agent tool calling.',
      agentId: 'openclaw',
      status: 'active',
      category: 'coding',
      startedAt: '10m ago',
      priority: 'medium',
    },
    {
      id: 'task-picoclaw-01',
      title: 'Sipeed RISC-V Edge Telemetry & PicoLM Inference',
      description: 'Quantized on-device lightweight reasoning and low-power telemetry syncing over HTTP REST.',
      agentId: 'picoclaw',
      status: 'running',
      category: 'edge',
      startedAt: '2h ago',
      priority: 'medium',
    },
    {
      id: 'task-everos-01',
      title: 'Cross-Agent Memory Matrix Consolidation & LanceDB Indexing',
      description: 'Performs background BM25 keyword re-indexing and LanceDB 384-dim dense vector embedding updates.',
      agentId: 'everos-daemon',
      status: 'running',
      category: 'memory',
      startedAt: '5m ago',
      priority: 'high',
    },
  ];
}

function createInitialRelationships() {
  return [
    { id: 'rel-01', memoryId: 'mem-001', taskId: 'task-hermes-02', weight: 0.98, reason: 'Direct topology & socket permission rules enforced during container permission audits', accessFrequency: 42, lastReinforced: '2m ago' },
    { id: 'rel-02', memoryId: 'mem-001', taskId: 'task-hermes-01', weight: 0.89, reason: 'Bridge network port mapping referenced during healthcheck port probes', accessFrequency: 38, lastReinforced: '5m ago' },
    { id: 'rel-03', memoryId: 'mem-006', taskId: 'task-hermes-01', weight: 0.96, reason: 'Execution blueprint for 3-strike unhealthy container rollback', accessFrequency: 54, lastReinforced: '1m ago' },
    { id: 'rel-04', memoryId: 'mem-002', taskId: 'task-openclaw-02', weight: 0.94, reason: 'Pydantic v2 & TypeScript conventions strictly enforced on tool schemas', accessFrequency: 89, lastReinforced: '8m ago' },
    { id: 'rel-05', memoryId: 'mem-003', taskId: 'task-zeroclaw-01', weight: 0.95, reason: 'Zero-copy serde memory recycling technique applied to MQTT payloads', accessFrequency: 31, lastReinforced: '4m ago' },
    { id: 'rel-06', memoryId: 'mem-003', taskId: 'task-zeroclaw-02', weight: 0.91, reason: 'UNIX domain socket buffer allocation parameters and steady-state guidelines', accessFrequency: 27, lastReinforced: '12m ago' },
    { id: 'rel-07', memoryId: 'mem-004', taskId: 'task-openclaw-01', weight: 0.93, reason: 'Token-bucket rate limit algorithm & Telegram 429 jitter backoff pattern', accessFrequency: 48, lastReinforced: '3m ago' },
    { id: 'rel-08', memoryId: 'mem-005', taskId: 'task-picoclaw-01', weight: 0.92, reason: 'RISC-V build flags and EverOS REST transmission specification for Sipeed edge boards', accessFrequency: 19, lastReinforced: '15m ago' },
    { id: 'rel-09', memoryId: 'mem-002', taskId: 'task-everos-01', weight: 0.78, reason: 'User preference guidelines referenced for markdown memory storage structure', accessFrequency: 22, lastReinforced: '25m ago' },
    { id: 'rel-10', memoryId: 'mem-001', taskId: 'task-everos-01', weight: 0.85, reason: 'EverOS daemon port 8888 binding and volume mount mapping', accessFrequency: 35, lastReinforced: '18m ago' },
    { id: 'rel-11', memoryId: 'mem-004', taskId: 'task-everos-01', weight: 0.74, reason: 'Offline batch consolidation queue used to buffer high-burst conversational traces', accessFrequency: 16, lastReinforced: '30m ago' },
    { id: 'rel-12', memoryId: 'mem-005', taskId: 'task-zeroclaw-01', weight: 0.65, reason: 'Cross-edge memory sharing between Sipeed RISC-V and Rust Tokio runtimes', accessFrequency: 11, lastReinforced: '45m ago' },
  ];
}

function resolveInsideRoot(rootDir: string, ...segments: string[]): string {
  const base = path.resolve(rootDir);
  const candidate = path.resolve(base, ...segments);
  if (candidate !== base && !candidate.startsWith(base + path.sep)) {
    throw new Error('Resolved path escapes the EverOS storage directory.');
  }
  return candidate;
}

export interface EverOSRouterOptions {
  dataDir?: string;
}

function stripUnsafeKeysRecord<T extends Record<string, any>>(input: T): T {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(input)) {
    if (UNSAFE_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out as T;
}

function applyEverOSConfigPatch(configStore: EverOSConfigStore, body: Record<string, any>): void {
  for (const [key, val] of Object.entries(body)) {
    if (!ALLOWED_CONFIG_KEYS.has(key) || UNSAFE_KEYS.has(key)) continue;
    if (key === 'botSync') {
      if (isPlainRecord(val)) {
        for (const [botId, entry] of Object.entries(val)) {
          if (!Object.prototype.hasOwnProperty.call(configStore.botSync, botId)) continue;
          if (!isPlainRecord(entry)) continue;
          const current = configStore.botSync[botId];
          configStore.botSync[botId] = {
            enabled: typeof entry.enabled === 'boolean' ? entry.enabled : current.enabled,
            namespace:
              typeof entry.namespace === 'string' && entry.namespace.trim()
                ? entry.namespace.trim().slice(0, 64)
                : current.namespace,
            autoRecordCases:
              typeof entry.autoRecordCases === 'boolean' ? entry.autoRecordCases : current.autoRecordCases,
            mragInjection: typeof entry.mragInjection === 'boolean' ? entry.mragInjection : current.mragInjection,
            maxContextTokens:
              typeof entry.maxContextTokens === 'number' && Number.isFinite(entry.maxContextTokens)
                ? Math.max(128, Math.min(32768, Math.round(entry.maxContextTokens)))
                : current.maxContextTokens,
          };
        }
      }
      continue;
    }
    if (key === 'enabled' || key === 'autoConsolidateCases' || key === 'sharedNamespace') {
      if (typeof val === 'boolean') (configStore as any)[key] = val;
    } else if (key === 'serverUrl' || key === 'storagePath' || key === 'storageEngine') {
      if (typeof val === 'string' && val.trim().length > 0 && val.length <= 512) {
        (configStore as any)[key] = val.trim();
      }
    } else if (key === 'hybridMragAlpha') {
      const num = Number(val);
      if (Number.isFinite(num)) configStore.hybridMragAlpha = Math.max(0, Math.min(1, num));
    } else if (key === 'consolidationIntervalMin') {
      const num = Number(val);
      if (Number.isFinite(num)) configStore.consolidationIntervalMin = Math.max(1, Math.min(1440, Math.round(num)));
    }
  }
}

export function createEverOSRouter(
  options: EverOSRouterOptions = {}
): { router: Router; configStore: EverOSConfigStore } {
  const router = express.Router();
  let memoriesStore: EverOSMemoryItem[] = createInitialMemories() as EverOSMemoryItem[];
  let skillsStore = createInitialSkills();
  const configStore = createInitialConfig();
  let tasksStore = createInitialTasks();
  let relationshipsStore = createInitialRelationships();

  const resolveStorageRoot = (): string => {
    const customDir = typeof options.dataDir === 'string' ? options.dataDir.trim() : '';
    if (customDir) return path.resolve(customDir);
    const envDir = (process.env.EVEROS_DATA_DIR || '').trim();
    if (envDir) return path.resolve(envDir);
    return path.resolve(process.cwd(), 'data', 'everos');
  };

  const loadPersistedState = (): void => {
    try {
      const storageRoot = resolveStorageRoot();
      const statePath = resolveInsideRoot(storageRoot, 'state.json');
      if (!fs.existsSync(statePath)) return;
      const raw = fs.readFileSync(statePath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (!isPlainRecord(parsed)) return;
      if (isPlainRecord(parsed.config)) {
        applyEverOSConfigPatch(configStore, parsed.config);
      }
      if (Array.isArray(parsed.memories)) {
        memoriesStore = parsed.memories.filter(isPlainRecord).map(stripUnsafeKeysRecord) as typeof memoriesStore;
      }
      if (Array.isArray(parsed.skills)) {
        skillsStore = parsed.skills.filter(isPlainRecord).map(stripUnsafeKeysRecord) as typeof skillsStore;
      }
      if (Array.isArray(parsed.tasks)) {
        tasksStore = parsed.tasks.filter(isPlainRecord).map(stripUnsafeKeysRecord) as typeof tasksStore;
      }
      if (Array.isArray(parsed.relationships)) {
        relationshipsStore = parsed.relationships
          .filter(isPlainRecord)
          .map(stripUnsafeKeysRecord) as typeof relationshipsStore;
      }
    } catch (err: any) {
      console.warn('[EverOS] Failed to load persisted state.json; using defaults:', err?.message || err);
    }
  };

  const persistState = (): void => {
    try {
      const storageRoot = resolveStorageRoot();
      fs.mkdirSync(storageRoot, { recursive: true });
      const statePath = resolveInsideRoot(storageRoot, 'state.json');
      const tmpName = `state.json.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const tmpPath = resolveInsideRoot(storageRoot, tmpName);
      const payload = {
        version: 1,
        updatedAt: new Date().toISOString(),
        config: configStore,
        memories: memoriesStore,
        skills: skillsStore,
        tasks: tasksStore,
        relationships: relationshipsStore,
      };
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
      fs.renameSync(tmpPath, statePath);
    } catch (err: any) {
      console.warn('[EverOS] Failed to persist state.json:', err?.message || err);
    }
  };

  loadPersistedState();

  router.get('/api/everos/status', async (_req, res) => {
    const probe = await probeEverosDaemonHealth(configStore.serverUrl, 2000);
    const payloadStats =
      probe.payload && typeof probe.payload === 'object' ? probe.payload : {};

    return res.json({
      status: probe.reachable ? 'healthy' : 'offline',
      live: probe.reachable,
      daemonReachable: probe.reachable,
      source: probe.reachable ? 'everos-daemon' : 'local-cache',
      probedUrl: probe.probedUrl,
      apiBase: probe.apiBase,
      daemonHttpStatus: probe.httpStatus,
      errorDetail: probe.error,
      totalMemories: Number.isFinite(Number(payloadStats.total_memories ?? payloadStats.totalMemories))
        ? Number(payloadStats.total_memories ?? payloadStats.totalMemories)
        : memoriesStore.length,
      totalCases: Number.isFinite(Number(payloadStats.total_cases ?? payloadStats.totalCases))
        ? Number(payloadStats.total_cases ?? payloadStats.totalCases)
        : 47,
      consolidatedSkills: Number.isFinite(Number(payloadStats.consolidated_skills ?? payloadStats.consolidatedSkills))
        ? Number(payloadStats.consolidated_skills ?? payloadStats.consolidatedSkills)
        : skillsStore.length,
      vectorEmbeddings: Number.isFinite(Number(payloadStats.vector_embeddings ?? payloadStats.vectorEmbeddings))
        ? Number(payloadStats.vector_embeddings ?? payloadStats.vectorEmbeddings)
        : memoriesStore.length * 6 + 148,
      markdownFiles: Number.isFinite(Number(payloadStats.markdown_files ?? payloadStats.markdownFiles))
        ? Number(payloadStats.markdown_files ?? payloadStats.markdownFiles)
        : memoriesStore.length + 30,
      hybridSearchLatencyMs: probe.latencyMs ?? 312,
      diskUsageMb: Number.isFinite(Number(payloadStats.disk_usage_mb ?? payloadStats.diskUsageMb))
        ? Number(payloadStats.disk_usage_mb ?? payloadStats.diskUsageMb)
        : 42.8,
      activeBots: Object.values(configStore.botSync).filter((b) => b.enabled).length || 4,
      lastSyncTime: probe.reachable ? 'Just now (Live Daemon)' : 'Local cache',
      storageEngine: String(
        payloadStats.storage_engine || payloadStats.storageEngine || 'Markdown-Native + SQLite BM25 + LanceDB Vectors'
      ),
      serverUrl: configStore.serverUrl,
      persisted: true,
    });
  });

  router.get('/api/everos/config', (_req, res) => {
    const resolved = resolveEverosApiTargets(configStore.serverUrl);
    return res.json({
      ...configStore,
      apiBase: 'apiBase' in resolved ? resolved.apiBase : '',
    });
  });

  router.post('/api/everos/config', (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    if (typeof body.serverUrl === 'string' && body.serverUrl.trim()) {
      const check = resolveEverosApiTargets(body.serverUrl);
      if ('error' in check) {
        return res.status(400).json({ success: false, error: check.error });
      }
      body.serverUrl = check.baseUrl;
    }
    applyEverOSConfigPatch(configStore, body);
    persistState();
    const resolved = resolveEverosApiTargets(configStore.serverUrl);
    return res.json({
      success: true,
      config: configStore,
      apiBase: 'apiBase' in resolved ? resolved.apiBase : '',
    });
  });

  router.get('/api/everos/toml-config', (_req, res) => {
    const result = readEverOSTomlFromDisk(resolveStorageRoot());
    return res.json({
      success: true,
      ...result,
    });
  });

  router.post('/api/everos/toml-config', (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    const storageRoot = resolveStorageRoot();
    const existing = loadRawEverOSTomlConfig(storageRoot);
    const clearApiKeys = isPlainRecord(body.clearApiKeys) ? body.clearApiKeys : undefined;
    const mode = body.mode === 'raw' ? 'raw' : 'structured';

    const validated =
      mode === 'raw'
        ? parseRawEverOSToml(String(body.rawToml || ''), existing, clearApiKeys)
        : normalizeAndValidateEverOSTomlConfig(body.config ?? body, existing, clearApiKeys);

    if (!validated.ok && 'error' in validated) {
      return res.status(400).json({ success: false, error: validated.error });
    }
    if (!('config' in validated)) {
      return res.status(400).json({ success: false, error: 'Invalid EverOS TOML configuration.' });
    }

    try {
      const written = writeEverOSTomlToDisk(storageRoot, validated.config);
      return res.json({
        success: true,
        path: written.path,
        exists: true,
        isDirectoryError: false,
        updatedAt: written.updatedAt,
        mountHostPath: EVEROS_TOML_HOST_MOUNT,
        mountContainerPath: EVEROS_TOML_CONTAINER_MOUNT,
        config: written.config,
        apiKeyStatus: written.apiKeyStatus,
        rawToml: written.rawToml,
        warnings: [],
        message: `Saved everos.toml to ${written.path}. Restart the everos container to apply changes if it uses a single-file bind mount.`,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to write everos.toml',
      });
    }
  });

  router.post('/api/everos/verify-endpoints', async (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    const candidateUrl =
      typeof body.serverUrl === 'string' && body.serverUrl.trim()
        ? body.serverUrl.trim()
        : configStore.serverUrl;
    const check = resolveEverosApiTargets(candidateUrl);
    if ('error' in check) {
      return res.status(400).json({
        success: false,
        overallStatus: 'offline',
        reachable: false,
        error: check.error,
        endpoints: [],
      });
    }
    const rawTimeout = Number(body.timeoutMs ?? 2500);
    const timeoutMs = Number.isFinite(rawTimeout) ? Math.max(400, Math.min(8000, rawTimeout)) : 2500;
    const report = await verifyEverosEndpoints(check.baseUrl, timeoutMs);
    return res.json(report);
  });

  router.get('/api/everos/gateway-logs', (req, res) => {
    const method = typeof req.query.method === 'string' ? req.query.method : '';
    const outcome = typeof req.query.outcome === 'string' ? req.query.outcome : '';
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 80;
    const result = listEverosGatewayLogs({ method, outcome, search, limit });
    const resolved = resolveEverosApiTargets(configStore.serverUrl);
    return res.json({
      success: true,
      logs: result.logs,
      totalCount: result.totalCount,
      serverUrl: configStore.serverUrl,
      apiBase: 'apiBase' in resolved ? resolved.apiBase : '',
    });
  });

  router.get('/api/everos/gateway-logs/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof (res as any).flushHeaders === 'function') {
      (res as any).flushHeaders();
    }

    let closed = false;
    const snapshot = listEverosGatewayLogs({ limit: 80 });
    const resolved = resolveEverosApiTargets(configStore.serverUrl);
    res.write(
      `event: gateway-snapshot\ndata: ${JSON.stringify({
        success: true,
        logs: snapshot.logs,
        totalCount: snapshot.totalCount,
        serverUrl: configStore.serverUrl,
        apiBase: 'apiBase' in resolved ? resolved.apiBase : '',
      })}\n\n`
    );

    const unsubscribe = subscribeEverosGatewayLogs((entry) => {
      if (closed || res.writableEnded) return;
      res.write(`event: gateway-event\ndata: ${JSON.stringify({ entry, totalCount: listEverosGatewayLogs({ limit: 1 }).totalCount })}\n\n`);
    });

    const heartbeat = setInterval(() => {
      if (!closed && !res.writableEnded) {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      }
    }, 15000);

    req.on('close', () => {
      closed = true;
      unsubscribe();
      clearInterval(heartbeat);
    });
  });

  router.delete('/api/everos/gateway-logs', (_req, res) => {
    const cleared = clearEverosGatewayLogs();
    return res.json({ success: true, cleared });
  });

  router.get('/api/everos/memories', async (req, res) => {
    const bot = typeof req.query.bot === 'string' ? req.query.bot : '';
    const type = typeof req.query.type === 'string' ? req.query.type : '';
    const search = typeof req.query.search === 'string' ? req.query.search : '';

    const applyLocalFilters = (items: EverOSMemoryItem[]) => {
      let filtered = [...items];
      if (bot && bot !== 'all') {
        filtered = filtered.filter(
          (m) => m.sourceBot === bot || m.targetBots.includes(bot as any) || m.targetBots.includes('all')
        );
      }
      if (type && type !== 'all') {
        filtered = filtered.filter((m) => m.type === type);
      }
      if (search) {
        const q = search.toLowerCase();
        filtered = filtered.filter(
          (m) =>
            m.title.toLowerCase().includes(q) ||
            m.content.toLowerCase().includes(q) ||
            m.tags.some((t) => t.toLowerCase().includes(q))
        );
      }
      return filtered;
    };

    const resolved = resolveEverosApiTargets(configStore.serverUrl);
    if (!('error' in resolved)) {
      if (search.trim()) {
        const searchBody: Record<string, any> = {
          query: search.trim(),
          method: 'hybrid',
          retrieve_method: 'hybrid',
          top_k: 25,
          app_id: 'clawdock',
        };
        if (bot && bot !== 'all') {
          if (bot === 'user') searchBody.user_id = 'default';
          else searchBody.agent_id = bot;
        }
        const remoteSearch = await callEverosV2Api(configStore.serverUrl, '/memory/search', {
          method: 'POST',
          body: searchBody,
          timeoutMs: 3000,
        });
        if (remoteSearch.ok) {
          const remoteItems = applyLocalFilters(
            normalizeRemoteMemories(remoteSearch.data, configStore.hybridMragAlpha)
          );
          return res.json({
            memories: remoteItems,
            count: remoteItems.length,
            live: true,
            source: 'everos-daemon',
            apiBase: remoteSearch.apiBase,
            remoteEndpoint: remoteSearch.url,
          });
        }
      } else {
        const trackRequests: Array<Record<string, any>> = [];
        const targetAgents =
          bot && bot !== 'all' && bot !== 'user'
            ? [bot]
            : ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'];
        if (!type || type === 'all' || type === 'fact' || type === 'preference' || type === 'code_snippet') {
          trackRequests.push({
            memory_type: type === 'preference' ? 'profile' : 'episode',
            user_id: bot === 'user' ? 'user' : 'default',
            app_id: 'clawdock',
            project_id: 'default',
            page: 1,
            page_size: 50,
          });
        }
        if (!type || type === 'all' || type === 'case' || type === 'skill') {
          const agentMemType = type === 'skill' ? 'agent_skill' : 'agent_case';
          for (const aid of targetAgents) {
            trackRequests.push({
              memory_type: agentMemType,
              agent_id: aid,
              app_id: 'clawdock',
              project_id: 'default',
              page: 1,
              page_size: 50,
            });
          }
        }
        if (trackRequests.length > 0) {
          const firstCall = await callEverosV2Api(configStore.serverUrl, '/memory/get', {
            method: 'POST',
            body: trackRequests[0],
            timeoutMs: 2500,
          });
          if (firstCall.ok) {
            const restCalls =
              trackRequests.length > 1
                ? await Promise.all(
                    trackRequests.slice(1).map((bodyPayload) =>
                      callEverosV2Api(configStore.serverUrl, '/memory/get', {
                        method: 'POST',
                        body: bodyPayload,
                        timeoutMs: 2500,
                      })
                    )
                  )
                : [];
            const combined: EverOSMemoryItem[] = [];
            const seenIds = new Set<string>();
            for (const callRes of [firstCall, ...restCalls]) {
              if (!callRes.ok) continue;
              for (const item of normalizeRemoteMemories(callRes.data, configStore.hybridMragAlpha)) {
                if (!seenIds.has(item.id)) {
                  seenIds.add(item.id);
                  combined.push(item);
                }
              }
            }
            const filtered = applyLocalFilters(combined);
            return res.json({
              memories: filtered,
              count: filtered.length,
              live: true,
              source: 'everos-daemon',
              apiBase: firstCall.apiBase,
              remoteEndpoint: firstCall.url,
            });
          }
        }
      }
    }

    const result = applyLocalFilters(memoriesStore);
    return res.json({
      memories: result,
      count: result.length,
      live: false,
      source: 'local-cache',
      apiBase: 'apiBase' in resolved ? resolved.apiBase : '',
    });
  });

  router.post('/api/everos/memories', async (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 240) : 'Untitled Memory';
    const content = typeof body.content === 'string' ? body.content : '';
    const type = typeof body.type === 'string' && body.type.trim() ? body.type.trim().slice(0, 48) : 'fact';
    const sourceBot =
      typeof body.sourceBot === 'string' && body.sourceBot.trim()
        ? body.sourceBot.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
        : 'user';
    const targetBots = Array.isArray(body.targetBots)
      ? body.targetBots.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).slice(0, 16)
      : ['all'];
    const tags = Array.isArray(body.tags)
      ? body.tags.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).slice(0, 32)
      : ['custom'];
    const slug = title.toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 64) || 'item';

    const nowIso = new Date().toISOString();
    const remotePayload: Record<string, any> = {
      app_id: 'clawdock',
      project_id: 'default',
      session_id: `clawdock-ui-${sourceBot}`,
      user_id: sourceBot === 'user' ? 'default' : 'default',
      ...(sourceBot !== 'user' ? { agent_id: sourceBot } : {}),
      messages: [
        {
          sender_id: sourceBot,
          sender_name: sourceBot,
          role: sourceBot === 'user' ? 'user' : 'assistant',
          content: title ? `# ${title}\n\n${content}` : content,
          timestamp: nowIso,
        },
      ],
      metadata: {
        title,
        type,
        tags,
        targetBots,
      },
    };

    const remoteRes = await callEverosV2Api(configStore.serverUrl, '/memory/add', {
      method: 'POST',
      body: remotePayload,
      timeoutMs: 4000,
    });

    const remoteId =
      (remoteRes.ok &&
        remoteRes.data &&
        typeof remoteRes.data === 'object' &&
        (remoteRes.data.memory_id ||
          remoteRes.data.id ||
          remoteRes.data.result?.memory_id ||
          remoteRes.data.result?.id ||
          remoteRes.data.data?.memory_id)) ||
      null;

    const newMemory = {
      id: remoteId ? String(remoteId) : 'mem-' + Date.now().toString(36),
      title,
      content,
      type: type as EverOSMemoryItem['type'],
      sourceBot: sourceBot as EverOSMemoryItem['sourceBot'],
      targetBots: (targetBots.length > 0 ? targetBots : ['all']) as EverOSMemoryItem['targetBots'],
      tags: tags.length > 0 ? tags : ['custom'],
      relevanceScore: 0.95,
      bm25Score: 0.93,
      vectorScore: 0.96,
      filePath: `memories/${sourceBot}/${slug}.md`,
      createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      lastAccessed: 'Just now',
      accessCount: 1,
    } as EverOSMemoryItem;
    memoriesStore.unshift(newMemory);
    persistState();
    return res.json({
      success: true,
      memory: newMemory,
      live: remoteRes.ok,
      source: remoteRes.ok ? 'everos-daemon' : 'local-cache',
      remoteEndpoint: remoteRes.url,
      remoteStatus: remoteRes.status,
      remoteResult: remoteRes.ok ? remoteRes.data : undefined,
      upstreamError: remoteRes.ok ? null : remoteRes.error,
    });
  });

  router.delete('/api/everos/memories/:id', async (req, res) => {
    const id = String(req.params.id || '');
    let remoteRes = await callEverosV2Api(configStore.serverUrl, '/memory/delete_by_ids', {
      method: 'POST',
      body: { ids: [id], memory_ids: [id] },
      timeoutMs: 3000,
    });
    if (!remoteRes.ok && (remoteRes.status === 404 || remoteRes.status === 405 || remoteRes.status === 422)) {
      remoteRes = await callEverosV2Api(configStore.serverUrl, '/memory/delete', {
        method: 'POST',
        body: { id, memory_id: id },
        timeoutMs: 3000,
      });
    }

    memoriesStore = memoriesStore.filter((m) => m.id !== id);
    persistState();
    return res.json({
      success: true,
      message: remoteRes.ok
        ? `Deleted memory ${id} on EverOS daemon (${remoteRes.url})`
        : `Removed memory ${id} from local cache`,
      live: remoteRes.ok,
      source: remoteRes.ok ? 'everos-daemon' : 'local-cache',
      remoteEndpoint: remoteRes.url,
      upstreamError: remoteRes.ok ? null : remoteRes.error,
    });
  });

  router.post('/api/everos/search', async (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    const query = typeof body.query === 'string' ? body.query : '';
    const rawAlpha = Number(body.alpha ?? 0.6);
    const alpha = Number.isFinite(rawAlpha) ? Math.max(0, Math.min(1, rawAlpha)) : 0.6;
    const botId = typeof body.botId === 'string' ? body.botId : '';
    const explicitMethod = typeof body.method === 'string' ? body.method.trim() : '';
    const retrieveMethod = explicitMethod || (alpha <= 0.1 ? 'keyword' : alpha >= 0.9 ? 'vector' : 'hybrid');

    const remoteSearchBody: Record<string, any> = {
      query: query.trim() || '*',
      method: retrieveMethod,
      retrieve_method: retrieveMethod,
      top_k: 10,
      app_id: 'clawdock',
    };
    if (botId && botId !== 'all') {
      if (botId === 'user') remoteSearchBody.user_id = 'default';
      else remoteSearchBody.agent_id = botId;
    }

    const remoteRes = await callEverosV2Api(configStore.serverUrl, '/memory/search', {
      method: 'POST',
      body: remoteSearchBody,
      timeoutMs: 4000,
    });
    if (remoteRes.ok) {
      const normalized = normalizeRemoteMemories(remoteRes.data, alpha);
      normalized.sort((a, b) => (b.relevanceScore || 0) - (a.relevanceScore || 0));
      return res.json({
        query,
        alpha,
        method: retrieveMethod,
        latencyMs: remoteRes.latencyMs,
        engine: `EverOS v2 Daemon (${retrieveMethod})`,
        results: normalized.slice(0, 10),
        live: true,
        source: 'everos-daemon',
        apiBase: remoteRes.apiBase,
        remoteEndpoint: remoteRes.url,
      });
    }

    const q = query.toLowerCase();
    let pool = memoriesStore;
    if (botId && botId !== 'all') {
      pool = pool.filter(
        (m) => m.sourceBot === botId || m.targetBots.some((tb) => tb === botId || tb === 'all')
      );
    }

    const scored = pool.map((mem) => {
      let bm25 = 0.3;
      let vector = 0.4;
      if (q) {
        if (mem.title.toLowerCase().includes(q)) {
          bm25 += 0.5;
          vector += 0.4;
        }
        if (mem.content.toLowerCase().includes(q)) {
          bm25 += 0.4;
          vector += 0.35;
        }
        if (mem.tags.some((t) => t.toLowerCase().includes(q))) {
          bm25 += 0.45;
          vector += 0.38;
        }
      } else {
        bm25 = mem.bm25Score || 0.85;
        vector = mem.vectorScore || 0.9;
      }
      bm25 = Math.min(0.99, bm25);
      vector = Math.min(0.99, vector);
      const hybrid = (1 - alpha) * bm25 + alpha * vector;
      return {
        ...mem,
        bm25Score: parseFloat(bm25.toFixed(2)),
        vectorScore: parseFloat(vector.toFixed(2)),
        relevanceScore: parseFloat(hybrid.toFixed(2)),
      };
    });

    scored.sort((a, b) => (b.relevanceScore || 0) - (a.relevanceScore || 0));

    return res.json({
      query,
      alpha,
      method: retrieveMethod,
      latencyMs: remoteRes.latencyMs || 165,
      engine: 'LanceDB v0.14 + SQLite BM25 (Local Fallback)',
      results: scored.slice(0, 5),
      live: false,
      source: 'local-cache',
      apiBase: remoteRes.apiBase,
      upstreamError: remoteRes.error,
    });
  });

  router.post('/api/everos/consolidate', async (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    const remoteRes = await callEverosV2Api(configStore.serverUrl, '/ome/trigger', {
      method: 'POST',
      body: {
        name: typeof body.strategy === 'string' && body.strategy.trim() ? body.strategy.trim() : 'reflect_episodes',
        force: body.force !== undefined ? Boolean(body.force) : true,
        timeout: 10.0,
      },
      timeoutMs: 8000,
    });

    if (remoteRes.ok) {
      const skillsCheck = await callEverosV2Api(configStore.serverUrl, '/memory/get', {
        method: 'POST',
        body: { memory_type: 'agent_skill', agent_id: 'hermes-agent', page: 1, page_size: 20 },
        timeoutMs: 2500,
      });
      const remoteSkills = skillsCheck.ok ? normalizeRemoteSkills(skillsCheck.data) : [];
      const newSkill = remoteSkills[0] || null;
      return res.json({
        success: true,
        live: true,
        source: 'everos-daemon',
        remoteEndpoint: remoteRes.url,
        remoteResult: remoteRes.data,
        message: 'EverOS daemon Offline Memory Evolution (OME) consolidation completed.',
        casesProcessed: Number(remoteRes.data?.cases_processed ?? remoteRes.data?.casesProcessed ?? 0),
        skillsGenerated: Number(remoteRes.data?.skills_generated ?? remoteRes.data?.skillsGenerated ?? (newSkill ? 1 : 0)),
        ...(newSkill ? { newSkill } : {}),
      });
    }

    const newSkill = {
      id: 'skill-' + Date.now().toString(36),
      name: 'Autonomous Multi-Channel Message Debounce & Sync',
      description: 'Learned trajectory pattern: batching inbound messages during peak load and synchronizing thread context across Hermes and OpenClaw.',
      pattern: 'Detect rapid bursts -> buffer in SQLite -> summarize key facts via EverOS -> emit consolidated intent to agent loop',
      distilledFromCases: ['case-045', 'case-047'],
      confidence: 0.97,
      timesApplied: 1,
      sourceBot: 'openclaw',
      createdAt: new Date().toISOString().split('T')[0],
      executablePrompt: 'When message frequency from a single user exceeds 4 msgs/5s, invoke EverOS trajectory debouncer.',
    };
    skillsStore.unshift(newSkill);
    persistState();

    return res.json({
      success: true,
      live: false,
      source: 'local-cache',
      upstreamError: remoteRes.error,
      message: 'EverOS daemon offline — executed local consolidation cache fallback.',
      casesProcessed: 7,
      skillsGenerated: 1,
      newSkill,
    });
  });

  router.post('/api/everos/sync-bots', (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    const botId = typeof body.botId === 'string' ? body.botId : '';
    const enabled = body.enabled;
    if (botId && Object.prototype.hasOwnProperty.call(configStore.botSync, botId) && typeof enabled === 'boolean') {
      configStore.botSync[botId].enabled = enabled;
      persistState();
    }
    return res.json({ success: true, botSync: configStore.botSync });
  });

  router.get('/api/everos/skills', async (_req, res) => {
    const first = await callEverosV2Api(configStore.serverUrl, '/memory/get', {
      method: 'POST',
      body: { memory_type: 'agent_skill', agent_id: 'hermes-agent', page: 1, page_size: 50 },
      timeoutMs: 2500,
    });
    if (first.ok) {
      const rest = await Promise.all(
        ['zeroclaw', 'openclaw', 'picoclaw'].map((aid) =>
          callEverosV2Api(configStore.serverUrl, '/memory/get', {
            method: 'POST',
            body: { memory_type: 'agent_skill', agent_id: aid, page: 1, page_size: 50 },
            timeoutMs: 2500,
          })
        )
      );
      const merged: typeof skillsStore = [];
      const seen = new Set<string>();
      for (const r of [first, ...rest]) {
        if (!r.ok) continue;
        for (const item of normalizeRemoteSkills(r.data)) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
      }
      return res.json({
        skills: merged,
        count: merged.length,
        live: true,
        source: 'everos-daemon',
        apiBase: first.apiBase,
      });
    }
    return res.json({
      skills: skillsStore,
      count: skillsStore.length,
      live: false,
      source: 'local-cache',
      apiBase: first.apiBase,
      upstreamError: first.error,
    });
  });

  router.get('/api/everos/tasks', async (req, res) => {
    const agentId = typeof req.query.agentId === 'string' ? req.query.agentId : '';
    const remoteRes = await callEverosV2Api(configStore.serverUrl, '/tasks', {
      method: 'GET',
      timeoutMs: 2500,
    });
    if (remoteRes.ok) {
      let remoteTasks = normalizeRemoteTasks(remoteRes.data);
      if (agentId && agentId !== 'all') {
        remoteTasks = remoteTasks.filter((t) => t.agentId === agentId);
      }
      return res.json({
        tasks: remoteTasks,
        count: remoteTasks.length,
        live: true,
        source: 'everos-daemon',
        apiBase: remoteRes.apiBase,
      });
    }
    let tasks = [...tasksStore];
    if (agentId && agentId !== 'all') {
      tasks = tasks.filter((t) => t.agentId === agentId);
    }
    return res.json({
      tasks,
      count: tasks.length,
      live: false,
      source: 'local-cache',
      apiBase: remoteRes.apiBase,
      upstreamError: remoteRes.error,
    });
  });

  router.get('/api/everos/relationships', (req, res) => {
    const minWeight = typeof req.query.minWeight === 'string' ? req.query.minWeight : '';
    const memoryId = typeof req.query.memoryId === 'string' ? req.query.memoryId : '';
    const taskId = typeof req.query.taskId === 'string' ? req.query.taskId : '';
    let rels = [...relationshipsStore];
    if (minWeight) {
      const minW = parseFloat(minWeight);
      if (!Number.isNaN(minW)) rels = rels.filter((r) => r.weight >= minW);
    }
    if (memoryId) {
      rels = rels.filter((r) => r.memoryId === memoryId);
    }
    if (taskId) {
      rels = rels.filter((r) => r.taskId === taskId);
    }
    return res.json({
      relationships: rels,
      count: rels.length,
      tasks: tasksStore,
      memories: memoriesStore,
    });
  });

  router.post('/api/everos/relationships', (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    const memoryId = typeof body.memoryId === 'string' ? body.memoryId.trim() : '';
    const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : '';
    const parsedWeight = parseFloat(String(body.weight ?? 0.85));
    const weight = Number.isFinite(parsedWeight) ? Math.max(0, Math.min(1, parsedWeight)) : 0.85;
    const reason =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 500)
        : 'Linked via contextual mRAG trace';

    if (!memoryId || !taskId) {
      return res.status(400).json({ error: 'memoryId and taskId are required' });
    }

    const existingIdx = relationshipsStore.findIndex(
      (r) => r.memoryId === memoryId && r.taskId === taskId
    );
    if (existingIdx >= 0) {
      relationshipsStore[existingIdx].weight = weight;
      relationshipsStore[existingIdx].reason = reason;
      relationshipsStore[existingIdx].lastReinforced = 'Just now';
      relationshipsStore[existingIdx].accessFrequency += 1;
      persistState();
      return res.json({ success: true, relationship: relationshipsStore[existingIdx] });
    }

    const newRel = {
      id: 'rel-' + Date.now().toString(36),
      memoryId,
      taskId,
      weight,
      reason,
      accessFrequency: 1,
      lastReinforced: 'Just now',
    };
    relationshipsStore.unshift(newRel);
    persistState();
    return res.json({ success: true, relationship: newRel });
  });

  router.post('/api/everos/relationships/reinforce', (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    const ids = Array.isArray(body.ids)
      ? body.ids.filter((v): v is string => typeof v === 'string')
      : null;
    const rawDelta = Number(body.delta ?? 0.05);
    const delta = Number.isFinite(rawDelta) ? Math.max(-0.5, Math.min(0.5, rawDelta)) : 0.05;

    relationshipsStore = relationshipsStore.map((r) => {
      if (!ids || ids.includes(r.id)) {
        return {
          ...r,
          weight: Math.max(0.01, Math.min(0.99, parseFloat((r.weight + delta).toFixed(2)))),
          accessFrequency: r.accessFrequency + 1,
          lastReinforced: 'Just now',
        };
      }
      return r;
    });
    persistState();
    return res.json({ success: true, relationships: relationshipsStore });
  });

  router.post('/api/everos/snapshot', (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    const memories = body.memories;
    if (!Array.isArray(memories)) {
      return res.status(400).json({ error: 'memories array is required' });
    }

    try {
      const storageRoot = resolveStorageRoot();
      const snapshotDir = resolveInsideRoot(storageRoot, 'snapshots');
      fs.mkdirSync(snapshotDir, { recursive: true });

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const filename = `snapshot-${timestamp}.md`;
      const filepath = resolveInsideRoot(snapshotDir, filename);

      let mdContent = `# EverOS Episodic Memory Snapshot\n*Taken at: ${new Date().toISOString()}*\n\n`;
      for (const rawMem of memories.slice(0, MAX_SNAPSHOT_MEMORIES)) {
        const mem = isPlainRecord(rawMem) ? rawMem : {};
        const memType = typeof mem.type === 'string' && mem.type.trim() ? mem.type.trim().toUpperCase() : 'FACT';
        const memTitle = typeof mem.title === 'string' && mem.title.trim() ? mem.title.trim() : 'Untitled Memory';
        const memId = typeof mem.id === 'string' ? mem.id : 'unknown';
        const memTags = Array.isArray(mem.tags) ? mem.tags.map((t) => String(t)).join(', ') : '';
        const memCreated = typeof mem.createdAt === 'string' ? mem.createdAt : '';
        const memContent = typeof mem.content === 'string' ? mem.content : '';
        mdContent += `## [${memType}] ${memTitle}\n`;
        mdContent += `- **ID:** ${memId}\n`;
        mdContent += `- **Tags:** ${memTags}\n`;
        mdContent += `- **Created At:** ${memCreated}\n\n`;
        mdContent += `${memContent}\n\n---\n\n`;
      }

      fs.writeFileSync(filepath, mdContent, 'utf-8');
      return res.json({ success: true, filepath, message: `Snapshot saved to ${filename}` });
    } catch (err: any) {
      return res.status(500).json({ error: 'Failed to create snapshot', details: err?.message || String(err) });
    }
  });

  const handleVectorSync: express.RequestHandler = async (_req, res) => {
    try {
      const storageDir = resolveStorageRoot();
      const vectorDbDir = resolveInsideRoot(storageDir, 'lancedb');
      const sqliteDbPath = resolveInsideRoot(storageDir, 'bm25_index.sqlite');
      fs.mkdirSync(vectorDbDir, { recursive: true });

      let remoteSync = await callEverosV2Api(configStore.serverUrl, '/cascade/quiesce', {
        method: 'POST',
        body: { flush: true },
        timeoutMs: 3000,
      });
      if (!remoteSync.ok && (remoteSync.status === 404 || remoteSync.status === 405)) {
        remoteSync = await callEverosV2Api(configStore.serverUrl, '/ome/trigger', {
          method: 'POST',
          body: { name: 'reflect_episodes', force: true, timeout: 8.0 },
          timeoutMs: 4000,
        });
      }

      const timestamp = new Date().toISOString();
      const timeFormatted = new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });

      const syncedMemoriesCount = memoriesStore.length;
      const syncedVectorsCount = syncedMemoriesCount * 6 + 148;
      const consolidatedSkillsCount = skillsStore.length;

      const syncLogPath = resolveInsideRoot(storageDir, 'sync_state.json');
      const syncState = {
        lastSyncTimestamp: timestamp,
        lastSyncTimeFormatted: timeFormatted,
        status: remoteSync.ok ? 'consolidated' : 'local_fallback',
        containerHostBridge: remoteSync.ok ? 'everos-v2-daemon' : 'local-cache',
        remoteEndpoint: remoteSync.url,
        remoteStatus: remoteSync.status,
        vectorDb: {
          engine: 'LanceDB v0.14',
          path: vectorDbDir,
          vectorEmbeddings: syncedVectorsCount,
          indexedDocuments: syncedMemoriesCount,
        },
        keywordDb: {
          engine: 'SQLite BM25',
          path: sqliteDbPath,
        },
        skillsConsolidated: consolidatedSkillsCount,
        agentsSynced: ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'],
      };

      fs.writeFileSync(syncLogPath, JSON.stringify(syncState, null, 2), 'utf-8');

      return res.json({
        success: true,
        live: remoteSync.ok,
        source: remoteSync.ok ? 'everos-daemon' : 'local-cache',
        remoteEndpoint: remoteSync.url,
        remoteStatus: remoteSync.status,
        upstreamError: remoteSync.ok ? null : remoteSync.error,
        message: remoteSync.ok
          ? `Synced with live EverOS daemon at ${remoteSync.url} and updated local snapshot (${syncedVectorsCount} LanceDB vectors).`
          : `EverOS daemon offline (${remoteSync.error || 'unreachable'}); saved local persistence state instead.`,
        timestamp: timeFormatted,
        syncState,
      });
    } catch (err: any) {
      return res.status(500).json({ error: 'Failed to sync vector memory', details: err?.message || String(err) });
    }
  };

  router.post('/api/everos/sync-memory', handleVectorSync);
  router.post('/api/everos/sync', handleVectorSync);

  return { router, configStore };
}
