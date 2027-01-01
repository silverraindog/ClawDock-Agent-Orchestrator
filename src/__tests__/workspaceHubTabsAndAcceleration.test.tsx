import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LayoutDashboard, Settings, Cpu, Database, Box, Terminal } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import {
  WorkspaceHubTabs,
  type WorkspaceHubNavItem,
} from '../components/navigation/WorkspaceHubTabs';
import { INITIAL_AGENTS } from '../data/defaults';
import type { DockerSystemInfo } from '../types';
import {
  computeArrowStep,
  createTabKeyAccelerationState,
  handleAriaTabListKeyDown,
  type TabStepMeta,
} from '../utils/tabKeyboard';

const DUMMY_DOCKER: DockerSystemInfo = {
  daemonVersion: '26.1.0',
  socketPath: '/var/run/docker.sock',
  dockerAvailable: true,
  operatingSystem: 'Linux',
  environment: 'linux_native',
  runningContainers: 2,
  totalContainers: 4,
};

const HUB_NAV_ITEMS: WorkspaceHubNavItem[] = [
  { id: 'dashboard', hubId: 'overview', label: 'Command Center', icon: LayoutDashboard },
  { id: 'config', hubId: 'agents', label: 'Agents & Config', icon: Settings, badge: 2 },
  { id: 'skills', hubId: 'capabilities', label: 'Skills & MCP', icon: Cpu },
  { id: 'memory-backend', hubId: 'memory', label: 'Memory Hub', icon: Database },
  { id: 'docker', hubId: 'infrastructure', label: 'Infrastructure', icon: Box },
  { id: 'console', hubId: 'telemetry', label: 'Logs & Telemetry', icon: Terminal },
];

