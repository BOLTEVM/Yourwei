import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { CertificateInfo, DomainConfig, DomainStatus } from './types.js';
import type { MutableDomainStore } from './domain_service.js';

/**
 * Durable domain store on bun:sqlite.
 *
 * - WAL journal + busy_timeout, so several processes (edge workers, the
 *   dashboard API, a verification cron) can share one file.
 * - Schema is versioned with PRAGMA user_version and migrated on open inside a
 *   single IMMEDIATE transaction, so two processes opening a fresh file at the
 *   same time cannot both run a migration.
 * - Every statement is prepared once with bound parameters; no SQL is built
 *   from input.
 *
 * The class is synchronous because bun:sqlite is; it still satisfies the
 * async-capable MutableDomainStore port, which is what lets a networked
 * (Postgres) implementation slot in behind the same interface.
 */

export interface SqliteDomainStoreOptions {
  /** How long a writer waits on a locked database before SQLITE_BUSY. Default 5000ms. */
  busyTimeoutMs?: number;
  /** Open read-only (edge replicas). The schema must already exist. */
  readonly?: boolean;
}

interface DomainRow {
  domain: string;
  store_id: string;
  merchant_address: string;
  status: string;
  verification_token: string;
  is_primary: number;
  canonical_www: number;
  created_at: number;
  verified_at: number | null;
  activated_at: number | null;
  last_error: string | null;
  last_checked_at: number | null;
  certificate: string | null;
  ipfs_manifest_cid: string | null;
}

const STATUSES: readonly DomainStatus[] = [
  'pending_dns', 'dns_verified', 'issuing_cert', 'active', 'misconfigured', 'error',
];

