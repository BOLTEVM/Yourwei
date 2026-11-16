import { describe, expect, it } from 'bun:test';
import { StorePoliciesSchema } from '@yourwei/core';
import {
  DEFAULT_EDGE_CONFIG,
  DomainService,
  InMemoryDomainStore,
  deriveVerificationToken,
  formatTxtValue,
  type CertificateProvider,
  type DnsLookup,
  type EdgeConfig,
} from '@yourwei/domain-manager';
import { PageLayoutTreeSchema, atelierEarthTheme, type PageLayoutTree, type SiteManifest } from '@yourwei/site-builder';
import { createEdgeHandler, safeRequestPath, type CommerceHandler } from '../src/edge_handler';
import { InMemoryPublishedSiteStore } from '../src/site_store';

const edge: EdgeConfig = { ...DEFAULT_EDGE_CONFIG, ingressIPv4: ['203.0.113.10', '203.0.113.11'], tokenSecret: 'k'.repeat(40) };
const MERCHANT = '0x1111111111111111111111111111111111111111';
const DOMAIN = 'testartisan.com';

const page = (storeId: string, slug: string, title: string): PageLayoutTree =>
  PageLayoutTreeSchema.parse({
    pageId: `p_${storeId}_${slug}`, storeId, slug, title, themeConfig: atelierEarthTheme,
    seo: { title },
    header: { id: 'h', type: 'HEADER', order: 0, props: { logoText: title } },
    footer: { id: 'f', type: 'FOOTER', order: 1, props: {} },
    blocks: [],
  });

const manifest = (storeId: string, name: string, over: Partial<SiteManifest> = {}): SiteManifest => ({
  storeId,
  storeName: name,
  pages: [page(storeId, 'home', name), page(storeId, 'about', `About ${name}`)],
  products: [{ productId: 'prod_mug', slug: 'moon-mug', title: 'Moon Mug', description: 'Wheel-thrown.', priceCents: 4200, currency: 'USD', kind: 'physical', inventory: 3 }],
  services: [],
  legal: {},
  payments: { fiat: true, crypto: false },
  ...over,
});

const policies = (storeId: string) => StorePoliciesSchema.parse({
  storeId,
  returnPolicy: { returnWindowDays: 30 },
  shippingPolicy: {},
  privacyPolicy: { zeroTrackingPromise: true, noThirdPartyAnalytics: true },
  disputeResolution: {},
  updatedAt: new Date('2026-11-01T00:00:00Z'),
});

const nx = () => Object.assign(new Error('nx'), { code: 'ENODATA' });
const validDns: DnsLookup = {
  resolve4: async (h) => (h === DOMAIN ? [...edge.ingressIPv4] : Promise.reject(nx())),
  resolveCname: async () => Promise.reject(nx()),
  resolveTxt: async (h) =>
    h === `_yourwei-verify.${DOMAIN}`
      ? [[formatTxtValue(deriveVerificationToken(edge, DOMAIN, 's1', MERCHANT))]]
      : Promise.reject(nx()),
};
const certs: CertificateProvider = {
  issue: async () => ({ issuer: 'LE', issuedAt: Date.now(), expiresAt: Date.now() + 90 * 86_400_000, ocspStapled: true }),
  inspect: async () => null,
};

async function setup(opts: { commerce?: CommerceHandler; active?: boolean; publish?: boolean } = {}) {
  const domains = new InMemoryDomainStore();
  const svc = new DomainService({ edge, store: domains, resolvers: [validDns], certificates: certs });
  const sites = new InMemoryPublishedSiteStore(() => Date.parse('2026-11-09T12:00:00Z'));
  if (opts.publish !== false) {
    await sites.publish(manifest('s1', 'Test Artisan'), 'alice');
    await sites.publish(manifest('s2', 'Other Shop'), 'bob');
  }
  const handler = createEdgeHandler({
    domains, sites, tlsAskToken: 'ask-secret', renderRevision: 'test',
    ...(opts.commerce ? { commerce: opts.commerce } : {}),
  });
  if (opts.active !== false) {
    await svc.addDomain({ domain: DOMAIN, storeId: 's1', merchantAddress: MERCHANT });
    await svc.verifyDomain(DOMAIN);
    await svc.provision(DOMAIN);
  }
  const get = (path = '/', headers: Record<string, string> = {}, host = DOMAIN) =>
    handler(new Request(`http://edge.internal${path}`, { headers: { host, ...headers } }));
  return { svc, domains, sites, handler, get };
}

