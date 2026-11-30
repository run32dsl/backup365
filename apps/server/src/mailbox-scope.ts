import type { FastifyRequest } from 'fastify';

/**
 * Périmètre d'un opérateur limité à certaines boîtes mail (issue #648). Le contrôle se fait ici,
 * côté serveur, à partir de la session (relue en base à chaque requête).
 */

/** Motif d'audit d'une tentative hors des boîtes autorisées. */
export const OUT_OF_SCOPE = 'out_of_scope';

/** Boîtes autorisées de l'appelant ; `undefined` s'il n'a pas de limite. */
export function scopeOf(req: FastifyRequest): readonly string[] | undefined {
  return req.session?.mailboxScope ?? undefined;
}

/** Vrai si l'appelant est limité et que cette boîte n'est pas dans sa liste. */
export function isOutOfScope(req: FastifyRequest, mailboxId: string): boolean {
  const scope = scopeOf(req);
  return scope !== undefined && !scope.includes(mailboxId);
}

/** Cible d'audit d'un périmètre : identifiants séparés par `|`, `*` sans limite. */
export function scopeAuditText(scope: readonly string[] | null): string {
  return `mailbox_scope:${scope === null ? '*' : scope.join('|')}`;
}
