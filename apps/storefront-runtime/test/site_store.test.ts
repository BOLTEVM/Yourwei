import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQLITE_DOMAIN_SCHEMA_VERSION, SqliteDomainStore } from '@yourwei/domain-manager/sqlite_domain_store';
import { PageLayoutTreeSchema, atelierEarthTheme, type PageLayoutTree, type SiteManifest } from '@yourwei/site-builder';
import { SQLITE_SITE_SCHEMA_VERSION, SitePublishError, SqlitePublishedSiteStore, publishSite, type PublishLintIssue } from '../src/site_store';

const page = (storeId: string, slug: string, title = slug): PageLayoutTree =>
  PageLayoutTreeSchema.parse({
    pageId: `p_${slug}`, storeId, slug, title, themeConfig: atelierEarthTheme, seo: { title },
    header: { id: 'h', type: 'HEADER', order: 0, props: { logoText: title } },
    footer: { id: 'f', type: 'FOOTER', order: 1, props: {} },
    blocks: [],
  });

const manifest = (storeId: string, homeTitle: string): SiteManifest => ({
  storeId, storeName: 'Shop', pages: [page(storeId, 'home', homeTitle)], products: [], services: [],
  legal: {}, payments: { fiat: true, crypto: false },
});

const dirs: string[] = [];
const opened: Array<{ close(): void }> = [];
function dbFile(): string {
  const d = mkdtempSync(join(tmpdir(), 'yw-sites-'));
  dirs.push(d);
  return join(d, 'yourwei.db');
}
function open(path: string, opts?: ConstructorParameters<typeof SqlitePublishedSiteStore>[1]) {
  const s = new SqlitePublishedSiteStore(path, opts);
  opened.push(s);
  return s;
}

