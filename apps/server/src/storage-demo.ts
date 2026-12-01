import {
  MEASURE_RETENTION_DAYS,
  dayNumber,
  dayOfNumber,
  utcDay,
  type StorageService,
} from '@backup365/core';
import type { SqliteStorageStore } from './sqlite/sqlite-storage-store.js';

const GO = 1e9;

/** Volumes du jour et croissance sur les 30 derniers jours, en Go (maquette de #659). */
const SERVICES: Record<StorageService, { end: number; per30: number }> = {
  mail: { end: 1100, per30: 60 },
  onedrive: { end: 940, per30: 90 },
  sharepoint: { end: 540, per30: 25 },
  other: { end: 40, per30: 5 },
};

/**
 * Les plans de la démo, par nom : ceux de demo.ts et « Messagerie Direction », que le serveur des
 * captures crée après les mesures (e2e/demo-server.mjs). Les trois plans de messagerie font la
 * « Messagerie » ; le reste est « Autres données ».
 */
const PLANS: Record<string, { end: number; per30: number }> = {
  'Boîtes mail, quotidien': { end: 450, per30: 25 },
  'Boîte direction, quotidien': { end: 400, per30: 20 },
  'Messagerie Direction': { end: 250, per30: 15 },
  'OneDrive et SharePoint Services': { end: 1480, per30: 115 },
};

/**
 * Avant les 30 derniers jours, la croissance est plus lente (4,65 Go/jour au lieu de 6) : la
 * tendance sur 90 jours donne alors 5 Go/jour, comme la maquette.
 */
const EARLIER_RATIO = 4.65 / 6;

/** Valeur en octets `ago` jours avant aujourd'hui. */
function valueAt(end: number, per30: number, ago: number): number {
  const rate = per30 / 30;
  const recent = Math.min(ago, 30);
  const earlier = Math.max(0, ago - 30);
  return Math.round((end - rate * recent - rate * EARLIER_RATIO * earlier) * GO);
}

/**
 * Démo : 91 jours de mesures fictives (2,62 To aujourd'hui, +6 Go/jour) et une capacité de 4 To,
 * seuil 80 %. Rien n'est réécrit si des mesures existent déjà.
 */
export function seedDemoStorage(
  store: SqliteStorageStore,
  plans: readonly { id: string; name: string }[],
  now: number,
): void {
  if (store.latestDay() !== null) return;
  const today = dayNumber(utcDay(new Date(now)));
  for (let ago = MEASURE_RETENTION_DAYS - 1; ago >= 0; ago--) {
    const byService = Object.fromEntries(
      Object.entries(SERVICES).map(([s, v]) => [s, valueAt(v.end, v.per30, ago)]),
    ) as Record<StorageService, number>;
    store.saveMeasure({
      day: dayOfNumber(today - ago),
      totalBytes: Object.values(byService).reduce((a, b) => a + b, 0),
      byService,
      byPlan: {},
    });
  }
  placeDemoPlans(store, plans);
  store.saveSettings({ capacityBytes: 4e12, thresholdPct: 80 }, new Date(now).toISOString());
}

/**
 * Démo : donne leur volume fictif, sur toutes les mesures, aux plans de la démo qui n'en ont pas
 * encore (un plan créé après les mesures). Un nom déjà mesuré n'est pas compté deux fois.
 */
export function placeDemoPlans(
  store: SqliteStorageStore,
  plans: readonly { id: string; name: string }[],
): void {
  const measures = store.measures();
  const last = measures.at(-1);
  if (!last) return;
  const measured = new Set(plans.filter((p) => last.byPlan[p.id] !== undefined).map((p) => p.name));
  const missing = plans.filter((p) => {
    if (!PLANS[p.name] || measured.has(p.name)) return false;
    measured.add(p.name);
    return true;
  });
  if (missing.length === 0) return;
  const lastDay = dayNumber(last.day);
  for (const m of measures) {
    const ago = lastDay - dayNumber(m.day);
    for (const p of missing) {
      const v = PLANS[p.name]!;
      m.byPlan[p.id] = valueAt(v.end, v.per30, ago);
    }
    store.saveMeasure(m);
  }
}
