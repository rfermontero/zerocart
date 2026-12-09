import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminCookie, call, makeOrder, ORIGIN, seedShop } from "../checkout/fixtures";
import { encryptSecret } from "../../lib/secrets";
import { setSetting } from "../../lib/settings";

let cookie: string;
let calls: { url: URL; init: RequestInit }[] = [];
let reply: () => Response;

beforeEach(async () => {
  await seedShop();
  cookie = await adminCookie();
  await setSetting(env.DB, "payments.stripe", {
    mode: "test", enabled: true, allowed_countries: ["ES"], collect_phone: false, allow_promotion_codes: false, statement_descriptor: null,
    secret_key: await encryptSecret(env, "sk_test_abcdefgh1234"), secret_key_hint: "sk_test_…1234", webhook_endpoint_id: "we_1",
  });
  calls = [];
  reply = () => Response.json({ id: "re_1", status: "succeeded" });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: new URL(String(input)), init });
    return reply();
  });
});
afterEach(() => vi.unstubAllGlobals());

const refund = (id: number, withCookie = cookie) => call(`/api/orders/${id}/refund`, { method: "POST", headers: { cookie: withCookie, origin: ORIGIN } });
const status = async (id: number) => (await env.DB.prepare("SELECT status FROM orders WHERE id = ?").bind(id).first<{ status: string }>())!.status;
async function stripeOrder(status: string, pi: string | null = "pi_1", method = "stripe") {
  const o = await makeOrder({ status });
  await env.DB.prepare("UPDATE orders SET stripe_payment_intent = ?, payment_method = ? WHERE id = ?").bind(pi, method, o.id).run();
  return o.id;
}

describe("POST /api/orders/:id/refund", () => {
  it("requires an admin session and a matching Origin", async () => {
    const id = await stripeOrder("paid");
    expect((await call(`/api/orders/${id}/refund`, { method: "POST", headers: { origin: ORIGIN } })).status).toBe(401);
    expect((await call(`/api/orders/${id}/refund`, { method: "POST", headers: { cookie } })).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("refunds the payment intent through Stripe once and marks the order refunded", async () => {
    const id = await stripeOrder("paid");
    const res = await refund(id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id });
    expect(await status(id)).toBe("refunded");
    expect(calls).toHaveLength(1);
    expect(calls[0].url.pathname).toBe("/v1/refunds");
    expect(calls[0].init.body).toBe("payment_intent=pi_1");
    expect(new Headers(calls[0].init.headers).get("idempotency-key")).toBe(`refund-${id}`);
  });

  it("accepts a needs_review order", async () => {
    const id = await stripeOrder("needs_review");
    expect((await refund(id)).status).toBe(200);
    expect(await status(id)).toBe("refunded");
  });

  it.each([
    ["a pending order", () => stripeOrder("pending")],
    ["an order paid by bank transfer", () => stripeOrder("paid", "pi_1", "transfer")],
    ["an order without a payment intent", () => stripeOrder("paid", null)],
    ["an already refunded order", () => stripeOrder("refunded")],
  ])("rejects %s with 409 without calling Stripe", async (_, make) => {
    const id = await make();
    const res = await refund(id);
    expect(res.status).toBe(409);
    expect(calls).toHaveLength(0);
  });

  it("returns 404 for an unknown order", async () => {
    expect((await refund(999)).status).toBe(404);
  });

  it("keeps the order unchanged when Stripe refuses", async () => {
    const id = await stripeOrder("paid");
    reply = () => Response.json({ error: { message: "Charge has already been refunded" } }, { status: 400 });
    const res = await refund(id);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "stripe_error", message: "Charge has already been refunded" });
    expect(await status(id)).toBe("paid");
  });
});
