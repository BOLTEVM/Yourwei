import { createHmac, timingSafeEqual } from 'node:crypto';
import { verifyStripeSignature } from './stripe';

function hexEquals(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return false;
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}

/**
 * Fiat-side helpers: Stripe webhook verification (Stripe's real scheme) and
 * HMAC-signed pickup / cash-on-delivery QR payloads.
 */
export class TraditionalRail {
  /**
   * Verifies a `Stripe-Signature` header (`t=..,v1=..`) over the raw payload,
   * with a timestamp tolerance (default 300 s) and constant-time comparison.
   */
  static verifyStripeWebhook(
    payload: string,
    signatureHeader: string,
    webhookSecret: string,
    opts: { toleranceSeconds?: number; nowSeconds?: number } = {}
  ): boolean {
    return verifyStripeSignature(payload, signatureHeader, webhookSecret, opts).ok;
  }

  /** HMAC-signed QR payload for in-store pickup / COD. Amount in integer cents. */
  static generatePickupQrPayload(
    orderId: string,
    merchantId: string,
    amountCents: number,
    secretKey: string
  ): { qrData: string; signature: string } {
    if (!Number.isSafeInteger(amountCents) || amountCents < 0) throw new Error('amountCents must be a non-negative integer');
    const raw = `${orderId}:${merchantId}:${amountCents}`;
    const signature = createHmac('sha256', secretKey).update(raw).digest('hex');
    const qrData = JSON.stringify({ orderId, merchantId, amountCents, sig: signature });
    return { qrData, signature };
  }

  static verifyPickupQrPayload(qrData: string, secretKey: string): { valid: boolean; orderId?: string } {
    try {
      const parsed = JSON.parse(qrData) as { orderId?: unknown; merchantId?: unknown; amountCents?: unknown; sig?: unknown };
      if (typeof parsed.orderId !== 'string' || typeof parsed.merchantId !== 'string' || typeof parsed.sig !== 'string') return { valid: false };
      if (typeof parsed.amountCents !== 'number' || !Number.isSafeInteger(parsed.amountCents)) return { valid: false };
      const raw = `${parsed.orderId}:${parsed.merchantId}:${parsed.amountCents}`;
      const expected = createHmac('sha256', secretKey).update(raw).digest('hex');
      return hexEquals(parsed.sig, expected) ? { valid: true, orderId: parsed.orderId } : { valid: false };
    } catch {
      return { valid: false };
    }
  }
}
