import React, { useState } from 'react';

interface Preview {
  token: string | null;
  diff: string;
  changed: boolean;
  warning: string | null;
}

async function repairRequest<T>(agent: 'zeroclaw' | 'openclaw', path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/${agent}/repair/${path}`, { ...init, cache: 'no-store' });
  const body = await response.json();
  if (!response.ok) throw new Error(typeof body.detail === 'string' ? body.detail : 'Repair request failed.');
  return body as T;
}

export const ZeroClawRepair: React.FC<{ agent?: 'zeroclaw' | 'openclaw' }> = ({ agent: selectedAgent }) => {
  const agent: 'zeroclaw' | 'openclaw' = selectedAgent ?? 'zeroclaw';
  const agentName = agent === 'zeroclaw' ? 'ZeroClaw' : 'OpenClaw';
  const defaultFile = agent === 'zeroclaw' ? 'config.toml' : 'openclaw.json';
  const [sources, setSources] = useState<string[]>([]);
  const [source, setSource] = useState(defaultFile);
  const [content, setContent] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [loadedName, setLoadedName] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const loadSources = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await repairRequest<{ sources: string[] }>(agent, 'sources');
      setSources(result.sources);
      if (!result.sources.length) setError(`No ${agentName} ${defaultFile} or backup was found.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not list configuration files.');
    } finally {
      setBusy(false);
    }
  };

  const loadSource = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    setPreview(null);
    try {
      const result = await repairRequest<{ content: string }>(agent, `source?name=${encodeURIComponent(source)}`);
      setContent(result.content);
      setLoaded(true);
      setLoadedName(source);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load configuration.');
    } finally {
      setBusy(false);
    }
  };

  const createPreview = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    setPreview(null);
    try {
      const result = await repairRequest<Preview>(agent, 'preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
      });
      setPreview(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not preview migration.');
    } finally {
      setBusy(false);
    }
  };

  const applyPreview = async () => {
    if (!preview?.token || !window.confirm(`Apply the reviewed preview? A private backup will be created. ${agentName} will not restart.`)) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await repairRequest<{ backup: string; message: string }>(agent, 'apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: preview.token, confirmed: true }),
      });
      setPreview(null);
      setMessage(`${result.message} Backup: ${result.backup}`);
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : 'Could not apply preview.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="p-4 rounded-xl border border-amber-500/30 bg-slate-900 space-y-3">
      <h3 className="text-sm font-bold text-amber-300">{agentName} repair preview</h3>
      <p className="text-xs text-slate-300">
        {agent === 'zeroclaw'
          ? 'Load the live file or a backup, edit it if needed, and preview migration using the installed ZeroClaw version. Set the original schema_version yourself if it is missing; do not guess.'
          : 'Load the live file or a backup and preview a repair validated by the OpenClaw container image. The Docker filesystem safety check can take several minutes. Conflicting channel or tools settings and other validation errors require manual review in the editor. Validation does not resolve restart-loop or database errors.'}
        {' '}Preview and backups can contain secrets. Stop other configuration writers while applying.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={loadSources} className="px-3 py-1.5 rounded-lg bg-slate-700 text-xs text-white disabled:opacity-50">Find files</button>
        <select value={source} disabled={busy || !sources.length} onChange={event => { setSource(event.target.value); setPreview(null); }} className="bg-slate-800 text-xs text-white rounded-lg px-2">
          {!sources.includes(source) && <option value={source}>{source}</option>}
          {sources.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
        <button type="button" disabled={busy || !sources.includes(source)} onClick={loadSource} className="px-3 py-1.5 rounded-lg bg-slate-700 text-xs text-white disabled:opacity-50">Load selected file</button>
      </div>
      {loaded && (
        <>
          <p className="text-xs text-slate-400">Editing: {loadedName}</p>
          <textarea
            aria-label={`${agentName} configuration to repair`}
            className="w-full min-h-64 rounded-lg bg-slate-950 text-slate-200 text-xs font-mono p-3"
            value={content}
            disabled={busy}
            onChange={event => { setContent(event.target.value); setPreview(null); }}
          />
          <button type="button" disabled={busy} onClick={createPreview} className="px-3 py-1.5 rounded-lg bg-indigo-600 text-xs text-white disabled:opacity-50">{busy ? 'Working...' : agent === 'zeroclaw' ? 'Preview migration' : 'Preview repair'}</button>
        </>
      )}
      {preview && (
        <div className="space-y-2">
          <p className="text-xs text-amber-300">Review all changes below, including removals and secrets. The preview expires after 10 minutes.</p>
          {preview.warning && <p role="alert" className="text-xs text-amber-300">{preview.warning}</p>}
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-950 p-3 text-xs text-slate-200">{preview.diff || 'No changes.'}</pre>
          <button type="button" disabled={busy || !preview.changed || !preview.token} onClick={applyPreview} className="px-3 py-1.5 rounded-lg bg-amber-600 text-xs text-white disabled:opacity-50">Confirm and apply preview</button>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-rose-300 whitespace-pre-wrap">{error}</p>}
      {message && <p role="status" className="text-xs text-emerald-300">{message}</p>}
    </section>
  );
};
