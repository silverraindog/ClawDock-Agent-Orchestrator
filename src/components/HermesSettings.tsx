import React, { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../utils/api/core';

type Value = string | number | boolean | null | unknown[];
interface Field {
  type: string;
  description?: string;
  category?: string;
  options?: string[];
}
interface Snapshot {
  fields: Record<string, Field>;
  values: Record<string, Value>;
  revision: string;
}
interface ProviderField {
  key: string;
  label: string;
  kind: string;
  value: Value;
  is_set?: boolean;
  required?: boolean;
  description?: string;
  options?: { value: string; label: string }[];
  when?: Record<string, unknown> | null;
  minimum?: number | null;
  maximum?: number | null;
}
interface Provider {
  name: string;
  fields: ProviderField[];
  revision: string;
}

async function request<T>(body?: object): Promise<T> {
  const response = await apiFetch('/api/hermes/config', {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'Hermes configuration request failed.');
  return data as T;
}

export function visibleField(path: string, fields: Record<string, Field>, values: Record<string, Value>): boolean {
  for (const [selector, field] of Object.entries(fields)) {
    if (field.type !== 'select' || !field.options || !/\.(provider|backend)$/.test(selector)) continue;
    const parent = selector.slice(0, selector.lastIndexOf('.') + 1);
    if (!path.startsWith(parent) || path === selector) continue;
    const suffix = path.slice(parent.length);
    const match = field.options.filter(Boolean).sort((a, b) => b.length - a.length)
      .find(option => suffix.startsWith(`${option}.`) || suffix.startsWith(`${option}_`));
    if (match && values[selector] !== match) return false;
  }
  return true;
}

function providerVisible(field: ProviderField, values: Record<string, Value>): boolean {
  return !field.when || Object.entries(field.when).every(([key, value]) => String(values[key]) === String(value));
}

function inputValue(value: Value | undefined): string {
  return Array.isArray(value) ? JSON.stringify(value) : String(value ?? '');
}

function parseValue(type: string, value: string | boolean, label: string): Value {
  if (type === 'boolean') return value === true;
  const text = String(value);
  if (type === 'number' || type === 'integer') {
    if (!text.trim()) return null;
    const number = Number(text);
    if (!Number.isFinite(number) || (type === 'integer' && !Number.isInteger(number))) {
      throw new Error(`${label} must be a valid ${type}.`);
    }
    return number;
  }
  if (type === 'list') {
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new Error(`${label} must be a JSON array.`); }
    if (!Array.isArray(parsed)) throw new Error(`${label} must be a JSON array.`);
    return parsed;
  }
  return text;
}

const inputClass = 'w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white';

export const HermesSettings: React.FC = () => {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [draft, setDraft] = useState<Record<string, string | boolean>>({});
  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [providerName, setProviderName] = useState('');
  const [provider, setProvider] = useState<Provider | null>(null);
  const [providerDraft, setProviderDraft] = useState<Record<string, string | boolean>>({});
  const [providerEpoch, setProviderEpoch] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = async () => {
    setBusy(true);
    setError('');
    try {
      const next = await request<Snapshot>();
      setSnapshot(next);
      setDraft(Object.fromEntries(Object.entries(next.values).map(([key, value]) =>
        [key, typeof value === 'boolean' ? value : inputValue(value)])));
      setProviderName(String(next.values['memory.provider'] ?? ''));
      setProvider(null);
      setProviderEpoch(previous => previous + 1);
      setCategory(previous => previous || 'general');
    } catch (err) {
      setSnapshot(null);
      setError(err instanceof Error ? err.message : 'Could not load Hermes settings.');
    } finally { setBusy(false); }
  };
  useEffect(() => { void load(); }, []);

  useEffect(() => {
    let active = true;
    setProvider(null);
    setProviderDraft({});
    if (!providerName) return;
    request<Provider>({ operation: 'provider', name: providerName }).then(next => {
      if (!active) return;
      setProvider(next);
      setProviderDraft(Object.fromEntries(next.fields.map(field => [
        field.key, field.kind === 'boolean' ? field.value === true : inputValue(field.value),
      ])));
    }).catch(err => {
      if (active) setError(err instanceof Error ? err.message : 'Could not load provider settings.');
    });
    return () => { active = false; };
  }, [providerName, providerEpoch]);

  const categories = useMemo(() => [...new Set(Object.values<Field>(snapshot?.fields ?? {}).map(field => field.category || 'general'))].sort(), [snapshot]);
  const currentValues: Record<string, Value> = { ...(snapshot?.values ?? {}), ...draft };
  const fields = Object.entries<Field>(snapshot?.fields ?? {}).filter(([path, field]) =>
    path !== 'memory.provider' && path in (snapshot?.values ?? {}) &&
    (field.category || 'general') === category &&
    `${path} ${field.description || ''}`.toLowerCase().includes(search.toLowerCase()) &&
    (showAll || visibleField(path, snapshot?.fields ?? {}, currentValues)));

  const save = async () => {
    if (!snapshot) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const changes: Record<string, Value> = {};
      for (const [path, original] of Object.entries<Value>(snapshot.values)) {
        if (path === 'memory.provider') continue;
        const field = snapshot.fields[path];
        const input = draft[path];
        if (!field || input === undefined || input === (typeof original === 'boolean' ? original : inputValue(original))) continue;
        changes[path] = parseValue(field.type, input, path);
      }
      if (!providerName && snapshot.values['memory.provider']) changes['memory.provider'] = '';
      if (!Object.keys(changes).length) throw new Error('No settings changed.');
      await request({ operation: 'save', revision: snapshot.revision, changes });
      await load();
      setMessage('Hermes settings saved. Some changes may require a restart.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save Hermes settings.');
    } finally { setBusy(false); }
  };

  const saveProvider = async () => {
    if (!snapshot || !provider) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const values: Record<string, Value> = {};
      const current: Record<string, Value> = Object.fromEntries(provider.fields.map(field => [field.key, providerDraft[field.key]]));
      for (const field of provider.fields) {
        if (!providerVisible(field, current)) continue;
        const input = providerDraft[field.key];
        if (input === undefined || (field.kind === 'secret' && !input)) continue;
        values[field.key] = parseValue(field.kind, input, field.label);
      }
      await request({ operation: 'save-provider', name: providerName, revision: snapshot.revision,
        providerRevision: provider.revision, values });
      await load();
      setMessage('Memory provider settings saved. Some changes may require a restart.');
    } catch (err) {
      setError(`${err instanceof Error ? err.message : 'Could not save provider settings.'} Reload before retrying; Hermes may have applied part of the change.`);
    } finally { setBusy(false); }
  };

  return <section className="space-y-4 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-bold text-slate-900 dark:text-white">Installed Hermes settings</h3>
      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={() => void load()} className="rounded-lg bg-slate-200 dark:bg-slate-700 px-3 py-2 text-xs text-slate-900 dark:text-white disabled:opacity-50">Reload</button>
        <button type="button" disabled={busy || !snapshot} onClick={() => void save()} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs text-white disabled:opacity-50">Save settings</button>
      </div>
    </div>
    <p className="text-xs text-slate-600 dark:text-slate-400">Fields come from the installed Hermes version. Sensitive general settings are not displayed; manage credentials in Hermes. Stop other configuration writers before saving.</p>
    {snapshot && <>
      <div className="flex flex-wrap gap-2">
        <select aria-label="Hermes settings category" className={inputClass + ' max-w-56'} value={category} onChange={event => setCategory(event.target.value)}>
          {categories.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
        <input aria-label="Search Hermes settings" className={inputClass + ' max-w-80'} placeholder="Search settings" value={search} onChange={event => setSearch(event.target.value)} />
        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300"><input type="checkbox" checked={showAll} onChange={event => setShowAll(event.target.checked)} />Show all options</label>
      </div>
      {category === 'memory' && <div className="space-y-3 rounded-lg border border-slate-300 dark:border-slate-700 p-3">
        <label className="block space-y-1 text-xs text-slate-700 dark:text-slate-300">Memory provider
          <select aria-label="Memory provider" value={providerName} className={inputClass} onChange={event => { setError(''); setProviderName(event.target.value); }}>
            {(snapshot.fields['memory.provider']?.options ?? []).map(option => <option key={option} value={option}>{option || 'Built-in'}</option>)}
          </select>
        </label>
        {providerName && provider && <>
          {!provider.fields.length && <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">This installed provider did not expose settings. Check that the plugin and its dependencies are available in Hermes.</p>}
          {provider.fields.filter(field => providerVisible(field, providerDraft)).map(field => <label key={field.key} className="block space-y-1 text-xs text-slate-700 dark:text-slate-300">
            <span>{field.label}{field.required ? ' *' : ''}</span>
            {field.kind === 'boolean'
              ? <input type="checkbox" checked={providerDraft[field.key] === true} onChange={event => setProviderDraft(prev => ({ ...prev, [field.key]: event.target.checked }))} />
              : field.kind === 'select'
                ? <select className={inputClass} value={String(providerDraft[field.key] ?? '')} onChange={event => setProviderDraft(prev => ({ ...prev, [field.key]: event.target.value }))}>
                  {(field.options ?? []).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
                : <input className={inputClass} type={field.kind === 'secret' ? 'password' : field.kind === 'integer' || field.kind === 'number' ? 'number' : 'text'} value={String(providerDraft[field.key] ?? '')}
                  min={field.minimum ?? undefined} max={field.maximum ?? undefined} placeholder={field.kind === 'secret' && field.is_set ? 'Already set; leave blank to keep' : undefined}
                  onChange={event => setProviderDraft(prev => ({ ...prev, [field.key]: event.target.value }))} />}
            {field.description && <span className="block text-slate-500">{field.description}</span>}
          </label>)}
          <button type="button" disabled={busy || !provider.fields.length} onClick={() => void saveProvider()} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs text-white disabled:opacity-50">Save and activate provider</button>
        </>}
        {!providerName && <p className="text-xs text-slate-600 dark:text-slate-400">Use Save settings to switch to the built-in provider.</p>}
      </div>}
      <div className="grid gap-3 md:grid-cols-2">
        {fields.map(([path, field]) => <label key={path} className="block space-y-1 text-xs text-slate-700 dark:text-slate-300">
          <span className="font-mono">{path}</span>
          {field.type === 'boolean'
            ? <input type="checkbox" checked={draft[path] === true} onChange={event => setDraft(prev => ({ ...prev, [path]: event.target.checked }))} />
            : field.type === 'select'
              ? <select className={inputClass} value={String(draft[path] ?? '')} onChange={event => setDraft(prev => ({ ...prev, [path]: event.target.value }))}>
                {(field.options ?? []).map(option => <option key={option} value={option}>{option || '(default)'}</option>)}
              </select>
              : <input className={inputClass} type={field.type === 'number' ? 'number' : 'text'} value={String(draft[path] ?? '')}
                onChange={event => setDraft(prev => ({ ...prev, [path]: event.target.value }))} />}
          {field.description && <span className="block text-slate-500">{field.description}</span>}
        </label>)}
      </div>
    </>}
    {error && <p role="alert" className="whitespace-pre-wrap text-xs text-rose-700 dark:text-rose-300">{error}</p>}
    {message && <p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">{message}</p>}
  </section>;
};
