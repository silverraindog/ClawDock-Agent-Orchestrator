import fs from 'fs';
import path from 'path';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';

export type EverOSTomlStorageEngine = 'markdown_sqlite_lancedb' | 'markdown_sqlite' | 'markdown_only';
export type EverOSTomlLogLevel = 'debug' | 'info' | 'warning' | 'error';

export interface EverOSTomlServerSection {
  port: number;
  log_level: EverOSTomlLogLevel;
  storage_dir: string;
  storage_engine: EverOSTomlStorageEngine;
  hybrid_mrag_alpha: number;
  case_consolidation: boolean;
  consolidation_interval_min: number;
}

export interface EverOSTomlLlmSection {
  model: string;
  base_url: string;
  api_key: string;
}

export interface EverOSTomlEmbeddingSection {
  enabled: boolean;
  model: string;
  base_url: string;
  api_key: string;
  timeout_seconds: number;
  max_retries: number;
  batch_size: number;
}

export interface EverOSTomlRerankSection {
  enabled: boolean;
  model: string;
  base_url: string;
  api_key: string;
  timeout_seconds: number;
  max_retries: number;
  batch_size: number;
  max_concurrent: number;
}

export interface EverOSTomlMultimodalSection {
  enabled: boolean;
  model: string;
  base_url: string;
  api_key: string;
  max_concurrency: number;
  file_uri_max_bytes: number;
  file_uri_allow_dirs: string[];
}

export interface EverOSTomlConfig {
  server: EverOSTomlServerSection;
  llm: EverOSTomlLlmSection;
  embedding: EverOSTomlEmbeddingSection;
  rerank: EverOSTomlRerankSection;
  multimodal: EverOSTomlMultimodalSection;
}

export interface EverOSTomlApiKeyStatus {
  llm: boolean;
  embedding: boolean;
  rerank: boolean;
  multimodal: boolean;
}

export interface EverOSTomlClearApiKeys {
  llm?: boolean;
  embedding?: boolean;
  rerank?: boolean;
  multimodal?: boolean;
}

export const EVEROS_TOML_HOST_MOUNT = '/opt/bots/home/everos/everos.toml';
export const EVEROS_TOML_CONTAINER_MOUNT = '/data/everos/everos.toml';
export const REDACTED_MARKER = '<REDACTED>';

const ALLOWED_LOG_LEVELS = new Set<EverOSTomlLogLevel>(['debug', 'info', 'warning', 'error']);
const ALLOWED_STORAGE_ENGINES = new Set<EverOSTomlStorageEngine>([
  'markdown_sqlite_lancedb',
  'markdown_sqlite',
  'markdown_only',
]);

function isPlainRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function clampFloat(val: unknown, fallback: number, min: number, max: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Number(num.toFixed(4))));
}

function cleanString(val: unknown, fallback: string, maxLen = 512): string {
  if (typeof val !== 'string') return fallback;
  return val.replace(/[\r\n\0]/g, '').trim().slice(0, maxLen);
}

function validateOptionalBaseUrl(raw: string, fieldName: string): string | null {
  if (!raw) return null;
  // Allow env var interpolation syntax like ${OPENAI_BASE_URL}
  if (/^\$\{[A-Z0-9_]+\}$/.test(raw)) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return `${fieldName} must use http:// or https://`;
    }
    if (parsed.username || parsed.password) {
      return `${fieldName} must not include embedded credentials`;
    }
    return null;
  } catch {
    return `${fieldName} is not a valid URL`;
  }
}

