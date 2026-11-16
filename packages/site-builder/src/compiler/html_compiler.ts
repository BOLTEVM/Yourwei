import { BotSentinel } from '@yourwei/anti-scraping';
import {
  type PageLayoutTree,
  type RenderContext,
  PageLayoutTreeSchema,
} from '../types.js';
import { ThemeEngine } from '../theme/engine.js';
import { defaultBlockRegistry } from '../registry.js';
import { ZeroTrackerGuard, escapeHtml, sanitizeUrl } from './sanitize.js';
import { buildClientRuntimeScript } from './client_runtime.js';
import { collectCloakSources, replaceCloakedCanvases } from './cloak.js';

export interface PaymentRails { fiat: boolean; crypto: boolean }

export interface CompilerOptions {
  minify?: boolean;
  inlineCss?: boolean;
  /** Honeypot link + cloak data attributes. Deterrence only, not protection. */
  enableAntiScraping?: boolean;
  requestHost?: string;
  mode?: 'light' | 'dark' | 'auto';
  /**
   * CSP nonce for every inline script. Pass a fresh value per response; if
   * omitted one is generated per compile and returned in `headers`/`nonce`.
   */
  nonce?: string;
  /** Enabled checkout rails. Default: none, so the page shows "not taking orders yet". */
  payments?: PaymentRails;
  /** Render the "0% platform fee" line in the drawer. Off unless explicitly set. */
  showZeroPlatformFeeNotice?: boolean;
  /** Same-origin prefix of the commerce router. Default '/api/commerce'. */
  commerceApiBase?: string;
}

export interface CompiledHtmlResult {
  html: string;
  css: string;
  headers: Record<string, string>;
  title: string;
  description: string;
  /** The CSP nonce carried by the inline scripts and the CSP header. */
  nonce: string;
}

const NONCE_RE = /^[A-Za-z0-9+/_-]{16,128}={0,2}$/;

/** 144-bit random, base64url, suitable for `script-src 'nonce-…'`. */
export function generateCspNonce(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_');
}

function assertNonce(nonce: string): string {
  if (!NONCE_RE.test(nonce)) throw new Error('Invalid CSP nonce: expected 16-128 base64/base64url characters');
  return nonce;
}

