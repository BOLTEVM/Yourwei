import { z } from 'zod';

export const StoreThemeSettingsSchema = z.object({
  primaryColor: z.string().optional(),
  accentColor: z.string().optional(),
  logoUrl: z.string().url().optional(),
});
export type StoreThemeSettings = z.infer<typeof StoreThemeSettingsSchema>;

export const StoreSettingsSchema = z.object({
  theme: StoreThemeSettingsSchema.optional(),
  policies: z.object({
    returnWindowDays: z.number().int().nonnegative().optional(),
    shippingCarriers: z.array(z.string()).optional(),
    zeroTrackingPromise: z.boolean().default(true),
  }).optional(),
  notifications: z.object({
    orderAlertEmail: z.string().email().optional(),
  }).optional(),
  feeExtractionPercentage: z.literal(0).default(0),
});
export type StoreSettings = z.infer<typeof StoreSettingsSchema>;

export const StoreRegistryRecordSchema = z.object({
  storeId: z.number().int().nonnegative(),
  merchant: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Must be valid EVM address'),
  domain: z.string().min(1),
  manifestUri: z.string().min(1),
  manifestHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/, 'Must be 32-byte hex hash'),
  registeredAt: z.number().int().positive(),
  updatedAt: z.number().int().positive(),
  active: z.boolean().default(true),
  verified: z.boolean().default(false),
});
export type StoreRegistryRecord = z.infer<typeof StoreRegistryRecordSchema>;

export const StoreSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  slug: z.string().min(1).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Must be lowercase kebab-case'),
  domain: z.string().optional(),
  ownerWalletAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Must be valid EVM address'),
  manifestUri: z.string().optional(),
  manifestHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/).optional(),
  currency: z.string().length(3).regex(/^[A-Z]{3}$/, 'Must be uppercase ISO 4217 currency code').default('USD'),
  settings: StoreSettingsSchema.default({ feeExtractionPercentage: 0 }),
  createdAt: z.coerce.date().default(() => new Date()),
  updatedAt: z.coerce.date().default(() => new Date()),
});
export type Store = z.infer<typeof StoreSchema>;
