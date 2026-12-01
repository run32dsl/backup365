import {
  MAX_THRESHOLD_PCT,
  MEASURE_RETENTION_DAYS,
  MIN_THRESHOLD_PCT,
  storageBreakdown,
  storageForecast,
  utcDay,
  type AuditLog,
  type StorageForecast,
  type StorageSettings,
} from '@backup365/core';
import type { FastifyInstance } from 'fastify';
import { auditEvent, recordDenied } from './audit-events.js';
import { placeDemoPlans } from './storage-demo.js';
import type { SqlitePlanStore } from './sqlite/sqlite-plan-store.js';
import type { SqliteStorageStore } from './sqlite/sqlite-storage-store.js';

/** Prévision du moment ; `null` sans mesure. Partagée par la page, l'accueil et le rapport. */
export function currentForecast(
  store: SqliteStorageStore,
  now = new Date(),
): StorageForecast | null {
  return storageForecast(store.measures(), store.settings(), utcDay(now));
}

/** `4000000000000/80`, `none/80` : réglages tels qu'inscrits au journal d'audit. */
const settingsText = (s: StorageSettings): string =>
  `${s.capacityBytes ?? 'none'}/${s.thresholdPct}`;

/**
 * Stockage (issue #659) : occupation, évolution et dates estimées. Aucune lecture de contenu, ni
 * nom de personne, de boîte ou de site : pas de motif demandé, pas d'entrée au journal pour une
 * consultation. Seule la modification de la capacité y est inscrite.
 */
export function registerStorageRoutes(
  app: FastifyInstance,
  store: SqliteStorageStore | undefined,
  plans: SqlitePlanStore | undefined,
  audit: AuditLog | undefined,
  demo = false,
) {
  // Page « Stockage » : administrateurs seulement.
  app.get('/api/storage', async (req, reply) => {
    if (!req.session) return reply.code(401).send({ error: 'unauthenticated' });
    if (req.session.role !== 'admin') {
      if (audit) await recordDenied(audit, req, 'storage', 'forbidden');
      return reply.code(403).send({ error: 'forbidden' });
    }
    if (!store) return reply.code(503).send({ error: 'storage_unavailable' });
    const named = plans?.list().map((p) => ({ id: p.id, name: p.name })) ?? [];
    // Démo : un plan créé après les mesures fictives reçoit son volume (#700).
    if (demo) placeDemoPlans(store, named);
    const measures = store.measures().slice(-MEASURE_RETENTION_DAYS);
    return {
      settings: store.settings(),
      forecast: currentForecast(store),
      measures: measures.map((m) => ({ day: m.day, totalBytes: m.totalBytes })),
      ...storageBreakdown(measures, named),
    };
  });

  // Alerte de l'accueil, pour tout rôle : un opérateur n'apprend que le niveau, sans chiffre.
  app.get('/api/storage/alert', async (req, reply) => {
    if (!req.session) return reply.code(401).send({ error: 'unauthenticated' });
    if (!store) return reply.code(503).send({ error: 'storage_unavailable' });
    const f = currentForecast(store);
    const level = f?.level === 'warning' || f?.level === 'full' ? f.level : null;
    if (req.session.role !== 'admin' || !f || level === null) return { level };
    return { level, percent: f.percent, saturation: f.saturation };
  });

  app.put<{ Body: StorageSettings }>(
    '/api/storage/settings',
    {
      schema: {
        body: {
          type: 'object',
          required: ['capacityBytes', 'thresholdPct'],
          additionalProperties: false,
          properties: {
            capacityBytes: {
              type: ['integer', 'null'],
              minimum: 1,
              maximum: Number.MAX_SAFE_INTEGER,
            },
            thresholdPct: {
              type: 'integer',
              minimum: MIN_THRESHOLD_PCT,
              maximum: MAX_THRESHOLD_PCT,
            },
          },
        },
      },
    },
    async (req, reply) => {
      if (!req.session) return reply.code(401).send({ error: 'unauthenticated' });
      if (req.session.role !== 'admin') {
        if (audit) await recordDenied(audit, req, 'storage', 'forbidden');
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (!store) return reply.code(503).send({ error: 'storage_unavailable' });
      if (!audit) return reply.code(503).send({ error: 'audit_unavailable' });
      const before = store.settings();
      const after: StorageSettings = {
        capacityBytes: req.body.capacityBytes,
        thresholdPct: req.body.thresholdPct,
      };
      // Consigné d'abord, anciennes et nouvelles valeurs : sans trace, rien ne change.
      await audit.record(
        auditEvent(req, 'settings.update', 'storage', {
          target: `before=${settingsText(before)};after=${settingsText(after)}`,
        }),
      );
      store.saveSettings(after, new Date().toISOString());
      return { settings: store.settings(), forecast: currentForecast(store) };
    },
  );
}
