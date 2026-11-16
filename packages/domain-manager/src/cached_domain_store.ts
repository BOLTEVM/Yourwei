import type { DomainConfig } from './types.js';
import type { MutableDomainStore } from './domain_service.js';
import { wwwCounterpart } from './domain_name.js';

export interface CachedDomainStoreOptions {
  /** Max known domains kept. Default 10_000. */
  maxEntries?: number;
  /** TTL for found domains. Bounds staleness across processes. Default 30s. */
  ttlMs?: number;
  /** Max unknown hosts remembered. Kept separate so a random-Host flood cannot evict real tenants. Default 10_000. */
  maxNegativeEntries?: number;
  /** TTL for "no such domain". Short, so a freshly added domain appears quickly. Default 5s. */
  negativeTtlMs?: number;
  now?: () => number;
}

interface Entry<T> {
  value: T;
  expiresAt: number;
}

/** Map-backed LRU: Map iteration order is insertion order, so re-inserting on hit moves a key to the back. */
class TtlLru<T> {
  private readonly map = new Map<string, Entry<T>>();
  constructor(private readonly max: number) {}

  get(key: string, now: number): Entry<T> | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.expiresAt <= now) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, e);
    return e;
  }

  set(key: string, value: T, expiresAt: number): void {
    this.map.delete(key);
    this.map.set(key, { value, expiresAt });
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value as string;
      this.map.delete(oldest);
    }
  }

  delete(key: string): void { this.map.delete(key); }
  clear(): void { this.map.clear(); }
  get size(): number { return this.map.size; }
}

function deepFreeze(cfg: DomainConfig): DomainConfig {
  if (cfg.certificate) Object.freeze(cfg.certificate);
  return Object.freeze(cfg);
}

export interface CacheStats {
  hits: number;
  negativeHits: number;
  misses: number;
  coalesced: number;
  entries: number;
  negativeEntries: number;
}

/**
 * Read-through cache for the edge hot path (Host -> DomainConfig).
 *
 * - Bounded LRU with TTL for found domains, and a separate, smaller-TTL LRU for
 *   unknown hosts so a flood of random Host headers costs one store lookup per
 *   host per negativeTtlMs and cannot push real tenants out of the cache.
 * - Concurrent misses for the same host share one store lookup.
 * - put/delete write through to the backing store and invalidate the key (and
 *   its www/apex counterpart, which the router also consults).
 * - Cached configs are frozen; callers that want to change one must spread it
 *   and put() the copy, which is what DomainService already does.
 *
 * Invalidation is process-local. With several edge processes, a write made in
 * another process becomes visible after at most ttlMs (or negativeTtlMs for a
 * newly added domain).
 */
export class CachedDomainStore implements MutableDomainStore {
  private readonly positive: TtlLru<DomainConfig>;
  private readonly negative: TtlLru<true>;
  private readonly inflight = new Map<string, Promise<DomainConfig | undefined>>();
  /** Bumped by every invalidation so a lookup that started before a write never caches its stale answer. */
  private generation = 0;
  private readonly ttlMs: number;
  private readonly negativeTtlMs: number;
  private readonly now: () => number;
  private readonly counters = { hits: 0, negativeHits: 0, misses: 0, coalesced: 0 };

  constructor(private readonly inner: MutableDomainStore, opts: CachedDomainStoreOptions = {}) {
    this.positive = new TtlLru(Math.max(1, opts.maxEntries ?? 10_000));
    this.negative = new TtlLru(Math.max(1, opts.maxNegativeEntries ?? 10_000));
    this.ttlMs = opts.ttlMs ?? 30_000;
    this.negativeTtlMs = opts.negativeTtlMs ?? 5_000;
    this.now = opts.now ?? Date.now;
  }

  async get(domain: string): Promise<DomainConfig | undefined> {
    const key = domain.toLowerCase();
    const now = this.now();
    const hit = this.positive.get(key, now);
    if (hit) {
      this.counters.hits++;
      return hit.value;
    }
    if (this.negative.get(key, now)) {
      this.counters.negativeHits++;
      return undefined;
    }
    const pending = this.inflight.get(key);
    if (pending) {
      this.counters.coalesced++;
      return pending;
    }
    this.counters.misses++;
    const lookup = this.load(key, this.generation);
    this.inflight.set(key, lookup);
    // Only clear our own slot: an invalidation may already have replaced it.
    const release = () => { if (this.inflight.get(key) === lookup) this.inflight.delete(key); };
    lookup.then(release, release);
    return lookup;
  }

  private async load(key: string, gen: number): Promise<DomainConfig | undefined> {
    const found = await this.inner.get(key);
    // A put/delete that happened while we were reading wins: return our answer
    // to this caller, but never cache it.
    if (gen !== this.generation) return found;
    const at = this.now();
    if (found) {
      const frozen = deepFreeze(structuredClone(found));
      this.positive.set(key, frozen, at + this.ttlMs);
      return frozen;
    }
    if (this.negativeTtlMs > 0) this.negative.set(key, true, at + this.negativeTtlMs);
    return undefined;
  }

  async put(cfg: DomainConfig): Promise<void> {
    try {
      await this.inner.put(cfg);
    } finally {
      this.invalidate(cfg.domain);
    }
  }

  async delete(domain: string): Promise<void> {
    try {
      await this.inner.delete(domain);
    } finally {
      this.invalidate(domain);
    }
  }

  listByStore(storeId: string): Promise<DomainConfig[]> | DomainConfig[] {
    return this.inner.listByStore(storeId);
  }

  /** Passes through to the backing store when it supports listing everything. */
  async all(): Promise<DomainConfig[]> {
    const inner = this.inner as MutableDomainStore & { all?: () => Promise<DomainConfig[]> | DomainConfig[] };
    if (typeof inner.all !== 'function') throw new Error('Backing domain store does not support all()');
    return inner.all();
  }

  /** Drops a host and its www/apex counterpart from both caches. */
  invalidate(domain: string): void {
    const key = domain.toLowerCase();
    this.generation++;
    for (const k of [key, wwwCounterpart(key)]) {
      this.positive.delete(k);
      this.negative.delete(k);
      this.inflight.delete(k);
    }
  }

  clear(): void {
    this.generation++;
    this.positive.clear();
    this.negative.clear();
    this.inflight.clear();
  }

  stats(): CacheStats {
    return { ...this.counters, entries: this.positive.size, negativeEntries: this.negative.size };
  }
}
