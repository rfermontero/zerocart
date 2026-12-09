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
