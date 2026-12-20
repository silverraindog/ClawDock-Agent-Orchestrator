/**
 * Live OCI container registry update checker for the four official ClawDock agent images.
 * Restricts outbound registry requests strictly to docker.io / registry-1.docker.io and ghcr.io.
 */

import { execFileSync } from 'node:child_process';
import type { AgentId } from '../src/types';

export interface OfficialAgentImageSpec {
  agentId: AgentId;
  updateId: string;
  name: string;
  serviceName: string;
  containerName: string;
  image: string;
  acceptedImages: string[];
  containerCandidates: string[];
}

export interface ParsedImageRef {
  registry: 'registry-1.docker.io' | 'ghcr.io';
  authHost: 'auth.docker.io' | 'ghcr.io';
  authService?: string;
  repository: string;
  tag: string;
  canonical: string;
}

export type RegistryCheckStatus = 'up-to-date' | 'update-available' | 'not-pulled' | 'error';

export interface AgentRegistryCheckResult {
  agentId: AgentId;
  updateId: string;
  name: string;
  image: string;
  tag: string;
  localDigest: string | null;
  remoteDigest: string | null;
  updateAvailable: boolean;
  status: RegistryCheckStatus;
  error?: string;
  checkedAt: string;
}

export const ALLOWED_REGISTRIES = new Set(['docker.io', 'registry-1.docker.io', 'index.docker.io', 'ghcr.io']);
const SAFE_REPO_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$/;
const SAFE_TAG_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const SHA256_DIGEST_RE = /sha256:[a-f0-9]{64}/i;

const MANIFEST_ACCEPT_HEADER = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

export const OFFICIAL_AGENT_IMAGES: OfficialAgentImageSpec[] = [
  {
    agentId: 'hermes-agent',
    updateId: 'update-agent-hermes',
    name: 'Hermes',
    serviceName: 'hermes',
    containerName: 'hermes-agent',
    image: 'docker.io/nousresearch/hermes-agent:latest',
    acceptedImages: ['docker.io/nousresearch/hermes-agent:latest', 'nousresearch/hermes-agent:latest'],
    containerCandidates: ['hermes-agent', 'hermes-agent-core', 'hermes'],
  },
  {
    agentId: 'zeroclaw',
    updateId: 'update-agent-zeroclaw',
    name: 'ZeroClaw',
    serviceName: 'zeroclaw',
    containerName: 'zeroclaw',
    image: 'ghcr.io/zeroclaw-labs/zeroclaw:latest',
    acceptedImages: ['ghcr.io/zeroclaw-labs/zeroclaw:latest'],
    containerCandidates: ['zeroclaw', 'zeroclaw-daemon'],
  },
  {
    agentId: 'openclaw',
    updateId: 'update-agent-openclaw',
    name: 'OpenClaw',
    serviceName: 'openclaw',
    containerName: 'openclaw-gateway',
    image: 'ghcr.io/openclaw/openclaw:latest',
    acceptedImages: ['ghcr.io/openclaw/openclaw:latest'],
    containerCandidates: ['openclaw-gateway', 'openclaw-hub', 'openclaw'],
  },
  {
    agentId: 'picoclaw',
    updateId: 'update-agent-picoclaw',
    name: 'PicoClaw',
    serviceName: 'picoclaw-launcher',
    containerName: 'picoclaw-launcher',
    image: 'sipeed/picoclaw:launcher',
    acceptedImages: ['sipeed/picoclaw:launcher', 'sipeed/picoclaw:latest'],
    containerCandidates: ['picoclaw-launcher', 'picoclaw-edge', 'picoclaw'],
  },
];

export function normalizeDigest(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const match = raw.trim().match(SHA256_DIGEST_RE);
  return match ? match[0].toLowerCase() : null;
}

