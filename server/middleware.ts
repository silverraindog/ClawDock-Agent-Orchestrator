/**
 * Standard security headers, request correlation IDs, lightweight in-memory
 * rate limiting, and secret redaction helpers for the Express backend.
 */

import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SENSITIVE_KEY_RE =
  /(token|secret|apikey|api_key|password|passphrase|routing_key|vaultSecret|authorization|proxy-authorization|auth_token|private_key|cookie|set-cookie)/i;
const WEBHOOK_KEY_RE = /webhook_?url/i;
const WEBHOOK_SECRET_URL_RE = /\/api\/webhooks\//i;

const SECRET_VALUE_PATTERNS: Array<[RegExp, string]> = [
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]'],
  [/\b(sk-(?:ant-|or-|proj-)?)[A-Za-z0-9_-]{12,}/g, '$1[REDACTED]'],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]'],
  [/\b(gh[pousr]_)[A-Za-z0-9_]{16,}/g, '$1[REDACTED]'],
  [/\b(xox[baprs]-)[A-Za-z0-9-]{12,}/g, '$1[REDACTED]'],
  [/\b(gsk_)[A-Za-z0-9]{16,}/g, '$1[REDACTED]'],
  [/\b[MN][A-Za-z\d_-]{20,}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{25,}\b/g, '[REDACTED]'],
  [/\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/g, '[REDACTED]'],
  [/([?&](?:key|api_key|apikey|token|access_token|secret)=)[^&\s]+/gi, '$1[REDACTED]'],
];

const DEFAULT_EXEMPT_PATHS = new Set([
  '/api/health',
  '/api/docker/status',
  '/api/docker/status/',
  '/api/diagnostics/request-logs',
  '/api/diagnostics/logs',
]);

const PROXY_RATE_LIMIT_PATHS = new Set([
  '/api/proxy/llm',
  '/api/test-connection',
  '/api/test-conn-v2',
  '/api/benchmark',
  '/api/updates/check',
]);

export interface RateLimitConfig {
  windowMs: number;
  maxRequests: number;
  proxyMaxRequests: number;
}

export function resolveRequestId(inbound: unknown): string {
  if (typeof inbound === 'string') {
    const trimmed = inbound.trim();
    if (REQUEST_ID_RE.test(trimmed)) {
      return trimmed;
    }
  }
  return crypto.randomUUID();
}

export function getRequestId(req: Request): string {
  const existing = (req as Request & { requestId?: string }).requestId;
  return typeof existing === 'string' && existing ? existing : 'unknown';
}

export function attachRequestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const requestId = resolveRequestId(req.headers['x-request-id']);
  (req as Request & { requestId?: string }).requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}

export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (req.secure || forwardedProto === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.min(parsed, max);
}

