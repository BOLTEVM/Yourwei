import { z } from 'zod';
import { StorePoliciesSchema, type StorePolicies } from '@yourwei/core';
import { PageLayoutTreeSchema, type PageLayoutTree } from './types.js';

/**
 * The unit of publishing: every page, product and service of one store, plus
 * the switches the edge needs to route it (legal pages, payment rails,
 * favicon). The edge serves exactly one live SiteManifest per store.
 *
 * Contract: docs/SWARM_CONTRACTS.md section 1.
 */

export interface SiteProduct {
  productId: string;
  slug: string;
  title: string;
  description: string;
  priceCents: number;
  currency: 'USD';
  imageUrl?: string;
  imageAlt?: string;
  /** null/undefined = untracked */
  inventory?: number | null;
  kind: 'physical' | 'digital';
}

export interface SiteService {
  serviceId: string;
  title: string;
  durationMinutes: number;
  depositCents: number;
  /** IANA time zone */
  timezone: string;
}

export interface SiteManifest {
  storeId: string;
  storeName: string;
  /** Each has a unique `slug`; 'home' is required. */
  pages: PageLayoutTree[];
  products: SiteProduct[];
  services: SiteService[];
  /** Which generated legal pages to publish. */
  legal: { privacy?: boolean; terms?: boolean; returns?: boolean };
  payments: {
    fiat: boolean;
    crypto: boolean;
    merchantAddress?: `0x${string}`;
    chainId?: number;
    escrowAddress?: `0x${string}`;
  };
  faviconUrl?: string;
  /**
   * Extension to contract section 1 (optional, additive): the merchant's
   * policies and contact address that generateLegalPage needs. The edge serves
   * /legal/<kind> only when legal[kind] is on AND both are present; nothing is
   * defaulted.
   */
  policies?: StorePolicies;
  contactEmail?: string;
}

/** URL-safe lowercase slug, same alphabet as page slugs. */
export const SITE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,95}$/;

/**
 * Top-level path segments the edge routes itself. A page with one of these
 * slugs could never be reached, so the schema refuses it.
 */
export const RESERVED_PAGE_SLUGS: readonly string[] = Object.freeze(['products', 'legal', 'api', 'favicon', 'sitemap', 'robots', 'order']);

export const MAX_SITE_PAGES = 50;
export const MAX_SITE_PRODUCTS = 2_000;
export const MAX_SITE_SERVICES = 200;

const ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

const addressSchema = z.string().regex(ADDRESS_RE, 'must be a 0x-prefixed 20-byte hex address') as unknown as z.ZodType<`0x${string}`>;

const httpsUrl = z.string().max(2048).url().refine((u) => {
  try {
    return new URL(u).protocol === 'https:';
  } catch {
    return false;
  }
}, 'must be an https URL');

function isIanaZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const SiteProductSchema = z.object({
  productId: z.string().regex(ID_RE, 'productId must be 1-128 chars of [A-Za-z0-9_.:-]'),
  slug: z.string().regex(SITE_SLUG_RE, 'product slug must be url-safe lowercase'),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(10_000),
  priceCents: z.number().int().nonnegative().max(100_000_000_00),
  currency: z.literal('USD'),
  imageUrl: httpsUrl.optional(),
  imageAlt: z.string().max(300).optional(),
  inventory: z.number().int().nonnegative().nullable().optional(),
  kind: z.enum(['physical', 'digital']),
}).strict();

export const SiteServiceSchema = z.object({
  serviceId: z.string().regex(ID_RE, 'serviceId must be 1-128 chars of [A-Za-z0-9_.:-]'),
  title: z.string().trim().min(1).max(200),
  durationMinutes: z.number().int().positive().max(24 * 60),
  depositCents: z.number().int().nonnegative().max(100_000_000_00),
  timezone: z.string().min(1).refine(isIanaZone, 'timezone must be an IANA zone'),
}).strict();

const PaymentsSchema = z.object({
  fiat: z.boolean(),
  crypto: z.boolean(),
  merchantAddress: addressSchema.optional(),
  chainId: z.number().int().positive().optional(),
  escrowAddress: addressSchema.optional(),
}).strict();

