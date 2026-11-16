/**
 * Local development environment for the whole Yourwei stack.
 *
 * Secrets are random per machine, generated once into data/dev/dev-secrets.json
 * (git-ignored data dir). Nothing here is used in production. Every value can be
 * overridden by exporting the variable before starting a server.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

export const ROOT = resolve(import.meta.dir, '..', '..');
export const DEV_DIR = join(ROOT, 'data', 'dev');

export const PORTS = { edge: 3120, studio: 3121, admin: 3122, cdn: 3123, ops: 3124 } as const;

/** Store served by the local edge at http://shop.localhost:3120 (Chromium resolves *.localhost to 127.0.0.1). */
export const DEV_STORE_ID = 'store_dev_kiln';
export const DEV_STORE_HOST = 'shop.localhost';

/** Platform operator and demo-store owner for this deployment: boltevm.eth. */
export const OPERATOR_ADDRESS = '0xf0198A8EAAF8D9C9527D628aFA0beAbE674169A5';

interface Secrets {
  domainToken: string;
  studioCookie: string;
  adminCookie: string;
  tlsAsk: string;
  orderLink: string;
  metrics: string;
  adminBreakGlass: string;
}

function loadSecrets(): Secrets {
  mkdirSync(DEV_DIR, { recursive: true });
  const file = join(DEV_DIR, 'dev-secrets.json');
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as Secrets;
  const r = () => randomBytes(32).toString('base64url');
  const s: Secrets = {
    domainToken: r(), studioCookie: r(), adminCookie: r(), tlsAsk: r(), orderLink: r(), metrics: r(), adminBreakGlass: r(),
  };
  writeFileSync(file, JSON.stringify(s, null, 2), { mode: 0o600 });
  return s;
}

export type App = keyof typeof PORTS;

/** Optional Privy credentials (email onboarding) from data/dev/privy.env: KEY=value lines. */
function loadPrivyEnv(): Record<string, string> {
  const file = join(DEV_DIR, 'privy.env');
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(PRIVY_[A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

export function devEnv(app: App): Record<string, string> {
  const s = loadSecrets();
  const shared: Record<string, string> = {
    HOST: '127.0.0.1',
    LOG_LEVEL: 'info',
    YOURWEI_DB_PATH: join(DEV_DIR, 'yourwei.db'),
    YOURWEI_DOMAIN_TOKEN_SECRET: s.domainToken,
    // Documentation-range address: DNS instructions shown locally are illustrative only.
    YOURWEI_INGRESS_IPV4: '203.0.113.10',
    MEDIA_DIR: join(DEV_DIR, 'media'),
    CDN_BASE_URL: 'https://cdn.yourwei.store',
  };
  const perApp: Record<App, Record<string, string>> = {
    edge: {
      PORT: String(PORTS.edge),
      YOURWEI_TLS_ASK_TOKEN: s.tlsAsk,
      YOURWEI_ORDER_LINK_SECRET: s.orderLink,
      EDGE_METRICS_TOKEN: s.metrics,
    },
    studio: {
      PORT: String(PORTS.studio),
      YOURWEI_AUTH_DB_PATH: join(DEV_DIR, 'studio-auth.db'),
      YOURWEI_AUTH_COOKIE_SECRET: s.studioCookie,
      // http://localhost is a secure context, so the __Host- session cookie works without TLS.
      YOURWEI_AUTH_DOMAINS: `localhost:${PORTS.studio}`,
      YOURWEI_AUTH_URI_ORIGINS: `http://localhost:${PORTS.studio}`,
      YOURWEI_AUTH_CHAIN_IDS: '1,8453,11155111,84532,31337',
      ...loadPrivyEnv(),
    },
    admin: {
      PORT: String(PORTS.admin),
      YOURWEI_AUTH_DB_PATH: join(DEV_DIR, 'admin-auth.db'),
      YOURWEI_AUTH_COOKIE_SECRET: s.adminCookie,
      YOURWEI_AUTH_DOMAINS: `localhost:${PORTS.admin}`,
      YOURWEI_AUTH_URI_ORIGINS: `http://localhost:${PORTS.admin}`,
      YOURWEI_AUTH_CHAIN_IDS: '1,8453,11155111,84532,31337',
      // Operator allowlist: boltevm.eth. Export YOURWEI_ADMIN_ADDRESSES to override.
      YOURWEI_ADMIN_ADDRESSES: process.env.YOURWEI_ADMIN_ADDRESSES ?? OPERATOR_ADDRESS,
      YOURWEI_ADMIN_TOKEN: s.adminBreakGlass,
      YOURWEI_OPS_URL: `http://127.0.0.1:${PORTS.ops}`,
      OPS_METRICS_TOKEN: s.metrics,
    },
    cdn: { PORT: String(PORTS.cdn) },
    ops: {
      OPS_PORT: String(PORTS.ops),
      OPS_HOST: '127.0.0.1',
      OPS_METRICS_TOKEN: s.metrics,
      NOTIFY_TRANSPORT: 'console',
      NOTIFY_FROM: 'Yourwei Dev <dev@yourwei.store>',
      YOURWEI_BACKUP_DIR: join(DEV_DIR, 'backups'),
      YOURWEI_CONTACTS_FILE: join(DEV_DIR, 'contacts.json'),
      // DNS re-checks and certificate renewal hit the internet; off locally.
      OPS_DISABLED_JOBS: 'recheckDomains,renewCertificates',
    },
  };
  return { ...shared, ...perApp[app] };
}

export const ENTRY: Record<App, string> = {
  edge: 'apps/storefront-runtime/src/server.ts',
  studio: 'apps/factory-portal/src/server.ts',
  admin: 'apps/admin-dashboard/src/server.ts',
  cdn: 'apps/media-cdn/src/server.ts',
  ops: 'apps/ops-worker/src/server.ts',
};