/**
 * Ordered migrations. Index i upgrades user_version i -> i+1. Append only;
 * never edit a shipped entry.
 */
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS custom_domains (
     domain             TEXT PRIMARY KEY NOT NULL COLLATE NOCASE,
     store_id           TEXT NOT NULL,
     merchant_address   TEXT NOT NULL,
     status             TEXT NOT NULL CHECK (status IN (${STATUSES.map((s) => `'${s}'`).join(', ')})),
     verification_token TEXT NOT NULL,
     is_primary         INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
     canonical_www      INTEGER NOT NULL DEFAULT 0 CHECK (canonical_www IN (0, 1)),
     created_at         INTEGER NOT NULL,
     verified_at        INTEGER,
     activated_at       INTEGER,
     last_error         TEXT,
     last_checked_at    INTEGER,
     certificate        TEXT CHECK (certificate IS NULL OR json_valid(certificate)),
     ipfs_manifest_cid  TEXT,
     updated_at         INTEGER NOT NULL
   ) WITHOUT ROWID;
   CREATE INDEX IF NOT EXISTS idx_custom_domains_store_id ON custom_domains (store_id);`,
];

export const SQLITE_DOMAIN_SCHEMA_VERSION = MIGRATIONS.length;

function parseCertificate(raw: string | null): CertificateInfo | undefined {
  if (raw === null) return undefined;
  const c = JSON.parse(raw) as Partial<CertificateInfo>;
  if (
    typeof c.issuer !== 'string' || typeof c.issuedAt !== 'number' ||
    typeof c.expiresAt !== 'number' || typeof c.ocspStapled !== 'boolean'
  ) {
    throw new Error('Corrupt certificate column in custom_domains');
  }
  return { issuer: c.issuer, issuedAt: c.issuedAt, expiresAt: c.expiresAt, ocspStapled: c.ocspStapled };
}

function rowToConfig(r: DomainRow): DomainConfig {
  if (!STATUSES.includes(r.status as DomainStatus)) {
    throw new Error(`Corrupt status '${r.status}' for ${r.domain}`);
  }
  const cfg: DomainConfig = {
    domain: r.domain,
    storeId: r.store_id,
    merchantAddress: r.merchant_address,
    status: r.status as DomainStatus,
    verificationToken: r.verification_token,
    primary: r.is_primary === 1,
    canonicalWww: r.canonical_www === 1,
    createdAt: r.created_at,
  };
  if (r.verified_at !== null) cfg.verifiedAt = r.verified_at;
  if (r.activated_at !== null) cfg.activatedAt = r.activated_at;
  if (r.last_error !== null) cfg.lastError = r.last_error;
  if (r.last_checked_at !== null) cfg.lastCheckedAt = r.last_checked_at;
  const cert = parseCertificate(r.certificate);
  if (cert) cfg.certificate = cert;
  if (r.ipfs_manifest_cid !== null) cfg.ipfsManifestCid = r.ipfs_manifest_cid;
  return cfg;
}

type Params = Record<string, string | number | null>;

function configToParams(c: DomainConfig, now: number): Params {
  return {
    domain: c.domain.toLowerCase(),
    store_id: c.storeId,
    merchant_address: c.merchantAddress,
    status: c.status,
    verification_token: c.verificationToken,
    is_primary: c.primary ? 1 : 0,
    canonical_www: c.canonicalWww ? 1 : 0,
    created_at: c.createdAt,
    verified_at: c.verifiedAt ?? null,
    activated_at: c.activatedAt ?? null,
    last_error: c.lastError ?? null,
    last_checked_at: c.lastCheckedAt ?? null,
    certificate: c.certificate ? JSON.stringify(c.certificate) : null,
    ipfs_manifest_cid: c.ipfsManifestCid ?? null,
    updated_at: now,
  };
}

const COLUMNS = [
  'domain', 'store_id', 'merchant_address', 'status', 'verification_token', 'is_primary',
  'canonical_www', 'created_at', 'verified_at', 'activated_at', 'last_error', 'last_checked_at',
  'certificate', 'ipfs_manifest_cid', 'updated_at',
] as const;

const SELECT = `SELECT ${COLUMNS.filter((c) => c !== 'updated_at').join(', ')} FROM custom_domains`;
const UPSERT = `INSERT INTO custom_domains (${COLUMNS.join(', ')})
  VALUES (${COLUMNS.map((c) => `$${c}`).join(', ')})
  ON CONFLICT (domain) DO UPDATE SET
  ${COLUMNS.filter((c) => c !== 'domain').map((c) => `${c} = excluded.${c}`).join(',\n  ')}`;

/**
 * BEGIN IMMEDIATE ... COMMIT by hand. bun:sqlite's db.transaction() helper keeps
 * prepared BEGIN/COMMIT statements alive past close(), which leaves the file
 * locked on Windows.
 */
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
  // IMMEDIATE takes the write lock up front: a concurrent opener blocks on
  // busy_timeout, then sees the bumped user_version and skips the work.
  immediate(db, () => {
    const row = db.query('PRAGMA user_version').get() as { user_version: number } | null;
    const current = row?.user_version ?? 0;
    if (current > MIGRATIONS.length) {
      throw new Error(`custom_domains schema v${current} is newer than this build (v${MIGRATIONS.length})`);
    }
    for (let v = current; v < MIGRATIONS.length; v++) {
      db.exec(MIGRATIONS[v]!);
      // PRAGMA does not accept bound parameters; v is a loop integer, never input.
      db.exec(`PRAGMA user_version = ${v + 1}`);
    }
  });
}

export class SqliteDomainStore implements MutableDomainStore {
  readonly db: Database;
  private readonly stmts: {
    get: ReturnType<Database['query']>;
    upsert: ReturnType<Database['query']>;
    del: ReturnType<Database['query']>;
    byStore: ReturnType<Database['query']>;
    all: ReturnType<Database['query']>;
  };
  private closed = false;

  /** @param path a file path or ':memory:' */
  constructor(path: string, opts: SqliteDomainStoreOptions = {}) {
    if (path !== ':memory:' && !opts.readonly) mkdirSync(dirname(resolve(path)), { recursive: true });
    this.db = opts.readonly
      ? new Database(path, { readonly: true, strict: true })
      : new Database(path, { create: true, readwrite: true, strict: true });
    try {
      // busy_timeout first so even the WAL switch waits instead of failing.
      this.db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(opts.busyTimeoutMs ?? 5000))}`);
      if (!opts.readonly) {
        this.db.exec('PRAGMA journal_mode = WAL');
        this.db.exec('PRAGMA synchronous = NORMAL');
        migrate(this.db);
      } else {
        const v = (this.db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
        if (v !== MIGRATIONS.length) throw new Error(`Read-only domain store expects schema v${MIGRATIONS.length}, found v${v}`);
      }
    } catch (e) {
      this.db.close();
      throw e;
    }
    this.stmts = {
      get: this.db.query(`${SELECT} WHERE domain = $domain`),
      upsert: this.db.query(UPSERT),
      del: this.db.query('DELETE FROM custom_domains WHERE domain = $domain'),
      byStore: this.db.query(`${SELECT} WHERE store_id = $store_id ORDER BY created_at, domain`),
      all: this.db.query(`${SELECT} ORDER BY domain`),
    };
  }

  get(domain: string): DomainConfig | undefined {
    const row = this.stmts.get.get({ domain: domain.toLowerCase() }) as DomainRow | null;
    return row ? rowToConfig(row) : undefined;
  }

  put(cfg: DomainConfig): void {
    this.stmts.upsert.run(configToParams(cfg, Date.now()));
  }

  /** Writes several configs atomically (e.g. flipping `primary` across a store). */
  putMany(cfgs: readonly DomainConfig[]): void {
    const now = Date.now();
    immediate(this.db, () => {
      for (const c of cfgs) this.stmts.upsert.run(configToParams(c, now));
    });
  }

  delete(domain: string): void {
    this.stmts.del.run({ domain: domain.toLowerCase() });
  }

  listByStore(storeId: string): DomainConfig[] {
    return (this.stmts.byStore.all({ store_id: storeId }) as DomainRow[]).map(rowToConfig);
  }

  all(): DomainConfig[] {
    return (this.stmts.all.all() as DomainRow[]).map(rowToConfig);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const s of Object.values(this.stmts)) s.finalize();
    this.db.close();
  }
}
