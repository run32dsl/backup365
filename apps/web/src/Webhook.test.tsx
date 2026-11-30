import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { navEntries, screenFor } from './app/routing.js';
import { WebhookForm } from './WebhookPage.js';
import {
  WEBHOOK_ERRORS,
  draftError,
  saveWebhook,
  sendWebhookTest,
  stateSentence,
} from './webhook.js';

const noop = () => undefined;
const URL_OK = 'https://supervision.exemple.invalid/backup365';

describe('Réglages, Supervision', () => {
  it('is an admin-only settings view', () => {
    expect(screenFor('#/supervision', true)).toBe('webhook');
    expect(screenFor('#/supervision', false)).toBe('forbidden');
    const settings = navEntries('webhook', true).find((e) => e.label === 'Réglages');
    expect(settings?.current).toBe(true);
  });

  it('refuses an http address and a short secret before sending', () => {
    expect(draftError('http://supervision.exemple.invalid/', 'x'.repeat(16), false)).toBe(
      WEBHOOK_ERRORS['https_required'],
    );
    expect(draftError(URL_OK, '', false)).toBe(WEBHOOK_ERRORS['secret_required']);
    expect(draftError(URL_OK, 'court', true)).toBe(WEBHOOK_ERRORS['secret_short']);
    expect(draftError(URL_OK, '', true)).toBeNull();
    expect(draftError('', '', false)).toBeNull();
  });

  it('never shows the secret: the field stays empty, only its presence is said', () => {
    const html = renderToString(
      <WebhookForm settings={{ url: URL_OK, secretSet: true }} onSaved={noop} />,
    );
    expect(html).toContain(URL_OK);
    expect(html).toContain('Un secret est enregistré et ne sera plus affiché.');
    expect(html).toMatch(/type="password"[^>]*value=""/);
    expect(html).toContain('Envoyer un essai');
    expect(stateSentence({ url: URL_OK, secretSet: true })).toBe(
      'Les alertes partent vers supervision.exemple.invalid.',
    );
  });

  it('disables the test until an address is saved', () => {
    const html = renderToString(
      <WebhookForm settings={{ url: null, secretSet: false }} onSaved={noop} />,
    );
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Envoyer un essai/);
    expect(html).toContain('Aucun envoi vers une supervision pour l’instant.');
  });

  it('keeps the current secret when the field is left empty', async () => {
    let sent: unknown;
    const fetchFn = ((_url: string, init: RequestInit) => {
      sent = JSON.parse(init.body as string);
      return Promise.resolve(Response.json({ settings: { url: URL_OK, secretSet: true } }));
    }) as typeof fetch;
    expect(await saveWebhook(` ${URL_OK} `, '', fetchFn)).toEqual({
      ok: true,
      settings: { url: URL_OK, secretSet: true },
    });
    expect(sent).toEqual({ url: URL_OK });
  });

  it('says plainly when the test is refused', async () => {
    const fetchFn = (() =>
      Promise.resolve(
        Response.json({ error: 'send_failed', at: '2026-11-30T09:00:00.000Z' }, { status: 502 }),
      )) as typeof fetch;
    const out = await sendWebhookTest(fetchFn);
    expect(out.ok).toBe(false);
    expect(out.text).toContain('n’a pas été accepté par l’adresse');
  });
});
