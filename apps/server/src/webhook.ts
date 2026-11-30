import type { DataType } from '@backup365/core';
import { createHmac } from 'node:crypto';

/**
 * Les seuls événements envoyés (issues #655 et #659) ; `test` : bouton « Envoyer un essai ».
 */
export const WEBHOOK_EVENTS = ['backup.failed', 'backup.late', 'storage.threshold'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number] | 'test';

/**
 * Message envoyé (docs/supervision.md). Court : le plan, ses charges et un texte simple. Jamais
 * un élément sauvegardé (boîte, compte, site), un contenu de mail, un nom de fichier ni un code
 * d'erreur.
 */
export interface WebhookPayload {
  version: 1;
  event: WebhookEvent;
  /** Date de l'événement, UTC ISO 8601. */
  at: string;
  /** Identifiant du tenant Microsoft 365 sauvegardé ; `null` s'il n'est pas configuré. */
  tenant: string | null;
  plan: { id: string; name: string } | null;
  /** Charges (types de données) du plan. */
  workloads: DataType[];
  text: string;
}

/** En-tête de la signature : `sha256=<hex>` (HMAC-SHA256 du corps brut, avec le secret). */
export const SIGNATURE_HEADER = 'x-backup365-signature';
export const EVENT_HEADER = 'x-backup365-event';

/** Signature du corps exact envoyé, par le module `crypto` de Node. */
export function sign(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
}

/** Longueurs acceptées (validées aussi par le schéma des routes). */
export const MAX_URL_LENGTH = 2048;
export const MIN_SECRET_LENGTH = 16;
export const MAX_SECRET_LENGTH = 256;

/**
 * Adresse acceptable : `https://` seulement, sans identifiant ni mot de passe dans l'adresse.
 * Renvoie le code d'erreur de l'API, ou `null`.
 */
export function urlError(value: string): 'https_required' | 'invalid_url' | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'invalid_url';
  }
  if (url.protocol !== 'https:') return 'https_required';
  if (url.username || url.password || !url.hostname) return 'invalid_url';
  return null;
}

/** Réponse HTTP minimale de l'envoi : le statut seul, le corps n'est jamais lu. */
export type PostFn = (
  url: string,
  init: { headers: Record<string, string>; body: string; timeoutMs: number },
) => Promise<{ status: number }>;

/** Envoi réel par le `fetch` de Node : sans suivre de redirection (qui pourrait viser `http`). */
export const fetchPost: PostFn = async (url, { headers, body, timeoutMs }) => {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  await res.body?.cancel();
  return { status: res.status };
};

/** Démo : aucune connexion réseau, l'envoi réussit toujours. */
export const demoPost: PostFn = () => Promise.resolve({ status: 204 });

export type AttemptOutcome = { ok: true; status: number } | { ok: false; code: string };

/** Délais des 3 nouveaux essais après un échec : 1, 5 puis 15 minutes. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;

export interface WebhookSenderOptions {
  post?: PostFn;
  logger: { warn(obj: Record<string, unknown>, msg: string): void };
  retryDelaysMs?: readonly number[];
  timeoutMs?: number;
  /** Attente entre deux essais (minuterie qui ne retient pas l'arrêt du processus). */
  wait?: (ms: number) => Promise<void>;
}

const unrefWait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref();
  });

/**
 * Envoi signé, hors du chemin de la sauvegarde : `deliver` rend la main tout de suite. En échec,
 * 3 nouveaux essais espacés, puis abandon avec une ligne dans le journal du serveur.
 */
export class WebhookSender {
  private readonly pending = new Set<Promise<void>>();
  private stopped = false;

  constructor(private readonly options: WebhookSenderOptions) {}

  /** Un essai : réussi pour une réponse 2xx dans le délai. */
  async attempt(
    target: { url: string; secret: string },
    payload: WebhookPayload,
  ): Promise<AttemptOutcome> {
    const body = JSON.stringify(payload);
    try {
      const { status } = await (this.options.post ?? fetchPost)(target.url, {
        headers: {
          'content-type': 'application/json',
          'user-agent': 'backup365',
          [EVENT_HEADER]: payload.event,
          [SIGNATURE_HEADER]: sign(target.secret, body),
        },
        body,
        timeoutMs: this.options.timeoutMs ?? 10_000,
      });
      return status >= 200 && status < 300
        ? { ok: true, status }
        : { ok: false, code: `http_${status}` };
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      return { ok: false, code: name === 'TimeoutError' ? 'timeout' : 'unreachable' };
    }
  }

  /** Lance l'envoi en arrière-plan et rend la main aussitôt. */
  deliver(target: { url: string; secret: string }, payload: WebhookPayload): void {
    // Un envoi ne rejette jamais vers l'appelant : aucune promesse rejetée sans gestionnaire.
    const run = this.run(target, payload)
      .catch(() => undefined)
      .finally(() => {
        this.pending.delete(run);
      });
    this.pending.add(run);
  }

  private async run(target: { url: string; secret: string }, payload: WebhookPayload) {
    const delays = this.options.retryDelaysMs ?? RETRY_DELAYS_MS;
    const wait = this.options.wait ?? unrefWait;
    let outcome = await this.attempt(target, payload);
    for (const delay of delays) {
      if (outcome.ok || this.stopped) return;
      await wait(delay);
      if (this.stopped) return;
      outcome = await this.attempt(target, payload);
    }
    if (outcome.ok) return;
    // Le type d'événement et le code seuls : ni l'adresse (elle peut contenir un jeton) ni le texte.
    this.options.logger.warn(
      { event: payload.event, attempts: delays.length + 1, code: outcome.code },
      'webhook de supervision abandonné après 3 nouveaux essais',
    );
  }

  /** Attend la fin des envois en cours (tests). */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending]);
  }

  /** Arrêt du serveur : les nouveaux essais en attente sont abandonnés. */
  stop(): void {
    this.stopped = true;
  }
}
