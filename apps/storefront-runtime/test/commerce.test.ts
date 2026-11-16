import { describe, test, expect, beforeEach, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteDomainStore } from '@yourwei/domain-manager/sqlite_domain_store';
import { stripeSignatureHeader, type Hex } from '@yourwei/payment-rails';
import { FakeChainClient, FixedRateOracle, makeEscrowCreatedLog } from '@yourwei/payment-rails/testing';
import { createCommerceRouter, SqliteOrderStore, type CommerceManifest, type CommerceOptions } from '../src/commerce';

const STORE = 'store_1';
const T0 = Date.UTC(2026, 10, 9, 12, 0, 0);
const ESCROW = '0x00000000000000000000000000000000000E5c20' as const;
const MERCHANT = '0x1111111111111111111111111111111111111111' as const;
const BUYER = '0x2222222222222222222222222222222222222222' as const;
const WHSEC = 'whsec_test';
const ORIGIN = 'https://shop.example.test';

function manifest(over: Partial<CommerceManifest> = {}): CommerceManifest {
  return {
    storeId: STORE,
    products: [
      { productId: 'mug', title: 'Stoneware Mug', priceCents: 2500, currency: 'USD', inventory: 3, kind: 'physical' },
      { productId: 'ebook', title: 'Glaze Guide', priceCents: 1000, currency: 'USD', inventory: null, kind: 'digital' },
    ],
    services: [{ serviceId: 'consult', title: 'Studio consult', durationMinutes: 60, depositCents: 5000, timezone: 'America/New_York' }],
    payments: { fiat: true, crypto: true, merchantAddress: MERCHANT, chainId: 1, escrowAddress: ESCROW },
    ...over,
  };
}

interface StripeCall { url: string; headers: Record<string, string>; form: URLSearchParams }

let clock = T0;
let current: CommerceManifest;
let store: SqliteOrderStore;
let chain: FakeChainClient;
let stripeCalls: StripeCall[];
let stripeFail = false;
let handler: (req: Request, ctx: { storeId: string }) => Promise<Response | null>;
const tmp = mkdtempSync(join(tmpdir(), 'yourwei-commerce-'));
afterAll(() => {
  // Windows can hold WAL handles briefly after close(); cleanup is best effort.
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* left in the OS temp dir */
  }
});

function build(extra: Partial<CommerceOptions> = {}, orders = store) {
  return createCommerceRouter({
    catalog: { getLive: async (id) => (id === current.storeId ? current : undefined) },
    orders,
    stripe: {
      secretKey: 'sk_test_123',
      webhookSecret: WHSEC,
      successUrl: (o) => `${ORIGIN}/order/${o}`,
      cancelUrl: `${ORIGIN}/cart`,
      fetch: (async (url: string, init: RequestInit) => {
        stripeCalls.push({ url, headers: init.headers as Record<string, string>, form: new URLSearchParams(String(init.body)) });
        if (stripeFail) return new Response('{"error":{"code":"api_error"}}', { status: 500 });
        const n = stripeCalls.length;
        return new Response(JSON.stringify({ id: `cs_test_${n}`, url: `https://checkout.stripe.com/c/pay/cs_test_${n}` }), { status: 200 });
      }) as unknown as typeof fetch,
    },
    crypto: {
      rpcUrl: 'http://127.0.0.1:1',
      chainId: 1,
      escrowAddress: ESCROW,
      priceOracle: new FixedRateOracle({ answer: 2000_00000000n, decimals: 8, chainId: 1 }, { now: () => clock }),
      publicClient: chain,
    },
    now: () => clock,
    ...extra,
  });
}

beforeEach(() => {
  clock = T0;
  current = manifest();
  store = new SqliteOrderStore(':memory:');
  chain = new FakeChainClient();
  stripeCalls = [];
  stripeFail = false;
  handler = build();
});

