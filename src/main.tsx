import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import App from './App.tsx';
import './index.css';
import { initGlobalRequestInterceptor } from './utils/requestInterceptorStore';
import { recoverFromStaleChunk } from './utils/lazyWithRetry';
import { TabErrorBoundary } from './components/TabErrorBoundary';

// Recover once automatically if a rebuild invalidated a cached lazy chunk hash
window.addEventListener('vite:preloadError', (event) => {
  if (recoverFromStaleChunk()) {
    event.preventDefault();
  }
});

// Initialize global beforeRequest fetch interceptor and window-accessible store
initGlobalRequestInterceptor();

const queryClient = new QueryClient();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TabErrorBoundary tabLabel="Application Shell">
        <App />
      </TabErrorBoundary>
    </QueryClientProvider>
  </StrictMode>,
);
