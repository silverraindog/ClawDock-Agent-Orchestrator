import React, { useCallback, useEffect, useState } from 'react';
import { Check, Network, Plus, RefreshCw, Server, Trash2, X } from 'lucide-react';
import {
  activateDockerProfile,
  createDockerProfile,
  deleteDockerProfile,
  fetchDockerProfiles,
  type DockerEndpointProfile,
} from '../../utils/api/docker';

export interface DockerProfilesCardProps {
  isReadOnly?: boolean;
  onProfileActivated?: () => void;
  onAddToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export const DockerProfilesCard: React.FC<DockerProfilesCardProps> = ({
  isReadOnly = false,
  onProfileActivated,
  onAddToast,
}) => {
  const [profiles, setProfiles] = useState<DockerEndpointProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [name, setName] = useState('');
  const [uri, setUri] = useState('');
  const [description, setDescription] = useState('');
  const [activateOnSave, setActivateOnSave] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);

  const loadProfiles = useCallback(async () => {
    setLoading(true);
    const data = await fetchDockerProfiles();
    if (data && Array.isArray(data.profiles)) {
      setProfiles(data.profiles);
      setActiveProfileId(data.activeProfileId);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const handleActivate = async (profile: DockerEndpointProfile) => {
    if (isReadOnly || busyId) return;
    setBusyId(profile.id);
    try {
      const res = await activateDockerProfile(profile.id);
      if (!res.ok || !('profiles' in res.data)) {
        const msg = (res.data as { error?: string })?.error || `Failed to switch profile (${res.status})`;
        onAddToast('error', 'Profile Activation Failed', msg);
        return;
      }
      setProfiles(res.data.profiles);
      setActiveProfileId(res.data.activeProfileId);
      onAddToast('success', 'Docker Endpoint Switched', `${profile.name} (${profile.uri}) is now active.`);
      onProfileActivated?.();
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (profile: DockerEndpointProfile) => {
    if (isReadOnly || profile.builtin || busyId) return;
    setBusyId(profile.id);
    try {
      const res = await deleteDockerProfile(profile.id);
      if (!res.ok || !('profiles' in res.data)) {
        const msg = (res.data as { error?: string })?.error || `Failed to remove profile (${res.status})`;
        onAddToast('error', 'Delete Profile Failed', msg);
        return;
      }
      setProfiles(res.data.profiles);
      setActiveProfileId(res.data.activeProfileId);
      onAddToast('info', 'Docker Profile Removed', `Deleted "${profile.name}".`);
      onProfileActivated?.();
    } finally {
      setBusyId(null);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReadOnly || busyId) return;
    setFormError(null);
    const trimmedName = name.trim();
    const trimmedUri = uri.trim();
    if (!trimmedName) {
      setFormError('Profile name is required.');
      return;
    }
    if (!trimmedUri.startsWith('unix://') && !trimmedUri.startsWith('tcp://')) {
      setFormError('URI must begin with unix:/// or tcp://host:port.');
      return;
    }
    setBusyId('create');
    try {
      const res = await createDockerProfile({
        name: trimmedName,
        uri: trimmedUri,
        description: description.trim() || undefined,
        activate: activateOnSave,
      });
      if (!res.ok || !('profiles' in res.data)) {
        const msg = (res.data as { error?: string })?.error || `HTTP ${res.status}`;
        setFormError(msg);
        return;
      }
      setProfiles(res.data.profiles);
      setActiveProfileId(res.data.activeProfileId);
      setName('');
      setUri('');
      setDescription('');
      setShowAddForm(false);
      onAddToast(
        'success',
        'Docker Endpoint Profile Saved',
        activateOnSave
          ? `Added and activated "${trimmedName}" (${trimmedUri}).`
          : `Saved host profile "${trimmedName}".`
      );
      if (activateOnSave) {
        onProfileActivated?.();
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      data-testid="docker-profiles-card"
      className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80 space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 flex items-center justify-center">
            <Network className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Multi-Host Docker Endpoint Profiles
            </h3>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              Switch live control between local UNIX sockets and remote TCP socket proxies (<code className="font-mono">tcp://host:2375</code>).
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadProfiles()}
            disabled={loading || Boolean(busyId)}
            aria-label="Refresh Docker endpoint profiles"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            data-testid="docker-profiles-add-toggle"
            disabled={isReadOnly}
            onClick={() => {
              setFormError(null);
              setShowAddForm((prev) => !prev);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            {showAddForm ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            <span>{showAddForm ? 'Cancel' : 'Add Host Profile'}</span>
          </button>
        </div>
      </div>

      {showAddForm && (
        <form
          onSubmit={handleCreate}
          data-testid="docker-profiles-add-form"
          className="p-4 rounded-xl border border-indigo-500/30 bg-indigo-50/40 dark:bg-indigo-950/20 space-y-3"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                Profile Name
              </span>
              <input
                type="text"
                data-testid="docker-profile-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Homelab GPU Node"
                maxLength={64}
                className="w-full px-3 py-1.5 rounded-lg text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                Endpoint URI (<code className="font-mono">tcp://</code> or <code className="font-mono">unix://</code>)
              </span>
              <input
                type="text"
                data-testid="docker-profile-uri-input"
                value={uri}
                onChange={(e) => setUri(e.target.value)}
                placeholder="tcp://192.168.1.50:2375"
                className="w-full px-3 py-1.5 rounded-lg text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </label>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <input
              type="text"
              data-testid="docker-profile-desc-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional description (e.g. WireGuard Docker proxy host)"
              maxLength={160}
              className="flex-1 px-3 py-1.5 rounded-lg text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={activateOnSave}
                onChange={(e) => setActivateOnSave(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-700 text-indigo-600 focus:ring-indigo-500"
              />
              <span>Activate immediately</span>
            </label>
            <button
              type="submit"
              data-testid="docker-profile-submit-btn"
              disabled={busyId === 'create'}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50 shrink-0"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{busyId === 'create' ? 'Saving...' : 'Save Endpoint'}</span>
            </button>
          </div>

          {formError && (
            <div
              role="alert"
              data-testid="docker-profile-form-error"
              className="text-xs text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-500/30 px-3 py-2 rounded-lg"
            >
              {formError}
            </div>
          )}
        </form>
      )}

      {loading && profiles.length === 0 ? (
        <div className="text-xs text-slate-500 py-4 text-center">Loading Docker endpoint profiles...</div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {profiles.map((profile) => {
            const isActive = profile.active || profile.id === activeProfileId;
            return (
              <div
                key={profile.id}
                data-testid={`docker-profile-item-${profile.id}`}
                className={`p-3.5 rounded-xl border flex flex-col justify-between gap-2.5 transition-colors ${
                  isActive
                    ? 'border-indigo-500/50 bg-indigo-50/50 dark:bg-indigo-950/25'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50'
                }`}
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Server className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                      <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {profile.name}
                      </span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono uppercase bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                        {profile.kind}
                      </span>
                    </div>
                    {isActive && (
                      <span
                        data-testid={`docker-profile-active-${profile.id}`}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 shrink-0"
                      >
                        <Check className="w-3 h-3" />
                        Active
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-indigo-700 dark:text-indigo-300 truncate" title={profile.uri}>
                    {profile.uri}
                  </div>
                  {profile.description && (
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 line-clamp-1">
                      {profile.description}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-800/70">
                  <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                    {profile.reachable ? 'Channel detected' : 'Standby / Offline'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {!isActive && (
                      <button
                        type="button"
                        data-testid={`docker-profile-activate-${profile.id}`}
                        disabled={isReadOnly || busyId === profile.id}
                        onClick={() => void handleActivate(profile)}
                        className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        {busyId === profile.id ? 'Switching...' : 'Activate'}
                      </button>
                    )}
                    {!profile.builtin && (
                      <button
                        type="button"
                        data-testid={`docker-profile-delete-${profile.id}`}
                        disabled={isReadOnly || busyId === profile.id}
                        onClick={() => void handleDelete(profile)}
                        title={isReadOnly ? 'Read-only viewer role cannot delete profiles' : `Delete ${profile.name}`}
                        aria-label={`Delete ${profile.name}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 border border-slate-200 dark:border-slate-700 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
