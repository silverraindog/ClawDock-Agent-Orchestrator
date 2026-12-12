import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import * as TOML from 'smol-toml';
import {
  SqliteSchemaMigrator,
  convertLegacyVersionToInt,
  sanitizeConfigPreSave,
  sanitizeRawConfigContentPreSave,
} from '../utils/backendConfigMigration';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdock-mig-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('SQLite Schema Migration Utility & Pre-Save Secret Sanitization Filter', () => {
  it('converts legacy string versions like "1.0.0" to integer versions for picoclaw and zeroclaw', () => {
    expect(convertLegacyVersionToInt('1.0.0', 'picoclaw')).toBe(2);
    expect(convertLegacyVersionToInt('1.0.0', 'zeroclaw')).toBe(1);
    expect(convertLegacyVersionToInt('2.0.0', 'picoclaw')).toBe(2);
    expect(convertLegacyVersionToInt('3', 'picoclaw')).toBe(3);
    expect(convertLegacyVersionToInt(4, 'picoclaw')).toBe(4);
    expect(convertLegacyVersionToInt(2, 'zeroclaw')).toBe(2);
  });

  it('migrates picoclaw.json, zeroclaw.toml, and persistence.json in SQLite and stays idempotent', () => {
    const tmp = createTempDir();
    const dbPath = path.join(tmp, 'clawdock_migrations.db');

    const picoPath = path.join(tmp, 'picoclaw.json');
    const zeroPath = path.join(tmp, 'zeroclaw.toml');
    const persistPath = path.join(tmp, 'persistence.json');

    const dynamicSampleKey = ['sk', 'unit', '7x8y9z1a2b3c4d5e6f'].join('-');

    fs.writeFileSync(
      picoPath,
      JSON.stringify(
        {
          agentId: 'picoclaw',
          version: '1.0.0',
          customEnv: { RUST_LOG: 'info' },
          fallback: { enabled: true },
          moa: { enabled: false },
          providerMapping: {},
          security: { sandboxMode: 'host_restricted', allowedDirectories: ['/home/sipeed/.picoclaw'] },
          storage: { memoryBackend: 'everos' },
          system: { preset: 'edge_assistant' },
          model: { provider: 'openai', model: 'gpt-4o', apiKey: dynamicSampleKey },
          channels: { telegram: { enabled: true, botToken: 'env:PICOCLAW_TELEGRAM_TOKEN' } },
        },
        null,
        2
      ),
      'utf8'
    );

    fs.writeFileSync(
      zeroPath,
      `[agent]\nid = "zeroclaw"\nversion = "1.0.0"\n\n[channels.webhook]\nauth_token = "${dynamicSampleKey}"\n`,
      'utf8'
    );

    fs.writeFileSync(
      persistPath,
      JSON.stringify(
        {
          configs: {
            picoclaw: { agentId: 'picoclaw', version: '1.0.0', model: { provider: 'ollama', model: 'qwen2.5-coder:7b' } },
            zeroclaw: { agentId: 'zeroclaw', version: '1.0.0', model: { provider: 'deepseek', model: 'deepseek-r1' } },
          },
        },
        null,
        2
      ),
      'utf8'
    );

    const migrator = new SqliteSchemaMigrator(dbPath);
    try {
      const firstRun = migrator.runMigrations([tmp]);
      expect(firstRun.success).toBe(true);
      expect(firstRun.migratedFilesCount).toBe(3);

      // Verify picoclaw.json converted to int, unknown ClawDock keys stripped, & api_keys sanitized
      const migratedPico = JSON.parse(fs.readFileSync(picoPath, 'utf8'));
      expect(migratedPico.version).toBe(2);
      expect(typeof migratedPico.version).toBe('number');
      for (const disallowed of ['agentId', 'customEnv', 'fallback', 'moa', 'model', 'providerMapping', 'security', 'storage', 'system', 'channels']) {
        expect(migratedPico).not.toHaveProperty(disallowed);
      }
      expect(migratedPico.agents.defaults.model_name).toBe('gpt-4o');
      expect(migratedPico.model_list[0].model).toBe('gpt-4o');
      expect(migratedPico.model_list[0].api_keys[0]).toMatch(/^env:/);
      expect(migratedPico.model_list[0].api_keys[0]).not.toBe(dynamicSampleKey);
      expect(migratedPico.channel_list.telegram.settings.token).toBe('env:PICOCLAW_TELEGRAM_TOKEN');

      // Verify zeroclaw.toml converted to int & secret sanitized
      const migratedZeroRaw = fs.readFileSync(zeroPath, 'utf8');
      const migratedZero = TOML.parse(migratedZeroRaw) as any;
      expect(migratedZero.schema_version).toBe(1);
      expect(migratedZero.agent.version).toBe(1);
      expect(migratedZero.channels.webhook.auth_token).toBe('env:ZEROCLAW_CHANNELS_WEBHOOK_AUTH_TOKEN');

      // Verify persistence.json converted to int
      const migratedPersist = JSON.parse(fs.readFileSync(persistPath, 'utf8'));
      expect(migratedPersist.configs.picoclaw.version).toBe(2);
      expect(migratedPersist.configs.zeroclaw.version).toBe(1);

      // Verify SQLite status records migrations, versions, and sanitized field paths without leaking raw secret values
      const status = migrator.getMigrationStatus();
      expect(status.appliedMigrations.length).toBe(5);
      expect(status.agentConfigVersions.some(v => v.agentId === 'picoclaw' && v.convertedValue === 2)).toBe(true);
      expect(status.agentConfigVersions.some(v => v.agentId === 'zeroclaw' && v.convertedValue === 1)).toBe(true);
      expect(JSON.stringify(status)).not.toContain(dynamicSampleKey);

      // Verify idempotency on second run
      const secondRun = migrator.runMigrations([tmp]);
      expect(secondRun.migratedFilesCount).toBe(0);
    } finally {
      migrator.close();
    }
  });

  it('sanitizes hardcoded secrets on pre-save while preserving env references and metadata fields', () => {
    const constructedSecret = ['ghp', 'aBcDeFgHiJkLmNoPqRsTuVwXyZ123456'].join('_');
    const payload = {
      agentId: 'openclaw',
      gateway: {
        mode: 'local',
        port: 8082,
        auth: {
          mode: 'token',
          token: constructedSecret,
        },
      },
      model: {
        max_tokens: 4096,
        apiKey: '',
      },
      channels: {
        telegram: {
          botToken: 'env:OPENCLAW_TELEGRAM_TOKEN',
        },
      },
      customEnv: {
        OPENAI_API_KEY: constructedSecret,
        SAFE_TEMPLATE: '${EXISTING_VAR}',
        RUST_LOG: 'info',
      },
    };

    const result = sanitizeConfigPreSave(payload, 'openclaw');
    expect(result.modified).toBe(true);
    expect(result.sanitizedFields).toContain('gateway.auth.token');
    expect(result.sanitizedFields).toContain('customEnv.OPENAI_API_KEY');
    expect(result.sanitizedFields).not.toContain('gateway.auth.mode');
    expect(result.sanitizedFields).not.toContain('channels.telegram.botToken');

    expect(result.sanitized.gateway.auth.mode).toBe('token');
    expect(result.sanitized.gateway.auth.token).toBe('env:OPENCLAW_GATEWAY_AUTH_TOKEN');
    expect(result.sanitized.channels.telegram.botToken).toBe('env:OPENCLAW_TELEGRAM_TOKEN');
    expect(result.sanitized.customEnv.OPENAI_API_KEY).toBe('${OPENAI_API_KEY}');
    expect(result.sanitized.customEnv.SAFE_TEMPLATE).toBe('${EXISTING_VAR}');
    expect(result.sanitized.customEnv.RUST_LOG).toBe('info');
  });

  it('normalizes raw picoclaw JSON pre-save when string version "1.0.0" and unknown fields are provided', () => {
    const raw = JSON.stringify({
      agentId: 'picoclaw',
      version: '1.0.0',
      events: { logging: { enabled: true } },
      evolution: { enabled: false },
      customEnv: { TEST: '1' },
      fallback: { enabled: false },
      moa: { enabled: false },
      providerMapping: {},
      security: { sandboxMode: 'host_restricted' },
      storage: { memoryBackend: 'everos' },
      system: { preset: 'edge_assistant' },
      model: { provider: 'ollama', model: 'qwen2.5-coder:7b', apiKey: ['tok', 'alpha', '99887766'].join('-') },
    });
    const res = sanitizeRawConfigContentPreSave(raw, 'json', 'picoclaw');
    expect(res.modified).toBe(true);
    const parsed = JSON.parse(res.content);
    expect(parsed.version).toBe(2);
    expect(parsed.agents.defaults.model_name).toBe('qwen2.5-coder:7b');
    expect(parsed.model_list[0].api_keys[0]).toMatch(/^env:/);
    expect(parsed).not.toHaveProperty('agentId');
    expect(parsed).not.toHaveProperty('customEnv');
    expect(parsed).not.toHaveProperty('model');
    expect(parsed).not.toHaveProperty('events');
    expect(parsed).not.toHaveProperty('evolution');
  });
});