async function call(path: string, body?: unknown, init: { method?: string; headers?: Record<string, string>; raw?: string; storeId?: string } = {}) {
  const method = init.method ?? (body === undefined && init.raw === undefined ? 'GET' : 'POST');
  const req = new Request(`${ORIGIN}/api/commerce/${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
    body: method === 'GET' || method === 'HEAD' ? undefined : init.raw ?? JSON.stringify(body),
  });
  const res = await handler(req, { storeId: init.storeId ?? STORE });
  if (!res) return { status: 0, body: null as any, res };
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, res };
}

describe('routing and hardening', () => {
  test('returns null outside its prefix and for unknown sub-paths', async () => {
    expect(await handler(new Request(`${ORIGIN}/products/mug`), { storeId: STORE })).toBeNull();
    expect((await call('nope', {})).status).toBe(0);
  });

  test('enforces methods per route', async () => {
    const r = await call('quote', undefined, { method: 'GET' });
    expect(r.status).toBe(405);
    expect(r.res!.headers.get('allow')).toBe('POST');
    const o = await call(`orders/ord_${'0'.repeat(32)}`, {}, { method: 'POST' });
    expect(o.status).toBe(405);
    expect(o.res!.headers.get('allow')).toBe('GET');
  });

  test('JSON only, 32KB cap, generic errors', async () => {
    expect((await call('quote', undefined, { raw: 'items=1', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status).toBe(415);
    expect((await call('quote', undefined, { raw: '{bad' })).body).toEqual({ error: 'invalid_json' });
    const big = JSON.stringify({ items: [{ productId: 'mug', qty: 1 }], pad: 'x'.repeat(33 * 1024) });
    expect((await call('quote', undefined, { raw: big })).status).toBe(413);
    const r = await call('quote', { items: [{ productId: 'mug', qty: 1 }], extra: true });
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ error: 'invalid_request' });
  });

  test('internal failures do not leak details', async () => {
    handler = build({ catalog: { getLive: async () => { throw new Error('db password=hunter2 at /srv/x.ts:12'); } } });
    const r = await call('quote', { items: [{ productId: 'mug', qty: 1 }] });
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).toBe('{"error":"internal_error"}');
  });

  test('unknown store is 404', async () => {
    expect((await call('quote', { items: [{ productId: 'mug', qty: 1 }] }, { storeId: 'other' })).status).toBe(404);
  });
});

describe('quote and price integrity', () => {
  test('prices from the live manifest and merges duplicate lines', async () => {
    const r = await call('quote', { items: [{ productId: 'mug', qty: 1 }, { productId: 'ebook', qty: 2 }, { productId: 'mug', qty: 1 }] });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      lines: [
        { productId: 'mug', title: 'Stoneware Mug', qty: 2, unitCents: 2500, lineCents: 5000 },
        { productId: 'ebook', title: 'Glaze Guide', qty: 2, unitCents: 1000, lineCents: 2000 },
      ],
      subtotalCents: 7000,
      currency: 'USD',
    });
  });

  test('client-sent prices are rejected, not honoured', async () => {
    const r = await call('quote', { items: [{ productId: 'mug', qty: 1, priceCents: 1 }] });
    expect(r.status).toBe(400);
    const f = await call('checkout/fiat', { items: [{ productId: 'mug', qty: 1 }], email: 'a@b.co', totalCents: 1 });
    expect(f.status).toBe(400);
    expect(stripeCalls.length).toBe(0);
  });

  test('a republished price applies to new orders', async () => {
    current = manifest({ products: [{ productId: 'mug', title: 'Stoneware Mug', priceCents: 3100, currency: 'USD', inventory: 3, kind: 'physical' }] });
    const r = await call('quote', { items: [{ productId: 'mug', qty: 1 }] });
    expect(r.body.subtotalCents).toBe(3100);
  });

  test('rejects unknown products, bad quantities and too many lines', async () => {
    expect((await call('quote', { items: [{ productId: 'ghost', qty: 1 }] })).body).toEqual({ error: 'unknown_product', productId: 'ghost' });
    expect((await call('quote', { items: [{ productId: 'ebook', qty: 0 }] })).body.error).toBe('invalid_quantity');
    expect((await call('quote', { items: [{ productId: 'ebook', qty: -1 }] })).body.error).toBe('invalid_quantity');
    expect((await call('quote', { items: [{ productId: 'ebook', qty: 100 }] })).body.error).toBe('invalid_quantity');
    expect((await call('quote', { items: [{ productId: 'ebook', qty: 60 }, { productId: 'ebook', qty: 60 }] })).body.error).toBe('invalid_quantity');
    expect((await call('quote', { items: [{ productId: 'ebook', qty: 1.5 }] })).status).toBe(400);
    expect((await call('quote', { items: Array.from({ length: 51 }, () => ({ productId: 'ebook', qty: 1 })) })).body.error).toBe('too_many_lines');
    expect((await call('quote', { items: [] })).status).toBe(400);
  });

  test('inventory is enforced against stock and open orders', async () => {
    expect((await call('quote', { items: [{ productId: 'mug', qty: 4 }] })).body.error).toBe('insufficient_inventory');
    const a = await call('checkout/fiat', { items: [{ productId: 'mug', qty: 2 }], email: 'a@b.co' });
    expect(a.status).toBe(200);
    const b = await call('checkout/crypto', { items: [{ productId: 'mug', qty: 2 }], buyerAddress: BUYER });
    expect(b.status).toBe(409);
    expect(b.body.error).toBe('insufficient_inventory');
    // When the first order lapses its units come back.
    clock += 40 * 60_000;
    expect((await call('checkout/crypto', { items: [{ productId: 'mug', qty: 3 }], buyerAddress: BUYER })).status).toBe(200);
  });

  test('concurrent checkouts cannot oversell', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => call('checkout/crypto', { items: [{ productId: 'mug', qty: 1 }], buyerAddress: BUYER }))
    );
    expect(results.filter((r) => r.status === 200).length).toBe(3);
    expect(results.filter((r) => r.status === 409).length).toBe(2);
  });
});

describe('fiat checkout + Stripe webhook', () => {
  async function checkout() {
    const r = await call('checkout/fiat', { items: [{ productId: 'mug', qty: 2 }, { productId: 'ebook', qty: 1 }], email: 'buyer@example.com' });
    expect(r.status).toBe(200);
    return r.body as { orderId: string; redirectUrl: string };
  }

  function event(orderId: string, over: Record<string, unknown> = {}, id = 'evt_1', type = 'checkout.session.completed') {
    return JSON.stringify({
      id,
      type,
      data: { object: { id: 'cs_test_1', client_reference_id: orderId, payment_status: 'paid', amount_total: 6000, currency: 'usd', payment_intent: 'pi_1', metadata: { storeId: STORE, orderId }, ...over } },
    });
  }

  async function deliver(payload: string, sigTime = Math.floor(clock / 1000), secret = WHSEC) {
    return call('webhooks/stripe', undefined, { raw: payload, headers: { 'stripe-signature': stripeSignatureHeader(payload, secret, sigTime) } });
  }

  test('creates a Checkout Session from server prices', async () => {
    const { orderId, redirectUrl } = await checkout();
    expect(orderId).toMatch(/^ord_[0-9a-f]{32}$/);
    expect(redirectUrl).toBe('https://checkout.stripe.com/c/pay/cs_test_1');
    const c = stripeCalls[0]!;
    expect(c.headers['Idempotency-Key']).toBe(`yourwei-checkout-${orderId}`);
    expect(c.form.get('client_reference_id')).toBe(orderId);
    expect(c.form.get('metadata[storeId]')).toBe(STORE);
    expect(c.form.get('line_items[0][price_data][unit_amount]')).toBe('2500');
    expect(c.form.get('line_items[0][quantity]')).toBe('2');
    expect(c.form.get('line_items[1][price_data][unit_amount]')).toBe('1000');
    expect(c.form.get('customer_email')).toBe('buyer@example.com');
    expect(c.form.get('success_url')).toBe(`${ORIGIN}/order/${orderId}`);
    expect(Number(c.form.get('expires_at'))).toBeGreaterThanOrEqual(Math.floor(T0 / 1000) + 30 * 60);
    expect((await call(`orders/${orderId}`)).body).toMatchObject({ orderId, status: 'pending_payment', totalCents: 6000 });
  });

  test('rail disabled in manifest or without config', async () => {
    current = manifest({ payments: { fiat: false, crypto: true, merchantAddress: MERCHANT, chainId: 1 } });
    expect((await call('checkout/fiat', { items: [{ productId: 'mug', qty: 1 }], email: 'a@b.co' })).body.error).toBe('rail_disabled');
    current = manifest();
    handler = build({ stripe: undefined });
    expect((await call('checkout/fiat', { items: [{ productId: 'mug', qty: 1 }], email: 'a@b.co' })).body.error).toBe('rail_disabled');
  });

  test('Stripe failure cancels the order and returns a generic 502', async () => {
    stripeFail = true;
    const r = await call('checkout/fiat', { items: [{ productId: 'mug', qty: 3 }], email: 'a@b.co' });
    expect(r.status).toBe(502);
    expect(r.body).toEqual({ error: 'payment_provider_error' });
    stripeFail = false;
    // Inventory was released by the cancellation.
    expect((await call('checkout/fiat', { items: [{ productId: 'mug', qty: 3 }], email: 'a@b.co' })).status).toBe(200);
  });

  test('valid webhook marks the order paid exactly once', async () => {
    const { orderId } = await checkout();
    const payload = event(orderId);
    expect((await deliver(payload)).status).toBe(200);
    expect((await call(`orders/${orderId}`)).body.status).toBe('paid');
    // Replayed event (same id, still inside tolerance) is a no-op.
    expect((await deliver(payload)).status).toBe(200);
    // A second distinct completion event cannot pay again.
    expect((await deliver(event(orderId, {}, 'evt_2'))).status).toBe(200);
    const o = await store.getOrder(orderId, clock);
    expect(o!.status).toBe('paid');
    expect(o!.paymentRef).toBe('pi_1');
  });

  test('concurrent duplicate deliveries pay once', async () => {
    const { orderId } = await checkout();
    const payload = event(orderId);
    const rs = await Promise.all([deliver(payload), deliver(payload), deliver(payload)]);
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect((await store.getOrder(orderId, clock))!.status).toBe('paid');
  });

  test('stale, tampered and wrongly-signed events are rejected', async () => {
    const { orderId } = await checkout();
    const payload = event(orderId);
    expect((await deliver(payload, Math.floor(clock / 1000) - 301)).status).toBe(400);
    expect((await deliver(payload, undefined, 'whsec_attacker')).status).toBe(400);
    const header = stripeSignatureHeader(payload, WHSEC, Math.floor(clock / 1000));
    const tampered = payload.replace('"amount_total":6000', '"amount_total":6001');
    expect((await call('webhooks/stripe', undefined, { raw: tampered, headers: { 'stripe-signature': header } })).status).toBe(400);
    expect((await call('webhooks/stripe', undefined, { raw: payload })).status).toBe(400);
    expect((await call(`orders/${orderId}`)).body.status).toBe('pending_payment');
  });

  test('signed events with the wrong amount, store or status do not pay', async () => {
    const { orderId } = await checkout();
    await deliver(event(orderId, { amount_total: 1 }, 'evt_a'));
    await deliver(event(orderId, { metadata: { storeId: 'store_evil' } }, 'evt_b'));
    await deliver(event(orderId, { payment_status: 'unpaid' }, 'evt_c'));
    await deliver(event(orderId, { currency: 'eur' }, 'evt_d'));
    await deliver(event(orderId, { id: 'cs_other' }, 'evt_e'));
    await deliver(event(`ord_${'f'.repeat(32)}`, {}, 'evt_f'));
    expect((await call(`orders/${orderId}`)).body.status).toBe('pending_payment');
  });

  test('a late but genuine payment pays an expired order; session.expired expires it', async () => {
    const a = await checkout();
    await deliver(event(a.orderId, {}, 'evt_x', 'checkout.session.expired'));
    expect((await call(`orders/${a.orderId}`)).body.status).toBe('expired');
    await deliver(event(a.orderId, {}, 'evt_y'));
    expect((await call(`orders/${a.orderId}`)).body.status).toBe('paid');
  });

  test('other event types are acknowledged', async () => {
    expect((await deliver(JSON.stringify({ id: 'evt_z', type: 'charge.refunded', data: { object: {} } }))).status).toBe(200);
  });
});

describe('crypto checkout + on-chain confirmation', () => {
  async function checkout(items = [{ productId: 'mug', qty: 1 }]) {
    const r = await call('checkout/crypto', { items, buyerAddress: BUYER.toLowerCase() });
    expect(r.status).toBe(200);
    return r.body as { orderId: string; tx: { chainId: number; to: string; data: Hex; value: Hex }; quote: { wei: string; expiresAt: number } };
  }

  async function escrowIdOf(orderId: string): Promise<Hex> {
    return (await store.getOrder(orderId, clock))!.crypto!.escrowId;
  }

  async function mine(orderId: string, over: Partial<Parameters<typeof makeEscrowCreatedLog>[0]> = {}, opts: { hash?: Hex; ts?: number; status?: 'success' | 'reverted'; to?: `0x${string}` } = {}) {
    const o = (await store.getOrder(orderId, clock))!;
    const hash = opts.hash ?? (('0x' + orderId.slice(4).padEnd(64, '0')) as Hex);
    const log = makeEscrowCreatedLog({
      escrowAddress: ESCROW,
      escrowId: o.crypto!.escrowId,
      orderId,
      merchant: MERCHANT,
      buyer: BUYER,
      amount: BigInt(o.crypto!.quotedWei),
      carrierOracleRequired: o.crypto!.carrierOracleRequired,
      timeoutSeconds: BigInt(o.crypto!.timeoutSeconds),
      ...over,
    });
    chain.addReceipt(hash, { status: opts.status ?? 'success', to: opts.to ?? ESCROW, blockNumber: chain.head + 1n, logs: [log] }, BigInt(Math.floor((opts.ts ?? clock) / 1000)));
    return hash;
  }

  test('returns a createEscrow tx with quoted value and physical flag', async () => {
    const { orderId, tx, quote } = await checkout();
    expect(tx.chainId).toBe(1);
    expect(tx.to.toLowerCase()).toBe(ESCROW.toLowerCase());
    expect(tx.data.startsWith('0x')).toBe(true);
    // $25.00 at $2000 = 0.0125 ETH
    expect(quote.wei).toBe('12500000000000000');
    expect(BigInt(tx.value)).toBe(12500000000000000n);
    expect(quote.expiresAt).toBe(T0 + 15 * 60_000);
    const o = (await store.getOrder(orderId, clock))!;
    expect(o.crypto!.carrierOracleRequired).toBe(true);
    expect(o.crypto!.merchant).toBe(MERCHANT);
    const digital = await checkout([{ productId: 'ebook', qty: 1 }]);
    expect((await store.getOrder(digital.orderId, clock))!.crypto!.carrierOracleRequired).toBe(false);
  });

  test('confirm marks paid after on-chain verification, idempotently', async () => {
    const { orderId } = await checkout();
    const hash = await mine(orderId);
    const r = await call('checkout/crypto/confirm', { orderId, txHash: hash });
    expect(r.body).toEqual({ orderId, status: 'paid' });
    expect((await call('checkout/crypto/confirm', { orderId, txHash: hash })).body).toEqual({ orderId, status: 'paid' });
  });

  test('concurrent confirms pay once', async () => {
    const { orderId } = await checkout();
    const hash = await mine(orderId);
    const rs = await Promise.all([1, 2, 3].map(() => call('checkout/crypto/confirm', { orderId, txHash: hash })));
    expect(rs.every((r) => r.status === 200 && r.body.status === 'paid')).toBe(true);
  });

  test('rejects unverified payments', async () => {
    const { orderId } = await checkout();
    const pending = await call('checkout/crypto/confirm', { orderId, txHash: '0x' + 'ee'.repeat(32) });
    expect(pending.status).toBe(409);
    expect(pending.body).toEqual({ error: 'payment_not_verified', reason: 'receipt_not_found' });
    const cases: Array<[Parameters<typeof mine>[1], Parameters<typeof mine>[2], string]> = [
      [{ amount: 1n }, {}, 'underpaid'],
      [{ buyer: MERCHANT }, {}, 'mismatch'],
      [{ merchant: BUYER }, {}, 'mismatch'],
      [{ escrowId: ('0x' + '00'.repeat(32)) as Hex }, {}, 'event_not_found'],
      [{}, { status: 'reverted' }, 'reverted'],
      [{}, { to: MERCHANT }, 'wrong_contract'],
      [{}, { ts: T0 + 16 * 60_000 }, 'quote_expired'],
    ];
    let i = 0;
    for (const [over, opts, reason] of cases) {
      const hash = await mine(orderId, over, { ...opts, hash: ('0x' + (++i).toString(16).padStart(64, '0')) as Hex });
      const r = await call('checkout/crypto/confirm', { orderId, txHash: hash });
      expect(r.body).toEqual({ error: 'payment_not_verified', reason });
    }
    expect((await call(`orders/${orderId}`)).body.status).toBe('pending_payment');
  });

  test("one tx cannot pay another order, and another store's order is invisible", async () => {
    const a = await checkout([{ productId: 'ebook', qty: 1 }]);
    const b = await checkout([{ productId: 'ebook', qty: 1 }]);
    const hashA = await mine(a.orderId);
    expect((await call('checkout/crypto/confirm', { orderId: b.orderId, txHash: hashA })).body.reason).toBe('event_not_found');
    expect((await call('checkout/crypto/confirm', { orderId: a.orderId, txHash: hashA }, { storeId: 'store_2' })).status).toBe(404);
    expect((await call(`orders/${a.orderId}`, undefined, { storeId: 'store_2' })).status).toBe(404);
  });

  test('a tx mined before quote expiry still confirms after the order lapsed', async () => {
    const { orderId } = await checkout();
    const hash = await mine(orderId, {}, { ts: T0 + 60_000 });
    clock = T0 + 60 * 60_000;
    expect((await call(`orders/${orderId}`)).body.status).toBe('expired');
    expect((await call('checkout/crypto/confirm', { orderId, txHash: hash })).body.status).toBe('paid');
  });

  test('rail checks: disabled, chain mismatch, escrow mismatch, bad address, oracle down', async () => {
    current = manifest({ payments: { fiat: true, crypto: false } });
    expect((await call('checkout/crypto', { items: [{ productId: 'mug', qty: 1 }], buyerAddress: BUYER })).body.error).toBe('rail_disabled');
    current = manifest({ payments: { fiat: true, crypto: true, merchantAddress: MERCHANT, chainId: 137 } });
    expect((await call('checkout/crypto', { items: [{ productId: 'mug', qty: 1 }], buyerAddress: BUYER })).body.error).toBe('rail_disabled');
    current = manifest({ payments: { fiat: true, crypto: true, merchantAddress: MERCHANT, chainId: 1, escrowAddress: MERCHANT } });
    expect((await call('checkout/crypto', { items: [{ productId: 'mug', qty: 1 }], buyerAddress: BUYER })).body.error).toBe('rail_disabled');
    current = manifest();
    expect((await call('checkout/crypto', { items: [{ productId: 'mug', qty: 1 }], buyerAddress: '0x123' })).status).toBe(400);
    handler = build({
      crypto: { rpcUrl: 'http://127.0.0.1:1', chainId: 1, escrowAddress: ESCROW, publicClient: chain, priceOracle: { quoteWei: async () => { throw new Error('feed stale'); } } },
    });
    const r = await call('checkout/crypto', { items: [{ productId: 'mug', qty: 3 }], buyerAddress: BUYER });
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ error: 'price_unavailable' });
  });

  test('an order bound to crypto cannot also be paid by card', async () => {
    const { orderId } = await checkout();
    expect((await call('checkout/fiat', { orderId, email: 'a@b.co' })).body.error).toBe('order_not_payable');
  });
});

describe('bookings', () => {
  const at = (h: number, m = 0) => Date.UTC(2026, 10, 10, h, m);

  test('availability lists free slots and hides held ones with buffers', async () => {
    const before = await call('bookings/availability', { serviceId: 'consult', from: at(9), to: at(13) });
    expect(before.status).toBe(200);
    expect(before.body.slots.map((s: { start: string }) => s.start)).toEqual(
      ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '12:00'].map((t) => `2026-11-10T${t}:00.000Z`)
    );
    const h = await call('bookings/hold', { serviceId: 'consult', start: new Date(at(10)).toISOString(), email: 'c@d.co' });
    expect(h.status).toBe(200);
    expect(h.body.bookingId).toMatch(/^bkg_/);
    const after = await call('bookings/availability', { serviceId: 'consult', from: at(9), to: at(13) });
    // 10:00-11:00 held + 15 min buffer blocks 9:00..11:00 starts; 11:30 and 12:00 remain.
    expect(after.body.slots.map((s: { start: string }) => s.start)).toEqual(['2026-11-10T11:30:00.000Z', '2026-11-10T12:00:00.000Z']);
    const order = await call(`orders/${h.body.orderId}`);
    expect(order.body).toMatchObject({ status: 'pending_payment', totalCents: 5000 });
  });

  test('rejects past, overlapping and unknown-service holds', async () => {
    expect((await call('bookings/hold', { serviceId: 'consult', start: T0 - 1, email: 'c@d.co' })).body.error).toBe('slot_in_past');
    expect((await call('bookings/hold', { serviceId: 'nope', start: at(10), email: 'c@d.co' })).status).toBe(404);
    expect((await call('bookings/hold', { serviceId: 'consult', start: at(10), email: 'c@d.co' })).status).toBe(200);
    expect((await call('bookings/hold', { serviceId: 'consult', start: at(10, 30), email: 'e@f.co' })).body.error).toBe('slot_unavailable');
    // Buffer: 11:00 start is within 15 min of the 11:00 end.
    expect((await call('bookings/hold', { serviceId: 'consult', start: at(11), email: 'e@f.co' })).body.error).toBe('slot_unavailable');
    expect((await call('bookings/hold', { serviceId: 'consult', start: at(11, 15), email: 'e@f.co' })).status).toBe(200);
    expect((await call('bookings/availability', { serviceId: 'consult', from: at(0), to: at(0) + 40 * 86_400_000 })).body.error).toBe('range_too_large');
  });

  test('an expired hold frees the slot', async () => {
    expect((await call('bookings/hold', { serviceId: 'consult', start: at(10), email: 'c@d.co' })).status).toBe(200);
    clock += 16 * 60_000;
    expect((await call('bookings/hold', { serviceId: 'consult', start: at(10), email: 'e@f.co' })).status).toBe(200);
  });

  test('double-booking race: only one concurrent hold wins', async () => {
    const rs = await Promise.all(
      ['a@x.co', 'b@x.co', 'c@x.co', 'd@x.co'].map((email) => call('bookings/hold', { serviceId: 'consult', start: at(14), email }))
    );
    expect(rs.filter((r) => r.status === 200).length).toBe(1);
    expect(rs.filter((r) => r.body.error === 'slot_unavailable').length).toBe(3);
  });

  test('double-booking race across two connections on one database file', async () => {
    const path = join(tmp, `race-${Date.now()}.db`);
    const s1 = new SqliteOrderStore(path);
    const s2 = new SqliteOrderStore(path);
    const h1 = build({}, s1);
    const h2 = build({}, s2);
    const req = (email: string) =>
      new Request(`${ORIGIN}/api/commerce/bookings/hold`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ serviceId: 'consult', start: at(15), email }) });
    const [r1, r2] = await Promise.all([h1(req('a@x.co'), { storeId: STORE }), h2(req('b@x.co'), { storeId: STORE })]);
    expect([r1!.status, r2!.status].sort()).toEqual([200, 409]);
    s1.close();
    s2.close();
  });

  test('paying the deposit confirms the booking; a paid booking survives hold expiry', async () => {
    const h = await call('bookings/hold', { serviceId: 'consult', start: at(10), email: 'c@d.co' });
    const pay = await call('checkout/crypto', { orderId: h.body.orderId, buyerAddress: BUYER });
    expect(pay.status).toBe(200);
    const o = (await store.getOrder(h.body.orderId, clock))!;
    expect(o.crypto!.carrierOracleRequired).toBe(false);
    const hash = ('0x' + 'ab'.repeat(32)) as Hex;
    chain.addReceipt(
      hash,
      {
        status: 'success',
        to: ESCROW,
        blockNumber: 1n,
        logs: [makeEscrowCreatedLog({ escrowAddress: ESCROW, escrowId: o.crypto!.escrowId, orderId: o.orderId, merchant: MERCHANT, buyer: BUYER, amount: BigInt(o.crypto!.quotedWei), carrierOracleRequired: false, timeoutSeconds: BigInt(o.crypto!.timeoutSeconds) })],
      },
      BigInt(Math.floor(clock / 1000))
    );
    expect((await call('checkout/crypto/confirm', { orderId: o.orderId, txHash: hash })).body.status).toBe('paid');
    expect((await store.getBookingsForOrder(o.orderId))[0]!.status).toBe('confirmed');
    clock += 60 * 60_000;
    expect((await call('bookings/hold', { serviceId: 'consult', start: at(10), email: 'x@y.co' })).body.error).toBe('slot_unavailable');
  });

  test('deposit can be paid by card through the existing order', async () => {
    const h = await call('bookings/hold', { serviceId: 'consult', start: at(10), email: 'c@d.co' });
    const r = await call('checkout/fiat', { orderId: h.body.orderId, email: 'c@d.co' });
    expect(r.status).toBe(200);
    expect(stripeCalls[0]!.form.get('line_items[0][price_data][unit_amount]')).toBe('5000');
    // Retrying returns the same session.
    expect((await call('checkout/fiat', { orderId: h.body.orderId, email: 'c@d.co' })).body.redirectUrl).toBe(r.body.redirectUrl);
    expect(stripeCalls.length).toBe(1);
  });
});

describe('shared database file (YOURWEI_DB_PATH)', () => {
  for (const order of ['domains-first', 'orders-first'] as const) {
    test(`order store and SqliteDomainStore coexist on one file (${order})`, async () => {
      const path = join(tmp, `shared-${order}.db`);
      const openOrders = () => new SqliteOrderStore(path);
      const openDomains = () => new SqliteDomainStore(path);
      const [a, b] = order === 'domains-first' ? [openDomains(), openOrders()] : [openOrders(), openDomains()];
      const orders = (a instanceof SqliteOrderStore ? a : b) as SqliteOrderStore;
      const domains = (a instanceof SqliteDomainStore ? a : b) as SqliteDomainStore;
      const userVersion = (domains.db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
      const created = await orders.createOrder({
        storeId: STORE,
        lines: [{ productId: 'ebook', kind: 'product', title: 'Glaze Guide', qty: 1, unitCents: 1000, lineCents: 1000 }],
        totalCents: 1000,
        expiresAt: T0 + 60_000,
        inventory: {},
        now: T0,
      });
      expect(created.ok).toBe(true);
      orders.close();
      domains.close();
      // Reopen both in the opposite order: neither refuses the file, data survives, user_version untouched.
      const d2 = new SqliteDomainStore(path);
      const o2 = new SqliteOrderStore(path);
      expect((d2.db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(userVersion);
      expect(d2.db.query("SELECT version FROM yourwei_schema_versions WHERE component = 'commerce'").get()).toEqual({ version: 1 });
      expect((await o2.getOrder(created.ok ? created.order.orderId : '', T0))!.totalCents).toBe(1000);
      o2.close();
      d2.close();
    });
  }
});
