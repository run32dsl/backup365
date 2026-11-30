import type { AuditLog, MailContentReader } from '@backup365/core';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { SqliteAccountStore } from './sqlite/sqlite-account-store.js';
import { SqliteAuditLog } from './sqlite/sqlite-audit-log.js';
import { SqliteSearchIndex } from './sqlite/sqlite-search-index.js';
import { sessionFor, testAuth, withHeaders } from './test-support.js';

/** Boîtes et message factices, adresses en `example.test`. */
const MIME = Buffer.from(
  [
    'From: alice@example.test',
    'To: bob@example.test',
    'Subject: Facture',
    'Date: Thu, 01 Jan 2026 10:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Bonjour.',
    '',
  ].join('\r\n'),
);

const mail = (messageId: string) => ({
  messageId,
  sender: 'alice@example.test',
  recipients: ['bob@example.test'],
  subject: 'Facture',
  date: '2026-01-01T10:00:00.000Z',
  folder: 'Inbox',
  size: MIME.length,
  attachments: [],
});

/** Administrateur `root`, opérateurs `limited` (boîte `mbx-1` seule) et `free` (sans limite). */
async function setup() {
  const { auth, store } = testAuth();
  const sqliteAudit = SqliteAuditLog.open(':memory:');
  // Journal qu'un test peut mettre en panne (`failing.on`) pour vérifier le fail-closed.
  const failing = { on: false };
  const audit: AuditLog = {
    record: (e) =>
      failing.on ? Promise.reject(new Error('journal en panne')) : sqliteAudit.record(e),
    list: (f) => sqliteAudit.list(f),
    verify: () => sqliteAudit.verify(),
  };
  const index = SqliteSearchIndex.open(':memory:');
  await index.indexSnapshot('mbx-1', 'snap-1', [mail('m1')]);
  await index.indexSnapshot('mbx-2', 'snap-2', [mail('m2')]);
  const reads: string[] = [];
  const mailContent: MailContentReader = {
    readMessage: (_snapshot, ref) => {
      reads.push(ref);
      return Promise.resolve({ format: 'mime', raw: MIME, attachments: [] });
    },
  };
  const options = { version: '1', auth, audit, searchIndex: index, mailContent };
  const as = (name: string, role: 'admin' | 'operator') => {
    const session = sessionFor(auth, name, role);
    return { account: session.account, app: withHeaders(buildApp(options), session.headers) };
  };
  const root = as('root', 'admin');
  const limited = as('limited', 'operator');
  const free = as('free', 'operator');
  auth.accounts.setMailboxScope(limited.account.id, ['mbx-1']);
  const log = async () =>
    (await audit.list({ limit: 100, offset: 0 })).items
      .reverse()
      .map((e) => [e.actor, e.action, e.resource, e.target, e.reason]);
  return { auth, store, root, limited, free, reads, log, failing };
}

const exportOf = (url: string) => ({
  method: 'POST' as const,
  url,
  payload: { reason: 'Ticket INC-1' },
});

describe('boîtes autorisées : réglage par un administrateur', () => {
  it('refuses a change without a reason, and records a valid one', async () => {
    const t = await setup();
    const url = `/api/accounts/${t.free.account.id}/mailboxes`;
    for (const payload of [{ mailboxes: ['mbx-2'] }, { mailboxes: ['mbx-2'], reason: '  ' }]) {
      const res = await t.root.app.inject({ method: 'PUT', url, payload });
      expect(res.statusCode).toBe(400);
    }
    expect(await t.log()).toEqual([]);
    expect(t.auth.accounts.findById(t.free.account.id)?.mailboxScope).toBeNull();

    const set = await t.root.app.inject({
      method: 'PUT',
      url,
      payload: { mailboxes: ['mbx-2', 'mbx-3'], reason: ' Équipe comptable ' },
    });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({ username: 'free', mailboxScope: ['mbx-2', 'mbx-3'] });
    const cleared = await t.root.app.inject({
      method: 'PUT',
      url,
      payload: { mailboxes: null, reason: 'Fin de mission' },
    });
    expect(cleared.json()).toMatchObject({ mailboxScope: null });
    expect(await t.log()).toEqual([
      [
        'root',
        'account.update',
        'account',
        'free',
        'mailbox_scope:mbx-2|mbx-3;reason=Équipe comptable',
      ],
      ['root', 'account.update', 'account', 'free', 'mailbox_scope:*;reason=Fin de mission'],
    ]);
  });

  it('is reserved to administrators and to operator accounts', async () => {
    const t = await setup();
    const payload = { mailboxes: ['mbx-1', 'mbx-2'], reason: 'Élargir' };
    const self = `/api/accounts/${t.limited.account.id}/mailboxes`;
    expect((await t.limited.app.inject({ method: 'PUT', url: self, payload })).statusCode).toBe(
      403,
    );
    const onAdmin = `/api/accounts/${t.root.account.id}/mailboxes`;
    const res = await t.root.app.inject({ method: 'PUT', url: onAdmin, payload });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'operator_only' });
    const missing = await t.root.app.inject({
      method: 'PUT',
      url: '/api/accounts/9999/mailboxes',
      payload,
    });
    expect(missing.statusCode).toBe(404);
    for (const bad of [['a;b'], ['*'], ['a b'], ['x', 'x']]) {
      const r = await t.root.app.inject({
        method: 'PUT',
        url: self,
        payload: { mailboxes: bad, reason: 'x' },
      });
      expect(r.statusCode).toBe(400);
    }
  });
});

