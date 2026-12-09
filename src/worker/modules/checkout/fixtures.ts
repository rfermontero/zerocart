import { env } from "cloudflare:test";
import type { Env } from "../../env";
import worker from "../../index";
import { createSession, SESSION_COOKIE } from "../../lib/session";

export const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

export function call(path: string, init: RequestInit = {}, testEnv: Env = env, executionCtx = ctx) {
  return worker.fetch(new Request(`https://shop.test${path}`, init), testEnv, executionCtx);
}

export async function adminCookie(): Promise<string> {
  await env.DB.prepare("INSERT OR IGNORE INTO admins (email, created_at) VALUES ('owner@example.com', 1)").run();
  return `${SESSION_COOKIE}=${await createSession(env.DB, "owner@example.com")}`;
}

export const json = (method: string, body: unknown, cookie?: string): RequestInit => ({
  method,
  headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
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
