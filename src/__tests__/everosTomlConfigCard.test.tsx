import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EverOSTomlConfigCard } from '../components/everos/EverOSTomlConfigCard';
import { EverOSMcpInspectorCard } from '../components/everos/EverOSMcpInspectorCard';
import { EverOSHeroBanner } from '../components/everos/EverOSHeroBanner';
import { EverOSMemoryBankView } from '../components/everos/EverOSMemoryBankView';
import { EverOSSkillsView } from '../components/everos/EverOSSkillsView';
import { EverOSMragBenchView } from '../components/everos/EverOSMragBenchView';
import { DEFAULT_EVEROS_CONFIG, INITIAL_EVEROS_MEMORIES, INITIAL_EVEROS_SKILLS } from '../data/everosData';

describe('EverOS TOML config & MCP inspector UI components', () => {
  it('renders presets, Preview Diff, Save, and Restart EverOS controls in EverOSTomlConfigCard', () => {
    const html = renderToStaticMarkup(
      <EverOSTomlConfigCard copiedId={null} onCopyToClipboard={() => {}} />
    );
    expect(html).toContain('Local Keyword-Only');
    expect(html).toContain('OpenRouter + DeepInfra');
    expect(html).toContain('Ollama Local');
    expect(html).toContain('Preview Diff');
    expect(html).toContain('Save everos.toml');
    expect(html).toContain('Restart EverOS');
    expect(html).toContain('/opt/bots/home/everos/everos.toml:/data/everos/everos.toml');
  });

  it('renders live probe and sync-all controls in EverOSMcpInspectorCard', () => {
    const html = renderToStaticMarkup(<EverOSMcpInspectorCard />);
    expect(html).toContain('EverOS-MCP Live Health');
    expect(html).toContain('Probe &amp; List Tools');
    expect(html).toContain('Sync to All 4 Agents');
    expect(html).toContain('http://everos-mcp:8765/mcp');
  });

  it('renders explicit Offline Sample badge and real zeros in EverOSHeroBanner when daemon is offline', () => {
    const offlineHtml = renderToStaticMarkup(
      <EverOSHeroBanner
        config={DEFAULT_EVEROS_CONFIG}
        stats={{
          status: 'offline',
          totalMemories: 0,
          totalCases: 0,
          consolidatedSkills: 0,
          vectorEmbeddings: 0,
          markdownFiles: 0,
          hybridSearchLatencyMs: null,
          diskUsageMb: 0,
          activeBots: 4,
          lastSyncTime: 'Offline',
          sampleMode: true,
        }}
        daemonReachable={false}
        resolvedApiBase="http://everos:8888/api/v2"
        syncStatus="Offline"
        searchLatency={null}
        isSyncingMemory={false}
        isTakingSnapshot={false}
        isConsolidating={false}
        consolidationSuccess={null}
        onSyncMemory={() => {}}
        onTakeSnapshot={() => {}}
        onOpenAddMemory={() => {}}
        onTriggerConsolidation={() => {}}
      />
    );
    expect(offlineHtml).toContain('Offline Sample');
    expect(offlineHtml).toContain('Daemon Offline');
    expect(offlineHtml).toContain('0 MB');
    expect(offlineHtml).toContain('—');

    const liveHtml = renderToStaticMarkup(
      <EverOSHeroBanner
        config={DEFAULT_EVEROS_CONFIG}
        stats={{
          status: 'healthy',
          totalMemories: 12,
          totalCases: 3,
          consolidatedSkills: 2,
          vectorEmbeddings: 48,
          markdownFiles: 15,
          hybridSearchLatencyMs: 84,
          diskUsageMb: 12.5,
          activeBots: 4,
          lastSyncTime: 'Just now',
          sampleMode: false,
        }}
        daemonReachable={true}
        resolvedApiBase="http://everos:8888/api/v2"
        syncStatus="Synced"
        searchLatency={84}
        isSyncingMemory={false}
        isTakingSnapshot={false}
        isConsolidating={false}
        consolidationSuccess={null}
        onSyncMemory={() => {}}
        onTakeSnapshot={() => {}}
        onOpenAddMemory={() => {}}
        onTriggerConsolidation={() => {}}
      />
    );
    expect(liveHtml).not.toContain('Offline Sample');
    expect(liveHtml).toContain('Daemon Live');
    expect(liveHtml).toContain('84 ms');
    expect(liveHtml).toContain('12.5 MB');
  });

  it('renders Offline Sample notices across Memory Bank, Skills, and mRAG views', () => {
    const bankHtml = renderToStaticMarkup(
      <EverOSMemoryBankView
        memories={INITIAL_EVEROS_MEMORIES.slice(0, 1)}
        filterType="all"
        setFilterType={() => {}}
        filterBot="all"
        setFilterBot={() => {}}
        copiedId={null}
        isOfflineSample={true}
        onCopyToClipboard={() => {}}
        onDeleteMemory={() => {}}
        onOpenGraph={() => {}}
      />
    );
    expect(bankHtml).toContain('Offline Sample:');

    const skillsHtml = renderToStaticMarkup(
      <EverOSSkillsView
        skills={INITIAL_EVEROS_SKILLS.slice(0, 1)}
        isConsolidating={false}
        isOfflineSample={true}
        onTriggerConsolidation={() => {}}
      />
    );
    expect(skillsHtml).toContain('Offline Sample:');

    const mragHtml = renderToStaticMarkup(
      <EverOSMragBenchView
        searchQuery=""
        setSearchQuery={() => {}}
        mragAlpha={0.6}
        setMragAlpha={() => {}}
        isSearching={false}
        searchResults={INITIAL_EVEROS_MEMORIES.slice(0, 1)}
        searchLatency={null}
        selectedMemory={INITIAL_EVEROS_MEMORIES[0]}
        setSelectedMemory={() => {}}
        copiedId={null}
        isOfflineSample={true}
        onSearch={() => {}}
        onCopyToClipboard={() => {}}
      />
    );
    expect(mragHtml).toContain('Offline Sample:');
    expect(mragHtml).toContain('Latency: —');
  });
});
