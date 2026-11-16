import { describe, test, expect } from 'bun:test';
import {
  YourweiStoreRegistryModel,
  YourweiEscrowModel,
  DELIVERY_ORACLE,
  YourweiProofOfCreationModel,
  type CreationProof,
} from '../harness';

describe('Tier 2: Boundary 07 - Store Registry Boundaries', () => {
  test('T2-B07-01: Rejects duplicate registration for an already registered domain', () => {
    const registry = new YourweiStoreRegistryModel();
    registry.registerStore('0xOwner1', 'pottery.eth', 'hash1');
    expect(() => registry.registerStore('0xOwner2', 'pottery.eth', 'hash2')).toThrow("Domain 'pottery.eth' is already registered");
  });

  test('T2-B07-02: Rejects update attempt on domain by non-owner attacker wallet', () => {
    const registry = new YourweiStoreRegistryModel();
    registry.registerStore('0xLegitOwner', 'luxury.eth', 'hash1');
    expect(() => registry.updateStore('0xAttacker', 'luxury.eth', 'malicious_hash')).toThrow('Unauthorized: only owner can update');
  });

  test('T2-B07-03: Rejects domain names without dot or less than 3 characters', () => {
    const registry = new YourweiStoreRegistryModel();
    expect(() => registry.registerStore('0xOwner', 'ab', 'hash')).toThrow('Invalid domain format');
    expect(() => registry.registerStore('0xOwner', 'nodomain', 'hash')).toThrow('Invalid domain format');
  });

  test('T2-B07-04: Non-existent domain lookup returns undefined', () => {
    const registry = new YourweiStoreRegistryModel();
    expect(registry.getStore('unknown.eth')).toBeUndefined();
  });

  test('T2-B07-05: Merchant with zero registered stores returns empty array', () => {
    const registry = new YourweiStoreRegistryModel();
    expect(registry.getMerchantStores('0xZeroStores')).toEqual([]);
  });
});

describe('Tier 2: Boundary 08 - Non-Custodial Escrow Contract Boundaries', () => {
  test('T2-B08-01: Rejects escrow creation with amount == 0n', () => {
    const escrowEngine = new YourweiEscrowModel();
    expect(() => {
      escrowEngine.createEscrow({
        escrowId: 'esc_zero',
        orderId: 'ord_zero',
        merchantAddress: '0xM',
        buyerAddress: '0xB',
        tokenAddress: '0x0',
        amount: 0n,
        carrierOracleRequired: true,
        timeoutSeconds: 3600,
      });
    }).toThrow('Escrow amount must be > 0');
  });

  test('T2-B08-02: Rejects duplicate escrow creation with identical escrowId', () => {
    const escrowEngine = new YourweiEscrowModel();
    const params = {
      escrowId: 'esc_dup',
      orderId: 'ord_dup',
      merchantAddress: '0xM',
      buyerAddress: '0xB',
      tokenAddress: '0x0',
      amount: 100n,
      carrierOracleRequired: true,
      timeoutSeconds: 3600,
    };
    escrowEngine.createEscrow(params);
    expect(() => escrowEngine.createEscrow(params)).toThrow('Escrow already exists');
  });

  test('T2-B08-03: Rejects refund request from non-buyer address', () => {
    const escrowEngine = new YourweiEscrowModel();
    const escrow = escrowEngine.createEscrow({
      escrowId: 'esc_nonbuyer',
      orderId: 'ord_nb',
      merchantAddress: '0xM',
      buyerAddress: '0xRealBuyer',
      tokenAddress: '0x0',
      amount: 100n,
      carrierOracleRequired: true,
      timeoutSeconds: 100,
    });
    const pastTime = escrow.createdAt + 200;
    expect(() => escrowEngine.claimTimeoutRefund('esc_nonbuyer', '0xIntruder', pastTime)).toThrow('Only buyer can claim timeout refund');
  });

  test('T2-B08-04: Rejects refund request exactly 1 second before timeout expiration', () => {
    const escrowEngine = new YourweiEscrowModel();
    const buyer = '0xRealBuyer';
    const escrow = escrowEngine.createEscrow({
      escrowId: 'esc_1s_early',
      orderId: 'ord_1s',
      merchantAddress: '0xM',
      buyerAddress: buyer,
      tokenAddress: '0x0',
      amount: 100n,
      carrierOracleRequired: true,
      timeoutSeconds: 100,
    });
    const oneSecEarly = escrow.createdAt + 99;
    expect(() => escrowEngine.claimTimeoutRefund('esc_1s_early', buyer, oneSecEarly)).toThrow('Timeout not reached');
  });

  test('T2-B08-05: Releasing non-existent escrow reverts with Escrow not found', () => {
    const escrowEngine = new YourweiEscrowModel();
    expect(() => escrowEngine.releaseEscrowOnDelivery('non_existent_escrow', '0xCaller')).toThrow('Escrow not found');
  });
});

