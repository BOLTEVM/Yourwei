import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * Shared-file SQLite helpers.
 *
 * YOURWEI_DB_PATH is one file shared by the domain store, the site store and
 * this package. The domain store owns PRAGMA user_version (and refuses a file
 * whose user_version is ahead of it), so every other component versions its
 * schema in `yourwei_schema_versions` instead, the same table the published
 * site store uses.
 */

export function openSharedSqlite(path: string, busyTimeoutMs = 5000): Database {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new Database(path, { create: true, readwrite: true, strict: true });
  try {
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(busyTimeoutMs))}`);
    if (path !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = NORMAL');
    }
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

/**
 * BEGIN IMMEDIATE ... COMMIT by hand. bun:sqlite's db.transaction() helper keeps
 * prepared BEGIN/COMMIT statements alive past close(), which leaves the file
 * locked on Windows.
 */
export function immediate<T>(db: Database, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    if (db.inTransaction) db.exec('ROLLBACK');
    throw e;
  }
}

/** Applies append-only migrations for one component, tracked in yourwei_schema_versions. */
export function migrateComponent(db: Database, component: string, migrations: readonly string[]): void {
  immediate(db, () => {
    db.exec('CREATE TABLE IF NOT EXISTS yourwei_schema_versions (component TEXT PRIMARY KEY NOT NULL, version INTEGER NOT NULL) WITHOUT ROWID');
    const row = db.query('SELECT version FROM yourwei_schema_versions WHERE component = $c').get({ c: component }) as { version: number } | null;
    const current = row?.version ?? 0;
    if (current > migrations.length) {
      throw new Error(`${component} schema v${current} is newer than this build (v${migrations.length})`);
    }
    for (let v = current; v < migrations.length; v++) db.exec(migrations[v]!);
    if (current !== migrations.length) {
      db.query('INSERT INTO yourwei_schema_versions (component, version) VALUES ($c, $v) ON CONFLICT (component) DO UPDATE SET version = excluded.version')
        .run({ c: component, v: migrations.length });
    }
  });
}
