import { z } from 'zod';
import { escapeHtml, sanitizeRichHtml } from '../compiler/sanitize.js';
import { safeJsonLd } from './product_detail.js';
import { BlockResponsiveVisibilitySchema, BlockStyleOverridesSchema } from './hero.js';
import type { RenderContext } from '../types.js';

export const FaqItemSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(1).max(250),
  answerHtml: z.string().min(1),
  category: z.string().default('General'),
  defaultOpen: z.boolean().default(false),
});
export type FaqItem = z.infer<typeof FaqItemSchema>;

export const FaqCategoryTabSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
});
export type FaqCategoryTab = z.infer<typeof FaqCategoryTabSchema>;

export const FaqBlockPropsSchema = z.object({
  headline: z.string().max(100).default('Frequently Answered Inquiries'),
  subtitle: z.string().max(250).default('Transparent policies, 0% fee extraction, and non-custodial protection.'),
  categories: z.array(FaqCategoryTabSchema).default([]),
  items: z.array(FaqItemSchema).default([]),
  accordionBehavior: z.enum(['single_open', 'multiple_open']).default('single_open'),
  emitSchemaOrgJsonLd: z.boolean().default(true),
  linkedPolicies: z.object({
    shippingPolicyAnchor: z.string().optional(),
    returnPolicyAnchor: z.string().optional(),
    zeroTrackingAnchor: z.string().optional(),
  }).default({}),
});
export type FaqBlockProps = z.infer<typeof FaqBlockPropsSchema>;

export const FaqBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('FAQ'),
  order: z.number().int().nonnegative(),
  visible: z.boolean().default(true),
  visibility: BlockResponsiveVisibilitySchema.default({ desktop: true, tablet: true, mobile: true }),
  styles: BlockStyleOverridesSchema.default({}),
  props: FaqBlockPropsSchema,
});
export type FaqBlock = z.infer<typeof FaqBlockSchema>;

export function renderFaq(block: FaqBlock, _context: RenderContext): string {
  const { props, id } = block;

  const accordionItemsHtml = props.items.map((item) => {
    const openAttr = item.defaultOpen ? 'open' : '';
    return `
      <details class="yw-faq-item" ${openAttr} style="border-bottom:1px solid var(--yw-color-border-subtle);padding:1rem 0;">
        <summary style="font-weight:600;font-size:1.1rem;cursor:pointer;list-style:none;display:flex;justify-content:space-between;align-items:center;">
          <span>${escapeHtml(item.question)}</span>
          <span class="yw-faq-icon" style="transition:transform 0.2s;">▾</span>
        </summary>
        <div class="yw-faq-answer" style="padding-top:0.75rem;line-height:1.6;color:var(--yw-color-text-secondary);">
          ${sanitizeRichHtml(item.answerHtml)}
        </div>
      </details>
    `.trim();
  }).join('\n');

  let jsonLdHtml = '';
  if (props.emitSchemaOrgJsonLd && props.items.length > 0) {
    const faqSchemaObj = {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: props.items.map((item) => ({
        '@type': 'Question',
        name: item.question,
        acceptedAnswer: {
          '@type': 'Answer',
          text: item.answerHtml.replace(/<[^>]*>?/gm, ''),
        },
      })),
    };
    jsonLdHtml = `\n<script type="application/ld+json">\n${safeJsonLd(faqSchemaObj)}\n</script>`;
  }

  return `
<section id="yw-block-${escapeHtml(id)}" class="yw-block yw-faq ${escapeHtml(block.styles?.customClass || '')}" style="${escapeHtml(block.styles?.backgroundColor ? `background-color:${block.styles.backgroundColor};` : '')}">
  <div class="yw-container" style="max-width:860px;margin:0 auto;">
    <div class="yw-section-header" style="text-align:center;margin-bottom:2.5rem;">
      <h2 class="yw-section-heading">${escapeHtml(props.headline)}</h2>
      ${props.subtitle ? `<p class="yw-section-subtitle">${escapeHtml(props.subtitle)}</p>` : ''}
    </div>
    <div class="yw-faq-accordion" data-behavior="${props.accordionBehavior}">
      ${accordionItemsHtml}
    </div>
  </div>
</section>${jsonLdHtml}`.trim();
}
