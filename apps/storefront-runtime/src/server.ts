/**
 * Production entry for the custom-domain edge.
 *
 *   bun run apps/storefront-runtime/src/server.ts
 *
 * Sits behind Caddy (see ../deploy/Caddyfile), which terminates TLS with
 * on-demand certificates and asks /__tls/ask before issuing one.
 *
 * Environment:
 *   PORT                          listen port (default 8080)
 *   HOST                          listen address (default 127.0.0.1: only the local proxy reaches it)
 *   YOURWEI_DB_PATH               shared SQLite file: domains + published sites (default ./data/yourwei.db,
 *                                 shared with studio + admin)
 *   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET          fiat rail; both required, else fiat checkout is disabled
 *   YOURWEI_RPC_URL, YOURWEI_CHAIN_ID, YOURWEI_ESCROW_ADDRESS, YOURWEI_NATIVE_USD_FEED
 *                                 crypto rail (the feed is the chain's Chainlink NATIVE/USD aggregator);
 *                                 all required, else crypto checkout is disabled
 *   YOURWEI_TLS_ASK_TOKEN         shared secret for /__tls/ask; >= 32 chars. Unset = ask endpoint answers 403
 *   YOURWEI_TRUST_PROXY           "1"/"true" to key rate limits on a forwarding header
 *   YOURWEI_CLIENT_IP_HEADER      header to trust (default x-forwarded-for; cf-connecting-ip behind Cloudflare)
 *   YOURWEI_TRUSTED_PROXY_HOPS    proxies that append to X-Forwarded-For (default 1)
 *   YOURWEI_RATE_LIMIT            "off" disables rate limiting
 *   YOURWEI_RATE_LIMIT_BURST / _RPS          storefront bucket (default 40 / 20)
 *   YOURWEI_TLS_ASK_BURST / _RPS             /__tls/ask bucket (default 10 / 1)
 *   YOURWEI_DOMAIN_CACHE_TTL_MS              positive cache TTL (default 30000)
 *   YOURWEI_DOMAIN_NEGATIVE_TTL_MS           unknown-host cache TTL (default 5000)
 *   EDGE_METRICS_TOKEN            bearer token for GET /__metrics; >= 32 chars. Unset = /__metrics answers 404
 *   YOURWEI_ORDER_LINK_SECRET     HMAC key for buyer order links (/order/<id>?t=...); >= 32 chars.
 *                                 Unset = no order page and no order link in redirects/emails
 *   NOTIFY_FROM                   From address written into enqueued emails (default
 *                                 'Yourwei <notifications@yourwei.store>'); the ops-worker drains the outbox
 *   LOG_LEVEL                     debug | info | warn | error (default info)
 */
import { CachedDomainStore, EdgeHostRouter, normalizeHostHeader, type DomainStore } from '@yourwei/domain-manager';
import { SqliteDomainStore } from '@yourwei/domain-manager/sqlite_domain_store';
import { createEdgeHandler, type EdgeRateLimitOptions } from './edge_handler';
import { SqlitePublishedSiteStore } from './site_store';
import { SqliteOrderStore, createCommerceRouter, createOrderPaidNotifier, type CommerceLogger } from './commerce/index';
import { ChainlinkFeedOracle } from '@yourwei/payment-rails';
import { createLogger, createMetrics, type Logger, type Metrics } from '@yourwei/observability';
import { TransportError, createNotifier, type NotifierService } from '@yourwei/notifications';
import { createOrderLinkSigner, type OrderLinkSigner } from './order_link';

const log = createLogger('edge');

export const DEFAULT_NOTIFY_FROM = 'Yourwei <notifications@yourwei.store>';

export interface ServerConfig {
  port: number;
  host: string;
  dbPath: string;
  commerce: CommerceEnv;
  tlsAskToken?: string;
  rateLimit?: EdgeRateLimitOptions;
  cacheTtlMs: number;
  negativeTtlMs: number;
  metricsToken?: string;
  orderLinkSecret?: string;
  notifyFrom: string;
}

export class ServerConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServerConfigError';
  }
}

type Env = Record<string, string | undefined>;

/** Payment-rail settings from the environment. A rail is null when any of its variables is absent. */
export interface CommerceEnv {
  stripe: { secretKey: string; webhookSecret: string } | null;
  crypto: { rpcUrl: string; chainId: number; escrowAddress: `0x${string}`; priceFeedAddress: `0x${string}` } | null;
}

