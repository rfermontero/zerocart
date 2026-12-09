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
  ["orders", ["number", "stripe_session_id", "stripe_payment_intent", "status", "payment_method", "stock_reserved", "total_cents", "currency", "after_hours"]],
  ["variants", ["product_id", "sku", "options", "price_cents", "stock", "position"]],
  ["sessions", ["token_hash", "email", "created_at", "expires_at"]],
])("%s has its critical columns", async (table, expected) => {
  expect(await columns(table)).toEqual(expect.arrayContaining(expected));
});
