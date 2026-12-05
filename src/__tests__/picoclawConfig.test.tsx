import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConfigTab } from '../components/ConfigTab';
import { DEFAULT_CONFIGS } from '../data/defaults';
import { configPatch } from '../components/PicoClawSettings';

describe('PicoClaw configuration', () => {
  it('uses the launcher sign-in instead of the generic config editor', () => {
    const html = renderToStaticMarkup(<ConfigTab
      agentId="picoclaw"
      config={DEFAULT_CONFIGS.picoclaw}
      onChangeConfig={vi.fn()}
      onSaveConfig={vi.fn()}
      onResetDefaults={vi.fn()}
    />);
    expect(html).toContain('Sign in to the PicoClaw launcher');
    expect(html).not.toContain('Save &amp; Apply to Agent');
  });

  it('sends only changed fields, preserving unchanged masked secrets', () => {
    const before = { telegram: { enabled: false, token: '[NOT_HERE]', nested: { a: 1, b: 2 } } };
    const after = { telegram: { enabled: true, token: '[NOT_HERE]', nested: { a: 1 } } };
    expect(configPatch(before, after)).toEqual({ telegram: { enabled: true, nested: { b: null } } });
    expect(configPatch({ allowed: ['old'] }, { allowed: ['new'] })).toEqual({ allowed: ['new'] });
    expect(configPatch(undefined, { enabled: true, interval: 30 })).toEqual({ enabled: true, interval: 30 });
    expect(() => configPatch({ accounts: [{ token: '[NOT_HERE]' }] }, { accounts: [] })).toThrow('masked secrets');
  });
});
