/**
 * First-run host filesystem & Docker readiness inspector for ClawDock.
 * Checks Docker control socket availability, /opt/bots/home/<agent> bind paths,
 * everos.toml file-vs-directory integrity, and env secret presence (booleans only).
 */

import fs from 'node:fs';
import path from 'node:path';
import { hasDockerControlChannel, resolveDockerSocketPath } from './dockerControl';

export interface HostAgentDirCheck {
  agentId: string;
  hostDir: string;
  dirExists: boolean;
  configPath: string;
  configExists: boolean;
  configSizeBytes: number;
  runtimeDataPath: string;
  runtimeConfigExists: boolean;
  status: 'ready' | 'missing_config' | 'missing_dir';
}

export interface HostEnvCheck {
  key: string;
  present: boolean;
  source: string | null;
  requiredFor: string;
}

export interface HostReadinessReport {
  success: boolean;
  ready: boolean;
  dockerAvailable: boolean;
  socketPath: string;
  baseBotsHome: string;
  agentDirs: HostAgentDirCheck[];
  everosToml: {
    path: string;
    exists: boolean;
    isRegularFile: boolean;
    isDirectory: boolean;
    sizeBytes: number;
    status: 'ready' | 'directory_conflict' | 'missing';
    warning: string | null;
  };
  envSecrets: HostEnvCheck[];
  remediationCommands: string[];
  checkedAt: string;
}

export interface InspectHostReadinessOptions {
  baseBotsHome?: string;
  dataClawdockDir?: string;
  everosTomlPath?: string;
  envFileCandidates?: string[];
  envMap?: Record<string, string | undefined>;
  dockerAvailableOverride?: boolean;
  socketPathOverride?: string;
}

const AGENT_HOME_SPECS = [
  {
    agentId: 'hermes-agent',
    dirName: 'hermes-agent',
    configRelPaths: ['config.yaml', '.hermes/config.yaml'],
    runtimeFileName: 'hermes-config.yaml',
  },
  {
    agentId: 'zeroclaw',
    dirName: 'zeroclaw',
    configRelPaths: ['config.toml', '.zeroclaw/config.toml'],
    runtimeFileName: 'zeroclaw-config.toml',
  },
  {
    agentId: 'openclaw',
    dirName: 'openclaw',
    configRelPaths: ['.openclaw/openclaw.json', 'openclaw.json'],
    runtimeFileName: 'openclaw.json',
  },
  {
    agentId: 'picoclaw',
    dirName: 'picoclaw',
    configRelPaths: ['.picoclaw/config.json', 'config.json'],
    runtimeFileName: 'picoclaw-config.json',
  },
] as const;

const TRACKED_ENV_KEYS: Array<{ key: string; requiredFor: string }> = [
  { key: 'OPENCLAW_GATEWAY_TOKEN', requiredFor: 'OpenClaw gateway authentication & ClawDock WS control' },
  { key: 'EVEROS_BASE_URL', requiredFor: 'EverOS memory API URL reached by in-container stdio everos-mcp' },
  { key: 'EVEROS_USER_ID', requiredFor: 'Per-agent EverOS memory namespace identifier (hermes/zeroclaw/openclaw/picoclaw)' },
  { key: 'HERMES_GATEWAY_TOKEN', requiredFor: 'Hermes Agent gateway/bot runtime' },
  { key: 'ZEROCLAW_GATEWAY_TOKEN', requiredFor: 'ZeroClaw daemon gateway runtime' },
  { key: 'PICOCLAW_GATEWAY_TOKEN', requiredFor: 'PicoClaw edge gateway runtime' },
];

function parseEnvFilePresence(filePath: string): Set<string> {
  const found = new Set<string>();
  try {
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      return found;
    }
    const content = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const clean = line.startsWith('export ') ? line.slice(7).trim() : line;
      const eqIdx = clean.indexOf('=');
      if (eqIdx <= 0) continue;
      const k = clean.slice(0, eqIdx).trim();
      const v = clean.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '').trim();
      if (k && v && !v.includes('changeme') && !v.includes('your_')) {
        found.add(k);
      }
    }
  } catch {
    // ignore unreadable env files
  }
  return found;
}

