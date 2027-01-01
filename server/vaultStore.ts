/**
 * Encrypted persistent vault for API keys, webhook routing keys, and SSH/cluster tokens.
 * Uses AES-256-GCM with per-entry random 12-byte IV and scrypt key derivation.
 * Key source priority:
 *   1. process.env.CLAWDOCK_VAULT_KEY (deployment secret manager override)
 *   2. Operator passphrase verified against a salted scrypt hash (held in memory while unlocked)
 * Plaintext secret values are never persisted to disk and never returned in list endpoints.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAuditDataDir } from './auditLog';

export type VaultSecretCategory = 'llm' | 'webhook' | 'channel' | 'ssh' | 'kubernetes' | 'mcp' | 'custom';

interface EncryptedPayload {
  iv: string;
  tag: string;
  ciphertext: string;
}

interface StoredSecretVersion {
  version: number;
  createdAt: string;
  preview: string;
  payload: EncryptedPayload;
}

export interface StoredVaultSecret {
  id: string;
  name: string;
  category: VaultSecretCategory;
  description: string;
  tenantId: string;
  agentScopes: string[];
  currentVersion: number;
  preview: string;
  createdAt: string;
  updatedAt: string;
  lastRotatedAt: string;
  versions: StoredSecretVersion[];
}

export interface PublicVaultSecret {
  id: string;
  name: string;
  category: VaultSecretCategory;
  description: string;
  tenantId: string;
  agentScopes: string[];
  currentVersion: number;
  preview: string;
  createdAt: string;
  updatedAt: string;
  lastRotatedAt: string;
  versionCount: number;
}

interface VaultDiskFile {
  schemaVersion: 1;
  salt: string;
  verifierHash?: string;
  initializedAt: string;
  updatedAt: string;
  secrets: StoredVaultSecret[];
}

const VAULT_FILE_NAME = 'vault.enc.json';
const SECRET_NAME_RE = /^[A-Za-z][A-Za-z0-9_.-]{1,63}$/;
const ALLOWED_CATEGORIES = new Set<VaultSecretCategory>([
  'llm',
  'webhook',
  'channel',
  'ssh',
  'kubernetes',
  'mcp',
  'custom',
]);

function deriveKey(passphrase: string, saltHex: string): Buffer {
  return crypto.scryptSync(passphrase, Buffer.from(saltHex, 'hex'), 32, { N: 16384, r: 8, p: 1 });
}

function hashVerifier(passphrase: string, saltHex: string): string {
  const derived = crypto.scryptSync(`verifier:${passphrase}`, Buffer.from(saltHex, 'hex'), 32, { N: 16384, r: 8, p: 1 });
  return derived.toString('hex');
}

function encryptValue(plaintext: string, key: Buffer): EncryptedPayload {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

function decryptValue(payload: EncryptedPayload, key: Buffer): string {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function buildSecretPreview(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 6) {
    return '••••••';
  }
  const prefix = trimmed.slice(0, Math.min(3, Math.floor(trimmed.length / 4)));
  const suffix = trimmed.slice(-4);
  return `${prefix}••••${suffix}`;
}

export function createVaultStore(customDir?: string, env: NodeJS.ProcessEnv = process.env) {
  const dataDir = resolveAuditDataDir(customDir);
  const filePath = path.resolve(dataDir, VAULT_FILE_NAME);
  if (!filePath.startsWith(dataDir + path.sep)) {
    throw new Error('Vault file path escaped target directory');
  }

  let unlockedKey: Buffer | null = null;
  let unlockedSource: 'env' | 'passphrase' | null = null;

  const ensureDir = () => {
    fs.mkdirSync(dataDir, { recursive: true });
  };

  const readDisk = (): VaultDiskFile | null => {
    try {
      if (!fs.existsSync(filePath)) return null;
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw.trim()) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && typeof parsed.salt === 'string' && Array.isArray(parsed.secrets)) {
        return parsed as VaultDiskFile;
      }
      return null;
    } catch {
      return null;
    }
  };

  const writeDisk = (data: VaultDiskFile): void => {
    ensureDir();
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  };

  const tryAutoUnlockFromEnv = (): boolean => {
    const envKey = String(env.CLAWDOCK_VAULT_KEY || '').trim();
    if (!envKey) return false;
    if (unlockedKey && unlockedSource === 'env') return true;
    let disk = readDisk();
    if (!disk) {
      const now = new Date().toISOString();
      disk = {
        schemaVersion: 1,
        salt: crypto.randomBytes(16).toString('hex'),
        initializedAt: now,
        updatedAt: now,
        secrets: [],
      };
      writeDisk(disk);
    }
    unlockedKey = deriveKey(envKey, disk.salt);
    unlockedSource = 'env';
    return true;
  };

  const getStatus = () => {
    tryAutoUnlockFromEnv();
    const disk = readDisk();
    const envConfigured = Boolean(String(env.CLAWDOCK_VAULT_KEY || '').trim());
    const initialized = Boolean(disk);
    return {
      initialized,
      unlocked: Boolean(unlockedKey),
      mode: envConfigured ? 'env-key' : initialized ? 'passphrase' : 'uninitialized',
      cipher: 'AES-256-GCM',
      kdf: 'scrypt',
      secretCount: disk?.secrets.length ?? 0,
      updatedAt: disk?.updatedAt ?? null,
    };
  };

  const initialize = (passphrase: string): { ok: boolean; error?: string } => {
    if (typeof passphrase !== 'string' || passphrase.trim().length < 8) {
      return { ok: false, error: 'Vault passphrase must be at least 8 characters.' };
    }
    const existing = readDisk();
    if (existing && existing.verifierHash) {
      return { ok: false, error: 'Vault is already initialized. Use unlock instead.' };
    }
    const salt = existing?.salt || crypto.randomBytes(16).toString('hex');
    const now = new Date().toISOString();
    const disk: VaultDiskFile = {
      schemaVersion: 1,
      salt,
      verifierHash: hashVerifier(passphrase, salt),
      initializedAt: existing?.initializedAt || now,
      updatedAt: now,
      secrets: existing?.secrets || [],
    };
    writeDisk(disk);
    unlockedKey = deriveKey(passphrase, salt);
    unlockedSource = 'passphrase';
    return { ok: true };
  };

  const unlock = (passphrase: string): { ok: boolean; error?: string } => {
    if (tryAutoUnlockFromEnv()) {
      return { ok: true };
    }
    const disk = readDisk();
    if (!disk || !disk.verifierHash) {
      return { ok: false, error: 'Vault has not been initialized yet.' };
    }
    if (typeof passphrase !== 'string' || !passphrase) {
      return { ok: false, error: 'Passphrase is required.' };
    }
    const expected = Buffer.from(disk.verifierHash, 'hex');
    const actual = Buffer.from(hashVerifier(passphrase, disk.salt), 'hex');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return { ok: false, error: 'Invalid vault passphrase.' };
    }
    unlockedKey = deriveKey(passphrase, disk.salt);
    unlockedSource = 'passphrase';
    return { ok: true };
  };

  const lock = (): void => {
    if (unlockedSource === 'env') return;
    if (unlockedKey) {
      unlockedKey.fill(0);
    }
    unlockedKey = null;
    unlockedSource = null;
  };

  const toPublic = (s: StoredVaultSecret): PublicVaultSecret => ({
    id: s.id,
    name: s.name,
    category: s.category,
    description: s.description,
    tenantId: s.tenantId,
    agentScopes: s.agentScopes,
    currentVersion: s.currentVersion,
    preview: s.preview,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    lastRotatedAt: s.lastRotatedAt,
    versionCount: s.versions.length,
  });

  const listSecrets = (tenantId?: string): PublicVaultSecret[] => {
    const disk = readDisk();
    if (!disk) return [];
    return disk.secrets
      .filter((s) => !tenantId || tenantId === 'all' || s.tenantId === tenantId)
      .map(toPublic);
  };

  const upsertSecret = (input: {
    id?: string;
    name: string;
    value: string;
    category?: string;
    description?: string;
    tenantId?: string;
    agentScopes?: string[];
  }): { ok: true; secret: PublicVaultSecret } | { ok: false; error: string; status?: number } => {
    tryAutoUnlockFromEnv();
    if (!unlockedKey) {
      return { ok: false, error: 'Vault is locked. Initialize or unlock the vault first.', status: 423 };
    }
    const name = String(input.name || '').trim();
    if (!SECRET_NAME_RE.test(name)) {
      return {
        ok: false,
        error: 'Secret name must start with a letter and contain only letters, digits, underscores, dots, or hyphens (2-64 chars).',
        status: 400,
      };
    }
    const rawValue = typeof input.value === 'string' ? input.value : '';
    if (!rawValue || rawValue.length > 16384) {
      return { ok: false, error: 'Secret value must be non-empty and under 16KB.', status: 400 };
    }
    const cat = ALLOWED_CATEGORIES.has(input.category as VaultSecretCategory)
      ? (input.category as VaultSecretCategory)
      : 'custom';
    const description = String(input.description || '').trim().slice(0, 240);
    const tenantId = String(input.tenantId || 'default').trim().slice(0, 64) || 'default';
    const agentScopes = Array.isArray(input.agentScopes)
      ? input.agentScopes.map((a) => String(a).trim()).filter(Boolean).slice(0, 12)
      : ['all'];

    const disk = readDisk();
    if (!disk) {
      return { ok: false, error: 'Vault is not initialized.', status: 423 };
    }

    const now = new Date().toISOString();
    const preview = buildSecretPreview(rawValue);
    const payload = encryptValue(rawValue, unlockedKey);

    const existing = disk.secrets.find((s) => (input.id && s.id === input.id) || s.name === name);
    if (existing) {
      const nextVersion = existing.currentVersion + 1;
      existing.name = name;
      existing.category = cat;
      existing.description = description;
      existing.tenantId = tenantId;
      existing.agentScopes = agentScopes;
      existing.currentVersion = nextVersion;
      existing.preview = preview;
      existing.updatedAt = now;
      existing.lastRotatedAt = now;
      existing.versions.unshift({ version: nextVersion, createdAt: now, preview, payload });
      if (existing.versions.length > 10) existing.versions.length = 10;
      disk.updatedAt = now;
      writeDisk(disk);
      return { ok: true, secret: toPublic(existing) };
    }

    const created: StoredVaultSecret = {
      id: `sec_${crypto.randomBytes(6).toString('hex')}`,
      name,
      category: cat,
      description,
      tenantId,
      agentScopes,
      currentVersion: 1,
      preview,
      createdAt: now,
      updatedAt: now,
      lastRotatedAt: now,
      versions: [{ version: 1, createdAt: now, preview, payload }],
    };
    disk.secrets.unshift(created);
    disk.updatedAt = now;
    writeDisk(disk);
    return { ok: true, secret: toPublic(created) };
  };

  const revealSecret = (idOrName: string): { ok: true; value: string; name: string } | { ok: false; error: string; status: number } => {
    tryAutoUnlockFromEnv();
    if (!unlockedKey) {
      return { ok: false, error: 'Vault is locked.', status: 423 };
    }
    const disk = readDisk();
    if (!disk) {
      return { ok: false, error: 'Vault is not initialized.', status: 423 };
    }
    const entry = disk.secrets.find((s) => s.id === idOrName || s.name === idOrName);
    if (!entry || entry.versions.length === 0) {
      return { ok: false, error: 'Secret not found.', status: 404 };
    }
    try {
      const value = decryptValue(entry.versions[0].payload, unlockedKey);
      return { ok: true, value, name: entry.name };
    } catch {
      return { ok: false, error: 'Failed to decrypt secret payload.', status: 500 };
    }
  };

  const deleteSecret = (id: string): boolean => {
    const disk = readDisk();
    if (!disk) return false;
    const before = disk.secrets.length;
    disk.secrets = disk.secrets.filter((s) => s.id !== id);
    if (disk.secrets.length === before) return false;
    disk.updatedAt = new Date().toISOString();
    writeDisk(disk);
    return true;
  };

  const rotateSecret = (
    idOrName: string,
    opts?: { newValue?: string; dryRun?: boolean }
  ):
    | { ok: true; secret: PublicVaultSecret; dryRun: boolean; previousVersion: number; nextVersion: number }
    | { ok: false; error: string; status: number } => {
    tryAutoUnlockFromEnv();
    if (!unlockedKey) {
      return { ok: false, error: 'Vault is locked.', status: 423 };
    }
    const disk = readDisk();
    if (!disk) {
      return { ok: false, error: 'Vault is not initialized.', status: 423 };
    }
    const entry = disk.secrets.find((s) => s.id === idOrName || s.name === idOrName);
    if (!entry) {
      return { ok: false, error: 'Secret not found.', status: 404 };
    }
    const previousVersion = entry.currentVersion;
    const nextVersion = previousVersion + 1;
    if (opts?.dryRun) {
      return {
        ok: true,
        secret: toPublic(entry),
        dryRun: true,
        previousVersion,
        nextVersion,
      };
    }
    const rawNewValue =
      typeof opts?.newValue === 'string' && opts.newValue.trim().length > 0
        ? opts.newValue
        : `cdrot_${crypto.randomBytes(24).toString('base64url')}`;
    if (rawNewValue.length > 16384) {
      return { ok: false, error: 'Secret value must be under 16KB.', status: 400 };
    }
    const now = new Date().toISOString();
    const preview = buildSecretPreview(rawNewValue);
    const payload = encryptValue(rawNewValue, unlockedKey);
    entry.currentVersion = nextVersion;
    entry.preview = preview;
    entry.updatedAt = now;
    entry.lastRotatedAt = now;
    entry.versions.unshift({ version: nextVersion, createdAt: now, preview, payload });
    if (entry.versions.length > 10) entry.versions.length = 10;
    disk.updatedAt = now;
    writeDisk(disk);
    return {
      ok: true,
      secret: toPublic(entry),
      dryRun: false,
      previousVersion,
      nextVersion,
    };
  };

  const getRawCiphertextBackup = (): VaultDiskFile | null => readDisk();

  return {
    filePath,
    getStatus,
    initialize,
    unlock,
    lock,
    listSecrets,
    upsertSecret,
    revealSecret,
    rotateSecret,
    deleteSecret,
    getRawCiphertextBackup,
  };
}

export const defaultVaultStore = createVaultStore();
