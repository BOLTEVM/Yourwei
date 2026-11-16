import type { CertificateInfo, DomainConfig, DomainStatus } from './types.js';

export const RENEWAL_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Valid status transitions. Anything else is a programming error and throws,
 * so a domain can never jump straight to `active` without verified DNS.
 */
const TRANSITIONS: Record<DomainStatus, readonly DomainStatus[]> = {
  pending_dns: ['dns_verified', 'misconfigured', 'error'],
  dns_verified: ['issuing_cert', 'misconfigured', 'error'],
  issuing_cert: ['active', 'error', 'misconfigured'],
  active: ['misconfigured', 'issuing_cert', 'error'],
  misconfigured: ['pending_dns', 'dns_verified', 'error'],
  error: ['pending_dns', 'dns_verified', 'issuing_cert'],
};

export function canTransition(from: DomainStatus, to: DomainStatus): boolean {
  return from === to || TRANSITIONS[from].includes(to);
}

export function transition(cfg: DomainConfig, to: DomainStatus, now = Date.now()): DomainConfig {
  if (!canTransition(cfg.status, to)) {
    throw new Error(`Illegal domain status transition ${cfg.status} -> ${to}`);
  }
  const next: DomainConfig = { ...cfg, status: to };
  if (to === 'dns_verified' && !cfg.verifiedAt) next.verifiedAt = now;
  if (to === 'active' && !cfg.activatedAt) next.activatedAt = now;
  if (to !== 'error' && to !== 'misconfigured') delete next.lastError;
  return next;
}

/** Abstraction over the TLS issuer (Caddy on-demand TLS, an ACME client, a CDN API). */
export interface CertificateProvider {
  issue(domain: string): Promise<CertificateInfo>;
  /** Used only to report on already-issued certs; returns null when none exists. */
  inspect(domain: string): Promise<CertificateInfo | null>;
}

export function needsRenewal(cert: CertificateInfo | undefined, now = Date.now()): boolean {
  if (!cert) return true;
  return cert.expiresAt - now <= RENEWAL_WINDOW_MS;
}

export function certificateDaysRemaining(cert: CertificateInfo | undefined, now = Date.now()): number | null {
  if (!cert) return null;
  return Math.floor((cert.expiresAt - now) / 86_400_000);
}

/**
 * Drives dns_verified -> issuing_cert -> active, and renews inside the renewal
 * window. Provider failures move the domain to `error` with the reason kept for
 * the dashboard; the next call retries.
 */
export async function provisionCertificate(
  cfg: DomainConfig,
  provider: CertificateProvider,
  now = Date.now()
): Promise<DomainConfig> {
  if (cfg.status === 'active' && !needsRenewal(cfg.certificate, now)) return cfg;
  if (cfg.status !== 'dns_verified' && cfg.status !== 'active' && cfg.status !== 'error') {
    throw new Error(`Cannot issue a certificate while domain is ${cfg.status}`);
  }
  if (cfg.status === 'error' && !cfg.verifiedAt) {
    throw new Error('Cannot issue a certificate for a domain whose DNS was never verified');
  }
  let working = transition(cfg, 'issuing_cert', now);
  try {
    const cert = await provider.issue(cfg.domain);
    if (!(cert.expiresAt > now)) throw new Error('Provider returned an already-expired certificate');
    working = transition(working, 'active', now);
    return { ...working, certificate: cert };
  } catch (e) {
    const failed = transition(working, 'error', now);
    return { ...failed, lastError: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Caddy `on_demand_tls { ask <url> }` decision: only issue certificates for
 * hostnames that are verified, which prevents attackers burning ACME rate
 * limits by pointing arbitrary names at the edge.
 */
export function mayIssueCertificate(cfg: DomainConfig | undefined): boolean {
  return !!cfg && (cfg.status === 'dns_verified' || cfg.status === 'issuing_cert' || cfg.status === 'active');
}
