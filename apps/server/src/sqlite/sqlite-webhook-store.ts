import type { DatabaseSync } from 'node:sqlite';
import type { Migration } from './migrations.js';
import { openDatabase } from './open-database.js';

/** Adresse et secret du webhook de supervision (issue #655). Le secret ne sort jamais par l'API. */
export interface WebhookTarget {
  url: string;
  secret: string;
}

/** Ce que l'API montre du réglage : l'adresse et la présence d'un secret, jamais sa valeur. */
export interface WebhookSettings {
  url: string | null;
  secretSet: boolean;
}

/** État du passage : ce qui a déjà été signalé. */
export interface WebhookCursor {
  /** Fin de la dernière exécution en échec déjà signalée (ou ignorée à l'activation). */
  lastFailureAt: string;
  /** Plans déjà signalés en retard ; `null` : pas encore relevé depuis l'activation. */
  latePlans: string[] | null;
  /** Stockage déjà signalé au seuil (issue #659) ; `null` : pas encore relevé depuis l'activation. */
  storageAlert: boolean | null;
}

export const WEBHOOK_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'webhook-settings',
    // Une seule ligne. Le secret doit être relu pour signer : il est gardé dans cette base 0600.
    sql: `CREATE TABLE webhook_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      url TEXT,
      secret TEXT,
      updated_at TEXT NOT NULL,
      last_failure_at TEXT NOT NULL,
      late_plans TEXT
    );`,
  },
  {
    version: 2,
    name: 'webhook-storage-alert',
    // 1 : stockage au seuil déjà signalé ; 0 : sous le seuil ; NULL : pas encore relevé.
    sql: 'ALTER TABLE webhook_settings ADD COLUMN storage_alert INTEGER;',
  },
];

interface Row {
  url: string | null;
  secret: string | null;
  last_failure_at: string;
  late_plans: string | null;
  storage_alert: number | null;
}

/** Réglage du webhook et curseurs d'envoi dans `webhook.sqlite`. */
export class SqliteWebhookStore {
  private constructor(private readonly db: DatabaseSync) {}

  static open(path: string): SqliteWebhookStore {
    return new SqliteWebhookStore(openDatabase(path, WEBHOOK_MIGRATIONS));
  }

  close(): void {
    this.db.close();
  }

  private row(): Row | undefined {
    return this.db.prepare('SELECT * FROM webhook_settings WHERE id = 1').get() as Row | undefined;
  }

  settings(): WebhookSettings {
    const row = this.row();
    return { url: row?.url ?? null, secretSet: Boolean(row?.secret) };
  }

  /** Adresse et secret, pour l'envoi seulement ; `null` si l'envoi est désactivé. */
  target(): WebhookTarget | null {
    const row = this.row();
    return row?.url && row.secret ? { url: row.url, secret: row.secret } : null;
  }

  /**
   * Enregistre l'adresse ; `secret` absent garde le secret actuel, `url` nulle désactive et efface
   * le secret. À l'activation, les curseurs partent de `now` : rien d'antérieur n'est envoyé.
   */
  save(url: string | null, secret: string | undefined, now: string): void {
    const row = this.row();
    const nextSecret = url === null ? null : (secret ?? row?.secret ?? null);
    if (!row) {
      this.db
        .prepare(
          'INSERT INTO webhook_settings (id, url, secret, updated_at, last_failure_at, late_plans) VALUES (1, ?, ?, ?, ?, NULL)',
        )
        .run(url, nextSecret, now, now);
      return;
    }
    const enabling = row.url === null && url !== null;
    this.db
      .prepare(
        `UPDATE webhook_settings SET url = ?, secret = ?, updated_at = ?,
           last_failure_at = CASE WHEN ? THEN ? ELSE last_failure_at END,
           late_plans = CASE WHEN ? THEN NULL ELSE late_plans END,
           storage_alert = CASE WHEN ? THEN NULL ELSE storage_alert END
         WHERE id = 1`,
      )
      .run(url, nextSecret, now, enabling ? 1 : 0, now, enabling ? 1 : 0, enabling ? 1 : 0);
  }

  cursor(): WebhookCursor {
    const row = this.row();
    const late: unknown = row?.late_plans ? JSON.parse(row.late_plans) : null;
    return {
      lastFailureAt: row?.last_failure_at ?? '',
      latePlans: Array.isArray(late) ? late.filter((id) => typeof id === 'string') : null,
      storageAlert: row?.storage_alert == null ? null : row.storage_alert === 1,
    };
  }

  markStorage(alert: boolean): void {
    this.db
      .prepare('UPDATE webhook_settings SET storage_alert = ? WHERE id = 1')
      .run(alert ? 1 : 0);
  }

  markFailures(finishedAt: string): void {
    this.db.prepare('UPDATE webhook_settings SET last_failure_at = ? WHERE id = 1').run(finishedAt);
  }

  markLate(planIds: readonly string[]): void {
    this.db
      .prepare('UPDATE webhook_settings SET late_plans = ? WHERE id = 1')
      .run(JSON.stringify(planIds));
  }
}

export type OpenedWebhookStore =
  { store: SqliteWebhookStore; error?: undefined } | { store?: undefined; error: Error };

/** Ouvre la base du webhook sans lever : inutilisable, `/api/webhook` répond 503. */
export function tryOpenWebhookStore(path: string): OpenedWebhookStore {
  try {
    return { store: SqliteWebhookStore.open(path) };
  } catch (err) {
    return { error: err instanceof Error ? err : new Error(String(err)) };
  }
}
