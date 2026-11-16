import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PeerCertificate } from 'node:tls';
import { DomainService } from '@yourwei/domain-manager/domain_service';
import { DEFAULT_EDGE_CONFIG, challengeHost, formatTxtValue } from '@yourwei/domain-manager/dns_instructions';
import type { DnsLookup } from '@yourwei/domain-manager/dns_verifier';
import type { CertificateProvider } from '@yourwei/domain-manager/ssl_manager';
import { SqliteDomainStore, SQLITE_DOMAIN_SCHEMA_VERSION } from '@yourwei/domain-manager/sqlite_domain_store';
import type { CertificateInfo, DomainConfig, EdgeConfig } from '@yourwei/domain-manager/types';
import { ConsoleTransport, SqliteOutbox, createNotifier, type NotifierService } from '@yourwei/notifications';
import { createLogger, createMetrics } from '@yourwei/observability';
import {
  CaddyCertificateProvider,
  JsonFileContactDirectory,
  Scheduler,
  SqliteNoticeStateStore,
  StaticContactDirectory,
  backupDatabase,
  backupName,
  configFromEnv,
  createOpsHandler,
  createOpsWorker,
  drainNotificationsJob,
  listBackups,
  recheckDomainsJob,
  renewCertificatesJob,
  type TlsProbe,
} from '../src/index';

const DAY = 86_400_000;
const edge: EdgeConfig = { ...DEFAULT_EDGE_CONFIG, ingressIPv4: ['203.0.113.10'], tokenSecret: 'x'.repeat(40) };
const quiet = () => createLogger('t', { level: 'error', sink: () => {} });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let dir: string;
const closers: Array<() => unknown> = [];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'yw-ops-')); });
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
  rmSync(dir, { recursive: true, force: true });
});

describe('Scheduler', () => {
  it('never overlaps runs of one job and counts skipped ticks', async () => {
    const metrics = createMetrics();
    const s = new Scheduler({ logger: quiet(), metrics });
    let concurrent = 0;
    let maxConcurrent = 0;
    let runs = 0;
    s.add({ name: 'slow', intervalMs: 10, jitterMs: 0, async run() {
      concurrent++; maxConcurrent = Math.max(maxConcurrent, concurrent); runs++;
      await sleep(60);
      concurrent--;
    } });
    s.start();
    await sleep(200);
    await s.stop(1000);
    expect(maxConcurrent).toBe(1);
    expect(runs).toBeGreaterThanOrEqual(2);
    expect(metrics.toPrometheus()).toMatch(/ops_job_skipped_total\{job="slow"\} [1-9]/);
    expect(metrics.toPrometheus()).toMatch(/ops_job_runs_total\{job="slow",outcome="ok"\} [1-9]/);
  });

  it('runNow reports skipped while running; failures are recorded, not thrown', async () => {
    const s = new Scheduler({ logger: quiet(), metrics: createMetrics() });
    let release!: () => void;
    s.add({ name: 'a', intervalMs: 60_000, runOnStart: false, run: () => new Promise<void>((r) => { release = r; }) });
    s.add({ name: 'b', intervalMs: 60_000, runOnStart: false, run: async () => { throw new Error('nope'); } });
    const first = s.runNow('a');
    expect(await s.runNow('a')).toBe('skipped');
    release();
    expect(await first).toBe('ok');
    expect(await s.runNow('b')).toBe('error');
    const b = s.status().find((j) => j.name === 'b')!;
    expect(b.lastOutcome).toBe('error');
    expect(b.lastError).toBe('nope');
  });

  it('graceful stop aborts the signal, waits for the in-flight run and runs nothing after', async () => {
    const s = new Scheduler({ logger: quiet(), metrics: createMetrics() });
    const events: string[] = [];
    s.add({ name: 'j', intervalMs: 20, jitterMs: 0, async run({ signal }) {
      events.push('start');
      await new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
      await sleep(30); // finish cleanly
      events.push('end');
    } });
    s.start();
    await sleep(15);
    const { timedOut } = await s.stop(2000);
    expect(timedOut).toEqual([]);
    expect(events).toEqual(['start', 'end']);
    await sleep(60);
    expect(events).toEqual(['start', 'end']);
    expect(await s.runNow('j')).toBe('skipped');
  });

  it('stop gives up after the grace period', async () => {
    const s = new Scheduler({ logger: quiet(), metrics: createMetrics() });
    s.add({ name: 'stuck', intervalMs: 60_000, jitterMs: 0, run: () => new Promise<void>(() => {}) });
    s.start();
    await sleep(10);
    expect((await s.stop(30)).timedOut).toEqual(['stuck']);
  });
});

