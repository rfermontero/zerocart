import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "../../lib/secrets";
import { setSetting } from "../../lib/settings";
import { call, ctx, json, seedShop } from "./fixtures";

const insecureEnv = { ...env, ZC_INSECURE_SKIP_TURNSTILE: "1" } as typeof env;
const order = (over: Record<string, unknown> = {}) => ({
  items: [{ variantId: 1, qty: 2 }],
  customer: { name: "Ana", email: "ana@example.com", phone: "+34600000000" },
  address: { line1: "Calle 1", city: "Madrid", postal_code: "28001", country: "ES" },
  method_id: "stripe",
  shipping_rate_id: "std",
  accept_terms: true,
  ...over,
});
const post = (body: unknown) => call("/api/checkout", json("POST", body), insecureEnv, ctx);
const row = <T>(sql: string) => env.DB.prepare(sql).first<T>();
const stock = async (id: number) => (await row<{ stock: number | null }>(`SELECT stock FROM variants WHERE id = ${id}`))!.stock;

let calls: { url: URL; init: RequestInit }[] = [];
let reply: () => Response;
const sessionBody = () => decodeURIComponent(String(calls.find((c) => c.url.pathname === "/v1/checkout/sessions")!.init.body).replace(/\+/g, " "));

beforeEach(async () => {
  await seedShop();
  await setSetting(env.DB, "shipping.rates", [{ id: "std", name: "Standard", countries: ["ES"], price_cents: 490 }]);
  await setSetting(env.DB, "payments.stripe", {
    mode: "test",
    enabled: true,
    allowed_countries: ["ES", "FR"],
    collect_phone: true,
    allow_promotion_codes: true,
    statement_descriptor: "ZEROCART",
    secret_key: await encryptSecret(env, "sk_test_abcdefgh1234"),
    secret_key_hint: "sk_test_…1234",
    webhook_endpoint_id: "we_1",
  });
  calls = [];
  reply = () => Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: new URL(String(input)), init });
    return reply();
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("POST /api/checkout with Stripe", () => {
  it("creates a pending order with stock reserved and returns the Stripe redirect", async () => {
    const res = await post(order());
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ number: "Z-000001", total_cents: 2490, redirect_url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    expect(body).not.toHaveProperty("instructions_html");

    const o = await row<Record<string, unknown>>("SELECT * FROM orders");
    expect(o).toMatchObject({ status: "pending", payment_method: "stripe", stock_reserved: 1, stripe_session_id: "cs_test_1", total_cents: 2490 });
    // The order outlives its Checkout Session by 5 minutes, so the expired webhook cancels it before the cron does.
    const sessionExpires = Number(/expires_at=(\d+)/.exec(sessionBody())![1]);
    expect(Math.abs((o!.expires_at as number) - (sessionExpires * 1000 + 5 * 60e3))).toBeLessThan(5000);
    expect(await stock(1)).toBe(3);
  });

  it("sends an Idempotency-Key per order so a retried request cannot open a second session", async () => {
    await post(order());
    expect(new Headers(calls[0].init.headers).get("idempotency-key")).toBe("checkout-1");
  });

  it("builds the session from server-side prices, inline shipping and the order references", async () => {
    await post(order());
    expect(calls[0].url.pathname).toBe("/v1/checkout/sessions");
    expect(new Headers(calls[0].init.headers).get("authorization")).toBe("Bearer sk_test_abcdefgh1234");
    const body = sessionBody();
    expect(body).toContain("mode=payment");
    expect(body).toContain("line_items[0][quantity]=2");
    expect(body).toContain("line_items[0][price_data][currency]=eur");
    expect(body).toContain("line_items[0][price_data][unit_amount]=1000");
    expect(body).toContain("line_items[0][price_data][product_data][name]=Tee (M)");
    expect(body).toContain("shipping_options[0][shipping_rate_data][fixed_amount][amount]=490");
    expect(body).toContain("shipping_options[0][shipping_rate_data][display_name]=Standard");
    expect(body).toContain("customer_email=ana@example.com");
    expect(body).toContain("client_reference_id=Z-000001");
    expect(body).toContain("metadata[order_id]=1");
    expect(body).toMatch(/success_url=https:\/\/shop\.test\/checkout\/success\?order=[A-Za-z0-9_-]{32}/);
    expect(body).toContain("cancel_url=https://shop.test/checkout/cancel");
    expect(body).toContain("allow_promotion_codes=true");
    expect(body).toContain("phone_number_collection[enabled]=true");
    expect(body).toContain("payment_intent_data[statement_descriptor]=ZEROCART");
    expect(body).toContain("shipping_address_collection[allowed_countries][0]=ES");
    expect(body).not.toContain("FR");
    expect(body).not.toContain("consent_collection");
    const expires = Number(/expires_at=(\d+)/.exec(body)![1]);
    expect(expires).toBeGreaterThan(Date.now() / 1000 + 30 * 60);
    expect(expires).toBeLessThan(Date.now() / 1000 + 32 * 60);
  });

  it("requires terms consent only with an age-restricted product and a terms page", async () => {
    await setSetting(env.DB, "checkout.options", { expiry_days: 3, terms_page_slug: "terms" });
    await post(order({ items: [{ variantId: 3, qty: 1 }], age_confirmed: true }));
    expect(sessionBody()).toContain("consent_collection[terms_of_service]=required");
    expect(sessionBody()).toContain("custom_text[terms_of_service_acceptance][message]=Declaro ser mayor de 18 años y acepto las condiciones de venta.");
  });

  it("uses the merchant's own consent text when one is set", async () => {
    await setSetting(env.DB, "checkout.options", { expiry_days: 3, terms_page_slug: "terms" });
    const saved = await env.DB.prepare("SELECT value FROM settings WHERE key = 'payments.stripe'").first<{ value: string }>();
    await setSetting(env.DB, "payments.stripe", { ...JSON.parse(saved!.value), age_consent_text: "Soy mayor de {min_age} años" });
    await post(order({ items: [{ variantId: 3, qty: 1 }], age_confirmed: true }));
    expect(sessionBody()).toContain("custom_text[terms_of_service_acceptance][message]=Soy mayor de 18 años");
  });

  it("does not ask for consent without a terms page", async () => {
    await post(order({ items: [{ variantId: 3, qty: 1 }], age_confirmed: true }));
    expect(sessionBody()).not.toContain("consent_collection");
  });

  it("cancels the order and restores stock when Stripe fails", async () => {
    reply = () => Response.json({ error: { message: "down" } }, { status: 500 });
    const res = await post(order());
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "payment_unavailable" });
    const o = await row<{ status: string; stock_reserved: number; stripe_session_id: string | null }>("SELECT status, stock_reserved, stripe_session_id FROM orders");
    expect(o).toEqual({ status: "cancelled", stock_reserved: 0, stripe_session_id: null });
    expect(await stock(1)).toBe(5);
  });

  it("refuses the stripe method while Stripe is not enabled", async () => {
    await setSetting(env.DB, "payments.stripe", { mode: "test", enabled: false, allowed_countries: ["ES"], collect_phone: false, allow_promotion_codes: false, statement_descriptor: null, secret_key: "v1:x:y", webhook_endpoint_id: "we_1" });
    expect((await post(order())).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("lists the card method in the storefront config only when Stripe is ready", async () => {
    const body = (await (await call("/api/checkout/config")).json()) as { methods: unknown[] };
    expect(body.methods).toContainEqual({ id: "stripe", name: "Card", surcharge_cents: 0 });
  });
});
