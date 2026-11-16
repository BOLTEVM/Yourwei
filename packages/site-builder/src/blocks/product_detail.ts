/**
 * PRODUCT_DETAIL block: one product on its own page.
 *
 * The add-to-cart button uses exactly the DOM hooks the PRODUCT_GRID block
 * emits (data-action="add-to-cart", data-product-id, data-price-cents,
 * data-title) so the one client runtime drives both.
 *
 * Product JSON-LD (schema.org Product + Offer) is serialised with
 * `safeJsonLd`, which escapes `<`, `>`, `&` and the JS line separators so no
 * merchant-supplied string can close the surrounding <script> element.
 */
import { z } from 'zod';
import { escapeHtml, sanitizeAttr, sanitizeUrl } from '../compiler/sanitize.js';
import { BlockResponsiveVisibilitySchema, BlockStyleOverridesSchema } from './hero.js';
import type { RenderContext } from '../types.js';

export const ProductDetailBlockPropsSchema = z.object({
  productId: z.string().min(1),
  slug: z.string().min(1),
  title: z.string().min(1).max(200),
  description: z.string().max(5000).default(''),
  priceCents: z.number().int().nonnegative(),
  currency: z.literal('USD').default('USD'),
  imageUrl: z.string().url().optional(),
  imageAlt: z.string().default(''),
  /** null/undefined = inventory not tracked (always purchasable). */
  inventory: z.number().int().nullable().optional(),
  kind: z.enum(['physical', 'digital']).default('physical'),
  lowStockThreshold: z.number().int().nonnegative().default(3),
  /** Absolute URL of this product page, used in JSON-LD when known. */
  canonicalUrl: z.string().url().optional(),
  emitSchemaOrgJsonLd: z.boolean().default(true),
});
export type ProductDetailBlockProps = z.infer<typeof ProductDetailBlockPropsSchema>;

export const ProductDetailBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('PRODUCT_DETAIL'),
  order: z.number().int().nonnegative(),
  visible: z.boolean().default(true),
  visibility: BlockResponsiveVisibilitySchema.default({ desktop: true, tablet: true, mobile: true }),
  styles: BlockStyleOverridesSchema.default({}),
  props: ProductDetailBlockPropsSchema,
});
export type ProductDetailBlock = z.infer<typeof ProductDetailBlockSchema>;

/** Formats integer cents as US dollars, e.g. 123456 -> "$1,234.56". Integer math only. */
export function formatUsdCents(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const dollars = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const rem = (abs % 100).toString().padStart(2, '0');
  return `${negative ? '-' : ''}$${dollars}.${rem}`;
}

/** Decimal string of integer cents for machine-readable prices, e.g. 1999 -> "19.99". */
export function centsToDecimalString(cents: number): string {
  const abs = Math.abs(Math.trunc(cents));
  return `${cents < 0 ? '-' : ''}${Math.floor(abs / 100)}.${(abs % 100).toString().padStart(2, '0')}`;
}

// <, >, & and the U+2028/U+2029 line separators (built from code points so the
// source file holds no raw separator characters).
const JSON_LD_UNSAFE = new RegExp('[<>&' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');

function unicodeEscape(ch: string): string {
  return '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0');
}

/**
 * JSON.stringify for embedding inside <script type="application/ld+json">.
 * The output is still valid JSON (the escapes are JSON string escapes) but it
 * contains no `<`, `>` or `&`, so `</script>` and `<!--` can never appear.
 */
export function safeJsonLd(value: unknown): string {
  return JSON.stringify(value).replace(JSON_LD_UNSAFE, unicodeEscape);
}

export type ProductAvailability = 'in_stock' | 'low_stock' | 'sold_out' | 'untracked';

export function productAvailability(inventory: number | null | undefined, lowStockThreshold = 3): ProductAvailability {
  if (inventory === null || inventory === undefined) return 'untracked';
  if (inventory <= 0) return 'sold_out';
  if (inventory <= lowStockThreshold) return 'low_stock';
  return 'in_stock';
}

