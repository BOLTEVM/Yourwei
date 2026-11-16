import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  AuthError,
  TokenBucketLimiter,
  assertSameOrigin,
  createAuthRoutes,
  createSqliteAuthService,
  parseSiweMessage,
  buildSiweMessage,
  type SignatureVerifierClient,
  type SqliteAuthService,
  type SqliteAuthServiceOptions,
} from '../src/index.js';

const DOMAIN = 'studio.yourwei.store';
const ORIGIN = `https://${DOMAIN}`;
const SECRET = 'test-cookie-secret-0123456789abcdef!';
const DAY = 24 * 3600_000;
const T0 = Date.UTC(2026, 10, 9, 12);

let dir: string;
let clock: number;
const services: SqliteAuthService[] = [];

function make(extra: Partial<SqliteAuthServiceOptions> = {}): SqliteAuthService {
  const s = createSqliteAuthService({
    dbPath: join(dir, 'auth.db'),
    cookieSecret: SECRET,
    allowedDomains: [DOMAIN],
    allowedChainIds: [1, 9000],
    now: () => clock,
    ...extra,
  });
  services.push(s);
  return s;
}

function withCookie(cookie: string, init: RequestInit = {}): Request {
  const pair = cookie.split(';')[0]!;
  return new Request(`${ORIGIN}/x`, { ...init, headers: { ...(init.headers as Record<string, string>), cookie: pair } });
}

async function signIn(auth: SqliteAuthService, pk = generatePrivateKey(), chainId = 1) {
  const account = privateKeyToAccount(pk);
  const { message } = await auth.createNonce(DOMAIN);
  const text = message(account.address, chainId);
  const signature = await account.signMessage({ message: text });
  const session = await auth.verifySiwe(text, signature);
  return { account, session, text, signature };
}

