import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { relations } from 'drizzle-orm';

// --- Types for typed JSON columns ---
export interface StoreSettings {
  theme?: {
    primaryColor?: string;
    accentColor?: string;
    logoUrl?: string;
  };
  policies?: {
    returnWindowDays?: number;
    shippingCarriers?: string[];
    zeroTrackingPromise?: boolean;
  };
  notifications?: {
    orderAlertEmail?: string;
  };
  feeExtractionPercentage?: number;
}

export interface PhysicalAttributes {
  length: number;
  width: number;
  height: number;
  unit: 'CM' | 'IN';
  weight: number;
  weightUnit: 'G' | 'KG' | 'OZ' | 'LB';
  hsTariffCode?: string;
  countryOfOrigin?: string;
  requiresShipping?: boolean;
}

export interface SeoMetadata {
  metaTitle?: string;
  metaDescription?: string;
  canonicalUrl?: string;
  ogImageUrl?: string;
}

export interface OrderAddress {
  fullName: string;
  company?: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  stateOrProvince: string;
  postalCode: string;
  country: string;
  phoneNumber?: string;
  email: string;
}

export interface EscrowMilestoneItem {
  index: number;
  title: string;
  description?: string;
  amountWeiOrUnits: string;
  completed: boolean;
  approvedByBuyer: boolean;
  completedAt?: string;
  transactionHash?: string;
}

// ==========================================
// 1. STORES
// ==========================================
export const stores = sqliteTable('stores', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  domain: text('domain').unique(),
  ownerWalletAddress: text('owner_wallet_address').notNull(),
  manifestUri: text('manifest_uri'),
  manifestHash: text('manifest_hash'),
  currency: text('currency', { length: 3 }).notNull().default('USD'),
  settingsJson: text('settings_json', { mode: 'json' }).$type<StoreSettings>().notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
}, (table) => ({
  slugIdx: uniqueIndex('idx_stores_slug').on(table.slug),
  domainIdx: uniqueIndex('idx_stores_domain').on(table.domain),
  ownerIdx: index('idx_stores_owner').on(table.ownerWalletAddress),
}));

