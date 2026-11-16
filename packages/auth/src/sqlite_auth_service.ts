import { Database } from 'bun:sqlite';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { getAddress, isAddress, verifyMessage } from 'viem';
import { AuthError } from './errors.js';
import { SiweParseError, buildSiweMessage, parseRfc3339, parseSiweMessage, type SiweMessage } from './siwe.js';

// ---------------------------------------------------------------------------
// Contract (docs/SWARM_CONTRACTS.md section 5)
// ---------------------------------------------------------------------------

export type StoreRole = 'owner' | 'editor' | 'viewer';
export interface Session { sessionId: string; address: `0x${string}`; expiresAt: number }
export interface AuthService {
  createNonce(domain: string): Promise<{ nonce: string; message: (address: string, chainId: number) => string }>;
  verifySiwe(message: string, signature: `0x${string}`): Promise<Session>;
  getSession(req: Request): Promise<Session | null>;
  sessionCookie(s: Session): string; clearCookie(): string;
  grantRole(storeId: string, address: string, role: StoreRole, by: string): Promise<void>;
  roleFor(storeId: string, address: string): Promise<StoreRole | null>;
  requireRole(req: Request, storeId: string, min: StoreRole): Promise<Session>;
}

// ---------------------------------------------------------------------------
// Extensions
// ---------------------------------------------------------------------------

/**
 * Anything that can check a signature on chain, e.g. a viem PublicClient
 * (its verifyMessage handles EIP-1271 and EIP-6492 smart-contract wallets).
 */
export interface SignatureVerifierClient {
  verifyMessage(args: { address: `0x${string}`; message: string; signature: `0x${string}` }): Promise<boolean>;
}

export interface RoleAuditEntry {
  id: number;
  storeId: string;
  address: string;
  action: 'claim' | 'grant' | 'change' | 'revoke';
  oldRole: StoreRole | null;
  newRole: StoreRole | null;
  actor: string;
  at: number;
}

export interface StoreMember { address: string; role: StoreRole; grantedBy: string; grantedAt: number }

export interface SqliteAuthServiceOptions {
  /** Dedicated SQLite file for auth (or ':memory:'). Must not be shared with other schemas: it owns PRAGMA user_version. */
  dbPath: string;
  /** HMAC key for the session cookie, at least 32 bytes. */
  cookieSecret: string;
  /**
   * Leave unset to get a `__Host-yw_session` cookie (host-only, the safest).
   * Setting it switches to `__Secure-yw_session; Domain=<cookieDomain>`
   * because the __Host- prefix forbids a Domain attribute.
   */
  cookieDomain?: string;
  now?: () => number;
  /** SIWE `domain` values accepted (host[:port]). Default: env YOURWEI_AUTH_DOMAINS (comma list). Required one way or the other. */
  allowedDomains?: readonly string[];
  /** Default: env YOURWEI_AUTH_CHAIN_IDS (comma list). Required one way or the other. */
  allowedChainIds?: readonly number[];
  /** Origins the SIWE `URI` may point at. Default: `https://<domain>` for each allowed domain. */
  allowedUriOrigins?: readonly string[];
  /** Per-chain clients for EIP-1271 contract wallets. Without one, only EOA signatures verify. */
  publicClients?: Partial<Record<number, SignatureVerifierClient>>;
  /** Statement shown in the wallet. Must fit the EIP-4361 statement grammar. */
  statement?: string;
  /** Extra gate on claimStore, e.g. "address is the store's merchant address". */
  claimPolicy?: (storeId: string, address: `0x${string}`) => boolean | Promise<boolean>;
  nonceTtlMs?: number;           // default 10 min
  sessionTtlMs?: number;         // default 7 days, sliding
  sessionMaxLifetimeMs?: number; // default 30 days, hard cap on renewal
  clockSkewMs?: number;          // default 60 s
  busyTimeoutMs?: number;        // default 5 s
}