// ---- domain fixtures -------------------------------------------------------

/** A mutable DNS zone; records "correct" for a domain when `good` contains it. */
function zone() {
  const good = new Set<string>();
  const tokens = new Map<string, string>();
  const miss = () => Object.assign(new Error('nx'), { code: 'ENODATA' });
  const dns: DnsLookup = {
    resolve4: async (h) => (good.has(h) ? ['203.0.113.10'] : Promise.reject(miss())),
    resolveCname: async (h) => (good.has(h) ? [edge.cnameTarget] : Promise.reject(miss())),
    resolveTxt: async (h) => {
      for (const [d, tok] of tokens) if (challengeHost(edge, d) === h && good.has(d)) return [[formatTxtValue(tok)]];
      throw miss();
    },
  };
  return { good, tokens, dns };
}

interface Fixture {
  store: SqliteDomainStore;
  service: DomainService;
  z: ReturnType<typeof zone>;
  notifier: NotifierService;
  transport: ConsoleTransport;
  notices: SqliteNoticeStateStore;
  now: { t: number };
}

async function fixture(certs?: CertificateProvider): Promise<Fixture> {
  const dbPath = join(dir, 'yourwei.db');
  const store = new SqliteDomainStore(dbPath);
  const z = zone();
  const now = { t: Date.UTC(2026, 10, 9) };
  const service = new DomainService({ edge, store, resolvers: [z.dns], now: () => now.t, ...(certs ? { certificates: certs } : {}) });
  const transport = new ConsoleTransport(() => {}, true);
  const notifier = createNotifier({ transport, outboxPath: dbPath, from: 'Yourwei <n@yourwei.store>', now: () => now.t });
  const notices = new SqliteNoticeStateStore(dbPath);
  closers.push(() => store.close(), () => notifier.close(), () => notices.close());
  return { store, service, z, notifier, transport, notices, now };
}

async function addDomain(f: Fixture, domain: string, storeId = 's1') {
  const { config } = await f.service.addDomain({ domain, storeId, merchantAddress: '0x1111111111111111111111111111111111111111' });
  f.z.tokens.set(domain, config.verificationToken);
  return config;
}

const contacts = new StaticContactDirectory({ s1: { email: 'owner@example.com', storeName: 'Shop One' } });

