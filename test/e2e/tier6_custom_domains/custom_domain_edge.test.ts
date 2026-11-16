/**
 * Tier 6: a merchant's custom domain, end to end, on the durable stack.
 *
 *   site template -> merchant edits -> SiteManifest -> lint-gated publish into
 *   SqlitePublishedSiteStore + DomainService on SQLite (dashboard process)
 *   -> multi-resolver DNS quorum -> certificate provider -> edge process reading
 *   the same SQLite file (domains through CachedDomainStore, sites through its
 *   own connection) -> real Request objects with Host: testartisan.com through
 *   createEdgeHandler: pages, product pages, sitemap, 404s, rollback.
 *
 * Nothing here touches the network: resolvers and the certificate provider are
 * injected, and the SQLite file lives in a temp directory.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CachedDomainStore,
  DEFAULT_EDGE_CONFIG,
  DomainService,
  deriveVerificationToken,
  formatTxtValue,
  type CertificateProvider,
  type DnsLookup,
  type EdgeConfig,
} from '@yourwei/domain-manager';
import { SqliteDomainStore } from '@yourwei/domain-manager/sqlite_domain_store';
import { StorePoliciesSchema } from '@yourwei/core';
import {
  PageLayoutTreeSchema,
  TEMPLATE_MEDIA_PREFIX,
  copyFooterForPage,
  copyHeaderForPage,
  createSiteFromTemplate,
  lintSiteForPublish,
  removeBlock,
  updateBlockProps,
  type PageLayoutTree,
  type SiteManifest,
} from '@yourwei/site-builder';
import { SqlitePublishedSiteStore, createEdgeHandler, publishSite, type EdgeRequestInfo } from '@yourwei/storefront-runtime';

const DOMAIN = 'testartisan.com';
const STORE = 'store_testartisan';
const MERCHANT = '0x2222222222222222222222222222222222222222';
const ASK_TOKEN = 'e2e-ask-token-'.padEnd(48, 'x');
const edge: EdgeConfig = { ...DEFAULT_EDGE_CONFIG, ingressIPv4: ['203.0.113.10', '203.0.113.11'], tokenSecret: 'tier6-secret-'.padEnd(48, 's') };
const CHALLENGE = `${edge.challengeLabel}.${DOMAIN}`;
const TOKEN = deriveVerificationToken(edge, DOMAIN, STORE, MERCHANT);

const HERO_HEADING = 'Hand-thrown stoneware from the Test Artisan kiln';
const PRODUCT_TITLE = 'Ash-glaze Moon Jar';
const SERVICE_TITLE = 'Private wheel-throwing lesson';

// ---------------------------------------------------------------------------
// Layout: template + merchant edits, re-validated by the schema
// ---------------------------------------------------------------------------

const SERVICE = { serviceId: 'svc_wheel_lesson', title: SERVICE_TITLE, durationMinutes: 90, depositCents: 2_500, timezone: 'America/New_York' };
const PRODUCT = {
  productId: 'prod_moonjar', slug: 'moon-jar', title: PRODUCT_TITLE, description: 'Ash glaze over iron-rich stoneware.',
  priceCents: 18_500, currency: 'USD' as const, imageUrl: 'https://cdn.yourwei.store/m/store_testartisan/moonjar.jpg',
  imageAlt: 'Moon jar', inventory: 4, kind: 'physical' as const,
};

function buildLayout(): PageLayoutTree {
  let tree = createSiteFromTemplate('independent_creator', { storeId: STORE, storeName: 'Test Artisan', now: 1_700_000_000_000 });
  const byType = (t: string) => tree.blocks.find((b) => b.type === t)!;
  tree = updateBlockProps(tree, byType('HERO').id, { heading: HERO_HEADING });
  const grid = byType('PRODUCT_GRID');
  tree = updateBlockProps(tree, grid.id, {
    products: [{
      productId: 'prod_moonjar', title: PRODUCT_TITLE, slug: 'moon-jar', basePriceCents: 18_500, currency: 'USD',
      mediaUrl: PRODUCT.imageUrl, altText: 'Moon jar', badges: [],
      inventoryQuantity: 4, requiresShipping: true, variantsCount: 1,
    }],
  });
  tree = updateBlockProps(tree, byType('SERVICE_BOOKING').id, { title: SERVICE_TITLE, serviceId: SERVICE.serviceId });
  // A merchant ready to publish: template sample sections gone, links only to
  // sections that exist, photos uploaded (template placeholders swapped for the
  // store's own CDN paths), a real SEO description.
  const sampleSections = new Set(['STORY', 'TESTIMONIAL', 'FAQ']);
  const removed = new Set(tree.blocks.filter((b) => sampleSections.has(b.type)).map((b) => b.id));
  for (const id of removed) tree = removeBlock(tree, id);
  const json = JSON.stringify(tree).split(TEMPLATE_MEDIA_PREFIX).join(`https://cdn.yourwei.store/m/${STORE}/`);
  tree = PageLayoutTreeSchema.parse(JSON.parse(json));
  const present = new Set(tree.blocks.map((b) => b.props && 'anchorId' in b.props ? String(b.props.anchorId) : ''));
  const keep = (url: string) => !url.startsWith('#') || [...present].some((a) => a && `#${a}` === url) || pageHasAnchor(tree, url);
  tree.header.props.navLinks = tree.header.props.navLinks.filter((l) => keep(l.url));
  tree.footer.props.columns = tree.footer.props.columns.map((c) => ({ ...c, links: c.links.filter((l) => keep(l.url)) }));
  tree.seo = { ...tree.seo, description: 'Hand-thrown stoneware and wheel-throwing lessons from the Test Artisan kiln.' };
  return PageLayoutTreeSchema.parse(tree);
}

/** True when a '#x' link targets a section the lint sees on this page. */
function pageHasAnchor(tree: PageLayoutTree, url: string): boolean {
  const probe: SiteManifest = {
    storeId: STORE, storeName: 'Test Artisan', pages: [{ ...tree, header: { ...tree.header, props: { ...tree.header.props, navLinks: [{ id: 'probe', label: 'probe', url, isExternal: false, highlight: false, children: [] }] } }, footer: { ...tree.footer, props: { ...tree.footer.props, columns: [] } } }],
    products: [], services: [], legal: {}, payments: { fiat: false, crypto: false },
  };
  return !lintSiteForPublish(probe).some((i) => i.blockId === tree.header.id && /section/.test(i.message));
}

