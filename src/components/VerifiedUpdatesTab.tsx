import React, { useState } from 'react';
import { applyAgentUpdate } from '../utils/agentUpdate';
import { AgentId } from '../types';
import { ConfirmActionModal, useConfirmDialog } from './ConfirmActionModal';

export function VerifiedUpdatesTab({ selectedAgentId }: { selectedAgentId: AgentId }) {
  const [updating, setUpdating] = useState<'hermes' | 'zeroclaw' | 'openclaw' | 'picoclaw' | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const { openConfirm, confirmProps } = useConfirmDialog(updating !== null);

  const agentMap: Record<string, 'hermes' | 'zeroclaw' | 'openclaw' | 'picoclaw'> = {
    'hermes-agent': 'hermes',
    'zeroclaw': 'zeroclaw',
    'openclaw': 'openclaw',
    'picoclaw': 'picoclaw'
  };
  const agent = agentMap[selectedAgentId] || 'hermes';
  const nameMap: Record<string, string> = {
    'hermes': 'Hermes',
    'zeroclaw': 'ZeroClaw',
    'openclaw': 'OpenClaw',
    'picoclaw': 'PicoClaw'
  };
  const name = nameMap[agent];

  const executeUpdateAgent = async (
    targetAgent: 'hermes' | 'zeroclaw' | 'openclaw' | 'picoclaw',
    targetName: string
  ) => {
    setUpdating(targetAgent);
    setMessage('');
    setError(false);
    try {
      const containerId = await applyAgentUpdate(targetAgent);
      setMessage(`${targetName} was recreated with the pulled latest image (container ${containerId}). Application health was not verified.`);
    } catch (e) {
      setError(true);
      setMessage(e instanceof Error ? e.message : 'Update failed.');
    } finally {
      setUpdating(null);
    }
  };

  const updateAgent = () => {
    const targetAgent = agent;
    const targetName = name;
    openConfirm({
      title: `Update ${targetName} to latest`,
      message: `Pull the official ${targetName} latest image and recreate its container? This interrupts ${targetName} and will start it if stopped. Back up its data first; updates may migrate state.`,
      confirmLabel: `Update ${targetName}`,
      tone: 'warning',
      onConfirm: () => executeUpdateAgent(targetAgent, targetName),
    });
  };

  return (
    <section className="p-6 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
      <h2 className="text-xl font-bold text-white">System Updates</h2>
      <p className="text-sm text-slate-300">
        Update {name} after migration to this Compose project. This pulls the official latest image
        and recreates the container, starting it if stopped.
        Back up data first; application health and rollback are not automatic.
      </p>
      <button onClick={updateAgent} disabled={updating !== null}
        className="px-4 py-2 rounded-xl bg-indigo-600 text-white disabled:opacity-50">
        {updating ? (updating === agent ? `Updating ${name}…` : 'Another update is running…') : `Update ${name} to latest`}
      </button>
      {message && <p role={error ? 'alert' : 'status'} className={error ? 'text-rose-400' : 'text-emerald-400'}>{message}</p>}
      <ConfirmActionModal {...confirmProps} testId="verified-update-confirm-modal" />
    </section>
  );
}