export function createDefaultEverOSTomlConfig(): EverOSTomlConfig {
  return {
    server: {
      port: 8888,
      log_level: 'info',
      storage_dir: '/data/everos',
      storage_engine: 'markdown_sqlite_lancedb',
      hybrid_mrag_alpha: 0.6,
      case_consolidation: true,
      consolidation_interval_min: 30,
    },
    llm: {
      model: 'openai/gpt-4.1-mini',
      base_url: 'https://openrouter.ai/api/v1',
      api_key: '',
    },
    embedding: {
      enabled: true,
      model: 'Qwen/Qwen3-Embedding-4B',
      base_url: 'https://api.deepinfra.com/v1/openai',
      api_key: '',
      timeout_seconds: 30,
      max_retries: 3,
      batch_size: 10,
    },
    rerank: {
      enabled: false,
      model: 'Qwen/Qwen3-Reranker-4B',
      base_url: 'https://api.deepinfra.com/v1/inference',
      api_key: '',
      timeout_seconds: 30,
      max_retries: 3,
      batch_size: 10,
      max_concurrent: 5,
    },
    multimodal: {
      enabled: false,
      model: 'openai/gpt-4.1-mini',
      base_url: 'https://openrouter.ai/api/v1',
      api_key: '',
      max_concurrency: 4,
      file_uri_max_bytes: 52428800,
      file_uri_allow_dirs: [],
    },
  };
}

/**
 * Resolves the configured EverOS TOML file path strictly from server-side
 * environment variables or the EverOS data directory (never from client input).
 */
export function resolveEverOSTomlPath(storageRoot: string): string {
  const configured = (process.env.EVEROS_CONFIG_PATH || process.env.EVEROS_TOML_PATH || '').trim();
  if (configured) {
    const resolved = path.resolve(configured);
    if (resolved.endsWith('.toml')) {
      return resolved;
    }
    return path.resolve(resolved, 'everos.toml');
  }
  const base = path.resolve(storageRoot);
  const candidate = path.resolve(base, 'everos.toml');
  if (candidate !== base && !candidate.startsWith(base + path.sep)) {
    throw new Error('Resolved EverOS TOML path escapes storage root.');
  }
  return candidate;
}

function mergeWithExistingApiKey(
  incoming: unknown,
  existing: string,
  clearRequested: boolean
): string {
  if (clearRequested) return '';
  if (typeof incoming !== 'string') return existing;
  const trimmed = incoming.replace(/[\r\n\0]/g, '').trim();
  if (!trimmed || trimmed === REDACTED_MARKER) return existing;
  return trimmed.slice(0, 512);
}

