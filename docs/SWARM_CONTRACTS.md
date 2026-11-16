# Swarm contracts (2026-11-09)

Shared interfaces for the parallel build. Every agent codes against these names
exactly. If you must change one, say so in your report: do not silently diverge.

Ground rules for every agent:
- Repo is NOT git. Other agents (and possibly another Claude session) edit
  other files concurrently. Edit only the files your brief assigns. If a file
  you don't own changes under you, leave it.
- Never run `bun install` / `bun add` and never add npm deps. Bun built-ins
  (bun:sqlite, Bun.S3Client, Bun.password, crypto) and existing workspace deps
  (zod, viem) are allowed. If a dep is truly needed, report it.
- Platform domain is `yourwei.store` (`PLATFORM_DOMAIN` in domain-manager).
- Strict tsconfig: `npx tsc --noEmit -p tsconfig.json` from the repo root must
  show no errors in your files. Add new packages to root tsconfig `paths` ONLY
  if your brief says you own that line; otherwise report the paths you need.
- No fake data presented as real: no hard-coded prices, rates, reviews or
  "verified" claims in production code paths. Test doubles live in tests.
- Money is integer minor units (cents) or bigint wei. Never floats.

## 1. Site manifest (owner: site agent, `packages/site-builder/src/site.ts`)

```ts
export interface SiteProduct {
  productId: string; slug: string; title: string; description: string;
  priceCents: number; currency: 'USD'; imageUrl?: string; imageAlt?: string;
  inventory?: number | null;          // null/undefined = untracked
  kind: 'physical' | 'digital';
}
export interface SiteService {
  serviceId: string; title: string; durationMinutes: number; depositCents: number;
  timezone: string;                    // IANA
}
export interface SiteManifest {
  storeId: string; storeName: string;
  pages: PageLayoutTree[];             // each has unique `slug`; 'home' required
  products: SiteProduct[];
  services: SiteService[];
  legal: { privacy?: boolean; terms?: boolean; returns?: boolean }; // which generated legal pages to publish
  payments: { fiat: boolean; crypto: boolean; merchantAddress?: `0x${string}`; chainId?: number; escrowAddress?: `0x${string}` };
  faviconUrl?: string;
}
export const SiteManifestSchema: z.ZodType<SiteManifest>;
```

## 2. Published site store (owner: site agent, `apps/storefront-runtime/src/site_store.ts`)

```ts
export interface PublishedVersion { storeId: string; version: number; publishedAt: number; publishedBy: string; note?: string }
export interface PublishedSiteStore {
  publish(manifest: SiteManifest, by: string, note?: string): Promise<PublishedVersion>; // validates, appends a version, makes it live
  getLive(storeId: string): Promise<SiteManifest | undefined>;
  listVersions(storeId: string): Promise<PublishedVersion[]>;          // newest first
  rollback(storeId: string, version: number, by: string): Promise<PublishedVersion>; // republishes an old version as a new version
}
export class SqlitePublishedSiteStore implements PublishedSiteStore { constructor(path: string) }
```
Same SQLite file as domains: env `YOURWEI_DB_PATH` (default `./data/yourwei.db`).

## 3. Commerce API (owner: commerce agent, `apps/storefront-runtime/src/commerce/`)

```ts
export interface CatalogSource { getLive(storeId: string): Promise<SiteManifest | undefined> } // satisfied by PublishedSiteStore
export function createCommerceRouter(opts: CommerceOptions): (req: Request, ctx: { storeId: string }) => Promise<Response | null>;
```
The edge mounts it for every request under `/api/commerce/` on a routed, active
custom domain (`null` means "not mine" → 404). Prices always come from the live
manifest, never from the client. JSON endpoints:

| Method + path | Body | Response |
|---|---|---|
| POST /api/commerce/quote | `{items:[{productId, qty}]}` | `{lines:[{productId,title,qty,unitCents,lineCents}], subtotalCents, currency}` |
| POST /api/commerce/checkout/fiat | `{items, email}` | `{orderId, redirectUrl}` (Stripe Checkout) |
| POST /api/commerce/checkout/crypto | `{items, buyerAddress}` | `{orderId, tx:{chainId, to, data, value}}` — buyer's wallet sends createEscrow |
| POST /api/commerce/checkout/crypto/confirm | `{orderId, txHash}` | `{orderId, status}` (verified on-chain) |
| GET /api/commerce/orders/:orderId | – | `{orderId, status, lines, totalCents}` |
| POST /api/commerce/bookings/availability | `{serviceId, from, to}` | `{slots:[{start,end}]}` |
| POST /api/commerce/bookings/hold | `{serviceId, start, email}` | `{bookingId, orderId}` |
| POST /api/commerce/webhooks/stripe | raw Stripe event | 200 |

## 4. Client runtime (owner: storefront-client agent)

The compiled page includes one inline, CSP-nonce'd script (no external JS) that
drives the existing DOM hooks (`data-action="add-to-cart"`, `data-product-id`,
`#yourwei-checkout-drawer`, `data-action="checkout-crypto|checkout-fiat|close-drawer|open-cart"`)
against the endpoints in section 3. Cart lives in localStorage (try/catch),
keyed by store. Crypto checkout uses EIP-1193 `window.ethereum`.

## 5. Auth (owner: auth agent, `packages/auth`)

