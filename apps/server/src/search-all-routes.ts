import type { AuditLog, SearchIndex } from '@backup365/core';
import type { FastifyInstance } from 'fastify';
import { auditEvent, recordDenied } from './audit-events.js';
import { cleanReason } from './mail-routes.js';
import { MAX_PAGE_SIZE } from './search-routes.js';

/** Ressource d'audit de la recherche dans toutes les boîtes (ADR 0026). */
export const SEARCH_ALL_RESOURCE = 'mail.search.all';

interface SearchAllBody {
  reason?: unknown;
  address?: string;
  subject?: string;
  after?: string;
  before?: string;
  limit: number;
  offset: number;
}

const text = { type: 'string', minLength: 1, maxLength: 256 } as const;
const date = { type: 'string', format: 'date-time' } as const;

/**
 * Critères tels que saisis, pour le journal : `address=…;subject=…;after=…;before=…` (valeurs
 * encodées, critères absents omis) ; `*` sans aucun critère. Jamais l'objet d'un mail trouvé.
 */
export function criteriaTarget(body: SearchAllBody): string {
  const pairs = (['address', 'subject', 'after', 'before'] as const)
    .filter((key) => body[key] !== undefined)
    .map((key) => `${key}=${encodeURIComponent(body[key]!)}`);
  return pairs.length > 0 ? pairs.join(';') : '*';
}

/**
 * `POST /api/search/all-mailboxes` (issue #649) : recherche de mails dans toutes les boîtes
 * sauvegardées, pour répondre à une demande d'accès. Réservée aux administrateurs. Le motif et
 * les critères sont dans le corps, jamais dans l'adresse ; le motif est exigé à chaque page.
 * Chaque page est consignée (motif, critères, nombre total de résultats) avant d'être envoyée.
 */
export function registerSearchAllRoutes(
  app: FastifyInstance,
  index: SearchIndex | undefined,
  audit: AuditLog | undefined,
) {
  app.post<{ Body: SearchAllBody }>(
    '/api/search/all-mailboxes',
    {
      // Le rôle est vérifié avant le corps : un refus est consigné même si le corps est invalide.
      preValidation: async (req, reply) => {
        if (!req.session) return reply.code(401).send({ error: 'unauthenticated' });
        if (req.session.role !== 'admin') {
          if (audit) await recordDenied(audit, req, SEARCH_ALL_RESOURCE, 'forbidden');
          return reply.code(403).send({ error: 'forbidden' });
        }
      },
      schema: {
        body: {
          type: 'object',
          properties: {
            reason: { type: 'string' },
            address: text,
            subject: text,
            after: date,
            before: date,
            limit: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: 25 },
            offset: { type: 'integer', minimum: 0, maximum: 1_000_000, default: 0 },
          },
        },
      },
    },
    async (req, reply) => {
      if (!audit) return reply.code(503).send({ error: 'search_unavailable' });
      const reason = cleanReason(req.body.reason);
      if (reason === null) return reply.code(400).send({ error: 'reason_required' });
      const { address, subject, after, before, limit, offset } = req.body;
      // Le format `date-time` accepte des dates que JavaScript refuse (seconde intercalaire).
      if ([after, before].some((d) => d !== undefined && isNaN(Date.parse(d)))) {
        return reply.code(400).send({ error: 'invalid_date' });
      }
      if (!index) {
        await recordDenied(audit, req, SEARCH_ALL_RESOURCE, 'index_unavailable');
        return reply.code(503).send({ error: 'search_unavailable' });
      }
      const page = await index.search({
        ...(address !== undefined ? { party: address } : {}),
        ...(subject !== undefined ? { subject } : {}),
        ...(after !== undefined ? { after } : {}),
        ...(before !== undefined ? { before } : {}),
        limit,
        offset,
      });
      // Fail-closed : rien ne part si la consignation échoue.
      await audit.record(
        auditEvent(req, 'list.view', SEARCH_ALL_RESOURCE, {
          target: criteriaTarget(req.body),
          count: page.total,
          reason,
        }),
      );
      return { total: page.total, limit, offset, items: page.items };
    },
  );
}
