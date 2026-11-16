import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InMemoryDomainStore, type DomainConfig } from '@yourwei/domain-manager';
import { SqliteDomainStore } from '@yourwei/domain-manager/sqlite_domain_store';
import { PageLayoutTreeSchema, atelierEarthTheme } from '@yourwei/site-builder';
import { TokenBucketLimiter, clientIp } from '../src/rate_limiter';
import { createEdgeHandler, type EdgeRateLimitOptions } from '../src/edge_handler';
import { FileLayoutStore } from '../src/file_layout_store';
import { ServerConfigError, describeCommerceEnv, loadServerConfig, startServer } from '../src/server';
import { SqlitePublishedSiteStore } from '../src/site_store';

describe('TokenBucketLimiter', () => {
  it('allows a burst, then refuses with a Retry-After, then refills', () => {
    let t = 0;
    const l = new TokenBucketLimiter({ capacity: 3, refillPerSecond: 0.5, now: () => t });
    expect([1, 2, 3].map(() => l.take('a').allowed)).toEqual([true, true, true]);
    const denied = l.take('a');
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSeconds).toBe(2); // 1 token at 0.5/s
    expect(l.take('b').allowed).toBe(true); // independent key
    t += 2_000;
    expect(l.take('a').allowed).toBe(true);
    expect(l.take('a').allowed).toBe(false);
  });

  it('never accumulates past capacity', () => {
    let t = 0;
    const l = new TokenBucketLimiter({ capacity: 2, refillPerSecond: 100, now: () => t, sweepIntervalMs: 1e12 });
    l.take('a');
    t += 3_600_000;
    expect([1, 2, 3].map(() => l.take('a').allowed)).toEqual([true, true, false]);
  });

  it('caps tracked keys (LRU) under a spoofed-source flood', () => {
    const l = new TokenBucketLimiter({ capacity: 1, refillPerSecond: 1, maxKeys: 100, now: () => 0 });
    for (let i = 0; i < 10_000; i++) l.take(`10.0.${i >> 8}.${i & 255}`);
    expect(l.size).toBe(100);
  });

  it('sweeps idle buckets once they would be full again', () => {
    let t = 0;
    const l = new TokenBucketLimiter({ capacity: 5, refillPerSecond: 1, sweepIntervalMs: 1_000, now: () => t });
    for (let i = 0; i < 50; i++) l.take(`ip${i}`);
    expect(l.size).toBe(50);
    t += 4_000; // not yet full (needs 5s)
    l.sweep();
    expect(l.size).toBe(50);
    t += 1_000;
    l.take('fresh'); // triggers the periodic sweep
    expect(l.size).toBe(1);
  });

  it('rejects nonsense configuration', () => {
    expect(() => new TokenBucketLimiter({ capacity: 0, refillPerSecond: 1 })).toThrow();
    expect(() => new TokenBucketLimiter({ capacity: 1, refillPerSecond: 0 })).toThrow();
  });
});

describe('clientIp', () => {
  const req = (h: Record<string, string>) => new Request('http://x/', { headers: h });

  it('ignores forwarding headers unless trustProxy is set', () => {
    const r = req({ 'x-forwarded-for': '6.6.6.6', 'cf-connecting-ip': '7.7.7.7' });
    expect(clientIp(r, '10.0.0.1')).toBe('10.0.0.1');
    expect(clientIp(r, '10.0.0.1', { trustProxy: false, clientIpHeader: 'cf-connecting-ip' })).toBe('10.0.0.1');
  });

  it('takes the right-most X-Forwarded-For entry added by the trusted proxy', () => {
    const r = req({ 'x-forwarded-for': '1.1.1.1, 9.9.9.9, 203.0.113.7' });
    expect(clientIp(r, '127.0.0.1', { trustProxy: true })).toBe('203.0.113.7');
    expect(clientIp(r, '127.0.0.1', { trustProxy: true, trustedProxyHops: 2 })).toBe('9.9.9.9');
  });

  it('reads a configured single-value header and normalises addresses', () => {
    expect(clientIp(req({ 'cf-connecting-ip': '2001:DB8::1' }), '127.0.0.1', { trustProxy: true, clientIpHeader: 'cf-connecting-ip' })).toBe('2001:db8::1');
    expect(clientIp(req({}), '::ffff:192.0.2.5')).toBe('192.0.2.5');
    expect(clientIp(req({}), '[2001:db8::2]')).toBe('2001:db8::2');
  });

  it('falls back to the socket address when the header is junk, and returns null with nothing usable', () => {
    expect(clientIp(req({ 'x-forwarded-for': '<script>' }), '10.0.0.9', { trustProxy: true })).toBe('10.0.0.9');
    expect(clientIp(req({}), undefined)).toBeNull();
    expect(clientIp(req({}), 'not an ip')).toBeNull();
  });
});

