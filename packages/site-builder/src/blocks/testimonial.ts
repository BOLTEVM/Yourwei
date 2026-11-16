import { z } from 'zod';
import { escapeHtml, sanitizeUrl } from '../compiler/sanitize.js';
import { BlockResponsiveVisibilitySchema, BlockStyleOverridesSchema } from './hero.js';
import type { RenderContext } from '../types.js';

export const OnChainVerificationSchema = z.object({
  isVerifiedBuyer: z.boolean().default(true),
  network: z.string().default('Boltevm Mainnet'),
  txHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/).optional(),
  escrowId: z.string().regex(/^0x[a-fA-F0-9]{64}$/).optional(),
  buyerAddressMasked: z.string().default('0x3aF...88D1'),
  explorerUrl: z.string().url().optional(),
  verificationBadgeLabel: z.string().default('Verified On-Chain Purchase'),
});
export type OnChainVerification = z.infer<typeof OnChainVerificationSchema>;

export const TestimonialItemSchema = z.object({
  id: z.string().min(1),
  authorName: z.string().min(1),
  authorHandle: z.string().optional(),
  avatarUrl: z.string().url().optional(),
  rating: z.number().int().min(1).max(5).default(5),
  reviewText: z.string().min(1).max(1000),
  date: z.string().default(''),
  productPurchasedTitle: z.string().optional(),
  productPurchasedId: z.string().optional(),
  verification: OnChainVerificationSchema.default({ isVerifiedBuyer: true, buyerAddressMasked: '0x3aF...88D1' }),
});
export type TestimonialItem = z.infer<typeof TestimonialItemSchema>;

export const TestimonialBlockPropsSchema = z.object({
  headline: z.string().max(100).default('Collector Endorsements'),
  subtitle: z.string().max(250).default('All reviews anchored to verified decentralized escrow releases.'),
  testimonials: z.array(TestimonialItemSchema).default([]),
  layout: z.enum(['grid', 'carousel', 'masonry', 'single_featured']).default('grid'),
  filterVerifiedOnly: z.boolean().default(true),
  averageRating: z.number().min(1).max(5).default(5.0),
  totalReviewsCount: z.number().int().nonnegative().default(1),
});
export type TestimonialBlockProps = z.infer<typeof TestimonialBlockPropsSchema>;

export const TestimonialBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('TESTIMONIAL'),
  order: z.number().int().nonnegative(),
  visible: z.boolean().default(true),
  visibility: BlockResponsiveVisibilitySchema.default({ desktop: true, tablet: true, mobile: true }),
  styles: BlockStyleOverridesSchema.default({}),
  props: TestimonialBlockPropsSchema,
});
export type TestimonialBlock = z.infer<typeof TestimonialBlockSchema>;

export function renderTestimonial(block: TestimonialBlock, _context: RenderContext): string {
  const { props, id } = block;

  const itemsToRender = props.filterVerifiedOnly
    ? props.testimonials.filter((t) => t.verification.isVerifiedBuyer)
    : props.testimonials;

  const cardsHtml = itemsToRender.map((t) => {
    const stars = '★'.repeat(t.rating) + '☆'.repeat(5 - t.rating);
    const avatar = t.avatarUrl
      ? `<img src="${sanitizeUrl(t.avatarUrl)}" alt="${escapeHtml(t.authorName)}" style="width:44px;height:44px;border-radius:50%;object-fit:cover;">`
      : `<div style="width:44px;height:44px;border-radius:50%;background:var(--yw-color-surface-muted);display:flex;align-items:center;justify-content:center;font-weight:bold;">${escapeHtml(t.authorName.charAt(0))}</div>`;

    const onChainBadge = t.verification.isVerifiedBuyer
      ? `
        <div class="yw-onchain-badge" style="display:inline-flex;align-items:center;gap:0.35rem;font-size:0.75rem;padding:0.25rem 0.5rem;border-radius:var(--yw-radius-full);background:var(--yw-color-badge-bg);color:var(--yw-color-badge-text);margin-top:0.5rem;">
          <span>⛓️</span>
          <span>${escapeHtml(t.verification.verificationBadgeLabel)}</span>
          <span style="font-family:var(--yw-font-mono);font-size:0.7rem;">(${escapeHtml(t.verification.buyerAddressMasked)})</span>
        </div>`
      : '';

    return `
      <article class="yw-testimonial-card" style="border:1px solid var(--yw-color-border-subtle);border-radius:var(--yw-radius-md);padding:1.5rem;background:var(--yw-color-surface);display:flex;flex-direction:column;justify-content:space-between;">
        <div>
          <div style="color:var(--yw-color-brand-accent);font-size:1.1rem;margin-bottom:0.75rem;" aria-label="${t.rating} out of 5 stars">
            ${stars}
          </div>
          <p style="font-style:italic;line-height:1.6;margin-bottom:1.25rem;color:var(--yw-color-text-primary);">
            &ldquo;${escapeHtml(t.reviewText)}&rdquo;
          </p>
        </div>
        <div style="border-top:1px solid var(--yw-color-border-subtle);padding-top:1rem;margin-top:auto;">
          <div style="display:flex;align-items:center;gap:0.75rem;">
            ${avatar}
            <div>
              <strong style="display:block;font-size:0.95rem;">${escapeHtml(t.authorName)}</strong>
              ${t.authorHandle ? `<span style="font-size:0.8rem;color:var(--yw-color-text-muted);">${escapeHtml(t.authorHandle)}</span>` : ''}
              ${t.productPurchasedTitle ? `<div style="font-size:0.75rem;color:var(--yw-color-text-secondary);margin-top:0.2rem;">Purchased: ${escapeHtml(t.productPurchasedTitle)}</div>` : ''}
            </div>
          </div>
          ${onChainBadge}
        </div>
      </article>
    `.trim();
  }).join('\n');

  return `
<section id="yw-block-${escapeHtml(id)}" class="yw-block yw-testimonials ${escapeHtml(block.styles?.customClass || '')}" style="${escapeHtml(block.styles?.backgroundColor ? `background-color:${block.styles.backgroundColor};` : '')}">
  <div class="yw-container">
    <div class="yw-section-header" style="text-align:center;margin-bottom:2.5rem;">
      <h2 class="yw-section-heading">${escapeHtml(props.headline)}</h2>
      ${props.subtitle ? `<p class="yw-section-subtitle">${escapeHtml(props.subtitle)}</p>` : ''}
    </div>
    <div class="yw-grid" style="display:grid;grid-template-columns:repeat(auto-fill, minmax(300px, 1fr));gap:2rem;">
      ${cardsHtml}
    </div>
  </div>
</section>`.trim();
}