function loadCommerceEnv(env: Env): CommerceEnv {
  const v = (k: string) => env[k]?.trim() || undefined;
  const sk = v('STRIPE_SECRET_KEY');
  const wh = v('STRIPE_WEBHOOK_SECRET');
  const rpc = v('YOURWEI_RPC_URL');
  const chain = v('YOURWEI_CHAIN_ID');
  const escrow = v('YOURWEI_ESCROW_ADDRESS');
  const feed = v('YOURWEI_NATIVE_USD_FEED');
  let crypto: CommerceEnv['crypto'] = null;
  if (rpc && chain && escrow && feed) {
    if (!/^https?:\/\//.test(rpc)) throw new ServerConfigError('YOURWEI_RPC_URL must be an http(s) URL');
    if (!/^\d+$/.test(chain) || Number(chain) <= 0) throw new ServerConfigError('YOURWEI_CHAIN_ID must be a positive integer');
    if (!/^0x[0-9a-fA-F]{40}$/.test(escrow)) throw new ServerConfigError('YOURWEI_ESCROW_ADDRESS must be a 0x-prefixed 20-byte address');
    if (!/^0x[0-9a-fA-F]{40}$/.test(feed)) throw new ServerConfigError('YOURWEI_NATIVE_USD_FEED must be a 0x-prefixed 20-byte address');
    crypto = { rpcUrl: rpc, chainId: Number(chain), escrowAddress: escrow as `0x${string}`, priceFeedAddress: feed as `0x${string}` };
  }
  return { stripe: sk && wh ? { secretKey: sk, webhookSecret: wh } : null, crypto };
}

/** One line per rail for the startup log, naming what is missing. */
export function describeCommerceEnv(c: CommerceEnv): string[] {
  return [
    c.stripe ? 'fiat rail: enabled (Stripe)' : 'fiat rail: DISABLED (set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET)',
    c.crypto ? `crypto rail: enabled (chain ${c.crypto.chainId}, escrow ${c.crypto.escrowAddress})`
      : 'crypto rail: DISABLED (set YOURWEI_RPC_URL, YOURWEI_CHAIN_ID, YOURWEI_ESCROW_ADDRESS and YOURWEI_NATIVE_USD_FEED)',
  ];
}

function int(env: Env, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) throw new ServerConfigError(`${key} must be an integer, got "${raw}"`);
  const n = Number(raw);
  if (n < min || n > max) throw new ServerConfigError(`${key} must be between ${min} and ${max}`);
  return n;
}

function num(env: Env, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new ServerConfigError(`${key} must be a positive number`);
  return n;
}

const truthy = (v: string | undefined) => v !== undefined && /^(1|true|yes|on)$/i.test(v.trim());

/** Pure: validates the environment. Throws ServerConfigError on bad input. */
export function loadServerConfig(env: Env = process.env): ServerConfig {
  const token = env.YOURWEI_TLS_ASK_TOKEN?.trim();
  if (token !== undefined && token !== '' && token.length < 32) {
    throw new ServerConfigError('YOURWEI_TLS_ASK_TOKEN must be at least 32 characters (try: openssl rand -hex 32)');
  }
  const metricsToken = env.EDGE_METRICS_TOKEN?.trim();
  if (metricsToken && metricsToken.length < 32) {
    throw new ServerConfigError('EDGE_METRICS_TOKEN must be at least 32 characters (try: openssl rand -hex 32)');
  }
  const orderLinkSecret = env.YOURWEI_ORDER_LINK_SECRET?.trim();
  if (orderLinkSecret && orderLinkSecret.length < 32) {
    throw new ServerConfigError('YOURWEI_ORDER_LINK_SECRET must be at least 32 characters (try: openssl rand -hex 32)');
  }
  const notifyFrom = env.NOTIFY_FROM?.trim() || DEFAULT_NOTIFY_FROM;
  if (/[\r\n]/.test(notifyFrom)) throw new ServerConfigError('NOTIFY_FROM must be a single line');
  const header = env.YOURWEI_CLIENT_IP_HEADER?.trim().toLowerCase();
  if (header && !/^[a-z0-9-]{1,64}$/.test(header)) throw new ServerConfigError('YOURWEI_CLIENT_IP_HEADER is not a valid header name');

  const rateLimit: EdgeRateLimitOptions | undefined = env.YOURWEI_RATE_LIMIT?.trim().toLowerCase() === 'off'
    ? undefined
    : {
        trustProxy: truthy(env.YOURWEI_TRUST_PROXY),
        clientIpHeader: header || 'x-forwarded-for',
        trustedProxyHops: int(env, 'YOURWEI_TRUSTED_PROXY_HOPS', 1, 1, 10),
        general: { capacity: num(env, 'YOURWEI_RATE_LIMIT_BURST', 40), refillPerSecond: num(env, 'YOURWEI_RATE_LIMIT_RPS', 20) },
        tlsAsk: { capacity: num(env, 'YOURWEI_TLS_ASK_BURST', 10), refillPerSecond: num(env, 'YOURWEI_TLS_ASK_RPS', 1) },
      };

  return {
    port: int(env, 'PORT', 8080, 0, 65535), // 0 = ephemeral (tests)
    host: env.HOST?.trim() || '127.0.0.1',
    dbPath: env.YOURWEI_DB_PATH?.trim() || './data/yourwei.db',
    commerce: loadCommerceEnv(env),
    ...(token ? { tlsAskToken: token } : {}),
    ...(rateLimit ? { rateLimit } : {}),
    cacheTtlMs: int(env, 'YOURWEI_DOMAIN_CACHE_TTL_MS', 30_000, 0, 3_600_000),
    negativeTtlMs: int(env, 'YOURWEI_DOMAIN_NEGATIVE_TTL_MS', 5_000, 0, 600_000),
    ...(metricsToken ? { metricsToken } : {}),
    ...(orderLinkSecret ? { orderLinkSecret } : {}),
    notifyFrom,
  };
}

