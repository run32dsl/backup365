import { dayNumber, dayOfNumber, utcDay } from '@backup365/core';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { reportText, summarize } from './mail-report.js';
import { SqliteAuditLog } from './sqlite/sqlite-audit-log.js';
import type { Role } from './sqlite/sqlite-account-store.js';
import { SqlitePlanStore } from './sqlite/sqlite-plan-store.js';
import { SqliteStorageStore } from './sqlite/sqlite-storage-store.js';
import { StorageMeter, measureOf, type StorageUsageResult } from './storage-meter.js';
import { currentForecast } from './storage-routes.js';
import { sessionFor, testAuth, withHeaders } from './test-support.js';
import { openDatabase } from './sqlite/open-database.js';
import { SqliteWebhookStore, WEBHOOK_MIGRATIONS } from './sqlite/sqlite-webhook-store.js';
import { WebhookSender, type WebhookPayload } from './webhook.js';
import { WebhookService } from './webhook-service.js';

const GO = 1e9;
const totals = (bytes: number) => ({
  current: { bytes },
  noncurrent: { bytes: 0 },
  incompleteUploads: { bytes: 0 },
});

const plain = (s: string): string => s.replace(/\u00a0/g, ' ');

/**
 * 91 jours de mesures (maquette de #659) : 2,62 To aujourd'hui, +6 Go/jour sur 30 jours, 5 sur
 * 90 ; chaque plan de `plans` occupe 450 Go. Capacité 4 To, seuil 80 %.
 */
function seedMeasures(
  store: SqliteStorageStore,
  plans: readonly { id: string }[],
  now: number,
): void {
  const services = { mail: [1100, 60], onedrive: [940, 90], sharepoint: [540, 25], other: [40, 5] };
  // Avant les 30 derniers jours, 4,65 Go/jour au lieu de 6 : 5 Go/jour sur 90 jours.
  const valueAt = ([end, per30]: number[], ago: number) =>
    Math.round(
      (end! - (per30! / 30) * (Math.min(ago, 30) + (4.65 / 6) * Math.max(0, ago - 30))) * GO,
    );
  const today = dayNumber(utcDay(new Date(now)));
  for (let ago = 90; ago >= 0; ago--) {
    const byService = {
      mail: valueAt(services.mail, ago),
      onedrive: valueAt(services.onedrive, ago),
      sharepoint: valueAt(services.sharepoint, ago),
      other: valueAt(services.other, ago),
    };
    store.saveMeasure({
      day: dayOfNumber(today - ago),
      totalBytes: Object.values(byService).reduce((a, b) => a + b, 0),
      byService,
      byPlan: Object.fromEntries(plans.map((p) => [p.id, 450 * GO])),
    });
  }
  store.saveSettings({ capacityBytes: 4e12, thresholdPct: 80 }, new Date(now).toISOString());
}

describe('measureOf', () => {
  it('additionne les octets par service et par plan, une source comptant pour le premier plan', () => {
    const usage: StorageUsageResult = {
      complete: true,
      storedBytes: 1000,
      byWorkload: {
        outlook: totals(500),
        onedrive: totals(300),
        contacts: totals(50),
        meta: totals(150),
      },
      byOwner: [
        { workload: 'outlook', ownerId: 'b1', totals: totals(400) },
        { workload: 'outlook', ownerId: 'b2', totals: totals(100) },
        { workload: 'onedrive', ownerId: 'b1', totals: totals(300) },
        { workload: 'contacts', ownerId: 'b1', totals: totals(50) },
      ],
    };
    const plans = [
      { id: 'p1', dataTypes: ['mail', 'onedrive'] as const, items: ['b1'] },
      { id: 'p2', dataTypes: ['mail'] as const, items: ['b1', 'b2'] },
    ];
    expect(measureOf(usage, plans, '2026-11-30')).toEqual({
      day: '2026-11-30',
      totalBytes: 1000,
      byService: { mail: 500, onedrive: 300, sharepoint: 0, other: 200 },
      byPlan: { p1: 700, p2: 100 },
    });
  });
});

describe('measureOf, total', () => {
  it('complète « Autres données » jusqu’à la place réellement occupée', () => {
    const m = measureOf(
      { complete: true, storedBytes: 1000, byWorkload: { outlook: totals(600) } },
      [],
      '2026-11-30',
    );
    expect(m.byService).toEqual({ mail: 600, onedrive: 0, sharepoint: 0, other: 400 });
    expect(m.totalBytes).toBe(1000);
  });
});

