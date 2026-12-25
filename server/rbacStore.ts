/**
 * Multi-tenant operator accounts and role-based access control (RBAC) store.
 * - Passwords hashed with scrypt + unique random 16-byte salt (timingSafeEqual verify)
 * - Sessions use opaque random bearer tokens stored strictly in server memory (no localStorage tokens)
 * - Supports first-run admin account claim when no operators exist and CLAWDOCK_ADMIN_PASSCODE is unset
 * - Supports tenants/workspaces and granular permissions across owner/admin/operator/viewer roles
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { resolveAuditDataDir } from './auditLog';
import { getRequestId, verifyTimingSafeToken } from './middleware';

export type OperatorRole = 'owner' | 'admin' | 'operator' | 'viewer';

export type Permission =
  | 'config:read'
  | 'config:write'
  | 'containers:exec'
  | 'vault:read'
  | 'vault:write'
  | 'playbooks:manage'
  | 'webhooks:manage'
  | 'backups:restore'
  | 'rbac:manage'
  | 'compliance:export';

export const ROLE_PERMISSIONS: Record<OperatorRole, Permission[]> = {
  owner: [
    'config:read',
    'config:write',
    'containers:exec',
    'vault:read',
    'vault:write',
    'playbooks:manage',
    'webhooks:manage',
    'backups:restore',
    'rbac:manage',
    'compliance:export',
  ],
  admin: [
    'config:read',
    'config:write',
    'containers:exec',
    'vault:read',
    'vault:write',
    'playbooks:manage',
    'webhooks:manage',
    'backups:restore',
    'rbac:manage',
    'compliance:export',
  ],
  operator: [
    'config:read',
    'config:write',
    'containers:exec',
    'playbooks:manage',
    'webhooks:manage',
    'compliance:export',
  ],
  viewer: ['config:read', 'compliance:export'],
};

export interface TenantWorkspace {
  id: string;
  name: string;
  slug: string;
  description: string;
  allowedAgents?: string[];
  createdAt: string;
}

interface StoredOperatorAccount {
  id: string;
  email: string;
  displayName: string;
  role: OperatorRole;
  tenantIds: string[];
  passwordSalt: string;
  passwordHash: string;
  active: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface PublicOperatorAccount {
  id: string;
  email: string;
  displayName: string;
  role: OperatorRole;
  tenantIds: string[];
  active: boolean;
  permissions: Permission[];
  createdAt: string;
  lastLoginAt: string | null;
}

interface RbacDiskData {
  schemaVersion: 1;
  tenants: TenantWorkspace[];
  operators: StoredOperatorAccount[];
}

export interface SessionRecord {
  tokenHash: string;
  operatorId: string;
  email: string;
  displayName: string;
  role: OperatorRole;
  tenantIds: string[];
  activeTenantId: string;
  createdAt: string;
  expiresAt: number;
}

const RBAC_FILE_NAME = 'operators.json';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TENANT_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;

function hashPassword(password: string, saltHex: string): string {
  return crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 32, { N: 16384, r: 8, p: 1 }).toString('hex');
}

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function defaultTenants(): TenantWorkspace[] {
  const now = new Date().toISOString();
  return [
    { id: 'default', name: 'Default Workspace', slug: 'default', description: 'Primary local orchestration fleet', createdAt: now },
    { id: 'production', name: 'Production', slug: 'production', description: 'Production agent workloads and guardrails', createdAt: now },
    { id: 'staging', name: 'Staging', slug: 'staging', description: 'Pre-production canary and validation cluster', createdAt: now },
  ];
}

export function createRbacStore(customDir?: string, env: NodeJS.ProcessEnv = process.env) {
  const dataDir = resolveAuditDataDir(customDir);
  const filePath = path.resolve(dataDir, RBAC_FILE_NAME);
  if (!filePath.startsWith(dataDir + path.sep)) {
    throw new Error('RBAC store path escaped target directory');
  }

  const sessions = new Map<string, SessionRecord>();

  const readDisk = (): RbacDiskData => {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf8');
        if (raw.trim()) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && Array.isArray(parsed.operators)) {
            return {
              schemaVersion: 1,
              tenants: Array.isArray(parsed.tenants) && parsed.tenants.length > 0 ? parsed.tenants : defaultTenants(),
              operators: parsed.operators,
            };
          }
        }
      }
    } catch {}
    return { schemaVersion: 1, tenants: defaultTenants(), operators: [] };
  };

  const writeDisk = (data: RbacDiskData): void => {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  };

  const toPublic = (op: StoredOperatorAccount): PublicOperatorAccount => ({
    id: op.id,
    email: op.email,
    displayName: op.displayName,
    role: op.role,
    tenantIds: op.tenantIds,
    active: op.active,
    permissions: ROLE_PERMISSIONS[op.role] || ROLE_PERMISSIONS.viewer,
    createdAt: op.createdAt,
    lastLoginAt: op.lastLoginAt,
  });

  const pruneExpiredSessions = () => {
    const now = Date.now();
    for (const [k, v] of sessions.entries()) {
      if (v.expiresAt <= now) sessions.delete(k);
    }
  };

  const issueSession = (op: StoredOperatorAccount | { id: string; email: string; displayName: string; role: OperatorRole; tenantIds: string[] }) => {
    pruneExpiredSessions();
    const rawToken = `cd_${crypto.randomBytes(24).toString('base64url')}`;
    const tokenHash = hashSessionToken(rawToken);
    const record: SessionRecord = {
      tokenHash,
      operatorId: op.id,
      email: op.email,
      displayName: op.displayName,
      role: op.role,
      tenantIds: op.tenantIds,
      activeTenantId: op.tenantIds[0] || 'default',
      createdAt: new Date().toISOString(),
      expiresAt: Date.now() + SESSION_TTL_MS,
    };
    sessions.set(tokenHash, record);
    return { token: rawToken, session: record };
  };

  const getSessionByToken = (rawToken: string): SessionRecord | null => {
    pruneExpiredSessions();
    const cleaned = String(rawToken || '').trim();
    if (!cleaned) return null;
    const tokenHash = hashSessionToken(cleaned);
    const record = sessions.get(tokenHash);
    if (!record || record.expiresAt <= Date.now()) {
      sessions.delete(tokenHash);
      return null;
    }
    return record;
  };

  const getSessionFromRequest = (req: Pick<Request, 'headers'>): SessionRecord | null => {
    const authHeader = String(req.headers.authorization || '').trim();
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) return null;
    return getSessionByToken(match[1]);
  };

  const isEnforced = (): boolean => {
    const envPasscode = String(env.CLAWDOCK_ADMIN_PASSCODE || '').trim();
    if (envPasscode) return true;
    const disk = readDisk();
    return disk.operators.some((o) => o.active);
  };

  const getStatus = (req?: Pick<Request, 'headers'>) => {
    const disk = readDisk();
    const envPasscodeConfigured = Boolean(String(env.CLAWDOCK_ADMIN_PASSCODE || '').trim());
    const claimed = disk.operators.length > 0;
    const session = req ? getSessionFromRequest(req) : null;
    return {
      needsBootstrap: !claimed && !envPasscodeConfigured,
      envPasscodeConfigured,
      enforced: claimed || envPasscodeConfigured,
      operatorCount: disk.operators.length,
      tenantCount: disk.tenants.length,
      activeSessionCount: sessions.size,
      session: session
        ? {
            operatorId: session.operatorId,
            email: session.email,
            displayName: session.displayName,
            role: session.role,
            tenantIds: session.tenantIds,
            activeTenantId: session.activeTenantId,
            permissions: ROLE_PERMISSIONS[session.role],
            expiresAt: new Date(session.expiresAt).toISOString(),
          }
        : null,
    };
  };

  const bootstrapAdmin = (input: { email: string; displayName?: string; password: string }) => {
    const disk = readDisk();
    const envPasscodeConfigured = Boolean(String(env.CLAWDOCK_ADMIN_PASSCODE || '').trim());
    if (envPasscodeConfigured) {
      return { ok: false as const, status: 409, error: 'CLAWDOCK_ADMIN_PASSCODE is configured; sign in with the admin passcode.' };
    }
    if (disk.operators.length > 0) {
      return { ok: false as const, status: 409, error: 'An admin operator has already been claimed. Please sign in.' };
    }
    const email = String(input.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      return { ok: false as const, status: 400, error: 'Enter a valid email address.' };
    }
    if (typeof input.password !== 'string' || input.password.length < 8) {
      return { ok: false as const, status: 400, error: 'Password must be at least 8 characters.' };
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const now = new Date().toISOString();
    const account: StoredOperatorAccount = {
      id: `op_${crypto.randomBytes(5).toString('hex')}`,
      email,
      displayName: String(input.displayName || email.split('@')[0]).trim().slice(0, 64),
      role: 'owner',
      tenantIds: disk.tenants.map((t) => t.id),
      passwordSalt: salt,
      passwordHash: hashPassword(input.password, salt),
      active: true,
      createdAt: now,
      lastLoginAt: now,
    };
    disk.operators.push(account);
    writeDisk(disk);
    const { token, session } = issueSession(account);
    return { ok: true as const, token, operator: toPublic(account), expiresAt: new Date(session.expiresAt).toISOString() };
  };

  const login = (input: { email?: string; password: string }) => {
    const password = typeof input.password === 'string' ? input.password : '';
    const envPasscode = String(env.CLAWDOCK_ADMIN_PASSCODE || '').trim();

    if (envPasscode && verifyTimingSafeToken(password, envPasscode)) {
      const disk = readDisk();
      const envAdmin = {
        id: 'env-admin',
        email: String(input.email || 'admin@local').trim().toLowerCase() || 'admin@local',
        displayName: 'Environment Admin',
        role: 'owner' as OperatorRole,
        tenantIds: disk.tenants.map((t) => t.id),
      };
      const { token, session } = issueSession(envAdmin);
      return {
        ok: true as const,
        token,
        operator: {
          ...envAdmin,
          active: true,
          permissions: ROLE_PERMISSIONS.owner,
          createdAt: new Date().toISOString(),
          lastLoginAt: new Date().toISOString(),
        },
        expiresAt: new Date(session.expiresAt).toISOString(),
      };
    }

    const email = String(input.email || '').trim().toLowerCase();
    const disk = readDisk();
    const account = disk.operators.find((o) => o.email === email && o.active);
    if (!account || !password) {
      return { ok: false as const, status: 401, error: 'Invalid credentials.' };
    }
    const expected = Buffer.from(account.passwordHash, 'hex');
    const actual = Buffer.from(hashPassword(password, account.passwordSalt), 'hex');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return { ok: false as const, status: 401, error: 'Invalid credentials.' };
    }
    account.lastLoginAt = new Date().toISOString();
    writeDisk(disk);
    const { token, session } = issueSession(account);
    return { ok: true as const, token, operator: toPublic(account), expiresAt: new Date(session.expiresAt).toISOString() };
  };

  const logout = (req: Pick<Request, 'headers'>) => {
    const session = getSessionFromRequest(req);
    if (session) {
      sessions.delete(session.tokenHash);
    }
  };

  const listOperators = () => readDisk().operators.map(toPublic);
  const listTenants = () => readDisk().tenants;

  const createOperator = (input: {
    email: string;
    displayName?: string;
    password: string;
    role: OperatorRole;
    tenantIds?: string[];
  }) => {
    const email = String(input.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return { ok: false as const, status: 400, error: 'Valid email is required.' };
    if (typeof input.password !== 'string' || input.password.length < 8) {
      return { ok: false as const, status: 400, error: 'Password must be at least 8 characters.' };
    }
    const role: OperatorRole = ['owner', 'admin', 'operator', 'viewer'].includes(input.role) ? input.role : 'viewer';
    const disk = readDisk();
    if (disk.operators.some((o) => o.email === email)) {
      return { ok: false as const, status: 409, error: 'An operator with this email already exists.' };
    }
    const validTenants = new Set(disk.tenants.map((t) => t.id));
    const tenantIds = Array.isArray(input.tenantIds) && input.tenantIds.length > 0
      ? input.tenantIds.filter((t) => validTenants.has(t))
      : ['default'];
    const salt = crypto.randomBytes(16).toString('hex');
    const created: StoredOperatorAccount = {
      id: `op_${crypto.randomBytes(5).toString('hex')}`,
      email,
      displayName: String(input.displayName || email.split('@')[0]).trim().slice(0, 64),
      role,
      tenantIds: tenantIds.length > 0 ? tenantIds : ['default'],
      passwordSalt: salt,
      passwordHash: hashPassword(input.password, salt),
      active: true,
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
    };
    disk.operators.push(created);
    writeDisk(disk);
    return { ok: true as const, operator: toPublic(created) };
  };

  const updateOperator = (id: string, patch: { role?: OperatorRole; tenantIds?: string[]; active?: boolean; displayName?: string }) => {
    const disk = readDisk();
    const account = disk.operators.find((o) => o.id === id);
    if (!account) return { ok: false as const, status: 404, error: 'Operator not found.' };
    if (patch.role && ['owner', 'admin', 'operator', 'viewer'].includes(patch.role)) {
      account.role = patch.role;
    }
    if (typeof patch.active === 'boolean') account.active = patch.active;
    if (typeof patch.displayName === 'string' && patch.displayName.trim()) {
      account.displayName = patch.displayName.trim().slice(0, 64);
    }
    if (Array.isArray(patch.tenantIds) && patch.tenantIds.length > 0) {
      const valid = new Set(disk.tenants.map((t) => t.id));
      const next = patch.tenantIds.filter((t) => valid.has(t));
      if (next.length > 0) account.tenantIds = next;
    }
    writeDisk(disk);
    return { ok: true as const, operator: toPublic(account) };
  };

  const deleteOperator = (id: string) => {
    const disk = readDisk();
    const target = disk.operators.find((o) => o.id === id);
    if (!target) return { ok: false as const, status: 404, error: 'Operator not found.' };
    const activeOwners = disk.operators.filter((o) => o.role === 'owner' && o.active && o.id !== id);
    if (target.role === 'owner' && activeOwners.length === 0) {
      return { ok: false as const, status: 400, error: 'Cannot delete the last active owner account.' };
    }
    disk.operators = disk.operators.filter((o) => o.id !== id);
    writeDisk(disk);
    for (const [k, v] of sessions.entries()) {
      if (v.operatorId === id) sessions.delete(k);
    }
    return { ok: true as const };
  };

  const createTenant = (input: { name: string; slug: string; description?: string; allowedAgents?: string[] }) => {
    const slug = String(input.slug || '').trim().toLowerCase();
    if (!TENANT_SLUG_RE.test(slug)) {
      return { ok: false as const, status: 400, error: 'Tenant slug must be 2-40 lowercase letters, numbers, or hyphens.' };
    }
    const name = String(input.name || '').trim().slice(0, 64);
    if (!name) return { ok: false as const, status: 400, error: 'Tenant name is required.' };
    const disk = readDisk();
    if (disk.tenants.some((t) => t.id === slug || t.slug === slug)) {
      return { ok: false as const, status: 409, error: 'Workspace slug already exists.' };
    }
    const allowedAgents = Array.isArray(input.allowedAgents)
      ? input.allowedAgents.map((a) => String(a || '').trim()).filter(Boolean).slice(0, 20)
      : undefined;
    const tenant: TenantWorkspace = {
      id: slug,
      name,
      slug,
      description: String(input.description || '').trim().slice(0, 200),
      ...(allowedAgents && allowedAgents.length > 0 ? { allowedAgents } : {}),
      createdAt: new Date().toISOString(),
    };
    disk.tenants.push(tenant);
    writeDisk(disk);
    return { ok: true as const, tenant };
  };

  const updateTenant = (id: string, patch: { name?: string; description?: string; allowedAgents?: string[] }) => {
    const cleanId = String(id || '').trim().toLowerCase();
    const disk = readDisk();
    const target = disk.tenants.find((t) => t.id === cleanId || t.slug === cleanId);
    if (!target) {
      return { ok: false as const, status: 404, error: `Workspace "${cleanId}" not found.` };
    }
    if (typeof patch.name === 'string' && patch.name.trim()) {
      target.name = patch.name.trim().slice(0, 64);
    }
    if (typeof patch.description === 'string') {
      target.description = patch.description.trim().slice(0, 200);
    }
    if (Array.isArray(patch.allowedAgents)) {
      const cleaned = patch.allowedAgents.map((a) => String(a || '').trim()).filter(Boolean).slice(0, 20);
      target.allowedAgents = cleaned.length > 0 ? cleaned : undefined;
    }
    writeDisk(disk);
    return { ok: true as const, tenant: target };
  };

  const getVisibleAgentsForTenant = (tenantId: string | undefined, allAgentIds: string[]): string[] => {
    const cleanId = String(tenantId || 'default').trim().toLowerCase();
    if (!cleanId || cleanId === 'all' || cleanId === 'default') return allAgentIds;
    const tenant = readDisk().tenants.find((t) => t.id === cleanId || t.slug === cleanId);
    if (!tenant || !Array.isArray(tenant.allowedAgents) || tenant.allowedAgents.length === 0) {
      return allAgentIds;
    }
    const allowed = new Set(tenant.allowedAgents.map((a) => a.toLowerCase()));
    return allAgentIds.filter((id) => allowed.has(id.toLowerCase()));
  };

  const hasPermission = (session: SessionRecord | null, permission: Permission): boolean => {
    if (!isEnforced()) return true;
    if (!session) return false;
    return ROLE_PERMISSIONS[session.role]?.includes(permission) ?? false;
  };

  const switchTenant = (req: Pick<Request, 'headers'>, tenantId: string) => {
    const session = getSessionFromRequest(req);
    if (!session) {
      return { ok: false as const, status: 401, error: 'Operator sign-in required.' };
    }
    const cleanId = String(tenantId || '').trim().toLowerCase();
    const tenants = listTenants();
    const target = tenants.find((t) => t.id === cleanId || t.slug === cleanId);
    if (!target) {
      return { ok: false as const, status: 404, error: `Workspace "${cleanId}" not found.` };
    }
    if (session.role !== 'owner' && session.role !== 'admin' && !session.tenantIds.includes(target.id)) {
      return { ok: false as const, status: 403, error: `Access to workspace "${target.name}" is restricted.` };
    }
    session.activeTenantId = target.id;
    return { ok: true as const, activeTenantId: target.id, tenant: target };
  };

  const resolveRequiredPermissionForPath = (reqPath: string, method: string): Permission | null => {
    const upper = method.toUpperCase();
    if (upper === 'GET' && reqPath === '/api/everos/toml-config') {
      return 'config:write';
    }
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(upper)) return null;
    if (
      reqPath === '/api/rbac/bootstrap' ||
      reqPath === '/api/rbac/login' ||
      reqPath === '/api/rbac/logout' ||
      reqPath === '/api/rbac/tenant' ||
      reqPath === '/api/rbac/password' ||
      reqPath === '/api/vault/unlock' ||
      reqPath === '/api/vault/lock' ||
      reqPath === '/api/health'
    ) {
      return null;
    }
    if (reqPath.startsWith('/api/vault/')) {
      return reqPath.endsWith('/reveal') ? 'vault:read' : 'vault:write';
    }
    if (reqPath.startsWith('/api/rbac/')) return 'rbac:manage';
    if (reqPath.startsWith('/api/backups')) return 'backups:restore';
    if (reqPath.startsWith('/api/playbooks')) return 'playbooks:manage';
    if (reqPath.startsWith('/api/webhooks')) return 'webhooks:manage';
    if (reqPath.startsWith('/api/compliance')) return 'compliance:export';
    if (
      reqPath.startsWith('/api/docker') ||
      reqPath === '/api/everos/restart' ||
      /^\/api\/agents\/[^/]+\/(start|stop|restart|exec|install)$/.test(reqPath) ||
      reqPath === '/api/agents/restart-all'
    ) {
      return 'containers:exec';
    }
    if (
      reqPath.startsWith('/api/save-config') ||
      reqPath.startsWith('/api/configs') ||
      reqPath.startsWith('/api/agents') ||
      reqPath.startsWith('/api/env-files') ||
      reqPath.startsWith('/api/mcp') ||
      reqPath.startsWith('/api/skills') ||
      reqPath.startsWith('/api/presets') ||
      reqPath.startsWith('/api/gateway') ||
      reqPath.startsWith('/api/everos') ||
      reqPath.startsWith('/api/memory-backend') ||
      reqPath.startsWith('/api/discord') ||
      reqPath.startsWith('/api/pipelines') ||
      reqPath.startsWith('/api/federation') ||
      reqPath.startsWith('/api/persistence') ||
      reqPath.startsWith('/api/updates') ||
      reqPath.startsWith('/api/audit-logs') ||
      reqPath.startsWith('/api/openclaw') ||
      reqPath.startsWith('/api/zeroclaw') ||
      reqPath.startsWith('/api/hermes') ||
      reqPath.startsWith('/api/picoclaw')
    ) {
      return 'config:write';
    }
    return null;
  };

  const enforceApiMutationRbac = (options?: {
    onRejected?: (info: { req: Request; status: number; permission: Permission; requestId: string }) => void;
  }): RequestHandler => {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!req.path.startsWith('/api/') || !isEnforced()) {
        next();
        return;
      }
      const perm = resolveRequiredPermissionForPath(req.path, req.method);
      if (!perm) {
        next();
        return;
      }
      const session = getSessionFromRequest(req);
      const requestId = getRequestId(req);
      if (!session) {
        res.setHeader('Cache-Control', 'no-store');
        options?.onRejected?.({ req, status: 401, permission: perm, requestId });
        res.status(401).json({
          error: `Operator sign-in required (${perm}).`,
          code: 'AUTH_REQUIRED',
          permission: perm,
          requestId,
        });
        return;
      }
      if (!hasPermission(session, perm)) {
        options?.onRejected?.({ req, status: 403, permission: perm, requestId });
        res.status(403).json({
          error: `Role "${session.role}" lacks required permission "${perm}".`,
          code: 'FORBIDDEN',
          permission: perm,
          requestId,
        });
        return;
      }
      (req as Request & { operatorSession?: SessionRecord }).operatorSession = session;
      next();
    };
  };

  const getOperatorActorLabel = (req: Pick<Request, 'headers'> & { ip?: string; socket?: { remoteAddress?: string } }): string => {
    const sess = getSessionFromRequest(req);
    if (sess) return `${sess.email} (${sess.role})`;
    return String(req.ip || req.socket?.remoteAddress || 'unknown');
  };

  const requirePermission = (permission: Permission): RequestHandler => {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!isEnforced()) {
        next();
        return;
      }
      const session = getSessionFromRequest(req);
      if (!session) {
        res.setHeader('Cache-Control', 'no-store');
        res.status(401).json({
          error: 'Operator sign-in required.',
          code: 'AUTH_REQUIRED',
          permission,
          requestId: getRequestId(req),
        });
        return;
      }
      if (!hasPermission(session, permission)) {
        res.status(403).json({
          error: `Role "${session.role}" lacks required permission "${permission}".`,
          code: 'FORBIDDEN',
          permission,
          requestId: getRequestId(req),
        });
        return;
      }
      (req as Request & { operatorSession?: SessionRecord }).operatorSession = session;
      next();
    };
  };

  const changePassword = (
    req: Pick<Request, 'headers'>,
    input: { currentPassword: string; newPassword: string }
  ) => {
    const session = getSessionFromRequest(req);
    if (!session) {
      return { ok: false as const, status: 401, error: 'Operator sign-in required.' };
    }
    if (session.operatorId === 'env-admin') {
      return {
        ok: false as const,
        status: 400,
        error: 'Environment passcode accounts are controlled via CLAWDOCK_ADMIN_PASSCODE.',
      };
    }
    const newPassword = typeof input.newPassword === 'string' ? input.newPassword : '';
    const currentPassword = typeof input.currentPassword === 'string' ? input.currentPassword : '';
    if (newPassword.length < 8) {
      return { ok: false as const, status: 400, error: 'New password must be at least 8 characters.' };
    }
    const disk = readDisk();
    const account = disk.operators.find((o) => o.id === session.operatorId && o.active);
    if (!account) {
      return { ok: false as const, status: 404, error: 'Operator account not found.' };
    }
    const expected = Buffer.from(account.passwordHash, 'hex');
    const actual = Buffer.from(hashPassword(currentPassword, account.passwordSalt), 'hex');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return { ok: false as const, status: 401, error: 'Current password is incorrect.' };
    }
    const nextSalt = crypto.randomBytes(16).toString('hex');
    account.passwordSalt = nextSalt;
    account.passwordHash = hashPassword(newPassword, nextSalt);
    writeDisk(disk);
    // Revoke other active sessions for this operator while preserving the current session
    let revokedCount = 0;
    for (const [k, v] of sessions.entries()) {
      if (v.operatorId === account.id && k !== session.tokenHash) {
        sessions.delete(k);
        revokedCount += 1;
      }
    }
    return { ok: true as const, revokedOtherSessions: revokedCount };
  };

  const listSessions = (req: Pick<Request, 'headers'>) => {
    pruneExpiredSessions();
    const current = getSessionFromRequest(req);
    const canViewAll = Boolean(current && (current.role === 'owner' || current.role === 'admin'));
    const out: Array<{
      id: string;
      operatorId: string;
      email: string;
      displayName: string;
      role: OperatorRole;
      activeTenantId: string;
      createdAt: string;
      expiresAt: string;
      isCurrent: boolean;
    }> = [];
    for (const [hash, s] of sessions.entries()) {
      if (!canViewAll && current && s.operatorId !== current.operatorId) continue;
      if (!current && isEnforced()) continue;
      out.push({
        id: hash.slice(0, 12),
        operatorId: s.operatorId,
        email: s.email,
        displayName: s.displayName,
        role: s.role,
        activeTenantId: s.activeTenantId,
        createdAt: s.createdAt,
        expiresAt: new Date(s.expiresAt).toISOString(),
        isCurrent: Boolean(current && hash === current.tokenHash),
      });
    }
    return out;
  };

  const revokeSession = (req: Pick<Request, 'headers'>, sessionPrefix: string) => {
    pruneExpiredSessions();
    const current = getSessionFromRequest(req);
    if (!current && isEnforced()) {
      return { ok: false as const, status: 401, error: 'Operator sign-in required.' };
    }
    const clean = String(sessionPrefix || '').trim();
    if (!clean) return { ok: false as const, status: 400, error: 'Session ID is required.' };
    for (const [hash, s] of sessions.entries()) {
      if (!hash.startsWith(clean)) continue;
      const isOwnerOrAdmin = current && (current.role === 'owner' || current.role === 'admin');
      if (current && !isOwnerOrAdmin && s.operatorId !== current.operatorId) {
        return { ok: false as const, status: 403, error: 'Cannot revoke another operator session.' };
      }
      sessions.delete(hash);
      return { ok: true as const, revokedSelf: Boolean(current && hash === current.tokenHash) };
    }
    return { ok: false as const, status: 404, error: 'Active session not found.' };
  };

  return {
    filePath,
    getStatus,
    isEnforced,
    bootstrapAdmin,
    login,
    logout,
    changePassword,
    listSessions,
    revokeSession,
    getSessionByToken,
    getSessionFromRequest,
    switchTenant,
    listOperators,
    listTenants,
    createOperator,
    updateOperator,
    deleteOperator,
    createTenant,
    updateTenant,
    getVisibleAgentsForTenant,
    hasPermission,
    requirePermission,
    resolveRequiredPermissionForPath,
    enforceApiMutationRbac,
    getOperatorActorLabel,
  };
}

export const defaultRbacStore = createRbacStore();
