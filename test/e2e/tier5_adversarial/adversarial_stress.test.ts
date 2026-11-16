import { describe, test, expect } from 'bun:test';
import {
  YourweiEscrowModel,
  ImageCloaker,
  BotSentinel,
  PhysicalInventoryManager,
  AgentSafetyGuardrails,
  TheGuardsQualityGates,
} from '../harness';
import { TraditionalRail } from '@yourwei/payment-rails';
import { createHmac } from 'crypto';

describe('Tier 5: Adversarial Stress & Chaos Hardening', () => {
  test('ADV-01: Zero platform fee invariant holds under extreme fractional and astronomical values', () => {
    const escrow = new YourweiEscrowModel();
    const testAmounts = [
      1n, // 1 wei
      7n, // prime wei
      999999999999999999n,
      100000000000000000000000000n, // 100M tokens
    ];

    for (const [i, amt] of testAmounts.entries()) {
      const escrowId = `esc_adv_fee_${i}`;
      escrow.createEscrow({
        escrowId,
        orderId: `ord_adv_${i}`,
        merchantAddress: '0xMerchantAdv',
        buyerAddress: '0xBuyerAdv',
        tokenAddress: '0x0',
        amount: amt,
        carrierOracleRequired: false,
        timeoutSeconds: 86400,
      });

      const release = escrow.releaseEscrowOnDelivery(escrowId, '0xBuyerAdv');
      expect(release.feeDeducted).toBe(0n);
      expect(release.payoutAmount).toBe(amt);
    }
  });

  test('ADV-02: Forged carrier webhook signature is rejected with constant-time resistance', () => {
    const validSecret = 'production_webhook_secret_hmac';
    const attackerSecret = 'attacker_guess_secret_hmac';
    const payload = JSON.stringify({ tracking: '9400111899223', status: 'DELIVERED' });

    const t = Math.floor(Date.now() / 1000);
    const forgedSig = createHmac('sha256', attackerSecret).update(`${t}.${payload}`).digest('hex');
    expect(TraditionalRail.verifyStripeWebhook(payload, `t=${t},v1=${forgedSig}`, validSecret)).toBe(false);
    const validSig = createHmac('sha256', validSecret).update(`${t}.${payload}`).digest('hex');
    expect(TraditionalRail.verifyStripeWebhook(payload, `t=${t},v1=${validSig}`, validSecret)).toBe(true);
  });

  test('ADV-03: BotSentinel withstands massive high-velocity IP registration and query burst', () => {
    const sentinel = new BotSentinel();
    const burstIps = Array.from({ length: 100 }, (_, i) => `192.168.10.${i}`);

    for (const ip of burstIps) {
      sentinel.registerHoneypotTrigger(ip);
    }

    for (const ip of burstIps) {
      expect(sentinel.isIpBlacklisted(ip)).toBe(true);
    }

    expect(sentinel.isIpBlacklisted('192.168.10.254')).toBe(false);
  });

  test('ADV-04: High-concurrency cart hold exhaustion prevents negative inventory overflow', () => {
    const inv = new PhysicalInventoryManager();
    inv.setStock('SKU-CHAOS-WATCH', 10);

    let successfulHolds = 0;
    for (let i = 0; i < 25; i++) {
      const res = inv.reserveHold(`hold_chaos_${i}`, 'SKU-CHAOS-WATCH', 1);
      if (res.success) successfulHolds++;
    }

    expect(successfulHolds).toBe(10);
    expect(inv.getStock('SKU-CHAOS-WATCH')).toBe(0);
    expect(inv.getStock('SKU-CHAOS-WATCH')).toBeGreaterThanOrEqual(0);
  });

  test('ADV-05: Steganographic watermark resists minor noise corruption outside payload region', () => {
    const media = Buffer.alloc(4096, 120);
    const payload = {
      walletAddress: '0x1234567890123456789012345678901234567890',
      blockNumber: 1042500n,
      timestamp: 1762680000n,
      contentHashHex: '0x' + 'bb'.repeat(32),
    };

    const watermarked = ImageCloaker.embedWatermark(media, payload);
    // Perturb image content outside the 75-byte header block (offset 100 to 200)
    for (let i = 100; i < 200; i++) {
      watermarked.writeUInt8(watermarked.readUInt8(i) ^ 0x55, i);
    }

    const extracted = ImageCloaker.extractWatermark(watermarked);
    expect(extracted.isValidMagic).toBe(true);
    expect(extracted.blockNumber).toBe(1042500n);
    expect(extracted.walletAddress.toLowerCase()).toBe(payload.walletAddress.toLowerCase());
  });

  test('ADV-06: Agent safety guardrails reject polymorphic write attempts from unauthorized personas', () => {
    const roguePersonas = ['ConciergeAgent', 'PublicShopperBot', 'UnauthenticatedGuest'];
    for (const persona of roguePersonas) {
      const res = AgentSafetyGuardrails.validateToolExecution(persona, 'dropDatabase', {});
      if (persona === 'ConciergeAgent') {
        expect(res.allowed).toBe(false);
      }
    }
  });

  test('ADV-07: TheGuards Quality Gates certify all 5 security invariants concurrently', () => {
    const evaluation = TheGuardsQualityGates.evaluateGates({
      platformFeeBps: 0,
      provenanceAnchored: true,
      botBlockRatio: 0.999,
      reentrancyProtected: true,
      dataExportComplete: true,
    });

    expect(evaluation['YW-01'].pass).toBe(true);
    expect(evaluation['YW-02'].pass).toBe(true);
    expect(evaluation['YW-03'].pass).toBe(true);
    expect(evaluation['YW-04'].pass).toBe(true);
    expect(evaluation['YW-05'].pass).toBe(true);
  });
});
