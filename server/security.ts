/**
 * Shared network-boundary and CORS validation helpers for the Express backend.
 * Keeps localhost, Docker bridge service names, and RFC1918 LAN LLM servers reachable
 * while blocking cloud metadata endpoints, link-local ranges, embedded credentials,
 * and non-HTTP(S) schemes across initial requests and redirect hops.
 */

import net from 'node:net';

export interface ParsedCorsConfig {
  allowAll: boolean;
  origins: string[];
}

export type ProxyUrlValidationResult =
  | { ok: true; url: URL }
  | { ok: false; error: string };

const BLOCKED_METADATA_HOSTS = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'metadata.tencentyun.com',
  'metadata.packet.net',
  'metadata.platformequinix.com',
  'instance-data',
  'instance-data.ec2.internal',
]);

const SENSITIVE_REDIRECT_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'cookie',
]);

export function parseCorsOrigins(raw: string | undefined = process.env.CORS_ALLOWED_ORIGINS): ParsedCorsConfig {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed || trimmed === '*') {
    return { allowAll: true, origins: [] };
  }

  const origins: string[] = [];
  const seen = new Set<string>();
  for (const part of trimmed.split(',')) {
    const candidate = part.trim();
    if (!candidate) continue;
    if (candidate === '*') {
      return { allowAll: true, origins: [] };
    }
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (parsed.username || parsed.password) continue;
      const normalized = parsed.origin.replace(/\/+$/, '');
      if (!seen.has(normalized)) {
        seen.add(normalized);
        origins.push(normalized);
      }
    } catch {
      // Skip malformed entries rather than throwing on boot
    }
  }

  if (origins.length === 0) {
    return { allowAll: true, origins: [] };
  }
  return { allowAll: false, origins };
}

function isBlockedIpv4Tuple(a: number, b: number, c: number, d: number): boolean {
  // Unspecified / "this host" 0.0.0.0/8
  if (a === 0) return true;
  // Link-local & AWS/GCP/Azure/ECS IMDS 169.254.0.0/16
  if (a === 169 && b === 254) return true;
  // Alibaba Cloud metadata 100.100.100.200
  if (a === 100 && b === 100 && c === 100 && d === 200) return true;
  // Oracle Cloud metadata 192.0.0.192
  if (a === 192 && b === 0 && c === 0 && d === 192) return true;
  return false;
}

function parseDottedIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const val = Number(part);
    if (!Number.isInteger(val) || val < 0 || val > 255) return null;
    nums.push(val);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function parseSingleOrObfuscatedIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length < 1 || parts.length > 4) return null;
  const values: number[] = [];
  for (const part of parts) {
    if (!part) return null;
    let parsed: number;
    if (/^0x[0-9a-f]+$/i.test(part)) {
      parsed = Number.parseInt(part.slice(2), 16);
    } else if (/^0[0-7]+$/.test(part)) {
      parsed = Number.parseInt(part, 8);
    } else if (/^\d+$/.test(part)) {
      parsed = Number.parseInt(part, 10);
    } else {
      return null;
    }
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    values.push(parsed);
  }
  if (values.length === 1) {
    const n = values[0];
    if (n > 0xffffffff) return null;
    return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  }
  if (values.length === 2) {
    const [a, rest] = values;
    if (a > 0xff || rest > 0xffffff) return null;
    return [a, (rest >>> 16) & 0xff, (rest >>> 8) & 0xff, rest & 0xff];
  }
  if (values.length === 3) {
    const [a, b, rest] = values;
    if (a > 0xff || b > 0xff || rest > 0xffff) return null;
    return [a, b, (rest >>> 8) & 0xff, rest & 0xff];
  }
  const [a, b, c, d] = values;
  if (a > 0xff || b > 0xff || c > 0xff || d > 0xff) return null;
  return [a, b, c, d];
}

function expandIpv6(raw: string): number[] | null {
  // Strip optional IPv6 zone identifier (%eth0 / %25eth0)
  const zoneIdx = raw.indexOf('%');
  const cleaned = (zoneIdx >= 0 ? raw.slice(0, zoneIdx) : raw).toLowerCase();
  if (!cleaned) return null;

  let working = cleaned;
  // Convert trailing embedded dotted IPv4 (e.g. ::ffff:169.254.169.254) into two 16-bit groups
  if (working.includes('.')) {
    const lastColon = working.lastIndexOf(':');
    if (lastColon < 0) return null;
    const v4 = parseDottedIpv4(working.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleParts = working.split('::');
  if (doubleParts.length > 2) return null;

  const left = doubleParts[0] ? doubleParts[0].split(':') : [];
  const right = doubleParts.length === 2 && doubleParts[1] ? doubleParts[1].split(':') : [];
  const missing = doubleParts.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (doubleParts.length === 1 && left.length !== 8)) return null;

  const groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (groups.length !== 8) return null;

  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(Number.parseInt(g, 16));
  }
  return out;
}

