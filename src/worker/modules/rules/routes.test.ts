import { env } from "cloudflare:test";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEnv, Env } from "../../env";
import { createSession, SESSION_COOKIE } from "../../lib/session";
import rules from "./routes";
import { insertOrder, insertRule, insertRun, runRow } from "./fixtures";

const app = new Hono<AppEnv>().route("/api/rules", rules);
const admin = "owner@example.com";
const sendMail = vi.fn(async () => ({ messageId: "m" }));
const queue = { sendBatch: vi.fn(async () => ({ metadata: [] })) };

const withEnv = (overrides: Partial<Env> = {}): Env => ({ ...env, ...overrides });
let token: string;

async function call(method: string, path: string, body?: unknown, { auth = true, bindings = {} }: { auth?: boolean; bindings?: Partial<Env> } = {}) {
  const res = await app.request(
    `http://localhost/api/rules${path}`,
    {
      method,
      headers: {
        "content-type": "application/json",
        ...(method !== "GET" ? { origin: "http://localhost" } : {}),
        ...(auth ? { cookie: `${SESSION_COOKIE}=${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    withEnv({ EMAIL: { send: sendMail } as unknown as Env["EMAIL"], ACTIONS: queue as unknown as Env["ACTIONS"], ...bindings }),
  );
  return { status: res.status, json: async () => (await res.json()) as any };
}

const email = { event: "order.paid", action: "email", config: { to: ["orders@example.com"] } };
const webhook = { event: "order.shipped", action: "webhook", config: { url: "https://erp.example.com/hook" } };

beforeEach(async () => {
  await env.DB.prepare("INSERT INTO admins (email, created_at) VALUES (?, 1)").bind(admin).run();
  token = await createSession(env.DB, admin);
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('email', ?)").bind(JSON.stringify({ from: "tienda@pedidos.example.com" })).run();
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('store', ?)").bind(JSON.stringify({ url: "https://tienda.example.com" })).run();
});

afterEach(() => vi.restoreAllMocks());

describe("auth", () => {
  it("rejects every endpoint without a session", async () => {
    expect((await call("GET", "", undefined, { auth: false })).status).toBe(401);
    expect((await call("POST", "", email, { auth: false })).status).toBe(401);
    expect((await call("GET", "/runs", undefined, { auth: false })).status).toBe(401);
    expect((await call("POST", "/runs/1/retry", undefined, { auth: false })).status).toBe(401);
  });
});

describe("rules CRUD", () => {
  it("creates an email rule and lists it", async () => {
    const created = await call("POST", "", email);
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ event: "order.paid", action: "email", config: { to: ["orders@example.com"] }, enabled: true });
    const { rules: list } = { rules: (await (await call("GET", "")).json()) as any[] };
    expect(list).toHaveLength(1);
  });

  it("rejects invalid input with 400", async () => {
    expect((await call("POST", "", { ...email, config: { to: ["nope"] } })).status).toBe(400);
    expect((await call("POST", "", { ...email, event: "order.deleted" })).status).toBe(400);
  });

  it("returns a webhook secret once on create and only its last 4 characters afterwards", async () => {
    const created = await (await call("POST", "", webhook)).json();
    expect(created.secret).toMatch(/^[0-9a-f]{64}$/);
    const listed = await (await call("GET", "")).json();
    expect(listed[0].config).toEqual({ url: "https://erp.example.com/hook", secret_last4: created.secret.slice(-4) });
  });

  it("updates a rule but keeps the webhook secret and refuses an action change", async () => {
    const created = await (await call("POST", "", webhook)).json();
    const res = await call("PUT", `/${created.id}`, { ...webhook, event: "order.paid", config: { url: "https://erp.example.com/v2", secret: "attacker" } });
    expect(res.status).toBe(200);
    const row = await env.DB.prepare("SELECT event, config FROM order_rules WHERE id = ?").bind(created.id).first<{ event: string; config: string }>();
    expect(row).toMatchObject({ event: "order.paid" });
    expect(JSON.parse(row!.config)).toEqual({ url: "https://erp.example.com/v2", secret: created.secret });
    expect((await call("PUT", `/${created.id}`, email)).status).toBe(400);
  });

  it("deletes a rule", async () => {
    const id = await insertRule(env.DB);
    expect((await call("DELETE", `/${id}`)).status).toBe(200);
    expect((await call("DELETE", `/${id}`)).status).toBe(404);
  });
});

describe("test send", () => {
  it("runs the action once with a sample order and reports the result", async () => {
    const id = (await (await call("POST", "", email)).json()).id;
    const res = await call("POST", `/${id}/test`);
    expect(await res.json()).toEqual({ status: "sent" });
    expect(sendMail).toHaveBeenCalledOnce();
    const count = await env.DB.prepare("SELECT count(*) AS n FROM action_runs").first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it("reports a delivery error without failing the request", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 500 }));
    const id = (await (await call("POST", "", webhook)).json()).id;
    expect(await (await call("POST", `/${id}/test`)).json()).toEqual({ status: "failed", error: "webhook responded 500" });
  });
});

describe("runs", () => {
  it("lists the runs of one order", async () => {
    const orderId = await insertOrder(env.DB);
    const other = await insertOrder(env.DB);
    const ruleId = await insertRule(env.DB);
    await insertRun(env.DB, orderId, ruleId, "sent", 1);
    await insertRun(env.DB, other, ruleId, "failed", 5);
    const runs = await (await call("GET", `/runs?order_id=${orderId}`)).json();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "sent", action: "webhook" });
  });

  it("retries a failed run through the queue", async () => {
    const orderId = await insertOrder(env.DB);
    const runId = await insertRun(env.DB, orderId, await insertRule(env.DB), "failed", 5);
    const res = await call("POST", `/runs/${runId}/retry`);
    expect(res.status).toBe(200);
    expect(queue.sendBatch).toHaveBeenCalledWith([{ body: { runId }, delaySeconds: 0 }]);
    expect(await runRow(env.DB, runId)).toMatchObject({ status: "queued", attempts: 0, last_error: null });
  });

  it("refuses to retry a run that is not failed", async () => {
    const orderId = await insertOrder(env.DB);
    const runId = await insertRun(env.DB, orderId, await insertRule(env.DB), "sent", 1);
    expect((await call("POST", `/runs/${runId}/retry`)).status).toBe(409);
  });
});

describe("customer emails", () => {
  const events = (enabled = true) => ({ "order.paid": { enabled, subject: "Pago {{ order.number }}", body_md: "Hola {{ customer.name }}" } });

  it("requires a session for every customer-email endpoint", async () => {
    expect((await call("GET", "/customer-emails", undefined, { auth: false })).status).toBe(401);
    expect((await call("PUT", "/customer-emails", { events: {} }, { auth: false })).status).toBe(401);
    expect((await call("POST", "/customer-emails/preview", {}, { auth: false })).status).toBe(401);
    expect((await call("POST", "/customer-emails/test", {}, { auth: false })).status).toBe(401);
  });

  it("is registered before /:id, so PUT /customer-emails saves instead of answering not found", async () => {
    const res = await call("PUT", "/customer-emails", { locale: "en", brand: {}, events: events() });
    expect(res.status).toBe(200);
  });

  it("saves a valid document and returns defaults for the events not saved", async () => {
    await call("PUT", "/customer-emails", { locale: "en", brand: { colors: { accent: "#c9a227" } }, events: events(false) });
    const body = await (await call("GET", "/customer-emails")).json();
    expect(body.locale).toBe("en");
    expect(body.brand.colors.accent).toBe("#c9a227");
    expect(body.events["order.paid"]).toEqual({ enabled: false, subject: "Pago {{ order.number }}", body_md: "Hola {{ customer.name }}" });
    expect(body.events["order.shipped"].enabled).toBe(true);
    expect(body.events["order.needs_review"].subject).toBe("Order {{ order.number }} under review");
  });

  it("returns the built-in copy of both locales, so the admin can switch language", async () => {
    const { defaults } = await (await call("GET", "/customer-emails")).json();
    expect(defaults.es["order.paid"].subject).toBe("Pago recibido: pedido {{ order.number }}");
    expect(defaults.en["order.paid"].subject).toBe("Payment received: order {{ order.number }}");
    expect(Object.keys(defaults.en)).toEqual(["order.awaiting_payment", "order.paid", "order.needs_review", "order.shipped", "order.cancelled", "order.refunded"]);
  });

  it("refuses an invalid document with the reason", async () => {
    const res = await call("PUT", "/customer-emails", { events: { "order.paid": { enabled: true, subject: "Hola\r\nBcc: x@example.com", body_md: "x" } } });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("single line");
    expect((await call("PUT", "/customer-emails", { brand: { logo_image_id: 7 } })).status).toBe(400);
  });

  it("previews an unsaved template with a sample order and stores nothing", async () => {
    const res = await call("POST", "/customer-emails/preview", { event: "order.paid", locale: "es", brand: {}, template: { enabled: true, subject: "Hola", body_md: "Pedido {{ order.number }} {{ order.url }}" } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.subject).toBe("Hola");
    expect(body.html).toContain("TEST-0001");
    expect(body.text).toContain("?order=sample");
    expect((await call("GET", "/customer-emails")).status).toBe(200);
    expect((await (await call("GET", "/customer-emails")).json()).events["order.paid"].subject).not.toBe("Hola");
  });

  it("sends the test to the signed-in admin through Resend", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    const res = await call("POST", "/customer-emails/test", { event: "order.paid", locale: "es", brand: {}, template: { enabled: true, subject: "Hola", body_md: "x" } }, { bindings: { RESEND_API_KEY: "re_test" } });
    expect(await res.json()).toEqual({ status: "sent" });
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect(JSON.parse(init.body as string)).toMatchObject({ from: "tienda@pedidos.example.com", to: [admin], subject: "[TEST] Hola" });
  });

  it("reports a failed test send without a Resend key", async () => {
    const res = await call("POST", "/customer-emails/test", { event: "order.paid", locale: "es", brand: {}, template: { enabled: true, subject: "Hola", body_md: "x" } });
    expect(await res.json()).toEqual({ status: "failed", error: "customer emails need RESEND_API_KEY" });
  });

  it("no longer creates legacy customer_email rules", async () => {
    const res = await call("POST", "", { event: "order.paid", action: "customer_email", config: { subject_template: "x", body_template: "y" } });
    expect(res.status).toBe(400);
  });
});
