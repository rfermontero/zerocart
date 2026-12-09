import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { setSetting } from "../../lib/settings";
import { adminCookie, call, ctx, json, ORIGIN, seedBundles, seedShop } from "../checkout/fixtures";
import { runOrderCron } from "./cron";

const method = { id: "transfer", name: "Bank transfer", instructions_md: "Pay", surcharge_cents: 0, enabled: true };
const order = (items: { variantId: number; qty: number }[]) => ({
  items,
  customer: { name: "Ana", email: "ana@example.com", phone: "" },
  address: { line1: "Calle 1", city: "Madrid", postal_code: "28001", country: "ES" },
  method_id: "transfer",
  shipping_rate_id: "std",
  accept_terms: true,
  age_confirmed: true,
});
const insecureEnv = { ...env, ZC_INSECURE_SKIP_TURNSTILE: "1" } as typeof env;
const place = (items: { variantId: number; qty: number }[]) => call("/api/checkout", json("POST", order(items)), insecureEnv, ctx);
const allStock = async () =>
  Object.fromEntries((await env.DB.prepare("SELECT id, stock FROM variants ORDER BY id").all<{ id: number; stock: number | null }>()).results.map((r) => [r.id, r.stock]));
const stock = async (id: number) => (await allStock())[id];
const latestOrderId = async () => (await env.DB.prepare("SELECT id FROM orders ORDER BY id DESC LIMIT 1").first<{ id: number }>())!.id;

let cookie: string;
beforeEach(async () => {
  await seedShop();
  await seedBundles();
  await setSetting(env.DB, "payments.manual", [method]);
  await setSetting(env.DB, "shipping.rates", [{ id: "std", name: "Standard", countries: ["ES"], price_cents: 490 }]);
  cookie = await adminCookie();
});

const cancel = (id: number) => call(`/api/orders/${id}/cancel`, { method: "POST", headers: { origin: ORIGIN, cookie } });

describe("cancelling a bundle order", () => {
  it("gives back exactly what the order took: the bundle's own stock and every component", async () => {
    const before = await allStock();
    expect((await place([{ variantId: 5, qty: 2 }, { variantId: 6, qty: 2 }])).status).toBe(201);
    expect(await stock(1)).toBe(1);
    expect((await cancel(await latestOrderId())).status).toBe(200);
    expect(await allStock()).toEqual(before);
  });

  it("restores the components recorded at order time, even after the bundle stopped containing them", async () => {
    expect((await place([{ variantId: 5, qty: 2 }])).status).toBe(201);
    await env.DB.prepare("DELETE FROM bundle_items WHERE bundle_variant_id = 5").run();
    await cancel(await latestOrderId());
    expect(await stock(1)).toBe(5);
  });

  it("gives back a component shared with a simple line once for each line", async () => {
    const before = await allStock();
    expect((await place([{ variantId: 1, qty: 1 }, { variantId: 9, qty: 1 }])).status).toBe(201);
    await cancel(await latestOrderId());
    expect(await allStock()).toEqual(before);
  });

  it("restores the stock of an unpaid bundle order that expires through the cron", async () => {
    const before = await allStock();
    expect((await place([{ variantId: 5, qty: 1 }])).status).toBe(201);
    await env.DB.prepare("UPDATE orders SET expires_at = 0").run();
    await runOrderCron(env, ctx);
    expect(await allStock()).toEqual(before);
  });
});