describe('Workspace hub tab indicator slide & keyboard arrow-key acceleration', () => {
  it('computes progressive arrow-key strides without 2-tab oscillation traps', () => {
    expect(computeArrowStep(1, 6, false)).toBe(1);
    expect(computeArrowStep(2, 6, false)).toBe(1);
    expect(computeArrowStep(3, 6, false)).toBe(2);
    // For 6 tabs, stride 3 would bounce 0 <-> 3; clamps cleanly to 2
    expect(computeArrowStep(6, 6, false)).toBe(2);
    // For 8 tabs, sustained repeats accelerate to 3
    expect(computeArrowStep(6, 8, false)).toBe(3);
    // Shift modifier accelerates immediately
    expect(computeArrowStep(1, 6, true)).toBe(2);
    expect(computeArrowStep(1, 2, true)).toBe(1);
  });

  it('accelerates held arrow repeats, Shift+Arrow, Ctrl/Meta+Arrow jumps, and numeric shortcuts', () => {
    const tabIds = ['dashboard', 'config', 'skills', 'memory-backend', 'docker', 'console'] as const;
    const selected: string[] = [];
    const focused: string[] = [];
    const stepHistory: TabStepMeta[] = [];
    const mockTabs = tabIds.map((id) => ({ focus: () => focused.push(id) }));

    const makeKeyEvent = (
      key: string,
      opts: Partial<{ repeat: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }> = {}
    ) =>
      ({
        key,
        repeat: Boolean(opts.repeat),
        shiftKey: Boolean(opts.shiftKey),
        ctrlKey: Boolean(opts.ctrlKey),
        metaKey: Boolean(opts.metaKey),
        altKey: false,
        preventDefault: vi.fn(),
        currentTarget: {
          querySelectorAll: () => mockTabs,
        },
      }) as unknown as React.KeyboardEvent<HTMLElement>;

    const tracker = createTabKeyAccelerationState();
    let current: (typeof tabIds)[number] = 'dashboard';
    const onSelect = (next: (typeof tabIds)[number]) => {
      current = next;
      selected.push(next);
    };

    // Initial two presses move by 1
    handleAriaTabListKeyDown(makeKeyEvent('ArrowRight'), tabIds, current, onSelect, {
      tracker,
      now: 1000,
      onStepChange: (m) => stepHistory.push(m),
    });
    expect(current).toBe('config');
    expect(stepHistory.at(-1)).toMatchObject({ step: 1, accelerated: false });

    handleAriaTabListKeyDown(makeKeyEvent('ArrowRight', { repeat: true }), tabIds, current, onSelect, {
      tracker,
      now: 1080,
      onStepChange: (m) => stepHistory.push(m),
    });
    expect(current).toBe('skills');
    expect(stepHistory.at(-1)).toMatchObject({ step: 1, accelerated: false });

    // Third sustained repeat accelerates to stride 2 (skills -> docker)
    handleAriaTabListKeyDown(makeKeyEvent('ArrowRight', { repeat: true }), tabIds, current, onSelect, {
      tracker,
      now: 1150,
      onStepChange: (m) => stepHistory.push(m),
    });
    expect(current).toBe('docker');
    expect(stepHistory.at(-1)).toMatchObject({ step: 2, accelerated: true, direction: 'next' });

    // Reversing direction resets streak back to step 1 (docker -> memory-backend)
    handleAriaTabListKeyDown(makeKeyEvent('ArrowLeft'), tabIds, current, onSelect, {
      tracker,
      now: 1210,
      onStepChange: (m) => stepHistory.push(m),
    });
    expect(current).toBe('memory-backend');
    expect(stepHistory.at(-1)).toMatchObject({ step: 1, accelerated: false, direction: 'prev' });

    // Pausing beyond repeatWindowMs resets streak even in same direction
    handleAriaTabListKeyDown(makeKeyEvent('ArrowLeft', { repeat: true }), tabIds, current, onSelect, {
      tracker,
      now: 1260,
      onStepChange: (m) => stepHistory.push(m),
    });
    handleAriaTabListKeyDown(makeKeyEvent('ArrowLeft', { repeat: true }), tabIds, current, onSelect, {
      tracker,
      now: 2000,
      onStepChange: (m) => stepHistory.push(m),
    });
    expect(stepHistory.at(-1)).toMatchObject({ step: 1, accelerated: false });

    // Shift+ArrowRight skips 2 immediately
    const beforeShiftIdx = tabIds.indexOf(current);
    handleAriaTabListKeyDown(makeKeyEvent('ArrowRight', { shiftKey: true }), tabIds, current, onSelect, {
      tracker,
      now: 2500,
      onStepChange: (m) => stepHistory.push(m),
    });
    expect(current).toBe(tabIds[(beforeShiftIdx + 2) % tabIds.length]);
    expect(stepHistory.at(-1)).toMatchObject({ step: 2, accelerated: true });

    // Ctrl+ArrowRight / Ctrl+ArrowLeft jump to End / Home
    handleAriaTabListKeyDown(makeKeyEvent('ArrowRight', { ctrlKey: true }), tabIds, current, onSelect, {
      tracker,
      now: 2600,
    });
    expect(current).toBe('console');

    handleAriaTabListKeyDown(makeKeyEvent('ArrowLeft', { metaKey: true }), tabIds, current, onSelect, {
      tracker,
      now: 2700,
    });
    expect(current).toBe('dashboard');

    // Numeric shortcut jumps directly to hub 5 ('docker')
    handleAriaTabListKeyDown(makeKeyEvent('5'), tabIds, current, onSelect, {
      tracker,
      enableNumericShortcuts: true,
      onStepChange: (m) => stepHistory.push(m),
    });
    expect(current).toBe('docker');
    expect(focused.at(-1)).toBe('docker');
  });

  it('renders WorkspaceHubTabs with sliding active indicators, ARIA roles, and sub-tabs', () => {
    const html = renderToStaticMarkup(
      <WorkspaceHubTabs
        currentTab="fleet"
        onSelectTab={vi.fn()}
        topNavItems={HUB_NAV_ITEMS}
        dirtyAgentIds={['hermes-agent']}
        isCurrentAgentDirty={true}
        currentDirtyCount={1}
        currentAgent={INITIAL_AGENTS[0]}
        selectedAgentId="hermes-agent"
        onSaveCurrentConfig={vi.fn()}
        onRequestAgentSwitch={vi.fn()}
        onOpenSetupWizard={vi.fn()}
        onOpenSnapshotHistory={vi.fn()}
        onOpenConfigBundle={vi.fn()}
        onOpenShortcuts={vi.fn()}
        isDark={true}
        theme="dark"
        onToggleTheme={vi.fn()}
        isCompact={false}
        density="comfortable"
        onToggleDensity={vi.fn()}
        dockerInfo={DUMMY_DOCKER}
      />
    );

    expect(html).toContain('data-testid="workspace-hubs-tablist"');
    expect(html).toContain('data-testid="workspace-hubs-active-indicator"');
    expect(html).toContain('data-nav-accelerated="false"');
    expect(html).toContain('data-nav-stride="1"');
    expect(html).toContain('data-testid="hub-subtabs-list"');
    expect(html).toContain('data-testid="hub-subtabs-active-indicator"');
    expect(html).toContain('id="main-tab-dashboard"');
    expect(html).toContain('id="sub-tab-fleet"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('Unsaved (1)');

    const singleSubTabHtml = renderToStaticMarkup(
      <WorkspaceHubTabs
        currentTab="memory-backend"
        onSelectTab={vi.fn()}
        topNavItems={HUB_NAV_ITEMS}
        dirtyAgentIds={[]}
        isCurrentAgentDirty={false}
        currentDirtyCount={0}
        currentAgent={INITIAL_AGENTS[0]}
        selectedAgentId="hermes-agent"
        onSaveCurrentConfig={vi.fn()}
        onRequestAgentSwitch={vi.fn()}
        onOpenSetupWizard={vi.fn()}
        onOpenSnapshotHistory={vi.fn()}
        onOpenConfigBundle={vi.fn()}
        onOpenShortcuts={vi.fn()}
        isDark={false}
        theme="light"
        onToggleTheme={vi.fn()}
        isCompact={false}
        density="comfortable"
        onToggleDensity={vi.fn()}
        dockerInfo={DUMMY_DOCKER}
      />
    );

    expect(singleSubTabHtml).toContain('data-testid="workspace-hubs-active-indicator"');
    expect(singleSubTabHtml).not.toContain('data-testid="hub-subtabs-list"');
  });

  it('defines compositor sliding indicator transitions and reduced-motion safeguards in index.css', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
    expect(css).toContain('.hub-tab-indicator');
    expect(css).toContain('.subtab-indicator');
    expect(css).toContain('[data-nav-accelerated="true"] .hub-tab-indicator');
    expect(css).toContain('[data-nav-accelerated="true"] .subtab-indicator');
    expect(css).toContain('prefers-reduced-motion: reduce');
  });
});
