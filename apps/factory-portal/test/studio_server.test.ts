import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { TokenBucketLimiter, createSqliteAuthService, type SqliteAuthService } from '@yourwei/auth';
import { DEFAULT_EDGE_CONFIG, formatTxtValue, type DnsLookup, type EdgeConfig } from '@yourwei/domain-manager';
import { SqliteDomainStore } from '@yourwei/domain-manager/sqlite_domain_store';
import { LocalDiskStorage, createMediaService, type SqliteMediaService } from '@yourwei/media';
import { createNullLogger } from '@yourwei/observability';
import { SITE_TEMPLATES, type SiteManifest } from '@yourwei/site-builder';
import { SqlitePublishedSiteStore } from '@yourwei/storefront-runtime';
import { FactoryPortal, SqliteDraftStore, createStudioServer, type FetchHandler } from '../src/index';
import { checkStudioEnv, studioHandlerFromEnv } from '../src/server';

const ORIGIN = 'https://studio.test';
const edge: EdgeConfig = { ...DEFAULT_EDGE_CONFIG, ingressIPv4: ['203.0.113.10'], tokenSecret: 's'.repeat(40) };
const DOMAIN = 'shop.example.com';
const TEMPLATE = SITE_TEMPLATES[0]!.id;
const nx = () => Object.assign(new Error('nx'), { code: 'ENODATA' });

/** Minimal valid 2x2 RGB PNG. */
function png(): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Uint8Array) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const be32 = (v: number) => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
  const chunk = (type: string, data: Uint8Array) => {
    const td = new Uint8Array([...new TextEncoder().encode(type), ...data]);
    return [...be32(data.length), ...td, ...be32(crc(td))];
  };
  const ihdr = new Uint8Array([...be32(2), ...be32(2), 8, 2, 0, 0, 0]);
  const raw = new Uint8Array(2 * (2 * 3 + 1)).fill(0x80);
  raw[0] = 0;
  raw[7] = 0;
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', ihdr),
    ...chunk('IDAT', new Uint8Array(deflateSync(raw))),
    ...chunk('IEND', new Uint8Array(0)),
  ]);
}

interface Env {
  dir: string;
  auth: SqliteAuthService;
  drafts: SqliteDraftStore;
  sites: SqlitePublishedSiteStore;
  domainStore: SqliteDomainStore;
  media: SqliteMediaService;
  handler: FetchHandler;
  clock: { t: number };
  close(): void;
}

let dnsGood = false;

function open(dir: string): Env {
  const dbPath = join(dir, 'yourwei.db');
  // Open order mirrors production: drafts and sites must coexist with the domain store's user_version.
  const drafts = new SqliteDraftStore(dbPath);
  const domainStore = new SqliteDomainStore(dbPath);
  const sites = new SqlitePublishedSiteStore(dbPath);
  const media = createMediaService({ db: dbPath, storage: new LocalDiskStorage(join(dir, 'media')) });
  const auth = createSqliteAuthService({
    dbPath: join(dir, 'auth.db'),
    cookieSecret: 'c'.repeat(48),
    allowedDomains: ['studio.test'],
    allowedChainIds: [1],
  });
  const clock = { t: Date.now() };
  const resolver: DnsLookup = {
    resolve4: async () => Promise.reject(nx()),
    resolveCname: async (h) => (dnsGood && h === DOMAIN ? [`${edge.cnameTarget}.`] : Promise.reject(nx())),
    resolveTxt: async (h) => {
      const cfg = domainStore.get(DOMAIN);
      return dnsGood && cfg && h === `_yourwei-verify.${DOMAIN}` ? [[formatTxtValue(cfg.verificationToken)]] : Promise.reject(nx());
    },
  };
  const handler = createStudioServer({
    auth,
    drafts,
    sites,
    media,
    edge,
    domainStore,
    resolvers: [resolver],
    logger: createNullLogger(),
    authRoutes: { nonceLimiter: new TokenBucketLimiter({ capacity: 10_000, refillPerSecond: 10_000 }) },
    now: () => clock.t,
  });
  return {
    dir, auth, drafts, sites, domainStore, media, handler, clock,
    close() {
      auth.close();
      media.close();
      sites.close();
      domainStore.close();
      drafts.close();
    },
  };
}

