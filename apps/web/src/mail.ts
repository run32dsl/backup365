import type { IndexedMail } from '@backup365/core';
import { dateRange, formText } from './audit.js';
import { sharedRead } from './sharedRead.js';

export interface SearchQuery {
  q?: string;
  mailbox?: string;
  after?: string;
  before?: string;
  limit?: number;
  offset?: number;
}

export interface SearchResponse {
  total: number;
  limit: number;
  offset: number;
  items: IndexedMail[];
}

/** Nombre de résultats par page. */
export const SEARCH_PAGE_SIZE = 25;

/** Longueur minimale du motif d'export (la même que côté serveur). */
export const MIN_REASON_LENGTH = 3;

/** Longueur maximale du motif d'export (la même que côté serveur). */
export const MAX_REASON_LENGTH = 120;

function params(query: SearchQuery): string {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') out.set(key, String(value));
  }
  return out.toString();
}

/**
 * Interroge `/api/search` ; les filtres vides sont omis. Lève une erreur hors 2xx. Une même
 * recherche encore en cours est partagée (une seule entrée d'audit).
 */
export function searchMails(
  query: SearchQuery,
  fetchFn: typeof fetch = fetch,
): Promise<SearchResponse> {
  const url = `/api/search?${params(query)}`;
  return sharedRead(url, async () => {
    const res = await fetchFn(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as SearchResponse;
  });
}

/** Requête issue du formulaire : première page, dates jj/mm/aaaa converties en intervalle UTC. */
export function searchQueryFromForm(form: FormData): SearchQuery {
  const text = (name: string): string => formText(form, name);
  const range = dateRange(text('after'), text('before'));
  return {
    limit: SEARCH_PAGE_SIZE,
    offset: 0,
    q: text('q'),
    mailbox: text('mailbox'),
    after: range.from,
    before: range.to,
  };
}

/** Même recherche sans boîte ni période, de retour à la première page. */
export function withoutFilters(query: SearchQuery): SearchQuery {
  const { q, limit } = query;
  return { q, limit, offset: 0 };
}

/** Champs d'un formulaire, lus par nom (`form.elements`). */
export interface FieldLookup {
  namedItem(name: string): unknown;
}

function textField(form: FieldLookup | null | undefined, name: string): { value: string } | null {
  const field = form?.namedItem(name);
  if (typeof field !== 'object' || field === null) return null;
  return typeof (field as { value?: unknown }).value === 'string'
    ? (field as { value: string })
    : null;
}

/**
 * Vide Boîte, Du et Au dans le formulaire et renvoie la recherche à relancer : le terme est lu
 * dans le champ Recherche (laissé intact), sans filtre. `null` s'il n'y a pas de recherche en cours.
 */
export function clearFilterFields(
  form: FieldLookup | null | undefined,
  query: SearchQuery | null,
): SearchQuery | null {
  for (const name of ['mailbox', 'after', 'before']) {
    const field = textField(form, name);
    if (field) field.value = '';
  }
  if (!query) return null;
  const q = textField(form, 'q');
  return withoutFilters({ ...query, q: q ? q.value.trim() : query.q });
}

/** Requête lancée à l'ouverture de l'écran : première page de la boîte demandée, sinon aucune. */
export function initialSearchQuery(mailbox?: string): SearchQuery | null {
  return mailbox ? { limit: SEARCH_PAGE_SIZE, offset: 0, mailbox } : null;
}

/** Ancre de la recherche filtrée sur une boîte. */
export function searchHref(mailbox: string): string {
  return `#/search?mailbox=${encodeURIComponent(mailbox)}`;
}

/** Boîte désignée par une ancre `#/search?mailbox=<boîte>` ; `null` sinon. */
export function parseSearchHash(hash: string): string | null {
  const match = /^#\/search\?mailbox=([^&]+)$/.exec(hash);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1] as string);
  } catch {
    return null;
  }
}

/** Adresse de la fiche d'un mail (ancre de l'interface). */
export function mailHref(mail: Pick<IndexedMail, 'mailboxId' | 'messageId'>): string {
  return `#/mail/${encodeURIComponent(mail.mailboxId)}/${encodeURIComponent(mail.messageId)}`;
}

/** Boîte et message désignés par une ancre `#/mail/<boîte>/<message>` ; `null` sinon. */
export function parseMailHash(hash: string): { mailboxId: string; messageId: string } | null {
  const match = /^#\/mail\/([^/]+)\/([^/]+)$/.exec(hash);
  if (!match?.[1] || !match[2]) return null;
  try {
    return { mailboxId: decodeURIComponent(match[1]), messageId: decodeURIComponent(match[2]) };
  } catch {
    return null;
  }
}

function mailUrl(mailboxId: string, messageId: string): string {
  return `/api/mails/${encodeURIComponent(mailboxId)}/${encodeURIComponent(messageId)}`;
}

/**
 * Fiche d'un mail (`/api/mails/…`). Lève une erreur hors 2xx. Une même fiche encore en cours de
 * chargement est partagée (une seule ouverture consignée).
 */
export function fetchMail(
  mailboxId: string,
  messageId: string,
  fetchFn: typeof fetch = fetch,
): Promise<IndexedMail> {
  const url = mailUrl(mailboxId, messageId);
  return sharedRead(url, async () => {
    const res = await fetchFn(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as IndexedMail;
  });
}

/** Motif utilisable : au moins `MIN_REASON_LENGTH` caractères hors espaces de bord. */
export function isReasonValid(reason: string): boolean {
  const length = reason.trim().length;
  return length >= MIN_REASON_LENGTH && length <= MAX_REASON_LENGTH;
}

/** Demande l'export EML avec son motif. Lève une erreur hors 2xx ; renvoie le fichier. */
export async function exportEml(
  mailboxId: string,
  messageId: string,
  reason: string,
  fetchFn: typeof fetch = fetch,
): Promise<Blob> {
  const res = await fetchFn(`${mailUrl(mailboxId, messageId)}/export`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reason: reason.trim() }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}

/** Propose le fichier au téléchargement du navigateur. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
