import { describe, test, expect } from 'bun:test';
import {
  ImageCloaker,
  ProvenanceAnchorPipeline,
  YourweiProofOfCreationModel,
  PhysicalInventoryManager,
  PaymentOrchestrator,
  YourweiEscrowModel,
  DELIVERY_ORACLE,
  ShippingCalculator,
  AgentSafetyGuardrails,
} from '../harness';
import { createHmac } from 'crypto';

describe('Tier 4: Scenario 1 - Artisan Ceramicist Physical Order Lifecycle', () => {
  // Valid 20-byte hex EVM addresses (the watermark encodes the address as 20 raw bytes;
  // the previous mnemonic strings were neither hex nor 40 digits and decoded to zeros).
  const merchantAddress = '0xCe7A11C0ffee000000000000000000000000c1a1';
  const buyerAddress = '0xA11ce00000000000000000000000000000000a11';
  const escrowEngine = new YourweiEscrowModel();
  const proofContract = new YourweiProofOfCreationModel();
  const inventory = new PhysicalInventoryManager();
  const fsm = new PaymentOrchestrator();

  test('Step 1: Merchant lists handmade ceramic vase, photo is cloaked & anchored to Boltevm', () => {
    // 1. Raw photo upload
    const rawImage = Buffer.alloc(1024 * 512, 160); // 512KB mock photo
    const { perturbed, psnrDb, vitSimilarity } = ImageCloaker.perturbImage(rawImage, 0.05);

    expect(psnrDb).toBeGreaterThanOrEqual(36.0); // Human quality preserved
    expect(vitSimilarity).toBeLessThan(0.70); // Neural embeddings scrambled

    // 2. Compute media provenance hashes
    const { keccak256Hash, dHash64 } = ProvenanceAnchorPipeline.computeMediaHashes(perturbed);

    // 3. Steganographic watermark with 75-byte payload
    const watermarked = ImageCloaker.embedWatermark(perturbed, {
      walletAddress: merchantAddress,
      blockNumber: 1042500n,
      timestamp: 1762680000n,
      contentHashHex: keccak256Hash,
    });
    const extracted = ImageCloaker.extractWatermark(watermarked);
    expect(extracted.isValidMagic).toBe(true);
    expect(extracted.walletAddress.toLowerCase()).toBe(merchantAddress.toLowerCase());

    // 4. Anchor on Boltevm
    const proof = proofContract.anchorCreation(merchantAddress, keccak256Hash, dHash64, 'ipfs://bafybeicloakedceramic');
    expect(proof.contentHash).toBe(keccak256Hash);
    expect(proofContract.verifyPriorArt(keccak256Hash, Date.now())).toBe(true);

    // 5. Initialize physical inventory (only 3 handmade vases available)
    inventory.setStock('SKU-CERAMIC-VASE', 3);
    expect(inventory.getStock('SKU-CERAMIC-VASE')).toBe(3);
  });

  test('Step 2: Shopper Alice creates cart hold and selects Boltevm native crypto rail', () => {
    // 1. Temporary cart reservation hold for 1 vase
    const holdRes = inventory.reserveHold('hold_alice_01', 'SKU-CERAMIC-VASE', 1);
    expect(holdRes.success).toBe(true);
    expect(inventory.getStock('SKU-CERAMIC-VASE')).toBe(2);

    // 2. Calculate shipping: Dimensional weight for fragile ceramic box (14 x 14 x 20 inches, actual 8 lbs)
    const shipping = ShippingCalculator.calculateDimensionalWeight(14, 14, 20, 8.0);
    // Dim wt = 3920 / 139 = 28.2 lbs -> Billable = 29 lbs
    expect(shipping.billableWeightLbs).toBe(29);

    // 3. Calculate order total: Vase ($150) + Shipping ($35) = $185 USD
    // (The fixed-rate "$2.50/BOLT -> 74 BOLT" quote assertion was retired: see test/e2e/RETIRED.md.
    //  A real oracle-priced crypto purchase is tier7_real/real_purchase.test.ts.)

    // 4. Payment Intent FSM initializes
    fsm.transition('CREATE_INTENT');
    expect(fsm.getState()).toBe('INTENT_CREATED');
  });

  test('Step 3: Alice deposits 74 BOLT into non-custodial Boltevm Escrow contract', () => {
    const depositWei = 74n * 1000000000000000000n; // 74 BOLT in wei

    fsm.transition('DETECT_CRYPTO');
    fsm.transition('CONFIRM_ESCROW');
    expect(fsm.getState()).toBe('CONFIRMED_IN_ESCROW');

    const escrow = escrowEngine.createEscrow({
      escrowId: 'esc_ceramic_alice',
      orderId: 'ord_ceramic_alice',
      merchantAddress,
      buyerAddress,
      tokenAddress: '0x0', // native BOLT
      amount: depositWei,
      carrierOracleRequired: true,
      timeoutSeconds: 86400 * 14, // 14 days
    });

    expect(escrow.state).toBe('FUNDED');
    expect(escrow.amount).toBe(depositWei);

    // Stock allocation permanently committed
    inventory.commitHold('hold_alice_01');
    expect(inventory.getStock('SKU-CERAMIC-VASE')).toBe(2);
  });

  test('Step 4: Merchant ships parcel via USPS, delivery webhook triggers Arbitrator release', () => {
    const tracking = '9400111899223333444455';
    const webhookPayload = JSON.stringify({
      carrier: 'USPS',
      trackingNumber: tracking,
      status: 'DELIVERED',
      deliveredAt: '2026-11-12T16:42:00Z',
    });
    const webhookSecret = 'usps_production_webhook_secret';
    const sig = createHmac('sha256', webhookSecret).update(webhookPayload).digest('hex');

    // 1. Webhook listener verifies authenticity
    const isValidSig = ShippingCalculator.verifyWebhookSignature(webhookPayload, sig, webhookSecret);
    expect(isValidSig).toBe(true);

    // 2. ArbitratorAgent validates proof
    const safetyCheck = AgentSafetyGuardrails.validateToolExecution('ArbitratorAgent', 'releaseEscrow', { carrierProof: tracking });
    expect(safetyCheck.allowed).toBe(true);

    // 3. Escrow release with ZERO platform fee extraction (100% payout to ceramicist)
    const release = escrowEngine.releaseEscrowOnDelivery('esc_ceramic_alice', DELIVERY_ORACLE, tracking);
    expect(release.payoutAmount).toBe(74n * 1000000000000000000n);
    expect(release.feeDeducted).toBe(0n); // 0 platform fee!

    const finalEscrow = escrowEngine.getEscrow('esc_ceramic_alice');
    expect(finalEscrow?.state).toBe('RELEASED');

    fsm.transition('COMPLETE');
    expect(fsm.getState()).toBe('COMPLETED');
  });
});