describe('edge handler: custom domain lifecycle', () => {
  it('serves nothing until the domain is verified and certified, then serves the merchant site', async () => {
    const { svc, get } = await setup({ active: false });
    await svc.addDomain({ domain: DOMAIN, storeId: 's1', merchantAddress: MERCHANT });
    expect((await get()).status).toBe(404);
    await svc.verifyDomain(DOMAIN);
    expect((await get()).status).toBe(404); // verified but not yet active
    await svc.provision(DOMAIN);
    const res = await get('/', {}, `${DOMAIN}:443`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const html = await res.text();
    expect(html).toContain('Test Artisan');
    expect(html).not.toContain('Other Shop');
    expect(html).not.toMatch(/google-analytics|googletagmanager|hotjar/i);
  });

  it('redirects www to the canonical host', async () => {
    const { handler } = await setup();
    const res = await handler(new Request('http://edge.internal/shop?x=1', { headers: { host: `www.${DOMAIN}` } }));
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe(`https://${DOMAIN}/shop?x=1`);
  });

  it('unknown hosts and unpublished stores 404; non-GET is rejected', async () => {
    const { get, handler } = await setup({ publish: false });
    expect((await get('/', {}, 'nobody.com')).status).toBe(404);
    const unpublished = await get('/');
    expect(unpublished.status).toBe(404);
    expect(await unpublished.text()).toBe('Store not published');
    const post = await handler(new Request('http://x/', { method: 'POST', headers: { host: DOMAIN } }));
    expect(post.status).toBe(405);
  });

  it('health check bypasses tenant lookup', async () => {
    const { get } = await setup();
    expect((await get('/__healthz', {}, 'anything.invalid')).status).toBe(200);
  });
});

describe('edge handler: routing table', () => {
  it('/ is the home page, /<slug> a page, /home redirects to /', async () => {
    const { get } = await setup();
    expect(await (await get('/')).text()).toContain('<title>Test Artisan</title>');
    const about = await get('/about');
    expect(about.status).toBe(200);
    expect(await about.text()).toContain('About Test Artisan');
    const home = await get('/home');
    expect(home.status).toBe(301);
    expect(home.headers.get('location')).toBe(`https://${DOMAIN}/`);
  });

  it('/products/<slug> renders the product page; unknown products 404', async () => {
    const { get } = await setup();
    const res = await get('/products/moon-mug');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Moon Mug');
    expect(html).toContain('prod_mug');
    expect((await get('/products/nope')).status).toBe(404);
    expect((await get('/products')).status).toBe(404);
  });

  it('unknown paths get the generated 404 page with status 404', async () => {
    const { get } = await setup();
    const res = await get('/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toMatch(/not found/i);
    expect(html).toContain('noindex');
    expect((await get('/a/b/c')).status).toBe(404);
    expect((await get('/About')).status).toBe(404); // slugs are lowercase
  });

  it('legal pages are served only when enabled and backed by policies + contact email', async () => {
    const { sites, get } = await setup();
    expect((await get('/legal/privacy')).status).toBe(404); // not enabled

    await sites.publish(manifest('s1', 'Test Artisan', { legal: { privacy: true, returns: true } }), 'alice');
    expect((await get('/legal/privacy')).status).toBe(404); // enabled, but no policies to render: nothing invented

    await sites.publish(manifest('s1', 'Test Artisan', {
      legal: { privacy: true, returns: true }, policies: policies('s1'), contactEmail: 'hello@testartisan.com',
    }), 'alice');
    const privacy = await get('/legal/privacy');
    expect(privacy.status).toBe(200);
    expect(await privacy.text()).toContain('hello@testartisan.com');
    const returns = await get('/legal/returns');
    expect(returns.status).toBe(200);
    expect(await returns.text()).toContain('30');
    expect((await get('/legal/terms')).status).toBe(404); // off
    expect((await get('/legal/cookies')).status).toBe(404);
  });

  it('sitemap.xml lists home, pages, products and enabled legal pages on the canonical host', async () => {
    const { sites, get } = await setup();
    await sites.publish(manifest('s1', 'Test Artisan', {
      legal: { terms: true }, policies: policies('s1'), contactEmail: 'hello@testartisan.com',
    }), 'alice');
    const res = await get('/sitemap.xml');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/xml');
    const xml = await res.text();
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual([
      `https://${DOMAIN}/`,
      `https://${DOMAIN}/about`,
      `https://${DOMAIN}/products/moon-mug`,
      `https://${DOMAIN}/legal/terms`,
    ]);
    expect(xml).toContain('<lastmod>2026-11-09T12:00:00.000Z</lastmod>');
  });

  it('robots.txt allows all and points at the sitemap', async () => {
    const { get } = await setup();
    const res = await get('/robots.txt');
    expect(res.status).toBe(200);
    const txt = await res.text();
    expect(txt).toContain('User-agent: *');
    expect(txt).toContain('Allow: /');
    expect(txt).toContain(`Sitemap: https://${DOMAIN}/sitemap.xml`);
  });

  it('favicon.ico redirects to the manifest favicon, else 204', async () => {
    const { sites, get } = await setup();
    expect((await get('/favicon.ico')).status).toBe(204);
    await sites.publish(manifest('s1', 'Test Artisan', { faviconUrl: 'https://cdn.yourwei.store/m/s1/fav.png' }), 'alice');
    const res = await get('/favicon.ico');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://cdn.yourwei.store/m/s1/fav.png');
  });

  it('trailing slashes 301 to the canonical path, keeping the query', async () => {
    const { get } = await setup();
    const res = await get('/about/?ref=x');
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe(`https://${DOMAIN}/about?ref=x`);
    expect((await get('/products/moon-mug/')).headers.get('location')).toBe(`https://${DOMAIN}/products/moon-mug`);
  });

  it('path traversal and odd encodings 404', async () => {
    const { get } = await setup();
    // WHATWG URL parsing (Request, Bun.serve, browsers) already folds %2e%2e
    // dot segments, so '/products/%2e%2e/about' arrives as '/about': still
    // inside the site. Nothing here reads the filesystem.
    expect((await get('/products/%2e%2e/about')).status).toBe(200);
    for (const p of ['/%2e%2e/etc/passwd', '/about%00', '/products//moon-mug', '/products/..%2fabout', '/ab%6fut']) {
      const res = await get(p);
      expect(res.status).toBe(404);
    }
    // Raw URLs an adapter might hand over without WHATWG normalization.
    const raw = (url: string) => ({ url }) as Request;
    expect(safeRequestPath(raw('http://h/a/../b'))).toBeNull();
    expect(safeRequestPath(raw('http://h/a/./b'))).toBeNull();
    expect(safeRequestPath(raw('http://h/a\\b'))).toBeNull();
    expect(safeRequestPath(raw('http://h/a%2Fb'))).toBeNull();
    expect(safeRequestPath(new Request('http://h/products/moon-mug?q=%2e'))).toBe('/products/moon-mug');
  });

  it('every HTML response gets a fresh CSP nonce', async () => {
    const { get } = await setup();
    const nonceOf = async () => {
      const html = await (await get('/')).text();
      return /nonce="([^"]+)"/.exec(html)?.[1];
    };
    const a = await nonceOf();
    const b = await nonceOf();
    expect(a).toBeTruthy();
    expect(a).not.toBe(b);
  });
});

