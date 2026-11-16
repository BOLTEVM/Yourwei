import { Resolver } from 'node:dns/promises';
import type { DnsRecordInstruction, EdgeConfig } from './types.js';
import { challengeHost, constantTimeEquals, formatTxtValue } from './dns_instructions.js';
import { isApexDomain } from './domain_name.js';

/** Minimal resolver surface so tests (and alternative backends) can inject answers. */
export interface DnsLookup {
  resolve4(host: string): Promise<string[]>;
  resolveCname(host: string): Promise<string[]>;
  resolveTxt(host: string): Promise<string[][]>;
}

export const DEFAULT_NAMESERVERS = ['1.1.1.1', '8.8.8.8', '9.9.9.9'] as const;

/** Resolver bound to one public nameserver with a hard per-query timeout. */
export function createPublicResolver(nameserver: string, timeoutMs = 4000): DnsLookup {
  const r = new Resolver({ timeout: timeoutMs, tries: 1 });
  r.setServers([nameserver]);
  return {
    resolve4: (h) => r.resolve4(h),
    resolveCname: (h) => r.resolveCname(h),
    resolveTxt: (h) => r.resolveTxt(h),
  };
}

export function createDefaultResolvers(): DnsLookup[] {
  return DEFAULT_NAMESERVERS.map((ns) => createPublicResolver(ns));
}

const NOT_FOUND = new Set(['ENODATA', 'ENOTFOUND', 'NXDOMAIN', 'ENOENT']);

async function safe<T>(fn: () => Promise<T>, empty: T): Promise<{ value: T; failed: boolean }> {
  try {
    return { value: await fn(), failed: false };
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code && NOT_FOUND.has(code)) return { value: empty, failed: false };
    return { value: empty, failed: true };
  }
}

export interface VerificationResult {
  /** True when every required record is detected by a quorum of resolvers. */
  verified: boolean;
  records: DnsRecordInstruction[];
  diagnostics: string[];
  /** True when resolvers were unreachable (as opposed to records being wrong). */
  resolverFailure: boolean;
}

const stripDot = (s: string) => s.toLowerCase().replace(/\.$/, '');

interface Observation {
  a: string[];
  cname: string[];
  txt: string[];
  failed: boolean;
}

async function observe(r: DnsLookup, domain: string, chHost: string): Promise<Observation> {
  const [a, c, t] = await Promise.all([
    safe(() => r.resolve4(domain), [] as string[]),
    safe(() => r.resolveCname(domain), [] as string[]),
    safe(() => r.resolveTxt(chHost), [] as string[][]),
  ]);
  return {
    a: a.value,
    cname: c.value.map(stripDot),
    txt: t.value.map((chunks) => chunks.join('')),
    failed: a.failed && c.failed && t.failed,
  };
}

/**
 * Verifies the required records against several independent resolvers. A record
 * counts as detected only when a strict majority of the *responding* resolvers
 * agree, so a single poisoned or stale resolver cannot flip the outcome.
 */
export async function verifyDomainDns(
  cfg: EdgeConfig,
  domain: string,
  token: string,
  expected: DnsRecordInstruction[],
  resolvers: DnsLookup[] = createDefaultResolvers()
): Promise<VerificationResult> {
  const chHost = challengeHost(cfg, domain);
  const obs = await Promise.all(resolvers.map((r) => observe(r, domain, chHost)));
  const responding = obs.filter((o) => !o.failed);
  const diagnostics: string[] = [];

  if (responding.length === 0) {
    return {
      verified: false,
      records: expected.map((r) => ({ ...r, state: 'missing' as const })),
      diagnostics: ['No DNS resolver responded. Retry shortly; this is not a configuration error.'],
      resolverFailure: true,
    };
  }

  const quorum = Math.floor(responding.length / 2) + 1;
  const wantTxt = formatTxtValue(token);
  const apex = isApexDomain(domain);
  const expectedIps = new Set(cfg.ingressIPv4);
  const cnameTarget = stripDot(cfg.cnameTarget);

  const out = expected.map((rec): DnsRecordInstruction => {
    let matching = 0;
    let present = 0;
    for (const o of responding) {
      if (rec.type === 'TXT') {
        if (o.txt.length) present++;
        if (o.txt.some((v) => constantTimeEquals(v.trim(), wantTxt))) matching++;
      } else if (rec.type === 'A') {
        if (o.a.length) present++;
        if (o.a.includes(rec.value)) matching++;
      } else {
        if (o.cname.length || o.a.length) present++;
        if (o.cname.includes(cnameTarget)) matching++;
      }
    }
    const state = matching >= quorum ? 'detected' : present > 0 ? 'mismatched' : 'missing';
    return { ...rec, state };
  });

  const txtRec = out.find((r) => r.type === 'TXT');
  if (txtRec?.state === 'missing') diagnostics.push(`TXT record ${txtRec.host} not found. It can take up to the record TTL to propagate.`);
  if (txtRec?.state === 'mismatched') diagnostics.push(`TXT record ${txtRec.host} exists but the token does not match this store. Re-copy the value exactly.`);

  if (apex) {
    const anyCname = responding.some((o) => o.cname.length > 0);
    if (anyCname) diagnostics.push('A CNAME exists at the root domain, which conflicts with other records. Replace it with the A records shown.');
    const aRecs = out.filter((r) => r.type === 'A');
    const seen = new Set(responding.flatMap((o) => o.a));
    const foreign = [...seen].filter((ip) => !expectedIps.has(ip));
    if (aRecs.some((r) => r.state !== 'detected')) {
      diagnostics.push(foreign.length
        ? `Root domain points at ${foreign.join(', ')}; expected ${cfg.ingressIPv4.join(', ')}. Remove other A records.`
        : `A records for ${domain} not found yet.`);
    }
  } else {
    const c = out.find((r) => r.type === 'CNAME');
    if (c && c.state !== 'detected') {
      const seen = [...new Set(responding.flatMap((o) => o.cname))];
      diagnostics.push(seen.length
        ? `CNAME points at ${seen.join(', ')}; expected ${cnameTarget}.`
        : `CNAME for ${domain} not found yet.`);
    }
  }

  return {
    verified: out.every((r) => r.state === 'detected'),
    records: out,
    diagnostics,
    resolverFailure: false,
  };
}
