import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSetting } from "../../lib/settings";
import { insertRule } from "../rules/fixtures";
import { checkoutBody } from "../../../client/request";
import { call, ctx, json, seedShop } from "./fixtures";

const method = { id: "transfer", name: "Bank transfer", instructions_md: "Pay {{ order.total }} ref **{{ order.number }}**", surcharge_cents: 0, enabled: true };
const cash = { id: "cash", name: "Cash", instructions_md: "On delivery", surcharge_cents: 250, enabled: true };

const order = (over: Record<string, unknown> = {}) => ({
  items: [{ variantId: 1, qty: 2 }],
  customer: { name: "Ana", email: "ana@example.com", phone: "+34600000000" },
  address: { line1: "Calle 1", city: "Madrid", postal_code: "28001", country: "ES" },
  method_id: "transfer",
  shipping_rate_id: "std",
  accept_terms: true,
  ...over,
});
const insecureEnv = { ...env, ZC_INSECURE_SKIP_TURNSTILE: "1" } as typeof env;
const post = (body: unknown, testEnv = insecureEnv) => call("/api/checkout", json("POST", body), testEnv, ctx);
const row = async <T>(sql: string) => env.DB.prepare(sql).first<T>();
const count = async (table: string) => (await row<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))!.n;
const stock = async (id: number) => (await row<{ stock: number | null }>(`SELECT stock FROM variants WHERE id = ${id}`))!.stock;

beforeEach(async () => {
  await seedShop();
  await setSetting(env.DB, "payments.manual", [method, cash]);
  await setSetting(env.DB, "shipping.rates", [{ id: "std", name: "Standard", countries: ["ES"], price_cents: 490 }]);
});

afterEach(() => vi.useRealTimers());

// The fields a storefront form submits, as zc.checkout() reads them from the DOM.
const formEntries = (extra: [string, string][] = []): [string, string][] => [
  ["customer.name", "Ana"], ["customer.email", "ana@example.com"], ["customer.phone", "+34600000000"],
  ["address.line1", "Calle 1"], ["address.city", "Madrid"], ["address.postal_code", "28001"], ["address.country", "ES"],
  ["method_id", "transfer"], ["shipping_rate_id", "std"], ["accept_terms", "on"], ...extra,
];

describe("POST /api/checkout: the storefront client's body", () => {
  it("is accepted without a Turnstile widget (no token key at all)", async () => {
    const body = checkoutBody(formEntries(), [{ variantId: 1, qty: 2 }]);
    expect(body).not.toHaveProperty("turnstile_token");
    expect((await post(body)).status).toBe(201);
  });

  it("is accepted with a null token too", async () => {
    expect((await post({ ...checkoutBody(formEntries(), [{ variantId: 1, qty: 2 }]), turnstile_token: null })).status).toBe(201);
  });

  it("sends the Turnstile token through when the widget ran", async () => {
    const body = checkoutBody(formEntries([["cf-turnstile-response", "tok"]]), [{ variantId: 1, qty: 2 }]);
    expect(body.turnstile_token).toBe("tok");
    expect((await post(body)).status).toBe(201);
  });
});

describe("POST /api/checkout: happy path", () => {
  it("creates an awaiting_payment order, reserves stock and returns instructions", async () => {
    const res = await post(order());
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ number: "Z-000001", total_cents: 2490 });
    expect(body.public_token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(body.instructions_html).toBe("<p>Pay 24.90 EUR ref <strong>Z-000001</strong></p>");

    const o = await row<Record<string, unknown>>("SELECT * FROM orders");
    expect(o).toMatchObject({
      status: "awaiting_payment", payment_method: "transfer", stock_reserved: 1, customer_name: "Ana",
      email: "ana@example.com", subtotal_cents: 2000, shipping_cents: 490, surcharge_cents: 0, total_cents: 2490,
      currency: "EUR", after_hours: 0, tracking: null,
    });
    expect(JSON.parse(o!.shipping as string)).toEqual({ line1: "Calle 1", line2: "", city: "Madrid", postal_code: "28001", province: "", country: "ES" });
    expect(o!.expires_at).toBeGreaterThan(Date.now() + 2.9 * 864e5);
    expect(o!.expires_at).toBeLessThan(Date.now() + 3.1 * 864e5);
    expect(await stock(1)).toBe(3);
    expect(await row("SELECT name, options, unit_price_cents, vat_rate_bp, quantity FROM order_items")).toEqual({
      name: "Tee", options: '{"size":"M"}', unit_price_cents: 1000, vat_rate_bp: 2100, quantity: 2,
    });
  });

  it("numbers orders in sequence", async () => {
    await post(order());
    const second = (await (await post(order())).json()) as { number: string };
    expect(second.number).toBe("Z-000002");
  });

  it("adds the method surcharge to the total and to the order", async () => {
    const body = (await (await post(order({ method_id: "cash" }))).json()) as { total_cents: number };
    expect(body.total_cents).toBe(2740);
    expect(await row("SELECT surcharge_cents FROM orders")).toEqual({ surcharge_cents: 250 });
  });

  it("merges duplicate lines before pricing and reserving", async () => {
    const res = await post(order({ items: [{ variantId: 1, qty: 1 }, { variantId: 1, qty: 2 }] }));
    expect((await res.json() as { total_cents: number }).total_cents).toBe(3490);
    expect(await stock(1)).toBe(2);
  });
});

