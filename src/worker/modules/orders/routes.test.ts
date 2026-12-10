import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminCookie, call, json, makeOrder, ORIGIN, seedShop } from "../checkout/fixtures";
import { encryptSecret } from "../../lib/secrets";
import { setSetting } from "../../lib/settings";

let cookie: string;
beforeEach(async () => {
  await seedShop();
  await setSetting(env.DB, "invoices", { series: "A", legal_name: "Mi Tienda SL", tax_id: "B12345678", address: "Calle 1", footer_note: null });
  cookie = await adminCookie();
});

const admin = (path: string, init: RequestInit = {}) =>
  call(path, { ...init, headers: { ...(init.headers as Record<string, string>), origin: ORIGIN, cookie } });
const stock = async (id: number) => (await env.DB.prepare("SELECT stock FROM variants WHERE id = ?").bind(id).first<{ stock: number | null }>())!.stock;
const status = async (id: number) => (await env.DB.prepare("SELECT status FROM orders WHERE id = ?").bind(id).first<{ status: string }>())!.status;

describe("orders admin API auth", () => {
  it("requires an admin session", async () => {
    expect((await call("/api/orders")).status).toBe(401);
    expect((await call("/api/orders/1")).status).toBe(401);
    expect((await call("/api/orders/1/mark-paid", { method: "POST", headers: { origin: ORIGIN } })).status).toBe(401);
    expect((await call("/api/orders/1/cancel", { method: "POST", headers: { origin: ORIGIN } })).status).toBe(401);
  });
});

describe("GET /api/orders", () => {
  it("lists newest first with pagination and a total", async () => {
    await makeOrder({});
    await makeOrder({});
    await makeOrder({});
    const body = (await (await admin("/api/orders?limit=2&page=2")).json()) as { orders: { id: number }[]; total: number };
    expect(body.total).toBe(3);
    expect(body.orders.map((o) => o.id)).toEqual([1]);
  });

  it("filters by status", async () => {
    await makeOrder({ status: "paid" });
    await makeOrder({ status: "awaiting_payment" });
    const body = (await (await admin("/api/orders?status=paid")).json()) as { orders: { status: string }[] };
    expect(body.orders.map((o) => o.status)).toEqual(["paid"]);
  });

  it.each(["?status=bogus", "?page=0", "?limit=101", "?page=abc"])("rejects %s", async (q) => {
    expect((await admin(`/api/orders${q}`)).status).toBe(400);
  });
});

describe("GET /api/orders/:id", () => {
  it("returns items and the customer and address", async () => {
    const o = await makeOrder({ lines: [{ variantId: 1, qty: 2 }] });
    const body = (await (await admin(`/api/orders/${o.id}`)).json()) as { order: Record<string, unknown>; items: unknown[] };
    expect(body.order).toMatchObject({ number: o.number, email: "ana@example.com", customer_name: "Ana" });
    expect(body.order.shipping).toEqual({ line1: "Calle 1", country: "ES" });
    expect(body.items).toEqual([expect.objectContaining({ name: "Tee", quantity: 2, unit_price_cents: 1000 })]);
  });

  it("returns 404 for an unknown order", async () => {
    expect((await admin("/api/orders/999")).status).toBe(404);
  });
});

describe("transitions", () => {
  it("mark-paid moves awaiting_payment to paid once", async () => {
    const o = await makeOrder({ lines: [{ variantId: 1, qty: 1 }] });
    expect((await admin(`/api/orders/${o.id}/mark-paid`, { method: "POST" })).status).toBe(200);
    expect(await status(o.id)).toBe("paid");
    const again = await admin(`/api/orders/${o.id}/mark-paid`, { method: "POST" });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "invalid_transition", status: "paid" });
  });

  it("mark-paid rejects an unknown order with 404", async () => {
    expect((await admin("/api/orders/999/mark-paid", { method: "POST" })).status).toBe(404);
  });

  it("mark-shipped needs paid and stores tracking", async () => {
    const o = await makeOrder({ status: "awaiting_payment", lines: [{ variantId: 1, qty: 1 }] });
    expect((await admin(`/api/orders/${o.id}/mark-shipped`, json("POST", { tracking: "X1" }, cookie))).status).toBe(409);
    await admin(`/api/orders/${o.id}/mark-paid`, { method: "POST" });
    expect((await admin(`/api/orders/${o.id}/mark-shipped`, json("POST", { tracking: "X1" }, cookie))).status).toBe(200);
    expect(await env.DB.prepare("SELECT status, tracking FROM orders WHERE id = ?").bind(o.id).first()).toEqual({ status: "shipped", tracking: "X1" });
  });

  it("mark-shipped rejects an overlong tracking code", async () => {
    const o = await makeOrder({ status: "paid" });
    expect((await admin(`/api/orders/${o.id}/mark-shipped`, json("POST", { tracking: "x".repeat(101) }, cookie))).status).toBe(400);
  });

  it("cancel restores reserved stock from awaiting_payment and from paid", async () => {
    await env.DB.prepare("UPDATE variants SET stock = 3 WHERE id = 1").run();
    const a = await makeOrder({ status: "awaiting_payment", lines: [{ variantId: 1, qty: 2 }] });
    expect((await admin(`/api/orders/${a.id}/cancel`, { method: "POST" })).status).toBe(200);
    expect(await status(a.id)).toBe("cancelled");
    expect(await stock(1)).toBe(5);

    const p = await makeOrder({ status: "paid", lines: [{ variantId: 1, qty: 1 }] });
    expect((await admin(`/api/orders/${p.id}/cancel`, { method: "POST" })).status).toBe(200);
    expect(await stock(1)).toBe(6);
  });

  it("cancel does not restore stock for an order that never reserved it", async () => {
    const o = await makeOrder({ reserved: false, lines: [{ variantId: 1, qty: 2 }] });
    await admin(`/api/orders/${o.id}/cancel`, { method: "POST" });
    expect(await stock(1)).toBe(5);
  });

  it("cancel refuses a shipped order and leaves stock alone", async () => {
    const o = await makeOrder({ status: "shipped", lines: [{ variantId: 1, qty: 2 }] });
    const res = await admin(`/api/orders/${o.id}/cancel`, { method: "POST" });
    expect(res.status).toBe(409);
    expect(await stock(1)).toBe(5);
  });

  it("cancel does not restore twice when called again", async () => {
    await env.DB.prepare("UPDATE variants SET stock = 3 WHERE id = 1").run();
    const o = await makeOrder({ lines: [{ variantId: 1, qty: 2 }] });
    await admin(`/api/orders/${o.id}/cancel`, { method: "POST" });
    await admin(`/api/orders/${o.id}/cancel`, { method: "POST" });
    expect(await stock(1)).toBe(5);
  });
});

