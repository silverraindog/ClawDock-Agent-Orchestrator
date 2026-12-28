import express, { Express, Router } from 'express';
import type { AgentId } from '../src/types';
import { isSupportedAgentId, runConfigPreflight } from '../src/utils/configPreflight';
import { inspectHostReadiness } from './hostReadiness';

export const SUPPORTED_PARITY_AGENTS: AgentId[] = [
  'hermes-agent',
  'zeroclaw',
  'openclaw',
  'picoclaw',
];

const AGENT_CATALOG = [
  {
    id: 'hermes-agent',
    name: 'Hermes Agent',
    framework: 'Nous Research / Python',
    language: 'Python 3.11',
    defaultPort: 8080,
    dockerImage: 'ghcr.io/nousresearch/hermes-agent:latest',
    version: 'v0.9.4',
  },
  {
    id: 'zeroclaw',
    name: 'ZeroClaw',
    framework: 'ZeroClaw Engine',
    language: 'Rust',
    defaultPort: 8081,
    dockerImage: 'zeroclaw/zeroclaw:latest',
    version: 'v0.4.1',
  },
  {
    id: 'openclaw',
    name: 'OpenClaw',
    framework: 'OpenClaw Foundation',
    language: 'TypeScript / Node.js',
    defaultPort: 8082,
    dockerImage: 'openclaw/openclaw:latest',
    version: 'v1.2.0',
  },
  {
    id: 'picoclaw',
    name: 'PicoClaw',
    framework: 'Sipeed Edge Go',
    language: 'Go 1.22',
    defaultPort: 8083,
    dockerImage: 'sipeed/picoclaw:latest',
    version: 'v0.8.2',
  },
] as const;

function collectExpressApiRoutes(app: Express): string[] {
  const routes = new Set<string>();
  const stack: any[] = (app as any)?._router?.stack || [];
  const visit = (layers: any[], prefix = '') => {
    for (const layer of layers) {
      if (layer?.route?.path) {
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        const methods = Object.keys(layer.route.methods || {}).filter((m) => layer.route.methods[m]);
        for (const p of paths) {
          if (typeof p !== 'string') continue;
          const full = `${prefix}${p}`.replace(/\/+/g, '/');
          if (!full.startsWith('/api/')) continue;
          for (const method of methods) {
            routes.add(`${method.toUpperCase()} ${full}`);
          }
        }
      } else if (layer?.name === 'router' && Array.isArray(layer?.handle?.stack)) {
        visit(layer.handle.stack, prefix);
      }
    }
  };
  visit(stack);
  return Array.from(routes).sort();
}

export function createSystemRouter(app: Express): Router {
  const router = express.Router();

  router.get('/api/agents', (_req, res) => {
    return res.json(AGENT_CATALOG);
  });

  router.get('/api/setup/host-status', (_req, res) => {
    return res.json(inspectHostReadiness());
  });

  router.post('/api/agents/:agentId/config/preflight', (req, res) => {
    const { agentId } = req.params;
    if (!isSupportedAgentId(agentId)) {
      return res.status(400).json({
        error: `Unsupported agentId '${agentId}'. Expected one of: ${SUPPORTED_PARITY_AGENTS.join(', ')}.`,
      });
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const config = body.config && typeof body.config === 'object' ? body.config : body;
    const manualNativeContent =
      typeof body.manualNativeContent === 'string' ? body.manualNativeContent : undefined;

    return res.json(
      runConfigPreflight(agentId, config, {
        manualNativeContent,
        source: 'express',
      })
    );
  });

  router.post('/api/fleet/preflight', (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const configsMap =
      body.configs && typeof body.configs === 'object'
        ? (body.configs as Record<string, any>)
        : (body as Record<string, any>);

    const reports: Record<string, ReturnType<typeof runConfigPreflight>> = {};
    let totalBlockers = 0;
    let totalWarnings = 0;

    for (const agentId of SUPPORTED_PARITY_AGENTS) {
      const report = runConfigPreflight(agentId, configsMap?.[agentId] || {}, {
        source: 'express',
      });
      reports[agentId] = report;
      totalBlockers += report.blockers.length;
      totalWarnings += report.warnings.length;
    }

    return res.json({
      source: 'express',
      ok: totalBlockers === 0 && totalWarnings === 0,
      canProceedAll: totalBlockers === 0,
      totalBlockers,
      totalWarnings,
      reports,
      checkedAt: new Date().toISOString(),
    });
  });

  router.get('/api/system/parity', (_req, res) => {
    const routes = collectExpressApiRoutes(app);
    return res.json({
      backend: 'node-express',
      agents: [...SUPPORTED_PARITY_AGENTS].sort(),
      routers: ['routesSystem', 'routesPresets', 'routesMcp', 'routesEverOS', 'routesParity', 'routesDocker', 'routesUpdates'],
      routeCount: routes.length,
      routes,
      preflightSupported: true,
      fleetPreflightSupported: true,
      checkedAt: new Date().toISOString(),
    });
  });

  return router;
}
