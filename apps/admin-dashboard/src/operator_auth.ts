import { AuthError, assertSameOrigin, type SqliteAuthService } from '@yourwei/auth';
import type { Logger } from '@yourwei/observability';
import { HttpError, MIN_ADMIN_TOKEN_LENGTH, bearerMatches } from './domains/http.js';

/**
 * Operator authentication for the platform admin console.
 *
 * Two ways in:
 * - Wallet session (`@yourwei/auth` SIWE cookie) whose address is on the
 *   operator allowlist. State changes made with a cookie must also pass the
 *   same-origin check.
 * - Optional break-glass bearer token for automation. Every use is logged at
 *   warn level. A bearer is not sent automatically by browsers, so it needs no
 *   CSRF check.
 */

// ---------------------------------------------------------------------------
// Keccak-256 (EIP-55 checksum validation only; viem is not a dependency here)
// ---------------------------------------------------------------------------

const MASK64 = (1n << 64n) - 1n;
const ROTATIONS = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const ROUND_CONSTANTS = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

function rotl(x: bigint, n: number): bigint {
  return n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK64;
}

function keccakF(a: bigint[]): void {
  const c = new Array<bigint>(5).fill(0n);
  const b = new Array<bigint>(25).fill(0n);
  for (const rc of ROUND_CONSTANTS) {
    for (let x = 0; x < 5; x++) c[x] = a[x]! ^ a[x + 5]! ^ a[x + 10]! ^ a[x + 15]! ^ a[x + 20]!;
    for (let x = 0; x < 5; x++) {
      const d = c[(x + 4) % 5]! ^ rotl(c[(x + 1) % 5]!, 1);
      for (let y = 0; y < 25; y += 5) a[x + y] = a[x + y]! ^ d;
    }
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(a[x + 5 * y]!, ROTATIONS[x + 5 * y]!);
    }
    for (let y = 0; y < 25; y += 5) {
      for (let x = 0; x < 5; x++) a[x + y] = b[x + y]! ^ (~b[((x + 1) % 5) + y]! & MASK64 & b[((x + 2) % 5) + y]!);
    }
    a[0] = a[0]! ^ rc;
  }
}

/** Keccak-256 (the Ethereum variant, 0x01 padding), hex without 0x. */
export function keccak256Hex(input: Uint8Array): string {
  const rate = 136;
  const padded = new Uint8Array(Math.floor(input.length / rate) * rate + rate);
  padded.set(input);
  padded[input.length] = padded[input.length]! ^ 0x01;
  padded[padded.length - 1] = padded[padded.length - 1]! ^ 0x80;
  const state = new Array<bigint>(25).fill(0n);
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      for (let k = 7; k >= 0; k--) lane = (lane << 8n) | BigInt(padded[off + i * 8 + k]!);
      state[i] = state[i]! ^ lane;
    }
    keccakF(state);
  }
  let out = '';
  for (let i = 0; i < 4; i++) {
    let lane = state[i]!;
    for (let k = 0; k < 8; k++) {
      out += Number(lane & 0xffn).toString(16).padStart(2, '0');
      lane >>= 8n;
    }
  }
  return out;
}

/** EIP-55 checksum form of a 0x + 40 hex address. */
export function toChecksumAddress(address: string): `0x${string}` {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error(`not an address: ${address}`);
  const lower = address.slice(2).toLowerCase();
  const hash = keccak256Hex(new TextEncoder().encode(lower));
  let out = '0x';
  for (let i = 0; i < 40; i++) out += parseInt(hash[i]!, 16) >= 8 ? lower[i]!.toUpperCase() : lower[i]!;
  return out as `0x${string}`;
}

/**
 * Parses YOURWEI_ADMIN_ADDRESSES. Each entry must be all-lowercase or valid
 * EIP-55 mixed case (a mistyped checksum is refused, not silently accepted).
 * Returns checksummed addresses. Throws on an empty list.
 */
