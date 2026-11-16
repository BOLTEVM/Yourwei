import { describe, expect, it } from 'bun:test';
import { UI_LIB, buildUiLibSource, type FormField, type UiLib } from '../src/studio/ui/logic.js';

/** The lib exactly as the browser gets it: proves every helper is self-contained. */
const shipped = new Function(buildUiLibSource() + '\nreturn lib;')() as UiLib;

function draft(): any {
  const page = (slug: string, title: string) => ({
    version: '1.0.0', pageId: 'p_' + slug, storeId: 'shop', slug, title,
    seo: { title, description: '', keywords: [], robots: 'index, follow' },
    themeConfig: { archetype: 'X' },
    header: { id: 'hdr', type: 'HEADER', order: 0, visible: true, props: { logoText: 'Old Name', navLinks: [] } },
    blocks: [
      { id: 'hero_1', type: 'HERO', order: 0, visible: true, props: { heading: 'Hello', primaryCta: { label: 'Go', href: '/' } } },
      { id: 'faq_1', type: 'FAQ', order: 1, visible: true, props: { headline: 'FAQ', items: [{ question: 'Q1', answerHtml: '<p>A</p>' }] } },
      { id: 'grid_1', type: 'PRODUCT_GRID', order: 2, visible: true, props: { heading: 'Shop', products: [] } },
    ],
    footer: { id: 'ftr', type: 'FOOTER', order: 0, visible: true, props: { storeName: 'Old Name' } },
    createdAt: 1, updatedAt: 1,
  });
  return {
    storeId: 'shop', storeName: 'Old Name',
    pages: [page('home', 'Home'), page('about', 'About')],
    products: [{ productId: 'prod_a', slug: 'mug', title: 'Blue Mug', description: '', priceCents: 1200, currency: 'USD', kind: 'physical', imageUrl: 'https://cdn.yourwei.store/m/shop/a.jpg', imageAlt: 'A blue mug' }],
    services: [],
    legal: {},
    payments: { fiat: false, crypto: false },
  };
}

