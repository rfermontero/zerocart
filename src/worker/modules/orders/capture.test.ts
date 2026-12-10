import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "../../lib/secrets";
import { setSetting } from "../../lib/settings";
import { makeOrder, seedShop } from "../checkout/fixtures";
import { insertRule } from "../rules/fixtures";
import { runOrderCron } from "./cron";

const ctx = () => {
  const waits: Promise<unknown>[] = [];
  return { waits, ctx: { waitUntil: (p: Promise<unknown>) => waits.push(p) } };
};
const past = () => Date.now() - 1000;
const future = () => Date.now() + 864e5;
const row = <T>(sql: string) => env.DB.prepare(sql).first<T>();
const status = async (id: number) => (await row<{ status: string }>(`SELECT status FROM orders WHERE id = ${id}`))!.status;
const stock = async (id: number) => (await row<{ stock: number | null }>(`SELECT stock FROM variants WHERE id = ${id}`))!.stock;
// Customer email runs also record the order event; assert only the merchant rule runs here.
const emitted = async () => (await env.DB.prepare("SELECT event FROM action_runs WHERE kind = 'rule' ORDER BY id").all<{ event: string }>()).results.map((r) => r.event);

const hhmm = (offsetMinutes: number) => {
  const d = new Date(Date.now() + offsetMinutes * 60e3);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
};
// A window that contains the current minute, and one that does not.
const openNow = () => ({ open: hhmm(-60), close: hhmm(60), tz: "UTC" });
const closedNow = () => ({ open: hhmm(120), close: hhmm(180), tz: "UTC" });

async function authorized(opts: { captureAt?: number; qty?: number; intent?: string | null } = {}) {
  const o = await makeOrder({ status: "awaiting_capture", lines: [{ variantId: 1, qty: opts.qty ?? 1 }] });
  await env.DB.prepare("UPDATE orders SET payment_method = 'stripe', stripe_payment_intent = ?, capture_at = ? WHERE id = ?")
    .bind(opts.intent === undefined ? "pi_1" : opts.intent, opts.captureAt ?? past(), o.id)
    .run();
  return o.id;
}

let calls: { url: string; method?: string; body?: unknown }[] = [];
let reply: () => Response = () => Response.json({ id: "pi_1", status: "succeeded" });
const stripeRefusal = (message: string) => () => Response.json({ error: { message, type: "invalid_request_error" } }, { status: 400 });