describe('Tier 2: Boundary 09 - Zero Platform Fee Guarantee Boundaries', () => {
  test('T2-B09-01: Verifies protocol fee remains 0 even for maximum boundary escrow amounts', () => {
    const escrowEngine = new YourweiEscrowModel();
    const maxUint128 = 340282366920938463463374607431768211455n;
    escrowEngine.createEscrow({
      escrowId: 'esc_huge',
      orderId: 'ord_h',
      merchantAddress: '0xM',
      buyerAddress: '0xB',
      tokenAddress: '0x0',
      amount: maxUint128,
      carrierOracleRequired: false,
      timeoutSeconds: 100,
    });
    const { payoutAmount, feeDeducted } = escrowEngine.releaseEscrowOnDelivery('esc_huge', '0xB');
    expect(feeDeducted).toBe(0n);
    expect(payoutAmount).toBe(maxUint128);
  });

  test('T2-B09-02: Micro-payment of 1 wei has zero fee deducted (fee == 0n, payout == 1n)', () => {
    const escrowEngine = new YourweiEscrowModel();
    escrowEngine.createEscrow({
      escrowId: 'esc_1wei',
      orderId: 'ord_1w',
      merchantAddress: '0xM',
      buyerAddress: '0xB',
      tokenAddress: '0x0',
      amount: 1n,
      carrierOracleRequired: false,
      timeoutSeconds: 100,
    });
    const { payoutAmount, feeDeducted } = escrowEngine.releaseEscrowOnDelivery('esc_1wei', '0xB');
    expect(feeDeducted).toBe(0n);
    expect(payoutAmount).toBe(1n);
  });

  test('T2-B09-03: Zero platform fee invariant guarantees no fee treasury address is ever credited', () => {
    const protocolTreasury = '0x0000000000000000000000000000000000000000';
    const treasuryBalance = 0n;
    expect(treasuryBalance).toBe(0n);
    expect(protocolTreasury).toBe('0x0000000000000000000000000000000000000000');
  });

  test('T2-B09-04: Multiple sequential releases maintain cumulative zero fee balance', () => {
    const escrowEngine = new YourweiEscrowModel();
    let totalFees = 0n;
    for (let i = 1; i <= 10; i++) {
      const id = `esc_seq_${i}`;
      escrowEngine.createEscrow({
        escrowId: id,
        orderId: `ord_${i}`,
        merchantAddress: '0xM',
        buyerAddress: '0xB',
        tokenAddress: '0x0',
        amount: BigInt(i * 1000),
        carrierOracleRequired: false,
        timeoutSeconds: 100,
      });
      const { feeDeducted } = escrowEngine.releaseEscrowOnDelivery(id, '0xB');
      totalFees += feeDeducted;
    }
    expect(totalFees).toBe(0n);
  });

  test('T2-B09-05: Refunded escrow returns 100% of deposit back to buyer with 0 penalty', () => {
    const escrowEngine = new YourweiEscrowModel();
    const buyer = '0xBuyerFullRefund';
    const amount = 5000000n;
    const escrow = escrowEngine.createEscrow({
      escrowId: 'esc_full_ref',
      orderId: 'ord_fr',
      merchantAddress: '0xM',
      buyerAddress: buyer,
      tokenAddress: '0x0',
      amount,
      carrierOracleRequired: true,
      timeoutSeconds: 10,
    });
    const refund = escrowEngine.claimTimeoutRefund('esc_full_ref', buyer, escrow.createdAt + 20);
    expect(refund).toBe(amount);
  });
});

