/**
 * Seeds the LOCAL dev database with one published demo store served by the
 * edge at http://shop.localhost:3120.
 *
 * The site goes through the real publish gate (schema + lintSiteForPublish),
 * exactly as a merchant's would. The domain record is the one dev-only
 * shortcut: "shop.localhost" can never pass real DNS verification, so the seed
 * writes it as active directly. Never point this at a production database.
 *
 *   bun scripts/dev/seed.ts            (idempotent; republishes only if missing)
 *   bun scripts/dev/seed.ts --force    (publish a new version)
 */
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import {
  PageLayoutTreeSchema,
  createSiteFromTemplate,
  lintSiteForPublish,
  removeBlock,
  updateBlockProps,
  TEMPLATE_MEDIA_PREFIX,
  type PageLayoutTree,
  type SiteManifest,
} from '@yourwei/site-builder';
import { StorePoliciesSchema } from '@yourwei/core';
import { SqliteDomainStore } from '@yourwei/domain-manager/sqlite_domain_store';
import { SqlitePublishedSiteStore, publishSite } from '@yourwei/storefront-runtime';
import { renderPlaceholderPng } from '../../apps/media-cdn/src/png_encoder';
import { createSqliteAuthService, authOptionsFromEnv } from '@yourwei/auth';
import { SqliteDraftStore } from '../../apps/factory-portal/src/studio/draft_store';
import { DEV_DIR, DEV_STORE_HOST, DEV_STORE_ID, OPERATOR_ADDRESS, devEnv } from './env';

const DB = process.env.YOURWEI_DB_PATH ?? join(DEV_DIR, 'yourwei.db');
if (!DB.includes(join('data', 'dev'))) {
  console.error(`Refusing to seed ${DB}: the dev seed only writes under data/dev.`);
  process.exit(1);
}
mkdirSync(DEV_DIR, { recursive: true });

