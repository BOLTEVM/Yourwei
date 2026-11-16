import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * Media metadata on bun:sqlite, sharing the YOURWEI_DB_PATH file with the
 * domain store and others.
 *
 * Because the file is shared, this store must NOT use PRAGMA user_version (the
 * domain store owns it and refuses to open a file whose version is newer than
 * its own). The media schema version lives in its own `media_schema` row.
 * Same Windows-safe pattern as sqlite_domain_store.ts: WAL + busy_timeout,
 * BEGIN IMMEDIATE by hand (bun's db.transaction() helper keeps statements
 * alive past close()), every statement finalized on close.
 */

export interface MediaRow {
  storeId: string;
  id: string;
  ext: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  alt: string;
  filename: string;
  uploadedBy: string;
  createdAt: number;
}

interface DbRow {
  store_id: string; id: string; ext: string; mime: string; bytes: number;
  width: number | null; height: number | null; alt: string; filename: string;
  uploaded_by: string; created_at: number;
}

const MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS media (
     store_id    TEXT NOT NULL,
     id          TEXT NOT NULL,
     ext         TEXT NOT NULL,
     mime        TEXT NOT NULL,
     bytes       INTEGER NOT NULL CHECK (bytes > 0),
     width       INTEGER,
     height      INTEGER,
     alt         TEXT NOT NULL,
     filename    TEXT NOT NULL,
     uploaded_by TEXT NOT NULL,
     created_at  INTEGER NOT NULL,
     PRIMARY KEY (store_id, id)
   ) WITHOUT ROWID;`,
];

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

function toRow(r: DbRow): MediaRow {
  return {
    storeId: r.store_id, id: r.id, ext: r.ext, mime: r.mime, bytes: r.bytes,
    width: r.width, height: r.height, alt: r.alt, filename: r.filename,
    uploadedBy: r.uploaded_by, createdAt: r.created_at,
  };
}

const COLS = 'store_id, id, ext, mime, bytes, width, height, alt, filename, uploaded_by, created_at';

export class SqliteMediaStore {
  readonly db: Database;
  private readonly stmts: {
    get: ReturnType<Database['query']>;
    insert: ReturnType<Database['query']>;
    del: ReturnType<Database['query']>;
    list: ReturnType<Database['query']>;
    usage: ReturnType<Database['query']>;
  };
  private closed = false;

  constructor(path: string, opts: { busyTimeoutMs?: number } = {}) {
    if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
    this.db = new Database(path, { create: true, readwrite: true, strict: true });
    try {
      this.db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(opts.busyTimeoutMs ?? 5000))}`);
      this.db.exec('PRAGMA journal_mode = WAL');
      this.db.exec('PRAGMA synchronous = NORMAL');
      immediate(this.db, () => {
        this.db.exec('CREATE TABLE IF NOT EXISTS media_schema (component TEXT PRIMARY KEY NOT NULL, version INTEGER NOT NULL)');
        const row = this.db.query("SELECT version FROM media_schema WHERE component = 'media'").get() as { version: number } | null;
        const current = row?.version ?? 0;
        if (current > MIGRATIONS.length) throw new Error(`media schema v${current} is newer than this build (v${MIGRATIONS.length})`);
        for (let v = current; v < MIGRATIONS.length; v++) this.db.exec(MIGRATIONS[v]!);
        this.db.query("INSERT INTO media_schema (component, version) VALUES ('media', $v) ON CONFLICT (component) DO UPDATE SET version = excluded.version")
          .run({ v: MIGRATIONS.length });
      });
    } catch (e) {
      this.db.close();
      throw e;
    }
    this.stmts = {
      get: this.db.query(`SELECT ${COLS} FROM media WHERE store_id = $store_id AND id = $id`),
      insert: this.db.query(`INSERT INTO media (${COLS}) VALUES ($store_id, $id, $ext, $mime, $bytes, $width, $height, $alt, $filename, $uploaded_by, $created_at)`),
      del: this.db.query('DELETE FROM media WHERE store_id = $store_id AND id = $id'),
      list: this.db.query(`SELECT ${COLS} FROM media WHERE store_id = $store_id ORDER BY created_at DESC, id`),
      usage: this.db.query('SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM media WHERE store_id = $store_id'),
    };
  }

  get(storeId: string, id: string): MediaRow | null {
    const r = this.stmts.get.get({ store_id: storeId, id }) as DbRow | null;
    return r ? toRow(r) : null;
  }

  list(storeId: string): MediaRow[] {
    return (this.stmts.list.all({ store_id: storeId }) as DbRow[]).map(toRow);
  }

  usage(storeId: string): { count: number; bytes: number } {
    return this.stmts.usage.get({ store_id: storeId }) as { count: number; bytes: number };
  }

  /**
   * Inserts unless the same content already exists for the store (returns the
   * existing row then). `check` runs inside the write transaction, after the
   * dedupe lookup, so quota checks are not racy across processes.
   */
  insertIfAbsent(row: MediaRow, check: (usage: { count: number; bytes: number }) => void): { row: MediaRow; created: boolean } {
    return immediate(this.db, () => {
      const existing = this.get(row.storeId, row.id);
      if (existing) return { row: existing, created: false };
      check(this.usage(row.storeId));
      this.stmts.insert.run({
        store_id: row.storeId, id: row.id, ext: row.ext, mime: row.mime, bytes: row.bytes,
        width: row.width, height: row.height, alt: row.alt, filename: row.filename,
        uploaded_by: row.uploadedBy, created_at: row.createdAt,
      });
      return { row, created: true };
    });
  }

  delete(storeId: string, id: string): boolean {
    return this.stmts.del.run({ store_id: storeId, id }).changes > 0;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const s of Object.values(this.stmts)) s.finalize();
    this.db.close();
  }
}
