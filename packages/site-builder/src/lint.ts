/**
 * Pre-publish content lint. `lintSiteForPublish` returns every problem found;
 * any issue with severity 'error' blocks publishing. Messages are written for
 * the merchant: what is wrong, where, and what to do.
 *
 * Sample-content detection is driven by the starter templates themselves:
 * the four templates are generated once and their sample product ids,
 * service ids, writing prompts, example copy and placeholder image URLs become
 * fingerprints, so a new template sample is caught without editing this file.
 * Generic markers are checked too: ids prefixed `sample_`, testimonials
 * authored as "Sample review" / badged "Sample content", and any URL under
 * https://cdn.yourwei.store/templates/.
 *
 * Link resolution follows pages/routes.ts: '/', '/<page slug>',
 * '/products/<product slug>', '/legal/<privacy|terms|returns>', and '#anchor'
 * (resolved against block ids on the same page).
 */
import type { SiteManifest } from './site.js';
import type { AnyBlockInstance, FooterBlock, HeaderBlock, PageLayoutTree } from './types.js';
import { SITE_TEMPLATES, createSiteFromTemplate } from './templates.js';
import { LEGAL_PAGE_KINDS, LEGAL_PAGE_TITLES, blockAnchor, type LegalPageKind } from './pages/routes.js';

export interface LintIssue {
  severity: 'error' | 'warning';
  blockId?: string;
  pageSlug?: string;
  message: string;
}

export const TEMPLATE_MEDIA_PREFIX = 'https://cdn.yourwei.store/templates/';
const SEO_TITLE_MAX = 70;
/** SeoMetadataSchema's default when a page never set a title. */
const DEFAULT_SEO_TITLES = new Set(['sovereign storefront']);

const DEFAULT_NAME_RE = /^(?:(?:your|my|the|test|demo|sample|example|new)\s+)?(?:store|shop|business|brand|company)(?:\s+name)?$/i;
const REGISTRY_DEFAULT_NAMES = new Set(['sovereign atelier', 'sovereign merchant atelier', 'store name', 'untitled', 'untitled store', 'your brand']);

export function isDefaultStoreName(name: string): boolean {
  const n = name.trim().replace(/\s+/g, ' ');
  return n === '' || DEFAULT_NAME_RE.test(n) || REGISTRY_DEFAULT_NAMES.has(n.toLowerCase());
}

// ---------------------------------------------------------------------------
// Template fingerprints
// ---------------------------------------------------------------------------

interface TemplateFingerprints {
  productIds: Set<string>;
  serviceIds: Set<string>;
  storyPrompts: Set<string>;
  storyNarratives: Set<string>;
  heroHeadings: Set<string>;
  faqAnswers: Set<string>;
  testimonialSubtitles: Set<string>;
}

let fingerprints: TemplateFingerprints | undefined;

