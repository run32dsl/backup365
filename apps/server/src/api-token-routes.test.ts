import { describe, expect, it } from 'vitest';
import { ApiTokenService, hashApiToken } from './api-token.js';
import { buildApp } from './app.js';
import { SqliteApiTokenStore } from './sqlite/sqlite-api-token-store.js';
import { SqliteAuditLog } from './sqlite/sqlite-audit-log.js';
import type { Role } from './sqlite/sqlite-account-store.js';
import { SqlitePlanStore } from './sqlite/sqlite-plan-store.js';
import { sessionFor, testAuth } from './test-support.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function setup(role: Role = 'admin') {
  const { auth } = testAuth();
  const audit = SqliteAuditLog.open(':memory:');
  const plans = SqlitePlanStore.open(':memory:');
  const store = SqliteApiTokenStore.open(':memory:');
  let nowMs = Date.parse('2026-12-01T09:00:00.000Z');
  const tokens = new ApiTokenService(store, () => new Date(nowMs));
  const app = buildApp({ version: '1', auth, audit, plans, apiTokens: tokens });
  const session = sessionFor(auth, 'root', role).headers;
  const create = (payload: object) =>
    app.inject({ method: 'POST', url: '/api/api-tokens', headers: session, payload });
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const entries = async () => (await audit.list({ limit: 100, offset: 0 })).items;
  return {
    app,
    store,
    tokens,
    session,
    create,
    bearer,
    entries,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

async function newToken(t: ReturnType<typeof setup>, days = 30) {
  const res = await t.create({ name: 'Supervision', days });
  expect(res.statusCode).toBe(201);
  return res.json<{ token: string; info: { id: string } }>();
}

describe('creating an API token', () => {
  it('returns the token once and stores only its SHA-256 hash', async () => {
    const t = setup();
    const { token, info } = await newToken(t);
    expect(token).toMatch(/^b365_[A-Za-z0-9_-]{43}$/);
    expect(t.store.hashOf(info.id)).toBe(hashApiToken(token));
    expect(t.store.hashOf(info.id)).not.toContain(token);
    const list = await t.app.inject({ url: '/api/api-tokens', headers: t.session });
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain(token);
    expect(list.body).not.toContain(hashApiToken(token));
    expect(list.json<{ tokens: unknown[] }>().tokens).toHaveLength(1);
  });

  it('refuses a token without an expiration, or with another duration', async () => {
    const t = setup();
    expect((await t.create({ name: 'Sans fin' })).statusCode).toBe(400);
    expect((await t.create({ name: 'Trop long', days: 10000 })).statusCode).toBe(400);
    expect((await t.create({ name: '   ', days: 30 })).statusCode).toBe(400);
    expect(t.tokens.list()).toEqual([]);
  });

  it('is reserved to administrators', async () => {
    const t = setup('operator');
    expect((await t.create({ name: 'Supervision', days: 30 })).statusCode).toBe(403);
    expect((await t.app.inject({ url: '/api/api-tokens', headers: t.session })).statusCode).toBe(
      403,
    );
  });
});

describe('using an API token', () => {
  it('reads the backup state, and updates the last use', async () => {
    const t = setup();
    const { token, info } = await newToken(t);
    const res = await t.app.inject({ url: '/api/overview', headers: t.bearer(token) });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ state: string }>().state).toBe('unconfigured');
    expect(t.tokens.get(info.id)?.lastUsedAt).toBe('2026-12-01T09:00:00.000Z');
    // Chemin encodé : le routeur le décode, c'est la même route (motif `/api/overview`).
    const encoded = await t.app.inject({ url: '/api/%6Fverview', headers: t.bearer(token) });
    expect(encoded.statusCode).toBe(200);
  });

  it('refuses an unknown token', async () => {
    const t = setup();
    const res = await t.app.inject({ url: '/api/overview', headers: t.bearer('b365_inconnu') });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'token_invalid' });
  });

  it('refuses an expired token on the state route', async () => {
    const t = setup();
    const { token } = await newToken(t, 30);
    t.advance(30 * DAY_MS);
    const res = await t.app.inject({ url: '/api/overview', headers: t.bearer(token) });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'token_expired' });
  });

  it('refuses a revoked token on the state route', async () => {
    const t = setup();
    const { token, info } = await newToken(t);
    const revoke = await t.app.inject({
      method: 'POST',
      url: `/api/api-tokens/${info.id}/revoke`,
      headers: t.session,
    });
    expect(revoke.statusCode).toBe(200);
    const res = await t.app.inject({ url: '/api/overview', headers: t.bearer(token) });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'token_revoked' });
  });

  it('answers 403 on every other route: plan run, content, settings, tokens', async () => {
    const t = setup();
    const { token } = await newToken(t);
    const other = [
      { method: 'POST', url: '/api/plans/p1/run' },
      { method: 'GET', url: '/api/plans' },
      { method: 'GET', url: '/api/status' },
      { method: 'GET', url: '/api/mail/boite/message.eml' },
      { method: 'GET', url: '/api/search?q=facture' },
      { method: 'GET', url: '/api/audit' },
      { method: 'GET', url: '/api/api-tokens' },
      { method: 'POST', url: '/api/api-tokens' },
      { method: 'GET', url: '/api/auth/me' },
      { method: 'GET', url: '/api/route-inconnue' },
      { method: 'HEAD', url: '/api/overview' },
      // Variantes d'écriture de la route ouverte : jamais un autre motif que `/api/overview`.
      { method: 'GET', url: '/API/overview' },
      { method: 'GET', url: '/api/overview/' },
      { method: 'GET', url: '/api/overview/../plans' },
    ] as const;
    for (const route of other) {
      const res = await t.app.inject({ ...route, headers: t.bearer(token) });
      expect(res.statusCode, `${route.method} ${route.url}`).toBe(403);
      if (route.method === 'HEAD') continue; // Réponse sans corps.
      expect(res.json(), `${route.method} ${route.url}`).toEqual({ error: 'token_scope' });
    }
  });

  it('ignores the session cookie when a token is sent', async () => {
    const t = setup();
    const { token } = await newToken(t);
    const res = await t.app.inject({
      url: '/api/plans',
      headers: { ...t.session, ...t.bearer(token) },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('API token audit trail', () => {
  it('records the creation, the revocation and each use, never the token', async () => {
    const t = setup();
    const { token, info } = await newToken(t, 90);
    await t.app.inject({ url: '/api/overview', headers: t.bearer(token) });
    await t.app.inject({ method: 'POST', url: '/api/plans/p1/run', headers: t.bearer(token) });
    await t.app.inject({
      method: 'POST',
      url: `/api/api-tokens/${info.id}/revoke`,
      headers: t.session,
    });
    await t.app.inject({ url: '/api/overview', headers: t.bearer(token) });
    const entries = await t.entries();
    const pick = ({ actor, action, resource, target, reason }: (typeof entries)[number]) => ({
      actor,
      action,
      resource,
      target,
      reason,
    });
    expect(entries.map(pick).reverse()).toEqual([
      {
        actor: 'root',
        action: 'settings.update',
        resource: 'api.token',
        target: info.id,
        reason: 'token=create;days=90',
      },
      {
        actor: 'jeton:Supervision',
        action: 'list.view',
        resource: 'overview',
        target: info.id,
        reason: 'api_token',
      },
      {
        actor: 'jeton:Supervision',
        action: 'access.denied',
        resource: 'api.token',
        target: info.id,
        reason: 'token_scope',
      },
      {
        actor: 'root',
        action: 'settings.update',
        resource: 'api.token',
        target: info.id,
        reason: 'token=revoke',
      },
      {
        actor: 'jeton:Supervision',
        action: 'access.denied',
        resource: 'api.token',
        target: info.id,
        reason: 'token_revoked',
      },
    ]);
    expect(JSON.stringify(entries)).not.toContain(token);
  });

  it('serves nothing to a token without an audit log', async () => {
    const { auth } = testAuth();
    const store = SqliteApiTokenStore.open(':memory:');
    const tokens = new ApiTokenService(store);
    const { token } = tokens.create('Supervision', 30, 'root');
    const app = buildApp({
      version: '1',
      auth,
      plans: SqlitePlanStore.open(':memory:'),
      apiTokens: tokens,
    });
    const res = await app.inject({
      url: '/api/overview',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(503);
  });
});
