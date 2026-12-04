import React, { useState } from 'react';
import { applyAgentUpdate } from '../utils/agentUpdate';
import { AgentId } from '../types';

export function VerifiedUpdatesTab({ selectedAgentId }: { selectedAgentId: AgentId }) {
  const [updating, setUpdating] = useState<'hermes' | 'openclaw' | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);

  const agent = selectedAgentId === 'openclaw' ? 'openclaw' : selectedAgentId === 'hermes-agent' ? 'hermes' : null;
  const name = agent === 'openclaw' ? 'OpenClaw' : 'Hermes';

  const updateAgent = async () => {
    if (!agent) return;
    if (!window.confirm(`Pull the official ${name} latest image and recreate its container? This interrupts ${name}${agent === 'openclaw' ? ' and will start it if stopped. Back up its data first; updates may migrate state' : ''}.`)) return;
    setUpdating(agent);
    setMessage('');
    setError(false);
    try {
      const containerId = await applyAgentUpdate(agent);
      setMessage(`${name} was recreated with the pulled latest image (container ${containerId}). Application health was not verified.`);
    } catch (e) {
      setError(true);
      setMessage(e instanceof Error ? e.message : 'Update failed.');
    } finally {
      setUpdating(null);
    }
  };

  return (
    <section className="p-6 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
      <h2 className="text-xl font-bold text-white">System Updates</h2>
      {agent ? <>
        <p className="text-sm text-slate-300">
          Update {name} after migration to this Compose project. This pulls the official latest image
          and recreates the container{agent === 'openclaw' ? ', starting it if stopped' : ''}.
          Back up data first; application health and rollback are not automatic.
        </p>
        <button onClick={updateAgent} disabled={updating !== null}
          className="px-4 py-2 rounded-xl bg-indigo-600 text-white disabled:opacity-50">
          {updating ? (updating === agent ? `Updating ${name}…` : 'Another update is running…') : `Update ${name} to latest`}
        </button>
      </> : <p className="text-sm text-slate-300">Updates for the selected agent are not supported yet.</p>}
      {message && <p role={error ? 'alert' : 'status'} className={error ? 'text-rose-400' : 'text-emerald-400'}>{message}</p>}
    </section>
  );
}