export function parseRateLimitConfig(env: NodeJS.ProcessEnv = process.env): RateLimitConfig {
  return {
    windowMs: parsePositiveInt(env.RATE_LIMIT_WINDOW_MS, 60_000, 1_000, 3_600_000),
    maxRequests: parsePositiveInt(env.RATE_LIMIT_MAX_REQUESTS, 600, 10, 100_000),
    proxyMaxRequests: parsePositiveInt(env.RATE_LIMIT_PROXY_MAX_REQUESTS, 120, 5, 10_000),
  };
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

export interface RateLimiterInstance {
  middleware: RequestHandler;
  reset: () => void;
  stop: () => void;
}

export function createApiRateLimiter(overrides: Partial<RateLimitConfig> = {}): RateLimiterInstance {
  const base = parseRateLimitConfig();
  const config: RateLimitConfig = {
    windowMs: overrides.windowMs ?? base.windowMs,
    maxRequests: overrides.maxRequests ?? base.maxRequests,
    proxyMaxRequests: overrides.proxyMaxRequests ?? base.proxyMaxRequests,
  };

  const buckets = new Map<string, BucketEntry>();
  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets.entries()) {
      if (entry.resetAt <= now) {
        buckets.delete(key);
      }
    }
  }, Math.max(config.windowMs, 30_000));
  if (typeof sweepTimer.unref === 'function') {
    sweepTimer.unref();
  }

  const middleware: RequestHandler = (req, res, next) => {
    if (req.method === 'OPTIONS' || !req.path.startsWith('/api/')) {
      next();
      return;
    }
    if (DEFAULT_EXEMPT_PATHS.has(req.path)) {
      next();
      return;
    }

    const isProxy = PROXY_RATE_LIMIT_PATHS.has(req.path);
    const limit = isProxy ? config.proxyMaxRequests : config.maxRequests;
    const scope = isProxy ? 'proxy' : 'api';
    const clientIp = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 128);
    const bucketKey = `${scope}:${clientIp}`;
    const now = Date.now();

    let entry = buckets.get(bucketKey);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + config.windowMs };
      buckets.set(bucketKey, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, limit - entry.count);
    const resetEpochSeconds = Math.ceil(entry.resetAt / 1000);

    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(resetEpochSeconds));

    if (entry.count > limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: 'Too many requests. Please wait briefly before retrying.',
        retryAfterSeconds,
        requestId: getRequestId(req),
      });
      return;
    }

    next();
  };

  return {
    middleware,
    reset: () => buckets.clear(),
    stop: () => clearInterval(sweepTimer),
  };
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function resolveConfiguredApiToken(env: NodeJS.ProcessEnv = process.env): string {
  return String(env.CLAWDOCK_API_TOKEN || '').trim();
}

export function isApiTokenGuardEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveConfiguredApiToken(env).length > 0;
}

export function verifyTimingSafeToken(candidate: string, expected: string): boolean {
  if (!candidate || !expected) return false;
  const candidateDigest = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(candidateDigest, expectedDigest);
}

export function extractClientApiToken(req: Pick<Request, 'headers'>): string {
  const directHeader = req.headers['x-clawdock-token'];
  if (typeof directHeader === 'string' && directHeader.trim()) {
    return directHeader.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match && match[1].trim()) {
      return match[1].trim();
    }
  }
  return '';
}

export interface TokenGuardOptions {
  env?: NodeJS.ProcessEnv;
  onRejected?: (info: { req: Request; requestId: string; status: number }) => void;
}

export function createTokenGuardMiddleware(options: TokenGuardOptions = {}): RequestHandler {
  const envSource = options.env || process.env;
  return (req, res, next) => {
    const configured = resolveConfiguredApiToken(envSource);
    if (!configured) {
      next();
      return;
    }
    if (!req.path.startsWith('/api/') || !MUTATING_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }
    const candidate = extractClientApiToken(req);
    if (verifyTimingSafeToken(candidate, configured)) {
      next();
      return;
    }
    const requestId = getRequestId(req);
    if (options.onRejected) {
      try {
        options.onRejected({ req, requestId, status: 401 });
      } catch {}
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(401).json({
      error: 'Valid CLAWDOCK_API_TOKEN required for mutating requests.',
      code: 'API_TOKEN_REQUIRED',
      requestId,
    });
  };
}

export function redactSensitiveString(input: string): string {
  let out = input;
  for (const [pattern, replacement] of SECRET_VALUE_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 16 || value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSensitiveString(value);
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1));
  }
  if (typeof value !== 'object') return value;

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (UNSAFE_KEYS.has(key)) continue;
    if (typeof entry === 'string') {
      const trimmed = entry.trim();
      const isEnvRef = trimmed.startsWith('env:') || (trimmed.startsWith('${') && trimmed.endsWith('}'));
      if (
        !isEnvRef &&
        trimmed &&
        (SENSITIVE_KEY_RE.test(key) || (WEBHOOK_KEY_RE.test(key) && WEBHOOK_SECRET_URL_RE.test(trimmed)))
      ) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSensitiveString(entry);
      }
    } else if (Array.isArray(entry) && SENSITIVE_KEY_RE.test(key)) {
      out[key] = entry.length > 0 ? ['[REDACTED]'] : [];
    } else {
      out[key] = redactSensitiveData(entry, depth + 1);
    }
  }
  return out;
}
