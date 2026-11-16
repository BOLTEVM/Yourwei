import { readFileSync, statSync } from 'node:fs';

export interface StoreContact {
  email: string;
  storeName?: string;
}

/**
 * Who to tell about a store. Interim: a JSON file (YOURWEI_CONTACTS_FILE).
 * Wave 2 should back this with the merchant account/auth data instead.
 */
export interface ContactDirectory {
  contactFor(storeId: string): Promise<StoreContact | null>;
}

/**
 * Reads `{ "<storeId>": { "email": "...", "storeName": "..." } }`. The file is
 * re-read when its mtime changes, so ops can edit it without a restart. A
 * missing file means "no contacts" (jobs log and skip the email); a malformed
 * file throws so the misconfiguration is visible in the job log.
 */
export class JsonFileContactDirectory implements ContactDirectory {
  private cache: { mtimeMs: number; map: Map<string, StoreContact> } | undefined;
  constructor(private readonly path: string) {}

  private load(): Map<string, StoreContact> {
    let mtimeMs: number;
    try {
      mtimeMs = statSync(this.path).mtimeMs;
    } catch (e) {
      if ((e as { code?: string }).code === 'ENOENT') return new Map();
      throw e;
    }
    if (this.cache && this.cache.mtimeMs === mtimeMs) return this.cache.map;
    const raw = JSON.parse(readFileSync(this.path, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${this.path}: expected an object keyed by storeId`);
    const map = new Map<string, StoreContact>();
    for (const [storeId, v] of Object.entries(raw as Record<string, unknown>)) {
      const c = v as { email?: unknown; storeName?: unknown } | null;
      if (!c || typeof c.email !== 'string') throw new Error(`${this.path}: store ${storeId} has no email`);
      map.set(storeId, { email: c.email, ...(typeof c.storeName === 'string' ? { storeName: c.storeName } : {}) });
    }
    this.cache = { mtimeMs, map };
    return map;
  }

  async contactFor(storeId: string): Promise<StoreContact | null> {
    return this.load().get(storeId) ?? null;
  }
}

/** Static directory (tests, single-tenant installs). */
export class StaticContactDirectory implements ContactDirectory {
  constructor(private readonly map: Record<string, StoreContact>) {}
  async contactFor(storeId: string) { return this.map[storeId] ?? null; }
}