describe('edge handler: ETag and 304', () => {
  it('answers 304 to a matching If-None-Match, and a new publish changes the tag', async () => {
    const { sites, get } = await setup();
    const first = await get('/about');
    const etag = first.headers.get('etag')!;
    expect(etag).toMatch(/^W\/"/);
    expect(first.headers.get('cache-control')).toBe('private, no-cache'); // nonce'd HTML never in a shared cache

    const again = await get('/about', { 'if-none-match': etag });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe('');
    expect(again.headers.get('etag')).toBe(etag);
    expect(again.headers.get('content-security-policy')).toBeNull();

    expect((await get('/', { 'if-none-match': etag })).status).toBe(200); // per path

    await sites.publish(manifest('s1', 'Test Artisan v2'), 'alice');
    const changed = await get('/about', { 'if-none-match': etag });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);
  });

  it('404 pages carry no ETag', async () => {
    const { get } = await setup();
    expect((await get('/nope')).headers.get('etag')).toBeNull();
  });
});

describe('edge handler: commerce mount', () => {
  it('passes /api/commerce/* (any method) to the router with the routed storeId', async () => {
    const seen: Array<{ method: string; path: string; storeId: string }> = [];
    const commerce: CommerceHandler = async (req, ctx) => {
      const path = new URL(req.url).pathname;
      seen.push({ method: req.method, path, storeId: ctx.storeId });
      return path === '/api/commerce/quote' ? Response.json({ subtotalCents: 4200 }) : null;
    };
    const { handler } = await setup({ commerce });
    const res = await handler(new Request('http://edge.internal/api/commerce/quote', {
      method: 'POST', headers: { host: DOMAIN, 'content-type': 'application/json' }, body: '{"items":[]}',
    }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ subtotalCents: 4200 });
    expect(seen).toEqual([{ method: 'POST', path: '/api/commerce/quote', storeId: 's1' }]);

    const unknown = await handler(new Request('http://edge.internal/api/commerce/nope', { headers: { host: DOMAIN } }));
    expect(unknown.status).toBe(404); // router answered null
  });

  it('404s when no commerce router is mounted, and never reaches it for unrouted hosts', async () => {
    let calls = 0;
    const { handler } = await setup({ publish: true });
    expect((await handler(new Request('http://x/api/commerce/quote', { method: 'POST', headers: { host: DOMAIN } }))).status).toBe(404);
    const withRouter = await setup({ commerce: async () => { calls++; return new Response('x'); }, active: false });
    expect((await withRouter.handler(new Request('http://x/api/commerce/quote', { method: 'POST', headers: { host: DOMAIN } }))).status).toBe(404);
    expect(calls).toBe(0);
  });
});