export function inspectHostReadiness(options: InspectHostReadinessOptions = {}): HostReadinessReport {
  const baseBotsHome = options.baseBotsHome || process.env.CLAWDOCK_BOTS_HOME || '/opt/bots/home';
  const dataClawdockDir = options.dataClawdockDir || path.join(process.cwd(), 'data', 'clawdock');
  const everosTomlPath =
    options.everosTomlPath || process.env.EVEROS_TOML_PATH || '/opt/bots/everos.toml';
  const socketPath = options.socketPathOverride ?? resolveDockerSocketPath();
  const dockerAvailable = options.dockerAvailableOverride ?? hasDockerControlChannel();
  const envMap = options.envMap ?? process.env;

  const envFileCandidates = options.envFileCandidates ?? [
    path.join(process.cwd(), '.env'),
    path.join(process.cwd(), '.env.local'),
    path.join(process.cwd(), '.env.openclaw'),
    '/opt/bots/.env',
    '/opt/bots/.env.openclaw',
  ];

  const envFileKeySources = new Map<string, string>();
  for (const filePath of envFileCandidates) {
    const keys = parseEnvFilePresence(filePath);
    for (const k of keys) {
      if (!envFileKeySources.has(k)) {
        envFileKeySources.set(k, path.basename(filePath));
      }
    }
  }

  const agentDirs: HostAgentDirCheck[] = AGENT_HOME_SPECS.map((spec) => {
    const hostDir = path.join(baseBotsHome, spec.dirName);
    let dirExists = false;
    try {
      dirExists = fs.existsSync(hostDir) && fs.statSync(hostDir).isDirectory();
    } catch {
      dirExists = false;
    }

    let resolvedConfigPath = path.join(hostDir, spec.configRelPaths[0]);
    let configExists = false;
    let configSizeBytes = 0;

    for (const rel of spec.configRelPaths) {
      const candidate = path.join(hostDir, rel);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          resolvedConfigPath = candidate;
          configExists = true;
          configSizeBytes = fs.statSync(candidate).size;
          break;
        }
      } catch {
        // continue checking fallback relative path
      }
    }

    const runtimeDataPath = path.join(dataClawdockDir, spec.runtimeFileName);
    let runtimeConfigExists = false;
    try {
      runtimeConfigExists = fs.existsSync(runtimeDataPath) && fs.statSync(runtimeDataPath).isFile();
    } catch {
      runtimeConfigExists = false;
    }

    const status: HostAgentDirCheck['status'] = !dirExists
      ? 'missing_dir'
      : configExists || runtimeConfigExists
        ? 'ready'
        : 'missing_config';

    return {
      agentId: spec.agentId,
      hostDir,
      dirExists,
      configPath: resolvedConfigPath,
      configExists,
      configSizeBytes,
      runtimeDataPath,
      runtimeConfigExists,
      status,
    };
  });

  let everosExists = false;
  let everosIsRegular = false;
  let everosIsDir = false;
  let everosSize = 0;
  try {
    if (fs.existsSync(everosTomlPath)) {
      const st = fs.statSync(everosTomlPath);
      everosExists = true;
      everosIsRegular = st.isFile();
      everosIsDir = st.isDirectory();
      everosSize = st.isFile() ? st.size : 0;
    }
  } catch {
    // ignore stat error
  }

  const everosStatus: HostReadinessReport['everosToml']['status'] = everosIsDir
    ? 'directory_conflict'
    : everosIsRegular
      ? 'ready'
      : 'missing';

  const everosWarning = everosIsDir
    ? `${everosTomlPath} is a directory (Docker creates a directory if the file didn't exist before compose up). Remove the directory and touch/create it as a regular TOML file.`
    : !everosExists
      ? `${everosTomlPath} does not exist yet; create it as a regular file before starting everos/everos-mcp.`
      : null;

  const envSecrets: HostEnvCheck[] = TRACKED_ENV_KEYS.map(({ key, requiredFor }) => {
    const processVal = envMap[key];
    const hasInProcess = typeof processVal === 'string' && processVal.trim().length > 0;
    const fileSource = envFileKeySources.get(key) || null;
    return {
      key,
      present: hasInProcess || Boolean(fileSource),
      source: hasInProcess ? 'process.env' : fileSource,
      requiredFor,
    };
  });

  const remediationCommands: string[] = [];
  const missingDirs = agentDirs.filter((d) => !d.dirExists).map((d) => d.hostDir);
  if (missingDirs.length > 0) {
    remediationCommands.push(`mkdir -p ${missingDirs.join(' ')}`);
  }
  if (everosIsDir) {
    remediationCommands.push(`rm -rf ${everosTomlPath} && touch ${everosTomlPath}`);
  } else if (!everosExists) {
    remediationCommands.push(`mkdir -p ${path.dirname(everosTomlPath)} && touch ${everosTomlPath}`);
  }
  if (!dockerAvailable) {
    remediationCommands.push(
      `docker compose up -d # ensure /var/run/docker.sock -> ${socketPath} is mounted`
    );
  }
  const missingSecrets = envSecrets.filter((s) => !s.present).map((s) => s.key);
  if (missingSecrets.length > 0) {
    remediationCommands.push(
      `# Populate missing env vars in .env / .env.openclaw: ${missingSecrets.join(', ')}`
    );
  }

  const allDirsReady = agentDirs.every((d) => d.dirExists);
  const ready = dockerAvailable && allDirsReady && everosStatus !== 'directory_conflict';

  return {
    success: true,
    ready,
    dockerAvailable,
    socketPath,
    baseBotsHome,
    agentDirs,
    everosToml: {
      path: everosTomlPath,
      exists: everosExists,
      isRegularFile: everosIsRegular,
      isDirectory: everosIsDir,
      sizeBytes: everosSize,
      status: everosStatus,
      warning: everosWarning,
    },
    envSecrets,
    remediationCommands,
    checkedAt: new Date().toISOString(),
  };
}
