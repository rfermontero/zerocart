import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { setSetting } from "../../lib/settings";
import { call, seedShop } from "./fixtures";

beforeEach(async () => {
  await seedShop();
  await setSetting(env.DB, "payments.manual", [
    { id: "transfer", name: "Bank transfer", instructions_md: "x", surcharge_cents: 0, enabled: true },
    { id: "cod", name: "Cash", instructions_md: "x", surcharge_cents: 250, enabled: false },
  ]);
  await setSetting(env.DB, "shipping.rates", [{ id: "std", name: "Standard", countries: ["ES"], price_cents: 490 }]);
});

describe("GET /api/checkout/config", () => {
  it("lists only enabled methods, shipping rates and the Turnstile site key", async () => {
    const res = await call("/api/checkout/config");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      methods: [{ id: "transfer", name: "Bank transfer", surcharge_cents: 0 }],
      shipping_rates: [{ id: "std", name: "Standard", countries: ["ES"], price_cents: 490 }],
      terms_page_slug: null,
      turnstile_site_key: null,
    });
  });

  it("never exposes instructions or the Turnstile secret", async () => {
    const text = await (await call("/api/checkout/config")).text();
    expect(text).not.toContain("instructions_md");
    expect(text).not.toContain("secret");
  });
});

describe("GET /api/checkout/stock", () => {
  it("returns available units, null for untracked stock and omits unknown or inactive variants", async () => {
    const res = await call("/api/checkout/stock?ids=1,2,3,4,999");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ 1: 5, 2: null, 3: 1 });
  });

  it("is cacheable for 30 seconds", async () => {
    expect((await call("/api/checkout/stock?ids=1")).headers.get("cache-control")).toBe("max-age=30");
  });

  it.each(["", "abc", "0", "1,,2", "1;DROP", Array.from({ length: 51 }, (_, i) => i + 1).join(",")])(
    "rejects invalid ids %j",
    async (ids) => {
      expect((await call(`/api/checkout/stock?ids=${encodeURIComponent(ids)}`)).status).toBe(ids === "" ? 200 : 400);
    },
  );
});
