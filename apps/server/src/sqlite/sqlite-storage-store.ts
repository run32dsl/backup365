import {
  DEFAULT_STORAGE_SETTINGS,
  MEASURE_RETENTION_DAYS,
  STORAGE_SERVICES,
  dayNumber,
  dayOfNumber,
  type StorageMeasure,
  type StorageSettings,
} from '@backup365/core';
import type { DatabaseSync } from 'node:sqlite';
import type { Migration } from './migrations.js';
import { openDatabase } from './open-database.js';

export const STORAGE_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'storage-measures',
    // Une mesure par jour (issue #659) : des octets, par service et par identifiant de plan.
    // Aucun nom de boîte, de site ni de personne.
    sql: `
      CREATE TABLE storage_measures (
        day TEXT PRIMARY KEY,
        total_bytes INTEGER NOT NULL CHECK (total_bytes >= 0),
        by_service TEXT NOT NULL,
        by_plan TEXT NOT NULL
      );
      CREATE TABLE storage_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        capacity_bytes INTEGER CHECK (capacity_bytes IS NULL OR capacity_bytes > 0),
        threshold_pct INTEGER NOT NULL CHECK (threshold_pct BETWEEN 50 AND 95),
        updated_at TEXT NOT NULL
      );
    `,
  },
];

interface MeasureRow {
  day: string;
  total_bytes: number;
  by_service: string;
  by_plan: string;
}

/** Objet JSON de nombres positifs ; toute autre valeur est ignorée. */
function numbers(json: string): Record<string, number> {
  const parsed: unknown = JSON.parse(json);
  const out: Record<string, number> = {};
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[k] = v;
    }
  }
  return out;
}

/** Mesures et réglages du stockage dans `storage.sqlite`. */
export class SqliteStorageStore {
  private constructor(private readonly db: DatabaseSync) {}

  static open(path: string): SqliteStorageStore {
    return new SqliteStorageStore(openDatabase(path, STORAGE_MIGRATIONS));
  }

  close(): void {
    this.db.close();
  }

  /** Mesures conservées, de la plus ancienne à la plus récente. */
  measures(): StorageMeasure[] {
    const rows = this.db
      .prepare('SELECT * FROM storage_measures ORDER BY day')
      .all() as unknown as MeasureRow[];
    return rows.map((r) => {
      const services = numbers(r.by_service);
      return {
        day: r.day,
        totalBytes: r.total_bytes,
        byService: Object.fromEntries(
          STORAGE_SERVICES.map((s) => [s, services[s] ?? 0]),
        ) as StorageMeasure['byService'],
        byPlan: numbers(r.by_plan),
      };
    });
  }

  latestDay(): string | null {
    const row = this.db.prepare('SELECT MAX(day) AS day FROM storage_measures').get() as {
      day: string | null;
    };
    return row.day;
  }

  /** Enregistre la mesure du jour (la remplace si elle existe) et oublie celles de plus de 91 jours. */
  saveMeasure(m: StorageMeasure): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO storage_measures (day, total_bytes, by_service, by_plan) VALUES (?, ?, ?, ?)',
      )
      .run(m.day, m.totalBytes, JSON.stringify(m.byService), JSON.stringify(m.byPlan));
    const oldest = dayOfNumber(dayNumber(m.day) - (MEASURE_RETENTION_DAYS - 1));
    this.db.prepare('DELETE FROM storage_measures WHERE day < ?').run(oldest);
  }

  settings(): StorageSettings {
    const row = this.db
      .prepare('SELECT capacity_bytes, threshold_pct FROM storage_settings WHERE id = 1')
      .get() as { capacity_bytes: number | null; threshold_pct: number } | undefined;
    if (!row) return { ...DEFAULT_STORAGE_SETTINGS };
    return { capacityBytes: row.capacity_bytes, thresholdPct: row.threshold_pct };
  }

  saveSettings(settings: StorageSettings, at: string): void {
    this.db
      .prepare(
        `INSERT INTO storage_settings (id, capacity_bytes, threshold_pct, updated_at) VALUES (1, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET capacity_bytes = excluded.capacity_bytes,
           threshold_pct = excluded.threshold_pct, updated_at = excluded.updated_at`,
      )
      .run(settings.capacityBytes, settings.thresholdPct, at);
  }
}

export type OpenedStorageStore =
  { store: SqliteStorageStore; error?: undefined } | { store?: undefined; error: Error };

/** Ouvre la base du stockage sans lever : inutilisable, `/api/storage` répond 503. */
export function tryOpenStorageStore(path: string): OpenedStorageStore {
  try {
    return { store: SqliteStorageStore.open(path) };
  } catch (err) {
    return { error: err instanceof Error ? err : new Error(String(err)) };
  }
}
