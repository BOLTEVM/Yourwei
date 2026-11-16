/**
 * Order status machine shared by every rail.
 *
 *   pending_payment -> paid | cancelled | expired
 *   expired         -> paid        (a payment captured in time but reported late)
 *   paid            -> fulfilled | refunded
 *   fulfilled       -> refunded
 *
 * `paid` is reachable exactly once per order; stores enforce that with a
 * conditional UPDATE on the current status.
 */
export type OrderStatus = 'pending_payment' | 'paid' | 'fulfilled' | 'refunded' | 'cancelled' | 'expired';

export const ORDER_STATUSES: readonly OrderStatus[] = ['pending_payment', 'paid', 'fulfilled', 'refunded', 'cancelled', 'expired'];

export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  pending_payment: ['paid', 'cancelled', 'expired'],
  expired: ['paid'],
  paid: ['fulfilled', 'refunded'],
  fulfilled: ['refunded'],
  refunded: [],
  cancelled: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

/** In-memory wrapper around the status machine (one order). */
export class PaymentOrchestrator {
  private status: OrderStatus;
  private readonly history: OrderStatus[];

  constructor(initial: OrderStatus = 'pending_payment') {
    this.status = initial;
    this.history = [initial];
  }

  getState(): OrderStatus {
    return this.status;
  }

  getHistory(): OrderStatus[] {
    return [...this.history];
  }

  /** Applies a transition; returns false (and changes nothing) when it is not allowed. */
  transition(to: OrderStatus): boolean {
    if (!canTransition(this.status, to)) return false;
    this.status = to;
    this.history.push(to);
    return true;
  }
}
