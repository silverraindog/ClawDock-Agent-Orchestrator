import type * as d3 from 'd3';
import type { AgentId, AgentTaskItem, EverOSMemoryItem } from '../../types';

export type VizMode = 'graph' | 'treemap' | 'matrix';
export type TreemapGroupBy = 'agent' | 'type' | 'task';

export interface D3GraphNode extends d3.SimulationNodeDatum {
  id: string;
  type: 'memory' | 'task';
  title: string;
  subtitle: string;
  categoryOrType: string;
  agentId?: AgentId | 'everos-daemon' | 'user' | 'system';
  weight: number;
  data: EverOSMemoryItem | AgentTaskItem;
  color: string;
  radius: number;
  linkCount: number;
}

export interface D3GraphLink extends d3.SimulationLinkDatum<D3GraphNode> {
  id: string;
  source: string | D3GraphNode;
  target: string | D3GraphNode;
  weight: number;
  reason: string;
  accessFrequency: number;
}

export interface TreemapLeafContext {
  mem: EverOSMemoryItem;
  task: AgentTaskItem;
  link: D3GraphLink;
}

export interface HierarchyDatum {
  name: string;
  id?: string;
  type?: 'root' | 'group' | 'memory' | 'task_leaf';
  weight?: number;
  reason?: string;
  agentId?: string;
  category?: string;
  children?: HierarchyDatum[];
  data?: EverOSMemoryItem | AgentTaskItem | TreemapLeafContext;
}

export function isTreemapLeafContext(
  value: HierarchyDatum['data']
): value is TreemapLeafContext {
  return Boolean(value && typeof value === 'object' && 'mem' in value && 'task' in value && 'link' in value);
}
