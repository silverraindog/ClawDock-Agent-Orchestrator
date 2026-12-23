import type { MCPServerConfig, ModelPresetSnapshot, SkillItem } from '../../types';
import { getApiAuthHeaders, getLocalPresets, logApiFailure, saveLocalPresets } from './core';

export interface OfficialCatalogModelRef {
  id?: string;
  value?: string;
  name?: string;
  label?: string;
}

export async function fetchPresets(): Promise<ModelPresetSnapshot[]> {
  try {
    const res = await fetch('/api/presets', { headers: { Accept: 'application/json' } });
    if (!res.ok) return getLocalPresets();
    const data = await res.json();
    if (Array.isArray(data?.presets) && data.presets.length > 0) {
      saveLocalPresets(data.presets);
      return data.presets;
    }
    return getLocalPresets();
  } catch {
    return getLocalPresets();
  }
}

export async function persistPresetsToBackend(presets: ModelPresetSnapshot[]): Promise<boolean> {
  saveLocalPresets(presets);
  try {
    const res = await fetch('/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
      body: JSON.stringify({ presets })
    });
    return res.ok;
  } catch {
    return false;
  }
}


export async function fetchOpenClawSkillsSync(): Promise<{
  success: boolean;
  skills: SkillItem[];
  mcpServers: MCPServerConfig[];
  isFallback: boolean;
  statusMessage: string;
}> {
  const candidateEndpoints = [
    '/api/openclaw/skills-sync',
    '/api/openclaw/skills',
    '/api/agents/openclaw/skills'
  ];

  for (const endpoint of candidateEndpoints) {
    try {
      const result = await fetch(endpoint, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' }
      });

      if (result.ok) {
        const data = await result.json();
        if (data && data.success) {
          return {
            success: true,
            skills: Array.isArray(data.skills) ? data.skills : [],
            mcpServers: Array.isArray(data.mcpServers) ? data.mcpServers : [],
            isFallback: false,
            statusMessage: 'Synchronized with OpenClaw VPS registry.'
          };
        }
      }
    } catch {
      // Try next endpoint
    }
  }

  return {
    success: false,
    skills: [],
    mcpServers: [],
    isFallback: true,
    statusMessage: 'Failed to synchronize skills registry. Retrying later.'
  };
}

/**
 * Fetch official MCP catalog from the registry.
 */
export async function fetchOfficialMcpCatalog(): Promise<{
  success: boolean;
  models: OfficialCatalogModelRef[];
  servers: MCPServerConfig[];
  mcpServers: MCPServerConfig[];
  isFallback: boolean;
  statusMessage: string;
}> {
  try {
    const result = await fetch('/api/mcp/official-catalog', {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' }
    });

    if (result.ok) {
      const data = await result.json();
      const serversList = Array.isArray(data?.servers)
        ? data.servers
        : Array.isArray(data?.mcpServers)
        ? data.mcpServers
        : [];
      return {
        success: true,
        models: Array.isArray(data?.models) ? data.models : [],
        servers: serversList,
        mcpServers: serversList,
        isFallback: false,
        statusMessage: 'Official MCP catalog synchronized.'
      };
    }
  } catch {
    // Fallback below
  }

  return {
    success: false,
    models: [],
    servers: [],
    mcpServers: [],
    isFallback: true,
    statusMessage: 'Failed to fetch official MCP catalog.'
  };
}

/**
 * Validates persistence schema and returns mismatches.
 */