describe('recheckDomains', () => {
  it('sends domain_live on pending -> dns_verified and domain_broken on drift, once per transition', async () => {
    const f = await fixture();
    await addDomain(f, 'shop.example.com');
    const metrics = createMetrics();
    const job = recheckDomainsJob({
      store: f.store, service: f.service, notices: f.notices, contacts, notifier: f.notifier, metrics,
      dashboardUrl: (c) => `https://studio.yourwei.store/stores/${c.storeId}/domains`,
    });
    const run = () => job.run({ signal: new AbortController().signal, logger: quiet() });

    expect(await run()).toMatchObject({ checked: 1, notified: 0 }); // still pending
    f.z.good.add('shop.example.com');
    expect(await run()).toMatchObject({ notified: 1 });
    expect(f.store.get('shop.example.com')!.status).toBe('dns_verified');
    expect(await run()).toMatchObject({ notified: 0 }); // no transition, no repeat

    // dns_verified -> active (cert issued elsewhere) is the same "live" category: silent.
    f.store.put({ ...f.store.get('shop.example.com')!, status: 'active', certificate: { issuer: 'LE', issuedAt: f.now.t, expiresAt: f.now.t + 90 * DAY, ocspStapled: false } });
    expect(await run()).toMatchObject({ notified: 0 });

    f.z.good.delete('shop.example.com');
    expect(await run()).toMatchObject({ notified: 1 });
    expect(f.store.get('shop.example.com')!.status).toBe('misconfigured');
    expect(await run()).toMatchObject({ notified: 0 });

    f.z.good.add('shop.example.com');
    expect(await run()).toMatchObject({ notified: 1 }); // live again is a new transition

    await f.notifier.drainOutbox();
    expect(f.transport.sent.map((e) => e.subject)).toEqual([
      'shop.example.com is live',
      'Action needed: DNS for shop.example.com changed',
      'shop.example.com is live',
    ]);
    expect(f.transport.sent[1]!.text).toContain('https://studio.yourwei.store/stores/s1/domains');
    expect(f.transport.sent.every((e) => e.to === 'owner@example.com')).toBe(true);
    expect(metrics.toPrometheus()).toContain('ops_domain_notifications_total{template="domain_live"} 2');
  });

  it('does not email about domains that were already live before the worker first saw them', async () => {
    const f = await fixture();
    await addDomain(f, 'old.example.com');
    f.z.good.add('old.example.com');
    await f.service.verifyDomain('old.example.com'); // became live before the worker existed
    const job = recheckDomainsJob({ store: f.store, service: f.service, notices: f.notices, contacts, notifier: f.notifier, metrics: createMetrics() });
    expect(await job.run({ signal: new AbortController().signal, logger: quiet() })).toMatchObject({ notified: 0 });
  });

  it('a crash after enqueue but before recording re-enqueues the same key (deduped)', async () => {
    const f = await fixture();
    await addDomain(f, 'shop.example.com');
    const job = recheckDomainsJob({ store: f.store, service: f.service, notices: f.notices, contacts, notifier: f.notifier, metrics: createMetrics() });
    const run = () => job.run({ signal: new AbortController().signal, logger: quiet() });
    await run();
    f.z.good.add('shop.example.com');
    await run();
    f.notices.db.exec("UPDATE ops_domain_notices SET category = 'none', seq = 0"); // the record write was lost
    expect(await run()).toMatchObject({ notified: 0 }); // enqueue was deduped
    expect(f.notifier.outbox.counts().pending).toBe(1);
  });

  it('defers the email when the store has no contact, sends once one appears', async () => {
    const f = await fixture();
    await addDomain(f, 'shop.example.com', 's2');
    const file = join(dir, 'contacts.json');
    const dirContacts = new JsonFileContactDirectory(file);
    const job = recheckDomainsJob({ store: f.store, service: f.service, notices: f.notices, contacts: dirContacts, notifier: f.notifier, metrics: createMetrics() });
    const run = () => job.run({ signal: new AbortController().signal, logger: quiet() });
    await run();
    f.z.good.add('shop.example.com');
    expect(await run()).toMatchObject({ notified: 0, missingContact: 1 });
    writeFileSync(file, JSON.stringify({ s2: { email: 'two@example.com', storeName: 'Two' } }));
    expect(await run()).toMatchObject({ notified: 1 });
  });
});

// ---- certificates ----------------------------------------------------------

class FakeProvider implements CertificateProvider {
  fail = false;
  issued: string[] = [];
  constructor(private readonly now: () => number) {}
  async issue(domain: string): Promise<CertificateInfo> {
    this.issued.push(domain);
    if (this.fail) throw new Error('ACME rate limited');
    return { issuer: 'Test CA', issuedAt: this.now(), expiresAt: this.now() + 90 * DAY, ocspStapled: false };
  }
  async inspect(): Promise<CertificateInfo | null> { return null; }
}