describe('edge handler: on-demand TLS ask', () => {
  const ask = (h: ReturnType<typeof createEdgeHandler>, domain: string, token?: string) =>
    h(new Request(`http://x/__tls/ask?domain=${encodeURIComponent(domain)}`, { headers: token ? { 'x-tls-ask-token': token } : {} }));

  it('requires the shared token', async () => {
    const { handler } = await setup();
    expect((await ask(handler, DOMAIN)).status).toBe(403);
    expect((await ask(handler, DOMAIN, 'wrong')).status).toBe(403);
  });
  it('approves only verified domains', async () => {
    const { handler, svc } = await setup({ active: false });
    expect((await ask(handler, DOMAIN, 'ask-secret')).status).toBe(404);
    await svc.addDomain({ domain: DOMAIN, storeId: 's1', merchantAddress: MERCHANT });
    expect((await ask(handler, DOMAIN, 'ask-secret')).status).toBe(404); // pending
    await svc.verifyDomain(DOMAIN);
    expect((await ask(handler, DOMAIN, 'ask-secret')).status).toBe(200);
    expect((await ask(handler, 'evil.com', 'ask-secret')).status).toBe(404);
  });
  it('is disabled when no token is configured', async () => {
    const handler = createEdgeHandler({ domains: new InMemoryDomainStore(), sites: new InMemoryPublishedSiteStore() });
    expect((await ask(handler, DOMAIN, '')).status).toBe(403);
  });
});

describe('edge handler: legacy layout adapter', () => {
  it('serves a LayoutStore layout as the home page', async () => {
    const domains = new InMemoryDomainStore();
    const svc = new DomainService({ edge, store: domains, resolvers: [validDns], certificates: certs });
    await svc.addDomain({ domain: DOMAIN, storeId: 's1', merchantAddress: MERCHANT });
    await svc.verifyDomain(DOMAIN);
    await svc.provision(DOMAIN);
    const layout = page('s1', 'landing', 'Legacy Shop');
    const h = createEdgeHandler({ domains, layouts: { getPublishedLayout: (id) => (id === 's1' ? layout : undefined) } });
    const res = await h(new Request('http://x/', { headers: { host: DOMAIN } }));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Legacy Shop');
  });
});