export function normalizeAndValidateEverOSTomlConfig(
  input: unknown,
  existing?: EverOSTomlConfig,
  clearApiKeys?: EverOSTomlClearApiKeys
): { ok: true; config: EverOSTomlConfig } | { ok: false; error: string } {
  const base = existing ? structuredClone(existing) : createDefaultEverOSTomlConfig();
  if (!isPlainRecord(input)) {
    return { ok: false, error: 'TOML config payload must be an object.' };
  }

  const srv = isPlainRecord(input.server) ? input.server : {};
  const llm = isPlainRecord(input.llm) ? input.llm : {};
  const emb = isPlainRecord(input.embedding) ? input.embedding : {};
  const rrk = isPlainRecord(input.rerank) ? input.rerank : {};
  const mm = isPlainRecord(input.multimodal) ? input.multimodal : {};

  const rawLogLevel = cleanString(srv.log_level, base.server.log_level, 32).toLowerCase() as EverOSTomlLogLevel;
  const rawEngine = cleanString(srv.storage_engine, base.server.storage_engine, 64) as EverOSTomlStorageEngine;

  const allowDirsRaw = mm.file_uri_allow_dirs;
  let allowDirs = base.multimodal.file_uri_allow_dirs;
  if (Array.isArray(allowDirsRaw)) {
    allowDirs = allowDirsRaw
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.replace(/[\r\n\0]/g, '').trim())
      .filter(Boolean)
      .slice(0, 32);
  } else if (typeof allowDirsRaw === 'string') {
    allowDirs = allowDirsRaw
      .split(/[\n,]/)
      .map((item) => item.replace(/[\r\n\0]/g, '').trim())
      .filter(Boolean)
      .slice(0, 32);
  }

  const config: EverOSTomlConfig = {
    server: {
      port: clampInt(srv.port, base.server.port, 1, 65535),
      log_level: ALLOWED_LOG_LEVELS.has(rawLogLevel) ? rawLogLevel : base.server.log_level,
      storage_dir: cleanString(srv.storage_dir, base.server.storage_dir, 256) || '/data/everos',
      storage_engine: ALLOWED_STORAGE_ENGINES.has(rawEngine) ? rawEngine : base.server.storage_engine,
      hybrid_mrag_alpha: clampFloat(srv.hybrid_mrag_alpha, base.server.hybrid_mrag_alpha, 0, 1),
      case_consolidation:
        typeof srv.case_consolidation === 'boolean' ? srv.case_consolidation : base.server.case_consolidation,
      consolidation_interval_min: clampInt(
        srv.consolidation_interval_min,
        base.server.consolidation_interval_min,
        1,
        1440
      ),
    },
    llm: {
      model: cleanString(llm.model, base.llm.model, 256),
      base_url: cleanString(llm.base_url, base.llm.base_url, 512),
      api_key: mergeWithExistingApiKey(llm.api_key, base.llm.api_key, Boolean(clearApiKeys?.llm)),
    },
    embedding: {
      enabled: typeof emb.enabled === 'boolean' ? emb.enabled : base.embedding.enabled,
      model: cleanString(emb.model, base.embedding.model, 256),
      base_url: cleanString(emb.base_url, base.embedding.base_url, 512),
      api_key: mergeWithExistingApiKey(emb.api_key, base.embedding.api_key, Boolean(clearApiKeys?.embedding)),
      timeout_seconds: clampInt(emb.timeout_seconds, base.embedding.timeout_seconds, 1, 300),
      max_retries: clampInt(emb.max_retries, base.embedding.max_retries, 0, 10),
      batch_size: clampInt(emb.batch_size, base.embedding.batch_size, 1, 256),
    },
    rerank: {
      enabled: typeof rrk.enabled === 'boolean' ? rrk.enabled : base.rerank.enabled,
      model: cleanString(rrk.model, base.rerank.model, 256),
      base_url: cleanString(rrk.base_url, base.rerank.base_url, 512),
      api_key: mergeWithExistingApiKey(rrk.api_key, base.rerank.api_key, Boolean(clearApiKeys?.rerank)),
      timeout_seconds: clampInt(rrk.timeout_seconds, base.rerank.timeout_seconds, 1, 300),
      max_retries: clampInt(rrk.max_retries, base.rerank.max_retries, 0, 10),
      batch_size: clampInt(rrk.batch_size, base.rerank.batch_size, 1, 256),
      max_concurrent: clampInt(rrk.max_concurrent, base.rerank.max_concurrent, 1, 64),
    },
    multimodal: {
      enabled: typeof mm.enabled === 'boolean' ? mm.enabled : base.multimodal.enabled,
      model: cleanString(mm.model, base.multimodal.model, 256),
      base_url: cleanString(mm.base_url, base.multimodal.base_url, 512),
      api_key: mergeWithExistingApiKey(
        mm.api_key,
        base.multimodal.api_key,
        Boolean(clearApiKeys?.multimodal)
      ),
      max_concurrency: clampInt(mm.max_concurrency, base.multimodal.max_concurrency, 1, 32),
      file_uri_max_bytes: clampInt(mm.file_uri_max_bytes, base.multimodal.file_uri_max_bytes, 1024, 524288000),
      file_uri_allow_dirs: allowDirs,
    },
  };

  for (const [val, label] of [
    [config.llm.base_url, 'llm.base_url'],
    [config.embedding.base_url, 'embedding.base_url'],
    [config.rerank.base_url, 'rerank.base_url'],
    [config.multimodal.base_url, 'multimodal.base_url'],
  ] as const) {
    const urlError = validateOptionalBaseUrl(val, label);
    if (urlError) return { ok: false, error: urlError };
  }

  return { ok: true, config };
}

