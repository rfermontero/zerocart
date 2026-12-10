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
| Turnstile | free | Bot protection on the own checkout form |
| Cron Triggers | free (10 ms CPU per run) | Daily expiry of unpaid manual orders |
| Queues | 10k ops/day (~3 per message), 24 h retention, `delaySeconds` | Retries and delayed order actions |
| Email (`send_email`) | free, **verified destination addresses only**, sender domain must be on Cloudflare | Merchant notifications; customer email needs Resend (3k/month, 100/day) or Workers Paid |

## Decisions

- **One install = one store.** One Worker + one D1 database. No multi-tenancy.
- **Payments:** two families the store can enable independently (Stripe only, manual only, or both;
  the customer picks one in the checkout).
  - **Stripe Checkout (hosted).** Worker creates the session with `price_data` built from D1
    (server-side price + stock check) and inline `shipping_rate_data`, and verifies the webhook
    signature (SubtleCrypto). PCI SAQ A.
  - **Manual methods** (bank transfer, Bizum, cash on delivery, pick-up…): list defined in the admin,
    each with a name, Markdown instructions with variables (`{{ order.number }}`, `{{ order.total }}`)
    and an optional surcharge. The order is created as `awaiting_payment` and **reserves stock**; the
    customer sees the instructions on the confirmation page (and by email if a customer email transport
    is configured); the event `order.awaiting_payment` notifies the manager through the order rules.
    The manager clicks **"Mark as paid"** → invoice issued → `order.paid`. Unpaid orders auto-cancel
    after N days (default 3) via a daily Cron Trigger, releasing stock.
- **Own checkout form** (before Stripe or for manual payment): name, email, phone, address, payment
  method, terms acceptance and the age checkbox when needed. Protected by **Cloudflare Turnstile**
  plus per-IP rate limiting, so bots cannot create fake orders that lock stock. With Stripe the form
  only asks for the payment method and Stripe collects the address.
- **Shipping rates live in Zerocart** (by zone and weight or order value, free shipping over X), used by
  both payment families; passed to Stripe inline.
- **Catalog lives in D1**, managed from the built-in admin. Stripe holds no catalog.
- **Rendering: static + rebuild on publish.** Admin "Publish" calls the Workers Builds **Deploy Hook**;
  the build reads D1, renders Liquid, exports images and deploys static assets. No API token with
  script-edit rights lives in the Worker.
- **Client JS:** zero by default plus one small framework script (~5 KB). The cart is **headless**:
  `zc.cart.add(id, qty)`, `zc.cart.items`, `zc.checkout()`, and events with context such as
  `zc:cart-change` and `zc:cart-add` `{ product, qty, sourceElement }` so themes can animate. The cart
  lives in `localStorage`; live stock comes from cacheable `GET /api/stock` on product and cart pages
  only. A simple default cart UI ships and any theme can replace it; it respects `prefers-reduced-motion`.
- **Themes:** a folder of Liquid templates + CSS + JS + assets + `theme.json`. Merchants customise
  through the admin; they never upload code.
  - **Settings schema** (logo, colours, fonts, texts, banners) rendered as an admin form. Colour, font and
    spacing settings reach CSS as **custom properties** (`--zc-color-gold`…).
  - **Home = ordered list of sections** (hero, product grid, about…), each with its own settings and,
    where relevant, the products it shows. Every product also gets its own page for SEO.
  - **Custom product fields** declared in `theme.json` (text, colour, image, select…), stored in
    `products.custom` and validated against the schema. Merchant-uploaded SVG is sanitised or not
    allowed; decorative SVG art lives in the theme and is picked from a select.
  - **Full CSS/JS freedom for the theme author**, as long as it comes from the repo: modules, inline
    `<script>`, npm libraries (GSAP, Motion…). The build bundles `theme/assets/` with **esbuild**
    (ES modules, CSS `@import`, minification, hashed file names, 1-year immutable caching) and
    inlines SVG with `{% svg 'name' %}`.
  - **CSP on every page:** the build hashes each inline script and writes a per-page
    `script-src 'self' 'sha256-…'` in the assets `_headers` file; `style-src` allows `'unsafe-inline'`.
    No script that is not in the repo can run, including one smuggled through admin content.
  - **Fonts are self-hosted** from theme assets (no Google Fonts requests: GDPR, CSP).
  - **Performance budget:** the build warns (never fails) when a page exceeds a configurable size,
    e.g. 200 KB JS / 1 MB total.
  - **Tooling:** `npx zerocart dev` (local D1, hot reload of Liquid/CSS/JS, sample data) and
    `npx zerocart new-theme`.
