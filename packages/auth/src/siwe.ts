import { getAddress } from 'viem';

/**
 * Strict EIP-4361 (Sign-In with Ethereum) message builder and parser.
 *
 * Grammar (https://eips.ethereum.org/EIPS/eip-4361):
 *
 *   [ scheme "://" ] domain " wants you to sign in with your Ethereum account:" LF
 *   address LF
 *   LF
 *   [ statement LF ]
 *   LF
 *   "URI: " URI LF
 *   "Version: 1" LF
 *   "Chain ID: " 1*DIGIT LF
 *   "Nonce: " 8*( ALPHA / DIGIT ) LF
 *   "Issued At: " date-time
 *   [ LF "Expiration Time: " date-time ]
 *   [ LF "Not Before: " date-time ]
 *   [ LF "Request ID: " *pchar ]
 *   [ LF "Resources:" *( LF "- " URI ) ]
 *
 * The parser rejects anything outside that grammar: CRLF, trailing newlines,
 * unknown or reordered fields, non-checksummed addresses, impossible dates.
 * build(parse(m)) === m for every message the parser accepts.
 */

export interface SiweMessage {
  scheme?: string;
  domain: string;
  /** EIP-55 checksummed. */
  address: `0x${string}`;
  statement?: string;
  uri: string;
  version: '1';
  chainId: number;
  nonce: string;
  issuedAt: string;
  expirationTime?: string;
  notBefore?: string;
  requestId?: string;
  resources?: string[];
}

export class SiweParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SiweParseError';
  }
}

const HEADER_SUFFIX = ' wants you to sign in with your Ethereum account:';

// RFC 3986 character classes.
const UNRESERVED = "A-Za-z0-9\\-._~";
const SUB_DELIMS = "!$&'()*+,;=";
const GEN_DELIMS = ':/?#\\[\\]@';
const SUB_DELIMS_RE = SUB_DELIMS.replace(/[$()*+]/g, (c) => `\\${c}`);

/** statement = *( reserved / unreserved / " " ) */
const STATEMENT_RE = new RegExp(`^[${UNRESERVED}${GEN_DELIMS}${SUB_DELIMS_RE} ]*$`);
/** pchar = unreserved / pct-encoded / sub-delims / ":" / "@" */
const REQUEST_ID_RE = new RegExp(`^(?:[${UNRESERVED}${SUB_DELIMS_RE}:@]|%[0-9A-Fa-f]{2})*$`);
const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*$/;
/** authority without userinfo: reg-name / IPv4 / [IPv6], optional port. */
const DOMAIN_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;
const NONCE_RE = /^[A-Za-z0-9]{8,}$/;
const CHAIN_ID_RE = /^[1-9][0-9]*$/;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/;
// RFC 3986 URI: scheme ":" hier-part; we additionally require it to be
// parseable by WHATWG URL and to contain only URI characters.
const URI_CHARS_RE = new RegExp(`^[${UNRESERVED}${GEN_DELIMS}${SUB_DELIMS_RE}%]+$`);

function fail(msg: string): never {
  throw new SiweParseError(msg);
}

/** RFC 3339 date-time with real calendar ranges. Returns epoch ms. */
export function parseRfc3339(value: string): number {
  const m = DATE_TIME_RE.exec(value);
  if (!m) fail(`invalid RFC 3339 date-time: ${JSON.stringify(value)}`);
  const [, y, mo, d, h, mi, s, , , oh, om] = m;
  const year = Number(y), month = Number(mo), day = Number(d);
  const hour = Number(h), minute = Number(mi), second = Number(s);
  if (month < 1 || month > 12) fail(`invalid month in ${value}`);
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > dim) fail(`invalid day in ${value}`);
  if (hour > 23 || minute > 59 || second > 60) fail(`invalid time in ${value}`);
  if (oh !== undefined && (Number(oh) > 23 || Number(om) > 59)) fail(`invalid offset in ${value}`);
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) fail(`unparseable date-time ${value}`);
  return ms;
}

function checkUri(uri: string, what: string): void {
  if (!URI_CHARS_RE.test(uri)) fail(`${what} contains characters outside RFC 3986`);
  const colon = uri.indexOf(':');
  if (colon < 1 || !SCHEME_RE.test(uri.slice(0, colon))) fail(`${what} has no valid scheme`);
  try {
    new URL(uri);
  } catch {
    fail(`${what} is not a valid URI`);
  }
}

function checkAddress(address: string): `0x${string}` {
  if (!ADDRESS_RE.test(address)) fail('address must be 0x followed by 40 hex characters');
  const checksummed = getAddress(address);
  if (checksummed !== address) fail('address must be EIP-55 checksummed');
  return checksummed;
}

