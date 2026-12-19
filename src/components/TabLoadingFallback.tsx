import React from 'react';
import { Loader2 } from 'lucide-react';

export const TabLoadingFallback: React.FC<{ label?: string }> = ({ label = 'Loading view…' }) => (
  <div
    data-testid="tab-loading-fallback"
    className="flex flex-col items-center justify-center min-h-[240px] rounded-2xl border border-slate-800/80 bg-slate-900/40 text-slate-400 gap-2.5"
    role="status"
    aria-live="polite"
  >
    <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
    <span className="text-xs font-medium">{label}</span>
  </div>
);

export default TabLoadingFallback;