- **Images:** the admin's browser generates WebP in 2–3 widths (for `srcset`); no Cloudflare Images.
  Storage is pluggable behind one `put/get/list` interface: **R2 by default** when the account has it
  enabled (also keeps the original, to regenerate sizes if the theme changes), **D1 BLOBs** as the
  no-card fallback (~1 MB per file, ~1–2k photos; published sizes only). One-click D1 → R2 migration.
  Serving: copied into static assets on every build (dedup by hash, so only new files upload; works on
  `workers.dev`; 20k files/deploy). Optional: serve straight from R2 on a custom domain for catalogs
  over ~15k images. Never served through the Worker.
- **Customers:** guest checkout only in v1. Stripe collects email + shipping address.
- **Bundles:** a product of kind `bundle` with a fixed price and components (`variant × qty`).
  Availability = min of what the components allow and of the bundle's own optional stock (e.g. gift
  boxes); selling it decrements every component. Orders and invoices show it as one line with the
  bundle's VAT rate, components listed as information.
- **Age-restricted products:** optional `min_age` per product. It adds a configurable notice on the
  product page and cart, and, only when the cart contains one, Stripe's required terms checkbox
  (`consent_collection.terms_of_service`; text in `payments.stripe.age_consent_text`, Spanish by default). The Stripe Dashboard needs the terms of sale URL (Settings → Public details) before the checkbox appears reworded as "I am over 18 and accept the terms". A store
  setting adds an **age gate on entry** (remembered in `localStorage`) and the footer notice
  `{{ store.age_notice }}`. Checkout is never blocked by time of day.
- **Order handling hours:** optional window (e.g. 08:00–22:00 Europe/Madrid). Orders placed outside it
  are flagged `after_hours`, the cart and confirmation say when they will be prepared, and chosen order
  rules are delayed until opening (Queues `delaySeconds`).
- **Charge at opening:** outside the handling hours a card order is **authorized** at checkout and
  **captured** when the shop opens, so a distance sale that may not be made at night is not charged at
  night (Madrid Ley 5/2002 art. 30.4 for alcohol). The Checkout Session is created with
  `payment_intent_data.capture_method = "manual"` and the order records `capture_at` (the next opening,
  computed in the store timezone and DST-safe). The order then waits in `awaiting_capture` with its stock
  reserved and without invoice; the cron captures it once the shop is open, marks it `paid` and issues the
  invoice in the same `batch()` — exactly as a manual "mark as paid" does — and only then emits
  `order.paid`. An authorization Stripe refuses for good (expired card hold, dead intent) releases the stock
  through the cancel path and leaves the order in `needs_review`, while an outage is retried on the next
  run. The admin shows "Cobro programado" with the capture time and can charge immediately.
- **Customer emails:** one branded message per order status (awaiting payment, paid, needs review,
  shipped, cancelled, refunded), enabled and edited in the admin under **Emails**: Markdown with
  variables, a preview that renders the real message in a sandboxed frame, and a test send to the
  admin. The theme's `theme.json` `email` block and the admin's overrides resolve into one brand
  (logo, colours, fonts, radius, header, footer), so a store looks the same in the inbox as on the
  site. Rendered by the Worker, queued as `action_runs` of kind `customer_email` and sent through
  **Resend** (free: 100/day, 3,000/month) because the free `send_email` binding only reaches verified
  destinations; missing configuration (`RESEND_API_KEY`, `email.from`, `store.url`) fails at once
  instead of retrying. Legacy `customer_email` order rules keep working, new ones are refused.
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
  its theme, config and extensions.

