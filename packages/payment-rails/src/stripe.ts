import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Stripe over plain REST + fetch. No SDK.
 *
 * Webhook signatures follow Stripe's documented scheme: the `Stripe-Signature`
 * header is `t=<unix seconds>,v1=<hex>[,v1=<hex>...][,v0=...]`, and each v1 is
 * HMAC-SHA256(secret, `${t}.${rawBody}`). Several v1 entries appear while a
 * secret is being rolled; any one matching is enough.
 */

export const STRIPE_DEFAULT_TOLERANCE_SECONDS = 300;

export type StripeSignatureFailure =
  | 'missing_header'
  | 'malformed_header'
  | 'timestamp_outside_tolerance'
  | 'no_matching_signature';

export type StripeSignatureResult =
  | { ok: true; timestamp: number }
  | { ok: false; reason: StripeSignatureFailure };

export interface ParsedStripeSignature {
  timestamp: number | null;
  v1: string[];
}

export function parseStripeSignatureHeader(header: string): ParsedStripeSignature {
  let timestamp: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 't') {
      if (/^\d{1,12}$/.test(value)) timestamp = Number(value);
    } else if (key === 'v1') {
      v1.push(value);
    }
  }
  return { timestamp, v1 };
}

/** Hex HMAC Stripe would put in `v1` for this payload and timestamp. */
export function computeStripeSignature(payload: string, secret: string, timestampSeconds: number): string {
  return createHmac('sha256', secret).update(`${timestampSeconds}.${payload}`, 'utf8').digest('hex');
}

/** Builds a full `Stripe-Signature` header value (used by tests and local tooling). */
export function stripeSignatureHeader(payload: string, secret: string, timestampSeconds: number): string {
  return `t=${timestampSeconds},v1=${computeStripeSignature(payload, secret, timestampSeconds)}`;
}

export function verifyStripeSignature(
  payload: string,
  header: string | null | undefined,
  secret: string,
  opts: { toleranceSeconds?: number; nowSeconds?: number } = {}
): StripeSignatureResult {
  if (!header || !secret) return { ok: false, reason: 'missing_header' };
  const parsed = parseStripeSignatureHeader(header);
  if (parsed.timestamp === null || parsed.v1.length === 0) return { ok: false, reason: 'malformed_header' };

  const tolerance = opts.toleranceSeconds ?? STRIPE_DEFAULT_TOLERANCE_SECONDS;
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - parsed.timestamp) > tolerance) return { ok: false, reason: 'timestamp_outside_tolerance' };

  const expected = Buffer.from(computeStripeSignature(payload, secret, parsed.timestamp), 'hex');
  let matched = false;
  for (const candidate of parsed.v1) {
    if (!/^[0-9a-f]{64}$/i.test(candidate)) continue;
    const buf = Buffer.from(candidate, 'hex');
    // Evaluate every candidate so timing does not reveal which one matched.
    if (buf.length === expected.length && timingSafeEqual(buf, expected)) matched = true;
  }
  return matched ? { ok: true, timestamp: parsed.timestamp } : { ok: false, reason: 'no_matching_signature' };
}

// ---------------------------------------------------------------------------
// Checkout Sessions over REST
// ---------------------------------------------------------------------------

type FormValue = string | number | boolean | null | undefined | FormValue[] | { [k: string]: FormValue };

/** Stripe's bracketed form encoding: a[b][0][c]=v. */
export function encodeStripeForm(params: Record<string, FormValue>): string {
  const out: string[] = [];
  const walk = (prefix: string, value: FormValue): void => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(`${prefix}[${i}]`, v));
    } else if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(`${prefix}[${k}]`, v);
    } else {
      out.push(`${encodeURIComponent(prefix)}=${encodeURIComponent(String(value))}`);
    }
  };
  for (const [k, v] of Object.entries(params)) walk(k, v);
  return out.join('&');
}

export interface StripeLineItem {
  name: string;
  unitAmountCents: number;
  quantity: number;
}

export interface CreateCheckoutSessionInput {
  secretKey: string;
  idempotencyKey: string;
  orderId: string;
  storeId: string;
  email: string;
  currency: 'usd';
  lineItems: StripeLineItem[];
  successUrl: string;
  cancelUrl: string;
  /** Unix seconds; Stripe requires 30 min to 24 h from now. */
  expiresAtSeconds?: number;
  fetch?: typeof fetch;
  apiBase?: string;
}

export class StripeApiError extends Error {
  constructor(readonly status: number, readonly stripeCode?: string) {
    super(`Stripe API error ${status}${stripeCode ? ` (${stripeCode})` : ''}`);
  }
}

export async function createStripeCheckoutSession(input: CreateCheckoutSessionInput): Promise<{ id: string; url: string }> {
  for (const li of input.lineItems) {
    if (!Number.isSafeInteger(li.unitAmountCents) || li.unitAmountCents < 0) throw new Error('unit amount must be integer cents');
    if (!Number.isSafeInteger(li.quantity) || li.quantity <= 0) throw new Error('quantity must be a positive integer');
  }
  const body = encodeStripeForm({
    mode: 'payment',
    client_reference_id: input.orderId,
    customer_email: input.email,
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    expires_at: input.expiresAtSeconds,
    line_items: input.lineItems.map((li) => ({
      quantity: li.quantity,
      price_data: { currency: input.currency, unit_amount: li.unitAmountCents, product_data: { name: li.name } },
    })),
    metadata: { storeId: input.storeId, orderId: input.orderId },
    payment_intent_data: { metadata: { storeId: input.storeId, orderId: input.orderId } },
  });
  const doFetch = input.fetch ?? fetch;
  const res = await doFetch(`${input.apiBase ?? 'https://api.stripe.com'}/v1/checkout/sessions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': input.idempotencyKey,
    },
    body,
  });
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (!res.ok) {
    const code = (json as { error?: { code?: unknown } } | null)?.error?.code;
    throw new StripeApiError(res.status, typeof code === 'string' ? code : undefined);
  }
  const id = (json as { id?: unknown } | null)?.id;
  const url = (json as { url?: unknown } | null)?.url;
  if (typeof id !== 'string' || typeof url !== 'string' || !url.startsWith('https://')) {
    throw new StripeApiError(res.status, 'malformed_response');
  }
  return { id, url };
}
