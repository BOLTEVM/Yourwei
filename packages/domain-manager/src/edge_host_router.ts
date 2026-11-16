import type { DomainConfig } from './types.js';
import { wwwCounterpart } from './domain_name.js';

export interface DomainStore {
  get(domain: string): Promise<DomainConfig | undefined> | DomainConfig | undefined;
}

export type RouteResult =
  | { kind: 'serve'; domain: DomainConfig; host: string }
  | { kind: 'redirect'; location: string; status: 301 }
  | { kind: 'not_found' };

/** Strips port, lowercases, drops trailing dot; returns null for malformed Host headers. */
export function normalizeHostHeader(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let h = raw.trim().toLowerCase();
  if (h.length === 0 || h.length > 260 || /[\s/\\@?#]/.test(h)) return null;
  if (h.startsWith('[')) return null; // IPv6 literal: never a tenant host
  const colon = h.lastIndexOf(':');
  if (colon !== -1) {
    const port = h.slice(colon + 1);
    if (!/^\d{1,5}$/.test(port)) return null;
    h = h.slice(0, colon);
  }
  h = h.replace(/\.$/, '');
  return h.length > 0 ? h : null;
}

/**
 * Multi-tenant host router. Only `active` domains are served; the www/apex
 * counterpart redirects to the configured canonical host with a 301.
 */
export class EdgeHostRouter {
  constructor(private readonly store: DomainStore) {}

  async route(hostHeader: string | null | undefined, path = '/', search = ''): Promise<RouteResult> {
    const host = normalizeHostHeader(hostHeader);
    if (!host) return { kind: 'not_found' };

    const direct = await this.store.get(host);
    if (direct) {
      if (direct.status !== 'active') return { kind: 'not_found' };
      return this.applyCanonical(direct, host, path, search);
    }

    // A registered counterpart (www <-> apex) redirects to the canonical host.
    const other = await this.store.get(wwwCounterpart(host));
    if (other && other.status === 'active') {
      return this.applyCanonical(other, host, path, search);
    }
    return { kind: 'not_found' };
  }

  private applyCanonical(cfg: DomainConfig, host: string, path: string, search: string): RouteResult {
    const registered = cfg.domain;
    const bare = registered.startsWith('www.') ? registered.slice(4) : registered;
    const canonical = cfg.canonicalWww ? `www.${bare}` : bare;
    if (host !== canonical) {
      const safePath = path.startsWith('/') ? path : `/${path}`;
      return { kind: 'redirect', status: 301, location: `https://${canonical}${safePath}${search}` };
    }
    return { kind: 'serve', domain: cfg, host };
  }
}
