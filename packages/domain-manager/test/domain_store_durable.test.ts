import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { SqliteDomainStore, SQLITE_DOMAIN_SCHEMA_VERSION } from '../src/sqlite_domain_store';
import { CachedDomainStore } from '../src/cached_domain_store';
import { InMemoryDomainStore, type MutableDomainStore } from '../src/domain_service';
import type { DomainConfig } from '../src/types';

const cfg = (domain: string, storeId = 's1', extra: Partial<DomainConfig> = {}): DomainConfig => ({
  domain,
  storeId,
  merchantAddress: '0x1111111111111111111111111111111111111111',
  status: 'pending_dns',
  verificationToken: `tok_${domain}`,
  primary: false,
  canonicalWww: false,
  createdAt: 1_700_000_000_000,
  ...extra,
});

let dir: string;
const opened: SqliteDomainStore[] = [];
const open = (name = 'domains.sqlite', opts = {}) => {
  const s = new SqliteDomainStore(join(dir, name), opts);
  opened.push(s);
  return s;
};

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'yw-domains-')); });
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('SqliteDomainStore', () => {
  it('round-trips every field, including the certificate JSON and absent optionals', () => {
    const store = open();
    const full = cfg('shop.example.com', 's1', {
      status: 'active', primary: true, canonicalWww: true, verifiedAt: 1, activatedAt: 2,
      lastError: 'x', lastCheckedAt: 3, ipfsManifestCid: 'bafy',
      certificate: { issuer: 'LE', issuedAt: 10, expiresAt: 20, ocspStapled: true },
    });
    store.put(full);
    expect(store.get('shop.example.com')).toEqual(full);

    const bare = cfg('bare.com');
    store.put(bare);
    const got = store.get('bare.com')!;
    expect(got).toEqual(bare);
    expect('certificate' in got).toBe(false);
    expect('lastError' in got).toBe(false);
  });

  it('upserts, deletes, lists by store and lists all', () => {
    const store = open();
    store.put(cfg('a.com', 's1'));
    store.put(cfg('b.com', 's1'));
    store.put(cfg('c.com', 's2'));
    store.put({ ...cfg('a.com', 's1'), status: 'dns_verified', verifiedAt: 5 });
    expect(store.get('a.com')!.status).toBe('dns_verified');
    expect(store.get('A.COM')!.domain).toBe('a.com');
    expect(store.listByStore('s1').map((d) => d.domain)).toEqual(['a.com', 'b.com']);
    expect(store.listByStore('nobody')).toEqual([]);
    expect(store.all().map((d) => d.domain)).toEqual(['a.com', 'b.com', 'c.com']);
    store.delete('b.com');
    expect(store.get('b.com')).toBeUndefined();
    expect(store.all()).toHaveLength(2);
  });

  it('treats hostile input as data (parameterized queries)', () => {
    const store = open();
    store.put(cfg('a.com', 's1'));
    const evil = "x' OR '1'='1";
    expect(store.get(evil)).toBeUndefined();
    expect(store.listByStore(evil)).toEqual([]);
    store.delete(`${evil}; DROP TABLE custom_domains; --`);
    expect(store.all()).toHaveLength(1);
    store.put(cfg('q.com', evil));
    expect(store.listByStore(evil)[0]!.storeId).toBe(evil);
  });

  it('enforces the status domain and JSON validity at the schema level', () => {
    const store = open();
    expect(() => store.put({ ...cfg('a.com'), status: 'hacked' as never })).toThrow();
    expect(() =>
      store.db.query(`INSERT INTO custom_domains (domain, store_id, merchant_address, status, verification_token, created_at, updated_at, certificate)
        VALUES ('z.com','s','0x','active','t',1,1,'{not json')`).run()
    ).toThrow();
  });

  it('persists across close and reopen, with WAL, busy_timeout, schema version and store_id index', () => {
    const a = open();
    a.put(cfg('keep.com', 's9', { status: 'active', certificate: { issuer: 'LE', issuedAt: 1, expiresAt: 2, ocspStapled: false } }));
    a.close();

    const b = open();
    expect(b.get('keep.com')!.certificate!.issuer).toBe('LE');
    expect((b.db.query('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal');
    expect((b.db.query('PRAGMA busy_timeout').get() as { timeout: number }).timeout).toBe(5000);
    expect((b.db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SQLITE_DOMAIN_SCHEMA_VERSION);
    const idx = b.db.query(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'custom_domains'`).all() as { name: string }[];
    expect(idx.map((i) => i.name)).toContain('idx_custom_domains_store_id');
    const plan = b.db.query('EXPLAIN QUERY PLAN SELECT * FROM custom_domains WHERE store_id = ?').all('s9') as { detail: string }[];
    expect(plan.map((p) => p.detail).join(' ')).toContain('idx_custom_domains_store_id');
  });

  it('migrates a v0 file on open and refuses a schema newer than the build', () => {
    const path = join(dir, 'legacy.sqlite');
    const raw = new Database(path, { create: true });
    raw.exec('CREATE TABLE unrelated (x INTEGER)');
    raw.close();
    const s = open('legacy.sqlite');
    s.put(cfg('m.com'));
    expect(s.get('m.com')).toBeDefined();
    s.close();

    const bump = new Database(path);
    bump.exec(`PRAGMA user_version = ${SQLITE_DOMAIN_SCHEMA_VERSION + 1}`);
    bump.close();
    expect(() => new SqliteDomainStore(path)).toThrow(/newer than this build/);
  });

  it('read-only replicas see writes from the writer', () => {
    const w = open();
    const r = open('domains.sqlite', { readonly: true });
    w.put(cfg('live.com'));
    expect(r.get('live.com')!.domain).toBe('live.com');
    expect(() => r.put(cfg('nope.com'))).toThrow();
  });

  it('several connections writing to one file interleave without losing rows', async () => {
    const conns = [open(), open(), open(), open()];
    const N = 50;
    await Promise.all(conns.map(async (c, ci) => {
      for (let i = 0; i < N; i++) {
        c.put(cfg(`d${ci}-${i}.com`, `store${ci}`));
        if (i % 10 === 0) await Promise.resolve();
      }
    }));
    // Atomic multi-row write from one connection while others read.
    conns[0]!.putMany(conns[1]!.listByStore('store1').map((d) => ({ ...d, primary: d.domain === 'd1-0.com' })));
    const check = open();
    expect(check.all()).toHaveLength(conns.length * N);
    for (let ci = 0; ci < conns.length; ci++) expect(check.listByStore(`store${ci}`)).toHaveLength(N);
    expect(check.listByStore('store1').filter((d) => d.primary).map((d) => d.domain)).toEqual(['d1-0.com']);
  });

  it('a writer blocked by another connection\'s open transaction waits (busy_timeout) rather than failing', () => {
    const a = open('domains.sqlite', { busyTimeoutMs: 2000 });
    const b = open('domains.sqlite', { busyTimeoutMs: 0 });
    a.db.exec('BEGIN IMMEDIATE');
    a.put(cfg('locked.com'));
    expect(() => b.put(cfg('other.com'))).toThrow(/locked|busy/i);
    a.db.exec('COMMIT');
    b.put(cfg('other.com'));
    expect(open().all().map((d) => d.domain).sort()).toEqual(['locked.com', 'other.com']);
  });
});

/** Counts reads so tests can see what the cache absorbed. */
class CountingStore implements MutableDomainStore {
  readonly inner = new InMemoryDomainStore();
  reads = 0;
  delay = 0;
  async get(d: string) {
    this.reads++;
    const snapshot = this.inner.get(d); // read first, return late: models a slow round trip
    if (this.delay) await new Promise((r) => setTimeout(r, this.delay));
    return snapshot;
  }
  put(c: DomainConfig) { this.inner.put(c); }
  delete(d: string) { this.inner.delete(d); }
  listByStore(s: string) { return this.inner.listByStore(s); }
  all() { return this.inner.all(); }
}

describe('CachedDomainStore', () => {
  const setup = (opts = {}) => {
    let t = 1_000;
    const backing = new CountingStore();
    const cache = new CachedDomainStore(backing, { ttlMs: 1_000, negativeTtlMs: 100, now: () => t, ...opts });
    return { backing, cache, advance: (ms: number) => { t += ms; } };
  };

  it('serves repeat lookups from memory until the TTL expires', async () => {
    const { backing, cache, advance } = setup();
    backing.put(cfg('a.com'));
    expect((await cache.get('a.com'))!.domain).toBe('a.com');
    await cache.get('A.com');
    await cache.get('a.com');
    expect(backing.reads).toBe(1);
    advance(1_001);
    await cache.get('a.com');
    expect(backing.reads).toBe(2);
    expect(cache.stats().hits).toBe(2);
  });

  it('returns frozen copies so a caller cannot corrupt the cache', async () => {
    const { backing, cache } = setup();
    backing.put(cfg('a.com', 's1', { certificate: { issuer: 'LE', issuedAt: 1, expiresAt: 2, ocspStapled: true } }));
    const got = (await cache.get('a.com'))!;
    expect(() => { (got as { status: string }).status = 'active'; }).toThrow();
    expect(() => { (got.certificate as { issuer: string }).issuer = 'evil'; }).toThrow();
  });

  it('put and delete write through and invalidate immediately (and the www counterpart)', async () => {
    const { backing, cache } = setup();
    await cache.put(cfg('a.com'));
    expect((await cache.get('a.com'))!.status).toBe('pending_dns');
    expect(await cache.get('www.a.com')).toBeUndefined(); // negative-cached

    await cache.put({ ...cfg('a.com'), status: 'active' });
    expect(backing.inner.get('a.com')!.status).toBe('active');
    expect((await cache.get('a.com'))!.status).toBe('active');

    const readsBefore = backing.reads;
    await cache.get('www.a.com');
    expect(backing.reads).toBe(readsBefore + 1); // counterpart was invalidated too

    await cache.delete('a.com');
    expect(await cache.get('a.com')).toBeUndefined();
    expect(backing.inner.get('a.com')).toBeUndefined();
  });

  it('negative-caches unknown hosts briefly, then sees a domain added elsewhere', async () => {
    const { backing, cache, advance } = setup();
    for (let i = 0; i < 5; i++) expect(await cache.get('ghost.com')).toBeUndefined();
    expect(backing.reads).toBe(1);
    expect(cache.stats().negativeHits).toBe(4);

    backing.put(cfg('ghost.com')); // written by another process, bypassing this cache
    expect(await cache.get('ghost.com')).toBeUndefined();
    advance(101);
    expect((await cache.get('ghost.com'))!.domain).toBe('ghost.com');
  });

  it('a random-Host flood stays bounded and cannot evict real tenants', async () => {
    const { backing, cache } = setup({ maxEntries: 10, maxNegativeEntries: 50 });
    for (let i = 0; i < 5; i++) await cache.put(cfg(`t${i}.com`));
    for (let i = 0; i < 5; i++) await cache.get(`t${i}.com`);
    for (let i = 0; i < 1_000; i++) await cache.get(`rnd-${i}.flood.com`);
    const s = cache.stats();
    expect(s.negativeEntries).toBe(50);
    expect(s.entries).toBe(5);
    const readsBefore = backing.reads;
    for (let i = 0; i < 5; i++) await cache.get(`t${i}.com`);
    expect(backing.reads).toBe(readsBefore);
  });

  it('evicts the least recently used positive entry when full', async () => {
    const { backing, cache } = setup({ maxEntries: 2 });
    for (const d of ['a.com', 'b.com', 'c.com']) backing.put(cfg(d));
    await cache.get('a.com');
    await cache.get('b.com');
    await cache.get('a.com'); // a is now most recent
    await cache.get('c.com'); // evicts b
    const before = backing.reads;
    await cache.get('a.com');
    expect(backing.reads).toBe(before);
    await cache.get('b.com');
    expect(backing.reads).toBe(before + 1);
  });

  it('coalesces concurrent misses into one backing read', async () => {
    const { backing, cache } = setup();
    backing.put(cfg('hot.com'));
    backing.delay = 10;
    const results = await Promise.all(Array.from({ length: 20 }, () => cache.get('hot.com')));
    expect(results.every((r) => r?.domain === 'hot.com')).toBe(true);
    expect(backing.reads).toBe(1);
    expect(cache.stats().coalesced).toBe(19);
  });

  it('never caches a read that raced with a write', async () => {
    const { backing, cache } = setup();
    backing.put(cfg('race.com'));
    backing.delay = 10;
    const slow = cache.get('race.com');
    await cache.put({ ...cfg('race.com'), status: 'active' });
    expect((await slow)!.status).toBe('pending_dns'); // the in-flight caller sees what it read
    backing.delay = 0;
    expect((await cache.get('race.com'))!.status).toBe('active'); // but it was not cached
  });

  it('works on top of SqliteDomainStore', async () => {
    const sqlite = open();
    const cache = new CachedDomainStore(sqlite);
    await cache.put(cfg('both.com', 's1'));
    expect((await cache.get('both.com'))!.storeId).toBe('s1');
    expect((await cache.listByStore('s1')).map((d) => d.domain)).toEqual(['both.com']);
    expect((await cache.all())).toHaveLength(1);
  });
});
