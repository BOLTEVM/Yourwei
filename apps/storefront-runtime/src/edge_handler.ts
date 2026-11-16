import { createHash, randomBytes } from 'node:crypto';
import { EdgeHostRouter, constantTimeEquals, mayIssueCertificate, normalizeHostHeader, type DomainStore } from '@yourwei/domain-manager';
import {
  HtmlCompiler,
  enabledLegalPages,
  generateCspNonce,
  findPage,
  findProduct,
  generateLegalPage,
  generateNotFoundPage,
  generateProductPage,
  legalPath,
  pagePath,
  productPath,
  type PageLayoutTree,
  type PaymentRails,
  type SiteManifest,
} from '@yourwei/site-builder';
import { createNullLogger, metricsRoute, requestObserver, type Logger, type Metrics } from '@yourwei/observability';
import { TokenBucketLimiter, clientIp, type ClientIpOptions, type TokenBucketOptions } from './rate_limiter';
import type { PublishedVersion } from './site_store';
import { ORDER_ID_RE, buildOrderPage, type OrderLinkSigner } from './order_link';
import type { BookingRecord, OrderRecord } from './commerce/order_store';

/** Supplies the published layout for a store (legacy single-page source, e.g. FileLayoutStore). */
export interface LayoutStore {
  getPublishedLayout(storeId: string): Promise<PageLayoutTree | undefined> | PageLayoutTree | undefined;
}

/**
 * What the edge reads. Satisfied by PublishedSiteStore (SqlitePublishedSiteStore);
 * getLiveVersion is optional and only used for ETag/lastmod.
 */
export interface SiteSource {
  getLive(storeId: string): Promise<SiteManifest | undefined>;
  getLiveVersion?(storeId: string): Promise<{ manifest: SiteManifest; version: PublishedVersion } | undefined>;
}

/**
 * Contract section 3: `null` means "not mine" and the edge answers 404. The
 * edge also passes the canonical `host` it routed (additive to the contract).
 */
export type CommerceHandler = (req: Request, ctx: { storeId: string; host?: string }) => Promise<Response | null>;

/** What the buyer order page reads (SqliteOrderStore satisfies it). */
export interface OrderReader {
  getOrder(orderId: string, now: number): Promise<OrderRecord | undefined>;
  getBookingsForOrder(orderId: string): Promise<BookingRecord[]>;
}

/** Inputs the legal-page generator needs besides the theme. */
export type EdgeLegalInput = Omit<Parameters<typeof generateLegalPage>[1], 'theme'>;

export interface EdgeHandlerOptions {
  domains: DomainStore;
  /** Published sites. Takes precedence over `layouts`. */
  sites?: SiteSource;
  /** Legacy: one layout per store, served as the home page only. */
  layouts?: LayoutStore;
  /** Mounted under /api/commerce/ on routed, active domains. Absent = 404. */
  commerce?: CommerceHandler;
  /**
   * Rails this edge can actually settle (server.ts: from env). A checkout
   * button renders only when the manifest enables the rail AND it is here.
   * Default: both, i.e. the manifest decides.
   */
  enabledRails?: PaymentRails;
  /**
   * Supplies the merchant's policies and contact email for /legal/* pages.
   * Default: manifest.policies + manifest.contactEmail. Legal pages are served
   * (and listed in the sitemap) only when the manifest enables them AND input
   * exists; otherwise they 404. No default policies are invented.
   */
  legalInput?: (m: SiteManifest) => Promise<EdgeLegalInput | undefined> | EdgeLegalInput | undefined;
  /**
   * Mixed into every ETag so a new edge build (which may render the same
   * version differently) does not answer 304 for stale HTML. Default: a value
   * fixed at handler creation.
   */
  renderRevision?: string;
  /**
   * Shared secret the TLS terminator must present to call /__tls/ask, either as
   * the x-tls-ask-token header or the `token` query parameter (Caddy's `ask`
   * cannot send headers, so its URL carries the token).
   */
  tlsAskToken?: string;
  /** Per-client token buckets. Omit to disable rate limiting. */
  rateLimit?: EdgeRateLimitOptions;
  /**
   * Request + business metrics. When set, the handler is wrapped in
   * requestObserver with edgeRouteLabel (templates only, never raw paths).
   */
  metrics?: Metrics;
  /** Bearer token for GET /__metrics (>= 16 chars). Unset = /__metrics answers 404. */
  metricsToken?: string;
  /** Structured logger. Default: discards. */
  logger?: Logger;
  /** Buyer order page GET /order/:orderId?t=. Both must be set, else that path 404s. */
  orders?: OrderReader;
  orderLinks?: OrderLinkSigner;
  /** Clock for order expiry checks. Default Date.now. */
  now?: () => number;
}