const MERCHANT = '0x1111111111111111111111111111111111111111';
const activeDomain = (domain: string, storeId: string): DomainConfig => ({
  domain, storeId, merchantAddress: MERCHANT, status: 'active', verificationToken: 't', primary: true,
  canonicalWww: false, createdAt: 1, verifiedAt: 1, activatedAt: 1,
});
const layout = (storeId: string, title: string) =>
  PageLayoutTreeSchema.parse({
    pageId: `p_${storeId}`, storeId, slug: 'home', title, themeConfig: atelierEarthTheme, seo: { title },
    header: { id: 'h', type: 'HEADER', order: 0, props: { logoText: title } },
    footer: { id: 'f', type: 'FOOTER', order: 1, props: {} },
    blocks: [],
  });

describe('edge handler rate limiting', () => {
  const build = (rateLimit: EdgeRateLimitOptions) => {
    const domains = new InMemoryDomainStore();
    domains.put(activeDomain('shop.com', 's1'));
    return createEdgeHandler({
      domains,
      layouts: { getPublishedLayout: (id) => (id === 's1' ? layout('s1', 'Shop') : undefined) },
      tlsAskToken: 'a'.repeat(32),
      rateLimit,
    });
  };
  const page = (h: ReturnType<typeof build>, ip: string, headers: Record<string, string> = {}) =>
    h(new Request('http://edge/', { headers: { host: 'shop.com', ...headers } }), { remoteAddress: ip });

  it('429s a client over its bucket with Retry-After, without affecting other clients', async () => {
    let t = 0;
    const h = build({ general: { capacity: 2, refillPerSecond: 0.25 }, now: () => t });
    expect((await page(h, '198.51.100.1')).status).toBe(200);
    expect((await page(h, '198.51.100.1')).status).toBe(200);
    const res = await page(h, '198.51.100.1');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('4');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect((await page(h, '198.51.100.2')).status).toBe(200);
    t += 4_000;
    expect((await page(h, '198.51.100.1')).status).toBe(200);
  });

  it('limits unknown-host floods before any tenant lookup', async () => {
    const h = build({ general: { capacity: 3, refillPerSecond: 1 }, now: () => 0 });
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      codes.push((await h(new Request('http://edge/', { headers: { host: `rnd${i}.com` } }), { remoteAddress: '203.0.113.9' })).status);
    }
    expect(codes).toEqual([404, 404, 404, 429, 429, 429]);
  });

  it('a spoofed X-Forwarded-For does not dodge the limit unless the proxy is trusted', async () => {
    const h = build({ general: { capacity: 1, refillPerSecond: 0.1 }, now: () => 0 });
    expect((await page(h, '203.0.113.5', { 'x-forwarded-for': '1.1.1.1' })).status).toBe(200);
    expect((await page(h, '203.0.113.5', { 'x-forwarded-for': '2.2.2.2' })).status).toBe(429);

    const trusted = build({ trustProxy: true, general: { capacity: 1, refillPerSecond: 0.1 }, now: () => 0 });
    expect((await page(trusted, '127.0.0.1', { 'x-forwarded-for': '1.1.1.1' })).status).toBe(200);
    expect((await page(trusted, '127.0.0.1', { 'x-forwarded-for': '2.2.2.2' })).status).toBe(200);
    expect((await page(trusted, '127.0.0.1', { 'x-forwarded-for': '2.2.2.2' })).status).toBe(429);
  });

  it('/__tls/ask has its own stricter bucket, checked before the token', async () => {
    const h = build({ general: { capacity: 100, refillPerSecond: 100 }, tlsAsk: { capacity: 2, refillPerSecond: 0.5 }, now: () => 0 });
    const ask = (token: string) =>
      h(new Request(`http://edge/__tls/ask?domain=shop.com&token=${token}`), { remoteAddress: '127.0.0.1' });
    expect((await ask('a'.repeat(32))).status).toBe(200);
    expect((await ask('wrong')).status).toBe(403);
    const brute = await ask('guess');
    expect(brute.status).toBe(429);
    expect(brute.headers.get('retry-after')).toBe('2');
    // Storefront traffic from the same IP is unaffected.
    expect((await page(h, '127.0.0.1')).status).toBe(200);
  });

  it('health checks are never limited; clients with no address share one bucket', async () => {
    const h = build({ general: { capacity: 1, refillPerSecond: 0.1 }, now: () => 0 });
    for (let i = 0; i < 5; i++) expect((await h(new Request('http://edge/__healthz'))).status).toBe(200);
    expect((await h(new Request('http://edge/', { headers: { host: 'shop.com' } }))).status).toBe(200);
    expect((await h(new Request('http://edge/', { headers: { host: 'shop.com' } }))).status).toBe(429);
  });

  it('without rateLimit options nothing is limited', async () => {
    const domains = new InMemoryDomainStore();
    domains.put(activeDomain('shop.com', 's1'));
    const h = createEdgeHandler({ domains, layouts: { getPublishedLayout: () => layout('s1', 'Shop') } });
    for (let i = 0; i < 50; i++) expect((await h(new Request('http://edge/', { headers: { host: 'shop.com' } }))).status).toBe(200);
  });

  it('accepts the ask token as a header or a query parameter', async () => {
    const h = build({});
    const ok = 'a'.repeat(32);
    expect((await h(new Request('http://edge/__tls/ask?domain=shop.com', { headers: { 'x-tls-ask-token': ok } }))).status).toBe(200);
    expect((await h(new Request(`http://edge/__tls/ask?domain=shop.com&token=${ok}`))).status).toBe(200);
    expect((await h(new Request('http://edge/__tls/ask?domain=shop.com&token='))).status).toBe(403);
  });
});

