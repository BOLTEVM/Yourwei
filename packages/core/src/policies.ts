import { z } from 'zod';
import { OrderAddressSchema } from './order.js';

export const ReturnPolicySchema = z.object({
  acceptsReturns: z.boolean().default(true),
  returnWindowDays: z.number().int().nonnegative().default(14),
  buyerPaysReturnShipping: z.boolean().default(true),
  restockingFeePercentage: z.number().min(0).max(100).default(0),
  conditionRequirements: z.string().default('Items must be unworn and in original packaging.'),
  returnAddress: OrderAddressSchema.optional(),
});
export type ReturnPolicy = z.infer<typeof ReturnPolicySchema>;

export const ShippingPolicySchema = z.object({
  handlingDaysMax: z.number().int().positive().default(2),
  shipsDomestically: z.boolean().default(true),
  shipsInternationally: z.boolean().default(false),
  defaultCarrier: z.string().default('USPS'),
  domesticFlatRateCents: z.number().int().nonnegative().default(500),
  internationalFlatRateCents: z.number().int().nonnegative().optional(),
  freeShippingThresholdCents: z.number().int().nonnegative().optional(),
  excludedCountries: z.array(z.string().length(2)).default([]),
});
export type ShippingPolicy = z.infer<typeof ShippingPolicySchema>;

export const PrivacyPolicySchema = z.object({
  zeroTrackingPromise: z.literal(true), // Strictly enforced sovereign guarantee
  dataRetentionDays: z.number().int().positive().default(30),
  localDataOnly: z.boolean().default(true),
  noThirdPartyAnalytics: z.literal(true),
});
export type PrivacyPolicy = z.infer<typeof PrivacyPolicySchema>;

export const DisputeProofTypeEnum = z.enum([
  'CARRIER_API_WEBHOOK',
  'SIGNED_POD',
  'BUYER_CONFIRMATION',
]);
export type DisputeProofType = z.infer<typeof DisputeProofTypeEnum>;

export const DisputeResolutionPolicySchema = z.object({
  arbitrationPeriodDays: z.number().int().positive().default(7),
  acceptedDeliveryProofTypes: z.array(DisputeProofTypeEnum).default([
    'CARRIER_API_WEBHOOK',
    'BUYER_CONFIRMATION',
  ]),
  merchantTimeoutDays: z.number().int().positive().default(14),
});
export type DisputeResolutionPolicy = z.infer<typeof DisputeResolutionPolicySchema>;

export const StorePoliciesSchema = z.object({
  storeId: z.string().min(1),
  returnPolicy: ReturnPolicySchema,
  shippingPolicy: ShippingPolicySchema,
  privacyPolicy: PrivacyPolicySchema,
  disputeResolution: DisputeResolutionPolicySchema,
  customTerms: z.string().optional(),
  updatedAt: z.coerce.date().default(() => new Date()),
});
export type StorePolicies = z.infer<typeof StorePoliciesSchema>;
