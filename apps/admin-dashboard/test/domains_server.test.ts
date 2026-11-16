import { afterEach, describe, expect, it } from 'bun:test';
import {
  DomainService,
  deriveVerificationToken,
  formatTxtValue,
  type CertificateProvider,
  type DnsLookup,
} from '@yourwei/domain-manager';
import { AdminDashboard, bearerMatches, domainBadge } from '../src/index';
import { TOKEN, edge, setup as baseSetup } from './helpers';

const MERCHANT = '0x3333333333333333333333333333333333333333';
const APEX = 'artisan.com';
const SUB = 'shop.artisan.com';
const DAY = 86_400_000;
const nx = () => Object.assign(new Error('nx'), { code: 'ENODATA' });

/** Fake public resolver: answers correctly for every name in `good`. */
function fakeDns(good: Set<string>): DnsLookup {
  return {
    resolve4: async (h) => (good.has(h) && h === APEX ? [...edge.ingressIPv4] : Promise.reject(nx())),
    resolveCname: async (h) => (good.has(h) && h !== APEX ? [edge.cnameTarget] : Promise.reject(nx())),
    resolveTxt: async (h) => {
      const d = h.replace(/^_yourwei-verify\./, '');
      return good.has(d) ? [[formatTxtValue(deriveVerificationToken(edge, d, 'store1', MERCHANT))]] : Promise.reject(nx());
    },
  };
}
const brokenDns: DnsLookup = {
  resolve4: async () => Promise.reject(Object.assign(new Error('t'), { code: 'ETIMEOUT' })),
  resolveCname: async () => Promise.reject(Object.assign(new Error('t'), { code: 'ETIMEOUT' })),
  resolveTxt: async () => Promise.reject(Object.assign(new Error('t'), { code: 'ETIMEOUT' })),
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

async function setup(opts: { good?: string[]; resolvers?: DnsLookup[]; certs?: boolean } = {}) {
  const good = new Set(opts.good ?? []);
  const resolvers = opts.resolvers ?? [fakeDns(good), fakeDns(good), fakeDns(good)];
  let clock = 1_800_000_000_000;
  const certificates: CertificateProvider = {
    issue: async () => ({ issuer: 'Test CA', issuedAt: clock, expiresAt: clock + 90 * DAY, ocspStapled: true }),
    inspect: async () => null,
  };
  const x = baseSetup({ token: TOKEN, resolvers, certificates: opts.certs ? certificates : undefined });
  cleanups.push(() => x.close());
  const advance = (ms: number) => {
    clock += ms;
    x.advance(ms);
  };
  const store = x.store;
  const svc = new DomainService({ edge, store, resolvers, certificates, now: () => clock });
  await svc.addDomain({ domain: APEX, storeId: 'store1', merchantAddress: MERCHANT });
  await svc.addDomain({ domain: SUB, storeId: 'store1', merchantAddress: MERCHANT });
  const call = (method: string, path: string, body?: unknown, token: string | null = TOKEN) =>
    x.call(method, path, { body, token: token ?? undefined });
  const list = async () => (await (await call('GET', '/api/stores/store1/domains')).json()).domains as any[];
  return { store, svc, call, list, advance };
}

describe('admin headers', () => {
  it('compares bearer tokens exactly', () => {
    expect(bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(bearerMatches(`Bearer ${TOKEN.slice(0, -1)}`, TOKEN)).toBe(false);
    expect(bearerMatches(`Basic ${TOKEN}`, TOKEN)).toBe(false);
    expect(bearerMatches('Bearer ', TOKEN)).toBe(false);
    expect(bearerMatches(null, TOKEN)).toBe(false);
  });

  it('rejects API calls without credentials, but serves the empty shell', async () => {
    const { call } = await setup();
    const none = await call('GET', '/api/stores/store1/domains', undefined, null);
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toContain('Bearer');
    expect((await call('DELETE', `/api/stores/store1/domains/${APEX}`, undefined, null)).status).toBe(401);

    const shell = await call('GET', '/', undefined, null);
    expect(shell.status).toBe(200);
    const csp = shell.headers.get('content-security-policy')!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toMatch(/script-src 'nonce-/);
    expect(shell.headers.get('x-content-type-options')).toBe('nosniff');
    const html = await shell.text();
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toContain(APEX);
  });

  it('sends CSP + nosniff + request id on JSON responses', async () => {
    const { call } = await setup();
    const res = await call('GET', '/api/stores/store1/domains');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });
});

describe('Domains tab', () => {
  it('lists domains with DNS Pending badges, first domain primary, no SSL', async () => {
    const { list } = await setup();
    const rows = await list();
    expect(rows.map((r) => r.domain)).toEqual([APEX, SUB]);
    expect(rows[0].primary).toBe(true);
    expect(rows.every((r) => r.badge === 'DNS Pending')).toBe(true);
    expect(rows.every((r) => r.sslDaysRemaining === null)).toBe(true);
    expect(rows[0].verificationToken).toBeUndefined();
  });

  it('maps every status to a badge', () => {
    expect(domainBadge('active')).toBe('Active');
    expect(domainBadge('pending_dns')).toBe('DNS Pending');
    expect(domainBadge('dns_verified')).toBe('SSL Provisioning');
    expect(domainBadge('issuing_cert')).toBe('SSL Provisioning');
    expect(domainBadge('misconfigured')).toBe('Misconfigured');
    expect(domainBadge('error')).toBe('Error');
  });

  it('re-verify without a cert provider moves to SSL Provisioning', async () => {
    const { call } = await setup({ good: [APEX] });
    const v = await (await call('POST', `/api/stores/store1/domains/${APEX}/verify`)).json();
    expect(v.verified).toBe(true);
    expect(v.domain.badge).toBe('SSL Provisioning');
    expect(v.records.every((r: { state: string }) => r.state === 'detected')).toBe(true);
  });

  it('re-verify with a cert provider goes Active and counts SSL days down', async () => {
    const { call, list, advance } = await setup({ good: [APEX], certs: true });
    const v = await (await call('POST', `/api/stores/store1/domains/${APEX}/verify`)).json();
    expect(v.domain.badge).toBe('Active');
    expect(v.domain.sslDaysRemaining).toBe(90);
    advance(30 * DAY + 1);
    expect((await list()).find((r) => r.domain === APEX).sslDaysRemaining).toBe(59);
  });

  it('shows Misconfigured with diagnostics when records drift, and resolver outages are not misconfiguration', async () => {
    const good = new Set([SUB]);
    const s = await setup({ resolvers: [fakeDns(good)], certs: true });
    await s.call('POST', `/api/stores/store1/domains/${SUB}/verify`);
    expect((await s.list()).find((r) => r.domain === SUB).badge).toBe('Active');
    good.delete(SUB);
    const v = await (await s.call('POST', `/api/stores/store1/domains/${SUB}/verify`)).json();
    expect(v.domain.badge).toBe('Misconfigured');
    expect(v.diagnostics.length).toBeGreaterThan(0);
    expect(v.domain.lastError).toContain('not found');

    const o = await setup({ resolvers: [brokenDns] });
    const out = await (await o.call('POST', `/api/stores/store1/domains/${APEX}/verify`)).json();
    expect(out.resolverFailure).toBe(true);
    expect(out.domain.badge).toBe('DNS Pending');
  });

  it('switches primary and canonical host', async () => {
    const { call, list } = await setup();
    let res = await call('POST', `/api/stores/store1/domains/${SUB}/primary`);
    expect(res.status).toBe(200);
    let rows = await list();
    expect(rows.filter((r) => r.primary).map((r) => r.domain)).toEqual([SUB]);

    res = await call('PUT', `/api/stores/store1/domains/${APEX}/canonical`, { www: true });
    rows = (await res.json()).domains;
    const apex = rows.find((r: { domain: string }) => r.domain === APEX);
    expect(apex.canonicalWww).toBe(true);
    expect(apex.canonicalHost).toBe(`www.${APEX}`);
    expect((await call('PUT', `/api/stores/store1/domains/${APEX}/canonical`, { www: 'yes' })).status).toBe(400);
  });

  it('removes a domain and promotes a new primary', async () => {
    const { call, list, store } = await setup();
    const res = await call('DELETE', `/api/stores/store1/domains/${APEX}`);
    expect(res.status).toBe(200);
    expect(store.get(APEX)).toBeUndefined();
    const rows = await list();
    expect(rows.map((r) => r.domain)).toEqual([SUB]);
    expect(rows[0].primary).toBe(true);
  });

  it('cannot touch another store’s domains or malformed input', async () => {
    const { call, store } = await setup();
    expect((await call('DELETE', `/api/stores/store2/domains/${APEX}`)).status).toBe(404);
    expect((await call('POST', `/api/stores/store2/domains/${APEX}/primary`)).status).toBe(404);
    expect((await call('POST', `/api/stores/store2/domains/${APEX}/verify`)).status).toBe(404);
    expect(store.get(APEX)).toBeDefined();
    expect((await call('GET', '/api/stores/bad%20id/domains')).status).toBe(400);
    expect((await call('POST', '/api/stores/store1/domains/http%3A%2F%2Fx.com/verify')).status).toBe(400);
    expect((await call('PUT', `/api/stores/store1/domains/${APEX}/canonical`, undefined)).status).toBe(415);
  });
});

describe('ops-worker fields and the problem filter', () => {
  it('shows lastCheckedAt/lastError written by the re-check and filters misconfigured/error across stores', async () => {
    const { call, store } = await setup();
    const apex = store.get(APEX)!;
    store.put({ ...apex, status: 'misconfigured', lastError: 'A record 198.51.100.1 does not point at the edge', lastCheckedAt: 1_800_000_000_000 - 60_000 });
    const sub = store.get(SUB)!;
    store.put({ ...sub, status: 'active', lastCheckedAt: 1_800_000_000_000 - 5_000 });
    store.put({ ...sub, domain: 'other.example', storeId: 'store2', status: 'error', lastError: 'ACME failed', primary: true });

    const all = (await (await call('GET', '/api/domains')).json()).domains as any[];
    expect(all.length).toBe(3);
    const problems = (await (await call('GET', '/api/domains?status=problem')).json()).domains as any[];
    expect(problems.map((r) => [r.storeId, r.domain, r.badge])).toEqual([
      ['store1', APEX, 'Misconfigured'],
      ['store2', 'other.example', 'Error'],
    ]);
    expect(problems[0].lastError).toContain('does not point');
    expect(problems[0].lastCheckedAt).toBe(1_800_000_000_000 - 60_000);
    const onlyErr = (await (await call('GET', '/api/domains?status=error')).json()).domains as any[];
    expect(onlyErr.map((r) => r.domain)).toEqual(['other.example']);
    const store1Mis = (await (await call('GET', '/api/stores/store1/domains?status=misconfigured')).json()).domains as any[];
    expect(store1Mis.map((r) => r.domain)).toEqual([APEX]);
    expect((await call('GET', '/api/domains?status=bogus')).status).toBe(400);
    expect((await call('POST', '/api/domains')).status).toBe(405);
  });
});

describe('AdminDashboard legacy exports', () => {
  it('still produces thermal labels', () => {
    expect(AdminDashboard.generateThermalLabel({ recipientName: 'A', shippingAddress: 'B', trackingNumber: 'T', carrier: 'C' }).widthInches).toBe(4);
  });
});
