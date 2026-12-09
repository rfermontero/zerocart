import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../../env";
import { handleRuleQueue } from "./queue";
import { insertOrder, insertRule, insertRun, runRow } from "./fixtures";

const message = (body: unknown) => ({ body, ack: vi.fn(), retry: vi.fn() });
const batch = (...messages: ReturnType<typeof message>[]) => ({ messages }) as unknown as MessageBatch<unknown>;
const withEnv = (overrides: Partial<Env> = {}): Env => ({ ...env, ...overrides });

afterEach(() => vi.restoreAllMocks());

describe("handleRuleQueue", () => {
  it("delivers the action, marks the run sent and acks", async () => {
    const orderId = await insertOrder(env.DB);
    const runId = await insertRun(env.DB, orderId, await insertRule(env.DB));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
    const msg = message({ runId });
    await handleRuleQueue(batch(msg), env);
    expect(await runRow(env.DB, runId)).toMatchObject({ status: "sent", attempts: 1, last_error: null });
    expect(msg.ack).toHaveBeenCalledOnce();
    expect(msg.retry).not.toHaveBeenCalled();
  });

  it("retries a transient failure with backoff and records the error", async () => {
    const orderId = await insertOrder(env.DB);
    const runId = await insertRun(env.DB, orderId, await insertRule(env.DB));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 500 }));
    const msg = message({ runId });
    await handleRuleQueue(batch(msg), env);
    expect(await runRow(env.DB, runId)).toMatchObject({ status: "retrying", attempts: 1, last_error: "webhook responded 500" });
    expect(msg.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
    expect(msg.ack).not.toHaveBeenCalled();
  });

  it("gives up after the fifth attempt", async () => {
    const orderId = await insertOrder(env.DB);
    const runId = await insertRun(env.DB, orderId, await insertRule(env.DB), "retrying", 4);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 503 }));
    const msg = message({ runId });
    await handleRuleQueue(batch(msg), env);
    expect(await runRow(env.DB, runId)).toMatchObject({ status: "failed", attempts: 5 });
    expect(msg.ack).toHaveBeenCalledOnce();
    expect(msg.retry).not.toHaveBeenCalled();
  });

  it("fails at once when the rule was deleted", async () => {
    const orderId = await insertOrder(env.DB);
    const runId = await insertRun(env.DB, orderId, null);
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const msg = message({ runId });
    await handleRuleQueue(batch(msg), env);
    expect(await runRow(env.DB, runId)).toMatchObject({ status: "failed", last_error: "rule was deleted" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(msg.ack).toHaveBeenCalledOnce();
  });

  it("does not deliver a run that is already final", async () => {
    const orderId = await insertOrder(env.DB);
    const runId = await insertRun(env.DB, orderId, await insertRule(env.DB), "sent", 1);
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const msg = message({ runId });
    await handleRuleQueue(batch(msg), env);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(msg.ack).toHaveBeenCalledOnce();
  });

  it("acks a malformed message without throwing and keeps handling the rest", async () => {
    const orderId = await insertOrder(env.DB);
    const runId = await insertRun(env.DB, orderId, await insertRule(env.DB));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
    const bad = message({ nope: true });
    const good = message({ runId });
    await handleRuleQueue(batch(bad, good), env);
    expect(bad.ack).toHaveBeenCalledOnce();
    expect(good.ack).toHaveBeenCalledOnce();
    expect(await runRow(env.DB, runId)).toMatchObject({ status: "sent" });
  });
});
