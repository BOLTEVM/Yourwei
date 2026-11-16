# Running Yourwei locally

Each app runs with a local dev environment from `env.ts`. Secrets are random,
generated once into `data/dev/dev-secrets.json` (the `data/` folder is git-ignored).
Values you export in your shell override them.

| App | Command | URL |
|---|---|---|
| Storefront edge | `bun scripts/dev/run.ts edge` | http://shop.localhost:3120 (demo store, seeded on start) |
| Builder Studio | `bun scripts/dev/run.ts studio` | http://localhost:3121 |
| Operator console | `bun scripts/dev/run.ts admin` | http://localhost:3122 |
| Media CDN | `bun scripts/dev/run.ts cdn` | http://localhost:3123/templates/... |
| Ops worker | `bun scripts/dev/run.ts ops` | http://localhost:3124/__healthz |

The Claude desktop launch configs `yourwei-edge`, `yourwei-studio`, `yourwei-admin`,
`yourwei-cdn` and `yourwei-ops` run the same commands.

## Notes

- **Demo store.** `scripts/dev/seed.ts` publishes "Kiln & Co (dev)" through the real
  publish gate and maps `shop.localhost` to it. That domain record is dev-only, because
  `.localhost` can never pass DNS verification. Re-run with `--force` to publish a new version.
- **Payments are off locally.** Both rails are disabled until you configure them, so the
  store says "Not taking orders yet". For card checkout in Stripe *test* mode:
  1. Export `STRIPE_SECRET_KEY=sk_test_...`.
  2. Run `stripe listen --forward-to http://shop.localhost:3120/api/commerce/webhooks/stripe`.
  3. Export the `STRIPE_WEBHOOK_SECRET` it prints.
  4. Run `DEV_ENABLE_FIAT=1 bun scripts/dev/seed.ts --force`, then restart the edge.
- **Studio and admin need a browser wallet** (e.g. MetaMask) in your own browser.
  `http://localhost` counts as a secure context, so the `__Host-` session cookie works
  without TLS.
- **Email onboarding (Privy).** Put `PRIVY_APP_ID` and `PRIVY_APP_SECRET` in
  `data/dev/privy.env` (KEY=value lines) and the studio shows "Continue with email".
  In the Privy dashboard, add every studio origin (e.g. `http://localhost:3121`,
  `https://studio.yourwei.store`) to the allowed domains before going live.
- **Admin access.** Export `YOURWEI_ADMIN_ADDRESSES=<your wallet address>` before starting
  the admin app. Otherwise only the default anvil account #0 is allowed.
- **Ops worker.** DNS re-checks and certificate renewal are disabled locally, because they
  need real domains. Backups go to `data/dev/backups`, and emails print to the console.
- **Reset.** Stop the servers and delete `data/dev/` to start fresh.
