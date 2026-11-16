import { describe, expect, it } from 'bun:test';
import { HtmlCompiler, SITE_TEMPLATES, createSiteFromTemplate } from '@yourwei/site-builder';
import { annotateEditableText, buildPreviewBridgeScript, generateBlockFormSchemas, injectPreviewBridge } from '../src/index';

describe('preview bridge', () => {
  it('marks verbatim text fields of each block and nothing inside scripts', () => {
    const page = createSiteFromTemplate(SITE_TEMPLATES[0]!.id, { storeId: 's1', storeName: 'Kiln <Works> & Co' });
    const html = HtmlCompiler.compile(page, { nonce: 'n'.repeat(24), enableAntiScraping: false }).html;
    const out = annotateEditableText(html, page, generateBlockFormSchemas());
    const hero = page.blocks.find((b) => b.type === 'HERO')!;
    expect(out).toContain(`data-yw-block="${hero.id}" data-yw-path="props.heading"`);
    expect(out).toContain(`data-yw-block="${page.header.id}" data-yw-path="props.logoText"`);
    const faq = page.blocks.find((b) => b.type === 'FAQ');
    if (faq) expect(out).toContain(`data-yw-block="${faq.id}" data-yw-path="props.items.0.question"`);
    // Annotations only add attributes: stripping them gives back the compiled page.
    expect(out.replace(/ data-yw-edit="1" data-yw-block="[^"]*" data-yw-path="[^"]*"( data-yw-multiline="1")?/g, '')).toBe(html);
    expect(/<script[^>]*data-yw-edit/.test(out)).toBe(false);
  });

  it('injects a nonce\'d script that posts only to the studio origin and escapes its config', () => {
    const out = injectPreviewBridge('<html><head></head><body><p>x</p></body></html>', {
      nonce: 'abcdefghijklmnop',
      studioOrigin: 'https://studio.test',
      page: 'page:home</script><script>alert(1)',
    });
    expect(out).toContain('<script nonce="abcdefghijklmnop">');
    expect(out).toContain('"https://studio.test"');
    expect(out).not.toContain('</script><script>alert(1)');
    expect(out.indexOf('<script nonce')).toBeLessThan(out.indexOf('</body>'));
    const js = buildPreviewBridgeScript({ studioOrigin: 'https://studio.test', page: 'page:home' });
    expect(js).toContain("postMessage(m, C.origin)");
    expect(js).not.toContain("'*'");
    expect(() => new Function(js)).not.toThrow();
  });
});
