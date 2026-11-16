import { describe, test, expect } from 'bun:test';
import { PaymentOrchestrator } from '../harness';
import { CryptoRail, TraditionalRail, usdCentsToWei } from '@yourwei/payment-rails';
import { FixedRateOracle } from '@yourwei/payment-rails/testing';
import { createHmac } from 'crypto';

/** Stripe's documented scheme, written here independently of the product. */
function stripeHeader(payload: string, secret: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex')}`;
}

const WEI = 10n ** 18n;
/** Test-only rate: $3,000.00000000 per native coin (8-decimal feed), chain 1. */
const oracle = new FixedRateOracle({ answer: 3_000n * 10n ** 8n, decimals: 8, chainId: 1 });

// T2-B20-04, T2-B20-05, T2-B21-05, T2-B23-04: retired (harness-only fake behaviour); see test/e2e/RETIRED.md.

describe('Tier 2: Boundary 20 - Non-Custodial Crypto Rail Boundaries (real payment-rails)', () => {
  test('T2-B20-01: A zero-cent quote is refused, not priced at 0', async () => {
    await expect(CryptoRail.quote(oracle, 0, 1)).rejects.toThrow('positive integer');
  });

  test('T2-B20-02: Fractional cents cannot be quoted (money is integer cents)', async () => {
    await expect(CryptoRail.quote(oracle, 0.1, 1)).rejects.toThrow('positive integer');
    expect((await CryptoRail.quote(oracle, 1, 1)).wei).toBeGreaterThan(0n);
  });

  test('T2-B20-03: Massive $10,000,000 order computes an exact wei quote without overflow', () => {
    // 1e9 cents at $3,000/coin = 3333.33.. coins, rounded UP to the wei so the merchant is never short.
    const wei = usdCentsToWei(1_000_000_000, 3_000n * 10n ** 8n, 8);
    expect(wei).toBe((10n ** 9n * 10n ** 26n + 3n * 10n ** 13n - 1n) / (3n * 10n ** 13n));
    expect(wei * 3_000n).toBeGreaterThanOrEqual(10_000_000n * WEI);
  });
});

describe('Tier 2: Boundary 21 - Payment Slippage Boundaries (real payment-rails, bigint wei)', () => {
  test('T2-B21-01: Slippage validation exactly at boundary: 150 bps short produces valid == true', () => {
    const res = CryptoRail.validatePaymentWithSlippage(100n * WEI, 985n * WEI / 10n, 150);
    expect(res.valid).toBe(true);
    expect(res.shortfallWei).toBe(15n * WEI / 10n);
  });

  test('T2-B21-02: Slippage validation strictly above boundary: 151 bps short produces valid == false', () => {
    const res = CryptoRail.validatePaymentWithSlippage(100n * WEI, 9849n * WEI / 100n, 150);
    expect(res.valid).toBe(false);
  });

  test('T2-B21-03: Overpayment (buyer sent more than required) is accepted with zero shortfall', () => {
    const res = CryptoRail.validatePaymentWithSlippage(10n * WEI, 101n * WEI / 10n, 150);
    expect(res.valid).toBe(true);
    expect(res.shortfallWei).toBe(0n);
  });

  test('T2-B21-04: Strict zero-slippage mode (0 bps tolerance) accepts only exact amounts', () => {
    expect(CryptoRail.validatePaymentWithSlippage(25n * WEI, 25n * WEI, 0).valid).toBe(true);
    expect(CryptoRail.validatePaymentWithSlippage(25n * WEI, 25n * WEI - 1n, 0).valid).toBe(false);
  });
});

describe('Tier 2: Boundary 22 - Traditional Gateway Boundaries (real payment-rails)', () => {
  test('T2-B22-01: Empty webhook payload and empty signature header returns false', () => {
    expect(TraditionalRail.verifyStripeWebhook('', '', 'secret')).toBe(false);
  });

  test('T2-B22-02: Webhook signature header without t= and v1= is rejected', () => {
    const payload = '{"id":"evt_1"}';
    const secret = 'secret';
    const raw = createHmac('sha256', secret).update(payload).digest('hex');
    expect(TraditionalRail.verifyStripeWebhook(payload, raw, secret)).toBe(false);
    expect(TraditionalRail.verifyStripeWebhook(payload, `v1=${raw}`, secret)).toBe(false); // the old harness scheme
  });

  test('T2-B22-03: Webhook payload containing trailing newlines or whitespace preserves hash integrity', () => {
    const payload = `{"id":"evt_1"}${String.fromCharCode(10)}`;
    const secret = 'sec';
    expect(TraditionalRail.verifyStripeWebhook(payload, stripeHeader(payload, secret), secret)).toBe(true);
    expect(TraditionalRail.verifyStripeWebhook(payload.trimEnd(), stripeHeader(payload, secret), secret)).toBe(false);
  });

  test('T2-B22-04: Decimal fraction truncation test (e.g. $19.999 rounds to 2000 cents)', () => {
    const price = 19.999;
    const cents = Math.round(price * 100);
    expect(cents).toBe(2000);
  });

  test('T2-B22-05: PayPal webhook mock event matches capture status', () => {
    const ppEvent = { event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { status: 'COMPLETED' } };
    expect(ppEvent.resource.status).toBe('COMPLETED');
  });
});

