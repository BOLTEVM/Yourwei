/**
 * RICH_TEXT block: structured prose (headings, paragraphs, lists, links).
 *
 * Content is a list of typed nodes, never an HTML string: every text value is
 * HTML-escaped on render and links are restricted to https/http, mailto and
 * site-relative URLs. Used for generated legal pages and the 404 page.
 */
import { z } from 'zod';
import { escapeHtml } from '../compiler/sanitize.js';
import { BlockResponsiveVisibilitySchema, BlockStyleOverridesSchema } from './hero.js';
import type { RenderContext } from '../types.js';

const SafeHrefSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine(
    (v) => /^(https?:\/\/|mailto:)/i.test(v) || (v.startsWith('/') && !v.startsWith('//')) || v.startsWith('#'),
    'Link must be http(s), mailto, a site-relative path or an anchor',
  );

export const RichTextNodeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('heading'), level: z.union([z.literal(2), z.literal(3)]).default(2), text: z.string().min(1).max(300) }),
  z.object({ kind: z.literal('paragraph'), text: z.string().min(1).max(5000) }),
  z.object({ kind: z.literal('list'), ordered: z.boolean().default(false), items: z.array(z.string().min(1).max(2000)).min(1).max(100) }),
  z.object({ kind: z.literal('link'), text: z.string().min(1).max(300), href: SafeHrefSchema, prefix: z.string().max(300).optional() }),
  z.object({ kind: z.literal('note'), text: z.string().min(1).max(2000) }),
]);
export type RichTextNode = z.infer<typeof RichTextNodeSchema>;

export const RichTextBlockPropsSchema = z.object({
  heading: z.string().max(200).optional(),
  headingTag: z.enum(['h1', 'h2']).default('h1'),
  nodes: z.array(RichTextNodeSchema).max(400).default([]),
  maxWidth: z.enum(['narrow', 'wide']).default('narrow'),
});
export type RichTextBlockProps = z.infer<typeof RichTextBlockPropsSchema>;

export const RichTextBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('RICH_TEXT'),
  order: z.number().int().nonnegative(),
  visible: z.boolean().default(true),
  visibility: BlockResponsiveVisibilitySchema.default({ desktop: true, tablet: true, mobile: true }),
  styles: BlockStyleOverridesSchema.default({}),
  props: RichTextBlockPropsSchema,
});
export type RichTextBlock = z.infer<typeof RichTextBlockSchema>;

function isSafeHref(href: string): boolean {
  return SafeHrefSchema.safeParse(href).success;
}

function renderNode(node: RichTextNode): string {
  switch (node.kind) {
    case 'heading': {
      const tag = node.level === 3 ? 'h3' : 'h2';
      return `<${tag}>${escapeHtml(node.text)}</${tag}>`;
    }
    case 'paragraph':
      return `<p>${escapeHtml(node.text)}</p>`;
    case 'list': {
      const tag = node.ordered ? 'ol' : 'ul';
      return `<${tag}>${node.items.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</${tag}>`;
    }
    case 'link': {
      const prefix = node.prefix ? `${escapeHtml(node.prefix)} ` : '';
      const href = isSafeHref(node.href) ? escapeHtml(node.href) : '#';
      return `<p>${prefix}<a href="${href}">${escapeHtml(node.text)}</a></p>`;
    }
    case 'note':
      return `<p class="yw-rich-text-note" role="note" style="padding:0.75rem 1rem;border-left:4px solid var(--yw-color-warning);background:var(--yw-color-surface-muted);border-radius:var(--yw-radius-sm);">${escapeHtml(node.text)}</p>`;
  }
}

export function renderRichText(block: RichTextBlock, _context: RenderContext): string {
  const { props, id } = block;
  const tag = props.headingTag;
  const headingHtml = props.heading ? `<${tag} class="yw-section-heading">${escapeHtml(props.heading)}</${tag}>` : '';
  const width = props.maxWidth === 'wide' ? 'var(--yw-container-max)' : '760px';
  return `
<section id="yw-block-${escapeHtml(id)}" class="yw-block yw-rich-text ${escapeHtml(block.styles?.customClass || '')}">
  <div class="yw-container" style="max-width:${width};margin:0 auto;padding-top:2.5rem;padding-bottom:2.5rem;line-height:1.65;">
    ${headingHtml}
    ${props.nodes.map(renderNode).join('\n    ')}
  </div>
</section>`.trim();
}
