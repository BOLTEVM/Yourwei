import { describe, expect, it } from 'bun:test';
import {
  PageLayoutTreeSchema,
  SiteManifestSchema,
  atelierEarthTheme,
  enabledLegalPages,
  findPage,
  findProduct,
  formatSiteIssues,
  type PageLayoutTree,
  type SiteManifest,
} from '../src/index';

const page = (storeId: string, slug: string): PageLayoutTree =>
  PageLayoutTreeSchema.parse({
    pageId: `p_${slug}`, storeId, slug, title: slug, themeConfig: atelierEarthTheme,
    header: { id: `h_${slug}`, type: 'HEADER', order: 0, props: { logoText: 'Shop' } },
    footer: { id: `f_${slug}`, type: 'FOOTER', order: 1, props: {} },
    blocks: [],
  });

const base = (): SiteManifest => ({
  storeId: 's1',
  storeName: 'Shop',
  pages: [page('s1', 'home'), page('s1', 'about')],
  products: [
    { productId: 'p1', slug: 'mug', title: 'Mug', description: 'A mug', priceCents: 1800, currency: 'USD', kind: 'physical', inventory: 3 },
    { productId: 'p2', slug: 'ebook', title: 'Ebook', description: '', priceCents: 900, currency: 'USD', kind: 'digital', inventory: null },
  ],
  services: [{ serviceId: 'svc1', title: 'Lesson', durationMinutes: 60, depositCents: 2000, timezone: 'America/New_York' }],
  legal: { privacy: true, returns: false },
  payments: { fiat: true, crypto: false },
});

const issues = (m: unknown): string[] => {
  const r = SiteManifestSchema.safeParse(m);
  return r.success ? [] : formatSiteIssues(r.error);
};

describe('SiteManifestSchema', () => {
  it('accepts a valid manifest and round-trips through JSON', () => {
    const m = SiteManifestSchema.parse(JSON.parse(JSON.stringify(base())));
    expect(m.pages.map((p) => p.slug)).toEqual(['home', 'about']);
    expect(findPage(m, 'about')?.pageId).toBe('p_about');
    expect(findProduct(m, 'ebook')?.productId).toBe('p2');
    expect(enabledLegalPages(m)).toEqual(['privacy']);
  });

  it('requires a home page', () => {
    const m = base();
    m.pages = [page('s1', 'about')];
    expect(issues(m).join()).toMatch(/slug 'home' is required/);
  });

  it('refuses duplicate page slugs and reserved slugs', () => {
    const m = base();
    m.pages.push(page('s1', 'about'), page('s1', 'products'));
    const out = issues(m).join('\n');
    expect(out).toMatch(/duplicate page slug 'about'/);
    expect(out).toMatch(/'products' is reserved/);
  });

  it("refuses a home page (or any page) owned by another store", () => {
    const m = base();
    m.pages[0] = page('other', 'home');
    expect(issues(m).join()).toMatch(/home page storeId 'other' does not match/);
  });

  it('refuses duplicate product ids and slugs', () => {
    const m = base();
    m.products.push({ ...m.products[0]!, slug: 'mug-2' }, { ...m.products[1]!, productId: 'p3' });
    const out = issues(m).join('\n');
    expect(out).toMatch(/duplicate productId 'p1'/);
    expect(out).toMatch(/duplicate product slug 'ebook'/);
  });

  it('rejects unsafe product slugs, float prices, bad zones, non-https images', () => {
    const m = base();
    m.products[0] = { ...m.products[0]!, slug: '../etc', priceCents: 18.5, imageUrl: 'http://x.test/a.jpg' };
    m.services[0] = { ...m.services[0]!, timezone: 'Mars/Olympus' };
    const out = issues(m).join('\n');
    expect(out).toMatch(/products\.0\.slug/);
    expect(out).toMatch(/products\.0\.priceCents/);
    expect(out).toMatch(/products\.0\.imageUrl/);
    expect(out).toMatch(/IANA/);
  });

  it('crypto payments need a merchant address and chain id', () => {
    const m = base();
    m.payments = { fiat: false, crypto: true };
    expect(issues(m).join()).toMatch(/merchantAddress and chainId/);
    m.payments = { fiat: false, crypto: true, merchantAddress: '0x1111111111111111111111111111111111111111', chainId: 9 };
    expect(issues(m)).toEqual([]);
  });

  it('rejects unknown keys (strict) and bad store ids', () => {
    expect(issues({ ...base(), extra: 1 }).join()).toMatch(/Unrecognized key/);
    expect(issues({ ...base(), storeId: '../x' }).join()).toMatch(/storeId/);
  });
});
