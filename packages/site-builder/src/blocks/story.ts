import { z } from 'zod';
import { escapeHtml, sanitizeAttr, sanitizeRichHtml, sanitizeUrl } from '../compiler/sanitize.js';
import { BlockResponsiveVisibilitySchema, BlockStyleOverridesSchema } from './hero.js';
import type { RenderContext } from '../types.js';

export const StoryGalleryItemSchema = z.object({
  id: z.string().min(1),
  url: z.string().url(),
  cloakedUrl: z.string().url().optional(),
  canvasSeed: z.string().optional(),
  caption: z.string().default(''),
  aspectRatio: z.enum(['1:1', '4:3', '16:9', '3:4']).default('4:3'),
  isHero: z.boolean().default(false),
});
export type StoryGalleryItem = z.infer<typeof StoryGalleryItemSchema>;

export const StoryAuthorProfileSchema = z.object({
  name: z.string().min(1),
  role: z.string().default('Master Artisan & Founder'),
  bio: z.string().default(''),
  avatarUrl: z.string().url().optional(),
  walletAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/).optional(),
  signatureImageUrl: z.string().url().optional(),
});
export type StoryAuthorProfile = z.infer<typeof StoryAuthorProfileSchema>;

export const BoltevmProofOfCreationBadgeSchema = z.object({
  enabled: z.boolean().default(true),
  contractAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/).optional(),
  contentHashHex: z.string().regex(/^0x[a-fA-F0-9]{64}$/, 'Must be 32-byte hex hash'),
  perceptualDHashHex: z.string().regex(/^0x[a-fA-F0-9]{16,64}$/).optional(),
  creatorAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  timestamp: z.number().int().positive(),
  blockNumber: z.number().int().positive().optional(),
  eip712SignatureHex: z.string().regex(/^0x[a-fA-F0-9]{130}$/).optional(),
  badgeText: z.string().default('Verified Boltevm Prior-Art'),
  verificationTooltip: z.string().default('Cryptographically anchored to Boltevm block timestamp. Tamper-evident defense against unauthorized AI training.'),
  explorerUrl: z.string().url().optional(),
});
export type BoltevmProofOfCreationBadge = z.infer<typeof BoltevmProofOfCreationBadgeSchema>;

export const StoryBlockPropsSchema = z.object({
  headline: z.string().min(1).max(120),
  leadParagraph: z.string().max(350).default(''),
  narrativeHtml: z.string().min(1),
  author: StoryAuthorProfileSchema.optional(),
  gallery: z.array(StoryGalleryItemSchema).default([]),
  galleryLayout: z.enum(['masonry', 'carousel', 'grid', 'split_duo']).default('split_duo'),
  proofOfCreation: BoltevmProofOfCreationBadgeSchema.optional(),
});
export type StoryBlockProps = z.infer<typeof StoryBlockPropsSchema>;

export const StoryBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('STORY'),
  order: z.number().int().nonnegative(),
  visible: z.boolean().default(true),
  visibility: BlockResponsiveVisibilitySchema.default({ desktop: true, tablet: true, mobile: true }),
  styles: BlockStyleOverridesSchema.default({}),
  props: StoryBlockPropsSchema,
});
export type StoryBlock = z.infer<typeof StoryBlockSchema>;

