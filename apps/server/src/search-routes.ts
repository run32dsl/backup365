import type { AuditLog, SearchIndex } from '@backup365/core';
import type { FastifyInstance } from 'fastify';
import { auditEvent, recordDenied } from './audit-events.js';
import { OUT_OF_SCOPE, isOutOfScope, scopeOf } from './mailbox-scope.js';

export const MAX_PAGE_SIZE = 100;
/** Cible d'audit d'une recherche sans filtre de boîte. */
const ALL_MAILBOXES = '*';
/** Cible d'audit d'une recherche sans filtre d'un opérateur limité : ses boîtes autorisées. */
const SCOPED_MAILBOXES = '*scope';

interface SearchQuerystring {
  q?: string;
  mailbox?: string;
  from?: string;
  to?: string;
  after?: string;
  before?: string;
  limit: number;
  offset: number;
}

const text = { type: 'string', minLength: 1, maxLength: 256 } as const;
const date = { type: 'string', format: 'date-time' } as const;

/**
 * Recherche dans l'index des mails. Elle renvoie des métadonnées d'éléments sauvegardés : sans
 * index ou sans journal d'audit configuré, elle répond 503. Chaque réponse est consignée avant
 * d'être envoyée ; si la consignation échoue, rien n'est renvoyé.
 */
export function registerSearchRoutes(
  app: FastifyInstance,
  index: SearchIndex | undefined,
  audit: AuditLog | undefined,
) {
  app.get<{ Querystring: SearchQuerystring }>(
    '/api/search',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            q: text,
            mailbox: text,
            from: text,
            to: text,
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
      if (!index) {
        await recordDenied(audit, req, 'mail.search', 'index_unavailable');
        return reply.code(503).send({ error: 'search_unavailable' });
      }
      // Le format `date-time` accepte des dates que JavaScript refuse (seconde intercalaire).
      if (
        [req.query.after, req.query.before].some((d) => d !== undefined && isNaN(Date.parse(d)))
      ) {
        return reply.code(400).send({ error: 'invalid_date' });
      }
      // Opérateur limité (issue #648) : une boîte hors de sa liste ne renvoie rien, et la
      // tentative est consignée ; sans filtre, la recherche se limite à ses boîtes.
      const { mailbox } = req.query;
      if (mailbox !== undefined && isOutOfScope(req, mailbox)) {
        // Comme plus bas, le texte libre n'est journalisé que s'il désigne une boîte indexée.
        const known = (await index.search({ mailbox, limit: 1, offset: 0 })).total > 0;
        await audit.record(
          auditEvent(req, 'access.denied', 'mail.search', {
            ...(known ? { target: mailbox } : {}),
            reason: OUT_OF_SCOPE,
          }),
        );
        return { total: 0, limit: req.query.limit, offset: req.query.offset, items: [] };
      }
      const scope = scopeOf(req);
      // Les termes recherchés sont des données personnelles : ils ne sont jamais journalisés.
      const page = await index.search(
        scope === undefined ? req.query : { ...req.query, mailboxes: scope },
      );
      await audit.record(
        auditEvent(req, 'list.view', 'mail.search', {
          // Périmètre seul, jamais les termes. Le filtre `mailbox` est un texte libre : il n'est
          // journalisé que s'il désigne une boîte indexée (au moins un résultat). `*` = toutes,
          // `*scope` = les boîtes autorisées d'un opérateur limité (issue #648).
          ...(req.query.mailbox === undefined
            ? { target: scope === undefined ? ALL_MAILBOXES : SCOPED_MAILBOXES }
            : page.total > 0
              ? { target: req.query.mailbox }
              : {}),
          count: page.items.length,
        }),
      );
      return {
        total: page.total,
        limit: req.query.limit,
        offset: req.query.offset,
        items: page.items,
      };
    },
  );
}
