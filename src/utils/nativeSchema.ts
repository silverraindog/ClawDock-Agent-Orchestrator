import * as TOML from 'smol-toml';
import Ajv2020 from 'ajv/dist/2020';

export type Schema = Record<string, unknown>;

export const schemaUrls = {
  hermes: new URL('../../hermes-schema.json', import.meta.url).href,
  picoclaw: new URL('../../picoclaw-schema.json', import.meta.url).href,
  openclaw: new URL('../../openclaw-schema.json', import.meta.url).href,
  zeroclaw: new URL('../../zeroclaw-schema.json', import.meta.url).href,
};

export async function loadNativeSchema(agent: keyof typeof schemaUrls): Promise<Schema> {
  const response = await fetch(schemaUrls[agent]);
  if (!response.ok) throw new Error(`Could not load ${agent} schema (${response.status}).`);
  const data: unknown = await response.json();
  if (!isObject(data)) throw new Error(`Invalid ${agent} schema.`);
  return data;
}

function isObject(value: unknown): value is Schema {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// The PicoClaw input is an example, not a schema: never infer defaults or secrets.
export function exampleSchema(value: unknown): Schema {
  if (isObject(value)) {
    return {
      type: 'object',
      properties: Object.fromEntries(Object.entries(value).map(([key, child]) => [key, exampleSchema(child)])),
      additionalProperties: true,
    };
  }
  if (Array.isArray(value)) return { type: 'array' };
  if (value === null) return {};
  return { type: typeof value };
}

// Field names and types verified against PicoClaw pkg/config/config.go at bbf6893.
export function picoClawSchema(example: Schema): Schema {
  const inferred = exampleSchema(example);
  const properties = isObject(inferred.properties) ? inferred.properties : {};
  const extra: Record<string, Schema> = {
    isolation: { enabled: { type: 'boolean' }, expose_paths: { type: 'array' } },
    session: { identity_links: { type: 'object' }, dm_scope: { type: 'string' } },
    voice: { tts_model_name: { type: 'string' }, elevenlabs_api_key: { type: 'string' } },
    hooks: { builtins: { type: 'object' }, processes: { type: 'object' } },
  };
  for (const [section, fields] of Object.entries(extra)) {
    const existing = isObject(properties[section]) ? properties[section] : {};
    properties[section] = {
      ...existing,
      type: 'object',
      additionalProperties: true,
      properties: { ...(isObject(existing.properties) ? existing.properties : {}), ...fields },
    };
  }
  const heartbeat = properties.heartbeat;
  if (isObject(heartbeat) && isObject(heartbeat.properties) && isObject(heartbeat.properties.interval)) {
    heartbeat.properties.interval = { ...heartbeat.properties.interval, description: 'Interval in minutes (minimum 5).' };
  }
  return inferred;
}

export function schemaProperties(root: Schema, path: string[]): Record<string, Schema> {
  function resolve(node: unknown, seen: Set<string>): Schema {
    if (!isObject(node)) return {};
    let result: Schema = node;
    if (typeof node.$ref === 'string' && node.$ref.startsWith('#/') && !seen.has(node.$ref)) {
      const ref = node.$ref;
      const next = new Set(seen).add(ref);
      const target = ref.slice(2).split('/').reduce<unknown>((current, part) =>
        isObject(current) ? current[part.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined, root);
      result = { ...resolve(target, next), ...node };
    }
    for (const key of ['allOf', 'anyOf', 'oneOf']) {
      if (Array.isArray(result[key])) {
        const properties = result[key].reduce<Record<string, unknown>>((acc, item) => {
          const branch = resolve(item, seen);
          return { ...acc, ...(isObject(branch.properties) ? branch.properties : {}) };
        }, {});
        result = { ...result, properties: { ...properties, ...(isObject(result.properties) ? result.properties : {}) } };
      }
    }
    return result;
  }
  let node: Schema = resolve(root, new Set());
  for (const segment of path) {
    const properties = isObject(node.properties) ? node.properties : {};
    node = resolve(properties[segment] ?? node.additionalProperties, new Set());
  }
  const properties = isObject(node.properties) ? node.properties : {};
  return Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, resolve(value, new Set())]));
}

export function tomlCompletionContext(previous: string, line: string, column: number) {
  const before = line.slice(0, column - 1);
  if (line.slice(column - 1).trim()) return null;
  const match = before.match(/^(\s*)(\[?)([A-Za-z0-9_.-]*)$/);
  if (!match) return null;
  const [, indent, bracket, typed] = match;
  const table = previous.split('\n').reverse().find(item => /^\s*\[\[?[A-Za-z0-9_.-]+\]\]?\s*(?:#.*)?$/.test(item));
  const path = bracket ? typed.split('.').slice(0, -1) : table?.trim().match(/^\[\[?([A-Za-z0-9_.-]+)/)?.[1].split('.') || [];
  return { path, bracket: !!bracket, startColumn: indent.length + 1 };
}

const zeroValidators = new WeakMap<Schema, ReturnType<Ajv2020['compile']>>();
export function validateZeroClaw(content: string, schema: Schema): string[] {
  let parsed: unknown;
  try {
    parsed = TOML.parse(content);
  } catch (error) {
    return [error instanceof Error ? error.message : 'Invalid TOML.'];
  }
  let validator = zeroValidators.get(schema);
  if (!validator) {
    validator = new Ajv2020({ strict: false, validateFormats: false, allErrors: true }).compile(schema);
    zeroValidators.set(schema, validator);
  }
  if (validator(parsed)) return [];
  return (validator.errors || []).slice(0, 100).map(error =>
    `${error.instancePath || '/'} ${error.message || 'is invalid'}`);
}
