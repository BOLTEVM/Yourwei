/**
 * Every rejection the media pipeline makes is a MediaError with a stable code
 * and the HTTP status the upload route should answer with.
 */
export type MediaErrorCode =
  | 'too_large'
  | 'empty'
  | 'unsupported_type'
  | 'svg_rejected'
  | 'polyglot'
  | 'corrupt'
  | 'dimensions_too_large'
  | 'decompression_bomb'
  | 'metadata_not_strippable'
  | 'alt_required'
  | 'invalid_store'
  | 'invalid_id'
  | 'invalid_key'
  | 'quota_bytes'
  | 'quota_count'
  | 'rate_limited'
  | 'not_found'
  | 'bad_request';

const STATUS: Record<MediaErrorCode, number> = {
  too_large: 413,
  empty: 400,
  unsupported_type: 415,
  svg_rejected: 415,
  polyglot: 422,
  corrupt: 422,
  dimensions_too_large: 422,
  decompression_bomb: 422,
  metadata_not_strippable: 422,
  alt_required: 400,
  invalid_store: 400,
  invalid_id: 400,
  invalid_key: 400,
  quota_bytes: 507,
  quota_count: 507,
  rate_limited: 429,
  not_found: 404,
  bad_request: 400,
};

export class MediaError extends Error {
  readonly code: MediaErrorCode;
  readonly status: number;
  constructor(code: MediaErrorCode, message: string) {
    super(message);
    this.name = 'MediaError';
    this.code = code;
    this.status = STATUS[code];
  }
}
