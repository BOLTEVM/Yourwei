import { describe, test, expect } from 'bun:test';
import { createHmac } from 'node:crypto';
import { decodeFunctionData, getAddress, type Hex } from 'viem';
import { YOURWEI_ESCROW_ABI } from '@yourwei/boltevm-contracts';
import {
  ChainlinkFeedOracle,
  CryptoRail,
  PaymentOrchestrator,
  PriceUnavailableError,
  TraditionalRail,
  buildCreateEscrowTx,
  canTransition,
  computeStripeSignature,
  createStripeCheckoutSession,
  deriveEscrowId,
  encodeStripeForm,
  stripeSignatureHeader,
  usdCentsToWei,
  verifyEscrowPayment,
  verifyStripeSignature,
  type FeedReadClient,
} from '../src';
import { FakeChainClient, FixedRateOracle, makeEscrowCreatedLog } from '../src/testing';

const SECRET = 'whsec_test_secret';
const NOW = 1_762_680_000;

describe('Stripe signature verification', () => {
  const payload = '{"id":"evt_1","type":"checkout.session.completed"}';

  test('accepts a valid t=,v1= header', () => {
    const h = stripeSignatureHeader(payload, SECRET, NOW);
    expect(verifyStripeSignature(payload, h, SECRET, { nowSeconds: NOW + 10 })).toEqual({ ok: true, timestamp: NOW });
    expect(TraditionalRail.verifyStripeWebhook(payload, h, SECRET, { nowSeconds: NOW })).toBe(true);
  });

  test('signs `${t}.${payload}`, not the bare payload', () => {
    const bare = createHmac('sha256', SECRET).update(payload).digest('hex');
    expect(verifyStripeSignature(payload, `t=${NOW},v1=${bare}`, SECRET, { nowSeconds: NOW }).ok).toBe(false);
    expect(verifyStripeSignature(payload, `v1=${bare}`, SECRET, { nowSeconds: NOW })).toEqual({ ok: false, reason: 'malformed_header' });
  });

  test('rejects stale and far-future timestamps (300s tolerance)', () => {
    const h = stripeSignatureHeader(payload, SECRET, NOW);
    expect(verifyStripeSignature(payload, h, SECRET, { nowSeconds: NOW + 300 }).ok).toBe(true);
    expect(verifyStripeSignature(payload, h, SECRET, { nowSeconds: NOW + 301 })).toEqual({ ok: false, reason: 'timestamp_outside_tolerance' });
    expect(verifyStripeSignature(payload, h, SECRET, { nowSeconds: NOW - 301 }).ok).toBe(false);
  });

  test('rejects tampered payloads, wrong secrets and garbage', () => {
    const h = stripeSignatureHeader(payload, SECRET, NOW);
    expect(verifyStripeSignature(payload.replace('evt_1', 'evt_2'), h, SECRET, { nowSeconds: NOW }).ok).toBe(false);
    expect(verifyStripeSignature(payload, h, 'whsec_other', { nowSeconds: NOW }).ok).toBe(false);
    expect(verifyStripeSignature(payload, '', SECRET).ok).toBe(false);
    expect(verifyStripeSignature(payload, null, SECRET).ok).toBe(false);
    expect(verifyStripeSignature(payload, `t=${NOW},v1=zz`, SECRET, { nowSeconds: NOW }).ok).toBe(false);
    // Timestamp swapped after signing invalidates it.
    const sig = computeStripeSignature(payload, SECRET, NOW);
    expect(verifyStripeSignature(payload, `t=${NOW + 1},v1=${sig}`, SECRET, { nowSeconds: NOW }).ok).toBe(false);
  });

  test('any of several v1 signatures may match (secret rolling)', () => {
    const good = computeStripeSignature(payload, SECRET, NOW);
    const other = computeStripeSignature(payload, 'whsec_old', NOW);
    expect(verifyStripeSignature(payload, `t=${NOW},v1=${other},v1=${good},v0=abc`, SECRET, { nowSeconds: NOW }).ok).toBe(true);
  });
});

