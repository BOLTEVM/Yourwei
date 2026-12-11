import { ServiceBookingCalendar } from '@yourwei/fulfillment';
import {
  AvailabilityBodySchema,
  CryptoCheckoutBodySchema,
  CryptoConfirmBodySchema,
  FiatCheckoutBodySchema,
  HoldBodySchema,
  QuoteBodySchema,
  CryptoRail,
  buildCreateEscrowTx,
  createEscrowReceiptClient,
  createStripeCheckoutSession,
  deriveEscrowId,
  normalizeAddress,
  randomNonce,
  verifyEscrowPayment,
  verifyStripeSignature,
  type CartItem,
  type EscrowReceiptClient,
  type Hex,
} from '@yourwei/payment-rails';
import type { CommerceContext, CommerceLimits, CommerceManifest, CommerceOptions, CommerceService } from './types';
import type { OrderLine, OrderRecord, PaymentRail } from './order_store';

const PREFIX = '/api/commerce/';

const DEFAULTS: Required<CommerceLimits> = {
  maxBodyBytes: 32 * 1024,
  maxWebhookBytes: 256 * 1024,
  maxLines: 50,
  maxQty: 99,
  quoteTtlMs: 15 * 60_000,
  holdTtlMs: 15 * 60_000,
  bookingBufferMinutes: 15,
  slotStepMinutes: 30,
  maxAvailabilityDays: 31,
  maxBookingHorizonDays: 365,
  escrowTimeoutSeconds: 30 * 24 * 3600,
  minConfirmations: 1,
};

/** Stripe requires a Checkout Session to live at least 30 minutes. */
const STRIPE_SESSION_TTL_MS = 31 * 60_000;
const MAX_SLOTS = 500;

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, readonly extra: Record<string, unknown> = {}, readonly headers: Record<string, string> = {}) {
    super(code);
  }
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });
}

async function readCapped(req: Request, cap: number): Promise<string> {
  const declared = req.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > cap)) throw new HttpError(413, 'payload_too_large');
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(413, 'payload_too_large');
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
}

async function readJson(req: Request, cap: number): Promise<unknown> {
  const ct = (req.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (ct !== 'application/json') throw new HttpError(415, 'unsupported_media_type');
  const text = await readCapped(req, cap);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
}

function parse<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new HttpError(400, 'invalid_request');
  return r.data;
}

function toMs(v: number | string): number {
  const n = typeof v === 'number' ? v : Date.parse(v);
  if (!Number.isFinite(n)) throw new HttpError(400, 'invalid_request');
  return n;
}

interface PricedCart {
  lines: OrderLine[];
  subtotalCents: number;
  inventory: Record<string, number>;
  hasPhysical: boolean;
}

/** Prices a cart from the live manifest. Client-sent prices do not exist in the schema. */
export function priceCart(manifest: CommerceManifest, items: CartItem[], limits: Pick<Required<CommerceLimits>, 'maxLines' | 'maxQty'>): PricedCart {
  if (items.length === 0 || items.length > limits.maxLines) throw new HttpError(400, 'too_many_lines');
  const merged = new Map<string, number>();
  for (const it of items) {
    if (!Number.isSafeInteger(it.qty) || it.qty <= 0 || it.qty > limits.maxQty) throw new HttpError(400, 'invalid_quantity', { productId: it.productId });
    merged.set(it.productId, (merged.get(it.productId) ?? 0) + it.qty);
  }
  const lines: OrderLine[] = [];
  const inventory: Record<string, number> = {};
  let subtotal = 0;
  let hasPhysical = false;
  for (const [productId, qty] of merged) {
    const p = manifest.products.find((x) => x.productId === productId);
    if (!p) throw new HttpError(400, 'unknown_product', { productId });
    if (qty > limits.maxQty) throw new HttpError(400, 'invalid_quantity', { productId });
    if (p.currency !== 'USD' || !Number.isSafeInteger(p.priceCents) || p.priceCents < 0) throw new HttpError(409, 'product_unavailable', { productId });
    if (typeof p.inventory === 'number') {
      if (qty > p.inventory) throw new HttpError(409, 'insufficient_inventory', { productId });
      inventory[productId] = p.inventory;
    }
    if (p.kind === 'physical') hasPhysical = true;
    const lineCents = p.priceCents * qty;
    subtotal += lineCents;
    lines.push({ productId, kind: 'product', title: p.title, qty, unitCents: p.priceCents, lineCents });
  }
  if (!Number.isSafeInteger(subtotal)) throw new HttpError(400, 'invalid_request');
  return { lines, subtotalCents: subtotal, inventory, hasPhysical };
}

