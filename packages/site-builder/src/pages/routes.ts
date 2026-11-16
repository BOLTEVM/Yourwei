/**
 * Public URL layout of a published site, shared by the page generators, the
 * publish lint (broken-link check) and the data export.
 *
 *   /                       home page (slug 'home')
 *   /<slug>                 any other page in SiteManifest.pages
 *   /products/<slug>        generated product page (generateProductPage)
 *   /legal/<kind>           generated legal page, kind = privacy | terms | returns,
 *                           only when SiteManifest.legal[kind] is true
 *
 * 'products' and 'legal' are reserved page slugs (RESERVED_PAGE_SLUGS in
 * site.ts), so these never collide with merchant pages.
 */
import type { FooterBlock, HeaderBlock, PageLayoutTree } from '../types.js';
import { HeaderBlockSchema, FooterBlockSchema } from '../types.js';
import type { SiteManifest, SiteProduct } from '../site.js';

export type LegalPageKind = 'privacy' | 'terms' | 'returns';
export const LEGAL_PAGE_KINDS: readonly LegalPageKind[] = Object.freeze(['privacy', 'terms', 'returns'] as const);

export const LEGAL_PAGE_TITLES: Readonly<Record<LegalPageKind, string>> = Object.freeze({
  privacy: 'Privacy Policy',
  terms: 'Terms of Sale',
  returns: 'Returns & Refunds',
});

export function pagePath(slug: string): string {
  return slug === 'home' ? '/' : `/${slug}`;
}

export function productPath(slug: string): string {
  return `/products/${slug}`;
}

export function legalPath(kind: LegalPageKind): string {
  return `/legal/${kind}`;
}

/** Page slug of the generated product page tree. */
export function productPageSlug(p: Pick<SiteProduct, 'slug'>): string {
  return `product-${toPageSlug(p.slug)}`;
}

export function legalPageSlug(kind: LegalPageKind): string {
  return `legal-${kind}`;
}

export const NOT_FOUND_PAGE_SLUG = 'not-found';

/** Coerces an arbitrary string into the page-slug alphabet [a-z0-9_-]. */
export function toPageSlug(raw: string): string {
  const s = raw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'page';
}

export function findHomePage(m: SiteManifest): PageLayoutTree | undefined {
  return m.pages.find((p) => p.slug === 'home') ?? m.pages[0];
}

/** Section anchor that actually exists in compiled HTML for a block id. */
export function blockAnchor(blockId: string): string {
  return `yw-block-${blockId}`;
}

/**
 * Same-page anchors ('#catalog') only resolve on the page they were written
 * for. When a header/footer is copied onto another page they must point back
 * at the home page ('/#catalog').
 */
function rehomeHref(url: string): string {
  return url.startsWith('#') && url.length > 1 ? `/${url}` : url;
}

export function copyHeaderForPage(header: HeaderBlock): HeaderBlock {
  const h = structuredClone(header);
  h.props.navLinks = h.props.navLinks.map((l) => ({
    ...l,
    url: rehomeHref(l.url),
    children: l.children.map((c) => ({ ...c, url: rehomeHref(c.url) })),
  }));
  h.props.logoLinkUrl = rehomeHref(h.props.logoLinkUrl);
  return h;
}

export function copyFooterForPage(footer: FooterBlock): FooterBlock {
  const f = structuredClone(footer);
  f.props.columns = f.props.columns.map((c) => ({ ...c, links: c.links.map((l) => ({ ...l, url: rehomeHref(l.url) })) }));
  return f;
}

/** Plain header/footer for pages generated without a home page to copy from. */
export function minimalHeader(storeName: string, idPrefix: string): HeaderBlock {
  return HeaderBlockSchema.parse({
    id: `${idPrefix}_header`,
    type: 'HEADER',
    order: 0,
    props: {
      logoText: storeName,
      logoLinkUrl: '/',
      navLinks: [{ id: `${idPrefix}_nav_home`, label: 'Home', url: '/', isExternal: false, highlight: false, children: [] }],
      currencySwitcher: { enabled: false, supportedCurrencies: ['USD'], defaultCurrency: 'USD' },
    },
  });
}

export function minimalFooter(storeName: string, idPrefix: string): FooterBlock {
  return FooterBlockSchema.parse({
    id: `${idPrefix}_footer`,
    type: 'FOOTER',
    order: 2,
    props: { storeName, copyrightNotice: 'All rights reserved.' },
  });
}

export function truncate(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return t.slice(0, Math.max(0, max - 1)).trimEnd() + '…';
}
