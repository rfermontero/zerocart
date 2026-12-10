import { env } from "cloudflare:test";
import { expect, it } from "vitest";

it("applies the initial migration and creates every table", async () => {
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT GLOB '_cf_*' AND name <> 'd1_migrations' ORDER BY name",
  ).all<{ name: string }>();
  expect(results.map((r) => r.name)).toEqual([
    "action_runs", "admins", "bundle_items", "categories", "image_files", "images",
    "invoices", "order_items", "order_rules", "orders", "pages", "product_categories",
    "products", "redirects", "sessions", "settings", "stripe_events", "variants",
  ]);
});

async function columns(table: string): Promise<string[]> {
  const { results } = await env.DB.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
  return results.map((r) => r.name);
}

it.each([
  ["orders", ["number", "stripe_session_id", "stripe_payment_intent", "status", "payment_method", "stock_reserved", "total_cents", "currency", "after_hours", "capture_at"]],
  ["variants", ["product_id", "sku", "options", "price_cents", "stock", "position"]],
  ["sessions", ["token_hash", "email", "created_at", "expires_at"]],
])("%s has its critical columns", async (table, expected) => {
  expect(await columns(table)).toEqual(expect.arrayContaining(expected));
});

it("keeps the order graph when the night-capture migration rebuilds orders", async () => {
  const now = Date.now();
  const order = env.DB.prepare(
    `INSERT INTO orders (number, status, payment_method, stock_reserved, customer_name, subtotal_cents, total_cents, currency, created_at)
     VALUES ('Z-000900', 'paid', 'stripe', 1, 'Ana', 1000, 1000, 'EUR', ?)`,
  ).bind(now);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO products (id, slug, name, status, vat_rate_bp, created_at, updated_at) VALUES (900, 'p900', 'P', 'active', 2100, ?, ?)").bind(now, now),
    env.DB.prepare("INSERT INTO variants (id, product_id, options, price_cents) VALUES (900, 900, '{}', 1000)"),
    env.DB.prepare("INSERT INTO order_rules (id, event, action) VALUES (900, 'order.paid', 'email')"),
    order,
  ]);
  const id = (await env.DB.prepare("SELECT id FROM orders WHERE number = 'Z-000900'").first<{ id: number }>())!.id;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO order_items (order_id, variant_id, name, options, unit_price_cents, vat_rate_bp, quantity) VALUES (?, 900, 'P', '{}', 1000, 2100, 1)").bind(id),
    env.DB.prepare("INSERT INTO invoices (series, number, order_id, issued_at, data) VALUES ('F', 1, ?, ?, '{}')").bind(id, now),
    env.DB.prepare("INSERT INTO action_runs (order_id, rule_id, event, status, created_at, updated_at) VALUES (?, 900, 'order.paid', 'sent', ?, ?)").bind(id, now, now),
  ]);

  const migration = env.TEST_MIGRATIONS.find((m) => m.name.startsWith("0005"))!;
  for (const query of migration.queries) await env.DB.prepare(query).run();

  expect(await env.DB.prepare("SELECT id, number, status, total_cents, stock_reserved FROM orders").all()).toMatchObject({
    results: [{ id, number: "Z-000900", status: "paid", total_cents: 1000, stock_reserved: 1 }],
  });
  expect(await env.DB.prepare("SELECT order_id, name, quantity FROM order_items").all()).toMatchObject({ results: [{ order_id: id, name: "P", quantity: 1 }] });
  expect(await env.DB.prepare("SELECT order_id, series, number FROM invoices").all()).toMatchObject({ results: [{ order_id: id, series: "F", number: 1 }] });
  expect(await env.DB.prepare("SELECT order_id, event, status FROM action_runs").all()).toMatchObject({ results: [{ order_id: id, event: "order.paid", status: "sent" }] });
  // The children kept their constraints: an invoiced order cannot go, and deleting it still cascades its lines.
  await expect(env.DB.prepare("DELETE FROM orders WHERE id = ?").bind(id).run()).rejects.toThrow(/FOREIGN KEY constraint failed/);
  await env.DB.prepare("DELETE FROM invoices WHERE order_id = ?").bind(id).run();
  await env.DB.prepare("DELETE FROM orders WHERE id = ?").bind(id).run();
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM order_items").first<{ n: number }>()).toEqual({ n: 0 });
});

it("accepts awaiting_capture and still rejects a status outside the list", async () => {
  await env.DB.prepare(
    `INSERT INTO orders (number, status, payment_method, subtotal_cents, total_cents, currency, created_at)
     VALUES ('Z-000901', 'awaiting_capture', 'stripe', 1000, 1000, 'EUR', 1)`,
  ).run();
  await expect(
    env.DB.prepare(
      `INSERT INTO orders (number, status, payment_method, subtotal_cents, total_cents, currency, created_at)
       VALUES ('Z-000902', 'nonsense', 'stripe', 1000, 1000, 'EUR', 1)`,
    ).run(),
  ).rejects.toThrow(/CHECK constraint failed/);
});
