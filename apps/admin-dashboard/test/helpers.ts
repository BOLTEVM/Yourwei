import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSqliteAuthService, type SignatureVerifierClient } from '@yourwei/auth';
import { DEFAULT_EDGE_CONFIG, InMemoryDomainStore, type CertificateProvider, type DnsLookup, type EdgeConfig } from '@yourwei/domain-manager';
import { SqliteOutbox } from '@yourwei/notifications';
import { createLogger } from '@yourwei/observability';
import { createAdminServer } from '../src/index';
import type { OpsStatusSource } from '../src/ops_status';

export const ORIGIN = 'https://admin.test';
export const OPERATOR = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
export const STRANGER = '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359';
export const TOKEN = 'break-glass-'.padEnd(48, 'z');
export const edge: EdgeConfig = { ...DEFAULT_EDGE_CONFIG, ingressIPv4: ['203.0.113.10', '203.0.113.11'], tokenSecret: 'q'.repeat(40) };
export const T0 = 1_800_000_000_000;

/**
 * viem is not a dependency of this app, so tests cannot produce real ECDSA
 * signatures. The auth package falls back to `publicClients[chainId]` (the
 * EIP-1271 path) when ECDSA recovery fails; this fake accepts exactly
 * `fakeSignature(address)`. Everything else in SIWE (nonce, domain, URI,
 * chain, expiry, single use) runs for real.
 */
export function fakeSignature(address: string): `0x${string}` {
  return `0x${address.slice(2).toLowerCase()}ab`;
}
const fakeVerifier: SignatureVerifierClient = {
  verifyMessage: async ({ address, signature }) => signature === fakeSignature(address),
};

export interface SetupOptions {
  token?: string;
  operators?: string[];
  resolvers?: DnsLookup[];
  certificates?: CertificateProvider;
  ops?: OpsStatusSource;
}

export function setup(opts: SetupOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'yw-admin-'));
  let clock = T0;
  const now = () => clock;
  const lines: string[] = [];
  const logger = createLogger('admin-test', { level: 'debug', sink: (l) => lines.push(l) });
  const auth = createSqliteAuthService({
    dbPath: ':memory:',
    cookieSecret: 'c'.repeat(40),
    allowedDomains: ['admin.test'],
    allowedChainIds: [1],
    allowedUriOrigins: [ORIGIN],
    publicClients: { 1: fakeVerifier },
  });
  const outbox = new SqliteOutbox(join(dir, 'yourwei.db'), { now });
  const store = new InMemoryDomainStore();
  const handler = createAdminServer({
    auth,
    operators: opts.operators ?? [OPERATOR],
    breakGlassToken: opts.token,
    edge,
    store,
    outbox,
    ops: opts.ops,
    resolvers: opts.resolvers,
    certificates: opts.certificates,
    logger,
    now,
  });

  interface CallOpts { body?: unknown; cookie?: string; token?: string; origin?: string | null }
  const call = (method: string, path: string, o: CallOpts = {}) => {
    const headers: Record<string, string> = {};
    if (o.cookie) headers.cookie = o.cookie;
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.origin !== null && o.origin !== undefined) headers.origin = o.origin;
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    return handler(new Request(`${ORIGIN}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) }));
  };

  /** Full SIWE round trip through the HTTP routes. Returns the verify response and the cookie pair. */
  async function signIn(address: string) {
    const n = await call('POST', '/auth/nonce', { body: { address, chainId: 1 }, origin: ORIGIN });
    if (n.status !== 200) throw new Error(`nonce failed ${n.status} ${await n.text()}`);
    const { message } = (await n.json()) as { message: string };
    const res = await call('POST', '/auth/verify', { body: { message, signature: fakeSignature(address) }, origin: ORIGIN });
    const setCookie = res.headers.get('set-cookie');
    return { res, cookie: setCookie ? setCookie.split(';')[0]! : undefined };
  }

  return {
    dir,
    auth,
    outbox,
    store,
    handler,
    call,
    signIn,
    lines,
    logs: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>),
    advance: (ms: number) => {
      clock += ms;
    },
    close() {
      outbox.close();
      auth.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
