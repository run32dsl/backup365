import { describe, expect, it, vi } from 'vitest';
import { loadMail, type MailState } from './MailPage.js';
import { loadSearch, type SearchState } from './SearchPage.js';
import { fetchEntries, fetchVersions } from './onedrive.js';
import { fetchScope, fetchSiteEntries } from './sharepoint/api.js';

// Le serveur inscrit une entrée d'audit par requête de fiche ou de recherche (mail-routes.ts,
// search-routes.ts) : compter les requêtes, c'est compter les entrées. Les tests n'ont pas de DOM ;
// le montage StrictMode est reproduit tel que React l'exécute : effet, nettoyage, effet.

const mail = {
  mailboxId: 'mbx-1',
  messageId: 'm-1',
  snapshotId: 'snap-1',
  sender: 'alice@example.test',
  recipients: ['bob@example.test'],
  subject: 'Facture 1',
  date: '2026-01-01T10:00:00.000Z',
  folder: 'Inbox',
  size: 1234,
  attachments: [],
};
const results = { total: 1, limit: 25, offset: 0, items: [mail] };

const answering = (body: unknown) =>
  vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body))));
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('une action, une entrée d’audit', () => {
  it('opens a mail sheet once when the screen is mounted in StrictMode', async () => {
    const fetchFn = answering(mail);
    const states: MailState[] = [];
    const cleanup = loadMail('mbx-1', 'm-1', (s) => states.push(s), fetchFn);
    cleanup();
    loadMail('mbx-1', 'm-1', (s) => states.push(s), fetchFn);
    await settled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toEqual(mail);
  });

  it('opens a mail sheet once when the screen is rendered twice', async () => {
    const fetchFn = answering(mail);
    const first: MailState[] = [];
    const second: MailState[] = [];
    loadMail('mbx-1', 'm-1', (s) => first.push(s), fetchFn);
    loadMail('mbx-1', 'm-1', (s) => second.push(s), fetchFn);
    await settled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(first.at(-1)).toEqual(mail);
    expect(second.at(-1)).toEqual(mail);
  });

  it('runs a mail search once when the screen is mounted in StrictMode', async () => {
    const fetchFn = answering(results);
    const states: SearchState[] = [];
    const query = { q: 'facture', limit: 25, offset: 0 };
    const cleanup = loadSearch(query, (s) => states.push(s), fetchFn);
    cleanup();
    loadSearch({ ...query }, (s) => states.push(s), fetchFn);
    await settled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toEqual(results);
  });

  it('still sends the same search again once the first answer is in (a new action)', async () => {
    const fetchFn = answering(results);
    const query = { q: 'facture', limit: 25, offset: 0 };
    loadSearch(query, () => undefined, fetchFn);
    await settled();
    loadSearch(query, () => undefined, fetchFn);
    await settled();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('lists a OneDrive folder, its versions and a SharePoint folder once per double render', async () => {
    const fetchFn = vi.fn<typeof fetch>((url) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            String(url).includes('/scope')
              ? { items: 2, sizeBytes: 10 }
              : { entries: [], versions: [] },
          ),
        ),
      ),
    );
    const twice = <T,>(read: () => Promise<T>) => Promise.all([read(), read()]);
    await twice(() => fetchEntries('anne@example.test', 'snap-1', '/', fetchFn));
    await twice(() => fetchVersions('anne@example.test', '/a.txt', fetchFn));
    await twice(() => fetchSiteEntries('site-1', 'snap-1', '/', fetchFn));
    await twice(() => fetchScope('site-1', 'snap-1', '/', fetchFn));
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });

  it('shares a failed read with both renders, then lets the next action retry', async () => {
    const fetchFn = vi.fn<typeof fetch>(() => Promise.resolve(new Response('{}', { status: 503 })));
    const states: MailState[] = [];
    loadMail('mbx-1', 'm-2', (s) => states.push(s), fetchFn);
    loadMail('mbx-1', 'm-2', (s) => states.push(s), fetchFn);
    await settled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(states.filter((s) => s === 'error')).toHaveLength(2);
    loadMail('mbx-1', 'm-2', () => undefined, fetchFn);
    await settled();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});
