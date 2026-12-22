import type { AgentTaskItem, EverOSMemoryItem } from '../../types';
import type { D3GraphLink, D3GraphNode } from './relationshipVizTypes';

export function getLinkEndpointId(endpoint: string | D3GraphNode): string {
  return typeof endpoint === 'string' ? endpoint : endpoint.id;
}

export function isMemoryNodeData(data: EverOSMemoryItem | AgentTaskItem): data is EverOSMemoryItem {
  return 'content' in data && 'filePath' in data;
}

export function getMemoryTypeColor(type: string): string {
  switch (type) {
    case 'fact':
      return '#3b82f6';
    case 'preference':
      return '#a855f7';
    case 'case':
      return '#f59e0b';
    case 'skill':
      return '#10b981';
    case 'code_snippet':
      return '#06b6d4';
    default:
      return '#6366f1';
  }
}

export function getAgentColor(agentId?: string): string {
  switch (agentId) {
    case 'hermes-agent':
      return '#818cf8';
    case 'zeroclaw':
      return '#fbbf24';
    case 'openclaw':
      return '#34d399';
    case 'picoclaw':
      return '#22d3ee';
    case 'everos-daemon':
      return '#c084fc';
    default:
      return '#94a3b8';
  }
}

export function findMemoryAndTaskForLink(
  link: D3GraphLink,
  mems: EverOSMemoryItem[],
  tsks: AgentTaskItem[]
): { mem: EverOSMemoryItem | undefined; task: AgentTaskItem | undefined } {
  const sourceId = getLinkEndpointId(link.source);
  const targetId = getLinkEndpointId(link.target);
  return {
    mem: mems.find((m) => m.id === sourceId),
    task: tsks.find((t) => t.id === targetId),
  };
}
