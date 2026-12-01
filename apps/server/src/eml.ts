import type { MailContent } from '@backup365/core';

/** Échec de construction d'un EML : la charge utile n'a pas la forme attendue. */
export class EmlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmlError';
  }
}

export interface Eml {
  bytes: Uint8Array;
  /** Pièces jointes de l'ancien format, absentes de l'EML reconstruit. */
  omittedAttachments: number;
}

interface GraphAddress {
  emailAddress?: { name?: unknown; address?: unknown };
}

/** Retire les sauts de ligne : une valeur d'en-tête ne doit jamais pouvoir ouvrir un nouvel en-tête. */
function headerValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

/** Mot encodé RFC 2047 pour tout texte non ASCII. */
function encodeWord(value: string): string {
  const clean = headerValue(value);
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(clean)) return clean;
  // Mots de 75 caractères au plus (RFC 2047), coupés entre deux caractères, repliés par CRLF + espace.
  const words: string[] = [];
  let chunk = '';
  for (const char of clean) {
    if (Buffer.byteLength(chunk + char, 'utf8') > 45) {
      words.push(chunk);
      chunk = '';
    }
    chunk += char;
  }
  if (chunk !== '') words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ');
}

/** Adresse sans espace ni caractère de syntaxe d'en-tête ; sinon l'entrée est ignorée. */
const ADDRESS = /^[^\s<>",;()[\]\\]+@[^\s<>",;()[\]\\]+$/;

function address(entry: GraphAddress): string | null {
  const addr = entry.emailAddress?.address;
  if (typeof addr !== 'string' || !ADDRESS.test(addr.trim())) return null;
  const bare = addr.trim();
  const name = headerValue(
    typeof entry.emailAddress?.name === 'string' ? entry.emailAddress.name : '',
  );
  if (name === '') return bare;
  // eslint-disable-next-line no-control-regex
  const ascii = /^[\x00-\x7f]*$/.test(name);
  const phrase = ascii ? `"${name.replace(/["\\]/g, '\\$&')}"` : encodeWord(name);
  return `${phrase} <${bare}>`;
}

function addressList(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const list = (value as GraphAddress[]).map(address).filter((a): a is string => a !== null);
  // Une adresse par ligne repliée : une longue liste ne dépasse jamais 998 octets (RFC 5322 § 2.1.1).
  return list.length > 0 ? list.join(',\r\n ') : null;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** Base 64 coupée en lignes de 76 caractères (RFC 2045). */
function base64Lines(text: string): string {
  return (
    Buffer.from(text, 'utf8')
      .toString('base64')
      .match(/.{1,76}/g) ?? []
  ).join('\r\n');
}

/**
 * Fichier EML d'un mail sauvegardé. Le format `mime` est restitué tel que stocké (octets
 * d'origine). L'ancien format (charge utile Graph JSON) est reconstruit : en-têtes principaux et
 * corps, sans les pièces jointes, dont le contenu n'est pas lu (`omittedAttachments`).
 */
export function toEml(content: MailContent): Eml {
  if (content.format === 'mime') return { bytes: content.raw, omittedAttachments: 0 };
  const m = content.message;
  if (!m) throw new EmlError('Charge utile Graph absente');

  const headers: string[] = [];
  // Graph laisse `from` vide sur un brouillon ou un élément système ; `sender` le remplace alors.
  const fromLine = [m['from'], m['sender']]
    .map((a) => (a && typeof a === 'object' ? address(a as GraphAddress) : null))
    .find((a) => a !== null);
  if (fromLine) headers.push(`From: ${fromLine}`);
  // Sans destinataire visible (brouillon, copie cachée seule), groupe vide de la RFC 5322 (§ 3.4).
  headers.push(`To: ${addressList(m['toRecipients']) ?? 'undisclosed-recipients:;'}`);
  const cc = addressList(m['ccRecipients']);
  if (cc) headers.push(`Cc: ${cc}`);
  headers.push(`Subject: ${encodeWord(str(m['subject']) ?? '')}`);
  // Date obligatoire (RFC 5322 § 3.6) : un brouillon n'a ni envoi ni réception, mais une création.
  const date = ['sentDateTime', 'receivedDateTime', 'createdDateTime', 'lastModifiedDateTime']
    .map((key) => str(m[key]))
    .map((value) => (value ? new Date(value) : undefined))
    .find((d) => d !== undefined && !isNaN(d.getTime()));
  if (date) headers.push(`Date: ${date.toUTCString()}`);
  const messageId = str(m['internetMessageId']);
  if (messageId) headers.push(`Message-ID: ${headerValue(messageId)}`);

  const body = m['body'] as { contentType?: unknown; content?: unknown } | undefined;
  const html = typeof body?.contentType === 'string' && body.contentType.toLowerCase() === 'html';
  const text = typeof body?.content === 'string' ? body.content : '';
  headers.push(
    'MIME-Version: 1.0',
    `Content-Type: ${html ? 'text/html' : 'text/plain'}; charset=utf-8`,
    'Content-Transfer-Encoding: base64',
    'X-Backup365-Reconstructed: graph-json',
  );
  const eml = `${headers.join('\r\n')}\r\n\r\n${base64Lines(text)}\r\n`;
  return { bytes: Buffer.from(eml, 'utf8'), omittedAttachments: content.attachments.length };
}