```ts
export type StoreRole = 'owner' | 'editor' | 'viewer';
export interface Session { sessionId: string; address: `0x${string}`; expiresAt: number }
export interface AuthService {
  createNonce(domain: string): Promise<{ nonce: string; message: (address: string, chainId: number) => string }>;
  verifySiwe(message: string, signature: `0x${string}`): Promise<Session>;   // EIP-4361
  getSession(req: Request): Promise<Session | null>;                          // reads cookie
  sessionCookie(s: Session): string; clearCookie(): string;
  grantRole(storeId: string, address: string, role: StoreRole, by: string): Promise<void>;
  roleFor(storeId: string, address: string): Promise<StoreRole | null>;
  requireRole(req: Request, storeId: string, min: StoreRole): Promise<Session>; // throws AuthError(401|403)
}
export function createSqliteAuthService(opts: { dbPath: string; cookieSecret: string; cookieDomain?: string; now?: () => number }): AuthService;
```

## 6. Media (owner: media agent, `packages/media`, `apps/media-cdn`)

```ts
export interface StoredMedia { id: string; url: string; mime: string; bytes: number; width?: number; height?: number; alt: string; storeId: string }
export interface MediaService {
  upload(storeId: string, file: { bytes: Uint8Array; filename: string; alt: string }, by: string): Promise<StoredMedia>;
  list(storeId: string): Promise<StoredMedia[]>;
  remove(storeId: string, id: string): Promise<void>;
}
```
Public URLs are `https://cdn.yourwei.store/m/<storeId>/<id>.<ext>`.

## 7. Observability + notifications (owner: ops agent)

```ts
// packages/observability
export function createLogger(name: string): Logger;          // JSON lines to stdout
export function createMetrics(): Metrics;                    // counters/histograms + toPrometheus()
// packages/notifications
export interface Notifier { send(n: { to: string; template: NotificationTemplate; data: Record<string, unknown> }): Promise<void> }
export type NotificationTemplate = 'domain_live' | 'domain_broken' | 'cert_renewal_failed' | 'order_paid' | 'booking_confirmed';
```

## 8. Content lint + legal pages (owner: content agent, `packages/site-builder/src/{lint.ts,pages/}`)

```ts
export interface LintIssue { severity: 'error' | 'warning'; blockId?: string; pageSlug?: string; message: string }
export function lintSiteForPublish(m: SiteManifest): LintIssue[];   // errors block publish
export function generateLegalPage(kind: 'privacy'|'terms'|'returns', input: { storeName: string; policies: StorePolicies; contactEmail: string; theme: ThemeConfig }): PageLayoutTree;
export function generateProductPage(m: SiteManifest, p: SiteProduct, theme: ThemeConfig): PageLayoutTree;
export function generateNotFoundPage(m: SiteManifest): PageLayoutTree;
```

## 9. Builder Studio API (wave 2; server owner: studio-server agent, UI owner: studio-ui agent)

The studio edits a whole `SiteManifest` draft (section 1), not a single page.
Drafts live in SQLite (`yourwei_schema_versions` component `studio_drafts`,
never `PRAGMA user_version`). Every `/api/stores/:storeId/**` route requires a
wallet session (`@yourwei/auth`) with a role on that store: viewer = read,
editor = edit/upload/publish, owner = members + domains + payments. State
changes need same-origin (`assertSameOrigin`). JSON in/out; errors are
`{ error: string, issues?: {path: string, message: string}[] }`.

| Method + path | Body | Response |
|---|---|---|
| POST /auth/nonce, POST /auth/verify, POST /auth/logout, GET /auth/me | per `createAuthRoutes` | |
| GET /api/me/stores | – | `{stores:[{storeId, storeName, role}]}` |
| POST /api/stores | `{storeId, storeName, templateId}` | `{draft}`; caller becomes owner via `claimStore` |
| GET /api/templates | – | `{templates: SiteTemplate[]}` |
| GET /api/stores/:id/draft | – | `{draft: SiteManifest, revision: number, schemas: BlockFormSchema[]}` |
| PUT /api/stores/:id/draft | `{draft, baseRevision}` | `{revision}`; 409 `{error:'conflict', revision, draft}` if baseRevision is stale |
| POST /api/stores/:id/preview-token | `{pageSlug?, productSlug?}` | `{url}` (signed, 5 min; the preview compiles the DRAFT with `payments` from the draft) |
| POST /api/stores/:id/lint | – | `{issues: LintIssue[]}` |
| POST /api/stores/:id/publish | `{note?}` | `{ok:true, version}` or 422 `{ok:false, issues}` |
| GET /api/stores/:id/versions | – | `{versions: PublishedVersion[], live?: number}` |
| POST /api/stores/:id/rollback | `{version}` | `{version}` (also replaces the draft with that manifest) |
| GET /api/stores/:id/export | – | site bundle JSON download (`exportSiteBundle`) |
| GET/POST /api/stores/:id/media, DELETE /api/stores/:id/media/:mediaId | per `createMediaUploadRoute` | |
| GET /api/stores/:id/members, POST /api/stores/:id/members `{address, role}`, DELETE /api/stores/:id/members/:address | owner only | |
| GET/POST /api/stores/:id/domains, POST .../domains/:domain/verify | owner only; DNS rows + diagnostics + lastCheckedAt/lastError | |

`BlockFormSchema` is generated server-side from each block's zod schema:
`{ type: BlockType, label: string, fields: FormField[] }`, where
`FormField = { path: string, label: string, kind: 'text'|'textarea'|'richtext'|'number'|'money_cents'|'boolean'|'select'|'url'|'image'|'list'|'color', required: boolean, options?: string[], max?: number, itemFields?: FormField[], help?: string }`.
Undo/redo is client-side over draft snapshots. Saves are debounced (about 1s)
and use `baseRevision` for optimistic concurrency.
