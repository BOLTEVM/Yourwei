/**
 * Platform operator console: `bun run src/server.ts` (PORT defaults to 3022).
 * This is the operator console, not the merchant studio. Operators sign in with
 * an allowlisted wallet (SIWE through @yourwei/auth, its own auth database).
 *
 * Required env:
 *   YOURWEI_ADMIN_ADDRESSES       comma list of operator wallet addresses (lowercase or valid EIP-55);
 *                                 the server refuses to start if it is empty or any entry is invalid
 *   YOURWEI_AUTH_COOKIE_SECRET    >= 32 bytes, HMAC key for the session cookie (use a value
 *                                 different from the studio's)
 *   YOURWEI_DOMAIN_TOKEN_SECRET   >= 32 chars, same secret the studio/edge use for DNS tokens
 *   YOURWEI_INGRESS_IPV4          comma-separated public IPv4 edge addresses for apex A records
 * Optional env:
 *   YOURWEI_ADMIN_TOKEN           break-glass bearer for automation only; when set it must be >= 32
 *                                 chars. Every use is logged at warn level ("break-glass admin token used").
 *   YOURWEI_AUTH_DB_PATH          admin auth SQLite (default ./data/yourwei-admin-auth.db). Must not be
 *                                 the studio's auth DB or YOURWEI_DB_PATH.
 *   YOURWEI_AUTH_DOMAINS          SIWE domains accepted (default admin.yourwei.store). For local dev use
 *                                 e.g. 127.0.0.1:3022 together with YOURWEI_AUTH_URI_ORIGINS.
 *   YOURWEI_AUTH_URI_ORIGINS      origins allowed as the SIWE URI and on state-changing requests
 *                                 (default https://<each domain>), e.g. http://127.0.0.1:3022
 *   YOURWEI_AUTH_CHAIN_IDS        chain ids a sign-in message may name (default 1)
 *   (YOURWEI_AUTH_COOKIE_DOMAIN is ignored: the operator cookie is always host-only __Host-.)
 *   YOURWEI_DB_PATH               shared SQLite: domains + notification_outbox (default ./data/yourwei.db)
 *   YOURWEI_CNAME_TARGET          default cname.yourwei.store
 *   YOURWEI_OPS_URL               ops-worker base URL, e.g. http://127.0.0.1:3024 (Ops tab; unset = not configured)
 *   OPS_METRICS_TOKEN             bearer for the ops-worker's /__metrics (read server-side only)
 *   HOST (default 127.0.0.1), PORT (default 3022), LOG_LEVEL (default info)
 */
import { resolve } from 'node:path';
import { authOptionsFromEnv, createSqliteAuthService, type SqliteAuthService } from '@yourwei/auth';
import { edgeConfigFromEnv, type EdgeConfig } from '@yourwei/domain-manager';
import { SqliteDomainStore } from '@yourwei/domain-manager/sqlite_domain_store';
import { SqliteOutbox } from '@yourwei/notifications';
import { createLogger, createMetrics, type Logger } from '@yourwei/observability';
import { createAdminServer, type AdminFetchHandler } from './admin_server.js';
import { MAX_JSON_BODY_BYTES } from './domains/http.js';
import { parseOperatorAllowlist, validateBreakGlassToken } from './operator_auth.js';
import { createOpsStatusSource, parseOpsUrl } from './ops_status.js';

export const DEFAULT_DB_PATH = './data/yourwei.db';
export const DEFAULT_ADMIN_AUTH_DB_PATH = './data/yourwei-admin-auth.db';
export const DEFAULT_ADMIN_AUTH_DOMAIN = 'admin.yourwei.store';

export interface BuiltAdmin {
  fetch: AdminFetchHandler;
  store: SqliteDomainStore;
  outbox: SqliteOutbox;
  auth: SqliteAuthService;
  operators: readonly string[];
  close(): void;
}

