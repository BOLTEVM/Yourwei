/**
 * viem is a dependency of the product packages, not of the repo root, and Bun's
 * isolated linker does not hoist it. Tier 7 reaches the exact copy the product
 * uses through payment-rails (which declares it) instead of adding a dep.
 */
export * from '../../../packages/payment-rails/node_modules/viem';
