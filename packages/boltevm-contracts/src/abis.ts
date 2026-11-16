/**
 * Human-readable and JSON ABIs for Yourwei contracts on Boltevm.
 */

const STORE_METADATA_TUPLE = {
  name: '',
  type: 'tuple',
  components: [
    { name: 'merchantAddress', type: 'address' },
    { name: 'domain', type: 'string' },
    { name: 'ipfsManifestHash', type: 'string' },
    { name: 'isActive', type: 'bool' },
    { name: 'registeredAt', type: 'uint256' },
  ],
} as const;

/**
 * YourweiStoreRegistry. Every write is authorised by the merchant: either
 * msg.sender == merchant (registerStore / updateStore / setStoreActive) or an
 * EIP-712 signature by the merchant (*WithSig) with a per-merchant nonce.
 */
export const YOURWEI_STORE_REGISTRY_ABI = [
  {
    type: 'function',
    name: 'registerStoreWithSig',
    inputs: [
      {
        name: 'claim',
        type: 'tuple',
        components: [
          { name: 'domain', type: 'string' },
          { name: 'storeId', type: 'string' },
          { name: 'merchant', type: 'address' },
          { name: 'ipfsManifestHash', type: 'string' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
      { name: 'signature', type: 'bytes' },
    ],
    outputs: [STORE_METADATA_TUPLE],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'updateStoreWithSig',
    inputs: [
      {
        name: 'update',
        type: 'tuple',
        components: [
          { name: 'domain', type: 'string' },
          { name: 'merchant', type: 'address' },
          { name: 'ipfsManifestHash', type: 'string' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
      { name: 'signature', type: 'bytes' },
    ],
    outputs: [STORE_METADATA_TUPLE],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'setStoreActiveWithSig',
    inputs: [
      {
        name: 'status',
        type: 'tuple',
        components: [
          { name: 'domain', type: 'string' },
          { name: 'merchant', type: 'address' },
          { name: 'isActive', type: 'bool' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
      { name: 'signature', type: 'bytes' },
    ],
    outputs: [],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'hashDomainClaim',
    inputs: [
      {
        name: 'claim',
        type: 'tuple',
        components: [
          { name: 'domain', type: 'string' },
          { name: 'storeId', type: 'string' },
          { name: 'merchant', type: 'address' },
          { name: 'ipfsManifestHash', type: 'string' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
    ],
    outputs: [{ name: '', type: 'bytes32' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'hashStoreUpdate',
    inputs: [
      {
        name: 'update',
        type: 'tuple',
        components: [
          { name: 'domain', type: 'string' },
          { name: 'merchant', type: 'address' },
          { name: 'ipfsManifestHash', type: 'string' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
    ],
    outputs: [{ name: '', type: 'bytes32' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'hashStoreStatus',
    inputs: [
      {
        name: 'status',
        type: 'tuple',
        components: [
          { name: 'domain', type: 'string' },
          { name: 'merchant', type: 'address' },
          { name: 'isActive', type: 'bool' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
    ],
    outputs: [{ name: '', type: 'bytes32' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'nonces',
    inputs: [{ name: '', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  { type: 'function', name: 'cancelNonce', inputs: [], outputs: [], stateMutability: 'nonpayable' },
  {
    type: 'function',
    name: 'DOMAIN_SEPARATOR',
    inputs: [],
    outputs: [{ name: '', type: 'bytes32' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'DOMAIN_CLAIM_TYPEHASH',
    inputs: [],
    outputs: [{ name: '', type: 'bytes32' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'STORE_UPDATE_TYPEHASH',
    inputs: [],
    outputs: [{ name: '', type: 'bytes32' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'STORE_STATUS_TYPEHASH',
    inputs: [],
    outputs: [{ name: '', type: 'bytes32' }],
    stateMutability: 'view',
  },
  {
    type: 'event',
    name: 'StoreRegistered',
    anonymous: false,
    inputs: [
      { name: 'merchant', type: 'address', indexed: true },
      { name: 'domain', type: 'string', indexed: false },
      { name: 'ipfsManifestHash', type: 'string', indexed: false },
      { name: 'registeredAt', type: 'uint256', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'StoreUpdated',
    anonymous: false,
    inputs: [
      { name: 'merchant', type: 'address', indexed: true },
      { name: 'domain', type: 'string', indexed: false },
      { name: 'ipfsManifestHash', type: 'string', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'StoreStatusChanged',
    anonymous: false,
    inputs: [
      { name: 'merchant', type: 'address', indexed: true },
      { name: 'domain', type: 'string', indexed: false },
      { name: 'isActive', type: 'bool', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'DomainClaimRelayed',
    anonymous: false,
    inputs: [
      { name: 'merchant', type: 'address', indexed: true },
      { name: 'relayer', type: 'address', indexed: true },
      { name: 'domain', type: 'string', indexed: false },
      { name: 'storeId', type: 'string', indexed: false },
      { name: 'nonce', type: 'uint256', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'NonceUsed',
    anonymous: false,
    inputs: [
      { name: 'merchant', type: 'address', indexed: true },
      { name: 'nonce', type: 'uint256', indexed: false },
    ],
  },
  { type: 'error', name: 'DomainAlreadyRegistered', inputs: [{ name: 'domain', type: 'string' }] },
  { type: 'error', name: 'InvalidDomainFormat', inputs: [{ name: 'domain', type: 'string' }] },
  { type: 'error', name: 'StoreNotFound', inputs: [{ name: 'domain', type: 'string' }] },
  {
    type: 'error',
    name: 'UnauthorizedStoreAccess',
    inputs: [
      { name: 'caller', type: 'address' },
      { name: 'owner', type: 'address' },
    ],
  },
  { type: 'error', name: 'ZeroMerchant', inputs: [] },
  { type: 'error', name: 'EmptyManifestHash', inputs: [] },
  {
    type: 'error',
    name: 'SignatureExpired',
    inputs: [
      { name: 'deadline', type: 'uint256' },
      { name: 'timestamp', type: 'uint256' },
    ],
  },
  {
    type: 'error',
    name: 'InvalidNonce',
    inputs: [
      { name: 'merchant', type: 'address' },
      { name: 'expected', type: 'uint256' },
      { name: 'provided', type: 'uint256' },
    ],
  },
  { type: 'error', name: 'InvalidSignature', inputs: [] },
  {
    type: 'error',
    name: 'InvalidSigner',
    inputs: [
      { name: 'recovered', type: 'address' },
      { name: 'merchant', type: 'address' },
    ],
  },
  {
    type: 'function',
    name: 'registerStore',
    inputs: [
      { name: 'merchant', type: 'address' },
      { name: 'domain', type: 'string' },
      { name: 'ipfsManifestHash', type: 'string' },
    ],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'merchantAddress', type: 'address' },
          { name: 'domain', type: 'string' },
          { name: 'ipfsManifestHash', type: 'string' },
          { name: 'isActive', type: 'bool' },
          { name: 'registeredAt', type: 'uint256' },
        ],
      },
    ],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'updateStore',
    inputs: [
      { name: 'merchant', type: 'address' },
      { name: 'domain', type: 'string' },
      { name: 'newIpfsManifestHash', type: 'string' },
    ],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'merchantAddress', type: 'address' },
          { name: 'domain', type: 'string' },
          { name: 'ipfsManifestHash', type: 'string' },
          { name: 'isActive', type: 'bool' },
          { name: 'registeredAt', type: 'uint256' },
        ],
      },
    ],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'setStoreActive',
    inputs: [
      { name: 'merchant', type: 'address' },
      { name: 'domain', type: 'string' },
      { name: 'isActive', type: 'bool' },
    ],
    outputs: [],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'getStore',
    inputs: [{ name: 'domain', type: 'string' }],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'merchantAddress', type: 'address' },
          { name: 'domain', type: 'string' },
          { name: 'ipfsManifestHash', type: 'string' },
          { name: 'isActive', type: 'bool' },
          { name: 'registeredAt', type: 'uint256' },
        ],
      },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getMerchantStores',
    inputs: [{ name: 'merchant', type: 'address' }],
    outputs: [{ name: '', type: 'string[]' }],
    stateMutability: 'view',
  },
] as const;

export const YOURWEI_ESCROW_ABI = [
  {
    type: 'function',
    name: 'createEscrow',
    inputs: [
      { name: 'escrowId', type: 'bytes32' },
      { name: 'orderId', type: 'string' },
      { name: 'merchant', type: 'address' },
      { name: 'buyer', type: 'address' },
      { name: 'token', type: 'address' },
      { name: 'amount', type: 'uint256' },
      { name: 'carrierOracleRequired', type: 'bool' },
      { name: 'timeoutSeconds', type: 'uint256' },
    ],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'escrowId', type: 'bytes32' },
          { name: 'orderId', type: 'string' },
          { name: 'merchant', type: 'address' },
          { name: 'buyer', type: 'address' },
          { name: 'token', type: 'address' },
          { name: 'amount', type: 'uint256' },
          { name: 'carrierOracleRequired', type: 'bool' },
          { name: 'createdAt', type: 'uint256' },
          { name: 'timeoutSeconds', type: 'uint256' },
          { name: 'state', type: 'uint8' },
        ],
      },
    ],
    stateMutability: 'payable',
  },
  {
    type: 'function',
    name: 'releaseEscrowOnDelivery',
    inputs: [
      { name: 'escrowId', type: 'bytes32' },
      { name: 'carrierDeliveryProof', type: 'string' },
    ],
    outputs: [
      { name: 'payoutAmount', type: 'uint256' },
      { name: 'feeDeducted', type: 'uint256' },
    ],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'claimTimeoutRefund',
    inputs: [{ name: 'escrowId', type: 'bytes32' }],
    outputs: [{ name: 'refundAmount', type: 'uint256' }],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'getEscrow',
    inputs: [{ name: 'escrowId', type: 'bytes32' }],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'escrowId', type: 'bytes32' },
          { name: 'orderId', type: 'string' },
          { name: 'merchant', type: 'address' },
          { name: 'buyer', type: 'address' },
          { name: 'token', type: 'address' },
          { name: 'amount', type: 'uint256' },
          { name: 'carrierOracleRequired', type: 'bool' },
          { name: 'createdAt', type: 'uint256' },
          { name: 'timeoutSeconds', type: 'uint256' },
          { name: 'state', type: 'uint8' },
        ],
      },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'PROTOCOL_FEE_BPS',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'constructor',
    inputs: [{ name: 'deliveryOracle_', type: 'address' }],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'deliveryOracle',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
    stateMutability: 'view',
  },
  { type: 'error', name: 'UnauthorizedCaller', inputs: [{ name: 'caller', type: 'address' }] },
  { type: 'error', name: 'CarrierProofRequired', inputs: [] },
  { type: 'error', name: 'ZeroOracle', inputs: [] },
] as const;

export const YOURWEI_PROOF_OF_CREATION_ABI = [
  {
    type: 'function',
    name: 'anchorCreation',
    inputs: [
      { name: 'creator', type: 'address' },
      { name: 'contentHash', type: 'bytes32' },
      { name: 'perceptualDHash', type: 'bytes32' },
      { name: 'metadataUri', type: 'string' },
    ],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'contentHash', type: 'bytes32' },
          { name: 'perceptualDHash', type: 'bytes32' },
          { name: 'metadataUri', type: 'string' },
          { name: 'creator', type: 'address' },
          { name: 'timestamp', type: 'uint256' },
          { name: 'blockNumber', type: 'uint256' },
        ],
      },
    ],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'anchorCreationWithSig',
    inputs: [
      {
        name: 'proof',
        type: 'tuple',
        components: [
          { name: 'contentHash', type: 'bytes32' },
          { name: 'perceptualDHash', type: 'bytes32' },
          { name: 'metadataUri', type: 'string' },
          { name: 'creator', type: 'address' },
          { name: 'timestamp', type: 'uint256' },
          { name: 'blockNumber', type: 'uint256' },
        ],
      },
      { name: 'signature', type: 'bytes' },
    ],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'contentHash', type: 'bytes32' },
          { name: 'perceptualDHash', type: 'bytes32' },
          { name: 'metadataUri', type: 'string' },
          { name: 'creator', type: 'address' },
          { name: 'timestamp', type: 'uint256' },
          { name: 'blockNumber', type: 'uint256' },
        ],
      },
    ],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'verifyPriorArt',
    inputs: [
      { name: 'contentHash', type: 'bytes32' },
      { name: 'claimedTimestamp', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'bool' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getProof',
    inputs: [{ name: 'contentHash', type: 'bytes32' }],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'contentHash', type: 'bytes32' },
          { name: 'perceptualDHash', type: 'bytes32' },
          { name: 'metadataUri', type: 'string' },
          { name: 'creator', type: 'address' },
          { name: 'timestamp', type: 'uint256' },
          { name: 'blockNumber', type: 'uint256' },
        ],
      },
    ],
    stateMutability: 'view',
  },
] as const;
