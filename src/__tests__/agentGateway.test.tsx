import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AgentGatewayDockerSetup } from '../components/AgentGatewayDockerSetup';
import { GatewayTab } from '../components/GatewayTab';
import { DEFAULT_CONFIGS } from '../data/defaults';
import {
  AGENTGATEWAY_DEFAULT_SETTINGS,
  buildAgentGatewayComposeService,
  buildAgentGatewayDockerRunCommand,
  buildDefaultAgentGatewayYaml,
  getAgentGatewayAdminUiUrl,
  normalizeAgentGatewaySettings,
} from '../utils/agentGatewayTemplates';

describe('agentGatewayTemplates', () => {
  it('normalizes unsafe images, container names, and invalid ports back to safe defaults', () => {
    const normalized = normalizeAgentGatewaySettings({
      image: 'evil.example.com/malicious:latest',
      containerName: 'bad container; rm -rf /',
      configMode: 'binds',
      gatewayPort: 80,
      adminPort: 99999,
      sqliteEnabled: false,
    });

    expect(normalized.image).toBe(AGENTGATEWAY_DEFAULT_SETTINGS.image);
    expect(normalized.containerName).toBe(AGENTGATEWAY_DEFAULT_SETTINGS.containerName);
    expect(normalized.configMode).toBe('binds');
    expect(normalized.gatewayPort).toBe(3000);
    expect(normalized.adminPort).toBe(15000);
    expect(normalized.sqliteEnabled).toBe(false);
  });

  it('builds official standalone gateways YAML with sqlite database and UI', () => {
    const yaml = buildDefaultAgentGatewayYaml(AGENTGATEWAY_DEFAULT_SETTINGS);
    expect(yaml).toContain('url: sqlite:///data/data.db');
    expect(yaml).toContain('gateways:');
    expect(yaml).toContain('port: 4000');
    expect(yaml).toContain('ui:');
  });

  it('builds binds YAML with Mcp-Session-Id CORS and adminAddr', () => {
    const settings = normalizeAgentGatewaySettings({
      configMode: 'binds',
      gatewayPort: 3000,
      adminPort: 15000,
      sqliteEnabled: true,
    });
    const yaml = buildDefaultAgentGatewayYaml(settings);
    expect(yaml).toContain('adminAddr: 0.0.0.0:15000');
    expect(yaml).toContain('binds:');
    expect(yaml).toContain('port: 3000');
    expect(yaml).toContain('Mcp-Session-Id');
  });

  it('builds clawdock-mcp bridge YAML targeting hermes-agent and openclaw-gateway', () => {
    const settings = normalizeAgentGatewaySettings({
      configMode: 'clawdock-mcp',
      gatewayPort: 4000,
    });
    const yaml = buildDefaultAgentGatewayYaml(settings);
    expect(yaml).toContain('hermes-agent:8642');
    expect(yaml).toContain('openclaw-gateway:8082');
    expect(yaml).toContain('pathPrefix: /hermes');
    expect(yaml).toContain('pathPrefix: /openclaw');
  });

  it('builds docker run CLI command with docs-compliant flags and mounts', () => {
    const settings = normalizeAgentGatewaySettings({
      image: 'ghcr.io/agentgateway/agentgateway:latest',
      configMode: 'binds',
      gatewayPort: 3000,
      adminPort: 15000,
      exposeAdminPort: true,
      sqliteEnabled: true,
      useCurrentUser: true,
      readOnlyConfig: true,
      joinClawNetwork: true,
    });

    const cmd = buildAgentGatewayDockerRunCommand(settings);
    expect(cmd).toContain('--user "$(id -u):$(id -g)"');
    expect(cmd).toContain(':/config.yaml:ro');
    expect(cmd).toContain(':/data');
    expect(cmd).toContain('-p 3000:3000');
    expect(cmd).toContain('-p 127.0.0.1:15000:15000');
    expect(cmd).toContain('-e ADMIN_ADDR=0.0.0.0:15000');
    expect(cmd).toContain('--network claw-network');
    expect(cmd).toContain('ghcr.io/agentgateway/agentgateway:latest');
    expect(cmd).toContain('-f /config.yaml');
  });

  it('builds docker-compose service definition and resolves /ui URL', () => {
    const compose = buildAgentGatewayComposeService(AGENTGATEWAY_DEFAULT_SETTINGS);
    expect(compose.image).toBe('cr.agentgateway.dev/agentgateway:latest');
    expect(compose.command).toEqual(['-f', '/config.yaml']);
    expect(compose.ports).toContain('4000:4000');
    expect(compose.volumes).toContain('./data/agentgateway/config.yaml:/config.yaml');
    expect(compose.volumes).toContain('./data/agentgateway/data:/data');

    expect(getAgentGatewayAdminUiUrl(AGENTGATEWAY_DEFAULT_SETTINGS)).toBe('http://localhost:4000/ui');
    expect(
      getAgentGatewayAdminUiUrl(
        normalizeAgentGatewaySettings({ configMode: 'binds', gatewayPort: 3000, adminPort: 15000 })
      )
    ).toBe('http://localhost:15000/ui');
  });
});

describe('AgentGateway UI components', () => {
  it('renders AgentGatewayDockerSetup with mode cards, config.yaml editor, and docker CLI preview', () => {
    const html = renderToStaticMarkup(<AgentGatewayDockerSetup onAddToast={vi.fn()} />);
    expect(html).toContain('AgentGateway Standalone Docker');
    expect(html).toContain('Standalone Gateway &amp; UI');
    expect(html).toContain('Listener Binds &amp; CORS');
    expect(html).toContain('ClawDock Agent Bridge');
    expect(html).toContain('sqlite:///data/data.db');
    expect(html).toContain('cr.agentgateway.dev/agentgateway:latest');
  });

  it('renders GatewayTab with both AgentGateway (Docker) and OpenClaw Gateway subtabs', () => {
    const html = renderToStaticMarkup(
      <GatewayTab
        selectedAgentId="openclaw"
        config={DEFAULT_CONFIGS.openclaw}
        onUpdateConfig={vi.fn()}
        onSaveConfig={vi.fn()}
      />
    );
    expect(html).toContain('AgentGateway (Docker)');
    expect(html).toContain('OpenClaw Gateway');
    expect(html).toContain('AgentGateway Standalone Docker');
  });
});
