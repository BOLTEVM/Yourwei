import { z } from 'zod';
import { escapeHtml, sanitizeAttr, sanitizeUrl } from '../compiler/sanitize.js';
import { BlockResponsiveVisibilitySchema, BlockStyleOverridesSchema } from './hero.js';
import type { RenderContext } from '../types.js';

export const FooterColumnSchema = z.object({
  title: z.string().min(1).max(50),
  links: z.array(z.object({
    label: z.string().min(1),
    url: z.string().min(1),
    isExternal: z.boolean().default(false),
  })).default([]),
});
export type FooterColumn = z.infer<typeof FooterColumnSchema>;

export const FooterSocialLinkSchema = z.object({
  platform: z.enum(['twitter', 'github', 'warpcast', 'instagram', 'discord', 'telegram', 'custom']),
  url: z.string().url(),
  label: z.string().default(''),
});
export type FooterSocialLink = z.infer<typeof FooterSocialLinkSchema>;

export const ZeroFeeGuaranteeBadgeSchema = z.object({
  enabled: z.boolean().default(true),
  badgeText: z.string().default('100% Direct-to-Merchant • 0% Platform Fee Guarantee'),
  tooltipText: z.string().default('Verified via YourweiEscrow.sol: PROTOCOL_FEE_BPS = 0. No intermediate platform skims or cuts.'),
  contractAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/).optional(),
  contractLink: z.string().url().optional(),
});
export type ZeroFeeGuaranteeBadge = z.infer<typeof ZeroFeeGuaranteeBadgeSchema>;

export const FooterBlockPropsSchema = z.object({
  storeName: z.string().min(1).default('Sovereign Merchant Atelier'),
  copyrightNotice: z.string().default('All rights reserved. Self-hosted sovereign node.'),
  columns: z.array(FooterColumnSchema).default([]),
  socialLinks: z.array(FooterSocialLinkSchema).default([]),
  zeroFeeBadge: ZeroFeeGuaranteeBadgeSchema.default({
    enabled: true,
    badgeText: '100% Direct-to-Merchant • 0% Platform Fee Guarantee',
    tooltipText: 'Verified via YourweiEscrow.sol: PROTOCOL_FEE_BPS = 0. No intermediate platform skims or cuts.',
  }),
  sovereignBadges: z.object({
    zeroTrackersPromise: z.boolean().default(true),
    decentralizedEscrow: z.boolean().default(false),
    /** Ignored: image cloaking is deterrence only, so no protection badge is rendered. */
    antiScrapingShieldActive: z.boolean().default(false),
  }).default({ zeroTrackersPromise: true, decentralizedEscrow: false, antiScrapingShieldActive: false }),
  newsletterSignup: z.object({
    enabled: z.boolean().default(false),
    heading: z.string().default('Atelier Dispatch'),
    placeholder: z.string().default('Enter your sovereign inbox...'),
    endpointUrl: z.string().optional(),
  }).optional(),
});
export type FooterBlockProps = z.infer<typeof FooterBlockPropsSchema>;

export const FooterBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('FOOTER'),
  order: z.number().int().nonnegative(),
  visible: z.boolean().default(true),
  visibility: BlockResponsiveVisibilitySchema.default({ desktop: true, tablet: true, mobile: true }),
  styles: BlockStyleOverridesSchema.default({}),
  props: FooterBlockPropsSchema,
});
export type FooterBlock = z.infer<typeof FooterBlockSchema>;