function buildManifest(home: PageLayoutTree, aboutTitle = 'About the kiln'): SiteManifest {
  const about = PageLayoutTreeSchema.parse({
    ...structuredClone(home), pageId: 'page_about', slug: 'about', title: aboutTitle,
    seo: { title: aboutTitle, description: 'How the Test Artisan kiln works and who throws the pots.' },
    header: copyHeaderForPage(home.header), footer: copyFooterForPage(home.footer), blocks: [],
  });
  return {
    storeId: STORE, storeName: 'Test Artisan', pages: [home, about], products: [PRODUCT], services: [SERVICE],
    legal: { privacy: true, terms: true, returns: true },
    policies: StorePoliciesSchema.parse({
      storeId: STORE,
      returnPolicy: { returnWindowDays: 30 },
      shippingPolicy: {},
      privacyPolicy: { zeroTrackingPromise: true, noThirdPartyAnalytics: true },
      disputeResolution: {},
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    }),
    contactEmail: 'studio@testartisan.com',
    payments: { fiat: true, crypto: false },
  };
}

// ---------------------------------------------------------------------------
// DNS: three independent resolvers whose answers each test controls
// ---------------------------------------------------------------------------

type Answer = { a?: string[]; cname?: string[]; txt?: string[] } | 'timeout';
const nx = () => Object.assign(new Error('not found'), { code: 'ENODATA' });
const timeout = () => Object.assign(new Error('timed out'), { code: 'ETIMEOUT' });

