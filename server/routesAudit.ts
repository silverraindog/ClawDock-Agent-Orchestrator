/**
 * Audit trail API endpoints for inspecting and clearing recorded local actions.
 */

import express, { type Router } from 'express';
import { isApiTokenGuardEnabled } from './middleware';
import { defaultAuditStore, type AuditLogQuery } from './auditLog';

export interface AuditRouterDeps {
  auditStore?: ReturnType<typeof import('./auditLog').createAuditStore>;
  env?: NodeJS.ProcessEnv;
}

export function createAuditRouter(deps: AuditRouterDeps = {}): Router {
  const store = deps.auditStore || defaultAuditStore;
  const router = express.Router();

  router.get('/api/audit-logs', (req, res) => {
    const queryOpts: AuditLogQuery = {
      category: typeof req.query.category === 'string' ? req.query.category : undefined,
      target: typeof req.query.target === 'string' ? req.query.target : undefined,
      tenantId: typeof req.query.tenantId === 'string' ? req.query.tenantId : undefined,
      limit: typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 200,
    };
    const result = store.query(queryOpts);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      logs: result.logs,
      total: result.total,
      filePath: result.filePath,
      tokenGuardEnabled: isApiTokenGuardEnabled(deps.env),
    });
  });

  router.delete('/api/audit-logs', (_req, res) => {
    store.clear();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      logs: [],
      total: 0,
    });
  });

  return router;
}
