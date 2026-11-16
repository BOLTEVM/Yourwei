/**
 * TypeScript types matching Boltevm smart contracts.
 */

export interface StoreMetadataSol {
  merchantAddress: string;
  domain: string;
  ipfsManifestHash: string;
  isActive: boolean;
  registeredAt: bigint;
}

/** Matches YourweiStoreRegistry.DomainClaim (EIP-712 primary type "DomainClaim"). */
export interface DomainClaimSol {
  domain: string;
  storeId: string;
  merchant: `0x${string}`;
  ipfsManifestHash: string;
  nonce: bigint;
  deadline: bigint;
}

/** Matches YourweiStoreRegistry.StoreUpdate (EIP-712 primary type "StoreUpdate"). */
export interface StoreUpdateSol {
  domain: string;
  merchant: `0x${string}`;
  ipfsManifestHash: string;
  nonce: bigint;
  deadline: bigint;
}

/** Matches YourweiStoreRegistry.StoreStatus (EIP-712 primary type "StoreStatus"). */
export interface StoreStatusSol {
  domain: string;
  merchant: `0x${string}`;
  isActive: boolean;
  nonce: bigint;
  deadline: bigint;
}

export enum EscrowStateSol {
  PENDING = 0,
  FUNDED = 1,
  RELEASED = 2,
  REFUNDED = 3,
  DISPUTED = 4,
}

export interface EscrowSol {
  escrowId: `0x${string}`;
  orderId: string;
  merchant: `0x${string}`;
  buyer: `0x${string}`;
  token: `0x${string}`;
  amount: bigint;
  carrierOracleRequired: boolean;
  createdAt: bigint;
  timeoutSeconds: bigint;
  state: EscrowStateSol;
}

export interface CreationProofSol {
  contentHash: `0x${string}`;
  perceptualDHash: `0x${string}`;
  metadataUri: string;
  creator: `0x${string}`;
  timestamp: bigint;
  blockNumber: bigint;
}
