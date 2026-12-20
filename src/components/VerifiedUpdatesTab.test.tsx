import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { VerifiedUpdatesTab } from './VerifiedUpdatesTab';

describe('VerifiedUpdatesTab', () => {
  it('offers updates for all supported AI agent containers', () => {
    const openclaw = renderToStaticMarkup(<VerifiedUpdatesTab selectedAgentId="openclaw" />);
    expect(openclaw).toContain('Update OpenClaw to latest');

    const hermes = renderToStaticMarkup(<VerifiedUpdatesTab selectedAgentId="hermes-agent" />);
    expect(hermes).toContain('Update Hermes to latest');

    const zeroclaw = renderToStaticMarkup(<VerifiedUpdatesTab selectedAgentId="zeroclaw" />);
    expect(zeroclaw).toContain('Update ZeroClaw to latest');

    const picoclaw = renderToStaticMarkup(<VerifiedUpdatesTab selectedAgentId="picoclaw" />);
    expect(picoclaw).toContain('Update PicoClaw to latest');
  });
});
