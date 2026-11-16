export * from './types';
export * from './abis';

/**
 * Boltevm Smart Contract Layer for Yourwei.
 * Provides canonical interfaces, ABIs, and constants.
 */
export const CONTRACT_CONSTANTS = {
  PROTOCOL_FEE_BPS: 0,
  EIP712_DOMAIN_NAME: 'YourweiProofOfCreation',
  EIP712_DOMAIN_VERSION: '1',
} as const;
