import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteDomainStore } from '@yourwei/domain-manager/sqlite_domain_store';
import { SITE_TEMPLATES, SiteManifestSchema, createSiteFromTemplate, type SiteManifest } from '@yourwei/site-builder';
import { DraftTooLargeError, STUDIO_DRAFTS_SCHEMA_VERSION, SqliteDraftStore } from '../src/index';

function manifest(storeId = 's1', storeName = 'Kiln'): SiteManifest {
  return SiteManifestSchema.parse({
    storeId,
    storeName,
    pages: [createSiteFromTemplate(SITE_TEMPLATES[0]!.id, { storeId, storeName })],
    products: [],
    services: [],
    legal: {},
    payments: { fiat: false, crypto: false },
  });
}

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'yw-drafts-'));
  path = join(dir, 'yourwei.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('SqliteDraftStore', () => {
  it('creates once, saves with compare-and-swap, and replaces unconditionally', () => {
    const s = new SqliteDraftStore(path);
    try {
      expect(s.create(manifest(), '0xabc', 'artisan_atelier')).toBe(true);
      expect(s.create(manifest(), '0xdef')).toBe(false);
      const rec = s.get('s1')!;
      expect(rec.revision).toBe(1);
      expect(rec.templateId).toBe('artisan_atelier');
      expect(rec.createdBy).toBe('0xabc');

      const next = { ...rec.draft, storeName: 'Kiln 2' };
      expect(s.save(next, 1, '0xabc')).toMatchObject({ ok: true, revision: 2 });
      const stale = s.save({ ...rec.draft, storeName: 'Lost' }, 1, '0xdef');
      expect(stale.ok).toBe(false);
      if (!stale.ok) {
        expect(stale.revision).toBe(2);
        expect(stale.draft.storeName).toBe('Kiln 2');
      }
      expect(s.replace({ ...rec.draft, storeName: 'Rolled' }, '0xabc').revision).toBe(3);
      expect(s.get('s1')!.draft.storeName).toBe('Rolled');
      expect(s.list()).toEqual([{ storeId: 's1', storeName: 'Rolled', revision: 3, updatedAt: expect.any(Number) }]);
      expect(() => s.save(manifest('nope'), 1, 'x')).toThrow(/No draft/);
    } finally {
      s.close();
    }
  });

  it('persists across reopen and shares the file with the domain store', () => {
    const a = new SqliteDraftStore(path);
    a.create(manifest(), '0xabc');
    a.save({ ...a.get('s1')!.draft, storeName: 'Saved' }, 1, '0xabc');
    a.close();
    const domains = new SqliteDomainStore(path);
    domains.close();
    const b = new SqliteDraftStore(path);
    try {
      expect(b.get('s1')).toMatchObject({ revision: 2, draft: { storeName: 'Saved' } });
    } finally {
      b.close();
    }
    const db = new Database(path, { readonly: true });
    try {
      const row = db.query("SELECT version FROM yourwei_schema_versions WHERE component = 'studio_drafts'").get() as { version: number };
      expect(row.version).toBe(STUDIO_DRAFTS_SCHEMA_VERSION);
    } finally {
      db.close();
    }
  });

  it('refuses a newer schema and oversized drafts', () => {
    const s = new SqliteDraftStore(path, { maxDraftBytes: 2048 });
    expect(() => s.create(manifest(), '0xabc')).toThrow(DraftTooLargeError);
    s.db.exec(`UPDATE yourwei_schema_versions SET version = ${STUDIO_DRAFTS_SCHEMA_VERSION + 1} WHERE component = 'studio_drafts'`);
    s.close();
    expect(() => new SqliteDraftStore(path)).toThrow(/newer than this build/);
  });
});
