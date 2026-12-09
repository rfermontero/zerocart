import { afterEach, describe, expect, it, vi } from "vitest";
import { formEncode, stripeRequest, StripeError, verifyStripeSignature } from "./stripe";

const SECRET = "whsec_test_secret";
const NOW = 1_800_000_000_000;
const BODY = '{"id":"evt_1"}';

async function sign(secret: string, t: number, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`)));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const header = async (t: number, secret = SECRET, body = BODY) => `t=${t},v1=${await sign(secret, t, body)}`;

describe("formEncode", () => {
  it("uses Stripe's bracket notation and skips null and undefined", () => {
    const body = formEncode({
      mode: "payment",
      line_items: [{ quantity: 2, price_data: { currency: "eur", unit_amount: 1000 } }],
      metadata: { order_id: 7 },
      skipped: undefined,
      none: null,
    });
    expect(decodeURIComponent(body)).toBe(
      "mode=payment&line_items[0][quantity]=2&line_items[0][price_data][currency]=eur&line_items[0][price_data][unit_amount]=1000&metadata[order_id]=7",
    );
  });
});

describe("verifyStripeSignature", () => {
  const t = NOW / 1000;

  it("accepts a valid signature", async () => {
    expect(await verifyStripeSignature(SECRET, await header(t), BODY, NOW)).toBe(true);
  });

  it("accepts when any of several v1 signatures matches", async () => {
    const valid = await sign(SECRET, t, BODY);
    expect(await verifyStripeSignature(SECRET, `t=${t},v1=${"0".repeat(64)},v1=${valid}`, BODY, NOW)).toBe(true);
  });

  it("rejects a signature made with another secret", async () => {
    expect(await verifyStripeSignature(SECRET, await header(t, "whsec_other"), BODY, NOW)).toBe(false);
  });

  it("rejects a body that was changed after signing", async () => {
    expect(await verifyStripeSignature(SECRET, await header(t), '{"id":"evt_2"}', NOW)).toBe(false);
  });

  it("accepts a valid signature next to an entry that is not valid hex", async () => {
    const valid = await sign(SECRET, t, BODY);
    expect(await verifyStripeSignature(SECRET, `t=${t},v1=zz,v1=${valid}`, BODY, NOW)).toBe(true);
  });

  it("rejects timestamps outside the 5 minute tolerance, past or future", async () => {
    expect(await verifyStripeSignature(SECRET, await header(t - 301), BODY, NOW)).toBe(false);
    expect(await verifyStripeSignature(SECRET, await header(t + 301), BODY, NOW)).toBe(false);
  });

  it("accepts a timestamp within the tolerance", async () => {
    expect(await verifyStripeSignature(SECRET, await header(t - 240), BODY, NOW)).toBe(true);
  });

  it.each([
    ["no header", null],
    ["no v1 signature", `t=${t}`],
    ["no timestamp", `v1=${"0".repeat(64)}`],
    ["a non-numeric timestamp", `t=abc,v1=${"0".repeat(64)}`],
    ["a non-hex signature", `t=${t},v1=zz`],
  ])("rejects %s", async (_, value) => {
    expect(await verifyStripeSignature(SECRET, value, BODY, NOW)).toBe(false);
  });
});

describe("stripeRequest", () => {
  const fetchMock = vi.fn<typeof fetch>();
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it("sends the key as a bearer token and the params form-encoded", async () => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue(Response.json({ id: "cs_1" }));
    expect(await stripeRequest("sk_test_1", "POST", "/checkout/sessions", { mode: "payment" })).toEqual({ id: "cs_1" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("mode=payment");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer sk_test_1");
    expect(new Headers(init.headers).get("content-type")).toBe("application/x-www-form-urlencoded");
  });

  it("sends an Idempotency-Key when given", async () => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue(Response.json({}));
    await stripeRequest("sk_test_1", "POST", "/refunds", { payment_intent: "pi_1" }, "refund-7");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get("idempotency-key")).toBe("refund-7");
  });

  it("throws a StripeError carrying Stripe's message", async () => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue(Response.json({ error: { message: "Invalid API Key provided" } }, { status: 401 }));
    const err: unknown = await stripeRequest("sk_test_bad", "GET", "/balance").catch((e) => e);
    expect(err).toBeInstanceOf(StripeError);
    expect((err as Error).message).toBe("Invalid API Key provided");
  });

  it("logs the failing call without the key", async () => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue(Response.json({ error: { message: "No such price" } }, { status: 400 }));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await stripeRequest("sk_test_secretvalue", "POST", "/checkout/sessions", { mode: "payment" }).catch(() => {});
    expect(log).toHaveBeenCalledWith("stripe request failed", "POST", "/checkout/sessions", 400, "No such price");
    expect(JSON.stringify(log.mock.calls)).not.toContain("sk_test_secretvalue");
    log.mockRestore();
  });

  it("throws a StripeError with the status when the body is not JSON", async () => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue(new Response("<html>", { status: 502 }));
    await expect(stripeRequest("sk_test_1", "GET", "/balance")).rejects.toThrow("Stripe returned 502");
  });
});