// ==========================================
// 2. PRODUCTS
// ==========================================
export const products = sqliteTable('products', {
  id: text('id').primaryKey(),
  storeId: text('store_id').notNull().references(() => stores.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  slug: text('slug').notNull(),
  shortDescription: text('short_description'),
  description: text('description').notNull(),
  productType: text('product_type', { enum: ['PHYSICAL', 'DIGITAL', 'SERVICE'] }).notNull(),
  status: text('status', { enum: ['DRAFT', 'ACTIVE', 'ARCHIVED', 'OUT_OF_STOCK'] }).notNull().default('DRAFT'),
  basePriceCents: integer('base_price_cents').notNull(),
  category: text('category').notNull(),
  tagsJson: text('tags_json', { mode: 'json' }).$type<string[]>().notNull(),
  physicalAttributesJson: text('physical_attributes_json', { mode: 'json' }).$type<PhysicalAttributes>(),
  seoMetadataJson: text('seo_metadata_json', { mode: 'json' }).$type<SeoMetadata>(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
}, (table) => ({
  storeIdIdx: index('idx_products_store_id').on(table.storeId),
  storeSlugIdx: uniqueIndex('idx_products_store_slug').on(table.storeId, table.slug),
  typeStatusIdx: index('idx_products_type_status').on(table.productType, table.status),
}));

// ==========================================
// 3. PRODUCT_VARIANTS
// ==========================================
export const productVariants = sqliteTable('product_variants', {
  id: text('id').primaryKey(),
  productId: text('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
  skuCode: text('sku_code').notNull().unique(),
  barcode: text('barcode'),
  optionsJson: text('options_json', { mode: 'json' }).$type<Record<string, string>>().notNull(),
  priceDeltaCents: integer('price_delta_cents').notNull().default(0),
  costPriceCents: integer('cost_price_cents'),
  inventoryQuantity: integer('inventory_quantity').notNull().default(0),
  reservedQuantity: integer('reserved_quantity').notNull().default(0),
  lowStockThreshold: integer('low_stock_threshold').notNull().default(5),
  allowBackorder: integer('allow_backorder', { mode: 'boolean' }).notNull().default(false),
  weightOffsetGrams: integer('weight_offset_grams').notNull().default(0),
  cloakedImageUrl: text('cloaked_image_url'),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
}, (table) => ({
  productIdIdx: index('idx_variants_product_id').on(table.productId),
  skuIdx: uniqueIndex('idx_variants_sku_code').on(table.skuCode),
}));

// ==========================================
// 4. PRODUCT_MEDIA
// ==========================================
export const productMedia = sqliteTable('product_media', {
  id: text('id').primaryKey(),
  productId: text('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  cloakedUrl: text('cloaked_url'),
  thumbnailUrl: text('thumbnail_url'),
  mimeType: text('mime_type').notNull(),
  fileSizeBytes: integer('file_size_bytes').notNull().default(0),
  altText: text('alt_text').notNull().default(''),
  displayOrder: integer('display_order').notNull().default(0),
  provenanceProofId: text('provenance_proof_id'),
  contentHash: text('content_hash'),
  perceptualDHash: text('perceptual_dhash'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
}, (table) => ({
  productIdIdx: index('idx_media_product_id').on(table.productId),
  displayOrderIdx: index('idx_media_product_order').on(table.productId, table.displayOrder),
  provenanceIdx: index('idx_media_provenance').on(table.provenanceProofId),
}));

// ==========================================
// 5. ORDERS
// ==========================================
export const orders = sqliteTable('orders', {
  id: text('id').primaryKey(),
  storeId: text('store_id').notNull().references(() => stores.id),
  orderNumber: text('order_number').notNull().unique(),
  customerId: text('customer_id'),
  customerEmail: text('customer_email').notNull(),
  customerWallet: text('customer_wallet'),
  status: text('status', {
    enum: [
      'DRAFT', 'PENDING_PAYMENT', 'PAYMENT_DETECTED', 'ESCROW_LOCKED',
      'PROCESSING', 'SHIPPED', 'DELIVERED', 'COMPLETED',
      'CANCELLED', 'REFUNDED', 'DISPUTED',
    ],
  }).notNull().default('DRAFT'),
  fulfillmentStatus: text('fulfillment_status', {
    enum: ['UNFULFILLED', 'PROCESSING', 'PARTIALLY_SHIPPED', 'SHIPPED', 'DELIVERED', 'RETURNED', 'CANCELLED'],
  }).notNull().default('UNFULFILLED'),
  subtotalCents: integer('subtotal_cents').notNull(),
  shippingCents: integer('shipping_cents').notNull().default(0),
  taxCents: integer('tax_cents').notNull().default(0),
  discountCents: integer('discount_cents').notNull().default(0),
  totalCents: integer('total_cents').notNull(),
  currency: text('currency', { length: 3 }).notNull().default('USD'),
  shippingAddressJson: text('shipping_address_json', { mode: 'json' }).$type<OrderAddress>(),
  billingAddressJson: text('billing_address_json', { mode: 'json' }).$type<OrderAddress>(),
  paymentRail: text('payment_rail'),
  paymentMethod: text('payment_method'),
  paymentIntentId: text('payment_intent_id'),
  escrowId: text('escrow_id'),
  carrier: text('carrier'),
  trackingNumber: text('tracking_number'),
  trackingUrl: text('tracking_url'),
  deliveredAt: integer('delivered_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
}, (table) => ({
  storeIdIdx: index('idx_orders_store_id').on(table.storeId),
  orderNumberIdx: uniqueIndex('idx_orders_number').on(table.orderNumber),
  customerEmailIdx: index('idx_orders_customer_email').on(table.customerEmail),
  statusIdx: index('idx_orders_status').on(table.status),
  paymentIntentIdx: index('idx_orders_payment_intent').on(table.paymentIntentId),
}));

// ==========================================
// 6. ORDER_LINE_ITEMS
// ==========================================
export const orderLineItems = sqliteTable('order_line_items', {
  id: text('id').primaryKey(),
  orderId: text('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  productId: text('product_id').notNull().references(() => products.id),
  variantId: text('variant_id').notNull().references(() => productVariants.id),
  title: text('title').notNull(),
  skuCode: text('sku_code').notNull(),
  unitPriceCents: integer('unit_price_cents').notNull(),
  quantity: integer('quantity').notNull(),
  totalDiscountCents: integer('total_discount_cents').notNull().default(0),
  totalCents: integer('total_cents').notNull(),
  itemType: text('item_type', { enum: ['PHYSICAL', 'DIGITAL', 'SERVICE'] }).notNull().default('PHYSICAL'),
  bookingSlotId: text('booking_slot_id'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
}, (table) => ({
  orderIdIdx: index('idx_line_items_order_id').on(table.orderId),
  productIdIdx: index('idx_line_items_product_id').on(table.productId),
  variantIdIdx: index('idx_line_items_variant_id').on(table.variantId),
}));

// ==========================================
// 7. ESCROWS
// ==========================================
export const escrows = sqliteTable('escrows', {
  id: text('id').primaryKey(),
  orderId: text('order_id').notNull().unique().references(() => orders.id, { onDelete: 'cascade' }),
  chainId: integer('chain_id').notNull(),
  contractAddress: text('contract_address').notNull(),
  onChainEscrowId: integer('on_chain_escrow_id').notNull(),
  escrowType: text('escrow_type', { enum: ['PHYSICAL_SHIPMENT', 'SERVICE_MILESTONES'] }).notNull(),
  state: text('state', {
    enum: [
      'INITIALIZED', 'DEPOSITED', 'CARRIER_CONFIRMED',
      'BUYER_CONFIRMED', 'RELEASED', 'REFUNDED', 'DISPUTED',
    ],
  }).notNull().default('INITIALIZED'),
  tokenAddress: text('token_address').notNull(),
  totalAmountUnits: text('total_amount_units').notNull(),
  remainingBalanceUnits: text('remaining_balance_units').notNull(),
  releasedAmountUnits: text('released_amount_units').notNull().default('0'),
  buyerAddress: text('buyer_address').notNull(),
  merchantAddress: text('merchant_address').notNull(),
  carrierOracleRequired: integer('carrier_oracle_required', { mode: 'boolean' }).notNull().default(true),
  carrierOracleSigner: text('carrier_oracle_signer'),
  trackingHash: text('tracking_hash'),
  carrierId: text('carrier_id'),
  trackingNumber: text('tracking_number'),
  timeoutTimestamp: integer('timeout_timestamp').notNull(),
  carrierReleaseGraceDuration: integer('carrier_release_grace_duration').notNull().default(259200),
  carrierProofTimestamp: integer('carrier_proof_timestamp'),
  milestonesJson: text('milestones_json', { mode: 'json' }).$type<EscrowMilestoneItem[]>().notNull(),
  depositTxHash: text('deposit_tx_hash'),
  releaseTxHash: text('release_tx_hash'),
  refundTxHash: text('refund_tx_hash'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
}, (table) => ({
  orderIdIdx: uniqueIndex('idx_escrows_order_id').on(table.orderId),
  onChainIdx: uniqueIndex('idx_escrows_on_chain').on(table.chainId, table.contractAddress, table.onChainEscrowId),
  buyerAddressIdx: index('idx_escrows_buyer').on(table.buyerAddress),
  merchantAddressIdx: index('idx_escrows_merchant').on(table.merchantAddress),
  stateIdx: index('idx_escrows_state').on(table.state),
}));

// ==========================================
// 8. INVENTORY_RESERVATIONS
// ==========================================
export const inventoryReservations = sqliteTable('inventory_reservations', {
  id: text('id').primaryKey(),
  variantId: text('variant_id').notNull().references(() => productVariants.id, { onDelete: 'cascade' }),
  sessionId: text('session_id').notNull(),
  orderId: text('order_id'),
  quantity: integer('quantity').notNull(),
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
  isClaimed: integer('is_claimed', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
}, (table) => ({
  variantIdIdx: index('idx_reservations_variant_id').on(table.variantId),
  sessionIdIdx: index('idx_reservations_session_id').on(table.sessionId),
  expiresAtIdx: index('idx_reservations_expires_at').on(table.expiresAt),
  isClaimedIdx: index('idx_reservations_is_claimed').on(table.isClaimed),
}));

// ==========================================
// DRIZZLE RELATIONS (SQLITE)
// ==========================================
export const storesRelations = relations(stores, ({ many }) => ({
  products: many(products),
  orders: many(orders),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  store: one(stores, {
    fields: [products.storeId],
    references: [stores.id],
  }),
  variants: many(productVariants),
  media: many(productMedia),
  lineItems: many(orderLineItems),
}));

export const productVariantsRelations = relations(productVariants, ({ one, many }) => ({
  product: one(products, {
    fields: [productVariants.productId],
    references: [products.id],
  }),
  lineItems: many(orderLineItems),
  reservations: many(inventoryReservations),
}));

export const productMediaRelations = relations(productMedia, ({ one }) => ({
  product: one(products, {
    fields: [productMedia.productId],
    references: [products.id],
  }),
}));

export const ordersRelations = relations(orders, ({ one, many }) => ({
  store: one(stores, {
    fields: [orders.storeId],
    references: [stores.id],
  }),
  lineItems: many(orderLineItems),
  escrow: one(escrows),
}));

export const orderLineItemsRelations = relations(orderLineItems, ({ one }) => ({
  order: one(orders, {
    fields: [orderLineItems.orderId],
    references: [orders.id],
  }),
  product: one(products, {
    fields: [orderLineItems.productId],
    references: [products.id],
  }),
  variant: one(productVariants, {
    fields: [orderLineItems.variantId],
    references: [productVariants.id],
  }),
}));

export const escrowsRelations = relations(escrows, ({ one }) => ({
  order: one(orders, {
    fields: [escrows.orderId],
    references: [orders.id],
  }),
}));

export const inventoryReservationsRelations = relations(inventoryReservations, ({ one }) => ({
  variant: one(productVariants, {
    fields: [inventoryReservations.variantId],
    references: [productVariants.id],
  }),
}));
