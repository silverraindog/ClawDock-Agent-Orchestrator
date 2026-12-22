import type { AgentId, MemoryBackend, StorageConfig } from '../../types';
import { getRecommendedEmbeddingCacheMb } from '../EmbeddingCacheSlider';

export interface MemoryBackendPresetMeta {
  id: MemoryBackend;
  label: string;
  tagline: string;
  defaultPathPrefix: string;
  defaultUrl: string;
  requiresUrl: boolean;
  defaultEmbeddingModel: string;
  highlights: string[];
}

export const MEMORY_BACKEND_META: Record<MemoryBackend, MemoryBackendPresetMeta> = {
  everos: {
    id: 'everos',
    label: 'EverOS Hybrid mRAG',
    tagline: 'BM25 + LanceDB dense hybrid retrieval synchronized with EverOS hub',
    defaultPathPrefix: '/data/everos/memories',
    defaultUrl: 'http://everos:8888',
    requiresUrl: true,
    defaultEmbeddingModel: 'text-embedding-3-small',
    highlights: ['Cross-agent sync', 'BM25 + Dense RRF', 'Episodic consolidation'],
  },
  sqlite: {
    id: 'sqlite',
    label: 'SQLite + FTS5 / BM25',
    tagline: 'Zero-dependency embedded relational store with full-text BM25 indexing',
    defaultPathPrefix: '/data/sqlite',
    defaultUrl: '',
    requiresUrl: false,
    defaultEmbeddingModel: 'all-MiniLM-L6-v2',
    highlights: ['Single-file local DB', 'Low memory footprint', 'Instant FTS5 search'],
  },
  chroma: {
    id: 'chroma',
    label: 'ChromaDB Vector Store',
    tagline: 'Dedicated vector database collection for dense semantic recall',
    defaultPathPrefix: '/data/chroma',
    defaultUrl: 'http://chromadb:8000',
    requiresUrl: true,
    defaultEmbeddingModel: 'nomic-embed-text',
    highlights: ['Semantic similarity', 'Named collections', 'Persistent HNSW index'],
  },
  redis: {
    id: 'redis',
    label: 'Redis Memory Store',
    tagline: 'Sub-millisecond in-memory store with TTL windowing and key prefixes',
    defaultPathPrefix: '/data/redis',
    defaultUrl: 'redis://redis:6379/0',
    requiresUrl: true,
    defaultEmbeddingModel: 'all-MiniLM-L6-v2',
    highlights: ['Ultra-low latency', 'Automatic TTL expiry', 'Namespace prefixes'],
  },
  markdown: {
    id: 'markdown',
    label: 'Local Markdown Files',
    tagline: 'Human-readable daily Markdown notes and workspace memory logs',
    defaultPathPrefix: '/workspace/memory',
    defaultUrl: '',
    requiresUrl: false,
    defaultEmbeddingModel: 'none',
    highlights: ['Plaintext git-friendly', 'Zero external services', 'Inspectable notes'],
  },
};

export const MEMORY_BACKEND_ORDER: MemoryBackend[] = [
  'everos',
  'sqlite',
  'chroma',
  'redis',
  'markdown',
];

export function buildDefaultStorageForBackend(
  backend: MemoryBackend,
  agentId: AgentId,
  prev?: Partial<StorageConfig>
): StorageConfig {
  const meta = MEMORY_BACKEND_META[backend] || MEMORY_BACKEND_META.everos;
  const fileSuffix = backend === 'sqlite' ? `${agentId}/memory.db` : agentId;
  return {
    memoryBackend: backend,
    dbPath: `${meta.defaultPathPrefix}/${fileSuffix}`,
    autoSummarizeInterval: prev?.autoSummarizeInterval ?? 25,
    maxHistoryTurns: prev?.maxHistoryTurns ?? 100,
    vectorDbUrl: meta.defaultUrl,
    embeddingModel: meta.defaultEmbeddingModel === 'none' ? undefined : meta.defaultEmbeddingModel,
    embeddingCacheSizeMb: prev?.embeddingCacheSizeMb ?? getRecommendedEmbeddingCacheMb(agentId, backend),
    hybridAlpha: backend === 'everos' ? (prev?.hybridAlpha ?? 0.6) : prev?.hybridAlpha,
    collectionName: backend === 'chroma' ? (prev?.collectionName || `${agentId}_memory`) : prev?.collectionName,
    redisPrefix: backend === 'redis' ? (prev?.redisPrefix || `clawdock:${agentId}:`) : prev?.redisPrefix,
    ttlSeconds: backend === 'redis' ? (prev?.ttlSeconds ?? 86400) : prev?.ttlSeconds,
    syncWithEverOS: backend === 'everos' ? true : Boolean(prev?.syncWithEverOS),
    autoPrune: prev?.autoPrune !== undefined ? prev.autoPrune : true,
  };
}
