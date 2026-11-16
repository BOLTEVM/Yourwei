import { describe, expect, it } from 'bun:test';
import {
  HtmlCompiler,
  PageLayoutTreeSchema,
  PageLayoutTreeSerializer,
  SITE_TEMPLATES,
  ZeroTrackerGuard,
  createSiteFromTemplate,
  type SiteTemplateId,
} from '../src/index.js';

const NOW = 1_760_000_000_000;

function allBlockIds(tree: ReturnType<typeof createSiteFromTemplate>): string[] {
  return [tree.header.id, ...tree.blocks.map((b) => b.id), tree.footer.id];
}

describe('Starter site templates', () => {
  it('exposes the four starter templates with matching theme archetypes', () => {
    expect(SITE_TEMPLATES.map((t) => t.id)).toEqual([
      'artisan_atelier',
      'minimalist_boutique',
      'tech_service_agency',
      'independent_creator',
    ]);
    for (const t of SITE_TEMPLATES) {
      expect(t.name.length).toBeGreaterThan(0);
      expect(t.description.length).toBeGreaterThan(0);
    }
  });

  for (const template of SITE_TEMPLATES) {
    describe(template.name, () => {
      const storeName = `Test Store ${template.id}`;
      const tree = createSiteFromTemplate(template.id, { storeId: 'store_test', storeName, now: NOW });

      it('parses against PageLayoutTreeSchema and uses the template archetype', () => {
        expect(() => PageLayoutTreeSchema.parse(tree)).not.toThrow();
        expect(tree.themeConfig.archetype).toBe(template.themeArchetype);
        expect(tree.storeId).toBe('store_test');
        expect(tree.createdAt).toBe(NOW);
        expect(tree.updatedAt).toBe(NOW);
      });

      it('has header, footer, at least 4 body blocks and category-appropriate blocks', () => {
        expect(tree.header.type).toBe('HEADER');
        expect(tree.footer.type).toBe('FOOTER');
        expect(tree.blocks.length).toBeGreaterThanOrEqual(4);
        const types = tree.blocks.map((b) => b.type);
        if (template.category === 'physical' || template.category === 'mixed') {
          expect(types).toContain('PRODUCT_GRID');
        }
        if (template.category === 'service' || template.category === 'mixed') {
          expect(types).toContain('SERVICE_BOOKING');
        }
      });

      it('has unique block ids', () => {
        const ids = allBlockIds(tree);
        expect(new Set(ids).size).toBe(ids.length);
      });

      it('marks every testimonial as unverified sample content', () => {
        for (const block of tree.blocks) {
          if (block.type !== 'TESTIMONIAL') continue;
          expect(block.props.filterVerifiedOnly).toBe(false);
          for (const t of block.props.testimonials) {
            expect(t.verification.isVerifiedBuyer).toBe(false);
            expect(t.authorName.toLowerCase()).toContain('sample');
          }
        }
      });

      it('compiles to HTML with no tracker content and contains the store name', () => {
        const result = HtmlCompiler.compile(tree);
        expect(result.html).toContain('<!DOCTYPE html>');
        expect(result.html).toContain(storeName);
        expect(ZeroTrackerGuard.containsTrackerDomain(result.html)).toBe(false);
        expect(result.html).not.toContain('Zero-Tracker Guard: Removed');
        expect(result.html).not.toContain('#disallowed-scheme');
        expect(result.html.toLowerCase()).not.toContain('lorem ipsum');
        for (const block of tree.blocks) {
          expect(result.html).toContain(`id="yw-block-${block.id}"`);
        }
      });

      it('every #anchor href resolves to an element id in the same compiled HTML', () => {
        for (const payments of [{ fiat: false, crypto: false }, { fiat: true, crypto: true }]) {
          const { html } = HtmlCompiler.compile(tree, { payments });
          const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!));
          const anchors = [...html.matchAll(/\shref="#([^"]*)"/g)].map((m) => m[1]!);
          expect(anchors.length).toBeGreaterThan(0);
          const broken = anchors.filter((a) => !ids.has(a));
          expect(broken).toEqual([]);
        }
        // Nav and footer links are rewritten to the compiler's ids, not left as '#catalog'.
        for (const l of tree.header.props.navLinks) expect(l.url).toMatch(/^#yw-block-/);
      });

      it('round-trips through PageLayoutTreeSerializer', () => {
        const json = PageLayoutTreeSerializer.serialize(tree);
        const restored = PageLayoutTreeSerializer.deserialize(json);
        expect(restored).toEqual(tree);
      });

      it('returns independent trees on each call', () => {
        const a = createSiteFromTemplate(template.id, { storeId: 's1', storeName: 'A', now: NOW });
        const b = createSiteFromTemplate(template.id, { storeId: 's1', storeName: 'A', now: NOW });
        expect(a).toEqual(b);
        (a.blocks[0]!.props as Record<string, unknown>).heading = 'changed';
        a.themeConfig.archetype = 'CLEAN_MINIMAL';
        expect(b).not.toEqual(a);
        const c = createSiteFromTemplate(template.id, { storeId: 's1', storeName: 'A', now: NOW });
        expect(c).toEqual(b);
      });
    });
  }

  it('escapes HTML special characters in the store name', () => {
    const storeName = `Tom & Jerry's <script>alert("x")</script> Shop`;
    for (const template of SITE_TEMPLATES) {
      const tree = createSiteFromTemplate(template.id, { storeId: 'store_x', storeName, now: NOW });
      const { html } = HtmlCompiler.compile(tree);
      expect(html).not.toContain('<script>alert(');
      expect(html).not.toContain(storeName);
      expect(html).toContain('Tom &amp; Jerry&#39;s &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; Shop');
    }
  });

  it('honours pageId and trims the store name', () => {
    const tree = createSiteFromTemplate('tech_service_agency', {
      storeId: 'store_y',
      storeName: '  Northwind Labs  ',
      pageId: 'page_custom',
      now: NOW,
    });
    expect(tree.pageId).toBe('page_custom');
    expect(tree.title).toBe('Northwind Labs');
    expect(tree.header.props.logoText).toBe('Northwind Labs');
    expect(tree.footer.props.storeName).toBe('Northwind Labs');
  });

  it('truncates very long store names in the SEO title only', () => {
    const longName = 'A'.repeat(100);
    const tree = createSiteFromTemplate('minimalist_boutique', { storeId: 's', storeName: longName, now: NOW });
    expect(tree.seo.title.length).toBe(70);
    expect(tree.title).toBe(longName);
  });

  it('throws for an unknown template id', () => {
    expect(() =>
      createSiteFromTemplate('not_a_template' as SiteTemplateId, { storeId: 's', storeName: 'X' }),
    ).toThrow(/Unknown site template id/);
  });

  it('rejects an empty store name', () => {
    expect(() => createSiteFromTemplate('artisan_atelier', { storeId: 's', storeName: '   ' })).toThrow();
  });
});