describe('StorageMeter', () => {
  function meter(responses: StorageUsageResult[], now = new Date('2026-11-30T03:00:00Z')) {
    const store = SqliteStorageStore.open(':memory:');
    const calls: unknown[] = [];
    const m = new StorageMeter({
      store,
      atlas: {
        getStorageUsage: (options) => {
          calls.push(options);
          return Promise.resolve(responses.shift() ?? { complete: true, storedBytes: 0 });
        },
      },
      plans: () => Promise.resolve([]),
      logger: { error: () => undefined },
      now: () => now,
    });
    return { store, m, calls };
  }

  it('mesure une fois par jour, en reprenant un recensement interrompu', async () => {
    const { store, m, calls } = meter([
      { complete: false, continuationToken: 't1' },
      { complete: true, storedBytes: 42 },
    ]);
    await m.tick();
    await m.tick();
    expect(calls).toEqual([
      { breakdown: 'owner' },
      { breakdown: 'owner', continuationToken: 't1' },
    ]);
    expect(store.measures()).toMatchObject([{ day: '2026-11-30', totalBytes: 42 }]);
  });

  it('garde la mesure sans détail par plan si les plans sont illisibles', async () => {
    const store = SqliteStorageStore.open(':memory:');
    const errors: unknown[] = [];
    const m = new StorageMeter({
      store,
      atlas: { getStorageUsage: () => Promise.resolve({ complete: true, storedBytes: 7 }) },
      plans: () => Promise.reject(Object.assign(new Error('x'), { code: 'SQLITE_BUSY' })),
      logger: { error: (obj) => errors.push(obj) },
      now: () => new Date('2026-11-30T03:00:00Z'),
    });
    await m.tick();
    expect(store.measures()).toMatchObject([{ totalBytes: 7, byPlan: {} }]);
    expect(errors).toEqual([{ code: 'SQLITE_BUSY' }]);
  });

  it("n'enregistre rien d'un recensement incomplet", async () => {
    const { store, m } = meter([{ complete: false }]);
    await expect(m.tick()).rejects.toThrow();
    expect(store.measures()).toEqual([]);
  });
});

describe('SqliteStorageStore', () => {
  it('garde 91 jours de mesures', () => {
    const store = SqliteStorageStore.open(':memory:');
    const zero = { mail: 0, onedrive: 0, sharepoint: 0, other: 0 };
    for (let n = 0; n < 100; n++) {
      store.saveMeasure({
        day: dayOfNumber(dayNumber('2026-08-01') + n),
        totalBytes: n,
        byService: zero,
        byPlan: {},
      });
    }
    const kept = store.measures();
    expect(kept).toHaveLength(91);
    expect(kept[0]!.totalBytes).toBe(9);
  });
});

function setup(role: Role = 'admin') {
  const { auth } = testAuth();
  const audit = SqliteAuditLog.open(':memory:');
  const plans = SqlitePlanStore.open(':memory:');
  const storageStore = SqliteStorageStore.open(':memory:');
  const app = withHeaders(
    buildApp({ version: '1', auth, audit, plans, storageStore }),
    sessionFor(auth, 'root', role).headers,
  );
  return { app, audit, plans, storageStore };
}

