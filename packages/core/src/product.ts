import { z } from 'zod';
import { safeRecord } from './safe_record.js';

export const ProductTypeEnum = z.enum(['PHYSICAL', 'DIGITAL', 'SERVICE']);
export type ProductType = z.infer<typeof ProductTypeEnum>;

export const ProductStatusEnum = z.enum(['DRAFT', 'ACTIVE', 'ARCHIVED', 'OUT_OF_STOCK']);
export type ProductStatus = z.infer<typeof ProductStatusEnum>;

export const DimensionUnitEnum = z.enum(['CM', 'IN']);
export type DimensionUnit = z.infer<typeof DimensionUnitEnum>;

export const WeightUnitEnum = z.enum(['G', 'KG', 'OZ', 'LB']);
export type WeightUnit = z.infer<typeof WeightUnitEnum>;

export const ProductMediaSchema = z.object({
  id: z.string().min(1),
  url: z.string().url(),
  cloakedUrl: z.string().url().optional(),
  thumbnailUrl: z.string().url().optional(),
  mimeType: z.string().min(1),
  fileSizeBytes: z.number().int().positive(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  altText: z.string().max(255).default(''),
  displayOrder: z.number().int().nonnegative().default(0),
  provenanceProofId: z.string().regex(/^0x[a-fA-F0-9]{64}$/, 'Must be a 32-byte hex hash').optional(),
  contentHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/, 'Must be a 32-byte hex hash').optional(),
  perceptualHash: z.string().regex(/^0x[a-fA-F0-9]{16,64}$/, 'Perceptual hash string').optional(),
  isWatermarked: z.boolean().default(false),
});
export type ProductMedia = z.infer<typeof ProductMediaSchema>;

export const PhysicalDimensionsSchema = z.object({
  length: z.number().finite().positive(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  unit: DimensionUnitEnum.default('CM'),
  weight: z.number().finite().positive(),
  weightUnit: WeightUnitEnum.default('G'),
  hsTariffCode: z.string().max(20).optional(),
  countryOfOrigin: z.string().length(2).regex(/^[A-Z]{2}$/, 'Must be ISO 3166-1 alpha-2 code').optional(),
  requiresShipping: z.boolean().default(true),
});
export type PhysicalDimensions = z.infer<typeof PhysicalDimensionsSchema>;

export const SeoMetadataSchema = z.object({
  metaTitle: z.string().max(70).optional(),
  metaDescription: z.string().max(160).optional(),
  canonicalUrl: z.string().url().optional(),
  ogImageUrl: z.string().url().optional(),
});
export type SeoMetadata = z.infer<typeof SeoMetadataSchema>;

export const SkuVariantSchema = z.object({
  id: z.string().min(1),
  productId: z.string().min(1),
  skuCode: z.string().min(1).max(64),
  barcode: z.string().max(64).optional(),
  options: safeRecord(z.string()), // e.g. { "size": "XL", "color": "Electric Teal" }
  priceDeltaCents: z.number().int().default(0), // Can be negative or positive price offset
  costPriceCents: z.number().int().nonnegative().optional(),
  inventoryQuantity: z.number().int().default(0),
  reservedQuantity: z.number().int().nonnegative().default(0),
  lowStockThreshold: z.number().int().nonnegative().default(5),
  allowBackorder: z.boolean().default(false),
  weightOffsetGrams: z.number().finite().default(0),
  dimensions: PhysicalDimensionsSchema.optional(),
  cloakedImageId: z.string().optional(),
  isActive: z.boolean().default(true),
  createdAt: z.coerce.date().default(() => new Date()),
  updatedAt: z.coerce.date().default(() => new Date()),
});
export type SkuVariant = z.infer<typeof SkuVariantSchema>;

// Alias for ProductVariantSchema to fulfill both naming conventions
export const ProductVariantSchema = SkuVariantSchema;
export type ProductVariant = SkuVariant;

export const ProductSchema = z.object({
  id: z.string().min(1),
  storeId: z.string().min(1),
  title: z.string().min(1).max(255),
  slug: z.string().min(1).max(255).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be kebab-case lowercase'),
  shortDescription: z.string().max(500).optional(),
  description: z.string(),
  productType: ProductTypeEnum,
  status: ProductStatusEnum.default('DRAFT'),
  basePriceCents: z.number().int().nonnegative(),
  currency: z.string().length(3).regex(/^[A-Z]{3}$/, 'Must be uppercase ISO 4217 currency code').default('USD'),
  tags: z.array(z.string().max(50)).max(100).default([]),
  category: z.string().min(1),
  media: z.array(ProductMediaSchema).max(50).default([]),
  variants: z.array(SkuVariantSchema).max(100).default([]),
  physicalAttributes: PhysicalDimensionsSchema.optional(),
  seoMetadata: SeoMetadataSchema.optional(),
  metadata: safeRecord(z.unknown()).default({}),
  createdAt: z.coerce.date().default(() => new Date()),
  updatedAt: z.coerce.date().default(() => new Date()),
});
export type Product = z.infer<typeof ProductSchema>;

export const CreateProductInputSchema = ProductSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type CreateProductInput = z.infer<typeof CreateProductInputSchema>;

export const UpdateProductInputSchema = CreateProductInputSchema.partial();
export type UpdateProductInput = z.infer<typeof UpdateProductInputSchema>;