export interface EdgeRateLimitOptions extends ClientIpOptions {
  /** Bucket for storefront traffic. Default 20 burst, 10/s. `false` disables it. */
  general?: Omit<TokenBucketOptions, 'now'> | false;
  /** Stricter bucket for /__tls/ask. Default 10 burst, 1/s. `false` disables it. */
  tlsAsk?: Omit<TokenBucketOptions, 'now'> | false;
  now?: () => number;
}

/** Optional per-request connection info supplied by the server adapter. */
export interface EdgeRequestInfo {
  /** Socket peer address (e.g. Bun's server.requestIP(req)?.address). */
  remoteAddress?: string;
}

const TEXT = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' };
/**
 * HTML carries a per-response CSP nonce, so no shared cache may store it (a CDN
 * would replay one nonce to every visitor). Browsers revalidate with the ETag.
 */
const HTML_CACHE = 'private, no-cache';
const NOT_FOUND_CACHE = 'private, no-store';
const COMMERCE_PREFIX = '/api/commerce/';
const ORDER_PAGE_HEADERS = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' };

/** Commerce sub-routes, mirrored from the commerce router for metric labels. */
const COMMERCE_ROUTES = new Set([
  'quote', 'checkout/fiat', 'checkout/crypto', 'checkout/crypto/confirm',
  'bookings/availability', 'bookings/hold', 'webhooks/stripe',
]);
const FIXED_ROUTES = new Set(['/', '/sitemap.xml', '/robots.txt', '/favicon.ico', '/__tls/ask', '/__healthz', '/__metrics']);
const COMMERCE_ORDER_RE = /^orders\/[^/]+$/;

/**
 * Bounded route label for metrics: a template such as '/products/:slug' or
 * '/api/commerce/orders/:orderId', or 'other'. Never the raw path, the query
 * or the host, so a flood of random paths cannot grow label cardinality.
 */
export function edgeRouteLabel(req: Request): string {
  let pathname: string;
  try {
    pathname = new URL(req.url).pathname;
  } catch {
    return 'other';
  }
  if (FIXED_ROUTES.has(pathname)) return pathname;
  const path = safeRequestPath(req);
  if (path === null) return 'other';
  if (path.startsWith(COMMERCE_PREFIX)) {
    const sub = path.slice(COMMERCE_PREFIX.length);
    if (COMMERCE_ROUTES.has(sub)) return `/api/commerce/${sub}`;
    if (COMMERCE_ORDER_RE.test(sub)) return '/api/commerce/orders/:orderId';
    return 'other';
  }
  const segs = path.slice(1).split('/');
  if (segs.length === 1 && SLUG.test(segs[0]!)) return '/:page';
  if (segs.length === 2) {
    if (segs[0] === 'products' && SLUG.test(segs[1]!)) return '/products/:slug';
    if (segs[0] === 'legal' && (LEGAL_KINDS as readonly string[]).includes(segs[1]!)) return '/legal/:kind';
    if (segs[0] === 'order' && ORDER_ID_RE.test(segs[1]!)) return '/order/:orderId';
  }
  return 'other';
}
const SLUG = /^[a-z0-9][a-z0-9_-]{0,95}$/;
const LEGAL_KINDS = ['privacy', 'terms', 'returns'] as const;
type LegalKind = (typeof LEGAL_KINDS)[number];

function hostOf(req: Request): string | null {
  return normalizeHostHeader(req.headers.get('host') ?? new URL(req.url).host);
}

/** Wraps a legacy LayoutStore as a SiteSource: the layout becomes the home page of an otherwise empty site. */
export function layoutStoreAsSiteSource(layouts: LayoutStore): SiteSource {
  return {
    async getLive(storeId) {
      const layout = await layouts.getPublishedLayout(storeId);
      if (!layout || layout.storeId !== storeId) return undefined;
      return {
        storeId,
        storeName: layout.title,
        pages: [{ ...layout, slug: 'home' }],
        products: [],
        services: [],
        legal: {},
        payments: { fiat: false, crypto: false },
      };
    },
  };
}

