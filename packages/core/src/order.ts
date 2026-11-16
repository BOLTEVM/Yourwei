import { z } from 'zod';
import { safeRecord } from './safe_record.js';
import { ProductTypeEnum } from './product.js';

export const OrderStatusEnum = z.enum([
  'DRAFT',
  'PENDING_PAYMENT',
  'PAYMENT_DETECTED',
  'ESCROW_LOCKED',
  'PROCESSING',
  'SHIPPED',
  'DELIVERED',
  'COMPLETED',
  'CANCELLED',
  'REFUNDED',
  'DISPUTED',
]);
export type OrderStatus = z.infer<typeof OrderStatusEnum>;

export const FulfillmentStatusEnum = z.enum([
  'UNFULFILLED',
  'PROCESSING',
  'PARTIALLY_SHIPPED',
  'SHIPPED',
  'DELIVERED',
  'RETURNED',
  'CANCELLED',
]);
export type FulfillmentStatus = z.infer<typeof FulfillmentStatusEnum>;

export const PaymentRailEnum = z.enum([
  'BOLTEVM_NATIVE',
  'BOLTEVM_ERC20',
  'QUAI',
  'EVM_L2',
  'SOLANA',
  'BITCOIN_LIGHTNING',
  'STRIPE',
  'SQUARE',
  'PAYPAL',
  'SEPA_ACH_WIRE',
  'CASH_ON_DELIVERY',
  'IN_STORE_PICKUP',
]);
export type PaymentRail = z.infer<typeof PaymentRailEnum>;

export const OrderAddressSchema = z.object({
  fullName: z.string().min(1),
  company: z.string().optional(),
  addressLine1: z.string().min(1),
  addressLine2: z.string().optional(),
  city: z.string().min(1),
  stateOrProvince: z.string().min(1),
  postalCode: z.string().min(1).max(20),
  country: z.string().length(2).regex(/^[A-Z]{2}$/, 'Must be uppercase ISO 3166-1 alpha-2 code'),
  phoneNumber: z.string().optional(),
  email: z.string().email(),
});
export type OrderAddress = z.infer<typeof OrderAddressSchema>;

export const OrderLineItemSchema = z.object({
  id: z.string().min(1),
  productId: z.string().min(1),
  variantId: z.string().min(1),
  title: z.string().min(1),
  skuCode: z.string().min(1),
  unitPriceCents: z.number().int().nonnegative(),
  quantity: z.number().int().positive(),
  totalDiscountCents: z.number().int().nonnegative().default(0),
  totalCents: z.number().int().nonnegative(),
  itemType: ProductTypeEnum,
  bookingSlotId: z.string().optional(),
  selectedOptions: safeRecord(z.string()).default({}),
  cloakedImageUrl: z.string().url().optional(),
});
export type OrderLineItem = z.infer<typeof OrderLineItemSchema>;

export const OrderSchema = z.object({
  id: z.string().min(1),
  storeId: z.string().min(1),
  orderNumber: z.string().min(1), // e.g. YW-202611-0001
  customerId: z.string().optional(),
  customerWalletAddress: z.string().optional(),
  customerEmail: z.string().email(),
  lineItems: z.array(OrderLineItemSchema).min(1, 'Order must contain at least one line item').max(500),
  subtotalCents: z.number().int().nonnegative(),
  shippingCents: z.number().int().nonnegative().default(0),
  taxCents: z.number().int().nonnegative().default(0),
  discountCents: z.number().int().nonnegative().default(0),
  totalCents: z.number().int().nonnegative(),
  currency: z.string().length(3).regex(/^[A-Z]{3}$/, 'Must be uppercase ISO 4217 currency code').default('USD'),
  status: OrderStatusEnum.default('DRAFT'),
  fulfillmentStatus: FulfillmentStatusEnum.default('UNFULFILLED'),
  shippingAddress: OrderAddressSchema.optional(),
  billingAddress: OrderAddressSchema.optional(),
  paymentRail: PaymentRailEnum.optional(),
  paymentMethod: z.string().optional(),
  paymentIntentId: z.string().optional(),
  escrowId: z.string().optional(),
  carrier: z.string().optional(),
  trackingNumber: z.string().optional(),
  trackingUrl: z.string().url().optional(),
  shippedAt: z.coerce.date().optional(),
  deliveredAt: z.coerce.date().optional(),
  notes: z.string().optional(),
  createdAt: z.coerce.date().default(() => new Date()),
  updatedAt: z.coerce.date().default(() => new Date()),
});
export type Order = z.infer<typeof OrderSchema>;

export const CartReservationHoldSchema = z.object({
  id: z.string().min(1),
  variantId: z.string().min(1),
  sessionId: z.string().min(1),
  quantity: z.number().int().positive(),
  expiresAt: z.coerce.date(),
  isClaimed: z.boolean().default(false),
  createdAt: z.coerce.date().default(() => new Date()),
});
export type CartReservationHold = z.infer<typeof CartReservationHoldSchema>;
