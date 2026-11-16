import { createHmac, timingSafeEqual } from 'node:crypto';
import type { DnsRecordInstruction, EdgeConfig } from './types.js';
import { isApexDomain, normalizeDomain } from './domain_name.js';

/** Official platform domain. Platform hosts (cname., cdn., edge.) live under it. */
export const PLATFORM_DOMAIN = 'yourwei.store';

/**
 * Defaults shared by every entry point. `ingressIPv4` is deliberately empty:
 * apex domains must point at addresses the operator actually runs, so it has
 * to be configured (YOURWEI_INGRESS_IPV4) and `assertEdgeConfig` refuses an
 * empty list. The old defaults were GitHub Pages addresses, which would have
 * sent merchants' traffic to a third party.
 */
export const DEFAULT_EDGE_CONFIG: Omit<EdgeConfig, 'tokenSecret'> = {
  ingressIPv4: [],
  cnameTarget: `cname.${PLATFORM_DOMAIN}`,
  challengeLabel: '_yourwei-verify',
  // The official domain, plus earlier names kept reserved so nobody can
  // connect a lookalike storefront under them.
  reservedSuffixes: [PLATFORM_DOMAIN, 'yourwei.shop', 'yourwei.network'],
};

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** True for addresses no public ingress can use (private, loopback, link-local, CGNAT, multicast, reserved). */
export function isNonPublicIPv4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

export function assertEdgeConfig(cfg: EdgeConfig): void {
  if (!cfg.tokenSecret || cfg.tokenSecret.length < 32) {
    throw new Error('EdgeConfig.tokenSecret must be at least 32 characters');
  }
  if (cfg.ingressIPv4.length === 0) {
    throw new Error('EdgeConfig.ingressIPv4 must not be empty (set YOURWEI_INGRESS_IPV4 to your edge addresses)');
  }
  for (const ip of cfg.ingressIPv4) {
    if (!IPV4_RE.test(ip)) throw new Error(`EdgeConfig.ingressIPv4 contains an invalid address: ${ip}`);
    if (isNonPublicIPv4(ip)) throw new Error(`EdgeConfig.ingressIPv4 contains a non-public address: ${ip}`);
  }
  normalizeDomain(cfg.cnameTarget);
}

/**
 * The single place edge settings are read from the environment. Used by the
 * edge server, Builder Studio, admin dashboard and CLI so all of them hand
 * merchants identical DNS instructions.
 *
 *   YOURWEI_DOMAIN_TOKEN_SECRET  >= 32 chars (required)
 *   YOURWEI_INGRESS_IPV4         comma-separated public IPv4 edge addresses (required)
 *   YOURWEI_CNAME_TARGET         default cname.yourwei.store
 */
