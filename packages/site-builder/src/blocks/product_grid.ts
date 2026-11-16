import { z } from 'zod';
import { escapeHtml, sanitizeAttr, sanitizeUrl } from '../compiler/sanitize.js';
import { BlockResponsiveVisibilitySchema, BlockStyleOverridesSchema } from './hero.js';
import type { RenderContext } from '../types.js';

export const ProductGridItemSchema = z.object({
  productId: z.string().min(1),
  title: z.string().min(1),
  slug: z.string().min(1),
  basePriceCents: z.number().int().nonnegative(),
  compareAtPriceCents: z.number().int().nonnegative().optional(),
  currency: z.string().default('USD'),
  cryptoPrices: z.record(z.string(), z.string()).optional(),
  mediaUrl: z.string().url(),
  cloakedMediaUrl: z.string().url().optional(),
  canvasSeed: z.string().optional(),
  altText: z.string().default(''),
  badges: z.array(z.string()).default([]),
  inventoryQuantity: z.number().int().default(10),
  requiresShipping: z.boolean().default(true),
  variantsCount: z.number().int().nonnegative().default(1),
});
export type ProductGridItem = z.infer<typeof ProductGridItemSchema>;

export const ProductGridBlockPropsSchema = z.object({
  heading: z.string().max(100).default('Catalog & Goods'),
  subtitle: z.string().max(250).default('Direct from the creator with 0% platform extraction.'),
  source: z.enum(['manual', 'collection', 'all']).default('all'),
  collectionSlug: z.string().optional(),
  products: z.array(ProductGridItemSchema).default([]),
  columnsDesktop: z.number().int().min(1).max(6).default(3),
  columnsTablet: z.number().int().min(1).max(4).default(2),
  columnsMobile: z.number().int().min(1).max(2).default(1),
  displayCurrencies: z.array(z.enum(['USD', 'EUR', 'GBP', 'BOLT', 'ETH', 'USDC'])).default(['USD', 'BOLT', 'USDC']),
  showStockBadges: z.boolean().default(true),
  lowStockThreshold: z.number().int().default(3),
  cardStyle: z.enum(['standard', 'minimal', 'editorial', 'masonry']).default('standard'),
  aspectRatio: z.enum(['1:1', '3:4', '4:3', '16:9']).default('1:1'),
  enableCanvasCloaking: z.boolean().default(true),
  oneClickCartEnabled: z.boolean().default(true),
  quickViewEnabled: z.boolean().default(true),
});
export type ProductGridBlockProps = z.infer<typeof ProductGridBlockPropsSchema>;

export const ProductGridBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('PRODUCT_GRID'),
  order: z.number().int().nonnegative(),
  visible: z.boolean().default(true),
  visibility: BlockResponsiveVisibilitySchema.default({ desktop: true, tablet: true, mobile: true }),
  styles: BlockStyleOverridesSchema.default({}),
  props: ProductGridBlockPropsSchema,
});
export type ProductGridBlock = z.infer<typeof ProductGridBlockSchema>;

function formatPrice(cents: number, currency = 'USD'): string {
  const amount = (cents / 100).toFixed(2);
  const symbols: Record<string, string> = { USD: '$', EUR: '€', GBP: '£' };
  const sym = symbols[currency] || `${currency} `;
  return `${sym}${amount}`;
}

