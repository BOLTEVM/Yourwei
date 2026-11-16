# @yourwei/ops-worker

Runs the platform's scheduled jobs and exposes health and metrics endpoints.

| Job | Every | What it does |
|---|---|---|
| `recheckDomains` | 15 min | `DomainService.verifyDomain` for every domain in the SQLite domain store. A transition into live (`dns_verified`/`active`) sends `domain_live`. A transition into `misconfigured` sends `domain_broken`. The last category each merchant was told is stored in `ops_domain_notices`, so the same transition is never emailed twice. Domains that were already live before the worker first saw them get no email. |
| `renewCertificates` | 1 h | `DomainService.provision` for `active` domains inside the 30-day renewal window. It also issues the first certificate for `dns_verified` domains and retries domains left in `error` after a failed issuance. A failure sends `cert_renewal_failed` (at most once per domain per UTC day) and increments `ops_cert_renewals_total{outcome="error"}`. |
| `backupDatabase` | 6 h | `VACUUM INTO` writes `YOURWEI_BACKUP_DIR/yourwei-<UTC timestamp>.db`. The backup is then reopened read-only and must pass `PRAGMA integrity_check`; a bad backup is deleted and the run fails. The newest `YOURWEI_BACKUP_KEEP` backups are kept, and only files with that name pattern are ever deleted. The size is logged. An optional `uploadBackup` hook copies the file off the box. |
| `drainNotifications` | 1 min | Sends due rows from the notification outbox. |

Each tick waits a random jitter before it runs. A job never overlaps itself: a tick that finds the job still running is skipped and counted. Every run logs one JSON line with its duration and outcome. SIGINT or SIGTERM stops the timers, aborts in-flight runs through their signal, waits up to `OPS_SHUTDOWN_GRACE_MS` for them to finish, and then closes the SQLite handles.

## Run

```sh
bun apps/ops-worker/src/server.ts
```

Endpoints (default `127.0.0.1:3024`):

- `GET /__healthz` returns 200 with `{status, jobs:[{name, running, lastOutcome, lastSuccessAt, ...}]}`, or 503 while shutting down. A failed job does not fail health; alert on the metrics below instead.
- `GET /__metrics` serves the Prometheus text format 0.0.4 and requires `Authorization: Bearer $OPS_METRICS_TOKEN`. It returns 404 when no token is set.

Useful alerts:
- `time() - ops_job_last_success_timestamp_seconds{job="backupDatabase"} > 13*3600`
- `ops_cert_min_days_remaining < 14`
- `increase(ops_cert_renewals_total{outcome="error"}[6h]) > 0`
- `ops_notification_outbox{status="dead"} > 0`
- `yourwei_metrics_dropped_series_total > 0`

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `YOURWEI_DB_PATH` | `./data/yourwei.db` | Shared SQLite file: domains, sites, notification outbox, notice state. |
| `YOURWEI_BACKUP_DIR` | `./data/backups` | Backup destination. Use a different disk or mount where possible. |
| `YOURWEI_BACKUP_KEEP` | `28` | Backups to keep (28 × 6 h = 7 days). |
| `YOURWEI_CONTACTS_FILE` | `./data/contacts.json` | `{ "<storeId>": { "email": "...", "storeName": "..." } }`. Reloaded when the file changes. Stores without an entry get no email: the job logs a warning and sends the email once a contact is added. This file is temporary until merchant accounts carry an email. |
| `YOURWEI_DASHBOARD_DOMAIN_URL` | unset | Optional link template in `domain_broken` and `cert_renewal_failed` emails. Must be https on `yourwei.store`. Supports `{storeId}` and `{domain}`, e.g. `https://studio.yourwei.store/stores/{storeId}/domains`. |
| `YOURWEI_DOMAIN_TOKEN_SECRET` | required* | Same value as the edge and the studio (see domain-manager `edgeConfigFromEnv`). |
| `YOURWEI_INGRESS_IPV4` | required* | Comma-separated public edge IPv4 addresses. |
| `YOURWEI_CNAME_TARGET` | `cname.yourwei.store` | CNAME target for subdomains. |
| `CADDY_TLS_HOST` | the domain itself | Host the certificate check connects to. Set it to `127.0.0.1` when the worker runs on the Caddy box, so the check reads this Caddy's certificate rather than whatever public DNS points at. |
| `CADDY_TLS_PORT` | `443` | Port for that TLS handshake. |
| `NOTIFY_TRANSPORT` | `console` | `console` (dev only: prints emails), `resend` or `postmark`. `smtp` is refused because it is out of scope. |
| `NOTIFY_FROM` | required | From address, e.g. `Yourwei <notifications@yourwei.store>`. |
| `RESEND_API_KEY` | – | Required when `NOTIFY_TRANSPORT=resend`. |
| `POSTMARK_SERVER_TOKEN` | – | Required when `NOTIFY_TRANSPORT=postmark`. |
| `POSTMARK_MESSAGE_STREAM` | `outbound` | Postmark message stream. |
| `OPS_HOST` | `127.0.0.1` | Bind address for health and metrics. |
| `OPS_PORT` | `3024` | Port for health and metrics. |
| `OPS_METRICS_TOKEN` | unset | Bearer token for `/__metrics` (at least 16 characters). Unset disables the endpoint. |
| `OPS_DISABLED_JOBS` | empty | Comma list of `recheckDomains,renewCertificates,backupDatabase,drainNotifications` to skip. Disabling both domain jobs removes the need for the edge variables. |
| `OPS_SHUTDOWN_GRACE_MS` | `30000` | How long shutdown waits for in-flight runs. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. |

