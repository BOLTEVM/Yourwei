import { z } from 'zod';

/**
 * Request-body schemas for the storefront commerce API (docs/SWARM_CONTRACTS.md section 3).
 * They live here because zod is linked into this package; the router imports them.
 */
const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/);
const orderId = z.string().regex(/^ord_[0-9a-f]{32}$/);
const email = z.string().trim().max(254).email();
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const time = z.union([z.number().int().nonnegative(), z.string().max(64).datetime({ offset: true })]);

export const CartItemSchema = z.object({ productId: id, qty: z.number().int() }).strict();
export const CartSchema = z.array(CartItemSchema).min(1).max(1000);

export const QuoteBodySchema = z.object({ items: CartSchema }).strict();
export const FiatCheckoutBodySchema = z.union([
  z.object({ items: CartSchema, email }).strict(),
  z.object({ orderId, email }).strict(),
]);
export const CryptoCheckoutBodySchema = z.union([
  z.object({ items: CartSchema, buyerAddress: address }).strict(),
  z.object({ orderId, buyerAddress: address }).strict(),
]);
export const CryptoConfirmBodySchema = z.object({ orderId, txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) }).strict();
export const AvailabilityBodySchema = z.object({ serviceId: id, from: time, to: time }).strict();
export const HoldBodySchema = z.object({ serviceId: id, start: time, email }).strict();

export type CartItem = z.infer<typeof CartItemSchema>;
