import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../../env";
import { setSetting } from "../../lib/settings";
import { deliver, PermanentError, type OrderView } from "./actions";

const order: OrderView = {
  id: 7,
  number: "ZC-0007",
  public_token: "tok",
  status: "paid",
  payment_method: "stripe",
  email: "buyer@example.com",
  customer_name: "Ana <img src=x onerror=alert(1)>",
  phone: "600000000",
  shipping: { line1: "Calle <b>Mayor</b> 1", city: "Madrid" },
  tracking: "TRK-42",
  after_hours: true,
  subtotal_cents: 2000,
  shipping_cents: 250,
  total_cents: 2250,
  currency: "EUR",
  items: [{ name: "Vino <script>x</script>", options: { size: "M" }, quantity: 2, unit_price_cents: 1000 }],
};

const withEnv = (overrides: Partial<Env>): Env => ({ ...env, ...overrides });
type SentMail = { from: string; to: string[]; subject: string; text: string; html?: string };
const send = vi.fn(async (_mail: SentMail) => ({ messageId: "m" }));
const sentMail = (): SentMail => send.mock.calls[0][0];
const emailBinding = { send } as unknown as Env["EMAIL"];

beforeEach(async () => {
  send.mockClear();
  await setSetting(env.DB, "email", { from: "tienda@pedidos.example.com" });
  await setSetting(env.DB, "store", { url: "https://tienda.example.com/shop" });
});

afterEach(() => vi.restoreAllMocks());

describe("email action", () => {
  it("sends through the send_email binding with the summary, totals and admin link", async () => {
    await deliver(withEnv({ EMAIL: emailBinding }), { event: "order.paid", action: "email", config: { to: ["orders@example.com"] } }, order);
    const mail = sentMail();
    expect(mail.from).toBe("tienda@pedidos.example.com");
    expect(mail.to).toEqual(["orders@example.com"]);
    expect(mail.subject).toContain("ZC-0007");
    expect(mail.text).toContain("Total: 22.50 EUR");
    expect(mail.text).toContain("2 × Vino <script>x</script> (size: M)");
    expect(mail.text).toContain("Placed outside opening hours");
    expect(mail.text).toContain("https://tienda.example.com/admin/#/orders/7");
  });

  it("escapes user data in the HTML part", async () => {
    await deliver(withEnv({ EMAIL: emailBinding }), { event: "order.paid", action: "email", config: { to: ["orders@example.com"] } }, order);
    const html = sentMail().html!;
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>Mayor</b>");
    expect(html).toContain("Ana &lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("Vino &lt;script&gt;x&lt;/script&gt;");
  });

  it("falls back to Resend when send_email is not bound", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
    await deliver(withEnv({ EMAIL: undefined, RESEND_API_KEY: "re_test" }), { event: "order.paid", action: "email", config: { to: ["orders@example.com"] } }, order);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer re_test");
    expect(JSON.parse(init.body as string).to).toEqual(["orders@example.com"]);
  });

  it("fails permanently when no transport or no sender address is configured", async () => {
    await expect(
      deliver(withEnv({ EMAIL: undefined }), { event: "order.paid", action: "email", config: { to: ["a@example.com"] } }, order),
    ).rejects.toThrow(PermanentError);
    await env.DB.prepare("DELETE FROM settings WHERE key = 'email'").run();
    await expect(
      deliver(withEnv({ EMAIL: emailBinding }), { event: "order.paid", action: "email", config: { to: ["a@example.com"] } }, order),
    ).rejects.toThrow(PermanentError);
  });
});

describe("webhook action", () => {
  const config = { url: "https://erp.example.com/hook", secret: "s3cret" };

  it("POSTs the order as JSON with a verifiable HMAC signature", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    await deliver(env, { event: "order.shipped", action: "webhook", config }, order);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe("https://erp.example.com/hook");
    expect(init.method).toBe("POST");
    expect(init.headers["x-zerocart-event"]).toBe("order.shipped");
    expect(init.headers["x-zerocart-timestamp"]).toMatch(/^\d+$/);

    const body = init.body as string;
    const sent = JSON.parse(body);
    expect(sent.event).toBe("order.shipped");
    expect(sent.order.number).toBe("ZC-0007");
    expect(Number.isNaN(Date.parse(sent.sent_at))).toBe(false);

    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("s3cret"), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const sigHex = init.headers["x-zerocart-signature"].replace("sha256=", "");
    const sig = Uint8Array.from(sigHex.match(/../g)!, (h) => parseInt(h, 16));
    expect(await crypto.subtle.verify("HMAC", key, sig, new TextEncoder().encode(body))).toBe(true);
  });

  it("treats a non-2xx response as a failure", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("nope", { status: 500 }));
    await expect(deliver(env, { event: "order.paid", action: "webhook", config }, order)).rejects.toThrow("500");
  });
});

describe("customer_email action", () => {
  const config = { subject_template: "Shipped {{ order.number }}", body_template: "Tracking {{ order.tracking }}, total {{ order.total }}" };

  it("sends the rendered text through Resend to the order's email", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
    await deliver(withEnv({ RESEND_API_KEY: "re_test" }), { event: "order.shipped", action: "customer_email", config }, order);
    const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(body.to).toEqual(["buyer@example.com"]);
    expect(body.subject).toBe("Shipped ZC-0007");
    expect(body.text).toBe("Tracking TRK-42, total 22.50 EUR");
  });

  it("fails permanently without RESEND_API_KEY or without a customer email", async () => {
    await expect(deliver(withEnv({ RESEND_API_KEY: undefined }), { event: "order.shipped", action: "customer_email", config }, order)).rejects.toThrow(PermanentError);
    await expect(
      deliver(withEnv({ RESEND_API_KEY: "re_test" }), { event: "order.shipped", action: "customer_email", config }, { ...order, email: null }),
    ).rejects.toThrow(PermanentError);
  });
});

describe("hardening", () => {
  it("does not follow webhook redirects and treats a 3xx as a failure", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "https://elsewhere.example.com/" } }),
    );
    await expect(
      deliver(env, { event: "order.paid", action: "webhook", config: { url: "https://erp.example.com/hook", secret: "s" } }, order),
    ).rejects.toThrow("302");
    expect((fetchMock.mock.calls[0][1] as RequestInit).redirect).toBe("manual");
  });

  it("fails permanently when store.url is not a valid URL", async () => {
    await setSetting(env.DB, "store", { url: "not a url" });
    await expect(
      deliver(withEnv({ EMAIL: emailBinding }), { event: "order.paid", action: "email", config: { to: ["a@example.com"] } }, order),
    ).rejects.toThrow(PermanentError);
  });

  it("keeps CR and LF out of the customer subject", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
    await deliver(
      withEnv({ RESEND_API_KEY: "re_test" }),
      { event: "order.shipped", action: "customer_email", config: { subject_template: "Shipped {{ order.tracking }}", body_template: "x" } },
      { ...order, tracking: "T\r\nBcc: a@b.c" },
    );
    const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(body.subject).not.toMatch(/[\r\n]/);
  });
});
