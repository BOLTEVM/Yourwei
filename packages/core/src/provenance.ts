import { z } from 'zod';

export const CreationProofSchema = z.object({
  creator: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Creator must be a valid EVM address'),
  contentHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/, 'Content hash must be 32 bytes hex'),
  perceptualHash: z.string().regex(/^0x[a-fA-F0-9]{16,64}$/, 'Perceptual hash bytes'),
  metadataUri: z.string().min(1),
  timestamp: z.number().int().positive(),
  salt: z.string().min(1),
  signature: z.string().regex(/^0x[a-fA-F0-9]{130}$/, 'EIP-712 65-byte signature').optional(),
});
export type CreationProof = z.infer<typeof CreationProofSchema>;

export const PerceptualHashSchema = z.object({
  dHash: z.string().regex(/^0x[a-fA-F0-9]{16}$/, '64-bit difference hash'),
  hammingDistanceThreshold: z.number().int().nonnegative().default(10),
  algorithm: z.enum(['DHASH_64', 'PHASH_64', 'AHASH_64']).default('DHASH_64'),
});
export type PerceptualHash = z.infer<typeof PerceptualHashSchema>;