export function serializeEverOSToml(config: EverOSTomlConfig, options?: { redactSecrets?: boolean }): string {
  const redact = Boolean(options?.redactSecrets);
  const mask = (val: string) => (redact && val ? REDACTED_MARKER : val);

  const payload: Record<string, any> = {
    server: {
      port: config.server.port,
      log_level: config.server.log_level,
      storage_dir: config.server.storage_dir,
      storage_engine: config.server.storage_engine,
      hybrid_mrag_alpha: config.server.hybrid_mrag_alpha,
      case_consolidation: config.server.case_consolidation,
      consolidation_interval_min: config.server.consolidation_interval_min,
    },
    llm: {
      model: config.llm.model,
      base_url: config.llm.base_url,
      ...(config.llm.api_key ? { api_key: mask(config.llm.api_key) } : {}),
    },
    embedding: {
      enabled: config.embedding.enabled,
      model: config.embedding.model,
      base_url: config.embedding.base_url,
      ...(config.embedding.api_key ? { api_key: mask(config.embedding.api_key) } : {}),
      timeout_seconds: config.embedding.timeout_seconds,
      max_retries: config.embedding.max_retries,
      batch_size: config.embedding.batch_size,
    },
    rerank: {
      enabled: config.rerank.enabled,
      model: config.rerank.model,
      base_url: config.rerank.base_url,
      ...(config.rerank.api_key ? { api_key: mask(config.rerank.api_key) } : {}),
      timeout_seconds: config.rerank.timeout_seconds,
      max_retries: config.rerank.max_retries,
      batch_size: config.rerank.batch_size,
      max_concurrent: config.rerank.max_concurrent,
    },
    multimodal: {
      enabled: config.multimodal.enabled,
      model: config.multimodal.model,
      base_url: config.multimodal.base_url,
      ...(config.multimodal.api_key ? { api_key: mask(config.multimodal.api_key) } : {}),
      max_concurrency: config.multimodal.max_concurrency,
      file_uri_max_bytes: config.multimodal.file_uri_max_bytes,
      ...(config.multimodal.file_uri_allow_dirs.length > 0
        ? { file_uri_allow_dirs: config.multimodal.file_uri_allow_dirs }
        : {}),
    },
  };

  return `# EverOS configuration (managed by ClawDock Orchestrator)\n# Container mount: ${EVEROS_TOML_HOST_MOUNT}:${EVEROS_TOML_CONTAINER_MOUNT}\n\n${stringifyToml(payload)}\n`;
}

export function sanitizeEverOSTomlForClient(config: EverOSTomlConfig): {
  config: EverOSTomlConfig;
  apiKeyStatus: EverOSTomlApiKeyStatus;
  rawToml: string;
} {
  const apiKeyStatus: EverOSTomlApiKeyStatus = {
    llm: Boolean(config.llm.api_key),
    embedding: Boolean(config.embedding.api_key),
    rerank: Boolean(config.rerank.api_key),
    multimodal: Boolean(config.multimodal.api_key),
  };
  const redactedConfig: EverOSTomlConfig = {
    ...config,
    llm: { ...config.llm, api_key: '' },
    embedding: { ...config.embedding, api_key: '' },
    rerank: { ...config.rerank, api_key: '' },
    multimodal: { ...config.multimodal, api_key: '' },
  };
  return {
    config: redactedConfig,
    apiKeyStatus,
    rawToml: serializeEverOSToml(config, { redactSecrets: true }),
  };
}

export function loadRawEverOSTomlConfig(storageRoot: string): EverOSTomlConfig {
  const defaults = createDefaultEverOSTomlConfig();
  const tomlPath = resolveEverOSTomlPath(storageRoot);
  try {
    if (fs.existsSync(tomlPath) && !fs.statSync(tomlPath).isDirectory()) {
      const rawText = fs.readFileSync(tomlPath, 'utf-8');
      if (rawText.trim()) {
        const parsed = parseToml(rawText);
        const validated = normalizeAndValidateEverOSTomlConfig(parsed, defaults);
        if (validated.ok) return validated.config;
      }
    }
  } catch {
    // fallback to defaults
  }
  return defaults;
}

