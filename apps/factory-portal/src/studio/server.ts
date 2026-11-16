import {
  assertSameOrigin,
  createAuthRoutes,
  type AuthRoutesOptions,
  type RequestIpSource,
  type SqliteAuthService,
  type StoreRole,
} from '@yourwei/auth';
import {
  DomainService,
  generateDnsInstructions,
  normalizeDomain,
  type CertificateProvider,
  type DnsLookup,
  type DomainConfig,
  type EdgeConfig,
  type MutableDomainStore,
} from '@yourwei/domain-manager';
import { createMediaUploadRoute, type MediaService } from '@yourwei/media';
import { createLogger, createMetrics, requestObserver, type Logger, type Metrics } from '@yourwei/observability';
import {
  HtmlCompiler,
  LEGAL_PAGE_KINDS,
  SITE_TEMPLATES,
  SiteManifestSchema,
  SiteProductSchema,
  SiteServiceSchema,
  THEME_ARCHETYPES,
  createSiteFromTemplate,
  defaultBlockRegistry,
  exportSiteBundle,
  findPage,
  findProduct,
  formatSiteIssues,
  generateCspNonce,
  generateLegalPage,
  generateProductPage,
  lintSiteForPublish,
  type LegalPageKind,
  type PageLayoutTree,
  type SiteManifest,
  type SiteTemplateId,
  type ThemeArchetype,
} from '@yourwei/site-builder';
import { publishSite, type PublishedSiteStore } from '@yourwei/storefront-runtime';
import { SqliteDraftStore } from './draft_store.js';
import { fillDraftBookkeeping, generateBlockFormSchemas, objectFormFields, type BlockFormSchema } from './form_schema.js';
import {
  HttpError,
  MAX_DRAFT_BODY_BYTES,
  PreviewTokens,
  appCsp,
  errorResponse,
  html,
  json,
  newNonce,
  previewCsp,
  readJsonBody,
  requireId,
  requireString,
  segment,
} from './http.js';
import { annotateEditableText, injectPreviewBridge } from './preview_bridge.js';
import { PRIVY_CONNECT_ORIGINS, PRIVY_FRAME_ORIGINS, privyLoginBundle } from './privy_bundle.js';
import { renderStudioPage } from './ui.js';

export interface StudioServerOptions {
  /** Wallet sessions + store roles (its own SQLite file, YOURWEI_AUTH_DB_PATH). */
  auth: SqliteAuthService;
  /** Draft persistence (shared YOURWEI_DB_PATH). */
  drafts: SqliteDraftStore;
  /** Published, versioned sites (shared YOURWEI_DB_PATH). */
  sites: PublishedSiteStore;
  media: MediaService;
  /** Edge settings (ingress IPs, CNAME target, token secret) used for DNS instructions. */
  edge: EdgeConfig;
  /** Custom-domain persistence shared with the admin dashboard and the edge. */
  domainStore: MutableDomainStore;
  /** DNS resolvers for verification; defaults to the public quorum. */
  resolvers?: DnsLookup[];
  certificates?: CertificateProvider;
  /** Origins allowed to make state-changing requests. Default: auth.allowedUriOrigins. */
  allowedOrigins?: readonly string[];
  /** Extra options for the /auth routes (nonce limiter, client IP). allowedOrigins comes from above. */
  authRoutes?: Omit<AuthRoutesOptions, 'allowedOrigins'>;
  /** Origin the preview bridge posts to. Default: the first allowed origin. */
  studioOrigin?: string;
  /** Origins media may load from in the studio and the preview (CDN base). */
  mediaOrigins?: readonly string[];
  /** Preview URL lifetime. Default 5 minutes. */
  previewTtlMs?: number;
  logger?: Logger;
  metrics?: Metrics;
  now?: () => number;
}

export type FetchHandler = (req: Request, server?: RequestIpSource) => Promise<Response>;

export interface TemplateSummary {
  id: SiteTemplateId;
  name: string;
  description: string;
  category: string;
  themeArchetype: ThemeArchetype;
}

const DEVICE_MODES = new Set(['light', 'dark', 'auto']);
const LEGAL_KINDS = new Set<string>(LEGAL_PAGE_KINDS);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const ROLES = new Set<StoreRole>(['owner', 'editor', 'viewer']);