/**
 * Builds the handler from env. Allowlist, token and URL checks run before any
 * database is opened, so a misconfigured deploy fails fast without side effects.
 */
export function adminHandlerFromEnv(
  env: Record<string, string | undefined> = process.env,
  deps: { logger?: Logger; fetch?: (input: string, init?: RequestInit) => Promise<Response> } = {},
): BuiltAdmin {
  const operators = parseOperatorAllowlist(env.YOURWEI_ADMIN_ADDRESSES);
  const breakGlassToken = validateBreakGlassToken(env.YOURWEI_ADMIN_TOKEN);
  const opsUrl = parseOpsUrl(env.YOURWEI_OPS_URL);
  const opsToken = env.OPS_METRICS_TOKEN || undefined;
  if (opsToken !== undefined && opsToken.length < 16) throw new Error('OPS_METRICS_TOKEN must be at least 16 characters');
  const edge: EdgeConfig = edgeConfigFromEnv(env);

  const dbPath = env.YOURWEI_DB_PATH || DEFAULT_DB_PATH;
  const authEnv = {
    ...env,
    YOURWEI_AUTH_DB_PATH: env.YOURWEI_AUTH_DB_PATH || DEFAULT_ADMIN_AUTH_DB_PATH,
    YOURWEI_AUTH_DOMAINS: env.YOURWEI_AUTH_DOMAINS || DEFAULT_ADMIN_AUTH_DOMAIN,
    YOURWEI_AUTH_CHAIN_IDS: env.YOURWEI_AUTH_CHAIN_IDS || '1',
    YOURWEI_AUTH_COOKIE_DOMAIN: undefined,
  };
  const authOpts = authOptionsFromEnv(authEnv);
  if (authOpts.dbPath !== ':memory:' && resolve(authOpts.dbPath) === resolve(dbPath)) {
    throw new Error('YOURWEI_AUTH_DB_PATH must be a dedicated file, not YOURWEI_DB_PATH');
  }
  const logger = deps.logger ?? createLogger('admin-dashboard', { env });

  const auth = createSqliteAuthService(authOpts);
  let store: SqliteDomainStore | undefined;
  let outbox: SqliteOutbox | undefined;
  try {
    store = new SqliteDomainStore(dbPath);
    outbox = new SqliteOutbox(dbPath);
    const fetch = createAdminServer({
      auth,
      operators,
      breakGlassToken,
      edge,
      store,
      outbox,
      ops: createOpsStatusSource({ baseUrl: opsUrl, metricsToken: opsToken, fetch: deps.fetch }),
      logger,
      metrics: createMetrics(),
    });
    const s = store;
    const o = outbox;
    return {
      fetch,
      store: s,
      outbox: o,
      auth,
      operators,
      close() {
        o.close();
        s.close();
        auth.close();
      },
    };
  } catch (e) {
    outbox?.close();
    store?.close();
    auth.close();
    throw e;
  }
}

if (import.meta.main) {
  const logger = createLogger('admin-dashboard');
  const port = Number(process.env.PORT ?? 3022);
  const hostname = process.env.HOST ?? '127.0.0.1';
  let built: BuiltAdmin;
  try {
    built = adminHandlerFromEnv(process.env, { logger });
  } catch (e) {
    logger.error('refusing to start', { error: e instanceof Error ? e.message : String(e) });
    process.exit(1);
  }
  const server = Bun.serve({
    port,
    hostname,
    fetch: (req, srv) => built.fetch(req, srv),
    maxRequestBodySize: MAX_JSON_BODY_BYTES,
  });
  const shutdown = () => {
    server.stop();
    built.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  logger.info('admin dashboard listening', {
    url: `http://${server.hostname}:${server.port}/`,
    operators: built.operators.length,
    authDomains: built.auth.allowedDomains,
    breakGlass: Boolean(process.env.YOURWEI_ADMIN_TOKEN),
  });
}