function resolver(get: () => Answer): DnsLookup {
  const pick = async <T>(host: string, want: string, f: (a: Exclude<Answer, 'timeout'>) => T | undefined): Promise<T> => {
    const ans = get();
    if (ans === 'timeout') throw timeout();
    if (host !== want) throw nx();
    const v = f(ans);
    if (v === undefined) throw nx();
    return v;
  };
  return {
    resolve4: (h) => pick(h, DOMAIN, (a) => a.a),
    resolveCname: (h) => pick(h, DOMAIN, (a) => a.cname),
    resolveTxt: (h) => pick(h, CHALLENGE, (a) => a.txt?.map((t) => [t])),
  };
}

const CORRECT: Answer = { a: [...edge.ingressIPv4], txt: [formatTxtValue(TOKEN)] };
const STALE: Answer = { a: ['192.0.2.200'] }; // old host, no TXT yet
const answers: Answer[] = [STALE, STALE, STALE];
const resolvers = [0, 1, 2].map((i) => resolver(() => answers[i]!));

// ---------------------------------------------------------------------------
// Certificate provider that can be made to fail once
// ---------------------------------------------------------------------------

let failNextIssue = false;
const issued: string[] = [];
const certificates: CertificateProvider = {
  async issue(domain) {
    if (failNextIssue) {
      failNextIssue = false;
      throw new Error('ACME order failed: rateLimited');
    }
    issued.push(domain);
    return { issuer: "Let's Encrypt R11", issuedAt: Date.now(), expiresAt: Date.now() + 90 * 86_400_000, ocspStapled: true };
  },
  inspect: async () => null,
};

// ---------------------------------------------------------------------------
// Two "processes": the dashboard writes, the edge reads through a cache
// ---------------------------------------------------------------------------

let dir: string;
let dbPath: string;
let dashboardDb: SqliteDomainStore;
let edgeDb: SqliteDomainStore;
let dashboardSites: SqlitePublishedSiteStore;
let edgeSites: SqlitePublishedSiteStore;
let svc: DomainService;
let edgeCache: CachedDomainStore;
let clock = 0;
const CACHE_TTL = 1_000;
/** Lets the edge cache expire so it observes the dashboard's latest write. */
const tick = () => { clock += CACHE_TTL + 1; };

let layout: PageLayoutTree;
let handler: ReturnType<typeof createEdgeHandler>;

const get = (host: string, path = '/', info: EdgeRequestInfo = { remoteAddress: '198.51.100.10' }, headers: Record<string, string> = {}) =>
  handler(new Request(`http://edge.internal${path}`, { headers: { host, ...headers } }), info);
const ask = (domain: string) =>
  handler(new Request(`http://127.0.0.1:8080/__tls/ask?token=${ASK_TOKEN}&domain=${encodeURIComponent(domain)}`), { remoteAddress: '127.0.0.1' });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'yw-tier6-'));
  dbPath = join(dir, 'yourwei.db'); // one YOURWEI_DB_PATH for domains and sites
  dashboardDb = new SqliteDomainStore(dbPath);
  edgeDb = new SqliteDomainStore(dbPath);
  dashboardSites = new SqlitePublishedSiteStore(dbPath);
  edgeSites = new SqlitePublishedSiteStore(dbPath);
  svc = new DomainService({ edge, store: dashboardDb, resolvers, certificates });
  edgeCache = new CachedDomainStore(edgeDb, { ttlMs: CACHE_TTL, negativeTtlMs: CACHE_TTL, now: () => clock });
  layout = buildLayout();
  handler = createEdgeHandler({
    domains: edgeCache,
    sites: edgeSites,
    tlsAskToken: ASK_TOKEN,
    rateLimit: {
      general: { capacity: 30, refillPerSecond: 0.001 },
      tlsAsk: { capacity: 30, refillPerSecond: 0.001 },
      now: () => clock,
    },
  });
});

