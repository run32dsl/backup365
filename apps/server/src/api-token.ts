import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { ApiTokenInfo, SqliteApiTokenStore } from './sqlite/sqlite-api-token-store.js';

/** Préfixe des jetons : les reconnaître dans un fichier ou un outil de détection de secrets. */
export const API_TOKEN_PREFIX = 'b365_';

/** Seule route ouverte à un jeton (issue #657) : l'état des sauvegardes de l'accueil. */
export const API_TOKEN_ROUTE = { method: 'GET', url: '/api/overview' } as const;

/** Durées proposées, en jours ; l'expiration est obligatoire. */
export const API_TOKEN_DAYS = [30, 90, 365] as const;
export const MAX_TOKEN_NAME_LENGTH = 80;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Empreinte SHA-256 (hexadécimale) : le jeton porte 256 bits aléatoires, un sel n'apporte rien. */
export function hashApiToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Jeton présenté dans `Authorization: Bearer <jeton>`, ou `undefined`. */
export function bearerOf(header: string | undefined): string | undefined {
  const match = /^Bearer[ ]+(\S+)\s*$/i.exec(header ?? '');
  return match?.[1];
}

export type TokenCheck =
  | { ok: true; token: ApiTokenInfo }
  | { ok: false; reason: 'token_unknown' }
  | { ok: false; reason: 'token_expired' | 'token_revoked'; token: ApiTokenInfo };

/** Création, liste, révocation et vérification des jetons d'API. */
export class ApiTokenService {
  private readonly now: () => Date;

  constructor(
    private readonly store: SqliteApiTokenStore,
    now?: () => Date,
  ) {
    this.now = now ?? (() => new Date());
  }

  list(): ApiTokenInfo[] {
    return this.store.list();
  }

  get(id: string): ApiTokenInfo | null {
    return this.store.get(id);
  }

  /** Crée un jeton ; sa valeur n'est renvoyée qu'ici, seule son empreinte est enregistrée. */
  create(name: string, days: number, createdBy: string): { token: string; info: ApiTokenInfo } {
    const now = this.now();
    const token = `${API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const info: ApiTokenInfo = {
      id: randomUUID(),
      name,
      createdBy,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + days * DAY_MS).toISOString(),
      revokedAt: null,
      lastUsedAt: null,
    };
    this.store.insert({ ...info, hash: hashApiToken(token) });
    return { token, info };
  }

  revoke(id: string): boolean {
    return this.store.revoke(id, this.now().toISOString());
  }

  /** Jeton actif (ni expiré ni révoqué) ? Sinon la raison du refus. */
  check(token: string): TokenCheck {
    const info = this.store.byHash(hashApiToken(token));
    if (!info) return { ok: false, reason: 'token_unknown' };
    if (info.revokedAt !== null) return { ok: false, reason: 'token_revoked', token: info };
    if (Date.parse(info.expiresAt) <= this.now().getTime()) {
      return { ok: false, reason: 'token_expired', token: info };
    }
    return { ok: true, token: info };
  }

  markUsed(id: string): void {
    this.store.markUsed(id, this.now().toISOString());
  }
}

/**
 * Démo : deux jetons fictifs (l'un actif et déjà utilisé, l'autre révoqué), dont la valeur est
 * aléatoire et jamais affichée. Rien si la base contient déjà des jetons.
 */
export function seedDemoApiTokens(store: SqliteApiTokenStore, now: number): void {
  if (store.list().length > 0) return;
  const at = (days: number) => new Date(now + days * DAY_MS).toISOString();
  const seed = (id: string, name: string, created: number, days: number) =>
    store.insert({
      id,
      name,
      hash: hashApiToken(`${API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`),
      createdBy: 'admin-demo',
      createdAt: at(created),
      expiresAt: at(created + days),
    });
  seed('00000000-0000-4000-8000-000000000001', 'Supervision de l’équipe informatique', -12, 90);
  store.markUsed('00000000-0000-4000-8000-000000000001', at(-0.02));
  seed('00000000-0000-4000-8000-000000000002', 'Ancien script de suivi', -40, 365);
  store.revoke('00000000-0000-4000-8000-000000000002', at(-5));
}