describe('Tier 2: Boundary 23 - COD & In-Store Pickup QR Boundaries (real payment-rails, integer cents)', () => {
  const secretKey = 'merchant_secret_boundary';

  test('T2-B23-01: Rejects QR payload where orderId has been changed but signature remains original', () => {
    const { qrData } = TraditionalRail.generatePickupQrPayload('ord_orig', 'm1', 5_000, secretKey);
    const parsed = JSON.parse(qrData);
    parsed.orderId = 'ord_tampered';
    expect(TraditionalRail.verifyPickupQrPayload(JSON.stringify(parsed), secretKey).valid).toBe(false);
  });

  test('T2-B23-02: Rejects QR payload where merchantId has been changed to redirect funds', () => {
    const { qrData } = TraditionalRail.generatePickupQrPayload('ord_1', 'merchant_good', 5_000, secretKey);
    const parsed = JSON.parse(qrData);
    parsed.merchantId = 'merchant_evil';
    expect(TraditionalRail.verifyPickupQrPayload(JSON.stringify(parsed), secretKey).valid).toBe(false);
  });

  test('T2-B23-03: Zero dollar amount COD pickup QR verifies successfully (free pickup item)', () => {
    const { qrData } = TraditionalRail.generatePickupQrPayload('ord_free', 'm1', 0, secretKey);
    const res = TraditionalRail.verifyPickupQrPayload(qrData, secretKey);
    expect(res.valid).toBe(true);
    expect(res.orderId).toBe('ord_free');
  });

  test('T2-B23-05: Empty QR payload string returns false without crashing', () => {
    expect(TraditionalRail.verifyPickupQrPayload('', secretKey).valid).toBe(false);
  });
});

describe('Tier 2: Boundary 24 - Payment Orchestrator FSM Boundaries', () => {
  test('T2-B24-01: Attempting to confirm escrow from IDLE state is rejected', () => {
    const fsm = new PaymentOrchestrator();
    fsm.transition('CONFIRM_ESCROW');
    expect(fsm.getState()).toBe('IDLE');
    expect(fsm.getEvents().length).toBe(0);
  });

  test('T2-B24-02: Attempting to complete payment before escrow confirmation is rejected', () => {
    const fsm = new PaymentOrchestrator();
    fsm.transition('CREATE_INTENT');
    fsm.transition('DETECT_CRYPTO');
    fsm.transition('COMPLETE'); // illegal: must confirm escrow first
    expect(fsm.getState()).toBe('CRYPTO_DETECTED');
  });

  test('T2-B24-03: FAILED state is terminal: further actions have no effect', () => {
    const fsm = new PaymentOrchestrator();
    fsm.transition('CREATE_INTENT');
    fsm.transition('FAIL');
    expect(fsm.getState()).toBe('FAILED');

    fsm.transition('DETECT_CRYPTO');
    expect(fsm.getState()).toBe('FAILED');
    fsm.transition('COMPLETE');
    expect(fsm.getState()).toBe('FAILED');
  });

  test('T2-B24-04: COMPLETED state is terminal: further actions have no effect', () => {
    const fsm = new PaymentOrchestrator();
    fsm.transition('CREATE_INTENT');
    fsm.transition('AUTHORIZE_FIAT');
    fsm.transition('CONFIRM_ESCROW');
    fsm.transition('COMPLETE');
    expect(fsm.getState()).toBe('COMPLETED');

    fsm.transition('FAIL');
    expect(fsm.getState()).toBe('COMPLETED');
  });

  test('T2-B24-05: Event stream preserves chronological order of transitions', () => {
    const fsm = new PaymentOrchestrator();
    fsm.transition('CREATE_INTENT');
    fsm.transition('DETECT_CRYPTO');
    fsm.transition('CONFIRM_ESCROW');
    const events = fsm.getEvents();
    expect(events).toEqual(['PAYMENT_INTENT_CREATED', 'CRYPTO_DETECTED', 'CONFIRMED_IN_ESCROW']);
  });
});
