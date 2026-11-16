/**
 * Privy as a second way in: email (or any Privy login method) for merchants
 * without a browser wallet.
 *
 * Trust chain, all server-side:
 *  1. The client sends Privy's short-lived access token (ES256 JWT).
 *  2. We verify its signature against the app's P-256 verification key, plus
 *     iss = "privy.io", aud = our app id, exp/iat/nbf with clock skew.
 *  3. We ask Privy's REST API (app id + app SECRET, server only) for that user
 *     and read the Ethereum wallets linked to the account.
 *  4. The session is issued for one of those wallets, so store roles stay keyed
 *     by wallet address exactly like the SIWE path.
 *
 * The secret never leaves the server. No Privy server SDK: WebCrypto + fetch.
 */
import { AuthError } from './errors.js';

export interface PrivyConfig {
  appId: string;
  appSecret: string;
  /** PEM SPKI public key from the dashboard; fetched from Privy's API when omitted. */
  verificationKeyPem?: string;
  /** Optional client id (Dashboard > Clients) passed to the browser SDK. */
  clientId?: string;
  apiBase?: string;
  fetch?: typeof fetch;
  now?: () => number;
  clockSkewSec?: number;
}

export interface PrivyTokenClaims {
  userId: string;
  sessionId?: string;
  issuedAt: number;
  expiresAt: number;
}

export interface PrivyLinkedWallet {
  address: `0x${string}`;
  embedded: boolean;
}

export interface PrivyIdentity {
  userId: string;
  wallets: PrivyLinkedWallet[];
  /** Verified email, if the user signed in with one. Not used for authorization. */
  email?: string;
}

const APP_ID_RE = /^[a-z0-9]{10,64}$/i;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** Copies into a fresh ArrayBuffer so WebCrypto's BufferSource type is satisfied. */
function own(b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(b.length));
  out.set(b);
  return out;
}

function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  return own(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64'));
}

function pemToSpki(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(body)) throw new Error('verification key is not a PEM public key');
  return own(Buffer.from(body, 'base64'));
}

export class PrivyVerifier {
  readonly appId: string;
  readonly clientId?: string;
  private readonly secret: string;
  private readonly apiBase: string;
  private readonly doFetch: typeof fetch;
  private readonly now: () => number;
  private readonly skew: number;
  private keyPem?: string;
  private keyPromise?: Promise<CryptoKey>;

  constructor(cfg: PrivyConfig) {
    if (!APP_ID_RE.test(cfg.appId ?? '')) throw new Error('PRIVY_APP_ID is missing or malformed');
    if (!cfg.appSecret || cfg.appSecret.length < 20) throw new Error('PRIVY_APP_SECRET is missing or too short');
    this.appId = cfg.appId;
    this.clientId = cfg.clientId;
    this.secret = cfg.appSecret;
    this.apiBase = (cfg.apiBase ?? 'https://auth.privy.io').replace(/\/$/, '');
    this.doFetch = cfg.fetch ?? fetch;
    this.now = cfg.now ?? Date.now;
    this.skew = cfg.clockSkewSec ?? 60;
    this.keyPem = cfg.verificationKeyPem;
  }

  private headers(): Record<string, string> {
    return {
      authorization: `Basic ${Buffer.from(`${this.appId}:${this.secret}`).toString('base64')}`,
      'privy-app-id': this.appId,
      accept: 'application/json',
    };
  }

