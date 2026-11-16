import { describe, expect, test } from 'bun:test';
import { DELIVERY_ORACLE, YourweiEscrowModel, YourweiStoreRegistryModel } from '../harness';

/**
 * The harness models mirror YourweiEscrow / YourweiStoreRegistry. These cases
 * are the same attacks the Foundry suites (Escrow.t.sol, StoreRegistry.t.sol)
 * prove the contracts refuse, so the models cannot drift back to the old,
 * unauthenticated behaviour.
 */
const MERCHANT = '0x1111111111111111111111111111111111111111';
const BUYER = '0x2222222222222222222222222222222222222222';
const SQUATTER = '0x9999999999999999999999999999999999999999';
const CID = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';

function fundedEscrow(oracleRequired: boolean) {
  const e = new YourweiEscrowModel();
  e.createEscrow({
    escrowId: 'esc', orderId: 'ord', merchantAddress: MERCHANT, buyerAddress: BUYER,
    tokenAddress: '0x0000000000000000000000000000000000000000', amount: 10n ** 18n,
    carrierOracleRequired: oracleRequired, timeoutSeconds: 86400,
  });
  return e;
}

describe('Escrow model mirrors YourweiEscrow release authorization', () => {
  test('merchant cannot self-release, even with a "proof" string', () => {
    expect(() => fundedEscrow(true).releaseEscrowOnDelivery('esc', MERCHANT, 'FAKE_TRACKING')).toThrow('UnauthorizedCaller');
    expect(() => fundedEscrow(false).releaseEscrowOnDelivery('esc', MERCHANT)).toThrow('UnauthorizedCaller');
  });
  test('stranger cannot release a non-oracle escrow', () => {
    expect(() => fundedEscrow(false).releaseEscrowOnDelivery('esc', SQUATTER, 'x')).toThrow('UnauthorizedCaller');
  });
  test('oracle cannot release a non-oracle escrow, and needs a proof on a gated one', () => {
    expect(() => fundedEscrow(false).releaseEscrowOnDelivery('esc', DELIVERY_ORACLE, 'proof')).toThrow('UnauthorizedCaller');
    expect(() => fundedEscrow(true).releaseEscrowOnDelivery('esc', DELIVERY_ORACLE, '')).toThrow('carrier delivery proof');
    expect(fundedEscrow(true).releaseEscrowOnDelivery('esc', DELIVERY_ORACLE, 'USPS_9400').payoutAmount).toBe(10n ** 18n);
  });
  test('buyer can confirm without a proof', () => {
    expect(fundedEscrow(true).releaseEscrowOnDelivery('esc', BUYER).payoutAmount).toBe(10n ** 18n);
  });
  test('zero oracle is rejected at construction', () => {
    expect(() => new YourweiEscrowModel('0x0000000000000000000000000000000000000000')).toThrow('ZeroOracle');
    expect(() => new YourweiEscrowModel('')).toThrow('ZeroOracle');
  });
});

describe('Registry model mirrors YourweiStoreRegistry authorization', () => {
  test('squatter cannot register, update or toggle for someone else', () => {
    const r = new YourweiStoreRegistryModel();
    expect(() => r.registerStore(MERCHANT, 'artisan.com', CID, SQUATTER)).toThrow('UnauthorizedStoreAccess');
    r.registerStore(MERCHANT, 'artisan.com', CID);
    expect(() => r.updateStore(MERCHANT, 'artisan.com', CID, SQUATTER)).toThrow('UnauthorizedStoreAccess');
    expect(() => r.setStoreActive(MERCHANT, 'artisan.com', false, SQUATTER)).toThrow('UnauthorizedStoreAccess');
    expect(() => r.updateStore(SQUATTER, 'artisan.com', CID)).toThrow('Unauthorized');
  });
  test('zero merchant and empty manifest are rejected', () => {
    const r = new YourweiStoreRegistryModel();
    expect(() => r.registerStore('0x0000000000000000000000000000000000000000', 'a.com', CID)).toThrow('ZeroMerchant');
    expect(() => r.registerStore(MERCHANT, 'a.com', '')).toThrow('EmptyManifestHash');
  });
  test('domain rules match the contract (lowercase, labels, dots, hyphens)', () => {
    const r = new YourweiStoreRegistryModel();
    for (const bad of ['A.com', 'ab', '.a.com', 'a.com.', 'a..com', '-a.com', 'a-.com', 'xn--bcher.d e', `${'a'.repeat(64)}.com`, 'bücher.de']) {
      expect(() => r.registerStore(MERCHANT, bad, CID)).toThrow('Invalid domain format');
    }
    expect(r.registerStore(MERCHANT, 'xn--bcher-kva.de', CID).domain).toBe('xn--bcher-kva.de');
  });
  test('signed relay: correct signer and nonce succeed; replay, wrong signer, expiry and cancelled nonce fail', () => {
    const r = new YourweiStoreRegistryModel();
    const claim = { domain: 'shop.example.com', merchant: MERCHANT, ipfsManifestHash: CID, nonce: 0n, deadline: 2_000 };
    expect(() => r.registerStoreWithSig(claim, SQUATTER, 1_000)).toThrow('InvalidSigner');
    expect(() => r.registerStoreWithSig(claim, MERCHANT, 2_001)).toThrow('SignatureExpired');
    expect(r.registerStoreWithSig(claim, MERCHANT, 2_000).merchantAddress).toBe(MERCHANT); // deadline inclusive
    expect(r.nonceOf(MERCHANT)).toBe(1n);
    expect(() => r.registerStoreWithSig({ ...claim, domain: 'other.example.com' }, MERCHANT, 1_000)).toThrow('InvalidNonce');
    r.cancelNonce(MERCHANT);
    expect(() => r.registerStoreWithSig({ ...claim, domain: 'other.example.com', nonce: 1n }, MERCHANT, 1_000)).toThrow('InvalidNonce');
    expect(r.registerStoreWithSig({ ...claim, domain: 'other.example.com', nonce: 2n }, MERCHANT, 1_000).domain).toBe('other.example.com');
  });
});