function renderCheckoutDrawer(rails: PaymentRails, showFeeNotice: boolean): string {
  const taking = rails.fiat || rails.crypto;
  const feeLine = showFeeNotice
    ? `<p class="yourwei-fee-notice" style="font-size:0.75rem;margin:0 0 0.75rem;color:var(--yw-color-text-secondary);">100% direct to merchant &bull; 0% platform fee</p>`
    : '';
  const emailField = rails.fiat
    ? `<label for="yourwei-checkout-email" style="display:block;font-size:0.85rem;margin-bottom:0.25rem;">Email for your receipt</label>
        <input id="yourwei-checkout-email" type="email" autocomplete="email" inputmode="email" style="width:100%;padding:0.5rem;margin-bottom:0.75rem;border-radius:var(--yw-radius-sm);border:1px solid var(--yw-color-border-subtle);background:var(--yw-color-surface);color:var(--yw-color-text-primary);">`
    : '';
  const cryptoBtn = rails.crypto
    ? `<button id="yourwei-crypto-checkout-btn" type="button" class="yw-btn yw-btn-primary" data-action="checkout-crypto" disabled style="width:100%;">Pay with crypto wallet</button>`
    : '';
  const fiatBtn = rails.fiat
    ? `<button id="yourwei-fiat-checkout-btn" type="button" class="yw-btn ${rails.crypto ? 'yw-btn-outline' : 'yw-btn-primary'}" data-action="checkout-fiat" disabled style="width:100%;">Pay with card</button>`
    : '';
  const closedNote = taking
    ? ''
    : '<p class="yourwei-not-taking-orders" style="text-align:center;color:var(--yw-color-text-secondary);">This store is not taking orders yet.</p>';
  const escrowLine = rails.crypto
    ? `<p class="yourwei-drawer-disclaimer" style="font-size:0.7rem;color:var(--yw-color-text-muted);text-align:center;margin:0.75rem 0 0;">Crypto payments are placed in escrow through the YourweiEscrow.sol contract.</p>`
    : '';
  return `
<div id="yourwei-live" class="yw-sr-only" role="status" aria-live="polite" aria-atomic="true"></div>
<aside id="yourwei-checkout-drawer" class="yourwei-drawer" hidden aria-hidden="true" role="dialog" aria-modal="true" aria-labelledby="yourwei-drawer-title" style="position:fixed;inset:0;z-index:9999;">
  <div class="yourwei-drawer-backdrop" data-action="close-drawer" style="position:fixed;inset:0;background:rgba(0,0,0,0.5);"></div>
  <div class="yourwei-drawer-panel" tabindex="-1" style="position:fixed;top:0;right:0;bottom:0;width:100%;max-width:440px;background:var(--yw-color-surface-elevated);padding:1.5rem;display:flex;flex-direction:column;box-shadow:var(--yw-shadow-lg);">
    <header class="yourwei-drawer-header" style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid var(--yw-color-border-subtle);padding-bottom:1rem;">
      <h2 id="yourwei-drawer-title" style="margin:0;font-size:1.25rem;">Your cart</h2>
      <button type="button" class="yourwei-drawer-close-btn" data-action="close-drawer" aria-label="Close cart" style="background:none;border:none;font-size:1.5rem;cursor:pointer;color:var(--yw-color-text-primary);">&times;</button>
    </header>
    <div id="yourwei-cart-items-container" class="yourwei-drawer-items" aria-live="off" style="flex:1;overflow-y:auto;padding:1rem 0;">
      <p class="yourwei-cart-empty-message" style="text-align:center;color:var(--yw-color-text-muted);padding:3rem 0;">Your cart is empty.</p>
    </div>
    <footer class="yourwei-drawer-footer" style="border-top:1px solid var(--yw-color-border-subtle);padding-top:1rem;">
      <div class="yourwei-price-row" style="display:flex;justify-content:space-between;margin-bottom:0.75rem;font-weight:600;">
        <span>Subtotal</span>
        <span id="yourwei-cart-subtotal">&mdash;</span>
      </div>
      ${feeLine}
      <p id="yourwei-cart-message" class="yourwei-cart-message" hidden style="font-size:0.85rem;margin:0 0 0.75rem;"></p>
      ${closedNote}
      ${emailField}
      <div class="yourwei-checkout-actions" style="display:flex;flex-direction:column;gap:0.5rem;">
        ${cryptoBtn}
        ${fiatBtn}
      </div>
      ${escrowLine}
    </footer>
  </div>
</aside>`;
}

const ADD_TO_CART_RE = /<button\b([^>]*\bdata-action="add-to-cart"[^>]*)>[\s\S]*?<\/button>/g;
const JSON_LD_OPEN = '<script type="application/ld+json">';

export class HtmlCompiler {
  private static botSentinel = new BotSentinel();

  /**
   * Hardened HTTP headers. With a nonce, inline scripts must carry it
   * (`script-src 'self' 'nonce-…'`); without one no inline script may run.
   * Inline style attributes are still allowed (style-src 'unsafe-inline';
   * deliberately no nonce there, since a nonce would disable 'unsafe-inline').
   */
  static getEdgeHeaders(nonce?: string): Record<string, string> {
    const scriptSrc = nonce ? `script-src 'self' 'nonce-${assertNonce(nonce)}'` : "script-src 'self'";
    return {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=600',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Content-Security-Policy': [
        "default-src 'self'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' https://cdn.yourwei.store data: blob:",
        "media-src 'self' https://cdn.yourwei.store",
        scriptSrc,
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ].join('; '),
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
    };
  }