describe('server entry', () => {
  let dir: string | undefined;
  afterEach(() => {
    // Best effort: on Windows SqliteOrderStore (commerce) still holds the file
    // after close() (db.transaction() keeps statements alive), so rm can EBUSY.
    if (dir) try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp dir, left for the OS */ }
    dir = undefined;
  });

  it('parses env with safe defaults and rejects weak or malformed values', () => {
    const c = loadServerConfig({});
    expect(c.port).toBe(8080);
    expect(c.host).toBe('127.0.0.1');
    expect(c.tlsAskToken).toBeUndefined();
    expect(c.rateLimit?.trustProxy).toBe(false);
    expect(loadServerConfig({ YOURWEI_RATE_LIMIT: 'off' }).rateLimit).toBeUndefined();
    expect(loadServerConfig({ YOURWEI_TRUST_PROXY: 'true', YOURWEI_CLIENT_IP_HEADER: 'CF-Connecting-IP' }).rateLimit)
      .toMatchObject({ trustProxy: true, clientIpHeader: 'cf-connecting-ip' });
    expect(() => loadServerConfig({ YOURWEI_TLS_ASK_TOKEN: 'short' })).toThrow(ServerConfigError);
    expect(() => loadServerConfig({ PORT: '80; rm -rf /' })).toThrow(ServerConfigError);
    expect(() => loadServerConfig({ YOURWEI_RATE_LIMIT_RPS: '-1' })).toThrow(ServerConfigError);
    expect(() => loadServerConfig({ YOURWEI_CLIENT_IP_HEADER: 'x y' })).toThrow(ServerConfigError);
  });

  it('serves real HTTP requests from one shared SQLite file (domains + published sites)', async () => {
    dir = mkdtempSync(join(tmpdir(), 'yw-edge-'));
    const dbPath = join(dir, 'yourwei.db');
    const seed = new SqliteDomainStore(dbPath);
    seed.put(activeDomain('served.com', 'store_a'));
    seed.close();
    const sites = new SqlitePublishedSiteStore(dbPath);
    await sites.publish({
      storeId: 'store_a', storeName: 'Served', pages: [layout('store_a', 'Served Over HTTP')], products: [], services: [],
      legal: {}, payments: { fiat: true, crypto: false },
    }, 'test');
    sites.close();

    const token = 'z'.repeat(40);
    const cfg = loadServerConfig({ PORT: '0', YOURWEI_DB_PATH: dbPath, YOURWEI_TLS_ASK_TOKEN: token });
    expect(cfg.commerce).toEqual({ stripe: null, crypto: null });
    expect(describeCommerceEnv(cfg.commerce).join(' | ')).toMatch(/fiat rail: DISABLED[\s\S]*crypto rail: DISABLED/);
    const running = startServer(cfg);
    try {
      const base = running.url.href.replace(/\/$/, '');
      const res = await fetch(`${base}/`, { headers: { host: 'served.com' } });
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('Served Over HTTP');
      expect(html).not.toContain('data-action="checkout-fiat"'); // no Stripe env: the rail is not offered
      expect((await fetch(`${base}/missing`, { headers: { host: 'served.com' } })).status).toBe(404);
      expect((await fetch(`${base}/api/commerce/nope`, { method: 'POST', headers: { host: 'served.com' } })).status).toBe(404);
      expect((await fetch(`${base}/`, { headers: { host: 'nobody.com' } })).status).toBe(404);
      expect((await fetch(`${base}/__tls/ask?domain=served.com&token=${token}`)).status).toBe(200);
      expect((await fetch(`${base}/__tls/ask?domain=served.com`)).status).toBe(403);
    } finally {
      await running.stop();
    }
  });

  it('reads payment-rail env all-or-nothing and rejects malformed values', () => {
    const full = loadServerConfig({
      STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x',
      YOURWEI_RPC_URL: 'https://rpc.example', YOURWEI_CHAIN_ID: '9',
      YOURWEI_ESCROW_ADDRESS: '0x' + '1'.repeat(40), YOURWEI_NATIVE_USD_FEED: '0x' + '2'.repeat(40),
    });
    expect(full.commerce.stripe).not.toBeNull();
    expect(full.commerce.crypto?.chainId).toBe(9);
    expect(loadServerConfig({ STRIPE_SECRET_KEY: 'sk_test_x' }).commerce.stripe).toBeNull();
    expect(loadServerConfig({ YOURWEI_RPC_URL: 'https://rpc.example', YOURWEI_CHAIN_ID: '9' }).commerce.crypto).toBeNull();
    expect(() => loadServerConfig({
      YOURWEI_RPC_URL: 'https://rpc.example', YOURWEI_CHAIN_ID: 'nine',
      YOURWEI_ESCROW_ADDRESS: '0x' + '1'.repeat(40), YOURWEI_NATIVE_USD_FEED: '0x' + '2'.repeat(40),
    })).toThrow(ServerConfigError);
  });

  it('FileLayoutStore refuses path-traversal store ids and mismatched files', async () => {
    dir = mkdtempSync(join(tmpdir(), 'yw-layouts-'));
    writeFileSync(join(dir, 'x.json'), JSON.stringify(layout('other', 'Wrong Store')));
    const s = new FileLayoutStore(dir);
    expect(await s.getPublishedLayout('../etc/passwd')).toBeUndefined();
    expect(await s.getPublishedLayout('x')).toBeUndefined();
    expect(await s.getPublishedLayout('missing')).toBeUndefined();
  });
});
