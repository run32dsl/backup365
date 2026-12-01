import type { AuditEntry, AuditEvent, AuditLog, BackupCatalog } from '@backup365/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { actorOf, auditEvent, recordDenied } from './audit-events.js';
import {
  ACCESS_ACTIONS,
  COMPLIANCE_RESOURCE,
  accessRow,
  accessTotals,
  parsePeriod,
  periodBounds,
  planSheet,
  reasonGaps,
  type AccessRow,
  type ComplianceStorage,
  type Dossier,
  type Period,
} from './compliance-dossier.js';
import {
  integritySentence,
  renderAccessCsv,
  renderDossierHtml,
  renderPlansCsv,
} from './compliance-render.js';
import { cleanReason } from './mail-routes.js';
import type { SqlitePlanStore } from './sqlite/sqlite-plan-store.js';

/** Entrées lues par page dans le journal. */
const PAGE = 500;

export interface ComplianceOptions {
  plans: SqlitePlanStore | undefined;
  audit: AuditLog | undefined;
  catalog: BackupCatalog | undefined;
  storage: ComplianceStorage;
  demo: boolean;
}

/** Consultations, exports et restaurations de la période, du plus ancien au plus récent. */
async function readAccesses(
  audit: AuditLog,
  period: Period,
  catalog: BackupCatalog | undefined,
): Promise<AccessRow[]> {
  const bounds = periodBounds(period);
  // Par numéro : une entrée ajoutée pendant la lecture décale les pages, sans créer de doublon.
  const bySeq = new Map<number, AuditEntry>();
  for (const action of ACCESS_ACTIONS) {
    for (let offset = 0; ; offset += PAGE) {
      const page = await audit.list({ ...bounds, action, limit: PAGE, offset });
      for (const e of page.items) bySeq.set(e.seq, e);
      if (page.items.length < PAGE) break;
    }
  }
  const entries = [...bySeq.values()];
  let sites = new Map<string, string>();
  if (catalog && entries.some((e) => e.resource.startsWith('sharepoint.'))) {
    try {
      sites = new Map((await catalog.listSites()).map((s) => [s.id, s.displayName]));
    } catch {
      // Nom du site facultatif : l'identifiant reste.
    }
  }
  return entries
    .sort((a, b) => a.seq - b.seq)
    .map((e) => accessRow(e, sites))
    .filter((r): r is AccessRow => r !== null);
}

/** Numéro de la trace qui vient d'être inscrite, retrouvée parmi les exports de son auteur. */
async function traceSeq(audit: AuditLog, event: AuditEvent): Promise<number | null> {
  const page = await audit.list({
    from: event.at,
    actor: event.actor,
    action: event.action,
    limit: 50,
    offset: 0,
  });
  const own = page.items.find(
    (e) =>
      e.at === event.at &&
      e.resource === event.resource &&
      e.target === event.target &&
      e.reason === event.reason,
  );
  return own?.seq ?? null;
}

const day = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } as const;

/**
 * Dossier de conformité RGPD (issue #658), réservé aux administrateurs : récapitulatif avant
 * génération, puis génération des trois fichiers (dossier HTML, plans CSV, accès CSV). La trace
 * `item.export` / `compliance` est inscrite avant toute génération ; si elle échoue, rien n'est
 * produit. Les fichiers ne sont pas conservés par la console.
 */
