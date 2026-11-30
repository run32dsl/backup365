import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { SqliteAuditLog } from './sqlite/sqlite-audit-log.js';
import type { Role } from './sqlite/sqlite-account-store.js';
import { SqlitePlanStore } from './sqlite/sqlite-plan-store.js';
import { SqliteWebhookStore } from './sqlite/sqlite-webhook-store.js';
import { sessionFor, testAuth, withHeaders } from './test-support.js';
import { WebhookSender, type PostFn } from './webhook.js';
import { WebhookService } from './webhook-service.js';

const SECRET = 'un-secret-de-test-assez-long';
const URL_OK = 'https://supervision.exemple.invalid/hook/jeton-dans-le-chemin';

function setup(role: Role = 'admin', status = 204) {
  const { auth } = testAuth();
  const audit = SqliteAuditLog.open(':memory:');
  const plans = SqlitePlanStore.open(':memory:');
  const store = SqliteWebhookStore.open(':memory:');
  const bodies: string[] = [];
  const post: PostFn = (_url, init) => {
    bodies.push(init.body);
    return Promise.resolve({ status });
  };
  const webhook = new WebhookService({
    store,
    plans,
    sender: new WebhookSender({ post, logger: { warn: () => undefined } }),
    tenant: 't',
    logger: { error: () => undefined },
  });
  const app = withHeaders(
    buildApp({ version: '1', auth, audit, plans, webhook }),
    sessionFor(auth, 'root', role).headers,
  );
  return { app, audit, store, bodies };
}

describe('/api/webhook', () => {
  it('refuses an http address', async () => {
    const { app, store } = setup();
    const res = await app.inject({
      method: 'PUT',
      url: '/api/webhook',
      payload: { url: 'http://supervision.exemple.invalid/hook', secret: SECRET },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'https_required' });
    expect(store.settings().url).toBeNull();
  });

  it('never returns the secret, and audits each change without the secret nor the path', async () => {
    const { app, audit, store } = setup();
    const put = await app.inject({
      method: 'PUT',
      url: '/api/webhook',
      payload: { url: URL_OK, secret: SECRET },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toEqual({ settings: { url: URL_OK, secretSet: true } });
    expect(put.body).not.toContain(SECRET);
    const get = await app.inject({ method: 'GET', url: '/api/webhook' });
    expect(get.json()).toEqual({ settings: { url: URL_OK, secretSet: true } });
    expect(get.body).not.toContain(SECRET);
    expect(store.target()?.secret).toBe(SECRET);

    // Changer l'adresse sans resaisir le secret le garde ; vider l'adresse désactive.
    await app.inject({
      method: 'PUT',
      url: '/api/webhook',
      payload: { url: 'https://autre.exemple.invalid/x' },
    });
    expect(store.target()).toEqual({ url: 'https://autre.exemple.invalid/x', secret: SECRET });
    await app.inject({ method: 'PUT', url: '/api/webhook', payload: { url: '' } });
    expect(store.settings()).toEqual({ url: null, secretSet: false });

    const items = (await audit.list({ limit: 10, offset: 0 })).items;
    expect(items.map((e) => [e.action, e.resource, e.actor, e.reason])).toEqual([
      ['settings.update', 'webhook', 'root', 'webhook=off'],
      ['settings.update', 'webhook', 'root', 'webhook=on;host=autre.exemple.invalid;secret=kept'],
      [
        'settings.update',
        'webhook',
        'root',
        'webhook=on;host=supervision.exemple.invalid;secret=changed',
      ],
    ]);
    const journal = JSON.stringify(items);
    expect(journal).not.toContain(SECRET);
    expect(journal).not.toContain('jeton-dans-le-chemin');
  });

  it('requires a secret on first activation, of 16 characters at least', async () => {
    const { app } = setup();
    const missing = await app.inject({
      method: 'PUT',
      url: '/api/webhook',
      payload: { url: URL_OK },
    });
    expect(missing.json()).toEqual({ error: 'secret_required' });
    const short = await app.inject({
      method: 'PUT',
      url: '/api/webhook',
      payload: { url: URL_OK, secret: 'court' },
    });
    expect(short.statusCode).toBe(400);
  });

  it('is reserved to administrators', async () => {
    const { app } = setup('operator');
    expect((await app.inject({ method: 'GET', url: '/api/webhook' })).statusCode).toBe(403);
    const put = await app.inject({
      method: 'PUT',
      url: '/api/webhook',
      payload: { url: URL_OK, secret: SECRET },
    });
    expect(put.statusCode).toBe(403);
  });

  it('sends a signed test to the saved address, once per 30 s', async () => {
    const { app, bodies } = setup();
    const none = await app.inject({ method: 'POST', url: '/api/webhook/test' });
    expect(none.json()).toEqual({ error: 'webhook_not_configured' });
    await app.inject({
      method: 'PUT',
      url: '/api/webhook',
      payload: { url: URL_OK, secret: SECRET },
    });
    const res = await app.inject({ method: 'POST', url: '/api/webhook/test' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(bodies[0]!)).toMatchObject({ event: 'test', plan: null, tenant: 't' });
    expect((await app.inject({ method: 'POST', url: '/api/webhook/test' })).statusCode).toBe(429);
  });

  it('reports a refused test with its code', async () => {
    const { app } = setup('admin', 500);
    await app.inject({
      method: 'PUT',
      url: '/api/webhook',
      payload: { url: URL_OK, secret: SECRET },
    });
    const res = await app.inject({ method: 'POST', url: '/api/webhook/test' });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: 'send_failed', code: 'http_500' });
  });
});