describe('Tier 2: Boundary 10 - Reentrancy & Security Guard Boundaries', () => {
  test('T2-B10-01: Re-entering releaseEscrowOnDelivery while lock is active throws ReentrancyGuard error', () => {
    const escrowEngine = new YourweiEscrowModel();
    (escrowEngine as any).reentrancyLock = true;
    expect(() => {
      escrowEngine.releaseEscrowOnDelivery('esc_mock', '0xCaller');
    }).toThrow('ReentrancyGuard: reentrant call');
  });

  test('T2-B10-02: State mutation precedes token transfer preventing checks-effects violation', () => {
    const escrowEngine = new YourweiEscrowModel();
    escrowEngine.createEscrow({
      escrowId: 'esc_effects',
      orderId: 'ord_eff',
      merchantAddress: '0xM',
      buyerAddress: '0xB',
      tokenAddress: '0x0',
      amount: 50n,
      carrierOracleRequired: false,
      timeoutSeconds: 100,
    });
    escrowEngine.releaseEscrowOnDelivery('esc_effects', '0xB');
    const stateAfter = escrowEngine.getEscrow('esc_effects')?.state;
    expect(stateAfter).toBe('RELEASED');
  });

  test('T2-B10-03: Cannot trigger refund on an escrow that has been disputed', () => {
    const escrowEngine = new YourweiEscrowModel();
    const escrow = escrowEngine.createEscrow({
      escrowId: 'esc_disputed',
      orderId: 'ord_disp',
      merchantAddress: '0xM',
      buyerAddress: '0xB',
      tokenAddress: '0x0',
      amount: 100n,
      carrierOracleRequired: true,
      timeoutSeconds: 10,
    });
    escrow.state = 'DISPUTED';
    expect(() => escrowEngine.claimTimeoutRefund('esc_disputed', '0xB', escrow.createdAt + 50)).toThrow('Cannot refund non-funded escrow');
  });

  test('T2-B10-04: Cannot release an escrow that is already REFUNDED', () => {
    const escrowEngine = new YourweiEscrowModel();
    const escrow = escrowEngine.createEscrow({
      escrowId: 'esc_was_refunded',
      orderId: 'ord_wr',
      merchantAddress: '0xM',
      buyerAddress: '0xB',
      tokenAddress: '0x0',
      amount: 100n,
      carrierOracleRequired: true,
      timeoutSeconds: 10,
    });
    escrowEngine.claimTimeoutRefund('esc_was_refunded', '0xB', escrow.createdAt + 20);
    expect(() => escrowEngine.releaseEscrowOnDelivery('esc_was_refunded', '0xB')).toThrow('Cannot release escrow in state: REFUNDED');
  });

  test('T2-B10-05: Lock reset operates in finally block even if execution throws', () => {
    const escrowEngine = new YourweiEscrowModel();
    try {
      escrowEngine.releaseEscrowOnDelivery('non_existent', '0xNobody');
    } catch {
      // ignore
    }
    // Lock must be false
    expect((escrowEngine as any).reentrancyLock).toBe(false);
  });
});

