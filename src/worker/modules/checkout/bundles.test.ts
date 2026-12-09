import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { setSetting } from "../../lib/settings";
import { call, ctx, json, seedShop } from "./fixtures";

// Bundles seeded on top of seedShop():
//   5 gift  = 2 × tee M (stock 5)                          own stock untracked → sells 2
//   6 box   = 1 × tee L (untracked)                        own stock 3        → sells 3
//   7 set   = 1 × wine (stock 1)                           own stock untracked → sells 1
//   8 pair  = 1 × tee L (untracked)                        untracked everywhere → null
//   9 combo = 1 × tee M (stock 5)                          own stock 1        → sells 1
//  10 empty = no components                                                  → unsellable

const method = { id: "transfer", name: "Bank transfer", instructions_md: "Pay", surcharge_cents: 0, enabled: true };
const order = (items: { variantId: number; qty: number }[], over: Record<string, unknown> = {}) => ({
  items,
  customer: { name: "Ana", email: "ana@example.com", phone: "" },
  address: { line1: "Calle 1", city: "Madrid", postal_code: "28001", country: "ES" },
  method_id: "transfer",
  shipping_rate_id: "std",
  accept_terms: true,
  age_confirmed: true,
  ...over,
});
const insecureEnv = { ...env, ZC_INSECURE_SKIP_TURNSTILE: "1" } as typeof env;
const post = (body: unknown, testEnv = insecureEnv) => call("/api/checkout", json("POST", body), testEnv, ctx);
const row = async <T>(sql: string) => env.DB.prepare(sql).first<T>();
const count = async (table: string) => (await row<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))!.n;
const stock = async (id: number) => (await row<{ stock: number | null }>(`SELECT stock FROM variants WHERE id = ${id}`))!.stock;

async function seedBundles(): Promise<void> {
  const now = Date.now();
  const product = (id: number, slug: string) =>
    env.DB.prepare("INSERT INTO products (id, slug, name, status, kind, vat_rate_bp, min_age, created_at, updated_at) VALUES (?, ?, ?, 'active', 'bundle', 2100, NULL, ?, ?)").bind(id, slug, slug, now, now);
  const variant = (id: number, productId: number, price: number, stock: number | null) =>
    env.DB.prepare("INSERT INTO variants (id, product_id, sku, options, price_cents, stock, position) VALUES (?, ?, ?, '{}', ?, ?, 0)").bind(id, productId, `V${id}`, price, stock);
  const part = (bundle: number, component: number, quantity: number) =>
    env.DB.prepare("INSERT INTO bundle_items (bundle_variant_id, component_variant_id, quantity) VALUES (?, ?, ?)").bind(bundle, component, quantity);
  await env.DB.batch([
    product(5, "gift"), variant(5, 5, 4500, null), part(5, 1, 2),
    product(6, "box"), variant(6, 6, 3000, 3), part(6, 2, 1),
    product(7, "set"), variant(7, 7, 2500, null), part(7, 3, 1),
    product(8, "pair"), variant(8, 8, 1000, null), part(8, 2, 1),
    product(9, "combo"), variant(9, 9, 900, 1), part(9, 1, 1),
    product(10, "empty"), variant(10, 10, 100, null),
  ]);
}

beforeEach(async () => {
  await seedShop();
  await seedBundles();
  await setSetting(env.DB, "payments.manual", [method]);
  await setSetting(env.DB, "shipping.rates", [{ id: "std", name: "Standard", countries: ["ES"], price_cents: 490 }]);
});

describe("GET /api/checkout/stock for bundles", () => {
  it("returns the units a bundle can sell: the limit of its own stock and of each tracked component", async () => {
    const res = await call("/api/checkout/stock?ids=5,6,7,8,9,10");
    expect(await res.json()).toEqual({ 5: 2, 6: 3, 7: 1, 8: null, 9: 1, 10: null });
  });
});

describe("POST /api/checkout with bundles", () => {
  it("prices a bundle at its own price and stores one line with the component snapshot", async () => {
    const res = await post(order([{ variantId: 5, qty: 1 }]));
    expect(res.status).toBe(201);
    expect(((await res.json()) as { total_cents: number }).total_cents).toBe(4990);
    const item = await row<{ name: string; options: string; unit_price_cents: number; vat_rate_bp: number; quantity: number }>(
      "SELECT name, options, unit_price_cents, vat_rate_bp, quantity FROM order_items",
    );
    expect(item).toMatchObject({ name: "gift", unit_price_cents: 4500, vat_rate_bp: 2100, quantity: 1 });
    expect(JSON.parse(item!.options)).toEqual({ components: [{ variant_id: 1, name: "Tee M", qty: 2 }] });
  });

  it("takes each component × quantity and the bundle's own stock when tracked, leaving untracked stock alone", async () => {
    expect((await post(order([{ variantId: 5, qty: 2 }, { variantId: 6, qty: 2 }]))).status).toBe(201);
    expect(await stock(1)).toBe(1); // tee M: 5 − 2 bundles × 2 pieces
    expect(await stock(6)).toBe(1); // box own stock: 3 − 2
    expect(await stock(2)).toBeNull(); // tee L untracked
  });

  it("keeps everything untracked when the bundle and its components are untracked", async () => {
    expect((await post(order([{ variantId: 8, qty: 3 }]))).status).toBe(201);
    expect(await stock(2)).toBeNull();
    expect(await stock(8)).toBeNull();
  });

  it("rolls the whole order back when one component cannot cover the bundles, decrementing nothing", async () => {
    const res = await post(order([{ variantId: 6, qty: 1 }, { variantId: 5, qty: 3 }]));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "out_of_stock", variant_ids: [5] });
    expect(await stock(6)).toBe(3);
    expect(await stock(1)).toBe(5);
    expect(await count("orders")).toBe(0);
    expect(await count("order_items")).toBe(0);
  });

  it("rejects a bundle whose own tracked stock is short", async () => {
    const res = await post(order([{ variantId: 6, qty: 4 }]));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "out_of_stock", variant_ids: [6] });
  });

  it("counts a component shared with a simple line once for both", async () => {
    const res = await post(order([{ variantId: 1, qty: 1 }, { variantId: 5, qty: 3 }]));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { variant_ids: number[] }).variant_ids.sort()).toEqual([1, 5]);
    expect(await stock(1)).toBe(5);
    expect((await post(order([{ variantId: 1, qty: 1 }, { variantId: 9, qty: 1 }]))).status).toBe(201);
    expect(await stock(1)).toBe(3);
    expect(await stock(9)).toBe(0);
  });

  it("lets only one of two orders for the last component unit through and never goes negative", async () => {
    const one = order([{ variantId: 7, qty: 1 }]);
    const [a, b] = await Promise.all([post(one), post(one)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await stock(3)).toBe(0);
    expect(await count("orders")).toBe(1);
  });

  it("refuses a bundle with an inactive component, with 409", async () => {
    await env.DB.prepare("UPDATE products SET status = 'draft' WHERE id = 2").run();
    const res = await post(order([{ variantId: 7, qty: 1 }]));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "unavailable", variant_ids: [7] });
  });

  it("refuses a bundle without components, with 409", async () => {
    const res = await post(order([{ variantId: 10, qty: 1 }]));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "unavailable", variant_ids: [10] });
  });
});
