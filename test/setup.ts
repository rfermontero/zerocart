import { applyD1Migrations, env, type D1Migration } from "cloudflare:test";
import { afterEach, beforeEach, vi } from "vitest";
import type { Env as ZcEnv } from "../src/worker/env";

declare global {
  namespace Cloudflare {
    interface Env extends ZcEnv {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

beforeEach(async () => {
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT GLOB '_cf_*' AND name <> 'd1_migrations'",
  ).all<{ name: string }>();
  await env.DB.batch([
    env.DB.prepare("PRAGMA defer_foreign_keys = ON"),
    ...results.map((r) => env.DB.prepare(`DELETE FROM "${r.name}"`)),
  ]);
});

// A fetch a test does not mock fails here instead of reaching the network (background work can outlive a test).
beforeEach(() => {
  vi.stubGlobal("fetch", (input: RequestInfo | URL) => Promise.reject(new Error(`unmocked fetch: ${String(input instanceof Request ? input.url : input)}`)));
});
afterEach(() => vi.unstubAllGlobals());
