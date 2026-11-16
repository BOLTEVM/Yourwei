import { describe, expect, it } from 'bun:test';
import { BlockTypeEnum, SiteProductSchema, defaultBlockRegistry } from '@yourwei/site-builder';
import { fillDraftBookkeeping, generateBlockFormSchemas, humanizeKey, objectFormFields, type FormField } from '../src/index';

const KINDS = new Set(['text', 'textarea', 'richtext', 'number', 'money_cents', 'boolean', 'select', 'url', 'image', 'list', 'color']);

function walk(fields: readonly FormField[], fn: (f: FormField, depth: number) => void, depth = 0): void {
  for (const f of fields) {
    fn(f, depth);
    if (f.itemFields) walk(f.itemFields, fn, depth + 1);
  }
}

function find(type: string, path: string): FormField {
  const s = generateBlockFormSchemas().find((x) => x.type === type)!;
  const f = s.fields.find((x) => x.path === path);
  if (!f) throw new Error(`${type} has no field ${path}`);
  return f;
}

function getAt(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);
}

describe('BlockFormSchema generator', () => {
  const schemas = generateBlockFormSchemas();

  it('covers every registered block type with a label and fields', () => {
    expect(schemas.map((s) => s.type).sort()).toEqual([...BlockTypeEnum.options].sort());
    for (const s of schemas) {
      expect(s.label).toBe(defaultBlockRegistry.get(s.type)!.name);
      expect(s.fields.length).toBeGreaterThan(2);
    }
  });

  for (const type of BlockTypeEnum.options) {
    it(`${type}: valid kinds, readable labels, no internal ids/order, paths resolve on a default block`, () => {
      const s = schemas.find((x) => x.type === type)!;
      const block = defaultBlockRegistry.createDefaultBlock(type, 'b1', 0);
      walk(s.fields, (f, depth) => {
        expect(KINDS.has(f.kind)).toBe(true);
        expect(f.label.length).toBeGreaterThan(0);
        expect(f.label).not.toMatch(/[a-z][A-Z]/); // no raw camelCase leaks into labels
        const last = f.path.split('.').at(-1)!;
        expect(['id', 'order', 'index', 'type']).not.toContain(last);
        expect(f.path).not.toMatch(/verification|proofOfCreation|canvasSeed/);
        if (f.kind === 'select') expect(f.options!.length).toBeGreaterThan(0);
        if (f.kind === 'list') expect(f.itemFields!.length).toBeGreaterThan(0);
        // Top-level required fields exist on the registry's default block.
        if (depth === 0 && f.required && !f.path.includes('.', f.path.indexOf('.') + 1)) {
          expect(getAt(block, f.path)).not.toBeUndefined();
        }
      });
      // The block itself still validates: the generator never mutates schemas.
      expect(() => defaultBlockRegistry.validate(block)).not.toThrow();
    });
  }

  it('maps field names to editor kinds', () => {
    expect(find('HERO', 'props.heading')).toMatchObject({ kind: 'text', required: true, max: 120, label: 'Heading' });
    expect(find('HERO', 'props.subtitle').kind).toBe('textarea');
    expect(find('HERO', 'props.headingTag')).toMatchObject({ kind: 'select', options: ['h1', 'h2'] });
    expect(find('HERO', 'props.primaryCta.href').kind).toBe('url');
    expect(find('HERO', 'props.primaryCta.label').label).toBe('Primary CTA: Label');
    expect(find('HERO', 'props.background.url').kind).toBe('image');
    expect(find('HERO', 'styles.backgroundColor').kind).toBe('color');
    expect(find('PRODUCT_DETAIL', 'props.priceCents')).toMatchObject({ kind: 'money_cents', label: 'Price', required: true });
    expect(find('PRODUCT_DETAIL', 'props.imageUrl').kind).toBe('image');
    expect(find('STORY', 'props.narrativeHtml')).toMatchObject({ kind: 'richtext', label: 'Narrative' });
    expect(find('HEADER', 'props.logoLinkUrl').kind).toBe('url');
    expect(find('HEADER', 'props.logoImageUrl').kind).toBe('image');
    expect(find('SERVICE_BOOKING', 'props.baseFeeCents').kind).toBe('money_cents');

    const faq = find('FAQ', 'props.items');
    expect(faq.kind).toBe('list');
    expect(faq.itemFields!.find((f) => f.path === 'answerHtml')!.kind).toBe('richtext');
    expect(faq.itemFields!.find((f) => f.path === 'question')!.required).toBe(true);

    const nodes = find('RICH_TEXT', 'props.nodes');
    const kind = nodes.itemFields!.find((f) => f.path === 'kind')!;
    expect(kind).toMatchObject({ kind: 'select', required: true });
    expect(kind.options).toContain('paragraph');
    expect(nodes.itemFields!.find((f) => f.path === 'text')!.max).toBe(5000);
    expect(nodes.itemFields!.find((f) => f.path === 'items')!.itemFields![0]!.path).toBe('');

    const testimonials = find('TESTIMONIAL', 'props.testimonials');
    expect(testimonials.itemFields!.some((f) => f.path.startsWith('verification'))).toBe(false);
  });

  it('humanizes keys', () => {
    expect(humanizeKey('primaryCta')).toBe('Primary CTA');
    expect(humanizeKey('priceCents')).toBe('Price');
    expect(humanizeKey('answerHtml')).toBe('Answer');
    expect(humanizeKey('ogImageUrl')).toBe('OG image URL');
  });

  it('builds product forms too', () => {
    const f = objectFormFields(SiteProductSchema);
    expect(f.find((x) => x.path === 'priceCents')!.kind).toBe('money_cents');
    expect(f.find((x) => x.path === 'imageUrl')!.kind).toBe('image');
    expect(f.find((x) => x.path === 'kind')!.options).toEqual(['physical', 'digital']);
  });
});

describe('fillDraftBookkeeping', () => {
  it('fills ids and indices the forms hide and renumbers block order', () => {
    const header = defaultBlockRegistry.createDefaultBlock('HEADER', 'h', 0) as unknown as { props: { navLinks: Array<Record<string, unknown>> } };
    header.props.navLinks.push({ label: 'New', url: '#x' });
    const booking = defaultBlockRegistry.createDefaultBlock('SERVICE_BOOKING', 'sb', 7) as unknown as { props: { milestones: Array<Record<string, unknown>> } };
    booking.props.milestones.push({ title: 'Extra', percentageOfFee: 0 });
    const draft = { pages: [{ header, footer: defaultBlockRegistry.createDefaultBlock('FOOTER', 'f', 0), blocks: [booking, { type: 'HERO', props: {} }] }] };
    fillDraftBookkeeping(draft);
    const added = header.props.navLinks.at(-1)!;
    expect(typeof added.id).toBe('string');
    expect((added.id as string).length).toBeGreaterThan(0);
    expect(booking.props.milestones.at(-1)!.index).toBe(3);
    expect((draft.pages[0]!.blocks[0] as unknown as { order: number }).order).toBe(0);
    expect((draft.pages[0]!.blocks[1] as unknown as { id: string; order: number }).order).toBe(1);
    expect((draft.pages[0]!.blocks[1] as unknown as { id: string }).id).toMatch(/^hero_/);
  });
});