describe("shipping selection", () => {
  it("waives shipping at or above free_over_cents", async () => {
    await setSetting(env.DB, "shipping.rates", [{ id: "std", name: "Standard", countries: ["ES"], price_cents: 490, free_over_cents: 2000 }]);
    expect(((await (await post(order())).json()) as { total_cents: number }).total_cents).toBe(2000);
  });

  it("charges shipping below free_over_cents", async () => {
    await setSetting(env.DB, "shipping.rates", [{ id: "std", name: "Standard", countries: ["ES"], price_cents: 490, free_over_cents: 2001 }]);
    expect(((await (await post(order())).json()) as { total_cents: number }).total_cents).toBe(2490);
  });

  it("rejects a rate whose subtotal bounds do not match", async () => {
    await setSetting(env.DB, "shipping.rates", [{ id: "std", name: "Standard", countries: ["ES"], price_cents: 490, max_subtotal_cents: 1500 }]);
    const res = await post(order());
    expect(res.status).toBe(400);
    expect(await count("orders")).toBe(0);
  });

  it("rejects a rate that does not ship to the country", async () => {
    expect((await post(order({ address: { line1: "R", city: "P", postal_code: "1", country: "FR" } }))).status).toBe(400);
  });

  it("rejects an unknown or disabled rate", async () => {
    expect((await post(order({ shipping_rate_id: "nope" }))).status).toBe(400);
  });
});

describe("validation", () => {
  it.each([
    ["an unknown payment method", { method_id: "bitcoin" }],
    ["terms not accepted", { accept_terms: false }],
    ["an empty cart", { items: [] }],
    ["more than 20 lines", { items: Array.from({ length: 21 }, (_, i) => ({ variantId: i + 1, qty: 1 })) }],
    ["quantity 0", { items: [{ variantId: 1, qty: 0 }] }],
    ["quantity above 99", { items: [{ variantId: 1, qty: 100 }] }],
    ["duplicate lines summing above 99", { items: [{ variantId: 1, qty: 60 }, { variantId: 1, qty: 60 }] }],
    ["an invalid email", { customer: { name: "A", email: "nope", phone: "" } }],
    ["a lowercase country", { address: { line1: "R", city: "P", postal_code: "1", country: "es" } }],
  ])("rejects %s with 400 and writes nothing", async (_, over) => {
    expect((await post(order(over))).status).toBe(400);
    expect(await count("orders")).toBe(0);
    expect(await stock(1)).toBe(5);
  });

  it("rejects bodies over 16 KB with 413", async () => {
    const big = order({ customer: { name: "A".repeat(20000), email: "a@b.co", phone: "" } });
    expect((await post(big)).status).toBe(413);
  });

  it("rejects malformed JSON", async () => {
    expect((await call("/api/checkout", { method: "POST", body: "{x" }, insecureEnv, ctx)).status).toBe(400);
  });

  it("rejects draft or unknown products with 409", async () => {
    const res = await post(order({ items: [{ variantId: 4, qty: 1 }, { variantId: 999, qty: 1 }] }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "unavailable", variant_ids: [4, 999] });
  });
});

describe("age restriction", () => {
  const wine = { items: [{ variantId: 3, qty: 1 }] };

  it("rejects a cart with a min_age product unless age_confirmed is true", async () => {
    expect((await post(order(wine))).status).toBe(400);
    expect((await post(order({ ...wine, age_confirmed: "true" }))).status).toBe(400);
    expect(await count("orders")).toBe(0);
  });

  it("accepts it when the customer confirms their age", async () => {
    expect((await post(order({ ...wine, age_confirmed: true }))).status).toBe(201);
  });
});

