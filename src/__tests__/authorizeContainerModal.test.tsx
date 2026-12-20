import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AuthorizeContainerModal } from '../components/AuthorizeContainerModal';

describe('AuthorizeContainerModal', () => {
  const baseState = {
    isOpen: true,
    restartContainer: true,
    agentId: 'hermes-agent' as const,
    agentName: 'Hermes-Agent',
    model: 'gemma4-soul:latest',
    provider: 'custom',
    containerId: 'hermes-agent-1234',
    webhookNotificationsEnabled: true,
  };

  it('renders dedicated webhook notifications toggle switch enabled inside the container configuration card', () => {
    const html = renderToStaticMarkup(
      <AuthorizeContainerModal
        state={baseState}
        onClose={vi.fn()}
        onToggleWebhookNotifications={vi.fn()}
        onSaveFileOnly={vi.fn()}
        onAuthorizeAndExecute={vi.fn()}
      />
    );

    expect(html).toContain('id="authorize-container-config-card"');
    expect(html).toContain('id="confirm-authorize-container-btn"');
    expect(html).toContain('id="authorize-webhook-notifications-toggle"');
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('Webhook Notifications');
    expect(html).toContain('Enabled');

    // Hover scale & glowing border transitions on button and parent card
    expect(html).toContain('hover:scale-[1.01]');
    expect(html).toContain('hover:border-indigo-400/60');
    expect(html).toContain('hover:scale-[1.03]');
    expect(html).toContain('hover:border-indigo-300');
  });

  it('renders webhook notifications toggle switch disabled state when webhookNotificationsEnabled is false', () => {
    const html = renderToStaticMarkup(
      <AuthorizeContainerModal
        state={{ ...baseState, webhookNotificationsEnabled: false }}
        onClose={vi.fn()}
        onToggleWebhookNotifications={vi.fn()}
        onSaveFileOnly={vi.fn()}
        onAuthorizeAndExecute={vi.fn()}
      />
    );

    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('Disabled');
  });
});
