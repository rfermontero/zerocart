import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { adminCookie, call, json, ORIGIN } from "../checkout/fixtures";

const method = { id: "transfer", name: "Bank transfer", instructions_md: "Pay to **ES00**", surcharge_cents: 0, enabled: true };
const rate = { id: "std", name: "Standard", countries: ["ES"], price_cents: 490 };

describe("payment settings admin API", () => {
  it.each(["/api/payments/manual", "/api/payments/shipping", "/api/payments/options"])("%s requires an admin session", async (path) => {
    expect((await call(path)).status).toBe(401);
    expect((await call(path, json("PUT", {}))).status).toBe(401);
  });

  it("returns defaults before anything is saved", async () => {
    const cookie = await adminCookie();
    expect(await (await call("/api/payments/manual", { headers: { cookie } })).json()).toEqual({ methods: [] });
    expect(await (await call("/api/payments/options", { headers: { cookie } })).json()).toEqual({
      options: { expiry_days: 3, terms_page_slug: null },
    });
  });

  it("saves manual methods and returns the normalised list", async () => {
    const cookie = await adminCookie();
    const res = await call("/api/payments/manual", json("PUT", { methods: [{ ...method, extra: "dropped" }] }, cookie));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ methods: [method] });
    const stored = await env.DB.prepare("SELECT value FROM settings WHERE key = 'payments.manual'").first<{ value: string }>();
    expect(JSON.parse(stored!.value)).toEqual([method]);
  });

  it.each([
    ["an empty name", { ...method, name: "  " }],
    ["an id with uppercase letters", { ...method, id: "Bank" }],
    ["a negative surcharge", { ...method, surcharge_cents: -1 }],
    ["a non-boolean enabled", { ...method, enabled: "yes" }],
  ])("rejects manual methods with %s", async (_, bad) => {
    const cookie = await adminCookie();
    const res = await call("/api/payments/manual", json("PUT", { methods: [bad] }, cookie));
    expect(res.status).toBe(400);
  });

  it("rejects duplicate manual method ids", async () => {
    const cookie = await adminCookie();
    const res = await call("/api/payments/manual", json("PUT", { methods: [method, { ...method, name: "B" }] }, cookie));
    expect(res.status).toBe(400);
  });

  it("rejects malformed JSON", async () => {
    const cookie = await adminCookie();
    const res = await call("/api/payments/manual", { method: "PUT", headers: { cookie, origin: ORIGIN }, body: "{nope" });
    expect(res.status).toBe(400);
  });

  it("saves shipping rates with optional bounds", async () => {
    const cookie = await adminCookie();
    const full = { ...rate, id: "express", min_subtotal_cents: 0, max_subtotal_cents: 5000, free_over_cents: 10000 };
    const res = await call("/api/payments/shipping", json("PUT", { rates: [full, rate] }, cookie));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rates: [full, rate] });
  });

  it.each([
    ["a lowercase country", { ...rate, countries: ["es"] }],
    ["an empty country list", { ...rate, countries: [] }],
    ["min above max", { ...rate, min_subtotal_cents: 900, max_subtotal_cents: 100 }],
    ["a negative price", { ...rate, price_cents: -5 }],
  ])("rejects shipping rates with %s", async (_, bad) => {
    const cookie = await adminCookie();
    expect((await call("/api/payments/shipping", json("PUT", { rates: [bad] }, cookie))).status).toBe(400);
  });

  it("saves checkout options and rejects an expiry outside 1-30 days", async () => {
    const cookie = await adminCookie();
    const ok = await call("/api/payments/options", json("PUT", { options: { expiry_days: 7, terms_page_slug: "terms" } }, cookie));
    expect(await ok.json()).toEqual({ options: { expiry_days: 7, terms_page_slug: "terms" } });
    const bad = await call("/api/payments/options", json("PUT", { options: { expiry_days: 0, terms_page_slug: null } }, cookie));
    expect(bad.status).toBe(400);
  });
});
