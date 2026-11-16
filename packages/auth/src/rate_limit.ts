export interface TokenBucketOptions {
  /** Burst size. */
  capacity: number;
  /** Tokens added per second. */
  refillPerSecond: number;
  /** Bound on tracked keys; the least recently touched are dropped. Default 10_000. */
  maxKeys?: number;
  now?: () => number;
}

interface Bucket {
  tokens: number;
  at: number;
}

/**
 * In-memory token bucket keyed by an arbitrary string (an IP, an address).
 * Per process only: behind several replicas each gets its own budget.
 */
export class TokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly capacity: number;
  private readonly refillPerMs: number;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(opts: TokenBucketOptions) {
    if (!(opts.capacity > 0) || !(opts.refillPerSecond > 0)) {
      throw new Error('TokenBucketLimiter needs capacity > 0 and refillPerSecond > 0');
    }
    this.capacity = opts.capacity;
    this.refillPerMs = opts.refillPerSecond / 1000;
    this.maxKeys = opts.maxKeys ?? 10_000;
    this.now = opts.now ?? Date.now;
  }

  private bucket(key: string): Bucket {
    const t = this.now();
    let b = this.buckets.get(key);
    if (b) {
      b.tokens = Math.min(this.capacity, b.tokens + (t - b.at) * this.refillPerMs);
      b.at = t;
      this.buckets.delete(key); // re-insert to mark as most recent
    } else {
      b = { tokens: this.capacity, at: t };
      while (this.buckets.size >= this.maxKeys) {
        const oldest = this.buckets.keys().next().value;
        if (oldest === undefined) break;
        this.buckets.delete(oldest);
      }
    }
    this.buckets.set(key, b);
    return b;
  }

  /** Spends `cost` tokens if available. */
  take(key: string, cost = 1): boolean {
    const b = this.bucket(key);
    if (b.tokens < cost) return false;
    b.tokens -= cost;
    return true;
  }

  /** Milliseconds until `cost` tokens are available (0 if now). */
  retryAfterMs(key: string, cost = 1): number {
    const b = this.bucket(key);
    return b.tokens >= cost ? 0 : Math.ceil((cost - b.tokens) / this.refillPerMs);
  }

  reset(key?: string): void {
    if (key === undefined) this.buckets.clear();
    else this.buckets.delete(key);
  }
}

/** Default budget for POST /auth/nonce: burst 10, then one every 6s per IP. */
export function createNonceRateLimiter(now?: () => number): TokenBucketLimiter {
  return new TokenBucketLimiter({ capacity: 10, refillPerSecond: 1 / 6, ...(now ? { now } : {}) });
}
