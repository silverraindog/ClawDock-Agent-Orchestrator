import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { deriveFleetHealthAlerts } from '../utils/healthAlerts';
import { HealthAlertsBanner } from '../components/HealthAlertsBanner';
import { FleetLogSearchPanel } from '../components/logs/FleetLogSearchPanel';
import { AuditTrailPanel } from '../components/diagnostics/AuditTrailPanel';
import { PreSaveValidationModal } from '../components/config/PreSaveValidationModal';
import { INITIAL_AGENTS, DEFAULT_CONFIGS } from '../data/defaults';

describe('Fleet Health Alerts & UI Components', () => {
  it('derives critical runtime and preflight alerts correctly', () => {
    const alerts = deriveFleetHealthAlerts({
      agents: [
        { ...INITIAL_AGENTS[0], status: 'error' },
        ...INITIAL_AGENTS.slice(1),
      ],
      configs: DEFAULT_CONFIGS,
      savedConfigs: DEFAULT_CONFIGS,
      isSimulatedMode: true,
    });
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts.some((a) => a.severity === 'critical')).toBe(true);
    expect(alerts.some((a) => a.category === 'engine')).toBe(true);
  });

  it('renders HealthAlertsBanner without crashing', () => {
    const html = renderToStaticMarkup(
      <HealthAlertsBanner
        alerts={[
          {
            id: 'test-1',
            signature: 'test:sig',
            severity: 'critical',
            category: 'runtime',
            title: 'Container Error',
            description: 'Agent container crashed.',
            targetTab: 'agent-logs',
            actionLabel: 'Inspect Logs',
          },
        ]}
        onRemediate={() => {}}
      />
    );
    expect(html).toContain('Active Health &amp; Readiness Alerts');
    expect(html).toContain('Container Error');
  });

  it('renders FleetLogSearchPanel and AuditTrailPanel without crashing', () => {
    const logsHtml = renderToStaticMarkup(
      <FleetLogSearchPanel agents={INITIAL_AGENTS} onJumpToAgent={() => {}} />
    );
    expect(logsHtml).toContain('Fleet-Wide Log Search');

    const auditHtml = renderToStaticMarkup(
      <AuditTrailPanel
        initialLogs={[
          {
            id: 'aud-1',
            timestamp: new Date().toISOString(),
            action: 'SAVE_CONFIG',
            category: 'config',
            target: 'hermes-agent',
            outcome: 'success',
            status: 200,
            actor: 'operator',
            summary: 'Saved configuration to disk',
          },
        ]}
        initialTokenGuardEnabled={true}
      />
    );
    expect(auditHtml).toContain('Local Operator Audit Trail');
    expect(auditHtml).toContain('Token Guard: Active (env)');
  });

  it('renders PreSaveValidationModal without crashing when open', () => {
    const modalHtml = renderToStaticMarkup(
      <PreSaveValidationModal
        isOpen={true}
        agentId="hermes-agent"
        agentName="Hermes Code Assistant"
        nextConfig={DEFAULT_CONFIGS['hermes-agent']}
        isContainerRunning={true}
        restartContainer={true}
        onClose={() => {}}
        onSave={() => {}}
      />
    );
    expect(modalHtml).toContain('Pre-save Validation Gate');
    expect(modalHtml).toContain('Confirm &amp; Save Changes');
  });
});
