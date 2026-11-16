import { describe, expect, it } from 'bun:test';
import { StorePoliciesSchema } from '@yourwei/core';
import {
  HtmlCompiler,
  THEME_ARCHETYPES,
  ZeroTrackerGuard,
  createSiteFromTemplate,
  exportSiteBundle,
  generateLegalPage,
  generateNotFoundPage,
  generateProductPage,
  lintSiteForPublish,
  safeJsonLd,
  type SiteManifest,
  type SiteProduct,
} from '../src/index.js';

const NOW = 1_760_000_000_000;
const HOSTILE = '</script><script>alert(1)</script><img src=x onerror=alert(2)>';

function manifest(): SiteManifest {
  const home = createSiteFromTemplate('artisan_atelier', { storeId: 'store_pages', storeName: 'Kiln & Loom', now: NOW });
  return {
    storeId: 'store_pages',
    storeName: 'Kiln & Loom',
    pages: [home],
    products: [
      { productId: 'prod_mug', slug: 'mug', title: 'Speckled Mug', description: 'A mug.\n\nDishwasher safe.', priceCents: 123456, currency: 'USD', imageUrl: 'https://cdn.yourwei.store/m/store_pages/mug.jpg', imageAlt: 'A speckled mug', inventory: 7, kind: 'physical' },
      { productId: 'prod_gone', slug: 'gone', title: 'Sold Bowl', description: '', priceCents: 900, currency: 'USD', inventory: 0, kind: 'physical' },
    ],
    services: [],
    legal: { privacy: true, terms: true, returns: true },
    payments: { fiat: true, crypto: false },
  };
}

function policies(extra: Record<string, unknown> = {}) {
  return StorePoliciesSchema.parse({
    storeId: 'store_pages',
    returnPolicy: {},
    shippingPolicy: {},
    privacyPolicy: { zeroTrackingPromise: true, noThirdPartyAnalytics: true },
    disputeResolution: {},
    updatedAt: new Date('2026-11-01T12:00:00Z'),
    ...extra,
  });
}

function assertNoTrackers(html: string) {
  for (const d of ZeroTrackerGuard.FORBIDDEN_TRACKER_DOMAINS) expect(html.toLowerCase()).not.toContain(d);
  expect(html).not.toMatch(/<script[^>]+src=/i);
}

