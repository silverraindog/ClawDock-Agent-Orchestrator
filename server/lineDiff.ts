/**
 * Shared secret-redacting line-by-line unified diff and runtime persistence
 * readback inspection helpers for ClawDock native agent config files.
 */

import YAML from 'yaml';
import * as TOML from 'smol-toml';

export interface UnifiedDiffLine {
  type: 'context' | 'add' | 'remove';
  line: string;
  oldLineNo: number | null;
  newLineNo: number | null;
}

export interface UnifiedDiffSummary {
  hasChanges: boolean;
  addedCount: number;
  removedCount: number;
  lines: UnifiedDiffLine[];
}

const SECRET_KEY_VALUE_RE =
  /^(\s*(?:export\s+)?(?:["']?)[A-Za-z0-9_-]*(?:api[_-]?key|apikey|bot[_-]?token|access[_-]?token|auth[_-]?token|bearer[_-]?token|signing[_-]?secret|app[_-]?token|secret[_-]?key|password|passwd|secret|token|authorization)(?:["']?)\s*[:=]\s*)(.+)$/i;
const BEARER_OR_TOKEN_RE =
  /\b(sk-(?:or-|ant-|proj-)?[A-Za-z0-9_-]{10,}|evk[-_][A-Za-z0-9_-]{10,}|gsk_[A-Za-z0-9]{10,}|xox[baop]-[A-Za-z0-9-]{10,}|[MN][A-Za-z\d_-]{20,}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{25,}|\d{8,12}:[A-Za-z0-9_-]{30,})\b/g;

function isPlaceholderOrEnvRef(rawVal: string): boolean {
  const cleaned = rawVal.trim().replace(/^["']|["'],?$/g, '').trim();
  if (!cleaned || cleaned === 'null' || cleaned === '""' || cleaned === "''") return true;
  if (
    cleaned.startsWith('env:') ||
    cleaned.startsWith('$') ||
    cleaned.startsWith('${') ||
    cleaned.includes('***') ||
    cleaned.includes('••') ||
    /^<.*>$/.test(cleaned) ||
    /^(none|placeholder|changeme|your[_-]token[_-]here|local|token)$/i.test(cleaned)
  ) {
    return true;
  }
  return false;
}

export function redactSecretsInText(text: string): string {
  if (!text) return '';
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      let redacted = line.replace(BEARER_OR_TOKEN_RE, '[REDACTED]');
      const match = redacted.match(SECRET_KEY_VALUE_RE);
      if (match) {
        const [, prefix, rhs] = match;
        const trimmedRhs = rhs.trim();
        // Preserve trailing comma in JSON lines when masking
        const hasTrailingComma = trimmedRhs.endsWith(',');
        if (!isPlaceholderOrEnvRef(trimmedRhs) && !trimmedRhs.startsWith('{') && !trimmedRhs.startsWith('[')) {
          redacted = `${prefix}"[REDACTED]"${hasTrailingComma ? ',' : ''}`;
        }
      }
      return redacted;
    })
    .join('\n');
}

export function computeUnifiedLineDiff(
  currentText: string,
  proposedText: string,
  maxLines = 400
): UnifiedDiffSummary {
  const oldLines = redactSecretsInText(currentText).split('\n').slice(0, maxLines);
  const newLines = redactSecretsInText(proposedText).split('\n').slice(0, maxLines);
  if (oldLines.length > 0 && oldLines[oldLines.length - 1] === '') oldLines.pop();
  if (newLines.length > 0 && newLines[newLines.length - 1] === '') newLines.pop();

  const m = oldLines.length;
  const n = newLines.length;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const lines: UnifiedDiffLine[] = [];
  let i = 0;
  let j = 0;
  let addedCount = 0;
  let removedCount = 0;

  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      lines.push({ type: 'context', line: oldLines[i], oldLineNo: i + 1, newLineNo: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'remove', line: oldLines[i], oldLineNo: i + 1, newLineNo: null });
      removedCount++;
      i++;
    } else {
      lines.push({ type: 'add', line: newLines[j], oldLineNo: null, newLineNo: j + 1 });
      addedCount++;
      j++;
    }
  }
  while (i < m) {
    lines.push({ type: 'remove', line: oldLines[i], oldLineNo: i + 1, newLineNo: null });
    removedCount++;
    i++;
  }
  while (j < n) {
    lines.push({ type: 'add', line: newLines[j], oldLineNo: null, newLineNo: j + 1 });
    addedCount++;
    j++;
  }

  return {
    hasChanges: addedCount > 0 || removedCount > 0,
    addedCount,
    removedCount,
    lines,
  };
}

export interface PersistenceFactsSummary {
  parsedOk: boolean;
  parseError?: string;
  persistedModel: string | null;
  persistedProvider: string | null;
  mcpServersFound: string[];
  everosConfigured: boolean;
  everosTransport: string | null;
}

export function extractPersistenceFactsFromNative(
  agentId: string,
  nativeContent: string
): PersistenceFactsSummary {
  const empty: PersistenceFactsSummary = {
    parsedOk: false,
    persistedModel: null,
    persistedProvider: null,
    mcpServersFound: [],
    everosConfigured: false,
    everosTransport: null,
  };
  if (!nativeContent || !nativeContent.trim()) {
    return { ...empty, parseError: 'Empty configuration file' };
  }

  try {
    let doc: Record<string, any> = {};
    if (agentId === 'hermes-agent') {
      doc = (YAML.parse(nativeContent, { uniqueKeys: false }) || {}) as Record<string, any>;
    } else if (agentId === 'zeroclaw') {
      doc = (TOML.parse(nativeContent) || {}) as Record<string, any>;
    } else {
      doc = (JSON.parse(nativeContent) || {}) as Record<string, any>;
    }

    let model: string | null = null;
    let provider: string | null = null;
    const mcpNames = new Set<string>();
    let everosConfigured = false;
    let everosTransport: string | null = null;

    if (agentId === 'hermes-agent') {
      model =
        (typeof doc?.model?.default === 'string' && doc.model.default) ||
        (typeof doc?.model?.model === 'string' && doc.model.model) ||
        (typeof doc?.model?.model_name === 'string' && doc.model.model_name) ||
        (typeof doc?.model === 'string' ? doc.model : null);
      provider = typeof doc?.model?.provider === 'string' ? doc.model.provider : null;
      const serversObj = doc?.mcp_servers;
      if (serversObj && typeof serversObj === 'object' && !Array.isArray(serversObj)) {
        for (const [name, entry] of Object.entries<any>(serversObj)) {
          mcpNames.add(name);
          if (name.toLowerCase().includes('everos')) {
            everosConfigured = true;
            everosTransport = entry?.command ? 'stdio' : entry?.url ? 'http' : null;
          }
        }
      }
    } else if (agentId === 'zeroclaw') {
      const modelProviderRef =
        typeof doc?.agents?.main?.model_provider === 'string'
          ? doc.agents.main.model_provider.trim()
          : '';
      if (modelProviderRef && doc?.providers?.models && typeof doc.providers.models === 'object') {
        const [provKey, profileKey = 'default'] = modelProviderRef.split('.');
        const v4Entry = doc.providers.models?.[provKey]?.[profileKey];
        if (v4Entry && typeof v4Entry === 'object') {
          if (typeof v4Entry.model === 'string' && v4Entry.model.trim()) {
            model = v4Entry.model.trim();
          }
          provider = provKey || null;
        }
      }
      if (!model && doc?.providers?.models && typeof doc.providers.models === 'object') {
        for (const [provKey, profiles] of Object.entries<any>(doc.providers.models)) {
          if (profiles && typeof profiles === 'object') {
            for (const entry of Object.values<any>(profiles)) {
              if (entry && typeof entry.model === 'string' && entry.model.trim()) {
                model = entry.model.trim();
                provider = provider || provKey;
                break;
              }
            }
          }
          if (model) break;
        }
      }
      model =
        model ||
        (typeof doc?.default_model === 'string' && doc.default_model) ||
        (typeof doc?.model?.model === 'string' && doc.model.model) ||
        null;
      provider =
        provider ||
        (typeof doc?.default_provider === 'string' && doc.default_provider) ||
        (typeof doc?.model?.provider === 'string' && doc.model.provider) ||
        null;
      const servers = doc?.mcp?.servers;
      if (Array.isArray(servers)) {
        for (const entry of servers) {
          if (entry && typeof entry.name === 'string') {
            mcpNames.add(entry.name);
            if (entry.name.toLowerCase().includes('everos')) {
              everosConfigured = true;
              everosTransport = entry.transport || (entry.command ? 'stdio' : entry.url ? 'http' : null);
            }
          }
        }
      }
    } else if (agentId === 'openclaw') {
      const defaultsModel = doc?.agents?.defaults?.model;
      const primaryRef =
        typeof defaultsModel === 'string'
          ? defaultsModel
          : typeof defaultsModel?.primary === 'string'
            ? defaultsModel.primary
            : '';
      if (primaryRef.includes('/')) {
        const [p, ...rest] = primaryRef.split('/');
        provider = p;
        model = rest.join('/');
      } else if (primaryRef) {
        model = primaryRef;
      } else {
        model = typeof doc?.model?.model === 'string' ? doc.model.model : null;
        provider = typeof doc?.model?.provider === 'string' ? doc.model.provider : null;
      }

      const serversObj = doc?.mcp?.servers || doc?.mcpServers;
      if (serversObj && typeof serversObj === 'object' && !Array.isArray(serversObj)) {
        for (const [name, entry] of Object.entries<any>(serversObj)) {
          mcpNames.add(name);
          if (name.toLowerCase().includes('everos')) {
            everosConfigured = true;
            everosTransport = entry?.command ? 'stdio' : entry?.url ? 'http' : null;
          }
        }
      } else if (Array.isArray(serversObj)) {
        for (const entry of serversObj) {
          const n = entry?.name || entry?.id;
          if (typeof n === 'string' && n) {
            mcpNames.add(n);
            if (n.toLowerCase().includes('everos')) {
              everosConfigured = true;
              everosTransport = entry?.transport || (entry?.command ? 'stdio' : entry?.url ? 'http' : null);
            }
          }
        }
      }
    } else if (agentId === 'picoclaw') {
      model =
        (typeof doc?.agents?.defaults?.model_name === 'string' && doc.agents.defaults.model_name) ||
        (typeof doc?.model?.model === 'string' && doc.model.model) ||
        null;
      provider =
        (Array.isArray(doc?.model_list) && typeof doc.model_list[0]?.provider === 'string'
          ? doc.model_list[0].provider
          : null) ||
        (typeof doc?.model?.provider === 'string' ? doc.model.provider : null);
      const serversObj = doc?.tools?.mcp?.servers || doc?.mcpServers;
      if (serversObj && typeof serversObj === 'object' && !Array.isArray(serversObj)) {
        for (const [name, entry] of Object.entries<any>(serversObj)) {
          mcpNames.add(name);
          if (name.toLowerCase().includes('everos')) {
            everosConfigured = true;
            everosTransport = entry?.command ? 'stdio' : entry?.url ? 'http' : null;
          }
        }
      }
    }

    return {
      parsedOk: true,
      persistedModel: model,
      persistedProvider: provider,
      mcpServersFound: Array.from(mcpNames),
      everosConfigured,
      everosTransport,
    };
  } catch (err: unknown) {
    return {
      ...empty,
      parseError: err instanceof Error ? err.message : 'Unable to parse native config',
    };
  }
}
