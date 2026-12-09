import { env } from "cloudflare:test";
import type { Env } from "../../env";
import worker from "../../index";
import { createSession, SESSION_COOKIE } from "../../lib/session";

export const ORIGIN = "https://shop.test";

// Background work (waitUntil) registered through the shared context is awaited before call() returns,
// so nothing outlives its test and no un-mocked Stripe call runs after the file ends.
const background: Promise<unknown>[] = [];
export const ctx = { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

export async function call(path: string, init: RequestInit = {}, testEnv: Env = env, executionCtx = ctx) {
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, init), testEnv, executionCtx);
  await Promise.allSettled(background.splice(0));
  return res;
}

export async function adminCookie(): Promise<string> {
  await env.DB.prepare("INSERT OR IGNORE INTO admins (email, created_at) VALUES ('owner@example.com', 1)").run();
  return `${SESSION_COOKIE}=${await createSession(env.DB, "owner@example.com")}`;
}

export const json = (method: string, body: unknown, cookie?: string): RequestInit => ({
  method,
  headers: { "content-type": "application/json", origin: ORIGIN, ...(cookie ? { cookie } : {}) },
  body: JSON.stringify(body),
});

export async function seedShop(): Promise<void> {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO products (id, slug, name, status, kind, vat_rate_bp, min_age, created_at, updated_at) VALUES (1, 'tee', 'Tee', 'active', 'simple', 2100, NULL, ?, ?)").bind(now, now),
    env.DB.prepare("INSERT INTO products (id, slug, name, status, kind, vat_rate_bp, min_age, created_at, updated_at) VALUES (2, 'wine', 'Wine', 'active', 'simple', 2100, 18, ?, ?)").bind(now, now),
    env.DB.prepare("INSERT INTO products (id, slug, name, status, kind, vat_rate_bp, min_age, created_at, updated_at) VALUES (3, 'hidden', 'Hidden', 'draft', 'simple', 2100, NULL, ?, ?)").bind(now, now),
    env.DB.prepare("INSERT INTO variants (id, product_id, sku, options, price_cents, stock, position) VALUES (1, 1, 'TEE-M', '{\"size\":\"M\"}', 1000, 5, 0)"),
    env.DB.prepare("INSERT INTO variants (id, product_id, sku, options, price_cents, stock, position) VALUES (2, 1, 'TEE-L', '{\"size\":\"L\"}', 2000, NULL, 1)"),
    env.DB.prepare("INSERT INTO variants (id, product_id, sku, options, price_cents, stock, position) VALUES (3, 2, 'WINE', '{}', 1500, 1, 0)"),
    env.DB.prepare("INSERT INTO variants (id, product_id, sku, options, price_cents, stock, position) VALUES (4, 3, 'HID', '{}', 500, 10, 0)"),
  ]);
}

export async function makeOrder(opts: {
  status?: string;
  reserved?: boolean;
  expiresAt?: number;
  lines?: { variantId: number; qty: number }[];
}): Promise<{ id: number; token: string; number: string }> {
  const token = `tok_${crypto.randomUUID().replaceAll("-", "")}`.slice(0, 32);
  const number = `Z-${token.slice(4, 10)}`;
  const now = Date.now();
  const r = await env.DB.prepare(
    `INSERT INTO orders (number, status, payment_method, stock_reserved, customer_name, email, phone, shipping, expires_at,
       subtotal_cents, shipping_cents, surcharge_cents, total_cents, currency, after_hours, public_token, created_at)
     VALUES (?, ?, 'transfer', ?, 'Ana', 'ana@example.com', '+34600000000', '{"line1":"Calle 1","country":"ES"}', ?, 1000, 0, 0, 1000, 'EUR', 0, ?, ?)`,
  )
    .bind(number, opts.status ?? "awaiting_payment", opts.reserved === false ? 0 : 1, opts.expiresAt ?? now + 864e5, token, now)
    .run();
  const id = r.meta.last_row_id;
  for (const l of opts.lines ?? []) {
    await env.DB.prepare(
      "INSERT INTO order_items (order_id, variant_id, name, options, unit_price_cents, vat_rate_bp, quantity) VALUES (?, ?, 'Tee', '{}', 1000, 2100, ?)",
    )
      .bind(id, l.variantId, l.qty)
      .run();
  }
  return { id, token, number };
}

// Bundles on top of seedShop(): 5 gift = 2 × tee M, 6 box = tracked own stock 3 + tee L, 7 set = wine,
// 8 pair = untracked everywhere, 9 combo = tee M + own stock 1, 10 empty = no components.
export async function seedBundles(): Promise<void> {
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
