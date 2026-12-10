import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../../env";
import { setSetting } from "../../lib/settings";
import { CUSTOMER_EVENTS } from "./customer-email";
import { emitOrderEvent } from "./emit";
import { insertOrder, insertRule, runRow } from "./fixtures";

const withEnv = (overrides: Partial<Env> = {}): Env => ({ ...env, ...overrides });
const queue = () => ({ sendBatch: vi.fn(async () => ({ metadata: [] })) });
const ctx = () => {
  const pending: Promise<unknown>[] = [];
  return { waitUntil: (p: Promise<unknown>) => void pending.push(p), settle: () => Promise.all(pending) };
};
const runs = () => env.DB.prepare("SELECT id, rule_id, status FROM action_runs ORDER BY id").all<{ id: number; rule_id: number; status: string }>();

// Rule tests run without customer emails (they are on by default); the customer block below turns them on.
const customerEmailsOff = () => Object.fromEntries(CUSTOMER_EVENTS.map((e) => [e, { enabled: false, subject: "s", body_md: "b" }]));
beforeEach(async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
  await setSetting(env.DB, "email.customer", { locale: "en", brand: {}, events: customerEmailsOff() });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("emitOrderEvent", () => {
  it("queues one run per enabled rule of the event and enqueues the run ids", async () => {
    const orderId = await insertOrder(env.DB);
    const paid = await insertRule(env.DB, { event: "order.paid" });
    await insertRule(env.DB, { event: "order.paid", enabled: 0 });
    await insertRule(env.DB, { event: "order.shipped" });
    const q = queue();
    await emitOrderEvent(withEnv({ ACTIONS: q as unknown as Env["ACTIONS"] }), ctx(), "order.paid", orderId);
    const { results } = await runs();
    expect(results).toEqual([{ id: results[0].id, rule_id: paid, status: "queued" }]);
    expect(q.sendBatch).toHaveBeenCalledWith([{ body: { runId: results[0].id }, delaySeconds: 0 }]);
  });

  it("delays a respect_hours rule until the store opens", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-10T22:00:00Z")); // 23:00 Madrid, closed
    await setSetting(env.DB, "hours", { open: "08:00", close: "22:00", tz: "Europe/Madrid" });
    const orderId = await insertOrder(env.DB);
    await insertRule(env.DB, { respect_hours: 1 });
    const q = queue();
    await emitOrderEvent(withEnv({ ACTIONS: q as unknown as Env["ACTIONS"] }), ctx(), "order.paid", orderId);
    expect(q.sendBatch).toHaveBeenCalledWith([expect.objectContaining({ delaySeconds: 9 * 3600 })]);
  });

  it("runs inline with no retries when the queue is not bound", async () => {
    const orderId = await insertOrder(env.DB);
    await insertRule(env.DB, { config: { url: "https://erp.example.com/hook", secret: "s" } });
    const c = ctx();
    await emitOrderEvent(withEnv({ ACTIONS: undefined }), c, "order.paid", orderId);
    await c.settle();
    const [run] = (await runs()).results;
    expect(await runRow(env.DB, run.id)).toMatchObject({ status: "sent", attempts: 1 });
  });

  it("marks an inline run failed after one attempt, without retrying", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(null, { status: 500 }));
    const orderId = await insertOrder(env.DB);
    await insertRule(env.DB);
    const c = ctx();
    await emitOrderEvent(withEnv({ ACTIONS: undefined }), c, "order.paid", orderId);
    await c.settle();
    const [run] = (await runs()).results;
    expect(await runRow(env.DB, run.id)).toMatchObject({ status: "failed", attempts: 1, last_error: "webhook responded 500" });
  });

  it("never throws into the order flow: a failed enqueue falls back to inline delivery", async () => {
    const orderId = await insertOrder(env.DB);
    await insertRule(env.DB);
    const q = { sendBatch: vi.fn(async () => { throw new Error("queue down"); }) };
    const c = ctx();
    await expect(emitOrderEvent(withEnv({ ACTIONS: q as unknown as Env["ACTIONS"] }), c, "order.paid", orderId)).resolves.toBeUndefined();
    await c.settle();
    const [run] = (await runs()).results;
    expect(run.status).toBe("sent");
  });
});

describe("invalid hours", () => {
  it("still queues every rule, sending now, when the hours setting cannot be evaluated", async () => {
    await setSetting(env.DB, "hours", { open: "08:00", close: "22:00", tz: "Mars/Olympus" });
    const orderId = await insertOrder(env.DB);
    await insertRule(env.DB, { respect_hours: 1 });
    await insertRule(env.DB);
    const q = queue();
    await emitOrderEvent(withEnv({ ACTIONS: q as unknown as Env["ACTIONS"] }), ctx(), "order.paid", orderId);
    expect((await runs()).results).toHaveLength(2);
    expect(q.sendBatch).toHaveBeenCalledWith([
      expect.objectContaining({ delaySeconds: 0 }),
      expect.objectContaining({ delaySeconds: 0 }),
    ]);
  });
});

describe("customer emails", () => {
  const customerRuns = () => env.DB.prepare("SELECT kind, rule_id, event, status FROM action_runs WHERE kind = 'customer_email'").all();
  const turnOn = (events: Record<string, object> = {}) =>
    setSetting(env.DB, "email.customer", { locale: "en", brand: {}, events: { ...customerEmailsOff(), ...events } });

  it("queues one customer run for an enabled event when the order has an email, without a rule", async () => {
    await turnOn({ "order.paid": { enabled: true, subject: "s", body_md: "b" } });
    const orderId = await insertOrder(env.DB);
    const q = queue();
    await emitOrderEvent(withEnv({ ACTIONS: q as unknown as Env["ACTIONS"] }), ctx(), "order.paid", orderId);
    const { results } = await customerRuns();
    expect(results).toEqual([{ kind: "customer_email", rule_id: null, event: "order.paid", status: "queued" }]);
    expect(q.sendBatch).toHaveBeenCalledWith([{ body: { runId: expect.any(Number) }, delaySeconds: 0 }]);
  });

  it("queues nothing when the order has no email", async () => {
    await env.DB.prepare("UPDATE orders SET email = NULL").run();
    const orderId = await insertOrder(env.DB);
    await emitOrderEvent(withEnv({ ACTIONS: queue() as unknown as Env["ACTIONS"] }), ctx(), "order.paid", orderId);
    expect((await customerRuns()).results).toHaveLength(0);
  });

  it("queues nothing for a disabled template or an event without a customer email", async () => {
    const orderId = await insertOrder(env.DB);
    await emitOrderEvent(withEnv({ ACTIONS: queue() as unknown as Env["ACTIONS"] }), ctx(), "order.paid", orderId);
    await emitOrderEvent(withEnv({ ACTIONS: queue() as unknown as Env["ACTIONS"] }), ctx(), "order.needs_review", orderId);
    expect((await customerRuns()).results).toHaveLength(0);
  });

  it("queues a default-enabled customer run when no template was saved", async () => {
    await env.DB.prepare("DELETE FROM settings WHERE key = 'email.customer'").run();
    const orderId = await insertOrder(env.DB);
    await emitOrderEvent(withEnv({ ACTIONS: queue() as unknown as Env["ACTIONS"] }), ctx(), "order.shipped", orderId);
    expect((await customerRuns()).results).toHaveLength(1);
  });
});