export function renderProductGrid(block: ProductGridBlock, context: RenderContext): string {
  const { props, id } = block;
  const isCloaked = props.enableCanvasCloaking && (context.antiScraping?.enableCanvasCloaking ?? true);

  const productCardsHtml = props.products.map((p) => {
    const formattedPrice = formatPrice(p.basePriceCents, p.currency);
    const comparePriceHtml = p.compareAtPriceCents && p.compareAtPriceCents > p.basePriceCents
      ? `<span class="yw-product-compare-price">${formatPrice(p.compareAtPriceCents, p.currency)}</span>`
      : '';

    // Crypto prices display
    let cryptoPricesHtml = '';
    if (p.cryptoPrices && Object.keys(p.cryptoPrices).length > 0) {
      const cryptoEntries = Object.entries(p.cryptoPrices)
        .map(([curr, amt]) => `<span class="yw-crypto-tag">${escapeHtml(amt)} ${escapeHtml(curr)}</span>`)
        .join(' ');
      cryptoPricesHtml = `<div class="yw-product-crypto-prices">${cryptoEntries}</div>`;
    }

    // Low stock / custom badges
    const badgesHtml: string[] = [];
    if (props.showStockBadges && p.inventoryQuantity <= props.lowStockThreshold && p.inventoryQuantity > 0) {
      badgesHtml.push(`<span class="yw-badge yw-badge-warning">Only ${p.inventoryQuantity} left</span>`);
    } else if (props.showStockBadges && p.inventoryQuantity <= 0) {
      badgesHtml.push('<span class="yw-badge yw-badge-error">Sold Out</span>');
    }
    p.badges.forEach((b) => {
      badgesHtml.push(`<span class="yw-badge yw-badge-accent">${escapeHtml(b)}</span>`);
    });

    const badgeContainer = badgesHtml.length > 0
      ? `<div class="yw-product-badges" style="position:absolute;top:0.75rem;left:0.75rem;z-index:2;display:flex;gap:0.35rem;flex-wrap:wrap;">${badgesHtml.join('')}</div>`
      : '';

    // Media rendering: Cloaked canvas or regular img
    let mediaHtml = '';
    const ratioMap: Record<string, string> = {
      '1:1': '1/1',
      '3:4': '3/4',
      '4:3': '4/3',
      '16:9': '16/9',
    };
    const cssAspectRatio = ratioMap[props.aspectRatio] || '1/1';

    if (isCloaked) {
      const src = p.cloakedMediaUrl || p.mediaUrl;
      const seed = p.canvasSeed || `seed_${p.productId}`;
      mediaHtml = `
        <div class="yourwei-canvas-wrapper" style="position:relative;width:100%;aspect-ratio:${cssAspectRatio};overflow:hidden;background:var(--yw-color-surface-muted);">
          <canvas 
            class="yourwei-cloaked-canvas" 
            width="512" 
            height="512" 
            data-seed="${sanitizeAttr(seed)}" 
            data-tiles="16" 
            data-src="${sanitizeUrl(src)}"
            aria-label="${escapeHtml(p.altText || p.title)}"
            style="width:100%;height:100%;object-fit:cover;display:block;">
          </canvas>
          <noscript>
            <img src="${sanitizeUrl(src)}" alt="${escapeHtml(p.altText || p.title)}" loading="lazy" style="width:100%;height:100%;object-fit:cover;">
          </noscript>
        </div>`;
    } else {
      mediaHtml = `
        <div class="yw-product-media" style="position:relative;width:100%;aspect-ratio:${cssAspectRatio};overflow:hidden;background:var(--yw-color-surface-muted);">
          <img src="${sanitizeUrl(p.mediaUrl)}" alt="${escapeHtml(p.altText || p.title)}" loading="lazy" style="width:100%;height:100%;object-fit:cover;display:block;">
        </div>`;
    }

    const cartBtnHtml = props.oneClickCartEnabled && p.inventoryQuantity > 0
      ? `<button class="yw-btn yw-btn-primary yw-btn-cart" data-action="add-to-cart" data-product-id="${sanitizeAttr(p.productId)}" data-price-cents="${p.basePriceCents}" data-title="${sanitizeAttr(p.title)}">
          Add to Bag
        </button>`
      : '';

    return `
      <article class="yw-product-card yw-card-${props.cardStyle}" data-product-id="${sanitizeAttr(p.productId)}">
        <div class="yw-product-card-top" style="position:relative;">
          ${badgeContainer}
          ${mediaHtml}
        </div>
        <div class="yw-product-card-body" style="padding:1rem;">
          <h3 class="yw-product-title"><a href="/products/${sanitizeAttr(p.slug)}">${escapeHtml(p.title)}</a></h3>
          <div class="yw-product-pricing" style="display:flex;align-items:baseline;gap:0.5rem;margin:0.5rem 0;">
            <span class="yw-product-price">${formattedPrice}</span>
            ${comparePriceHtml}
          </div>
          ${cryptoPricesHtml}
          ${cartBtnHtml}
        </div>
      </article>
    `.trim();
  }).join('\n');

  return `
<section id="yw-block-${escapeHtml(id)}" class="yw-block yw-product-grid ${escapeHtml(block.styles?.customClass || '')}" style="${escapeHtml(block.styles?.backgroundColor ? `background-color:${block.styles.backgroundColor};` : '')}">
  <div class="yw-container">
    <div class="yw-section-header" style="text-align:center;margin-bottom:2.5rem;">
      <h2 class="yw-section-heading">${escapeHtml(props.heading)}</h2>
      ${props.subtitle ? `<p class="yw-section-subtitle">${escapeHtml(props.subtitle)}</p>` : ''}
    </div>
    <div class="yw-grid" style="display:grid;grid-template-columns:repeat(auto-fill, minmax(280px, 1fr));gap:2rem;">
      ${productCardsHtml}
    </div>
  </div>
</section>`.trim();
}