export function parseImageRef(rawImage: string): ParsedImageRef {
  if (typeof rawImage !== 'string') {
    throw new Error('Image reference must be a string.');
  }
  const cleaned = rawImage.trim();
  if (!cleaned || cleaned.length > 256 || /[\s\u0000-\u001f]/.test(cleaned)) {
    throw new Error('Invalid image reference format.');
  }

  const withoutDigest = cleaned.split('@')[0];
  const segments = withoutDigest.split('/');
  let registryHost = 'docker.io';
  let repoAndTag = withoutDigest;

  if (segments.length >= 2 && (segments[0].includes('.') || segments[0].includes(':') || segments[0] === 'localhost')) {
    registryHost = segments[0].toLowerCase();
    repoAndTag = segments.slice(1).join('/');
  }

  if (!ALLOWED_REGISTRIES.has(registryHost)) {
    throw new Error(`Registry "${registryHost}" is not in the allowlist.`);
  }

  const lastColon = repoAndTag.lastIndexOf(':');
  const lastSlash = repoAndTag.lastIndexOf('/');
  let repository = repoAndTag;
  let tag = 'latest';
  if (lastColon > lastSlash) {
    repository = repoAndTag.slice(0, lastColon);
    tag = repoAndTag.slice(lastColon + 1);
  }

  if (registryHost !== 'ghcr.io' && !repository.includes('/')) {
    repository = `library/${repository}`;
  }

  if (!SAFE_REPO_RE.test(repository)) {
    throw new Error(`Invalid repository name "${repository}".`);
  }
  if (!SAFE_TAG_RE.test(tag)) {
    throw new Error(`Invalid image tag "${tag}".`);
  }

  if (registryHost === 'ghcr.io') {
    return {
      registry: 'ghcr.io',
      authHost: 'ghcr.io',
      repository,
      tag,
      canonical: `ghcr.io/${repository}:${tag}`,
    };
  }

  return {
    registry: 'registry-1.docker.io',
    authHost: 'auth.docker.io',
    authService: 'registry.docker.io',
    repository,
    tag,
    canonical: `docker.io/${repository}:${tag}`,
  };
}

function resolveLocalImageDigest(spec: OfficialAgentImageSpec, env: NodeJS.ProcessEnv): string | null {
  const imageCandidates = Array.from(new Set([spec.image, ...spec.acceptedImages]));
  for (const img of imageCandidates) {
    try {
      const out = execFileSync(
        'docker',
        ['image', 'inspect', '--format', '{{range .RepoDigests}}{{println .}}{{end}}', img],
        { encoding: 'utf8', timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'], env }
      );
      for (const line of out.split(/\r?\n/)) {
        const digest = normalizeDigest(line);
        if (digest) return digest;
      }
    } catch {
      // Try next image alias
    }
  }

  for (const container of spec.containerCandidates) {
    try {
      const imageId = execFileSync(
        'docker',
        ['inspect', '--format', '{{.Image}}', container],
        { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'], env }
      ).trim();
      if (!imageId) continue;
      const out = execFileSync(
        'docker',
        ['image', 'inspect', '--format', '{{range .RepoDigests}}{{println .}}{{end}}', imageId],
        { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'], env }
      );
      for (const line of out.split(/\r?\n/)) {
        const digest = normalizeDigest(line);
        if (digest) return digest;
      }
    } catch {
      // Try next container name
    }
  }
  return null;
}

async function fetchRegistryToken(parsed: ParsedImageRef, signal: AbortSignal): Promise<string | null> {
  const params = new URLSearchParams({ scope: `repository:${parsed.repository}:pull` });
  if (parsed.authService) {
    params.set('service', parsed.authService);
  }
  const tokenUrl = `https://${parsed.authHost}/token?${params.toString()}`;
  const resp = await fetch(tokenUrl, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
    redirect: 'error',
  });
  if (!resp.ok) {
    throw new Error(`Registry auth returned HTTP ${resp.status}.`);
  }
  const data = (await resp.json()) as { token?: string; access_token?: string };
  const token = typeof data.token === 'string' && data.token ? data.token : data.access_token;
  return typeof token === 'string' && token.length > 0 ? token : null;
}

async function fetchRemoteManifestDigest(
  parsed: ParsedImageRef,
  timeoutMs = 8000
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const token = await fetchRegistryToken(parsed, controller.signal);
    const manifestUrl = `https://${parsed.registry}/v2/${parsed.repository}/manifests/${encodeURIComponent(parsed.tag)}`;
    const headers: Record<string, string> = { Accept: MANIFEST_ACCEPT_HEADER };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    let resp = await fetch(manifestUrl, {
      method: 'HEAD',
      headers,
      signal: controller.signal,
      redirect: 'error',
    });

    if (resp.status === 405 || !resp.headers.get('docker-content-digest')) {
      resp = await fetch(manifestUrl, {
        method: 'GET',
        headers,
        signal: controller.signal,
        redirect: 'error',
      });
    }

    if (!resp.ok) {
      throw new Error(`Registry manifest lookup returned HTTP ${resp.status}.`);
    }

    const headerDigest = normalizeDigest(resp.headers.get('docker-content-digest'));
    if (!headerDigest) {
      throw new Error('Registry response did not include a Docker-Content-Digest header.');
    }
    return headerDigest;
  } finally {
    clearTimeout(timer);
  }
}

export function selectImageSpecs(selector?: string | string[] | null): OfficialAgentImageSpec[] {
  if (!selector || (Array.isArray(selector) && selector.length === 0)) {
    return [...OFFICIAL_AGENT_IMAGES];
  }
  const rawList = Array.isArray(selector) ? selector : [selector];
  const wanted = new Set(
    rawList
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim().toLowerCase())
  );
  if (wanted.size === 0 || wanted.has('all')) {
    return [...OFFICIAL_AGENT_IMAGES];
  }
  return OFFICIAL_AGENT_IMAGES.filter(
    (spec) =>
      wanted.has(spec.agentId.toLowerCase()) ||
      wanted.has(spec.updateId.toLowerCase()) ||
      wanted.has(spec.serviceName.toLowerCase())
  );
}

