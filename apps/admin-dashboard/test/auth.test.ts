import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSqliteAuthService } from '@yourwei/auth';
import { InMemoryDomainStore } from '@yourwei/domain-manager';
import { SqliteOutbox } from '@yourwei/notifications';
import { createNullLogger } from '@yourwei/observability';
import { createAdminServer, parseOperatorAllowlist, toChecksumAddress, validateBreakGlassToken } from '../src/index';
import { adminHandlerFromEnv } from '../src/server';
import { ORIGIN, OPERATOR, STRANGER, TOKEN, edge, fakeSignature, setup } from './helpers';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
function s(opts: Parameters<typeof setup>[0] = {}) {
  const x = setup(opts);
  cleanups.push(() => x.close());
  return x;
}

describe('operator allowlist parsing', () => {
  it('accepts lowercase and valid EIP-55, dedupes, and returns checksummed', () => {
    expect(toChecksumAddress(OPERATOR.toLowerCase())).toBe(OPERATOR);
    const list = parseOperatorAllowlist(` ${OPERATOR.toLowerCase()} , ${STRANGER},${OPERATOR}`);
    expect(list).toEqual([OPERATOR, STRANGER]);
  });

  it('refuses empty lists, non-addresses, bad checksums and the zero address', () => {
    expect(() => parseOperatorAllowlist(undefined)).toThrow(/at least one/);
    expect(() => parseOperatorAllowlist(' , ')).toThrow(/at least one/);
    expect(() => parseOperatorAllowlist('0x1234')).toThrow(/not a 0x address/);
    const badSum = OPERATOR.replace('aAeb', 'AAeb');
    expect(() => parseOperatorAllowlist(badSum)).toThrow(/checksum/);
    expect(() => parseOperatorAllowlist(`0x${'0'.repeat(40)}`)).toThrow(/zero address/);
  });

  it('refuses a short break-glass token and accepts unset', () => {
    expect(validateBreakGlassToken(undefined)).toBeUndefined();
    expect(validateBreakGlassToken('')).toBeUndefined();
    expect(() => validateBreakGlassToken('x'.repeat(31))).toThrow(/at least 32/);
    expect(validateBreakGlassToken(TOKEN)).toBe(TOKEN);
  });

  it('createAdminServer refuses an empty allowlist or a short token', () => {
    const auth = createSqliteAuthService({ dbPath: ':memory:', cookieSecret: 'c'.repeat(40), allowedDomains: ['admin.test'], allowedChainIds: [1] });
    const dir = mkdtempSync(join(tmpdir(), 'yw-admin-'));
    const outbox = new SqliteOutbox(join(dir, 'y.db'));
    cleanups.push(() => {
      outbox.close();
      auth.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const base = { auth, edge, store: new InMemoryDomainStore(), outbox, logger: createNullLogger() };
    expect(() => createAdminServer({ ...base, operators: [] })).toThrow(/YOURWEI_ADMIN_ADDRESSES/);
    expect(() => createAdminServer({ ...base, operators: [OPERATOR], breakGlassToken: 'short' })).toThrow(/at least 32/);
    expect(typeof createAdminServer({ ...base, operators: [OPERATOR] })).toBe('function');
  });
});

describe('adminHandlerFromEnv', () => {
  const baseEnv = (dir: string) => ({
    YOURWEI_ADMIN_ADDRESSES: OPERATOR,
    YOURWEI_AUTH_COOKIE_SECRET: 's'.repeat(40),
    YOURWEI_DOMAIN_TOKEN_SECRET: 'q'.repeat(40),
    YOURWEI_INGRESS_IPV4: '203.0.113.10',
    YOURWEI_DB_PATH: join(dir, 'yourwei.db'),
    YOURWEI_AUTH_DB_PATH: join(dir, 'admin-auth.db'),
    LOG_LEVEL: 'error',
  });

  it('refuses to start on bad configuration before opening anything', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yw-admin-env-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const env = baseEnv(dir);
    expect(() => adminHandlerFromEnv({ ...env, YOURWEI_ADMIN_ADDRESSES: '' })).toThrow(/YOURWEI_ADMIN_ADDRESSES/);
    expect(() => adminHandlerFromEnv({ ...env, YOURWEI_ADMIN_ADDRESSES: 'nope' })).toThrow(/YOURWEI_ADMIN_ADDRESSES/);
    expect(() => adminHandlerFromEnv({ ...env, YOURWEI_ADMIN_TOKEN: 'short-token' })).toThrow(/YOURWEI_ADMIN_TOKEN/);
    expect(() => adminHandlerFromEnv({ ...env, YOURWEI_OPS_URL: 'ftp://x' })).toThrow(/YOURWEI_OPS_URL/);
    expect(() => adminHandlerFromEnv({ ...env, OPS_METRICS_TOKEN: 'short' })).toThrow(/OPS_METRICS_TOKEN/);
    expect(() => adminHandlerFromEnv({ ...env, YOURWEI_AUTH_COOKIE_SECRET: undefined })).toThrow(/YOURWEI_AUTH_COOKIE_SECRET/);
    expect(() => adminHandlerFromEnv({ ...env, YOURWEI_AUTH_DB_PATH: env.YOURWEI_DB_PATH })).toThrow(/dedicated/);
    expect(() => adminHandlerFromEnv({ ...env, YOURWEI_INGRESS_IPV4: undefined })).toThrow(/YOURWEI_INGRESS_IPV4/);
  });

  it('builds with a dedicated auth DB and the admin SIWE domain', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'yw-admin-env-'));
    const built = adminHandlerFromEnv({ ...baseEnv(dir), YOURWEI_ADMIN_TOKEN: TOKEN });
    cleanups.push(() => {
      built.close();
      rmSync(dir, { recursive: true, force: true });
    });
    expect(built.auth.allowedDomains).toEqual(['admin.yourwei.store']);
    expect(built.auth.cookieName).toBe('__Host-yw_session');
    const res = await built.fetch(new Request('https://admin.yourwei.store/api/notifications', { headers: { authorization: `Bearer ${TOKEN}` } }));
    expect(res.status).toBe(200);
    const ops = await (await built.fetch(new Request('https://admin.yourwei.store/api/ops/status', { headers: { authorization: `Bearer ${TOKEN}` } }))).json();
    expect(ops.configured).toBe(false);
  });
});

