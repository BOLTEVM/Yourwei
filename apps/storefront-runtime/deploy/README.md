# Custom-domain edge deployment

```
merchant DNS -> Caddy :80/:443 (on-demand TLS) -> Bun edge 127.0.0.1:8080 -> SQLite (domains, published sites, orders)
```

## Run the edge

```sh
export YOURWEI_TLS_ASK_TOKEN="$(openssl rand -hex 32)"
export YOURWEI_DB_PATH=/var/lib/yourwei/yourwei.db   # ONE file for edge, studio and admin
export YOURWEI_TRUST_PROXY=1          # only because Caddy is the sole ingress

# Card payments (both or neither)
export STRIPE_SECRET_KEY=sk_live_...
export STRIPE_WEBHOOK_SECRET=whsec_...

# Crypto payments (all four or none)
export YOURWEI_RPC_URL=https://rpc.example
export YOURWEI_CHAIN_ID=9
export YOURWEI_ESCROW_ADDRESS=0x...       # deployed YourweiEscrow
export YOURWEI_NATIVE_USD_FEED=0x...   # Chainlink NATIVE/USD aggregator on that chain

# Observability + buyer order links
export EDGE_METRICS_TOKEN="$(openssl rand -hex 32)"          # bearer for GET /__metrics; unset = 404
export YOURWEI_ORDER_LINK_SECRET="$(openssl rand -hex 32)"   # HMAC key for /order/<id>?t=...; unset = no order page
export NOTIFY_FROM='Shop mail <notifications@yourwei.store>' # optional; see "Order emails"
export LOG_LEVEL=info

bun run apps/storefront-runtime/src/server.ts
```

The full variable list is in the header of `src/server.ts`. Startup fails on an
invalid value (a token shorter than 32 characters, a malformed address or chain
id). Without `YOURWEI_TLS_ASK_TOKEN` the ask endpoint answers 403 to everyone,
so Caddy will not issue any certificate.

A payment rail with any of its variables missing is **disabled**, and the edge
logs which one at startup (`[edge] fiat rail: DISABLED (set ...)`). A disabled
rail's checkout button is not rendered, even if the merchant's site enables it,
and its commerce endpoints answer `rail_disabled`.

`YOURWEI_LAYOUTS_DIR` is gone: the edge no longer reads `<storeId>.json` files.

## What lives in YOURWEI_DB_PATH

| Tables | Written by | Read by |
|---|---|---|
| `custom_domains` (owns `PRAGMA user_version`) | DomainService (dashboard, verification job) | edge, cached 30 s / 5 s for unknown hosts |
| `site_versions`, `site_live` | `SqlitePublishedSiteStore.publish` / `rollback` (studio) | edge, on every request (one indexed lookup; the parsed manifest is cached per live version) |
| orders / bookings | commerce router | commerce router, `/order/<id>` page |
| `notification_outbox` | edge (enqueue only: `order_paid`, `booking_confirmed`) | ops-worker (drains, sends) |
| `yourwei_schema_versions` | each non-domain component's migration | — |

WAL mode lets all writers share the file. Back it up with `sqlite3 yourwei.db ".backup ..."`, not `cp`, while the edge runs.

## Publishing a site

The studio's Publish button must end in a server-side call to `publishSite`:

```ts
import { SqlitePublishedSiteStore, publishSite } from '@yourwei/storefront-runtime';
import { lintSiteForPublish } from '@yourwei/site-builder';

const sites = new SqlitePublishedSiteStore(process.env.YOURWEI_DB_PATH!);
const r = await publishSite(sites, manifest, `merchant:${address}`, lintSiteForPublish, 'note');
if (!r.ok) return showIssues(r.issues);   // schema or lint errors; nothing was written
```

- The manifest (`SiteManifest`, contract section 1) is validated, linted, and
  appended as a new immutable version that becomes live in one transaction. The
  edge serves it on the next request; there is no file to copy and no restart.
- `sites.listVersions(storeId)` lists history (newest first);
  `sites.rollback(storeId, version, by)` republishes an old version as a new
  one. The newest 50 versions per store are kept.
- Legal pages (`/legal/privacy|terms|returns`) are served only when
  `manifest.legal[kind]` is on **and** the manifest carries `policies` and
  `contactEmail`. Nothing is defaulted.

## Routes the edge serves on an active custom domain

