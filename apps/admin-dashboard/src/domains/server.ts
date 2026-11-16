import {
  DomainService,
  certificateDaysRemaining,
  normalizeDomain,
  type CertificateProvider,
  type DnsLookup,
  type DomainConfig,
  type DomainStatus,
  type EdgeConfig,
  type MutableDomainStore,
} from '@yourwei/domain-manager';
import type { Logger } from '@yourwei/observability';
import { HttpError, json, readJsonBody, requireId, segment } from './http.js';

/** Domain store the console needs: per-store reads plus a full scan for the cross-store filter. */
export interface AdminDomainStore extends MutableDomainStore {
  all(): Promise<DomainConfig[]> | DomainConfig[];
}

export interface DomainRoutesOptions {
  edge: EdgeConfig;
  store: AdminDomainStore;
  /** DNS resolvers used by re-verify; defaults to the public quorum. */
  resolvers?: DnsLookup[];
  /** When set, a re-verify that passes DNS also provisions/renews the certificate. */
  certificates?: CertificateProvider;
  logger: Logger;
  now: () => number;
}

export type DomainBadge = 'Active' | 'DNS Pending' | 'SSL Provisioning' | 'Misconfigured' | 'Error';

const BADGES: Record<DomainStatus, DomainBadge> = {
  pending_dns: 'DNS Pending',
  dns_verified: 'SSL Provisioning',
  issuing_cert: 'SSL Provisioning',
  active: 'Active',
  misconfigured: 'Misconfigured',
  error: 'Error',
};
const STATUSES = Object.keys(BADGES) as DomainStatus[];

export function domainBadge(status: DomainStatus): DomainBadge {
  return BADGES[status];
}

export interface DomainRow {
  domain: string;
  storeId: string;
  status: DomainStatus;
  badge: DomainBadge;
  primary: boolean;
  canonicalWww: boolean;
  canonicalHost: string;
  sslDaysRemaining: number | null;
  certificateExpiresAt: number | null;
  certificateIssuer: string | null;
  /** Written by the ops-worker's 15-minute re-check (and by manual re-verify). */
  lastError: string | null;
  lastCheckedAt: number | null;
  createdAt: number;
}

export function toDomainRow(cfg: DomainConfig, now: number): DomainRow {
  const bare = cfg.domain.startsWith('www.') ? cfg.domain.slice(4) : cfg.domain;
  return {
    domain: cfg.domain,
    storeId: cfg.storeId,
    status: cfg.status,
    badge: domainBadge(cfg.status),
    primary: cfg.primary,
    canonicalWww: cfg.canonicalWww,
    canonicalHost: cfg.canonicalWww ? `www.${bare}` : bare,
    sslDaysRemaining: certificateDaysRemaining(cfg.certificate, now),
    certificateExpiresAt: cfg.certificate?.expiresAt ?? null,
    certificateIssuer: cfg.certificate?.issuer ?? null,
    lastError: cfg.lastError ?? null,
    lastCheckedAt: cfg.lastCheckedAt ?? null,
    createdAt: cfg.createdAt,
  };
}

/** `all`, `problem` (misconfigured or error) or one DomainStatus. */
export type DomainFilter = 'all' | 'problem' | DomainStatus;

export function parseDomainFilter(raw: string | null): DomainFilter {
  if (raw === null || raw === '' || raw === 'all') return 'all';
  if (raw === 'problem') return 'problem';
  if ((STATUSES as string[]).includes(raw)) return raw as DomainStatus;
  throw new HttpError(400, `status must be one of all, problem, ${STATUSES.join(', ')}`);
}

export function matchesFilter(status: DomainStatus, f: DomainFilter): boolean {
  if (f === 'all') return true;
  if (f === 'problem') return status === 'misconfigured' || status === 'error';
  return status === f;
}

/** Hard cap on the cross-store listing. */
export const MAX_DOMAIN_ROWS = 1000;

export type DomainRouteHandler = (req: Request, parts: string[], actor: string) => Promise<Response | null>;

/**
 * Domain endpoints (caller has already authenticated the operator):
 *   GET    /api/domains?status=all|problem|<status>       every store, newest problems first
 *   GET    /api/stores/:storeId/domains?status=...         one store
 *   POST   /api/stores/:storeId/domains/:domain/primary    make primary
 *   PUT    /api/stores/:storeId/domains/:domain/canonical  {www: boolean}
 *   POST   /api/stores/:storeId/domains/:domain/verify     re-run DNS (and cert when configured)
 *   DELETE /api/stores/:storeId/domains/:domain            remove
 */
