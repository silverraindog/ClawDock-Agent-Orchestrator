import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';

function resolveBuildAppVersion(): string {
  const envVersion = (process.env.APP_VERSION || '').trim();
  if (envVersion && envVersion !== 'dev') {
    return envVersion;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'));
    if (typeof pkg?.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    // Fallback to dev if package.json is unavailable
  }
  return envVersion || 'dev';
}

function formatDisplayVersion(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'dev';
  if (/^\d+\.\d+\.\d+/.test(trimmed)) return `v${trimmed}`;
  return trimmed;
}

export default defineConfig(() => {
  const rawAppVersion = resolveBuildAppVersion();
  const displayAppVersion = formatDisplayVersion(rawAppVersion);

  return {
    plugins: [react(), tailwindcss()],
    define: {
      __APP_VERSION__: JSON.stringify(displayAppVersion),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      chunkSizeWarningLimit: 800,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('recharts')) return 'charts';
            if (id.includes('d3')) return 'd3-vendor';
            if (id.includes('@monaco-editor')) return 'monaco-vendor';
            if (id.includes('@tanstack/react-query')) return 'query-vendor';
            if (id.includes('/ajv/') || id.includes('ajv-formats')) return 'ajv-vendor';
            if (id.includes('js-yaml') || id.includes('/yaml/') || id.includes('smol-toml')) {
              return 'parsers';
            }
            if (id.includes('lucide-react')) return 'icons';
            if (
              id.includes('/react/') ||
              id.includes('/react-dom/') ||
              id.includes('/react-is/') ||
              id.includes('scheduler') ||
              id.includes('use-sync-external-store')
            ) {
              return 'react-vendor';
            }
            return 'vendor';
          },
        },
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    preview: {
      host: '0.0.0.0',
      port: 3000,
    },
  };
});