| Path | Response |
|---|---|
| `/` | page `home` |
| `/<slug>` | that page (`/home` redirects to `/`) |
| `/products/<slug>` | generated product page |
| `/legal/<kind>` | generated legal page (see above) |
| `/sitemap.xml` | absolute https URLs on the canonical host, `lastmod` = publish time |
| `/robots.txt` | allow all, `Disallow: /api/`, sitemap line |
| `/favicon.ico` | 302 to `manifest.faviconUrl`, else 204 |
| `/api/commerce/*` | commerce router (any method) |
| `/order/<orderId>?t=<token>` | buyer order page (status, lines, total) in the store theme; `private, no-store`, `noindex`, `Referrer-Policy: no-referrer`. Missing, tampered, expired or another store's token: the ordinary 404 page |
| `/__metrics` | Prometheus text, `Authorization: Bearer $EDGE_METRICS_TOKEN` (loopback only; Caddy answers 404) |
| anything else | generated 404 page, status 404 |

Trailing slashes 301 to the slash-less URL. Paths with percent-encoding, back
slashes, dot or empty segments 404. HTML responses carry a fresh CSP nonce,
`Cache-Control: private, no-cache` (a shared cache would replay one nonce to
every visitor, so never let a CDN cache HTML), and a weak ETag from (store,
version, path, edge build), never the nonce; `If-None-Match` gets a bodiless
304. sitemap.xml and robots.txt are public with a 5-minute max-age.

## Run Caddy

```sh
export ACME_EMAIL=ops@example.com
caddy run --config apps/storefront-runtime/deploy/Caddyfile
```

Caddy asks `http://127.0.0.1:8080/__tls/ask?token=...&domain=<name>` before
each new certificate and issues only on a 200. The edge returns 200 only for
domains in `dns_verified`, `issuing_cert` or `active`.

The Stripe webhook endpoint is `/api/commerce/webhooks/stripe` on an active
merchant domain; see the commerce router for how events map to stores.

## Order emails and order links

When an order becomes paid (Stripe webhook or on-chain confirm) the edge
**enqueues** into `notification_outbox` in `YOURWEI_DB_PATH`; it never talks to
a mail provider. The ops-worker drains the outbox (`NOTIFY_TRANSPORT`,
`RESEND_API_KEY` / `POSTMARK_*` and its own `NOTIFY_FROM` are ops-worker
settings). The edge needs only:

- `NOTIFY_FROM` (optional): the From address is written into each row when it is
  enqueued, so set the same value as the ops-worker. Default
  `Yourwei <notifications@yourwei.store>`.
- `YOURWEI_ORDER_LINK_SECRET`: signs buyer links. Stripe returns to
  `/?checkout=success&order=<id>&t=<token>` and the buyer's `order_paid` email
  links `https://<store domain>/order/<id>?t=<token>`. Tokens expire after 180
  days. Rotating the secret invalidates every link already sent.

Who gets what, once per order (idempotency key `order_paid:<orderId>:<buyer|merchant>`,
`booking_confirmed:<bookingId>:<buyer|merchant>`; webhook replays and concurrent
confirms cannot enqueue twice):

| Template | Buyer | Merchant (`manifest.contactEmail`) |
|---|---|---|
| `order_paid` | checkout email (card) or booking email; crypto-only orders have none | yes, without the buyer link |
| `booking_confirmed` | per confirmed booking on the order | yes |

Links are always on the store's own domain. A Stripe webhook that reaches a
different store's domain uses the session's `success_url` host only after the
domain store confirms it is an active domain of the order's store; otherwise
the notification is skipped (`reason="no_store_domain"`). A failed enqueue is
logged and counted and never fails the payment response.

## Metrics and logs

Logs are JSON lines on stdout (`@yourwei/observability`); keys that look like
secrets are redacted, and the edge never passes emails, full wallet addresses
or tokens to the logger. Every response carries `X-Request-Id`.

Prometheus scrapes `http://127.0.0.1:8080/__metrics` with the bearer token.
Route labels are templates only (`/`, `/:page`, `/products/:slug`,
`/legal/:kind`, `/order/:orderId`, `/sitemap.xml`, `/robots.txt`,
`/api/commerce/<route>`, `/__tls/ask`, `/__healthz`, `/__metrics`, `other`).

