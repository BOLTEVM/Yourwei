/**
 * Builder Studio entry: `bun run src/server.ts` (PORT defaults to 3021).
 *
 * Required env (the server refuses to start without them):
 *   YOURWEI_AUTH_COOKIE_SECRET    >= 32 bytes; HMAC key for the wallet session cookie
 *   YOURWEI_AUTH_DOMAINS          comma list of SIWE domains (host[:port]) the studio is served on
 *   YOURWEI_AUTH_CHAIN_IDS        comma list of chain ids wallets may sign in with
 *   YOURWEI_DOMAIN_TOKEN_SECRET   >= 32 chars; keys the DNS ownership tokens, must match the admin/edge secret
 *   YOURWEI_INGRESS_IPV4          comma-separated public IPv4 edge addresses for apex A records
 * Optional env:
 *   HOST (default 127.0.0.1), PORT (default 3021)
 *   YOURWEI_DB_PATH               shared SQLite file: domains, drafts, published sites, media (default ./data/yourwei.db)
 *   YOURWEI_AUTH_DB_PATH          dedicated auth SQLite file (default ./data/yourwei-auth.db); must differ from YOURWEI_DB_PATH
 *   YOURWEI_AUTH_URI_ORIGINS      origins allowed as SIWE URI and for same-origin checks (default https://<each auth domain>)
 *   YOURWEI_AUTH_COOKIE_DOMAIN    share the session cookie across subdomains (default: host-only __Host- cookie)
 *   YOURWEI_CNAME_TARGET          default cname.yourwei.store
 *   CDN_BASE_URL                  public media base (default https://cdn.yourwei.store)
 *   S3_BUCKET (+ S3_* credentials) or MEDIA_DIR (default ./data/media): media blob storage
 *   YOURWEI_METRICS_TOKEN         >= 16 chars enables GET /__metrics (Bearer)
 *   LOG_LEVEL                     debug | info | warn | error
 *   PRIVY_APP_ID, PRIVY_APP_SECRET  enable "Continue with email" onboarding (both or neither; the secret
 *                                 stays server-side and is used to confirm the user's linked wallet)
 *   PRIVY_VERIFICATION_KEY        optional PEM public key from the Privy dashboard (else fetched once)
 *   PRIVY_CLIENT_ID               optional Privy app client id passed to the browser SDK
 */
import { resolve } from 'node:path';
import { authOptionsFromEnv, createSqliteAuthService, privyFromEnv, type RequestIpSource, type SqliteAuthService } from '@yourwei/auth';
import { edgeConfigFromEnv as sharedEdgeConfigFromEnv, type EdgeConfig } from '@yourwei/domain-manager';
import { SqliteDomainStore } from '@yourwei/domain-manager/sqlite_domain_store';
import { DEFAULT_CDN_BASE_URL, MAX_UPLOAD_BYTES, createMediaService, storageFromEnv, type SqliteMediaService } from '@yourwei/media';
import { createLogger, createMetrics, metricsRoute, type Logger, type Metrics } from '@yourwei/observability';
import { SqlitePublishedSiteStore } from '@yourwei/storefront-runtime';
import { SqliteDraftStore } from './studio/draft_store.js';
import { MAX_DRAFT_BODY_BYTES } from './studio/http.js';
import { createStudioServer, type FetchHandler } from './studio/server.js';

export const DEFAULT_DB_PATH = './data/yourwei.db';
export const DEFAULT_AUTH_DB_PATH = './data/yourwei-auth.db';

export function edgeConfigFromEnv(env: Record<string, string | undefined> = process.env): EdgeConfig {
  return sharedEdgeConfigFromEnv(env);
}

export interface StudioRuntime {
  fetch: FetchHandler;
  auth: SqliteAuthService;
  domainStore: SqliteDomainStore;
  drafts: SqliteDraftStore;
  sites: SqlitePublishedSiteStore;
  media: SqliteMediaService;
  metrics: Metrics;
  logger: Logger;
  close(): void;
}

