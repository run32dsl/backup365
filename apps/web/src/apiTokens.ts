import { requestError } from './apiError.js';
import { failureOf } from './session.js';

/** Ancre de la vue « Jetons d'API » (Réglages, administrateurs). */
export const API_TOKENS_HASH = '#/jetons';

/** Jeton tel que le serveur le décrit : jamais sa valeur, qui n'est donnée qu'à la création. */
export interface ApiToken {
  id: string;
  name: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

export const TOKEN_DAYS = [30, 90, 365] as const;
export type TokenDays = (typeof TOKEN_DAYS)[number];
export const MAX_TOKEN_NAME = 80;

export const API_TOKEN_LABELS = {
  intro:
    'Un jeton d’API permet à un outil (supervision, script) de lire l’état des sauvegardes, le même que sur l’accueil. Il ne peut ni lancer un plan ni lire un mail ou un fichier.',
  name: 'Nom du jeton',
  nameHelp: 'Pour le reconnaître, par exemple le nom de l’outil qui l’utilise.',
  days: 'Valable pendant',
  create: 'Créer le jeton',
  createdTitle: 'Jeton créé : copiez-le maintenant',
  createdHelp:
    'Il ne sera plus jamais affiché. Rangez-le dans le coffre à secrets de votre outil. Perdu, révoquez-le et créez-en un autre.',
  value: 'Valeur du jeton',
  audit: 'La création, la révocation et chaque usage d’un jeton sont inscrits au journal d’audit.',
  empty: 'Aucun jeton pour l’instant.',
  revokeTitle: 'Révoquer le jeton',
  revokeText:
    'L’outil qui l’utilise ne pourra plus lire l’état des sauvegardes. La révocation est définitive.',
} as const;

export const API_TOKEN_ERRORS: Record<string, string> = {
  name_required: 'Donnez un nom au jeton.',
};

export type TokenState = 'active' | 'expired' | 'revoked';

/** État d'un jeton à l'instant `now`. */
export function tokenState(token: ApiToken, now: number = Date.now()): TokenState {
  if (token.revokedAt !== null) return 'revoked';
  return Date.parse(token.expiresAt) <= now ? 'expired' : 'active';
}

export async function fetchApiTokens(fetchFn: typeof fetch = fetch): Promise<ApiToken[]> {
  const res = await fetchFn('/api/api-tokens');
  if (!res.ok) throw requestError(res);
  return ((await res.json()) as { tokens: ApiToken[] }).tokens;
}

export type CreateOutcome =
  { ok: true; token: string; info: ApiToken } | { ok: false; message: string };

export async function createApiToken(
  name: string,
  days: TokenDays,
  fetchFn: typeof fetch = fetch,
): Promise<CreateOutcome> {
  const res = await fetchFn('/api/api-tokens', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: name.trim(), days }),
  });
  if (res.ok) return { ok: true, ...((await res.json()) as { token: string; info: ApiToken }) };
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as { error?: unknown } | null;
  const known = typeof body?.error === 'string' ? API_TOKEN_ERRORS[body.error] : undefined;
  return { ok: false, message: known ?? (await failureOf(res)).message };
}

export async function revokeApiToken(
  id: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const res = await fetchFn(`/api/api-tokens/${encodeURIComponent(id)}/revoke`, {
    method: 'POST',
  });
  if (res.ok) return { ok: true };
  return { ok: false, message: (await failureOf(res)).message };
}