  /**
   * Compiles a PageLayoutTree AST into production edge-ready HTML/CSS.
   */
  static compile(tree: PageLayoutTree, options: CompilerOptions = {}): CompiledHtmlResult {
    // 1. Validate AST
    const validTree = PageLayoutTreeSchema.parse(tree);
    const nonce = options.nonce !== undefined ? assertNonce(options.nonce) : generateCspNonce();
    const rails: PaymentRails = {
      fiat: options.payments?.fiat === true,
      crypto: options.payments?.crypto === true,
    };
    const apiBase = options.commerceApiBase ?? '/api/commerce';
    if (!/^\/[A-Za-z0-9/_-]*$/.test(apiBase)) throw new Error('commerceApiBase must be a same-origin path');
    const antiScraping = options.enableAntiScraping ?? true;

    // 2. Generate CSS Custom Properties from ThemeEngine
    const themeCss = ThemeEngine.generateCssVariables(validTree.themeConfig, options.mode);

    // Base structural styling for blocks & layout
    const baseCss = `
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 0;
  font-family: var(--yw-font-body);
  background-color: var(--yw-color-bg);
  color: var(--yw-color-text-primary);
  line-height: var(--yw-line-height-normal);
  -webkit-font-smoothing: antialiased;
}
.yw-container {
  max-width: var(--yw-container-max);
  margin-left: auto;
  margin-right: auto;
  padding-left: var(--yw-container-pad);
  padding-right: var(--yw-container-pad);
}
.yw-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.65rem 1.25rem;
  font-family: var(--yw-font-body);
  font-weight: 600;
  border-radius: var(--yw-radius-md);
  text-decoration: none;
  cursor: pointer;
  transition: all 0.2s ease;
  border: 1px solid transparent;
}
.yw-btn-primary {
  background-color: var(--yw-color-brand-primary);
  color: #ffffff;
}
.yw-btn-primary:hover { opacity: 0.92; }
.yw-btn-secondary {
  background-color: var(--yw-color-brand-secondary);
  color: #ffffff;
}
.yw-btn-outline {
  border-color: var(--yw-color-border-strong);
  color: var(--yw-color-text-primary);
  background: transparent;
}
.yw-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.2rem 0.6rem;
  border-radius: var(--yw-radius-full);
  font-size: 0.75rem;
  font-weight: 600;
  background-color: var(--yw-color-badge-bg);
  color: var(--yw-color-badge-text);
}
.yw-badge-accent {
  background-color: var(--yw-color-brand-accent);
  color: #ffffff;
}
.yw-badge-warning {
  background-color: var(--yw-color-warning);
  color: #ffffff;
}
.yw-badge-error {
  background-color: var(--yw-color-error);
  color: #ffffff;
}
/* Header on small screens: logo + actions on row one, nav scrolls in its own row */
@media (max-width: 640px) {
  .yw-header-bar { flex-wrap: wrap !important; row-gap: 0.5rem; padding-top: 0.75rem !important; padding-bottom: 0.5rem !important; }
  .yw-header-bar .yw-logo { font-size: 1.05rem !important; min-width: 0; flex: 1 1 auto; }
  .yw-header-bar .yw-header-actions { gap: 0.5rem !important; flex: 0 0 auto; }
  .yw-header-bar .yw-nav-desktop { order: 3; flex: 1 1 100%; gap: 0.25rem !important; overflow-x: auto; -webkit-overflow-scrolling: touch; scrollbar-width: none; }
  .yw-header-bar .yw-nav-link { white-space: nowrap; padding: 0.4rem 0.6rem !important; }
}
/* Responsive device visibility */
@media (max-width: 640px) {
  .yw-hidden-mobile { display: none !important; }
}
@media (min-width: 641px) and (max-width: 1024px) {
  .yw-hidden-tablet { display: none !important; }
}
@media (min-width: 1025px) {
  .yw-hidden-desktop { display: none !important; }
}
.yw-sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
}
.yourwei-drawer[hidden], .yourwei-cart-message[hidden] { display: none !important; }
.yourwei-cart-line {
  display: grid; grid-template-columns: 1fr auto auto; gap: 0.5rem; align-items: center;
  padding: 0.5rem 0; border-bottom: 1px solid var(--yw-color-border-subtle);
}
.yourwei-cart-line-qty button, .yourwei-cart-remove {
  background: none; border: 1px solid var(--yw-color-border-subtle); border-radius: var(--yw-radius-sm);
  color: var(--yw-color-text-primary); cursor: pointer; padding: 0.15rem 0.5rem;
}
.yourwei-cart-line-qty span { display: inline-block; min-width: 1.75rem; text-align: center; }
.yourwei-cart-remove { grid-column: 1 / -1; justify-self: start; font-size: 0.8rem; }
.yourwei-cart-message[data-kind="error"] { color: var(--yw-color-error); }
.yourwei-cart-message[data-kind="success"] { color: var(--yw-color-success, inherit); }
.yw-btn[disabled] { opacity: 0.55; cursor: not-allowed; }
.yourwei-booking-ui { display: grid; gap: 0.75rem; width: 100%; padding: 1rem; }
.yourwei-booking-slots { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.yourwei-booking-slots [aria-pressed="true"] { background: var(--yw-color-brand-primary); color: #fff; }
`;

    const customCss = validTree.customCss || '';
    const fullCss = `${themeCss}\n${baseCss}\n${customCss}`.trim();

    // 3. Render Context
    const renderCtx: RenderContext = {
      storeId: validTree.storeId,
      theme: validTree.themeConfig,
      mode: options.mode || validTree.themeConfig.mode,
      antiScraping: {
        enableCanvasCloaking: antiScraping,
        seed: `${validTree.storeId}_${validTree.pageId}`,
      },
      requestHost: options.requestHost,
    };

    // 4. Render Header
    const headerHtml = validTree.header.visible
      ? defaultBlockRegistry.render(validTree.header, renderCtx)
      : '';

    // 5. Render Blocks
    const sortedBlocks = [...validTree.blocks].sort((a, b) => a.order - b.order);
    const blocksHtml = sortedBlocks
      .filter((b) => b.visible)
      .map((b) => defaultBlockRegistry.render(b, renderCtx))
      .join('\n');

    // 6. Render Footer
    const footerHtml = validTree.footer.visible
      ? defaultBlockRegistry.render(validTree.footer, renderCtx)
      : '';

    // 7. Honeypot link: deterrence only, not protection. Well-behaved crawlers
    // skip it (nofollow); it just flags clients that follow hidden links.
    const honeypotHtml = antiScraping
      ? this.botSentinel.generateHoneypotHtml(validTree.storeId)
      : '';

    // 8. Checkout drawer (only enabled rails render)
    const checkoutDrawerHtml = renderCheckoutDrawer(rails, options.showZeroPlatformFeeNotice === true);

    // 9. Client runtime: one inline, nonce'd script (swarm contract section 4)
    const runtimeScript = `<script nonce="${nonce}">\n${buildClientRuntimeScript({
      storeId: validTree.storeId,
      api: apiBase,
      rails,
    })}\n</script>`;

    // 10. Body: blocks, then post-passes the compiler owns
    let bodyHtml = `${headerHtml}
  <main id="main-content">
    ${blocksHtml}
    ${honeypotHtml}
  </main>
  ${footerHtml}`;
    // Cloaked canvases -> honest <img> (see cloak.ts: deterrence only)
    bodyHtml = replaceCloakedCanvases(bodyHtml, collectCloakSources(validTree), antiScraping);
    // No rail enabled: add-to-cart buttons say so instead of silently doing nothing
    if (!rails.fiat && !rails.crypto) {
      bodyHtml = bodyHtml.replace(ADD_TO_CART_RE, (_m, attrs: string) =>
        `<button${attrs} disabled aria-disabled="true">Not taking orders yet</button>`);
    }
    // JSON-LD data blocks emitted by blocks carry the nonce too. Only this exact
    // non-executable form is tagged; any other <script> in content stays
    // nonce-less and is blocked by the CSP.
    bodyHtml = bodyHtml.split(JSON_LD_OPEN).join(`<script type="application/ld+json" nonce="${nonce}">`);

    // 11. Assemble Full Document
    const fullHtml = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(validTree.seo.title || validTree.title)}</title>
  ${validTree.seo.description ? `<meta name="description" content="${escapeHtml(validTree.seo.description)}">` : ''}
  ${validTree.seo.canonicalUrl ? `<link rel="canonical" href="${sanitizeUrl(validTree.seo.canonicalUrl)}">` : ''}
  ${validTree.seo.ogImageUrl ? `<meta property="og:image" content="${sanitizeUrl(validTree.seo.ogImageUrl)}">` : ''}
  <meta name="robots" content="${escapeHtml(validTree.seo.robots || 'index, follow')}">
  <style>
${fullCss}
  </style>
</head>
<body data-theme="${validTree.themeConfig.mode}">
  ${bodyHtml}
  ${checkoutDrawerHtml}
  ${runtimeScript}
</body>
</html>
`.trim();

    // 12. Zero-Tracker Linter Pass
    const cleanHtml = ZeroTrackerGuard.scanAndCleanHtml(fullHtml);

    return {
      html: cleanHtml,
      css: fullCss,
      headers: this.getEdgeHeaders(nonce),
      title: validTree.seo.title || validTree.title,
      description: validTree.seo.description,
      nonce,
    };
  }
}
