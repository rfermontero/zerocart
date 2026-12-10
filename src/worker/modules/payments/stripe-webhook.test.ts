import { env } from "cloudflare:test";
import { setSetting } from "../../lib/settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeOrder, seedShop } from "../checkout/fixtures";
import { encryptSecret } from "../../lib/secrets";

import { call } from "../checkout/fixtures";
import { insertRule } from "../rules/fixtures";

const SECRET = "whsec_test_secret";
// No Queues binding: rule actions run inline under the test fetch mocks instead of on a real queue consumer.
const insecureEnv = { ...env, ACTIONS: undefined } as typeof env;
const row = <T>(sql: string) => env.DB.prepare(sql).first<T>();
const stock = async (id: number) => (await row<{ stock: number | null }>(`SELECT stock FROM variants WHERE id = ${id}`))!.stock;
const orderRow = (id: number) => row<{ status: string; total_cents: number; stripe_payment_intent: string | null; email: string; customer_name: string; phone: string; shipping: string }>(
  `SELECT status, total_cents, stripe_payment_intent, email, customer_name, phone, shipping FROM orders WHERE id = ${id}`,
);
// Customer email runs also record the order event; assert only the merchant rule runs here.
const emitted = async () => (await env.DB.prepare("SELECT event FROM action_runs WHERE kind = 'rule' ORDER BY id").all<{ event: string }>()).results.map((r) => r.event);

