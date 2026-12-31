import React, { useEffect, useState } from 'react';
import { NativeSchemaEditor } from './NativeSchemaEditor';
import { ConfirmActionModal, useConfirmDialog } from './ConfirmActionModal';
import { apiFetch } from '../utils/api/core';

interface Preview {
  token: string | null;
  diff: string;
  changed: boolean;
  warning: string | null;
}

interface DoctorPreview {
  token: string;
  backup: string;
  output: string;
}

async function repairRequest<T>(agent: 'zeroclaw' | 'openclaw', path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(`/api/${agent}/repair/${path}`, { ...init, cache: 'no-store' });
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
  const [doctor, setDoctor] = useState<DoctorPreview | null>(null);
  const [doctorOutput, setDoctorOutput] = useState('');
  const { openConfirm, confirmProps } = useConfirmDialog(busy);

  useEffect(() => {
    if (agent !== 'openclaw') return;
    let active = true;
    repairRequest<{ review: DoctorPreview | null }>('openclaw', 'doctor/current')
      .then(({ review }) => {
        if (active && review) {
          setDoctor(review);
          setDoctorOutput(review.output);
          setMessage(`Backup: ${review.backup}. The gateway is stopped while you review the report.`);
        }
      })
      .catch(err => {
        if (active) setError(err instanceof Error ? err.message : 'Could not load the doctor review.');
      });
    return () => { active = false; };
  }, [agent]);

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

  const executeApplyPreview = async (token: string) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await repairRequest<{ backup: string; message: string }>(agent, 'apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, confirmed: true }),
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

  const applyPreview = () => {
    const token = preview?.token;
    if (!token) return;
    openConfirm({
      title: `Apply ${agentName} repair`,
      message: `Apply the reviewed preview? A private backup will be created. ${agentName} will not restart.`,
      confirmLabel: 'Apply Preview',
      tone: 'warning',
      onConfirm: () => executeApplyPreview(token),
    });
  };

  const executeRunDoctor = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    setDoctorOutput('');
    try {
      const result = await repairRequest<DoctorPreview>('openclaw', 'doctor/preview', { method: 'POST' });
      setDoctor(result);
      setDoctorOutput(result.output);
      setMessage(`Backup: ${result.backup}. The gateway is stopped while you review the report.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not run OpenClaw doctor.');
    } finally {
      setBusy(false);
    }
  };

  const runDoctor = () => {
    openConfirm({
      title: 'Run OpenClaw doctor',
      message: 'Stop the OpenClaw gateway, back up its home, and run a read-only doctor report in a temporary container? The gateway stays stopped while you review it. Stop other writers first.',
      confirmLabel: 'Back Up & Run Doctor',
      tone: 'warning',
      onConfirm: executeRunDoctor,
    });
  };

  const executeFinishDoctor = async (apply: boolean, token: string) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await repairRequest<{ output?: string; message: string; backup: string }>(
        'openclaw', `doctor/${apply ? 'apply' : 'cancel'}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, confirmed: apply }),
        },
      );
      setDoctor(null);
      if (result.output) setDoctorOutput(result.output);
      setMessage(`${result.message} Backup: ${result.backup}`);
    } catch (err) {
      if (apply) setDoctor(null);
      setError(err instanceof Error ? err.message : 'Could not complete the doctor operation.');
    } finally {
      setBusy(false);
    }
  };

  const finishDoctor = (apply: boolean) => {
    if (!doctor) return;
    const token = doctor.token;
    if (apply) {
      openConfirm({
        title: 'Approve openclaw doctor --fix',
        message: 'Approve openclaw doctor --fix? It can change live configuration and state. A failed fix leaves the gateway stopped.',
        confirmLabel: 'Run doctor --fix',
        tone: 'danger',
        onConfirm: () => executeFinishDoctor(true, token),
      });
      return;
    }
    void executeFinishDoctor(false, token);
  };

  return (
    <section className="p-4 rounded-xl border border-amber-500/30 bg-white dark:bg-slate-900 space-y-3">
      {agent === 'openclaw' && (
        <div className="space-y-2 border-b border-slate-300 dark:border-slate-700 pb-4">
          <h3 className="text-sm font-bold text-amber-700 dark:text-amber-300">OpenClaw doctor</h3>
          <p className="text-xs text-slate-700 dark:text-slate-300">
            Back up OpenClaw home and review a read-only doctor report before approving fixes.
            The report does not preview every change that doctor --fix may make.
            The gateway stays stopped during review and on failure. Stop other writers first.
            External mounts and symbolic-link targets are not backed up. Reports and backups may contain secrets.
          </p>
          {!doctor ? (
            <button type="button" disabled={busy} onClick={runDoctor} className="px-3 py-1.5 rounded-lg bg-amber-600 text-xs text-white disabled:opacity-50">
              {busy ? 'Running...' : 'Back up and run OpenClaw doctor'}
            </button>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => finishDoctor(true)} className="px-3 py-1.5 rounded-lg bg-amber-600 text-xs text-white disabled:opacity-50">Approve and run doctor --fix</button>
              <button type="button" disabled={busy} onClick={() => finishDoctor(false)} className="px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-700 text-xs text-slate-900 dark:text-white disabled:opacity-50">Cancel and restore gateway</button>
            </div>
          )}
          {doctorOutput && <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 dark:bg-slate-950 p-3 text-xs text-slate-800 dark:text-slate-200">{doctorOutput}</pre>}
        </div>
      )}
      <h3 className="text-sm font-bold text-amber-700 dark:text-amber-300">{agentName} repair preview</h3>
      <p className="text-xs text-slate-700 dark:text-slate-300">
        {agent === 'zeroclaw'
          ? 'Load the live file or a backup, edit it if needed, and preview migration using the installed ZeroClaw version. Set the original schema_version yourself if it is missing; do not guess.'
          : 'Load the live file or a backup and preview a repair validated by the OpenClaw container image. The Docker filesystem safety check can take several minutes. Conflicting channel or tools settings and other validation errors require manual review in the editor. Validation does not resolve restart-loop or database errors.'}
        {' '}Preview and backups can contain secrets. Stop other configuration writers while applying.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={loadSources} className="px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-700 text-xs text-slate-900 dark:text-white disabled:opacity-50">Find files</button>
        <select value={source} disabled={busy || !sources.length} onChange={event => { setSource(event.target.value); setPreview(null); }} className="bg-slate-100 dark:bg-slate-800 text-xs text-slate-900 dark:text-white rounded-lg px-2">
          {!sources.includes(source) && <option value={source}>{source}</option>}
          {sources.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
        <button type="button" disabled={busy || !sources.includes(source)} onClick={loadSource} className="px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-700 text-xs text-slate-900 dark:text-white disabled:opacity-50">Load selected file</button>
      </div>
      {loaded && (
        <>
          <p className="text-xs text-slate-600 dark:text-slate-400">Editing: {loadedName}</p>
          <NativeSchemaEditor
            agent={agent}
            value={content}
            disabled={busy}
            onChange={value => { setContent(value); setPreview(null); }}
          />
          <button type="button" disabled={busy} onClick={createPreview} className="px-3 py-1.5 rounded-lg bg-indigo-600 text-xs text-white disabled:opacity-50">{busy ? 'Working...' : agent === 'zeroclaw' ? 'Preview migration' : 'Preview repair'}</button>
        </>
      )}
      {preview && (
        <div className="space-y-2">
          <p className="text-xs text-amber-700 dark:text-amber-300">Review all changes below, including removals and secrets. The preview expires after 10 minutes.</p>
          {preview.warning && <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">{preview.warning}</p>}
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 dark:bg-slate-950 p-3 text-xs text-slate-800 dark:text-slate-200">{preview.diff || 'No changes.'}</pre>
          <button type="button" disabled={busy || !preview.changed || !preview.token} onClick={applyPreview} className="px-3 py-1.5 rounded-lg bg-amber-600 text-xs text-white disabled:opacity-50">Confirm and apply preview</button>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-rose-700 dark:text-rose-300 whitespace-pre-wrap">{error}</p>}
      {message && <p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">{message}</p>}
      <ConfirmActionModal {...confirmProps} testId="repair-confirm-modal" />
    </section>
  );
};
