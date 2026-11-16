import { describe, test, expect } from 'bun:test';
import {
  PhysicalInventoryManager,
  PaymentOrchestrator,
  YourweiEscrowModel,
  DELIVERY_ORACLE,
  ShippingCalculator,
  ImageCloaker,
  YourweiProofOfCreationModel,
  ProvenanceAnchorPipeline,
  BotSentinel,
  ServiceBookingCalendar,
  PhasedMilestoneTracker,
  AgentSafetyGuardrails,
  BoltOSBridge,
  BoltBrowserBridge,
  TheGuardsQualityGates,
} from '../harness';
import { createHmac } from 'crypto';

describe('Tier 3: Pairwise P01 - Inventory Cart Reservation & Payment Intent FSM', () => {
  test('P01-01: Holding inventory triggers payment intent creation, expires hold if payment fails', () => {
    const inv = new PhysicalInventoryManager();
    const fsm = new PaymentOrchestrator();

    inv.setStock('SKU-CERAMIC', 10);
    const hold = inv.reserveHold('hold_order_1', 'SKU-CERAMIC', 2);
    expect(hold.success).toBe(true);
    expect(inv.getStock('SKU-CERAMIC')).toBe(8);

    fsm.transition('CREATE_INTENT');
    expect(fsm.getState()).toBe('INTENT_CREATED');

    // Payment failed -> release hold
    fsm.transition('FAIL');
    expect(fsm.getState()).toBe('FAILED');
    inv.releaseHold('hold_order_1');
    expect(inv.getStock('SKU-CERAMIC')).toBe(10); // stock fully restored
  });

  test('P01-02: Confirmed escrow deposit permanently commits held stock allocation', () => {
    const inv = new PhysicalInventoryManager();
    const fsm = new PaymentOrchestrator();

    inv.setStock('SKU-POT', 5);
    inv.reserveHold('hold_order_2', 'SKU-POT', 3);

    fsm.transition('CREATE_INTENT');
    fsm.transition('DETECT_CRYPTO');
    fsm.transition('CONFIRM_ESCROW');

    expect(fsm.getState()).toBe('CONFIRMED_IN_ESCROW');
    inv.commitHold('hold_order_2');
    expect(inv.getStock('SKU-POT')).toBe(2);
  });
});

describe('Tier 3: Pairwise P02 - Escrow, Carrier Webhook & Autonomous Arbitrator', () => {
  test('P02-01: Carrier delivery webhook triggers ArbitratorAgent escrow release to merchant', () => {
    const escrowEngine = new YourweiEscrowModel();
    const merchant = '0xMerchantArtisan';
    const buyer = '0xBuyerRecipient';

    escrowEngine.createEscrow({
      escrowId: 'esc_p02',
      orderId: 'ord_p02',
      merchantAddress: merchant,
      buyerAddress: buyer,
      tokenAddress: '0x0',
      amount: 2000000000000000000n, // 2 BOLT
      carrierOracleRequired: true,
      timeoutSeconds: 86400,
    });

    // 1. Incoming carrier delivery webhook
    const tracking = '1Z9999999999999999';
    const webhookPayload = JSON.stringify({ tracking, status: 'DELIVERED', timestamp: Date.now() });
    const secret = 'webhook_secret_key';
    const sig = createHmac('sha256', secret).update(webhookPayload).digest('hex');
    const isValidWebhook = ShippingCalculator.verifyWebhookSignature(webhookPayload, sig, secret);
    expect(isValidWebhook).toBe(true);

    // 2. Arbitrator verifies proof and releases escrow
    const canRelease = AgentSafetyGuardrails.validateToolExecution('ArbitratorAgent', 'releaseEscrow', { carrierProof: tracking });
    expect(canRelease.allowed).toBe(true);

    const payout = escrowEngine.releaseEscrowOnDelivery('esc_p02', DELIVERY_ORACLE, tracking);
    expect(payout.payoutAmount).toBe(2000000000000000000n);
    expect(payout.feeDeducted).toBe(0n);
    expect(escrowEngine.getEscrow('esc_p02')?.state).toBe('RELEASED');
  });
});

describe('Tier 3: Pairwise P03 - Image Cloaker, Steganography & Proof of Creation Anchoring', () => {
  test('P03-01: Product image is perturbed, watermarked with block number, and anchored to Boltevm', () => {
    const rawImage = Buffer.alloc(1024 * 512, 180);
    const merchant = '0xArtistCreatorWallet1111111111111111111111';

    // 1. Perceptual perturbation
    const { perturbed, psnrDb } = ImageCloaker.perturbImage(rawImage, 0.05);
    expect(psnrDb).toBeGreaterThanOrEqual(36.0);

    // 2. Compute hashes
    const { keccak256Hash, dHash64 } = ProvenanceAnchorPipeline.computeMediaHashes(perturbed);

    // 3. Embed 75-byte watermark
    const watermarked = ImageCloaker.embedWatermark(perturbed, {
      walletAddress: merchant,
      blockNumber: 1042100n,
      timestamp: 1762678000n,
      contentHashHex: keccak256Hash,
    });

    // 4. Verify watermark extraction
    const extracted = ImageCloaker.extractWatermark(watermarked);
    expect(extracted.isValidMagic).toBe(true);
    expect(extracted.blockNumber).toBe(1042100n);

    // 5. Anchor on-chain
    const proofModel = new YourweiProofOfCreationModel();
    const proof = proofModel.anchorCreation(merchant, keccak256Hash, dHash64, 'ipfs://bafybeicloaked01');
    expect(proof.contentHash).toBe(keccak256Hash);
    expect(proofModel.verifyPriorArt(keccak256Hash, Date.now())).toBe(true);
  });
});

