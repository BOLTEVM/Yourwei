/**
 * Portable site export ("take your store with you").
 *
 * Format: a single JSON-serialisable object, `format: 'yourwei.site-bundle'`,
 * `formatVersion: 1`:
 *
 *   {
 *     format: 'yourwei.site-bundle', formatVersion: 1,
 *     exportedAt: '<ISO-8601 UTC>',
 *     storeId, storeName,
 *     manifest:  SiteManifest            // the full source of truth, re-importable as-is
 *     pages:     [{ slug, path, title, pageId, tree }]       // tree = PageLayoutTree JSON
 *     products:  [{ ...SiteProduct, path }]                  // path = '/products/<slug>'
 *     services:  SiteService[]
 *     media:     [{ url, usedBy: ['page:home/block:x', 'product:<id>', ...] }]
 *                // every image/video URL referenced; download these to keep your files
 *     legal:     [{ kind, path, enabled, title, text | null, note? }]
 *                // text = plain-text (Markdown-flavoured) generated policy; null when
 *                // no StorePolicies/contact email were supplied to the export
 *     versions:  [{ version, publishedAt, publishedBy, note? }]   // publish history, newest first
 *   }
 *
 * Prices are integer cents (USD). Timestamps inside `manifest`/`pages` are
 * epoch milliseconds. Nothing in the bundle depends on Yourwei services.
 */
import type { StorePolicies } from '@yourwei/core';
import type { SiteManifest, SiteProduct, SiteService } from '../site.js';
import type { PageLayoutTree } from '../types.js';
import { buildLegalNodes, richTextToPlainText } from './legal_page.js';
import { LEGAL_PAGE_KINDS, LEGAL_PAGE_TITLES, legalPath, pagePath, productPath, type LegalPageKind } from './routes.js';
import { THEME_ARCHETYPES } from '../theme/archetypes/index.js';

export const SITE_BUNDLE_FORMAT = 'yourwei.site-bundle' as const;
export const SITE_BUNDLE_FORMAT_VERSION = 1 as const;

/** Structural copy of PublishedVersion (apps/storefront-runtime) so this package stays app-free. */
export interface SiteBundleVersion {
  version: number;
  publishedAt: number;
  publishedBy: string;
  note?: string;
}

export interface SiteBundleMedia {
  url: string;
  usedBy: string[];
}

export interface SiteBundleLegal {
  kind: LegalPageKind;
  path: string;
  enabled: boolean;
  title: string;
  text: string | null;
  note?: string;
}

export interface SiteBundle {
  format: typeof SITE_BUNDLE_FORMAT;
  formatVersion: typeof SITE_BUNDLE_FORMAT_VERSION;
  exportedAt: string;
  storeId: string;
  storeName: string;
  manifest: SiteManifest;
  pages: Array<{ slug: string; path: string; title: string; pageId: string; tree: PageLayoutTree }>;
  products: Array<SiteProduct & { path: string }>;
  services: SiteService[];
  media: SiteBundleMedia[];
  legal: SiteBundleLegal[];
  versions: SiteBundleVersion[];
}

export interface ExportSiteBundleOptions {
  /** Needed to include generated legal text. */
  policies?: StorePolicies;
  contactEmail?: string;
  now?: number;
}

/** Keys whose string value is a media file (as opposed to a link target). */
const MEDIA_KEYS = new Set([
  'imageUrl', 'mediaUrl', 'cloakedMediaUrl', 'avatarUrl', 'logoImageUrl', 'posterUrl',
  'cloakedUrl', 'signatureImageUrl', 'ogImageUrl', 'faviconUrl',
]);

function collectMedia(value: unknown, path: string[], out: Map<string, Set<string>>, owner: string): void {
  if (Array.isArray(value)) {
    value.forEach((v, i) => collectMedia(v, [...path, String(i)], out, owner));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const parent = path[path.length - 1] ?? '';
    const parentIsMediaHolder = parent === 'background' || path.includes('gallery');
    if (typeof v === 'string' && /^https?:\/\//i.test(v) && (MEDIA_KEYS.has(k) || (k === 'url' && parentIsMediaHolder))) {
      const set = out.get(v) ?? new Set<string>();
      set.add(owner);
      out.set(v, set);
    } else if (typeof v === 'object') {
      collectMedia(v, [...path, k], out, owner);
    }
  }
}

export function collectSiteMedia(m: SiteManifest): SiteBundleMedia[] {
  const out = new Map<string, Set<string>>();
  for (const page of m.pages) {
    collectMedia(page.seo, ['seo'], out, `page:${page.slug}/seo`);
    for (const b of [page.header, ...page.blocks, page.footer]) {
      collectMedia(b, [], out, `page:${page.slug}/block:${b.id}`);
    }
  }
  for (const p of m.products) collectMedia(p, [], out, `product:${p.productId}`);
  if (m.faviconUrl) collectMedia({ faviconUrl: m.faviconUrl }, [], out, 'site:favicon');
  return [...out.entries()]
    .map(([url, usedBy]) => ({ url, usedBy: [...usedBy].sort() }))
    .sort((a, b) => a.url.localeCompare(b.url));
}

export function exportSiteBundle(
  m: SiteManifest,
  versions: readonly SiteBundleVersion[] = [],
  opts: ExportSiteBundleOptions = {},
): SiteBundle {
  const manifest = structuredClone(m);
  const home = m.pages.find((p) => p.slug === 'home') ?? m.pages[0];

  const legal: SiteBundleLegal[] = LEGAL_PAGE_KINDS.map((kind) => {
    const base = { kind, path: legalPath(kind), enabled: m.legal[kind] === true, title: LEGAL_PAGE_TITLES[kind] };
    if (!opts.policies || !opts.contactEmail) {
      return { ...base, text: null, note: 'Store policies and contact email were not supplied to the export.' };
    }
    try {
      const nodes = buildLegalNodes(kind, {
        storeName: m.storeName,
        policies: opts.policies,
        contactEmail: opts.contactEmail,
        theme: home?.themeConfig ?? THEME_ARCHETYPES.CLEAN_MINIMAL,
      });
      return { ...base, text: richTextToPlainText(base.title, nodes) };
    } catch (e) {
      return { ...base, text: null, note: e instanceof Error ? e.message : String(e) };
    }
  });

  return {
    format: SITE_BUNDLE_FORMAT,
    formatVersion: SITE_BUNDLE_FORMAT_VERSION,
    exportedAt: new Date(opts.now ?? Date.now()).toISOString(),
    storeId: m.storeId,
    storeName: m.storeName,
    manifest,
    pages: manifest.pages.map((p) => ({ slug: p.slug, path: pagePath(p.slug), title: p.title, pageId: p.pageId, tree: p })),
    products: manifest.products.map((p) => ({ ...p, path: productPath(p.slug) })),
    services: manifest.services,
    media: collectSiteMedia(m),
    legal,
    versions: [...versions].sort((a, b) => b.version - a.version).map((v) => ({ ...v })),
  };
}