export function listTemplates(): TemplateSummary[] {
  return SITE_TEMPLATES.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    category: t.category,
    themeArchetype: t.themeArchetype,
  }));
}

function parseTemplateId(v: unknown): SiteTemplateId {
  const t = typeof v === 'string' ? SITE_TEMPLATES.find((x) => x.id === v) : undefined;
  if (!t) throw new HttpError(400, `templateId must be one of ${SITE_TEMPLATES.map((x) => x.id).join(', ')}`);
  return t.id;
}

function blockCatalog() {
  return defaultBlockRegistry
    .getAll()
    .map((d) => ({ type: d.type, name: d.name, description: d.description, addable: d.type !== 'HEADER' && d.type !== 'FOOTER', defaultProps: structuredClone(d.defaultProps) }));
}

function domainView(cfg: DomainConfig) {
  return {
    domain: cfg.domain,
    status: cfg.status,
    primary: cfg.primary,
    canonicalWww: cfg.canonicalWww,
    merchantAddress: cfg.merchantAddress,
    createdAt: cfg.createdAt,
    verifiedAt: cfg.verifiedAt ?? null,
    activatedAt: cfg.activatedAt ?? null,
    lastError: cfg.lastError ?? null,
    lastCheckedAt: cfg.lastCheckedAt ?? null,
  };
}

/** Key-order independent JSON, for comparing two parsed values. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as Record<string, unknown>)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

function zodIssueList(err: { issues: Array<{ path: Array<string | number>; message: string }> }) {
  return err.issues.slice(0, 100).map((i) => ({ path: i.path.join('.'), message: i.message }));
}

/** Bounded metrics label for a request path (never the raw path). */
export function studioRouteLabel(req: Request): string {
  const parts = new URL(req.url).pathname.split('/').filter(Boolean);
  if (parts.length === 0) return '/';
  if (parts[0] === 'healthz') return '/healthz';
  if (parts[0] === 'auth') return '/auth/*';
  if (parts[0] === 'preview') return '/preview/:storeId';
  if (parts[0] !== 'api') return 'other';
  if (parts[1] === 'templates' || parts[1] === 'catalog') return `/api/${parts[1]}`;
  if (parts[1] === 'me') return '/api/me/stores';
  if (parts[1] !== 'stores') return 'other';
  if (parts.length === 2) return '/api/stores';
  const section = parts[3];
  const known = new Set(['draft', 'preview-token', 'lint', 'publish', 'versions', 'rollback', 'export', 'media', 'members', 'domains']);
  if (!section) return '/api/stores/:storeId';
  if (!known.has(section)) return 'other';
  if (section === 'domains' && parts[5] === 'verify') return '/api/stores/:storeId/domains/:domain/verify';
  return parts.length > 4 ? `/api/stores/:storeId/${section}/:id` : `/api/stores/:storeId/${section}`;
}

/**
 * Builder Studio fetch handler (docs/SWARM_CONTRACTS.md section 9).
 *
 *   GET  /                                         studio shell (inline, nonce'd)
 *   POST /auth/nonce | /auth/verify | /auth/logout, GET /auth/me   wallet sessions
 *   GET  /api/templates, GET /api/catalog          public catalogue
 *   GET  /api/me/stores                            stores the caller has a role on
 *   POST /api/stores                               {storeId, storeName, templateId} claim + draft
 *   GET|PUT /api/stores/:id/draft                  whole-site draft, optimistic revision
 *   POST /api/stores/:id/preview-token             {pageSlug?|productSlug?|legalKind?, mode?}
 *   POST /api/stores/:id/lint | /publish | /rollback
 *   GET  /api/stores/:id/versions | /export
 *   GET|POST /api/stores/:id/media, DELETE /api/stores/:id/media/:mediaId
 *   GET|POST /api/stores/:id/members, DELETE /api/stores/:id/members/:address
 *   GET|POST /api/stores/:id/domains, POST /api/stores/:id/domains/:domain/verify
 *   GET  /preview/:id?target=&t=                   sandboxed compiled draft
 */