function list(v: string | undefined): string[] {
  return (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

/** Checks every required setting up front and reports all problems at once. */
export function checkStudioEnv(env: Record<string, string | undefined>): string[] {
  const problems: string[] = [];
  if ((env.YOURWEI_AUTH_COOKIE_SECRET ?? '').length < 32) problems.push('YOURWEI_AUTH_COOKIE_SECRET must be a random string of at least 32 characters');
  if (list(env.YOURWEI_AUTH_DOMAINS).length === 0) problems.push('YOURWEI_AUTH_DOMAINS must list the host[:port] the studio is served on (comma-separated)');
  const chains = list(env.YOURWEI_AUTH_CHAIN_IDS);
  if (chains.length === 0 || chains.some((c) => !/^[1-9][0-9]{0,15}$/.test(c))) problems.push('YOURWEI_AUTH_CHAIN_IDS must list positive integer chain ids (comma-separated)');
  if ((env.YOURWEI_DOMAIN_TOKEN_SECRET ?? '').length < 32) problems.push('YOURWEI_DOMAIN_TOKEN_SECRET must be set to a random string of at least 32 characters');
  if (!env.YOURWEI_INGRESS_IPV4?.trim()) problems.push('YOURWEI_INGRESS_IPV4 must list the public IPv4 addresses of your edge (comma-separated)');
  const db = env.YOURWEI_DB_PATH || DEFAULT_DB_PATH;
  const authDb = env.YOURWEI_AUTH_DB_PATH || DEFAULT_AUTH_DB_PATH;
  if (db !== ':memory:' && authDb !== ':memory:' && resolve(db) === resolve(authDb)) {
    problems.push('YOURWEI_AUTH_DB_PATH must be a different file from YOURWEI_DB_PATH (auth owns its own schema)');
  }
  if (env.YOURWEI_STUDIO_TOKEN) problems.push('YOURWEI_STUDIO_TOKEN is no longer used: the studio signs merchants in with their wallets. Remove it.');
  if (env.YOURWEI_METRICS_TOKEN !== undefined && env.YOURWEI_METRICS_TOKEN.length < 16) problems.push('YOURWEI_METRICS_TOKEN must be at least 16 characters when set');
  return problems;
}

/** Builds the whole studio from env. Throws one Error listing every problem. */
export function studioHandlerFromEnv(env: Record<string, string | undefined> = process.env, opts: { logger?: Logger } = {}): StudioRuntime {
  const problems = checkStudioEnv(env);
  if (problems.length > 0) throw new Error(problems.join('\n'));

  const edge = edgeConfigFromEnv(env);
  const dbPath = env.YOURWEI_DB_PATH || DEFAULT_DB_PATH;
  const authOpts = { ...authOptionsFromEnv(env), dbPath: env.YOURWEI_AUTH_DB_PATH || DEFAULT_AUTH_DB_PATH };
  const logger = opts.logger ?? createLogger('factory-portal.studio', { env });
  const metrics = createMetrics();
  const cdnBaseUrl = env.CDN_BASE_URL || DEFAULT_CDN_BASE_URL;

  const opened: Array<{ close(): void }> = [];
  try {
    const domainStore = new SqliteDomainStore(dbPath);
    opened.push(domainStore);
    const drafts = new SqliteDraftStore(dbPath);
    opened.push(drafts);
    const sites = new SqlitePublishedSiteStore(dbPath);
    opened.push(sites);
    const media = createMediaService({ db: dbPath, storage: storageFromEnv(env), cdnBaseUrl });
    opened.push(media);
    const auth = createSqliteAuthService(authOpts);
    opened.push(auth);

    const studio = createStudioServer({
      auth,
      drafts,
      sites,
      media,
      edge,
      domainStore,
      mediaOrigins: [new URL(cdnBaseUrl).origin],
      authRoutes: { privy: privyFromEnv(env) },
      logger,
      metrics,
    });
    const scrape = env.YOURWEI_METRICS_TOKEN ? metricsRoute(metrics, { token: env.YOURWEI_METRICS_TOKEN }) : null;
    const fetch: FetchHandler = async (req, server) => (scrape?.(req) ?? studio(req, server));
    return {
      fetch,
      auth,
      domainStore,
      drafts,
      sites,
      media,
      metrics,
      logger,
      close() {
        for (const o of opened.reverse()) o.close();
      },
    };
  } catch (e) {
    for (const o of opened.reverse()) o.close();
    throw e;
  }
}

if (import.meta.main) {
  const log = createLogger('factory-portal.studio');
  const port = Number(process.env.PORT ?? 3021);
  const hostname = process.env.HOST ?? '127.0.0.1';
  let built: StudioRuntime;
  try {
    built = studioHandlerFromEnv(process.env, { logger: log });
  } catch (e) {
    log.error('refusing to start', { problems: (e instanceof Error ? e.message : String(e)).split('\n') });
    process.exit(1);
  }
  const server = Bun.serve({
    port,
    hostname,
    // Media uploads are the largest bodies; each route enforces its own cap below this.
    maxRequestBodySize: Math.max(MAX_UPLOAD_BYTES + 64 * 1024, MAX_DRAFT_BODY_BYTES),
    fetch: (req, srv) => built.fetch(req, srv as unknown as RequestIpSource),
  });
  const shutdown = () => {
    server.stop();
    built.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  log.info('builder studio listening', { url: `http://${server.hostname}:${server.port}/` });
}