export function renderFooter(block: FooterBlock, _context: RenderContext): string {
  const { props, id } = block;
  const year = new Date().getFullYear();

  // Columns
  const columnsHtml = props.columns.map((col) => {
    const links = col.links.map((link) => {
      const target = link.isExternal ? 'target="_blank" rel="noopener noreferrer"' : '';
      return `<li style="margin-bottom:0.5rem;"><a href="${sanitizeUrl(link.url)}" ${target} style="text-decoration:none;color:var(--yw-color-text-secondary);font-size:0.9rem;">${escapeHtml(link.label)}</a></li>`;
    }).join('');
    return `
      <div class="yw-footer-col">
        <h4 style="margin-top:0;font-size:0.95rem;text-transform:uppercase;letter-spacing:0.05em;color:var(--yw-color-text-muted);">${escapeHtml(col.title)}</h4>
        <ul style="list-style:none;padding:0;margin:0;">
          ${links}
        </ul>
      </div>
    `.trim();
  }).join('\n');

  // Zero-Fee Guarantee Badge
  let zeroFeeBadgeHtml = '';
  if (props.zeroFeeBadge.enabled) {
    const contractInfo = props.zeroFeeBadge.contractAddress
      ? ` • <code>${escapeHtml(props.zeroFeeBadge.contractAddress.slice(0, 8))}...</code>`
      : '';
    zeroFeeBadgeHtml = `
      <div class="yw-zero-fee-badge" style="display:inline-flex;align-items:center;gap:0.5rem;padding:0.5rem 1rem;border-radius:var(--yw-radius-full);border:1px solid var(--yw-color-border-subtle);background:var(--yw-color-surface-elevated);font-size:0.85rem;" title="${sanitizeAttr(props.zeroFeeBadge.tooltipText)}">
        <span style="color:#10b981;font-size:1.1rem;">🛡️</span>
        <strong style="color:var(--yw-color-text-primary);">${escapeHtml(props.zeroFeeBadge.badgeText)}</strong>
        ${contractInfo}
      </div>
    `;
  }

  // Sovereign Badges
  const badges: string[] = [];
  if (props.sovereignBadges.zeroTrackersPromise) {
    badges.push('<span class="yw-badge yw-badge-primary">🔒 Zero Third-Party Trackers</span>');
  }
  if (props.sovereignBadges.decentralizedEscrow) {
    badges.push('<span class="yw-badge yw-badge-primary">⚡ Crypto payments held in on-chain escrow</span>');
  }
  // No anti-scraping badge: cloaking is deterrence only and must not be advertised as protection.

  // Social Links
  const socialIcons: Record<string, string> = {
    twitter: '𝕏',
    github: '🐙',
    warpcast: '🟣',
    instagram: '📸',
    discord: '💬',
    telegram: '✈️',
    custom: '🔗',
  };
  const socialsHtml = props.socialLinks.map((s) => {
    const icon = socialIcons[s.platform] || '🔗';
    return `<a href="${sanitizeUrl(s.url)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(s.label || s.platform)}" style="text-decoration:none;font-size:1.25rem;color:var(--yw-color-text-secondary);">${icon}</a>`;
  }).join(' ');

  return `
<footer id="yw-block-${escapeHtml(id)}" class="yw-block yw-footer ${escapeHtml(block.styles?.customClass || '')}" style="border-top:1px solid var(--yw-color-border-subtle);background:var(--yw-color-surface);padding:4rem 0 2rem 0;color:var(--yw-color-text-primary);${escapeHtml(block.styles?.backgroundColor ? `background-color:${block.styles.backgroundColor};` : '')}">
  <div class="yw-container">
    <div class="yw-footer-top" style="display:grid;grid-template-columns:repeat(auto-fit, minmax(220px, 1fr));gap:2.5rem;margin-bottom:3rem;">
      <div class="yw-footer-brand-info">
        <h3 style="margin-top:0;font-size:1.25rem;">${escapeHtml(props.storeName)}</h3>
        <p style="font-size:0.9rem;color:var(--yw-color-text-secondary);line-height:1.6;">
          ${escapeHtml(props.copyrightNotice)}
        </p>
        <div style="margin-top:1.25rem;">
          ${zeroFeeBadgeHtml}
        </div>
      </div>
      ${columnsHtml}
    </div>

    <div class="yw-footer-bottom" style="border-top:1px solid var(--yw-color-border-subtle);padding-top:2rem;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:1rem;">
      <div class="yw-sovereign-badges" style="display:flex;gap:0.5rem;flex-wrap:wrap;">
        ${badges.join(' ')}
      </div>
      <div class="yw-footer-socials" style="display:flex;gap:1rem;align-items:center;">
        ${socialsHtml}
      </div>
      <div class="yw-footer-copy" style="font-size:0.8rem;color:var(--yw-color-text-muted);width:100%;margin-top:1rem;text-align:center;">
        &copy; ${year} ${escapeHtml(props.storeName)}. Powered by Boltevm &bull; Built with Yourwei.
      </div>
    </div>
  </div>
</footer>`.trim();
}
