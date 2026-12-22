import React, { useEffect, useState } from 'react';
import {
  Activity,
  Archive,
  ArrowDown,
  ArrowUp,
  Bell,
  ChevronDown,
  ChevronUp,
  Globe,
  KeyRound,
  LayoutGrid,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Zap,
} from 'lucide-react';
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { opsApi, backupsApi, vaultApi } from '../../utils/api/enterprise';

interface WidgetItem {
  id: string;
  type:
    | 'fleet-kpi'
    | 'metrics-chart'
    | 'anomaly-scoreboard'
    | 'playbooks-status'
    | 'federation-nodes'
    | 'audit-feed'
    | 'webhooks-status'
    | 'vault-health'
    | 'backups-status';
  title: string;
  span: 'third' | 'half' | 'full';
  visible: boolean;
}

interface PresetDef {
  id: string;
  name: string;
  description: string;
  widgets: WidgetItem[];
}

interface CustomDashboardBuilderProps {
  activeTenantId?: string;
  runningAgents: number;
  totalAgents: number;
  onNavigateTab: (tab: string) => void;
  onAddToast?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export const CustomDashboardBuilder: React.FC<CustomDashboardBuilderProps> = ({
  activeTenantId,
  runningAgents,
  totalAgents,
  onNavigateTab,
  onAddToast,
}) => {
  const [editing, setEditing] = useState(false);
  const [activePresetId, setActivePresetId] = useState('executive');
  const [widgets, setWidgets] = useState<WidgetItem[]>([]);
  const [builtinPresets, setBuiltinPresets] = useState<PresetDef[]>([]);
  const [customPresets, setCustomPresets] = useState<PresetDef[]>([]);
  const [presetNameInput, setPresetNameInput] = useState('');
  const [summary, setSummary] = useState<{
    anomalies: any;
    playbooks: any[];
    nodes: any[];
    webhooks: any[];
    metrics: any[];
    vault: any;
    backups: any;
  }>({
    anomalies: null,
    playbooks: [],
    nodes: [],
    webhooks: [],
    metrics: [],
    vault: null,
    backups: null,
  });

  const effectiveTenantId = activeTenantId || 'default';

  useEffect(() => {
    Promise.allSettled([
      opsApi.getDashboardLayout(effectiveTenantId),
      opsApi.anomalies(),
      opsApi.playbooks(effectiveTenantId),
      opsApi.federationNodes(effectiveTenantId),
      opsApi.webhooks(effectiveTenantId),
      opsApi.timeseries('6h'),
      vaultApi.status(),
      backupsApi.list(),
    ]).then(([layoutRes, anomRes, pbRes, fedRes, whRes, tsRes, vaultRes, bkpRes]) => {
      if (layoutRes.status === 'fulfilled') {
        setActivePresetId(layoutRes.value.activePresetId || 'executive');
        setWidgets(layoutRes.value.widgets || []);
        setBuiltinPresets(layoutRes.value.builtinPresets || []);
        setCustomPresets(layoutRes.value.customPresets || []);
      }
      setSummary({
        anomalies: anomRes.status === 'fulfilled' ? anomRes.value.report : null,
        playbooks: pbRes.status === 'fulfilled' ? pbRes.value.playbooks || [] : [],
        nodes: fedRes.status === 'fulfilled' ? fedRes.value.nodes || [] : [],
        webhooks: whRes.status === 'fulfilled' ? whRes.value.integrations || [] : [],
        metrics: tsRes.status === 'fulfilled' ? tsRes.value.samples || [] : [],
        vault: vaultRes.status === 'fulfilled' ? vaultRes.value : null,
        backups: bkpRes.status === 'fulfilled' ? bkpRes.value : null,
      });
    });
  }, [effectiveTenantId]);

  const persistLayout = async (nextPresetId: string, nextWidgets: WidgetItem[], nextCustom = customPresets) => {
    try {
      await opsApi.saveDashboardLayout(
        {
          activePresetId: nextPresetId,
          widgets: nextWidgets,
          customPresets: nextCustom,
        },
        effectiveTenantId
      );
      onAddToast?.('success', 'Dashboard Layout Saved', `Widget layout persisted for "${effectiveTenantId}".`);
    } catch (err: any) {
      onAddToast?.('error', 'Layout Save Failed', err?.message);
    }
  };

  const applyPreset = (preset: PresetDef) => {
    setActivePresetId(preset.id);
    setWidgets(preset.widgets.map((w) => ({ ...w })));
    void persistLayout(preset.id, preset.widgets);
  };

  const moveWidget = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= widgets.length) return;
    const copy = [...widgets];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    setWidgets(copy);
  };

  const allPresets = [...builtinPresets, ...customPresets];

  return (
    <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <LayoutGrid className="w-4 h-4 text-indigo-500" />
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">Operational Command Workspace</h3>
          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20">
            Preset: {allPresets.find((p) => p.id === activePresetId)?.name || activePresetId}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Dashboard layout preset"
            value={activePresetId}
            onChange={(e) => {
              const found = allPresets.find((p) => p.id === e.target.value);
              if (found) applyPreset(found);
            }}
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-200"
          >
            {allPresets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setEditing(!editing)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border ${
              editing
                ? 'bg-indigo-600 text-white border-indigo-500'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            {editing ? 'Done Customizing' : 'Customize Widgets'}
            {editing ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
        </div>
      </div>

      {editing && (
        <div className="p-3 rounded-xl border border-indigo-500/30 bg-indigo-500/5 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              Reorder widgets, adjust column span, or save as a new custom preset:
            </span>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={presetNameInput}
                onChange={(e) => setPresetNameInput(e.target.value)}
                placeholder="Custom preset name..."
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-44"
              />
              <button
                type="button"
                onClick={() => {
                  const id = `custom_${Date.now().toString(36)}`;
                  const nextCustom = [
                    ...customPresets,
                    { id, name: presetNameInput.trim() || 'Custom Layout', description: 'Saved operator layout', widgets },
                  ];
                  setCustomPresets(nextCustom);
                  setActivePresetId(id);
                  setPresetNameInput('');
                  void persistLayout(id, widgets, nextCustom);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-semibold"
              >
                <Save className="w-3 h-3" />
                Save Preset
              </button>
              <button
                type="button"
                onClick={() => persistLayout(activePresetId, widgets)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 text-white font-semibold"
              >
                Apply
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {widgets.map((w, idx) => (
              <div key={w.id} className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 cursor-pointer truncate">
                  <input
                    type="checkbox"
                    checked={w.visible}
                    onChange={(e) =>
                      setWidgets((prev) => prev.map((it) => (it.id === w.id ? { ...it, visible: e.target.checked } : it)))
                    }
                  />
                  <span className="truncate font-medium">{w.title}</span>
                </label>
                <div className="flex items-center gap-1 shrink-0">
                  <select
                    value={w.span}
                    onChange={(e) =>
                      setWidgets((prev) => prev.map((it) => (it.id === w.id ? { ...it, span: e.target.value as WidgetItem['span'] } : it)))
                    }
                    className="px-1 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-[10px]"
                  >
                    <option value="third">1/3</option>
                    <option value="half">1/2</option>
                    <option value="full">Full</option>
                  </select>
                  <button type="button" onClick={() => moveWidget(idx, -1)} className="p-0.5 hover:text-indigo-500">
                    <ArrowUp className="w-3 h-3" />
                  </button>
                  <button type="button" onClick={() => moveWidget(idx, 1)} className="p-0.5 hover:text-indigo-500">
                    <ArrowDown className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Rendered Grid */}
      <div className="grid grid-cols-1 md:grid-cols-6 gap-3 text-xs">
        {widgets
          .filter((w) => w.visible)
          .map((w) => {
            const colSpan = w.span === 'full' ? 'md:col-span-6' : w.span === 'half' ? 'md:col-span-3' : 'md:col-span-2';
            return (
              <div key={w.id} className={`${colSpan} p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950`}>
                {w.type === 'fleet-kpi' && (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">{w.title}</div>
                      <div className="text-base font-bold text-slate-900 dark:text-white mt-0.5">
                        {runningAgents} / {totalAgents} Agents Running · Anomaly Score {summary.anomalies?.fleetScore ?? 0}/100
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={() => onNavigateTab('operations')} className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white font-semibold">
                        Open Operations
                      </button>
                      <button type="button" onClick={() => onNavigateTab('security')} className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold">
                        Vault &amp; RBAC
                      </button>
                    </div>
                  </div>
                )}

                {w.type === 'metrics-chart' && (
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <span className="inline-flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-200">
                        <Activity className="w-3.5 h-3.5 text-indigo-500" />
                        {w.title}
                      </span>
                      <button type="button" onClick={() => onNavigateTab('operations')} className="text-[11px] text-indigo-500 hover:underline">
                        Full Charts →
                      </button>
                    </div>
                    <div className="h-32">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={(summary.metrics || []).slice(-20).map((m: any) => ({ ...m, t: new Date(m.epochMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }))}>
                          <XAxis dataKey="t" tick={{ fontSize: 9 }} />
                          <YAxis tick={{ fontSize: 9 }} />
                          <Tooltip />
                          <Area type="monotone" dataKey="avgLatencyMs" stroke="#6366f1" fill="#6366f1" fillOpacity={0.2} />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}

                {w.type === 'anomaly-scoreboard' && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between font-bold text-slate-800 dark:text-slate-200">
                      <span className="inline-flex items-center gap-1.5"><ShieldAlert className="w-3.5 h-3.5 text-amber-500" />{w.title}</span>
                      <span className="font-mono">{summary.anomalies?.totalFindings ?? 0} findings</span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Critical: {summary.anomalies?.criticalCount ?? 0} · Warning: {summary.anomalies?.warningCount ?? 0}
                    </p>
                  </div>
                )}

                {w.type === 'playbooks-status' && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between font-bold text-slate-800 dark:text-slate-200">
                      <span className="inline-flex items-center gap-1.5"><Zap className="w-3.5 h-3.5 text-emerald-500" />{w.title}</span>
                      <span className="font-mono">{summary.playbooks.filter((p) => p.enabled).length} active</span>
                    </div>
                    <p className="text-[11px] text-slate-500">Auto-remediation triggers armed with cooldown protection.</p>
                  </div>
                )}

                {w.type === 'federation-nodes' && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between font-bold text-slate-800 dark:text-slate-200">
                      <span className="inline-flex items-center gap-1.5"><Globe className="w-3.5 h-3.5 text-cyan-500" />{w.title}</span>
                      <span className="font-mono">{summary.nodes.length} nodes</span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Online: {summary.nodes.filter((n) => n.status === 'online').length} · K8s &amp; SSH fleet targets.
                    </p>
                  </div>
                )}

                {w.type === 'webhooks-status' && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between font-bold text-slate-800 dark:text-slate-200">
                      <span className="inline-flex items-center gap-1.5"><Bell className="w-3.5 h-3.5 text-indigo-500" />{w.title}</span>
                      <span className="font-mono">{summary.webhooks.length} configured</span>
                    </div>
                    <p className="text-[11px] text-slate-500">PagerDuty, Slack &amp; Discord alert escalation routes.</p>
                  </div>
                )}

                {w.type === 'vault-health' && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between font-bold text-slate-800 dark:text-slate-200">
                      <span className="inline-flex items-center gap-1.5"><KeyRound className="w-3.5 h-3.5 text-emerald-500" />{w.title}</span>
                      <span className="font-mono">{summary.vault?.unlocked ? 'Unlocked' : 'Locked'}</span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      {summary.vault?.secretCount ?? 0} encrypted AES-256-GCM secret(s) at rest.
                    </p>
                  </div>
                )}

                {w.type === 'backups-status' && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between font-bold text-slate-800 dark:text-slate-200">
                      <span className="inline-flex items-center gap-1.5"><Archive className="w-3.5 h-3.5 text-indigo-500" />{w.title}</span>
                      <span className="font-mono">{summary.backups?.snapshots?.length ?? 0} snapshots</span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Schedule: {summary.backups?.schedule?.enabled ? summary.backups.schedule.preset : 'Manual'}
                    </p>
                  </div>
                )}

                {w.type === 'audit-feed' && (
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-800 dark:text-slate-200">{w.title}</span>
                    <button type="button" onClick={() => onNavigateTab('security')} className="text-indigo-500 hover:underline font-semibold">
                      Export Compliance Report →
                    </button>
                  </div>
                )}
              </div>
            );
          })}
      </div>
    </div>
  );
};
