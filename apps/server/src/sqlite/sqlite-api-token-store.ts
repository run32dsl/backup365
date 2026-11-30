import type { DatabaseSync } from 'node:sqlite';
import type { Migration } from './migrations.js';
import { openDatabase } from './open-database.js';

/** Jeton d'API tel que la console le montre : jamais sa valeur ni son empreinte (issue #657). */
export interface ApiTokenInfo {
  id: string;
  name: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

export const API_TOKEN_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'api-tokens',
    // Seule l'empreinte SHA-256 du jeton est gardée : la valeur n'est affichée qu'à la création.
    sql: `CREATE TABLE api_tokens (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      last_used_at TEXT
    );`,
  },
];

interface Row {
  id: string;
  name: string;
  created_by: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
}

const COLUMNS = 'id, name, created_by, created_at, expires_at, revoked_at, last_used_at';

function infoOf(row: Row): ApiTokenInfo {
  return {
    id: row.id,
    name: row.name,
    createdBy: row.created_by,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
  };
}

/** Jetons d'API dans `api-tokens.sqlite`. */
export class SqliteApiTokenStore {
  private constructor(private readonly db: DatabaseSync) {}

  static open(path: string): SqliteApiTokenStore {
    return new SqliteApiTokenStore(openDatabase(path, API_TOKEN_MIGRATIONS));
  }

  close(): void {
    this.db.close();
  }

  insert(token: Omit<ApiTokenInfo, 'revokedAt' | 'lastUsedAt'> & { hash: string }): void {
    this.db
      .prepare(
        'INSERT INTO api_tokens (id, name, hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(token.id, token.name, token.hash, token.createdBy, token.createdAt, token.expiresAt);
  }

  /** Du plus récent au plus ancien. */
  list(): ApiTokenInfo[] {
    const rows = this.db
      .prepare(`SELECT ${COLUMNS} FROM api_tokens ORDER BY created_at DESC, id`)
      .all() as unknown as Row[];
    return rows.map(infoOf);
  }

  get(id: string): ApiTokenInfo | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM api_tokens WHERE id = ?`).get(id) as
      Row | undefined;
    return row ? infoOf(row) : null;
  }

  byHash(hash: string): ApiTokenInfo | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM api_tokens WHERE hash = ?`).get(hash) as
      Row | undefined;
    return row ? infoOf(row) : null;
  }

  /** Empreinte enregistrée (tests : le jeton n'est jamais stocké en clair). */
  hashOf(id: string): string | null {
    const row = this.db.prepare('SELECT hash FROM api_tokens WHERE id = ?').get(id) as
      { hash: string } | undefined;
    return row?.hash ?? null;
  }

  /** Vrai si le jeton était actif et vient d'être révoqué. */
  revoke(id: string, at: string): boolean {
    const res = this.db
      .prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(at, id);
    return res.changes > 0;
  }

  markUsed(id: string, at: string): void {
    this.db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(at, id);
  }
}

export type OpenedApiTokenStore =
  { store: SqliteApiTokenStore; error?: undefined } | { store?: undefined; error: Error };

/** Ouvre la base des jetons sans lever : inutilisable, les jetons sont refusés (503). */
export function tryOpenApiTokenStore(path: string): OpenedApiTokenStore {
  try {
    return { store: SqliteApiTokenStore.open(path) };
  } catch (err) {
    return { error: err instanceof Error ? err : new Error(String(err)) };
  }
}
