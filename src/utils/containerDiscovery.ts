import { AgentId, AgentInfo, DiscoveredContainer } from '../types';

const VALID_STATUSES = new Set<DiscoveredContainer['status']>([
  'running',
  'exited',
  'stopped',
  'created',
  'paused',
]);

export function inferSuggestedAgentId(name: string, image: string): AgentId | undefined {
  const combined = `${name} ${image}`.toLowerCase();
  if (combined.includes('hermes')) return 'hermes-agent';
  if (combined.includes('zeroclaw')) return 'zeroclaw';
  if (combined.includes('openclaw')) return 'openclaw';
  if (combined.includes('picoclaw')) return 'picoclaw';
  return undefined;
}

function normalizeStatus(rawStatus: unknown, rawState: unknown): DiscoveredContainer['status'] {
  const s = String(rawStatus || rawState || '').trim().toLowerCase();
  if (VALID_STATUSES.has(s as DiscoveredContainer['status'])) {
    return s as DiscoveredContainer['status'];
  }
  if (s.includes('running') || s.startsWith('up')) return 'running';
  if (s.includes('paused')) return 'paused';
  if (s.includes('created')) return 'created';
  if (s.includes('exited')) return 'exited';
  return 'stopped';
}

/**
 * Normalizes container records returned by either Express (server.ts) or FastAPI (python_backend),
 * ensuring every container has a distinct, non-empty `id` and `name` so per-row UI state
 * (like the "Link to:" agent selector) never collides under an `undefined` key.
 */
interface RawContainerRecord {
  Names?: unknown;
  id?: unknown;
  containerId?: unknown;
  Id?: unknown;
  name?: unknown;
  containerName?: unknown;
  image?: unknown;
  Image?: unknown;
  state?: unknown;
  State?: unknown;
  status?: unknown;
  created?: unknown;
  Created?: unknown;
  ports?: unknown;
  Ports?: unknown;
  suggestedAgentId?: AgentId;
  confidence?: string;
  matchReason?: unknown;
  isBoundTo?: AgentId;
}

export function normalizeDiscoveredContainers(rawContainers: unknown): DiscoveredContainer[] {
  if (!Array.isArray(rawContainers)) return [];

  const seenIds = new Set<string>();

  return rawContainers.map((item, index: number) => {
    const raw: RawContainerRecord =
      item && typeof item === 'object' ? (item as RawContainerRecord) : {};
    const rawNamesEntry = Array.isArray(raw.Names) ? String(raw.Names[0] || '') : '';
    const cleanedNamesEntry = rawNamesEntry.replace(/^\//, '');

    const rawIdCandidate = String(
      raw.id ?? raw.containerId ?? raw.Id ?? ''
    ).trim();

    const rawNameCandidate = String(
      raw.name ?? raw.containerName ?? cleanedNamesEntry ?? rawIdCandidate ?? ''
    )
      .replace(/^\//, '')
      .trim();

    const baseId = rawIdCandidate || rawNameCandidate || `container-${index}`;
    let uniqueId = baseId;
    if (seenIds.has(uniqueId)) {
      uniqueId = `${baseId}-${index}`;
    }
    seenIds.add(uniqueId);

    const name = rawNameCandidate || uniqueId;
    const image = String(raw.image ?? raw.Image ?? 'unknown').trim() || 'unknown';
    const state = String(raw.state ?? raw.State ?? raw.status ?? 'Unknown').trim() || 'Unknown';
    const status = normalizeStatus(raw.status, state);
    const created = String(raw.created ?? raw.Created ?? 'Unknown').trim() || 'Unknown';
    const ports = String(raw.ports ?? raw.Ports ?? 'None mapped').trim() || 'None mapped';

    const suggestedAgentId: AgentId | undefined =
      raw.suggestedAgentId || inferSuggestedAgentId(name, image);

    const confidence: DiscoveredContainer['confidence'] =
      raw.confidence === 'high' || raw.confidence === 'medium' || raw.confidence === 'low'
        ? raw.confidence
        : suggestedAgentId
          ? 'high'
          : 'low';

    const normalized: DiscoveredContainer = {
      id: uniqueId,
      name,
      image,
      status,
      state,
      created,
      ports,
      confidence,
      ...(suggestedAgentId ? { suggestedAgentId } : {}),
      ...(raw.matchReason ? { matchReason: String(raw.matchReason) } : {}),
      ...(raw.isBoundTo ? { isBoundTo: raw.isBoundTo } : {}),
    };

    return normalized;
  });
}

/**
 * Builds an independent per-container selection map for the "Link to:" dropdowns.
 * Only keys belonging to current normalized containers are retained, preventing stale
 * or `undefined` keys from overriding unrelated rows.
 */
export function buildAgentSelectionMap(
  containers: DiscoveredContainer[],
  linkableAgents: Pick<AgentInfo, 'id'>[],
  previousSelection: Record<string, AgentId> = {}
): Record<string, AgentId> {
  const validAgentIds = new Set<AgentId>(linkableAgents.map((a) => a.id));
  const defaultAgentId: AgentId = linkableAgents[0]?.id || 'hermes-agent';
  const nextMap: Record<string, AgentId> = {};

  for (const container of containers) {
    if (!container.id) continue;
    const existing = previousSelection[container.id];
    if (existing && validAgentIds.has(existing)) {
      nextMap[container.id] = existing;
    } else if (container.isBoundTo && validAgentIds.has(container.isBoundTo)) {
      nextMap[container.id] = container.isBoundTo;
    } else if (container.suggestedAgentId && validAgentIds.has(container.suggestedAgentId)) {
      nextMap[container.id] = container.suggestedAgentId;
    } else {
      nextMap[container.id] = defaultAgentId;
    }
  }

  return nextMap;
}