async function sign(secret: string, t: number, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`)));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Sends a signed event to the webhook; the recording context lets tests await the background emits.
let waits: Promise<unknown>[] = [];
let fetched: string[] = [];
const recording = { waitUntil: (p: Promise<unknown>) => waits.push(p) } as unknown as ExecutionContext;
async function send(evt: { id: string; type: string; data: { object: object } }, opts: { t?: number; header?: string; secret?: string } = {}) {
  const body = JSON.stringify(evt);
  const t = opts.t ?? Math.floor(Date.now() / 1000);
  const header = opts.header ?? `t=${t},v1=${await sign(opts.secret ?? SECRET, t, body)}`;
  const res = await call("/api/payments/stripe/webhook", { method: "POST", headers: { "stripe-signature": header }, body }, insecureEnv, recording);
  await Promise.allSettled(waits);
  waits = [];
  return res;
}
const evt = (id: string, type: string, object: object) => ({ id: `evt_${id}`, type, data: { object } });
const paidSession = (over: Record<string, unknown> = {}) => ({
  id: "cs_1",
  payment_status: "paid",
  amount_total: 2290,
  payment_intent: "pi_1",
  customer_details: { email: "buyer@example.com", name: "Ana Buyer", phone: "+34600111222" },
  collected_information: {
    shipping_details: { name: "Ana Buyer", address: { line1: "Gran Via 1", line2: null, city: "Madrid", postal_code: "28013", state: "Madrid", country: "ES" } },
  },
  ...over,
});

beforeEach(async () => {
  await seedShop();
  await setSetting(env.DB, "payments.stripe.webhook_secret", await encryptSecret(env, SECRET));
  for (const event of ["order.paid", "order.needs_review", "order.cancelled", "order.refunded"]) await insertRule(env.DB, { event, action: "webhook" });
  fetched = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    fetched.push(String(input));
    return new Response("ok");
  });
});
afterEach(() => vi.unstubAllGlobals());

async function stripeOrder(status: string, sessionId: string, opts: { reserved?: boolean; lines?: { variantId: number; qty: number }[] } = {}) {
  const o = await makeOrder({ status, reserved: opts.reserved, lines: opts.lines ?? [{ variantId: 1, qty: 2 }] });
  await env.DB.prepare("UPDATE orders SET stripe_session_id = ?, payment_method = 'stripe' WHERE id = ?").bind(sessionId, o.id).run();
  return o.id;
}

describe("POST /api/payments/stripe/webhook: signature", () => {
  it("rejects a missing or wrong signature with 400 and records nothing", async () => {
    const id = await stripeOrder("pending", "cs_1");
    expect((await send(evt("a", "checkout.session.completed", paidSession()), { header: "t=1,v1=00" })).status).toBe(400);
    expect((await send(evt("b", "checkout.session.completed", paidSession()), { secret: "whsec_other" })).status).toBe(400);
    expect((await orderRow(id))!.status).toBe("pending");
    expect(await row("SELECT COUNT(*) AS n FROM stripe_events")).toEqual({ n: 0 });
  });

  it("rejects a correctly signed event older than the 5 minute tolerance", async () => {
    const old = Math.floor(Date.now() / 1000) - 301;
    expect((await send(evt("old", "checkout.session.expired", { id: "cs_1" }), { t: old })).status).toBe(400);
  });

  it("answers 400 when no webhook secret is stored", async () => {
    await env.DB.prepare("DELETE FROM settings WHERE key = 'payments.stripe.webhook_secret'").run();
    expect((await send(evt("none", "checkout.session.expired", { id: "cs_1" }))).status).toBe(400);
  });
});

describe("checkout.session.completed", () => {
  it("moves a pending order to paid with the Stripe amount, payment intent and customer data", async () => {
    const id = await stripeOrder("pending", "cs_1");
    expect((await send(evt("paid", "checkout.session.completed", paidSession()))).status).toBe(200);
    expect(await orderRow(id)).toEqual({
      status: "paid",
      total_cents: 2290,
      stripe_payment_intent: "pi_1",
      email: "buyer@example.com",
      customer_name: "Ana Buyer",
      phone: "+34600111222",
      shipping: JSON.stringify({ line1: "Gran Via 1", line2: "", city: "Madrid", postal_code: "28013", province: "Madrid", country: "ES" }),
    });
    expect(await emitted()).toEqual(["order.paid"]);
  });

  it("ignores a completed session with no payment intent to capture", async () => {
    const id = await stripeOrder("pending", "cs_1");
    await send(evt("unpaid", "checkout.session.completed", paidSession({ payment_status: "unpaid", payment_intent: null })));
    expect((await orderRow(id))!.status).toBe("pending");
    expect(await emitted()).toEqual([]);
  });

  it("marks an order whose stock was already released as needs_review, without touching stock", async () => {
    const id = await stripeOrder("cancelled", "cs_1", { reserved: false });
    const before = await stock(1);
    await send(evt("late", "checkout.session.completed", paidSession()));
    expect((await orderRow(id))!.status).toBe("needs_review");
    expect((await orderRow(id))!.stripe_payment_intent).toBe("pi_1");
    expect(await stock(1)).toBe(before);
    expect(await emitted()).toEqual(["order.needs_review"]);
  });

  it("does nothing for a session it does not know", async () => {
    expect((await send(evt("unknown", "checkout.session.completed", paidSession({ id: "cs_none" })))).status).toBe(200);
    expect(await emitted()).toEqual([]);
  });
});

describe("checkout.session.completed with a manual capture (after hours)", () => {
  const unpaid = (over: Record<string, unknown> = {}) => paidSession({ payment_status: "unpaid", payment_intent: "pi_1", ...over });

  it("waits for the capture, keeping the stock reserved and the customer data", async () => {
    const id = await stripeOrder("pending", "cs_1", { lines: [{ variantId: 1, qty: 2 }] });
    const reserved = await stock(1);
    await send(evt("uncaptured", "checkout.session.completed", unpaid()));
    expect(await orderRow(id)).toMatchObject({
      status: "awaiting_capture",
      stripe_payment_intent: "pi_1",
      email: "buyer@example.com",
      customer_name: "Ana Buyer",
      phone: "+34600111222",
    });
    expect(await stock(1)).toBe(reserved);
    expect(await row(`SELECT stock_reserved FROM orders WHERE id = ${id}`)).toEqual({ stock_reserved: 1 });
  });

  it("does not mark the order paid, emit order.paid or issue an invoice", async () => {
    await setSetting(env.DB, "invoices", { series: "F", legal_name: "Shop SL", tax_id: "B12345678", address: "Calle 1", footer_note: null });
    const id = await stripeOrder("pending", "cs_1");
    await send(evt("uncaptured2", "checkout.session.completed", unpaid()));
    expect(await row(`SELECT paid_at FROM orders WHERE id = ${id}`)).toEqual({ paid_at: null });
    expect(await row("SELECT COUNT(*) AS n FROM invoices")).toEqual({ n: 0 });
    expect(await emitted()).toEqual([]);
  });

  it("answers a second delivery of the same event as a duplicate and a repeated completed event as a no-op", async () => {
    const id = await stripeOrder("pending", "cs_1");
    const body = evt("uncap-dup", "checkout.session.completed", unpaid());
    await send(body);
    expect(await (await send(body)).json()).toEqual({ received: true, duplicate: true });
    await send(evt("uncap-again", "checkout.session.completed", unpaid()));
    expect((await orderRow(id))!.status).toBe("awaiting_capture");
    expect(await emitted()).toEqual([]);
  });

  it("leaves an order pi_1 cannot belong to alone", async () => {
    // A cancelled order already released its stock: an unfinished authorization is not a reason to hold it again.
    const id = await stripeOrder("cancelled", "cs_1", { reserved: false });
    await send(evt("uncap-cancelled", "checkout.session.completed", unpaid()));
    expect((await orderRow(id))!.status).toBe("cancelled");
  });
});

describe("checkout.session.expired", () => {
  it("cancels the pending order and restores its stock", async () => {
    await env.DB.prepare("UPDATE variants SET stock = 3 WHERE id = 1").run();
    const id = await stripeOrder("pending", "cs_1");
    await send(evt("exp", "checkout.session.expired", { id: "cs_1" }));
    expect((await orderRow(id))!.status).toBe("cancelled");
    expect(await stock(1)).toBe(5);
    expect(await emitted()).toEqual(["order.cancelled"]);
  });

  it("leaves a paid order alone", async () => {
    const id = await stripeOrder("paid", "cs_1");
    await send(evt("exp2", "checkout.session.expired", { id: "cs_1" }));
    expect((await orderRow(id))!.status).toBe("paid");
  });
});

describe("charge.refunded", () => {
  it("marks a paid order refunded when the charge is fully refunded", async () => {
    const id = await stripeOrder("paid", "cs_1");
    await env.DB.prepare("UPDATE orders SET stripe_payment_intent = 'pi_1' WHERE id = ?").bind(id).run();
    await send(evt("ref", "charge.refunded", { payment_intent: "pi_1", refunded: true }));
    expect((await orderRow(id))!.status).toBe("refunded");
    expect(await emitted()).toEqual(["order.refunded"]);
  });

  it("ignores a partial refund", async () => {
    const id = await stripeOrder("paid", "cs_1");
    await env.DB.prepare("UPDATE orders SET stripe_payment_intent = 'pi_1' WHERE id = ?").bind(id).run();
    await send(evt("part", "charge.refunded", { payment_intent: "pi_1", refunded: false }));
    expect((await orderRow(id))!.status).toBe("paid");
  });
});

describe("idempotency", () => {
  it("processes an event id once and answers the replay as a duplicate", async () => {
    await stripeOrder("pending", "cs_1");
    const body = evt("same", "checkout.session.completed", paidSession());
    await send(body);
    const again = await send(body);
    expect(await again.json()).toEqual({ received: true, duplicate: true });
    expect(await emitted()).toEqual(["order.paid"]);
  });
});

describe("order matching", () => {
  it("finds the order by metadata.order_id when its session id was never saved", async () => {
    const o = await makeOrder({ status: "pending", lines: [{ variantId: 1, qty: 1 }] });
    await send(evt("meta", "checkout.session.completed", paidSession({ metadata: { order_id: String(o.id) } })));
    expect((await orderRow(o.id))!.status).toBe("paid");
    expect(await row<{ stripe_session_id: string }>(`SELECT stripe_session_id FROM orders WHERE id = ${o.id}`)).toEqual({ stripe_session_id: "cs_1" });
  });

  it("cancels by metadata.order_id on expiry when the session id was never saved", async () => {
    await env.DB.prepare("UPDATE variants SET stock = 3 WHERE id = 1").run();
    const o = await makeOrder({ status: "pending", lines: [{ variantId: 1, qty: 2 }] });
    await send(evt("meta-exp", "checkout.session.expired", { id: "cs_1", metadata: { order_id: String(o.id) } }));
    expect((await orderRow(o.id))!.status).toBe("cancelled");
    expect(await stock(1)).toBe(5);
  });
});

describe("payment statuses and payloads", () => {
  it("accepts no_payment_required (a 100% promotion) without a payment intent", async () => {
    const id = await stripeOrder("pending", "cs_1");
    await send(evt("free", "checkout.session.completed", paidSession({ payment_status: "no_payment_required", payment_intent: null, amount_total: 0 })));
    expect(await orderRow(id)).toMatchObject({ status: "paid", total_cents: 0, stripe_payment_intent: null });
  });

  it("answers 400 to a payload over 256 KB and records nothing", async () => {
    const id = await stripeOrder("pending", "cs_1");
    const body = "x".repeat(300 * 1024);
    const res = await call("/api/payments/stripe/webhook", { method: "POST", headers: { "stripe-signature": `t=${Math.floor(Date.now() / 1000)},v1=00` }, body }, insecureEnv, recording);
    expect(res.status).toBe(400);
    expect((await orderRow(id))!.status).toBe("pending");
  });

  it("answers 400 to a correctly signed body that is not JSON", async () => {
    const body = "{not json";
    const t = Math.floor(Date.now() / 1000);
    const header = `t=${t},v1=${await sign(SECRET, t, body)}`;
    const res = await call("/api/payments/stripe/webhook", { method: "POST", headers: { "stripe-signature": header }, body }, insecureEnv, recording);
    expect(res.status).toBe(400);
    expect(await row("SELECT COUNT(*) AS n FROM stripe_events")).toEqual({ n: 0 });
  });
});

describe("transitions, concurrency and side effects", () => {
  it("treats a second completed event for a paid order as a no-op", async () => {
    await stripeOrder("pending", "cs_1");
    await send(evt("p1", "checkout.session.completed", paidSession()));
    await send(evt("p2", "checkout.session.completed", paidSession({ amount_total: 1 })));
    expect(await emitted()).toEqual(["order.paid"]);
    expect(await row<{ total_cents: number }>("SELECT total_cents FROM orders")).toEqual({ total_cents: 2290 });
  });

  it("marks a needs_review order refunded when the late charge is refunded", async () => {
    const id = await stripeOrder("needs_review", "cs_1");
    await env.DB.prepare("UPDATE orders SET stripe_payment_intent = 'pi_1' WHERE id = ?").bind(id).run();
    await send(evt("rr", "charge.refunded", { payment_intent: "pi_1", refunded: true }));
    expect((await orderRow(id))!.status).toBe("refunded");
    expect(await emitted()).toEqual(["order.refunded"]);
  });

  it("applies two concurrent deliveries of one event id exactly once", async () => {
    await stripeOrder("pending", "cs_1");
    const [a, b] = await Promise.all([send(evt("race", "checkout.session.completed", paidSession())), send(evt("race", "checkout.session.completed", paidSession()))]);
    expect([(await a.json() as { duplicate?: boolean }).duplicate, (await b.json() as { duplicate?: boolean }).duplicate].filter(Boolean)).toHaveLength(1);
    expect(await emitted()).toEqual(["order.paid"]);
  });

  it("does not call Stripe when it cancels on an expired session", async () => {
    await stripeOrder("pending", "cs_1");
    await send(evt("noexp", "checkout.session.expired", { id: "cs_1" }));
    expect(fetched.filter((u) => u.includes("/expire"))).toEqual([]);
  });
});

describe("invoice on payment", () => {
  const invoiceSettings = { series: "F", legal_name: "Shop SL", tax_id: "B12345678", address: "Calle 1", footer_note: null };
  const invoices = async (orderId: number) => (await env.DB.prepare("SELECT series, number FROM invoices WHERE order_id = ?").bind(orderId).all<{ series: string; number: number }>()).results;
  // A one-unit order whose total equals what Stripe charges: the invoice snapshot can match it.
  const payable = (sessionId: string) => stripeOrder("pending", sessionId, { lines: [{ variantId: 1, qty: 1 }] });

  it("issues exactly one invoice in the same batch as the paid transition", async () => {
    await setSetting(env.DB, "invoices", invoiceSettings);
    const id = await payable("cs_inv");
    await send(evt("inv", "checkout.session.completed", paidSession({ id: "cs_inv", amount_total: 1000 })));
    expect((await orderRow(id))!.status).toBe("paid");
    expect(await invoices(id)).toEqual([{ series: "F", number: 1 }]);
  });

  it("creates no second invoice on a duplicate delivery or a repeated completed event", async () => {
    await setSetting(env.DB, "invoices", invoiceSettings);
    const id = await payable("cs_inv2");
    const body = evt("inv-dup", "checkout.session.completed", paidSession({ id: "cs_inv2", amount_total: 1000 }));
    await send(body);
    await send(body);
    await send(evt("inv-again", "checkout.session.completed", paidSession({ id: "cs_inv2", amount_total: 1000 })));
    expect(await invoices(id)).toHaveLength(1);
  });

  it("marks the order paid without an invoice while invoice settings are missing", async () => {
    const id = await payable("cs_inv3");
    await send(evt("inv-none", "checkout.session.completed", paidSession({ id: "cs_inv3", amount_total: 1000 })));
    expect((await orderRow(id))!.status).toBe("paid");
    expect(await invoices(id)).toEqual([]);
  });

  it("leaves the invoice pending when the charged amount differs from the order (promotion code)", async () => {
    await setSetting(env.DB, "invoices", invoiceSettings);
    const id = await payable("cs_inv4");
    await send(evt("inv-promo", "checkout.session.completed", paidSession({ id: "cs_inv4", amount_total: 900 })));
    expect((await orderRow(id))!.status).toBe("paid");
    expect(await invoices(id)).toEqual([]);
  });
});

describe("invoice failure never blocks payment", () => {
  it("answers 200 and marks the order paid with no invoice when the invoice cannot be built", async () => {
    await setSetting(env.DB, "invoices", { series: "F", legal_name: "Shop SL", tax_id: "B12345678", address: "Calle 1", footer_note: null });
    // Two units on the lines but a total of one: the invoice snapshot cannot add up and must not block the payment.
    const id = await stripeOrder("pending", "cs_broken", { lines: [{ variantId: 1, qty: 2 }] });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await send(evt("broken", "checkout.session.completed", paidSession({ id: "cs_broken", amount_total: 1000 })));
    expect(res.status).toBe(200);
    expect((await orderRow(id))!.status).toBe("paid");
    expect(await row("SELECT COUNT(*) AS n FROM invoices")).toEqual({ n: 0 });
    expect(log).toHaveBeenCalledWith("invoice not issued", id, expect.stringContaining("lines add up"));
    log.mockRestore();
  });
});