/** Validates every field. Throws SiweParseError. */
export function validateSiweMessage(m: SiweMessage): void {
  if (m.scheme !== undefined && !SCHEME_RE.test(m.scheme)) fail('invalid scheme');
  if (!DOMAIN_RE.test(m.domain)) fail('invalid domain (RFC 3986 authority without userinfo)');
  checkAddress(m.address);
  if (m.statement !== undefined) {
    if (m.statement.length === 0) fail('statement, when present, must be non-empty');
    if (!STATEMENT_RE.test(m.statement)) fail('statement contains characters outside the EIP-4361 grammar');
  }
  checkUri(m.uri, 'URI');
  if (m.version !== '1') fail('version must be 1');
  if (!Number.isSafeInteger(m.chainId) || m.chainId < 1) fail('chain id must be a positive integer');
  if (!NONCE_RE.test(m.nonce)) fail('nonce must be at least 8 alphanumeric characters');
  parseRfc3339(m.issuedAt);
  if (m.expirationTime !== undefined) parseRfc3339(m.expirationTime);
  if (m.notBefore !== undefined) parseRfc3339(m.notBefore);
  if (m.requestId !== undefined && !REQUEST_ID_RE.test(m.requestId)) fail('request id must be *pchar');
  if (m.resources !== undefined) for (const r of m.resources) checkUri(r, 'resource');
}

export function buildSiweMessage(m: SiweMessage): string {
  validateSiweMessage(m);
  const lines: string[] = [
    `${m.scheme !== undefined ? `${m.scheme}://` : ''}${m.domain}${HEADER_SUFFIX}`,
    m.address,
    '',
  ];
  if (m.statement !== undefined) lines.push(m.statement, '');
  else lines.push('');
  lines.push(
    `URI: ${m.uri}`,
    `Version: ${m.version}`,
    `Chain ID: ${m.chainId}`,
    `Nonce: ${m.nonce}`,
    `Issued At: ${m.issuedAt}`,
  );
  if (m.expirationTime !== undefined) lines.push(`Expiration Time: ${m.expirationTime}`);
  if (m.notBefore !== undefined) lines.push(`Not Before: ${m.notBefore}`);
  if (m.requestId !== undefined) lines.push(`Request ID: ${m.requestId}`);
  if (m.resources !== undefined) {
    lines.push('Resources:');
    for (const r of m.resources) lines.push(`- ${r}`);
  }
  return lines.join('\n');
}

export function parseSiweMessage(message: string): SiweMessage {
  if (typeof message !== 'string') fail('message must be a string');
  if (message.length > 8192) fail('message too long');
  if (message.includes('\r')) fail('message must use LF line endings');
  const lines = message.split('\n');
  let i = 0;
  const next = (): string => {
    const l = lines[i++];
    if (l === undefined) fail('message ended early');
    return l;
  };
  const field = (prefix: string): string => {
    const l = next();
    if (!l.startsWith(prefix)) fail(`expected "${prefix.trim()}" on line ${i}`);
    return l.slice(prefix.length);
  };
  const peek = (prefix: string): boolean => lines[i]?.startsWith(prefix) ?? false;

  const header = next();
  if (!header.endsWith(HEADER_SUFFIX)) fail('invalid header line');
  let authority = header.slice(0, -HEADER_SUFFIX.length);
  let scheme: string | undefined;
  const sep = authority.indexOf('://');
  if (sep !== -1) {
    scheme = authority.slice(0, sep);
    authority = authority.slice(sep + 3);
  }

  const out: SiweMessage = {
    domain: authority,
    address: checkAddress(next()),
    uri: '',
    version: '1',
    chainId: 0,
    nonce: '',
    issuedAt: '',
  };
  if (scheme !== undefined) out.scheme = scheme;
  if (next() !== '') fail('expected blank line after address');
  const s = next();
  if (s !== '') {
    out.statement = s;
    if (next() !== '') fail('expected blank line after statement');
  }
  out.uri = field('URI: ');
  const version = field('Version: ');
  if (version !== '1') fail('version must be 1');
  const chain = field('Chain ID: ');
  if (!CHAIN_ID_RE.test(chain)) fail('chain id must be decimal digits without leading zeros');
  out.chainId = Number(chain);
  out.nonce = field('Nonce: ');
  out.issuedAt = field('Issued At: ');
  if (peek('Expiration Time: ')) out.expirationTime = field('Expiration Time: ');
  if (peek('Not Before: ')) out.notBefore = field('Not Before: ');
  if (peek('Request ID: ')) out.requestId = field('Request ID: ');
  if (lines[i] === 'Resources:') {
    i++;
    out.resources = [];
    while (i < lines.length) out.resources.push(field('- '));
  }
  if (i !== lines.length) fail(`unexpected content on line ${i + 1}`);
  validateSiweMessage(out);
  return out;
}
