import { requestError } from './apiError.js';
import { dateTimeOf } from './format.js';
import { failureOf } from './session.js';

/** Ancre de la vue « Supervision » (Réglages, administrateurs). */
export const WEBHOOK_HASH = '#/supervision';

/** Réglage tel que le serveur le donne : jamais le secret, seulement sa présence. */
export interface WebhookSettings {
  url: string | null;
  secretSet: boolean;
}

export const MIN_SECRET_LENGTH = 16;

export const WEBHOOK_LABELS = {
  intro:
    'Prévenir votre outil de supervision quand une sauvegarde échoue ou prend du retard, par un message signé envoyé à une adresse web.',
  url: 'Adresse du webhook',
  urlHelp:
    'Seules les adresses sécurisées, qui commencent par « https », sont acceptées. Videz le champ pour arrêter l’envoi.',
  secret: 'Secret de signature',
  secretNew: `${MIN_SECRET_LENGTH} caractères au moins. Il signe chaque message et ne sera plus jamais affiché.`,
  secretKept: 'Un secret est enregistré et ne sera plus affiché. Laissez vide pour le garder.',
  content:
    'Envoyé pour deux événements : sauvegarde en échec, sauvegarde en retard. Le message ne contient ni contenu de mail ni nom de fichier.',
  audit: 'Chaque modification est inscrite au journal d’audit.',
  saved: 'Réglage de la supervision enregistré.',
  disabled: 'Envoi vers la supervision arrêté.',
  noTest: 'Enregistrez d’abord une adresse pour envoyer un essai.',
  testHelp: 'L’essai part vers l’adresse enregistrée.',
} as const;

export const WEBHOOK_ERRORS: Record<string, string> = {
  https_required: 'L’adresse doit commencer par « https ».',
  invalid_url:
    'Adresse non valide : copiez l’adresse complète donnée par votre outil de supervision.',
  secret_required: 'Saisissez un secret de signature.',
  secret_short: `Le secret doit compter ${MIN_SECRET_LENGTH} caractères au moins.`,
  too_many_tests: 'Un essai vient de partir. Attendez 30 secondes avant le suivant.',
};

/** Erreur de saisie, vérifiée aussi par le serveur ; `null` si tout va bien. */
export function draftError(url: string, secret: string, secretSet: boolean): string | null {
  const value = url.trim();
  if (value === '') return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return WEBHOOK_ERRORS['invalid_url']!;
  }
  if (parsed.protocol !== 'https:') return WEBHOOK_ERRORS['https_required']!;
  if (secret === '' && !secretSet) return WEBHOOK_ERRORS['secret_required']!;
  if (secret !== '' && secret.length < MIN_SECRET_LENGTH) return WEBHOOK_ERRORS['secret_short']!;
  return null;
}

/** Résumé de l'état : où partent les messages, en une phrase. */
export function stateSentence(settings: WebhookSettings): string {
  if (!settings.url) return 'Aucun envoi vers une supervision pour l’instant.';
  return `Les alertes partent vers ${new URL(settings.url).hostname}.`;
}

export async function fetchWebhook(fetchFn: typeof fetch = fetch): Promise<WebhookSettings> {
  const res = await fetchFn('/api/webhook');
  if (!res.ok) throw requestError(res);
  return ((await res.json()) as { settings: WebhookSettings }).settings;
}

async function codeOf(res: Response): Promise<string> {
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === 'string' ? body.error : '';
}

/**
 * Enregistre l'adresse ; secret vide : le secret actuel est gardé. Adresse vide : l'envoi est
 * arrêté et le secret effacé, un secret saisi n'est donc pas envoyé.
 */
export async function saveWebhook(
  url: string,
  secret: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: true; settings: WebhookSettings } | { ok: false; message: string }> {
  const value = url.trim();
  const res = await fetchFn('/api/webhook', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: value, ...(value !== '' && secret !== '' && { secret }) }),
  });
  if (res.ok)
    return { ok: true, settings: ((await res.json()) as { settings: WebhookSettings }).settings };
  const known = WEBHOOK_ERRORS[await codeOf(res)];
  return { ok: false, message: known ?? (await failureOf(res)).message };
}

/** « Envoyer un essai » vers l'adresse enregistrée : le résultat, en phrase. */
export async function sendWebhookTest(
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; text: string }> {
  const res = await fetchFn('/api/webhook/test', { method: 'POST' });
  if (res.ok) {
    const { at } = (await res.json()) as { at: string };
    return { ok: true, text: `Essai reçu par la supervision à ${dateTimeOf(at).slice(11)} UTC.` };
  }
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as { error?: unknown; at?: unknown } | null;
  if (body?.error === 'send_failed' && typeof body.at === 'string') {
    return {
      ok: false,
      text: `L’essai du ${dateTimeOf(body.at)} UTC n’a pas été accepté par l’adresse. Vérifiez l’adresse et que le serveur de supervision répond, puis réessayez.`,
    };
  }
  const known = typeof body?.error === 'string' ? WEBHOOK_ERRORS[body.error] : undefined;
  return { ok: false, text: known ?? (await failureOf(res)).message };
}
