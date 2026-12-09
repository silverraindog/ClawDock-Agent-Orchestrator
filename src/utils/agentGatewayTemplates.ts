export type AgentGatewayConfigMode = 'gateways' | 'binds' | 'clawdock-mcp';

export interface AgentGatewaySettings {
  image: string;
  containerName: string;
  configMode: AgentGatewayConfigMode;
  gatewayPort: number;
  adminPort: number;
  exposeAdminPort: boolean;
  sqliteEnabled: boolean;
  useCurrentUser: boolean;
  readOnlyConfig: boolean;
  joinClawNetwork: boolean;
  hostConfigPath: string;
  hostDataDir: string;
}

export const AGENTGATEWAY_DEFAULT_SETTINGS: AgentGatewaySettings = {
  image: 'cr.agentgateway.dev/agentgateway:latest',
  containerName: 'agentgateway',
  configMode: 'gateways',
  gatewayPort: 4000,
  adminPort: 15000,
  exposeAdminPort: true,
  sqliteEnabled: true,
  useCurrentUser: true,
  readOnlyConfig: false,
  joinClawNetwork: true,
  hostConfigPath: './data/agentgateway/config.yaml',
  hostDataDir: './data/agentgateway/data',
};

export const AGENTGATEWAY_IMAGES: Array<{ id: string; label: string; registry: string }> = [
  {
    id: 'cr.agentgateway.dev/agentgateway:latest',
    label: 'cr.agentgateway.dev/agentgateway:latest (Docs Default)',
    registry: 'AgentGateway CR',
  },
  {
    id: 'ghcr.io/agentgateway/agentgateway:latest',
    label: 'ghcr.io/agentgateway/agentgateway:latest (GHCR)',
    registry: 'GitHub Container Registry',
  },
];

export const AGENTGATEWAY_SAFE_IMAGE_RE =
  /^(?:cr\.agentgateway\.dev\/agentgateway|ghcr\.io\/agentgateway\/agentgateway|cgr\.dev\/[A-Za-z0-9._-]+\/agentgateway)(?::[A-Za-z0-9._-]+)?$/;

export const AGENTGATEWAY_SAFE_CONTAINER_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;

