import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  scoreCommandPaletteAction,
  fuzzyScoreMatch,
  type CommandPaletteAction,
} from '../components/CommandPaletteModal';
import { buildCommandPaletteExtraActions } from '../utils/commandPaletteActions';
import { FailoverConfigCard } from '../components/fallback/FailoverConfigCard';
import { MoaModelMatrixSection } from '../components/fallback/MoaModelMatrixSection';
import { EverOSVizControlsBar } from '../components/everos/EverOSVizControlsBar';
import { EverOSAffinityMatrixTable } from '../components/everos/EverOSAffinityMatrixTable';
import type { D3GraphLink, D3GraphNode } from '../components/everos/relationshipVizTypes';
import type { AgentTaskItem, EverOSMemoryItem } from '../types';
import { DEFAULT_CONFIGS, INITIAL_AGENTS } from '../data/defaults';
import fs from 'node:fs';
import path from 'node:path';

describe('Exec Gating and Dry-Run Refactor Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('Fuzzy score algorithm and Command Palette actions', () => {
    it('scores exact matches higher than fuzzy subsequence matches', () => {
      const exactScore = fuzzyScoreMatch('docker', 'docker');
      const subseqScore = fuzzyScoreMatch('dck', 'docker');
      const nonMatchScore = fuzzyScoreMatch('xyz', 'docker');

      expect(exactScore).toBeGreaterThan(subseqScore);
      expect(subseqScore).toBeGreaterThan(0);
      expect(nonMatchScore).toBe(-1);
    });

    it('scores command palette actions by label, subtitle, and keywords', () => {
      const action: CommandPaletteAction = {
        id: 'nav-docker',
        label: 'Open Docker Hub',
        subtitle: 'Containers, compose, and daemon control',
        group: 'Navigation',
        keywords: 'containers socket daemon',
        onSelect: vi.fn(),
      };

      const titleMatch = scoreCommandPaletteAction('Docker', action);
      const keywordMatch = scoreCommandPaletteAction('socket', action);
      const missMatch = scoreCommandPaletteAction('quantum-physics', action);

      expect(titleMatch).toBeGreaterThan(0);
      expect(keywordMatch).toBeGreaterThan(0);
      expect(missMatch).toBe(-1);
    });

    it('scores label matches higher than subtitle-only matches', () => {
      const actionA: CommandPaletteAction = {
        id: 'action-a',
        label: 'Refresh Telemetry',
        subtitle: 'Perform action on active node',
        group: 'Actions',
        onSelect: vi.fn(),
      };
      const actionB: CommandPaletteAction = {
        id: 'action-b',
        label: 'Action Runner',
        group: 'Actions',
        onSelect: vi.fn(),
      };

      const scoreA = scoreCommandPaletteAction('Action', actionA);
      const scoreB = scoreCommandPaletteAction('Action', actionB);

      expect(scoreB).toBeGreaterThan(scoreA);
    });

    it('builds comprehensive command palette actions including lifecycle, dry-run, and repair', () => {
      const dummyAgent = INITIAL_AGENTS[0];
      const onNavigate = vi.fn();
      const onSaveConfig = vi.fn();
      const onStartAgent = vi.fn();
      const onStopAgent = vi.fn();
      const onRestartAgent = vi.fn();
      const onOpenDoctor = vi.fn();
      const onDryRunDiagnostic = vi.fn();

      const actions = buildCommandPaletteExtraActions({
        currentAgent: dummyAgent,
        selectedAgentId: dummyAgent.id,
        isDark: true,
        isCompact: false,
        menuLayout: 'stacked',
        operatorSession: null,
        tenants: [],
        onSaveConfig,
        onOpenSnapshotHistory: vi.fn(),
        onOpenConfigBundle: vi.fn(),
        onOpenShortcuts: vi.fn(),
        onNavigateTab: onNavigate,
        onDownloadSupportBundle: vi.fn(),
        onDetectAllAgents: vi.fn(),
        onStartAgent,
        onStopAgent,
        onRestartAgent,
        onDryRunDiagnostic,
        onOpenDoctor,
        onToggleTheme: vi.fn(),
        onToggleCompactMode: vi.fn(),
        onToggleMenuLayout: vi.fn(),
        onOpenProfile: vi.fn(),
        onSwitchTenant: vi.fn(),
      });

      const actionIds = actions.map((a) => a.id);
      expect(actionIds).toContain('action-dry-run-diagnostic');
      expect(actionIds).toContain('action-open-guided-repair');
      expect(actionIds).toContain('action-stop-active-agent');
      expect(actionIds).toContain('action-restart-active-agent');
      expect(actionIds).toContain('action-download-support-bundle');
    });
  });

  describe('Component renders for split modules', () => {
    it('renders FailoverConfigCard cleanly with strategy options and switches', () => {
      const cfg = DEFAULT_CONFIGS['hermes-agent'];
      const onChange = vi.fn();
      const onTest = vi.fn();

      const html = renderToStaticMarkup(
        <FailoverConfigCard
          fallbackConfig={cfg.fallback}
          showFallbackApiKey={false}
          onToggleShowFallbackApiKey={vi.fn()}
          fallbackTesting={false}
          fallbackTestResult={{ status: 'untested' }}
          onUpdateFallback={onChange}
          onTestFallbackConnection={onTest}
        />
      );

      expect(html).toContain('Failover Provider &amp; High-Availability Fallback');
      expect(html).toContain('Failover Trigger Strategy');
    });

    it('renders MoaModelMatrixSection with proposers and aggregator configuration', () => {
      const cfg = DEFAULT_CONFIGS['openclaw'];

      const html = renderToStaticMarkup(
        <MoaModelMatrixSection
          config={cfg}
          moaConfig={cfg.moa}
          isMoaEnabled={true}
          currentAggregator="gemma4-soul:latest"
          currentProposers={['deepseek-coder-v2:16b', 'qwen2.5-coder:7b']}
          providerMapping={{}}
          customEndpointUrls={{}}
          liveModelsMap={{}}
          loadingAlias={{}}
          newProposerInput=""
          selectedNewAlias="local-ollama"
          showEndpointOverrides={false}
          onChangeNewProposerInput={vi.fn()}
          onChangeSelectedNewAlias={vi.fn()}
          onToggleEndpointOverrides={vi.fn()}
          onApplyPreset={vi.fn()}
          onQueryLiveModels={vi.fn()}
          onInferAliasForModel={(m) => (m.includes('deepseek') ? 'local-ollama' : 'remote-openrouter')}
          onGetResolvedUrl={() => 'http://192.168.1.49:11434'}
          onUpdateModelAlias={vi.fn()}
          onUpdateAggregatorModel={vi.fn()}
          onAddProposerModel={vi.fn()}
          onRemoveProposerModel={vi.fn()}
          onReplaceProposerModel={vi.fn()}
          onUpdateCustomEndpoint={vi.fn()}
        />
      );

      expect(html).toContain('Mixture of Agents (MoE / MoA) Live Model Matrix');
      expect(html).toContain('Proposer Reference Models Mapping Matrix');
      expect(html).toContain('Consensus Aggregator Model');
    });

    it('renders EverOSVizControlsBar with search, view toggles, and zoom controls', () => {
      const html = renderToStaticMarkup(
        <EverOSVizControlsBar
          vizMode="graph"
          onChangeVizMode={vi.fn()}
          isSimulating={false}
          onSimulateReinforcement={vi.fn()}
          metrics={{
            totalLinks: 12,
            avgWeight: 0.82,
            totalMemories: 24,
            totalTasks: 8,
          }}
          simulationToast={null}
          searchQuery=""
          onChangeSearchQuery={vi.fn()}
          minWeight={0.1}
          onChangeMinWeight={vi.fn()}
          selectedAgentFilter="all"
          onChangeSelectedAgentFilter={vi.fn()}
          selectedTypeFilter="all"
          onChangeSelectedTypeFilter={vi.fn()}
          treemapGroupBy="agent"
          onChangeTreemapGroupBy={vi.fn()}
        />
      );

      expect(html).toContain('Search memories or tasks...');
      expect(html).toContain('Active Linkages:');
      expect(html).toContain('12');
    });

    it('renders EverOSAffinityMatrixTable with agent scores and memory links', () => {
      const mockMemories: EverOSMemoryItem[] = [
        {
          id: 'mem_1',
          title: 'Context Memory',
          content: 'Context Memory details',
          type: 'fact',
          sourceBot: 'hermes-agent',
          targetBots: ['all'],
          tags: ['context'],
          filePath: '/memories/context.md',
          createdAt: '2026-12-22T00:00:00.000Z',
          lastAccessed: '2026-12-22T00:00:00.000Z',
          accessCount: 5,
        },
      ];

      const mockTasks: AgentTaskItem[] = [
        {
          id: 'task_1',
          title: 'Task Alpha',
          description: 'Alpha task execution',
          agentId: 'hermes-agent',
          status: 'active',
          category: 'coding',
          startedAt: '2026-12-22T00:00:00.000Z',
          priority: 'high',
        },
      ];

      const mockNode: D3GraphNode = {
        id: 'mem_1',
        type: 'memory',
        title: 'Context Memory',
        subtitle: 'Fact memory chunk',
        categoryOrType: 'fact',
        agentId: 'hermes-agent',
        weight: 0.9,
        data: mockMemories[0],
        color: '#6366f1',
        radius: 18,
        linkCount: 1,
      };

      const mockTargetNode: D3GraphNode = {
        id: 'task_1',
        type: 'task',
        title: 'Task Alpha',
        subtitle: 'Active task',
        categoryOrType: 'coding',
        agentId: 'hermes-agent',
        weight: 0.8,
        data: mockTasks[0],
        color: '#10b981',
        radius: 20,
        linkCount: 1,
      };

      const mockLinks: D3GraphLink[] = [
        {
          id: 'link_1',
          source: mockNode,
          target: mockTargetNode,
          weight: 0.88,
          reason: 'Direct task reinforcement',
          accessFrequency: 5,
        },
      ];

      const html = renderToStaticMarkup(
        <EverOSAffinityMatrixTable
          links={mockLinks}
          memories={mockMemories}
          tasks={mockTasks}
          onSelectMemoryNode={vi.fn()}
        />
      );

      expect(html).toContain('Memory ↔ Task Relationship Affinity Matrix');
      expect(html).toContain('Task Alpha');
      expect(html).toContain('88%');
    });
  });

  describe('TypeScript Strictness and Codebase Hygiene', () => {
    it('verifies src/hooks/ and src/utils/api/ contain zero forbidden loose any types', () => {
      const hooksDir = path.resolve(process.cwd(), 'src/hooks');
      const apiDir = path.resolve(process.cwd(), 'src/utils/api');

      const hookFiles = fs.readdirSync(hooksDir).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'));
      const apiFiles = fs.readdirSync(apiDir).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'));

      const looseAnyRegex = /:\s*any\b|\bany\[\]|Record<[^,>]+,\s*any>|Object\.entries<any>/;

      const violations: string[] = [];

      for (const file of hookFiles) {
        const fullPath = path.join(hooksDir, file);
        const content = fs.readFileSync(fullPath, 'utf8');
        const lines = content.split('\n');
        lines.forEach((line, idx) => {
          if (looseAnyRegex.test(line)) {
            violations.push(`${file}:${idx + 1}: ${line.trim()}`);
          }
        });
      }

      for (const file of apiFiles) {
        const fullPath = path.join(apiDir, file);
        const content = fs.readFileSync(fullPath, 'utf8');
        const lines = content.split('\n');
        lines.forEach((line, idx) => {
          if (looseAnyRegex.test(line)) {
            violations.push(`${file}:${idx + 1}: ${line.trim()}`);
          }
        });
      }

      expect(violations).toEqual([]);
    });

    it('verifies that no files in src contain console.log or console.group', () => {
      const srcDir = path.resolve(process.cwd(), 'src');
      const files: string[] = [];

      function walk(dir: string) {
        for (const item of fs.readdirSync(dir)) {
          const p = path.join(dir, item);
          const stat = fs.statSync(p);
          if (stat.isDirectory()) {
            walk(p);
          } else if (p.endsWith('.ts') || p.endsWith('.tsx')) {
            files.push(p);
          }
        }
      }
      walk(srcDir);

      const logViolations: string[] = [];
      const consoleLogRegex = /\bconsole\.(log|group|groupCollapsed)\s*\(/;

      for (const file of files) {
        const content = fs.readFileSync(file, 'utf8');
        const lines = content.split('\n');
        lines.forEach((line, idx) => {
          if (consoleLogRegex.test(line)) {
            logViolations.push(`${path.relative(process.cwd(), file)}:${idx + 1}: ${line.trim()}`);
          }
        });
      }

      expect(logViolations).toEqual([]);
    });
  });
});