describe('wallet sign-in restricted to operators', () => {
  it('lets an allowlisted address sign in and use the API', async () => {
    const x = s();
    const { res, cookie } = await x.signIn(OPERATOR);
    expect(res.status).toBe(200);
    expect((await res.json()).operator).toBe(true);
    expect(cookie).toMatch(/^__Host-yw_session=/);
    expect(res.headers.get('set-cookie')).toContain('HttpOnly');

    const me = await (await x.call('GET', '/auth/me', { cookie })).json();
    expect(me).toMatchObject({ address: OPERATOR, operator: true });
    expect((await x.call('GET', '/api/domains', { cookie })).status).toBe(200);
    expect(x.logs().some((l) => l.msg === 'operator signed in')).toBe(true);
  });

  it('refuses a non-allowlisted address with 403 and no session', async () => {
    const x = s();
    const { res, cookie } = await x.signIn(STRANGER);
    expect(res.status).toBe(403);
    expect(cookie).toBeUndefined();
    expect(x.logs().some((l) => l.msg === 'sign-in refused: address is not an operator' && l.level === 'warn')).toBe(true);
  });

  it('re-checks the allowlist on every API call (session from an older allowlist)', async () => {
    const x = s();
    // A valid session for a non-operator, minted straight from the auth service.
    const { message } = await x.auth.createNonce('admin.test').then((n) => ({ message: n.message(STRANGER, 1) }));
    const session = await x.auth.verifySiwe(message, fakeSignature(STRANGER));
    const cookie = x.auth.sessionCookie(session).split(';')[0]!;
    const res = await x.call('GET', '/api/domains', { cookie });
    expect(res.status).toBe(403);
    expect((await (await x.call('GET', '/auth/me', { cookie })).json()).operator).toBe(false);
  });

  it('rejects forged signatures and anonymous API calls', async () => {
    const x = s();
    const n = await (await x.call('POST', '/auth/nonce', { body: { address: OPERATOR, chainId: 1 }, origin: ORIGIN })).json();
    const bad = await x.call('POST', '/auth/verify', { body: { message: n.message, signature: fakeSignature(STRANGER) }, origin: ORIGIN });
    expect(bad.status).toBe(401);
    const anon = await x.call('GET', '/api/domains');
    expect(anon.status).toBe(401);
    expect(anon.headers.get('www-authenticate')).toContain('Bearer');
  });

  it('requires same-origin on sign-in and on cookie-authenticated state changes', async () => {
    const x = s();
    const n = await x.call('POST', '/auth/nonce', { body: { address: OPERATOR, chainId: 1 }, origin: 'https://evil.test' });
    expect(n.status).toBe(403);
    const { cookie } = await x.signIn(OPERATOR);
    const { id } = x.outbox.enqueue('k1', 'order_paid', { from: 'a@yourwei.store', to: 'b@x.com', subject: 's', text: 't', html: 'h', idempotencyKey: 'k1' });
    x.outbox.markFailed(id, 1, 'boom', false);
    expect((await x.call('POST', `/api/notifications/${id}/requeue`, { cookie })).status).toBe(403);
    expect((await x.call('POST', `/api/notifications/${id}/requeue`, { cookie, origin: 'https://evil.test' })).status).toBe(403);
    expect((await x.call('POST', `/api/notifications/${id}/requeue`, { cookie, origin: ORIGIN })).status).toBe(200);
    // Reads with a cookie need no Origin.
    expect((await x.call('GET', '/api/notifications', { cookie })).status).toBe(200);
  });

  it('logs out', async () => {
    const x = s();
    const { cookie } = await x.signIn(OPERATOR);
    expect((await x.call('POST', '/auth/logout', { cookie, origin: ORIGIN })).status).toBe(200);
    expect((await x.call('GET', '/api/domains', { cookie })).status).toBe(401);
  });
});