export function createStudioServer(opts: StudioServerOptions): FetchHandler {
  if (!opts?.auth || !opts.drafts || !opts.sites || !opts.media || !opts.domainStore || !opts.edge) {
    throw new Error('createStudioServer requires auth, drafts, sites, media, domainStore and edge');
  }
  const { auth, drafts, sites, media } = opts;
  const now = opts.now ?? Date.now;
  const logger = opts.logger ?? createLogger('factory-portal.studio');
  const metrics = opts.metrics ?? createMetrics();
  const allowedOrigins = [...(opts.allowedOrigins ?? auth.allowedUriOrigins)];
  if (allowedOrigins.length === 0) throw new Error('createStudioServer needs at least one allowed origin');
  const studioOrigin = opts.studioOrigin ?? allowedOrigins[0]!;
  const mediaOrigins = opts.mediaOrigins ?? [];
  const previewTokens = new PreviewTokens(opts.previewTtlMs ?? 5 * 60_000);
  const authRoutes = createAuthRoutes(auth, { ...(opts.authRoutes ?? {}), allowedOrigins });
  const privyEnabled = !!opts.authRoutes?.privy;
  const domains = new DomainService({
    edge: opts.edge,
    store: opts.domainStore,
    resolvers: opts.resolvers,
    certificates: opts.certificates,
    now,
  });
  const mediaRoute = createMediaUploadRoute(media, {
    // Reads need viewer; uploads and deletes need editor. Same-origin is checked before this runs.
    authorize: async (req, storeId) => (await auth.requireRole(req, storeId, req.method === 'GET' || req.method === 'HEAD' ? 'viewer' : 'editor')).address,
  });
  const forms = {
    product: objectFormFields(SiteProductSchema),
    service: objectFormFields(SiteServiceSchema),
  };
  let blockSchemas: BlockFormSchema[] | null = null;
  const schemas = (): BlockFormSchema[] => (blockSchemas ??= generateBlockFormSchemas());

  async function session(req: Request) {
    const s = await auth.getSession(req);
    if (!s) throw new HttpError(401, 'unauthenticated');
    return s;
  }

  function loadDraft(storeId: string) {
    const rec = drafts.get(storeId);
    if (!rec) throw new HttpError(404, `No draft for store ${storeId}`);
    return rec;
  }

  async function ownedDomain(storeId: string, raw: string): Promise<string> {
    let d: string;
    try {
      d = normalizeDomain(raw);
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : 'Invalid domain');
    }
    const list = await opts.domainStore.listByStore(storeId);
    if (!list.some((x) => x.domain === d)) throw new HttpError(404, `Domain ${d} is not connected to store ${storeId}`);
    return d;
  }

  /** Resolves a preview target in the draft, or throws 404/422. */
  function previewTarget(draft: SiteManifest, body: Record<string, unknown>): string {
    if (body.productSlug !== undefined) {
      const slug = requireString(body.productSlug, 'productSlug', 96);
      if (!findProduct(draft, slug)) throw new HttpError(404, `No product with slug ${slug}`);
      return `product:${slug}`;
    }
    if (body.legalKind !== undefined) {
      const kind = typeof body.legalKind === 'string' ? body.legalKind : '';
      if (!LEGAL_KINDS.has(kind)) throw new HttpError(400, `legalKind must be one of ${LEGAL_PAGE_KINDS.join(', ')}`);
      if (!draft.policies || !draft.contactEmail) throw new HttpError(422, 'Legal pages need store policies and a contact email in the draft');
      return `legal:${kind}`;
    }
    const slug = body.pageSlug === undefined ? 'home' : requireString(body.pageSlug, 'pageSlug', 96);
    if (!findPage(draft, slug)) throw new HttpError(404, `No page with slug ${slug}`);
    return `page:${slug}`;
  }

  function renderPreview(draft: SiteManifest, target: string, mode: 'light' | 'dark' | 'auto'): { html: string; nonce: string } | null {
    const home = findPage(draft, 'home') ?? draft.pages[0];
    if (!home) return null;
    const [kind, ...restParts] = target.split(':');
    const arg = restParts.join(':');
    let tree: PageLayoutTree | undefined;
    let editable = false;
    if (kind === 'page') {
      tree = findPage(draft, arg);
      editable = true;
    } else if (kind === 'product') {
      const p = findProduct(draft, arg);
      if (p) tree = generateProductPage(draft, p, home.themeConfig);
    } else if (kind === 'legal' && LEGAL_KINDS.has(arg) && draft.policies && draft.contactEmail) {
      tree = generateLegalPage(arg as LegalPageKind, {
        storeName: draft.storeName,
        policies: draft.policies,
        contactEmail: draft.contactEmail,
        theme: home.themeConfig,
      });
    }
    if (!tree) return null;
    const nonce = generateCspNonce();
    const compiled = HtmlCompiler.compile(tree, {
      mode,
      nonce,
      enableAntiScraping: false,
      payments: { fiat: draft.payments.fiat, crypto: draft.payments.crypto },
    });
    let out = editable ? annotateEditableText(compiled.html, tree, schemas()) : compiled.html;
    out = injectPreviewBridge(out, { nonce, studioOrigin, page: target });
    return { html: out, nonce };
  }

  async function storeRoutes(req: Request, storeId: string, rest: string[]): Promise<Response> {
    const m = req.method;
    const [section, a, b] = rest;

    if (section === 'draft' && rest.length === 1) {
      if (m === 'GET') {
        const s = await auth.requireRole(req, storeId, 'viewer');
        const rec = loadDraft(storeId);
        return json({
          draft: rec.draft,
          revision: rec.revision,
          updatedAt: rec.updatedAt,
          updatedBy: rec.updatedBy,
          role: await auth.roleFor(storeId, s.address),
          schemas: schemas(),
          siteForms: forms,
        });
      }
      if (m === 'PUT') {
        const s = await auth.requireRole(req, storeId, 'editor');
        const body = await readJsonBody(req, MAX_DRAFT_BODY_BYTES);
        const base = body.baseRevision;
        if (typeof base !== 'number' || !Number.isSafeInteger(base) || base < 1) {
          throw new HttpError(400, 'baseRevision must be a positive integer');
        }
        if (!body.draft || typeof body.draft !== 'object' || Array.isArray(body.draft)) {
          throw new HttpError(400, 'draft must be a SiteManifest object');
        }
        const candidate = fillDraftBookkeeping(structuredClone(body.draft) as Record<string, unknown>);
        const parsed = SiteManifestSchema.safeParse(candidate);
        if (!parsed.success) {
          return json({ error: 'invalid_draft', issues: zodIssueList(parsed.error) }, 422);
        }
        const next = parsed.data;
        if (next.storeId !== storeId) throw new HttpError(400, `draft.storeId must be ${storeId}`);
        const current = loadDraft(storeId);
        // Payments are owner-only (contract section 9): an editor's save must leave them as they are.
        if (stableJson(next.payments) !== stableJson(current.draft.payments)) {
          if ((await auth.roleFor(storeId, s.address)) !== 'owner') {
            return json({ error: 'forbidden', message: 'Only an owner can change payment settings' }, 403);
          }
        }
        const r = drafts.save(next, base, s.address.toLowerCase());
        if (!r.ok) return json({ error: 'conflict', revision: r.revision, draft: r.draft }, 409);
        return json({ revision: r.revision, updatedAt: r.updatedAt });
      }
      throw new HttpError(405, 'Method not allowed');
    }

    if (section === 'preview-token' && rest.length === 1) {
      if (m !== 'POST') throw new HttpError(405, 'Method not allowed');
      await auth.requireRole(req, storeId, 'viewer');
      const body = await readJsonBody(req, undefined, true);
      const rec = loadDraft(storeId);
      const target = previewTarget(rec.draft, body);
      const mode = typeof body.mode === 'string' && DEVICE_MODES.has(body.mode) ? body.mode : 'auto';
      const { token, expiresAt } = previewTokens.mint(storeId, now(), target);
      const qs = new URLSearchParams({ target, t: token, mode });
      return json({ url: `/preview/${encodeURIComponent(storeId)}?${qs.toString()}`, expiresAt, target });
    }

    if (section === 'lint' && rest.length === 1) {
      if (m !== 'POST') throw new HttpError(405, 'Method not allowed');
      await auth.requireRole(req, storeId, 'viewer');
      const rec = loadDraft(storeId);
      const parsed = SiteManifestSchema.safeParse(rec.draft);
      if (!parsed.success) {
        return json({ issues: formatSiteIssues(parsed.error).map((message) => ({ severity: 'error', message })) });
      }
      return json({ issues: lintSiteForPublish(parsed.data) });
    }

    if (section === 'publish' && rest.length === 1) {
      if (m !== 'POST') throw new HttpError(405, 'Method not allowed');
      const s = await auth.requireRole(req, storeId, 'editor');
      const body = await readJsonBody(req, undefined, true);
      const note = body.note === undefined ? undefined : requireString(body.note, 'note', 1000);
      const rec = loadDraft(storeId);
      const result = await publishSite(sites, rec.draft, s.address.toLowerCase(), lintSiteForPublish, note);
      if (!result.ok) return json({ ok: false, error: 'publish_blocked', issues: result.issues }, 422);
      logger.info('site published', { storeId, version: result.version.version, by: s.address, draftRevision: rec.revision });
      return json({ ok: true, version: result.version.version, published: result.version, issues: result.issues, draftRevision: rec.revision });
    }

    if (section === 'versions' && rest.length === 1) {
      if (m !== 'GET') throw new HttpError(405, 'Method not allowed');
      await auth.requireRole(req, storeId, 'viewer');
      const versions = await sites.listVersions(storeId);
      const live = sites.getLiveVersion ? (await sites.getLiveVersion(storeId))?.version.version : undefined;
      return json({ versions, ...(live !== undefined ? { live } : {}) });
    }

    if (section === 'rollback' && rest.length === 1) {
      if (m !== 'POST') throw new HttpError(405, 'Method not allowed');
      const s = await auth.requireRole(req, storeId, 'editor');
      const body = await readJsonBody(req);
      const version = body.version;
      if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
        throw new HttpError(400, 'version must be a positive integer');
      }
      if (!(await sites.listVersions(storeId)).some((v) => v.version === version)) {
        throw new HttpError(404, `Store ${storeId} has no version ${version}`);
      }
      const published = await sites.rollback(storeId, version, s.address.toLowerCase());
      const live = await sites.getLive(storeId);
      if (!live) throw new Error(`rollback of ${storeId} left no live manifest`);
      const draft = structuredClone(live) as SiteManifest;
      const { revision } = drafts.replace(draft, s.address.toLowerCase());
      logger.info('site rolled back', { storeId, toVersion: version, newVersion: published.version, by: s.address });
      return json({ version: published.version, published, revision, draft });
    }

    if (section === 'export' && rest.length === 1) {
      if (m !== 'GET') throw new HttpError(405, 'Method not allowed');
      await auth.requireRole(req, storeId, 'viewer');
      const source = new URL(req.url).searchParams.get('source') ?? 'draft';
      let manifest: SiteManifest | undefined;
      if (source === 'live') manifest = await sites.getLive(storeId);
      else if (source === 'draft') manifest = loadDraft(storeId).draft;
      else throw new HttpError(400, 'source must be draft or live');
      if (!manifest) throw new HttpError(404, `Store ${storeId} has no ${source} site`);
      const versions = (await sites.listVersions(storeId)).map((v) => ({
        version: v.version,
        publishedAt: v.publishedAt,
        publishedBy: v.publishedBy,
        ...(v.note !== undefined ? { note: v.note } : {}),
      }));
      const bundle = exportSiteBundle(manifest, versions, {
        ...(manifest.policies ? { policies: manifest.policies } : {}),
        ...(manifest.contactEmail ? { contactEmail: manifest.contactEmail } : {}),
        now: now(),
      });
      return json(bundle, 200, { 'Content-Disposition': `attachment; filename="${storeId}-${source}-site-bundle.json"` });
    }

    if (section === 'members') {
      const s = await auth.requireRole(req, storeId, 'owner');
      if (rest.length === 1 && m === 'GET') {
        return json({ members: await auth.listMembers(storeId) });
      }
      if (rest.length === 1 && m === 'POST') {
        const body = await readJsonBody(req);
        const address = requireString(body.address, 'address', 42);
        const role = body.role;
        if (typeof role !== 'string' || !ROLES.has(role as StoreRole)) throw new HttpError(400, 'role must be owner, editor or viewer');
        await auth.grantRole(storeId, address, role as StoreRole, s.address);
        logger.info('store role granted', { storeId, address: address.toLowerCase(), role, by: s.address });
        return json({ members: await auth.listMembers(storeId) });
      }
      if (rest.length === 2 && m === 'DELETE') {
        const address = segment(a, 'address', 42);
        await auth.revokeRole(storeId, address, s.address);
        logger.info('store role revoked', { storeId, address: address.toLowerCase(), by: s.address });
        return json({ members: await auth.listMembers(storeId) });
      }
      throw new HttpError(405, 'Method not allowed');
    }

    if (section === 'domains') {
      const s = await auth.requireRole(req, storeId, 'owner');
      if (rest.length === 1 && m === 'GET') {
        const list = await opts.domainStore.listByStore(storeId);
        return json({
          domains: list.map((d) => ({ ...domainView(d), records: generateDnsInstructions(opts.edge, d.domain, d.verificationToken) })),
        });
      }
      if (rest.length === 1 && m === 'POST') {
        const body = await readJsonBody(req);
        const domain = requireString(body.domain, 'domain', 253);
        // The domain is bound to the signed-in owner's wallet: the same address the
        // store-claim guard compares against.
        const { config, instructions } = await domains.addDomain({ domain, storeId, merchantAddress: s.address });
        logger.info('domain added', { storeId, domain: config.domain, by: s.address });
        return json({ domain: domainView(config), records: instructions }, 201);
      }
      if (rest.length === 3 && b === 'verify' && m === 'POST') {
        const d = await ownedDomain(storeId, segment(a, 'domain'));
        const { config, result } = await domains.verifyDomain(d);
        return json({
          domain: domainView(config),
          verified: result.verified,
          resolverFailure: result.resolverFailure,
          records: result.records,
          diagnostics: result.diagnostics,
        });
      }
      throw new HttpError(405, 'Method not allowed');
    }

    throw new HttpError(404, 'Not found');
  }

  async function createStore(req: Request): Promise<Response> {
    const s = await session(req);
    const body = await readJsonBody(req);
    const storeId = requireId(body.storeId, 'storeId');
    const storeName = requireString(body.storeName, 'storeName', 120);
    const templateId = parseTemplateId(body.templateId);
    const caller = s.address.toLowerCase();

    if (drafts.get(storeId) || (await sites.getLive(storeId))) {
      return json({ error: 'store_exists', message: `Store ${storeId} already exists` }, 409);
    }
    // A custom domain already bound to this storeId for another wallet means the
    // id belongs to that merchant, even if no studio owner exists yet.
    const bound = await opts.domainStore.listByStore(storeId);
    if (bound.some((d) => d.merchantAddress.toLowerCase() !== caller)) {
      return json({ error: 'store_bound_to_other_merchant', message: `Store ${storeId} has a custom domain registered to another wallet` }, 403);
    }
    if (!(await auth.claimStore(storeId, s.address))) {
      return json({ error: 'store_claimed', message: `Store ${storeId} already has an owner` }, 409);
    }

    const t = now();
    const home = createSiteFromTemplate(templateId, { storeId, storeName, now: t });
    const draft = SiteManifestSchema.parse({
      storeId,
      storeName,
      pages: [home],
      products: [],
      services: [],
      legal: {},
      payments: { fiat: false, crypto: false },
    });
    if (!drafts.create(draft, caller, templateId)) {
      return json({ error: 'store_exists', message: `Store ${storeId} already exists` }, 409);
    }
    logger.info('store claimed', { storeId, templateId, owner: caller });
    return json({ draft, revision: 1, role: 'owner' }, 201);
  }

  async function myStores(req: Request): Promise<Response> {
    const s = await session(req);
    // O(stores): @yourwei/auth has no "stores for address" query yet.
    const out: Array<{ storeId: string; storeName: string; role: StoreRole }> = [];
    for (const d of drafts.list()) {
      const role = await auth.roleFor(d.storeId, s.address);
      if (role) out.push({ storeId: d.storeId, storeName: d.storeName, role });
    }
    return json({ address: s.address, stores: out });
  }

  async function route(req: Request, server?: RequestIpSource): Promise<Response> {
    const url = new URL(req.url);
    const parts = url.pathname.split('/').filter(Boolean);
    const m = req.method;

    if (parts[0] === 'auth') {
      const r = await authRoutes(req, server);
      if (r) return r;
    }

    if (parts.length === 0) {
      if (m !== 'GET' && m !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      const nonce = newNonce();
      return html(renderStudioPage(nonce), appCsp(nonce, mediaOrigins, privyEnabled ? { connect: PRIVY_CONNECT_ORIGINS, frame: PRIVY_FRAME_ORIGINS } : {}));
    }

    if (parts[0] === 'healthz' && parts.length === 1) return json({ ok: true });

    if (parts[0] === 'assets' && parts[1] === 'privy-login.js' && parts.length === 2) {
      if (m !== 'GET' && m !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      if (!privyEnabled) return json({ error: 'not found' }, 404);
      const b = await privyLoginBundle();
      const headers = {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'public, max-age=3600',
        etag: b.etag,
        'x-content-type-options': 'nosniff',
        'cross-origin-resource-policy': 'same-origin',
      };
      if (req.headers.get('if-none-match') === b.etag) return new Response(null, { status: 304, headers });
      return new Response(m === 'HEAD' ? null : b.body, { status: 200, headers });
    }

    if (parts[0] === 'preview' && parts.length === 2) {
      if (m !== 'GET' && m !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      const storeId = requireId(segment(parts[1], 'storeId'), 'storeId');
      const target = url.searchParams.get('target') ?? '';
      if (!/^(page|product|legal):[a-z0-9][a-z0-9_-]{0,95}$/.test(target) || !previewTokens.verify(storeId, url.searchParams.get('t'), now(), target)) {
        return json({ error: 'preview link is invalid or expired' }, 401);
      }
      const rec = loadDraft(storeId);
      const modeParam = url.searchParams.get('mode') ?? 'auto';
      const mode = DEVICE_MODES.has(modeParam) ? (modeParam as 'light' | 'dark' | 'auto') : 'auto';
      const rendered = renderPreview(rec.draft, target, mode);
      if (!rendered) throw new HttpError(404, 'Preview target no longer exists in the draft');
      return html(rendered.html, previewCsp(rendered.nonce, mediaOrigins), true);
    }

    if (parts[0] !== 'api') throw new HttpError(404, 'Not found');
    // Every state change under /api must come from the studio's own origin.
    if (!SAFE_METHODS.has(m)) assertSameOrigin(req, allowedOrigins);

    if (parts[1] === 'templates' && parts.length === 2) {
      if (m !== 'GET') throw new HttpError(405, 'Method not allowed');
      return json({ templates: listTemplates() });
    }
    if (parts[1] === 'catalog' && parts.length === 2) {
      if (m !== 'GET') throw new HttpError(405, 'Method not allowed');
      return json({
        templates: listTemplates(),
        blocks: blockCatalog(),
        themes: Object.entries(THEME_ARCHETYPES).map(([id, t]) => ({ id, name: (t as { name?: string }).name ?? id, config: structuredClone(t) })),
      });
    }
    if (parts[1] === 'me' && parts[2] === 'stores' && parts.length === 3) {
      if (m !== 'GET') throw new HttpError(405, 'Method not allowed');
      return myStores(req);
    }

    if (parts[1] !== 'stores') throw new HttpError(404, 'Not found');
    if (parts.length === 2) {
      if (m !== 'POST') throw new HttpError(405, 'Method not allowed');
      return createStore(req);
    }

    const storeId = requireId(segment(parts[2], 'storeId'), 'storeId');
    if (parts[3] === 'media') {
      const r = await mediaRoute(req);
      if (r) return r;
    }
    return storeRoutes(req, storeId, parts.slice(3));
  }

  const handler = async (req: Request, server?: RequestIpSource): Promise<Response> => {
    try {
      return await route(req, server);
    } catch (e) {
      const res = errorResponse(e);
      if (res.status >= 500) logger.error('studio request failed', { method: req.method, route: studioRouteLabel(req), error: e });
      return res;
    }
  };
  const observe = requestObserver<[RequestIpSource?]>(metrics, logger, { route: (req) => studioRouteLabel(req), prefix: 'studio_http' });
  return observe(handler);
}
