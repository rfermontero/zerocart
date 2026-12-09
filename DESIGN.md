# Zerocart — Design

Open-source e-commerce framework that runs a whole store on Cloudflare's **free plan**
(Workers + D1 + Static Assets) with **Stripe Checkout**. Status: design agreed, not implemented.

## Goals (in priority order)

1. **Security** — minimal attack surface; no card data, no customer passwords, no executable merchant code.
2. **Easy install** — one "Deploy to Cloudflare" click; no credit card needed on Cloudflare.
3. **Lowest consumption** — visitors hit static assets (free, unlimited); the Worker only runs for cart/checkout/admin.
4. **Designable storefront** — themes written in Liquid, customised by the merchant from the admin.

Audience: developers first; non-technical merchants as the final operator.

## Free-plan constraints (verified 2026-12-09)

| Resource | Free limit | Consequence |
|---|---|---|
| Workers | 100k req/day, **10 ms CPU/request**, 50 subrequests | No SSR per visit; no password hashing |
| Static Assets | free & unlimited requests, 20k files, 25 MiB/file | All storefront HTML + images are assets |
| D1 | 500 MB/DB, 5M rows read/day, 100k written/day, 50 queries/invocation | Source of truth incl. image blobs |
| Workers Builds | 3,000 build min/month, Deploy Hooks | "Publish" = trigger a build |
| R2 / Access | need a card on file | Not used in v1 |

## Decisions

- **One install = one store.** One Worker + one D1 database. No multi-tenancy.
- **Payments: Stripe Checkout (hosted).** Worker creates the session with `price_data` built from D1
  (server-side price + stock check) and verifies the webhook signature (SubtleCrypto). PCI SAQ A.
- **Catalog lives in D1**, managed from the built-in admin. Stripe holds no catalog.
- **Rendering: static + rebuild on publish.** Admin "Publish" calls the Workers Builds **Deploy Hook**;
  the build reads D1, renders Liquid, exports images and deploys static assets. No API token with
  script-edit rights lives in the Worker.
- **Client JS:** zero by default plus one small framework script (~5 KB): cart in `localStorage`,
  "buy" button, live stock via cacheable `GET /api/stock` on product and cart pages only.
- **Themes:** a folder of Liquid templates + CSS + assets + `theme.json` settings schema
  (logo, colours, fonts, texts, banners, home section order) rendered as a form in the admin.
  Merchants customise; they never upload code.
- **Images:** resized and converted to WebP in the admin's browser, stored as BLOBs in D1
  (~1 MB max each), emitted as static assets at build time. R2 is a later option for big catalogs.
- **Customers:** guest checkout only in v1. Stripe collects email + shipping address.
- **v1 features:** categories, variants (size/colour), simple stock, cart, checkout, orders
  (paid → shipped), shipping rates configured in Stripe, Stripe promo codes, Stripe emails.
  Out: reviews, advanced search, i18n of the storefront, own coupons.
- **Tax:** prices include VAT; per-product rate (e.g. 21/10/4 %); currency configurable (default EUR).
  No Stripe Tax.
- **Invoices:** own simplified invoices (sequential numbering in D1, printable HTML). No Stripe Invoicing fees.
- **Admin auth:** own OIDC in the Worker — Authorization Code + PKCE, `state`/`nonce`, `id_token`
  verified with WebCrypto, **email allowlist**, `HttpOnly; Secure; SameSite=Strict` session cookie
  backed by D1 (revocable). Google on by default; Apple optional (needs paid Apple Developer account).
  Single `admin` role in v1. Cloudflare Access documented as an alternative.
- **Stack:** TypeScript, minimal dependencies (Hono or tiny router, LiquidJS, official `stripe` SDK). MIT.
- **Distribution:** `zerocart` (this repo, public, npm package) + one private repo per store containing
  its theme, config and extensions (first one: `grupojocar-store`).

## Open questions

- Stripe secrets & webhook setup for non-technical merchants.
- Merchant order notifications and transactional emails (shipping notice).
- Admin UI technology and language(s).
- Data model and migrations.
- Extension points for store-specific code.
