import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../../env";
import { setSetting } from "../../lib/settings";
import { insertOrder, runRow } from "./fixtures";
import { runAction } from "./queue";

const withEnv = (overrides: Partial<Env> = {}): Env => ({ ...env, RESEND_API_KEY: "re_test", ...overrides });
const sent = () => vi.mocked(globalThis.fetch).mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string) as Record<string, string | string[]>);

const number = async (orderId: number) =>
  (await env.DB.prepare("SELECT number FROM orders WHERE id = ?").bind(orderId).first<{ number: string }>())!.number;

async function customerRun(orderId: number, event = "order.paid"): Promise<number> {
  const { meta } = await env.DB.prepare(
    "INSERT INTO action_runs (order_id, rule_id, kind, event, status, attempts, created_at, updated_at) VALUES (?, NULL, 'customer_email', ?, 'queued', 0, 1, 1)",
  )
    .bind(orderId, event)
    .run();
  return meta.last_row_id;
}

beforeEach(async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
  await setSetting(env.DB, "email", { from: "tienda@pedidos.example.com" });
  await setSetting(env.DB, "store", { name: "Bodega Ejemplo", url: "https://tienda.example.com/" });
});

afterEach(() => vi.restoreAllMocks());

describe("customer email delivery", () => {
  it("sends the rendered message to the customer through Resend", async () => {
    const orderId = await insertOrder(env.DB);
    await env.DB.prepare("UPDATE orders SET public_token = 'tok' WHERE id = ?").bind(orderId).run();
    const runId = await customerRun(orderId);
    await runAction(withEnv(), runId, 1);
    const [payload] = sent();
    expect(vi.mocked(globalThis.fetch).mock.calls[0][0]).toBe("https://api.resend.com/emails");
    expect(payload).toMatchObject({ from: "tienda@pedidos.example.com", to: ["buyer@example.com"], subject: "Pago recibido: pedido ZC-0001" });
    expect(payload.html).toContain("Bodega Ejemplo");
    expect(payload.text).toContain("Ver tu pedido: https://tienda.example.com/checkout/success?order=tok");
    expect(await runRow(env.DB, runId)).toMatchObject({ status: "sent", attempts: 1 });
  });

  it("links the invoice only when one was issued", async () => {
    const orderId = await insertOrder(env.DB);
    await env.DB.prepare("UPDATE orders SET public_token = 'tok' WHERE id = ?").bind(orderId).run();
    await env.DB.prepare("INSERT INTO invoices (series, number, order_id, issued_at, data) VALUES ('F', 1, ?, 1, '{}')").bind(orderId).run();
    await runAction(withEnv(), await customerRun(orderId), 1);
    expect(sent()[0].text).toContain("Factura: https://tienda.example.com/api/checkout/orders/tok/invoice");
  });

  it("adds manual payment instructions only for a manual method", async () => {
    await setSetting(env.DB, "payments.manual", [{ id: "bank", name: "Transferencia", instructions_md: "IBAN **ES00** ref {{ order.number }}", surcharge_cents: 0, enabled: true }]);
    const manual = await insertOrder(env.DB);
    await env.DB.prepare("UPDATE orders SET payment_method = 'bank', public_token = 'tok' WHERE id = ?").bind(manual).run();
    await runAction(withEnv(), await customerRun(manual, "order.awaiting_payment"), 1);
    expect(sent()[0].text).toContain(`IBAN ES00 ref ${await number(manual)}`);

    const card = await insertOrder(env.DB);
    await runAction(withEnv(), await customerRun(card, "order.awaiting_payment"), 1);
    expect(sent()[1].text).not.toContain("IBAN");
  });

  it("fails at once, without retrying, when Resend is not configured or the store has no URL", async () => {
    const orderId = await insertOrder(env.DB);
    const noKey = await customerRun(orderId);
    expect(await runAction(withEnv({ RESEND_API_KEY: undefined }), noKey, 5)).toBeNull();
    expect(await runRow(env.DB, noKey)).toMatchObject({ status: "failed", attempts: 1, last_error: "customer emails need RESEND_API_KEY" });

    await setSetting(env.DB, "store", { name: "Bodega" });
    const noUrl = await customerRun(orderId);
    expect(await runAction(withEnv(), noUrl, 5)).toBeNull();
    expect(await runRow(env.DB, noUrl)).toMatchObject({ status: "failed", attempts: 1 });
  });

  it("uses the theme's email brand under the admin's override", async () => {
    await setSetting(env.DB, "theme.email_brand", { colors: { accent: "#c9a227" }, logo_url: "https://tienda.example.com/assets/logo.abc.png" });
    await setSetting(env.DB, "email.customer", { locale: "en", brand: { colors: { accent: "#101010" } }, events: {} });
    const orderId = await insertOrder(env.DB);
    await env.DB.prepare("UPDATE orders SET public_token = 'tok' WHERE id = ?").bind(orderId).run();
    await runAction(withEnv(), await customerRun(orderId), 1);
    const html = sent()[0].html as string;
    expect(html).toContain("#101010");
    expect(html).toContain('src="https://tienda.example.com/assets/logo.abc.png"');
    expect(sent()[0].subject).toBe(`Payment received: order ${await number(orderId)}`);
  });
});