describe('opérateur limité qui vise une boîte hors de sa liste', () => {
  it('search returns nothing and is recorded', async () => {
    const t = await setup();
    const res = await t.limited.app.inject('/api/search?mailbox=mbx-2&q=facture');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ total: 0, items: [] });
    // Sans filtre, la recherche se limite à ses boîtes.
    const all = await t.limited.app.inject('/api/search?q=facture');
    expect(all.json<{ items: { mailboxId: string }[] }>().items.map((i) => i.mailboxId)).toEqual([
      'mbx-1',
    ]);
    // Une boîte inconnue n'entre pas au journal : ce peut être un texte libre.
    await t.limited.app.inject('/api/search?mailbox=inconnue');
    expect(await t.log()).toEqual([
      ['limited', 'access.denied', 'mail.search', 'mbx-2', 'out_of_scope'],
      ['limited', 'list.view', 'mail.search', '*scope', undefined],
      ['limited', 'access.denied', 'mail.search', undefined, 'out_of_scope'],
    ]);
  });

  it('reading a mail is refused and recorded', async () => {
    const t = await setup();
    const res = await t.limited.app.inject('/api/mails/mbx-2/m2');
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'out_of_scope' });
    expect(await t.log()).toEqual([
      ['limited', 'access.denied', 'mail', 'mbx-2/m2', 'out_of_scope'],
    ]);
  });

  it('exporting EML is refused and recorded, without reading the content', async () => {
    const t = await setup();
    const res = await t.limited.app.inject(exportOf('/api/mails/mbx-2/m2/export'));
    expect(res.statusCode).toBe(403);
    expect(res.body).not.toContain('Bonjour');
    // Même sans motif, la tentative est consignée.
    await t.limited.app.inject({ method: 'POST', url: '/api/mails/mbx-2/m2/export', payload: {} });
    expect(t.reads).toEqual([]);
    expect(await t.log()).toEqual([
      ['limited', 'access.denied', 'mail.export', 'mbx-2/m2', 'out_of_scope'],
      ['limited', 'access.denied', 'mail.export', 'mbx-2/m2', 'out_of_scope'],
    ]);
  });

  it('still searches, reads and exports the allowed mailbox', async () => {
    const t = await setup();
    expect((await t.limited.app.inject('/api/search?mailbox=mbx-1')).json()).toMatchObject({
      total: 1,
    });
    expect((await t.limited.app.inject('/api/mails/mbx-1/m1')).statusCode).toBe(200);
    expect((await t.limited.app.inject(exportOf('/api/mails/mbx-1/m1/export'))).statusCode).toBe(
      200,
    );
  });

  it('applies a new list at the next request, and an admin role lifts it', async () => {
    const t = await setup();
    t.auth.accounts.setMailboxScope(t.limited.account.id, []);
    expect((await t.limited.app.inject('/api/search')).json()).toMatchObject({ total: 0 });
    expect((await t.limited.app.inject('/api/mails/mbx-1/m1')).statusCode).toBe(403);
    t.auth.accounts.update(t.limited.account.id, { role: 'admin' });
    expect((await t.limited.app.inject('/api/mails/mbx-2/m2')).statusCode).toBe(200);
  });

  it('does not record the target of a mail that is not indexed', async () => {
    const t = await setup();
    expect((await t.limited.app.inject('/api/mails/mbx-2/inconnu')).statusCode).toBe(403);
    expect(await t.log()).toEqual([
      ['limited', 'access.denied', 'mail', undefined, 'out_of_scope'],
    ]);
  });

  it('sends nothing when the refusal cannot be recorded', async () => {
    const t = await setup();
    t.failing.on = true;
    const search = await t.limited.app.inject('/api/search?mailbox=mbx-2');
    const read = await t.limited.app.inject('/api/mails/mbx-2/m2');
    const eml = await t.limited.app.inject(exportOf('/api/mails/mbx-2/m2/export'));
    for (const res of [search, read, eml]) {
      expect(res.statusCode).toBe(500);
      expect(res.body).not.toMatch(/Facture|Bonjour/);
    }
    expect(t.reads).toEqual([]);
  });

  it('hides from the audit journal the subject of mails outside the list', async () => {
    const t = await setup();
    await t.free.app.inject('/api/mails/mbx-1/m1');
    await t.free.app.inject('/api/mails/mbx-2/m2');
    const journal = await t.limited.app.inject('/api/audit?action=item.open');
    const items = journal.json<{ items: { target: string; targetName?: string }[] }>().items;
    expect(items.map((i) => [i.target, i.targetName])).toEqual([
      ['mbx-2/m2', undefined],
      ['mbx-1/m1', 'Facture'],
    ]);
  });
});

