# @yourwei/media-cdn

Origin for `cdn.yourwei.store`. Run: `bun src/server.ts` (PORT 3023, HOST 127.0.0.1).

- `GET|HEAD /m/<storeId>/<id>.<ext>`: merchant uploads. Content type from the stored
  record, `Cache-Control: public, max-age=31536000, immutable` (ids are content
  hashes), strong ETag + 304, single-range 206/416, `nosniff`,
  `Content-Security-Policy: default-src 'none'`, `Cross-Origin-Resource-Policy: cross-origin`.
  A deleted record 404s even if its blob lingers.
- `GET|HEAD /templates/<path>`: labelled "REPLACE THIS IMAGE" placeholders for the
  starter templates, generated from `packages/site-builder/src/templates.ts` by
  `bun scripts/generate_template_placeholders.ts` (`--check` verifies none is missing).
  They are PNGs even where the URL says `.jpg`; Content-Type comes from the bytes.
- Anything else: 404.

Env: `YOURWEI_DB_PATH` (shared SQLite, default `./data/yourwei.db`), `S3_BUCKET`,
`S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION` (S3 via
`Bun.S3Client`); without `S3_BUCKET`, blobs live under `MEDIA_DIR` (default `./data/media`).
`CDN_BASE_URL` overrides the public base in returned URLs.

Uploads go through `createMediaUploadRoute` from `@yourwei/media`, mounted by the studio.
Validation: magic-byte type (PNG/JPEG/WebP/GIF/AVIF; SVG refused because it can carry
script), 10MB, max 12000px per side and 50M pixels, required alt text, per-store quota
(500MB / 2000 files) and rate limit. EXIF/XMP/text metadata is stripped losslessly;
AVIF carrying Exif/XMP is refused.

Not done: resizing/transcoding (needs sharp or an image service), so there is one
rendition per upload and no responsive `srcset`.
