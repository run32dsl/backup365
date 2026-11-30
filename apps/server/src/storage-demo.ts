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

/** Les trois plans de la démo (voir demo.ts), par nom ; le reste est « Autres données ». */
const PLANS: Record<string, { end: number; per30: number }> = {
  'Boîtes mail, quotidien': { end: 700, per30: 40 },
  'Boîte direction, quotidien': { end: 400, per30: 20 },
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
    const byPlan: Record<string, number> = {};
    for (const plan of plans) {
      const p = PLANS[plan.name];
      if (p) byPlan[plan.id] = valueAt(p.end, p.per30, ago);
    }
    store.saveMeasure({
      day: dayOfNumber(today - ago),
      totalBytes: Object.values(byService).reduce((a, b) => a + b, 0),
      byService,
      byPlan,
    });
  }
  store.saveSettings({ capacityBytes: 4e12, thresholdPct: 80 }, new Date(now).toISOString());
}
