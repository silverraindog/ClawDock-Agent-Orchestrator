import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConfigTab } from '../components/ConfigTab';
import { DEFAULT_CONFIGS } from '../data/defaults';

describe('PicoClaw configuration', () => {
  it('explains why both save actions are disabled', () => {
    const html = renderToStaticMarkup(<ConfigTab
      agentId="picoclaw"
      config={DEFAULT_CONFIGS.picoclaw}
      onChangeConfig={vi.fn()}
      onSaveConfig={vi.fn()}
      onResetDefaults={vi.fn()}
    />);
    expect(html).toContain('PicoClaw saves are disabled');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>)[\s\S])*Save File<\/span><\/button>/);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>)[\s\S])*Save &amp; Apply to Agent<\/span><\/button>/);
  });
});