export function normalizeAgentGatewaySettings(
  raw?: Partial<AgentGatewaySettings> | null
): AgentGatewaySettings {
  const base = { ...AGENTGATEWAY_DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object') return base;

  const image = typeof raw.image === 'string' && AGENTGATEWAY_SAFE_IMAGE_RE.test(raw.image.trim())
    ? raw.image.trim()
    : base.image;

  const containerName =
    typeof raw.containerName === 'string' && AGENTGATEWAY_SAFE_CONTAINER_NAME_RE.test(raw.containerName.trim())
      ? raw.containerName.trim()
      : base.containerName;

  const configMode: AgentGatewayConfigMode =
    raw.configMode === 'binds' || raw.configMode === 'clawdock-mcp' || raw.configMode === 'gateways'
      ? raw.configMode
      : base.configMode;

  const parsedGwPort = Number(raw.gatewayPort);
  const gatewayPort =
    Number.isInteger(parsedGwPort) && parsedGwPort >= 1024 && parsedGwPort <= 65535
      ? parsedGwPort
      : configMode === 'binds'
      ? 3000
      : base.gatewayPort;

  const parsedAdminPort = Number(raw.adminPort);
  const adminPort =
    Number.isInteger(parsedAdminPort) && parsedAdminPort >= 1024 && parsedAdminPort <= 65535
      ? parsedAdminPort
      : base.adminPort;

  return {
    image,
    containerName,
    configMode,
    gatewayPort,
    adminPort,
    exposeAdminPort: typeof raw.exposeAdminPort === 'boolean' ? raw.exposeAdminPort : base.exposeAdminPort,
    sqliteEnabled: typeof raw.sqliteEnabled === 'boolean' ? raw.sqliteEnabled : base.sqliteEnabled,
    useCurrentUser: typeof raw.useCurrentUser === 'boolean' ? raw.useCurrentUser : base.useCurrentUser,
    readOnlyConfig: typeof raw.readOnlyConfig === 'boolean' ? raw.readOnlyConfig : base.readOnlyConfig,
    joinClawNetwork: typeof raw.joinClawNetwork === 'boolean' ? raw.joinClawNetwork : base.joinClawNetwork,
    hostConfigPath: base.hostConfigPath,
    hostDataDir: base.hostDataDir,
  };
}

export function buildDefaultAgentGatewayYaml(settings: AgentGatewaySettings): string {
  const gwPort = Number(settings.gatewayPort) || 4000;
  const adminPort = Number(settings.adminPort) || 15000;

  if (settings.configMode === 'binds') {
    const lines = [
      'config:',
      ...(settings.sqliteEnabled ? ['  database:', '    url: sqlite:///data/data.db'] : []),
      `  adminAddr: 0.0.0.0:${adminPort}`,
      'binds:',
      `  - port: ${gwPort}`,
      '    listeners:',
      '      - name: default-listener',
      '        routes:',
      '          - policies:',
      '              cors:',
      '                allowOrigins:',
      '                  - "*"',
      '                allowHeaders:',
      '                  - "*"',
      '                exposeHeaders:',
      '                  - "Mcp-Session-Id"',
    ];
    return `${lines.join('\n')}\n`;
  }

  if (settings.configMode === 'clawdock-mcp') {
    const lines = [
      'config:',
      ...(settings.sqliteEnabled ? ['  database:', '    url: sqlite:///data/data.db'] : []),
      ...(settings.exposeAdminPort ? [`  adminAddr: 0.0.0.0:${adminPort}`] : []),
      'gateways:',
      '  default:',
      `    port: ${gwPort}`,
      'ui:',
      '  gateways:',
      '    - default',
      'binds:',
      '  - port: 3000',
      '    listeners:',
      '      - name: clawdock-agents',
      '        routes:',
      '          - name: hermes-agent',
      '            matches:',
      '              - path:',
      '                  pathPrefix: /hermes',
      '            backends:',
      '              - host: hermes-agent:8642',
      '          - name: openclaw-gateway',
      '            matches:',
      '              - path:',
      '                  pathPrefix: /openclaw',
      '            backends:',
      '              - host: openclaw-gateway:8082',
    ];
    return `${lines.join('\n')}\n`;
  }

  // Official Standalone Docker Quickstart (gateways + ui + sqlite)
  const lines: string[] = [];
  if (settings.sqliteEnabled) {
    lines.push('config:', '  database:', '    url: sqlite:///data/data.db');
  }
  lines.push(
    'gateways:',
    '  default:',
    `    port: ${gwPort}`,
    'ui:',
    '  gateways:',
    '    - default'
  );
  return `${lines.join('\n')}\n`;
}

export function getAgentGatewayAdminUiUrl(settings: AgentGatewaySettings, hostname = 'localhost'): string {
  const port =
    settings.configMode === 'binds' || (settings.exposeAdminPort && settings.adminPort !== settings.gatewayPort)
      ? settings.configMode === 'gateways'
        ? settings.gatewayPort
        : settings.adminPort
      : settings.gatewayPort;
  return `http://${hostname}:${port}/ui`;
}

export function buildAgentGatewayDockerRunCommand(settings: AgentGatewaySettings): string {
  const mountSuffix = settings.readOnlyConfig ? ':ro' : '';
  const parts: string[] = [
    `mkdir -p ${settings.hostDataDir}`,
    'docker run -d \\',
    `  --name ${settings.containerName} \\`,
  ];
  if (settings.useCurrentUser) {
    parts.push('  --user "$(id -u):$(id -g)" \\');
  }
  parts.push(`  -v "$PWD/${settings.hostConfigPath.replace(/^\.\//, '')}:/config.yaml${mountSuffix}" \\`);
  if (settings.sqliteEnabled) {
    parts.push(`  -v "$PWD/${settings.hostDataDir.replace(/^\.\//, '')}:/data" \\`);
  }
  parts.push(`  -p ${settings.gatewayPort}:${settings.gatewayPort} \\`);
  if (settings.exposeAdminPort && settings.adminPort !== settings.gatewayPort) {
    parts.push(`  -p 127.0.0.1:${settings.adminPort}:${settings.adminPort} \\`);
    parts.push(`  -e ADMIN_ADDR=0.0.0.0:${settings.adminPort} \\`);
  }
  if (settings.configMode === 'clawdock-mcp' && settings.gatewayPort !== 3000) {
    parts.push('  -p 3000:3000 \\');
  }
  if (settings.joinClawNetwork) {
    parts.push('  --network claw-network \\');
  }
  parts.push(`  ${settings.image} \\`);
  parts.push('  -f /config.yaml');
  return parts.join('\n');
}

export function buildAgentGatewayComposeService(settings: AgentGatewaySettings): Record<string, any> {
  const mountSuffix = settings.readOnlyConfig ? ':ro' : '';
  const volumes = [`${settings.hostConfigPath}:/config.yaml${mountSuffix}`];
  if (settings.sqliteEnabled) {
    volumes.push(`${settings.hostDataDir}:/data`);
  }

  const ports = [`${settings.gatewayPort}:${settings.gatewayPort}`];
  if (settings.exposeAdminPort && settings.adminPort !== settings.gatewayPort) {
    ports.push(`127.0.0.1:${settings.adminPort}:${settings.adminPort}`);
  }
  if (settings.configMode === 'clawdock-mcp' && settings.gatewayPort !== 3000) {
    ports.push('3000:3000');
  }

  const service: Record<string, any> = {
    image: settings.image,
    container_name: settings.containerName,
    restart: 'unless-stopped',
    command: ['-f', '/config.yaml'],
    ports,
    volumes,
  };

  if (settings.useCurrentUser) {
    service.user = '${UID:-1000}:${GID:-1000}';
  }

  if (settings.exposeAdminPort) {
    service.environment = [`ADMIN_ADDR=0.0.0.0:${settings.adminPort}`];
  }

  if (settings.joinClawNetwork) {
    service.networks = ['claw-network'];
  }

  return service;
}
