import { describe, expect, it } from 'bun:test';
import {
  SITE_TEMPLATES,
  SiteManifestSchema,
  canPublish,
  createSiteFromTemplate,
  lintSiteForPublish,
  type LintIssue,
  type PageLayoutTree,
  type SiteManifest,
  type SiteProduct,
  type SiteService,
  type SiteTemplateId,
} from '../src/index.js';

const NOW = 1_760_000_000_000;
const MERCHANT = '0x1111111111111111111111111111111111111111' as const;
const ESCROW = '0x2222222222222222222222222222222222222222' as const;

function rawManifest(id: SiteTemplateId): SiteManifest {
  const home = createSiteFromTemplate(id, { storeId: 'store_lint', storeName: 'Kiln & Loom', now: NOW });
  return {
    storeId: 'store_lint',
    storeName: 'Kiln & Loom',
    pages: [home],
    products: [],
    services: [],
    legal: { privacy: true, terms: true, returns: true },
    payments: { fiat: true, crypto: true, merchantAddress: MERCHANT, chainId: 1, escrowAddress: ESCROW },
  };
}

/** What a merchant who finished editing a template would end up with. */
function cleanedManifest(id: SiteTemplateId): SiteManifest {
  const m = rawManifest(id);
  const home = structuredClone(m.pages[0]!) as PageLayoutTree;
  const products: SiteProduct[] = [];
  const services: SiteService[] = [];
  home.blocks = home.blocks.filter((b) => b.type !== 'TESTIMONIAL');
  home.blocks.forEach((b, i) => {
    switch (b.type) {
      case 'HERO':
        b.props.heading = 'Real pottery from our real studio';
        if (b.props.background.url) b.props.background.url = 'https://cdn.yourwei.store/m/store_lint/hero.jpg';
        break;
      case 'PRODUCT_GRID':
        b.props.products = b.props.products.map((p, j) => {
          const productId = `prod_${j}`;
          const mediaUrl = `https://cdn.yourwei.store/m/store_lint/p${j}.jpg`;
          products.push({ productId, slug: p.slug, title: p.title, description: 'Made here.', priceCents: p.basePriceCents, currency: 'USD', imageUrl: mediaUrl, imageAlt: p.altText, inventory: 5, kind: 'physical' });
          return { ...p, productId, mediaUrl };
        });
        break;
      case 'SERVICE_BOOKING':
        b.props.serviceId = 'svc_real';
        services.push({ serviceId: 'svc_real', title: b.props.title, durationMinutes: 60, depositCents: 1000, timezone: 'UTC' });
        break;
      case 'STORY':
        b.props.leadParagraph = 'I am Ana and I make every piece myself.';
        b.props.narrativeHtml = '<p>Our own story.</p>';
        b.props.gallery = b.props.gallery.map((g, j) => ({ ...g, url: `https://cdn.yourwei.store/m/store_lint/g${j}.jpg` }));
        break;
      case 'FAQ':
        b.props.items = b.props.items.map((it) => ({ ...it, answerHtml: `<p>Our real answer to: ${it.question}</p>` }));
        break;
      default:
        break;
    }
    b.order = i + 1;
  });
  // Nav links pointing at the removed reviews section would now be broken.
  home.header.props.navLinks = home.header.props.navLinks.filter((l) => !l.url.endsWith('_reviews'));
  home.footer.props.columns = home.footer.props.columns.map((c) => ({ ...c, links: c.links.filter((l) => !l.url.endsWith('_reviews')) }));
  return { ...m, pages: [home], products, services };
}

const errors = (issues: LintIssue[]) => issues.filter((i) => i.severity === 'error');

describe('lintSiteForPublish: template samples', () => {
  for (const t of SITE_TEMPLATES) {
    describe(t.name, () => {
      const m = rawManifest(t.id);
      const issues = lintSiteForPublish(m);
      const home = m.pages[0]!;
      const errs = errors(issues);

      it('blocks publishing', () => {
        expect(canPublish(issues)).toBe(false);
      });

      it('flags every sample testimonial with a count and the section name', () => {
        for (const b of home.blocks) {
          if (b.type !== 'TESTIMONIAL') continue;
          const count = b.props.testimonials.length;
          const msg = errs.find((e) => e.blockId === b.id && /sample review/.test(e.message));
          expect(msg?.message).toContain(`Replace the ${count} sample review`);
          expect(msg?.message).toContain(`'${b.props.headline}'`);
        }
      });

      it('flags sample products, sample services, placeholder images and writing prompts', () => {
        for (const b of home.blocks) {
          const forBlock = errs.filter((e) => e.blockId === b.id).map((e) => e.message).join('\n');
          if (b.type === 'PRODUCT_GRID') expect(forBlock).toContain(`${b.props.products.length} sample product`);
          if (b.type === 'SERVICE_BOOKING') expect(forBlock).toContain("template's sample service");
          if (b.type === 'STORY' && b.props.leadParagraph) expect(forBlock).toContain('writing prompt');
          if (b.type === 'FAQ') expect(forBlock).toContain("template's example");
          const json = JSON.stringify(b.props);
          if (json.includes('cdn.yourwei.store/templates/')) expect(forBlock).toContain('placeholder image');
        }
      });

      it('passes once the merchant has replaced every sample', () => {
        const clean = cleanedManifest(t.id);
        expect(() => SiteManifestSchema.parse(clean)).not.toThrow();
        const cleanIssues = lintSiteForPublish(clean);
        expect(errors(cleanIssues)).toEqual([]);
        expect(cleanIssues.filter((i) => i.severity === 'warning')).toEqual([]);
        expect(JSON.stringify(clean)).not.toContain('cdn.yourwei.store/templates/');
      });
    });
  }
});

