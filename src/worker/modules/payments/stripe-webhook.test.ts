import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeOrder, seedShop } from "../checkout/fixtures";
import { encryptSecret } from "../../lib/secrets";
import { setSetting } from "../../lib/settings";
import { call } from "../checkout/fixtures";
import { insertRule } from "../rules/fixtures";

const SECRET = "whsec_test_secret";
const insecureEnv = env;
const row = <T>(sql: string) => env.DB.prepare(sql).first<T>();
const stock = async (id: number) => (await row<{ stock: number | null }>(`SELECT stock FROM variants WHERE id = ${id}`))!.stock;
const orderRow = (id: number) => row<{ status: string; total_cents: number; stripe_payment_intent: string | null; email: string; customer_name: string; phone: string; shipping: string }>(
  `SELECT status, total_cents, stripe_payment_intent, email, customer_name, phone, shipping FROM orders WHERE id = ${id}`,
);
const emitted = async () => (await env.DB.prepare("SELECT event FROM action_runs ORDER BY id").all<{ event: string }>()).results.map((r) => r.event);

async function sign(secret: string, t: number, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`)));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Sends a signed event to the webhook; the recording context lets tests await the background emits.
let waits: Promise<unknown>[] = [];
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
  vi.stubGlobal("fetch", async () => new Response("ok"));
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

  it("ignores a session that is not paid yet", async () => {
    const id = await stripeOrder("pending", "cs_1");
    await send(evt("unpaid", "checkout.session.completed", paidSession({ payment_status: "unpaid" })));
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
