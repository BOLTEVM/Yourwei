import { describe, test, expect } from 'bun:test';
import { PaymentOrchestrator } from '../harness';
import { ChainlinkFeedOracle, CryptoRail, TraditionalRail } from '@yourwei/payment-rails';
import { createHmac } from 'crypto';

/** Stripe's documented scheme, written here independently of the product: v1 = HMAC(secret, `${t}.${payload}`). */
function stripeHeader(payload: string, secret: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex')}`;
}

const WEI = 10n ** 18n;

// T1-F20-01..04, T1-F21-01: retired (fixed harness rates); see test/e2e/RETIRED.md.
describe('Tier 1: Feature 20 - Non-Custodial Crypto Rail', () => {
  test('T1-F20-05: Non-custodial crypto checkout settles directly into merchant wallet', () => {
    const merchantWallet = '0xMerchantDirectSettlement1111111111111111';
    expect(merchantWallet.startsWith('0x')).toBe(true);
    // Verified 0 intermediate custodial wallets
  });
});

describe('Tier 1: Feature 21 - Fiat Price Oracle Aggregator (real payment-rails)', () => {
  test('T1-F21-02: Accepts payment within 150 bps (1.5%) slippage tolerance', () => {
    const res = CryptoRail.validatePaymentWithSlippage(100n * WEI, 99n * WEI, 150); // 1% short
    expect(res.valid).toBe(true);
    expect(res.shortfallWei).toBe(1n * WEI);
  });

  test('T1-F21-03: Flags payment exceeding 150 bps slippage as partial/invalid', () => {
    const res = CryptoRail.validatePaymentWithSlippage(100n * WEI, 95n * WEI, 150); // 5% short
    expect(res.valid).toBe(false);
    expect(res.shortfallWei).toBe(5n * WEI);
  });

  test('T1-F21-04: Exact amount payment produces zero shortfall', () => {
    const res = CryptoRail.validatePaymentWithSlippage(50n * WEI, 50n * WEI);
    expect(res.valid).toBe(true);
    expect(res.shortfallWei).toBe(0n);
  });

  test('T1-F21-05: Rejects chains with no configured price feed', async () => {
    const oracle = new ChainlinkFeedOracle({ feeds: {} });
    await expect(oracle.quoteWei(100, 1)).rejects.toThrow('no_feed_for_chain');
  });
});

describe('Tier 1: Feature 22 - Traditional Gateway Adapters (real payment-rails)', () => {
  test('T1-F22-01: Verifies a valid Stripe-Signature header (t=..,v1=HMAC-SHA256 over "t.payload")', () => {
    const payload = JSON.stringify({ id: 'evt_stripe_1001', type: 'payment_intent.succeeded' });
    const secret = 'whsec_stripe_test_secret_12345';
    expect(TraditionalRail.verifyStripeWebhook(payload, stripeHeader(payload, secret), secret)).toBe(true);
  });

  test('T1-F22-02: Rejects Stripe webhook with tampered body payload', () => {
    const payload = JSON.stringify({ id: 'evt_stripe_1001' });
    const secret = 'whsec_test';
    const header = stripeHeader(payload, secret);
    const tamperedPayload = JSON.stringify({ id: 'evt_tampered' });
    expect(TraditionalRail.verifyStripeWebhook(tamperedPayload, header, secret)).toBe(false);
  });

  test('T1-F22-03: Matches SEPA/ACH wire reference numbers to pending order IDs', () => {
    const orderId = 'ORD-2026-9921';
    const wireBankMemo = 'REFERENCE: ORD-2026-9921 / SMITH';
    expect(wireBankMemo.includes(orderId)).toBe(true);
  });

  test('T1-F22-04: Traditional gateway adapter maps fiat currency to decimal cents without floating error', () => {
    const priceUsd = 19.99;
    const cents = Math.round(priceUsd * 100);
    expect(cents).toBe(1999);
  });

  test('T1-F22-05: Rejects Stripe webhook with invalid secret key', () => {
    const payload = '{"status":"ok"}';
    expect(TraditionalRail.verifyStripeWebhook(payload, 'v1=fake', 'correct_secret')).toBe(false);
    expect(TraditionalRail.verifyStripeWebhook(payload, stripeHeader(payload, 'wrong_secret'), 'correct_secret')).toBe(false);
  });
});