export function createDomainRoutes(opts: DomainRoutesOptions): DomainRouteHandler {
  const { now, logger } = opts;
  const service = new DomainService({
    edge: opts.edge,
    store: opts.store,
    resolvers: opts.resolvers,
    certificates: opts.certificates,
    now,
  });

  async function list(storeId: string, filter: DomainFilter = 'all') {
    const all = await opts.store.listByStore(storeId);
    const t = now();
    return all
      .filter((c) => matchesFilter(c.status, filter))
      .map((c) => toDomainRow(c, t))
      .sort((a, b) => Number(b.primary) - Number(a.primary) || a.domain.localeCompare(b.domain));
  }

  async function listAll(filter: DomainFilter) {
    const t = now();
    const rows = (await opts.store.all())
      .filter((c) => matchesFilter(c.status, filter))
      .map((c) => toDomainRow(c, t))
      .sort((a, b) => a.storeId.localeCompare(b.storeId) || Number(b.primary) - Number(a.primary) || a.domain.localeCompare(b.domain));
    return { rows: rows.slice(0, MAX_DOMAIN_ROWS), truncated: rows.length > MAX_DOMAIN_ROWS, total: rows.length };
  }

  async function owned(storeId: string, raw: string): Promise<DomainConfig> {
    let d: string;
    try {
      d = normalizeDomain(raw);
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : 'Invalid domain');
    }
    const cfg = await opts.store.get(d);
    if (!cfg || cfg.storeId !== storeId) throw new HttpError(404, `Domain ${d} is not connected to store ${storeId}`);
    return cfg;
  }

  return async (req, parts, actor) => {
    const m = req.method;
    const url = new URL(req.url);

    if (parts[1] === 'domains' && parts.length === 2) {
      if (m !== 'GET') throw new HttpError(405, 'Method not allowed');
      const filter = parseDomainFilter(url.searchParams.get('status'));
      const r = await listAll(filter);
      return json({ status: filter, domains: r.rows, total: r.total, truncated: r.truncated });
    }

    if (parts[1] !== 'stores' || parts[3] !== 'domains') return null;
    const storeId = requireId(segment(parts[2], 'storeId'), 'storeId');
    const rest = parts.slice(4);

    if (rest.length === 0) {
      if (m !== 'GET') throw new HttpError(405, 'Method not allowed');
      const filter = parseDomainFilter(url.searchParams.get('status'));
      return json({ storeId, status: filter, domains: await list(storeId, filter) });
    }

    const cfg = await owned(storeId, segment(rest[0], 'domain'));
    const action = rest[1];

    if (rest.length === 1) {
      if (m !== 'DELETE') throw new HttpError(405, 'Method not allowed');
      await service.removeDomain(storeId, cfg.domain);
      // Keep exactly one primary when the primary is removed.
      const remaining = await opts.store.listByStore(storeId);
      const first = remaining.slice().sort((a, b) => a.createdAt - b.createdAt)[0];
      if (cfg.primary && first && !remaining.some((x) => x.primary)) {
        await service.setPrimary(storeId, first.domain);
      }
      logger.info('domain removed by operator', { actor, storeId, domain: cfg.domain });
      return json({ storeId, removed: cfg.domain, domains: await list(storeId) });
    }

    if (rest.length === 2 && action === 'primary' && m === 'POST') {
      await service.setPrimary(storeId, cfg.domain);
      logger.info('domain made primary by operator', { actor, storeId, domain: cfg.domain });
      return json({ storeId, domains: await list(storeId) });
    }

    if (rest.length === 2 && action === 'canonical' && m === 'PUT') {
      const body = await readJsonBody(req);
      if (typeof body.www !== 'boolean') throw new HttpError(400, 'www must be a boolean');
      await service.setCanonical(cfg.domain, body.www);
      logger.info('domain canonical changed by operator', { actor, storeId, domain: cfg.domain, www: body.www });
      return json({ storeId, domains: await list(storeId) });
    }

    if (rest.length === 2 && action === 'verify' && m === 'POST') {
      const { config, result } = await service.verifyDomain(cfg.domain);
      let latest = config;
      if (opts.certificates && result.verified && (config.status === 'dns_verified' || config.status === 'active')) {
        latest = await service.provision(cfg.domain);
      }
      logger.info('domain re-verified by operator', { actor, storeId, domain: cfg.domain, verified: result.verified, status: latest.status });
      return json({
        storeId,
        domain: toDomainRow(latest, now()),
        verified: result.verified,
        resolverFailure: result.resolverFailure,
        records: result.records,
        diagnostics: result.diagnostics,
        domains: await list(storeId),
      });
    }

    throw new HttpError(405, 'Method not allowed');
  };
}
