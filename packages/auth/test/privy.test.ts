import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuthError, PrivyVerifier, createAuthRoutes, createSqliteAuthService, privyFromEnv, type SqliteAuthService } from '../src/index.js';

const APP_ID = 'testappid0123456789';
const SECRET = 'privy_app_secret_test_'.padEnd(60, 'x');
const USER = 'did:privy:cm0abcdefghijk';
const EMBEDDED = '0x1111111111111111111111111111111111111111';
const EXTERNAL = '0x2222222222222222222222222222222222222222';
const ORIGIN = 'https://studio.yourwei.store';

let keys: CryptoKeyPair;
let pem = '';
const b64url = (b: ArrayBuffer | Uint8Array) => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString('base64url');

async function jwt(payload: Record<string, unknown>, header: Record<string, unknown> = { alg: 'ES256', typ: 'JWT' }, key = keys.privateKey) {
  const h = b64url(new TextEncoder().encode(JSON.stringify(header)));
  const p = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(sig)}`;
}
const nowSec = () => Math.floor(Date.now() / 1000);
const claims = (over: Record<string, unknown> = {}) => ({ iss: 'privy.io', aud: APP_ID, sub: USER, sid: 'sess1', iat: nowSec() - 10, exp: nowSec() + 3600, ...over });

type Wallets = Array<{ address: string; embedded?: boolean }>;
function fakePrivy(wallets: Wallets, calls: string[] = []): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push(u);
    const auth = new Headers(init?.headers).get('authorization');
    if (auth !== `Basic ${Buffer.from(`${APP_ID}:${SECRET}`).toString('base64')}`) return new Response('no', { status: 401 });
    if (u.endsWith(`/api/v1/apps/${APP_ID}`)) return Response.json({ id: APP_ID, verification_key: pem });
    if (u.endsWith(`/api/v1/users/${encodeURIComponent(USER)}`)) {
      return Response.json({
        id: USER,
        linked_accounts: [
          { type: 'email', address: 'merchant@example.com' },
          ...wallets.map((w) => ({ type: 'wallet', chain_type: 'ethereum', address: w.address, wallet_client_type: w.embedded ? 'privy' : 'metamask', connector_type: w.embedded ? 'embedded' : 'injected' })),
          { type: 'wallet', chain_type: 'solana', address: 'So1anaAddr111111111111111111111111111111111' },
        ],
      });
    }
    return new Response('nf', { status: 404 });
  }) as typeof fetch;
}

beforeAll(async () => {
  keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const spki = Buffer.from(await crypto.subtle.exportKey('spki', keys.publicKey)).toString('base64');
  pem = `-----BEGIN PUBLIC KEY-----\n${spki}\n-----END PUBLIC KEY-----`;
});

describe('PrivyVerifier.verifyAccessToken', () => {
  const v = () => new PrivyVerifier({ appId: APP_ID, appSecret: SECRET, verificationKeyPem: pem });
  it('accepts a valid token', async () => {
    const c = await v().verifyAccessToken(await jwt(claims()));
    expect(c.userId).toBe(USER);
    expect(c.sessionId).toBe('sess1');
  });
  it('fetches the verification key from Privy when not configured, once', async () => {
    const calls: string[] = [];
    const p = new PrivyVerifier({ appId: APP_ID, appSecret: SECRET, fetch: fakePrivy([], calls) });
    await p.verifyAccessToken(await jwt(claims()));
    await p.verifyAccessToken(await jwt(claims()));
    expect(calls.filter((c) => c.includes('/apps/')).length).toBe(1);
  });
  it('rejects wrong issuer, audience, expiry, future iat, subject, alg, signer and garbage', async () => {
    const other = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const cases = [
      await jwt(claims({ iss: 'evil.io' })),
      await jwt(claims({ aud: 'otherapp1234567' })),
      await jwt(claims({ exp: nowSec() - 3600 })),
      await jwt(claims({ iat: nowSec() + 3600 })),
      await jwt(claims({ nbf: nowSec() + 3600 })),
      await jwt(claims({ sub: 'user-1' })),
      await jwt(claims(), { alg: 'none' }),
      await jwt(claims(), undefined, other.privateKey),
      'a.b.c', 'not-a-jwt', '',
    ];
    for (const t of cases) {
      const e = await v().verifyAccessToken(t).then(() => null, (x) => x);
      expect(e).toBeInstanceOf(AuthError);
      expect((e as AuthError).status).toBe(401);
    }
  });
  it('rejects a tampered payload', async () => {
    const t = await jwt(claims());
    const [h, , s] = t.split('.');
    const forged = `${h}.${b64url(new TextEncoder().encode(JSON.stringify(claims({ sub: 'did:privy:attacker000000' }))))}.${s}`;
    expect((await v().verifyAccessToken(forged).then(() => null, (x) => x)).code).toBe('privy_token_invalid');
  });
});

describe('PrivyVerifier identity + wallet choice', () => {
  it('reads Ethereum wallets only and prefers the embedded one', async () => {
    const p = new PrivyVerifier({ appId: APP_ID, appSecret: SECRET, verificationKeyPem: pem, fetch: fakePrivy([{ address: EXTERNAL }, { address: EMBEDDED, embedded: true }]) });
    const id = await p.getIdentity(USER);
    expect(id.wallets.map((w) => w.address)).toEqual([EXTERNAL, EMBEDDED]);
    expect(id.email).toBe('merchant@example.com');
    expect(PrivyVerifier.chooseWallet(id)).toBe(EMBEDDED);
    expect(PrivyVerifier.chooseWallet(id, EXTERNAL.toUpperCase().replace('0X', '0x'))).toBe(EXTERNAL);
    expect(() => PrivyVerifier.chooseWallet(id, '0x3333333333333333333333333333333333333333')).toThrow(/not linked/);
    expect(() => PrivyVerifier.chooseWallet({ userId: USER, wallets: [] })).toThrow(/embedded wallet/);
  });
  it('maps Privy API failures to 502 and unknown users to 401', async () => {
    const down = new PrivyVerifier({ appId: APP_ID, appSecret: SECRET, verificationKeyPem: pem, fetch: (async () => { throw new Error('net'); }) as unknown as typeof fetch });
    expect((await down.getIdentity(USER).then(() => null, (x) => x)).status).toBe(502);
    const missing = new PrivyVerifier({ appId: APP_ID, appSecret: SECRET, verificationKeyPem: pem, fetch: fakePrivy([]) });
    expect((await missing.getIdentity('did:privy:someoneelse00').then(() => null, (x) => x)).status).toBe(401);
  });
  it('config from env: off when unset, refuses partial config', () => {
    expect(privyFromEnv({})).toBeNull();
    expect(() => privyFromEnv({ PRIVY_APP_ID: APP_ID })).toThrow(/SECRET/);
    expect(privyFromEnv({ PRIVY_APP_ID: APP_ID, PRIVY_APP_SECRET: SECRET })?.appId).toBe(APP_ID);
  });
});

describe('POST /auth/privy', () => {
  let dir = '';
  let auth: SqliteAuthService;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'yw-privy-'));
    auth = createSqliteAuthService({
      dbPath: join(dir, 'auth.db'), cookieSecret: 'c'.repeat(40),
      allowedDomains: ['studio.yourwei.store'], allowedChainIds: [1],
    });
  });
  afterAll(() => { auth.close(); rmSync(dir, { recursive: true, force: true }); });

  const routes = (wallets: Wallets) => createAuthRoutes(auth, {
    privy: new PrivyVerifier({ appId: APP_ID, appSecret: SECRET, verificationKeyPem: pem, fetch: fakePrivy(wallets) }),
  });
  const post = (h: ReturnType<typeof createAuthRoutes>, body: unknown, origin = ORIGIN) =>
    h(new Request(`${ORIGIN}/auth/privy`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) }));

  it('issues a normal wallet session for the embedded wallet, usable with roles', async () => {
    const res = (await post(routes([{ address: EMBEDDED, embedded: true }]), { accessToken: await jwt(claims()) }))!;
    expect(res.status).toBe(200);
    const body = await res.json() as { address: string; via: string };
    expect(body).toMatchObject({ address: EMBEDDED, via: 'privy' });
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const session = await auth.getSession(new Request(`${ORIGIN}/x`, { headers: { cookie } }));
    expect(session?.address.toLowerCase()).toBe(EMBEDDED);
    expect(await auth.claimStore('store_privy', EMBEDDED)).toBe(true);
    expect(await auth.roleFor('store_privy', session!.address)).toBe('owner');
  });
  it('asks the client to create a wallet when the user has none', async () => {
    const res = (await post(routes([]), { accessToken: await jwt(claims()) }))!;
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toBe('privy_no_wallet');
  });
  it('refuses a wallet the user does not own, bad tokens, cross-site posts', async () => {
    const h = routes([{ address: EMBEDDED, embedded: true }]);
    expect((await post(h, { accessToken: await jwt(claims()), address: EXTERNAL }))!.status).toBe(403);
    expect((await post(h, { accessToken: await jwt(claims({ aud: 'wrongapp12345678' })) }))!.status).toBe(401);
    expect((await post(h, {}))!.status).toBe(400);
    expect((await post(h, { accessToken: await jwt(claims()) }, 'https://evil.example'))!.status).toBe(403);
  });
  it('is off without Privy config, and /auth/config advertises only the public app id', async () => {
    const off = createAuthRoutes(auth);
    expect((await post(off, { accessToken: 'x' }))!.status).toBe(404);
    const cfg = await (await routes([]))(new Request(`${ORIGIN}/auth/config`))!;
    const text = await cfg!.text();
    expect(JSON.parse(text)).toEqual({ privy: { appId: APP_ID } });
    expect(text).not.toContain('secret');
  });
});
