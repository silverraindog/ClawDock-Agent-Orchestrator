import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConfigTab } from '../components/ConfigTab';
import { DEFAULT_CONFIGS } from '../data/defaults';
import { evaluateSaveReview } from '../utils/configDiff';
import { generateHermesYaml } from '../utils/configParser';
import { getAgentMcpSchemaSpec, upsertAgentMcpServer, parseAgentMcpFromNative } from '../utils/agentMcpSchema';
import type { LastKnownGoodConfigSnapshot } from '../types';

function read(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

describe('MCP & Native config save persistence flow', () => {
  it('forwards manualNativeContent through AppTabContent and stagedNativeDraftsRef in useConfigPersistence', () => {
    const appTabContentSrc = read('src/components/AppTabContent.tsx');
    expect(appTabContentSrc).not.toMatch(/onSaveConfig=\{\(restart\)\s*=>\s*void\s+onSaveConfig\(restart\)\}/);
    expect(appTabContentSrc).toContain('onSaveConfig={onSaveConfig}');
    expect(appTabContentSrc).toContain('stagedNativeContent={stagedNativeDrafts?.[selectedAgentId]}');

    const persistenceSrc = read('src/hooks/useConfigPersistence.ts');
    expect(persistenceSrc).toContain('stagedNativeDraftsRef?.current?.[selectedAgentId]');
    expect(persistenceSrc).toContain('onClearStagedNativeDraft?.(selectedAgentId)');

    const unsavedSrc = read('src/hooks/useUnsavedChanges.ts');
    expect(unsavedSrc).toContain('stagedNativeDrafts');
    expect(unsavedSrc).toContain("path: 'nativeConfig (raw)'");

    const routesAgentsSrc = read('python_backend/routes_agents.py');
    expect(routesAgentsSrc).toContain('def _sync_native_config_into_container(');
    expect(routesAgentsSrc).toContain('if blocked_active_targets and not container_synced:');
  });

  it('preserves Hermes mcp_servers and bearer auth headers when ConfigTab hydrates from staged or live snapshots', () => {
    const spec = getAgentMcpSchemaSpec('hermes-agent');
    expect(spec).toBeTruthy();

    const baseYaml = generateHermesYaml(DEFAULT_CONFIGS['hermes-agent']);
    const editedYaml = upsertAgentMcpServer(spec!, baseYaml, {
      name: 'everos',
      transport: 'http',
      url: 'http://everos-mcp:8765/mcp',
      args: [],
      enabled: true,
      authorizationHeader: 'Bearer ${EVEROS_API_KEY}',
    });

    const parsed = parseAgentMcpFromNative(spec!, editedYaml);
    expect(parsed.servers.some((s) => s.name === 'everos')).toBe(true);

    // Passing editedYaml as stagedNativeContent renders native tab with dirty indicator enabled
    const stagedHtml = renderToStaticMarkup(
      <ConfigTab
        agentId="hermes-agent"
        initialNative
        config={DEFAULT_CONFIGS['hermes-agent']}
        stagedNativeContent={editedYaml}
        onChangeConfig={vi.fn()}
        onSaveConfig={vi.fn()}
        onResetDefaults={vi.fn()}
        onResetToSaved={vi.fn()}
      />
    );
    expect(stagedHtml).toContain('config-dirty-indicator');
    expect(stagedHtml).toContain('everos-mcp:8765/mcp');
    expect(stagedHtml).toContain('Bearer ${EVEROS_API_KEY}');

    // Passing saved snapshot with nativeContent preserves MCP server across reloads even before live fetch completes
    const savedSnapshot: LastKnownGoodConfigSnapshot = {
      id: 'ckpt-hermes-1',
      agentId: 'hermes-agent',
      timestamp: '2026-12-27T08:00:00.000Z',
      displayTime: '08:00:00',
      model: DEFAULT_CONFIGS['hermes-agent'].model.model,
      provider: DEFAULT_CONFIGS['hermes-agent'].model.provider,
      config: DEFAULT_CONFIGS['hermes-agent'],
      nativeContent: editedYaml,
      format: 'yaml',
      note: 'Saved with MCP server',
    };

    const reloadHtml = renderToStaticMarkup(
      <ConfigTab
        agentId="hermes-agent"
        initialNative
        config={DEFAULT_CONFIGS['hermes-agent']}
        lastKnownGoodSnapshot={savedSnapshot}
        onChangeConfig={vi.fn()}
        onSaveConfig={vi.fn()}
        onResetDefaults={vi.fn()}
      />
    );
    expect(reloadHtml).not.toContain('config-dirty-indicator');
    expect(reloadHtml).toContain('everos-mcp:8765/mcp');
  });

  it('detects staged native MCP additions in evaluateSaveReview even when structured UI fields did not change', () => {
    const spec = getAgentMcpSchemaSpec('hermes-agent')!;
    const baseYaml = generateHermesYaml(DEFAULT_CONFIGS['hermes-agent']);
    const nextYaml = upsertAgentMcpServer(spec, baseYaml, {
      name: 'everos',
      transport: 'http',
      url: 'http://everos-mcp:8765/mcp',
      args: [],
      enabled: true,
      authorizationHeader: 'Bearer ${EVEROS_API_KEY}',
    });

    const review = evaluateSaveReview({
      agentId: 'hermes-agent',
      nextConfig: DEFAULT_CONFIGS['hermes-agent'],
      baselineConfig: DEFAULT_CONFIGS['hermes-agent'],
      manualNativeContent: nextYaml,
      baselineNativeContent: baseYaml,
      isContainerRunning: false,
      restartContainer: false,
    });

    expect(review.shouldPrompt).toBe(true);
    expect(review.reason).toBe('config-changed');
    expect(review.configDiff.some((entry) => entry.path === 'nativeConfig (raw)')).toBe(true);
  });

  it('preserves existing mcp_servers when generateHermesYaml regenerates from structured UI changes', () => {
    const spec = getAgentMcpSchemaSpec('hermes-agent')!;
    const initialYaml = upsertAgentMcpServer(
      spec,
      generateHermesYaml(DEFAULT_CONFIGS['hermes-agent']),
      {
        name: 'everos',
        transport: 'http',
        url: 'http://everos-mcp:8765/mcp',
        args: [],
        enabled: true,
        authorizationHeader: 'Bearer ${EVEROS_API_KEY}',
      }
    );

    const updatedCfg = JSON.parse(JSON.stringify(DEFAULT_CONFIGS['hermes-agent']));
    updatedCfg.model.model = 'qwen3:32b';

    const regenerated = generateHermesYaml(updatedCfg, initialYaml);
    const parsed = parseAgentMcpFromNative(spec, regenerated);
    expect(parsed.servers.some((s) => s.name === 'everos')).toBe(true);
    expect(regenerated).toContain('qwen3:32b');
    expect(regenerated).toContain('Bearer ${EVEROS_API_KEY}');
  });
});
