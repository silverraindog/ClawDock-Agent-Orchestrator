import express, { Router } from 'express';

export interface PresetsRouterDeps {
  loadPersistence: () => Record<string, any>;
  savePersistence: (data: Record<string, any>, contextLabel?: string) => void;
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeJsonValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item)) as unknown as T;
  }
  if (isPlainRecord(value)) {
    const out: Record<string, any> = {};
    for (const [key, val] of Object.entries(value)) {
      if (UNSAFE_KEYS.has(key)) continue;
      out[key] = sanitizeJsonValue(val);
    }
    return out as T;
  }
  return value;
}

export function createPresetsRouter(deps: PresetsRouterDeps): Router {
  const router = express.Router();

  router.get('/api/presets', (_req, res) => {
    try {
      const current = deps.loadPersistence();
      const presets = Array.isArray(current.presets) ? current.presets : [];
      return res.json({ success: true, presets, count: presets.length });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to read presets' });
    }
  });

  router.post('/api/presets', (req, res) => {
    try {
      const current = deps.loadPersistence();
      const body = isPlainRecord(req.body) ? req.body : {};
      const { preset, presets } = body;

      if (Array.isArray(presets)) {
        const sanitizedList = presets
          .filter((item) => isPlainRecord(item) && typeof item.id === 'string' && item.id.trim().length > 0)
          .slice(0, 200)
          .map((item) => sanitizeJsonValue(item));
        current.presets = sanitizedList;
        deps.savePersistence(current, 'api_presets_replace');
        return res.json({
          success: true,
          presets: current.presets,
          message: 'All presets updated in persistence.json',
        });
      }

      if (isPlainRecord(preset) && typeof preset.id === 'string' && preset.id.trim().length > 0) {
        const sanitizedPreset = sanitizeJsonValue(preset);
        const list = Array.isArray(current.presets) ? [...current.presets] : [];
        const idx = list.findIndex((p: any) => p?.id === sanitizedPreset.id);
        if (idx >= 0) {
          list[idx] = sanitizedPreset;
        } else {
          list.unshift(sanitizedPreset);
        }
        current.presets = list.slice(0, 200);
        deps.savePersistence(current, 'api_presets_upsert');
        return res.json({
          success: true,
          preset: sanitizedPreset,
          presets: current.presets,
          message: 'Preset snapshot saved to persistence.json',
        });
      }

      return res.status(400).json({ success: false, error: 'Invalid preset payload' });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to save preset' });
    }
  });

  router.delete('/api/presets/:id', (req, res) => {
    try {
      const current = deps.loadPersistence();
      const targetId = String(req.params.id || '').trim();
      if (!targetId) {
        return res.status(400).json({ success: false, error: 'Preset id is required' });
      }
      if (Array.isArray(current.presets)) {
        current.presets = current.presets.filter((p: any) => p?.id !== targetId);
        deps.savePersistence(current, 'api_presets_delete');
      }
      return res.json({
        success: true,
        message: `Preset ${targetId} removed from persistence.json`,
        presets: Array.isArray(current.presets) ? current.presets : [],
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to delete preset' });
    }
  });

  return router;
}
