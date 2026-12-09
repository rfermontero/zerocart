import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { getSetting, setSetting } from "./settings";

describe("settings", () => {
  it("returns the fallback when the key is missing", async () => {
    expect(await getSetting(env.DB, "missing", { a: 1 })).toEqual({ a: 1 });
  });

  it("stores JSON and overwrites on repeated set", async () => {
    await setSetting(env.DB, "store", { name: "A" });
    await setSetting(env.DB, "store", { name: "B" });
    expect(await getSetting(env.DB, "store", null)).toEqual({ name: "B" });
  });
});