describe('renewCertificates', () => {
  it('renews only active domains inside the window (and issues first certs), notifies failures once a day', async () => {
    const now = { t: Date.UTC(2026, 10, 9) };
    const provider = new FakeProvider(() => now.t);
    const f = await fixture(provider);
    f.now.t = now.t;
    const mk = (domain: string, status: DomainConfig['status'], expiresInDays?: number): DomainConfig => ({
      domain, storeId: 's1', merchantAddress: '0x1111111111111111111111111111111111111111', status,
      verificationToken: 't', primary: false, canonicalWww: false, createdAt: 1, verifiedAt: 2,
      ...(expiresInDays !== undefined ? { certificate: { issuer: 'LE', issuedAt: 1, expiresAt: now.t + expiresInDays * DAY, ocspStapled: false } } : {}),
    });
    f.store.put(mk('fresh.example.com', 'active', 60));
    f.store.put(mk('due.example.com', 'active', 10));
    f.store.put(mk('new.example.com', 'dns_verified'));
    f.store.put(mk('pending.example.com', 'pending_dns'));
    const metrics = createMetrics();
    const job = renewCertificatesJob({ store: f.store, service: f.service, contacts, notifier: f.notifier, metrics, now: () => now.t });
    const run = () => job.run({ signal: new AbortController().signal, logger: quiet() });

    expect(await run()).toMatchObject({ due: 2, renewed: 2, failed: 0 });
    expect(provider.issued.sort()).toEqual(['due.example.com', 'new.example.com']);
    expect(f.store.get('due.example.com')!.certificate!.expiresAt).toBe(now.t + 90 * DAY);
    expect(f.store.get('new.example.com')!.status).toBe('active');

    // Failure path.
    now.t += 70 * DAY; f.now.t = now.t;
    provider.fail = true;
    const r = await run();
    expect(r).toMatchObject({ failed: 3, notified: 3 });
    expect(f.store.get('due.example.com')!.status).toBe('error');
    const r2 = await run(); // an hour later: retried (error + verifiedAt), not re-emailed
    expect(r2).toMatchObject({ failed: 3, notified: 0 });
    expect(metrics.toPrometheus()).toContain('ops_cert_renewals_total{outcome="error"} 6');
    await f.notifier.drainOutbox();
    expect(f.transport.sent.filter((e) => e.subject.startsWith('Certificate renewal failed'))).toHaveLength(3);
    expect(f.transport.sent[0]!.text).toContain('ACME rate limited');
  });
});

describe('CaddyCertificateProvider', () => {
  const cert = (over: Partial<PeerCertificate> = {}) => ({
    subject: { CN: 'shop.example.com' }, issuer: { O: "Let's Encrypt", CN: 'R11' },
    subjectaltname: 'DNS:shop.example.com', valid_from: 'Nov  1 00:00:00 2026 GMT', valid_to: 'Jan 30 00:00:00 2027 GMT',
    ...over,
  }) as unknown as PeerCertificate;
  const now = () => Date.UTC(2026, 10, 9);

  it('inspect reads validity from the handshake, with SNI = domain on the configured host', async () => {
    const seen: unknown[] = [];
    const probe: TlsProbe = async (o) => { seen.push(o); return { cert: cert(), authorized: true, ocspStapled: true }; };
    const p = new CaddyCertificateProvider({ probe, connectHost: '127.0.0.1', now });
    expect(await p.inspect('shop.example.com')).toEqual({
      issuer: "Let's Encrypt", issuedAt: Date.UTC(2026, 10, 1), expiresAt: Date.UTC(2027, 0, 30), ocspStapled: true,
    });
    expect(seen[0]).toMatchObject({ host: '127.0.0.1', port: 443, servername: 'shop.example.com' });
  });

  it('inspect returns null for an untrusted chain, a hostname mismatch or an expired cert', async () => {
    const mk = (r: Awaited<ReturnType<TlsProbe>>) => new CaddyCertificateProvider({ probe: async () => r, now });
    expect(await mk({ cert: cert(), authorized: false, ocspStapled: false }).inspect('shop.example.com')).toBeNull();
    expect(await mk({ cert: cert({ subjectaltname: 'DNS:other.com', subject: { CN: 'other.com' } as never }), authorized: true, ocspStapled: false }).inspect('shop.example.com')).toBeNull();
    expect(await mk({ cert: cert({ valid_to: 'Jan  1 00:00:00 2026 GMT' }), authorized: true, ocspStapled: false }).inspect('shop.example.com')).toBeNull();
  });

  it('issue triggers an HTTPS request, then polls until Caddy presents a valid cert, or times out', async () => {
    let t = now();
    let calls = 0;
    const fetched: string[] = [];
    const probe: TlsProbe = async () => (++calls < 3 ? { cert: null, authorized: false, ocspStapled: false } : { cert: cert(), authorized: true, ocspStapled: false });
    const p = new CaddyCertificateProvider({
      probe, now: () => t, sleep: async (ms) => { t += ms; }, pollIntervalMs: 1000, issueTimeoutMs: 10_000,
      fetch: async (u) => { fetched.push(u); throw new Error('TLS not ready'); },
    });
    expect((await p.issue('shop.example.com')).issuer).toBe("Let's Encrypt");
    expect(fetched).toEqual(['https://shop.example.com/']);
    const never = new CaddyCertificateProvider({
      probe: async () => ({ cert: null, authorized: false, ocspStapled: false }), now: () => t, sleep: async (ms) => { t += ms; },
      issueTimeoutMs: 5000, fetch: async () => new Response(null),
    });
    await expect(never.issue('shop.example.com')).rejects.toThrow(/did not present a valid certificate/);
  });
});