  private async getJson(path: string): Promise<Record<string, unknown>> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8_000);
    try {
      const res = await this.doFetch(`${this.apiBase}${path}`, { headers: this.headers(), signal: ctrl.signal });
      if (res.status === 404) throw new AuthError(401, 'privy_user_unknown', 'Privy user not found');
      if (!res.ok) throw new AuthError(502, 'privy_unavailable', `Privy API returned ${res.status}`);
      return (await res.json()) as Record<string, unknown>;
    } catch (e) {
      if (e instanceof AuthError) throw e;
      throw new AuthError(502, 'privy_unavailable', 'Privy API unreachable');
    } finally {
      clearTimeout(t);
    }
  }

  private key(): Promise<CryptoKey> {
    if (!this.keyPromise) {
      this.keyPromise = (async () => {
        let pem = this.keyPem;
        if (!pem) {
          const app = await this.getJson(`/api/v1/apps/${encodeURIComponent(this.appId)}`);
          if (typeof app.verification_key !== 'string') throw new AuthError(502, 'privy_unavailable', 'Privy app has no verification key');
          pem = app.verification_key;
          this.keyPem = pem;
        }
        return crypto.subtle.importKey('spki', pemToSpki(pem), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      })();
      this.keyPromise.catch(() => { this.keyPromise = undefined; });
    }
    return this.keyPromise;
  }

  /** Verifies a Privy access token. Throws AuthError(401) on anything wrong. */
  async verifyAccessToken(token: string): Promise<PrivyTokenClaims> {
    const bad = (why: string): never => { throw new AuthError(401, 'privy_token_invalid', why); };
    if (typeof token !== 'string' || token.length > 4096) bad('token missing or too long');
    const parts = token.split('.');
    if (parts.length !== 3) bad('not a JWT');
    const [h, p, s] = parts as [string, string, string];
    let header: Record<string, unknown>;
    let payload: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(b64urlToBytes(h)).toString('utf8'));
      payload = JSON.parse(Buffer.from(b64urlToBytes(p)).toString('utf8'));
    } catch {
      return bad('malformed JWT');
    }
    if (header.alg !== 'ES256') bad('unexpected algorithm');
    const sig = b64urlToBytes(s);
    if (sig.length !== 64) bad('bad signature length');
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await this.key(), sig, own(new TextEncoder().encode(`${h}.${p}`)));
    if (!ok) bad('signature does not verify');

    const nowSec = Math.floor(this.now() / 1000);
    if (payload.iss !== 'privy.io') bad('wrong issuer');
    const aud = payload.aud;
    if (!(aud === this.appId || (Array.isArray(aud) && aud.includes(this.appId)))) bad('wrong audience');
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec - this.skew) bad('token expired');
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + this.skew) bad('token issued in the future');
    if (typeof payload.nbf === 'number' && payload.nbf > nowSec + this.skew) bad('token not yet valid');
    if (typeof payload.sub !== 'string' || !payload.sub.startsWith('did:privy:')) bad('missing subject');
    return {
      userId: payload.sub as string,
      sessionId: typeof payload.sid === 'string' ? payload.sid : undefined,
      issuedAt: payload.iat as number,
      expiresAt: payload.exp as number,
    };
  }

  /** Reads the user's linked accounts from Privy (requires the app secret). */
  async getIdentity(userId: string): Promise<PrivyIdentity> {
    if (!/^did:privy:[A-Za-z0-9]{8,64}$/.test(userId)) throw new AuthError(401, 'privy_token_invalid', 'bad user id');
    const user = await this.getJson(`/api/v1/users/${encodeURIComponent(userId)}`);
    if (user.id !== userId) throw new AuthError(401, 'privy_user_unknown', 'Privy user mismatch');
    const accounts = Array.isArray(user.linked_accounts) ? (user.linked_accounts as Record<string, unknown>[]) : [];
    const wallets: PrivyLinkedWallet[] = [];
    let email: string | undefined;
    for (const a of accounts) {
      if (a.type === 'wallet' && a.chain_type === 'ethereum' && typeof a.address === 'string' && ADDRESS_RE.test(a.address)) {
        wallets.push({
          address: a.address as `0x${string}`,
          embedded: a.wallet_client_type === 'privy' || a.connector_type === 'embedded',
        });
      }
      if (a.type === 'email' && typeof a.address === 'string') email = a.address;
    }
    return { userId, wallets, ...(email ? { email } : {}) };
  }

  /**
   * Picks the wallet the session is for. A requested address must be linked to
   * the Privy user; otherwise the embedded wallet wins, then the first external one.
   */
  static chooseWallet(identity: PrivyIdentity, requested?: string): `0x${string}` {
    if (requested !== undefined) {
      if (!ADDRESS_RE.test(requested)) throw new AuthError(400, 'bad_request', 'address must be a 0x address');
      const hit = identity.wallets.find((w) => w.address.toLowerCase() === requested.toLowerCase());
      if (!hit) throw new AuthError(403, 'privy_wallet_not_linked', 'that wallet is not linked to this Privy account');
      return hit.address;
    }
    const pick = identity.wallets.find((w) => w.embedded) ?? identity.wallets[0];
    if (!pick) throw new AuthError(409, 'privy_no_wallet', 'create an embedded wallet first');
    return pick.address;
  }
}

/** Reads PRIVY_APP_ID / PRIVY_APP_SECRET / PRIVY_VERIFICATION_KEY / PRIVY_CLIENT_ID; null when unset. */
export function privyFromEnv(env: Record<string, string | undefined> = process.env): PrivyVerifier | null {
  if (!env.PRIVY_APP_ID && !env.PRIVY_APP_SECRET) return null;
  return new PrivyVerifier({
    appId: env.PRIVY_APP_ID ?? '',
    appSecret: env.PRIVY_APP_SECRET ?? '',
    ...(env.PRIVY_VERIFICATION_KEY ? { verificationKeyPem: env.PRIVY_VERIFICATION_KEY.replace(/\\n/g, '\n') } : {}),
    ...(env.PRIVY_CLIENT_ID ? { clientId: env.PRIVY_CLIENT_ID } : {}),
  });
}
