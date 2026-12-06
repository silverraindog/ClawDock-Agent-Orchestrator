import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConfigTab } from '../components/ConfigTab';
import { visibleField } from '../components/HermesSettings';
import { DEFAULT_CONFIGS } from '../data/defaults';

describe('Hermes configuration', () => {
  it('opens the installed settings editor by default', () => {
    const html = renderToStaticMarkup(<ConfigTab
      agentId="hermes-agent"
      config={DEFAULT_CONFIGS['hermes-agent']}
      onChangeConfig={vi.fn()}
      onSaveConfig={vi.fn()}
      onResetDefaults={vi.fn()}
    />);
    expect(html).toContain('Installed Hermes settings');
  });

  it('shows fields for the selected backend without hiding unrelated fields', () => {
    const fields = { 'terminal.backend': { type: 'select', options: ['local', 'docker', 'ssh'] } };
    expect(visibleField('terminal.docker.image', fields, { 'terminal.backend': 'docker' })).toBe(true);
    expect(visibleField('terminal.ssh.host', fields, { 'terminal.backend': 'docker' })).toBe(false);
    expect(visibleField('terminal.timeout', fields, { 'terminal.backend': 'docker' })).toBe(true);
    expect(visibleField('terminal.ssh.host', fields, { 'terminal.backend': 'ssh' })).toBe(true);
  });
});