beforeEach(async () => {
  await seedShop();
  await env.DB.prepare("UPDATE variants SET stock = 3 WHERE id = 1").run();
  await setSetting(env.DB, "payments.stripe", {
    mode: "test", enabled: true, allowed_countries: ["ES"], collect_phone: false, allow_promotion_codes: false, statement_descriptor: null,
    secret_key: await encryptSecret(env, "sk_test_abcdefgh1234"), webhook_endpoint_id: "we_1",
  });
  for (const event of ["order.paid", "order.cancelled", "order.needs_review"]) await insertRule(env.DB, { event, action: "webhook" });
  calls = [];
  reply = () => Response.json({ id: "pi_1", status: "succeeded" });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), method: init.method, body: init.body });
    return reply();
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("cron: charge at opening", () => {
  it("captures the due authorization once the shop is open", async () => {
    await setSetting(env.DB, "hours", openNow());
    await setSetting(env.DB, "invoices", { series: "F", legal_name: "Shop SL", tax_id: "B12345678", address: "Calle 1", footer_note: null });
    const id = await authorized();
    const { ctx: c, waits } = ctx();
    await runOrderCron(env, c);
    await Promise.all(waits);

    expect(calls).toEqual([{ url: "https://api.stripe.com/v1/payment_intents/pi_1/capture", method: "POST", body: undefined }]);
    expect(await status(id)).toBe("paid");
    expect(await row(`SELECT paid_at, capture_at FROM orders WHERE id = ${id}`)).toEqual({ paid_at: expect.any(Number), capture_at: null });
    expect(await row("SELECT series, number, order_id FROM invoices")).toEqual({ series: "F", number: 1, order_id: id });
    expect(await emitted()).toEqual(["order.paid"]);
    // The stock was reserved at checkout and stays sold: capturing must not move it.
    expect(await stock(1)).toBe(3);
  });

  it("does nothing while the shop is closed", async () => {
    await setSetting(env.DB, "hours", closedNow());
    const id = await authorized();
    const { ctx: c, waits } = ctx();
    await runOrderCron(env, c);
    await Promise.all(waits);
    expect(calls).toEqual([]);
    expect(await status(id)).toBe("awaiting_capture");
  });

  it("waits for orders whose capture time has not come", async () => {
    await setSetting(env.DB, "hours", openNow());
    const id = await authorized({ captureAt: future() });
    const { ctx: c, waits } = ctx();
    await runOrderCron(env, c);
    await Promise.all(waits);
    expect(calls).toEqual([]);
    expect(await status(id)).toBe("awaiting_capture");
  });

  it("captures at most five orders per run", async () => {
    await setSetting(env.DB, "hours", openNow());
    for (let i = 0; i < 6; i++) await authorized();
    const { ctx: c, waits } = ctx();
    await runOrderCron(env, c);
    await Promise.all(waits);
    expect(calls).toHaveLength(5);
    expect(await row("SELECT COUNT(*) AS n FROM orders WHERE status = 'awaiting_capture'")).toEqual({ n: 1 });
  });

  it("charges once when Stripe says the payment was already captured", async () => {
    await setSetting(env.DB, "hours", openNow());
    reply = stripeRefusal("This PaymentIntent has already been captured.");
    const id = await authorized();
    const { ctx: c, waits } = ctx();
    await runOrderCron(env, c);
    await Promise.all(waits);
    expect(await status(id)).toBe("paid");
    expect(await emitted()).toEqual(["order.paid"]);
  });
});

describe("cron: a dead authorization", () => {
  it("cancels the order, restores its stock once and leaves it for the merchant", async () => {
    await setSetting(env.DB, "hours", openNow());
    reply = stripeRefusal("You cannot capture this PaymentIntent because it has a status of canceled.");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await authorized({ qty: 2 });
    const { ctx: c, waits } = ctx();
    await runOrderCron(env, c);
    await Promise.all(waits);

    expect(await status(id)).toBe("needs_review");
    expect(await stock(1)).toBe(5);
    expect(await row(`SELECT stock_reserved FROM orders WHERE id = ${id}`)).toEqual({ stock_reserved: 0 });
    expect(await emitted()).toEqual(["order.cancelled", "order.needs_review"]);

    // A second run finds nothing left to capture, so the stock is not given back twice.
    await runOrderCron(env, ctx().ctx);
    expect(await stock(1)).toBe(5);
    log.mockRestore();
  });

  it("keeps the order for the next run when Stripe is down", async () => {
    await setSetting(env.DB, "hours", openNow());
    reply = () => Response.json({ error: { message: "try again" } }, { status: 503 });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await authorized();
    const { ctx: c, waits } = ctx();
    await runOrderCron(env, c);
    await Promise.all(waits);
    expect(await status(id)).toBe("awaiting_capture");
    expect(await stock(1)).toBe(3);
    expect(await emitted()).toEqual([]);
    log.mockRestore();
  });

  it("keeps the order when the network fails", async () => {
    await setSetting(env.DB, "hours", openNow());
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("network down")));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await authorized();
    const { ctx: c, waits } = ctx();
    await runOrderCron(env, c);
    await Promise.all(waits);
    expect(await status(id)).toBe("awaiting_capture");
    log.mockRestore();
  });

  it("does nothing when Stripe is not configured", async () => {
    await setSetting(env.DB, "hours", openNow());
    await env.DB.prepare("DELETE FROM settings WHERE key = 'payments.stripe'").run();
    const id = await authorized();
    const { ctx: c, waits } = ctx();
    await runOrderCron(env, c);
    await Promise.all(waits);
    expect(calls).toEqual([]);
    expect(await status(id)).toBe("awaiting_capture");
  });
});
