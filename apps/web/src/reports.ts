import type { ReportCounts } from '@backup365/core';
import { requestError } from './apiError.js';
import { NBSP, NNBSP, dateTimeOf, dayOf } from './format.js';
import { failureOf, type Outcome } from './session.js';

/** Ancre de la vue « Rapports par mail » (Réglages, administrateurs). */
export const REPORTS_HASH = '#/rapports';

export type ReportFrequency = 'weekly' | 'daily';

export interface ReportSettings {
  recipients: string[];
  frequency: ReportFrequency;
  failureAlert: boolean;
}

/** État de l'envoi, tel que le serveur le donne (voir graph-mailer.ts) : jamais un secret. */
export type MailerStatus =
  | { state: 'ready'; sender: string }
  | { state: 'unconfigured'; missing: 'credentials' | 'sender' }
  | { state: 'permission'; sender: string }
  | { state: 'refused'; sender: string }
  | { state: 'unreachable'; sender: string };

export interface LastSend {
  at: string;
  kind: 'report' | 'alert' | 'test';
  ok: boolean;
}

export interface ReportsView {
  settings: ReportSettings;
  mailer: MailerStatus;
  lastSend: LastSend | null;
  /** Nombre de plans de protection : sans plan, le rapport sera vide. */
  plans: number;
  /** Compteurs du prochain rapport, par fréquence : ceux de l'aperçu du récapitulatif. */
  preview: Record<ReportFrequency, ReportCounts>;
}

export const MAX_RECIPIENTS = 20;

export const REPORT_LABELS = {
  recipients: 'Destinataires',
  recipientsHelp: 'Seules ces personnes reçoivent le rapport.',
  addRecipient: 'Ajouter un destinataire',
  frequency: 'Fréquence du rapport',
  weekly: 'Chaque semaine, le lundi',
  daily: 'Chaque jour',
  alertLegend: 'Alerte',
  alert: 'Prévenir tout de suite en cas d’échec',
  contentHelp: 'Le rapport ne contient que des compteurs, des durées et l’état des plans.',
  audit: 'Chaque modification est inscrite au journal d’audit.',
  intro:
    'Recevoir un point régulier sur les sauvegardes, et être prévenu tout de suite en cas d’échec.',
  empty: 'Aucun destinataire pour l’instant.',
  noPlan: 'Aucun plan de protection : le rapport sera vide.',
  saved: 'Réglages des rapports enregistrés.',
  preview: 'Aperçu du prochain rapport (état actuel) :',
  homeLink: 'Ouvrir les rapports par mail',
} as const;

export const FIELD_ERRORS = {
  invalid: 'Adresse non valide : vérifiez « nom@domaine ».',
  none: 'Ajoutez au moins un destinataire pour activer le rapport.',
  tooMany: `${MAX_RECIPIENTS} destinataires au plus.`,
  duplicate: 'Cette adresse est déjà dans la liste.',
  pending: 'Cliquez sur « Ajouter » pour inscrire cette adresse, ou videz le champ.',
} as const;

/** Adresse tapée mais pas encore ajoutée : l'ignorer à « Continuer » ou à l'essai la perdrait sans le dire. */
export const pendingEntryError = (entry: string): string | null =>
  entry.trim() === '' ? null : FIELD_ERRORS.pending;