// ---- backups ---------------------------------------------------------------

describe('backupDatabase', () => {
  function liveDb() {
    const path = join(dir, 'live.db');
    const db = new Database(path, { create: true, strict: true });
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)');
    const ins = db.query('INSERT INTO t (v) VALUES ($v)');
    for (let i = 0; i < 200; i++) ins.run({ v: `row-${i}` });
    closers.push(() => db.close());
    return { path, db };
  }

  it('VACUUM INTO a timestamped file that opens, passes integrity_check and holds the data (WAL included)', async () => {
    const { path } = liveDb();
    const r = await backupDatabase({ dbPath: path, backupDir: join(dir, 'b'), now: () => Date.UTC(2026, 10, 9, 12, 0, 0, 123) });
    expect(r.name).toBe('yourwei-20261109T120000123Z.db');
    expect(r.bytes).toBeGreaterThan(0);
    const copy = new Database(r.path, { readonly: true });
    expect((copy.query('SELECT COUNT(*) AS n FROM t').get() as { n: number }).n).toBe(200);
    copy.close();
  });

  it('keeps the newest N, never touches other files, and calls the upload hook', async () => {
    const { path } = liveDb();
    const b = join(dir, 'b');
    let t = Date.UTC(2026, 10, 9);
    const uploads: string[] = [];
    await backupDatabase({ dbPath: path, backupDir: b, now: () => t });
    writeFileSync(join(b, 'notes.txt'), 'keep me');
    for (let i = 0; i < 4; i++) {
      t += 6 * 3600_000;
      await backupDatabase({ dbPath: path, backupDir: b, keep: 3, now: () => t, upload: async (f) => { uploads.push(f.name); } });
    }
    const kept = listBackups(b);
    expect(kept).toHaveLength(3);
    expect(kept[2]).toBe(backupName(t));
    expect(existsSync(join(b, 'notes.txt'))).toBe(true);
    expect(uploads).toHaveLength(4);
  });

  it('refuses a corrupt source and leaves no bad backup behind', async () => {
    const bad = join(dir, 'bad.db');
    writeFileSync(bad, Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(4096, 0xab)]));
    await expect(backupDatabase({ dbPath: bad, backupDir: join(dir, 'b') })).rejects.toThrow();
    expect(existsSync(join(dir, 'b')) ? readdirSync(join(dir, 'b')).filter((n) => n.endsWith('.db')) : []).toEqual([]);
  });
});

// ---- shared file, drain, server -------------------------------------------

