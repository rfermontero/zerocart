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
| R2 | 10 GB, 1M writes + 10M reads/month, free egress; **needs a card on file** | Default image store when enabled; D1 fallback |
| Access | needs a card; path rules need a custom domain | Not used; own OIDC instead |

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
- **Images:** the admin's browser generates WebP in 2–3 widths (for `srcset`); no Cloudflare Images.
  Storage is pluggable behind one `put/get/list` interface: **R2 by default** when the account has it
  enabled (also keeps the original, to regenerate sizes if the theme changes), **D1 BLOBs** as the
  no-card fallback (~1 MB per file, ~1–2k photos; published sizes only). One-click D1 → R2 migration.
  Serving: copied into static assets on every build (dedup by hash, so only new files upload; works on
  `workers.dev`; 20k files/deploy). Optional: serve straight from R2 on a custom domain for catalogs
  over ~15k images. Never served through the Worker.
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

- **Stripe setup:** the Deploy button prompts for `STRIPE_SECRET_KEY` (a restricted key is recommended).
  On first admin login the Worker creates its own Stripe webhook endpoint and stores the `whsec_`
  in D1 (a Worker cannot write its own secrets at runtime). No manual Stripe dashboard setup.
- **Emails:** customer gets the Stripe receipt; merchant gets Stripe's payment notification.
  "Order shipped" email is optional through a configurable provider (e.g. Resend); without one,
  the admin offers a "copy email" button with the tracking number.
- **Admin UI:** lightweight Preact SPA served as static assets, talking to the Worker JSON API.
  Spanish and English from day one.
- **Content pages** (privacy, terms, about…): created by the merchant in the admin (D1 `pages`,
  draft/published) and rendered statically on publish; developers can also ship `pages/*.liquid` in the
  store repo. Content is **Markdown** with a toolbar editor, sanitised at build (no raw HTML/scripts).
  Each page uses `page.liquid` or a theme-provided alternative (`page.<name>.liquid`) picked in the admin.
- **Menus:** header/footer menus edited in the admin (links to pages, categories or URLs), stored in
  `settings`, exposed to themes as `menus.<handle>`.
- **Legal templates:** install seeds **draft** Legal notice (LSSI), Privacy (GDPR), Cookies, Terms of sale
  and Returns (14-day withdrawal) filled from store settings, flagged "have a professional review this".
  Shipped as an `es` locale pack.
- **Cookies:** the framework sets no tracking cookies (cart in `localStorage`, admin session cookie is
  strictly necessary), so **no banner by default**; an optional consent component for themes that add analytics.
- **SEO:** meta title/description and canonical URL for pages, products and categories; build emits
  `sitemap.xml` and `robots.txt`.
- **Routes:** English defaults, every storefront route customisable in the admin settings:

  | Route | Default |
  |---|---|
  | product | `/products/:slug` |
  | category | `/categories/:slug` |
  | page | `/:slug` |
  | cart | `/cart` |
  | checkout success / cancel | `/checkout/success`, `/checkout/cancel` |
  | all products | `/products` |

  `/api/*`, `/admin/*` and `/_zc/*` (framework assets) are fixed and reserved; the admin rejects routes or
  slugs that collide with them or with each other. Changing a route or a slug records the old URL and the
  build emits **301s** in the assets `_redirects` file (plus merchant-defined redirects).
- **Store-specific code (v1):** theme, custom Liquid sections, custom static pages and config only.
  No code plugins in the Worker yet.

## Data model (D1 / SQLite) — draft

Money is integer minor units (cents); VAT rates are basis points (`2100` = 21 %).

