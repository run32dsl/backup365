import {
  dayNumber,
  dayOfNumber,
  utcDay,
  type StorageMeasure,
  type StorageService,
} from '@backup365/core';
import { DEMO_SITES } from './demo.js';
import type { SqlitePlanStore } from './sqlite/sqlite-plan-store.js';
import type { SqliteStorageStore } from './sqlite/sqlite-storage-store.js';

/** Capacité de la démo : 25 Go, seuil 80 %, pour les 15,7 Go que ses exécutions ont copiés. */
const DEMO_CAPACITY_BYTES = 25e9;

/** Exécutions relues par plan : bien plus que la démo n'en compte. */
const RUNS_PER_PLAN = 1000;

const SITE_IDS = new Set<string>(DEMO_SITES.map((s) => s.id));

/** Service d'une source d'un plan : un site va à SharePoint, une boîte au premier type du plan. */
function serviceOf(dataTypes: readonly string[], itemId: string): StorageService {
  if (dataTypes.includes('sharepoint') && SITE_IDS.has(itemId)) return 'sharepoint';
  if (dataTypes.includes('onedrive')) return 'onedrive';
  return dataTypes.includes('mail') ? 'mail' : 'other';
}

/**
 * Démo (#724) : une mesure par jour, du jour de la première exécution réussie de la démo à
 * aujourd'hui, tirée des exécutions comme le fait la mesure réelle (`measureOf`). Une source
 * occupe la taille de sa première copie, plus chaque hausse de sa taille source ensuite : ce qui
 * a été supprimé de la source reste dans les sauvegardes. Un plan sans exécution mesurée (créé
 * après) n'a pas de volume : « non mesuré ». Capacité 25 Go, seuil 80 %. Rien n'est réécrit si
 * des mesures existent déjà.
 */
export function seedDemoStorage(
  store: SqliteStorageStore,
  plans: SqlitePlanStore | undefined,
  now: number,
): void {
  if (store.latestDay() !== null || !plans) return;
  // Octets ajoutés par chaque exécution réussie : jour, plan et service.
  const added: { day: number; planId: string; service: StorageService; bytes: number }[] = [];
  for (const plan of plans.list()) {
    const runs = plans
      .listRuns(plan.id, RUNS_PER_PLAN)
      .filter((r) => r.status === 'success' && r.finishedAt !== null && r.sourceBytes !== null)
      .sort((a, b) => a.finishedAt!.localeCompare(b.finishedAt!));
    const previous = new Map<string, number>();
    for (const run of runs) {
      const before = previous.get(run.itemId) ?? 0;
      previous.set(run.itemId, Math.max(before, run.sourceBytes!));
      added.push({
        day: dayNumber(utcDay(new Date(run.finishedAt!))),
        planId: plan.id,
        service: serviceOf(plan.dataTypes, run.itemId),
        bytes: Math.max(0, run.sourceBytes! - before),
      });
    }
  }
  // Rien de copié : ni mesure, ni réglage (ceux de l'administrateur restent).
  if (added.length === 0) return;
  const today = dayNumber(utcDay(new Date(now)));
  const first = Math.min(...added.map((a) => a.day));
  const measure: StorageMeasure = {
    day: '',
    totalBytes: 0,
    byService: { mail: 0, onedrive: 0, sharepoint: 0, other: 0 },
    byPlan: {},
  };
  for (let day = first; day <= today; day++) {
    for (const a of added.filter((x) => x.day === day)) {
      measure.totalBytes += a.bytes;
      measure.byService[a.service] += a.bytes;
      measure.byPlan[a.planId] = (measure.byPlan[a.planId] ?? 0) + a.bytes;
    }
    store.saveMeasure({
      ...measure,
      day: dayOfNumber(day),
      byService: { ...measure.byService },
      byPlan: { ...measure.byPlan },
    });
  }
  store.saveSettings(
    { capacityBytes: DEMO_CAPACITY_BYTES, thresholdPct: 80 },
    new Date(now).toISOString(),
  );
}