const LegalSchema = z.object({
  privacy: z.boolean().optional(),
  terms: z.boolean().optional(),
  returns: z.boolean().optional(),
}).strict();

function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const v of values) (seen.has(v) ? dup : seen).add(v);
  return [...dup];
}

const SiteManifestObject = z.object({
  storeId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, 'storeId must be 1-128 chars of [A-Za-z0-9_-]'),
  storeName: z.string().trim().min(1).max(120),
  pages: z.array(PageLayoutTreeSchema).min(1).max(MAX_SITE_PAGES),
  products: z.array(SiteProductSchema).max(MAX_SITE_PRODUCTS),
  services: z.array(SiteServiceSchema).max(MAX_SITE_SERVICES),
  legal: LegalSchema,
  payments: PaymentsSchema,
  faviconUrl: httpsUrl.optional(),
  policies: StorePoliciesSchema.optional(),
  contactEmail: z.string().trim().max(254).regex(/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/, 'contactEmail must be an email address').optional(),
}).strict();

/**
 * Validates a whole site. Beyond the field shapes:
 *  - page slugs are unique, 'home' is present, no page uses a reserved slug;
 *  - every page belongs to manifest.storeId (the home page in particular);
 *  - product ids and product slugs are unique; service ids are unique;
 *  - crypto payments need a merchant address and chain id.
 *
 * Typed with `unknown` input because the page schema fills defaults.
 */
export const SiteManifestSchema: z.ZodType<SiteManifest, z.ZodTypeDef, unknown> = SiteManifestObject.superRefine((m, ctx) => {
  const slugs = m.pages.map((p) => p.slug);
  for (const d of duplicates(slugs)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pages'], message: `duplicate page slug '${d}'` });
  const homeIdx = slugs.indexOf('home');
  if (homeIdx === -1) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pages'], message: "a page with slug 'home' is required" });
  m.pages.forEach((p, i) => {
    if (RESERVED_PAGE_SLUGS.includes(p.slug) || p.slug.startsWith('__')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pages', i, 'slug'], message: `page slug '${p.slug}' is reserved` });
    }
    if (p.storeId !== m.storeId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['pages', i, 'storeId'],
        message: `${i === homeIdx ? 'home page' : `page '${p.slug}'`} storeId '${p.storeId}' does not match manifest storeId '${m.storeId}'`,
      });
    }
  });
  for (const d of duplicates(m.products.map((p) => p.productId))) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['products'], message: `duplicate productId '${d}'` });
  for (const d of duplicates(m.products.map((p) => p.slug))) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['products'], message: `duplicate product slug '${d}'` });
  for (const d of duplicates(m.services.map((s) => s.serviceId))) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['services'], message: `duplicate serviceId '${d}'` });
  if (m.policies && m.policies.storeId !== m.storeId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['policies', 'storeId'], message: 'policies.storeId does not match manifest storeId' });
  }
  if (m.payments.crypto && (!m.payments.merchantAddress || m.payments.chainId === undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['payments'], message: 'crypto payments need merchantAddress and chainId' });
  }
}) as unknown as z.ZodType<SiteManifest, z.ZodTypeDef, unknown>;

/** Finds the page for a slug ('home' for the root). */
export function findPage(m: SiteManifest, slug: string): PageLayoutTree | undefined {
  return m.pages.find((p) => p.slug === slug);
}

/** Finds a product by its URL slug. */
export function findProduct(m: SiteManifest, slug: string): SiteProduct | undefined {
  return m.products.find((p) => p.slug === slug);
}

/** The legal page kinds the manifest enables, in a stable order. */
export function enabledLegalPages(m: SiteManifest): Array<'privacy' | 'terms' | 'returns'> {
  return (['privacy', 'terms', 'returns'] as const).filter((k) => m.legal[k] === true);
}

/**
 * The legal pages the edge can actually serve: enabled in manifest.legal and
 * backed by policies + contactEmail.
 */
export function servableLegalPages(m: SiteManifest): Array<'privacy' | 'terms' | 'returns'> {
  return m.policies && m.contactEmail ? enabledLegalPages(m) : [];
}

/** Formats zod issues as one line each ("pages.0.slug: message"). */
export function formatSiteIssues(err: z.ZodError): string[] {
  return err.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
}
