import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { VerifiedUpdatesTab } from './VerifiedUpdatesTab';

describe('VerifiedUpdatesTab', () => {
  it('offers the update for the selected agent', () => {
    const openclaw = renderToStaticMarkup(<VerifiedUpdatesTab selectedAgentId="openclaw" />);
    expect(openclaw).toContain('Update OpenClaw to latest');
    expect(openclaw).not.toContain('Update Hermes to latest');
    expect(openclaw).toContain('starting it if stopped');

    const hermes = renderToStaticMarkup(<VerifiedUpdatesTab selectedAgentId="hermes-agent" />);
    expect(hermes).toContain('Update Hermes to latest');
    expect(hermes).not.toContain('Update OpenClaw to latest');
  });

  it('does not offer an update for unsupported agents', () => {
    const markup = renderToStaticMarkup(<VerifiedUpdatesTab selectedAgentId="zeroclaw" />);
    expect(markup).toContain('not supported yet');
    expect(markup).not.toContain('<button');
  });
});
