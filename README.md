# Zerocart

Open-source e-commerce framework that runs a whole store on Cloudflare's free plan (Workers, D1, Static Assets) with Stripe Checkout. Design: [DESIGN.md](DESIGN.md).

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/rfermontero/zerocart)

## Getting started

Build a store on Zerocart: the framework is a dependency of your store repo, and the storefront is built from a theme you own.

1. **Create the store repo** with `examples/store/` as a template: `package.json` depends on `"zerocart": "git+https://github.com/rfermontero/zerocart.git"` (https, so CI needs no SSH key), and `wrangler.jsonc` copies the framework's `rules` (the Worker imports `.md` templates) and points the Worker at `node_modules/zerocart`, the migrations at `node_modules/zerocart/migrations`, and the assets at `dist/site` (with `run_worker_first: ["/api/*"]` and `not_found_handling: "404-page"`).
2. **Create your theme**: `npx zerocart new-theme theme` copies the default theme into `./theme`. Edit it, then:
   ```sh
   npm install
   cp .dev.vars.example .dev.vars   # fill in the secrets
   npm run seed                     # optional: sample products into the local D1
   npm run dev                      # zerocart dev: wrangler dev + rebuild on theme changes
   ```
   `zerocart dev` applies the local migrations, creates `BUILD_TOKEN` in `.dev.vars` when it is missing, and rebuilds `dist/site` into `http://localhost:8787` when the theme changes. `wrangler dev` serves `dist/site` from disk: reload the browser, and restart `npm run dev` if it does not pick up new files.
3. **Workers Builds** (Cloudflare dashboard, connected to the store repo): build command
   ```sh
   npx zerocart build --theme ./theme --out dist/site --source $ZC_SOURCE_URL
   ```
   Deploy command: `npx wrangler deploy && npx wrangler d1 migrations apply DB --remote`. Only for the very first deploy, add `--allow-empty-source` to the build command: the store has no catalog yet, so the build writes an empty one with a warning. Remove the flag once that deploy is live, so a broken store fails the build instead of publishing an empty catalog. A missing `BUILD_TOKEN` in the Worker fails the build too.
4. **Secrets**: the Worker needs `ZC_SECRET_KEY` (`openssl rand -base64 32`), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `ADMIN_EMAILS`; `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET` protect checkout. `BUILD_TOKEN` must be the same value in the Worker and in Workers Builds, which also needs `ZC_SOURCE_URL` (your store's public URL). Optional: `RESEND_API_KEY`, `DEPLOY_HOOK_URL`. Full list in `.dev.vars.example`.
5. **Deploy Hook**: in Workers Builds, create a deploy hook for the store repo and set its URL as `DEPLOY_HOOK_URL`; the admin's Publish button calls it to rebuild the storefront.
6. **Google OAuth**: add `https://<your-store>/api/auth/callback/google` as an authorised redirect URI of the OAuth client, and sign in with an address from `ADMIN_EMAILS`.

## Local development

```sh
npm ci
cp .dev.vars.example .dev.vars   # fill in the values
npm run dev                      # wrangler dev
npm run typecheck
npm test
npm run build:admin
```

Migrations are applied locally with `npx wrangler d1 migrations apply DB --local`. `npm run deploy` deploys the Worker and then applies migrations to the remote database.

`ADMIN_EMAILS` seeds the admins table on first login (implemented in M2): only those emails can sign in to the admin.

## Checkout bot protection

The checkout form is protected by Cloudflare Turnstile. `POST /api/checkout` **fails closed**: without `TURNSTILE_SECRET` it returns 503, and a failed or timed-out siteverify returns 403. Set `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET` in production. For local development only, `ZC_INSECURE_SKIP_TURNSTILE=1` skips the check; never set it in production. Per-IP rate limiting is not implemented in v1.

## Charge at opening

When the store sets handling hours (Settings → Store), card orders placed outside that window are **authorized at checkout and captured when the shop opens**, so a night order is not charged at night. Stripe's Checkout Session is created with `capture_method: manual`, the order waits in `awaiting_capture` with its stock reserved, and the cron trigger (`scheduled`) captures it once the shop is open and the recorded `capture_at` has passed: at most 5 per run, paid transition and invoice in the same `batch()`, staying inside the 50 queries per invocation of the free plan. The admin shows "Cobro programado" with the capture time in the store timezone and a **Capture now** button (`POST /api/orders/:id/capture-now`). An authorization Stripe refuses for good releases the stock and leaves the order in `needs_review`; an outage is retried on the next run.
