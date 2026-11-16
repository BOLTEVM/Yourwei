import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { PageLayoutTreeSerializer, type PageLayoutTree } from '@yourwei/site-builder';
import type { LayoutStore } from './edge_handler';

const STORE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Reads published layouts from `<dir>/<storeId>.json`, validated against
 * PageLayoutTreeSchema. Parsed trees are cached per file mtime, so a publish
 * that rewrites the file is picked up on the next request.
 *
 * Store ids are restricted to [A-Za-z0-9_-] so a hostile id can never escape
 * the directory.
 */
export class FileLayoutStore implements LayoutStore {
  private readonly dir: string;
  private readonly cache = new Map<string, { mtimeMs: number; tree: PageLayoutTree }>();

  constructor(dir: string, private readonly maxEntries = 1_000) {
    this.dir = resolve(dir);
  }

  async getPublishedLayout(storeId: string): Promise<PageLayoutTree | undefined> {
    if (!STORE_ID_RE.test(storeId)) return undefined;
    const file = join(this.dir, `${storeId}.json`);
    let mtimeMs: number;
    try {
      mtimeMs = (await stat(file)).mtimeMs;
    } catch {
      this.cache.delete(storeId);
      return undefined;
    }
    const hit = this.cache.get(storeId);
    if (hit && hit.mtimeMs === mtimeMs) return hit.tree;

    const tree = PageLayoutTreeSerializer.deserialize(await readFile(file, 'utf8'));
    if (tree.storeId !== storeId) return undefined;
    this.cache.delete(storeId);
    this.cache.set(storeId, { mtimeMs, tree });
    while (this.cache.size > this.maxEntries) this.cache.delete(this.cache.keys().next().value as string);
    return tree;
  }
}
