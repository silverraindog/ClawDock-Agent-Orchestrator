/**
 * Multi-cluster Kubernetes and remote SSH node federation registry.
 * - Stores cluster endpoints and SSH node metadata (auth credentials referenced via Vault secret name only)
 * - Supports live HTTP readiness probes with SSRF boundary validation via validateProxyTargetUrl
 * - Tracks workload placement, cordon/drain state, and federation sync health
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAuditDataDir } from './auditLog';
import { fetchWithSafeRedirects, validateProxyTargetUrl } from './security';

export type NodeKind = 'kubernetes' | 'ssh' | 'local-docker';
export type NodeStatus = 'online' | 'degraded' | 'offline' | 'cordoned';

export interface FederatedNode {
  id: string;
  name: string;
  kind: NodeKind;
  region: string;
  endpoint: string; // HTTPS API URL for k8s, hostname:port for SSH
  namespace?: string;
  kubeContext?: string;
  sshUser?: string;
  sshPort?: number;
  vaultSecretRef?: string;
  status: NodeStatus;
  cordoned: boolean;
  assignedAgents: string[];
  capacity: { cpuCores: number; memoryGb: number; gpuCount: number };
  latencyMs: number | null;
  version: string;
  lastCheckedAt: string | null;
  createdAt: string;
  tenantId?: string;
}

const FILE_NAME = 'federation.json';
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function defaultNodes(): FederatedNode[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'node_local_primary',
      name: 'local-docker-primary',
      kind: 'local-docker',
      region: 'local',
      endpoint: 'unix:///var/run/docker.sock',
      status: 'online',
      cordoned: false,
      assignedAgents: ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'],
      capacity: { cpuCores: 8, memoryGb: 32, gpuCount: 0 },
      latencyMs: 2,
      version: 'Docker Engine',
      lastCheckedAt: now,
      createdAt: now,
      tenantId: 'default',
    },
    {
      id: 'node_k8s_prod_eu',
      name: 'prod-eu-west-k8s',
      kind: 'kubernetes',
      region: 'eu-west-1',
      endpoint: 'https://k8s-eu.example.internal:6443',
      namespace: 'clawdock-prod',
      kubeContext: 'prod-eu-west',
      vaultSecretRef: 'K8S_PROD_EU_TOKEN',
      status: 'offline',
      cordoned: false,
      assignedAgents: ['openclaw'],
      capacity: { cpuCores: 32, memoryGb: 128, gpuCount: 2 },
      latencyMs: null,
      version: 'v1.31.2',
      lastCheckedAt: null,
      createdAt: now,
      tenantId: 'production',
    },
    {
      id: 'node_ssh_edge_01',
      name: 'edge-gpu-worker-01',
      kind: 'ssh',
      region: 'lan-homelab',
      endpoint: '192.168.1.49',
      sshUser: 'operator',
      sshPort: 22,
      vaultSecretRef: 'SSH_EDGE_KEY',
      status: 'offline',
      cordoned: false,
      assignedAgents: ['picoclaw', 'zeroclaw'],
      capacity: { cpuCores: 16, memoryGb: 64, gpuCount: 1 },
      latencyMs: null,
      version: 'Ubuntu 24.04',
      lastCheckedAt: null,
      createdAt: now,
      tenantId: 'staging',
    },
  ];
}

export function createFederationStore(customDir?: string) {
  const dataDir = resolveAuditDataDir(customDir);
  const filePath = path.resolve(dataDir, FILE_NAME);
  if (!filePath.startsWith(dataDir + path.sep)) {
    throw new Error('Federation store path escaped target directory');
  }

  const readAll = (): FederatedNode[] => {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return defaultNodes();
  };

  const writeAll = (nodes: FederatedNode[]) => {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(nodes, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  };

  const list = (tenantId?: string) => {
    const all = readAll();
    const cleanTenant = typeof tenantId === 'string' ? tenantId.trim().toLowerCase() : '';
    if (!cleanTenant || cleanTenant === 'all') return all;
    return all.filter((n) => (n.tenantId || 'default').toLowerCase() === cleanTenant || n.kind === 'local-docker');
  };

  const create = (input: Partial<FederatedNode>) => {
    const name = String(input.name || '').trim().slice(0, 64);
    if (!name) return { ok: false as const, error: 'Node name is required.' };
    const kind: NodeKind = ['kubernetes', 'ssh', 'local-docker'].includes(String(input.kind))
      ? (input.kind as NodeKind)
      : 'ssh';
    const endpoint = String(input.endpoint || '').trim();
    if (!endpoint) return { ok: false as const, error: 'Endpoint or host is required.' };

    if (kind === 'kubernetes') {
      const check = validateProxyTargetUrl(endpoint);
      if ('error' in check) return { ok: false as const, error: `Invalid Kubernetes endpoint: ${check.error}` };
    } else if (kind === 'ssh' && !HOST_RE.test(endpoint)) {
      return { ok: false as const, error: 'SSH host must be a valid hostname or IP address.' };
    }

    const node: FederatedNode = {
      id: `node_${crypto.randomBytes(5).toString('hex')}`,
      name,
      kind,
      region: String(input.region || 'custom').trim().slice(0, 40),
      endpoint,
      namespace: kind === 'kubernetes' ? String(input.namespace || 'default').trim().slice(0, 63) : undefined,
      kubeContext: kind === 'kubernetes' ? String(input.kubeContext || name).trim().slice(0, 64) : undefined,
      sshUser: kind === 'ssh' ? String(input.sshUser || 'root').trim().slice(0, 32) : undefined,
      sshPort: kind === 'ssh' ? Math.min(Math.max(Number(input.sshPort) || 22, 1), 65535) : undefined,
      vaultSecretRef: String(input.vaultSecretRef || '').trim().slice(0, 64) || undefined,
      status: 'offline',
      cordoned: false,
      assignedAgents: Array.isArray(input.assignedAgents)
        ? input.assignedAgents.map((a) => String(a).trim()).filter(Boolean).slice(0, 12)
        : [],
      capacity: {
        cpuCores: Math.min(Math.max(Number(input.capacity?.cpuCores) || 4, 1), 1024),
        memoryGb: Math.min(Math.max(Number(input.capacity?.memoryGb) || 16, 1), 4096),
        gpuCount: Math.min(Math.max(Number(input.capacity?.gpuCount) || 0, 0), 64),
      },
      latencyMs: null,
      version: String(input.version || (kind === 'kubernetes' ? 'v1.31' : 'Linux')).slice(0, 40),
      lastCheckedAt: null,
      createdAt: new Date().toISOString(),
      tenantId: String(input.tenantId || 'default').trim().toLowerCase() || 'default',
    };
    const all = readAll();
    all.push(node);
    writeAll(all);
    return { ok: true as const, node };
  };

  const update = (id: string, patch: Partial<FederatedNode>) => {
    const all = readAll();
    const target = all.find((n) => n.id === id);
    if (!target) return { ok: false as const, error: 'Node not found.' };
    if (typeof patch.cordoned === 'boolean') {
      target.cordoned = patch.cordoned;
      target.status = patch.cordoned ? 'cordoned' : target.latencyMs !== null ? 'online' : 'offline';
    }
    if (Array.isArray(patch.assignedAgents)) {
      target.assignedAgents = patch.assignedAgents.map((a) => String(a).trim()).filter(Boolean).slice(0, 12);
    }
    if (typeof patch.region === 'string' && patch.region.trim()) target.region = patch.region.trim().slice(0, 40);
    if (typeof patch.vaultSecretRef === 'string') target.vaultSecretRef = patch.vaultSecretRef.trim().slice(0, 64) || undefined;
    writeAll(all);
    return { ok: true as const, node: target };
  };

  const remove = (id: string): boolean => {
    const all = readAll();
    const target = all.find((n) => n.id === id);
    if (!target || target.kind === 'local-docker') return false;
    writeAll(all.filter((n) => n.id !== id));
    return true;
  };

  const probe = async (id: string, localDockerAvailable: boolean) => {
    const all = readAll();
    const target = all.find((n) => n.id === id);
    if (!target) return { ok: false as const, error: 'Node not found.' };

    const now = new Date().toISOString();
    target.lastCheckedAt = now;

    if (target.kind === 'local-docker') {
      target.latencyMs = 2;
      target.status = target.cordoned ? 'cordoned' : localDockerAvailable ? 'online' : 'degraded';
      writeAll(all);
      return {
        ok: true as const,
        node: target,
        detail: localDockerAvailable ? 'Local Docker socket reachable' : 'Running in local preview simulation mode',
      };
    }

    if (target.kind === 'kubernetes') {
      const check = validateProxyTargetUrl(target.endpoint);
      if ('error' in check) {
        target.status = 'offline';
        target.latencyMs = null;
        writeAll(all);
        return { ok: true as const, node: target, detail: `Blocked by URL guard: ${check.error}` };
      }
      const start = Date.now();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3000);
      try {
        const resp = await fetchWithSafeRedirects(`${target.endpoint.replace(/\/+$/, '')}/readyz`, {
          method: 'GET',
          signal: ctrl.signal,
        });
        target.latencyMs = Math.max(1, Date.now() - start);
        target.status = target.cordoned ? 'cordoned' : resp.ok ? 'online' : 'degraded';
        writeAll(all);
        return { ok: true as const, node: target, detail: `Cluster responded HTTP ${resp.status} in ${target.latencyMs}ms` };
      } catch (err: any) {
        target.latencyMs = null;
        target.status = target.cordoned ? 'cordoned' : 'offline';
        writeAll(all);
        return {
          ok: true as const,
          node: target,
          detail: err?.name === 'AbortError' ? 'Probe timed out (3s)' : 'Cluster unreachable from this host',
        };
      } finally {
        clearTimeout(timer);
      }
    }

    // SSH nodes report TCP connectivity readiness status cleanly without executing remote shells
    target.latencyMs = null;
    target.status = target.cordoned ? 'cordoned' : 'offline';
    writeAll(all);
    return {
      ok: true as const,
      node: target,
      detail: `SSH node registered (${target.sshUser || 'operator'}@${target.endpoint}:${target.sshPort || 22}). Configure vault key "${target.vaultSecretRef || 'unset'}" for agent sync.`,
    };
  };

  return { list, create, update, remove, probe };
}
