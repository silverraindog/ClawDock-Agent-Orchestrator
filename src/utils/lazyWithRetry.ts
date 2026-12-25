import React from 'react';

const TRANSIENT_IMPORT_ERROR_RE =
  /Failed to fetch dynamically imported module|ChunkLoadError|Loading chunk|Importing a module script failed/i;

function isTransientImportError(err: unknown): boolean {
  const message =
    err instanceof Error ? `${err.name}: ${err.message}` : String(err ?? '');
  return TRANSIENT_IMPORT_ERROR_RE.test(message);
}

/**
 * Wraps React.lazy with a single delayed retry for transient dynamic module
 * fetch failures (for example after a dev server restart or brief network blip).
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
        if (attempt >= retries || !isTransientImportError(err)) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
    throw lastError;
  });
}