\* Only required while a domain job is enabled.

## Certificates with Caddy (`CaddyCertificateProvider`)

Caddy obtains and renews certificates itself through on-demand TLS, gated by `mayIssueCertificate`. Its admin API does not report per-host certificate expiry. The provider therefore works like this:

- **`inspect(domain)`** opens a TLS connection to `CADDY_TLS_HOST` (default: the domain) with SNI set to the domain. It reads `valid_from`, `valid_to`, the issuer and whether OCSP was stapled. It returns `null` unless the chain validates, the certificate matches the hostname and it has not expired. Caddy's self-signed fallback therefore counts as "no certificate".
- **`issue(domain)`** sends `HEAD https://<domain>/` and ignores TLS errors; the handshake is what makes Caddy start on-demand issuance. It then polls `inspect()` every 3 s for up to 90 s. Each polling handshake to `CADDY_TLS_HOST` also triggers issuance on that Caddy. If no valid certificate appears before the deadline, it throws, and the domain goes to `error` with the reason.

Because Caddy renews at about one third of the certificate's lifetime remaining, the stored `certificate.expiresAt` falls behind. The hourly job refreshes it once the stored value enters the 30-day window.

## Notifications

`@yourwei/notifications` writes every email to the `notification_outbox` table in the shared DB first, and the worker sends it later. Delivery is at least once:

- Rows are claimed with a lease. A worker that crashes mid-send leaves its row to be reclaimed after 5 minutes.
- The idempotency key is sent to Resend, which deduplicates on it for 24 hours.
- The same key enqueued again within 24 hours is ignored.
- Retries use exponential backoff starting at 1 minute. After 8 attempts, or right away on a 4xx other than 429, the row moves to `status='dead'` (the dead letter). `SqliteOutbox.requeueDead(id)` puts it back in the queue.

## systemd

```ini
# /etc/systemd/system/yourwei-ops.service
[Unit]
Description=Yourwei ops worker (domain checks, cert renewal, backups, notifications)
After=network-online.target caddy.service
Wants=network-online.target

[Service]
Type=simple
User=yourwei
Group=yourwei
WorkingDirectory=/srv/yourwei
EnvironmentFile=/etc/yourwei/ops.env
ExecStart=/usr/local/bin/bun apps/ops-worker/src/server.ts
Restart=always
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=45
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/srv/yourwei/data /var/backups/yourwei
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

Keep `TimeoutStopSec` above `OPS_SHUTDOWN_GRACE_MS` so a running backup can finish. Run exactly one worker per database. Overlapping runs within a single process are already prevented; two workers would still check every domain twice, although outbox leases and idempotency keys stop them from sending duplicate emails.
