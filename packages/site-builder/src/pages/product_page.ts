import { PageLayoutTreeSchema, type PageLayoutTree } from '../types.js';
import type { ThemeConfig } from '../theme/types.js';
import type { SiteManifest, SiteProduct } from '../site.js';
import {
  copyFooterForPage,
  copyHeaderForPage,
  findHomePage,
  minimalFooter,
  minimalHeader,
  productPageSlug,
  truncate,
} from './routes.js';

/**
 * Builds the page served at /products/<slug>: the home page's header and
 * footer (same-page anchors re-pointed at '/'), then one PRODUCT_DETAIL block.
 */
export function generateProductPage(m: SiteManifest, p: SiteProduct, theme: ThemeConfig): PageLayoutTree {
  const home = findHomePage(m);
  const slug = productPageSlug(p);
  const header = home ? copyHeaderForPage(home.header) : minimalHeader(m.storeName, slug);
  const footer = home ? copyFooterForPage(home.footer) : minimalFooter(m.storeName, slug);
  const now = Date.now();

  const description = p.description.trim()
    ? truncate(p.description, 160)
    : truncate(`${p.title} from ${m.storeName}.`, 160);

  return PageLayoutTreeSchema.parse({
    version: '1.0.0',
    pageId: `page_${slug}`,
    storeId: m.storeId,
    slug,
    title: p.title,
    seo: {
      title: truncate(`${p.title} | ${m.storeName}`, 70),
      description,
      keywords: [],
      robots: 'index, follow',
      ...(p.imageUrl ? { ogImageUrl: p.imageUrl } : {}),
    },
    themeConfig: structuredClone(theme),
    header,
    blocks: [
      {
        id: `${slug}_detail`,
        type: 'PRODUCT_DETAIL',
        order: 1,
        visible: true,
        props: {
          productId: p.productId,
          slug: p.slug,
          title: p.title,
          description: p.description,
          priceCents: p.priceCents,
          currency: 'USD',
          ...(p.imageUrl ? { imageUrl: p.imageUrl } : {}),
          imageAlt: p.imageAlt ?? '',
          inventory: p.inventory ?? null,
          kind: p.kind,
          emitSchemaOrgJsonLd: true,
        },
      },
    ],
    footer,
    createdAt: now,
    updatedAt: now,
  });
}
