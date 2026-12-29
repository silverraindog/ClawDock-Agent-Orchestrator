export interface JsonSchemaFieldError {
  path: string;
  message: string;
}

export interface SchemaValidationResult {
  valid: boolean;
  parsedArgs: Record<string, unknown> | null;
  jsonError: string | null;
  fieldErrors: JsonSchemaFieldError[];
}

export interface SchemaParameterRow {
  name: string;
  typeLabel: string;
  required: boolean;
  constraints: string;
  description: string;
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function resolvePrimaryType(prop: Record<string, any>): string | string[] | null {
  if (typeof prop.type === 'string') return prop.type;
  if (Array.isArray(prop.type)) {
    const types = prop.type.filter((item): item is string => typeof item === 'string');
    return types.length > 0 ? types : null;
  }
  if (Array.isArray(prop.enum) && prop.enum.length > 0) {
    const sample = prop.enum[0];
    if (sample === null) return 'null';
    if (Array.isArray(sample)) return 'array';
    return typeof sample;
  }
  if (isPlainObject(prop.properties)) return 'object';
  if (isPlainObject(prop.items)) return 'array';
  return null;
}

function buildSampleValue(prop: Record<string, any>, key: string): unknown {
  if ('default' in prop && prop.default !== undefined) {
    return prop.default;
  }
  if (Array.isArray(prop.enum) && prop.enum.length > 0) {
    return prop.enum[0];
  }
  const rawType = resolvePrimaryType(prop);
  const type = Array.isArray(rawType)
    ? rawType.find((t) => t !== 'null') || rawType[0]
    : rawType;

  switch (type) {
    case 'string': {
      if (prop.format === 'uri' || prop.format === 'url') return 'https://example.com';
      if (prop.format === 'email') return 'user@example.com';
      if (prop.format === 'date') return '2026-01-01';
      if (prop.format === 'date-time') return '2026-01-01T00:00:00Z';
      if (typeof prop.const === 'string') return prop.const;
      return `sample_${key}`;
    }
    case 'integer': {
      const min = typeof prop.minimum === 'number' ? Math.ceil(prop.minimum) : 1;
      const max = typeof prop.maximum === 'number' ? Math.floor(prop.maximum) : min;
      return min <= max ? min : 1;
    }
    case 'number': {
      const min = typeof prop.minimum === 'number' ? prop.minimum : 1;
      const max = typeof prop.maximum === 'number' ? prop.maximum : min;
      return min <= max ? min : 1;
    }
    case 'boolean':
      return true;
    case 'array': {
      if (isPlainObject(prop.items)) {
        return [buildSampleValue(prop.items, `${key}_item`)];
      }
      return [];
    }
    case 'object': {
      if (isPlainObject(prop.properties)) {
        return buildSamplePayloadFromSchema(prop);
      }
      return {};
    }
    case 'null':
      return null;
    default:
      return 'const' in prop ? prop.const : '';
  }
}

export function buildSamplePayloadFromSchema(
  inputSchema: Record<string, any> | null | undefined
): Record<string, unknown> {
  if (!isPlainObject(inputSchema)) return {};
  const properties = isPlainObject(inputSchema.properties) ? inputSchema.properties : null;
  if (!properties) return {};

  const requiredSet = new Set<string>(
    Array.isArray(inputSchema.required)
      ? inputSchema.required.filter((item): item is string => typeof item === 'string')
      : []
  );

  const sample: Record<string, unknown> = {};
  for (const [key, rawProp] of Object.entries(properties)) {
    if (!isPlainObject(rawProp)) continue;
    const shouldInclude =
      requiredSet.has(key) ||
      'default' in rawProp ||
      Object.keys(properties).length <= 4;
    if (!shouldInclude) continue;
    sample[key] = buildSampleValue(rawProp, key);
  }
  return sample;
}

export function extractSchemaParameterRows(
  inputSchema: Record<string, any> | null | undefined
): SchemaParameterRow[] {
  if (!isPlainObject(inputSchema) || !isPlainObject(inputSchema.properties)) return [];
  const requiredSet = new Set<string>(
    Array.isArray(inputSchema.required)
      ? inputSchema.required.filter((item): item is string => typeof item === 'string')
      : []
  );

  return Object.entries(inputSchema.properties).map(([name, rawProp]) => {
    const prop = isPlainObject(rawProp) ? rawProp : {};
    const typeLabel = Array.isArray(prop.type)
      ? prop.type.join(' | ')
      : typeof prop.type === 'string'
        ? prop.type === 'array' && isPlainObject(prop.items) && typeof prop.items.type === 'string'
          ? `array<${prop.items.type}>`
          : prop.type
        : Array.isArray(prop.enum)
          ? 'enum'
          : 'any';

    const notes: string[] = [];
    if ('default' in prop && prop.default !== undefined) {
      notes.push(`default: ${JSON.stringify(prop.default)}`);
    }
    if (Array.isArray(prop.enum) && prop.enum.length > 0) {
      const preview = prop.enum.slice(0, 4).map((v: unknown) => JSON.stringify(v)).join(', ');
      notes.push(`enum: ${preview}${prop.enum.length > 4 ? '…' : ''}`);
    }
    if (typeof prop.minimum === 'number') notes.push(`min: ${prop.minimum}`);
    if (typeof prop.maximum === 'number') notes.push(`max: ${prop.maximum}`);
    if (typeof prop.minLength === 'number') notes.push(`minLen: ${prop.minLength}`);
    if (typeof prop.maxLength === 'number') notes.push(`maxLen: ${prop.maxLength}`);
    if (typeof prop.pattern === 'string') notes.push(`pattern: ${prop.pattern}`);
    if (typeof prop.format === 'string') notes.push(`format: ${prop.format}`);

    return {
      name,
      typeLabel,
      required: requiredSet.has(name),
      constraints: notes.join(' · ') || '—',
      description: typeof prop.description === 'string' ? prop.description : '',
    };
  });
}

function valueMatchesType(value: unknown, expected: string): boolean {
  switch (expected) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isPlainObject(value);
    case 'null':
      return value === null;
    default:
      return true;
  }
}

