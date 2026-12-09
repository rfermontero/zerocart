import { createExecutionContext, env, SELF, waitOnExecutionContext } from "cloudflare:test";
import { expect, it } from "vitest";
import worker from "./index";

it("GET /api/health returns ok", async () => {
  const res = await SELF.fetch("https://example.com/api/health");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
});

it("the daily cron purges expired sessions", async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO admins (email, created_at) VALUES ('owner@example.com', 1)"),
    env.DB.prepare("INSERT INTO sessions (token_hash, email, created_at, expires_at) VALUES ('old', 'owner@example.com', 1, 2)"),
    env.DB.prepare("INSERT INTO sessions (token_hash, email, created_at, expires_at) VALUES ('new', 'owner@example.com', 1, 9999999999999)"),
  ]);
  const executionCtx = createExecutionContext();
  await worker.scheduled({ cron: "0 3 * * *", scheduledTime: Date.now(), noRetry() {} } as ScheduledController, env, executionCtx);
  await waitOnExecutionContext(executionCtx);
  const { results } = await env.DB.prepare("SELECT token_hash FROM sessions").all<{ token_hash: string }>();
  expect(results.map((r) => r.token_hash)).toEqual(["new"]);
});
