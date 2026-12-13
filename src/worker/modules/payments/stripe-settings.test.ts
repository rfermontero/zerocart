import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminCookie, call, json, ORIGIN } from "../checkout/fixtures";
import { getSetting, setSetting } from "../../lib/settings";

const valid = {
  mode: "test",
  enabled: false,
  allowed_countries: ["ES", "FR"],
  collect_phone: true,
  allow_promotion_codes: false,
  statement_descriptor: "ZEROCART",
  payment_methods: ["card"],
  secret_key: "sk_test_abcdefghijklmnop4f2a",
};

// Fake Stripe: records every request made to api.stripe.com.
let calls: { url: URL; init: RequestInit }[] = [];
let reply: (url: URL, init: RequestInit) => Response | Promise<Response>;
const defaultReply = (url: URL, init: RequestInit) => {
  if (init.method === "DELETE") return Response.json({ deleted: true });
  if (url.pathname === "/v1/balance") return Response.json({ livemode: false });
  return Response.json({ id: "we_new", secret: "whsec_new" });
};

beforeEach(() => {
  calls = [];
  reply = defaultReply;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    return reply(url, init);
  });
});
afterEach(() => vi.unstubAllGlobals());

const put = (body: unknown, cookie: string) => call("/api/payments/stripe", json("PUT", body, cookie));
const stored = async () => (await getSetting<Record<string, unknown> | null>(env.DB, "payments.stripe", null));
const webhookCalls = () => calls.filter((c) => c.url.pathname === "/v1/webhook_endpoints");

describe("payments.stripe admin API auth", () => {
  it("requires an admin session", async () => {
    expect((await call("/api/payments/stripe")).status).toBe(401);
    expect((await call("/api/payments/stripe", json("PUT", valid))).status).toBe(401);
    expect((await call("/api/payments/stripe/test", { method: "POST", headers: { origin: ORIGIN } })).status).toBe(401);
  });

  it("rejects state changes without a matching Origin", async () => {
    const cookie = await adminCookie();
    const noOrigin = { method: "PUT", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(valid) };
    expect((await call("/api/payments/stripe", noOrigin)).status).toBe(403);
    expect((await call("/api/payments/stripe/test", { method: "POST", headers: { cookie } })).status).toBe(403);
    expect(calls).toHaveLength(0);
  });
});

describe("GET /api/payments/stripe", () => {
  it("returns defaults with no key before anything is saved", async () => {
    const cookie = await adminCookie();
    expect(await (await call("/api/payments/stripe", { headers: { cookie } })).json()).toEqual({
      mode: "test",
      enabled: false,
      allowed_countries: ["ES"],
      collect_phone: false,
      allow_promotion_codes: false,
      statement_descriptor: null,
      payment_methods: ["card"],
      age_consent_text: null,
      secret_key: null,
    });
  });
});