```sql
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);           -- JSON: store info, theme settings, routes, menus, image driver, webhook secret, invoice series
CREATE TABLE admins   (email TEXT PRIMARY KEY, created_at INTEGER NOT NULL);  -- allowlist
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL REFERENCES admins(email) ON DELETE CASCADE,
                       created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL); -- SHA-256 of the cookie token

CREATE TABLE categories (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
                         description TEXT, parent_id INTEGER REFERENCES categories(id), position INTEGER NOT NULL DEFAULT 0,
                         seo_title TEXT, seo_description TEXT);
CREATE TABLE products   (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT,
                         status TEXT NOT NULL CHECK (status IN ('draft','active','archived')),
                         vat_rate_bp INTEGER NOT NULL, seo_title TEXT, seo_description TEXT,
                         created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE product_categories (product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                                 category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
                                 PRIMARY KEY (product_id, category_id));
CREATE TABLE variants   (id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                         sku TEXT UNIQUE, options TEXT NOT NULL DEFAULT '{}',        -- JSON, e.g. {"size":"M","colour":"red"}
                         price_cents INTEGER NOT NULL CHECK (price_cents >= 0),     -- VAT included
                         stock INTEGER CHECK (stock IS NULL OR stock >= 0),         -- NULL = untracked
                         position INTEGER NOT NULL DEFAULT 0);
CREATE TABLE images     (id INTEGER PRIMARY KEY, product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,
                         variant_id INTEGER REFERENCES variants(id) ON DELETE SET NULL,
                         alt TEXT, position INTEGER NOT NULL DEFAULT 0);
CREATE TABLE image_files (image_id INTEGER NOT NULL REFERENCES images(id) ON DELETE CASCADE,
                          kind TEXT NOT NULL,                                         -- 'original' | 'w480' | 'w960' | 'w1600'
                          mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
                          sha256 TEXT NOT NULL,
                          bytes BLOB,                                                 -- D1 driver only; R2 key = images/<image_id>/<kind>
                          PRIMARY KEY (image_id, kind));

CREATE TABLE pages      (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
                         body_md TEXT NOT NULL DEFAULT '', template TEXT,           -- NULL = page.liquid
                         status TEXT NOT NULL CHECK (status IN ('draft','published')),
                         seo_title TEXT, seo_description TEXT, updated_at INTEGER NOT NULL);
CREATE TABLE redirects  (from_path TEXT PRIMARY KEY, to_path TEXT NOT NULL,
                         source TEXT NOT NULL CHECK (source IN ('auto','manual')), created_at INTEGER NOT NULL);

CREATE TABLE orders     (id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE,
                         stripe_session_id TEXT NOT NULL UNIQUE, stripe_payment_intent TEXT,
                         status TEXT NOT NULL CHECK (status IN ('pending','paid','shipped','cancelled','refunded','needs_review')),
                         email TEXT, shipping TEXT,                                  -- JSON snapshot from Stripe
                         subtotal_cents INTEGER NOT NULL, shipping_cents INTEGER NOT NULL DEFAULT 0,
                         total_cents INTEGER NOT NULL, currency TEXT NOT NULL, tracking TEXT,
                         created_at INTEGER NOT NULL, paid_at INTEGER, shipped_at INTEGER);
CREATE TABLE order_items (order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
                          variant_id INTEGER REFERENCES variants(id) ON DELETE SET NULL,
                          name TEXT NOT NULL, options TEXT NOT NULL,                 -- snapshots
                          unit_price_cents INTEGER NOT NULL, vat_rate_bp INTEGER NOT NULL,
                          quantity INTEGER NOT NULL CHECK (quantity > 0));
CREATE TABLE invoices   (id INTEGER PRIMARY KEY, series TEXT NOT NULL, number INTEGER NOT NULL,
                         order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),
                         issued_at INTEGER NOT NULL, data TEXT NOT NULL,             -- immutable JSON snapshot
                         UNIQUE (series, number));
CREATE TABLE stripe_events (id TEXT PRIMARY KEY, received_at INTEGER NOT NULL);     -- webhook idempotency
```

Order flow: `POST /api/checkout` re-reads prices/stock from D1, inserts a `pending` order and creates
the Checkout Session (30 min expiry). The `checkout.session.completed` webhook (signature verified,
deduplicated via `stripe_events`) decrements stock with `UPDATE ... SET stock = stock - ? WHERE stock >= ?`;
if any line cannot be fulfilled the order becomes `needs_review` for a manual refund. Otherwise it
becomes `paid` and gets the next invoice number in the same `batch()`.

## Open questions

- Storefront design for Grupo Jocar (pending from the owner) → theme structure and section list.
