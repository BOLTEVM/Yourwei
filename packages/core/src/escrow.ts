import { z } from 'zod';

export const EscrowTypeEnum = z.enum(['PHYSICAL_SHIPMENT', 'SERVICE_MILESTONES']);
export type EscrowType = z.infer<typeof EscrowTypeEnum>;

export const EscrowStateEnum = z.enum([
  'INITIALIZED',
  'DEPOSITED',
  'CARRIER_CONFIRMED',
  'BUYER_CONFIRMED',
  'RELEASED',
  'REFUNDED',
  'DISPUTED',
]);
export type EscrowState = z.infer<typeof EscrowStateEnum>;

export const EscrowMilestoneItemSchema = z.object({
  index: z.number().int().nonnegative(),
  title: z.string().min(1),
  description: z.string().optional(),
  amountWeiOrUnits: z.string().regex(/^\d+$/, 'Must be unsigned integer string'),
  completed: z.boolean().default(false),
  approvedByBuyer: z.boolean().default(false),
  completedAt: z.coerce.date().optional(),
  transactionHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/).optional(),
});
export type EscrowMilestoneItem = z.infer<typeof EscrowMilestoneItemSchema>;

export const EscrowRecordBaseSchema = z.object({
  id: z.string().min(1),
  orderId: z.string().min(1),
  chainId: z.number().int().positive(),
  contractAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Must be valid EVM address'),
  onChainEscrowId: z.number().int().nonnegative(),
  escrowType: EscrowTypeEnum,
  state: EscrowStateEnum.default('INITIALIZED'),
  tokenAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Token address (address(0) for native)'),
  totalAmountUnits: z.string().regex(/^\d+$/, 'Must be unsigned integer string'),
  remainingBalanceUnits: z.string().regex(/^\d+$/, 'Must be unsigned integer string'),
  releasedAmountUnits: z.string().regex(/^\d+$/, 'Must be unsigned integer string').default('0'),
  buyerAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Must be valid EVM address'),
  merchantAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Must be valid EVM address'),
  carrierOracleRequired: z.boolean().default(true),
  carrierOracleSigner: z.string().regex(/^0x[a-fA-F0-9]{40}$/).optional(),
  trackingHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/, 'keccak256(carrierId, trackingNumber)').optional(),
  carrierId: z.string().optional(),
  trackingNumber: z.string().optional(),
  timeoutTimestamp: z.number().int().positive(), // Unix epoch timestamp seconds
  carrierReleaseGraceDuration: z.number().int().nonnegative().default(259200), // Default 3 days (seconds)
  carrierProofTimestamp: z.number().int().nonnegative().optional(),
  milestones: z.array(EscrowMilestoneItemSchema).max(50).default([]),
  depositTxHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/).optional(),
  releaseTxHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/).optional(),
  refundTxHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/).optional(),
  createdAt: z.coerce.date().default(() => new Date()),
  updatedAt: z.coerce.date().default(() => new Date()),
});

export const EscrowRecordSchema = Object.assign(
  EscrowRecordBaseSchema.refine(
    (data) => {
      try {
        const total = BigInt(data.totalAmountUnits);
        const released = BigInt(data.releasedAmountUnits);
        const remaining = BigInt(data.remainingBalanceUnits);
        return total === released + remaining && remaining <= total;
      } catch {
        return false;
      }
    },
    {
      message:
        'Escrow invariant violated: totalAmountUnits must equal releasedAmountUnits + remainingBalanceUnits and remainingBalanceUnits <= totalAmountUnits',
      path: ['remainingBalanceUnits'],
    }
  ),
  {
    shape: EscrowRecordBaseSchema.shape,
  }
);
export type EscrowRecord = z.infer<typeof EscrowRecordSchema>;
