import React from 'react';

const TRANSIENT_IMPORT_ERROR_RE =
  /Failed to fetch dynamically imported module|ChunkLoadError|Loading chunk|Importing a module script failed/i;

const CHUNK_RELOAD_STORAGE_KEY = 'clawdock_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 30_000;

export function isChunkLoadError(err: unknown): boolean {
  const message =
    err instanceof Error ? `${err.name}: ${err.message}` : String(err ?? '');
  return TRANSIENT_IMPORT_ERROR_RE.test(message);
}

/**
 * Triggers at most one cache-revalidating page reload per cooldown window when
 * a hashed lazy-loaded JS chunk disappears after a rebuild/deploy.
 * Returns true if a reload was initiated.
 */
export function recoverFromStaleChunk(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const now = Date.now();
    const lastReloadRaw = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    const lastReloadAt = lastReloadRaw ? Number(lastReloadRaw) : 0;
    if (Number.isFinite(lastReloadAt) && lastReloadAt > 0 && now - lastReloadAt < CHUNK_RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

/**
 * Wraps React.lazy with a delayed retry for transient dynamic module fetch
 * failures and a one-time page reload when a stale bundle hash is requested
 * after an app rebuild.
 */
export function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
  retries = 1,
  retryDelayMs = 250
): React.LazyExoticComponent<T> {
  return React.lazy(async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        return await factory();
      } catch (err) {
        lastError = err;
        if (!isChunkLoadError(err)) {
          throw err;
        }
        if (attempt < retries) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        }
      }
    }
    if (isChunkLoadError(lastError) && recoverFromStaleChunk()) {
      return new Promise<{ default: T }>(() => {});
    }
    throw lastError;
  });
}