export function validatePayloadAgainstSchema(
  payloadText: string,
  inputSchema: Record<string, any> | null | undefined
): SchemaValidationResult {
  const trimmed = (payloadText ?? '').trim();
  if (!trimmed) {
    return {
      valid: false,
      parsedArgs: null,
      jsonError: 'Payload is empty. Enter a JSON object such as {}.',
      fieldErrors: [],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err: any) {
    return {
      valid: false,
      parsedArgs: null,
      jsonError: `Invalid JSON: ${err?.message || 'syntax error'}`,
      fieldErrors: [],
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      valid: false,
      parsedArgs: null,
      jsonError: 'Top-level arguments payload must be a JSON object ({ ... }).',
      fieldErrors: [],
    };
  }

  if (!isPlainObject(inputSchema)) {
    return { valid: true, parsedArgs: parsed, jsonError: null, fieldErrors: [] };
  }

  const fieldErrors: JsonSchemaFieldError[] = [];
  const properties = isPlainObject(inputSchema.properties) ? inputSchema.properties : {};
  const required = Array.isArray(inputSchema.required)
    ? inputSchema.required.filter((item): item is string => typeof item === 'string')
    : [];

  for (const reqKey of required) {
    if (!(reqKey in parsed) || parsed[reqKey] === undefined) {
      fieldErrors.push({
        path: reqKey,
        message: 'Required property is missing.',
      });
    }
  }

  if (inputSchema.additionalProperties === false) {
    for (const key of Object.keys(parsed)) {
      if (!(key in properties)) {
        fieldErrors.push({
          path: key,
          message: 'Unexpected property (additionalProperties is false).',
        });
      }
    }
  }

  for (const [key, rawProp] of Object.entries(properties)) {
    if (!(key in parsed) || parsed[key] === undefined) continue;
    if (!isPlainObject(rawProp)) continue;
    const value = parsed[key];

    if (typeof rawProp.type === 'string') {
      if (!valueMatchesType(value, rawProp.type)) {
        fieldErrors.push({
          path: key,
          message: `Expected type ${rawProp.type}.`,
        });
        continue;
      }
    } else if (Array.isArray(rawProp.type)) {
      const allowed = rawProp.type.filter((item): item is string => typeof item === 'string');
      if (allowed.length > 0 && !allowed.some((t) => valueMatchesType(value, t))) {
        fieldErrors.push({
          path: key,
          message: `Expected one of: ${allowed.join(', ')}.`,
        });
        continue;
      }
    }

    if (Array.isArray(rawProp.enum) && rawProp.enum.length > 0) {
      const matchesEnum = rawProp.enum.some((opt) => Object.is(opt, value) || JSON.stringify(opt) === JSON.stringify(value));
      if (!matchesEnum) {
        fieldErrors.push({
          path: key,
          message: `Value must be one of: ${rawProp.enum.map((o: unknown) => JSON.stringify(o)).join(', ')}.`,
        });
      }
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
      if (typeof rawProp.minimum === 'number' && value < rawProp.minimum) {
        fieldErrors.push({
          path: key,
          message: `Must be >= ${rawProp.minimum}.`,
        });
      }
      if (typeof rawProp.maximum === 'number' && value > rawProp.maximum) {
        fieldErrors.push({
          path: key,
          message: `Must be <= ${rawProp.maximum}.`,
        });
      }
    }

    if (typeof value === 'string') {
      if (typeof rawProp.minLength === 'number' && value.length < rawProp.minLength) {
        fieldErrors.push({
          path: key,
          message: `Length must be >= ${rawProp.minLength}.`,
        });
      }
      if (typeof rawProp.maxLength === 'number' && value.length > rawProp.maxLength) {
        fieldErrors.push({
          path: key,
          message: `Length must be <= ${rawProp.maxLength}.`,
        });
      }
    }
  }

  return {
    valid: fieldErrors.length === 0,
    parsedArgs: parsed,
    jsonError: null,
    fieldErrors,
  };
}

export function buildJsonRpcToolCallEnvelope(
  toolName: string,
  args: Record<string, unknown>,
  requestId = 2
): {
  jsonrpc: '2.0';
  id: number;
  method: 'tools/call';
  params: { name: string; arguments: Record<string, unknown> };
} {
  return {
    jsonrpc: '2.0',
    id: requestId,
    method: 'tools/call',
    params: {
      name: toolName,
      arguments: args,
    },
  };
}

export type SchemaFormControlKind = 'string' | 'enum' | 'integer' | 'number' | 'boolean' | 'json';

export interface SchemaFieldDescriptor {
  name: string;
  control: SchemaFormControlKind;
  required: boolean;
  description: string;
  enumValues?: unknown[];
  minimum?: number;
  maximum?: number;
  placeholder?: string;
}

export function extractSchemaFieldDescriptors(
  inputSchema: Record<string, any> | null | undefined
): SchemaFieldDescriptor[] {
  if (!isPlainObject(inputSchema) || !isPlainObject(inputSchema.properties)) return [];
  const requiredSet = new Set<string>(
    Array.isArray(inputSchema.required)
      ? inputSchema.required.filter((item): item is string => typeof item === 'string')
      : []
  );

  return Object.entries(inputSchema.properties).map(([name, rawProp]) => {
    const prop = isPlainObject(rawProp) ? rawProp : {};
    const description = typeof prop.description === 'string' ? prop.description : '';
    const required = requiredSet.has(name);

    if (Array.isArray(prop.enum) && prop.enum.length > 0) {
      return {
        name,
        control: 'enum',
        required,
        description,
        enumValues: prop.enum,
      };
    }

    const rawType = resolvePrimaryType(prop);
    const primary = Array.isArray(rawType)
      ? rawType.find((t) => t !== 'null') || rawType[0]
      : rawType;

    if (primary === 'boolean') {
      return { name, control: 'boolean', required, description };
    }
    if (primary === 'integer' || primary === 'number') {
      return {
        name,
        control: primary,
        required,
        description,
        ...(typeof prop.minimum === 'number' ? { minimum: prop.minimum } : {}),
        ...(typeof prop.maximum === 'number' ? { maximum: prop.maximum } : {}),
        placeholder: typeof prop.default === 'number' ? String(prop.default) : '',
      };
    }
    if (primary === 'array' || primary === 'object') {
      return {
        name,
        control: 'json',
        required,
        description,
        placeholder: primary === 'array' ? '[]' : '{}',
      };
    }

    return {
      name,
      control: 'string',
      required,
      description,
      placeholder:
        typeof prop.default === 'string'
          ? prop.default
          : prop.format === 'uri' || prop.format === 'url'
            ? 'https://example.com'
            : '',
    };
  });
}

export type InspectorAssertionKind =
  | 'not_error'
  | 'contains_text'
  | 'max_latency_ms'
  | 'json_key_exists';

export interface InspectorAssertion {
  id: string;
  kind: InspectorAssertionKind;
  value: string;
}

export interface InspectorPreset {
  id: string;
  name: string;
  toolName: string;
  agentId: string;
  transport: 'stdio' | 'http';
  command: string;
  args: string[];
  url: string;
  payloadText: string;
  assertions: InspectorAssertion[];
  updatedAt: string;
}

export interface AssertionEvalDetail {
  id: string;
  kind: InspectorAssertionKind;
  value: string;
  passed: boolean;
  reason: string;
}

export interface AssertionEvalSummary {
  passed: number;
  total: number;
  allPassed: boolean;
  details: AssertionEvalDetail[];
}

function getValueAtDotPath(root: unknown, dotPath: string): { found: boolean; value: unknown } {
  const parts = dotPath
    .split('.')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return { found: false, value: undefined };
  let cursor: any = root;
  for (const part of parts) {
    if (cursor === null || cursor === undefined || typeof cursor !== 'object') {
      return { found: false, value: undefined };
    }
    if (!Object.prototype.hasOwnProperty.call(cursor, part)) {
      return { found: false, value: undefined };
    }
    cursor = cursor[part];
  }
  return { found: true, value: cursor };
}

export function evaluateInspectorAssertions(
  result: {
    isError: boolean;
    latencyMs: number;
    rpcResponse: Record<string, any> | null;
    rawStdout?: string;
    message?: string;
  },
  assertions: InspectorAssertion[]
): AssertionEvalSummary {
  if (!Array.isArray(assertions) || assertions.length === 0) {
    return { passed: 0, total: 0, allPassed: true, details: [] };
  }

  const searchableText = JSON.stringify({
    rpcResponse: result.rpcResponse,
    rawStdout: result.rawStdout || '',
    message: result.message || '',
  }).toLowerCase();

  const details: AssertionEvalDetail[] = assertions.map((item) => {
    switch (item.kind) {
      case 'not_error': {
        const passed = !result.isError;
        return {
          ...item,
          passed,
          reason: passed ? 'Response completed without error' : 'Call returned an error state',
        };
      }
      case 'contains_text': {
        const needle = (item.value || '').trim().toLowerCase();
        if (!needle) {
          return { ...item, passed: false, reason: 'Assertion text is empty' };
        }
        const passed = searchableText.includes(needle);
        return {
          ...item,
          passed,
          reason: passed ? `Found "${item.value}" in response` : `Missing "${item.value}" in response`,
        };
      }
      case 'max_latency_ms': {
        const limit = Number(item.value);
        if (!Number.isFinite(limit) || limit <= 0) {
          return { ...item, passed: false, reason: 'Invalid max latency threshold' };
        }
        const passed = result.latencyMs <= limit;
        return {
          ...item,
          passed,
          reason: passed
            ? `${result.latencyMs}ms <= ${limit}ms`
            : `${result.latencyMs}ms exceeded ${limit}ms limit`,
        };
      }
      case 'json_key_exists': {
        const path = (item.value || '').trim();
        const check = getValueAtDotPath(result.rpcResponse, path);
        return {
          ...item,
          passed: check.found,
          reason: check.found ? `Key "${path}" exists` : `Key "${path}" not found in rpcResponse`,
        };
      }
      default:
        return { ...item, passed: false, reason: 'Unknown assertion kind' };
    }
  });

  const passed = details.filter((d) => d.passed).length;
  return {
    passed,
    total: details.length,
    allPassed: passed === details.length,
    details,
  };
}

export const INSPECTOR_HISTORY_STORAGE_KEY = 'clawdock_mcp_inspector_history_v1';
export const INSPECTOR_PRESETS_STORAGE_KEY = 'clawdock_mcp_inspector_presets_v1';

export function loadLocalInspectorHistory<T>(): T[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(INSPECTOR_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 30) : [];
  } catch {
    return [];
  }
}

export function saveLocalInspectorHistory<T>(items: T[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(INSPECTOR_HISTORY_STORAGE_KEY, JSON.stringify(items.slice(0, 30)));
  } catch {
    // ignore storage quota errors
  }
}

export function loadLocalInspectorPresets(): InspectorPreset[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(INSPECTOR_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 50) : [];
  } catch {
    return [];
  }
}

export function saveLocalInspectorPresets(items: InspectorPreset[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(INSPECTOR_PRESETS_STORAGE_KEY, JSON.stringify(items.slice(0, 50)));
  } catch {
    // ignore storage quota errors
  }
}
