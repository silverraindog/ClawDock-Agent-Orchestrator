import React, { useEffect, useState } from 'react';
import { AlertTriangle, Container, X } from 'lucide-react';

export interface SimulationModeBannerProps {
  isSimulated: boolean;
  socketPath?: string;
  onOpenDocker?: () => void;
}

export const SimulationModeBanner: React.FC<SimulationModeBannerProps> = ({
  isSimulated,
  socketPath,
  onOpenDocker,
}) => {
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!isSimulated) {
      setDismissed(false);
    }
  }, [isSimulated]);

  if (!isSimulated || dismissed) return null;

  return (
    <div
      role="status"
      data-testid="simulation-mode-banner"
      className="bg-amber-500/10 border-b border-amber-500/30 px-4 sm:px-6 py-2 flex items-center justify-between gap-3 text-xs text-amber-800 dark:text-amber-200"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
        <p className="truncate">
          <span className="font-semibold text-amber-100">Preview mode:</span> Docker control socket
          {socketPath ? ` (${socketPath})` : ''} is not connected. Container start, restart, and cleanup actions are simulated; configuration edits still save locally.
        </p>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {onOpenDocker && (
          <button
            type="button"
            onClick={onOpenDocker}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/30 text-amber-100 font-medium transition-colors cursor-pointer"
          >
            <Container className="w-3.5 h-3.5" />
            <span>Check Docker</span>
          </button>
        )}
        <button
          type="button"
          aria-label="Dismiss preview mode banner"
          onClick={() => setDismissed(true)}
          className="p-1 rounded-lg text-amber-300/80 hover:text-amber-100 hover:bg-amber-500/20 transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
