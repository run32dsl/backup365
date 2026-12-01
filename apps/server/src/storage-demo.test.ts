import { utcDay } from '@backup365/core';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { seedDemo } from './demo.js';
import { SqliteAuditLog } from './sqlite/sqlite-audit-log.js';
import { SqlitePlanStore } from './sqlite/sqlite-plan-store.js';
import { SqliteStorageStore } from './sqlite/sqlite-storage-store.js';
import { seedDemoStorage } from './storage-demo.js';
import { sessionFor, testAuth, withHeaders } from './test-support.js';

const NOW = Date.UTC(2026, 11, 1, 15, 26);

/**
 * Démo (#724) : les mesures découlent des plans et des exécutions semés ; « Messagerie Direction »
 * est créé ensuite, comme par le serveur des captures (e2e/demo-server.mjs).
 */
async function setup() {
  const { auth } = testAuth();
  const audit = SqliteAuditLog.open(':memory:');
  const plans = SqlitePlanStore.open(':memory:');
  const storageStore = SqliteStorageStore.open(':memory:');
  await seedDemo(auth, undefined, NOW, plans);
  seedDemoStorage(storageStore, plans, NOW);
  const late = plans.create({
    name: 'Messagerie Direction',
    scope: 'all',
    selection: [],
    dataTypes: ['mail'],
    rpoHours: 24,
    rtoHours: null,
    retentionDays: 30,
    gdprJustification: 'Démonstration.',
  });
  const run = plans.startRun(late.id, 'boite', new Date(NOW + 60_000).toISOString());
  plans.finishRun(run!, 'success', new Date(NOW + 60_000).toISOString(), undefined, {
    itemsSaved: 0,
  });
  const app = withHeaders(
    buildApp({ version: '1', auth, audit, plans, storageStore, demo: true }),
    sessionFor(auth, 'root', 'admin').headers,
  );
  const res = await app.inject({ method: 'GET', url: '/api/storage' });
  expect(res.statusCode).toBe(200);
  const body = res.json<{
    forecast: { usedBytes: number };
    measures: { day: string; totalBytes: number }[];
    changeSince: string | null;
    services: { service: string; bytes: number; change30: number | null }[];
    plans: {
      planId: string | null;
      name: string | null;
      bytes: number | null;
      change30: number | null;
    }[];
  }>();
  const runs = plans.list().flatMap((p) => plans.listRuns(p.id, 1000));
  return { body, plans, runs };
}

describe('Stockage de démo, tiré des exécutions', () => {
  it('ne mesure rien avant la première exécution et laisse « non mesuré » un plan créé après', async () => {
    const { body, runs } = await setup();
    const firstRun = runs.map((r) => r.startedAt).sort()[0]!;
    expect(body.measures[0]!.day).toBe(utcDay(new Date(firstRun)));
    expect(body.measures.at(-1)!.day).toBe(utcDay(new Date(NOW)));
    const late = body.plans.find((p) => p.name === 'Messagerie Direction');
    expect(late).toMatchObject({ bytes: null, change30: null });
    // Moins de 30 jours de mesures : variation depuis la première, chaque ligne mesurée (#726).
    expect(body.changeSince).toBe(body.measures[0]!.day);
    const growth = body.measures.at(-1)!.totalBytes - body.measures[0]!.totalBytes;
    expect(growth).toBeGreaterThan(0);
    const measured = body.plans.filter((p) => p.bytes !== null);
    expect(measured.every((p) => p.change30 !== null)).toBe(true);
    expect(measured.reduce((a, p) => a + p.change30!, 0)).toBe(growth);
    expect(body.services.reduce((a, s) => a + s.change30!, 0)).toBe(growth);
  });

  it('donne à chaque plan le volume de ses copies, sans dépasser exécutions × taille source', async () => {
    const { body, plans, runs } = await setup();
    for (const plan of plans.list().filter((p) => p.name !== 'Messagerie Direction')) {
      const copies = runs.filter((r) => r.planId === plan.id && r.sourceBytes !== null);
      // Taille source actuelle de chaque source : la plus récente.
      const latest = new Map<string, number>();
      for (const r of [...copies].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
        latest.set(r.itemId, r.sourceBytes!);
      }
      const source = [...latest.values()].reduce((a, b) => a + b, 0);
      const bytes = body.plans.find((p) => p.planId === plan.id)!.bytes!;
      expect(bytes).toBeGreaterThanOrEqual(source);
      expect(bytes).toBeLessThanOrEqual(copies.reduce((a, r) => a + r.sourceBytes!, 0));
    }
    // « Boîtes mail, quotidien » : sa boîte de 3,45 Go, pas 450 Go.
    const mail = body.plans.find((p) => p.name === 'Boîtes mail, quotidien')!;
    expect(mail.bytes).toBe(3_448_000_000);
    // Rien hors des plans ; services, plans et total concordent.
    const sum = body.plans.reduce((a, p) => a + (p.bytes ?? 0), 0);
    expect(sum).toBe(body.forecast.usedBytes);
    expect(body.plans.at(-1)).toMatchObject({ name: null, bytes: 0 });
    expect(body.services.reduce((a, s) => a + s.bytes, 0)).toBe(body.forecast.usedBytes);
  });

  it('ne réécrit rien si des mesures existent déjà', async () => {
    const { plans } = await setup();
    const store = SqliteStorageStore.open(':memory:');
    store.saveMeasure({
      day: '2026-11-30',
      totalBytes: 1,
      byService: { mail: 1, onedrive: 0, sharepoint: 0, other: 0 },
      byPlan: {},
    });
    seedDemoStorage(store, plans, NOW);
    expect(store.measures()).toHaveLength(1);
  });

  it('sans exécution copiée, n’écrit ni mesure ni réglage', () => {
    const plans = SqlitePlanStore.open(':memory:');
    const store = SqliteStorageStore.open(':memory:');
    store.saveSettings({ capacityBytes: 1e12, thresholdPct: 90 }, 'x');
    seedDemoStorage(store, plans, NOW);
    expect(store.measures()).toEqual([]);
    expect(store.settings()).toEqual({ capacityBytes: 1e12, thresholdPct: 90 });
  });

  it('garde la plus grande copie d’une source dont la taille baisse ensuite', () => {
    const plans = SqlitePlanStore.open(':memory:');
    const store = SqliteStorageStore.open(':memory:');
    const plan = plans.create({
      name: 'Boîte',
      scope: 'all',
      selection: [],
      dataTypes: ['mail'],
      rpoHours: 24,
      rtoHours: null,
      retentionDays: 30,
      gdprJustification: 'Démonstration.',
    });
    const copy = (daysAgo: number, sourceBytes: number) => {
      const at = new Date(NOW - daysAgo * 86_400_000).toISOString();
      plans.finishRun(plans.startRun(plan.id, 'boite', at)!, 'success', at, undefined, {
        sourceBytes,
      });
    };
    copy(2, 100);
    copy(1, 80);
    copy(0, 130);
    seedDemoStorage(store, plans, NOW);
    expect(
      store.measures().map((m) => [m.totalBytes, m.byService.mail, m.byPlan[plan.id]]),
    ).toEqual([
      [100, 100, 100],
      [100, 100, 100],
      [130, 130, 130],
    ]);
  });
});
