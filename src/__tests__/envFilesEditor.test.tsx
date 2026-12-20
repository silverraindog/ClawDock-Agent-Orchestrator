import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EnvFilesEditor } from '../components/EnvFilesEditor';

describe('EnvFilesEditor', () => {
  it('renders cleanly without requiring a React Query provider', () => {
    const html = renderToStaticMarkup(<EnvFilesEditor agentId="hermes-agent" />);
    expect(html).toContain('Environment Files');
    expect(html).toContain('Save Changes');
    expect(html).toContain('Recreate Agent');
    expect(html).toContain('Add Variable');
    expect(html).toContain('Show secrets');

    const picoHtml = renderToStaticMarkup(<EnvFilesEditor agentId="picoclaw" />);
    expect(picoHtml).toContain('Stage Discord Vars');

    const zeroHtml = renderToStaticMarkup(<EnvFilesEditor agentId="zeroclaw" />);
    expect(zeroHtml).toContain('Stage Discord Vars');
  });
});