const EMAIL = /^[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

const isAddress = (a: string) => EMAIL.test(a) && a.length <= 254;

/** Ajout par le champ « Ajouter un destinataire » : la nouvelle liste, ou l'erreur à afficher sous le champ. */
export function addRecipient(
  list: readonly string[],
  entry: string,
): { ok: true; list: string[] } | { ok: false; error: string } {
  const address = entry.trim();
  if (!isAddress(address)) return { ok: false, error: FIELD_ERRORS.invalid };
  if (list.some((a) => a.toLowerCase() === address.toLowerCase())) {
    return { ok: false, error: FIELD_ERRORS.duplicate };
  }
  if (list.length >= MAX_RECIPIENTS) return { ok: false, error: FIELD_ERRORS.tooMany };
  return { ok: true, list: [...list, address] };
}

/** Erreur de la liste des destinataires, ou `null`. `required` : pour enregistrer et essayer. */
export function recipientsError(list: readonly string[], required: boolean): string | null {
  if (!list.every(isAddress)) return FIELD_ERRORS.invalid;
  if (list.length > MAX_RECIPIENTS) return FIELD_ERRORS.tooMany;
  return required && list.length === 0 ? FIELD_ERRORS.none : null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n < 2 ? one : many}`;

/** Phrases du récapitulatif, en langage clair. */
export function recapLines(settings: ReportSettings): string[] {
  const to = plural(settings.recipients.length, 'destinataire', 'destinataires');
  return [
    settings.frequency === 'weekly'
      ? `Le rapport de la semaine sera envoyé le lundi vers 07:00 UTC à ${to}.`
      : `Le rapport du jour sera envoyé chaque jour vers 07:00 UTC à ${to}.`,
    settings.failureAlert
      ? 'Une alerte partira à chaque échec de sauvegarde.'
      : 'Aucune alerte ne partira en cas d’échec : seul le rapport sera envoyé.',
    'Le rapport contient : état des plans, volume, durée, échecs. Aucun nom de fichier, aucun objet de mail.',
  ];
}

const SEND_SENTENCES: Record<LastSend['kind'], { ok: string; failed: string }> = {
  report: { ok: 'Dernier rapport envoyé le', failed: 'Dernier rapport tenté le' },
  alert: { ok: 'Dernière alerte envoyée le', failed: 'Dernière alerte tentée le' },
  test: { ok: 'Dernier essai envoyé le', failed: 'Dernier essai tenté le' },
};

/** « Dernier rapport envoyé le 24/11/2026 07:00 UTC » : le dernier envoi, en phrase. */
export function lastSendSentence(send: LastSend): string {
  const words = SEND_SENTENCES[send.kind];
  return `${send.ok ? words.ok : words.failed} ${dateTimeOf(send.at)} UTC`;
}

/**
 * Titre du bandeau d'accueil d'un envoi non parti : sa nature et sa date, en phrase.
 * « Le rapport du 23/11/2026 n'a pas pu être envoyé ».
 */
export function deliveryFailureTitle(send: LastSend): string {
  const day = dayOf(send.at);
  return send.kind === 'alert'
    ? `L’alerte d’échec du ${day} n’a pas pu être envoyée`
    : `Le rapport du ${day} n’a pas pu être envoyé`;
}

/** Corps du même bandeau : la conséquence, puis la conduite à tenir (reprise de l'échec d'essai). */
export const DELIVERY_FAILURE_BODY = [
  `Les sauvegardes ne sont pas concernées${NNBSP}; les destinataires n’ont rien reçu.`,
  `Microsoft 365 a refusé l’envoi${NBSP}: vérifiez la permission et la boîte d’envoi, puis envoyez un essai.`,
] as const;

export function testSentMessage(to: readonly string[], at: string): string {
  const who = to.length === 1 ? to[0] : `${to.length} destinataires`;
  return `Essai envoyé à ${who} à ${dateTimeOf(at).slice(11)} UTC.`;
}

export function testFailedMessage(at: string): string {
  return `Échec de l’envoi de l’essai le ${dateTimeOf(at)} UTC. Microsoft 365 a refusé l’envoi. Vérifiez la permission et la boîte d’envoi, puis réessayez ; sinon prévenez l’exploitant du serveur avec l’heure.`;
}

export async function fetchReports(fetchFn: typeof fetch = fetch): Promise<ReportsView> {
  const res = await fetchFn('/api/reports');
  if (!res.ok) throw requestError(res);
  return (await res.json()) as ReportsView;
}

async function call<T>(
  fetchFn: typeof fetch,
  method: 'POST' | 'PUT',
  url: string,
  payload?: object,
): Promise<Outcome<T> & { status?: number; body?: unknown }> {
  const res = await fetchFn(url, {
    method,
    ...(payload && {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  });
  if (res.ok) return { ok: true, value: (await res.json()) as T };
  const body: unknown = await res
    .clone()
    .json()
    .catch(() => null);
  return { ok: false, status: res.status, body, ...(await failureOf(res)) };
}

export const saveReports = (settings: ReportSettings, fetchFn: typeof fetch = fetch) =>
  call<{ settings: ReportSettings }>(fetchFn, 'PUT', '/api/reports', settings);

export const recheckMailer = (fetchFn: typeof fetch = fetch) =>
  call<{ mailer: MailerStatus }>(fetchFn, 'POST', '/api/reports/check');

/** Essai : `failedAt` est l'heure du refus de Microsoft (502), à citer à l'exploitant. */
export async function sendTestReport(
  recipients: string[],
  frequency: ReportFrequency,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: true; at: string } | { ok: false; failedAt?: string; message: string }> {
  const out = await call<{ at: string }>(fetchFn, 'POST', '/api/reports/test', {
    recipients,
    frequency,
  });
  if (out.ok) return { ok: true, at: out.value.at };
  const at = (out.body as { at?: unknown } | null)?.at;
  return typeof at === 'string'
    ? { ok: false, failedAt: at, message: testFailedMessage(at) }
    : { ok: false, message: out.message };
}