- **Stripe configuration in the admin ("Payments"):** test and live keys with a mode switch, "test
  connection", enable/disable, allowed shipping countries, collect phone, promo codes on/off,
  statement descriptor. Checkout branding and payment-method choice stay in the Stripe dashboard
  (linked from the admin). Keys are stored **encrypted in D1** (AES-GCM) under a master key
  `ZC_SECRET_KEY` generated at install as a Worker secret; the admin only ever shows `sk_live_…4f2a`.
  A restricted key is recommended. On saving the keys the Worker creates its own Stripe webhook
  endpoint and stores the `whsec_` encrypted the same way. No manual webhook setup.
- **Order automation:** rules configured in the admin: **event** (`order.awaiting_payment`, `order.paid`, `order.needs_review`,
  `order.shipped`, `order.cancelled`, `order.refunded`) → **actions**:
  - email to one or more recipient addresses (e.g. an orders inbox) with the summary and an admin link;
  - HMAC-signed **webhook** to any URL (ERP, n8n, Zapier, Sheets…);
  - email to the customer (e.g. "shipped" with tracking).
  Actions run through **Queues with retries**; every run is logged and visible in the order (sent /
  failed / retrying). A failed notification never affects the order. The order page also has manual
  buttons: mark shipped + tracking, cancel, refund via Stripe, resend notification. The customer still
  gets the Stripe receipt.
- **Email transports:** merchant notifications via Cloudflare `send_email` (free; verified addresses;
  needs the store domain on Cloudflare). Customer emails via Resend or a compatible HTTP API (optional;
  without it the admin offers "copy email"). A `workers.dev`-only store uses Resend or the webhook.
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
- **Store-specific code (v1):** theme, custom Liquid sections, custom static pages and config.
  Extension point: the store repo may register **custom order actions in TypeScript**
  (`actions/*.ts`), compiled with the Worker and offered in the rules editor. Only developers, only
  from the repo; nothing executable is ever uploaded through the admin.

## Data model (D1 / SQLite) — draft

Money is integer minor units (cents); VAT rates are basis points (`2100` = 21 %).

```sql
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);           -- JSON: store info, theme settings, routes, menus, image driver,
                                                                              -- shipping rates, payment methods, invoice series; secrets AES-GCM encrypted
CREATE TABLE admins   (email TEXT PRIMARY KEY, created_at INTEGER NOT NULL);  -- allowlist
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL REFERENCES admins(email) ON DELETE CASCADE,
                       created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL); -- SHA-256 of the cookie token

CREATE TABLE categories (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
                         description TEXT, parent_id INTEGER REFERENCES categories(id), position INTEGER NOT NULL DEFAULT 0,
                         seo_title TEXT, seo_description TEXT);
CREATE TABLE products   (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT,
                         status TEXT NOT NULL CHECK (status IN ('draft','active','archived')),
                         kind TEXT NOT NULL DEFAULT 'simple' CHECK (kind IN ('simple','bundle')),
                         vat_rate_bp INTEGER NOT NULL, min_age INTEGER,               -- NULL = unrestricted
                         custom TEXT NOT NULL DEFAULT '{}',                           -- theme-defined fields (JSON)
                         seo_title TEXT, seo_description TEXT,
                         created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE product_categories (product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                                 category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
                                 PRIMARY KEY (product_id, category_id));
CREATE TABLE variants   (id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                         sku TEXT UNIQUE, options TEXT NOT NULL DEFAULT '{}',        -- JSON, e.g. {"size":"M","colour":"red"}
                         price_cents INTEGER NOT NULL CHECK (price_cents >= 0),     -- VAT included
                         stock INTEGER CHECK (stock IS NULL OR stock >= 0),         -- NULL = untracked
                         position INTEGER NOT NULL DEFAULT 0);
CREATE TABLE bundle_items (bundle_variant_id INTEGER NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
                           component_variant_id INTEGER NOT NULL REFERENCES variants(id) ON DELETE RESTRICT,
                           quantity INTEGER NOT NULL CHECK (quantity > 0),
                           PRIMARY KEY (bundle_variant_id, component_variant_id));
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
                         stripe_session_id TEXT UNIQUE,                               -- NULL for manual payments
                         stripe_payment_intent TEXT,
                         status TEXT NOT NULL CHECK (status IN ('pending','awaiting_payment','paid','shipped','cancelled','refunded','needs_review')),
                         payment_method TEXT NOT NULL,                               -- 'stripe' | manual method id
                         stock_reserved INTEGER NOT NULL DEFAULT 0,                  -- 1 once stock has been decremented
                         email TEXT, customer_name TEXT, phone TEXT,
                         shipping TEXT,                                              -- JSON address snapshot (own form or Stripe)
                         expires_at INTEGER,                                         -- manual orders: auto-cancel time
                         subtotal_cents INTEGER NOT NULL, shipping_cents INTEGER NOT NULL DEFAULT 0,
                         total_cents INTEGER NOT NULL, currency TEXT NOT NULL, tracking TEXT,
                         after_hours INTEGER NOT NULL DEFAULT 0,
                         public_token TEXT UNIQUE,                                   -- unguessable id for the customer confirmation page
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

CREATE TABLE order_rules (id INTEGER PRIMARY KEY, event TEXT NOT NULL, action TEXT NOT NULL, -- 'email' | 'webhook' | 'customer_email' | custom
                          config TEXT NOT NULL DEFAULT '{}', respect_hours INTEGER NOT NULL DEFAULT 0,
                          enabled INTEGER NOT NULL DEFAULT 1);
CREATE TABLE action_runs (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
                          rule_id INTEGER REFERENCES order_rules(id) ON DELETE SET NULL, event TEXT NOT NULL,
                          status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','retrying')),
                          attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
                          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
```

