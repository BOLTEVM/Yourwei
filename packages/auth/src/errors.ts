export type AuthErrorCode =
  | 'unauthenticated'
  | 'forbidden'
  | 'bad_request'
  | 'invalid_message'
  | 'domain_mismatch'
  | 'uri_mismatch'
  | 'chain_not_allowed'
  | 'nonce_invalid'
  | 'message_expired'
  | 'message_not_yet_valid'
  | 'bad_signature'
  | 'csrf'
  | 'rate_limited'
  | 'conflict'
  | 'last_owner'
  | 'privy_disabled'
  | 'privy_token_invalid'
  | 'privy_user_unknown'
  | 'privy_unavailable'
  | 'privy_no_wallet'
  | 'privy_wallet_not_linked';

/** Every rejection the auth package raises. `status` maps straight to HTTP. */
export class AuthError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 429 | 502;
  readonly code: AuthErrorCode;
  constructor(status: AuthError['status'], code: AuthErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'AuthError';
    this.status = status;
    this.code = code;
  }
}

export function isAuthError(e: unknown): e is AuthError {
  return e instanceof AuthError;
}
