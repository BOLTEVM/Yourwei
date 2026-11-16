import { checkServerIdentity, connect, type PeerCertificate } from 'node:tls';
import type { CertificateInfo } from '@yourwei/domain-manager/types';
import type { CertificateProvider } from '@yourwei/domain-manager/ssl_manager';

/**
 * CertificateProvider for an edge where Caddy terminates TLS with on-demand
 * TLS (`on_demand_tls { ask <edge>/__caddy/ask }`, gated by
 * mayIssueCertificate).
 *
 * Caddy owns issuance and renewal itself (ACME, renews at ~1/3 lifetime left);
 * there is no Caddy admin endpoint that reports per-host certificate expiry.
 * So:
 *
 * - inspect(domain): opens a TLS connection to the edge (`connectHost`,
 *   default the domain itself; set CADDY_TLS_HOST=127.0.0.1 when the worker
 *   runs on the edge box so the check hits this Caddy, not whatever the
 *   public DNS currently points at) with SNI = domain, and reads the peer
 *   certificate's validity. Returns null unless the chain validates AND the
 *   certificate matches the hostname: Caddy's fallback/self-signed or an
 *   expired cert therefore count as "no certificate".
 * - issue(domain): makes an HTTPS request to the domain through the edge
 *   (HEAD https://<domain>/, TLS errors ignored), which makes Caddy's
 *   on-demand TLS obtain a certificate if it has none, then polls inspect()
 *   until a valid certificate is presented or the deadline passes.
 *
 * `ocspStapled` is reported from whether Caddy stapled an OCSP response in
 * the handshake.
 */

export interface TlsProbe {
  (opts: { host: string; port: number; servername: string; timeoutMs: number }): Promise<{
    cert: PeerCertificate | null;
    authorized: boolean;
    authorizationError?: string;
    ocspStapled: boolean;
  }>;
}

export const nodeTlsProbe: TlsProbe = ({ host, port, servername, timeoutMs }) =>
  new Promise((resolve, reject) => {
    let ocspStapled = false;
    const socket = connect({ host, port, servername, rejectUnauthorized: false, requestOCSP: true, ALPNProtocols: ['http/1.1'] });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`TLS handshake with ${host}:${port} (SNI ${servername}) timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    socket.once('OCSPResponse', (resp: Buffer) => { ocspStapled = !!resp && resp.length > 0; });
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      const cert = socket.getPeerCertificate();
      const out = {
        cert: cert && Object.keys(cert).length ? cert : null,
        authorized: socket.authorized,
        ocspStapled,
        ...(socket.authorizationError ? { authorizationError: String(socket.authorizationError) } : {}),
      };
      socket.end();
      resolve(out);
    });
    socket.once('error', (e: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(e);
    });
  });

export interface CaddyCertificateProviderOptions {
  /** Where to connect for the handshake. Default: the domain. */
  connectHost?: string;
  port?: number;
  handshakeTimeoutMs?: number;
  /** How long issue() waits for Caddy to obtain a certificate. Default 90s. */
  issueTimeoutMs?: number;
  pollIntervalMs?: number;
  probe?: TlsProbe;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

function issuerName(cert: PeerCertificate): string {
  const i = cert.issuer as unknown as Record<string, string | string[] | undefined> | undefined;
  const pick = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return pick(i?.O) ?? pick(i?.CN) ?? 'unknown';
}

export class CaddyCertificateProvider implements CertificateProvider {
  private readonly probe: TlsProbe;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  constructor(private readonly opts: CaddyCertificateProviderOptions = {}) {
    this.probe = opts.probe ?? nodeTlsProbe;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
  }

  async inspect(domain: string): Promise<CertificateInfo | null> {
    const r = await this.probe({
      host: this.opts.connectHost ?? domain,
      port: this.opts.port ?? 443,
      servername: domain,
      timeoutMs: this.opts.handshakeTimeoutMs ?? 10_000,
    });
    if (!r.cert || !r.authorized) return null;
    // authorized covers the chain; check the name explicitly as well.
    if (checkServerIdentity(domain, r.cert) !== undefined) return null;
    const issuedAt = Date.parse(r.cert.valid_from);
    const expiresAt = Date.parse(r.cert.valid_to);
    if (Number.isNaN(issuedAt) || Number.isNaN(expiresAt)) return null;
    if (expiresAt <= this.now()) return null;
    return { issuer: issuerName(r.cert), issuedAt, expiresAt, ocspStapled: r.ocspStapled };
  }

  async issue(domain: string): Promise<CertificateInfo> {
    const deadline = this.now() + (this.opts.issueTimeoutMs ?? 90_000);
    const poll = this.opts.pollIntervalMs ?? 3_000;
    // Trigger on-demand issuance. The response (and any TLS error while the
    // certificate is still being obtained) does not matter; the handshake does.
    const doFetch = this.opts.fetch ?? ((u, i) => fetch(u, i));
    try {
      await doFetch(`https://${domain}/`, {
        method: 'HEAD', redirect: 'manual',
        signal: AbortSignal.timeout(Math.min(30_000, this.opts.issueTimeoutMs ?? 90_000)),
        tls: { rejectUnauthorized: false },
      } as RequestInit);
    } catch {
      // expected while Caddy is still talking to the CA
    }
    let lastError = 'no valid certificate presented';
    for (;;) {
      try {
        const cert = await this.inspect(domain);
        if (cert) return cert;
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
      }
      if (this.now() >= deadline) break;
      await this.sleep(poll);
    }
    throw new Error(`Caddy did not present a valid certificate for ${domain} in time (${lastError})`);
  }
}
