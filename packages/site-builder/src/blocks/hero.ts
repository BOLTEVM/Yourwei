import { z } from 'zod';
import { escapeHtml, sanitizeAttr, sanitizeUrl } from '../compiler/sanitize.js';
import type { RenderContext } from '../types.js';

export const HeroCtaActionSchema = z.object({
  label: z.string().min(1).max(50),
  href: z.string().default('#'),
  target: z.enum(['_self', '_blank']).default('_self'),
  actionType: z.enum(['navigate', 'open_cart', 'book_service', 'scroll_to']).default('navigate'),
  variant: z.enum(['primary', 'secondary', 'outline', 'glow']).default('primary'),
});
export type HeroCtaAction = z.infer<typeof HeroCtaActionSchema>;

export const HeroBackgroundMediaSchema = z.object({
  mediaType: z.enum(['none', 'image', 'video', 'cloaked_canvas']).default('none'),
  url: z.string().url().optional(),
  cloakedUrl: z.string().url().optional(),
  canvasSeed: z.string().optional(),
  posterUrl: z.string().url().optional(),
  videoMimeType: z.string().default('video/mp4'),
  overlayOpacity: z.number().min(0).max(1).default(0.4),
  overlayGradient: z.string().optional(),
  autoplay: z.boolean().default(true),
  loop: z.boolean().default(true),
  muted: z.boolean().default(true),
});
export type HeroBackgroundMedia = z.infer<typeof HeroBackgroundMediaSchema>;

export const HeroBlockPropsSchema = z.object({
  badgeText: z.string().max(60).optional(),
  heading: z.string().min(1).max(120),
  headingTag: z.enum(['h1', 'h2']).default('h1'),
  subtitle: z.string().max(300).default(''),
  alignment: z.enum(['left', 'center', 'right']).default('center'),
  primaryCta: HeroCtaActionSchema.optional(),
  secondaryCta: HeroCtaActionSchema.optional(),
  background: HeroBackgroundMediaSchema.default({ mediaType: 'none', overlayOpacity: 0.4 }),
  heightPreset: z.enum(['full_screen', 'large_75vh', 'medium_50vh', 'compact_35vh']).default('large_75vh'),
});
export type HeroBlockProps = z.infer<typeof HeroBlockPropsSchema>;

export const BlockResponsiveVisibilitySchema = z.object({
  desktop: z.boolean().default(true),
  tablet: z.boolean().default(true),
  mobile: z.boolean().default(true),
});
export type BlockResponsiveVisibility = z.infer<typeof BlockResponsiveVisibilitySchema>;

export const BlockStyleOverridesSchema = z.object({
  paddingTop: z.string().optional(),
  paddingBottom: z.string().optional(),
  marginTop: z.string().optional(),
  marginBottom: z.string().optional(),
  backgroundColor: z.string().optional(),
  customClass: z.string().optional(),
});
export type BlockStyleOverrides = z.infer<typeof BlockStyleOverridesSchema>;

export const HeroBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('HERO'),
  order: z.number().int().nonnegative(),
  visible: z.boolean().default(true),
  visibility: BlockResponsiveVisibilitySchema.default({ desktop: true, tablet: true, mobile: true }),
  styles: BlockStyleOverridesSchema.default({}),
  props: HeroBlockPropsSchema,
});
export type HeroBlock = z.infer<typeof HeroBlockSchema>;