Order flow: `POST /api/checkout` (Turnstile-verified) re-reads prices/stock from D1. **Manual method:**
inserts an `awaiting_payment` order, decrements stock at once (`stock_reserved = 1`) and returns the
instructions; "Mark as paid" issues the invoice; expiry or cancel restores stock. **Stripe:** inserts a `pending` order, reserves stock at once (`stock_reserved = 1`, like manual) with a 30 min expiry, and creates the Checkout Session; if Stripe fails the order is cancelled and stock restored. The `checkout.session.completed` webhook (signature verified, deduplicated via `stripe_events`) moves it to `paid` and stores the final amount, promotion codes included. `checkout.session.expired` cancels it and releases stock. A payment that arrives for an order already cancelled becomes `needs_review` for a manual refund. Paid orders get the next invoice number in the same `batch()`. Refunds are full only: a partial refund made in the Stripe Dashboard is ignored, and a refund (from the admin or Stripe) never restores stock, because the goods were sold.

Outside the handling hours the Stripe flow splits into two steps (**charge at opening**, below): the session
is created with `capture_method: manual` and the order keeps `capture_at`; `checkout.session.completed`
with `payment_status: unpaid` moves it to `awaiting_capture` — stock still reserved, no invoice, no
`order.paid` — and the cron captures it at opening, which runs the same paid transition and invoice batch.
A capture that Stripe reports as already done counts as paid; a refusal from Stripe cancels the order
(stock restored once) and leaves it in `needs_review`.

## Redirects and URLs (M7)

- A slug change of a live page, product or category writes a 301 from the old URL. Redirects that pointed at the old URL follow the move, so no chain or loop forms.
- A URL that goes live again drops the automatic redirect there. A manual redirect at that URL refuses the move.
- Manual redirects cannot start at a live URL or be a self-loop.
- Changing a route pattern (`store.routes`) does **not** create 301s for existing pages, products or categories. Out of scope for v1: the admin must recreate them as manual redirects. A route may not take the URL of an existing page.

## Open questions

- Verify that `send_email` works with Email Routing enabled only on a subdomain.
- Email Routing on a domain that already has another mail provider's MX: document using a subdomain
  (e.g. `orders.example.com`) for the sender so existing mail keeps working.
