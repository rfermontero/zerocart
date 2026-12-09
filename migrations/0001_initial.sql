-- Zerocart initial schema. Money is integer minor units (cents); VAT rates are basis points (2100 = 21 %).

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
