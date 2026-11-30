import type { AuditLog } from '@backup365/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { auditEvent } from './audit-events.js';
import { MAX_SECRET_LENGTH, MAX_URL_LENGTH, MIN_SECRET_LENGTH, urlError } from './webhook.js';
import type { WebhookService } from './webhook-service.js';

/**
 * Webhook de supervision (issue #655), réservé aux administrateurs : lire le réglage (jamais le
 * secret), l'enregistrer (consigné au journal d'audit), envoyer un essai vers l'adresse enregistrée.
 */
export function registerWebhookRoutes(
  app: FastifyInstance,
  webhook: WebhookService | undefined,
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
    if (!webhook) {
      void reply.code(503).send({ error: 'webhook_unavailable' });
      return null;
    }
    return webhook;
  }

  app.get('/api/webhook', (req, reply) => {
    const service = guard(req, reply);
    if (!service) return reply;
    return { settings: service.settings() };
  });

  app.put<{ Body: { url: string; secret?: string } }>(
    '/api/webhook',
    {
      schema: {
        body: {
          type: 'object',
          required: ['url'],
          additionalProperties: false,
          properties: {
            url: { type: 'string', maxLength: MAX_URL_LENGTH },
            secret: { type: 'string', minLength: MIN_SECRET_LENGTH, maxLength: MAX_SECRET_LENGTH },
          },
        },
      },
    },
    async (req, reply) => {
      const service = guard(req, reply);
      if (!service) return reply;
      if (!audit) return reply.code(503).send({ error: 'audit_unavailable' });
      // Adresse vide : l'envoi est désactivé et le secret effacé.
      const url = req.body.url.trim() || null;
      const { secret } = req.body;
      if (url !== null) {
        const invalid = urlError(url);
        if (invalid) return reply.code(400).send({ error: invalid });
        if (secret === undefined && !service.settings().secretSet) {
          return reply.code(400).send({ error: 'secret_required' });
        }
      }
      // Consigné d'abord : sans trace, rien ne change. L'hôte seul, jamais le chemin (il peut
      // contenir un jeton) ni le secret.
      await audit.record(
        auditEvent(req, 'settings.update', 'webhook', {
          reason:
            url === null
              ? 'webhook=off'
              : `webhook=on;host=${new URL(url).hostname};secret=${secret === undefined ? 'kept' : 'changed'}`,
        }),
      );
      service.save(url, secret);
      return { settings: service.settings() };
    },
  );

  app.post('/api/webhook/test', async (req, reply) => {
    const service = guard(req, reply);
    if (!service) return reply;
    if (!service.settings().url) return reply.code(409).send({ error: 'webhook_not_configured' });
    if (!service.testAllowed()) return reply.code(429).send({ error: 'too_many_tests' });
    const at = new Date().toISOString();
    const outcome = await service.sendTest();
    if (!outcome?.ok) {
      return reply.code(502).send({ error: 'send_failed', at, code: outcome?.code ?? 'error' });
    }
    return { at, status: outcome.status };
  });
}