interface CallOpts { cookie?: string; origin?: string | null; headers?: Record<string, string> }

function caller(env: () => Env) {
  return (method: string, path: string, body?: unknown, o: CallOpts = {}) => {
    const headers: Record<string, string> = { ...(o.headers ?? {}) };
    if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
    if (o.cookie) headers.cookie = o.cookie;
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = typeof body === 'string' ? body : JSON.stringify(body);
    }
    return env().handler(new Request(`${ORIGIN}${path}`, { method, headers, body: payload }));
  };
}

let E: Env;
let dir: string;
const call = caller(() => E);

async function signIn(account: PrivateKeyAccount): Promise<string> {
  const n = await call('POST', '/auth/nonce', { address: account.address, chainId: 1 });
  expect(n.status).toBe(200);
  const { message } = (await n.json()) as { message: string };
  const signature = await account.signMessage({ message });
  const v = await call('POST', '/auth/verify', { message, signature });
  expect(v.status).toBe(200);
  const setCookie = v.headers.get('set-cookie')!;
  return setCookie.split(';')[0]!;
}

const owner = privateKeyToAccount(generatePrivateKey());
const editor = privateKeyToAccount(generatePrivateKey());
const viewer = privateKeyToAccount(generatePrivateKey());
const stranger = privateKeyToAccount(generatePrivateKey());

async function createStore(cookie: string, storeId = 'store1') {
  const res = await call('POST', '/api/stores', { storeId, storeName: 'Kiln Works', templateId: TEMPLATE }, { cookie });
  expect(res.status).toBe(201);
  return (await res.json()) as { draft: SiteManifest; revision: number; role: string };
}

/** Owner creates store1 and grants editor + viewer. */
async function team() {
  const oc = await signIn(owner);
  await createStore(oc);
  expect((await call('POST', '/api/stores/store1/members', { address: editor.address, role: 'editor' }, { cookie: oc })).status).toBe(200);
  expect((await call('POST', '/api/stores/store1/members', { address: viewer.address, role: 'viewer' }, { cookie: oc })).status).toBe(200);
  return { oc, ec: await signIn(editor), vc: await signIn(viewer), sc: await signIn(stranger) };
}

async function getDraft(cookie: string) {
  const r = await call('GET', '/api/stores/store1/draft', undefined, { cookie });
  expect(r.status).toBe(200);
  return (await r.json()) as { draft: SiteManifest; revision: number; schemas: Array<{ type: string }>; role: string };
}

beforeEach(() => {
  dnsGood = false;
  dir = mkdtempSync(join(tmpdir(), 'yw-studio-'));
  E = open(dir);
});

