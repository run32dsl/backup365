import type { AuditLog } from '@backup365/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { API_TOKEN_DAYS, MAX_TOKEN_NAME_LENGTH, type ApiTokenService } from './api-token.js';
import { auditEvent } from './audit-events.js';

/**
 * Jetons d'API (issue #657), réservés aux administrateurs connectés : lister (jamais la valeur),
 * créer (valeur renvoyée cette seule fois), révoquer. Création et révocation sont consignées
 * avant d'agir. Un jeton n'ouvre pas ces routes (auth-hook.ts : 403).
 */
export function registerApiTokenRoutes(
  app: FastifyInstance,
  tokens: ApiTokenService | undefined,
  audit: AuditLog | undefined,
) {
  function guard(req: FastifyRequest, reply: FastifyReply) {
    if (!req.session) {
      void reply.code(401).send({ error: 'unauthenticated' });
      return null;
    }
    if (req.session.role !== 'admin') {
      void reply.code(403).send({ error: 'forbidden' });
      return null;
    }
    if (!tokens || !audit) {
      void reply.code(503).send({ error: 'api_tokens_unavailable' });
      return null;
    }
    return { tokens, audit };
  }

  app.get('/api/api-tokens', (req, reply) => {
    const ok = guard(req, reply);
    if (!ok) return reply;
    return { tokens: ok.tokens.list() };
  });

  app.post<{ Body: { name: string; days: number } }>(
    '/api/api-tokens',
    {
      schema: {
        body: {
          type: 'object',
          // Expiration obligatoire : `days` absent, la création est refusée (400).
          required: ['name', 'days'],
          additionalProperties: false,
          properties: {
            name: { type: 'string', minLength: 1, maxLength: MAX_TOKEN_NAME_LENGTH },
            days: { type: 'integer', enum: [...API_TOKEN_DAYS] },
          },
        },
      },
    },
    async (req, reply) => {
      const ok = guard(req, reply);
      if (!ok) return reply;
      // Le nom est inscrit au journal : une ligne de texte simple, sans caractère de contrôle.
      const name = req.body.name.replace(/\p{Cc}/gu, ' ').trim();
      if (name === '') return reply.code(400).send({ error: 'name_required' });
      const created = ok.tokens.create(name, req.body.days, req.session!.username);
      try {
        await ok.audit.record(
          auditEvent(req, 'settings.update', 'api.token', {
            target: created.info.id,
            reason: `token=create;days=${req.body.days}`,
          }),
        );
      } catch (err) {
        // Sans trace, le jeton n'est ni renvoyé ni utilisable.
        ok.tokens.revoke(created.info.id);
        throw err;
      }
      return reply.code(201).send({ token: created.token, info: created.info });
    },
  );

  app.post<{ Params: { id: string } }>('/api/api-tokens/:id/revoke', async (req, reply) => {
    const ok = guard(req, reply);
    if (!ok) return reply;
    const current = ok.tokens.get(req.params.id);
    if (!current) return reply.code(404).send({ error: 'token_not_found' });
    if (current.revokedAt !== null) return { info: current };
    await ok.audit.record(
      auditEvent(req, 'settings.update', 'api.token', {
        target: current.id,
        reason: 'token=revoke',
      }),
    );
    ok.tokens.revoke(current.id);
    return { info: ok.tokens.get(current.id) };
  });
}
