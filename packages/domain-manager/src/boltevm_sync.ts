import {
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  hashTypedData,
  isAddress,
  verifyTypedData,
  type Hex,
} from 'viem';
import { YOURWEI_STORE_REGISTRY_ABI } from '@yourwei/boltevm-contracts';
import { normalizeDomain } from './domain_name.js';

/**
 * EIP-712 domain claim signed by the merchant wallet once DNS is verified.
 *
 * YourweiStoreRegistry enforces authorisation on-chain: a write must come
 * either from the merchant itself (msg.sender == merchant, see
 * encodeRegisterStore) or carry this signature (registerStoreWithSig, see
 * encodeRegisterStoreWithSig), which the contract checks against the same
 * domain (name "YourweiStoreRegistry", version "1", chainId,
 * verifyingContract) and type below. `nonce` must equal the registry's
 * nonces(merchant) at execution time (read it with readMerchantNonce) and is
 * consumed on use, so a signature can never be replayed.
 *
 * The platform still verifies the signature off-chain before relaying, so a
 * bad claim is rejected before any gas is spent.
 */
export const DOMAIN_CLAIM_TYPES = {
  DomainClaim: [
    { name: 'domain', type: 'string' },
    { name: 'storeId', type: 'string' },
    { name: 'merchant', type: 'address' },
    { name: 'ipfsManifestHash', type: 'string' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

/** Signed manifest update for a store the merchant already owns. */
export const STORE_UPDATE_TYPES = {
  StoreUpdate: [
    { name: 'domain', type: 'string' },
    { name: 'merchant', type: 'address' },
    { name: 'ipfsManifestHash', type: 'string' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

/** Signed active/inactive toggle for a store the merchant already owns. */
export const STORE_STATUS_TYPES = {
  StoreStatus: [
    { name: 'domain', type: 'string' },
    { name: 'merchant', type: 'address' },
    { name: 'isActive', type: 'bool' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

export interface DomainClaim {
  domain: string;
  storeId: string;
  merchant: `0x${string}`;
  ipfsManifestHash: string;
  nonce: bigint;
  deadline: bigint;
}

export interface StoreUpdateAuth {
  domain: string;
  merchant: `0x${string}`;
  ipfsManifestHash: string;
  nonce: bigint;
  deadline: bigint;
}

export interface StoreStatusAuth {
  domain: string;
  merchant: `0x${string}`;
  isActive: boolean;
  nonce: bigint;
  deadline: bigint;
}

export interface ClaimDomainParams {
  chainId: number;
  registryAddress: `0x${string}`;
}

const CID_RE = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,})$/;

export function buildDomainClaim(
  input: { domain: string; storeId: string; merchant: string; ipfsManifestHash: string; nonce: bigint; deadline: bigint },
  reservedSuffixes: readonly string[] = []
): DomainClaim {
  if (!isAddress(input.merchant)) throw new Error('Invalid merchant address');
  if (!CID_RE.test(input.ipfsManifestHash)) throw new Error('ipfsManifestHash must be a CIDv0 or base32 CIDv1');
  if (input.deadline <= 0n) throw new Error('deadline must be positive');
  if (input.nonce < 0n) throw new Error('nonce must be non-negative');
  return {
    domain: normalizeDomain(input.domain, reservedSuffixes),
    storeId: input.storeId,
    merchant: getAddress(input.merchant),
    ipfsManifestHash: input.ipfsManifestHash,
    nonce: input.nonce,
    deadline: input.deadline,
  };
}

function registryDomain(p: ClaimDomainParams) {
  return {
    name: 'YourweiStoreRegistry',
    version: '1',
    chainId: p.chainId,
    verifyingContract: p.registryAddress,
  } as const;
}

/** Typed-data envelope to hand to the merchant's wallet (eth_signTypedData_v4). */
export function domainClaimTypedData(claim: DomainClaim, p: ClaimDomainParams) {
  return {
    domain: registryDomain(p),
    types: DOMAIN_CLAIM_TYPES,
    primaryType: 'DomainClaim' as const,
    message: claim,
  };
}

export function storeUpdateTypedData(update: StoreUpdateAuth, p: ClaimDomainParams) {
  return {
    domain: registryDomain(p),
    types: STORE_UPDATE_TYPES,
    primaryType: 'StoreUpdate' as const,
    message: update,
  };
}

export function storeStatusTypedData(status: StoreStatusAuth, p: ClaimDomainParams) {
  return {
    domain: registryDomain(p),
    types: STORE_STATUS_TYPES,
    primaryType: 'StoreStatus' as const,
    message: status,
  };
}

/** The EIP-712 digest the registry recovers from; equals YourweiStoreRegistry.hashDomainClaim(claim). */
export function hashDomainClaim(claim: DomainClaim, p: ClaimDomainParams): Hex {
  return hashTypedData(domainClaimTypedData(claim, p));
}

export type ClaimCheck = { ok: true } | { ok: false; reason: string };

export async function verifyDomainClaimSignature(
  claim: DomainClaim,
  signature: Hex,
  p: ClaimDomainParams,
  nowSeconds = Math.floor(Date.now() / 1000)
): Promise<ClaimCheck> {
  if (claim.deadline < BigInt(nowSeconds)) return { ok: false, reason: 'Claim has expired' };
  try {
    const ok = await verifyTypedData({
      address: claim.merchant,
      signature,
      ...domainClaimTypedData(claim, p),
    });
    return ok ? { ok: true } : { ok: false, reason: 'Signature does not match merchant' };
  } catch {
    return { ok: false, reason: 'Malformed signature' };
  }
}

/** Direct path: the transaction must be sent BY claim.merchant, or the registry reverts. */
export function encodeRegisterStore(claim: DomainClaim): Hex {
  return encodeFunctionData({
    abi: YOURWEI_STORE_REGISTRY_ABI,
    functionName: 'registerStore',
    args: [claim.merchant, claim.domain, claim.ipfsManifestHash],
  });
}

/** Relayed path: any account may send this; the registry verifies the merchant's EIP-712 signature. */
export function encodeRegisterStoreWithSig(claim: DomainClaim, signature: Hex): Hex {
  return encodeFunctionData({
    abi: YOURWEI_STORE_REGISTRY_ABI,
    functionName: 'registerStoreWithSig',
    args: [claim, signature],
  });
}

/** Direct path: the transaction must be sent BY claim.merchant (the store owner). */
export function encodeUpdateStore(claim: DomainClaim): Hex {
  return encodeFunctionData({
    abi: YOURWEI_STORE_REGISTRY_ABI,
    functionName: 'updateStore',
    args: [claim.merchant, claim.domain, claim.ipfsManifestHash],
  });
}

export function encodeUpdateStoreWithSig(update: StoreUpdateAuth, signature: Hex): Hex {
  return encodeFunctionData({
    abi: YOURWEI_STORE_REGISTRY_ABI,
    functionName: 'updateStoreWithSig',
    args: [update, signature],
  });
}

export function encodeSetStoreActiveWithSig(status: StoreStatusAuth, signature: Hex): Hex {
  return encodeFunctionData({
    abi: YOURWEI_STORE_REGISTRY_ABI,
    functionName: 'setStoreActiveWithSig',
    args: [status, signature],
  });
}

/** Calldata for nonces(merchant), for callers doing a raw eth_call. */
export function encodeNoncesCall(merchant: `0x${string}`): Hex {
  return encodeFunctionData({
    abi: YOURWEI_STORE_REGISTRY_ABI,
    functionName: 'nonces',
    args: [getAddress(merchant)],
  });
}

export function decodeNoncesResult(data: Hex): bigint {
  return decodeFunctionResult({ abi: YOURWEI_STORE_REGISTRY_ABI, functionName: 'nonces', data });
}

/** Minimal eth_call surface; a viem PublicClient's `call` satisfies it. */
export interface RegistryCaller {
  call(args: { to: `0x${string}`; data: Hex }): Promise<{ data?: Hex | undefined }>;
}

/** The nonce the next signed action by `merchant` must use. */
export async function readMerchantNonce(
  client: RegistryCaller,
  registryAddress: `0x${string}`,
  merchant: `0x${string}`
): Promise<bigint> {
  const { data } = await client.call({ to: registryAddress, data: encodeNoncesCall(merchant) });
  if (!data || data === '0x') throw new Error('Registry returned no data for nonces(); is the address a YourweiStoreRegistry?');
  return decodeNoncesResult(data);
}
