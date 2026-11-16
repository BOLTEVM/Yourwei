import type { DnsRecordInstruction, DomainConfig, EdgeConfig } from './types.js';
import { DomainValidationError, normalizeDomain, wwwCounterpart } from './domain_name.js';
import { deriveVerificationToken, generateDnsInstructions } from './dns_instructions.js';
import { verifyDomainDns, type DnsLookup, type VerificationResult } from './dns_verifier.js';
import { provisionCertificate, transition, type CertificateProvider } from './ssl_manager.js';
import type { DomainStore } from './edge_host_router.js';

/** Persistence port. Production backs this with the database package. */
export interface MutableDomainStore extends DomainStore {
  put(cfg: DomainConfig): Promise<void> | void;
  delete(domain: string): Promise<void> | void;
  listByStore(storeId: string): Promise<DomainConfig[]> | DomainConfig[];
}

export class InMemoryDomainStore implements MutableDomainStore {
  private readonly map = new Map<string, DomainConfig>();
  get(domain: string) { return this.map.get(domain); }
  put(cfg: DomainConfig) { this.map.set(cfg.domain, structuredClone(cfg)); }
  delete(domain: string) { this.map.delete(domain); }
  all(): DomainConfig[] { return [...this.map.values()].map((c) => structuredClone(c)); }
  listByStore(storeId: string) { return [...this.map.values()].filter((d) => d.storeId === storeId); }
}

export class DomainConflictError extends Error {
  constructor(domain: string) {
    super(`Domain ${domain} is already connected to another store`);
    this.name = 'DomainConflictError';
  }
}

export interface AddDomainResult {
  config: DomainConfig;
  instructions: DnsRecordInstruction[];
}

export interface DomainServiceDeps {
  edge: EdgeConfig;
  store: MutableDomainStore;
  resolvers?: DnsLookup[];
  certificates?: CertificateProvider;
  /** Max domains one store may connect. */
  maxDomainsPerStore?: number;
  now?: () => number;
}

/**
 * Orchestrates add -> verify -> certificate. All state transitions go through
 * ssl_manager.transition so illegal jumps are impossible.
 */
export class DomainService {
  constructor(private readonly deps: DomainServiceDeps) {}

  private now() { return (this.deps.now ?? Date.now)(); }

  async addDomain(input: { domain: string; storeId: string; merchantAddress: string }): Promise<AddDomainResult> {
    const { edge, store } = this.deps;
    const domain = normalizeDomain(input.domain, edge.reservedSuffixes);
    if (!/^0x[0-9a-fA-F]{40}$/.test(input.merchantAddress)) {
      throw new DomainValidationError('merchantAddress must be a 0x-prefixed 20-byte address');
    }
    const existing = await store.get(domain);
    if (existing) {
      if (existing.storeId !== input.storeId) throw new DomainConflictError(domain);
      return { config: existing, instructions: generateDnsInstructions(edge, domain, existing.verificationToken) };
    }
    // The www/apex pair must belong to a single store too.
    const sibling = await store.get(wwwCounterpart(domain));
    if (sibling && sibling.storeId !== input.storeId) throw new DomainConflictError(domain);

    const owned = await store.listByStore(input.storeId);
    if (owned.length >= (this.deps.maxDomainsPerStore ?? 10)) {
      throw new DomainValidationError('Store has reached its custom domain limit');
    }

    const token = deriveVerificationToken(edge, domain, input.storeId, input.merchantAddress);
    const config: DomainConfig = {
      domain,
      storeId: input.storeId,
      merchantAddress: input.merchantAddress.toLowerCase(),
      status: 'pending_dns',
      verificationToken: token,
      primary: owned.length === 0,
      canonicalWww: false,
      createdAt: this.now(),
    };
    await store.put(config);
    return { config, instructions: generateDnsInstructions(edge, domain, token) };
  }

  /** Runs a live DNS check and persists the resulting state. */
  async verifyDomain(domain: string): Promise<{ config: DomainConfig; result: VerificationResult }> {
    const d = normalizeDomain(domain);
    const cfg = await this.deps.store.get(d);
    if (!cfg) throw new Error(`Unknown domain ${d}`);

    const expected = generateDnsInstructions(this.deps.edge, d, cfg.verificationToken);
    const result = await verifyDomainDns(this.deps.edge, d, cfg.verificationToken, expected, this.deps.resolvers);

    let next: DomainConfig = { ...cfg, lastCheckedAt: this.now() };
    if (result.resolverFailure) {
      next.lastError = result.diagnostics[0];
    } else if (result.verified) {
      if (cfg.status === 'pending_dns' || cfg.status === 'misconfigured' || cfg.status === 'error') {
        next = transition(next, 'dns_verified', this.now());
      }
    } else if (cfg.status === 'active' || cfg.status === 'dns_verified' || cfg.status === 'issuing_cert') {
      // Records that used to be right have drifted: stop serving, keep the reason.
      next = { ...transition(next, 'misconfigured', this.now()), lastError: result.diagnostics.join(' ') };
    } else {
      next.lastError = result.diagnostics.join(' ') || undefined;
      if (next.lastError === undefined) delete next.lastError;
    }
    await this.deps.store.put(next);
    return { config: next, result };
  }

  async provision(domain: string): Promise<DomainConfig> {
    if (!this.deps.certificates) throw new Error('No certificate provider configured');
    const d = normalizeDomain(domain);
    const cfg = await this.deps.store.get(d);
    if (!cfg) throw new Error(`Unknown domain ${d}`);
    const next = await provisionCertificate(cfg, this.deps.certificates, this.now());
    await this.deps.store.put(next);
    return next;
  }

  async setCanonical(domain: string, canonicalWww: boolean): Promise<DomainConfig> {
    const cfg = await this.deps.store.get(normalizeDomain(domain));
    if (!cfg) throw new Error(`Unknown domain ${domain}`);
    const next = { ...cfg, canonicalWww };
    await this.deps.store.put(next);
    return next;
  }

  async setPrimary(storeId: string, domain: string): Promise<void> {
    const d = normalizeDomain(domain);
    const all = await this.deps.store.listByStore(storeId);
    if (!all.some((x) => x.domain === d)) throw new Error(`Domain ${d} does not belong to store ${storeId}`);
    for (const x of all) await this.deps.store.put({ ...x, primary: x.domain === d });
  }

  async removeDomain(storeId: string, domain: string): Promise<void> {
    const d = normalizeDomain(domain);
    const cfg = await this.deps.store.get(d);
    if (!cfg || cfg.storeId !== storeId) throw new Error(`Domain ${d} does not belong to store ${storeId}`);
    await this.deps.store.delete(d);
  }
}
