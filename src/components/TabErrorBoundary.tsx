import React from 'react';
import { AlertTriangle, Home, RefreshCw, RotateCcw } from 'lucide-react';

export interface TabErrorBoundaryProps {
  children: React.ReactNode;
  resetKey?: string;
  tabLabel?: string;
  onGoHome?: () => void;
}

interface TabErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  isChunkError: boolean;
}

const CHUNK_ERROR_RE =
  /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed/i;

export class TabErrorBoundary extends React.Component<
  TabErrorBoundaryProps,
  TabErrorBoundaryState
> {
  declare readonly props: Readonly<TabErrorBoundaryProps>;
  declare state: TabErrorBoundaryState;
  declare setState: (
    nextState:
      | TabErrorBoundaryState
      | Partial<TabErrorBoundaryState>
      | ((prevState: Readonly<TabErrorBoundaryState>) => Partial<TabErrorBoundaryState> | null)
  ) => void;

  constructor(props: TabErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      isChunkError: false,
    };
  }

  static getDerivedStateFromError(error: Error): TabErrorBoundaryState {
    const message = error?.message ? String(error.message) : 'Unexpected rendering error.';
    return {
      hasError: true,
      errorMessage: message,
      isChunkError: CHUNK_ERROR_RE.test(error?.name || '') || CHUNK_ERROR_RE.test(message),
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(
      `[TabErrorBoundary] Unhandled error in ${this.props.tabLabel || 'view'}:`,
      error?.message || error,
      info?.componentStack ? info.componentStack.split('\n').slice(0, 6).join('\n') : ''
    );
  }

  componentDidUpdate(prevProps: TabErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '', isChunkError: false });
    }
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, errorMessage: '', isChunkError: false });
  };

  private handleReload = (): void => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { tabLabel = 'this view', onGoHome } = this.props;
    const { errorMessage, isChunkError } = this.state;

    return (
      <div
        role="alert"
        data-testid="tab-error-boundary"
        className="w-full max-w-xl mx-auto my-10 rounded-2xl border border-rose-500/30 bg-white/95 dark:bg-slate-900/95 p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-600 dark:text-rose-400 shrink-0">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="min-w-0 space-y-1">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              {isChunkError
                ? `Could not load ${tabLabel}`
                : `Something went wrong in ${tabLabel}`}
            </h2>
            <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              {isChunkError
                ? 'A lazy-loaded bundle could not be fetched. This usually happens after the app is rebuilt or temporarily offline. Retry or reload the page.'
                : 'This panel encountered an unexpected error. Other tabs and agent drafts remain intact.'}
            </p>
          </div>
        </div>

        {errorMessage && (
          <details className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/80 px-3 py-2 text-[11px] text-slate-600 dark:text-slate-400">
            <summary className="cursor-pointer font-semibold text-slate-700 dark:text-slate-300 select-none">
              Error details
            </summary>
            <p className="mt-2 font-mono text-rose-700 dark:text-rose-300 break-words whitespace-pre-wrap">
              {errorMessage}
            </p>
          </details>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            data-testid="tab-error-retry-btn"
            onClick={this.handleRetry}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 border border-indigo-400/50 cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Retry View</span>
          </button>
          {onGoHome && (
            <button
              type="button"
              data-testid="tab-error-home-btn"
              onClick={() => {
                this.handleRetry();
                onGoHome();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-800 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 cursor-pointer transition-colors"
            >
              <Home className="w-3.5 h-3.5" />
              <span>Return to Dashboard</span>
            </button>
          )}
          <button
            type="button"
            data-testid="tab-error-reload-btn"
            onClick={this.handleReload}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-950 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-300 dark:border-slate-700 cursor-pointer transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Reload Page</span>
          </button>
        </div>
      </div>
    );
  }
}

export default TabErrorBoundary;