describe('break-glass token', () => {
  it('works without a browser origin and logs every use', async () => {
    const x = s({ token: TOKEN });
    const res = await x.call('GET', '/api/domains', { token: TOKEN });
    expect(res.status).toBe(200);
    const { id } = x.outbox.enqueue('k2', 'order_paid', { from: 'a@yourwei.store', to: 'b@x.com', subject: 's', text: 't', html: 'h', idempotencyKey: 'k2' });
    x.outbox.markFailed(id, 1, 'boom', false);
    expect((await x.call('POST', `/api/notifications/${id}/requeue`, { token: TOKEN })).status).toBe(200);
    const uses = x.logs().filter((l) => l.msg === 'break-glass admin token used');
    expect(uses.length).toBe(2);
    expect(uses[0]!.level).toBe('warn');
    expect((uses[1]!.fields as Record<string, unknown>).route).toBe('/api/notifications/:id/requeue');
    expect(x.lines.join('\n')).not.toContain(TOKEN);
  });

  it('rejects a wrong bearer (logged) and any bearer when no token is configured', async () => {
    const x = s({ token: TOKEN });
    expect((await x.call('GET', '/api/domains', { token: `${TOKEN}x` })).status).toBe(401);
    expect(x.logs().some((l) => l.msg === 'admin bearer rejected')).toBe(true);
    const y = s();
    expect((await y.call('GET', '/api/domains', { token: TOKEN })).status).toBe(401);
  });
});