| Metric | Labels |
|---|---|
| `yourwei_edge_http_requests_total`, `_request_duration_seconds`, `_request_errors_total` | method, route, status |
| `yourwei_edge_not_found_total` | kind = unknown_host, unpublished, page, order, commerce |
| `yourwei_orders_created_total` | rail = fiat, crypto, booking |
| `yourwei_orders_paid_total` | rail = fiat, crypto |
| `yourwei_checkout_failures_total` | route, reason (error code, e.g. `payment_provider_error`, `price_unavailable`, `payment_not_verified`, `invalid_signature`) |
| `yourwei_order_paid_hook_failures_total` | – |
| `yourwei_notifications_enqueued_total` | template, role, deduped |
| `yourwei_notifications_enqueue_failures_total`, `yourwei_notifications_skipped_total` | template, role (+ reason) |
| `yourwei_site_manifest_cache_total` | result = hit, miss (publish-version cache) |
| `yourwei_metrics_dropped_series_total` | metric |

### Alerts

| Alert | Expression (sketch) | Why |
|---|---|---|
| Edge 5xx | `sum(rate(yourwei_edge_http_requests_total{status=~"5.."}[5m])) / sum(rate(yourwei_edge_http_requests_total[5m])) > 0.02` for 10m | broken release or DB |
| Handler crashes | `increase(yourwei_edge_http_request_errors_total[5m]) > 0` | thrown errors (logged with the request id) |
| Card checkout failing | `increase(yourwei_checkout_failures_total{reason="payment_provider_error"}[15m]) > 3` | Stripe key/outage |
| Webhooks rejected | `increase(yourwei_checkout_failures_total{route="webhooks/stripe",reason="invalid_signature"}[30m]) > 5` | rotated `STRIPE_WEBHOOK_SECRET` or forged traffic |
| Crypto pricing down | `increase(yourwei_checkout_failures_total{reason="price_unavailable"}[15m]) > 3` | RPC or Chainlink feed stale |
| Paid but no email | `increase(yourwei_notifications_enqueue_failures_total[15m]) > 0` or `increase(yourwei_order_paid_hook_failures_total[15m]) > 0` | outbox unwritable; buyers not told |
| Emails skipped for missing domain | `increase(yourwei_notifications_skipped_total{reason="no_store_domain"}[1h]) > 0` | webhook host/store mismatch |
| Orders created, none paid | `sum(increase(yourwei_orders_created_total[6h])) > 10 and sum(increase(yourwei_orders_paid_total[6h])) == 0` | silent payment breakage |
| Latency | `histogram_quantile(0.95, sum by (le) (rate(yourwei_edge_http_request_duration_seconds_bucket[5m]))) > 1` | slow SQLite / CPU |
| Cache thrash | `rate(yourwei_site_manifest_cache_total{result="miss"}[5m]) / rate(yourwei_site_manifest_cache_total[5m]) > 0.5` | publishes looping or >1000 stores per edge |
| Cardinality bug | `increase(yourwei_metrics_dropped_series_total[1h]) > 0` | a label got an unbounded value |
| Scrape down | `up{job="yourwei-edge"} == 0` | edge or token broken |

Outbox depth, dead letters and send failures are ops-worker metrics; alert on them there.

## Rate limiting

Each client IP gets a token bucket (default 40 burst, 20 req/s) and a stricter
one for `/__tls/ask` (10 burst, 1 req/s). Over the limit the edge answers 429
with `Retry-After`. Idle buckets are swept and the tracked-IP count is capped,
so memory stays bounded under a flood.

The client IP comes from the socket address unless `YOURWEI_TRUST_PROXY=1`.
Set it only when the edge is unreachable except through the proxy, or any
client can choose its own bucket by sending the header. Behind Cloudflare, set
`YOURWEI_CLIENT_IP_HEADER=cf-connecting-ip`.

## Shutdown

SIGINT/SIGTERM stop accepting requests, then close the order, site and domain
stores, so the WAL is checkpointed and the file is released.

## Check it

```sh
curl -s http://127.0.0.1:8080/__healthz                                      # ok
curl -s -H "Authorization: Bearer $EDGE_METRICS_TOKEN" http://127.0.0.1:8080/__metrics | head
curl -s -o /dev/null -w '%{http_code}\n' \
  "http://127.0.0.1:8080/__tls/ask?token=$YOURWEI_TLS_ASK_TOKEN&domain=testartisan.com"
curl -s -H 'Host: testartisan.com' http://127.0.0.1:8080/ | head
curl -s -H 'Host: testartisan.com' http://127.0.0.1:8080/sitemap.xml
```