describe('Stripe Checkout Session REST call', () => {
  test('form-encodes server prices with an idempotency key', async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' }), { status: 200 });
    }) as unknown as typeof fetch;
    const s = await createStripeCheckoutSession({
      secretKey: 'sk_test_x',
      idempotencyKey: 'idem-1',
      orderId: 'ord_1',
      storeId: 'store_1',
      email: 'a@b.co',
      currency: 'usd',
      lineItems: [{ name: 'Mug & Saucer', unitAmountCents: 2500, quantity: 2 }],
      successUrl: 'https://shop.test/ok',
      cancelUrl: 'https://shop.test/cancel',
      fetch: fakeFetch,
    });
    expect(s.id).toBe('cs_test_1');
    expect(seen!.url).toBe('https://api.stripe.com/v1/checkout/sessions');
    const headers = seen!.init.headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBe('idem-1');
    expect(headers.Authorization).toBe('Bearer sk_test_x');
    const form = new URLSearchParams(String(seen!.init.body));
    expect(form.get('line_items[0][price_data][unit_amount]')).toBe('2500');
    expect(form.get('line_items[0][price_data][product_data][name]')).toBe('Mug & Saucer');
    expect(form.get('line_items[0][quantity]')).toBe('2');
    expect(form.get('client_reference_id')).toBe('ord_1');
    expect(form.get('metadata[storeId]')).toBe('store_1');
  });

  test('surfaces API errors without leaking the body', async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({ error: { code: 'api_key_invalid', message: 'sk_live_...' } }), { status: 401 })) as unknown as typeof fetch;
    await expect(
      createStripeCheckoutSession({
        secretKey: 'bad', idempotencyKey: 'k', orderId: 'o', storeId: 's', email: 'a@b.co', currency: 'usd',
        lineItems: [{ name: 'x', unitAmountCents: 1, quantity: 1 }], successUrl: 'https://a', cancelUrl: 'https://b', fetch: fakeFetch,
      })
    ).rejects.toThrow('Stripe API error 401 (api_key_invalid)');
  });

  test('encodeStripeForm nests objects and arrays', () => {
    expect(encodeStripeForm({ a: { b: [{ c: 1 }] }, d: undefined })).toBe('a%5Bb%5D%5B0%5D%5Bc%5D=1');
  });
});

describe('price oracles', () => {
  test('usdCentsToWei rounds up and uses integer math', () => {
    // $2000.00 per coin, 8 decimals: $20.00 = 0.01 coin.
    expect(usdCentsToWei(2000, 2000_00000000n, 8)).toBe(10n ** 16n);
    expect(usdCentsToWei(1, 3_00000000n, 8)).toBe(3333333333333334n);
    expect(() => usdCentsToWei(1.5, 1n, 8)).toThrow();
  });

  const feed = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419' as const;
  function feedClient(round: [bigint, bigint, bigint, bigint, bigint], decimals = 8): FeedReadClient & { reads: string[] } {
    const reads: string[] = [];
    return {
      reads,
      async readContract(args) {
        reads.push(args.functionName);
        return args.functionName === 'decimals' ? decimals : round;
      },
    };
  }

  test('ChainlinkFeedOracle reads latestRoundData and decimals', async () => {
    const client = feedClient([5n, 2000_00000000n, BigInt(NOW - 10), BigInt(NOW - 10), 5n]);
    const o = new ChainlinkFeedOracle({ feeds: { 1: { feed, client } }, now: () => NOW * 1000 });
    const q = await o.quoteWei(2000, 1);
    expect(q.wei).toBe(10n ** 16n);
    expect(q.rateSource).toContain('round:5');
    expect(q.expiresAt).toBe(NOW * 1000 + 15 * 60_000);
    await o.quoteWei(100, 1);
    expect(client.reads.filter((r) => r === 'decimals').length).toBe(1);
  });

  test('ChainlinkFeedOracle rejects stale, incomplete, negative and unknown-chain rounds', async () => {
    const mk = (round: [bigint, bigint, bigint, bigint, bigint]) => new ChainlinkFeedOracle({ feeds: { 1: { feed, client: feedClient(round) } }, now: () => NOW * 1000, maxAgeSeconds: 3600 });
    await expect(mk([5n, 1n, 0n, BigInt(NOW - 3601), 5n]).quoteWei(100, 1)).rejects.toThrow('stale_price');
    await expect(mk([5n, 0n, 0n, BigInt(NOW), 5n]).quoteWei(100, 1)).rejects.toThrow('non_positive_answer');
    await expect(mk([5n, -1n, 0n, BigInt(NOW), 5n]).quoteWei(100, 1)).rejects.toThrow(PriceUnavailableError);
    await expect(mk([5n, 1n, 0n, 0n, 5n]).quoteWei(100, 1)).rejects.toThrow('round_incomplete');
    await expect(mk([6n, 1n, 0n, BigInt(NOW), 5n]).quoteWei(100, 1)).rejects.toThrow('stale_round');
    await expect(mk([5n, 1n, 0n, BigInt(NOW), 5n]).quoteWei(100, 137)).rejects.toThrow('no_feed_for_chain');
  });

  test('CryptoRail.quote delegates to the oracle; slippage is integer', async () => {
    const q = await CryptoRail.quote(new FixedRateOracle({ answer: 2000_00000000n, decimals: 8, chainId: 1 }), 2000, 1);
    expect(q.wei).toBe(10n ** 16n);
    await expect(CryptoRail.quote(new FixedRateOracle({ answer: 1n, decimals: 8, chainId: 1 }), 0, 1)).rejects.toThrow();
    expect(CryptoRail.validatePaymentWithSlippage(10_000n, 9_900n, 150).valid).toBe(true);
    expect(CryptoRail.validatePaymentWithSlippage(10_000n, 9_500n, 150).valid).toBe(false);
    expect(CryptoRail.validatePaymentWithSlippage(10_000n, 10_001n).valid).toBe(true);
  });
});