export function renderHero(block: HeroBlock, _context: RenderContext): string {
  const { props, id } = block;
  const heightClassMap: Record<string, string> = {
    full_screen: 'min-height: 100vh;',
    large_75vh: 'min-height: 75vh;',
    medium_50vh: 'min-height: 50vh;',
    compact_35vh: 'min-height: 35vh;',
  };

  const heightStyle = heightClassMap[props.heightPreset] || 'min-height: 75vh;';
  const alignClass = `text-align: ${props.alignment};`;

  let bgHtml = '';
  if (props.background.mediaType === 'image' && props.background.url) {
    bgHtml = `<div class="yw-hero-bg-media" style="position:absolute;inset:0;background-image:url('${sanitizeUrl(props.background.url)}');background-size:cover;background-position:center;z-index:0;"></div>`;
  } else if (props.background.mediaType === 'cloaked_canvas' && (props.background.cloakedUrl || props.background.url)) {
    const src = props.background.cloakedUrl || props.background.url;
    const seed = props.background.canvasSeed || `hero_seed_${block.id}`;
    bgHtml = `
      <div class="yourwei-canvas-wrapper yw-hero-bg-media" style="position:absolute;inset:0;overflow:hidden;z-index:0;">
        <canvas class="yourwei-cloaked-canvas" width="1280" height="720" data-seed="${sanitizeAttr(seed)}" data-tiles="16" data-src="${sanitizeUrl(src)}" style="width:100%;height:100%;object-fit:cover;"></canvas>
        <noscript><img src="${sanitizeUrl(src)}" alt="${escapeHtml(props.heading)}" loading="lazy" style="width:100%;height:100%;object-fit:cover;"></noscript>
      </div>`;
  } else if (props.background.mediaType === 'video' && props.background.url) {
    const autoplay = props.background.autoplay ? 'autoplay' : '';
    const loop = props.background.loop ? 'loop' : '';
    const muted = props.background.muted ? 'muted' : '';
    bgHtml = `
      <div class="yw-hero-bg-media" style="position:absolute;inset:0;overflow:hidden;z-index:0;">
        <video ${autoplay} ${loop} ${muted} playsinline style="width:100%;height:100%;object-fit:cover;">
          <source src="${sanitizeUrl(props.background.url)}" type="${escapeHtml(props.background.videoMimeType)}">
        </video>
      </div>`;
  }

  const overlayOpacity = props.background.overlayOpacity ?? 0.4;
  const overlayGradient = props.background.overlayGradient || `rgba(0,0,0,${overlayOpacity})`;
  const overlayHtml = `<div class="yw-hero-overlay" style="position:absolute;inset:0;background:${escapeHtml(overlayGradient)};z-index:1;"></div>`;

  const badgeHtml = props.badgeText
    ? `<div class="yw-hero-badge"><span class="yw-badge">${escapeHtml(props.badgeText)}</span></div>`
    : '';

  const HeadingTag = props.headingTag === 'h2' ? 'h2' : 'h1';
  const headingHtml = `<${HeadingTag} class="yw-hero-heading">${escapeHtml(props.heading)}</${HeadingTag}>`;
  const subtitleHtml = props.subtitle ? `<p class="yw-hero-subtitle">${escapeHtml(props.subtitle)}</p>` : '';

  const renderCta = (cta: HeroCtaAction) => {
    const dataAction = cta.actionType === 'open_cart'
      ? 'data-action="open-cart"'
      : cta.actionType === 'book_service'
      ? 'data-action="book-service"'
      : '';
    const variantClass = `yw-btn yw-btn-${cta.variant}`;
    return `<a href="${sanitizeUrl(cta.href)}" target="${escapeHtml(cta.target)}" class="${variantClass}" ${dataAction}>${escapeHtml(cta.label)}</a>`;
  };

  const ctaGroupHtml = (props.primaryCta || props.secondaryCta)
    ? `<div class="yw-hero-actions">
        ${props.primaryCta ? renderCta(props.primaryCta) : ''}
        ${props.secondaryCta ? renderCta(props.secondaryCta) : ''}
      </div>`
    : '';

  return `
<section id="yw-block-${escapeHtml(id)}" class="yw-block yw-hero ${escapeHtml(block.styles?.customClass || '')}" style="position:relative;display:flex;align-items:center;justify-content:center;${heightStyle};${alignClass};${escapeHtml(block.styles?.backgroundColor ? `background-color:${block.styles.backgroundColor};` : '')}">
  ${bgHtml}
  ${overlayHtml}
  <div class="yw-container" style="position:relative;z-index:2;width:100%;">
    <div class="yw-hero-content" style="max-width:800px;margin:${props.alignment === 'center' ? '0 auto' : props.alignment === 'right' ? '0 0 0 auto' : '0'};">
      ${badgeHtml}
      ${headingHtml}
      ${subtitleHtml}
      ${ctaGroupHtml}
    </div>
  </div>
</section>`.trim();
}
