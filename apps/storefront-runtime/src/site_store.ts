import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { SiteManifestSchema, formatSiteIssues, type SiteManifest } from '@yourwei/site-builder';

/**
 * Published sites, versioned. Contract: docs/SWARM_CONTRACTS.md section 2.
 *
 * Every publish appends an immutable row to site_versions and moves the
 * store's live pointer (site_live) to it in the same IMMEDIATE transaction, so
 * a reader sees either the old site or the new one, never a mix. Rollback
 * copies an old manifest into a new version: history only grows forward, and
 * "what was live at time T" stays answerable.
 */

export interface PublishedVersion {
  storeId: string;
  version: number;
  publishedAt: number;
  publishedBy: string;
  note?: string;
}

export interface PublishedSiteStore {
  /** Validates, appends a version, makes it live. Throws SitePublishError on an invalid manifest. */
  publish(manifest: SiteManifest, by: string, note?: string): Promise<PublishedVersion>;
  getLive(storeId: string): Promise<SiteManifest | undefined>;
  /** Newest first. */
  listVersions(storeId: string): Promise<PublishedVersion[]>;
  /** Republishes an old version as a new version. */
  rollback(storeId: string, version: number, by: string): Promise<PublishedVersion>;
  /**
   * Optional: the live manifest together with its version row. The edge uses
   * it for ETags; stores without it fall back to hashing the manifest.
   */
  getLiveVersion?(storeId: string): Promise<{ manifest: SiteManifest; version: PublishedVersion } | undefined>;
}

export class SitePublishError extends Error {
  constructor(message: string, readonly issues: string[] = []) {
    super(issues.length ? `${message}: ${issues.join('; ')}` : message);
    this.name = 'SitePublishError';
  }
}

export interface SqlitePublishedSiteStoreOptions {
  /** How long a writer waits on a locked database before SQLITE_BUSY. Default 5000ms. */
  busyTimeoutMs?: number;
  /** Versions kept per store; older ones are pruned on publish (the live one never is). Default 50. */
  maxVersionsPerStore?: number;
  /** Largest serialized manifest accepted, in bytes. Default 4 MiB. */
  maxManifestBytes?: number;
  now?: () => number;
  /** Called on every live-manifest lookup that found a live version: true = served from the parsed cache. */
  onCacheLookup?: (hit: boolean) => void;
}

/**
 * The domain store owns PRAGMA user_version on the shared YOURWEI_DB_PATH file
 * (and refuses to open a file whose user_version is ahead of it), so this
 * store tracks its own schema version in a component table instead.
 */