export function renderStory(block: StoryBlock, context: RenderContext): string {
  const { props, id } = block;
  const isCloaked = context.antiScraping?.enableCanvasCloaking ?? true;

  // Render gallery
  const galleryHtml = props.gallery.map((item) => {
    let mediaHtml = '';
    const ratioMap: Record<string, string> = {
      '1:1': '1/1',
      '4:3': '4/3',
      '16:9': '16/9',
      '3:4': '3/4',
    };
    const cssRatio = ratioMap[item.aspectRatio] || '4/3';

    if (isCloaked && (item.cloakedUrl || item.url)) {
      const src = item.cloakedUrl || item.url;
      const seed = item.canvasSeed || `story_seed_${item.id}`;
      mediaHtml = `
        <div class="yourwei-canvas-wrapper" style="position:relative;width:100%;aspect-ratio:${cssRatio};overflow:hidden;border-radius:var(--yw-radius-md);">
          <canvas class="yourwei-cloaked-canvas" width="640" height="480" data-seed="${sanitizeAttr(seed)}" data-tiles="16" data-src="${sanitizeUrl(src)}" style="width:100%;height:100%;object-fit:cover;display:block;"></canvas>
          <noscript><img src="${sanitizeUrl(src)}" alt="${escapeHtml(item.caption)}" loading="lazy" style="width:100%;height:100%;object-fit:cover;"></noscript>
        </div>`;
    } else {
      mediaHtml = `
        <div style="width:100%;aspect-ratio:${cssRatio};overflow:hidden;border-radius:var(--yw-radius-md);">
          <img src="${sanitizeUrl(item.url)}" alt="${escapeHtml(item.caption)}" loading="lazy" style="width:100%;height:100%;object-fit:cover;display:block;">
        </div>`;
    }

    return `
      <figure class="yw-story-gallery-item" style="margin:0;">
        ${mediaHtml}
        ${item.caption ? `<figcaption style="margin-top:0.5rem;font-size:0.8rem;color:var(--yw-color-text-muted);">${escapeHtml(item.caption)}</figcaption>` : ''}
      </figure>
    `;
  }).join('\n');

  // Proof of Creation badge
  let proofBadgeHtml = '';
  if (props.proofOfCreation && props.proofOfCreation.enabled) {
    const poc = props.proofOfCreation;
    const shortHash = `${poc.contentHashHex.slice(0, 10)}...${poc.contentHashHex.slice(-8)}`;
    const shortCreator = `${poc.creatorAddress.slice(0, 6)}...${poc.creatorAddress.slice(-4)}`;
    const dateStr = new Date(poc.timestamp).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });

    proofBadgeHtml = `
      <div class="yw-proof-of-creation-badge" style="border:1px solid var(--yw-color-border-subtle);border-radius:var(--yw-radius-md);padding:1rem;margin-top:2rem;background:var(--yw-color-surface-elevated);display:flex;align-items:center;gap:1rem;">
        <div style="font-size:1.75rem;">🛡️</div>
        <div>
          <div style="display:flex;align-items:center;gap:0.5rem;">
            <strong style="color:var(--yw-color-brand-primary);">${escapeHtml(poc.badgeText)}</strong>
            <span class="yw-badge yw-badge-primary">On-Chain</span>
          </div>
          <div style="font-size:0.8rem;color:var(--yw-color-text-secondary);margin-top:0.25rem;">
            <span>Creator: <code>${escapeHtml(shortCreator)}</code></span> • 
            <span>Hash: <code>${escapeHtml(shortHash)}</code></span> • 
            <span>Date: ${escapeHtml(dateStr)}</span>
          </div>
          <p style="font-size:0.75rem;color:var(--yw-color-text-muted);margin:0.25rem 0 0 0;" title="${sanitizeAttr(poc.verificationTooltip)}">
            ${escapeHtml(poc.verificationTooltip)}
          </p>
        </div>
      </div>
    `;
  }

  // Author profile
  let authorHtml = '';
  if (props.author) {
    const auth = props.author;
    const avatar = auth.avatarUrl
      ? `<img src="${sanitizeUrl(auth.avatarUrl)}" alt="${escapeHtml(auth.name)}" style="width:48px;height:48px;border-radius:50%;object-fit:cover;">`
      : '';
    authorHtml = `
      <div class="yw-story-author" style="display:flex;align-items:center;gap:1rem;margin-top:1.5rem;">
        ${avatar}
        <div>
          <strong style="display:block;">${escapeHtml(auth.name)}</strong>
          <span style="font-size:0.85rem;color:var(--yw-color-text-secondary);">${escapeHtml(auth.role)}</span>
        </div>
      </div>
    `;
  }

  return `
<section id="yw-block-${escapeHtml(id)}" class="yw-block yw-story ${escapeHtml(block.styles?.customClass || '')}" style="${escapeHtml(block.styles?.backgroundColor ? `background-color:${block.styles.backgroundColor};` : '')}">
  <div class="yw-container">
    <div class="yw-story-layout" style="display:grid;grid-template-columns:repeat(auto-fit, minmax(320px, 1fr));gap:3rem;align-items:center;">
      <div class="yw-story-text-column">
        <h2 class="yw-section-heading">${escapeHtml(props.headline)}</h2>
        ${props.leadParagraph ? `<p class="yw-story-lead" style="font-size:1.15rem;line-height:1.6;color:var(--yw-color-text-secondary);margin-bottom:1rem;">${escapeHtml(props.leadParagraph)}</p>` : ''}
        <div class="yw-story-narrative" style="line-height:1.7;">
          ${sanitizeRichHtml(props.narrativeHtml)}
        </div>
        ${authorHtml}
        ${proofBadgeHtml}
      </div>
      <div class="yw-story-gallery-column" style="display:grid;grid-template-columns:repeat(auto-fit, minmax(200px, 1fr));gap:1rem;">
        ${galleryHtml}
      </div>
    </div>
  </div>
</section>`.trim();
}