function norm(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function templateFingerprints(): TemplateFingerprints {
  if (fingerprints) return fingerprints;
  const fp: TemplateFingerprints = {
    productIds: new Set(),
    serviceIds: new Set(),
    storyPrompts: new Set(),
    storyNarratives: new Set(),
    heroHeadings: new Set(),
    faqAnswers: new Set(),
    testimonialSubtitles: new Set(),
  };
  for (const t of SITE_TEMPLATES) {
    const tree = createSiteFromTemplate(t.id, { storeId: 'lint_fingerprint', storeName: 'Lint Fingerprint', now: 1 });
    for (const b of tree.blocks) {
      switch (b.type) {
        case 'PRODUCT_GRID': b.props.products.forEach((p) => fp.productIds.add(p.productId)); break;
        case 'SERVICE_BOOKING': fp.serviceIds.add(b.props.serviceId); break;
        case 'STORY':
          if (b.props.leadParagraph) fp.storyPrompts.add(norm(b.props.leadParagraph));
          fp.storyNarratives.add(norm(b.props.narrativeHtml));
          break;
        case 'HERO': fp.heroHeadings.add(norm(b.props.heading)); break;
        case 'FAQ': b.props.items.forEach((i) => fp.faqAnswers.add(norm(i.answerHtml))); break;
        case 'TESTIMONIAL': if (b.props.subtitle) fp.testimonialSubtitles.add(norm(b.props.subtitle)); break;
        default: break;
      }
    }
  }
  fingerprints = fp;
  return fp;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type AnyPageBlock = AnyBlockInstance | HeaderBlock | FooterBlock;

function pageBlocks(page: PageLayoutTree): AnyPageBlock[] {
  return [page.header, ...page.blocks, page.footer];
}

function blockLabel(b: AnyPageBlock): string {
  const p = b.props as Record<string, unknown>;
  for (const k of ['heading', 'headline', 'title', 'logoText', 'storeName']) {
    const v = p[k];
    if (typeof v === 'string' && v.trim()) return `'${norm(v)}'`;
  }
  const names: Record<string, string> = {
    HEADER: 'the header', FOOTER: 'the footer', HERO: 'the hero banner', PRODUCT_GRID: 'the product grid',
    SERVICE_BOOKING: 'the booking section', STORY: 'the story section', TESTIMONIAL: 'the reviews section',
    FAQ: 'the FAQ', PRODUCT_DETAIL: 'the product details', RICH_TEXT: 'the text section',
  };
  return names[b.type] ?? `block ${b.id}`;
}

function pageLabel(page: PageLayoutTree): string {
  return page.slug === 'home' ? 'your home page' : `the '${page.title}' page`;
}

function n(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function isSampleId(id: string): boolean {
  return /^sample[_-]/i.test(id);
}

/** Every string in a value, with a key path, for placeholder-URL scanning. */
function walkStrings(value: unknown, visit: (s: string, key: string) => void, key = ''): void {
  if (typeof value === 'string') visit(value, key);
  else if (Array.isArray(value)) value.forEach((v) => walkStrings(v, visit, key));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) walkStrings(v, visit, k);
  }
}

function hrefsInHtml(html: string): string[] {
  const out: string[] = [];
  const re = /href\s*=\s*["']([^"']+)["']/gi;
  let mt: RegExpExecArray | null;
  while ((mt = re.exec(html))) if (mt[1]) out.push(mt[1]);
  return out;
}

/** Internal link targets a block points at (external URLs are ignored later). */
function blockLinks(b: AnyPageBlock): Array<{ url: string; label: string }> {
  const links: Array<{ url: string; label: string }> = [];
  switch (b.type) {
    case 'HEADER':
      links.push({ url: b.props.logoLinkUrl, label: 'logo link' });
      for (const l of b.props.navLinks) {
        if (!l.isExternal) links.push({ url: l.url, label: `menu link '${l.label}'` });
        for (const c of l.children) links.push({ url: c.url, label: `menu link '${c.label}'` });
      }
      break;
    case 'FOOTER':
      for (const col of b.props.columns) for (const l of col.links) if (!l.isExternal) links.push({ url: l.url, label: `footer link '${l.label}'` });
      break;
    case 'HERO':
      if (b.props.primaryCta) links.push({ url: b.props.primaryCta.href, label: `button '${b.props.primaryCta.label}'` });
      if (b.props.secondaryCta) links.push({ url: b.props.secondaryCta.href, label: `button '${b.props.secondaryCta.label}'` });
      break;
    case 'STORY':
      for (const h of hrefsInHtml(b.props.narrativeHtml)) links.push({ url: h, label: 'a link in the story text' });
      break;
    case 'FAQ':
      for (const item of b.props.items) for (const h of hrefsInHtml(item.answerHtml)) links.push({ url: h, label: `a link in the answer to '${item.question}'` });
      break;
    case 'RICH_TEXT':
      for (const node of b.props.nodes) if (node.kind === 'link') links.push({ url: node.href, label: `link '${node.text}'` });
      break;
    default:
      break;
  }
  return links;
}

const KNOWN_DOM_ANCHORS = new Set(['', 'top', 'main-content', 'yourwei-checkout-drawer', 'yourwei-booking-scheduler']);

function anchorExists(page: PageLayoutTree, frag: string): boolean {
  if (KNOWN_DOM_ANCHORS.has(frag)) return true;
  return pageBlocks(page).some((b) => {
    if (blockAnchor(b.id) === frag || b.id === frag || b.id.endsWith(`_${frag}`)) return true;
    return b.type === 'SERVICE_BOOKING' && b.props.mountPointId === frag;
  });
}

/** Returns why an internal URL is broken, or null when it resolves (or is external). */
function brokenLinkReason(url: string, m: SiteManifest, page: PageLayoutTree): string | null {
  const u = url.trim();
  if (!u) return 'is empty';
  if (/^(https?:|mailto:|tel:)/i.test(u) || u.startsWith('//')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return null; // other schemes are the sanitizer's job, not a broken link
  if (u.startsWith('#')) {
    const frag = decodeURIComponentSafe(u.slice(1));
    return anchorExists(page, frag) ? null : `points at a section '#${frag}' that isn't on this page`;
  }
  const [pathAndQuery, frag] = u.split('#', 2) as [string, string | undefined];
  const path = (pathAndQuery.split('?')[0] ?? '').replace(/\/+$/, '');
  const segs = (path.startsWith('/') ? path.slice(1) : path).split('/').filter(Boolean).map(decodeURIComponentSafe);
  let target: PageLayoutTree | undefined;
  if (segs.length === 0) {
    target = m.pages.find((p) => p.slug === 'home');
    if (!target) return "points at the home page, but the site has no 'home' page";
  } else if (segs[0] === 'products') {
    if (segs.length !== 2) return 'is not a valid product link (use /products/<product-slug>)';
    return m.products.some((p) => p.slug === segs[1]) ? null : `points at a product '${segs[1]}' that isn't in your catalog`;
  } else if (segs[0] === 'legal') {
    const kind = segs[1] as LegalPageKind | undefined;
    if (segs.length !== 2 || !kind || !LEGAL_PAGE_KINDS.includes(kind)) return 'is not a valid policy link (use /legal/privacy, /legal/terms or /legal/returns)';
    return m.legal[kind] ? null : `points at the ${LEGAL_PAGE_TITLES[kind]} page, which isn't turned on`;
  } else {
    if (segs.length !== 1) return `points at '${path}', which isn't a page on this site`;
    target = m.pages.find((p) => p.slug === segs[0]);
    if (!target) return `points at a page '${segs[0]}' that doesn't exist`;
  }
  if (frag && target && !anchorExists(target, decodeURIComponentSafe(frag))) {
    return `points at a section '#${frag}' that isn't on ${pageLabel(target)}`;
  }
  return null;
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// ---------------------------------------------------------------------------
// Lint
// ---------------------------------------------------------------------------

export function lintSiteForPublish(m: SiteManifest): LintIssue[] {
  const issues: LintIssue[] = [];
  const err = (message: string, where: { pageSlug?: string; blockId?: string } = {}) => issues.push({ severity: 'error', message, ...where });
  const warn = (message: string, where: { pageSlug?: string; blockId?: string } = {}) => issues.push({ severity: 'warning', message, ...where });
  const fp = templateFingerprints();

  const catalogIds = new Set(m.products.map((p) => p.productId));
  const serviceIds = new Set(m.services.map((s) => s.serviceId));

  // --- Store-level ---------------------------------------------------------
  if (isDefaultStoreName(m.storeName)) {
    err(`Your store is still called '${m.storeName}'. Give it your real business name before publishing.`);
  }

  // --- Catalog --------------------------------------------------------------
  for (const p of m.products) {
    const where = {};
    if (isSampleId(p.productId) || fp.productIds.has(p.productId)) {
      err(`'${p.title}' is a sample product from the template. Replace it with one of your own products or delete it.`, where);
    }
    if (!Number.isInteger(p.priceCents) || p.priceCents <= 0) {
      err(`'${p.title}' has no price. Set a price above $0.00.`, where);
    }
    if (p.imageUrl && !p.imageAlt?.trim()) {
      err(`The photo of '${p.title}' has no description (alt text). Describe the photo so screen-reader users know what it shows.`, where);
    }
    if (p.imageUrl?.startsWith(TEMPLATE_MEDIA_PREFIX)) {
      err(`'${p.title}' still uses a placeholder photo from the template. Upload your own photo.`, where);
    }
  }
  for (const s of m.services) {
    if (isSampleId(s.serviceId) || fp.serviceIds.has(s.serviceId)) {
      err(`'${s.title}' is a sample service from the template. Replace it with your own service or delete it.`);
    }
  }

  // --- Payments & legal ------------------------------------------------------
  const p = m.payments;
  if (p.crypto) {
    const missing = [!p.merchantAddress ? 'the wallet address that receives payments' : '', !p.escrowAddress ? 'the escrow contract address' : ''].filter(Boolean);
    if (missing.length) err(`Crypto payments are turned on but ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} missing. Add ${missing.length === 1 ? 'it' : 'them'} in Payments, or turn crypto payments off.`);
  }
  if (!p.fiat && !p.crypto && (m.products.length > 0 || m.services.length > 0)) {
    warn('No payment method is turned on, so customers cannot pay. Turn on card payments, crypto payments, or both.');
  }
  if (p.fiat || p.crypto) {
    const off = LEGAL_PAGE_KINDS.filter((k) => m.legal[k] !== true);
    if (off.length) {
      err(`You take payments but these policy pages are turned off: ${off.map((k) => LEGAL_PAGE_TITLES[k]).join(', ')}. Turn them on in Legal pages and review the text before publishing.`);
    }
  }

  // --- Pages ----------------------------------------------------------------
  for (const page of m.pages) {
    const pageSlug = page.slug;
    const where = (blockId?: string) => (blockId ? { pageSlug, blockId } : { pageSlug });

    // SEO
    const seoTitle = page.seo?.title?.trim() ?? '';
    if (!seoTitle || DEFAULT_SEO_TITLES.has(seoTitle.toLowerCase())) {
      warn(`${capitalise(pageLabel(page))} has no search-engine title. Add one (up to ${SEO_TITLE_MAX} characters).`, where());
    } else if (seoTitle.length > SEO_TITLE_MAX) {
      warn(`The search-engine title of ${pageLabel(page)} is ${seoTitle.length} characters; search results cut it off after ${SEO_TITLE_MAX}. Shorten it.`, where());
    }
    if (!page.seo?.description?.trim()) {
      warn(`${capitalise(pageLabel(page))} has no search-engine description. Add a sentence or two describing it.`, where());
    }

    // Duplicate block ids
    const seen = new Map<string, number>();
    for (const b of pageBlocks(page)) seen.set(b.id, (seen.get(b.id) ?? 0) + 1);
    for (const [id, count] of seen) {
      if (count > 1) err(`${n(count, 'section')} on ${pageLabel(page)} share the id '${id}'. Give each section a unique id (duplicate the section again or rename it).`, where(id));
    }

    for (const b of pageBlocks(page)) {
      const label = blockLabel(b);
      const at = where(b.id);

      // Placeholder images anywhere in the block
      let placeholderImages = 0;
      walkStrings(b.props, (s) => { if (s.startsWith(TEMPLATE_MEDIA_PREFIX)) placeholderImages++; });
      if (placeholderImages > 0) {
        err(`Replace the ${n(placeholderImages, 'placeholder image')} in ${label} with your own photos before publishing.`, at);
      }

      switch (b.type) {
        case 'HEADER':
          if (isDefaultStoreName(b.props.logoText)) err(`The header still shows '${b.props.logoText}' as the store name. Change it to your business name.`, at);
          if (b.props.logoImageUrl && !b.props.logoText.trim()) err('Your logo image has no text description. Fill in the logo text.', at);
          break;
        case 'FOOTER':
          if (isDefaultStoreName(b.props.storeName)) err(`The footer still shows '${b.props.storeName}' as the store name. Change it to your business name.`, at);
          break;
        case 'HERO':
          if (fp.heroHeadings.has(norm(b.props.heading))) warn(`The headline of ${label} is the template's example text. Rewrite it in your own words.`, at);
          break;
        case 'PRODUCT_GRID': {
          const items = b.props.products;
          if (items.length === 0) {
            err(`${capitalise(label)} has no products. Add products to it, or remove the section.`, at);
            break;
          }
          const samples = items.filter((it) => isSampleId(it.productId) || fp.productIds.has(it.productId));
          if (samples.length) err(`Replace the ${n(samples.length, 'sample product')} in ${label} with your own products before publishing.`, at);
          const unknown = items.filter((it) => !samples.includes(it) && !catalogIds.has(it.productId));
          if (unknown.length) err(`${capitalise(label)} shows ${n(unknown.length, 'product')} that ${unknown.length === 1 ? "isn't" : "aren't"} in your catalog (${unknown.map((u) => `'${u.title}'`).join(', ')}). Add ${unknown.length === 1 ? 'it' : 'them'} to your catalog or remove ${unknown.length === 1 ? 'it' : 'them'} from the grid.`, at);
          const noAlt = items.filter((it) => !it.altText.trim());
          if (noAlt.length) err(`${n(noAlt.length, 'product photo')} in ${label} ${noAlt.length === 1 ? 'has' : 'have'} no description (alt text): ${noAlt.map((u) => `'${u.title}'`).join(', ')}. Describe each photo.`, at);
          const free = items.filter((it) => it.basePriceCents <= 0);
          if (free.length) err(`${n(free.length, 'product')} in ${label} ${free.length === 1 ? 'has' : 'have'} no price: ${free.map((u) => `'${u.title}'`).join(', ')}. Set a price above $0.00.`, at);
          break;
        }
        case 'SERVICE_BOOKING':
          if (isSampleId(b.props.serviceId) || fp.serviceIds.has(b.props.serviceId)) {
            err(`${capitalise(label)} is the template's sample service. Replace it with a service you offer, or remove the section.`, at);
          } else if (!serviceIds.has(b.props.serviceId)) {
            err(`${capitalise(label)} books a service ('${b.props.serviceId}') that isn't in your services list. Pick one of your services or remove the section.`, at);
          }
          break;
        case 'STORY':
          if (b.props.leadParagraph && fp.storyPrompts.has(norm(b.props.leadParagraph))) {
            err(`${capitalise(label)} still shows the template's writing prompt ("${truncateText(b.props.leadParagraph, 60)}"). Replace it with your own introduction.`, at);
          }
          if (fp.storyNarratives.has(norm(b.props.narrativeHtml))) {
            warn(`The story text in ${label} is the template's example. Rewrite it so it describes your business.`, at);
          }
          {
            const noCaption = b.props.gallery.filter((g) => !g.caption.trim());
            if (noCaption.length) err(`${n(noCaption.length, 'gallery photo')} in ${label} ${noCaption.length === 1 ? 'has' : 'have'} no caption, which is used as the photo description (alt text). Add a caption to each.`, at);
          }
          break;
        case 'TESTIMONIAL': {
          const samples = b.props.testimonials.filter((t) =>
            t.authorName.trim().toLowerCase() === 'sample review' ||
            t.verification.verificationBadgeLabel.trim().toLowerCase() === 'sample content' ||
            t.verification.buyerAddressMasked === 'sample' ||
            /^placeholder\b/i.test(t.authorHandle ?? '') ||
            isSampleId(t.id));
          if (samples.length) err(`Replace the ${n(samples.length, 'sample review')} in ${label} with reviews from real customers before publishing, or remove the section.`, at);
          if (b.props.subtitle && fp.testimonialSubtitles.has(norm(b.props.subtitle))) {
            err(`The subtitle of ${label} still says the reviews are samples. Update it once you have real reviews.`, at);
          }
          break;
        }
        case 'FAQ': {
          const tmpl = b.props.items.filter((i) => fp.faqAnswers.has(norm(i.answerHtml)));
          if (tmpl.length) err(`${n(tmpl.length, 'answer')} in ${label} ${tmpl.length === 1 ? 'is' : 'are'} the template's example (${tmpl.map((i) => `'${i.question}'`).join(', ')}) and may promise shipping or return terms you don't offer. Rewrite ${tmpl.length === 1 ? 'it' : 'them'} with your real policies.`, at);
          break;
        }
        case 'PRODUCT_DETAIL':
          if (b.props.imageUrl && !b.props.imageAlt.trim()) err(`The photo in ${label} has no description (alt text). Describe the photo.`, at);
          if (b.props.priceCents <= 0) err(`${capitalise(label)} has no price. Set a price above $0.00.`, at);
          break;
        default:
          break;
      }

      // Broken internal links
      const broken = new Map<string, string>();
      for (const link of blockLinks(b)) {
        const reason = brokenLinkReason(link.url, m, page);
        if (reason && !broken.has(link.url)) broken.set(link.url, `The ${link.label} in ${label} ${reason} ('${link.url}'). Fix or remove the link.`);
      }
      for (const msg of broken.values()) err(msg, at);
    }
  }

  return issues;
}

/** True when nothing blocks publishing. */
export function canPublish(issues: readonly LintIssue[]): boolean {
  return !issues.some((i) => i.severity === 'error');
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function truncateText(s: string, max: number): string {
  const t = norm(s);
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}
