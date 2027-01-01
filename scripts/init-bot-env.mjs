#!/usr/bin/env node
/**
 * Initializes default per-bot `.env` files under `data/bots-home/<agent>/.env`
 * (or a custom directory passed via `--home-root` / `CLAWDOCK_HOME_ROOT`).
 *
 * Idempotent and non-destructive: existing `.env` files are never overwritten.
 * Can be executed directly (`node scripts/init-bot-env.mjs`) or used as a
 * Vitest `globalSetup` module.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** @type {ReadonlyArray<readonly [string, string]>} */
export const DEFAULT_BOT_ENV_TARGETS = [
  ['hermes-agent', 'hermes'],
  ['zeroclaw', 'zeroclaw'],
  ['openclaw', 'openclaw'],
  ['picoclaw', 'picoclaw'],
];

/**
 * Ensures each managed bot directory has a `.env` file populated with default
 * EverOS environment variables without overwriting existing files.
 *
 * @param {{ homeRoot?: string; defaultUrl?: string }} [opts]
 * @returns {string[]} Absolute paths of newly created `.env` files.
 */
export function ensureBotEnvFiles(opts = {}) {
  const homeRoot = opts.homeRoot
    ? path.resolve(opts.homeRoot)
    : process.env.CLAWDOCK_HOME_ROOT
      ? path.resolve(process.env.CLAWDOCK_HOME_ROOT)
      : path.resolve(process.cwd(), 'data', 'bots-home');

  const rawUrl =
    opts.defaultUrl ||
    process.env.EVEROS_BASE_URL ||
    process.env.EVEROS_URL ||
    'http://everos:8888';
  const defaultUrl = rawUrl.trim().replace(/\/+$/, '') || 'http://everos:8888';

  const created = [];
  for (const [agentDir, userId] of DEFAULT_BOT_ENV_TARGETS) {
    const envPath = path.join(homeRoot, agentDir, '.env');
    if (fs.existsSync(envPath)) continue;
    fs.mkdirSync(path.dirname(envPath), { recursive: true, mode: 0o750 });
    const lines = [
      'MEMORY_BACKEND=everos',
      `EVEROS_URL=${defaultUrl}`,
      `EVEROS_ENDPOINT=${defaultUrl}`,
      `EVEROS_BASE_URL=${defaultUrl}`,
      `EVEROS_USER_ID=${userId}`,
      `EVEROS_STORAGE_DIR=/data/everos/memories/${agentDir}`,
      'EVEROS_HYBRID_MRAG_ALPHA=0.6',
    ];
    try {
      fs.writeFileSync(envPath, `${lines.join('\n')}\n`, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      });
      created.push(envPath);
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'EEXIST') {
        continue;
      }
      throw err;
    }
  }
  return created;
}

/**
 * Vitest globalSetup entry point.
 */
export default function setup() {
  ensureBotEnvFiles();
}

function parseCliArgs(argv) {
  /** @type {{ homeRoot?: string; defaultUrl?: string }} */
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--home-root' && argv[i + 1]) {
      opts.homeRoot = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--home-root=')) {
      opts.homeRoot = arg.slice('--home-root='.length);
    } else if (arg === '--everos-url' && argv[i + 1]) {
      opts.defaultUrl = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--everos-url=')) {
      opts.defaultUrl = arg.slice('--everos-url='.length);
    }
  }
  return opts;
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  const created = ensureBotEnvFiles(parseCliArgs(process.argv.slice(2)));
  if (created.length > 0) {
    console.log(
      `[init-bot-env] Created ${created.length} default bot .env file(s): ${created
        .map((p) => path.relative(process.cwd(), p))
        .join(', ')}`
    );
  } else {
    console.log('[init-bot-env] All default bot .env files already exist.');
  }
}