describe('/api/storage', () => {
  it('donne occupation, prévision et détail aux administrateurs (2,62 To, +6 Go/jour)', async () => {
    const { app, plans, storageStore } = setup();
    const plan = plans.create({
      name: 'Boîtes mail, quotidien',
      scope: 'all',
      selection: [],
      dataTypes: ['mail'],
      rpoHours: 24,
      rtoHours: null,
      retentionDays: 30,
      gdprJustification: 'Démonstration.',
    });
    seedMeasures(storageStore, [plan], Date.now());
    const res = await app.inject({ method: 'GET', url: '/api/storage' });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      forecast: { usedBytes: number; growth30: number; growth90: number; level: string };
      measures: unknown[];
      services: { service: string; bytes: number; change30: number }[];
      plans: { name: string | null; bytes: number }[];
    }>();
    expect(body.measures).toHaveLength(91);
    expect(body.forecast.usedBytes).toBe(2.62e12);
    expect(Math.round(body.forecast.growth30 / GO)).toBe(6);
    expect(Math.round(body.forecast.growth90 / GO)).toBe(5);
    expect(body.forecast.level).toBe('ok');
    expect(body.services[0]).toEqual({ service: 'mail', bytes: 1.1e12, change30: 60 * GO });
    expect(body.plans.map((p) => p.name)).toEqual(['Boîtes mail, quotidien', null]);
  });

  it("refuse la page à un opérateur et ne lui donne de l'alerte que le niveau", async () => {
    const { app, storageStore } = setup('operator');
    seedMeasures(storageStore, [], Date.now());
    storageStore.saveSettings({ capacityBytes: 3.2e12, thresholdPct: 80 }, 'x');
    expect((await app.inject({ method: 'GET', url: '/api/storage' })).statusCode).toBe(403);
    const alert = await app.inject({ method: 'GET', url: '/api/storage/alert' });
    expect(alert.json()).toEqual({ level: 'warning' });
  });

  it("donne l'alerte chiffrée à un administrateur, au seuil", async () => {
    const { app, storageStore } = setup();
    seedMeasures(storageStore, [], Date.now());
    expect((await app.inject({ method: 'GET', url: '/api/storage/alert' })).json()).toEqual({
      level: null,
    });
    storageStore.saveSettings({ capacityBytes: 3.2e12, thresholdPct: 80 }, 'x');
    const body = (await app.inject({ method: 'GET', url: '/api/storage/alert' })).json<{
      level: string;
      percent: number;
      saturation: { kind: string; days: number };
    }>();
    expect(body.level).toBe('warning');
    expect(Math.round(body.percent)).toBe(82);
    expect(body.saturation).toMatchObject({ kind: 'date', days: 97 });
  });

  it('inscrit au journal les anciennes et nouvelles valeurs de la capacité', async () => {
    const { app, audit, storageStore } = setup();
    const put = (payload: object) =>
      app.inject({ method: 'PUT', url: '/api/storage/settings', payload });
    expect((await put({ capacityBytes: 4e12, thresholdPct: 80 })).statusCode).toBe(200);
    expect((await put({ capacityBytes: null, thresholdPct: 85 })).statusCode).toBe(200);
    expect(storageStore.settings()).toEqual({ capacityBytes: null, thresholdPct: 85 });
    const entries = (await audit.list({ limit: 10, offset: 0 })).items;
    expect(entries.map((e) => [e.action, e.resource, e.target])).toEqual([
      ['settings.update', 'storage', 'before=4000000000000/80;after=none/85'],
      ['settings.update', 'storage', 'before=none/80;after=4000000000000/80'],
    ]);
  });

  it('refuse un opérateur (403, consigné) et ne change rien', async () => {
    const { app, audit, storageStore } = setup('operator');
    const res = await app.inject({
      method: 'PUT',
      url: '/api/storage/settings',
      payload: { capacityBytes: 4e12, thresholdPct: 80 },
    });
    expect(res.statusCode).toBe(403);
    expect(storageStore.settings().capacityBytes).toBeNull();
    const [entry] = (await audit.list({ limit: 10, offset: 0 })).items;
    expect(entry).toMatchObject({ action: 'access.denied', resource: 'storage' });
  });

  it('ne change rien si la trace ne peut pas être inscrite', async () => {
    const { app, audit, storageStore } = setup();
    audit.record = () => Promise.reject(new Error('disque plein'));
    const res = await app.inject({
      method: 'PUT',
      url: '/api/storage/settings',
      payload: { capacityBytes: 4e12, thresholdPct: 80 },
    });
    expect(res.statusCode).toBe(500);
    expect(storageStore.settings().capacityBytes).toBeNull();
  });

  it('refuse une capacité nulle ou un seuil hors de 50 à 95 %', async () => {
    const { app, audit } = setup();
    const put = (payload: object) =>
      app.inject({ method: 'PUT', url: '/api/storage/settings', payload });
    expect((await put({ capacityBytes: 0, thresholdPct: 80 })).statusCode).toBe(400);
    expect((await put({ capacityBytes: 4e12, thresholdPct: 96 })).statusCode).toBe(400);
    expect((await put({ capacityBytes: 4e12, thresholdPct: 49 })).statusCode).toBe(400);
    expect((await audit.list({ limit: 10, offset: 0 })).items).toEqual([]);
  });
});