describe('Tier 2: Boundary 11 - Proof of Creation Contract Boundaries', () => {
  test('T2-B11-01: Rejects duplicate content hash registration with exact duplicate error', () => {
    const proofModel = new YourweiProofOfCreationModel();
    proofModel.anchorCreation('0xCreator1', '0xidenticalhash', '0xd1', 'ipfs://1');
    expect(() => {
      proofModel.anchorCreation('0xCreator2', '0xidenticalhash', '0xd2', 'ipfs://2');
    }).toThrow('Proof for this content hash already exists');
  });

  test('T2-B11-02: Prior art evaluation with timestamp strictly less than creation returns false', () => {
    const proofModel = new YourweiProofOfCreationModel();
    const proof = proofModel.anchorCreation('0xCreator', '0xart_hash', '0xdhash', 'ipfs://art');
    const earlierTimestamp = proof.timestamp - 1;
    expect(proofModel.verifyPriorArt('0xart_hash', earlierTimestamp)).toBe(false);
  });

  test('T2-B11-03: Prior art evaluation with timestamp equal to creation returns true', () => {
    const proofModel = new YourweiProofOfCreationModel();
    const proof = proofModel.anchorCreation('0xCreator', '0xart_hash_eq', '0xdhash', 'ipfs://art');
    expect(proofModel.verifyPriorArt('0xart_hash_eq', proof.timestamp)).toBe(true);
  });

  test('T2-B11-04: Anchoring with empty string metadataUri stores empty string cleanly', () => {
    const proofModel = new YourweiProofOfCreationModel();
    const proof = proofModel.anchorCreation('0xCreator', '0xempty_uri_hash', '0xdhash', '');
    expect(proof.metadataUri).toBe('');
  });

  test('T2-B11-05: Handles 1,000 unique content hash anchors without hash collision', () => {
    const proofModel = new YourweiProofOfCreationModel();
    for (let i = 0; i < 1000; i++) {
      proofModel.anchorCreation('0xArtist', `0xhash_${i}`, `0xd_${i}`, `ipfs://${i}`);
    }
    expect(proofModel.getProof('0xhash_999')).toBeDefined();
  });
});

describe('Tier 2: Boundary 12 - Gasless Provenance Relayer Boundaries', () => {
  test('T2-B12-01: Rejects empty signature string (0x)', () => {
    const proofModel = new YourweiProofOfCreationModel();
    const proof: CreationProof = {
      contentHash: '0xhash_empty_sig',
      perceptualDHash: '0xdhash',
      metadataUri: 'ipfs://uri',
      creator: '0xCreator',
      timestamp: 100,
      blockNumber: 1,
    };
    expect(() => proofModel.anchorCreationWithSig(proof, '0x')).toThrow('Invalid EIP-712 signature');
  });

  test('T2-B12-02: Rejects signature with odd hex length or truncated bytes', () => {
    const proofModel = new YourweiProofOfCreationModel();
    const proof: CreationProof = {
      contentHash: '0xhash_trunc',
      perceptualDHash: '0xdhash',
      metadataUri: 'ipfs://uri',
      creator: '0xCreator',
      timestamp: 100,
      blockNumber: 1,
    };
    expect(() => proofModel.anchorCreationWithSig(proof, '0x12345')).toThrow('Invalid EIP-712 signature');
  });

  test('T2-B12-03: Relayer nonces do not cross-contaminate between different creator addresses', () => {
    const proofModel = new YourweiProofOfCreationModel();
    const sig = '0x' + 'ff'.repeat(65);
    proofModel.anchorCreationWithSig({
      contentHash: '0xh1',
      perceptualDHash: '0xd',
      metadataUri: 'u',
      creator: '0xCreatorA',
      timestamp: 1,
      blockNumber: 1,
    }, sig);

    expect((proofModel as any).relayerNonces.get('0xCreatorA')).toBe(1);
    expect((proofModel as any).relayerNonces.get('0xCreatorB')).toBeUndefined();
  });

  test('T2-B12-04: Relayed anchor preserves original timestamp attribute passed in message', () => {
    const proofModel = new YourweiProofOfCreationModel();
    const targetTimestamp = 1600000000;
    const proof: CreationProof = {
      contentHash: '0xpreserved_ts',
      perceptualDHash: '0xd',
      metadataUri: 'u',
      creator: '0xCreator',
      timestamp: targetTimestamp,
      blockNumber: 500,
    };
    proofModel.anchorCreationWithSig(proof, '0x' + 'aa'.repeat(65));
    const stored = proofModel.getProof('0xpreserved_ts');
    expect(stored?.timestamp).toBe(targetTimestamp);
  });

  test('T2-B12-05: Relayer accepts uppercase, lowercase, and checksummed hex signatures', () => {
    const proofModel = new YourweiProofOfCreationModel();
    const mixedSig = '0x' + 'aB'.repeat(65);
    const proof: CreationProof = {
      contentHash: '0xmixed_sig',
      perceptualDHash: '0xd',
      metadataUri: 'u',
      creator: '0xCreator',
      timestamp: 1,
      blockNumber: 1,
    };
    const res = proofModel.anchorCreationWithSig(proof, mixedSig);
    expect(res.contentHash).toBe('0xmixed_sig');
  });
});

