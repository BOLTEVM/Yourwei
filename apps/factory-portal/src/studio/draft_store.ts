import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { SiteManifest } from '@yourwei/site-builder';

/**
 * Studio drafts: one whole-site SiteManifest per store plus a revision that
 * only ever goes up. Saves name the revision they were based on; a stale base
 * is refused (optimistic concurrency, HTTP 409 in the studio API).
 *
 * Lives in the shared YOURWEI_DB_PATH file. The domain store owns
 * PRAGMA user_version there, so the schema version is tracked in
 * yourwei_schema_versions under component 'studio_drafts'.
 */

export interface DraftRecord {
  storeId: string;
  draft: SiteManifest;
  revision: number;
  templateId: string | null;
  createdAt: number;
  createdBy: string;
  updatedAt: number;
  updatedBy: string;
}

export type DraftSaveResult =
  | { ok: true; revision: number; updatedAt: number }
  | { ok: false; revision: number; draft: SiteManifest };

export interface DraftSummary {
  storeId: string;
  storeName: string;
  revision: number;
  updatedAt: number;
}

export interface SqliteDraftStoreOptions {
  /** How long a writer waits on a locked database before SQLITE_BUSY. Default 5000ms. */
  busyTimeoutMs?: number;
  /** Largest serialized draft accepted, in bytes. Default 4 MiB (same as published sites). */
  maxDraftBytes?: number;
  now?: () => number;
}

export class DraftTooLargeError extends Error {
  constructor(limit: number) {
    super(`Draft exceeds ${limit} bytes`);
    this.name = 'DraftTooLargeError';
  }
}

