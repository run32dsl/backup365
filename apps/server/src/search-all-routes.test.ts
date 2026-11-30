import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuditEvent, AuditLog, IndexedMail } from '@backup365/core';
import { DEMO_ACCOUNTS, DEMO_DOMAIN } from './demo.js';
import { SEARCH_ALL_RESOURCE } from './search-all-routes.js';
import { createServer } from './server.js';
import { SqliteSearchIndex } from './sqlite/sqlite-search-index.js';
import { buildApp } from './app.js';
import { buildTestApp, testAuth } from './test-support.js';

const URL = '/api/search/all-mailboxes';
const REASON = 'Ticket INC-12345';

function memoryAudit(record?: AuditLog['record']) {
  const events: AuditEvent[] = [];
  const audit: AuditLog = {
    record:
      record ??
      ((e) => {
        events.push(e);
        return Promise.resolve();
      }),
    list: () => Promise.resolve({ total: 0, items: [] }),
    verify: () => Promise.resolve({ ok: true, entries: 0 }),
  };
  return { events, audit };
}

/** Deux boîtes ; `paul@x.test` écrit dans l'une et reçoit dans l'autre. */
async function seededIndex() {
  const index = SqliteSearchIndex.open(':memory:');
  const mail = (messageId: string, over: Partial<IndexedMail>) => ({
    messageId,
    sender: 'alice@x.test',
    recipients: ['bob@x.test'],
    subject: 'Sujet confidentiel',
    date: '2026-01-10T10:00:00.000Z',
    folder: 'Inbox',
    size: 10,
    attachments: [],
    ...over,
  });
  await index.indexSnapshot('mbx-1', 's1', [
    mail('a1', { sender: 'paul@x.test', subject: 'Facture Dupuis' }),
    mail('a2', { subject: 'Autre sujet' }),
  ]);
  await index.indexSnapshot('mbx-2', 's2', [
    mail('b1', { recipients: ['paul@x.test'], subject: 'Contrat Dupuis' }),
  ]);
  return index;
}

async function adminApp(role: 'admin' | 'operator' = 'admin') {
  const { events, audit } = memoryAudit();
  const app = buildTestApp({ version: '1', searchIndex: await seededIndex(), audit, role });
  return { app, events };
}