describe('lintSiteForPublish: individual rules', () => {
  const base = () => cleanedManifest('artisan_atelier');

  it('flags default store names', () => {
    const m = base();
    m.storeName = 'Your Store';
    m.pages[0]!.header.props.logoText = 'My Shop';
    const msgs = errors(lintSiteForPublish(m)).map((e) => e.message);
    expect(msgs.some((x) => x.includes("still called 'Your Store'"))).toBe(true);
    expect(msgs.some((x) => x.includes("header still shows 'My Shop'"))).toBe(true);
  });

  it('flags empty product grids, missing alt text and non-positive prices', () => {
    const m = base();
    m.products[0]!.imageAlt = '';
    m.products[1]!.priceCents = 0;
    const grid = m.pages[0]!.blocks.find((b) => b.type === 'PRODUCT_GRID')!;
    if (grid.type === 'PRODUCT_GRID') grid.props.products[0]!.altText = '';
    const msgs = errors(lintSiteForPublish(m)).map((e) => e.message);
    expect(msgs.some((x) => x.includes('no description (alt text)') && x.includes(m.products[0]!.title))).toBe(true);
    expect(msgs.some((x) => x.includes(`'${m.products[1]!.title}' has no price`))).toBe(true);
    expect(msgs.some((x) => x.includes('1 product photo'))).toBe(true);
    if (grid.type === 'PRODUCT_GRID') grid.props.products = [];
    expect(errors(lintSiteForPublish(m)).some((e) => e.message.includes('has no products'))).toBe(true);
  });

  it('requires merchant and escrow addresses for crypto, legal pages for payments, and warns with no rail', () => {
    const m = base();
    m.payments = { fiat: false, crypto: true };
    m.legal = { privacy: true };
    const msgs = errors(lintSiteForPublish(m)).map((e) => e.message);
    expect(msgs.some((x) => x.includes('wallet address that receives payments and the escrow contract address are missing'))).toBe(true);
    expect(msgs.some((x) => x.includes('Terms of Sale, Returns & Refunds'))).toBe(true);
    m.payments = { fiat: false, crypto: false };
    const issues = lintSiteForPublish(m);
    expect(issues.some((i) => i.severity === 'warning' && i.message.includes('No payment method'))).toBe(true);
  });

  it('warns about SEO title and description', () => {
    const m = base();
    m.pages[0]!.seo.title = 'x'.repeat(80);
    m.pages[0]!.seo.description = '';
    const warns = lintSiteForPublish(m).filter((i) => i.severity === 'warning').map((i) => i.message);
    expect(warns.some((x) => x.includes('80 characters'))).toBe(true);
    expect(warns.some((x) => x.includes('no search-engine description'))).toBe(true);
    m.pages[0]!.seo.title = '';
    expect(lintSiteForPublish(m).some((i) => i.message.includes('no search-engine title'))).toBe(true);
  });

  it('flags broken internal links and accepts valid ones', () => {
    const m = base();
    const nav = m.pages[0]!.header.props.navLinks;
    nav.push(
      { id: 'n1', label: 'Gone', url: '/products/no-such-thing', isExternal: false, highlight: false, children: [] },
      { id: 'n2', label: 'About', url: '/about', isExternal: false, highlight: false, children: [] },
      { id: 'n3', label: 'Ok', url: `/products/${m.products[0]!.slug}`, isExternal: false, highlight: false, children: [] },
      { id: 'n4', label: 'Privacy', url: '/legal/privacy', isExternal: false, highlight: false, children: [] },
      { id: 'n5', label: 'Nowhere', url: '#nowhere', isExternal: false, highlight: false, children: [] },
      { id: 'n6', label: 'Ext', url: 'https://example.com/x', isExternal: true, highlight: false, children: [] },
    );
    const msgs = errors(lintSiteForPublish(m)).map((e) => e.message);
    expect(msgs.some((x) => x.includes("product 'no-such-thing'"))).toBe(true);
    expect(msgs.some((x) => x.includes("page 'about'"))).toBe(true);
    expect(msgs.some((x) => x.includes("'#nowhere'"))).toBe(true);
    expect(msgs.filter((x) => x.includes('menu link')).length).toBe(3);
    m.legal.privacy = false;
    expect(errors(lintSiteForPublish(m)).some((e) => e.message.includes("Privacy Policy page, which isn't turned on"))).toBe(true);
  });

  it('flags duplicate block ids', () => {
    const m = base();
    const blocks = m.pages[0]!.blocks;
    blocks[1]!.id = blocks[0]!.id;
    const dup = errors(lintSiteForPublish(m)).find((e) => e.message.includes('share the id'));
    expect(dup?.blockId).toBe(blocks[0]!.id);
    expect(dup?.pageSlug).toBe('home');
  });
});
