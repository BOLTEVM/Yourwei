import { z } from 'zod';
import { escapeHtml, sanitizeAttr, sanitizeUrl } from '../compiler/sanitize.js';
import { BlockResponsiveVisibilitySchema, BlockStyleOverridesSchema } from './hero.js';
import type { RenderContext } from '../types.js';

export const NavLinkSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1).max(40),
  url: z.string().min(1),
  isExternal: z.boolean().default(false),
  highlight: z.boolean().default(false),
  children: z.array(z.object({
    label: z.string().min(1),
    url: z.string().min(1),
    description: z.string().optional(),
  })).default([]),
});
export type NavLink = z.infer<typeof NavLinkSchema>;

export const HeaderBlockPropsSchema = z.object({
  sticky: z.boolean().default(true),
  transparentOnHero: z.boolean().default(false),
  logoText: z.string().min(1).default('Sovereign Atelier'),
  logoImageUrl: z.string().url().optional(),
  logoSvgIcon: z.string().optional(),
  logoLinkUrl: z.string().default('/'),
  navLinks: z.array(NavLinkSchema).default([
    { id: 'nav_catalog', label: 'Catalog', url: '#catalog', isExternal: false, highlight: false, children: [] },
    { id: 'nav_story', label: 'Craft & Story', url: '#story', isExternal: false, highlight: false, children: [] },
    { id: 'nav_booking', label: 'Services', url: '#booking', isExternal: false, highlight: false, children: [] },
    { id: 'nav_faq', label: 'Policies', url: '#faq', isExternal: false, highlight: false, children: [] },
  ]),
  currencySwitcher: z.object({
    enabled: z.boolean().default(true),
    supportedCurrencies: z.array(z.enum(['USD', 'EUR', 'GBP', 'BOLT', 'ETH', 'USDC'])).default(['USD', 'BOLT', 'USDC']),
    defaultCurrency: z.enum(['USD', 'EUR', 'GBP', 'BOLT', 'ETH', 'USDC']).default('USD'),
  }).default({ enabled: true, supportedCurrencies: ['USD', 'BOLT', 'USDC'], defaultCurrency: 'USD' }),
  cartButton: z.object({
    enabled: z.boolean().default(true),
    targetDrawerId: z.string().default('yourwei-checkout-drawer'),
    badgeShape: z.enum(['circle', 'pill']).default('circle'),
    iconType: z.enum(['bag', 'cart', 'basket']).default('bag'),
  }).default({ enabled: true, targetDrawerId: 'yourwei-checkout-drawer', badgeShape: 'circle', iconType: 'bag' }),
  themeToggle: z.object({
    enabled: z.boolean().default(true),
    showLabel: z.boolean().default(false),
  }).default({ enabled: true, showLabel: false }),
});
export type HeaderBlockProps = z.infer<typeof HeaderBlockPropsSchema>;

export const HeaderBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('HEADER'),
  order: z.number().int().nonnegative(),
  visible: z.boolean().default(true),
  visibility: BlockResponsiveVisibilitySchema.default({ desktop: true, tablet: true, mobile: true }),
  styles: BlockStyleOverridesSchema.default({}),
  props: HeaderBlockPropsSchema,
});
export type HeaderBlock = z.infer<typeof HeaderBlockSchema>;

const PRICED_CURRENCIES = new Set<string>(['USD']);