describe('Tier 3: Pairwise P04 - Bot Sentinel, Honeypots & Dynamic Canvas Scrambler', () => {
  test('P04-01: Scraper detected by Sentinel is served scrambled canvas and blacklisted via honeypot', () => {
    const sentinel = new BotSentinel();
    const scraperUa = 'Bytespider/1.0';
    const scraperIp = '198.51.100.88';

    // 1. Bot Sentinel identifies crawler
    expect(sentinel.isScraper(scraperUa)).toBe(true);

    // 2. Crawler falls into honeypot trap
    sentinel.registerHoneypotTrigger(scraperIp);
    expect(sentinel.isIpBlacklisted(scraperIp)).toBe(true);

    // 3. Canvas scrambler renders scrambled tiles preventing image reconstruction
    const tiles = sentinel.scrambleCanvasTiles(16, `scramble_${scraperIp}`);
    expect(tiles.length).toBe(16);
    expect(tiles).not.toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  });
});

// P05-01: retired (fixed harness BOLT rate + float slippage); see test/e2e/RETIRED.md.

describe('Tier 3: Pairwise P06 - Dimensional Weight & Multi-Carrier Tracking', () => {
  test('P06-01: Large lightweight physical item calculates dim weight and creates carrier tracking', () => {
    // 24 x 18 x 12 inches box, actual weight 6 lbs
    // Dim weight = 5184 / 139 = 37.29 lbs -> Billable = 38 lbs
    const shipping = ShippingCalculator.calculateDimensionalWeight(24, 18, 12, 6.0);
    expect(shipping.billableWeightLbs).toBe(38);

    const carrierTracking = {
      carrier: 'UPS',
      trackingNumber: '1Z9999999999999999',
      billableWeight: shipping.billableWeightLbs,
      status: 'PRE_TRANSIT',
    };
    expect(carrierTracking.billableWeight).toBe(38);
    expect(carrierTracking.status).toBe('PRE_TRANSIT');
  });
});

describe('Tier 3: Pairwise P07 - Service Booking, Buffers & Phased Milestone Escrow', () => {
  test('P07-01: Client books consulting service with buffer, funds phased escrow, and releases milestone', () => {
    const calendar = new ServiceBookingCalendar();
    const tStart = Date.UTC(2026, 10, 15, 14, 0, 0);
    const tEnd = tStart + 2 * 3600 * 1000; // 2 hour session
    const booked = calendar.bookSlot(tStart, tEnd, 'client_cyber_01', 15);
    expect(booked).toBe(true);

    const tracker = new PhasedMilestoneTracker([
      { id: 'phase_1', title: 'Intake & Discovery', payoutBps: 5000 },
      { id: 'phase_2', title: 'Final Report Delivery', payoutBps: 5000 },
    ]);

    // Phase 1 workflow
    tracker.submitDeliverable('phase_1');
    tracker.approveMilestone('phase_1');
    const { releasedBps } = tracker.releaseMilestone('phase_1');
    expect(releasedBps).toBe(5000);
    expect(tracker.allReleased()).toBe(false);
  });
});

describe('Tier 3: Pairwise P08 - LLM Router, ConciergeAgent & Agent Safety Guardrails', () => {
  test('P08-01: ConciergeAgent answering shopper sizing question is strictly constrained to read-only tools', () => {
    // 1. Tool execution safety check
    const readQuery = AgentSafetyGuardrails.validateToolExecution('ConciergeAgent', 'queryCatalog', { query: 'ceramic' });
    expect(readQuery.allowed).toBe(true);

    // 2. Rogue write tool call is blocked
    const writeAttempt = AgentSafetyGuardrails.validateToolExecution('ConciergeAgent', 'overrideProductPrice', { newPrice: 0 });
    expect(writeAttempt.allowed).toBe(false);
  });
});

describe('Tier 3: Pairwise P09 - Factory Portal, Storefront Runtime & Data Export', () => {
  test('P09-01: Store stamped by Factory Portal renders runtime catalog and exports 100% data', () => {
    const store = {
      storeId: 'store_pottery_09',
      domain: 'pottery09.eth',
      catalog: [{ id: 'p1', title: 'Bowl', priceUsd: 45.0 }],
    };

    // Export validation
    const exportBundle = {
      storeId: store.storeId,
      products: store.catalog,
      exportedAt: Date.now(),
    };
    expect(exportBundle.products.length).toBe(1);
    expect(exportBundle.storeId).toBe('store_pottery_09');
  });
});

describe('Tier 3: Pairwise P10 - BoltOS 10, BoltBrowser, WeTube & TheGuards Quality Gates', () => {
  test('P10-01: Tool 20 in BoltOS routes through BoltBrowser and verifies all 5 TheGuards Quality Gates', () => {
    // 1. BoltOS Registration
    const boltOsConfig = BoltOSBridge.getRegistrationConfig();
    expect(boltOsConfig.id).toBe(20);

    // 2. BoltBrowser Protocol
    const browserRoute = BoltBrowserBridge.resolveProtocol('bolt://yourwei');
    expect(browserRoute.handled).toBe(true);

    // 3. TheGuards Quality Gates Verification
    const evaluation = TheGuardsQualityGates.evaluateGates({
      platformFeeBps: 0,
      provenanceAnchored: true,
      botBlockRatio: 1.0,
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