describe('boîtes autorisées : robustesse', () => {
  it('changes nothing when the change cannot be recorded', async () => {
    const t = await setup();
    t.failing.on = true;
    const res = await t.root.app.inject({
      method: 'PUT',
      url: `/api/accounts/${t.limited.account.id}/mailboxes`,
      payload: { mailboxes: null, reason: 'Élargir' },
    });
    expect(res.statusCode).toBe(500);
    expect(t.auth.accounts.findById(t.limited.account.id)?.mailboxScope).toEqual(['mbx-1']);
  });

  it('accepts an empty list, refuses more than 500 mailboxes', async () => {
    const t = await setup();
    const url = `/api/accounts/${t.free.account.id}/mailboxes`;
    const put = (mailboxes: string[]) =>
      t.root.app.inject({ method: 'PUT', url, payload: { mailboxes, reason: 'x' } });
    expect((await put([])).json()).toMatchObject({ mailboxScope: [] });
    const many = Array.from({ length: 501 }, (_, i) => `mbx-${i}`);
    expect((await put(many)).statusCode).toBe(400);
  });

  it('reads a damaged list as an empty one: nothing is visible', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scope-'));
    try {
      const path = join(dir, 'accounts.sqlite');
      const store = SqliteAccountStore.open(path);
      const id = store.create({ username: 'op', role: 'operator', passwordHash: 'x' }).id;
      store.close();
      for (const damaged of ['pas du json', '{"a":1}', '[1, "mbx-1"]']) {
        const db = new DatabaseSync(path);
        db.prepare('UPDATE accounts SET mailbox_scope = ? WHERE id = ?').run(damaged, id);
        db.close();
        const reopened = SqliteAccountStore.open(path);
        const scope = reopened.findById(id)?.mailboxScope;
        reopened.close();
        expect(scope, damaged).toEqual(damaged.startsWith('[') ? ['mbx-1'] : []);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('opérateur sans liste : comportement inchangé', () => {
  it('searches, reads and exports every mailbox, with the same audit entries as before', async () => {
    const t = await setup();
    const search = await t.free.app.inject('/api/search?q=facture');
    expect(search.json()).toMatchObject({ total: 2 });
    expect((await t.free.app.inject('/api/search?mailbox=mbx-2')).json()).toMatchObject({
      total: 1,
    });
    expect((await t.free.app.inject('/api/mails/mbx-2/m2')).json()).toMatchObject({
      mailboxId: 'mbx-2',
      messageId: 'm2',
    });
    const eml = await t.free.app.inject(exportOf('/api/mails/mbx-2/m2/export'));
    expect(eml.statusCode).toBe(200);
    expect(eml.headers['content-type']).toBe('message/rfc822');
    expect(await t.log()).toEqual([
      ['free', 'list.view', 'mail.search', '*', undefined],
      ['free', 'list.view', 'mail.search', 'mbx-2', undefined],
      ['free', 'item.open', 'mail', 'mbx-2/m2', undefined],
      ['free', 'item.export', 'mail', 'mbx-2/m2', 'Ticket INC-1'],
    ]);
  });
});