for (const [name, lib] of [['module', UI_LIB], ['shipped', shipped]] as const) {
  describe(`studio ui logic (${name})`, () => {
    describe('history', () => {
      it('undoes and redoes snapshots', () => {
        let h = lib.historyCreate(100);
        h = lib.historyRecord(h, 'A', null, 0);
        h = lib.historyRecord(h, 'B', null, 10);
        const u = lib.historyUndo(h, 'C')!;
        expect(u.snapshot).toBe('B');
        const u2 = lib.historyUndo(u.history, 'B')!;
        expect(u2.snapshot).toBe('A');
        expect(lib.historyUndo(u2.history, 'A')).toBeNull();
        const r = lib.historyRedo(u2.history, 'A')!;
        expect(r.snapshot).toBe('B');
        const r2 = lib.historyRedo(r.history, 'B')!;
        expect(r2.snapshot).toBe('C');
        expect(lib.historyRedo(r2.history, 'C')).toBeNull();
      });
      it('caps the stack at 100', () => {
        let h = lib.historyCreate(100);
        for (let i = 0; i < 150; i++) h = lib.historyRecord(h, 'S' + i, null, i * 5000);
        expect(h.past.length).toBe(100);
        expect(h.past[0]).toBe('S50');
      });
      it('coalesces typing in one field, not across fields or after a pause', () => {
        let h = lib.historyCreate();
        h = lib.historyRecord(h, 'A', 'f1', 0);
        h = lib.historyRecord(h, 'Ab', 'f1', 500);
        h = lib.historyRecord(h, 'Abc', 'f1', 900);
        expect(h.past).toEqual(['A']);
        h = lib.historyRecord(h, 'Abcd', 'f2', 1000);
        expect(h.past).toEqual(['A', 'Abcd']);
        h = lib.historyRecord(h, 'X', 'f2', 9000);
        expect(h.past).toEqual(['A', 'Abcd', 'X']);
      });
      it('a new change clears redo', () => {
        let h = lib.historyRecord(lib.historyCreate(), 'A', null, 0);
        h = lib.historyUndo(h, 'B')!.history;
        expect(h.future.length).toBe(1);
        h = lib.historyRecord(h, 'A', null, 1);
        expect(h.future.length).toBe(0);
      });
    });

    describe('money', () => {
      it('parses dollars to integer cents without floats', () => {
        expect(lib.dollarsToCents('12')).toBe(1200);
        expect(lib.dollarsToCents('12.5')).toBe(1250);
        expect(lib.dollarsToCents('$1,234.56')).toBe(123456);
        expect(lib.dollarsToCents('0.29')).toBe(29);
        expect(lib.dollarsToCents('.05')).toBe(5);
        expect(lib.dollarsToCents('19.99')).toBe(1999);
        expect(lib.dollarsToCents(' 7. ')).toBe(700);
      });
      it('rejects bad amounts', () => {
        for (const bad of ['', 'abc', '-1', '1.234', '1e3', '12.3.4', '10000000000', null, undefined, {}]) {
          expect(lib.dollarsToCents(bad)).toBeNull();
        }
      });
      it('formats cents', () => {
        expect(lib.centsToDollars(123450)).toBe('1234.50');
        expect(lib.centsToDollars(5)).toBe('0.05');
        expect(lib.centsToDollars(0)).toBe('0.00');
        expect(lib.centsToDollars(1.5)).toBe('');
        expect(lib.formatPrice(123456789)).toBe('$1,234,567.89');
        for (const c of [0, 1, 99, 100, 1999, 123456]) expect(lib.dollarsToCents(lib.centsToDollars(c))).toBe(c);
      });
    });

    describe('validators', () => {
      it('checks addresses, emails, links, store ids, slugs', () => {
        expect(lib.isAddress('0x' + 'a'.repeat(40))).toBe(true);
        expect(lib.isAddress('0x123')).toBe(false);
        expect(lib.isEmail('me@shop.com')).toBe(true);
        expect(lib.isEmail('me@shop')).toBe(false);
        expect(lib.isSafeLink('/about')).toBe(true);
        expect(lib.isSafeLink('#faq')).toBe(true);
        expect(lib.isSafeLink('https://x.com/a')).toBe(true);
        expect(lib.isSafeLink('javascript:alert(1)')).toBe(false);
        expect(lib.isSafeLink('//evil.com')).toBe(false);
        expect(lib.isValidStoreId('my-shop_1')).toBe(true);
        expect(lib.isValidStoreId('a'.repeat(65))).toBe(false);
        expect(lib.storeIdFromName("Bob's Pottery & Co")).toBe('bobs-pottery-co');
        expect(lib.slugify('About Us', ['about-us'])).toBe('about-us-2');
        expect(lib.slugify('Products', [])).toBe('products-2');
        expect(lib.utf8ToHex('hi é')).toBe('0x686920c3a9');
      });
    });

    describe('applyDraftOp', () => {
      it('never mutates its input', () => {
        const d = draft();
        const before = JSON.stringify(d);
        const r = lib.applyDraftOp(d, { type: 'block.set', pageSlug: 'home', blockId: 'hero_1', path: 'props.heading', value: 'New' });
        expect(r.ok).toBe(true);
        expect(JSON.stringify(d)).toBe(before);
        if (r.ok) expect(r.draft.pages[0].blocks[0].props.heading).toBe('New');
      });
      it('adds, renames, moves and deletes pages; home is protected', () => {
        let d = draft();
        let r = lib.applyDraftOp(d, { type: 'page.add', title: 'Contact Us', pageId: 'pg_x', now: 5 });
        expect(r.ok).toBe(true);
        d = (r as any).draft;
        const np = d.pages[2];
        expect(np.slug).toBe('contact-us');
        expect(np.header).toEqual(d.pages[0].header);
        expect(np.blocks).toEqual([]);
        expect(np.storeId).toBe('shop');
        r = lib.applyDraftOp(d, { type: 'page.rename', slug: 'contact-us', title: 'Contact', newSlug: 'contact' });
        expect(r.ok && r.draft.pages[2].slug).toBe('contact');
        expect(lib.applyDraftOp(d, { type: 'page.rename', slug: 'contact-us', title: 'X', newSlug: 'about' }).ok).toBe(false);
        expect(lib.applyDraftOp(d, { type: 'page.rename', slug: 'contact-us', title: 'X', newSlug: 'legal' }).ok).toBe(false);
        expect(lib.applyDraftOp(d, { type: 'page.delete', slug: 'home' })).toEqual({ ok: false, error: "The home page can't be deleted." });
        r = lib.applyDraftOp(d, { type: 'page.delete', slug: 'about' });
        expect(r.ok && r.draft.pages.map((p: any) => p.slug)).toEqual(['home', 'contact-us']);
        r = lib.applyDraftOp(d, { type: 'page.move', from: 2, to: 0 });
        expect(r.ok && r.draft.pages[0].slug).toBe('contact-us');
        expect(lib.applyDraftOp(d, { type: 'page.move', from: 0, to: 9 }).ok).toBe(false);
        expect(lib.applyDraftOp(d, { type: 'page.add', title: '  ', pageId: 'x', now: 1 }).ok).toBe(false);
        expect(lib.applyDraftOp(d, { type: 'page.seo', slug: 'home', title: 'x'.repeat(71) }).ok).toBe(false);
      });
      it('adds, moves, duplicates and removes blocks with order renumbered', () => {
        const d = draft();
        let r = lib.applyDraftOp(d, { type: 'block.add', pageSlug: 'home', index: 1, block: { id: 'rt_1', type: 'RICH_TEXT', order: 0, visible: true, props: {} } });
        expect(r.ok).toBe(true);
        let pg = (r as any).draft.pages[0];
        expect(pg.blocks.map((b: any) => b.id)).toEqual(['hero_1', 'rt_1', 'faq_1', 'grid_1']);
        expect(pg.blocks.map((b: any) => b.order)).toEqual([0, 1, 2, 3]);
        r = lib.applyDraftOp(d, { type: 'block.move', pageSlug: 'home', from: 0, to: 2 });
        pg = (r as any).draft.pages[0];
        expect(pg.blocks.map((b: any) => b.id)).toEqual(['faq_1', 'grid_1', 'hero_1']);
        expect(pg.blocks.map((b: any) => b.order)).toEqual([0, 1, 2]);
        r = lib.applyDraftOp(d, { type: 'block.duplicate', pageSlug: 'home', blockId: 'faq_1', newId: 'faq_2' });
        pg = (r as any).draft.pages[0];
        expect(pg.blocks.map((b: any) => b.id)).toEqual(['hero_1', 'faq_1', 'faq_2', 'grid_1']);
        r = lib.applyDraftOp(d, { type: 'block.remove', pageSlug: 'home', blockId: 'faq_1' });
        expect((r as any).draft.pages[0].blocks.length).toBe(2);
        expect(lib.applyDraftOp(d, { type: 'block.remove', pageSlug: 'home', blockId: 'hdr' }).ok).toBe(false);
        expect(lib.applyDraftOp(d, { type: 'block.add', pageSlug: 'home', block: { id: 'hero_1', type: 'HERO' } }).ok).toBe(false);
        expect(lib.applyDraftOp(d, { type: 'block.add', pageSlug: 'home', block: { id: 'h2', type: 'HEADER' } }).ok).toBe(false);
      });
      it('sets nested, list and header fields by block-relative path and refuses unsafe paths', () => {
        const d = draft();
        let r = lib.applyDraftOp(d, { type: 'block.set', pageSlug: 'home', blockId: 'faq_1', path: 'props.items.0.question', value: 'Why?' });
        expect((r as any).draft.pages[0].blocks[1].props.items[0].question).toBe('Why?');
        r = lib.applyDraftOp(d, { type: 'block.set', pageSlug: 'home', blockId: 'hdr', path: 'props.logoText', value: 'Mine' });
        expect((r as any).draft.pages[0].header.props.logoText).toBe('Mine');
        r = lib.applyDraftOp(d, { type: 'block.set', pageSlug: 'home', blockId: 'hero_1', path: 'visible', value: false });
        expect((r as any).draft.pages[0].blocks[0].visible).toBe(false);
        r = lib.applyDraftOp(d, { type: 'block.set', pageSlug: 'home', blockId: 'hero_1', path: 'props.primaryCta.label', value: undefined });
        expect('label' in (r as any).draft.pages[0].blocks[0].props.primaryCta).toBe(false);
        for (const bad of ['props.__proto__.x', 'id', 'type', 'constructor.prototype', 'props.constructor.x', '']) {
          expect(lib.applyDraftOp(d, { type: 'block.set', pageSlug: 'home', blockId: 'hero_1', path: bad, value: 1 }).ok).toBe(false);
        }
        expect(({} as any).x).toBeUndefined();
      });
      it('fills a product grid from catalog products that have photos', () => {
        const r = lib.applyDraftOp(draft(), { type: 'grid.fill', pageSlug: 'home', blockId: 'grid_1' });
        const items = (r as any).draft.pages[0].blocks[2].props.products;
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ productId: 'prod_a', basePriceCents: 1200, mediaUrl: 'https://cdn.yourwei.store/m/shop/a.jpg', altText: 'A blue mug' });
        const d = draft();
        d.products[0].imageUrl = undefined;
        expect(lib.applyDraftOp(d, { type: 'grid.fill', pageSlug: 'home', blockId: 'grid_1' }).ok).toBe(false);
      });
      it('edits products and services with validation', () => {
        const d = draft();
        let r = lib.applyDraftOp(d, { type: 'product.add', productId: 'prod_b', title: 'Blue Mug' });
        const added = (r as any).draft.products[1];
        expect(added.slug).toBe('blue-mug');
        expect(added.priceCents).toBe(0);
        r = lib.applyDraftOp(d, { type: 'product.update', productId: 'prod_a', patch: { priceCents: 2500, inventory: null, title: 'Mug' } });
        expect((r as any).draft.products[0]).toMatchObject({ priceCents: 2500, inventory: null, title: 'Mug' });
        expect(lib.applyDraftOp(d, { type: 'product.update', productId: 'prod_a', patch: { priceCents: 12.5 } }).ok).toBe(false);
        expect(lib.applyDraftOp(d, { type: 'product.update', productId: 'prod_a', patch: { currency: 'EUR' } }).ok).toBe(false);
        expect(lib.applyDraftOp(d, { type: 'product.update', productId: 'prod_a', patch: { kind: 'service' } }).ok).toBe(false);
        r = lib.applyDraftOp(d, { type: 'product.update', productId: 'prod_a', patch: { imageUrl: '', imageAlt: '' } });
        expect('imageUrl' in (r as any).draft.products[0]).toBe(false);
        r = lib.applyDraftOp(d, { type: 'product.remove', productId: 'prod_a' });
        expect((r as any).draft.products).toHaveLength(0);
        r = lib.applyDraftOp(d, { type: 'service.add', serviceId: 'svc_1', timezone: 'Europe/Paris' });
        expect((r as any).draft.services[0]).toMatchObject({ serviceId: 'svc_1', durationMinutes: 60, depositCents: 0, timezone: 'Europe/Paris' });
        const d2 = (r as any).draft;
        expect(lib.applyDraftOp(d2, { type: 'service.update', serviceId: 'svc_1', patch: { durationMinutes: 0 } }).ok).toBe(false);
        expect(lib.applyDraftOp(d2, { type: 'service.update', serviceId: 'svc_1', patch: { depositCents: 500 } }).ok).toBe(true);
      });
      it('updates settings: store name syncs header/footer, policies get full defaults, payments validated', () => {
        const d = draft();
        let r = lib.applyDraftOp(d, { type: 'store.set', field: 'storeName', value: 'Clay Co' });
        const nd = (r as any).draft;
        expect(nd.storeName).toBe('Clay Co');
        expect(nd.pages[0].header.props.logoText).toBe('Clay Co');
        expect(nd.pages[1].footer.props.storeName).toBe('Clay Co');
        r = lib.applyDraftOp(d, { type: 'store.set', field: 'contactEmail', value: '' });
        expect('contactEmail' in (r as any).draft).toBe(false);
        r = lib.applyDraftOp(d, { type: 'policies.set', path: 'returnPolicy.returnWindowDays', value: 30, now: 0 });
        const pol = (r as any).draft.policies;
        expect(pol.storeId).toBe('shop');
        expect(pol.returnPolicy.returnWindowDays).toBe(30);
        expect(pol.privacyPolicy).toMatchObject({ zeroTrackingPromise: true, noThirdPartyAnalytics: true });
        expect(pol.updatedAt).toBe('1970-01-01T00:00:00.000Z');
        expect(lib.applyDraftOp(d, { type: 'policies.set', path: 'privacyPolicy.zeroTrackingPromise', value: false, now: 0 }).ok).toBe(false);
        expect(lib.applyDraftOp(d, { type: 'policies.set', path: 'storeId', value: 'x', now: 0 }).ok).toBe(false);
        r = lib.applyDraftOp(d, { type: 'payments.set', patch: { crypto: true, merchantAddress: '0x' + '1'.repeat(40), chainId: 1 } });
        expect((r as any).draft.payments).toEqual({ fiat: false, crypto: true, merchantAddress: '0x' + '1'.repeat(40), chainId: 1 });
        expect(lib.applyDraftOp(d, { type: 'payments.set', patch: { merchantAddress: '0x12' } }).ok).toBe(false);
        expect(lib.applyDraftOp(d, { type: 'payments.set', patch: { chainId: -1 } }).ok).toBe(false);
        r = lib.applyDraftOp((r as any).draft, { type: 'payments.set', patch: { merchantAddress: '' } });
        expect('merchantAddress' in (r as any).draft.payments).toBe(false);
        r = lib.applyDraftOp(d, { type: 'legal.set', kind: 'privacy', on: true });
        expect((r as any).draft.legal.privacy).toBe(true);
      });
      it('reports unknown ops and missing drafts', () => {
        expect(lib.applyDraftOp(null, { type: 'page.delete', slug: 'x' }).ok).toBe(false);
        expect(lib.applyDraftOp(draft(), { type: 'nope' } as any).ok).toBe(false);
      });
    });

    describe('form fields', () => {
      const f = (kind: FormField['kind'], extra: Partial<FormField> = {}): FormField => ({ path: 'props.x', label: 'X', kind, required: false, ...extra });
      it('picks a control per kind', () => {
        expect(lib.fieldControl(f('text', { max: 80 }))).toEqual({ control: 'input', inputType: 'text', maxLength: 80 });
        expect(lib.fieldControl(f('textarea')).control).toBe('textarea');
        expect(lib.fieldControl(f('richtext')).control).toBe('richtext');
        expect(lib.fieldControl(f('number')).inputType).toBe('number');
        expect(lib.fieldControl(f('money_cents')).control).toBe('money');
        expect(lib.fieldControl(f('boolean')).control).toBe('checkbox');
        expect(lib.fieldControl(f('select', { options: ['a'] })).control).toBe('select');
        expect(lib.fieldControl(f('select')).control).toBe('input');
        expect(lib.fieldControl(f('url')).inputType).toBe('url');
        expect(lib.fieldControl(f('image')).control).toBe('image');
        expect(lib.fieldControl(f('list')).control).toBe('list');
        expect(lib.fieldControl(f('color')).control).toBe('color');
      });
      it('coerces raw control values', () => {
        expect(lib.coerceFieldValue(f('money_cents'), '19.99')).toEqual({ ok: true, value: 1999 });
        expect(lib.coerceFieldValue(f('money_cents'), '$1,000')).toEqual({ ok: true, value: 100000 });
        expect(lib.coerceFieldValue(f('money_cents'), '1.999').ok).toBe(false);
        expect(lib.coerceFieldValue(f('money_cents'), '')).toEqual({ ok: true, value: undefined });
        expect(lib.coerceFieldValue(f('money_cents', { required: true }), '').ok).toBe(false);
        expect(lib.coerceFieldValue(f('number', { max: 6 }), '7').ok).toBe(false);
        expect(lib.coerceFieldValue(f('number'), '3')).toEqual({ ok: true, value: 3 });
        expect(lib.coerceFieldValue(f('boolean'), true)).toEqual({ ok: true, value: true });
        expect(lib.coerceFieldValue(f('select', { options: ['a', 'b'] }), 'c').ok).toBe(false);
        expect(lib.coerceFieldValue(f('url'), 'javascript:alert(1)').ok).toBe(false);
        expect(lib.coerceFieldValue(f('url'), '/about')).toEqual({ ok: true, value: '/about' });
        expect(lib.coerceFieldValue(f('image'), 'http://x.com/a.png').ok).toBe(false);
        expect(lib.coerceFieldValue(f('color'), '#ABCDEF')).toEqual({ ok: true, value: '#abcdef' });
        expect(lib.coerceFieldValue(f('text', { max: 3 }), 'abcd').ok).toBe(false);
        expect(lib.coerceFieldValue(f('text', { required: true }), '  ').ok).toBe(false);
      });
      it('builds new list items, including flattened nested and primitive items', () => {
        expect(lib.newListItem([{ path: '', label: 'Badge', kind: 'text', required: true }])).toBe('');
        expect(lib.newListItem([
          { path: 'question', label: 'Q', kind: 'text', required: true },
          { path: 'open', label: 'Open', kind: 'boolean', required: false },
          { path: 'kind', label: 'Kind', kind: 'select', required: true, options: ['a', 'b'] },
          { path: 'cta.label', label: 'CTA', kind: 'text', required: false },
          { path: 'imageUrl', label: 'Img', kind: 'image', required: false },
          { path: 'level', label: 'Level', kind: 'number', required: false },
          { path: 'priceCents', label: 'Price', kind: 'money_cents', required: true },
        ])).toEqual({ question: '', open: false, kind: 'a', cta: { label: '' }, priceCents: 0 });
        expect(lib.moveListItem([1, 2, 3], 0, 2)).toEqual([2, 3, 1]);
        expect(lib.moveListItem([1, 2, 3], 0, 3)).toBeNull();
        expect(lib.defaultValueForField(f('list'))).toEqual([]);
      });
      it('pairs image fields with their alt-text sibling', () => {
        const fields: FormField[] = [
          { path: 'props.imageUrl', label: 'Image', kind: 'image', required: false },
          { path: 'props.imageAlt', label: 'Alt', kind: 'text', required: false },
        ];
        expect(lib.altFieldFor(fields, 'props.imageUrl')).toBe('props.imageAlt');
        expect(lib.altFieldFor([{ path: 'mediaUrl', label: 'M', kind: 'image', required: true }, { path: 'altText', label: 'A', kind: 'text', required: false }], 'mediaUrl')).toBe('altText');
        expect(lib.altFieldFor([{ path: 'props.logoImageUrl', label: 'L', kind: 'image', required: false }], 'props.logoImageUrl')).toBeNull();
      });
      it('resolves concrete paths to schema fields through list indices', () => {
        const fields: FormField[] = [
          { path: 'props.headline', label: 'H', kind: 'text', required: true },
          { path: 'props.items', label: 'Items', kind: 'list', required: false, itemFields: [
            { path: 'question', label: 'Q', kind: 'text', required: true },
            { path: 'tags', label: 'Tags', kind: 'list', required: false, itemFields: [{ path: '', label: 'Tag', kind: 'text', required: true }] },
          ] },
        ];
        expect(lib.schemaFieldForPath(fields, 'props.headline')!.label).toBe('H');
        expect(lib.schemaFieldForPath(fields, 'props.items.2.question')!.label).toBe('Q');
        expect(lib.schemaFieldForPath(fields, 'props.items.0.tags.3')!.label).toBe('Tag');
        expect(lib.schemaFieldForPath(fields, 'props.items.x.question')).toBeNull();
        expect(lib.schemaFieldForPath(fields, 'props.other')).toBeNull();
        expect(lib.getPath({ props: { items: [{ q: 1 }] } }, 'props.items.0.q')).toBe(1);
        expect(lib.getPath({ a: 1 }, 'constructor')).toBeUndefined();
      });
    });

    describe('rich text', () => {
      it('keeps only allowlisted tags and safe hrefs', () => {
        const nodes = lib.parseRichHtml('<p onclick="x()">Hi <b>bold</b> <i>it</i> <a href="javascript:alert(1)">bad</a> <a href="https://ok.com" target="_blank">ok</a></p><script>alert(1)</script><img src=x onerror=alert(1)><div>d</div>');
        expect(lib.serializeRich(nodes)).toBe('<p>Hi <strong>bold</strong> <em>it</em> bad <a href="https://ok.com">ok</a></p><p>d</p>');
      });
      it('escapes text and attributes', () => {
        expect(lib.serializeRich([{ t: 'text', v: '<b>&"\'' }])).toBe('&lt;b&gt;&amp;&quot;&#39;');
        expect(lib.serializeRich([{ t: 'el', tag: 'a', href: '/x" onmouseover="y', c: [{ t: 'text', v: 'l' }] }])).toBe('<a href="/x&quot; onmouseover=&quot;y">l</a>');
        expect(lib.serializeRich([{ t: 'el', tag: 'iframe', c: [{ t: 'text', v: 'x' }] }])).toBe('x');
        expect(lib.serializeRich(lib.parseRichHtml('a &lt;script&gt; b'))).toBe('a &lt;script&gt; b');
        expect(lib.serializeRich(lib.parseRichHtml('a<!-- hidden <b>x</b> -->b<style>p{}</style>c'))).toBe('abc');
      });
      it('round-trips lists and reads DOM-shaped trees', () => {
        const html = '<ul><li>One</li><li>Two <strong>2</strong></li></ul><ol><li>x</li></ol><p>a<br>b</p>';
        expect(lib.serializeRich(lib.parseRichHtml(html))).toBe(html);
        const dom = { childNodes: [
          { nodeType: 1, nodeName: 'DIV', childNodes: [{ nodeType: 3, nodeValue: 'Hi ' }, { nodeType: 1, nodeName: 'B', childNodes: [{ nodeType: 3, nodeValue: 'x' }] }] },
          { nodeType: 1, nodeName: 'SPAN', childNodes: [{ nodeType: 3, nodeValue: 'y' }] },
          { nodeType: 1, nodeName: 'A', getAttribute: () => 'https://a.b', childNodes: [{ nodeType: 3, nodeValue: 'l' }] },
          { nodeType: 8, nodeValue: 'comment' },
        ] };
        expect(lib.serializeRich(lib.richNodesFromDom(dom))).toBe('<p>Hi <strong>x</strong></p>y<a href="https://a.b">l</a>');
      });
    });

    describe('lint navigation', () => {
      const d = draft();
      it('groups issues', () => {
        const g = lib.groupIssues([{ severity: 'error', message: 'a' }, { severity: 'warning', message: 'b' }, { bogus: 1 }]);
        expect(g.errors).toHaveLength(1);
        expect(g.warnings).toHaveLength(1);
      });
      it('maps issues to the block, page, product or settings section', () => {
        expect(lib.lintTarget({ severity: 'error', pageSlug: 'about', blockId: 'faq_1', message: 'x' }, d)).toEqual({ kind: 'block', pageSlug: 'about', blockId: 'faq_1' });
        expect(lib.lintTarget({ severity: 'warning', pageSlug: 'about', message: 'no SEO' }, d)).toEqual({ kind: 'page', pageSlug: 'about' });
        expect(lib.lintTarget({ severity: 'error', blockId: 'hero_1', message: 'x' }, d)).toEqual({ kind: 'block', pageSlug: 'home', blockId: 'hero_1' });
        expect(lib.lintTarget({ severity: 'error', message: "'Blue Mug' has no price. Set a price above $0.00." }, d)).toEqual({ kind: 'product', productId: 'prod_a' });
        expect(lib.lintTarget({ severity: 'error', message: 'Crypto payments are turned on but the escrow contract address is missing.' }, d)).toEqual({ kind: 'settings', section: 'payments' });
        expect(lib.lintTarget({ severity: 'error', message: 'You take payments but these policy pages are turned off: Privacy' }, d).kind).toBe('settings');
        expect(lib.lintTarget({ severity: 'error', message: "Your store is still called 'My Store'." }, d)).toEqual({ kind: 'settings', section: 'general', field: 'storeName' });
        expect(lib.lintTarget({ severity: 'error', message: 'pages.0.slug: bad' }, d)).toEqual({ kind: 'settings', section: 'general' });
      });
    });

    describe('checklist', () => {
      it('tracks setup progress from the draft and side data', () => {
        const d = draft();
        let items = lib.computeChecklist(d, {});
        const done = (id: string) => items.find((i) => i.id === id)!.done;
        expect(items.map((i) => i.id)).toEqual(['name', 'logo', 'product', 'payments', 'legal', 'domain', 'publish']);
        expect(done('name')).toBe(true);
        expect(done('logo')).toBe(false);
        expect(done('product')).toBe(true);
        expect(done('payments')).toBe(false);
        d.storeName = 'My Store';
        d.faviconUrl = 'https://cdn.yourwei.store/m/shop/f.png';
        d.products[0].imageUrl = 'https://cdn.yourwei.store/templates/x.jpg';
        d.payments.merchantAddress = '0x' + 'a'.repeat(40);
        d.contactEmail = 'a@b.co';
        d.policies = { storeId: 'shop' };
        items = lib.computeChecklist(d, { domains: [{ status: 'active' }], published: true });
        expect(items.filter((i) => i.done).map((i) => i.id)).toEqual(['logo', 'payments', 'legal', 'domain', 'publish']);
        expect(items[0]!.target).toEqual({ kind: 'settings', section: 'general', field: 'storeName' });
        expect(items[6]!.target).toEqual({ kind: 'publish' });
      });
      it('does not count a product the lint calls a sample', () => {
        const items = lib.computeChecklist(draft(), { issues: [{ severity: 'error', message: "'Blue Mug' is a sample product from the template." }] });
        expect(items.find((i) => i.id === 'product')!.done).toBe(false);
      });
    });

    describe('preview bridge validation', () => {
      const base = { source: 'yourwei-preview', v: 1, page: 'page:home' };
      it('accepts the documented shapes and copies only known fields', () => {
        expect(lib.validateBridgeMessage({ ...base, type: 'ready' })).toEqual({ type: 'ready', page: 'page:home' });
        expect(lib.validateBridgeMessage({ ...base, type: 'select', blockId: 'hero_1', extra: 'x' })).toEqual({ type: 'select', page: 'page:home', blockId: 'hero_1' });
        expect(lib.validateBridgeMessage({ ...base, type: 'edit', blockId: 'faq_1', path: 'props.items.2.question', text: 'Why?' }))
          .toEqual({ type: 'edit', page: 'page:home', blockId: 'faq_1', path: 'props.items.2.question', text: 'Why?' });
      });
      it('rejects anything else', () => {
        const bad: unknown[] = [
          null, 'str', [], { ...base, type: 'ready', source: 'other' }, { ...base, type: 'ready', v: 2 },
          { ...base, type: 'ready', page: 'evil' }, { ...base, type: 'nope' },
          { ...base, type: 'select', blockId: '<script>' }, { ...base, type: 'select' },
          { ...base, type: 'edit', blockId: 'a', path: 'props.__proto__.x', text: 't' },
          { ...base, type: 'edit', blockId: 'a', path: 'id', text: 't' },
          { ...base, type: 'edit', blockId: 'a', path: 'props.x', text: 'x'.repeat(5001) },
          { ...base, type: 'edit', blockId: 'a', path: 'props.x', text: 5 },
        ];
        for (const b of bad) expect(lib.validateBridgeMessage(b)).toBeNull();
      });
    });

    describe('misc', () => {
      it('classifies save responses', () => {
        expect(lib.saveOutcome(200)).toBe('saved');
        expect(lib.saveOutcome(409)).toBe('conflict');
        expect(lib.saveOutcome(422)).toBe('invalid');
        expect(lib.saveOutcome(401)).toBe('auth');
        expect(lib.saveOutcome(403)).toBe('auth');
        expect(lib.saveOutcome(0)).toBe('offline');
        expect(lib.saveOutcome(500)).toBe('error');
      });
      it('explains media and auth errors plainly', () => {
        expect(lib.mediaErrorMessage('svg_rejected')).toContain('SVG');
        expect(lib.mediaErrorMessage('too_large')).toContain('10 MB');
        expect(lib.mediaErrorMessage('weird', 'Server said no')).toBe('Server said no');
        expect(lib.mediaErrorMessage(undefined)).toBe('The upload failed. Try again.');
        expect(lib.authErrorMessage('chain_not_allowed')).toContain('network');
        expect(lib.walletErrorKind({ code: 4001 })).toBe('rejected');
        expect(lib.walletErrorKind({ code: -32002 })).toBe('pending');
        expect(lib.walletErrorKind(new Error('boom'))).toBe('failed');
      });
      it('lists live URLs, primary first, only for active domains', () => {
        expect(lib.liveUrls([{ domain: 'b.com', status: 'active' }, { domain: 'a.com', status: 'active', primary: true }, { domain: 'c.com', status: 'pending_dns' }, { domain: 'bad"x', status: 'active' }]))
          .toEqual(['https://a.com/', 'https://b.com/']);
      });
      it('filters the section catalog and gates roles', () => {
        const cat = [{ type: 'HERO', name: 'Hero Banner', description: 'Big banner' }, { type: 'FAQ', name: 'FAQ', description: 'Questions' }];
        expect(lib.filterCatalog(cat, 'banner').map((c) => c.type)).toEqual(['HERO']);
        expect(lib.filterCatalog(cat, '')).toHaveLength(2);
        expect(lib.roleCan('viewer', 'edit')).toBe(false);
        expect(lib.roleCan('editor', 'publish')).toBe(true);
        expect(lib.roleCan('editor', 'payments')).toBe(false);
        expect(lib.roleCan('owner', 'members')).toBe(true);
        expect(lib.roleCan(undefined, 'read')).toBe(false);
      });
      it('labels blocks and computes drop positions', () => {
        expect(lib.blockLabel({ type: 'HERO', props: { heading: 'Hello' } }, 'Hero Banner')).toBe('Hero Banner: Hello');
        expect(lib.blockLabel({ type: 'RICH_TEXT', props: {} })).toBe('Rich text');
        expect(lib.dropIndex(0, 2, true)).toBe(2);
        expect(lib.dropIndex(0, 2, false)).toBe(1);
        expect(lib.dropIndex(3, 1, false)).toBe(1);
        expect(lib.dropIndex(3, 1, true)).toBe(2);
      });
    });
  });
}