function jsonLdBlocks(html: string): string[] {
  return [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((x) => x[1]!);
}

describe('generateProductPage', () => {
  const m = manifest();
  const theme = THEME_ARCHETYPES.ATELIER_EARTH;

  it('builds a full page with the home header/footer and a PRODUCT_DETAIL block', () => {
    const page = generateProductPage(m, m.products[0]!, theme);
    expect(page.slug).toBe('product-mug');
    expect(page.header.props.logoText).toBe('Kiln & Loom');
    expect(page.header.props.navLinks.every((l) => !l.url.startsWith('#'))).toBe(true);
    expect(page.footer.props.storeName).toBe('Kiln & Loom');
    expect(page.blocks.map((b) => b.type)).toEqual(['PRODUCT_DETAIL']);
  });

  it('compiles with price, alt text, cart hooks and valid Product JSON-LD', () => {
    const { html } = HtmlCompiler.compile(generateProductPage(m, m.products[0]!, theme));
    assertNoTrackers(html);
    expect(html).toContain('$1,234.56');
    expect(html).toContain('alt="A speckled mug"');
    expect(html).toContain('data-action="add-to-cart"');
    expect(html).toContain('data-product-id="prod_mug"');
    expect(html).toContain('data-price-cents="123456"');
    const ld = jsonLdBlocks(html).map((s) => JSON.parse(s)).find((o) => o['@type'] === 'Product');
    expect(ld.name).toBe('Speckled Mug');
    expect(ld.offers['@type']).toBe('Offer');
    expect(ld.offers.price).toBe('1234.56');
    expect(ld.offers.priceCurrency).toBe('USD');
    expect(ld.offers.availability).toBe('https://schema.org/InStock');
  });

  it('shows sold-out messaging and no add-to-cart when inventory is 0', () => {
    const { html } = HtmlCompiler.compile(generateProductPage(m, m.products[1]!, theme));
    expect(html).toContain('Sold out');
    expect(html).not.toContain('data-action="add-to-cart" data-product-id="prod_gone"');
    const ld = jsonLdBlocks(html).map((s) => JSON.parse(s)).find((o) => o['@type'] === 'Product');
    expect(ld.offers.availability).toBe('https://schema.org/OutOfStock');
  });

  it('escapes hostile product fields in HTML and JSON-LD', () => {
    const evil: SiteProduct = { ...m.products[0]!, title: HOSTILE, description: HOSTILE, imageAlt: HOSTILE };
    const { html } = HtmlCompiler.compile(generateProductPage(m, evil, theme));
    expect(html).not.toContain('<script>alert(1)');
    expect(html).not.toContain('<img src=x');
    const blocks = jsonLdBlocks(html);
    for (const b of blocks) expect(b).not.toContain('</script');
    const ld = blocks.map((s) => JSON.parse(s)).find((o) => o['@type'] === 'Product');
    expect(ld.name).toBe(HOSTILE);
    expect(ld.description).toBe(HOSTILE);
  });

  it('safeJsonLd output is valid JSON with no markup characters', () => {
    const s = safeJsonLd({ a: '</script><!--&', b: String.fromCharCode(0x2028) });
    expect(s).not.toMatch(/[<>&]/);
    expect(JSON.parse(s)).toEqual({ a: '</script><!--&', b: String.fromCharCode(0x2028) });
  });
});

describe('generateNotFoundPage', () => {
  it('links home and to products and compiles cleanly', () => {
    const m = manifest();
    m.storeName = HOSTILE;
    const page = generateNotFoundPage(m);
    expect(page.seo.robots).toContain('noindex');
    const { html } = HtmlCompiler.compile(page);
    assertNoTrackers(html);
    expect(html).toContain('Page not found');
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/products/mug"');
    expect(html).toMatch(/href="\/#yw-block-artisan_atelier_catalog"/);
    expect(html).not.toContain('<script>alert(1)');
  });
});

describe('generateLegalPage', () => {
  for (const kind of ['privacy', 'terms', 'returns'] as const) {
    it(`${kind}: contact email, effective date, review disclaimer, escaped, no trackers`, () => {
      const page = generateLegalPage(kind, {
        storeName: HOSTILE,
        policies: policies({ customTerms: HOSTILE }),
        contactEmail: 'hello@kilnandloom.example',
        theme: THEME_ARCHETYPES.CLEAN_MINIMAL,
      });
      const { html } = HtmlCompiler.compile(page);
      assertNoTrackers(html);
      expect(html).toContain('hello@kilnandloom.example');
      expect(html).toContain('href="mailto:hello@kilnandloom.example"');
      expect(html).toContain('Effective date: 2026-11-01');
      expect(html).toContain('must review it with a lawyer');
      expect(html).toContain('not legal advice');
      expect(html).not.toContain('<script>alert(1)');
      expect(html).not.toContain('<img src=x');
    });
  }

  it('describes escrow release by buyer or delivery oracle and the timeout refund', () => {
    const page = generateLegalPage('terms', { storeName: 'Kiln & Loom', policies: policies(), contactEmail: 'a@b.co', theme: THEME_ARCHETYPES.CLEAN_MINIMAL });
    const { html } = HtmlCompiler.compile(page);
    expect(html).toContain('confirming in your wallet that you received your order');
    expect(html).toContain('delivery oracle');
    expect(html).toContain('claim a full refund');
    expect(html).toContain('14 days');
  });

  it('reflects the return policy and rejects an invalid email', () => {
    const p = policies({ returnPolicy: { acceptsReturns: true, returnWindowDays: 30, buyerPaysReturnShipping: false, restockingFeePercentage: 10 } });
    const { html } = HtmlCompiler.compile(generateLegalPage('returns', { storeName: 'K', policies: p, contactEmail: 'a@b.co', theme: THEME_ARCHETYPES.CLEAN_MINIMAL }));
    expect(html).toContain('within 30 days of delivery');
    expect(html).toContain('restocking fee of 10%');
    expect(html).toContain('We cover the cost of return shipping');
    expect(() => generateLegalPage('privacy', { storeName: 'K', policies: p, contactEmail: 'not-an-email', theme: THEME_ARCHETYPES.CLEAN_MINIMAL })).toThrow();
  });

  it('never makes jurisdiction claims', () => {
    for (const kind of ['privacy', 'terms', 'returns'] as const) {
      const { html } = HtmlCompiler.compile(generateLegalPage(kind, { storeName: 'K', policies: policies(), contactEmail: 'a@b.co', theme: THEME_ARCHETYPES.CLEAN_MINIMAL }));
      expect(html).not.toMatch(/\b(GDPR|CCPA|governed by the laws of|California|European Union)\b/);
    }
  });
});

describe('exportSiteBundle', () => {
  it('exports manifest, pages, products, media and legal text as JSON', () => {
    const m = manifest();
    const bundle = exportSiteBundle(m, [{ version: 1, publishedAt: NOW, publishedBy: '0xabc' }, { version: 2, publishedAt: NOW + 1, publishedBy: '0xabc' }], {
      policies: policies(),
      contactEmail: 'hello@kilnandloom.example',
      now: NOW,
    });
    const round = JSON.parse(JSON.stringify(bundle));
    expect(round.format).toBe('yourwei.site-bundle');
    expect(round.formatVersion).toBe(1);
    expect(round.manifest.storeId).toBe('store_pages');
    expect(round.pages[0].path).toBe('/');
    expect(round.products.map((p: { path: string }) => p.path)).toEqual(['/products/mug', '/products/gone']);
    expect(round.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    const urls = round.media.map((x: { url: string }) => x.url);
    expect(urls).toContain('https://cdn.yourwei.store/m/store_pages/mug.jpg');
    expect(urls).toContain('https://cdn.yourwei.store/templates/artisan_atelier/hero.jpg');
    expect(round.legal).toHaveLength(3);
    for (const l of round.legal) {
      expect(l.text).toContain('hello@kilnandloom.example');
      expect(l.text).toContain('must review it with a lawyer');
    }
  });

  it('marks legal text as unavailable when policies are not supplied', () => {
    const bundle = exportSiteBundle(manifest());
    expect(bundle.legal.every((l) => l.text === null && typeof l.note === 'string')).toBe(true);
  });
});

describe('generated pages pass the publish lint', () => {
  it('a manifest carrying generated product and legal pages has no new errors from them', () => {
    const m = manifest();
    const page = generateProductPage(m, m.products[0]!, THEME_ARCHETYPES.ATELIER_EARTH);
    const issues = lintSiteForPublish({ ...m, pages: [...m.pages, page] }).filter((i) => i.pageSlug === page.slug && i.severity === 'error');
    expect(issues).toEqual([]);
  });
});
