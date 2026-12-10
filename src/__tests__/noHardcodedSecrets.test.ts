import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIGS, DEFAULT_NATIVE_FILES, INITIAL_MCP_SERVERS } from '../data/defaults';
import { OPENCLAW_V2_CONFIG_DEFAULT } from '../data/openclawSchema';
import { generateHermesYaml, generateOpenClawJson, generateZeroClawToml } from '../utils/configParser';

const DISALLOWED_SECRET_LITERALS = [
  'openclaw_hub_token',
  'hermes_secret_token_99',
  'zeroclaw_auth_key',
  'picoclaw_token',
  'secure_bearer_token',
  'secret_token_123',
  'ghp_example_token_hidden',
  'BSA_example_key',
  'benchmark-dummy-key',
  'ollama-local',
];

describe('Secret & credential defaults', () => {
  it('omits hardcoded token and API key literals from default agent and MCP configurations', () => {
    const serialized = JSON.stringify({
      DEFAULT_CONFIGS,
      INITIAL_MCP_SERVERS,
      DEFAULT_NATIVE_FILES,
      OPENCLAW_V2_CONFIG_DEFAULT,
    });

    for (const literal of DISALLOWED_SECRET_LITERALS) {
      expect(serialized).not.toContain(literal);
    }

    expect(DEFAULT_CONFIGS['hermes-agent'].channels.webhook?.authToken).toBe('');
    expect(DEFAULT_CONFIGS['zeroclaw'].channels.webhook?.authToken).toBe('');
    expect(DEFAULT_CONFIGS['openclaw'].gateway?.auth?.token).toBe('');
    expect(DEFAULT_CONFIGS['picoclaw'].channels.webhook?.authToken).toBe('');
  });

  it('generates native configs without hardcoded fallback tokens', () => {
    const hermesYaml = generateHermesYaml(DEFAULT_CONFIGS['hermes-agent']);
    const zeroToml = generateZeroClawToml(DEFAULT_CONFIGS['zeroclaw']);
    const openclawJson = generateOpenClawJson(DEFAULT_CONFIGS['openclaw']);

    const combined = `${hermesYaml}\n${zeroToml}\n${openclawJson}`;
    for (const literal of DISALLOWED_SECRET_LITERALS) {
      expect(combined).not.toContain(literal);
    }
  });
});