export function renderHeader(block: HeaderBlock, _context: RenderContext): string {
  const { props, id } = block;

  const stickyStyle = props.sticky
    ? 'position:sticky;top:0;z-index:100;backdrop-filter:var(--yw-backdrop-blur);background:var(--yw-color-surface);border-bottom:1px solid var(--yw-color-border-subtle);'
    : 'position:relative;background:var(--yw-color-surface);border-bottom:1px solid var(--yw-color-border-subtle);';

  // Logo rendering
  let logoContent = escapeHtml(props.logoText);
  if (props.logoImageUrl) {
    logoContent = `<img src="${sanitizeUrl(props.logoImageUrl)}" alt="${escapeHtml(props.logoText)}" style="height:36px;width:auto;display:block;">`;
  } else if (props.logoSvgIcon) {
    logoContent = `<span class="yw-logo-icon">${props.logoSvgIcon}</span> <span>${escapeHtml(props.logoText)}</span>`;
  }

  // Nav links
  const linksHtml = props.navLinks.map((link) => {
    const target = link.isExternal ? 'target="_blank" rel="noopener noreferrer"' : '';
    const highlightClass = link.highlight ? 'yw-nav-link-highlight' : '';
    return `<a href="${sanitizeUrl(link.url)}" class="yw-nav-link ${highlightClass}" ${target} style="text-decoration:none;color:var(--yw-color-text-primary);font-weight:500;padding:0.5rem 0.75rem;">${escapeHtml(link.label)}</a>`;
  }).join('');

  // Currency switcher
  let currencyHtml = '';
  // Only currencies the store can actually price in are offered. Prices are
  // USD-only today, so the switcher stays hidden until a second priced
  // currency exists (BOLT/ETH/USDC have no conversion behind them).
  const pricedCurrencies = props.currencySwitcher.supportedCurrencies.filter((c) => PRICED_CURRENCIES.has(c));
  if (props.currencySwitcher.enabled && pricedCurrencies.length > 1) {
    const options = pricedCurrencies.map((curr) => {
      const selected = curr === props.currencySwitcher.defaultCurrency ? 'selected' : '';
      return `<option value="${curr}" ${selected}>${curr}</option>`;
    }).join('');
    currencyHtml = `
      <div class="yw-currency-picker" style="display:inline-block;">
        <select class="yw-select yw-select-sm" data-action="switch-currency" aria-label="Select Currency" style="padding:0.25rem 0.5rem;border-radius:var(--yw-radius-sm);border:1px solid var(--yw-color-border-subtle);background:var(--yw-color-surface-elevated);color:var(--yw-color-text-primary);font-size:0.8rem;">
          ${options}
        </select>
      </div>
    `;
  }

  // Cart button
  let cartBtnHtml = '';
  if (props.cartButton.enabled) {
    const iconChar = props.cartButton.iconType === 'cart' ? '🛒' : props.cartButton.iconType === 'basket' ? '🧺' : '🛍️';
    cartBtnHtml = `
      <button class="yw-btn-cart-trigger" data-action="toggle-cart" data-target="${sanitizeAttr(props.cartButton.targetDrawerId)}" aria-label="Open Shopping Bag" style="background:transparent;border:none;cursor:pointer;display:inline-flex;align-items:center;gap:0.4rem;padding:0.4rem 0.6rem;color:var(--yw-color-text-primary);position:relative;">
        <span style="font-size:1.25rem;">${iconChar}</span>
        <span class="yw-cart-counter" data-cart-count="0" style="background:var(--yw-color-brand-primary);color:#fff;border-radius:${props.cartButton.badgeShape === 'pill' ? '9999px' : '50%'};padding:0.15rem 0.4rem;font-size:0.75rem;font-weight:bold;">0</span>
      </button>
    `;
  }

  // Theme toggle
  let themeToggleHtml = '';
  if (props.themeToggle.enabled) {
    themeToggleHtml = `
      <button class="yw-theme-toggle" data-action="toggle-theme" aria-label="Toggle Theme" style="background:transparent;border:none;cursor:pointer;padding:0.4rem;font-size:1.1rem;color:var(--yw-color-text-primary);">
        <span class="yw-theme-icon-sun">☀️</span>
        ${props.themeToggle.showLabel ? '<span style="font-size:0.8rem;margin-left:0.25rem;">Theme</span>' : ''}
      </button>
    `;
  }

  return `
<header id="yw-block-${escapeHtml(id)}" class="yw-block yw-header ${escapeHtml(block.styles?.customClass || '')}" style="${stickyStyle}">
  <div class="yw-container yw-header-bar" style="display:flex;align-items:center;justify-content:space-between;padding:1rem var(--yw-container-pad);">
    <a href="${sanitizeUrl(props.logoLinkUrl)}" class="yw-logo" style="text-decoration:none;font-weight:700;font-size:1.25rem;color:var(--yw-color-text-primary);display:flex;align-items:center;gap:0.5rem;">
      ${logoContent}
    </a>
    <nav class="yw-nav-desktop" style="display:flex;align-items:center;gap:1rem;">
      ${linksHtml}
    </nav>
    <div class="yw-header-actions" style="display:flex;align-items:center;gap:0.75rem;">
      ${currencyHtml}
      ${themeToggleHtml}
      ${cartBtnHtml}
    </div>
  </div>
</header>`.trim();
}
