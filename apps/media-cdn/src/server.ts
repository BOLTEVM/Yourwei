/**
 * cdn.yourwei.store origin.
 *
 * Env:
 *   PORT              default 3023
 *   HOST              default 127.0.0.1 (put a TLS proxy / CDN in front)
 *   YOURWEI_DB_PATH   shared SQLite database (default ./data/yourwei.db)
 *   S3_BUCKET, S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION
 *                     object storage; when S3_BUCKET is unset, MEDIA_DIR
 *                     (default ./data/media) on local disk is used
 *   CDN_BASE_URL      public base for media URLs (default https://cdn.yourwei.store)
 */
import { createMediaService, storageFromEnv } from '@yourwei/media';
import { createMediaCdnHandler } from './cdn.js';

const env = process.env;
const storage = storageFromEnv(env);
const media = createMediaService({
  db: env.YOURWEI_DB_PATH || './data/yourwei.db',
  storage,
  ...(env.CDN_BASE_URL ? { cdnBaseUrl: env.CDN_BASE_URL } : {}),
});
const handler = createMediaCdnHandler({ media, storage });

const server = Bun.serve({
  port: Number(env.PORT || 3023),
  hostname: env.HOST || '127.0.0.1',
  fetch: handler,
});
console.log(`media-cdn listening on http://${server.hostname}:${server.port}`);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void server.stop();
    media.close();
    process.exit(0);
  });
}
