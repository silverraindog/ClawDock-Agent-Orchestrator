import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it, afterEach } from 'vitest';
import {
  createDefaultEverOSTomlConfig,
  loadRawEverOSTomlConfig,
  normalizeAndValidateEverOSTomlConfig,
  parseRawEverOSToml,
  readEverOSTomlFromDisk,
  writeEverOSTomlToDisk,
} from '../../server/everosToml';

describe('EverOS TOML config helpers', () => {
  const tempDirs: string[] = [];

  const makeTempDir = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'everos-toml-test-'));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes valid TOML, masks secrets on read, and preserves existing secrets on blank update', () => {
    const dir = makeTempDir();
    const initial = createDefaultEverOSTomlConfig();
    initial.server.hybrid_mrag_alpha = 0.75;
    initial.llm.api_key = 'placeholder-value-for-test-only';
    initial.rerank.enabled = true;

    const written = writeEverOSTomlToDisk(dir, initial);
    expect(written.apiKeyStatus.llm).toBe(true);
    expect(written.config.llm.api_key).toBe('');
    expect(written.rawToml).toContain('<REDACTED>');
    expect(written.rawToml).not.toContain('placeholder-value-for-test-only');

    const loaded = readEverOSTomlFromDisk(dir);
    expect(loaded.exists).toBe(true);
    expect(loaded.config.server.hybrid_mrag_alpha).toBe(0.75);
    expect(loaded.config.rerank.enabled).toBe(true);
    expect(loaded.apiKeyStatus.llm).toBe(true);
    expect(loaded.config.llm.api_key).toBe('');

    const existingRaw = loadRawEverOSTomlConfig(dir);
    const updated = normalizeAndValidateEverOSTomlConfig(
      {
        server: { log_level: 'debug' },
        llm: { model: 'openai/gpt-4.1', api_key: '' },
      },
      existingRaw
    );
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.config.server.log_level).toBe('debug');
      expect(updated.config.llm.model).toBe('openai/gpt-4.1');
      expect(updated.config.llm.api_key).toBe('placeholder-value-for-test-only');
    }

    const cleared = normalizeAndValidateEverOSTomlConfig(
      { llm: { api_key: '' } },
      existingRaw,
      { llm: true }
    );
    expect(cleared.ok).toBe(true);
    if (cleared.ok) {
      expect(cleared.config.llm.api_key).toBe('');
    }
  });

  it('rejects invalid base URLs and malformed raw TOML', () => {
    const base = createDefaultEverOSTomlConfig();
    const badUrl = normalizeAndValidateEverOSTomlConfig(
      { llm: { base_url: 'file:///etc/passwd' } },
      base
    );
    expect(badUrl.ok).toBe(false);

    const badToml = parseRawEverOSToml('[server\nport = broken', base);
    expect(badToml.ok).toBe(false);

    const envInterp = normalizeAndValidateEverOSTomlConfig(
      { llm: { base_url: '${OPENAI_BASE_URL}' } },
      base
    );
    expect(envInterp.ok).toBe(true);
  });

  it('preserves inode when updating an existing everos.toml file', () => {
    const dir = makeTempDir();
    const initial = createDefaultEverOSTomlConfig();
    const written1 = writeEverOSTomlToDisk(dir, initial);
    const inodeBefore = fs.statSync(written1.path).ino;

    initial.server.consolidation_interval_min = 45;
    writeEverOSTomlToDisk(dir, initial);
    const inodeAfter = fs.statSync(written1.path).ino;
    expect(inodeAfter).toBe(inodeBefore);
  });
});