const COMPONENT = 'studio_drafts';
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS studio_drafts (
     store_id    TEXT    PRIMARY KEY NOT NULL,
     store_name  TEXT    NOT NULL,
     template_id TEXT,
     revision    INTEGER NOT NULL CHECK (revision > 0),
     draft       TEXT    NOT NULL CHECK (json_valid(draft)),
     created_at  INTEGER NOT NULL,
     created_by  TEXT    NOT NULL,
     updated_at  INTEGER NOT NULL,
     updated_by  TEXT    NOT NULL
   ) WITHOUT ROWID;`,
];
export const STUDIO_DRAFTS_SCHEMA_VERSION = MIGRATIONS.length;

/** Hand-written BEGIN IMMEDIATE/COMMIT: db.transaction() keeps statements alive past close() on Windows. */
function immediate<T>(db: Database, fn: () => T): T {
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

function migrate(db: Database): void {
  immediate(db, () => {
    db.exec('CREATE TABLE IF NOT EXISTS yourwei_schema_versions (component TEXT PRIMARY KEY NOT NULL, version INTEGER NOT NULL) WITHOUT ROWID');
    const row = db.query('SELECT version FROM yourwei_schema_versions WHERE component = $c').get({ c: COMPONENT }) as { version: number } | null;
    const current = row?.version ?? 0;
    if (current > MIGRATIONS.length) {
      throw new Error(`${COMPONENT} schema v${current} is newer than this build (v${MIGRATIONS.length})`);
    }
    for (let v = current; v < MIGRATIONS.length; v++) db.exec(MIGRATIONS[v]!);
    if (current !== MIGRATIONS.length) {
      db.query('INSERT INTO yourwei_schema_versions (component, version) VALUES ($c, $v) ON CONFLICT (component) DO UPDATE SET version = excluded.version')
        .run({ c: COMPONENT, v: MIGRATIONS.length });
    }
  });
}

interface DraftRow {
  store_id: string;
  store_name: string;
  template_id: string | null;
  revision: number;
  draft: string;
  created_at: number;
  created_by: string;
  updated_at: number;
  updated_by: string;
}

export class SqliteDraftStore {
  readonly db: Database;
  private readonly stmts: {
    get: ReturnType<Database['query']>;
    revision: ReturnType<Database['query']>;
    insert: ReturnType<Database['query']>;
    update: ReturnType<Database['query']>;
    list: ReturnType<Database['query']>;
  };
  private readonly maxBytes: number;
  private readonly now: () => number;
  private closed = false;

  /** @param path a file path or ':memory:' (the shared YOURWEI_DB_PATH in production) */
  constructor(path: string, opts: SqliteDraftStoreOptions = {}) {
    this.maxBytes = Math.max(1024, Math.floor(opts.maxDraftBytes ?? 4 * 1024 * 1024));
    this.now = opts.now ?? Date.now;
    if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
    this.db = new Database(path, { create: true, readwrite: true, strict: true });
    try {
      this.db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(opts.busyTimeoutMs ?? 5000))}`);
      this.db.exec('PRAGMA journal_mode = WAL');
      this.db.exec('PRAGMA synchronous = NORMAL');
      migrate(this.db);
    } catch (e) {
      this.db.close();
      throw e;
    }
    const cols = 'store_id, store_name, template_id, revision, draft, created_at, created_by, updated_at, updated_by';
    this.stmts = {
      get: this.db.query(`SELECT ${cols} FROM studio_drafts WHERE store_id = $store_id`),
      revision: this.db.query('SELECT revision, draft FROM studio_drafts WHERE store_id = $store_id'),
      insert: this.db.query(`INSERT INTO studio_drafts (${cols})
        VALUES ($store_id, $store_name, $template_id, 1, $draft, $now, $by, $now, $by)
        ON CONFLICT (store_id) DO NOTHING`),
      update: this.db.query(`UPDATE studio_drafts SET store_name = $store_name, revision = revision + 1, draft = $draft,
        updated_at = $now, updated_by = $by WHERE store_id = $store_id`),
      list: this.db.query('SELECT store_id, store_name, revision, updated_at FROM studio_drafts ORDER BY store_id'),
    };
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('SqliteDraftStore is closed');
  }

  private serialize(draft: SiteManifest): string {
    const json = JSON.stringify(draft);
    if (Buffer.byteLength(json, 'utf8') > this.maxBytes) throw new DraftTooLargeError(this.maxBytes);
    return json;
  }

  /** Inserts revision 1. Returns false (and changes nothing) if the store already has a draft. */
  create(draft: SiteManifest, by: string, templateId: string | null = null): boolean {
    this.assertOpen();
    const json = this.serialize(draft);
    return this.stmts.insert.run({
      store_id: draft.storeId, store_name: draft.storeName, template_id: templateId, draft: json, now: this.now(), by,
    }).changes === 1;
  }

  get(storeId: string): DraftRecord | undefined {
    this.assertOpen();
    const r = this.stmts.get.get({ store_id: storeId }) as DraftRow | null;
    if (!r) return undefined;
    return {
      storeId: r.store_id,
      draft: JSON.parse(r.draft) as SiteManifest,
      revision: r.revision,
      templateId: r.template_id,
      createdAt: r.created_at,
      createdBy: r.created_by,
      updatedAt: r.updated_at,
      updatedBy: r.updated_by,
    };
  }

  /**
   * Compare-and-swap save: succeeds only when the stored revision equals
   * `baseRevision`, and then bumps it by one. Throws if there is no draft.
   */
  save(draft: SiteManifest, baseRevision: number, by: string): DraftSaveResult {
    this.assertOpen();
    const json = this.serialize(draft);
    const now = this.now();
    return immediate(this.db, () => {
      const cur = this.stmts.revision.get({ store_id: draft.storeId }) as { revision: number; draft: string } | null;
      if (!cur) throw new Error(`No draft for store ${draft.storeId}`);
      if (cur.revision !== baseRevision) return { ok: false as const, revision: cur.revision, draft: JSON.parse(cur.draft) as SiteManifest };
      this.stmts.update.run({ store_id: draft.storeId, store_name: draft.storeName, draft: json, now, by });
      return { ok: true as const, revision: cur.revision + 1, updatedAt: now };
    });
  }

  /** Unconditional replace (rollback): still bumps the revision so open editors see a conflict. */
  replace(draft: SiteManifest, by: string): { revision: number; updatedAt: number } {
    this.assertOpen();
    const json = this.serialize(draft);
    const now = this.now();
    return immediate(this.db, () => {
      const cur = this.stmts.revision.get({ store_id: draft.storeId }) as { revision: number } | null;
      if (!cur) {
        this.stmts.insert.run({ store_id: draft.storeId, store_name: draft.storeName, template_id: null, draft: json, now, by });
        return { revision: 1, updatedAt: now };
      }
      this.stmts.update.run({ store_id: draft.storeId, store_name: draft.storeName, draft: json, now, by });
      return { revision: cur.revision + 1, updatedAt: now };
    });
  }

  /** Every draft's id and name (no manifests). */
  list(): DraftSummary[] {
    this.assertOpen();
    return (this.stmts.list.all() as Array<{ store_id: string; store_name: string; revision: number; updated_at: number }>).map((r) => ({
      storeId: r.store_id, storeName: r.store_name, revision: r.revision, updatedAt: r.updated_at,
    }));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const s of Object.values(this.stmts)) s.finalize();
    this.db.close();
  }
}