afterAll(() => {
  dashboardSites.close();
  edgeSites.close();
  dashboardDb.close();
  edgeDb.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('tier6: custom domain onboarding on the durable store', () => {
  it('the layout comes from the template with the merchant\'s own blocks', () => {
    const types = layout.blocks.map((b) => b.type);
    for (const t of ['HERO', 'PRODUCT_GRID', 'SERVICE_BOOKING'] as const) expect(types).toContain(t);
    expect(layout.storeId).toBe(STORE);
  });

  it('publishing goes through the lint gate into the shared SQLite file', async () => {
    const result = await publishSite(dashboardSites, buildManifest(layout), `merchant:${MERCHANT}`, lintSiteForPublish, 'first publish');
    if (!result.ok) throw new Error(`publish refused: ${result.issues.map((i) => i.message).join('; ')}`);
    expect(result.version.version).toBe(1);
    expect((await edgeSites.getLive(STORE))!.products[0]!.slug).toBe('moon-jar');
  });

  it('the publish gate refuses a site with lint errors and writes nothing', async () => {
    const refused = await publishSite(dashboardSites, buildManifest(layout), 'x', () => [{ severity: 'error', message: 'blocked' }]);
    expect(refused.ok).toBe(false);
    expect((await dashboardSites.listVersions(STORE)).map((v) => v.version)).toEqual([1]);
  });

  it('attaching the domain stores it pending and the edge refuses to serve or certify it', async () => {
    const { config, instructions } = await svc.addDomain({ domain: 'TestArtisan.com.', storeId: STORE, merchantAddress: MERCHANT });
    expect(config.domain).toBe(DOMAIN);
    expect(config.status).toBe('pending_dns');
    expect(instructions.map((i): string => i.type).sort()).toEqual([...edge.ingressIPv4.map(() => 'A'), 'TXT'].sort());
    expect(instructions.find((i) => i.type === 'TXT')!.value).toBe(formatTxtValue(TOKEN));

    tick();
    expect((await get(DOMAIN)).status).toBe(404);
    expect((await ask(DOMAIN)).status).toBe(404);
  });

  it('all resolvers timing out is a transient failure, not a verdict', async () => {
    answers.fill('timeout');
    const { config, result } = await svc.verifyDomain(DOMAIN);
    expect(result.resolverFailure).toBe(true);
    expect(config.status).toBe('pending_dns');
    expect(config.lastError).toMatch(/No DNS resolver responded/);
  });

  it('fails quorum while 2 of 3 resolvers still see the old records', async () => {
    answers.splice(0, 3, CORRECT, STALE, STALE);
    const { config, result } = await svc.verifyDomain(DOMAIN);
    expect(result.verified).toBe(false);
    expect(config.status).toBe('pending_dns');
    expect(result.records.find((r) => r.type === 'TXT')!.state).not.toBe('detected');
    expect(result.diagnostics.join(' ')).toMatch(/192\.0\.2\.200/);

    tick();
    expect((await get(DOMAIN)).status).toBe(404);
    expect((await ask(DOMAIN)).status).toBe(404);
  });

  it('passes once a majority agrees, even with one poisoned resolver', async () => {
    const POISONED: Answer = { a: ['203.0.113.66'], txt: [formatTxtValue('attacker-token')] };
    answers.splice(0, 3, CORRECT, CORRECT, POISONED);
    const { config, result } = await svc.verifyDomain(DOMAIN);
    expect(result.verified).toBe(true);
    expect(config.status).toBe('dns_verified');
    expect(config.verifiedAt).toBeGreaterThan(0);

    tick();
    expect((await ask(DOMAIN)).status).toBe(200); // Caddy may now issue
    expect((await ask(`www.${DOMAIN}`)).status).toBe(404); // only the registered name
    expect((await get(DOMAIN)).status).toBe(404); // but nothing is served before a certificate
  });

  it('a failed issuance is recorded and retried, then the domain goes active', async () => {
    failNextIssue = true;
    const failed = await svc.provision(DOMAIN);
    expect(failed.status).toBe('error');
    expect(failed.lastError).toMatch(/rateLimited/);
    tick();
    expect((await get(DOMAIN)).status).toBe(404);

    const active = await svc.provision(DOMAIN);
    expect(active.status).toBe('active');
    expect(active.certificate?.issuer).toBe("Let's Encrypt R11");
    expect(issued).toEqual([DOMAIN]);
    expect(dashboardDb.get(DOMAIN)!.status).toBe('active'); // durable, not just in memory
  });
});

describe('tier6: serving testartisan.com through the edge handler', () => {
  let html = '';
  let res: Response;

  beforeAll(async () => {
    tick();
    res = await get(`${DOMAIN}:443`, '/');
    html = await res.text();
  });

  it('serves the merchant\'s custom layout with hardened headers', () => {
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain("connect-src 'self'");
    expect(html).toContain(HERO_HEADING);
    expect(html).toContain(PRODUCT_TITLE);
    expect(html).toContain(SERVICE_TITLE);
    expect(html).toContain('data-product-id="prod_moonjar"');
  });

  it('includes the dual-rail checkout drawer and the hooks that open it', () => {
    expect(html).toContain('id="yourwei-checkout-drawer"');
    expect(html).toContain('data-action="toggle-cart"');
    expect(html).toContain('data-target="yourwei-checkout-drawer"');
    expect(html).toContain('data-action="add-to-cart"');
    expect(html).toContain('data-action="checkout-fiat"');
    // The manifest takes card payments only, so no crypto button is offered.
    expect(html).not.toContain('data-action="checkout-crypto"');
  });

  it('ships zero third-party trackers or off-site scripts', () => {
    expect(html).not.toMatch(
      /google-analytics|googletagmanager|gtag\(|fbq\(|connect\.facebook\.net|hotjar|segment\.(io|com)|mixpanel|doubleclick|clarity\.ms|tiktok|plausible|matomo/i
    );
    const externalScripts = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?\s*(?:https?:)?\/\//gi)];
    expect(externalScripts).toHaveLength(0);
    expect(html).not.toMatch(/<iframe\b/i);
    expect(html).not.toMatch(/<img\b[^>]*\b(width|height)=["']?1["']?[^>]*\b(width|height)=["']?1["']?/i); // tracking pixels
  });

  it('HEAD returns headers only', async () => {
    const head = await handler(new Request('http://edge.internal/', { method: 'HEAD', headers: { host: DOMAIN } }), { remoteAddress: '198.51.100.11' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  it('redirects www to the canonical apex with path and query, and flips when canonical changes', async () => {
    const r = await get(`www.${DOMAIN}`, '/catalog?ref=card');
    expect(r.status).toBe(301);
    expect(r.headers.get('location')).toBe(`https://${DOMAIN}/catalog?ref=card`);

    await svc.setCanonical(DOMAIN, true);
    tick();
    const apex = await get(DOMAIN, '/x');
    expect(apex.status).toBe(301);
    expect(apex.headers.get('location')).toBe(`https://www.${DOMAIN}/x`);
    expect((await get(`www.${DOMAIN}`)).status).toBe(200);

    await svc.setCanonical(DOMAIN, false);
    tick();
    expect((await get(DOMAIN)).status).toBe(200);
  });

  it('an attached but unverified domain 404s, as do unknown and malformed hosts', async () => {
    await svc.addDomain({ domain: 'shop.testartisan-two.com', storeId: STORE, merchantAddress: MERCHANT });
    tick();
    expect((await get('shop.testartisan-two.com')).status).toBe(404);
    expect((await ask('shop.testartisan-two.com')).status).toBe(404);
    expect((await get('nobody-registered.com')).status).toBe(404);
    expect((await get('evil.com@testartisan.com')).status).toBe(404);
  });

  it('DNS drift takes the domain offline on the next check', async () => {
    answers.splice(0, 3, STALE, STALE, CORRECT);
    const { config } = await svc.verifyDomain(DOMAIN);
    expect(config.status).toBe('misconfigured');
    tick();
    expect((await get(DOMAIN)).status).toBe(404);
    expect((await ask(DOMAIN)).status).toBe(404);

    // Restore for the remaining tests: re-verify and re-issue.
    answers.splice(0, 3, CORRECT, CORRECT, CORRECT);
    await svc.verifyDomain(DOMAIN);
    await svc.provision(DOMAIN);
    tick();
    expect((await get(DOMAIN)).status).toBe(200);
  });

  it('survives an edge restart: a fresh connection and cache serve the same site', async () => {
    const restarted = new SqliteDomainStore(dbPath);
    const restartedSites = new SqlitePublishedSiteStore(dbPath);
    try {
      const h = createEdgeHandler({ domains: new CachedDomainStore(restarted), sites: restartedSites });
      const r = await h(new Request('http://edge.internal/', { headers: { host: DOMAIN } }));
      expect(r.status).toBe(200);
      expect(await r.text()).toContain(HERO_HEADING);
    } finally {
      restartedSites.close();
      restarted.close();
    }
  });

  it('product grid links resolve to real product pages', async () => {
    expect(html).toContain('href="/products/moon-jar"');
    const r = await get(DOMAIN, '/products/moon-jar');
    expect(r.status).toBe(200);
    const page = await r.text();
    expect(page).toContain(PRODUCT_TITLE);
    expect(page).toContain('data-product-id="prod_moonjar"');
    expect((await get(DOMAIN, '/products/not-a-jar')).status).toBe(404);
  });

  it('legal pages render the merchant\'s policies', async () => {
    const returns = await get(DOMAIN, '/legal/returns');
    expect(returns.status).toBe(200);
    expect(await returns.text()).toContain('studio@testartisan.com');
    expect((await get(DOMAIN, '/legal/privacy')).status).toBe(200);
  });

  it('other pages, sitemap, robots and real 404s', async () => {
    expect(await (await get(DOMAIN, '/about')).text()).toContain('About the kiln');
    const sitemap = await (await get(DOMAIN, '/sitemap.xml')).text();
    expect(sitemap).toContain(`<loc>https://${DOMAIN}/products/moon-jar</loc>`);
    expect(sitemap).toContain(`<loc>https://${DOMAIN}/about</loc>`);
    expect(sitemap).toContain(`<loc>https://${DOMAIN}/legal/terms</loc>`);
    expect(await (await get(DOMAIN, '/robots.txt')).text()).toContain(`Sitemap: https://${DOMAIN}/sitemap.xml`);
    const missing = await get(DOMAIN, '/no-such-page');
    expect(missing.status).toBe(404);
    expect(await missing.text()).not.toContain(HERO_HEADING);
  });

  it('a new publish reaches the edge on the next request, and rollback restores the old one', async () => {
    const v2 = await dashboardSites.publish(buildManifest(layout, 'About the new kiln'), `merchant:${MERCHANT}`);
    expect(await (await get(DOMAIN, '/about')).text()).toContain('About the new kiln');
    const rb = await dashboardSites.rollback(STORE, v2.version - 1, `merchant:${MERCHANT}`);
    expect(rb.version).toBe(v2.version + 1);
    expect(await (await get(DOMAIN, '/about')).text()).toContain('About the kiln');
    expect((await dashboardSites.listVersions(STORE)).map((v) => v.version)).toEqual([rb.version, v2.version, v2.version - 1]);
  });

  it('rate-limits a flooding client with 429 + Retry-After while others are served', async () => {
    const flooder: EdgeRequestInfo = { remoteAddress: '203.0.113.250' };
    const codes: number[] = [];
    for (let i = 0; i < 40; i++) codes.push((await get(`rnd-${i}.flood.example.org`, '/', flooder)).status);
    expect(codes.slice(0, 30).every((c) => c === 404)).toBe(true);
    expect(codes.slice(30).every((c) => c === 429)).toBe(true);

    const limited = await get(DOMAIN, '/', flooder);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);

    expect((await get(DOMAIN, '/', { remoteAddress: '198.51.100.99' })).status).toBe(200);
    expect(edgeCache.stats().negativeEntries).toBeLessThanOrEqual(10_000);
  });
});