async function rejects(p: Promise<unknown>): Promise<AuthError> {
  const e = await p.then(() => undefined, (err: unknown) => err);
  expect(e).toBeInstanceOf(AuthError);
  return e as AuthError;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'yw-auth-'));
  clock = T0;
});
afterEach(() => {
  for (const s of services.splice(0)) s.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('construction', () => {
  test('cookie secret must be >= 32 bytes', () => {
    expect(() => make({ cookieSecret: 'short' })).toThrow(/32 bytes/);
  });
  test('refuses a database file shared with another schema', () => {
    const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
    const db = new Database(join(dir, 'auth.db'));
    db.exec('CREATE TABLE custom_domains (domain TEXT)');
    db.close();
    expect(() => make()).toThrow(/dedicated file/);
  });
});

describe('sign-in', () => {
  test('valid sign-in with a local account yields a working cookie', async () => {
    const auth = make();
    const { account, session } = await signIn(auth);
    expect(session.address).toBe(account.address);
    expect(session.expiresAt).toBe(T0 + 7 * DAY);
    expect(session.sessionId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const cookie = auth.sessionCookie(session);
    expect(cookie).toStartWith('__Host-yw_session=');
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) expect(cookie).toContain(attr);
    expect(cookie).not.toContain('Domain=');
    const got = await auth.getSession(withCookie(cookie));
    expect(got?.address).toBe(account.address);
  });

  test('only a hash of the session id is stored', async () => {
    const auth = make();
    const { session } = await signIn(auth);
    const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
    const db = new Database(join(dir, 'auth.db'), { readonly: true });
    const rows = db.query('SELECT id_hash FROM sessions').all() as { id_hash: string }[];
    db.close();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id_hash).not.toContain(session.sessionId);
    expect(rows[0]!.id_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  test('createNonce refuses a domain not in the list', async () => {
    const auth = make();
    expect((await rejects(auth.createNonce('evil.example'))).code).toBe('domain_mismatch');
  });

  test('wrong domain in the signed message', async () => {
    const auth = make();
    const account = privateKeyToAccount(generatePrivateKey());
    const { message } = await auth.createNonce(DOMAIN);
    const m = parseSiweMessage(message(account.address, 1));
    const forged = buildSiweMessage({ ...m, domain: 'evil.example' });
    const e = await rejects(auth.verifySiwe(forged, await account.signMessage({ message: forged })));
    expect(e.code).toBe('domain_mismatch');
  });

  test('URI origin outside the allow list', async () => {
    const auth = make();
    const account = privateKeyToAccount(generatePrivateKey());
    const { message } = await auth.createNonce(DOMAIN);
    const m = parseSiweMessage(message(account.address, 1));
    const forged = buildSiweMessage({ ...m, uri: 'https://evil.example/login' });
    expect((await rejects(auth.verifySiwe(forged, await account.signMessage({ message: forged })))).code).toBe('uri_mismatch');
  });

  test('reused nonce', async () => {
    const auth = make();
    const { text, signature } = await signIn(auth);
    expect((await rejects(auth.verifySiwe(text, signature))).code).toBe('nonce_invalid');
  });

  test('concurrent verifications of one message create one session', async () => {
    const auth = make();
    const account = privateKeyToAccount(generatePrivateKey());
    const { message } = await auth.createNonce(DOMAIN);
    const text = message(account.address, 1);
    const sig = await account.signMessage({ message: text });
    const results = await Promise.allSettled([auth.verifySiwe(text, sig), auth.verifySiwe(text, sig), auth.verifySiwe(text, sig)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  test('unknown nonce', async () => {
    const auth = make();
    const account = privateKeyToAccount(generatePrivateKey());
    const { message } = await auth.createNonce(DOMAIN);
    const m = parseSiweMessage(message(account.address, 1));
    const forged = buildSiweMessage({ ...m, nonce: 'ffffffffffffffff' });
    expect((await rejects(auth.verifySiwe(forged, await account.signMessage({ message: forged })))).code).toBe('nonce_invalid');
  });

  test('expired message (past expiration + skew)', async () => {
    const auth = make();
    const account = privateKeyToAccount(generatePrivateKey());
    const { message } = await auth.createNonce(DOMAIN);
    const text = message(account.address, 1);
    const sig = await account.signMessage({ message: text });
    clock = T0 + 10 * 60_000 + 61_000;
    expect((await rejects(auth.verifySiwe(text, sig))).code).toBe('message_expired');
  });

  test('within clock skew still verifies; not-before in the future is refused', async () => {
    const auth = make();
    const account = privateKeyToAccount(generatePrivateKey());
    let { message } = await auth.createNonce(DOMAIN);
    const m = parseSiweMessage(message(account.address, 1));
    const future = buildSiweMessage({ ...m, notBefore: new Date(T0 + 5 * 60_000).toISOString() });
    expect((await rejects(auth.verifySiwe(future, await account.signMessage({ message: future })))).code).toBe('message_not_yet_valid');
    const skewed = buildSiweMessage({ ...m, issuedAt: new Date(T0 + 30_000).toISOString() });
    await auth.verifySiwe(skewed, await account.signMessage({ message: skewed }));
    ({ message } = await auth.createNonce(DOMAIN));
    const tooFar = buildSiweMessage({ ...parseSiweMessage(message(account.address, 1)), issuedAt: new Date(T0 + 120_000).toISOString() });
    expect((await rejects(auth.verifySiwe(tooFar, await account.signMessage({ message: tooFar })))).code).toBe('message_not_yet_valid');
  });

  test('wrong chain', async () => {
    const auth = make();
    const account = privateKeyToAccount(generatePrivateKey());
    const { message } = await auth.createNonce(DOMAIN);
    expect(() => message(account.address, 137)).toThrow(AuthError);
    const m = parseSiweMessage(message(account.address, 1));
    const forged = buildSiweMessage({ ...m, chainId: 137 });
    expect((await rejects(auth.verifySiwe(forged, await account.signMessage({ message: forged })))).code).toBe('chain_not_allowed');
  });

  test('tampered signature / signature by another key / tampered message', async () => {
    const auth = make();
    const account = privateKeyToAccount(generatePrivateKey());
    const other = privateKeyToAccount(generatePrivateKey());
    const { message } = await auth.createNonce(DOMAIN);
    const text = message(account.address, 1);
    const sig = await account.signMessage({ message: text });
    const flipped = `${sig.slice(0, 10)}${sig[10] === 'a' ? 'b' : 'a'}${sig.slice(11)}` as `0x${string}`;
    expect((await rejects(auth.verifySiwe(text, flipped))).code).toBe('bad_signature');
    expect((await rejects(auth.verifySiwe(text, await other.signMessage({ message: text })))).code).toBe('bad_signature');
    const changed = text.replace('Sign in to Yourwei.', 'Sign in to Yourwei!');
    expect((await rejects(auth.verifySiwe(changed, sig))).code).toBe('bad_signature');
    // the nonce survives failed attempts, so the real signature still works
    expect((await auth.verifySiwe(text, sig)).address).toBe(account.address);
  });

  test('EIP-1271 contract wallet via an injected client for that chain', async () => {
    const wallet = '0x1111111111111111111111111111111111111111' as const;
    const calls: unknown[] = [];
    const client: SignatureVerifierClient = {
      async verifyMessage(args) {
        calls.push(args);
        return args.address === wallet && args.signature === '0xc0ffee';
      },
    };
    const auth = make({ publicClients: { 9000: client } });
    const { message } = await auth.createNonce(DOMAIN);
    const s = await auth.verifySiwe(message(wallet, 9000), '0xc0ffee');
    expect(s.address).toBe(wallet);
    expect(calls).toHaveLength(1);
    // no client configured for chain 1 -> contract signature refused
    const n2 = await auth.createNonce(DOMAIN);
    expect((await rejects(auth.verifySiwe(n2.message(wallet, 1), '0xc0ffee'))).code).toBe('bad_signature');
  });
});

describe('cookies and sessions', () => {
  test('cookie tampering is rejected', async () => {
    const auth = make();
    const { session } = await signIn(auth);
    const cookie = auth.sessionCookie(session).split(';')[0]!;
    const [name, value] = cookie.split('=') as [string, string];
    const [id, mac] = value.split('.') as [string, string];
    const flip = (s: string) => `${s[0] === 'A' ? 'B' : 'A'}${s.slice(1)}`;
    for (const bad of [`${flip(id)}.${mac}`, `${id}.${flip(mac)}`, id, `${id}.`, `${id}.${mac}x`]) {
      expect(await auth.getSession(withCookie(`${name}=${bad}`))).toBeNull();
    }
    // a DB leak (session id hash) or a different secret does not forge a cookie
    const other = createSqliteAuthService({ dbPath: join(dir, 'other.db'), cookieSecret: `${SECRET}-other`, allowedDomains: [DOMAIN], allowedChainIds: [1], now: () => clock });
    services.push(other);
    expect(await other.getSession(withCookie(cookie))).toBeNull();
  });

  test('expiry, sliding renewal and the hard cap', async () => {
    const auth = make();
    const { session } = await signIn(auth);
    const req = () => withCookie(auth.sessionCookie(session));
    // early in the TTL: no renewal
    clock = T0 + 1 * DAY;
    expect((await auth.getSession(req()))!.expiresAt).toBe(T0 + 7 * DAY);
    // past half: slides to now + 7d
    clock = T0 + 4 * DAY;
    expect((await auth.getSession(req()))!.expiresAt).toBe(T0 + 11 * DAY);
    // keep using it: never past created + 30d
    for (let d = 8; d <= 29; d += 4) {
      clock = T0 + d * DAY;
      expect(await auth.getSession(req())).not.toBeNull();
    }
    clock = T0 + 29 * DAY;
    expect((await auth.getSession(req()))!.expiresAt).toBe(T0 + 30 * DAY);
    clock = T0 + 30 * DAY;
    expect(await auth.getSession(req())).toBeNull();
  });

  test('an idle session expires after 7 days', async () => {
    const auth = make();
    const { session } = await signIn(auth);
    clock = T0 + 7 * DAY;
    expect(await auth.getSession(withCookie(auth.sessionCookie(session)))).toBeNull();
  });

  test('logout revokes the session', async () => {
    const auth = make();
    const { session } = await signIn(auth);
    const cookie = auth.sessionCookie(session);
    expect(await auth.logout(withCookie(cookie))).toBe(true);
    expect(await auth.getSession(withCookie(cookie))).toBeNull();
    expect(auth.clearCookie()).toContain('Max-Age=0');
  });

  test('cookieDomain switches to the __Secure- prefix', async () => {
    const auth = make({ cookieDomain: 'yourwei.store' });
    const { session } = await signIn(auth);
    const c = auth.sessionCookie(session);
    expect(c).toStartWith('__Secure-yw_session=');
    expect(c).toContain('Domain=yourwei.store');
    expect(await auth.getSession(withCookie(c))).not.toBeNull();
  });
});

describe('roles', () => {
  const A = privateKeyToAccount(generatePrivateKey()).address;
  const B = privateKeyToAccount(generatePrivateKey()).address;
  const C = privateKeyToAccount(generatePrivateKey()).address;

  test('hierarchy owner > editor > viewer through requireRole', async () => {
    const auth = make();
    const owner = await signIn(auth);
    const editor = await signIn(auth);
    const viewer = await signIn(auth);
    const stranger = await signIn(auth);
    expect(await auth.claimStore('s1', owner.account.address)).toBe(true);
    await auth.grantRole('s1', editor.account.address, 'editor', owner.account.address);
    await auth.grantRole('s1', viewer.account.address, 'viewer', owner.account.address);
    const req = (x: { session: Parameters<SqliteAuthService['sessionCookie']>[0] }) => withCookie(auth.sessionCookie(x.session));

    for (const min of ['viewer', 'editor', 'owner'] as const) await auth.requireRole(req(owner), 's1', min);
    await auth.requireRole(req(editor), 's1', 'editor');
    expect((await rejects(auth.requireRole(req(editor), 's1', 'owner'))).status).toBe(403);
    await auth.requireRole(req(viewer), 's1', 'viewer');
    expect((await rejects(auth.requireRole(req(viewer), 's1', 'editor'))).status).toBe(403);
    expect((await rejects(auth.requireRole(req(stranger), 's1', 'viewer'))).status).toBe(403);
    expect((await rejects(auth.requireRole(req(owner), 's2', 'viewer'))).status).toBe(403); // roles are per store
    expect((await rejects(auth.requireRole(new Request(`${ORIGIN}/x`), 's1', 'viewer'))).status).toBe(401);
  });

  test('only owners grant or revoke; addresses are case-insensitive', async () => {
    const auth = make();
    await auth.claimStore('s1', A);
    await auth.grantRole('s1', B, 'editor', A.toLowerCase());
    expect(await auth.roleFor('s1', B.toLowerCase())).toBe('editor');
    expect((await rejects(auth.grantRole('s1', C, 'viewer', B))).status).toBe(403);
    expect((await rejects(auth.revokeRole('s1', A, B))).status).toBe(403);
    expect((await rejects(auth.grantRole('s1', C, 'admin' as 'owner', A))).status).toBe(400);
    await auth.revokeRole('s1', B, A);
    expect(await auth.roleFor('s1', B)).toBeNull();
  });

  test('claim only works on an unowned store', async () => {
    const auth = make();
    expect(await auth.claimStore('s1', A)).toBe(true);
    expect(await auth.claimStore('s1', B)).toBe(false);
    expect(await auth.roleFor('s1', B)).toBeNull();
  });

  test('claimPolicy can veto a claim', async () => {
    const auth = make({ claimPolicy: (_store, addr) => addr === A });
    expect((await rejects(auth.claimStore('s1', B))).status).toBe(403);
    expect(await auth.claimStore('s1', A)).toBe(true);
  });

  test('last-owner protection', async () => {
    const auth = make();
    await auth.claimStore('s1', A);
    expect((await rejects(auth.revokeRole('s1', A, A))).code).toBe('last_owner');
    expect((await rejects(auth.grantRole('s1', A, 'editor', A))).code).toBe('last_owner');
    await auth.grantRole('s1', B, 'owner', A);
    await auth.grantRole('s1', A, 'viewer', B); // two owners: demotion allowed
    expect(await auth.roleFor('s1', A)).toBe('viewer');
    expect((await rejects(auth.revokeRole('s1', B, B))).code).toBe('last_owner');
  });

  test('every change is audited', async () => {
    const auth = make();
    await auth.claimStore('s1', A);
    await auth.grantRole('s1', B, 'viewer', A);
    await auth.grantRole('s1', B, 'editor', A);
    await auth.revokeRole('s1', B, A);
    await rejects(auth.revokeRole('s1', A, A));
    const log = await auth.auditLog('s1');
    expect(log.map((e) => [e.action, e.oldRole, e.newRole])).toEqual([
      ['claim', null, 'owner'],
      ['grant', null, 'viewer'],
      ['change', 'viewer', 'editor'],
      ['revoke', 'editor', null],
    ]);
    expect(log.every((e) => e.actor === A.toLowerCase())).toBe(true);
  });

  test('claim race across processes: exactly one owner', async () => {
    make().close(); // create the schema first
    const accounts = Array.from({ length: 6 }, () => privateKeyToAccount(generatePrivateKey()).address);
    const worker = join(import.meta.dir, 'fixtures', 'claim_worker.ts');
    const procs = accounts.map((a) => Bun.spawn([process.execPath, worker, join(dir, 'auth.db'), 'race', a], { stdout: 'pipe', stderr: 'pipe' }));
    const outs = await Promise.all(procs.map(async (p) => {
      const out = await new Response(p.stdout).text();
      const err = await new Response(p.stderr).text();
      expect(await p.exited).toBe(0);
      if (err.trim()) console.error(err);
      return out;
    }));
    expect(outs.filter((o) => o === 'won')).toHaveLength(1);
    expect(outs.filter((o) => o === 'lost')).toHaveLength(accounts.length - 1);
    const auth = make();
    const members = await auth.listMembers('race');
    expect(members).toHaveLength(1);
    expect(members[0]!.role).toBe('owner');
  });

  test('concurrent in-process claims: one owner', async () => {
    const one = make();
    const two = make();
    const res = await Promise.all([one.claimStore('s9', A), two.claimStore('s9', B), one.claimStore('s9', C)]);
    expect(res.filter(Boolean)).toHaveLength(1);
  });
});

describe('CSRF', () => {
  const post = (headers: Record<string, string>, method = 'POST') => new Request(`${ORIGIN}/auth/verify`, { method, headers });
  test('cases', () => {
    expect(() => assertSameOrigin(post({ origin: ORIGIN }), [ORIGIN])).not.toThrow();
    expect(() => assertSameOrigin(post({ origin: 'https://evil.example' }), [ORIGIN])).toThrow(AuthError);
    expect(() => assertSameOrigin(post({ origin: 'null' }), [ORIGIN])).toThrow(AuthError);
    expect(() => assertSameOrigin(post({ origin: `${ORIGIN}.evil.example` }), [ORIGIN])).toThrow(AuthError);
    expect(() => assertSameOrigin(post({ origin: `http://${DOMAIN}` }), [ORIGIN])).toThrow(AuthError);
    expect(() => assertSameOrigin(post({ origin: `${ORIGIN}/path` }), [ORIGIN])).toThrow(AuthError);
    expect(() => assertSameOrigin(post({ 'sec-fetch-site': 'same-origin' }), [ORIGIN])).not.toThrow();
    expect(() => assertSameOrigin(post({ 'sec-fetch-site': 'same-site' }), [ORIGIN])).toThrow(AuthError);
    expect(() => assertSameOrigin(post({ 'sec-fetch-site': 'cross-site' }), [ORIGIN])).toThrow(AuthError);
    expect(() => assertSameOrigin(post({}), [ORIGIN])).toThrow(AuthError);
    // Origin wins over Sec-Fetch-Site
    expect(() => assertSameOrigin(post({ origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' }), [ORIGIN])).toThrow(AuthError);
    expect(() => assertSameOrigin(post({}, 'GET'), [ORIGIN])).not.toThrow();
  });
});

describe('rate limit', () => {
  test('token bucket refills', () => {
    let t = 0;
    const l = new TokenBucketLimiter({ capacity: 2, refillPerSecond: 1, now: () => t });
    expect(l.take('ip')).toBe(true);
    expect(l.take('ip')).toBe(true);
    expect(l.take('ip')).toBe(false);
    expect(l.take('other')).toBe(true);
    expect(l.retryAfterMs('ip')).toBe(1000);
    t = 1000;
    expect(l.take('ip')).toBe(true);
  });
});

describe('HTTP routes', () => {
  test('nonce -> verify -> me -> logout', async () => {
    const auth = make();
    const routes = createAuthRoutes(auth, { clientIp: () => '1.2.3.4' });
    const account = privateKeyToAccount(generatePrivateKey());
    const h = { origin: ORIGIN, 'content-type': 'application/json' };

    expect(await routes(new Request(`${ORIGIN}/other`))).toBeNull();
    const n = await routes(new Request(`${ORIGIN}/auth/nonce`, { method: 'POST', headers: h, body: JSON.stringify({ address: account.address, chainId: 1 }) }));
    expect(n!.status).toBe(200);
    const { message } = (await n!.json()) as { message: string };
    const signature = await account.signMessage({ message });

    const cross = await routes(new Request(`${ORIGIN}/auth/verify`, { method: 'POST', headers: { ...h, origin: 'https://evil.example' }, body: JSON.stringify({ message, signature }) }));
    expect(cross!.status).toBe(403);

    const v = await routes(new Request(`${ORIGIN}/auth/verify`, { method: 'POST', headers: h, body: JSON.stringify({ message, signature }) }));
    expect(v!.status).toBe(200);
    const cookie = v!.headers.get('set-cookie')!;
    expect(cookie).toStartWith('__Host-yw_session=');

    await auth.claimStore('s1', account.address);
    const me2 = await routes(new Request(`${ORIGIN}/auth/me?storeId=s1`, { headers: { cookie: cookie.split(';')[0]! } }));
    expect(await me2!.json()).toEqual({ address: account.address, expiresAt: T0 + 7 * DAY, role: 'owner' });

    const out = await routes(new Request(`${ORIGIN}/auth/logout`, { method: 'POST', headers: { origin: ORIGIN, cookie: cookie.split(';')[0]! } }));
    expect(out!.headers.get('set-cookie')).toContain('Max-Age=0');
    const me3 = await routes(new Request(`${ORIGIN}/auth/me`, { headers: { cookie: cookie.split(';')[0]! } }));
    expect(me3!.status).toBe(401);
  });

  test('nonce endpoint is rate limited per IP', async () => {
    const auth = make();
    const routes = createAuthRoutes(auth, {
      clientIp: () => '9.9.9.9',
      nonceLimiter: new TokenBucketLimiter({ capacity: 2, refillPerSecond: 0.001, now: () => clock }),
    });
    const body = JSON.stringify({ address: privateKeyToAccount(generatePrivateKey()).address, chainId: 1 });
    const call = () => routes(new Request(`${ORIGIN}/auth/nonce`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body }));
    expect((await call())!.status).toBe(200);
    expect((await call())!.status).toBe(200);
    const limited = await call();
    expect(limited!.status).toBe(429);
    expect(limited!.headers.get('retry-after')).toBeTruthy();
  });
});