export function parseOperatorAllowlist(raw: string | readonly string[] | undefined): `0x${string}`[] {
  const items = (typeof raw === 'string' ? raw.split(',') : [...(raw ?? [])]).map((s) => s.trim()).filter(Boolean);
  if (items.length === 0) throw new Error('YOURWEI_ADMIN_ADDRESSES must list at least one operator address');
  const out = new Set<`0x${string}`>();
  for (const item of items) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(item)) throw new Error(`YOURWEI_ADMIN_ADDRESSES: "${item}" is not a 0x address`);
    const sum = toChecksumAddress(item);
    const body = item.slice(2);
    const allLower = body === body.toLowerCase();
    const allUpper = body === body.toUpperCase();
    if (!allLower && !allUpper && item !== sum) {
      throw new Error(`YOURWEI_ADMIN_ADDRESSES: "${item}" has an invalid EIP-55 checksum`);
    }
    if (/^0x0{40}$/.test(item)) throw new Error('YOURWEI_ADMIN_ADDRESSES: the zero address cannot be an operator');
    out.add(sum);
  }
  return [...out];
}

/** Validates the optional break-glass token: unset is fine, set must be >= 32 chars. */
export function validateBreakGlassToken(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (raw.length < MIN_ADMIN_TOKEN_LENGTH) {
    throw new Error(`YOURWEI_ADMIN_TOKEN must be at least ${MIN_ADMIN_TOKEN_LENGTH} characters when set`);
  }
  if (/\s/.test(raw)) throw new Error('YOURWEI_ADMIN_TOKEN must not contain whitespace');
  return raw;
}

// ---------------------------------------------------------------------------

export type Operator =
  | { kind: 'wallet'; id: `0x${string}`; sessionId: string }
  | { kind: 'break_glass'; id: 'break-glass-token' };

export interface OperatorGateOptions {
  auth: SqliteAuthService;
  operators: readonly string[];
  breakGlassToken?: string;
  /** Origins accepted on cookie-authenticated state changes. */
  allowedOrigins: readonly string[];
  logger: Logger;
}

export interface OperatorGate {
  readonly operators: readonly `0x${string}`[];
  isOperator(address: string): boolean;
  /** Resolves the caller or throws HttpError(401|403). `route` is a bounded label for logs. */
  require(req: Request, route: string, clientIp?: string | null): Promise<Operator>;
}

export function createOperatorGate(opts: OperatorGateOptions): OperatorGate {
  const operators = parseOperatorAllowlist(opts.operators);
  const allowed = new Set(operators.map((a) => a.toLowerCase()));
  const token = validateBreakGlassToken(opts.breakGlassToken);
  const log = opts.logger;

  const isOperator = (address: string) => allowed.has(address.toLowerCase());

  return {
    operators,
    isOperator,
    async require(req, route, clientIp) {
      const authz = req.headers.get('authorization');
      if (authz !== null) {
        if (token && bearerMatches(authz, token)) {
          log.warn('break-glass admin token used', { method: req.method, route, clientIp: clientIp ?? null });
          return { kind: 'break_glass', id: 'break-glass-token' };
        }
        log.warn('admin bearer rejected', { method: req.method, route, clientIp: clientIp ?? null });
        throw new HttpError(401, 'Unauthorized');
      }
      const session = await opts.auth.getSession(req);
      if (!session) throw new HttpError(401, 'Sign in with an operator wallet');
      if (!isOperator(session.address)) {
        log.warn('non-operator session refused', { address: session.address, method: req.method, route });
        throw new HttpError(403, 'This address is not an operator');
      }
      try {
        assertSameOrigin(req, opts.allowedOrigins);
      } catch (e) {
        if (e instanceof AuthError) throw new HttpError(403, 'Cross-origin request rejected');
        throw e;
      }
      return { kind: 'wallet', id: session.address, sessionId: session.sessionId };
    },
  };
}