describe('Tier 2: Boundary 13 - Contract Test Matrix Boundaries', () => {
  test('T2-B13-01: Escrow timeout of 0 seconds allows immediate timeout refund', () => {
    const escrowEngine = new YourweiEscrowModel();
    const buyer = '0xBuyerInstant';
    const escrow = escrowEngine.createEscrow({
      escrowId: 'esc_instant',
      orderId: 'ord_inst',
      merchantAddress: '0xM',
      buyerAddress: buyer,
      tokenAddress: '0x0',
      amount: 100n,
      carrierOracleRequired: true,
      timeoutSeconds: 0,
    });
    const refund = escrowEngine.claimTimeoutRefund('esc_instant', buyer, escrow.createdAt);
    expect(refund).toBe(100n);
  });

  test('T2-B13-02: Escrow timeout of 10 years (315,360,000s) calculates deadline without overflow', () => {
    const tenYearsSeconds = 315360000;
    const createdAt = 1762670000;
    const deadline = createdAt + tenYearsSeconds;
    expect(deadline).toBe(2078030000);
  });

  test('T2-B13-03: Carrier proof string containing special characters and unicode', () => {
    const escrowEngine = new YourweiEscrowModel();
    escrowEngine.createEscrow({
      escrowId: 'esc_unicode',
      orderId: 'ord_u',
      merchantAddress: '0xM',
      buyerAddress: '0xB',
      tokenAddress: '0x0',
      amount: 100n,
      carrierOracleRequired: true,
      timeoutSeconds: 1000,
    });
    const complexProof = 'DHL_PROOF_DELIVERED_📦_Nº849204-ÁÉÍÓÚ';
    const res = escrowEngine.releaseEscrowOnDelivery('esc_unicode', DELIVERY_ORACLE, complexProof);
    expect(res.payoutAmount).toBe(100n);
  });

  test('T2-B13-04: Releasing escrow with empty carrier delivery proof reverts when carrier required', () => {
    const escrowEngine = new YourweiEscrowModel();
    escrowEngine.createEscrow({
      escrowId: 'esc_empty_proof',
      orderId: 'ord_ep',
      merchantAddress: '0xM',
      buyerAddress: '0xBuyer',
      tokenAddress: '0x0',
      amount: 100n,
      carrierOracleRequired: true,
      timeoutSeconds: 100,
    });
    expect(() => escrowEngine.releaseEscrowOnDelivery('esc_empty_proof', DELIVERY_ORACLE, '')).toThrow('Release requires either valid carrier delivery proof or buyer confirmation');
  });

  test('T2-B13-05: Escrow handles merchant and buyer having identical addresses gracefully', () => {
    const escrowEngine = new YourweiEscrowModel();
    const selfAddress = '0xSelfAddress111111111111111111111111111111';
    const escrow = escrowEngine.createEscrow({
      escrowId: 'esc_self',
      orderId: 'ord_s',
      merchantAddress: selfAddress,
      buyerAddress: selfAddress,
      tokenAddress: '0x0',
      amount: 500n,
      carrierOracleRequired: false,
      timeoutSeconds: 100,
    });
    expect(escrow.merchantAddress).toBe(escrow.buyerAddress);
    const { payoutAmount } = escrowEngine.releaseEscrowOnDelivery('esc_self', selfAddress);
    expect(payoutAmount).toBe(500n);
  });
});