type CommerceRouter = ReturnType<typeof createCommerceRouter>;

/**
 * Builds the commerce mount. Stripe needs absolute return URLs, and one edge
 * serves many hosts, so a router is built per canonical host (the edge only
 * calls this for routed, active domains) and kept in a small LRU.
 */
export interface CommerceDeps {
  sites: SqlitePublishedSiteStore;
  orders: SqliteOrderStore;
  domains: DomainStore;
  metrics: Metrics;
  logger: Logger;
  notifier?: Pick<NotifierService, 'enqueue'>;
  orderLinks?: OrderLinkSigner;
}

function buildCommerce(cfg: ServerConfig, deps: CommerceDeps) {
  const c = cfg.commerce;
  const { sites, orders } = deps;
  const oracle = c.crypto ? ChainlinkFeedOracle.fromRpc(c.crypto.chainId, c.crypto.rpcUrl, c.crypto.priceFeedAddress) : undefined;
  const commerceLog = deps.logger.child({ component: 'commerce' });
  const log: CommerceLogger = (level, msg, data) => commerceLog[level](msg, data);
  const hostRouter = new EdgeHostRouter(deps.domains);
  const resolveStoreHost = async (storeId: string, host: string): Promise<string | null> => {
    const r = await hostRouter.route(host, '/', '');
    return r.kind === 'serve' && r.domain.storeId === storeId ? r.host : null;
  };
  const onOrderPaid = deps.notifier
    ? createOrderPaidNotifier({
        notifier: deps.notifier,
        catalog: sites,
        ...(deps.orderLinks ? { orderPath: deps.orderLinks.path } : {}),
        metrics: deps.metrics,
        logger: deps.logger.child({ component: 'order-notify' }),
      })
    : undefined;
  const successUrl = (host: string) => (orderId: string) => {
    const base = `https://${host}/?checkout=success&order=${encodeURIComponent(orderId)}`;
    return deps.orderLinks ? `${base}&t=${encodeURIComponent(deps.orderLinks.issue(orderId))}` : base;
  };
  const routers = new Map<string, CommerceRouter>();
  const routerFor = (host: string): CommerceRouter => {
    let r = routers.get(host);
    if (r) {
      routers.delete(host);
      routers.set(host, r);
      return r;
    }
    r = createCommerceRouter({
      catalog: sites,
      orders,
      ...(c.stripe ? {
        stripe: {
          secretKey: c.stripe.secretKey,
          webhookSecret: c.stripe.webhookSecret,
          successUrl: successUrl(host),
          cancelUrl: `https://${host}/?checkout=cancelled`,
        },
      } : {}),
      ...(c.crypto && oracle ? {
        crypto: { rpcUrl: c.crypto.rpcUrl, chainId: c.crypto.chainId, escrowAddress: c.crypto.escrowAddress, priceOracle: oracle },
      } : {}),
      log,
      metrics: deps.metrics,
      resolveStoreHost,
      ...(onOrderPaid ? { onOrderPaid } : {}),
    });
    routers.set(host, r);
    while (routers.size > 1_000) routers.delete(routers.keys().next().value as string);
    return r;
  };
  return (req: Request, ctx: { storeId: string; host?: string }) => {
    const host = ctx.host ?? normalizeHostHeader(req.headers.get('host') ?? new URL(req.url).host) ?? 'invalid.invalid';
    return routerFor(host)(req, ctx);
  };
}