export function registerComplianceRoutes(app: FastifyInstance, options: ComplianceOptions) {
  const { plans, audit, catalog, storage, demo } = options;

  // Le rôle est vérifié avant le corps : un refus est consigné même si la requête est invalide.
  const adminOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.session) return reply.code(401).send({ error: 'unauthenticated' });
    if (req.session.role !== 'admin') {
      if (audit) await recordDenied(audit, req, COMPLIANCE_RESOURCE, 'forbidden');
      return reply.code(403).send({ error: 'forbidden' });
    }
  };

  /** Plans du dossier ; `null` (réponse 503 déjà envoyée) si leur base ne répond pas. */
  const readPlans = (reply: FastifyReply) => {
    try {
      return (plans?.list() ?? []).map((p) => ({ id: p.id, sheet: planSheet(p, storage) }));
    } catch {
      void reply.code(503).send({ error: 'plans_unavailable' });
      return null;
    }
  };

  app.get<{ Querystring: { from: string; to: string } }>(
    '/api/compliance/summary',
    {
      preValidation: adminOnly,
      schema: {
        querystring: {
          type: 'object',
          required: ['from', 'to'],
          properties: { from: day, to: day },
        },
      },
    },
    async (req, reply) => {
      if (!audit) return reply.code(503).send({ error: 'audit_unavailable' });
      const period = parsePeriod(req.query.from, req.query.to);
      if (!period) return reply.code(400).send({ error: 'invalid_period' });
      const sheets = readPlans(reply);
      if (!sheets) return reply;
      const accesses = await readAccesses(audit, period, undefined);
      return {
        period,
        plans: sheets.length,
        missingJustification: sheets
          .filter((p) => !p.sheet.justified)
          .map((p) => ({ id: p.id, name: p.sheet.name })),
        accesses: accessTotals(accesses),
        reasons: reasonGaps(accesses),
      };
    },
  );

  app.post<{ Body: { from: string; to: string; reason?: unknown } }>(
    '/api/compliance/export',
    {
      preValidation: adminOnly,
      schema: {
        body: {
          type: 'object',
          required: ['from', 'to'],
          properties: { from: day, to: day, reason: { type: 'string' } },
        },
      },
    },
    async (req, reply) => {
      if (!audit) return reply.code(503).send({ error: 'audit_unavailable' });
      const reason = cleanReason(req.body.reason);
      if (reason === null) return reply.code(400).send({ error: 'reason_required' });
      const period = parsePeriod(req.body.from, req.body.to);
      if (!period) return reply.code(400).send({ error: 'invalid_period' });
      const sheets = readPlans(reply);
      if (!sheets) return reply;
      // Accès lus avant la trace : le dossier liste ceux annoncés par le récapitulatif, sans se
      // lister lui-même. La trace précède tout fichier : si elle échoue, rien n'est produit.
      const accesses = await readAccesses(audit, period, catalog);
      const event = auditEvent(req, 'item.export', COMPLIANCE_RESOURCE, {
        target: `from=${period.from};to=${period.to}`,
        reason,
      });
      await audit.record(event);
      // Dernière empreinte lue avant le contrôle : elle est couverte par lui.
      const last = (await audit.list({ limit: 1, offset: 0 })).items[0];
      const verification = await audit.verify();
      const dossier: Dossier = {
        period,
        generatedAt: event.at,
        actor: actorOf(req),
        reason,
        demo,
        plans: sheets.map((p) => p.sheet),
        accesses,
        trace: await traceSeq(audit, event),
        integrity: { verification, last: last ? { seq: last.seq, hash: last.hash } : null },
      };
      const stamp = event.at.slice(0, 10);
      return {
        generatedAt: event.at,
        integrity: {
          ok: verification.ok,
          entries: verification.entries,
          ...(verification.ok ? {} : { brokenAt: verification.brokenAt }),
          sentence: integritySentence(dossier),
        },
        files: [
          {
            kind: 'html',
            name: `dossier-conformite-${stamp}.html`,
            type: 'text/html;charset=utf-8',
            content: renderDossierHtml(dossier),
          },
          {
            kind: 'plans',
            name: `conformite-plans-${stamp}.csv`,
            type: 'text/csv;charset=utf-8',
            content: renderPlansCsv(dossier),
          },
          {
            kind: 'accesses',
            name: `conformite-acces-${stamp}.csv`,
            type: 'text/csv;charset=utf-8',
            content: renderAccessCsv(dossier),
          },
        ],
      };
    },
  );
}
