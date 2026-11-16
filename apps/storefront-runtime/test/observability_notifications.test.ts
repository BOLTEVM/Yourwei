import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import type { DomainConfig, DomainStore } from '@yourwei/domain-manager';
import { ConsoleTransport, createNotifier, type NotifierService, type SendOptions } from '@yourwei/notifications';
import { createLogger, createMetrics, type Metrics } from '@yourwei/observability';
import { stripeSignatureHeader, type Hex } from '@yourwei/payment-rails';
import { FakeChainClient, FixedRateOracle, makeEscrowCreatedLog } from '@yourwei/payment-rails/testing';
import { PageLayoutTreeSchema, atelierEarthTheme, type PageLayoutTree, type SiteManifest } from '@yourwei/site-builder';
import {
  SqliteOrderStore,
  createCommerceRouter,
  createOrderPaidNotifier,
  type CommerceOptions,
  type OrderPaidEvent,
} from '../src/commerce';
import { createEdgeHandler, edgeRouteLabel } from '../src/edge_handler';
import { createOrderLinkSigner } from '../src/order_link';
import { loadServerConfig, ServerConfigError } from '../src/server';
import { InMemoryPublishedSiteStore } from '../src/site_store';

const STORE = 's1';
const HOST = 'shop.example.test';
const OTHER_HOST = 'other.example.test';
const ORIGIN = `https://${HOST}`;
const T0 = Date.UTC(2026, 10, 9, 12, 0, 0);
const ESCROW = '0x00000000000000000000000000000000000E5c20' as const;
const MERCHANT = '0x1111111111111111111111111111111111111111' as const;
const BUYER = '0x2222222222222222222222222222222222222222' as const;
const WHSEC = 'whsec_test';
const SECRET = 'o'.repeat(40);
const METRICS_TOKEN = 'm'.repeat(40);
const BUYER_EMAIL = 'buyer@example.com';
const MERCHANT_EMAIL = 'owner@shop.example.test';

const page = (storeId: string, slug: string, title: string): PageLayoutTree =>
  PageLayoutTreeSchema.parse({
    pageId: `p_${storeId}_${slug}`, storeId, slug, title, themeConfig: atelierEarthTheme,
    seo: { title },
    header: { id: 'h', type: 'HEADER', order: 0, props: { logoText: title } },
    footer: { id: 'f', type: 'FOOTER', order: 1, props: {} },
    blocks: [],
  });

function siteManifest(storeId = STORE, name = 'Test Artisan'): SiteManifest {
  return {
    storeId,
    storeName: name,
    pages: [page(storeId, 'home', name), page(storeId, 'about', `About ${name}`)],
    products: [
      { productId: 'mug', slug: 'moon-mug', title: 'Moon Mug', description: 'Wheel-thrown.', priceCents: 2500, currency: 'USD', kind: 'physical', inventory: 50 },
      { productId: 'ebook', slug: 'glaze-guide', title: 'Glaze Guide', description: 'PDF.', priceCents: 1000, currency: 'USD', kind: 'digital', inventory: null },
    ],
    services: [{ serviceId: 'consult', title: 'Studio consult', durationMinutes: 60, depositCents: 5000, timezone: 'America/New_York' }],
    legal: {},
    payments: { fiat: true, crypto: true, merchantAddress: MERCHANT, chainId: 1, escrowAddress: ESCROW },
    contactEmail: MERCHANT_EMAIL,
  };
}

function domainStore(map: Record<string, string>): DomainStore {
  return {
    get: (d) => (map[d] ? ({ domain: d, storeId: map[d]!, status: 'active', canonicalWww: false, primary: true } as unknown as DomainConfig) : undefined),
  };
}

// ---------------------------------------------------------------------------
// Route labels