export function readEverOSTomlFromDisk(storageRoot: string): {
  path: string;
  exists: boolean;
  isDirectoryError: boolean;
  updatedAt: string | null;
  mountHostPath: string;
  mountContainerPath: string;
  config: EverOSTomlConfig;
  apiKeyStatus: EverOSTomlApiKeyStatus;
  rawToml: string;
  warnings: string[];
} {
  const tomlPath = resolveEverOSTomlPath(storageRoot);
  const warnings: string[] = [];
  let config = createDefaultEverOSTomlConfig();
  let exists = false;
  let isDirectoryError = false;
  let updatedAt: string | null = null;

  try {
    if (fs.existsSync(tomlPath)) {
      const stat = fs.statSync(tomlPath);
      if (stat.isDirectory()) {
        isDirectoryError = true;
        warnings.push(
          `${tomlPath} is a directory (Docker creates a directory if a single-file mount target does not exist before first start). Remove it and run touch ${EVEROS_TOML_HOST_MOUNT}.`
        );
      } else {
        exists = true;
        updatedAt = stat.mtime.toISOString();
        const rawText = fs.readFileSync(tomlPath, 'utf-8');
        if (rawText.trim()) {
          const parsed = parseToml(rawText);
          const validated = normalizeAndValidateEverOSTomlConfig(parsed, config);
          if (validated.ok === true) {
            config = validated.config;
          } else if ('error' in validated) {
            warnings.push(`Existing TOML had validation warnings: ${validated.error}`);
          }
        }
      }
    }
  } catch (err: any) {
    warnings.push(`Failed to read or parse ${tomlPath}: ${err?.message || String(err)}`);
  }

  const sanitized = sanitizeEverOSTomlForClient(config);
  return {
    path: tomlPath,
    exists,
    isDirectoryError,
    updatedAt,
    mountHostPath: EVEROS_TOML_HOST_MOUNT,
    mountContainerPath: EVEROS_TOML_CONTAINER_MOUNT,
    ...sanitized,
    warnings,
  };
}

export function writeEverOSTomlToDisk(
  storageRoot: string,
  config: EverOSTomlConfig
): {
  path: string;
  updatedAt: string;
  rawToml: string;
  config: EverOSTomlConfig;
  apiKeyStatus: EverOSTomlApiKeyStatus;
} {
  const tomlPath = resolveEverOSTomlPath(storageRoot);
  const parentDir = path.dirname(tomlPath);
  fs.mkdirSync(parentDir, { recursive: true });

  if (fs.existsSync(tomlPath) && fs.statSync(tomlPath).isDirectory()) {
    throw new Error(
      `${tomlPath} is a directory instead of a file. Remove the directory and create an empty file first.`
    );
  }

  const rendered = serializeEverOSToml(config, { redactSecrets: false });
  // Validate round-trip TOML syntax before touching disk
  parseToml(rendered);

  if (fs.existsSync(tomlPath)) {
    // Write in-place to preserve inode for single-file Docker bind mounts
    fs.writeFileSync(tomlPath, rendered, 'utf-8');
  } else {
    const tmpPath = path.resolve(parentDir, `.everos.toml.tmp-${process.pid}-${Date.now()}`);
    fs.writeFileSync(tmpPath, rendered, 'utf-8');
    fs.renameSync(tmpPath, tomlPath);
  }

  const stat = fs.statSync(tomlPath);
  const sanitized = sanitizeEverOSTomlForClient(config);
  return {
    path: tomlPath,
    updatedAt: stat.mtime.toISOString(),
    ...sanitized,
  };
}

export function parseRawEverOSToml(
  rawToml: string,
  existing: EverOSTomlConfig,
  clearApiKeys?: EverOSTomlClearApiKeys
): { ok: true; config: EverOSTomlConfig } | { ok: false; error: string } {
  if (typeof rawToml !== 'string' || !rawToml.trim()) {
    return { ok: false, error: 'TOML content must be a non-empty string.' };
  }
  if (rawToml.length > 65536) {
    return { ok: false, error: 'TOML content exceeds the 64KB size limit.' };
  }
  let parsed: Record<string, any>;
  try {
    parsed = parseToml(rawToml) as Record<string, any>;
  } catch (err: any) {
    return { ok: false, error: `Invalid TOML syntax: ${err?.message || String(err)}` };
  }
  return normalizeAndValidateEverOSTomlConfig(parsed, existing, clearApiKeys);
}
