/**
 * Shared trusted-client CIDR and same-origin guard mirroring python_backend/hermes_config.py.
 */

import net from 'node:net';
import type { Request, RequestHandler } from 'express';

export interface TrustedClientCheckResult {
  ok: true;
}

export interface TrustedClientCheckFailure {
  ok: false;
  status: 403 | 503;
  error: string;
}

function normalizePeerIp(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  // Strip IPv4-mapped IPv6 prefix (::ffff:127.0.0.1 -> 127.0.0.1)
  if (trimmed.toLowerCase().startsWith('::ffff:')) {
    const candidate = trimmed.slice(7);
    if (net.isIPv4(candidate)) return candidate;
  }
  return trimmed;
}

function parseCidrBlockList(rawCidrs: string): net.BlockList | null {
  const blockList = new net.BlockList();
  const entries = rawCidrs
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0) return null;

  for (const entry of entries) {
    const slashIdx = entry.indexOf('/');
    const addr = slashIdx >= 0 ? entry.slice(0, slashIdx).trim() : entry;
    const ipType = net.isIP(addr);
    if (ipType === 0) return null;
    const family = ipType === 6 ? 'ipv6' : 'ipv4';
    const maxPrefix = ipType === 6 ? 128 : 32;
    let prefix = maxPrefix;
    if (slashIdx >= 0) {
      const rawPrefix = entry.slice(slashIdx + 1).trim();
      if (!/^\d+$/.test(rawPrefix)) return null;
      prefix = Number.parseInt(rawPrefix, 10);
      if (prefix < 0 || prefix > maxPrefix) return null;
    }
    try {
      blockList.addSubnet(addr, prefix, family);
    } catch {
      return null;
    }
  }
  return blockList;
}

export function checkTrustedClientAccess(
  req: Pick<Request, 'headers' | 'socket' | 'ip' | 'protocol'>,
  featureLabel = 'EverOS TOML config'
): TrustedClientCheckResult | TrustedClientCheckFailure {
  const rawCidrs = (process.env.CLAWDOCK_HERMES_CLIENT_CIDRS || '').trim();
  if (!rawCidrs) {
    return {
      ok: false,
      status: 503,
      error: `${featureLabel} access is disabled; configure CLAWDOCK_HERMES_CLIENT_CIDRS.`,
    };
  }

  const blockList = parseCidrBlockList(rawCidrs);
  if (!blockList) {
    return {
      ok: false,
      status: 503,
      error: `Invalid client network configuration for ${featureLabel}.`,
    };
  }

  const rawPeer = req.socket?.remoteAddress || req.ip || '';
  const peer = normalizePeerIp(rawPeer);
  const ipType = net.isIP(peer);
  if (ipType === 0 || !blockList.check(peer, ipType === 6 ? 'ipv6' : 'ipv4')) {
    return {
      ok: false,
      status: 403,
      error: `Client is not allowed to access ${featureLabel}.`,
    };
  }

  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (secFetchSite === 'cross-site') {
    return {
      ok: false,
      status: 403,
      error: `Cross-origin ${featureLabel} requests are not allowed.`,
    };
  }

  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim()) {
    try {
      const parsed = new URL(origin);
      const hostHeader = String(req.headers.host || '').toLowerCase();
      const proto = `${req.protocol || 'http'}:`;
      const allowed =
        parsed.protocol === proto &&
        parsed.host.toLowerCase() === hostHeader &&
        (parsed.pathname === '' || parsed.pathname === '/') &&
        !parsed.search &&
        !parsed.hash;
      if (!allowed) {
        return {
          ok: false,
          status: 403,
          error: `Cross-origin ${featureLabel} requests are not allowed.`,
        };
      }
    } catch {
      return {
        ok: false,
        status: 403,
        error: `Cross-origin ${featureLabel} requests are not allowed.`,
      };
    }
  }

  return { ok: true };
}

export function requireTrustedClient(featureLabel = 'EverOS TOML config'): RequestHandler {
  return (req, res, next) => {
    const check = checkTrustedClientAccess(req, featureLabel);
    if (!check.ok && 'error' in check) {
      res.status(check.status).json({ success: false, error: check.error });
      return;
    }
    next();
  };
}