describe('edgeRouteLabel', () => {
  const label = (path: string, method = 'GET') => edgeRouteLabel(new Request(`${ORIGIN}${path}`, { method }));

  test('maps paths to templates only', () => {
    const cases: Array<[string, string]> = [
      ['/', '/'],
      ['/about', '/:page'],
      ['/products/moon-mug', '/products/:slug'],
      ['/legal/privacy', '/legal/:kind'],
      ['/legal/cookies', 'other'],
      ['/sitemap.xml', '/sitemap.xml'],
      ['/robots.txt', '/robots.txt'],
      ['/__tls/ask?token=abc&domain=x.com', '/__tls/ask'],
      ['/__healthz', '/__healthz'],
      ['/__metrics', '/__metrics'],
      ['/api/commerce/quote', '/api/commerce/quote'],
      ['/api/commerce/checkout/crypto/confirm', '/api/commerce/checkout/crypto/confirm'],
      ['/api/commerce/webhooks/stripe', '/api/commerce/webhooks/stripe'],
      [`/api/commerce/orders/ord_${'a'.repeat(32)}`, '/api/commerce/orders/:orderId'],
      ['/api/commerce/orders/anything-at-all', '/api/commerce/orders/:orderId'],
      ['/api/commerce/nope', 'other'],
      [`/order/ord_${'b'.repeat(32)}?t=secret`, '/order/:orderId'],
      ['/order/not-an-id', 'other'],
      ['/a/b/c', 'other'],
      ['/%2e%2e/etc/passwd', 'other'],
      ['/about/', 'other'],
      ['/UPPER', 'other'],
    ];
    for (const [path, want] of cases) expect([path, label(path)]).toEqual([path, want]);
  });

  test('a random-path flood stays inside a small fixed label set', () => {
    const allowed = new Set([
      '/', '/:page', '/products/:slug', '/legal/:kind', '/sitemap.xml', '/robots.txt', '/favicon.ico', '/__tls/ask', '/__healthz',
      '/__metrics', '/order/:orderId', '/api/commerce/orders/:orderId', 'other',
      ...['quote', 'checkout/fiat', 'checkout/crypto', 'checkout/crypto/confirm', 'bookings/availability', 'bookings/hold', 'webhooks/stripe'].map((r) => `/api/commerce/${r}`),
    ]);
    const seen = new Set<string>();
    const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789-_./%~';
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let i = 0; i < 5000; i++) {
      const segs = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () =>
        Array.from({ length: 1 + Math.floor(rnd() * 20) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join(''));
      const prefix = ['', 'api/commerce/', 'products/', 'legal/', 'order/'][Math.floor(rnd() * 5)]!;
      seen.add(label(`/${prefix}${segs.join('/')}`));
    }
    for (const l of seen) expect(allowed.has(l)).toBe(true);
    expect(seen.size).toBeLessThanOrEqual(allowed.size);
  });

  test('edge metrics never carry raw paths or hosts under a flood', async () => {
    const metrics = createMetrics({ maxSeriesPerMetric: 200 });
    const sites = new InMemoryPublishedSiteStore(() => T0);
    await sites.publish(siteManifest(), 'alice');
    const handler = createEdgeHandler({ domains: domainStore({ [HOST]: STORE }), sites, metrics, renderRevision: 't' });
    for (let i = 0; i < 300; i++) {
      const host = i % 3 === 0 ? `rand${i}.example.test` : HOST;
      await handler(new Request(`https://${host}/zz-${i}-secretpath/${i}?q=${i}`, { headers: { host } }));
      await handler(new Request(`https://${host}/p${i}`, { headers: { host } }));
    }
    const text = metrics.toPrometheus();
    expect(text).not.toContain('secretpath');
    expect(text).not.toContain('rand3');
    expect(text).not.toContain('/p1"');
    expect(metrics.droppedSeries()).toBe(0);
    expect(text).toContain('yourwei_edge_http_requests_total{method="GET",route="/:page",status="404"}');
    expect(text).toContain('yourwei_edge_not_found_total{kind="unknown_host"} 200');
    expect(text).toContain('yourwei_edge_not_found_total{kind="page"}');
  });
});

// ---------------------------------------------------------------------------
// /__metrics