/**
 * The raw request path, before URL parsing collapses dot segments. Returns
 * null for anything the router refuses outright: percent-encoding, back
 * slashes, dot segments, empty segments, or characters outside the slug and
 * file-name alphabet.
 */
export function safeRequestPath(req: Request): string | null {
  const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*([^?#]*)/.exec(req.url);
  const raw = m ? m[1] || '/' : new URL(req.url).pathname;
  if (raw.length > 512 || !raw.startsWith('/')) return null;
  if (!/^[A-Za-z0-9._\-/]*$/.test(raw)) return null; // %, \, :, @, etc.
  const segs = raw.split('/').slice(1);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!;
    if (s === '.' || s === '..') return null;
    if (s === '' && i !== segs.length - 1) return null; // '//' inside the path
  }
  return raw;
}

const xmlEscape = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);

/**
 * Fetch-API handler for custom-domain traffic. Compatible with Bun.serve,
 * Cloudflare Workers and Deno.
 *
 *   GET /__healthz            liveness (no tenant lookup)
 *   GET /__tls/ask?domain=    Caddy on_demand_tls "ask" endpoint; 200 only for verified domains
 *   *   /api/commerce/...     commerce router (POST allowed), 404 when it answers null
 *   GET /                     page 'home'
 *   GET /<slug>               that page
 *   GET /products/<slug>      generated product page
 *   GET /legal/<kind>         generated legal page, when enabled
 *   GET /sitemap.xml, /robots.txt, /favicon.ico
 *   anything else             generated 404 page, status 404
 */