function isBlockedIpv6(host: string): boolean {
  const groups = expandIpv6(host);
  if (!groups) return true;

  // Unspecified ::
  if (groups.every((g) => g === 0)) return true;

  // Link-local fe80::/10 (fe80..febf)
  if ((groups[0] & 0xffc0) === 0xfe80) return true;

  // AWS EC2 IPv6 IMDS fd00:ec2::254
  if (
    groups[0] === 0xfd00 &&
    groups[1] === 0x0ec2 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    groups[6] === 0 &&
    groups[7] === 0x0254
  ) {
    return true;
  }

  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d), or IPv4-translated (::ffff:0:a.b.c.d)
  const isV4Mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  const isV4Compat =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    (groups[6] !== 0 || groups[7] > 1);
  const isV4Translated =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0xffff &&
    groups[5] === 0;
  // NAT64 well-known prefix 64:ff9b::/96
  const isNat64 =
    groups[0] === 0x0064 &&
    groups[1] === 0xff9b &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0;

  if (isV4Mapped || isV4Compat || isV4Translated || isNat64) {
    const a = (groups[6] >>> 8) & 0xff;
    const b = groups[6] & 0xff;
    const c = (groups[7] >>> 8) & 0xff;
    const d = groups[7] & 0xff;
    return isBlockedIpv4Tuple(a, b, c, d);
  }

  return false;
}

export function validateProxyTargetUrl(rawUrl: string): ProxyUrlValidationResult {
  if (typeof rawUrl !== 'string') {
    return { ok: false, error: 'Target URL must be a string.' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 4096) {
    return { ok: false, error: 'Target URL is empty or exceeds maximum length.' };
  }
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    return { ok: false, error: 'Target URL must not contain whitespace or control characters.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid target URL format.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTP and HTTPS target URLs are allowed.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Target URLs must not contain embedded credentials.' };
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!rawHost) {
    return { ok: false, error: 'Target URL must specify a hostname.' };
  }

  if (BLOCKED_METADATA_HOSTS.has(rawHost)) {
    return { ok: false, error: 'Requests to cloud metadata endpoints are blocked.' };
  }

  // Reject bracketed IPv6 if blocked
  if (rawHost.startsWith('[') && rawHost.endsWith(']')) {
    const unwrapped = rawHost.slice(1, -1);
    if (isBlockedIpv6(unwrapped)) {
      return { ok: false, error: 'Requests to link-local, unspecified, or metadata IP addresses are blocked.' };
    }
    return { ok: true, url: parsed };
  }

  if (rawHost.includes(':') || net.isIPv6(rawHost)) {
    if (isBlockedIpv6(rawHost)) {
      return { ok: false, error: 'Requests to link-local, unspecified, or metadata IP addresses are blocked.' };
    }
    return { ok: true, url: parsed };
  }

  // Check dotted and obfuscated IPv4 literals
  const v4 = parseDottedIpv4(rawHost) || parseSingleOrObfuscatedIpv4(rawHost);
  if (v4) {
    if (isBlockedIpv4Tuple(v4[0], v4[1], v4[2], v4[3])) {
      return { ok: false, error: 'Requests to link-local, unspecified, or metadata IP addresses are blocked.' };
    }
    return { ok: true, url: parsed };
  }

  return { ok: true, url: parsed };
}

function stripSensitiveHeaders(headers: Record<string, string>): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!SENSITIVE_REDIRECT_HEADERS.has(key.toLowerCase())) {
      next[key] = value;
    }
  }
  return next;
}

export async function fetchWithSafeRedirects(
  rawUrl: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  } = {},
  maxRedirects = 3
): Promise<Response> {
  let currentCheck = validateProxyTargetUrl(rawUrl);
  if ('error' in currentCheck) {
    throw new Error(currentCheck.error);
  }
  let currentUrl = currentCheck.url;
  let currentMethod = (init.method || 'GET').toUpperCase();
  let currentHeaders: Record<string, string> = { ...(init.headers || {}) };
  let currentBody = init.body;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const response = await fetch(currentUrl.toString(), {
      method: currentMethod,
      headers: currentHeaders,
      body: currentMethod !== 'GET' && currentMethod !== 'HEAD' ? currentBody : undefined,
      signal: init.signal,
      redirect: 'manual',
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return response;
      }
      if (hop === maxRedirects) {
        throw new Error('Upstream server exceeded maximum redirect count.');
      }
      let nextRaw: string;
      try {
        nextRaw = new URL(location, currentUrl).toString();
      } catch {
        throw new Error('Upstream server returned an invalid redirect URL.');
      }
      const nextCheck = validateProxyTargetUrl(nextRaw);
      if ('error' in nextCheck) {
        throw new Error(`Redirect blocked: ${nextCheck.error}`);
      }
      if (nextCheck.url.origin !== currentUrl.origin) {
        currentHeaders = stripSensitiveHeaders(currentHeaders);
      }
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && currentMethod === 'POST')
      ) {
        currentMethod = 'GET';
        currentBody = undefined;
      }
      currentUrl = nextCheck.url;
      continue;
    }

    return response;
  }

  throw new Error('Upstream server exceeded maximum redirect count.');
}