describe('/__metrics', () => {
  async function edge(token?: string) {
    const metrics = createMetrics();
    const sites = new InMemoryPublishedSiteStore(() => T0);
    return createEdgeHandler({ domains: domainStore({}), sites, metrics, ...(token ? { metricsToken: token } : {}) });
  }

  test('is 404 when EDGE_METRICS_TOKEN is unset', async () => {
    const h = await edge();
    expect((await h(new Request('http://127.0.0.1:8080/__metrics', { headers: { authorization: `Bearer ${METRICS_TOKEN}` } }))).status).toBe(404);
  });

  test('requires the bearer token', async () => {
    const h = await edge(METRICS_TOKEN);
    const url = 'http://127.0.0.1:8080/__metrics';
    expect((await h(new Request(url))).status).toBe(401);
    expect((await h(new Request(url, { headers: { authorization: `Bearer ${'x'.repeat(40)}` } }))).status).toBe(401);
    expect((await h(new Request(url, { headers: { authorization: METRICS_TOKEN } }))).status).toBe(401);
    expect((await h(new Request(url, { method: 'POST', headers: { authorization: `Bearer ${METRICS_TOKEN}` } }))).status).toBe(405);
    await h(new Request('http://127.0.0.1:8080/__healthz'));
    const ok = await h(new Request(url, { headers: { authorization: `Bearer ${METRICS_TOKEN}` } }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    const body = await ok.text();
    expect(body).toContain('yourwei_edge_http_requests_total{method="GET",route="/__healthz",status="200"} 1');
    expect(body).toContain('route="/__metrics",status="401"');
  });

  test('server config validates EDGE_METRICS_TOKEN and YOURWEI_ORDER_LINK_SECRET', () => {
    expect(() => loadServerConfig({ EDGE_METRICS_TOKEN: 'short' })).toThrow(ServerConfigError);
    expect(() => loadServerConfig({ YOURWEI_ORDER_LINK_SECRET: 'short' })).toThrow(ServerConfigError);
    expect(() => loadServerConfig({ NOTIFY_FROM: 'a@b.co\r\nBcc: x@y.z' })).toThrow(ServerConfigError);
    const cfg = loadServerConfig({ EDGE_METRICS_TOKEN: METRICS_TOKEN, YOURWEI_ORDER_LINK_SECRET: SECRET });
    expect(cfg.metricsToken).toBe(METRICS_TOKEN);
    expect(cfg.orderLinkSecret).toBe(SECRET);
    expect(cfg.notifyFrom).toContain('yourwei.store');
    const off = loadServerConfig({});
    expect(off.metricsToken).toBeUndefined();
    expect(off.orderLinkSecret).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Notifications from commerce

describe('order notifications', () => {
  let clock: number;
  let store: SqliteOrderStore;
  let chain: FakeChainClient;
  let notifier: NotifierService;
  let metrics: Metrics;
  let logLines: string[];
  let events: OrderPaidEvent[];
  let current: SiteManifest;
  const links = createOrderLinkSigner({ secret: SECRET, now: () => clock });

  beforeEach(() => {
    clock = T0;
    store = new SqliteOrderStore(':memory:');
    chain = new FakeChainClient();
    notifier = createNotifier({ transport: new ConsoleTransport(() => {}), outboxPath: ':memory:', from: 'Yourwei <n@yourwei.store>', now: () => clock });
    metrics = createMetrics();
    logLines = [];
    events = [];
    current = siteManifest();
  });
  afterEach(() => {
    notifier.close();
    store.close();
  });

  function build(over: Partial<CommerceOptions> = {}, enqueue: OrderPaidNotifierEnqueue = (n) => notifier.enqueue(n)) {
    const logger = createLogger('test', { sink: (l) => logLines.push(l), level: 'debug' });
    const notify = createOrderPaidNotifier({
      notifier: { enqueue },
      catalog: { getLive: async (id) => (id === current.storeId ? current : undefined) },
      orderPath: links.path,
      metrics,
      logger,
    });
    return createCommerceRouter({
      catalog: { getLive: async (id) => (id === current.storeId ? current : undefined) },
      orders: store,
      stripe: {
        secretKey: 'sk_test_123',
        webhookSecret: WHSEC,
        successUrl: (o) => `${ORIGIN}/?checkout=success&order=${o}&t=${links.issue(o)}`,
        cancelUrl: `${ORIGIN}/?checkout=cancelled`,
        fetch: (async () => new Response(JSON.stringify({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' }), { status: 200 })) as unknown as typeof fetch,
      },
      crypto: {
        rpcUrl: 'http://127.0.0.1:1',
        chainId: 1,
        escrowAddress: ESCROW,
        priceOracle: new FixedRateOracle({ answer: 2000_00000000n, decimals: 8, chainId: 1 }, { now: () => clock }),
        publicClient: chain,
      },
      now: () => clock,
      metrics,
      log: (level, msg, data) => logger[level](msg, data),
      onOrderPaid: async (ev) => {
        events.push(ev);
        await notify(ev);
      },
      ...over,
    });
  }
  type OrderPaidNotifierEnqueue = (n: SendOptions) => Promise<{ id: number; deduped: boolean }>;

  async function call(h: ReturnType<typeof build>, path: string, body?: unknown, init: { raw?: string; headers?: Record<string, string>; host?: string; storeId?: string } = {}) {
    const method = body === undefined && init.raw === undefined ? 'GET' : 'POST';
    const req = new Request(`${ORIGIN}/api/commerce/${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
      body: method === 'GET' ? undefined : init.raw ?? JSON.stringify(body),
    });
    const res = (await h(req, { storeId: init.storeId ?? STORE, host: init.host ?? HOST }))!;
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  function stripeEvent(orderId: string, id = 'evt_1', over: Record<string, unknown> = {}) {
    return JSON.stringify({
      id,
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_test_1', client_reference_id: orderId, payment_status: 'paid', amount_total: 6000, currency: 'usd', payment_intent: 'pi_1', metadata: { storeId: STORE, orderId }, ...over } },
    });
  }
  const deliver = (h: ReturnType<typeof build>, payload: string, init: { host?: string; storeId?: string } = {}) =>
    call(h, 'webhooks/stripe', undefined, { raw: payload, headers: { 'stripe-signature': stripeSignatureHeader(payload, WHSEC, Math.floor(clock / 1000)) }, ...init });

  async function fiatOrder(h: ReturnType<typeof build>) {
    const r = await call(h, 'checkout/fiat', { items: [{ productId: 'mug', qty: 2 }, { productId: 'ebook', qty: 1 }], email: BUYER_EMAIL });
    expect(r.status).toBe(200);
    return r.body.orderId as string;
  }

  async function mine(orderId: string, hash: Hex) {
    const o = (await store.getOrder(orderId, clock))!;
    chain.addReceipt(hash, {
      status: 'success', to: ESCROW, blockNumber: chain.head + 1n,
      logs: [makeEscrowCreatedLog({
        escrowAddress: ESCROW, escrowId: o.crypto!.escrowId, orderId, merchant: MERCHANT, buyer: BUYER,
        amount: BigInt(o.crypto!.quotedWei), carrierOracleRequired: o.crypto!.carrierOracleRequired, timeoutSeconds: BigInt(o.crypto!.timeoutSeconds),
      })],
    }, BigInt(Math.floor(clock / 1000)));
  }

  const rows = () => notifier.outbox.list();

  test('Stripe webhook replays enqueue order_paid exactly once per recipient', async () => {
    const h = build();
    const orderId = await fiatOrder(h);
    const payload = stripeEvent(orderId);
    expect((await deliver(h, payload)).status).toBe(200);
    expect((await deliver(h, payload)).status).toBe(200);
    await Promise.all([deliver(h, payload), deliver(h, payload), deliver(h, stripeEvent(orderId, 'evt_2'))]);
    expect(events.length).toBe(1);
    expect(events[0]!.host).toBe(HOST);
    const r = rows();
    expect(r.map((x) => [x.template, x.idempotencyKey, x.email.to])).toEqual([
      ['order_paid', `order_paid:${orderId}:buyer`, BUYER_EMAIL],
      ['order_paid', `order_paid:${orderId}:merchant`, MERCHANT_EMAIL],
    ]);
    // The buyer link is on the store's own domain and its token verifies.
    const buyerHtml = r[0]!.email.html + r[0]!.email.text;
    const m = new RegExp(`https://${HOST.replace(/\./g, '\\.')}/order/${orderId}\\?t=([A-Za-z0-9_.-]+)`).exec(buyerHtml);
    expect(m).not.toBeNull();
    expect(links.verify(orderId, m![1]!)).toBe(true);
    // The merchant copy carries no buyer link.
    expect(r[1]!.email.text).not.toContain('/order/');
    expect(metrics.toPrometheus()).toContain('yourwei_orders_paid_total{rail="fiat"} 1');
    expect(metrics.toPrometheus()).toContain('yourwei_orders_created_total{rail="fiat"} 1');
  });

  test('concurrent crypto confirms notify once; no buyer email on the crypto rail', async () => {
    const h = build();
    const c = await call(h, 'checkout/crypto', { items: [{ productId: 'mug', qty: 1 }], buyerAddress: BUYER });
    const orderId = c.body.orderId as string;
    const hash = ('0x' + 'cd'.repeat(32)) as Hex;
    await mine(orderId, hash);
    const rs = await Promise.all([1, 2, 3, 4].map(() => call(h, 'checkout/crypto/confirm', { orderId, txHash: hash })));
    expect(rs.every((r) => r.status === 200 && r.body.status === 'paid')).toBe(true);
    expect(events.length).toBe(1);
    expect(rows().map((x) => x.idempotencyKey)).toEqual([`order_paid:${orderId}:merchant`]);
    const prom = metrics.toPrometheus();
    expect(prom).toContain('yourwei_notifications_skipped_total{template="order_paid",role="buyer",reason="no_recipient"} 1');
    expect(prom).toContain('yourwei_orders_paid_total{rail="crypto"} 1');
  });

  test('a paid booking deposit enqueues order_paid and booking_confirmed to both parties', async () => {
    const h = build();
    const start = Date.UTC(2026, 10, 10, 15, 0);
    const hold = await call(h, 'bookings/hold', { serviceId: 'consult', start: new Date(start).toISOString(), email: 'client@example.org' });
    expect(hold.status).toBe(200);
    await call(h, 'checkout/crypto', { orderId: hold.body.orderId, buyerAddress: BUYER });
    const hash = ('0x' + 'ef'.repeat(32)) as Hex;
    await mine(hold.body.orderId, hash);
    expect((await call(h, 'checkout/crypto/confirm', { orderId: hold.body.orderId, txHash: hash })).body.status).toBe('paid');
    const r = rows();
    expect(r.map((x) => `${x.template}:${x.email.to}`).sort()).toEqual([
      'booking_confirmed:client@example.org',
      `booking_confirmed:${MERCHANT_EMAIL}`,
      'order_paid:client@example.org',
      `order_paid:${MERCHANT_EMAIL}`,
    ]);
    expect(r.find((x) => x.idempotencyKey === `booking_confirmed:${hold.body.bookingId}:buyer`)).toBeDefined();
    expect(metrics.toPrometheus()).toContain('yourwei_orders_created_total{rail="booking"} 1');
  });

  test('payment succeeds when the outbox throws; failure is logged without addresses and counted', async () => {
    const h = build({}, async () => { throw new Error(`SQLITE_BUSY while inserting for ${BUYER_EMAIL} ?t=abc.def`); });
    const orderId = await fiatOrder(h);
    const res = await deliver(h, stripeEvent(orderId));
    expect(res.status).toBe(200);
    expect((await store.getOrder(orderId, clock))!.status).toBe('paid');
    const prom = metrics.toPrometheus();
    expect(prom).toContain('yourwei_notifications_enqueue_failures_total{template="order_paid",role="buyer"} 1');
    expect(prom).toContain('yourwei_notifications_enqueue_failures_total{template="order_paid",role="merchant"} 1');
    const logs = logLines.join('\n');
    expect(logs).toContain('notification enqueue failed');
    expect(logs).not.toContain(BUYER_EMAIL);
    expect(logs).not.toContain(MERCHANT_EMAIL);
    expect(logs).not.toContain('abc.def');
  });

  test('a throwing onOrderPaid hook never changes the payment response', async () => {
    const h = build({ onOrderPaid: async () => { throw new Error('boom'); } });
    const orderId = await fiatOrder(h);
    expect((await deliver(h, stripeEvent(orderId))).status).toBe(200);
    expect((await store.getOrder(orderId, clock))!.status).toBe('paid');
    expect(metrics.toPrometheus()).toContain('yourwei_order_paid_hook_failures_total 1');

    const c = await call(h, 'checkout/crypto', { items: [{ productId: 'ebook', qty: 1 }], buyerAddress: BUYER });
    const hash = ('0x' + 'ab'.repeat(32)) as Hex;
    await mine(c.body.orderId, hash);
    expect((await call(h, 'checkout/crypto/confirm', { orderId: c.body.orderId, txHash: hash })).body).toEqual({ orderId: c.body.orderId, status: 'paid' });
  });

  test('a webhook delivered to another store domain links only via a verified success_url host', async () => {
    const domains: Record<string, string> = { [HOST]: STORE, [OTHER_HOST]: 's2' };
    const resolveStoreHost = async (storeId: string, host: string) => (domains[host] === storeId ? host : null);
    const h = build({ resolveStoreHost });
    const a = await fiatOrder(h);
    // Arrives on store s2's domain; success_url names s1's real domain.
    await deliver(h, stripeEvent(a, 'evt_a', { success_url: `https://${HOST}/?checkout=success&order=${a}` }), { host: OTHER_HOST, storeId: 's2' });
    expect(events[0]!.host).toBe(HOST);
    // A success_url naming a domain that is not this store's is ignored: no email with a foreign link.
    const b = await fiatOrder(h);
    await deliver(h, stripeEvent(b, 'evt_b', { success_url: `https://${OTHER_HOST}/x` }), { host: OTHER_HOST, storeId: 's2' });
    expect(events[1]!.host).toBeNull();
    expect(rows().filter((x) => x.idempotencyKey.includes(b))).toEqual([]);
    expect(metrics.toPrometheus()).toContain('reason="no_store_domain"');
  });

  test('checkout failures are counted by route and reason code', async () => {
    const h = build();
    await call(h, 'checkout/fiat', { items: [{ productId: 'nope', qty: 1 }], email: BUYER_EMAIL });
    await call(h, 'checkout/crypto/confirm', { orderId: `ord_${'0'.repeat(32)}`, txHash: '0x' + '11'.repeat(32) });
    await deliver(h, 'not json at all');
    const prom = metrics.toPrometheus();
    expect(prom).toContain('yourwei_checkout_failures_total{route="checkout/fiat",reason="unknown_product"} 1');
    expect(prom).toContain('yourwei_checkout_failures_total{route="checkout/crypto/confirm",reason="not_found"} 1');
    expect(prom).toContain('yourwei_checkout_failures_total{route="webhooks/stripe",reason="invalid_json"} 1');
  });
});

// ---------------------------------------------------------------------------
// Order page

describe('order link tokens', () => {
  const id = `ord_${'a'.repeat(32)}`;
  const other = `ord_${'b'.repeat(32)}`;

  test('valid, tampered, wrong order, expired, malformed', () => {
    let now = T0;
    const s = createOrderLinkSigner({ secret: SECRET, ttlMs: 60_000, now: () => now });
    const t = s.issue(id);
    expect(s.verify(id, t)).toBe(true);
    expect(s.verify(other, t)).toBe(false);
    const [exp, mac] = t.split('.') as [string, string];
    const flipped = mac.slice(0, -1) + (mac.endsWith('A') ? 'B' : 'A');
    expect(s.verify(id, `${exp}.${flipped}`)).toBe(false);
    // Extending the expiry invalidates the MAC.
    expect(s.verify(id, `${(parseInt(exp, 36) + 10_000).toString(36)}.${mac}`)).toBe(false);
    expect(s.verify(id, null)).toBe(false);
    expect(s.verify(id, '')).toBe(false);
    expect(s.verify(id, 'x.y')).toBe(false);
    expect(createOrderLinkSigner({ secret: 'p'.repeat(40), now: () => now }).verify(id, t)).toBe(false);
    now += 61_000;
    expect(s.verify(id, t)).toBe(false);
    expect(() => createOrderLinkSigner({ secret: 'short' })).toThrow();
    expect(s.path(id)).toMatch(new RegExp(`^/order/${id}\\?t=[0-9a-z]+\\.[A-Za-z0-9_-]{43}$`));
  });
});

describe('GET /order/:orderId', () => {
  let store: SqliteOrderStore;
  let now: number;
  beforeEach(() => {
    store = new SqliteOrderStore(':memory:');
    now = T0;
  });
  afterEach(() => store.close());

  async function setup() {
    const sites = new InMemoryPublishedSiteStore(() => T0);
    await sites.publish(siteManifest(), 'alice');
    await sites.publish(siteManifest('s2', 'Other Shop'), 'bob');
    const links = createOrderLinkSigner({ secret: SECRET, ttlMs: 3_600_000, now: () => now });
    const handler = createEdgeHandler({
      domains: domainStore({ [HOST]: STORE, [OTHER_HOST]: 's2' }), sites, orders: store, orderLinks: links, now: () => now, renderRevision: 't',
    });
    const mk = async (storeId: string) => {
      const r = await store.createOrder({
        storeId, totalCents: 6000, expiresAt: T0 + 3_600_000, email: BUYER_EMAIL, inventory: {}, now: T0,
        lines: [
          { productId: 'mug', kind: 'product', title: 'Moon <Mug>', qty: 2, unitCents: 2500, lineCents: 5000 },
          { productId: 'ebook', kind: 'product', title: 'Glaze Guide', qty: 1, unitCents: 1000, lineCents: 1000 },
        ],
      });
      if (!r.ok) throw new Error('create failed');
      return r.order.orderId;
    };
    const get = (host: string, path: string) => handler(new Request(`https://${host}${path}`, { headers: { host } }));
    return { handler, links, mk, get };
  }

  test('valid token shows status, lines and total, privately and noindex', async () => {
    const { links, mk, get } = await setup();
    const id = await mk(STORE);
    await store.markPaid({ orderId: id, rail: 'fiat', reference: 'pi_1', now: T0 });
    const res = await get(HOST, links.path(id));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('etag')).toBeNull();
    const html = await res.text();
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(html).toContain(id);
    expect(html).toContain('Paid');
    expect(html).toContain('Moon &lt;Mug&gt;');
    expect(html).not.toContain('Moon <Mug>');
    expect(html).toContain('$50.00');
    expect(html).toContain('Total: $60.00 USD');
    expect(html).not.toContain(BUYER_EMAIL);
  });

  test('missing, tampered, foreign-order and expired tokens are all 404', async () => {
    const { links, mk, get } = await setup();
    const id = await mk(STORE);
    const foreign = await mk('s2');
    const t = links.issue(id);
    const expect404 = async (host: string, path: string) => {
      const r = await get(host, path);
      expect([path, r.status]).toEqual([path, 404]);
      expect(r.headers.get('cache-control')).toBe('private, no-store');
      expect(await r.text()).not.toContain('Moon &lt;Mug&gt;');
    };
    await expect404(HOST, `/order/${id}`);
    await expect404(HOST, `/order/${id}?t=${t.slice(0, -2)}xx`);
    await expect404(HOST, `/order/${foreign}?t=${t}`);
    // A valid token for another store's order, presented on this store's domain.
    await expect404(HOST, links.path(foreign));
    await expect404(HOST, `/order/ord_nothex?t=${t}`);
    now += 3_600_001;
    await expect404(HOST, `/order/${id}?t=${t}`);
  });

  test('disabled without orders + orderLinks', async () => {
    const sites = new InMemoryPublishedSiteStore(() => T0);
    await sites.publish(siteManifest(), 'alice');
    const h = createEdgeHandler({ domains: domainStore({ [HOST]: STORE }), sites });
    const links = createOrderLinkSigner({ secret: SECRET });
    const id = `ord_${'c'.repeat(32)}`;
    expect((await h(new Request(`https://${HOST}${links.path(id)}`, { headers: { host: HOST } }))).status).toBe(404);
  });
});