export function createEdgeHandler(
  opts: EdgeHandlerOptions
): (req: Request, info?: EdgeRequestInfo) => Promise<Response> {
  const router = new EdgeHostRouter(opts.domains);
  const logger = opts.logger ?? createNullLogger('edge');
  const clock = opts.now ?? Date.now;
  const metrics = opts.metrics;
  const notFound = metrics?.counter('yourwei_edge_not_found_total', 'Edge 404s by kind.', ['kind']);
  const scrape = metrics && opts.metricsToken ? metricsRoute(metrics, { token: opts.metricsToken }) : null;
  const sites: SiteSource | undefined = opts.sites ?? (opts.layouts ? layoutStoreAsSiteSource(opts.layouts) : undefined);
  if (!sites) throw new Error('createEdgeHandler needs `sites` (or legacy `layouts`)');
  const renderRevision = opts.renderRevision ?? `boot-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const rl = opts.rateLimit;
  const general = rl && rl.general !== false
    ? new TokenBucketLimiter({ capacity: 20, refillPerSecond: 10, ...rl.general, now: rl.now })
    : null;
  const askLimiter = rl && rl.tlsAsk !== false
    ? new TokenBucketLimiter({ capacity: 10, refillPerSecond: 1, ...rl.tlsAsk, now: rl.now })
    : null;

  /** Returns a 429 when the client is over its bucket, otherwise null. */
  const limited = (limiter: TokenBucketLimiter | null, req: Request, info?: EdgeRequestInfo): Response | null => {
    if (!limiter || !rl) return null;
    // Clients with no resolvable address share one bucket: fail closed, not open.
    const key = clientIp(req, info?.remoteAddress, rl) ?? 'unknown';
    const r = limiter.take(key);
    if (r.allowed) return null;
    return new Response('too many requests', {
      status: 429,
      headers: { ...TEXT, 'Retry-After': String(r.retryAfterSeconds) },
    });
  };

  const loadSite = async (storeId: string): Promise<{ manifest: SiteManifest; version?: PublishedVersion } | undefined> => {
    if (sites.getLiveVersion) return sites.getLiveVersion(storeId);
    const manifest = await sites.getLive(storeId);
    return manifest ? { manifest } : undefined;
  };

  const etagFor = (m: SiteManifest, version: PublishedVersion | undefined, path: string): string => {
    const h = createHash('sha256');
    h.update(renderRevision).update('\0').update(m.storeId).update('\0');
    // Without a version row, hash the manifest itself so any change moves the tag.
    h.update(version ? String(version.version) : JSON.stringify(m)).update('\0').update(path);
    // Weak: each response carries a fresh CSP nonce, so bodies differ byte-wise.
    return `W/"${h.digest('base64url').slice(0, 27)}"`;
  };

  const notModified = (req: Request, etag: string): boolean => {
    const inm = req.headers.get('if-none-match');
    if (!inm) return false;
    if (inm.trim() === '*') return true;
    const strip = (t: string) => t.trim().replace(/^W\//, '');
    const want = strip(etag);
    return inm.split(',').some((t) => strip(t) === want);
  };

  const handle = async (req: Request, info?: EdgeRequestInfo): Promise<Response> => {
    const url = new URL(req.url);

    if (url.pathname === '/__healthz') return new Response('ok', { status: 200, headers: TEXT });

    if (url.pathname === '/__metrics') {
      return (scrape ? scrape(req) : null) ?? new Response('not found', { status: 404, headers: TEXT });
    }

    if (url.pathname === '/__tls/ask') {
      const slow = limited(askLimiter, req, info);
      if (slow) return slow;
      const presented = req.headers.get('x-tls-ask-token') ?? url.searchParams.get('token') ?? '';
      if (!opts.tlsAskToken || !constantTimeEquals(presented, opts.tlsAskToken)) {
        return new Response('forbidden', { status: 403, headers: TEXT });
      }
      const d = normalizeHostHeader(url.searchParams.get('domain'));
      const cfg = d ? await opts.domains.get(d) : undefined;
      return mayIssueCertificate(cfg)
        ? new Response('ok', { status: 200, headers: TEXT })
        : new Response('not allowed', { status: 404, headers: TEXT });
    }

    const slow = limited(general, req, info);
    if (slow) return slow;

    const route = await router.route(hostOf(req), url.pathname, url.search);
    if (route.kind === 'redirect') {
      return new Response(null, { status: route.status, headers: { Location: route.location, 'Cache-Control': 'public, max-age=300' } });
    }
    if (route.kind === 'not_found') {
      notFound?.inc({ kind: 'unknown_host' });
      return new Response('Store not found', { status: 404, headers: TEXT });
    }
    const storeId = route.domain.storeId;

    const path = safeRequestPath(req);

    // Commerce owns its own methods (POST) and answers null for paths it does not know.
    if (path !== null && path.startsWith(COMMERCE_PREFIX)) {
      const res = opts.commerce ? await opts.commerce(req, { storeId, host: route.host }) : null;
      if (!res || res.status === 404) notFound?.inc({ kind: 'commerce' });
      return res ?? new Response(JSON.stringify({ error: 'not_found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return new Response('method not allowed', { status: 405, headers: { ...TEXT, Allow: 'GET, HEAD' } });
    }
    const head = req.method === 'HEAD';

    // Trailing slash: one canonical URL per page.
    if (path !== null && path.length > 1 && path.endsWith('/')) {
      const trimmed = path.replace(/\/+$/, '') || '/';
      return new Response(null, { status: 301, headers: { Location: `https://${route.host}${trimmed}${url.search}`, 'Cache-Control': 'public, max-age=300' } });
    }
    if (path === '/home') {
      return new Response(null, { status: 301, headers: { Location: `https://${route.host}/${url.search}`, 'Cache-Control': 'public, max-age=300' } });
    }

    const site = await loadSite(storeId);
    if (!site || site.manifest.storeId !== storeId) {
      notFound?.inc({ kind: 'unpublished' });
      return new Response('Store not published', { status: 404, headers: TEXT });
    }
    const { manifest, version } = site;
    const home = findPage(manifest, 'home');
    if (!home) {
      notFound?.inc({ kind: 'unpublished' });
      return new Response('Store not published', { status: 404, headers: TEXT });
    }
    const theme = home.themeConfig;

    const legalAvailable = async (): Promise<{ kinds: LegalKind[]; input?: EdgeLegalInput }> => {
      const kinds = enabledLegalPages(manifest);
      if (kinds.length === 0) return { kinds: [] };
      const input = opts.legalInput
        ? await opts.legalInput(manifest)
        : manifest.policies && manifest.contactEmail
          ? { storeName: manifest.storeName, policies: manifest.policies, contactEmail: manifest.contactEmail }
          : undefined;
      return input ? { kinds, input } : { kinds: [] };
    };

    const plain = (body: string, contentType: string, etagPath: string): Response => {
      const etag = etagFor(manifest, version, etagPath);
      const headers = { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=300', ETag: etag, 'X-Content-Type-Options': 'nosniff' };
      if (notModified(req, etag)) return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': headers['Cache-Control'] } });
      return new Response(head ? null : body, { status: 200, headers });
    };

    if (path === '/robots.txt') {
      return plain(`User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: https://${route.host}/sitemap.xml\n`, 'text/plain; charset=utf-8', path);
    }

    if (path === '/favicon.ico') {
      return manifest.faviconUrl
        ? new Response(null, { status: 302, headers: { Location: manifest.faviconUrl, 'Cache-Control': 'public, max-age=3600' } })
        : new Response(null, { status: 204, headers: { 'Cache-Control': 'public, max-age=3600' } });
    }

    if (path === '/sitemap.xml') {
      const base = `https://${route.host}`;
      const lastmod = version ? `<lastmod>${new Date(version.publishedAt).toISOString()}</lastmod>` : '';
      const locs = [
        `${base}/`,
        ...manifest.pages.filter((p) => p.slug !== 'home').map((p) => `${base}${pagePath(p.slug)}`),
        ...manifest.products.map((p) => `${base}${productPath(p.slug)}`),
        ...(await legalAvailable()).kinds.map((k) => `${base}${legalPath(k)}`),
      ];
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
        locs.map((l) => `  <url><loc>${xmlEscape(l)}</loc>${lastmod}</url>`).join('\n')
      }\n</urlset>\n`;
      return plain(xml, 'application/xml; charset=utf-8', path);
    }

    const rails = opts.enabledRails ?? { fiat: true, crypto: true };
    const compileOpts = {
      requestHost: route.host,
      nonce: generateCspNonce(),
      payments: { fiat: manifest.payments.fiat && rails.fiat, crypto: manifest.payments.crypto && rails.crypto },
    };
    const notFoundPage = (kind: string): Response => {
      notFound?.inc({ kind });
      const compiled = HtmlCompiler.compile(generateNotFoundPage(manifest), compileOpts);
      const headers = { ...compiled.headers, 'Cache-Control': NOT_FOUND_CACHE };
      return new Response(head ? null : compiled.html, { status: 404, headers });
    };

    // Buyer order page: only with a valid link token; anything else is the same 404.
    if (path !== null && path.startsWith('/order/')) {
      const orderId = path.slice('/order/'.length);
      if (!opts.orders || !opts.orderLinks || !ORDER_ID_RE.test(orderId) || !opts.orderLinks.verify(orderId, url.searchParams.get('t'))) {
        return notFoundPage('order');
      }
      const order = await opts.orders.getOrder(orderId, clock());
      if (!order || order.storeId !== storeId) return notFoundPage('order');
      const bookings = await opts.orders.getBookingsForOrder(orderId);
      const compiled = HtmlCompiler.compile(buildOrderPage(manifest, order, bookings), compileOpts);
      return new Response(head ? null : compiled.html, { status: 200, headers: { ...compiled.headers, ...ORDER_PAGE_HEADERS } });
    }

    // Resolve the page tree for this path; undefined = 404.
    let tree: PageLayoutTree | undefined;
    if (path === '/') {
      tree = home;
    } else if (path !== null) {
      const segs = path.slice(1).split('/');
      if (segs.length === 1 && SLUG.test(segs[0]!)) {
        tree = findPage(manifest, segs[0]!);
      } else if (segs.length === 2 && segs[0] === 'products' && SLUG.test(segs[1]!)) {
        const product = findProduct(manifest, segs[1]!);
        if (product) tree = generateProductPage(manifest, product, theme);
      } else if (segs.length === 2 && segs[0] === 'legal' && (LEGAL_KINDS as readonly string[]).includes(segs[1]!)) {
        const { kinds, input } = await legalAvailable();
        const kind = segs[1] as LegalKind;
        if (input && kinds.includes(kind)) tree = generateLegalPage(kind, { ...input, theme });
      }
    }

    if (!tree) return notFoundPage('page');

    const etag = etagFor(manifest, version, path!);
    if (notModified(req, etag)) {
      // No CSP here: the client keeps the cached body, whose nonce matches its cached CSP.
      return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': HTML_CACHE } });
    }
    const compiled = HtmlCompiler.compile(tree, compileOpts);
    const headers = { ...compiled.headers, 'Cache-Control': HTML_CACHE, ETag: etag };
    return new Response(head ? null : compiled.html, { status: 200, headers });
  };

  if (!metrics) return handle;
  return requestObserver<[EdgeRequestInfo?]>(metrics, logger, { route: (req) => edgeRouteLabel(req), prefix: 'yourwei_edge_http' })(handle);
}