afterEach(() => {
  E.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('shell, catalogue and sign-in', () => {
  it('serves the studio shell with a nonce CSP and no external script origins', async () => {
    const res = await call('GET', '/');
    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy')!;
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    expect(await res.text()).toContain(`nonce="${nonce}"`);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });

  it('lists templates publicly and the full catalogue with themes', async () => {
    const t = await (await call('GET', '/api/templates')).json();
    expect(t.templates.map((x: { id: string }) => x.id)).toEqual(SITE_TEMPLATES.map((x) => x.id));
    const c = await (await call('GET', '/api/catalog')).json();
    expect(c.blocks.some((b: { type: string; addable: boolean }) => b.type === 'HERO' && b.addable)).toBe(true);
    expect(c.themes.length).toBeGreaterThan(0);
    expect(c.themes[0].config).toBeTruthy();
  });

  it('signs in with a wallet and reports the session at /auth/me', async () => {
    const cookie = await signIn(owner);
    const me = await call('GET', '/auth/me', undefined, { cookie });
    expect(me.status).toBe(200);
    expect((await me.json()).address).toBe(owner.address);
  });

  it('requires a session for /api/me/stores and store routes', async () => {
    expect((await call('GET', '/api/me/stores')).status).toBe(401);
    expect((await call('GET', '/api/stores/store1/draft')).status).toBe(401);
    expect((await call('POST', '/api/stores', { storeId: 'x', storeName: 'X', templateId: TEMPLATE })).status).toBe(401);
  });
});

describe('store creation and the claim guard', () => {
  it('creates a draft, makes the caller owner and lists the store for them only', async () => {
    const oc = await signIn(owner);
    const created = await createStore(oc);
    expect(created.revision).toBe(1);
    expect(created.role).toBe('owner');
    expect(created.draft.pages[0]!.slug).toBe('home');
    expect(created.draft.payments).toEqual({ fiat: false, crypto: false });
    expect(await E.auth.roleFor('store1', owner.address)).toBe('owner');
    const mine = await (await call('GET', '/api/me/stores', undefined, { cookie: oc })).json();
    expect(mine.stores).toEqual([{ storeId: 'store1', storeName: 'Kiln Works', role: 'owner' }]);
    const sc = await signIn(stranger);
    expect((await (await call('GET', '/api/me/stores', undefined, { cookie: sc })).json()).stores).toEqual([]);
  });

  it('refuses a storeId that already exists or already has an owner', async () => {
    const oc = await signIn(owner);
    await createStore(oc);
    const sc = await signIn(stranger);
    const again = await call('POST', '/api/stores', { storeId: 'store1', storeName: 'Mine', templateId: TEMPLATE }, { cookie: sc });
    expect(again.status).toBe(409);
    // Owner exists without a draft (e.g. claimed elsewhere): still refused.
    expect(await E.auth.claimStore('store2', owner.address)).toBe(true);
    const r2 = await call('POST', '/api/stores', { storeId: 'store2', storeName: 'Mine', templateId: TEMPLATE }, { cookie: sc });
    expect(r2.status).toBe(409);
    expect((await r2.json()).error).toBe('store_claimed');
    expect(await E.auth.roleFor('store2', stranger.address)).toBeNull();
  });

  it('refuses a storeId whose custom domain is registered to another wallet', async () => {
    E.domainStore.put({
      domain: DOMAIN, storeId: 'legacy', merchantAddress: owner.address.toLowerCase(), status: 'active',
      verificationToken: 't'.repeat(43), primary: true, canonicalWww: false, createdAt: Date.now(),
    });
    const sc = await signIn(stranger);
    const r = await call('POST', '/api/stores', { storeId: 'legacy', storeName: 'Hijack', templateId: TEMPLATE }, { cookie: sc });
    expect(r.status).toBe(403);
    expect((await r.json()).error).toBe('store_bound_to_other_merchant');
    expect(await E.auth.roleFor('legacy', stranger.address)).toBeNull();
    // The wallet the domain belongs to may claim it.
    const oc = await signIn(owner);
    expect((await call('POST', '/api/stores', { storeId: 'legacy', storeName: 'Legacy', templateId: TEMPLATE }, { cookie: oc })).status).toBe(201);
  });

  it('validates the create body', async () => {
    const oc = await signIn(owner);
    expect((await call('POST', '/api/stores', { storeId: 'bad id!', storeName: 'X', templateId: TEMPLATE }, { cookie: oc })).status).toBe(400);
    expect((await call('POST', '/api/stores', { storeId: 'ok', storeName: 'X', templateId: 'nope' }, { cookie: oc })).status).toBe(400);
  });
});

describe('same-origin enforcement', () => {
  it('rejects state changes from another origin or with no origin signal', async () => {
    const oc = await signIn(owner);
    const cross = await call('POST', '/api/stores', { storeId: 's9', storeName: 'X', templateId: TEMPLATE }, { cookie: oc, origin: 'https://evil.test' });
    expect(cross.status).toBe(403);
    expect((await cross.json()).error).toBe('csrf');
    const none = await call('POST', '/api/stores', { storeId: 's9', storeName: 'X', templateId: TEMPLATE }, { cookie: oc, origin: null });
    expect(none.status).toBe(403);
    const sfs = await call('POST', '/api/stores', { storeId: 's9', storeName: 'X', templateId: TEMPLATE }, { cookie: oc, origin: null, headers: { 'sec-fetch-site': 'same-origin' } });
    expect(sfs.status).toBe(201);
    await createStore(oc);
    const put = await call('PUT', '/api/stores/store1/draft', { draft: {}, baseRevision: 1 }, { cookie: oc, origin: 'https://evil.test' });
    expect(put.status).toBe(403);
    const fd = new FormData();
    fd.set('file', new File([png()], 'a.png', { type: 'image/png' }));
    fd.set('alt', 'x');
    expect((await call('POST', '/api/stores/store1/media', fd, { cookie: oc, origin: 'https://evil.test' })).status).toBe(403);
    expect((await call('POST', '/auth/logout', {}, { cookie: oc, origin: 'https://evil.test' })).status).toBe(403);
  });
});

describe('roles', () => {
  it('viewer reads but cannot edit; editor edits but cannot manage members, domains or payments', async () => {
    const { ec, vc, sc } = await team();
    expect((await call('GET', '/api/stores/store1/draft', undefined, { cookie: sc })).status).toBe(403);

    const v = await getDraft(vc);
    expect(v.role).toBe('viewer');
    expect((await call('PUT', '/api/stores/store1/draft', { draft: v.draft, baseRevision: v.revision }, { cookie: vc })).status).toBe(403);
    expect((await call('POST', '/api/stores/store1/publish', {}, { cookie: vc })).status).toBe(403);
    expect((await call('POST', '/api/stores/store1/lint', {}, { cookie: vc })).status).toBe(200);
    expect((await call('GET', '/api/stores/store1/versions', undefined, { cookie: vc })).status).toBe(200);

    const e = await getDraft(ec);
    e.draft.storeName = 'Kiln Works Studio';
    const saved = await call('PUT', '/api/stores/store1/draft', { draft: e.draft, baseRevision: e.revision }, { cookie: ec });
    expect(saved.status).toBe(200);
    expect((await saved.json()).revision).toBe(2);

    expect((await call('GET', '/api/stores/store1/members', undefined, { cookie: ec })).status).toBe(403);
    expect((await call('POST', '/api/stores/store1/members', { address: stranger.address, role: 'owner' }, { cookie: ec })).status).toBe(403);
    expect((await call('GET', '/api/stores/store1/domains', undefined, { cookie: ec })).status).toBe(403);

    const e2 = await getDraft(ec);
    e2.draft.payments = { fiat: true, crypto: false };
    const pay = await call('PUT', '/api/stores/store1/draft', { draft: e2.draft, baseRevision: e2.revision }, { cookie: ec });
    expect(pay.status).toBe(403);
  });

  it('owner manages members; the last owner cannot be removed', async () => {
    const { oc } = await team();
    const list = await (await call('GET', '/api/stores/store1/members', undefined, { cookie: oc })).json();
    expect(list.members.map((m: { role: string }) => m.role).sort()).toEqual(['editor', 'owner', 'viewer']);
    const del = await call('DELETE', `/api/stores/store1/members/${viewer.address}`, undefined, { cookie: oc });
    expect(del.status).toBe(200);
    expect(await E.auth.roleFor('store1', viewer.address)).toBeNull();
    const last = await call('DELETE', `/api/stores/store1/members/${owner.address}`, undefined, { cookie: oc });
    expect(last.status).toBe(409);
    expect((await call('POST', '/api/stores/store1/members', { address: editor.address, role: 'admin' }, { cookie: oc })).status).toBe(400);
  });

  it('owner may change payments', async () => {
    const oc = await signIn(owner);
    await createStore(oc);
    const d = await getDraft(oc);
    d.draft.payments = { fiat: true, crypto: true, merchantAddress: owner.address, chainId: 1 };
    const r = await call('PUT', '/api/stores/store1/draft', { draft: d.draft, baseRevision: d.revision }, { cookie: oc });
    expect(r.status).toBe(200);
  });
});

describe('draft persistence and concurrency', () => {
  it('returns schemas with the draft and 409s a stale baseRevision', async () => {
    const oc = await signIn(owner);
    await createStore(oc);
    const d = await getDraft(oc);
    expect(d.schemas.map((s) => s.type)).toContain('HERO');
    const a = structuredClone(d.draft);
    a.storeName = 'First';
    expect((await call('PUT', '/api/stores/store1/draft', { draft: a, baseRevision: 1 }, { cookie: oc })).status).toBe(200);
    const b = structuredClone(d.draft);
    b.storeName = 'Second';
    const conflict = await call('PUT', '/api/stores/store1/draft', { draft: b, baseRevision: 1 }, { cookie: oc });
    expect(conflict.status).toBe(409);
    const body = await conflict.json();
    expect(body.error).toBe('conflict');
    expect(body.revision).toBe(2);
    expect(body.draft.storeName).toBe('First');
  });

  it('rejects an invalid draft with path issues and a draft for another store', async () => {
    const oc = await signIn(owner);
    await createStore(oc);
    const d = await getDraft(oc);
    const bad = structuredClone(d.draft) as unknown as { pages: Array<{ slug: string }> };
    bad.pages[0]!.slug = 'not home';
    const r = await call('PUT', '/api/stores/store1/draft', { draft: bad, baseRevision: 1 }, { cookie: oc });
    expect(r.status).toBe(422);
    const j = await r.json();
    expect(j.error).toBe('invalid_draft');
    expect(j.issues.length).toBeGreaterThan(0);
    expect(typeof j.issues[0].path).toBe('string');
    const other = structuredClone(d.draft);
    other.storeId = 'store9';
    for (const p of other.pages) p.storeId = 'store9';
    expect((await call('PUT', '/api/stores/store1/draft', { draft: other, baseRevision: 1 }, { cookie: oc })).status).toBe(400);
  });

  it('fills ids for list items the UI adds without one', async () => {
    const oc = await signIn(owner);
    await createStore(oc);
    const d = await getDraft(oc);
    const header = d.draft.pages[0]!.header as unknown as { props: { navLinks: Array<Record<string, unknown>> } };
    header.props.navLinks.push({ label: 'Contact', url: '#contact', isExternal: false, highlight: false, children: [] });
    const r = await call('PUT', '/api/stores/store1/draft', { draft: d.draft, baseRevision: 1 }, { cookie: oc });
    expect(r.status).toBe(200);
    const after = await getDraft(oc);
    const links = (after.draft.pages[0]!.header as unknown as { props: { navLinks: Array<{ id: string; label: string }> } }).props.navLinks;
    expect(links.at(-1)!.label).toBe('Contact');
    expect(links.at(-1)!.id.length).toBeGreaterThan(0);
  });

  it('survives a restart: draft, revision, roles and sessions persist', async () => {
    const oc = await signIn(owner);
    await createStore(oc);
    const d = await getDraft(oc);
    d.draft.storeName = 'Persisted';
    expect((await call('PUT', '/api/stores/store1/draft', { draft: d.draft, baseRevision: 1 }, { cookie: oc })).status).toBe(200);
    E.close();
    E = open(dir);
    const after = await getDraft(oc);
    expect(after.revision).toBe(2);
    expect(after.draft.storeName).toBe('Persisted');
    expect(after.role).toBe('owner');
  });
});

describe('publish, versions, rollback, export', () => {
  /** Strips the template content the publish lint refuses. */
  function cleanup(draft: SiteManifest): SiteManifest {
    const next = structuredClone(draft);
    const page = next.pages[0]!;
    page.blocks = [];
    // Menu and footer links pointed at the removed sections.
    page.header.props.navLinks = [];
    page.footer.props.columns = [];
    next.payments = { fiat: false, crypto: false };
    return next;
  }

  it('blocks publish while lint has errors, then publishes after cleanup', async () => {
    const oc = await signIn(owner);
    await createStore(oc);
    const lint = await (await call('POST', '/api/stores/store1/lint', undefined, { cookie: oc })).json();
    expect(lint.issues.some((i: { severity: string }) => i.severity === 'error')).toBe(true);

    const blocked = await call('POST', '/api/stores/store1/publish', {}, { cookie: oc });
    expect(blocked.status).toBe(422);
    const bj = await blocked.json();
    expect(bj.ok).toBe(false);
    expect(bj.issues.length).toBeGreaterThan(0);
    expect(await E.sites.getLive('store1')).toBeUndefined();

    const d = await getDraft(oc);
    expect((await call('PUT', '/api/stores/store1/draft', { draft: cleanup(d.draft), baseRevision: d.revision }, { cookie: oc })).status).toBe(200);
    const ok = await call('POST', '/api/stores/store1/publish', { note: 'first' }, { cookie: oc });
    const oj = await ok.json();
    expect(ok.status).toBe(200);
    expect(oj).toMatchObject({ ok: true, version: 1 });
    expect(oj.published.note).toBe('first');
    expect((await E.sites.getLive('store1'))?.pages[0]!.blocks).toEqual([]);
  });

  it('lists versions with the live one and rolls back, resetting the draft', async () => {
    const oc = await signIn(owner);
    await createStore(oc);
    let d = await getDraft(oc);
    const v1 = cleanup(d.draft);
    v1.storeName = 'Version One';
    expect((await call('PUT', '/api/stores/store1/draft', { draft: v1, baseRevision: d.revision }, { cookie: oc })).status).toBe(200);
    expect((await call('POST', '/api/stores/store1/publish', {}, { cookie: oc })).status).toBe(200);
    d = await getDraft(oc);
    d.draft.storeName = 'Version Two';
    expect((await call('PUT', '/api/stores/store1/draft', { draft: d.draft, baseRevision: d.revision }, { cookie: oc })).status).toBe(200);
    expect((await call('POST', '/api/stores/store1/publish', {}, { cookie: oc })).status).toBe(200);

    const vers = await (await call('GET', '/api/stores/store1/versions', undefined, { cookie: oc })).json();
    expect(vers.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect(vers.live).toBe(2);

    const before = await getDraft(oc);
    const rb = await call('POST', '/api/stores/store1/rollback', { version: 1 }, { cookie: oc });
    expect(rb.status).toBe(200);
    const rj = await rb.json();
    expect(rj.version).toBe(3);
    expect(rj.revision).toBe(before.revision + 1);
    expect(rj.draft.storeName).toBe('Version One');
    expect((await E.sites.getLive('store1'))?.storeName).toBe('Version One');
    const after = await getDraft(oc);
    expect(after.draft.storeName).toBe('Version One');
    // An editor still holding the old revision now gets a conflict instead of overwriting the rollback.
    expect((await call('PUT', '/api/stores/store1/draft', { draft: before.draft, baseRevision: before.revision }, { cookie: oc })).status).toBe(409);
    expect((await call('POST', '/api/stores/store1/rollback', { version: 99 }, { cookie: oc })).status).toBe(404);
  });

  it('exports the draft as a site bundle download', async () => {
    const oc = await signIn(owner);
    await createStore(oc);
    const res = await call('GET', '/api/stores/store1/export', undefined, { cookie: oc });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('attachment');
    const bundle = await res.json();
    expect(bundle.format).toBe('yourwei.site-bundle');
    expect(bundle.storeId).toBe('store1');
    expect((await call('GET', '/api/stores/store1/export?source=live', undefined, { cookie: oc })).status).toBe(404);
  });
});

describe('preview', () => {
  async function previewUrl(cookie: string, body: unknown = {}) {
    const r = await call('POST', '/api/stores/store1/preview-token', body, { cookie });
    expect(r.status).toBe(200);
    return ((await r.json()) as { url: string }).url;
  }

  it('compiles the draft with a fresh nonce, the bridge, editable nodes and a sandboxed CSP', async () => {
    const oc = await signIn(owner);
    const { draft } = await createStore(oc);
    const url = await previewUrl(oc);
    const res = await call('GET', url, undefined, { origin: null });
    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy')!;
    expect(csp).toContain('sandbox allow-scripts');
    expect(csp).not.toContain('allow-same-origin');
    expect(csp).toContain("connect-src 'none'");
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)![1]!;
    const body = await res.text();
    expect(body).toContain(`<script nonce="${nonce}">`);
    expect(body).toContain('yourwei-preview');
    const hero = draft.pages[0]!.blocks.find((b) => b.type === 'HERO')!;
    expect(body).toContain(`data-yw-block="${hero.id}" data-yw-path="props.heading"`);
    // A second load gets a different nonce.
    const again = await call('GET', url, undefined, { origin: null });
    expect(again.headers.get('content-security-policy')).not.toContain(nonce);
  });

  it('uses the draft payments: no rail means no orders', async () => {
    const oc = await signIn(owner);
    await createStore(oc);
    const body = await (await call('GET', await previewUrl(oc), undefined, { origin: null })).text();
    expect(body).toContain('Not taking orders yet');
  });

  it('scopes tokens to store and target, and expires them', async () => {
    const oc = await signIn(owner);
    await createStore(oc);
    const url = await previewUrl(oc);
    const u = new URL(url, ORIGIN);
    // Same token, other target.
    const other = new URL(u);
    other.searchParams.set('target', 'page:about');
    expect((await call('GET', other.pathname + other.search, undefined, { origin: null })).status).toBe(401);
    // Same token, other store.
    expect((await call('GET', `/preview/store2${u.search}`, undefined, { origin: null })).status).toBe(401);
    // Tampered token.
    const bad = new URL(u);
    const tok = u.searchParams.get('t')!;
    bad.searchParams.set('t', `${tok.slice(0, -1)}${tok.endsWith('0') ? '1' : '0'}`);
    expect((await call('GET', bad.pathname + bad.search, undefined, { origin: null })).status).toBe(401);
    // Expiry.
    E.clock.t += 5 * 60_000 + 1;
    expect((await call('GET', url, undefined, { origin: null })).status).toBe(401);
  });

  it('previews product pages from the draft and 404s unknown targets', async () => {
    const oc = await signIn(owner);
    await createStore(oc);
    const d = await getDraft(oc);
    d.draft.products = [{ productId: 'p1', slug: 'mug', title: 'Speckled Mug', description: 'A mug.', priceCents: 2800, currency: 'USD', kind: 'physical' }];
    expect((await call('PUT', '/api/stores/store1/draft', { draft: d.draft, baseRevision: d.revision }, { cookie: oc })).status).toBe(200);
    const res = await call('GET', await previewUrl(oc, { productSlug: 'mug' }), undefined, { origin: null });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Speckled Mug');
    expect((await call('POST', '/api/stores/store1/preview-token', { productSlug: 'nope' }, { cookie: oc })).status).toBe(404);
    expect((await call('POST', '/api/stores/store1/preview-token', { legalKind: 'privacy' }, { cookie: oc })).status).toBe(422);
    expect((await call('POST', '/api/stores/store1/preview-token', { pageSlug: 'missing' }, { cookie: oc })).status).toBe(404);
  });

  it('needs at least viewer to mint a token', async () => {
    const oc = await signIn(owner);
    await createStore(oc);
    const sc = await signIn(stranger);
    expect((await call('POST', '/api/stores/store1/preview-token', {}, { cookie: sc })).status).toBe(403);
  });
});

describe('media', () => {
  it('uploads through the route as editor, lists as viewer, refuses viewer uploads', async () => {
    const { ec, vc } = await team();
    const fd = new FormData();
    fd.set('file', new File([png()], 'pot.png', { type: 'image/png' }));
    fd.set('alt', 'A glazed pot');
    const up = await call('POST', '/api/stores/store1/media', fd, { cookie: ec });
    expect(up.status).toBe(201);
    const { media } = await up.json();
    expect(media.url).toStartWith('https://cdn.yourwei.store/m/store1/');
    expect(media.alt).toBe('A glazed pot');

    const list = await call('GET', '/api/stores/store1/media', undefined, { cookie: vc });
    expect(list.status).toBe(200);
    expect((await list.json()).media).toHaveLength(1);

    const fd2 = new FormData();
    fd2.set('file', new File([png()], 'pot.png', { type: 'image/png' }));
    fd2.set('alt', 'x');
    expect((await call('POST', '/api/stores/store1/media', fd2, { cookie: vc })).status).toBe(403);
    expect((await call('DELETE', `/api/stores/store1/media/${media.id}`, undefined, { cookie: vc })).status).toBe(403);
    expect((await call('DELETE', `/api/stores/store1/media/${media.id}`, undefined, { cookie: ec })).status).toBe(204);
    expect((await call('GET', '/api/stores/store1/media', undefined, {})).status).toBe(401);
  });
});

describe('domains', () => {
  it('owner adds a domain bound to their wallet, sees DNS rows, verifies with lastCheckedAt/lastError', async () => {
    const oc = await signIn(owner);
    await createStore(oc);
    const add = await call('POST', '/api/stores/store1/domains', { domain: DOMAIN }, { cookie: oc });
    expect(add.status).toBe(201);
    const aj = await add.json();
    expect(aj.domain.merchantAddress).toBe(owner.address.toLowerCase());
    expect(aj.records.some((r: { type: string }) => r.type === 'TXT')).toBe(true);

    const fail = await (await call('POST', `/api/stores/store1/domains/${DOMAIN}/verify`, {}, { cookie: oc })).json();
    expect(fail.verified).toBe(false);
    expect(fail.domain.lastCheckedAt).toBeNumber();
    expect(fail.domain.lastError).toBeTruthy();

    dnsGood = true;
    const ok = await (await call('POST', `/api/stores/store1/domains/${DOMAIN}/verify`, {}, { cookie: oc })).json();
    expect(ok.verified).toBe(true);
    expect(ok.domain.status).toBe('dns_verified');

    const list = await (await call('GET', '/api/stores/store1/domains', undefined, { cookie: oc })).json();
    expect(list.domains[0].domain).toBe(DOMAIN);
    expect(list.domains[0].records.length).toBeGreaterThan(0);
    expect((await call('POST', '/api/stores/store1/domains/other.example.com/verify', {}, { cookie: oc })).status).toBe(404);
  });
});

describe('server env', () => {
  const base = {
    YOURWEI_AUTH_COOKIE_SECRET: 'c'.repeat(40),
    YOURWEI_AUTH_DOMAINS: 'studio.test',
    YOURWEI_AUTH_CHAIN_IDS: '1',
    YOURWEI_DOMAIN_TOKEN_SECRET: 's'.repeat(40),
    YOURWEI_INGRESS_IPV4: '203.0.113.10',
  };

  it('lists every missing setting and rejects the retired bearer token', () => {
    const problems = checkStudioEnv({});
    expect(problems.join('\n')).toContain('YOURWEI_AUTH_COOKIE_SECRET');
    expect(problems.join('\n')).toContain('YOURWEI_AUTH_DOMAINS');
    expect(problems.join('\n')).toContain('YOURWEI_AUTH_CHAIN_IDS');
    expect(problems.join('\n')).toContain('YOURWEI_DOMAIN_TOKEN_SECRET');
    expect(problems.join('\n')).toContain('YOURWEI_INGRESS_IPV4');
    expect(checkStudioEnv({ ...base, YOURWEI_STUDIO_TOKEN: 'x'.repeat(30) }).join()).toContain('YOURWEI_STUDIO_TOKEN');
    expect(checkStudioEnv({ ...base, YOURWEI_DB_PATH: './a.db', YOURWEI_AUTH_DB_PATH: './a.db' }).join()).toContain('YOURWEI_AUTH_DB_PATH');
    expect(checkStudioEnv(base)).toEqual([]);
    expect(() => studioHandlerFromEnv({})).toThrow(/YOURWEI_AUTH_COOKIE_SECRET/);
  });

  it('builds a working runtime from env', async () => {
    const d = mkdtempSync(join(tmpdir(), 'yw-studio-env-'));
    const rt = studioHandlerFromEnv(
      { ...base, YOURWEI_DB_PATH: join(d, 'y.db'), YOURWEI_AUTH_DB_PATH: join(d, 'a.db'), MEDIA_DIR: join(d, 'media'), YOURWEI_METRICS_TOKEN: 'm'.repeat(20) },
      { logger: createNullLogger() }
    );
    try {
      expect((await rt.fetch(new Request(`${ORIGIN}/healthz`))).status).toBe(200);
      const m = await rt.fetch(new Request(`${ORIGIN}/__metrics`, { headers: { authorization: `Bearer ${'m'.repeat(20)}` } }));
      expect(m.status).toBe(200);
      expect(await m.text()).toContain('studio_http_requests_total');
    } finally {
      rt.close();
      rmSync(d, { recursive: true, force: true });
    }
  });
});

describe('FactoryPortal legacy exports', () => {
  it('still validates wallets and builds preview urls', () => {
    expect(FactoryPortal.validateWallet(owner.address)).toBe(true);
    expect(FactoryPortal.getPreviewUrl('my shop')).toContain('my%20shop');
  });
});
