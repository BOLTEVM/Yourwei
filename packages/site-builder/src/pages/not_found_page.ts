import { PageLayoutTreeSchema, type PageLayoutTree } from '../types.js';
import { THEME_ARCHETYPES } from '../theme/archetypes/index.js';
import type { SiteManifest } from '../site.js';
import type { RichTextNode } from '../blocks/rich_text.js';
import {
  NOT_FOUND_PAGE_SLUG,
  blockAnchor,
  copyFooterForPage,
  copyHeaderForPage,
  findHomePage,
  minimalFooter,
  minimalHeader,
  productPath,
} from './routes.js';

const MAX_PRODUCT_LINKS = 6;

/** Friendly 404 page (served with status 404) linking home and to the products. */
export function generateNotFoundPage(m: SiteManifest): PageLayoutTree {
  const home = findHomePage(m);
  const slug = NOT_FOUND_PAGE_SLUG;
  const theme = home ? structuredClone(home.themeConfig) : structuredClone(THEME_ARCHETYPES.CLEAN_MINIMAL);
  const now = Date.now();

  const nodes: RichTextNode[] = [
    { kind: 'paragraph', text: "We couldn't find the page you were looking for. It may have moved, or the link may have a typo." },
    { kind: 'link', text: `Go to the ${m.storeName} home page`, href: '/' },
  ];

  const grid = home?.blocks.find((b) => b.type === 'PRODUCT_GRID' && b.visible);
  if (grid) {
    nodes.push({ kind: 'link', text: 'Browse all products', href: `/#${blockAnchor(grid.id)}` });
  }
  const products = m.products.slice(0, MAX_PRODUCT_LINKS);
  if (products.length > 0) {
    nodes.push({ kind: 'heading', level: 2, text: 'Popular products' });
    for (const p of products) nodes.push({ kind: 'link', text: p.title, href: productPath(p.slug) });
  }

  return PageLayoutTreeSchema.parse({
    version: '1.0.0',
    pageId: `page_${slug}`,
    storeId: m.storeId,
    slug,
    title: 'Page not found',
    seo: {
      title: 'Page not found',
      description: `The page you requested isn't available on ${m.storeName}.`.slice(0, 160),
      keywords: [],
      robots: 'noindex, follow',
    },
    themeConfig: theme,
    header: home ? copyHeaderForPage(home.header) : minimalHeader(m.storeName, slug),
    blocks: [
      {
        id: `${slug}_message`,
        type: 'RICH_TEXT',
        order: 1,
        visible: true,
        props: { heading: 'Page not found', headingTag: 'h1', nodes, maxWidth: 'narrow' },
      },
    ],
    footer: home ? copyFooterForPage(home.footer) : minimalFooter(m.storeName, slug),
    createdAt: now,
    updatedAt: now,
  });
}