export function buildProductJsonLd(p: ProductDetailBlockProps): Record<string, unknown> {
  const availability = productAvailability(p.inventory, p.lowStockThreshold) === 'sold_out'
    ? 'https://schema.org/OutOfStock'
    : 'https://schema.org/InStock';
  const offer: Record<string, unknown> = {
    '@type': 'Offer',
    price: centsToDecimalString(p.priceCents),
    priceCurrency: p.currency,
    availability,
  };
  if (p.canonicalUrl) offer.url = p.canonicalUrl;
  const product: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: p.title,
    sku: p.productId,
    offers: offer,
  };
  if (p.description) product.description = p.description;
  if (p.imageUrl) product.image = [p.imageUrl];
  if (p.canonicalUrl) product.url = p.canonicalUrl;
  return product;
}

export function renderProductDetail(block: ProductDetailBlock, _context: RenderContext): string {
  const { props: p, id } = block;
  const availability = productAvailability(p.inventory, p.lowStockThreshold);

  const mediaHtml = p.imageUrl
    ? `<div class="yw-product-detail-media" style="width:100%;aspect-ratio:1/1;overflow:hidden;border-radius:var(--yw-radius-md);background:var(--yw-color-surface-muted);">
        <img src="${sanitizeUrl(p.imageUrl)}" alt="${escapeHtml(p.imageAlt || p.title)}" style="width:100%;height:100%;object-fit:cover;display:block;">
      </div>`
    : '';

  let stockHtml = '';
  if (availability === 'sold_out') {
    stockHtml = '<p class="yw-product-stock yw-product-stock-soldout" role="status"><span class="yw-badge yw-badge-error">Sold out</span> This item is currently unavailable.</p>';
  } else if (availability === 'low_stock') {
    stockHtml = `<p class="yw-product-stock yw-product-stock-low" role="status"><span class="yw-badge yw-badge-warning">Only ${Number(p.inventory)} left</span></p>`;
  } else if (availability === 'in_stock') {
    stockHtml = '<p class="yw-product-stock yw-product-stock-in" role="status">In stock</p>';
  }

  const deliveryNote = p.kind === 'digital'
    ? '<p class="yw-product-delivery" style="color:var(--yw-color-text-secondary);font-size:0.9rem;">Digital item: delivered electronically after payment.</p>'
    : '';

  const cartBtnHtml = availability === 'sold_out'
    ? '<button class="yw-btn yw-btn-outline yw-btn-cart" type="button" disabled aria-disabled="true">Sold out</button>'
    : `<button class="yw-btn yw-btn-primary yw-btn-cart" type="button" data-action="add-to-cart" data-product-id="${sanitizeAttr(p.productId)}" data-price-cents="${Math.trunc(p.priceCents)}" data-title="${sanitizeAttr(p.title)}">Add to Bag</button>`;

  const descriptionHtml = p.description
    ? p.description
        .split(/\r?\n\s*\r?\n/)
        .map((para) => para.trim())
        .filter(Boolean)
        .map((para) => `<p>${escapeHtml(para)}</p>`)
        .join('\n')
    : '';

  const jsonLdHtml = p.emitSchemaOrgJsonLd
    ? `\n<script type="application/ld+json">${safeJsonLd(buildProductJsonLd(p))}</script>`
    : '';

  return `
<section id="yw-block-${escapeHtml(id)}" class="yw-block yw-product-detail ${escapeHtml(block.styles?.customClass || '')}" data-product-id="${sanitizeAttr(p.productId)}">
  <div class="yw-container" style="display:grid;grid-template-columns:repeat(auto-fit, minmax(280px, 1fr));gap:2.5rem;padding-top:2.5rem;padding-bottom:2.5rem;">
    ${mediaHtml}
    <div class="yw-product-detail-info">
      <h1 class="yw-product-title">${escapeHtml(p.title)}</h1>
      <p class="yw-product-pricing"><span class="yw-product-price">${formatUsdCents(p.priceCents)}</span> <span class="yw-product-currency" style="color:var(--yw-color-text-muted);font-size:0.85rem;">USD</span></p>
      ${stockHtml}
      <div class="yw-product-description">${descriptionHtml}</div>
      ${deliveryNote}
      ${cartBtnHtml}
    </div>
  </div>
</section>${jsonLdHtml}`.trim();
}
