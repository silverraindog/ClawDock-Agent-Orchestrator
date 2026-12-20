/**
 * Shell-free subprocess wrappers and strict identifier validators for Docker and Git.
 * All callers pass explicit argv arrays so container names, paths, and options can never
 * be interpreted by a host shell.
 */

import { execFile, execFileSync, type ExecFileOptions, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';

export const SAFE_CONTAINER_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const SAFE_GATEWAY_MODE_RE = /^(local|remote|gateway)$/;
export const SAFE_CONTAINER_PATH_RE = /^\/[A-Za-z0-9._/@:+-]{1,512}$/;
export const SAFE_AGENT_BIN_RE = /^(hermes|zeroclaw|openclaw|picoclaw)$/;

export function isSafeContainerRef(ref: unknown): ref is string {
  return typeof ref === 'string' && SAFE_CONTAINER_REF_RE.test(ref);
}

export function assertSafeContainerRef(ref: unknown, label = 'container reference'): string {
  if (!isSafeContainerRef(ref)) {
    throw new Error(`Invalid ${label}.`);
  }
  return ref;
}

export function isSafeContainerPath(candidate: unknown): candidate is string {
  if (typeof candidate !== 'string') return false;
  if (!SAFE_CONTAINER_PATH_RE.test(candidate)) return false;
  if (candidate.split('/').includes('..')) return false;
  return true;
}

export function assertSafeGatewayMode(mode: unknown): string {
  const cleaned = typeof mode === 'string' ? mode.trim() : '';
  if (!SAFE_GATEWAY_MODE_RE.test(cleaned)) {
    throw new Error(`Unsupported gateway mode "${cleaned}".`);
  }
  return cleaned;
}

export function runDockerFileSync(
  args: string[],
  options: Omit<ExecFileSyncOptionsWithStringEncoding, 'encoding'> = {}
): string {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    ...options,
  });
}

export function runDockerFileAsync(
  args: string[],
  options: ExecFileOptions = {}
): Promise<{ stdout: string; stderr: string; error: Error | null }> {
  return new Promise((resolve) => {
    execFile('docker', args, { encoding: 'utf8', ...options }, (error, stdout, stderr) => {
      resolve({
        stdout: typeof stdout === 'string' ? stdout : stdout?.toString('utf8') || '',
        stderr: typeof stderr === 'string' ? stderr : stderr?.toString('utf8') || '',
        error: error || null,
      });
    });
  });
}

export function runGitFileSync(
  args: string[],
  options: Omit<ExecFileSyncOptionsWithStringEncoding, 'encoding'> = {}
): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    ...options,
  });
}
