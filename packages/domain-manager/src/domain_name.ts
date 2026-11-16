import { domainToASCII } from 'node:url';
import { isIP } from 'node:net';

export class DomainValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DomainValidationError';
  }
}

const LABEL_RE = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const BLOCKED_TLDS = new Set([
  'local', 'localhost', 'internal', 'invalid', 'test', 'example', 'onion', 'lan', 'home', 'corp', 'arpa',
]);

/**
 * Normalizes and validates a user-supplied hostname and returns its lowercased
 * ASCII (punycode) form. Rejects IP literals, ports, paths, credentials,
 * non-routable TLDs, single-label names and platform-reserved suffixes.
 */
export function normalizeDomain(input: string, reservedSuffixes: readonly string[] = []): string {
  if (typeof input !== 'string') throw new DomainValidationError('Domain must be a string');
  const trimmed = input.trim().toLowerCase().replace(/\.$/, '');
  if (!trimmed) throw new DomainValidationError('Domain is empty');
  if (/[\s/:@?#\\]/.test(trimmed)) {
    throw new DomainValidationError('Domain must be a bare hostname (no scheme, port, path or credentials)');
  }
  if (isIP(trimmed) !== 0 || /^[\d.]+$/.test(trimmed)) {
    throw new DomainValidationError('IP addresses cannot be used as custom domains');
  }
  const ascii = domainToASCII(trimmed);
  if (!ascii) throw new DomainValidationError('Domain contains invalid characters');
  if (ascii.length > 253) throw new DomainValidationError('Domain exceeds 253 characters');
  const labels = ascii.split('.');
  if (labels.length < 2) throw new DomainValidationError('Domain must contain a TLD');
  for (const l of labels) {
    if (!LABEL_RE.test(l)) throw new DomainValidationError(`Invalid DNS label "${l}"`);
  }
  const tld = labels[labels.length - 1]!;
  if (BLOCKED_TLDS.has(tld)) throw new DomainValidationError(`TLD ".${tld}" is not routable`);
  if (/^\d+$/.test(tld) || tld.length < 2) throw new DomainValidationError('Invalid TLD');
  for (const s of reservedSuffixes) {
    if (ascii === s || ascii.endsWith(`.${s}`)) {
      throw new DomainValidationError(`"${s}" is platform-owned and cannot be claimed`);
    }
  }
  return ascii;
}

/**
 * Apex detection without the full public suffix list: two labels is an apex,
 * and common multi-part suffixes (co.uk, com.au, ...) are recognised. An
 * unrecognised multi-part suffix is treated as a subdomain, which fails safe:
 * a CNAME at a true apex is reported by the verifier with a clear diagnostic.
 */
const MULTI_PART_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp',
  'com.br', 'com.mx', 'co.in', 'co.za', 'com.sg', 'com.hk', 'com.tr', 'com.ar', 'co.kr',
]);

export function isApexDomain(domain: string): boolean {
  const labels = domain.split('.');
  if (labels.length === 2) return true;
  return labels.length === 3 && MULTI_PART_SUFFIXES.has(labels.slice(1).join('.'));
}

/** example.com <-> www.example.com */
export function wwwCounterpart(domain: string): string {
  return domain.startsWith('www.') ? domain.slice(4) : `www.${domain}`;
}
