# Zerocart

Open-source e-commerce framework that runs a whole store on Cloudflare's free plan (Workers, D1, Static Assets) with Stripe Checkout. Design: [DESIGN.md](DESIGN.md).

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/rfermontero/zerocart)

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

The checkout form is protected by Cloudflare Turnstile when `TURNSTILE_SECRET` is set. If it is unset, the checkout skips the server-side check (fine for local development). **Set both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET` in production**, otherwise bots can place orders that lock stock. Per-IP rate limiting is not implemented in v1.