export interface RunningServer {
  url: URL;
  metrics: Metrics;
  stop(): Promise<void>;
}

/** The edge never sends mail itself: it only enqueues, and the ops-worker drains. */
const enqueueOnlyTransport = {
  name: 'edge-enqueue-only',
  async send(): Promise<{ providerId?: string }> {
    throw new TransportError('the edge only enqueues; the ops-worker drains the outbox', true);
  },
};

export function startServer(cfg: ServerConfig, opts: { logger?: Logger } = {}): RunningServer {
  const logger = opts.logger ?? log;
  const metrics = createMetrics();
  const cacheLookups = metrics.counter('yourwei_site_manifest_cache_total', 'Live-manifest lookups by publish-version cache result.', ['result']);
  // Domain store first: it owns PRAGMA user_version on the shared file.
  const sqlite = new SqliteDomainStore(cfg.dbPath);
  let sites: SqlitePublishedSiteStore;
  let orders: SqliteOrderStore;
  let notifier: NotifierService | undefined;
  try {
    sites = new SqlitePublishedSiteStore(cfg.dbPath, { onCacheLookup: (hit) => cacheLookups.inc({ result: hit ? 'hit' : 'miss' }) });
  } catch (e) {
    sqlite.close();
    throw e;
  }
  try {
    orders = new SqliteOrderStore(cfg.dbPath);
  } catch (e) {
    sites.close();
    sqlite.close();
    throw e;
  }
  try {
    notifier = createNotifier({ transport: enqueueOnlyTransport, outboxPath: cfg.dbPath, from: cfg.notifyFrom });
  } catch (e) {
    // Payments must keep working without the outbox; the alert is the missing enqueue metric.
    logger.error('notification outbox unavailable; order emails disabled', { error: e instanceof Error ? e.message : 'unknown' });
    notifier = undefined;
  }
  const orderLinks = cfg.orderLinkSecret ? createOrderLinkSigner({ secret: cfg.orderLinkSecret }) : undefined;
  const domains = new CachedDomainStore(sqlite, { ttlMs: cfg.cacheTtlMs, negativeTtlMs: cfg.negativeTtlMs });
  const handler = createEdgeHandler({
    domains,
    sites,
    commerce: buildCommerce(cfg, { sites, orders, domains, metrics, logger, ...(notifier ? { notifier } : {}), ...(orderLinks ? { orderLinks } : {}) }),
    enabledRails: { fiat: cfg.commerce.stripe !== null, crypto: cfg.commerce.crypto !== null },
    ...(cfg.tlsAskToken ? { tlsAskToken: cfg.tlsAskToken } : {}),
    ...(cfg.rateLimit ? { rateLimit: cfg.rateLimit } : {}),
    metrics,
    logger,
    ...(cfg.metricsToken ? { metricsToken: cfg.metricsToken } : {}),
    ...(orderLinks ? { orders, orderLinks } : {}),
  });

  const server = Bun.serve({
    port: cfg.port,
    hostname: cfg.host,
    async fetch(req, srv) {
      try {
        return await handler(req, { remoteAddress: srv.requestIP(req)?.address });
      } catch (e) {
        logger.error('unhandled error', { error: e });
        return new Response('internal error', { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
      }
    },
  });

  return {
    url: server.url,
    metrics,
    async stop() {
      await server.stop(true);
      notifier?.close();
      orders.close();
      sites.close();
      sqlite.close();
    },
  };
}

if (import.meta.main) {
  let cfg: ServerConfig;
  try {
    cfg = loadServerConfig();
  } catch (e) {
    log.error('invalid configuration', { error: e instanceof Error ? e.message : String(e) });
    process.exit(1);
  }
  const running = startServer(cfg);
  log.info('listening', {
    url: String(running.url),
    db: cfg.dbPath,
    tlsAsk: cfg.tlsAskToken ? 'enabled' : 'disabled',
    rateLimit: cfg.rateLimit ? (cfg.rateLimit.trustProxy ? `on (${cfg.rateLimit.clientIpHeader})` : 'on (socket ip)') : 'off',
    metricsEndpoint: cfg.metricsToken ? 'enabled' : 'disabled (set EDGE_METRICS_TOKEN)',
    orderLinks: cfg.orderLinkSecret ? 'enabled' : 'disabled (set YOURWEI_ORDER_LINK_SECRET)',
  });
  for (const line of describeCommerceEnv(cfg.commerce)) log.info(line);
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    running.stop().then(
      () => process.exit(0),
      (e) => { log.error('shutdown failed', { error: e }); process.exit(1); }
    );
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
