import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CreatedToken, CreateTokenForm, TokensTable, withToken } from './ApiTokensPage.js';
import { createApiToken, tokenState, type ApiToken } from './apiTokens.js';
import { navEntries, screenFor } from './app/routing.js';

const noop = () => undefined;
const NOW = Date.parse('2026-12-01T09:00:00.000Z');
const base: ApiToken = {
  id: 't1',
  name: 'Supervision',
  createdBy: 'admin-demo',
  createdAt: '2026-11-20T09:00:00.000Z',
  expiresAt: '2027-02-18T09:00:00.000Z',
  revokedAt: null,
  lastUsedAt: null,
};

describe('Réglages, Jetons d’API', () => {
  it('is an admin-only settings view', () => {
    expect(screenFor('#/jetons', true)).toBe('tokens');
    expect(screenFor('#/jetons', false)).toBe('forbidden');
    expect(navEntries('tokens', true).find((e) => e.label === 'Réglages')?.current).toBe(true);
  });

  it('always asks for a duration, without a never-ending choice', () => {
    const html = renderToString(<CreateTokenForm onCreated={noop} />);
    expect(html).toContain('30 jours');
    expect(html).toContain('365 jours');
    expect(html).not.toMatch(/sans (fin|expiration)<\/span>/);
  });

  it('shows the token value once, in a read-only field', () => {
    const html = renderToString(<CreatedToken name="Supervision" token="b365_abc" onDone={noop} />);
    expect(html).toContain('b365_abc');
    expect(html).toContain('class="token-value"');
    expect(html).toContain('ne sera plus jamais affiché');
  });

  it('lists the state of each token, with no revoke button once revoked', () => {
    const rows: ApiToken[] = [
      base,
      { ...base, id: 't2', name: 'Expiré', expiresAt: '2026-11-30T09:00:00.000Z' },
      { ...base, id: 't3', name: 'Ancien', revokedAt: '2026-11-25T09:00:00.000Z' },
    ];
    expect(rows.map((t) => tokenState(t, NOW))).toEqual(['active', 'expired', 'revoked']);
    const html = renderToString(<TokensTable tokens={rows} onRevoke={noop} now={NOW} />);
    expect(html).toContain('Actif');
    expect(html).toContain('Expiré');
    expect(html).toContain('Révoqué');
    expect(html).toContain('Révoquer le jeton Supervision');
    expect(html).not.toContain('Révoquer le jeton Ancien');
  });

  it('lists the token just created first, without reloading the page', () => {
    const old: ApiToken[] = [
      base,
      { ...base, id: 't3', name: 'Ancien', revokedAt: '2026-11-25T09:00:00.000Z' },
    ];
    const created: ApiToken = {
      ...base,
      id: 't9',
      name: 'Tableau de bord',
      createdAt: '2026-12-01T09:00:00.000Z',
      expiresAt: '2027-03-01T09:00:00.000Z',
    };
    const rows = withToken(old, created);
    expect(rows.map((t) => t.id)).toEqual(['t9', 't1', 't3']);
    // Le rechargement qui suit renvoie déjà le jeton : pas de doublon.
    expect(withToken(rows, created).map((t) => t.id)).toEqual(['t9', 't1', 't3']);
    expect(withToken('loading', created)).toEqual([created]);
    const html = renderToString(<TokensTable tokens={rows} onRevoke={noop} now={NOW} />);
    const first = html.indexOf('Tableau de bord');
    expect(first).toBeGreaterThan(-1);
    expect(first).toBeLessThan(html.indexOf('Supervision'));
    expect(html.replaceAll('<!-- -->', '')).toContain('Créé le 01/12/2026 par admin-demo');
    expect(html).toContain('01/03/2027');
    expect(html).toContain('Révoquer le jeton Tableau de bord');
  });

  it('marks revoking as a dangerous action, and a revoked token as ended', () => {
    const rows: ApiToken[] = [
      base,
      { ...base, id: 't3', name: 'Ancien', revokedAt: '2026-11-25T09:00:00.000Z' },
    ];
    const html = renderToString(<TokensTable tokens={rows} onRevoke={noop} now={NOW} />);
    expect(html).toMatch(/aria-label="Révoquer le jeton Supervision"[^>]*class="btn btn-danger"/);
    expect(html).not.toContain('btn-secondary');
    expect(html).toContain('badge-neutral"><span aria-hidden="true">✖</span> <!-- -->Révoqué');
    expect(html).not.toContain('◷');
  });

  it('sends the name and the duration', async () => {
    let body = '';
    const fetchFn = ((_url: string, init: RequestInit) => {
      body = String(init.body);
      return Promise.resolve(
        new Response(JSON.stringify({ token: 'b365_x', info: base }), { status: 201 }),
      );
    }) as unknown as typeof fetch;
    const out = await createApiToken('  Supervision ', 90, fetchFn);
    expect(JSON.parse(body)).toEqual({ name: 'Supervision', days: 90 });
    expect(out).toEqual({ ok: true, token: 'b365_x', info: base });
  });
});