/** Clearly labelled demo photo as a data: URI (allowed by the storefront CSP), so no CDN is needed locally. */
function demoImage(label: string, bg: [number, number, number]): string {
  const png = renderPlaceholderPng(640, 480, ['DEV DEMO PHOTO', label], bg);
  return `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
}

const PRODUCTS = [
  { productId: 'prod_moonjar', slug: 'moon-jar', title: 'Ash-glaze Moon Jar', priceCents: 18_500, inventory: 4, desc: 'Ash glaze over iron-rich stoneware, wood-fired for three days.', bg: [222, 214, 198] as [number, number, number] },
  { productId: 'prod_cups', slug: 'tea-cups', title: 'Set of Four Tea Cups', priceCents: 6_400, inventory: 12, desc: 'Hand-thrown cups with a celadon interior.', bg: [206, 222, 214] as [number, number, number] },
  { productId: 'prod_platter', slug: 'serving-platter', title: 'Shino Serving Platter', priceCents: 9_800, inventory: 0, desc: 'Wide platter with a crawling shino glaze.', bg: [230, 220, 210] as [number, number, number] },
];
const SERVICE = { serviceId: 'svc_wheel_lesson', title: 'Private wheel-throwing lesson', durationMinutes: 90, depositCents: 2_500, timezone: 'America/New_York' };

function buildHome(): PageLayoutTree {
  let tree = createSiteFromTemplate('independent_creator', { storeId: DEV_STORE_ID, storeName: 'Kiln & Co (dev)', now: Date.now() });
  const byType = (t: string) => tree.blocks.find((b) => b.type === t);
  const hero = byType('HERO');
  if (hero) tree = updateBlockProps(tree, hero.id, { heading: 'Wood-fired stoneware from a small kiln', subtitle: 'Local development demo store. Nothing here is for sale.' });
  const grid = byType('PRODUCT_GRID');
  if (grid) {
    tree = updateBlockProps(tree, grid.id, {
      products: PRODUCTS.map((p) => ({
        productId: p.productId, title: p.title, slug: p.slug, basePriceCents: p.priceCents, currency: 'USD',
        mediaUrl: demoImage(p.title, p.bg), altText: `Demo photo placeholder for ${p.title}`, badges: [],
        inventoryQuantity: p.inventory, requiresShipping: true, variantsCount: 1,
      })),
    });
  }
  const booking = byType('SERVICE_BOOKING');
  if (booking) tree = updateBlockProps(tree, booking.id, { title: SERVICE.title, serviceId: SERVICE.serviceId });
  // Drop template sample sections (reviews, story, FAQ) rather than ship sample text.
  for (const b of tree.blocks.filter((x) => ['STORY', 'TESTIMONIAL', 'FAQ'].includes(x.type))) tree = removeBlock(tree, b.id);
  // Any remaining template placeholder image becomes a labelled local demo image.
  const json = JSON.stringify(tree).split(new RegExp(`${TEMPLATE_MEDIA_PREFIX.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}[^"]*`)).join(demoImage('Banner', [214, 206, 196]));
  tree = PageLayoutTreeSchema.parse(JSON.parse(json));
  const ids = new Set(tree.blocks.map((b) => `#yw-block-${b.id}`));
  const keep = (url: string) => !url.startsWith('#') || ids.has(url);
  tree.header.props.navLinks = tree.header.props.navLinks.filter((l) => keep(l.url));
  tree.footer.props.columns = tree.footer.props.columns.map((c) => ({ ...c, links: c.links.filter((l) => keep(l.url)) }));
  tree.seo = { ...tree.seo, title: 'Kiln & Co (dev demo)', description: 'Local development demo of a Yourwei storefront.' };
  return PageLayoutTreeSchema.parse(tree);
}

function buildManifest(): SiteManifest {
  return {
    storeId: DEV_STORE_ID,
    storeName: 'Kiln & Co (dev)',
    pages: [buildHome()],
    products: PRODUCTS.map((p) => ({
      productId: p.productId, slug: p.slug, title: p.title, description: p.desc, priceCents: p.priceCents, currency: 'USD' as const,
      imageUrl: undefined, inventory: p.inventory, kind: 'physical' as const,
    })),
    services: [SERVICE],
    legal: { privacy: true, terms: true, returns: true },
    policies: StorePoliciesSchema.parse({
      storeId: DEV_STORE_ID,
      returnPolicy: { returnWindowDays: 30 },
      shippingPolicy: {},
      privacyPolicy: { zeroTrackingPromise: true, noThirdPartyAnalytics: true },
      disputeResolution: {},
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    }),
    contactEmail: 'dev@example.com',
    // No Stripe keys or RPC locally: both rails off, so the store shows "Not taking orders yet".
    // Enable fiat by setting STRIPE_SECRET_KEY/STRIPE_WEBHOOK_SECRET (test mode) and flipping this flag.
    payments: { fiat: process.env.DEV_ENABLE_FIAT === '1', crypto: false },
  };
}

const sites = new SqlitePublishedSiteStore(DB);
const domains = new SqliteDomainStore(DB);
try {
  const force = process.argv.includes('--force');
  if (force || !(await sites.getLive(DEV_STORE_ID))) {
    const result = await publishSite(sites, buildManifest(), 'dev-seed', lintSiteForPublish, 'dev seed');
    if (!result.ok) {
      console.error('Seed manifest failed the publish gate:');
      for (const i of result.issues) console.error(` - [${i.severity}] ${i.message}`);
      process.exit(1);
    }
    console.log(`Published ${DEV_STORE_ID} version ${typeof result.version === "object" ? (result.version as { version: number }).version : result.version}`);
  } else {
    console.log(`${DEV_STORE_ID} already published (use --force to republish)`);
  }
  const now = Date.now();
  domains.put({
    domain: DEV_STORE_HOST,
    storeId: DEV_STORE_ID,
    merchantAddress: OPERATOR_ADDRESS.toLowerCase(),
    status: 'active',
    verificationToken: 'dev-only',
    primary: true,
    canonicalWww: false,
    createdAt: now,
    verifiedAt: now,
    activatedAt: now,
  });
  console.log(`Domain ${DEV_STORE_HOST} -> ${DEV_STORE_ID} (dev-only active record)`);

  // Studio: boltevm.eth owns the demo store, and the live site is its starting draft.
  const studioEnv = { ...devEnv('studio'), ...process.env } as Record<string, string>;
  const auth = createSqliteAuthService({ ...authOptionsFromEnv(studioEnv), dbPath: studioEnv.YOURWEI_AUTH_DB_PATH! });
  try {
    const claimed = await auth.claimStore(DEV_STORE_ID, OPERATOR_ADDRESS);
    const role = await auth.roleFor(DEV_STORE_ID, OPERATOR_ADDRESS);
    console.log(`Studio owner ${OPERATOR_ADDRESS}: ${claimed ? 'claimed' : 'already set'} (role ${role})`);
  } finally {
    auth.close?.();
  }
  const drafts = new SqliteDraftStore(DB);
  try {
    if (!drafts.get(DEV_STORE_ID)) {
      const live = await sites.getLive(DEV_STORE_ID);
      if (live) drafts.create(live, `seed:${OPERATOR_ADDRESS}`);
      console.log('Studio draft created from the live site');
    }
  } finally {
    drafts.close();
  }
} finally {
  sites.close?.();
  domains.close?.();
}
