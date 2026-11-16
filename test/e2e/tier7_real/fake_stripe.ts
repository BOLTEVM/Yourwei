/**
 * TEST DOUBLE: a local HTTP server speaking the slice of Stripe's REST API the
 * commerce router calls (POST /v1/checkout/sessions, form-encoded, Bearer key,
 * Idempotency-Key), plus a webhook emitter that signs events the way Stripe
 * documents it: `Stripe-Signature: t=<unix>,v1=HMAC-SHA256(secret, "<t>.<raw body>")`.
 *
 * The signer is written here from the spec on purpose, NOT imported from
 * payment-rails, so the product's verifier is checked against an independent
 * implementation.
 */
import { createHmac, randomBytes } from 'node:crypto';

export interface FakeLineItem {
  name: string;
  unitAmount: number;
  quantity: number;
  currency: string;
}

export interface FakeSession {
  id: string;
  url: string;
  clientReferenceId: string;
  customerEmail: string;
  currency: string;
  lineItems: FakeLineItem[];
  /** Computed by the fake from the line items the server sent, like Stripe does. */
  amountTotal: number;
  metadata: Record<string, string>;
  idempotencyKey: string;
  expiresAt: number;
}

export interface FakeStripe {
  apiBase: string;
  secretKey: string;
  webhookSecret: string;
  sessions: Map<string, FakeSession>;
  requests: number;
  /** A signed checkout.session.completed event for a session (Stripe's shape). */
  completedEvent(sessionId: string, opts?: { nowSeconds?: number; amountTotal?: number; eventId?: string }): { payload: string; signature: string; eventId: string };
  sign(payload: string, nowSeconds: number, secret?: string): string;
  stop(): void;
}

function parseForm(body: string): { flat: URLSearchParams; lineItems: FakeLineItem[] } {
  const flat = new URLSearchParams(body);
  const items = new Map<number, Partial<FakeLineItem>>();
  for (const [k, v] of flat) {
    const m = /^line_items\[(\d+)\]\[(.+)\]$/.exec(k);
    if (!m) continue;
    const i = Number(m[1]);
    const it = items.get(i) ?? {};
    if (m[2] === 'quantity') it.quantity = Number(v);
    // Greedy match: `line_items[0][price_data][unit_amount]` yields `price_data][unit_amount`.
    if (m[2] === 'price_data][unit_amount') it.unitAmount = Number(v);
    if (m[2] === 'price_data][currency') it.currency = v;
    if (m[2] === 'price_data][product_data][name') it.name = v;
    items.set(i, it);
  }
  const lineItems = [...items.entries()].sort((a, b) => a[0] - b[0]).map(([, it]) => it as FakeLineItem);
  return { flat, lineItems };
}

export function startFakeStripe(): FakeStripe {
  const secretKey = `sk_test_${randomBytes(12).toString('hex')}`;
  const webhookSecret = `whsec_${randomBytes(16).toString('hex')}`;
  const sessions = new Map<string, FakeSession>();
  const byIdempotency = new Map<string, string>();
  let n = 0;

  const fake: FakeStripe = {
    apiBase: '',
    secretKey,
    webhookSecret,
    sessions,
    requests: 0,
    sign(payload, nowSeconds, secret = webhookSecret) {
      const v1 = createHmac('sha256', secret).update(`${nowSeconds}.${payload}`, 'utf8').digest('hex');
      return `t=${nowSeconds},v1=${v1}`;
    },
    completedEvent(sessionId, opts = {}) {
      const s = sessions.get(sessionId);
      if (!s) throw new Error(`unknown session ${sessionId}`);
      const eventId = opts.eventId ?? `evt_${randomBytes(12).toString('hex')}`;
      const payload = JSON.stringify({
        id: eventId,
        object: 'event',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: s.id,
            object: 'checkout.session',
            client_reference_id: s.clientReferenceId,
            customer_email: s.customerEmail,
            currency: s.currency,
            amount_total: opts.amountTotal ?? s.amountTotal,
            payment_status: 'paid',
            payment_intent: `pi_${s.id.slice(3)}`,
            metadata: s.metadata,
          },
        },
      });
      return { payload, signature: fake.sign(payload, opts.nowSeconds ?? Math.floor(Date.now() / 1000)), eventId };
    },
    stop: () => server.stop(true),
  };

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      fake.requests++;
      const url = new URL(req.url);
      if (req.method !== 'POST' || url.pathname !== '/v1/checkout/sessions') {
        return Response.json({ error: { type: 'invalid_request_error', code: 'resource_missing' } }, { status: 404 });
      }
      if (req.headers.get('authorization') !== `Bearer ${secretKey}`) {
        return Response.json({ error: { type: 'authentication_error', code: 'api_key_invalid' } }, { status: 401 });
      }
      if (!(req.headers.get('content-type') ?? '').startsWith('application/x-www-form-urlencoded')) {
        return Response.json({ error: { type: 'invalid_request_error', code: 'parameter_invalid' } }, { status: 400 });
      }
      const idem = req.headers.get('idempotency-key') ?? '';
      const prior = idem ? byIdempotency.get(idem) : undefined;
      if (prior) {
        const s = sessions.get(prior)!;
        return Response.json({ id: s.id, object: 'checkout.session', url: s.url, amount_total: s.amountTotal });
      }
      const { flat, lineItems } = parseForm(await req.text());
      if (flat.get('mode') !== 'payment' || lineItems.length === 0) {
        return Response.json({ error: { type: 'invalid_request_error', code: 'parameter_missing' } }, { status: 400 });
      }
      for (const li of lineItems) {
        if (!Number.isSafeInteger(li.unitAmount) || li.unitAmount < 0 || !Number.isSafeInteger(li.quantity) || li.quantity < 1 || !li.currency || !li.name) {
          return Response.json({ error: { type: 'invalid_request_error', code: 'parameter_invalid_integer' } }, { status: 400 });
        }
      }
      const metadata: Record<string, string> = {};
      for (const [k, v] of flat) {
        const m = /^metadata\[(.+)\]$/.exec(k);
        if (m) metadata[m[1]!] = v;
      }
      const id = `cs_test_${String(++n).padStart(4, '0')}${randomBytes(6).toString('hex')}`;
      const session: FakeSession = {
        id,
        url: `https://checkout.stripe.test/c/pay/${id}`,
        clientReferenceId: flat.get('client_reference_id') ?? '',
        customerEmail: flat.get('customer_email') ?? '',
        currency: lineItems[0]!.currency,
        lineItems,
        amountTotal: lineItems.reduce((s, li) => s + li.unitAmount * li.quantity, 0),
        metadata,
        idempotencyKey: idem,
        expiresAt: Number(flat.get('expires_at') ?? 0),
      };
      sessions.set(id, session);
      if (idem) byIdempotency.set(idem, id);
      return Response.json({ id, object: 'checkout.session', url: session.url, amount_total: session.amountTotal });
    },
  });
  fake.apiBase = `http://127.0.0.1:${server.port}`;
  return fake;
}