function publicOrder(o: OrderRecord) {
  return {
    orderId: o.orderId,
    status: o.status,
    lines: o.lines.map((l) => ({ productId: l.productId, title: l.title, qty: l.qty, unitCents: l.unitCents, lineCents: l.lineCents })),
    totalCents: o.totalCents,
    currency: o.currency,
  };
}

type Route =
  | 'quote'
  | 'checkout/fiat'
  | 'checkout/crypto'
  | 'checkout/crypto/confirm'
  | 'bookings/availability'
  | 'bookings/hold'
  | 'webhooks/stripe';

/** Routes whose failures count as checkout failures (label values are these literals). */
const CHECKOUT_ROUTES = new Set<Route>(['checkout/fiat', 'checkout/crypto', 'checkout/crypto/confirm', 'bookings/hold', 'webhooks/stripe']);

const POST_ROUTES = new Set<Route>([
  'quote',
  'checkout/fiat',
  'checkout/crypto',
  'checkout/crypto/confirm',
  'bookings/availability',
  'bookings/hold',
  'webhooks/stripe',
]);

/**
 * Commerce API mounted by the edge under /api/commerce/ (contract section 3).
 * Returns null for paths outside the prefix or unknown to it.
 */
export function createCommerceRouter(opts: CommerceOptions): (req: Request, ctx: CommerceContext) => Promise<Response | null> {
  const limits: Required<CommerceLimits> = { ...DEFAULTS, ...(opts.limits ?? {}) };
  const now = opts.now ?? Date.now;
  const log = opts.log ?? (() => undefined);
  const m = opts.metrics;
  const ordersCreated = m?.counter('yourwei_orders_created_total', 'Orders created, by rail (booking = deposit hold, rail chosen at payment).', ['rail']);
  const ordersPaid = m?.counter('yourwei_orders_paid_total', 'Orders that became paid, by rail.', ['rail']);
  const checkoutFailures = m?.counter('yourwei_checkout_failures_total', 'Failed checkout/payment requests by route and reason code.', ['route', 'reason']);
  const hookFailures = m?.counter('yourwei_order_paid_hook_failures_total', 'onOrderPaid hooks that threw (payment still succeeded).');

  /** Runs onOrderPaid for an order this request just moved to paid. Never throws. */
  async function orderPaid(order: OrderRecord, rail: PaymentRail, ctx: CommerceContext, hostHint?: unknown): Promise<void> {
    ordersPaid?.inc({ rail });
    log('info', 'order paid', { orderId: order.orderId, rail });
    if (!opts.onOrderPaid) return;
    try {
      const bookings = await opts.orders.getBookingsForOrder(order.orderId);
      let host: string | null = order.storeId === ctx.storeId && ctx.host ? ctx.host : null;
      if (!host && opts.resolveStoreHost && typeof hostHint === 'string') {
        let candidate: string | null = null;
        try {
          const u = new URL(hostHint);
          if (u.protocol === 'https:' && !u.username && !u.password && !u.port) candidate = u.hostname.toLowerCase();
        } catch {
          candidate = null;
        }
        if (candidate) host = await opts.resolveStoreHost(order.storeId, candidate);
      }
      await opts.onOrderPaid({ storeId: order.storeId, order, rail, bookings, host });
    } catch (e) {
      hookFailures?.inc();
      log('error', 'order paid hook failed', { orderId: order.orderId, rail, error: e instanceof Error ? e.message : 'unknown' });
    }
  }
  let chainClient: EscrowReceiptClient | undefined = opts.crypto?.publicClient;
  const getChainClient = (): EscrowReceiptClient => {
    if (!chainClient) {
      if (!opts.crypto) throw new HttpError(403, 'rail_disabled');
      chainClient = createEscrowReceiptClient(opts.crypto.rpcUrl);
    }
    return chainClient;
  };

  async function manifestFor(storeId: string): Promise<CommerceManifest> {
    const m = await opts.catalog.getLive(storeId);
    if (!m || m.storeId !== storeId) throw new HttpError(404, 'store_not_found');
    return m;
  }

  async function ownOrder(storeId: string, orderId: string): Promise<OrderRecord> {
    const o = await opts.orders.getOrder(orderId, now());
    if (!o || o.storeId !== storeId) throw new HttpError(404, 'not_found');
    return o;
  }

  function cryptoConfig(m: CommerceManifest) {
    const c = opts.crypto;
    const merchant = m.payments.merchantAddress ? normalizeAddress(m.payments.merchantAddress) : null;
    if (!m.payments.crypto || !c || !merchant) throw new HttpError(403, 'rail_disabled');
    if (m.payments.chainId !== undefined && m.payments.chainId !== c.chainId) throw new HttpError(403, 'rail_disabled');
    if (m.payments.escrowAddress && m.payments.escrowAddress.toLowerCase() !== c.escrowAddress.toLowerCase()) throw new HttpError(403, 'rail_disabled');
    const escrow = normalizeAddress(c.escrowAddress);
    if (!escrow) throw new HttpError(403, 'rail_disabled');
    return { c, merchant, escrow };
  }

  // ---- handlers -----------------------------------------------------------

  async function quote(req: Request, storeId: string): Promise<Response> {
    const body = parse(QuoteBodySchema, await readJson(req, limits.maxBodyBytes));
    const priced = priceCart(await manifestFor(storeId), body.items, limits);
    return json(200, {
      lines: priced.lines.map((l) => ({ productId: l.productId, title: l.title, qty: l.qty, unitCents: l.unitCents, lineCents: l.lineCents })),
      subtotalCents: priced.subtotalCents,
      currency: 'USD',
    });
  }

  async function createCartOrder(storeId: string, manifest: CommerceManifest, items: CartItem[], expiresAt: number, email: string | null, rail: PaymentRail) {
    const priced = priceCart(manifest, items, limits);
    if (priced.subtotalCents <= 0) throw new HttpError(400, 'invalid_request');
    const created = await opts.orders.createOrder({
      storeId,
      lines: priced.lines,
      totalCents: priced.subtotalCents,
      expiresAt,
      email,
      inventory: priced.inventory,
      now: now(),
    });
    if (!created.ok) throw new HttpError(409, 'insufficient_inventory', { productId: created.productId });
    ordersCreated?.inc({ rail });
    return { order: created.order, hasPhysical: priced.hasPhysical };
  }

  function orderHasPhysical(manifest: CommerceManifest, o: OrderRecord): boolean {
    return o.lines.some((l) => l.kind === 'product' && manifest.products.find((p) => p.productId === l.productId)?.kind !== 'digital');
  }

  async function checkoutFiat(req: Request, storeId: string): Promise<Response> {
    const body = parse(FiatCheckoutBodySchema, await readJson(req, limits.maxBodyBytes));
    const manifest = await manifestFor(storeId);
    const stripe = opts.stripe;
    if (!manifest.payments.fiat || !stripe) throw new HttpError(403, 'rail_disabled');
    const t = now();
    const expiresAt = t + STRIPE_SESSION_TTL_MS + 60_000;

    let order: OrderRecord;
    if ('items' in body) {
      order = (await createCartOrder(storeId, manifest, body.items, expiresAt, body.email, 'fiat')).order;
    } else {
      order = await ownOrder(storeId, body.orderId);
      if (order.stripeCheckoutUrl && order.status === 'pending_payment' && order.rail === 'fiat') {
        return json(200, { orderId: order.orderId, redirectUrl: order.stripeCheckoutUrl });
      }
    }
    const bound = await opts.orders.bindFiat(order.orderId, { email: body.email, expiresAt, now: t });
    if (!bound) throw new HttpError(409, 'order_not_payable');

    try {
      const session = await createStripeCheckoutSession({
        secretKey: stripe.secretKey,
        idempotencyKey: `yourwei-checkout-${bound.orderId}`,
        orderId: bound.orderId,
        storeId,
        email: body.email,
        currency: 'usd',
        lineItems: bound.lines.map((l) => ({ name: l.title, unitAmountCents: l.unitCents, quantity: l.qty })),
        successUrl: stripe.successUrl(bound.orderId),
        cancelUrl: stripe.cancelUrl,
        expiresAtSeconds: Math.floor((t + STRIPE_SESSION_TTL_MS) / 1000),
        fetch: stripe.fetch,
        apiBase: stripe.apiBase,
      });
      await opts.orders.attachStripeSession(bound.orderId, session.id, session.url, now());
      return json(200, { orderId: bound.orderId, redirectUrl: session.url });
    } catch (e) {
      log('error', 'stripe checkout session failed', { orderId: bound.orderId, error: e instanceof Error ? e.message : 'unknown' });
      if ('items' in body) await opts.orders.transition(bound.orderId, 'cancelled', now());
      throw new HttpError(502, 'payment_provider_error');
    }
  }

  async function checkoutCrypto(req: Request, storeId: string): Promise<Response> {
    const body = parse(CryptoCheckoutBodySchema, await readJson(req, limits.maxBodyBytes));
    const manifest = await manifestFor(storeId);
    const { c, merchant, escrow } = cryptoConfig(manifest);
    const buyer = normalizeAddress(body.buyerAddress);
    if (!buyer) throw new HttpError(400, 'invalid_request');
    const t = now();

    let order: OrderRecord;
    let physical: boolean;
    if ('items' in body) {
      const created = await createCartOrder(storeId, manifest, body.items, t + limits.quoteTtlMs, null, 'crypto');
      order = created.order;
      physical = created.hasPhysical;
    } else {
      order = await ownOrder(storeId, body.orderId);
      physical = orderHasPhysical(manifest, order);
      if (order.status === 'pending_payment' && order.rail === 'crypto' && order.crypto) {
        if (order.crypto.buyer.toLowerCase() !== buyer.toLowerCase()) throw new HttpError(409, 'order_not_payable');
        return json(200, cryptoResponse(order));
      }
    }

    let q;
    try {
      q = await CryptoRail.quote(c.priceOracle, order.totalCents, c.chainId);
    } catch (e) {
      log('warn', 'price oracle failed', { error: e instanceof Error ? e.message : 'unknown' });
      if ('items' in body) await opts.orders.transition(order.orderId, 'cancelled', now());
      throw new HttpError(503, 'price_unavailable');
    }
    const quoteExpiresAt = Math.min(q.expiresAt, t + limits.quoteTtlMs);
    const nonce = randomNonce();
    const bound = await opts.orders.bindCrypto(
      order.orderId,
      {
        chainId: c.chainId,
        escrowAddress: escrow,
        escrowId: deriveEscrowId(storeId, order.orderId, nonce),
        nonce,
        merchant,
        buyer,
        quotedWei: q.wei.toString(),
        rateSource: q.rateSource,
        quoteExpiresAt,
        carrierOracleRequired: physical,
        timeoutSeconds: limits.escrowTimeoutSeconds,
      },
      t
    );
    if (!bound) throw new HttpError(409, 'order_not_payable');
    return json(200, cryptoResponse(bound));
  }

  function cryptoResponse(o: OrderRecord) {
    const cp = o.crypto!;
    const tx = buildCreateEscrowTx({
      chainId: cp.chainId,
      escrowAddress: cp.escrowAddress,
      escrowId: cp.escrowId,
      orderId: o.orderId,
      merchant: cp.merchant,
      buyer: cp.buyer,
      amountWei: BigInt(cp.quotedWei),
      carrierOracleRequired: cp.carrierOracleRequired,
      timeoutSeconds: cp.timeoutSeconds,
    });
    return {
      orderId: o.orderId,
      tx,
      quote: { wei: cp.quotedWei, rateSource: cp.rateSource, expiresAt: cp.quoteExpiresAt, totalCents: o.totalCents },
    };
  }

  async function confirmCrypto(req: Request, ctx: CommerceContext): Promise<Response> {
    const storeId = ctx.storeId;
    const body = parse(CryptoConfirmBodySchema, await readJson(req, limits.maxBodyBytes));
    const order = await ownOrder(storeId, body.orderId);
    if (order.status === 'paid' || order.status === 'fulfilled') {
      if (order.paymentRef?.toLowerCase() === body.txHash.toLowerCase()) return json(200, { orderId: order.orderId, status: order.status });
      throw new HttpError(409, 'already_paid');
    }
    if (order.rail !== 'crypto' || !order.crypto || (order.status !== 'pending_payment' && order.status !== 'expired')) {
      throw new HttpError(409, 'order_not_payable');
    }
    const cp = order.crypto;
    const result = await verifyEscrowPayment(getChainClient(), {
      txHash: body.txHash as Hex,
      escrowAddress: cp.escrowAddress,
      escrowId: cp.escrowId,
      orderId: order.orderId,
      merchant: cp.merchant,
      buyer: cp.buyer,
      minAmountWei: BigInt(cp.quotedWei),
      carrierOracleRequired: cp.carrierOracleRequired,
      minTimeoutSeconds: cp.timeoutSeconds,
      notAfterSeconds: Math.floor(cp.quoteExpiresAt / 1000),
      minConfirmations: limits.minConfirmations,
    });
    if (!result.ok) {
      const status = result.reason === 'receipt_not_found' || result.reason === 'insufficient_confirmations' ? 409 : 422;
      throw new HttpError(status, 'payment_not_verified', { reason: result.reason });
    }
    const paid = await opts.orders.markPaid({
      orderId: order.orderId,
      rail: 'crypto',
      reference: body.txHash.toLowerCase(),
      txHash: body.txHash,
      now: now(),
      allowFromExpired: true,
    });
    const after = paid.order;
    if (!after || (after.status !== 'paid' && after.status !== 'fulfilled')) throw new HttpError(409, 'order_not_payable');
    if (!paid.changed && after.paymentRef !== body.txHash.toLowerCase()) throw new HttpError(409, 'already_paid');
    if (paid.changed) await orderPaid(after, 'crypto', ctx);
    return json(200, { orderId: after.orderId, status: after.status });
  }

  async function getOrder(storeId: string, orderId: string): Promise<Response> {
    if (!/^ord_[0-9a-f]{32}$/.test(orderId)) throw new HttpError(404, 'not_found');
    return json(200, publicOrder(await ownOrder(storeId, orderId)));
  }

  function findService(m: CommerceManifest, serviceId: string): CommerceService {
    const s = m.services.find((x) => x.serviceId === serviceId);
    if (!s || !Number.isSafeInteger(s.durationMinutes) || s.durationMinutes <= 0) throw new HttpError(404, 'unknown_service');
    return s;
  }

  async function availability(req: Request, storeId: string): Promise<Response> {
    const body = parse(AvailabilityBodySchema, await readJson(req, limits.maxBodyBytes));
    const service = findService(await manifestFor(storeId), body.serviceId);
    const t = now();
    const from = Math.max(toMs(body.from), t);
    const to = toMs(body.to);
    if (to <= from) return json(200, { slots: [] });
    if (to - from > limits.maxAvailabilityDays * 86_400_000) throw new HttpError(400, 'range_too_large');
    const durMs = service.durationMinutes * 60_000;
    const stepMs = limits.slotStepMinutes * 60_000;
    const padMs = limits.bookingBufferMinutes * 60_000;

    const cal = new ServiceBookingCalendar();
    for (const b of await opts.orders.listActiveBookings(storeId, from - padMs - durMs, to + padMs + durMs, t)) cal.bookSlot(b.startMs, b.endMs, b.bookingId, 0);

    const slots: Array<{ start: string; end: string }> = [];
    for (let s = Math.ceil(from / stepMs) * stepMs; s + durMs <= to && slots.length < MAX_SLOTS; s += stepMs) {
      if (cal.isSlotAvailable(s, s + durMs, limits.bookingBufferMinutes)) {
        slots.push({ start: new Date(s).toISOString(), end: new Date(s + durMs).toISOString() });
      }
    }
    return json(200, { slots, timezone: service.timezone });
  }

  async function hold(req: Request, storeId: string): Promise<Response> {
    const body = parse(HoldBodySchema, await readJson(req, limits.maxBodyBytes));
    const manifest = await manifestFor(storeId);
    const service = findService(manifest, body.serviceId);
    if (!Number.isSafeInteger(service.depositCents) || service.depositCents <= 0) throw new HttpError(409, 'service_unavailable');
    if (!manifest.payments.fiat && !manifest.payments.crypto) throw new HttpError(403, 'rail_disabled');
    const t = now();
    const start = toMs(body.start);
    if (start <= t) throw new HttpError(400, 'slot_in_past');
    if (start - t > limits.maxBookingHorizonDays * 86_400_000) throw new HttpError(400, 'slot_too_far');
    const end = start + service.durationMinutes * 60_000;
    const res = await opts.orders.createBookingHold({
      storeId,
      serviceId: service.serviceId,
      startMs: start,
      endMs: end,
      bufferMinutes: limits.bookingBufferMinutes,
      email: body.email,
      line: { productId: service.serviceId, kind: 'service', title: service.title, qty: 1, unitCents: service.depositCents, lineCents: service.depositCents },
      holdExpiresAt: t + limits.holdTtlMs,
      now: t,
    });
    if (!res.ok) throw new HttpError(409, 'slot_unavailable');
    ordersCreated?.inc({ rail: 'booking' });
    return json(200, {
      bookingId: res.booking.bookingId,
      orderId: res.order.orderId,
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      holdExpiresAt: res.booking.holdExpiresAt,
      depositCents: service.depositCents,
    });
  }

  async function stripeWebhook(req: Request, ctx: CommerceContext): Promise<Response> {
    const stripe = opts.stripe;
    if (!stripe) throw new HttpError(404, 'not_found');
    const payload = await readCapped(req, limits.maxWebhookBytes);
    const sig = verifyStripeSignature(payload, req.headers.get('stripe-signature'), stripe.webhookSecret, { nowSeconds: Math.floor(now() / 1000) });
    if (!sig.ok) throw new HttpError(400, 'invalid_signature');

    let event: { id?: unknown; type?: unknown; data?: { object?: Record<string, unknown> } };
    try {
      event = JSON.parse(payload) as typeof event;
    } catch {
      throw new HttpError(400, 'invalid_json');
    }
    if (typeof event.id !== 'string' || typeof event.type !== 'string') throw new HttpError(400, 'invalid_request');
    const obj = event.data?.object ?? {};
    const t = now();

    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      const orderId = obj.client_reference_id;
      const meta = (obj.metadata ?? {}) as Record<string, unknown>;
      const order = typeof orderId === 'string' ? await opts.orders.getOrder(orderId, t) : undefined;
      const checks =
        !!order &&
        obj.payment_status === 'paid' &&
        meta.storeId === order.storeId &&
        obj.currency === 'usd' &&
        obj.amount_total === order.totalCents &&
        (order.stripeSessionId === null || obj.id === order.stripeSessionId);
      if (!order || !checks) {
        if (await opts.orders.recordWebhookEvent('stripe', event.id, t)) {
          log('warn', 'stripe event did not match an order', { eventId: event.id, orderId: typeof orderId === 'string' ? orderId : null });
        }
        return json(200, { received: true });
      }
      const res = await opts.orders.markPaid({
        orderId: order.orderId,
        rail: 'fiat',
        reference: typeof obj.payment_intent === 'string' ? obj.payment_intent : String(obj.id),
        now: t,
        allowFromExpired: true,
        webhookEvent: { provider: 'stripe', eventId: event.id },
      });
      if (res.changed && res.order) await orderPaid(res.order, 'fiat', ctx, obj.success_url);
      return json(200, { received: true });
    }

    if (event.type === 'checkout.session.expired') {
      if (await opts.orders.recordWebhookEvent('stripe', event.id, t)) {
        const orderId = obj.client_reference_id;
        if (typeof orderId === 'string') {
          const order = await opts.orders.getOrder(orderId, t);
          if (order && order.status === 'pending_payment' && order.rail === 'fiat' && obj.id === order.stripeSessionId) {
            await opts.orders.transition(order.orderId, 'expired', t);
          }
        }
      }
      return json(200, { received: true });
    }

    await opts.orders.recordWebhookEvent('stripe', event.id, t);
    return json(200, { received: true });
  }

  return async (req: Request, ctx: CommerceContext): Promise<Response | null> => {
    let pathname: string;
    try {
      pathname = new URL(req.url).pathname;
    } catch {
      return null;
    }
    if (!pathname.startsWith(PREFIX)) return null;
    const sub = pathname.slice(PREFIX.length);

    try {
      const orderMatch = /^orders\/([^/]+)$/.exec(sub);
      if (orderMatch) {
        if (req.method !== 'GET') throw new HttpError(405, 'method_not_allowed', {}, { Allow: 'GET' });
        return await getOrder(ctx.storeId, decodeURIComponent(orderMatch[1]!));
      }
      if (!POST_ROUTES.has(sub as Route)) return null;
      if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed', {}, { Allow: 'POST' });
      switch (sub as Route) {
        case 'quote':
          return await quote(req, ctx.storeId);
        case 'checkout/fiat':
          return await checkoutFiat(req, ctx.storeId);
        case 'checkout/crypto':
          return await checkoutCrypto(req, ctx.storeId);
        case 'checkout/crypto/confirm':
          return await confirmCrypto(req, ctx);
        case 'bookings/availability':
          return await availability(req, ctx.storeId);
        case 'bookings/hold':
          return await hold(req, ctx.storeId);
        case 'webhooks/stripe':
          return await stripeWebhook(req, ctx);
      }
      return null;
    } catch (e) {
      const route = CHECKOUT_ROUTES.has(sub as Route) ? (sub as Route) : null;
      if (e instanceof HttpError) {
        if (route && e.status !== 405) checkoutFailures?.inc({ route, reason: e.code });
        return json(e.status, { error: e.code, ...e.extra }, e.headers);
      }
      if (route) checkoutFailures?.inc({ route, reason: 'internal_error' });
      log('error', 'commerce handler failed', { route: route ?? 'other', error: e instanceof Error ? e.message : 'unknown' });
      return json(500, { error: 'internal_error' });
    }
  };
}