describe('rapport par mail', () => {
  it('ajoute la ligne « Stockage », avec ⚠ au seuil', () => {
    const store = SqliteStorageStore.open(':memory:');
    const now = new Date();
    seedMeasures(store, [], now.getTime());
    store.saveSettings({ capacityBytes: 3.2e12, thresholdPct: 80 }, 'x');
    const forecast = currentForecast(store, now);
    const summary = summarize([], () => [], now, 'weekly');
    const text = plain(reportText(summary, now, 'weekly', forecast));
    const due = dayOfNumber(dayNumber(utcDay(now)) + 97);
    const date = `${due.slice(8, 10)}/${due.slice(5, 7)}/${due.slice(0, 4)}`;
    expect(text).toContain(
      `Stockage : ⚠ 82 % (2,62 To sur 3,20 To) · seuil 80 % · saturation le ${date}`,
    );
    expect(reportText(summary, now, 'weekly')).not.toContain('Stockage');
  });
});

/** Webhook de supervision branché sur 91 jours de mesures (2,62 To). */
function webhookSetup() {
  const store = SqliteStorageStore.open(':memory:');
  const now = new Date();
  seedMeasures(store, [], now.getTime());
  const hooks = SqliteWebhookStore.open(':memory:');
  const bodies: WebhookPayload[] = [];
  const sender = new WebhookSender({
    post: (_url, init) => {
      bodies.push(JSON.parse(init.body) as WebhookPayload);
      return Promise.resolve({ status: 204 });
    },
    logger: { warn: () => undefined },
  });
  const service = new WebhookService({
    store: hooks,
    plans: SqlitePlanStore.open(':memory:'),
    sender,
    tenant: null,
    storage: () => currentForecast(store, now),
    logger: { error: () => undefined },
    now: () => now,
  });
  hooks.save('https://supervision.exemple.invalid/hook', 'un-secret-de-test-assez-long', '');
  const capacity = (capacityBytes: number | null) =>
    store.saveSettings({ capacityBytes, thresholdPct: 80 }, 'x');
  const pass = async () => {
    await service.tick();
    await sender.idle();
  };
  return { hooks, bodies, capacity, pass };
}

describe('webhook au seuil du stockage', () => {
  it('envoie storage.threshold une fois au passage du seuil, et de nouveau après un retour dessous', async () => {
    const { bodies, capacity, pass } = webhookSetup();
    capacity(4e12); // 65 % : sous le seuil
    await pass();
    expect(bodies).toHaveLength(0);
    capacity(3.2e12); // 82 %
    await pass();
    await pass(); // une seule fois
    expect(bodies.map((b) => b.event)).toEqual(['storage.threshold']);
    expect(bodies[0]).toMatchObject({ plan: null, workloads: [], tenant: null });
    expect(plain(bodies[0]!.text)).toContain(
      'Stockage : ⚠ 82 % (2,62 To sur 3,20 To) · seuil 80 %',
    );
    capacity(4e12); // retour sous le seuil
    await pass();
    capacity(3.2e12);
    await pass();
    expect(bodies).toHaveLength(2);
  });

  it('n’envoie rien sans capacité, ni pour un stockage déjà au seuil à l’activation', async () => {
    const { hooks, bodies, capacity, pass } = webhookSetup();
    capacity(null); // pas de seuil
    await pass();
    expect(hooks.cursor().storageAlert).toBeNull();
    capacity(3.2e12); // premier relevé, déjà au seuil : rien d'antérieur n'est envoyé
    await pass();
    await pass();
    expect(bodies).toHaveLength(0);
    expect(hooks.cursor().storageAlert).toBe(true);
  });

  it('repart de « pas encore relevé » à la réactivation du webhook', () => {
    const { hooks } = webhookSetup();
    hooks.markStorage(true);
    hooks.save(null, undefined, '');
    hooks.save('https://supervision.exemple.invalid/hook', 'un-secret-de-test-assez-long', '');
    expect(hooks.cursor().storageAlert).toBeNull();
  });

  it('migre une base du webhook créée avant #659 sans perdre son réglage', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'b365-webhook-')), 'webhook.sqlite');
    openDatabase(path, WEBHOOK_MIGRATIONS.slice(0, 1))
      .prepare(
        "INSERT INTO webhook_settings (id, url, secret, updated_at, last_failure_at, late_plans) VALUES (1, 'https://supervision.exemple.invalid/hook', 'un-secret-de-test-assez-long', '', '', '[]')",
      )
      .run();
    const hooks = SqliteWebhookStore.open(path);
    expect(hooks.settings()).toEqual({
      url: 'https://supervision.exemple.invalid/hook',
      secretSet: true,
    });
    expect(hooks.cursor()).toEqual({ lastFailureAt: '', latePlans: [], storageAlert: null });
    hooks.markStorage(false);
    expect(hooks.cursor().storageAlert).toBe(false);
    hooks.close();
  });
});
