import { env } from "cloudflare:test";
import type { Env } from "../../env";
import worker from "../../index";
import { createSession, SESSION_COOKIE } from "../../lib/session";

export const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

export function call(path: string, init: RequestInit = {}, testEnv: Env = env, executionCtx = ctx) {
  return worker.fetch(new Request(`https://shop.test${path}`, init), testEnv, executionCtx);
}

export async function adminCookie(): Promise<string> {
  await env.DB.prepare("INSERT OR IGNORE INTO admins (email, created_at) VALUES ('owner@example.com', 1)").run();
  return `${SESSION_COOKIE}=${await createSession(env.DB, "owner@example.com")}`;
}

export const json = (method: string, body: unknown, cookie?: string): RequestInit => ({
  method,
  headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
  body: JSON.stringify(body),
});