const COMPONENT = 'published_sites';
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS site_versions (
     store_id     TEXT    NOT NULL,
     version      INTEGER NOT NULL CHECK (version > 0),
     published_at INTEGER NOT NULL,
     published_by TEXT    NOT NULL,
     note         TEXT,
     manifest     TEXT    NOT NULL CHECK (json_valid(manifest)),
     PRIMARY KEY (store_id, version)
   ) WITHOUT ROWID;
   CREATE TABLE IF NOT EXISTS site_live (
     store_id   TEXT    PRIMARY KEY NOT NULL,
     version    INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   ) WITHOUT ROWID;`,
];
export const SQLITE_SITE_SCHEMA_VERSION = MIGRATIONS.length;

const STORE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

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

interface VersionRow { store_id: string; version: number; published_at: number; published_by: string; note: string | null }

const toVersion = (r: VersionRow): PublishedVersion => ({
  storeId: r.store_id,
  version: r.version,
  publishedAt: r.published_at,
  publishedBy: r.published_by,
  ...(r.note !== null ? { note: r.note } : {}),
});

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v);
  }
  return o;
}

/** Parses + validates a manifest, throwing SitePublishError with readable issues. */
export function validateSiteManifest(input: unknown): SiteManifest {
  const r = SiteManifestSchema.safeParse(input);
  if (!r.success) throw new SitePublishError('Invalid site manifest', formatSiteIssues(r.error));
  return r.data;
}

export class SqlitePublishedSiteStore implements PublishedSiteStore {
  readonly db: Database;
  private readonly stmts: {
    live: ReturnType<Database['query']>;
    liveManifest: ReturnType<Database['query']>;
    maxVersion: ReturnType<Database['query']>;
    insert: ReturnType<Database['query']>;
    setLive: ReturnType<Database['query']>;
    prune: ReturnType<Database['query']>;
    list: ReturnType<Database['query']>;
    getManifest: ReturnType<Database['query']>;
  };
  private readonly maxVersions: number;
  private readonly maxBytes: number;
  private readonly now: () => number;
  private readonly onCacheLookup: ((hit: boolean) => void) | undefined;
  /** Parsed live manifests keyed by store, valid while the live version matches. */
  private readonly cache = new Map<string, { version: PublishedVersion; manifest: SiteManifest }>();
  private closed = false;

  /** @param path a file path or ':memory:' (the shared YOURWEI_DB_PATH in production) */
  constructor(path: string, opts: SqlitePublishedSiteStoreOptions = {}) {
    this.maxVersions = Math.max(1, Math.floor(opts.maxVersionsPerStore ?? 50));
    this.maxBytes = Math.max(1024, Math.floor(opts.maxManifestBytes ?? 4 * 1024 * 1024));
    this.now = opts.now ?? Date.now;
    this.onCacheLookup = opts.onCacheLookup;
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
    const cols = 'v.store_id, v.version, v.published_at, v.published_by, v.note';
    this.stmts = {
      live: this.db.query(`SELECT ${cols} FROM site_live l JOIN site_versions v ON v.store_id = l.store_id AND v.version = l.version WHERE l.store_id = $store_id`),
      liveManifest: this.db.query(`SELECT ${cols}, v.manifest FROM site_live l JOIN site_versions v ON v.store_id = l.store_id AND v.version = l.version WHERE l.store_id = $store_id`),
      maxVersion: this.db.query('SELECT COALESCE(MAX(version), 0) AS v FROM site_versions WHERE store_id = $store_id'),
      insert: this.db.query(`INSERT INTO site_versions (store_id, version, published_at, published_by, note, manifest)
        VALUES ($store_id, $version, $published_at, $published_by, $note, $manifest)`),
      setLive: this.db.query(`INSERT INTO site_live (store_id, version, updated_at) VALUES ($store_id, $version, $updated_at)
        ON CONFLICT (store_id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at`),
      prune: this.db.query(`DELETE FROM site_versions WHERE store_id = $store_id AND version <= $below
        AND version <> (SELECT version FROM site_live WHERE store_id = $store_id)`),
      list: this.db.query('SELECT store_id, version, published_at, published_by, note FROM site_versions v WHERE store_id = $store_id ORDER BY version DESC'),
      getManifest: this.db.query('SELECT manifest FROM site_versions WHERE store_id = $store_id AND version = $version'),
    };
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('SqlitePublishedSiteStore is closed');
  }

  private append(manifest: SiteManifest, by: string, note: string | undefined): PublishedVersion {
    const publishedBy = by.trim();
    if (!publishedBy || publishedBy.length > 256) throw new SitePublishError('publishedBy must be 1-256 characters');
    if (note !== undefined && note.length > 1000) throw new SitePublishError('note must be at most 1000 characters');
    const json = JSON.stringify(manifest);
    if (Buffer.byteLength(json, 'utf8') > this.maxBytes) throw new SitePublishError(`manifest exceeds ${this.maxBytes} bytes`);
    const storeId = manifest.storeId;
    const publishedAt = this.now();
    return immediate(this.db, () => {
      const version = (this.stmts.maxVersion.get({ store_id: storeId }) as { v: number }).v + 1;
      this.stmts.insert.run({ store_id: storeId, version, published_at: publishedAt, published_by: publishedBy, note: note ?? null, manifest: json });
      this.stmts.setLive.run({ store_id: storeId, version, updated_at: publishedAt });
      this.stmts.prune.run({ store_id: storeId, below: version - this.maxVersions });
      return { storeId, version, publishedAt, publishedBy, ...(note !== undefined ? { note } : {}) };
    });
  }

  async publish(manifest: SiteManifest, by: string, note?: string): Promise<PublishedVersion> {
    this.assertOpen();
    return this.append(validateSiteManifest(manifest), by, note);
  }

  async getLiveVersion(storeId: string): Promise<{ manifest: SiteManifest; version: PublishedVersion } | undefined> {
    this.assertOpen();
    if (!STORE_ID_RE.test(storeId)) return undefined;
    const row = this.stmts.live.get({ store_id: storeId }) as VersionRow | null;
    if (!row) {
      this.cache.delete(storeId);
      return undefined;
    }
    const hit = this.cache.get(storeId);
    if (hit && hit.version.version === row.version) {
      this.noteCache(true);
      return hit;
    }
    this.noteCache(false);

    const full = this.stmts.liveManifest.get({ store_id: storeId }) as (VersionRow & { manifest: string }) | null;
    if (!full) return undefined;
    // Rows were validated on the way in; re-validate anyway so a hand-edited or
    // older-schema row cannot reach the renderer.
    const parsed = SiteManifestSchema.safeParse(JSON.parse(full.manifest));
    if (!parsed.success || parsed.data.storeId !== storeId) return undefined;
    const entry = { version: toVersion(full), manifest: deepFreeze(parsed.data) };
    this.cache.delete(storeId);
    this.cache.set(storeId, entry);
    while (this.cache.size > 1_000) this.cache.delete(this.cache.keys().next().value as string);
    return entry;
  }

  private noteCache(hit: boolean): void {
    try {
      this.onCacheLookup?.(hit);
    } catch {
      // A metrics callback must never break serving.
    }
  }

  async getLive(storeId: string): Promise<SiteManifest | undefined> {
    return (await this.getLiveVersion(storeId))?.manifest;
  }

  async listVersions(storeId: string): Promise<PublishedVersion[]> {
    this.assertOpen();
    if (!STORE_ID_RE.test(storeId)) return [];
    return (this.stmts.list.all({ store_id: storeId }) as VersionRow[]).map(toVersion);
  }

  async rollback(storeId: string, version: number, by: string): Promise<PublishedVersion> {
    this.assertOpen();
    if (!Number.isInteger(version) || version < 1) throw new SitePublishError('version must be a positive integer');
    const row = this.stmts.getManifest.get({ store_id: storeId, version }) as { manifest: string } | null;
    if (!row) throw new SitePublishError(`store ${storeId} has no version ${version} (it may have been pruned)`);
    const manifest = validateSiteManifest(JSON.parse(row.manifest));
    return this.append(manifest, by, `rollback to v${version}`);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const s of Object.values(this.stmts)) s.finalize();
    this.db.close();
  }
}

// ---------------------------------------------------------------------------
// Publish gate
// ---------------------------------------------------------------------------

/** Structurally the content agent's LintIssue (docs/SWARM_CONTRACTS.md section 8). */
export interface PublishLintIssue {
  severity: 'error' | 'warning';
  blockId?: string;
  pageSlug?: string;
  message: string;
}

export type PublishSiteResult =
  | { ok: true; version: PublishedVersion; issues: PublishLintIssue[] }
  | { ok: false; issues: PublishLintIssue[] };

/**
 * Validates, lints, and publishes. Refuses (without writing anything) when the
 * manifest fails the schema or lintFn reports any 'error'; warnings are
 * returned alongside a successful publish.
 */
export async function publishSite(
  store: PublishedSiteStore,
  manifest: unknown,
  by: string,
  lintFn: (m: SiteManifest) => readonly PublishLintIssue[],
  note?: string
): Promise<PublishSiteResult> {
  const parsed = SiteManifestSchema.safeParse(manifest);
  if (!parsed.success) {
    return { ok: false, issues: formatSiteIssues(parsed.error).map((message) => ({ severity: 'error' as const, message })) };
  }
  const issues = [...lintFn(parsed.data)];
  if (issues.some((i) => i.severity === 'error')) return { ok: false, issues };
  const version = await store.publish(parsed.data, by, note);
  return { ok: true, version, issues };
}

/** In-memory PublishedSiteStore for tests and previews. Same validation and versioning rules. */
export class InMemoryPublishedSiteStore implements PublishedSiteStore {
  private readonly versions = new Map<string, Array<{ v: PublishedVersion; m: SiteManifest }>>();
  private readonly live = new Map<string, number>();
  constructor(private readonly now: () => number = Date.now) {}

  private append(m: SiteManifest, by: string, note?: string): PublishedVersion {
    const list = this.versions.get(m.storeId) ?? [];
    const version = (list.at(-1)?.v.version ?? 0) + 1;
    const v: PublishedVersion = { storeId: m.storeId, version, publishedAt: this.now(), publishedBy: by, ...(note !== undefined ? { note } : {}) };
    list.push({ v, m: deepFreeze(structuredClone(m)) });
    this.versions.set(m.storeId, list);
    this.live.set(m.storeId, version);
    return v;
  }
  async publish(manifest: SiteManifest, by: string, note?: string) {
    return this.append(validateSiteManifest(manifest), by, note);
  }
  async getLiveVersion(storeId: string) {
    const n = this.live.get(storeId);
    const e = this.versions.get(storeId)?.find((x) => x.v.version === n);
    return e ? { manifest: e.m, version: e.v } : undefined;
  }
  async getLive(storeId: string) {
    return (await this.getLiveVersion(storeId))?.manifest;
  }
  async listVersions(storeId: string) {
    return [...(this.versions.get(storeId) ?? [])].reverse().map((x) => x.v);
  }
  async rollback(storeId: string, version: number, by: string) {
    const e = this.versions.get(storeId)?.find((x) => x.v.version === version);
    if (!e) throw new SitePublishError(`store ${storeId} has no version ${version}`);
    return this.append(structuredClone(e.m), by, `rollback to v${version}`);
  }
}
