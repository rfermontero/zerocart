import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { makeOrder, seedShop } from "../checkout/fixtures";
import { runOrderCron } from "./cron";
import { encryptSecret } from "../../lib/secrets";
import { setSetting } from "../../lib/settings";
import { vi, afterEach } from "vitest";

const ctx = { waitUntil() {} };
const past = () => Date.now() - 1000;
const future = () => Date.now() + 864e5;
const stock = async (id: number) => (await env.DB.prepare("SELECT stock FROM variants WHERE id = ?").bind(id).first<{ stock: number | null }>())!.stock;
const status = async (id: number) => (await env.DB.prepare("SELECT status FROM orders WHERE id = ?").bind(id).first<{ status: string }>())!.status;

beforeEach(async () => {
  await seedShop();
  await env.DB.prepare("UPDATE variants SET stock = 3 WHERE id = 1").run();
});

describe("runOrderCron", () => {
  it("cancels expired awaiting_payment orders and restores their stock", async () => {
    const o = await makeOrder({ expiresAt: past(), lines: [{ variantId: 1, qty: 2 }] });
    await runOrderCron(env, ctx);
    expect(await status(o.id)).toBe("cancelled");
    expect(await stock(1)).toBe(5);
  });

  it("cancels expired pending Stripe orders and restores their stock too", async () => {
    const o = await makeOrder({ status: "pending", expiresAt: past(), lines: [{ variantId: 1, qty: 2 }] });
    await runOrderCron(env, ctx);
    expect(await status(o.id)).toBe("cancelled");
    expect(await stock(1)).toBe(5);
  });

  it("leaves unexpired and paid orders alone", async () => {
    const fresh = await makeOrder({ expiresAt: future(), lines: [{ variantId: 1, qty: 1 }] });
    const paid = await makeOrder({ status: "paid", expiresAt: past(), lines: [{ variantId: 1, qty: 1 }] });
    await runOrderCron(env, ctx);
    expect(await status(fresh.id)).toBe("awaiting_payment");
    expect(await status(paid.id)).toBe("paid");
    expect(await stock(1)).toBe(3);
  });

  it("cancels an expired order that never reserved stock without touching stock", async () => {
    const o = await makeOrder({ reserved: false, expiresAt: past(), lines: [{ variantId: 1, qty: 2 }] });
    await runOrderCron(env, ctx);
    expect(await status(o.id)).toBe("cancelled");
    expect(await stock(1)).toBe(3);
  });

  it("processes at most 10 orders per run", async () => {
    for (let i = 0; i < 12; i++) await makeOrder({ expiresAt: past() });
    await runOrderCron(env, ctx);
    const { n } = (await env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE status = 'cancelled'").first<{ n: number }>())!;
    expect(n).toBe(10);
  });

  it("restores stock for several expired orders that share a variant", async () => {
    await makeOrder({ expiresAt: past(), lines: [{ variantId: 1, qty: 1 }] });
    await makeOrder({ expiresAt: past(), lines: [{ variantId: 1, qty: 2 }] });
    await runOrderCron(env, ctx);
    expect(await stock(1)).toBe(6);
  });

  it("emits order.cancelled per cancelled order through waitUntil, without letting one failure stop the run", async () => {
    const waits: Promise<unknown>[] = [];
    const recording = { waitUntil: (p: Promise<unknown>) => waits.push(p) };
    const a = await makeOrder({ expiresAt: past() });
    const b = await makeOrder({ expiresAt: past() });
    await runOrderCron(env, recording);
    expect(waits).toHaveLength(2);
    await expect(Promise.allSettled(waits)).resolves.toEqual([{ status: "fulfilled", value: undefined }, { status: "fulfilled", value: undefined }]);
    expect(await status(a.id)).toBe("cancelled");
    expect(await status(b.id)).toBe("cancelled");
  });
});

describe("runOrderCron and the Stripe session", () => {
  let fetched: { url: string; method?: string }[] = [];
  beforeEach(async () => {
    fetched = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
      fetched.push({ url: String(input), method: init.method });
      return Response.json({ id: "cs_1", status: "expired" });
    });
    await setSetting(env.DB, "payments.stripe", {
      mode: "test", enabled: true, allowed_countries: ["ES"], collect_phone: false, allow_promotion_codes: false, statement_descriptor: null,
      secret_key: await encryptSecret(env, "sk_test_abcdefgh1234"), webhook_endpoint_id: "we_1",
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("expires the Stripe session of a pending order it cancels, in the background", async () => {
    const o = await makeOrder({ status: "pending", expiresAt: past(), lines: [{ variantId: 1, qty: 2 }] });
    await env.DB.prepare("UPDATE orders SET stripe_session_id = 'cs_1', payment_method = 'stripe' WHERE id = ?").bind(o.id).run();
    const waits: Promise<unknown>[] = [];
    await runOrderCron(env, { waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    expect(await status(o.id)).toBe("cancelled");
    expect(fetched).toEqual([{ url: "https://api.stripe.com/v1/checkout/sessions/cs_1/expire", method: "POST" }]);
  });

  it("calls Stripe for nothing when it cancels a manual order", async () => {
    await makeOrder({ status: "awaiting_payment", expiresAt: past() });
    const waits: Promise<unknown>[] = [];
    await runOrderCron(env, { waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    expect(fetched).toEqual([]);
  });
});