export interface SqliteAuthService extends AuthService {
  readonly cookieName: string;
  readonly allowedDomains: readonly string[];
  readonly allowedChainIds: readonly number[];
  readonly allowedUriOrigins: readonly string[];
  /** Makes `address` the first owner. Atomic: false if the store already has an owner. */
  claimStore(storeId: string, address: string): Promise<boolean>;
  revokeRole(storeId: string, address: string, by: string): Promise<void>;
  listMembers(storeId: string): Promise<StoreMember[]>;
  auditLog(storeId: string): Promise<RoleAuditEntry[]>;
  /** Revokes the session the request's cookie points at. Returns whether one was revoked. */
  logout(req: Request): Promise<boolean>;
  revokeSession(sessionId: string): Promise<void>;
  /** Revokes every session of an address (e.g. after a key compromise). */
  revokeAllSessions(address: string): Promise<number>;
  /**
   * Issues a session for an address whose control was proven by another
   * verified channel (Privy: signed access token + linked-wallet lookup with
   * the app secret). Callers MUST have done that verification; this method
   * does none. `domain` must be one of allowedDomains.
   */
  createVerifiedSession(address: string, domain: string, via: 'privy'): Promise<Session>;
  /** Deletes expired nonces and sessions. Called opportunistically; cron-safe. */
  purgeExpired(): void;
  close(): void;
}

// ---------------------------------------------------------------------------

export const SESSION_COOKIE = '__Host-yw_session';
export const SESSION_COOKIE_WITH_DOMAIN = '__Secure-yw_session';
const ROLE_RANK: Record<StoreRole, number> = { viewer: 1, editor: 2, owner: 3 };
const ROLES = Object.keys(ROLE_RANK) as StoreRole[];
const DEFAULT_STATEMENT = 'Sign in to Yourwei.';

const MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS nonces (
     nonce      TEXT PRIMARY KEY NOT NULL,
     domain     TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     used_at    INTEGER
   ) WITHOUT ROWID;
   CREATE INDEX IF NOT EXISTS idx_nonces_expires ON nonces (expires_at);
   CREATE TABLE IF NOT EXISTS sessions (
     id_hash      TEXT PRIMARY KEY NOT NULL,
     address      TEXT NOT NULL,
     chain_id     INTEGER NOT NULL,
     domain       TEXT NOT NULL,
     created_at   INTEGER NOT NULL,
     expires_at   INTEGER NOT NULL,
     max_expires_at INTEGER NOT NULL,
     last_seen_at INTEGER NOT NULL,
     revoked_at   INTEGER
   ) WITHOUT ROWID;
   CREATE INDEX IF NOT EXISTS idx_sessions_address ON sessions (address);
   CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);
   CREATE TABLE IF NOT EXISTS store_roles (
     store_id   TEXT NOT NULL,
     address    TEXT NOT NULL CHECK (address = lower(address)),
     role       TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
     granted_by TEXT NOT NULL,
     granted_at INTEGER NOT NULL,
     PRIMARY KEY (store_id, address)
   ) WITHOUT ROWID;
   CREATE INDEX IF NOT EXISTS idx_store_roles_role ON store_roles (store_id, role);
   CREATE TABLE IF NOT EXISTS role_audit (
     id       INTEGER PRIMARY KEY AUTOINCREMENT,
     store_id TEXT NOT NULL,
     address  TEXT NOT NULL,
     action   TEXT NOT NULL CHECK (action IN ('claim', 'grant', 'change', 'revoke')),
     old_role TEXT,
     new_role TEXT,
     actor    TEXT NOT NULL,
     at       INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS idx_role_audit_store ON role_audit (store_id, id);`,
];

export const AUTH_SCHEMA_VERSION = MIGRATIONS.length;
const OWN_TABLES = new Set(['nonces', 'sessions', 'store_roles', 'role_audit', 'sqlite_sequence']);

/** Hand-written BEGIN IMMEDIATE/COMMIT (db.transaction() keeps the file locked on Windows after close). */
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
    const foreign = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
      .map((r) => r.name)
      .filter((n) => !OWN_TABLES.has(n));
    if (foreign.length > 0) {
      throw new Error(`auth database must be a dedicated file; found foreign tables: ${foreign.join(', ')}`);
    }
    const current = (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
    if (current > MIGRATIONS.length) {
      throw new Error(`auth schema v${current} is newer than this build (v${MIGRATIONS.length})`);
    }
    for (let v = current; v < MIGRATIONS.length; v++) {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    }
  });
}

function sha256Hex(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

function normalizeAddress(address: string, what = 'address'): string {
  if (typeof address !== 'string' || !isAddress(address, { strict: false })) {
    throw new AuthError(400, 'bad_request', `invalid ${what}`);
  }
  return address.toLowerCase();
}

function assertRole(role: string): asserts role is StoreRole {
  if (!ROLES.includes(role as StoreRole)) throw new AuthError(400, 'bad_request', `invalid role ${role}`);
}

function assertStoreId(storeId: string): void {
  if (typeof storeId !== 'string' || storeId.length === 0 || storeId.length > 200) {
    throw new AuthError(400, 'bad_request', 'invalid storeId');
  }
}

export function roleAtLeast(role: StoreRole | null, min: StoreRole): boolean {
  return role !== null && ROLE_RANK[role] >= ROLE_RANK[min];
}

function parseCookies(header: string | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (!out.has(k)) out.set(k, part.slice(eq + 1).trim());
  }
  return out;
}

function listFromEnv(name: string): string[] {
  return (process.env[name] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

/** Reads every auth setting from the environment. */
export function authOptionsFromEnv(env: Record<string, string | undefined> = process.env): SqliteAuthServiceOptions {
  const secret = env.YOURWEI_AUTH_COOKIE_SECRET;
  if (!secret) throw new Error('YOURWEI_AUTH_COOKIE_SECRET is not set');
  const opts: SqliteAuthServiceOptions = {
    dbPath: env.YOURWEI_AUTH_DB_PATH ?? './data/yourwei-auth.db',
    cookieSecret: secret,
    allowedDomains: (env.YOURWEI_AUTH_DOMAINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    allowedChainIds: (env.YOURWEI_AUTH_CHAIN_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean).map(Number),
  };
  const origins = (env.YOURWEI_AUTH_URI_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (origins.length > 0) opts.allowedUriOrigins = origins;
  if (env.YOURWEI_AUTH_COOKIE_DOMAIN) opts.cookieDomain = env.YOURWEI_AUTH_COOKIE_DOMAIN;
  return opts;
}

interface SessionRow {
  address: string;
  created_at: number;
  expires_at: number;
  max_expires_at: number;
}

export function createSqliteAuthService(opts: SqliteAuthServiceOptions): SqliteAuthService {
  const now = opts.now ?? Date.now;
  const secret = Buffer.from(opts.cookieSecret ?? '', 'utf8');
  if (secret.length < 32) throw new Error('cookieSecret must be at least 32 bytes');

  const allowedDomains = (opts.allowedDomains ?? listFromEnv('YOURWEI_AUTH_DOMAINS')).map((d) => d.toLowerCase());
  if (allowedDomains.length === 0) throw new Error('auth needs allowedDomains (or YOURWEI_AUTH_DOMAINS)');
  const allowedChainIds = opts.allowedChainIds ?? listFromEnv('YOURWEI_AUTH_CHAIN_IDS').map(Number);
  if (allowedChainIds.length === 0 || allowedChainIds.some((c) => !Number.isSafeInteger(c) || c < 1)) {
    throw new Error('auth needs allowedChainIds (or YOURWEI_AUTH_CHAIN_IDS) of positive integers');
  }
  const allowedUriOrigins = (opts.allowedUriOrigins ?? allowedDomains.map((d) => `https://${d}`)).map((o) => {
    const u = new URL(o);
    return u.origin;
  });
  const nonceTtl = opts.nonceTtlMs ?? 10 * 60_000;
  const sessionTtl = opts.sessionTtlMs ?? 7 * 24 * 3600_000;
  const sessionMax = opts.sessionMaxLifetimeMs ?? 30 * 24 * 3600_000;
  const skew = opts.clockSkewMs ?? 60_000;
  const statement = opts.statement ?? DEFAULT_STATEMENT;
  const cookieName = opts.cookieDomain ? SESSION_COOKIE_WITH_DOMAIN : SESSION_COOKIE;
  if (opts.cookieDomain !== undefined && !/^[A-Za-z0-9.-]+$/.test(opts.cookieDomain)) {
    throw new Error('invalid cookieDomain');
  }

  if (opts.dbPath !== ':memory:') mkdirSync(dirname(resolve(opts.dbPath)), { recursive: true });
  const db = new Database(opts.dbPath, { create: true, readwrite: true, strict: true });
  try {
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(opts.busyTimeoutMs ?? 5000))}`);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
  } catch (e) {
    db.close();
    throw e;
  }

  const q = {
    insertNonce: db.query('INSERT INTO nonces (nonce, domain, created_at, expires_at) VALUES ($nonce, $domain, $now, $exp)'),
    peekNonce: db.query('SELECT domain FROM nonces WHERE nonce = $nonce AND used_at IS NULL AND expires_at > $now'),
    consumeNonce: db.query('UPDATE nonces SET used_at = $now WHERE nonce = $nonce AND domain = $domain AND used_at IS NULL AND expires_at > $now'),
    insertSession: db.query(`INSERT INTO sessions (id_hash, address, chain_id, domain, created_at, expires_at, max_expires_at, last_seen_at)
      VALUES ($id, $address, $chain, $domain, $now, $exp, $max, $now)`),
    getSession: db.query('SELECT address, created_at, expires_at, max_expires_at FROM sessions WHERE id_hash = $id AND revoked_at IS NULL AND expires_at > $now'),
    renewSession: db.query('UPDATE sessions SET expires_at = $exp, last_seen_at = $now WHERE id_hash = $id AND revoked_at IS NULL'),
    revokeSession: db.query('UPDATE sessions SET revoked_at = $now WHERE id_hash = $id AND revoked_at IS NULL'),
    revokeAll: db.query('UPDATE sessions SET revoked_at = $now WHERE address = $address AND revoked_at IS NULL'),
    purgeNonces: db.query('DELETE FROM nonces WHERE expires_at < $cutoff'),
    purgeSessions: db.query('DELETE FROM sessions WHERE expires_at < $cutoff'),
    role: db.query('SELECT role FROM store_roles WHERE store_id = $store AND address = $address'),
    ownerCount: db.query("SELECT COUNT(*) AS n FROM store_roles WHERE store_id = $store AND role = 'owner'"),
    upsertRole: db.query(`INSERT INTO store_roles (store_id, address, role, granted_by, granted_at) VALUES ($store, $address, $role, $by, $now)
      ON CONFLICT (store_id, address) DO UPDATE SET role = excluded.role, granted_by = excluded.granted_by, granted_at = excluded.granted_at`),
    deleteRole: db.query('DELETE FROM store_roles WHERE store_id = $store AND address = $address'),
    members: db.query('SELECT address, role, granted_by, granted_at FROM store_roles WHERE store_id = $store ORDER BY granted_at, address'),
    audit: db.query('INSERT INTO role_audit (store_id, address, action, old_role, new_role, actor, at) VALUES ($store, $address, $action, $old, $new, $actor, $now)'),
    auditLog: db.query('SELECT id, store_id, address, action, old_role, new_role, actor, at FROM role_audit WHERE store_id = $store ORDER BY id'),
  };
  let closed = false;
  let lastPurge = 0;

  const purgeExpired = (): void => {
    const t = now();
    lastPurge = t;
    q.purgeNonces.run({ cutoff: t - nonceTtl }); // keep used/expired ones briefly for debugging
    q.purgeSessions.run({ cutoff: t });
  };
  const maybePurge = (): void => {
    if (now() - lastPurge > 10 * 60_000) purgeExpired();
  };

  const sign = (id: string): string => createHmac('sha256', secret).update(`yw_session.${id}`).digest('base64url');

  const sessionIdFromRequest = (req: Request): string | null => {
    const raw = parseCookies(req.headers.get('cookie')).get(cookieName);
    if (!raw) return null;
    const dot = raw.indexOf('.');
    if (dot === -1) return null;
    const id = raw.slice(0, dot);
    const mac = raw.slice(dot + 1);
    if (!/^[A-Za-z0-9_-]{43}$/.test(id) || !/^[A-Za-z0-9_-]{43}$/.test(mac)) return null;
    const expected = Buffer.from(sign(id));
    const got = Buffer.from(mac);
    if (expected.length !== got.length || !timingSafeEqual(expected, got)) return null;
    return id;
  };

  const getSession = async (req: Request): Promise<Session | null> => {
    const id = sessionIdFromRequest(req);
    if (!id) return null;
    const t = now();
    const idHash = sha256Hex(id);
    const row = q.getSession.get({ id: idHash, now: t }) as SessionRow | null;
    if (!row) return null;
    let expiresAt = row.expires_at;
    // Sliding renewal: once less than half the TTL is left, extend, never past the hard cap.
    if (expiresAt - t < sessionTtl / 2) {
      const renewed = Math.min(t + sessionTtl, row.max_expires_at);
      if (renewed > expiresAt) {
        q.renewSession.run({ id: idHash, exp: renewed, now: t });
        expiresAt = renewed;
      }
    }
    return { sessionId: id, address: getAddress(row.address), expiresAt };
  };

  const roleForSync = (storeId: string, address: string): StoreRole | null => {
    const row = q.role.get({ store: storeId, address }) as { role: StoreRole } | null;
    return row ? row.role : null;
  };

  const recordAudit = (storeId: string, address: string, action: RoleAuditEntry['action'], old: StoreRole | null, next: StoreRole | null, actor: string): void => {
    q.audit.run({ store: storeId, address, action, old, new: next, actor, now: now() });
  };

  const verifySignature = async (m: SiweMessage, message: string, signature: `0x${string}`): Promise<boolean> => {
    try {
      if (await verifyMessage({ address: m.address, message, signature })) return true;
    } catch {
      // malformed signature for ECDSA recovery; may still be a contract-wallet signature
    }
    const client = opts.publicClients?.[m.chainId];
    if (!client) return false;
    try {
      return await client.verifyMessage({ address: m.address, message, signature });
    } catch {
      return false;
    }
  };

  const service: SqliteAuthService = {
    cookieName,
    allowedDomains,
    allowedChainIds,
    allowedUriOrigins,

    async createNonce(domain) {
      const d = String(domain).toLowerCase();
      if (!allowedDomains.includes(d)) throw new AuthError(400, 'domain_mismatch', `domain ${domain} is not allowed`);
      maybePurge();
      const t = now();
      const nonce = randomBytes(16).toString('hex');
      q.insertNonce.run({ nonce, domain: d, now: t, exp: t + nonceTtl });
      const issuedAt = new Date(t).toISOString();
      const expirationTime = new Date(t + nonceTtl).toISOString();
      const uri = allowedUriOrigins.find((o) => new URL(o).host === d) ?? `https://${d}`;
      return {
        nonce,
        message: (address: string, chainId: number): string => {
          if (!isAddress(address, { strict: false })) throw new AuthError(400, 'bad_request', 'invalid address');
          if (!allowedChainIds.includes(chainId)) throw new AuthError(400, 'chain_not_allowed', `chain ${chainId} is not allowed`);
          return buildSiweMessage({
            domain: d,
            address: getAddress(address),
            statement,
            uri,
            version: '1',
            chainId,
            nonce,
            issuedAt,
            expirationTime,
          });
        },
      };
    },

    async verifySiwe(message, signature) {
      let m: SiweMessage;
      try {
        m = parseSiweMessage(message);
      } catch (e) {
        if (e instanceof SiweParseError) throw new AuthError(400, 'invalid_message', e.message);
        throw e;
      }
      if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]+$/.test(signature)) {
        throw new AuthError(400, 'bad_signature', 'signature must be hex');
      }
      const domain = m.domain.toLowerCase();
      if (!allowedDomains.includes(domain)) throw new AuthError(401, 'domain_mismatch', 'message domain is not allowed');
      if (m.scheme !== undefined && !allowedUriOrigins.includes(`${m.scheme.toLowerCase()}://${domain}`)) {
        throw new AuthError(401, 'domain_mismatch', 'message scheme is not allowed');
      }
      if (!allowedUriOrigins.includes(new URL(m.uri).origin)) throw new AuthError(401, 'uri_mismatch', 'message URI origin is not allowed');
      if (!allowedChainIds.includes(m.chainId)) throw new AuthError(401, 'chain_not_allowed', `chain ${m.chainId} is not allowed`);

      const t = now();
      if (parseRfc3339(m.issuedAt) > t + skew) throw new AuthError(401, 'message_not_yet_valid', 'issued in the future');
      if (m.notBefore !== undefined && parseRfc3339(m.notBefore) > t + skew) throw new AuthError(401, 'message_not_yet_valid', 'not valid yet');
      if (m.expirationTime !== undefined && parseRfc3339(m.expirationTime) <= t - skew) throw new AuthError(401, 'message_expired', 'message expired');
      if (parseRfc3339(m.issuedAt) < t - nonceTtl - skew) throw new AuthError(401, 'message_expired', 'message issued too long ago');

      const pending = q.peekNonce.get({ nonce: m.nonce, now: t }) as { domain: string } | null;
      if (!pending || pending.domain !== domain) throw new AuthError(401, 'nonce_invalid', 'unknown, used or expired nonce');

      if (!(await verifySignature(m, message, signature))) throw new AuthError(401, 'bad_signature', 'signature does not match address');

      // Atomic single use: of two concurrent verifications, only one updates the row.
      const t2 = now();
      const consumed = q.consumeNonce.run({ nonce: m.nonce, domain, now: t2 });
      if (consumed.changes !== 1) throw new AuthError(401, 'nonce_invalid', 'unknown, used or expired nonce');

      const id = randomBytes(32).toString('base64url');
      const max = t2 + sessionMax;
      const exp = Math.min(t2 + sessionTtl, max);
      q.insertSession.run({ id: sha256Hex(id), address: m.address.toLowerCase(), chain: m.chainId, domain, now: t2, exp, max });
      return { sessionId: id, address: m.address, expiresAt: exp };
    },

    getSession,

    async createVerifiedSession(address, domain, via) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new AuthError(400, 'bad_request', 'address must be a 0x address');
      const d = domain.toLowerCase();
      if (!allowedDomains.includes(d)) throw new AuthError(401, 'domain_mismatch', 'domain is not allowed');
      if (via !== 'privy') throw new AuthError(400, 'bad_request', 'unknown verification channel');
      const t = now();
      const id = randomBytes(32).toString('base64url');
      const max = t + sessionMax;
      const exp = Math.min(t + sessionTtl, max);
      // chain_id 0 marks a non-SIWE session (no chain was named by a signed message).
      q.insertSession.run({ id: sha256Hex(id), address: address.toLowerCase(), chain: 0, domain: d, now: t, exp, max });
      return { sessionId: id, address: address as `0x${string}`, expiresAt: exp };
    },

    sessionCookie(s) {
      const maxAge = Math.max(0, Math.floor(sessionMax / 1000));
      const parts = [`${cookieName}=${s.sessionId}.${sign(s.sessionId)}`, 'Path=/', `Max-Age=${maxAge}`, 'HttpOnly', 'Secure', 'SameSite=Lax'];
      if (opts.cookieDomain) parts.push(`Domain=${opts.cookieDomain}`);
      return parts.join('; ');
    },

    clearCookie() {
      const parts = [`${cookieName}=`, 'Path=/', 'Max-Age=0', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT', 'HttpOnly', 'Secure', 'SameSite=Lax'];
      if (opts.cookieDomain) parts.push(`Domain=${opts.cookieDomain}`);
      return parts.join('; ');
    },

    async logout(req) {
      const id = sessionIdFromRequest(req);
      if (!id) return false;
      return q.revokeSession.run({ id: sha256Hex(id), now: now() }).changes === 1;
    },

    async revokeSession(sessionId) {
      q.revokeSession.run({ id: sha256Hex(sessionId), now: now() });
    },

    async revokeAllSessions(address) {
      return q.revokeAll.run({ address: normalizeAddress(address), now: now() }).changes;
    },

    async claimStore(storeId, address) {
      assertStoreId(storeId);
      const a = normalizeAddress(address);
      if (opts.claimPolicy && !(await opts.claimPolicy(storeId, getAddress(a)))) {
        throw new AuthError(403, 'forbidden', 'address may not claim this store');
      }
      return immediate(db, () => {
        const { n } = q.ownerCount.get({ store: storeId }) as { n: number };
        if (n > 0) return false;
        const old = roleForSync(storeId, a);
        q.upsertRole.run({ store: storeId, address: a, role: 'owner', by: a, now: now() });
        recordAudit(storeId, a, 'claim', old, 'owner', a);
        return true;
      });
    },

    async grantRole(storeId, address, role, by) {
      assertStoreId(storeId);
      assertRole(role);
      const a = normalizeAddress(address);
      const actor = normalizeAddress(by, 'granter');
      immediate(db, () => {
        if (roleForSync(storeId, actor) !== 'owner') throw new AuthError(403, 'forbidden', 'only an owner can grant roles');
        const old = roleForSync(storeId, a);
        if (old === role) return;
        if (old === 'owner') {
          const { n } = q.ownerCount.get({ store: storeId }) as { n: number };
          if (n <= 1) throw new AuthError(409, 'last_owner', 'cannot demote the last owner');
        }
        q.upsertRole.run({ store: storeId, address: a, role, by: actor, now: now() });
        recordAudit(storeId, a, old === null ? 'grant' : 'change', old, role, actor);
      });
    },

    async revokeRole(storeId, address, by) {
      assertStoreId(storeId);
      const a = normalizeAddress(address);
      const actor = normalizeAddress(by, 'revoker');
      immediate(db, () => {
        if (roleForSync(storeId, actor) !== 'owner') throw new AuthError(403, 'forbidden', 'only an owner can revoke roles');
        const old = roleForSync(storeId, a);
        if (old === null) return;
        if (old === 'owner') {
          const { n } = q.ownerCount.get({ store: storeId }) as { n: number };
          if (n <= 1) throw new AuthError(409, 'last_owner', 'cannot remove the last owner');
        }
        q.deleteRole.run({ store: storeId, address: a });
        recordAudit(storeId, a, 'revoke', old, null, actor);
      });
    },

    async roleFor(storeId, address) {
      if (typeof address !== 'string' || !isAddress(address, { strict: false })) return null;
      return roleForSync(storeId, address.toLowerCase());
    },

    async requireRole(req, storeId, min) {
      assertRole(min);
      const s = await getSession(req);
      if (!s) throw new AuthError(401, 'unauthenticated', 'sign in required');
      if (!roleAtLeast(roleForSync(storeId, s.address.toLowerCase()), min)) {
        throw new AuthError(403, 'forbidden', `${min} role required`);
      }
      return s;
    },

    async listMembers(storeId) {
      return (q.members.all({ store: storeId }) as { address: string; role: StoreRole; granted_by: string; granted_at: number }[])
        .map((r) => ({ address: r.address, role: r.role, grantedBy: r.granted_by, grantedAt: r.granted_at }));
    },

    async auditLog(storeId) {
      return (q.auditLog.all({ store: storeId }) as {
        id: number; store_id: string; address: string; action: RoleAuditEntry['action'];
        old_role: StoreRole | null; new_role: StoreRole | null; actor: string; at: number;
      }[]).map((r) => ({
        id: r.id, storeId: r.store_id, address: r.address, action: r.action,
        oldRole: r.old_role, newRole: r.new_role, actor: r.actor, at: r.at,
      }));
    },

    purgeExpired,

    close() {
      if (closed) return;
      closed = true;
      for (const s of Object.values(q)) s.finalize();
      db.close();
    },
  };
  return service;
}