export function edgeConfigFromEnv(env: Record<string, string | undefined>): EdgeConfig {
  if ((env.YOURWEI_DOMAIN_TOKEN_SECRET ?? '').length < 32) {
    throw new Error('YOURWEI_DOMAIN_TOKEN_SECRET must be set to a random string of at least 32 characters');
  }
  if (!env.YOURWEI_INGRESS_IPV4?.trim()) {
    throw new Error('YOURWEI_INGRESS_IPV4 must list the public IPv4 addresses of your edge (comma-separated)');
  }
  const edge: EdgeConfig = {
    ...DEFAULT_EDGE_CONFIG,
    tokenSecret: env.YOURWEI_DOMAIN_TOKEN_SECRET ?? '',
    ingressIPv4: (env.YOURWEI_INGRESS_IPV4 ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    cnameTarget: env.YOURWEI_CNAME_TARGET?.trim() || DEFAULT_EDGE_CONFIG.cnameTarget,
  };
  assertEdgeConfig(edge);
  return edge;
}

/**
 * Deterministic ownership token: HMAC-SHA256(secret, domain|storeId|merchant).
 * Deterministic so the merchant publishes the TXT once and the platform can
 * re-verify at any time without per-attempt state; keyed so nobody else can
 * compute it. Binding storeId + merchant stops one tenant replaying another's
 * token.
 */
export function deriveVerificationToken(
  cfg: EdgeConfig,
  domain: string,
  storeId: string,
  merchantAddress: string
): string {
  assertEdgeConfig(cfg);
  return createHmac('sha256', cfg.tokenSecret)
    .update(`${normalizeDomain(domain)}|${storeId}|${merchantAddress.toLowerCase()}`)
    .digest('hex')
    .slice(0, 48);
}

export const TXT_PREFIX = 'yourwei-verify=';

export function formatTxtValue(token: string): string {
  return `${TXT_PREFIX}${token}`;
}

export function constantTimeEquals(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function challengeHost(cfg: EdgeConfig, domain: string): string {
  return `${cfg.challengeLabel}.${domain}`;
}

function toRegistrarHost(domain: string, fqdn: string): string {
  if (fqdn === domain && isApexDomain(domain)) return '@';
  const zone = isApexDomain(domain) ? domain : domain.split('.').slice(1).join('.');
  return fqdn.endsWith(`.${zone}`) ? fqdn.slice(0, -(zone.length + 1)) : fqdn;
}

export function generateDnsInstructions(
  cfg: EdgeConfig,
  domain: string,
  token: string
): DnsRecordInstruction[] {
  assertEdgeConfig(cfg);
  const d = normalizeDomain(domain, cfg.reservedSuffixes);
  const records: DnsRecordInstruction[] = [];
  if (isApexDomain(d)) {
    for (const ip of cfg.ingressIPv4) {
      records.push({ type: 'A', host: d, registrarHost: '@', value: ip, ttl: 300, state: 'missing' });
    }
  } else {
    records.push({
      type: 'CNAME', host: d, registrarHost: toRegistrarHost(d, d), value: cfg.cnameTarget, ttl: 300, state: 'missing',
    });
  }
  const ch = challengeHost(cfg, d);
  records.push({
    type: 'TXT', host: ch, registrarHost: toRegistrarHost(d, ch), value: formatTxtValue(token), ttl: 300, state: 'missing',
  });
  return records;
}

export type Registrar = 'cloudflare' | 'godaddy' | 'namecheap' | 'squarespace' | 'porkbun' | 'route53';

const REGISTRAR_STEPS: Record<Registrar, { name: string; steps: string[]; notes?: string }> = {
  cloudflare: {
    name: 'Cloudflare',
    steps: [
      'Open the domain, then DNS > Records.',
      'Add each record below.',
      'Set Proxy status to "DNS only" (grey cloud) until the certificate is active.',
    ],
    notes: 'Cloudflare flattens CNAMEs at the apex automatically.',
  },
  godaddy: {
    name: 'GoDaddy',
    steps: ['My Products > DNS next to your domain.', 'Delete any default "Parked" A record, then add each record.'],
  },
  namecheap: {
    name: 'Namecheap',
    steps: ['Domain List > Manage > Advanced DNS.', 'Remove the default parking/URL Redirect record, then add each record.'],
  },
  squarespace: {
    name: 'Squarespace / Google Domains',
    steps: ['Domains > DNS Settings > Custom records.', 'Add each record with the host shown.'],
  },
  porkbun: {
    name: 'Porkbun',
    steps: ['Domain Management > DNS.', 'Delete default ALIAS/CNAME parking records, then add each record.'],
  },
  route53: {
    name: 'AWS Route 53',
    steps: ['Hosted zones > your zone > Create record.', 'For TXT values, wrap the value in double quotes.'],
  },
};

export function registrarGuide(registrar: Registrar, records: DnsRecordInstruction[]): string {
  const g = REGISTRAR_STEPS[registrar];
  const lines = [`${g.name} setup`, ...g.steps.map((s, i) => `${i + 1}. ${s}`)];
  if (g.notes) lines.push(`Note: ${g.notes}`);
  lines.push('', 'Records:');
  for (const r of records) {
    const v = registrar === 'route53' && r.type === 'TXT' ? `"${r.value}"` : r.value;
    lines.push(`  ${r.type.padEnd(5)} ${r.registrarHost.padEnd(28)} ${v}  (TTL ${r.ttl})`);
  }
  return lines.join('\n');
}