describe("stock reservation", () => {
  it("rejects a line with insufficient stock with 409 and keeps stock unchanged", async () => {
    const res = await post(order({ items: [{ variantId: 1, qty: 6 }] }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "out_of_stock", variant_ids: [1] });
    expect(await stock(1)).toBe(5);
    expect(await count("orders")).toBe(0);
    expect(await count("order_items")).toBe(0);
  });

  it("lets only one of two orders for the last unit through and never goes negative", async () => {
    const one = order({ items: [{ variantId: 3, qty: 1 }], age_confirmed: true });
    const [a, b] = await Promise.all([post(one), post(one)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await stock(3)).toBe(0);
    expect(await count("orders")).toBe(1);
  });

  it("rolls back a multi-line order whose later line is short, leaving no rows", async () => {
    const res = await post(order({ items: [{ variantId: 1, qty: 2 }, { variantId: 3, qty: 2 }], age_confirmed: true }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "out_of_stock", variant_ids: [3] });
    expect(await stock(1)).toBe(5);
    expect(await stock(3)).toBe(1);
    expect(await count("orders")).toBe(0);
    expect(await count("order_items")).toBe(0);
  });

  it("leaves untracked stock untracked", async () => {
    await post(order({ items: [{ variantId: 2, qty: 3 }] }));
    expect(await stock(2)).toBeNull();
  });
});

describe("Turnstile", () => {
  const secretEnv = { ...env, TURNSTILE_SECRET: "secret" } as typeof env;
  const verdict = (success: boolean) =>
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ success }), { headers: { "content-type": "application/json" } }));

  afterEach(() => vi.restoreAllMocks());

  it("fails closed with 503 when TURNSTILE_SECRET is unset", async () => {
    const res = await post(order(), env);
    expect(res.status).toBe(503);
    expect(await count("orders")).toBe(0);
  });

  it("skips the check only when ZC_INSECURE_SKIP_TURNSTILE is 1", async () => {
    expect((await post(order(), { ...env, ZC_INSECURE_SKIP_TURNSTILE: "0" } as typeof env)).status).toBe(503);
    expect((await post(order(), insecureEnv)).status).toBe(201);
  });

  it("verifies the token server-side and accepts a valid one", async () => {
    const spy = verdict(true);
    expect((await post(order({ turnstile_token: "tok" }), secretEnv)).status).toBe(201);
    const [url, init] = spy.mock.calls[0];
    expect(String(url)).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(JSON.parse(String(init?.body))).toMatchObject({ secret: "secret", response: "tok" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("rejects an invalid token with 403 and writes nothing", async () => {
    verdict(false);
    expect((await post(order({ turnstile_token: "bad" }), secretEnv)).status).toBe(403);
    expect(await count("orders")).toBe(0);
  });

  it("rejects when Turnstile is unreachable or times out, failing closed", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new DOMException("timeout", "TimeoutError"));
    expect((await post(order({ turnstile_token: "tok" }), secretEnv)).status).toBe(403);
    expect(await count("orders")).toBe(0);
  });

  it("rejects a missing token without calling Turnstile", async () => {
    const spy = verdict(true);
    expect((await post(order(), secretEnv)).status).toBe(403);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("order events", () => {
  it("records a queued action run for the new order when an enabled rule listens to awaiting_payment", async () => {
    await insertRule(env.DB, { event: "order.awaiting_payment" });
    await insertRule(env.DB, { event: "order.awaiting_payment", enabled: 0 });
    const queue = { sendBatch: vi.fn(async () => ({ metadata: [] })) };
    const pending: Promise<unknown>[] = [];
    const tracking = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const res = await call("/api/checkout", json("POST", order()), { ...insecureEnv, ACTIONS: queue } as unknown as typeof env, tracking as unknown as ExecutionContext);
    expect(res.status).toBe(201);
    await Promise.all(pending);
    const run = await env.DB.prepare(
      "SELECT ar.event, ar.status, o.number FROM action_runs ar JOIN orders o ON o.id = ar.order_id",
    ).first<{ event: string; status: string; number: string }>();
    expect(run).toEqual({ event: "order.awaiting_payment", status: "queued", number: "Z-000001" });
    expect(queue.sendBatch).toHaveBeenCalledTimes(1);
  });
});

describe("opening hours", () => {
  it("flags orders placed outside the window in the store timezone", async () => {
    await setSetting(env.DB, "hours", { open: "08:00", close: "22:00", tz: "Europe/Madrid" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T23:30:00Z")); // 00:30 in Madrid
    await post(order());
    expect(await row("SELECT after_hours FROM orders")).toEqual({ after_hours: 1 });
  });

  it("does not flag orders inside the window", async () => {
    await setSetting(env.DB, "hours", { open: "08:00", close: "22:00", tz: "Europe/Madrid" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T10:00:00Z")); // 11:00 in Madrid
    await post(order());
    expect(await row("SELECT after_hours FROM orders")).toEqual({ after_hours: 0 });
  });
});