describe('shared YOURWEI_DB_PATH file', () => {
  for (const order of ['domain-store-first', 'outbox-first'] as const) {
    it(`SqliteDomainStore and the outbox coexist (${order})`, () => {
      const path = join(dir, `shared-${order}.db`);
      const openStore = () => new SqliteDomainStore(path);
      const openOutbox = () => new SqliteOutbox(path);
      const [a, b] = order === 'domain-store-first' ? [openStore(), openOutbox()] : [openOutbox(), openStore()];
      const notices = new SqliteNoticeStateStore(path);
      a.close(); b.close(); notices.close();
      // Reopen in the other order: neither refuses the file.
      const outbox = new SqliteOutbox(path);
      const store = new SqliteDomainStore(path);
      closers.push(() => store.close(), () => outbox.close());
      expect((store.db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SQLITE_DOMAIN_SCHEMA_VERSION);
      const versions = store.db.query('SELECT component, version FROM yourwei_schema_versions ORDER BY component').all();
      expect(versions).toEqual([{ component: 'notification_outbox', version: 1 }, { component: 'ops_domain_notices', version: 1 }]);
    });
  }
});

describe('drainNotifications job', () => {
  it('drains the outbox and exports depth', async () => {
    const transport = new ConsoleTransport(() => {}, true);
    const notifier = createNotifier({ transport, outboxPath: join(dir, 'o.db'), from: 'n@yourwei.store' });
    closers.push(() => notifier.close());
    for (let i = 0; i < 3; i++) await notifier.send({ to: `m${i}@example.com`, template: 'domain_live', data: { storeName: 'S', domain: 'a.example.com' } });
    const metrics = createMetrics();
    const job = drainNotificationsJob({ notifier, metrics, batch: 2 });
    expect(await job.run({ signal: new AbortController().signal, logger: quiet() })).toMatchObject({ sent: 3, pending: 0 });
    expect(transport.sent).toHaveLength(3);
    expect(metrics.toPrometheus()).toContain('ops_notification_outbox{status="sent"} 3');
  });
});

describe('ops server + worker wiring', () => {
  const env = (extra: Record<string, string> = {}) => ({
    YOURWEI_DB_PATH: join(dir, 'w.db'), YOURWEI_BACKUP_DIR: join(dir, 'backups'), YOURWEI_CONTACTS_FILE: join(dir, 'c.json'),
    YOURWEI_DOMAIN_TOKEN_SECRET: 'x'.repeat(40), YOURWEI_INGRESS_IPV4: '203.0.113.10', NOTIFY_FROM: 'n@yourwei.store',
    OPS_METRICS_TOKEN: 'm'.repeat(32), LOG_LEVEL: 'error', ...extra,
  });

  it('validates env', () => {
    expect(configFromEnv({})).toMatchObject({ host: '127.0.0.1', port: 3024, backupKeep: 28, dbPath: './data/yourwei.db' });
    expect(() => configFromEnv({ OPS_DISABLED_JOBS: 'nope' })).toThrow();
    expect(() => configFromEnv({ OPS_METRICS_TOKEN: 'short' })).toThrow();
    expect(() => configFromEnv({ YOURWEI_DASHBOARD_DOMAIN_URL: 'https://evil.com/x' })).toThrow();
  });

  it('serves /__healthz and a token-guarded /__metrics; runs a backup; closes cleanly', async () => {
    const w = createOpsWorker({ env: env({ OPS_DISABLED_JOBS: 'recheckDomains,renewCertificates' }), transport: new ConsoleTransport(() => {}) });
    closers.push(() => w.close());
    expect(w.scheduler.status().map((j) => j.name)).toEqual(['backupDatabase', 'drainNotifications']);
    expect(await w.scheduler.runNow('backupDatabase')).toBe('ok');
    const health = w.handler(new Request('http://127.0.0.1:3024/__healthz'));
    expect(health.status).toBe(200);
    expect((await health.json()).jobs[0]).toMatchObject({ name: 'backupDatabase', lastOutcome: 'ok' });
    expect(w.handler(new Request('http://h/__metrics')).status).toBe(401);
    const m = w.handler(new Request('http://h/__metrics', { headers: { authorization: `Bearer ${'m'.repeat(32)}` } }));
    expect(await m.text()).toContain('ops_job_runs_total{job="backupDatabase",outcome="ok"} 1');
    await w.close();
    expect(w.handler(new Request('http://h/__healthz')).status).toBe(503);
  });

  it('/__metrics is 404 without a token configured', () => {
    const s = new Scheduler({ logger: quiet(), metrics: createMetrics() });
    expect(createOpsHandler({ scheduler: s, metrics: createMetrics(), logger: quiet() })(new Request('http://h/__metrics')).status).toBe(404);
  });
});
