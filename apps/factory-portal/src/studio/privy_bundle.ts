/**
 * Builds the browser bundle for "Continue with email" (privy_client_entry.ts)
 * once per process and serves it same-origin, so the studio CSP keeps
 * script-src to nonce'd scripts only. ~800 KB minified; only requested when a
 * merchant starts the email flow.
 */
import { join } from 'node:path';

export const PRIVY_CONNECT_ORIGINS = ['https://auth.privy.io', 'https://*.rpc.privy.systems'] as const;
export const PRIVY_FRAME_ORIGINS = ['https://auth.privy.io'] as const;

let cached: Promise<{ body: string; etag: string }> | null = null;

export function privyLoginBundle(): Promise<{ body: string; etag: string }> {
  if (!cached) {
    cached = (async () => {
      const r = await Bun.build({
        entrypoints: [join(import.meta.dir, 'privy_client_entry.ts')],
        target: 'browser',
        format: 'iife',
        minify: true,
      });
      if (!r.success || !r.outputs[0]) throw new Error(`privy bundle failed: ${r.logs.map(String).join('; ')}`);
      const body = await r.outputs[0].text();
      const etag = `"${new Bun.CryptoHasher('sha256').update(body).digest('hex').slice(0, 32)}"`;
      return { body, etag };
    })();
    cached.catch(() => { cached = null; });
  }
  return cached;
}