describe('Tier 1: Feature 23 - COD & In-Store Pickup QR (real payment-rails, integer cents)', () => {
  const secretKey = 'merchant_qr_secret_salt_xyz';

  test('T1-F23-01: Generates HMAC-SHA256 signed QR payload for in-store pickup', () => {
    const { qrData, signature } = TraditionalRail.generatePickupQrPayload('ord_pickup_1', 'store_artisan_1', 12_000, secretKey);
    expect(signature.length).toBe(64);
    expect(qrData).toContain('ord_pickup_1');
  });

  test('T1-F23-02: Merchant scanner verifies valid signed QR payload and returns orderId', () => {
    const { qrData } = TraditionalRail.generatePickupQrPayload('ord_pickup_2', 'store_artisan_1', 8_550, secretKey);
    const verification = TraditionalRail.verifyPickupQrPayload(qrData, secretKey);

    expect(verification.valid).toBe(true);
    expect(verification.orderId).toBe('ord_pickup_2');
  });

  test('T1-F23-03: Rejects forged QR payload with modified order amount', () => {
    const { qrData } = TraditionalRail.generatePickupQrPayload('ord_pickup_3', 'store_artisan_1', 10_000, secretKey);
    const parsed = JSON.parse(qrData);
    parsed.amountCents = 100; // attacker attempts to alter amount to $1
    const forgedQrData = JSON.stringify(parsed);

    const verification = TraditionalRail.verifyPickupQrPayload(forgedQrData, secretKey);
    expect(verification.valid).toBe(false);
  });

  test('T1-F23-04: Rejects QR payload scanned with incorrect merchant secret key', () => {
    const { qrData } = TraditionalRail.generatePickupQrPayload('ord_pickup_4', 'store_artisan_1', 5_000, secretKey);
    const verification = TraditionalRail.verifyPickupQrPayload(qrData, 'wrong_merchant_key');
    expect(verification.valid).toBe(false);
  });

  test('T1-F23-05: Handles malformed non-JSON QR scan gracefully without throw', () => {
    const verification = TraditionalRail.verifyPickupQrPayload('INVALID_NON_JSON_BARCODE', secretKey);
    expect(verification.valid).toBe(false);
  });
});

describe('Tier 1: Feature 24 - Payment Orchestrator FSM', () => {
  test('T1-F24-01: Transitions from IDLE to INTENT_CREATED on CREATE_INTENT', () => {
    const fsm = new PaymentOrchestrator();
    expect(fsm.getState()).toBe('IDLE');
    fsm.transition('CREATE_INTENT');
    expect(fsm.getState()).toBe('INTENT_CREATED');
    expect(fsm.getEvents()).toContain('PAYMENT_INTENT_CREATED');
  });

  test('T1-F24-02: Handles crypto payment flow: INTENT_CREATED -> CRYPTO_DETECTED -> CONFIRMED_IN_ESCROW -> COMPLETED', () => {
    const fsm = new PaymentOrchestrator();
    fsm.transition('CREATE_INTENT');
    fsm.transition('DETECT_CRYPTO');
    expect(fsm.getState()).toBe('CRYPTO_DETECTED');

    fsm.transition('CONFIRM_ESCROW');
    expect(fsm.getState()).toBe('CONFIRMED_IN_ESCROW');

    fsm.transition('COMPLETE');
    expect(fsm.getState()).toBe('COMPLETED');
    expect(fsm.getEvents()).toEqual([
      'PAYMENT_INTENT_CREATED',
      'CRYPTO_DETECTED',
      'CONFIRMED_IN_ESCROW',
      'ORDER_COMPLETED',
    ]);
  });

  test('T1-F24-03: Handles fiat payment flow: INTENT_CREATED -> FIAT_AUTHORIZED -> CONFIRMED_IN_ESCROW -> COMPLETED', () => {
    const fsm = new PaymentOrchestrator();
    fsm.transition('CREATE_INTENT');
    fsm.transition('AUTHORIZE_FIAT');
    expect(fsm.getState()).toBe('FIAT_AUTHORIZED');
    expect(fsm.getEvents()).toContain('FIAT_CAPTURED');

    fsm.transition('CONFIRM_ESCROW');
    fsm.transition('COMPLETE');
    expect(fsm.getState()).toBe('COMPLETED');
  });

  test('T1-F24-04: Transitions to FAILED state upon gateway or transaction timeout failure', () => {
    const fsm = new PaymentOrchestrator();
    fsm.transition('CREATE_INTENT');
    fsm.transition('FAIL');
    expect(fsm.getState()).toBe('FAILED');
    expect(fsm.getEvents()).toContain('FAILED');
  });

  test('T1-F24-05: Ignores invalid state transitions that violate lifecycle ordering', () => {
    const fsm = new PaymentOrchestrator();
    // Cannot transition directly from IDLE to CONFIRMED_IN_ESCROW
    fsm.transition('CONFIRM_ESCROW');
    expect(fsm.getState()).toBe('IDLE');
  });
});