describe('POST /api/search/all-mailboxes', () => {
  it('finds an address as sender or recipient across mailboxes, and records one audit entry', async () => {
    const { app, events } = await adminApp();
    const res = await app.inject({
      method: 'POST',
      url: URL,
      payload: { reason: REASON, address: 'paul@x.test', after: '2026-01-01T00:00:00Z' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ total: number; items: IndexedMail[] }>();
    expect(body.total).toBe(2);
    expect(body.items.map((m) => m.mailboxId).sort()).toEqual(['mbx-1', 'mbx-2']);
    expect(events).toEqual([
      expect.objectContaining({
        action: 'list.view',
        resource: SEARCH_ALL_RESOURCE,
        actor: 'tester',
        reason: REASON,
        target: 'address=paul%40x.test;after=2026-01-01T00%3A00%3A00Z',
        count: 2,
      }),
    ]);
    // Ni objet ni contenu d'un mail trouvé dans le journal.
    expect(JSON.stringify(events)).not.toMatch(/Dupuis|confidentiel|Facture|Contrat/);
  });

  it('filters by subject only', async () => {
    const { app, events } = await adminApp();
    const res = await app.inject({
      method: 'POST',
      url: URL,
      payload: { reason: REASON, subject: 'contrat' },
    });
    expect(res.json<{ items: IndexedMail[] }>().items.map((m) => m.messageId)).toEqual(['b1']);
    expect(events[0]).toMatchObject({ target: 'subject=contrat', count: 1 });
  });

  it('records an entry even with zero results, without any mail subject', async () => {
    const { app, events } = await adminApp();
    const res = await app.inject({
      method: 'POST',
      url: URL,
      payload: { reason: REASON, address: 'personne@x.test' },
    });
    expect(res.json()).toMatchObject({ total: 0, items: [] });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ reason: REASON, count: 0 });
    expect(events[0]!.target).toBe('address=personne%40x.test');
  });

  it.each([
    ['without reason', {}],
    ['with a blank reason', { reason: '   ' }],
    ['with a reason too long', { reason: 'x'.repeat(121) }],
  ])('returns no result %s', async (_label, extra) => {
    const { app, events } = await adminApp();
    const res = await app.inject({
      method: 'POST',
      url: URL,
      payload: { address: 'paul@x.test', ...extra },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'reason_required' });
    expect(events).toEqual([]);
  });

  it('ignores a reason passed in the address: it must be in the body, on every page', async () => {
    const { app } = await adminApp();
    const res = await app.inject({
      method: 'POST',
      url: `${URL}?reason=${encodeURIComponent(REASON)}`,
      payload: { address: 'paul@x.test', offset: 1 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain('items');
  });

  it('refuses an operator and records the refusal', async () => {
    const { app, events } = await adminApp('operator');
    const res = await app.inject({
      method: 'POST',
      url: URL,
      payload: { reason: REASON, address: 'paul@x.test' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body).not.toContain('items');
    expect(events).toEqual([
      expect.objectContaining({
        action: 'access.denied',
        resource: SEARCH_ALL_RESOURCE,
        reason: 'forbidden',
      }),
    ]);
  });

  it('refuses an operator before reading the body, and records the refusal', async () => {
    const { app, events } = await adminApp('operator');
    const res = await app.inject({ method: 'POST', url: URL, payload: { limit: 0 } });
    expect(res.statusCode).toBe(403);
    expect(events).toEqual([expect.objectContaining({ action: 'access.denied' })]);
  });

  it('answers 401 without a session', async () => {
    const { audit } = memoryAudit();
    const { auth } = testAuth();
    const app = buildApp({ version: '1', searchIndex: await seededIndex(), audit, auth });
    const res = await app.inject({ method: 'POST', url: URL, payload: { reason: REASON } });
    expect(res.statusCode).toBe(401);
    expect(res.body).not.toContain('items');
  });

  it('requires the reason on every page and records one entry per page', async () => {
    const { app, events } = await adminApp();
    const page = (offset: number, reason?: string) =>
      app.inject({
        method: 'POST',
        url: URL,
        payload: { address: 'paul@x.test', limit: 1, offset, ...(reason ? { reason } : {}) },
      });
    const first = await page(0, REASON);
    expect(first.json()).toMatchObject({ total: 2, offset: 0 });
    expect((await page(1)).statusCode).toBe(400);
    const second = await page(1, REASON);
    expect(second.json()).toMatchObject({ total: 2, offset: 1 });
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.reason === REASON && e.count === 2)).toBe(true);
  });

  it('refuses a reason with a control character', async () => {
    const { app } = await adminApp();
    const res = await app.inject({
      method: 'POST',
      url: URL,
      payload: { reason: 'Ticket\nINC-1' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('sends nothing when the audit entry cannot be written', async () => {
    const { audit } = memoryAudit(() => Promise.reject(new Error('disk full')));
    const app = buildTestApp({ version: '1', searchIndex: await seededIndex(), audit });
    const res = await app.inject({ method: 'POST', url: URL, payload: { reason: REASON } });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('items');
  });

  it('answers 503 without audit log or without index', async () => {
    const noAudit = buildTestApp({ version: '1', searchIndex: await seededIndex() });
    const r1 = await noAudit.inject({ method: 'POST', url: URL, payload: { reason: REASON } });
    expect(r1.statusCode).toBe(503);
    const { events, audit } = memoryAudit();
    const noIndex = buildTestApp({ version: '1', audit });
    const r2 = await noIndex.inject({ method: 'POST', url: URL, payload: { reason: REASON } });
    expect(r2.statusCode).toBe(503);
    expect(events[0]).toMatchObject({ action: 'access.denied', reason: 'index_unavailable' });
  });

  it.each([
    { limit: 0 },
    { limit: 101 },
    { after: 'hier' },
    { before: '2026-12-31T23:59:60Z' },
    { address: '' },
    { subject: 'a'.repeat(257) },
  ])('rejects invalid criteria (%o)', async (criteria) => {
    const { app } = await adminApp();
    const res = await app.inject({
      method: 'POST',
      url: URL,
      payload: { reason: REASON, ...criteria },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /api/search/all-mailboxes on the demo data', () => {
  let dir: string | undefined;
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('returns mails from several mailboxes, over more than one page', async () => {
    dir = mkdtempSync(join(tmpdir(), 'b365-search-all-'));
    app = createServer(
      { BACKUP365_DEMO: '1', LOG_LEVEL: 'silent', BACKUP365_DATA_DIR: dir },
      '0.0.0',
      () => {
        throw new Error('aucun fichier attendu');
      },
    );
    await app.ready();
    const admin = DEMO_ACCOUNTS.find((a) => a.role === 'admin')!;
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: admin.username, password: admin.password },
    });
    const headers = {
      cookie: String(login.headers['set-cookie']).split(';')[0]!,
      'x-csrf-token': login.json<{ csrfToken: string }>().csrfToken,
    };
    const search = (offset: number) =>
      app!.inject({
        method: 'POST',
        url: URL,
        headers,
        payload: { reason: REASON, address: `helene.petit@${DEMO_DOMAIN}`, limit: 10, offset },
      });
    // L'indexation de la démo démarre avec le serveur : attendre qu'elle ait tout vu.
    let indexed = 0;
    for (let i = 0; i < 50 && indexed < 125; i++) {
      const res = await app.inject({ url: '/api/search?limit=1', headers });
      indexed = res.json<{ total: number }>().total;
      if (indexed < 125) await new Promise((r) => setTimeout(r, 50));
    }
    expect(indexed).toBe(125);
    const first = (await search(0)).json<{ total: number; items: IndexedMail[] }>();
    expect(first.total).toBeGreaterThan(10);
    const second = (await search(10)).json<{ items: IndexedMail[] }>();
    expect(second.items.length).toBeGreaterThan(0);
    const all = [...first.items, ...second.items];
    expect(new Set(all.map((m) => `${m.mailboxId}/${m.messageId}`)).size).toBe(all.length);
    expect(all.every((m) => m.sender === `helene.petit@${DEMO_DOMAIN}`)).toBe(true);
    expect(new Set(all.map((m) => m.mailboxId)).size).toBeGreaterThan(1);
  });
});
