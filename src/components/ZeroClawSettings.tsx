import React, { useEffect, useState } from 'react';
import { EnvFilesEditor } from './EnvFilesEditor';
import { ZeroClawRepair } from './ZeroClawRepair';

type FieldValue = string | number | boolean | string[] | null;
interface Field {
  label: string;
  type: 'string' | 'number' | 'integer' | 'boolean' | 'strings';
  value: FieldValue;
}
interface Form {
  revision: string;
  agent: string;
  provider: string;
  fields: Record<string, Field>;
  profiles: Record<string, Record<string, Field>>;
}

function displayValue(field: Field): string | boolean {
  return field.type === 'boolean' ? Boolean(field.value) : Array.isArray(field.value) ? field.value.join(', ') : String(field.value ?? '');
}

async function request<T>(init?: RequestInit): Promise<T> {
  const response = await fetch('/api/zeroclaw/repair/form', { ...init, cache: 'no-store' });
  const body = await response.json();
  if (!response.ok) throw new Error(typeof body.detail === 'string' ? body.detail : 'ZeroClaw configuration request failed.');
  return body as T;
}

export const ZeroClawSettings: React.FC<{ initialNative?: boolean }> = ({ initialNative }) => {
  const [view, setView] = useState<'config' | 'native' | 'env'>(initialNative ? 'native' : 'config');
  const [form, setForm] = useState<Form | null>(null);
  const [provider, setProvider] = useState('');
  const [draft, setDraft] = useState<Record<string, string | boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = async () => {
    setBusy(true);
    setError('');
    try {
      const next = await request<Form>();
      setForm(next);
      setProvider(next.provider);
      setDraft(Object.fromEntries(Object.entries({ ...next.fields, ...next.profiles[next.provider] }).map(([key, field]) => [key, displayValue(field)])));
    } catch (err) {
      setForm(null);
      setError(err instanceof Error ? err.message : 'Could not load configuration.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const selectProvider = (next: string) => {
    if (!form) return;
    const currentFields = form.profiles[provider];
    if (Object.entries<Field>(currentFields).some(([key, field]) => draft[key] !== displayValue(field)) &&
        !window.confirm('Discard unsaved edits to the current model profile?')) return;
    setProvider(next);
    setDraft(previous => ({
      ...previous,
      ...Object.fromEntries(Object.entries<Field>(form.profiles[next]).map(([key, field]) => [key, displayValue(field)])),
    }));
  };

  const save = async (restart: boolean) => {
    if (!form) return;
    if (restart && !window.confirm('Save the ZeroClaw configuration and restart its container?')) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const changes: Record<string, FieldValue> = {};
      for (const [key, field] of Object.entries<Field>({ ...form.profiles[provider], ...form.fields })) {
        const input = draft[key];
        const original = displayValue(field);
        if (input === original) continue;
        if (field.type === 'boolean') changes[key] = input === true;
        else if (field.type === 'strings') changes[key] = String(input).split(',').map(item => item.trim()).filter(Boolean);
        else if (field.type === 'number' || field.type === 'integer') {
          const text = String(input).trim();
          const number = Number(text);
          if (text && (!Number.isFinite(number) || (field.type === 'integer' && !Number.isInteger(number)))) {
            throw new Error(`${field.label} must be a valid ${field.type}.`);
          }
          changes[key] = text ? number : null;
        } else changes[key] = String(input);
      }
      if (!Object.keys(changes).length && provider === form.provider) throw new Error('No changes to save.');
      const result = await request<{ message: string; backup: string }>({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: form.revision, changes, provider, restart }),
      });
      setMessage(`${result.message} Backup: ${result.backup}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save configuration.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-900 p-4">
        <h2 className="text-lg font-bold text-white">ZeroClaw Configuration</h2>
        <div className="flex gap-2">
          <button type="button" disabled={busy || !form || view !== 'config'} onClick={() => void save(false)} className="rounded-lg bg-slate-700 px-3 py-2 text-xs text-white disabled:opacity-50">Save File</button>
          <button type="button" disabled={busy || !form || view !== 'config'} onClick={() => void save(true)} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs text-white disabled:opacity-50">Save &amp; Apply to Agent</button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setView('config')} aria-pressed={view === 'config'} className={`rounded-lg px-3 py-2 text-xs text-white ${view === 'config' ? 'bg-indigo-600' : 'bg-slate-700'}`}>Configuration</button>
        <button type="button" onClick={() => setView('native')} aria-pressed={view === 'native'} className={`rounded-lg px-3 py-2 text-xs text-white ${view === 'native' ? 'bg-indigo-600' : 'bg-slate-700'}`}>Native (config.toml)</button>
        <button type="button" onClick={() => setView('env')} aria-pressed={view === 'env'} className={`rounded-lg px-3 py-2 text-xs text-white ${view === 'env' ? 'bg-indigo-600' : 'bg-slate-700'}`}>Environment Files</button>
      </div>
      {view === 'env' ? <EnvFilesEditor agentId="zeroclaw" /> : view === 'native' ? <ZeroClawRepair /> : (
        <div className="space-y-4 rounded-xl bg-slate-900 p-4">
          <p className="text-xs text-slate-300">
            Edits apply to the single linked agent and its existing provider and channels. Secrets, other profiles, and settings not shown here remain unchanged; use Native repair preview to edit them.
          </p>
          {form && <>
            <p className="text-xs text-slate-400">Agent: {form.agent}</p>
            <label className="block space-y-1 text-xs text-slate-300">
              <span className="block">Provider profile</span>
              <select value={provider} disabled={busy} onChange={event => selectProvider(event.target.value)} className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white">
                {Object.keys(form.profiles).map(name => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              {Object.entries<Field>({ ...form.profiles[provider], ...form.fields }).map(([key, field]) => (
                <label key={key} className="space-y-1 text-xs text-slate-300">
                  <span className="block">{field.label}</span>
                  {field.type === 'boolean' ? (
                    <input type="checkbox" checked={draft[key] === true} onChange={event => setDraft(prev => ({ ...prev, [key]: event.target.checked }))} disabled={busy} />
                  ) : (
                    <input
                      type={field.type === 'number' || field.type === 'integer' ? 'number' : 'text'}
                      step={field.type === 'number' ? 'any' : undefined}
                      value={String(draft[key] ?? '')}
                      onChange={event => setDraft(prev => ({ ...prev, [key]: event.target.value }))}
                      disabled={busy}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                    />
                  )}
                  {field.type === 'strings' && <span className="block text-slate-400">Comma-separated IDs</span>}
                </label>
              ))}
            </div>
          </>}
          <button type="button" disabled={busy} onClick={() => void load()} className="rounded-lg bg-slate-700 px-3 py-2 text-xs text-white disabled:opacity-50">Reload live configuration</button>
        </div>
      )}
      {error && <p role="alert" className="whitespace-pre-wrap text-xs text-rose-300">{error}</p>}
      {message && <p role="status" className="text-xs text-emerald-300">{message}</p>}
    </div>
  );
};
