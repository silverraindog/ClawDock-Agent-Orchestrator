import { describe, expect, it } from 'vitest';
import picoExample from '../../picoclaw-schema.json';
import zeroSchema from '../../zeroclaw-schema.json';
import { picoClawSchema, schemaProperties, tomlCompletionContext, validateZeroClaw } from '../utils/nativeSchema';

describe('native configuration schemas', () => {
  it('offers example and verified upstream PicoClaw fields without example values', () => {
    const schema = picoClawSchema(picoExample);
    expect(schemaProperties(schema, ['heartbeat'])).toMatchObject({
      enabled: { type: 'boolean' },
      interval: { type: 'number', description: expect.stringContaining('minutes') },
    });
    expect(schemaProperties(schema, ['session'])).toHaveProperty('dm_scope');
    expect(schemaProperties(schema, ['isolation'])).toHaveProperty('expose_paths');
    expect(JSON.stringify(schema)).not.toContain('sk-your-openai-key');
    expect(JSON.stringify(schema)).not.toContain('"default":');
  });

  it('follows ZeroClaw references and validates TOML with the supplied schema', () => {
    expect(schemaProperties(zeroSchema, ['heartbeat'])).toHaveProperty('interval_minutes');
    expect(validateZeroClaw('[heartbeat]\nenabled = true\n', zeroSchema)).toEqual([]);
    expect(validateZeroClaw('[heartbeat]\nenabled = "yes"\n', zeroSchema).join(' ')).toContain('/heartbeat/enabled');
    expect(validateZeroClaw('[heartbeat\n', zeroSchema)).not.toEqual([]);
    expect(validateZeroClaw('flag = true', { type: 'object', properties: { flag: { type: 'string' } } })).not.toEqual([]);
  });

  it('handles nested TOML tables without replacing indentation or existing content', () => {
    expect(tomlCompletionContext('[gateway.dashboard_sign_in]\n', '  sess', 7)).toEqual({
      path: ['gateway', 'dashboard_sign_in'], bracket: false, startColumn: 3,
    });
    expect(tomlCompletionContext('', '[gateway.dash', 14)).toEqual({
      path: ['gateway'], bracket: true, startColumn: 1,
    });
    expect(tomlCompletionContext('', 'name = "value"', 5)).toBeNull();
    expect(tomlCompletionContext('', 'name', 3)).toBeNull();
    expect(tomlCompletionContext('', 'name # existing', 5)).toBeNull();
  });
});