describe("PUT /api/payments/stripe", () => {
  it("stores the key encrypted, creates the webhook endpoint and returns only the masked key", async () => {
    const cookie = await adminCookie();
    const res = await put(valid, cookie);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      mode: "test",
      enabled: false,
      allowed_countries: ["ES", "FR"],
      collect_phone: true,
      allow_promotion_codes: false,
      statement_descriptor: "ZEROCART",
      payment_methods: ["card"],
      age_consent_text: null,
      secret_key: "sk_test_…4f2a",
    });
    expect(JSON.stringify(body)).not.toContain("abcdefghijklmnop");
    expect(JSON.stringify(body)).not.toContain("whsec");

    const row = JSON.stringify(await stored());
    expect(row).not.toContain("abcdefghijklmnop");
    expect((await stored())!.secret_key).toMatch(/^v1:/);
    expect(await getSetting(env.DB, "payments.stripe.webhook_secret", null)).toMatch(/^v1:/);
    expect(await getSetting(env.DB, "payments.stripe.webhook_secret", null)).not.toContain("whsec");
  });

  it("creates the webhook endpoint at this store's origin for the events the Worker handles", async () => {
    await put(valid, await adminCookie());
    expect(webhookCalls()).toHaveLength(1);
    const { init } = webhookCalls()[0];
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer sk_test_abcdefghijklmnop4f2a");
    expect(decodeURIComponent(String(init.body))).toBe(
      "url=https://shop.test/api/payments/stripe/webhook&enabled_events[0]=checkout.session.completed&enabled_events[1]=checkout.session.expired&enabled_events[2]=charge.refunded",
    );
  });

  it("keeps the stored key and does not touch Stripe when secret_key is omitted", async () => {
    const cookie = await adminCookie();
    await put(valid, cookie);
    calls = [];
    const res = await put({ ...valid, secret_key: undefined, enabled: true, allowed_countries: ["ES"] }, cookie);
    expect(await res.json()).toMatchObject({ enabled: true, secret_key: "sk_test_…4f2a" });
    expect(calls).toHaveLength(0);
  });

  it("replaces the old webhook endpoint with the old key when the key changes", async () => {
    const cookie = await adminCookie();
    reply = () => Response.json({ id: "we_old", secret: "whsec_old" });
    await put(valid, cookie);
    calls = [];
    reply = defaultReply;
    await put({ ...valid, secret_key: "sk_test_newnewnewnewnew1234" }, cookie);

    const deletion = calls.find((c) => c.init.method === "DELETE")!;
    expect(deletion.url.pathname).toBe("/v1/webhook_endpoints/we_old");
    expect(new Headers(deletion.init.headers).get("authorization")).toBe("Bearer sk_test_abcdefghijklmnop4f2a");
    expect(webhookCalls().map((c) => c.init.method)).toEqual(["POST"]);
    expect((await stored())!.webhook_endpoint_id).toBe("we_new");
    expect(await getSetting(env.DB, "payments.stripe.webhook_secret", null)).toMatch(/^v1:/);
  });

  it("deletes the old endpoint only after the new configuration is saved", async () => {
    const cookie = await adminCookie();
    reply = () => Response.json({ id: "we_old", secret: "whsec_old" });
    await put(valid, cookie);
    const seen: (string | undefined)[] = [];
    reply = async (url, init) => {
      if (init.method === "DELETE") seen.push((await stored())!.webhook_endpoint_id as string);
      return defaultReply(url, init);
    };
    await put({ ...valid, secret_key: "sk_test_newnewnewnewnew1234" }, cookie);
    expect(seen).toEqual(["we_new"]);
    expect(await getSetting(env.DB, "payments.stripe.webhook_secret", null)).toMatch(/^v1:/);
  });

  it("keeps the previous configuration when Stripe rejects the new key", async () => {
    const cookie = await adminCookie();
    await put(valid, cookie);
    reply = () => Response.json({ error: { message: "Invalid API Key provided" } }, { status: 401 });
    const res = await put({ ...valid, secret_key: "sk_test_rejectedrejected1234", statement_descriptor: "OTHER" }, cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid API Key provided" });
    expect((await stored())!.statement_descriptor).toBe("ZEROCART");
    expect((await stored())!.secret_key_hint).toBe("sk_test_…4f2a");
  });

  it("accepts restricted keys that match the mode", async () => {
    const cookie = await adminCookie();
    const res = await put({ ...valid, mode: "live", secret_key: "rk_live_abcdefgh9999" }, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ mode: "live", secret_key: "rk_live_…9999" });
  });

  it("refuses to switch mode without a key for the new mode", async () => {
    const cookie = await adminCookie();
    await put(valid, cookie);
    expect((await put({ ...valid, mode: "live", secret_key: undefined }, cookie)).status).toBe(400);
  });

  it("refuses to enable Stripe before a key is saved", async () => {
    expect((await put({ ...valid, enabled: true, secret_key: undefined }, await adminCookie())).status).toBe(400);
  });

  it.each([
    ["a live key in test mode", { secret_key: "sk_live_abcdefgh1234" }],
    ["a key with an unknown prefix", { secret_key: "pk_test_abcdefgh1234" }],
    ["an unknown mode", { mode: "sandbox" }],
    ["a lowercase country", { allowed_countries: ["es"] }],
    ["no countries", { allowed_countries: [] }],
    ["a statement descriptor over 22 characters", { statement_descriptor: "A".repeat(23) }],
    ["a statement descriptor with forbidden characters", { statement_descriptor: "SHOP<script>" }],
    ["a statement descriptor without a letter", { statement_descriptor: "12345" }],
    ["a non-boolean enabled", { enabled: "yes" }],
    ["an age consent text over 300 characters", { age_consent_text: "A".repeat(301) }],
    ["an unknown payment method", { payment_methods: ["card", "google_pay"] }],
    ["no payment methods", { payment_methods: [] }],
    ["too many payment methods", { payment_methods: Array(9).fill("card") }],
  ])("rejects %s without calling Stripe", async (_, change) => {
    const res = await put({ ...valid, ...change }, await adminCookie());
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
    expect(await stored()).toBeNull();
  });
  it("accepts bizum with a EUR currency", async () => {
    const cookie = await adminCookie();
    const res = await put({ ...valid, payment_methods: ["card", "bizum"] }, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ payment_methods: ["card", "bizum"] });
  });

  it("rejects bizum with a non-EUR store currency without calling Stripe", async () => {
    const cookie = await adminCookie();
    await setSetting(env.DB, "store", { currency: "USD" });
    const res = await put({ ...valid, payment_methods: ["card", "bizum"] }, cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "bizum requires the store currency to be EUR" });
    expect(calls).toHaveLength(0);
  });
});

describe("POST /api/payments/stripe/test", () => {
  it("reports ok when Stripe answers for the same mode", async () => {
    const cookie = await adminCookie();
    await put(valid, cookie);
    calls = [];
    const res = await call("/api/payments/stripe/test", { method: "POST", headers: { cookie, origin: ORIGIN } });
    expect(await res.json()).toEqual({ ok: true });
    expect(calls.at(-1)!.url.pathname).toBe("/v1/balance");
  });

  it("reports a key of the other mode", async () => {
    const cookie = await adminCookie();
    await put({ ...valid, mode: "live", secret_key: "sk_live_abcdefgh1234" }, cookie);
    reply = () => Response.json({ livemode: false });
    const res = await call("/api/payments/stripe/test", { method: "POST", headers: { cookie, origin: ORIGIN } });
    expect(await res.json()).toEqual({ ok: false, error: "key does not match the selected mode" });
  });

  it("reports Stripe's error message", async () => {
    const cookie = await adminCookie();
    await put(valid, cookie);
    reply = () => Response.json({ error: { message: "Revoked" } }, { status: 401 });
    const res = await call("/api/payments/stripe/test", { method: "POST", headers: { cookie, origin: ORIGIN } });
    expect(await res.json()).toEqual({ ok: false, error: "Revoked" });
  });

  it("answers 409 when no key is saved", async () => {
    const res = await call("/api/payments/stripe/test", { method: "POST", headers: { cookie: await adminCookie(), origin: ORIGIN } });
    expect(res.status).toBe(409);
    expect(calls).toHaveLength(0);
  });
});
