import type { OrderStatus, PriceOracle, EscrowReceiptClient } from '@yourwei/payment-rails';
import type { Metrics } from '@yourwei/observability';
import type { BookingRecord, OrderRecord, PaymentRail } from './order_store';

/**
 * The parts of the site manifest (docs/SWARM_CONTRACTS.md section 1) commerce reads.
 * Declared structurally so `SiteManifest` (and therefore PublishedSiteStore)
 * satisfies CatalogSource without a hard import.
 */
export interface CommerceProduct {
  productId: string;
  title: string;
  priceCents: number;
  currency: 'USD';
  inventory?: number | null;
  kind: 'physical' | 'digital';
}

export interface CommerceService {
  serviceId: string;
  title: string;
  durationMinutes: number;
  depositCents: number;
  timezone: string;
}

export interface CommerceManifest {
  storeId: string;
  products: CommerceProduct[];
  services: CommerceService[];
  payments: {
    fiat: boolean;
    crypto: boolean;
    merchantAddress?: `0x${string}`;
    chainId?: number;
    escrowAddress?: `0x${string}`;
  };
}

/** Satisfied by PublishedSiteStore. */
export interface CatalogSource {
  getLive(storeId: string): Promise<CommerceManifest | undefined>;
}

export interface CommerceLimits {
  /** JSON body cap. Default 32 KiB. */
  maxBodyBytes?: number;
  /** Stripe webhook body cap. Default 256 KiB. */
  maxWebhookBytes?: number;
  maxLines?: number;
  maxQty?: number;
  /** Crypto quote lifetime (also caps the oracle's). Default 15 min. */
  quoteTtlMs?: number;
  /** Booking hold lifetime before payment. Default 15 min. */
  holdTtlMs?: number;
  bookingBufferMinutes?: number;
  slotStepMinutes?: number;
  maxAvailabilityDays?: number;
  maxBookingHorizonDays?: number;
  /** Escrow refund timeout. Default 30 days. */
  escrowTimeoutSeconds?: number;
  minConfirmations?: number;
}

export interface CommerceLogger {
  (level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>): void;
}

/** Second argument of the router. `host` is the canonical store host the edge routed (optional for callers outside the edge). */
export interface CommerceContext {
  storeId: string;
  host?: string;
}

/**
 * Fired once per order, by whichever request moved it to `paid` (markPaid's
 * `changed` is decided inside one IMMEDIATE transaction, so webhook replays
 * and concurrent confirms cannot fire it twice).
 */
export interface OrderPaidEvent {
  storeId: string;
  order: OrderRecord;
  rail: PaymentRail;
  /** Bookings attached to the order (deposits), after confirmation. */
  bookings: BookingRecord[];
  /**
   * The store's canonical host when the paying request arrived on the order's
   * own store domain; null otherwise (e.g. a Stripe webhook delivered to
   * another store's domain), so no link is built on a foreign domain.
   */
  host: string | null;
}

export interface CommerceOptions {
  catalog: CatalogSource;
  orders: import('./order_store').OrderStore;
  stripe?: {
    secretKey: string;
    webhookSecret: string;
    successUrl: (orderId: string) => string;
    cancelUrl: string;
    fetch?: typeof fetch;
    apiBase?: string;
  };
  crypto?: {
    rpcUrl: string;
    chainId: number;
    escrowAddress: `0x${string}`;
    priceOracle: PriceOracle;
    /** viem-style client; built from rpcUrl when omitted. */
    publicClient?: EscrowReceiptClient;
  };
  now?: () => number;
  limits?: CommerceLimits;
  log?: CommerceLogger;
  /**
   * Called after an order becomes paid. Awaited, but a throw or rejection is
   * logged and counted (yourwei_order_paid_hook_failures_total) and never
   * changes the payment response.
   */
  onOrderPaid?: (ev: OrderPaidEvent) => void | Promise<void>;
  /**
   * Confirms that `host` (e.g. the host of a Stripe session's success_url,
   * when the webhook reached another store's domain) is an active domain of
   * `storeId`, returning its canonical form, else null.
   */
  resolveStoreHost?: (storeId: string, host: string) => Promise<string | null>;
  /** Business metrics: orders created/paid by rail, checkout failures by reason. */
  metrics?: Metrics;
}

export type { OrderStatus };