describe('escrow tx builder and receipt verification', () => {
  const escrow = getAddress('0x00000000000000000000000000000000000e5c20');
  const merchant = getAddress('0x1111111111111111111111111111111111111111');
  const buyer = getAddress('0x2222222222222222222222222222222222222222');
  const nonce = ('0x' + 'ab'.repeat(32)) as Hex;
  const escrowId = deriveEscrowId('store_1', 'ord_1', nonce);
  const txHash = ('0x' + '33'.repeat(32)) as Hex;

  test('escrowId binds store, order and nonce', () => {
    expect(deriveEscrowId('store_1', 'ord_1', nonce)).toBe(escrowId);
    expect(deriveEscrowId('store_2', 'ord_1', nonce)).not.toBe(escrowId);
    expect(deriveEscrowId('store_1', 'ord_1', ('0x' + 'cd'.repeat(32)) as Hex)).not.toBe(escrowId);
  });

  test('buildCreateEscrowTx encodes createEscrow with value = amount', () => {
    const tx = buildCreateEscrowTx({ chainId: 1, escrowAddress: escrow, escrowId, orderId: 'ord_1', merchant, buyer, amountWei: 10n ** 16n, carrierOracleRequired: true, timeoutSeconds: 86400 });
    expect(tx.to).toBe(escrow);
    expect(tx.value).toBe('0x2386f26fc10000');
    const d = decodeFunctionData({ abi: YOURWEI_ESCROW_ABI, data: tx.data });
    expect(d.functionName).toBe('createEscrow');
    expect(d.args).toEqual([escrowId, 'ord_1', merchant, buyer, '0x0000000000000000000000000000000000000000', 10n ** 16n, true, 86400n]);
  });

  function chainWith(overrides: Partial<Parameters<typeof makeEscrowCreatedLog>[0]> = {}, status: 'success' | 'reverted' = 'success', to = escrow) {
    const chain = new FakeChainClient();
    const log = makeEscrowCreatedLog({ escrowAddress: escrow, escrowId, orderId: 'ord_1', merchant, buyer, amount: 1000n, carrierOracleRequired: true, timeoutSeconds: 86400n, ...overrides });
    chain.addReceipt(txHash, { status, to, blockNumber: 10n, logs: [log] }, BigInt(NOW));
    return chain;
  }
  const expected = { txHash, escrowAddress: escrow, escrowId, orderId: 'ord_1', merchant, buyer, minAmountWei: 1000n, carrierOracleRequired: true, minTimeoutSeconds: 86400, notAfterSeconds: NOW };

  test('rejects a buyer-chosen refund timeout below the store floor', async () => {
    // Buyer sends createEscrow with timeoutSeconds = 0, gets marked paid, then claimTimeoutRefund next block.
    expect(await verifyEscrowPayment(chainWith({ timeoutSeconds: 0n }), expected)).toEqual({ ok: false, reason: 'timeout_too_short' });
    expect(await verifyEscrowPayment(chainWith({ timeoutSeconds: 86399n }), expected)).toEqual({ ok: false, reason: 'timeout_too_short' });
    expect((await verifyEscrowPayment(chainWith({ timeoutSeconds: 86400n * 2n }), expected)).ok).toBe(true);
    // A missing or zero floor never passes.
    expect(await verifyEscrowPayment(chainWith(), { ...expected, minTimeoutSeconds: 0 })).toEqual({ ok: false, reason: 'timeout_too_short' });
  });

  test('accepts a matching receipt', async () => {
    expect(await verifyEscrowPayment(chainWith(), expected)).toEqual({ ok: true, amountWei: 1000n, blockNumber: 10n, blockTimestamp: NOW });
  });

  test('rejects every mismatch', async () => {
    expect(await verifyEscrowPayment(new FakeChainClient(), expected)).toEqual({ ok: false, reason: 'receipt_not_found' });
    expect((await verifyEscrowPayment(chainWith({}, 'reverted'), expected)).ok).toBe(false);
    expect(await verifyEscrowPayment(chainWith({}, 'success', merchant), expected)).toEqual({ ok: false, reason: 'wrong_contract' });
    expect(await verifyEscrowPayment(chainWith({ amount: 999n }), expected)).toEqual({ ok: false, reason: 'underpaid' });
    expect(await verifyEscrowPayment(chainWith({ buyer: merchant }), expected)).toEqual({ ok: false, reason: 'mismatch' });
    expect(await verifyEscrowPayment(chainWith({ merchant: buyer }), expected)).toEqual({ ok: false, reason: 'mismatch' });
    expect(await verifyEscrowPayment(chainWith({ orderId: 'ord_2' }), expected)).toEqual({ ok: false, reason: 'mismatch' });
    expect(await verifyEscrowPayment(chainWith({ carrierOracleRequired: false }), expected)).toEqual({ ok: false, reason: 'mismatch' });
    expect(await verifyEscrowPayment(chainWith({ escrowId: ('0x' + '00'.repeat(32)) as Hex }), expected)).toEqual({ ok: false, reason: 'event_not_found' });
    expect(await verifyEscrowPayment(chainWith({ escrowAddress: merchant }), expected)).toEqual({ ok: false, reason: 'event_not_found' });
    expect(await verifyEscrowPayment(chainWith(), { ...expected, notAfterSeconds: NOW - 1 })).toEqual({ ok: false, reason: 'quote_expired' });
    expect(await verifyEscrowPayment(chainWith(), { ...expected, minConfirmations: 3 })).toEqual({ ok: false, reason: 'insufficient_confirmations' });
  });
});

