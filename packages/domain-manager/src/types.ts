export type DomainStatus =
  | 'pending_dns'
  | 'dns_verified'
  | 'issuing_cert'
  | 'active'
  | 'misconfigured'
  | 'error';

export type DnsRecordType = 'A' | 'CNAME' | 'TXT';
export type DnsRecordState = 'detected' | 'missing' | 'mismatched';

export interface DnsRecordInstruction {
  type: DnsRecordType;
  /** Fully-qualified record name (no trailing dot). */
  host: string;
  /** Host as typically entered at a registrar ("@", "shop", "_yourwei-verify.shop"). */
  registrarHost: string;
  value: string;
  ttl: number;
  state: DnsRecordState;
}

export interface CertificateInfo {
  issuer: string;
  issuedAt: number;
  expiresAt: number;
  ocspStapled: boolean;
}

export interface DomainConfig {
  domain: string;
  storeId: string;
  merchantAddress: string;
  status: DomainStatus;
  verificationToken: string;
  primary: boolean;
  /** Canonical host is the www form (true) or the bare form (false). */
  canonicalWww: boolean;
  createdAt: number;
  verifiedAt?: number;
  activatedAt?: number;
  lastError?: string;
  lastCheckedAt?: number;
  certificate?: CertificateInfo;
  ipfsManifestCid?: string;
}

export interface EdgeConfig {
  /** Anycast IPv4 ingress addresses for apex domains. */
  ingressIPv4: readonly string[];
  /** CNAME target for subdomains. */
  cnameTarget: string;
  /** Label prefix for the ownership challenge. */
  challengeLabel: string;
  /** Secret used to derive per-domain verification tokens. Must be >= 32 chars. */
  tokenSecret: string;
  /** Domains under these suffixes are platform-owned and cannot be claimed. */
  reservedSuffixes: readonly string[];
}