export async function checkSingleAgentImageUpdate(
  spec: OfficialAgentImageSpec,
  options: {
    env?: NodeJS.ProcessEnv;
    hasDocker?: boolean;
    timeoutMs?: number;
    fetchDigest?: (parsed: ParsedImageRef) => Promise<string>;
    getLocalDigest?: (spec: OfficialAgentImageSpec) => string | null;
  } = {}
): Promise<AgentRegistryCheckResult> {
  const checkedAt = new Date().toISOString();
  const parsed = parseImageRef(spec.image);
  const env = options.env || process.env;
  const localDigest = options.getLocalDigest
    ? normalizeDigest(options.getLocalDigest(spec))
    : options.hasDocker === false
      ? null
      : resolveLocalImageDigest(spec, env);

  try {
    const remoteRaw = options.fetchDigest
      ? await options.fetchDigest(parsed)
      : await fetchRemoteManifestDigest(parsed, options.timeoutMs ?? 8000);
    const remoteDigest = normalizeDigest(remoteRaw);
    if (!remoteDigest) {
      return {
        agentId: spec.agentId,
        updateId: spec.updateId,
        name: spec.name,
        image: spec.image,
        tag: parsed.tag,
        localDigest,
        remoteDigest: null,
        updateAvailable: false,
        status: 'error',
        error: 'Registry returned an invalid digest.',
        checkedAt,
      };
    }

    if (!localDigest) {
      return {
        agentId: spec.agentId,
        updateId: spec.updateId,
        name: spec.name,
        image: spec.image,
        tag: parsed.tag,
        localDigest: null,
        remoteDigest,
        updateAvailable: false,
        status: 'not-pulled',
        checkedAt,
      };
    }

    const updateAvailable = localDigest !== remoteDigest;
    return {
      agentId: spec.agentId,
      updateId: spec.updateId,
      name: spec.name,
      image: spec.image,
      tag: parsed.tag,
      localDigest,
      remoteDigest,
      updateAvailable,
      status: updateAvailable ? 'update-available' : 'up-to-date',
      checkedAt,
    };
  } catch (err: any) {
    const isAbort = err?.name === 'AbortError';
    return {
      agentId: spec.agentId,
      updateId: spec.updateId,
      name: spec.name,
      image: spec.image,
      tag: parsed.tag,
      localDigest,
      remoteDigest: null,
      updateAvailable: false,
      status: 'error',
      error: isAbort ? 'Registry lookup timed out.' : (err?.message || 'Unable to reach container registry.'),
      checkedAt,
    };
  }
}

export async function checkAllAgentImageUpdates(
  selector?: string | string[] | null,
  options: {
    env?: NodeJS.ProcessEnv;
    hasDocker?: boolean;
    timeoutMs?: number;
  } = {}
): Promise<AgentRegistryCheckResult[]> {
  const specs = selectImageSpecs(selector);
  return Promise.all(specs.map((spec) => checkSingleAgentImageUpdate(spec, options)));
}
