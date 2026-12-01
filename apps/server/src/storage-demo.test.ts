import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { SqliteAuditLog } from './sqlite/sqlite-audit-log.js';
import { SqlitePlanStore } from './sqlite/sqlite-plan-store.js';
import { SqliteStorageStore } from './sqlite/sqlite-storage-store.js';
import { seedDemoStorage } from './storage-demo.js';
import { sessionFor, testAuth, withHeaders } from './test-support.js';

const GO = 1e9;

/**
 * Démo (#700) : les mesures fictives sont semées au démarrage, « Messagerie Direction » est créé
 * ensuite par le serveur des captures. Le tableau « Par plan de protection » doit le nommer.
 */
function setup(demo: boolean) {
  const { auth } = testAuth();
  const audit = SqliteAuditLog.open(':memory:');
  const plans = SqlitePlanStore.open(':memory:');
  const storageStore = SqliteStorageStore.open(':memory:');
  const app = withHeaders(
    buildApp({ version: '1', auth, audit, plans, storageStore, demo }),
    sessionFor(auth, 'root', 'admin').headers,
  );
  const create = (name: string) =>
    plans.create({
      name,
      scope: 'all',
      selection: [],
      dataTypes: ['mail'],
      rpoHours: 12,
      rtoHours: null,
      retentionDays: 30,
      gdprJustification: 'Démonstration.',
    });
  seedDemoStorage(
    storageStore,
    [create('Boîtes mail, quotidien'), create('Boîte direction, quotidien')],
    Date.now(),
  );
  create('Messagerie Direction');
  create('Plan sans volume de démo');
  const read = async () => {
    const res = await app.inject({ method: 'GET', url: '/api/storage' });
    expect(res.statusCode).toBe(200);
    return res.json<{
      forecast: { usedBytes: number };
      services: { service: string; bytes: number }[];
      plans: { name: string | null; bytes: number | null; change30: number | null }[];
    }>();
  };
  return { read };
}

describe('Stockage de démo, plans créés après les mesures', () => {
  it('donne son volume à « Messagerie Direction » ; sommes égales au total', async () => {
    const { read } = setup(true);
    await read();
    const body = await read(); // une seconde lecture ne compte rien deux fois
    expect(body.plans.map((p) => [p.name, p.bytes, p.change30])).toEqual([
      ['Boîte direction, quotidien', 400 * GO, 20 * GO],
      ['Boîtes mail, quotidien', 450 * GO, 25 * GO],
      ['Messagerie Direction', 250 * GO, 15 * GO],
      ['Plan sans volume de démo', null, null],
      [null, 2.62e12 - 1.1e12, 120 * GO],
    ]);
    // « Messagerie » = les trois plans de messagerie ; total des plans = total des services.
    expect(body.services[0]).toMatchObject({ service: 'mail', bytes: 1.1e12 });
    const sum = body.plans.reduce((a, p) => a + (p.bytes ?? 0), 0);
    expect(sum).toBe(body.forecast.usedBytes);
    expect(body.services.reduce((a, s) => a + s.bytes, 0)).toBe(body.forecast.usedBytes);
  });

  it('hors démo, un plan sans mesure garde sa ligne, « non mesuré », sans rien ôter aux autres', async () => {
    const body = await setup(false).read();
    expect(body.plans.map((p) => [p.name, p.bytes])).toEqual([
      ['Boîte direction, quotidien', 400 * GO],
      ['Boîtes mail, quotidien', 450 * GO],
      ['Messagerie Direction', null],
      ['Plan sans volume de démo', null],
      [null, 2.62e12 - 850 * GO],
    ]);
  });
});
