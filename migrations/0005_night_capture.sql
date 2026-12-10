-- Charge at opening: a card order placed outside the handling hours is authorized at checkout (manual capture)
-- and captured when the shop opens (`capture_at`). SQLite cannot alter a CHECK constraint, so `orders` is rebuilt;
-- its children are copied aside first, because dropping the parent would cascade their rows away.
CREATE TABLE orders_new (id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE,
                         stripe_session_id TEXT UNIQUE,                              -- NULL for manual payments
                         stripe_payment_intent TEXT,
                         status TEXT NOT NULL CHECK (status IN ('pending','awaiting_payment','awaiting_capture','paid','shipped','cancelled','refunded','needs_review')),
                         payment_method TEXT NOT NULL,                               -- 'stripe' | manual method id
                         stock_reserved INTEGER NOT NULL DEFAULT 0,                  -- 1 once stock has been decremented
                         email TEXT, customer_name TEXT, phone TEXT,
                         shipping TEXT,                                              -- JSON address snapshot
                         expires_at INTEGER,                                         -- auto-cancel time
                         subtotal_cents INTEGER NOT NULL, shipping_cents INTEGER NOT NULL DEFAULT 0,
                         total_cents INTEGER NOT NULL, currency TEXT NOT NULL, tracking TEXT,
                         after_hours INTEGER NOT NULL DEFAULT 0,
                         created_at INTEGER NOT NULL, paid_at INTEGER, shipped_at INTEGER,
                         public_token TEXT,                                          -- unguessable id for the confirmation page
                         surcharge_cents INTEGER NOT NULL DEFAULT 0,
                         capture_at INTEGER);                                        -- NULL = capture on completion

INSERT INTO orders_new (id, number, stripe_session_id, stripe_payment_intent, status, payment_method, stock_reserved,
  email, customer_name, phone, shipping, expires_at, subtotal_cents, shipping_cents, total_cents, currency, tracking,
  after_hours, created_at, paid_at, shipped_at, public_token, surcharge_cents, capture_at)
SELECT id, number, stripe_session_id, stripe_payment_intent, status, payment_method, stock_reserved,
  email, customer_name, phone, shipping, expires_at, subtotal_cents, shipping_cents, total_cents, currency, tracking,
  after_hours, created_at, paid_at, shipped_at, public_token, surcharge_cents, NULL
FROM orders;

CREATE TABLE order_items_bak AS SELECT * FROM order_items;
CREATE TABLE invoices_bak AS SELECT * FROM invoices;
CREATE TABLE action_runs_bak AS SELECT * FROM action_runs;

DROP TABLE order_items;
DROP TABLE invoices;
DROP TABLE action_runs;
DROP TABLE orders;
ALTER TABLE orders_new RENAME TO orders;
CREATE UNIQUE INDEX orders_public_token ON orders (public_token);

CREATE TABLE order_items (order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
                          variant_id INTEGER REFERENCES variants(id) ON DELETE SET NULL,
                          name TEXT NOT NULL, options TEXT NOT NULL,                 -- snapshots
                          unit_price_cents INTEGER NOT NULL, vat_rate_bp INTEGER NOT NULL,
                          quantity INTEGER NOT NULL CHECK (quantity > 0));
CREATE TABLE invoices   (id INTEGER PRIMARY KEY, series TEXT NOT NULL, number INTEGER NOT NULL,
                         order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),
                         issued_at INTEGER NOT NULL, data TEXT NOT NULL,             -- immutable JSON snapshot
                         UNIQUE (series, number));
CREATE TABLE action_runs (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
                          rule_id INTEGER REFERENCES order_rules(id) ON DELETE SET NULL, event TEXT NOT NULL,
                          status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','retrying')),
                          attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
                          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
                          kind TEXT NOT NULL DEFAULT 'rule');

INSERT INTO order_items (order_id, variant_id, name, options, unit_price_cents, vat_rate_bp, quantity)
SELECT order_id, variant_id, name, options, unit_price_cents, vat_rate_bp, quantity FROM order_items_bak;
INSERT INTO invoices (id, series, number, order_id, issued_at, data)
SELECT id, series, number, order_id, issued_at, data FROM invoices_bak;
INSERT INTO action_runs (id, order_id, rule_id, event, status, attempts, last_error, created_at, updated_at, kind)
SELECT id, order_id, rule_id, event, status, attempts, last_error, created_at, updated_at, kind FROM action_runs_bak;

DROP TABLE order_items_bak;
DROP TABLE invoices_bak;
DROP TABLE action_runs_bak;
