/**
 * Token-bucket rate limiter keyed by an opaque string (client IP).
 *
 * Memory is bounded two ways:
 *  - a bucket idle long enough to have refilled completely is indistinguishable
 *    from a fresh one, so it is dropped on a periodic sweep (lossless);
 *  - a hard cap on tracked keys evicts the least recently used bucket, so a
 *    spoofed-source flood cannot grow the map without limit.
 */
export interface TokenBucketOptions {
  /** Burst size: tokens a fresh client starts with. */
  capacity: number;
  /** Sustained rate in tokens per second. */
  refillPerSecond: number;
  /** Hard cap on tracked keys. Default 50_000. */
  maxKeys?: number;
  /** How often (ms) to sweep idle buckets. Default 60_000. */
  sweepIntervalMs?: number;
  now?: () => number;
}

export interface TakeResult {
  allowed: boolean;
  /** Whole seconds until one token is available (0 when allowed). */
  retryAfterSeconds: number;
  remaining: number;
}

interface Bucket {
  tokens: number;
  updatedAt: number;
}

export class TokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly capacity: number;
  private readonly ratePerMs: number;
  private readonly maxKeys: number;
  private readonly sweepIntervalMs: number;
  private readonly fullAfterMs: number;
  private readonly now: () => number;
  private lastSweep: number;

  constructor(opts: TokenBucketOptions) {
    if (!(opts.capacity >= 1)) throw new Error('capacity must be >= 1');
    if (!(opts.refillPerSecond > 0)) throw new Error('refillPerSecond must be > 0');
    this.capacity = opts.capacity;
    this.ratePerMs = opts.refillPerSecond / 1000;
    this.maxKeys = Math.max(1, opts.maxKeys ?? 50_000);
    this.sweepIntervalMs = opts.sweepIntervalMs ?? 60_000;
    this.fullAfterMs = this.capacity / this.ratePerMs;
    this.now = opts.now ?? Date.now;
    this.lastSweep = this.now();
  }

  take(key: string, cost = 1): TakeResult {
    const now = this.now();
    if (now - this.lastSweep >= this.sweepIntervalMs) this.sweep(now);

    let b = this.buckets.get(key);
    if (b) {
      b.tokens = Math.min(this.capacity, b.tokens + Math.max(0, now - b.updatedAt) * this.ratePerMs);
      b.updatedAt = now;
      this.buckets.delete(key); // re-insert to mark most recently used
    } else {
      b = { tokens: this.capacity, updatedAt: now };
    }
    this.buckets.set(key, b);
    while (this.buckets.size > this.maxKeys) {
      this.buckets.delete(this.buckets.keys().next().value as string);
    }

    if (b.tokens >= cost) {
      b.tokens -= cost;
      return { allowed: true, retryAfterSeconds: 0, remaining: Math.floor(b.tokens) };
    }
    const waitMs = (cost - b.tokens) / this.ratePerMs;
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)), remaining: 0 };
  }

  /** Drops buckets that have been idle long enough to be full again. */
  sweep(now = this.now()): void {
    this.lastSweep = now;
    for (const [k, b] of this.buckets) {
      if (now - b.updatedAt >= this.fullAfterMs) this.buckets.delete(k);
    }
  }

  get size(): number {
    return this.buckets.size;
  }
}

export interface ClientIpOptions {
  /**
   * Only when true are forwarding headers read. Enable it only when the edge
   * is reachable exclusively through a proxy that overwrites the header
   * (Caddy, Cloudflare); otherwise any client can pick its own key.
   */
  trustProxy?: boolean;
  /** Header carrying the client address. Default 'x-forwarded-for'. Examples: 'cf-connecting-ip', 'x-real-ip'. */
  clientIpHeader?: string;
  /**
   * For comma-separated headers (X-Forwarded-For), how many trusted proxies
   * appended entries: the client is the entry this far from the right.
   * Default 1 (a single proxy such as Caddy in front).
   */
  trustedProxyHops?: number;
}

const IP_RE = /^[0-9a-fA-F:.]{2,45}$/;

/** Strips brackets/ports and rejects anything that is not plausibly an IP literal. */
function cleanIp(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let s = raw.trim();
  if (s.startsWith('[')) s = s.slice(1, s.indexOf(']') === -1 ? undefined : s.indexOf(']'));
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(s)) s = s.slice(0, s.lastIndexOf(':'));
  if (s.toLowerCase().startsWith('::ffff:') && s.includes('.')) s = s.slice(7);
  return IP_RE.test(s) ? s.toLowerCase() : null;
}

/**
 * Resolves the rate-limit key. Forwarding headers are honoured only with
 * trustProxy; otherwise the socket address the server passed in is used.
 */
export function clientIp(req: Request, remoteAddress: string | undefined, opts: ClientIpOptions = {}): string | null {
  if (opts.trustProxy) {
    const header = (opts.clientIpHeader ?? 'x-forwarded-for').toLowerCase();
    const value = req.headers.get(header);
    if (value) {
      const parts = value.split(',').map((p) => p.trim()).filter(Boolean);
      const hops = Math.max(1, opts.trustedProxyHops ?? 1);
      const pick = parts.length >= hops ? parts[parts.length - hops] : parts[0];
      const ip = cleanIp(pick);
      if (ip) return ip;
    }
  }
  return cleanIp(remoteAddress);
}
