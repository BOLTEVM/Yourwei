import { describe, test, expect } from 'bun:test';
import {
  YOURWEI_STORE_REGISTRY_ABI,
  YOURWEI_ESCROW_ABI,
  YOURWEI_PROOF_OF_CREATION_ABI,
  CONTRACT_CONSTANTS,
  EscrowStateSol,
} from '../src';
import { EscrowRecordSchema } from '@yourwei/core';

describe('packages/boltevm-contracts Unit & Integration Tests', () => {
  test('ABIs are structurally well-formed with expected function names', () => {
    const storeRegistryFuncs = YOURWEI_STORE_REGISTRY_ABI.map((item) => item.name);
    expect(storeRegistryFuncs).toContain('registerStore');
    expect(storeRegistryFuncs).toContain('updateStore');
    expect(storeRegistryFuncs).toContain('setStoreActive');
    expect(storeRegistryFuncs).toContain('getStore');
    expect(storeRegistryFuncs).toContain('getMerchantStores');

    const escrowFuncs = YOURWEI_ESCROW_ABI.filter((item) => item.type === 'function').map((item) => ('name' in item ? item.name : ''));
    expect(escrowFuncs).toContain('createEscrow');
    expect(escrowFuncs).toContain('releaseEscrowOnDelivery');
    expect(escrowFuncs).toContain('claimTimeoutRefund');
    expect(escrowFuncs).toContain('getEscrow');
    expect(escrowFuncs).toContain('PROTOCOL_FEE_BPS');

    const proofFuncs = YOURWEI_PROOF_OF_CREATION_ABI.map((item) => item.name);
    expect(proofFuncs).toContain('anchorCreation');
    expect(proofFuncs).toContain('anchorCreationWithSig');
    expect(proofFuncs).toContain('verifyPriorArt');
    expect(proofFuncs).toContain('getProof');
  });

  test('PROTOCOL_FEE_BPS invariant is strictly zero (0 bps)', () => {
    expect(CONTRACT_CONSTANTS.PROTOCOL_FEE_BPS).toBe(0);
  });

  test('EscrowState enum ordinals match solidity spec', () => {
    expect(EscrowStateSol.PENDING).toBe(0);
    expect(EscrowStateSol.FUNDED).toBe(1);
    expect(EscrowStateSol.RELEASED).toBe(2);
    expect(EscrowStateSol.REFUNDED).toBe(3);
    expect(EscrowStateSol.DISPUTED).toBe(4);
  });

  test('Interoperates seamlessly with @yourwei/core EscrowRecordSchema', () => {
    // Mirrors an on-chain YourweiEscrow record (FUNDED -> core state DEPOSITED).
    const tsEscrow = {
      id: 'esc_123',
      orderId: 'ord_123',
      chainId: 1337,
      contractAddress: '0x5fbdb2315678afecb367f032d93f642f64180aa3',
      onChainEscrowId: 0,
      escrowType: 'PHYSICAL_SHIPMENT' as const,
      state: 'DEPOSITED' as const,
      tokenAddress: '0x0000000000000000000000000000000000000000',
      totalAmountUnits: '1000000000000000000',
      remainingBalanceUnits: '1000000000000000000',
      releasedAmountUnits: '0',
      merchantAddress: '0x1111111111111111111111111111111111111111',
      buyerAddress: '0x2222222222222222222222222222222222222222',
      carrierOracleRequired: true,
      carrierOracleSigner: '0x3333333333333333333333333333333333333333',
      timeoutTimestamp: 1_900_000_000,
    };

    const parsed = EscrowRecordSchema.safeParse(tsEscrow);
    expect(parsed.success).toBe(true);
    // The balance invariant is enforced: remaining cannot exceed total.
    expect(EscrowRecordSchema.safeParse({ ...tsEscrow, remainingBalanceUnits: '2000000000000000000' }).success).toBe(false);
    // Non-hex addresses are rejected.
    expect(EscrowRecordSchema.safeParse({ ...tsEscrow, buyerAddress: '0xBuyer' }).success).toBe(false);
  });
});