afterEach(() => {
  for (const s of opened.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('SqlitePublishedSiteStore', () => {
  it('publish makes a version live; versions list newest first', async () => {
    let t = 1000;
    const s = open(dbFile(), { now: () => t++ });
    expect(await s.getLive('s1')).toBeUndefined();
    const v1 = await s.publish(manifest('s1', 'One'), 'alice', 'first');
    const v2 = await s.publish(manifest('s1', 'Two'), 'bob');
    expect(v1).toEqual({ storeId: 's1', version: 1, publishedAt: 1000, publishedBy: 'alice', note: 'first' });
    expect(v2.version).toBe(2);
    expect((await s.getLive('s1'))!.pages[0]!.title).toBe('Two');
    expect((await s.listVersions('s1')).map((v) => v.version)).toEqual([2, 1]);
    expect(await s.listVersions('nobody')).toEqual([]);
  });

  it('refuses an invalid manifest and writes nothing', async () => {
    const s = open(dbFile());
    const bad = manifest('s1', 'x');
    bad.pages = [page('s1', 'about')];
    await expect(s.publish(bad, 'alice')).rejects.toBeInstanceOf(SitePublishError);
    const wrongStore = manifest('s1', 'x');
    wrongStore.pages = [page('s2', 'home')];
    await expect(s.publish(wrongStore, 'alice')).rejects.toThrow(/does not match/);
    expect(await s.listVersions('s1')).toEqual([]);
  });

  it('rollback republishes an old manifest as a new version', async () => {
    const s = open(dbFile());
    await s.publish(manifest('s1', 'One'), 'alice');
    await s.publish(manifest('s1', 'Two'), 'alice');
    const rb = await s.rollback('s1', 1, 'carol');
    expect(rb).toMatchObject({ version: 3, publishedBy: 'carol', note: 'rollback to v1' });
    expect((await s.getLive('s1'))!.pages[0]!.title).toBe('One');
    expect((await s.listVersions('s1')).map((v) => v.version)).toEqual([3, 2, 1]);
    await expect(s.rollback('s1', 99, 'carol')).rejects.toThrow(/no version 99/);
  });

  it('prunes to the newest N versions and never drops the live one', async () => {
    const s = open(dbFile(), { maxVersionsPerStore: 3 });
    for (let i = 1; i <= 6; i++) await s.publish(manifest('s1', `T${i}`), 'alice');
    expect((await s.listVersions('s1')).map((v) => v.version)).toEqual([6, 5, 4]);
    expect((await s.getLive('s1'))!.pages[0]!.title).toBe('T6');
    await s.publish(manifest('s2', 'Other'), 'alice'); // per store
    expect((await s.listVersions('s1')).length).toBe(3);
  });

  it('a second connection sees publishes from the first (shared file, live pointer)', async () => {
    const path = dbFile();
    const a = open(path);
    const b = open(path);
    await a.publish(manifest('s1', 'One'), 'alice');
    expect((await b.getLive('s1'))!.pages[0]!.title).toBe('One');
    await a.publish(manifest('s1', 'Two'), 'alice');
    expect((await b.getLive('s1'))!.pages[0]!.title).toBe('Two'); // cache follows the pointer
  });

  it('concurrent publishers on separate connections get unique, gapless versions', async () => {
    const path = dbFile();
    const conns = [open(path), open(path), open(path), open(path)];
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) => conns[i % conns.length]!.publish(manifest('s1', `T${i}`), `w${i % 4}`))
    );
    const versions = results.map((r) => r.version).sort((x, y) => x - y);
    expect(versions).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    const live = (await conns[0]!.listVersions('s1'))[0]!;
    expect(live.version).toBe(40);
  });

  it('concurrent publishers in separate processes do not collide', async () => {
    const path = dbFile();
    open(path); // migrate first
    const script = join(import.meta.dir, 'fixtures', 'publish_worker.ts');
    const procs = [0, 1, 2].map((w) => Bun.spawn(['bun', script, path, String(w), '10'], { stdout: 'pipe', stderr: 'pipe' }));
    const codes = await Promise.all(procs.map((p) => p.exited));
    const errs = await Promise.all(procs.map((p) => new Response(p.stderr).text()));
    expect(errs.filter(Boolean)).toEqual([]);
    expect(codes).toEqual([0, 0, 0]);
    const s = open(path);
    expect((await s.listVersions('s1')).map((v) => v.version).sort((x, y) => x - y)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  });

  it('shares the YOURWEI_DB_PATH file with the domain store without fighting over user_version', async () => {
    const path = dbFile();
    const domains = new SqliteDomainStore(path);
    opened.push(domains);
    const sites = open(path);
    await sites.publish(manifest('s1', 'One'), 'alice');
    sites.close();
    domains.close();
    // Reopen in the other order: neither refuses the file.
    const sites2 = open(path);
    const domains2 = new SqliteDomainStore(path);
    opened.push(domains2);
    expect((await sites2.getLive('s1'))!.pages[0]!.title).toBe('One');
    expect(domains2.all()).toEqual([]);
    // user_version belongs to the domain store; the site store never moves it.
    const uv = (sites2.db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
    expect(uv).toBe(SQLITE_DOMAIN_SCHEMA_VERSION);
    const row = sites2.db.query("SELECT version FROM yourwei_schema_versions WHERE component = 'published_sites'").get() as { version: number };
    expect(row.version).toBe(SQLITE_SITE_SCHEMA_VERSION);
  });
});

describe('publishSite', () => {
  const lintWith = (issues: PublishLintIssue[]) => () => issues;

  it('refuses when lint reports an error, returning the issues', async () => {
    const s = open(dbFile());
    const r = await publishSite(s, manifest('s1', 'One'), 'alice', lintWith([
      { severity: 'error', pageSlug: 'home', message: 'broken link /nowhere' },
      { severity: 'warning', message: 'no favicon' },
    ]));
    expect(r.ok).toBe(false);
    expect(r.issues.map((i) => i.message)).toEqual(['broken link /nowhere', 'no favicon']);
    expect(await s.listVersions('s1')).toEqual([]);
  });

  it('publishes with warnings', async () => {
    const s = open(dbFile());
    const r = await publishSite(s, manifest('s1', 'One'), 'alice', lintWith([{ severity: 'warning', message: 'no favicon' }]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.version.version).toBe(1);
    expect(r.issues).toHaveLength(1);
  });

  it('turns schema failures into error issues without calling lint', async () => {
    const s = open(dbFile());
    let called = false;
    const r = await publishSite(s, { storeId: 's1' }, 'alice', () => { called = true; return []; });
    expect(r.ok).toBe(false);
    expect(called).toBe(false);
    expect(r.issues.every((i) => i.severity === 'error')).toBe(true);
  });
});
