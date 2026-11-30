import type { AuditLog } from '@backup365/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthService } from './auth.js';
import { usernameSchema } from './auth-routes.js';
import { scopeAuditText } from './mailbox-scope.js';
import { generateTemporaryPassword } from './password.js';
import {
  LastAdminError,
  ROLES,
  UsernameTakenError,
  publicAccount,
  type Role,
} from './sqlite/sqlite-account-store.js';

const idParams = {
  type: 'object',
  properties: { id: { type: 'integer', minimum: 1 } },
} as const;

const role = { type: 'string', enum: [...ROLES] } as const;

/** Nombre maximal de boîtes autorisées sur un compte. */
export const MAX_SCOPE_MAILBOXES = 500;

/**
 * Gestion des comptes, réservée aux administrateurs (403 sinon) : lister, créer, désactiver,
 * changer de rôle, réinitialiser le mot de passe. Chaque changement est consigné. Le dernier
 * administrateur actif ne peut être ni désactivé ni rétrogradé (409).
 */
export function registerAccountRoutes(
  app: FastifyInstance,
  auth: AuthService | undefined,
  audit: AuditLog | undefined,
) {
  /** Contrôles communs : session administrateur, service d'authentification et journal présents. */
  function guard(req: FastifyRequest, reply: FastifyReply) {
    const session = req.session;
    if (!auth || !session) {
      void reply.code(401).send({ error: 'unauthenticated' });
      return null;
    }
    if (session.role !== 'admin') {
      void reply.code(403).send({ error: 'forbidden' });
      return null;
    }
    if (!audit) {
      void reply.code(503).send({ error: 'audit_unavailable' });
      return null;
    }
    return { auth, audit, actor: session.username };
  }

  const record = (
    ctx: { audit: AuditLog; actor: string },
    target: string,
    action: 'account.create' | 'account.update',
    reason: string,
  ) =>
    ctx.audit.record({
      at: new Date().toISOString(),
      actor: ctx.actor,
      action,
      resource: 'account',
      target,
      reason,
    });

  app.get('/api/accounts', (req, reply) => {
    const ctx = guard(req, reply);
    if (!ctx) return reply;
    return { items: ctx.auth.accounts.list().map(publicAccount) };
  });

  app.post<{ Body: { username: string; role: Role } }>(
    '/api/accounts',
    {
      schema: {
        body: {
          type: 'object',
          required: ['username', 'role'],
          additionalProperties: false,
          properties: { username: usernameSchema, role },
        },
      },
    },
    async (req, reply) => {
      const ctx = guard(req, reply);
      if (!ctx) return reply;
      const { username } = req.body;
      // Mot de passe temporaire généré ici, rendu une seule fois, jamais journalisé : le compte
      // doit le changer à sa première connexion.
      const password = generateTemporaryPassword();
      try {
        const account = ctx.auth.accounts.create({
          username,
          role: req.body.role,
          passwordHash: await ctx.auth.hash(password),
          mustChangePassword: true,
        });
        await record(ctx, account.username, 'account.create', `role:${account.role}`);
        return reply
          .code(201)
          .header('cache-control', 'no-store')
          .send({ ...publicAccount(account), password });
      } catch (err) {
        if (err instanceof UsernameTakenError) {
          return reply.code(409).send({ error: 'username_taken' });
        }
        throw err;
      }
    },
  );

  app.patch<{ Params: { id: number }; Body: { role?: Role; disabled?: boolean; reason?: string } }>(
    '/api/accounts/:id',
    {
      schema: {
        params: idParams,
        body: {
          type: 'object',
          additionalProperties: false,
          minProperties: 1,
          properties: {
            role,
            disabled: { type: 'boolean' },
            reason: { type: 'string', maxLength: 200 },
          },
        },
      },
    },
    async (req, reply) => {
      const ctx = guard(req, reply);
      if (!ctx) return reply;
      // Changer un rôle ou désactiver un compte exige un motif ; réactiver n'en demande pas.
      const reason = req.body.reason?.trim() ?? '';
      if (!reason && (req.body.role !== undefined || req.body.disabled === true)) {
        return reply.code(400).send({ error: 'reason_required' });
      }
      // Le rôle d'un compte Microsoft vient des groupes Entra : le changer ici serait écrasé.
      if (req.body.role !== undefined && ctx.auth.accounts.findById(req.params.id)?.oidc) {
        return reply.code(409).send({ error: 'managed_by_oidc' });
      }
      try {
        const { role: newRole, disabled } = req.body;
        const account = ctx.auth.accounts.update(req.params.id, {
          ...(newRole === undefined ? {} : { role: newRole }),
          ...(disabled === undefined ? {} : { disabled }),
        });
        if (!account) return reply.code(404).send({ error: 'account_not_found' });
        const changes = [
          ...(req.body.role === undefined ? [] : [`role:${req.body.role}`]),
          ...(req.body.disabled === undefined ? [] : [`disabled:${String(req.body.disabled)}`]),
        ];
        // Un compte désactivé perd ses sessions tout de suite (getSession relit aussi la base).
        if (account.disabled) ctx.auth.revokeAccount(account.id);
        // Même forme que les autres motifs saisis : le journal affiche le texte dans « Motif ».
        await record(
          ctx,
          account.username,
          'account.update',
          reason ? `${changes.join(',')};reason=${reason}` : changes.join(','),
        );
        return publicAccount(account);
      } catch (err) {
        if (err instanceof LastAdminError) {
          return reply.code(409).send({ error: 'last_admin' });
        }
        throw err;
      }
    },
  );

  // Boîtes autorisées d'un opérateur (issue #648) : `null` retire la limite. Motif obligatoire.
  app.put<{ Params: { id: number }; Body: { mailboxes: string[] | null; reason: string } }>(
    '/api/accounts/:id/mailboxes',
    {
      schema: {
        params: idParams,
        body: {
          type: 'object',
          required: ['mailboxes', 'reason'],
          additionalProperties: false,
          properties: {
            mailboxes: {
              type: ['array', 'null'],
              maxItems: MAX_SCOPE_MAILBOXES,
              uniqueItems: true,
              // Ni espace, ni `;`, `|` ou `*` : ces caractères séparent les champs du journal.
              items: { type: 'string', minLength: 1, maxLength: 256, pattern: '^[^\\s;|*]+$' },
            },
            reason: { type: 'string', maxLength: 200 },
          },
        },
      },
    },
    async (req, reply) => {
      const ctx = guard(req, reply);
      if (!ctx) return reply;
      const reason = req.body.reason.trim();
      if (!reason) return reply.code(400).send({ error: 'reason_required' });
      const current = ctx.auth.accounts.findById(req.params.id);
      if (!current) return reply.code(404).send({ error: 'account_not_found' });
      // Un administrateur voit tout : une liste sur son compte n'aurait aucun effet.
      if (req.body.mailboxes !== null && current.role !== 'operator') {
        return reply.code(409).send({ error: 'operator_only' });
      }
      // Contrôle d'accès : consigné **avant** d'être appliqué. Sans trace, rien ne change.
      await record(
        ctx,
        current.username,
        'account.update',
        `${scopeAuditText(req.body.mailboxes)};reason=${reason}`,
      );
      const account = ctx.auth.accounts.setMailboxScope(current.id, req.body.mailboxes);
      if (!account) return reply.code(404).send({ error: 'account_not_found' });
      return publicAccount(account);
    },
  );

  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/api/accounts/:id/reset-password',
    {
      schema: {
        params: idParams,
        body: {
          type: 'object',
          required: ['reason'],
          additionalProperties: false,
          properties: { reason: { type: 'string', maxLength: 200 } },
        },
      },
    },
    async (req, reply) => {
      const ctx = guard(req, reply);
      if (!ctx) return reply;
      const reason = req.body.reason.trim();
      if (!reason) return reply.code(400).send({ error: 'reason_required' });
      // Un compte Microsoft n'a pas de mot de passe local : en créer un ouvrirait une seconde porte.
      if (ctx.auth.accounts.findById(req.params.id)?.oidc) {
        return reply.code(409).send({ error: 'managed_by_oidc' });
      }
      // Mot de passe généré ici et rendu une seule fois ; seul le motif entre au journal.
      const password = generateTemporaryPassword();
      const account = await ctx.auth.resetPassword(req.params.id, password);
      if (!account) return reply.code(404).send({ error: 'account_not_found' });
      await record(ctx, account.username, 'account.update', `password_reset: ${reason}`);
      return reply.header('cache-control', 'no-store').send({ password });
    },
  );
}