describe('order status machine', () => {
  test('paid is reachable once, only from pending or expired', () => {
    const fsm = new PaymentOrchestrator();
    expect(fsm.transition('paid')).toBe(true);
    expect(fsm.transition('paid')).toBe(false);
    expect(fsm.transition('fulfilled')).toBe(true);
    expect(fsm.transition('refunded')).toBe(true);
    expect(fsm.getHistory()).toEqual(['pending_payment', 'paid', 'fulfilled', 'refunded']);
    expect(canTransition('cancelled', 'paid')).toBe(false);
    expect(canTransition('expired', 'paid')).toBe(true);
    expect(canTransition('pending_payment', 'fulfilled')).toBe(false);
  });
});

describe('pickup QR', () => {
  test('signs integer cents and rejects tampering', () => {
    const { qrData } = TraditionalRail.generatePickupQrPayload('ord_555', 'store_1', 4999, 'salt');
    expect(TraditionalRail.verifyPickupQrPayload(qrData, 'salt')).toEqual({ valid: true, orderId: 'ord_555' });
    const tampered = JSON.stringify({ ...JSON.parse(qrData), amountCents: 1 });
    expect(TraditionalRail.verifyPickupQrPayload(tampered, 'salt').valid).toBe(false);
    expect(TraditionalRail.verifyPickupQrPayload(qrData, 'other').valid).toBe(false);
    expect(TraditionalRail.verifyPickupQrPayload('not json', 'salt').valid).toBe(false);
    expect(() => TraditionalRail.generatePickupQrPayload('o', 'm', 49.99, 'salt')).toThrow();
  });
});
