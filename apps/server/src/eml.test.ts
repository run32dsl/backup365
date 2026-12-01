import { describe, expect, it } from 'vitest';
import { EmlError, toEml } from './eml.js';

/** Découpe un EML en en-têtes (dépliés) et corps, comme le ferait un client mail. */
function parse(bytes: Uint8Array) {
  const text = Buffer.from(bytes).toString('utf8');
  const [head = '', ...rest] = text.split('\r\n\r\n');
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r\n[ \t]+/g, ' ').split('\r\n')) {
    const i = line.indexOf(':');
    headers.set(line.slice(0, i).toLowerCase(), line.slice(i + 1).trim());
  }
  return { headers, body: rest.join('\r\n\r\n') };
}

describe('toEml', () => {
  it('returns MIME content byte for byte', () => {
    const raw = Buffer.from('Subject: x\r\n\r\ncorps\r\n');
    const eml = toEml({ format: 'mime', raw, attachments: [] });
    expect(Buffer.from(eml.bytes).equals(raw)).toBe(true);
    expect(eml.omittedAttachments).toBe(0);
  });

  it('rebuilds a parseable message from the legacy Graph payload', () => {
    const eml = toEml({
      format: 'graph-json',
      raw: new Uint8Array(),
      message: {
        subject: 'Réunion équipe',
        from: { emailAddress: { name: 'Alice Ünï', address: 'alice@example.test' } },
        toRecipients: [{ emailAddress: { address: 'bob@example.test' } }],
        ccRecipients: [{ emailAddress: { name: 'Carol', address: 'carol@example.test' } }],
        sentDateTime: '2026-01-01T10:00:00Z',
        internetMessageId: '<m1@example.test>',
        body: { contentType: 'html', content: '<p>Bonjour é</p>' },
      },
      attachments: [],
    });
    const { headers, body } = parse(eml.bytes);
    expect(headers.get('to')).toBe('bob@example.test');
    expect(headers.get('cc')).toBe('"Carol" <carol@example.test>');
    expect(headers.get('date')).toBe('Thu, 01 Jan 2026 10:00:00 GMT');
    expect(headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(headers.get('mime-version')).toBe('1.0');
    const decode = (w: string) =>
      Buffer.from(/=\?UTF-8\?B\?(.*)\?=/.exec(w)?.[1] ?? '', 'base64').toString('utf8');
    expect(decode(headers.get('subject') ?? '')).toBe('Réunion équipe');
    expect(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8')).toBe(
      '<p>Bonjour é</p>',
    );
  });

  it('cannot inject a header through a subject or an address', () => {
    const eml = toEml({
      format: 'graph-json',
      raw: new Uint8Array(),
      message: {
        subject: 'a\r\nBcc: evil@example.test',
        from: { emailAddress: { address: 'x@example.test>\r\nBcc: evil@example.test' } },
        body: { contentType: 'text', content: '' },
      },
      attachments: [],
    });
    const { headers } = parse(eml.bytes);
    expect(headers.has('bcc')).toBe(false);
  });

  it('quotes display names, drops invalid addresses and folds long encoded subjects', () => {
    const eml = toEml({
      format: 'graph-json',
      raw: new Uint8Array(),
      message: {
        subject: 'é'.repeat(80),
        from: { emailAddress: { name: 'Dupont, Jean', address: 'jean@example.test' } },
        toRecipients: [
          { emailAddress: { address: 'a@example.test, b@example.test' } },
          { emailAddress: { address: 'c@example.test' } },
        ],
        body: { contentType: 'text', content: '' },
      },
      attachments: [],
    });
    const { headers } = parse(eml.bytes);
    expect(headers.get('from')).toBe('"Dupont, Jean" <jean@example.test>');
    expect(headers.get('to')).toBe('c@example.test');
    const words = (headers.get('subject') ?? '').split(' ');
    expect(words.length).toBeGreaterThan(1);
    for (const w of words) expect(w.length).toBeLessThanOrEqual(75);
  });

  it('gives a draft without from, recipients nor sent date the From, To and Date a reader needs', () => {
    // Forme d'un brouillon ou d'un élément système stocké en JSON quand Exchange refuse le MIME.
    const eml = toEml({
      format: 'graph-json',
      raw: new Uint8Array(),
      message: {
        subject: 'Brouillon',
        from: null,
        sender: { emailAddress: { name: 'Alice', address: 'alice@example.test' } },
        toRecipients: [],
        bccRecipients: [{ emailAddress: { address: 'bob@example.test' } }],
        sentDateTime: null,
        receivedDateTime: null,
        createdDateTime: '2026-02-03T04:05:06Z',
        body: { contentType: 'text', content: 'x' },
      },
      attachments: [],
    });
    const { headers } = parse(eml.bytes);
    expect(headers.get('from')).toBe('"Alice" <alice@example.test>');
    expect(headers.get('to')).toBe('undisclosed-recipients:;');
    expect(headers.has('bcc')).toBe(false);
    expect(headers.get('date')).toBe('Tue, 03 Feb 2026 04:05:06 GMT');
  });

  it('prefers a valid from over sender, and falls back to sender when from is invalid', () => {
    const fromOf = (message: Record<string, unknown>) =>
      parse(
        toEml({ format: 'graph-json', raw: new Uint8Array(), message, attachments: [] }).bytes,
      ).headers.get('from');
    const sender = { emailAddress: { address: 'sender@example.test' } };
    expect(fromOf({ from: { emailAddress: { address: 'from@example.test' } }, sender })).toBe(
      'from@example.test',
    );
    expect(fromOf({ from: { emailAddress: { address: '/O=EXCHANGELABS/OU=X' } }, sender })).toBe(
      'sender@example.test',
    );
  });

  it('folds a long recipient list so no header line exceeds 998 bytes', () => {
    const toRecipients = Array.from({ length: 60 }, (_, i) => ({
      emailAddress: { name: `Destinataire ${i}`, address: `d${i}@example.test` },
    }));
    const eml = toEml({
      format: 'graph-json',
      raw: new Uint8Array(),
      message: { toRecipients, createdDateTime: '2026-01-01T10:00:00Z' },
      attachments: [],
    });
    const text = Buffer.from(eml.bytes).toString('utf8');
    for (const line of text.split('\r\n')) expect(line.length).toBeLessThanOrEqual(998);
    expect(parse(eml.bytes).headers.get('to')?.split(', ')).toHaveLength(60);
  });

  it('always writes From, To, Subject and Date as RFC 5322 headers', () => {
    const payloads: Record<string, unknown>[] = [
      {
        from: { emailAddress: { address: 'a@example.test' } },
        createdDateTime: '2026-01-01T10:00:00Z',
      },
      {
        from: { emailAddress: { name: 'Équipe', address: 'a@example.test' } },
        toRecipients: [{ emailAddress: { address: 'not-an-address' } }],
        receivedDateTime: '2026-01-01T10:00:00.0000000Z',
        lastModifiedDateTime: 'pas une date',
      },
      {
        sender: { emailAddress: { address: 'a@example.test' } },
        sentDateTime: 'pas une date',
        lastModifiedDateTime: '2026-01-01T10:00:00Z',
      },
    ];
    for (const message of payloads) {
      const eml = toEml({ format: 'graph-json', raw: new Uint8Array(), message, attachments: [] });
      const text = Buffer.from(eml.bytes).toString('utf8');
      const head = text.slice(0, text.indexOf('\r\n\r\n'));
      // En-têtes ASCII, sans LF isolé, chaque ligne « Nom: valeur » ou repliée.
      expect(head).toMatch(/^[\x20-\x7e\r\n]*$/);
      for (const line of head.split('\r\n')) expect(line).toMatch(/^([A-Za-z0-9-]+: .*| \S.*)$/);
      const { headers } = parse(eml.bytes);
      for (const name of ['from', 'to', 'subject']) expect(headers.has(name)).toBe(true);
      expect(headers.get('date')).toMatch(/^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/);
    }
  });

  it('counts the attachments it cannot include', () => {
    const eml = toEml({
      format: 'graph-json',
      raw: new Uint8Array(),
      message: { subject: 's', body: { contentType: 'text', content: 'x' } },
      attachments: [{ name: 'a', contentType: 'text/plain', size: 1 }],
    });
    expect(eml.omittedAttachments).toBe(1);
  });

  it('rejects a legacy content without payload', () => {
    expect(() => toEml({ format: 'graph-json', raw: new Uint8Array(), attachments: [] })).toThrow(
      EmlError,
    );
  });
});