describe("GET /api/checkout/orders/:token (public summary)", () => {
  it("shows number, status, items and totals but no customer data", async () => {
    await setSetting(env.DB, "payments.manual", [
      { id: "transfer", name: "Bank", instructions_md: "Pay {{ order.total }} ref {{ order.number }}", surcharge_cents: 0, enabled: true },
    ]);
    const o = await makeOrder({ lines: [{ variantId: 1, qty: 1 }] });
    const text = await (await call(`/api/checkout/orders/${o.token}`)).text();
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(body).toMatchObject({ number: o.number, status: "awaiting_payment", total_cents: 1000, currency: "EUR" });
    expect(body.instructions_html).toBe(`<p>Pay 10.00 EUR ref ${o.number}</p>`);
    for (const pii of ["ana@example.com", "+34600000000", "Calle 1", "Ana"]) expect(text).not.toContain(pii);
  });

  it("returns no instructions once the order is paid", async () => {
    const o = await makeOrder({ status: "paid" });
    expect(((await (await call(`/api/checkout/orders/${o.token}`)).json()) as { instructions_html: unknown }).instructions_html).toBeNull();
  });

  it("returns 404 for an unknown or malformed token", async () => {
    expect((await call("/api/checkout/orders/unknown")).status).toBe(404);
    expect((await call(`/api/checkout/orders/${"a".repeat(32)}`)).status).toBe(404);
  });
});

describe("POST /api/orders/:id/capture-now", () => {
  const stripe = async () =>
    setSetting(env.DB, "payments.stripe", {
      mode: "test", enabled: true, allowed_countries: ["ES"], collect_phone: false, allow_promotion_codes: false, statement_descriptor: null,
      secret_key: await encryptSecret(env, "sk_test_abcdefgh1234"), webhook_endpoint_id: "we_1",
    });
  const authorized = async () => {
    const o = await makeOrder({ status: "awaiting_capture", lines: [{ variantId: 1, qty: 1 }] });
    await env.DB.prepare("UPDATE orders SET payment_method = 'stripe', stripe_payment_intent = 'pi_1', capture_at = ? WHERE id = ?")
      .bind(Date.now() + 864e5, o.id)
      .run();
    return o.id;
  };
  let calls: string[] = [];
  beforeEach(() => {
    calls = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return Response.json({ id: "pi_1", status: "succeeded" });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("requires an admin session and the store's Origin", async () => {
    const id = await authorized();
    expect((await call(`/api/orders/${id}/capture-now`, { method: "POST", headers: { origin: ORIGIN } })).status).toBe(401);
    expect((await call(`/api/orders/${id}/capture-now`, { method: "POST", headers: { cookie } })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("captures before the opening and issues the invoice", async () => {
    await stripe();
    const id = await authorized();
    const res = await admin(`/api/orders/${id}/capture-now`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id, outcome: "paid" });
    expect(calls).toEqual(["https://api.stripe.com/v1/payment_intents/pi_1/capture"]);
    expect(await status(id)).toBe("paid");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM invoices").first<{ n: number }>()).toEqual({ n: 1 });
  });

  it("refuses an order that is not waiting for a capture", async () => {
    await stripe();
    const o = await makeOrder({ status: "paid" });
    expect((await admin(`/api/orders/${o.id}/capture-now`, { method: "POST" })).status).toBe(409);
    expect(calls).toEqual([]);
  });

  it("answers 404 for an unknown order", async () => {
    await stripe();
    expect((await admin("/api/orders/999/capture-now", { method: "POST" })).status).toBe(404);
  });

  it("reports a refusal to Stripe without a Stripe key", async () => {
    const id = await authorized();
    const res = await admin(`/api/orders/${id}/capture-now`, { method: "POST" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "stripe_not_configured" });
    expect(await status(id)).toBe("awaiting_capture");
  });
});
