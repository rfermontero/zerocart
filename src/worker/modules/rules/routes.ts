import { Hono } from "hono";
import type { AppEnv } from "../../env";
import { requireAdmin } from "../../lib/require-admin";
import type { BrandInput } from "../../../shared/email-brand";
import { getSetting, setSetting } from "../../lib/settings";
import { deliver, type OrderView, senderAddress, sendResend } from "./actions";
import { CUSTOMER_EVENTS, customerDefaults, type CustomerSettings, customerMessage, loadCustomerSettings, parseCustomerSettings, templateFor } from "./customer-email";
import { type OrderEvent, parseRuleInput, RuleInputError, type RuleAction } from "./config";
import { runAction } from "./queue";

type RuleRow = { id: number; event: string; action: RuleAction; config: string; respect_hours: number; enabled: number };

const app = new Hono<AppEnv>();
app.use("*", requireAdmin);

const newSecret = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");

// The webhook secret leaves the server only once, at creation; afterwards just its last 4 characters.
function view(row: RuleRow) {
  const { secret, ...config } = JSON.parse(row.config) as Record<string, unknown> & { secret?: string };
  return {
    id: row.id,
    event: row.event,
    action: row.action,
    config: secret ? { ...config, secret_last4: secret.slice(-4) } : config,
    respect_hours: row.respect_hours === 1,
    enabled: row.enabled === 1,
  };
}

const idParam = (raw: string) => (/^[1-9]\d*$/.test(raw) ? Number(raw) : null);

async function findRule(db: D1Database, id: number): Promise<RuleRow | null> {
  return db.prepare("SELECT id, event, action, config, respect_hours, enabled FROM order_rules WHERE id = ?").bind(id).first<RuleRow>();
}

app.get("/", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT id, event, action, config, respect_hours, enabled FROM order_rules ORDER BY id").all<RuleRow>();
  return c.json(results.map(view));
});

// Customer emails are configured under Emails; legacy customer_email rules keep running until they are deleted.
const customerView = (settings: CustomerSettings) => ({
  locale: settings.locale,
  brand: settings.brand,
  events: Object.fromEntries(CUSTOMER_EVENTS.map((e) => [e, templateFor(settings, e)])),
  defaults: { es: customerDefaults("es"), en: customerDefaults("en") },
});

app.get("/customer-emails", async (c) => {
  const themeBrand = await getSetting<BrandInput>(c.env.DB, "theme.email_brand", {});
  return c.json({ ...customerView(await loadCustomerSettings(c.env.DB)), theme_brand: themeBrand });
});

app.put("/customer-emails", async (c) => {
  let settings;
  try {
    settings = parseCustomerSettings(await c.req.json());
  } catch (err) {
    return c.json({ error: err instanceof RuleInputError ? err.message : "invalid json" }, 400);
  }
  await setSetting(c.env.DB, "email.customer", settings);
  return c.json({ ...customerView(settings), theme_brand: await getSetting<BrandInput>(c.env.DB, "theme.email_brand", {}) });
});

// The template being edited, validated the same way as a save; nothing is stored.
function unsavedTemplate(body: unknown) {
  if (!body || typeof body !== "object") throw new RuleInputError("body must be an object");
  const { event, template, locale, brand } = body as Record<string, unknown>;
  const settings = parseCustomerSettings({ locale, brand, events: { [String(event)]: template } });
  return { settings, template: settings.events[event as keyof CustomerSettings["events"]]! };
}

const SAMPLE_INSTRUCTIONS = "Pay by bank transfer to IBAN ES00 0000 0000 0000 0000 0000, reference {{ order.number }}.";

app.post("/customer-emails/preview", async (c) => {
  let input;
  try {
    input = unsavedTemplate(await c.req.json());
  } catch (err) {
    return c.json({ error: err instanceof RuleInputError ? err.message : "invalid json" }, 400);
  }
  const { subject, html, text } = await customerMessage(c.env.DB, input.settings, input.template, sampleOrder(c.var.admin.email), {
    invoice: true,
    instructions: SAMPLE_INSTRUCTIONS,
    sample: true,
  });
  return c.json({ subject, html, text });
});

// Sends the template to the signed-in admin with a sample order; writes no run.
app.post("/customer-emails/test", async (c) => {
  let input;
  try {
    input = unsavedTemplate(await c.req.json());
  } catch (err) {
    return c.json({ error: err instanceof RuleInputError ? err.message : "invalid json" }, 400);
  }
  try {
    if (!c.env.RESEND_API_KEY) throw new Error("customer emails need RESEND_API_KEY");
    const message = await customerMessage(c.env.DB, input.settings, input.template, sampleOrder(c.var.admin.email), {
      invoice: true,
      instructions: SAMPLE_INSTRUCTIONS,
    });
    await sendResend(c.env, { from: await senderAddress(c.env), to: [c.var.admin.email], ...message, subject: `[TEST] ${message.subject}` });
    return c.json({ status: "sent" });
  } catch (err) {
    return c.json({ status: "failed", error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/", async (c) => {
  let input;
  try {
    input = parseRuleInput(await c.req.json());
  } catch (err) {
    return c.json({ error: err instanceof RuleInputError ? err.message : "invalid json" }, 400);
  }
  if (input.action === "customer_email") return c.json({ error: "customer emails are set under Emails" }, 400);
  const config = input.action === "webhook" ? { ...input.config, secret: newSecret() } : input.config;
  const { meta } = await c.env.DB.prepare("INSERT INTO order_rules (event, action, config, respect_hours, enabled) VALUES (?, ?, ?, ?, ?)")
    .bind(input.event, input.action, JSON.stringify(config), input.respect_hours ? 1 : 0, input.enabled ? 1 : 0)
    .run();
  const row = await findRule(c.env.DB, meta.last_row_id);
  const body = view(row!);
  return c.json(input.action === "webhook" ? { ...body, secret: (config as { secret: string }).secret } : body, 201);
});

app.put("/:id", async (c) => {
  const id = idParam(c.req.param("id"));
  const existing = id === null ? null : await findRule(c.env.DB, id);
  if (!existing) return c.json({ error: "not found" }, 404);
  let input;
  try {
    const body = (await c.req.json()) as Record<string, unknown>;
    if (body.action !== undefined && body.action !== existing.action) throw new RuleInputError("action cannot be changed");
    input = parseRuleInput({ ...body, action: existing.action });
  } catch (err) {
    return c.json({ error: err instanceof RuleInputError ? err.message : "invalid json" }, 400);
  }
  const secret = (JSON.parse(existing.config) as { secret?: string }).secret;
  const config = secret ? { ...input.config, secret } : input.config;
  await c.env.DB.prepare("UPDATE order_rules SET event = ?, config = ?, respect_hours = ?, enabled = ? WHERE id = ?")
    .bind(input.event, JSON.stringify(config), input.respect_hours ? 1 : 0, input.enabled ? 1 : 0, existing.id)
    .run();
  return c.json(view((await findRule(c.env.DB, existing.id))!));
});

app.delete("/:id", async (c) => {
  const id = idParam(c.req.param("id"));
  const { meta } = await c.env.DB.prepare("DELETE FROM order_rules WHERE id = ?").bind(id ?? 0).run();
  if (meta.changes === 0) return c.json({ error: "not found" }, 404);
  return c.json({ ok: true });
});

const sampleOrder = (email: string): OrderView => ({
  id: 0,
  number: "TEST-0001",
  public_token: "sample",
  status: "paid",
  payment_method: "test",
  email,
  customer_name: "Test customer",
  phone: null,
  shipping: { line1: "Calle Ejemplo 1", city: "Madrid" },
  tracking: "TEST-TRACKING",
  after_hours: false,
  subtotal_cents: 1000,
  shipping_cents: 0,
  total_cents: 1000,
  currency: "EUR",
  items: [{ name: "Sample product", options: { size: "M" }, quantity: 1, unit_price_cents: 1000 }],
});

// Sends the action once with a sample order to the admin testing it; writes no run.
app.post("/:id/test", async (c) => {
  const id = idParam(c.req.param("id"));
  const rule = id === null ? null : await findRule(c.env.DB, id);
  if (!rule) return c.json({ error: "not found" }, 404);
  try {
    await deliver(c.env, { event: rule.event as OrderEvent, action: rule.action, config: JSON.parse(rule.config) }, sampleOrder(c.var.admin.email));
    return c.json({ status: "sent" });
  } catch (err) {
    return c.json({ status: "failed", error: err instanceof Error ? err.message : String(err) });
  }
});

app.get("/runs", async (c) => {
  const raw = c.req.query("order_id");
  const orderId = raw === undefined ? null : idParam(raw);
  if (raw !== undefined && orderId === null) return c.json({ error: "order_id must be a positive integer" }, 400);
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.order_id, r.rule_id, r.event, r.status, r.attempts, r.last_error, r.created_at, r.updated_at,
            CASE WHEN r.kind = 'customer_email' THEN 'customer_email' ELSE o.action END AS action
       FROM action_runs r LEFT JOIN order_rules o ON o.id = r.rule_id
      WHERE (? IS NULL OR r.order_id = ?)
      ORDER BY r.id DESC LIMIT 100`,
  )
    .bind(orderId, orderId)
    .all();
  return c.json(results);
});

app.post("/runs/:id/retry", async (c) => {
  const id = idParam(c.req.param("id"));
  const run = id === null ? null : await c.env.DB.prepare("SELECT status FROM action_runs WHERE id = ?").bind(id).first<{ status: string }>();
  if (!run) return c.json({ error: "not found" }, 404);
  if (run.status !== "failed") return c.json({ error: "only failed runs can be retried" }, 409);
  await c.env.DB.prepare("UPDATE action_runs SET status = 'queued', attempts = 0, last_error = NULL, updated_at = ? WHERE id = ?").bind(Date.now(), id).run();
  if (c.env.ACTIONS) {
    await c.env.ACTIONS.sendBatch([{ body: { runId: id }, delaySeconds: 0 }]);
  } else {
    await runAction(c.env, id!, 1);
  }
  const { status, last_error } = (await c.env.DB.prepare("SELECT status, last_error FROM action_runs WHERE id = ?").bind(id).first<{ status: string; last_error: string | null }>())!;
  return c.json({ id, status, last_error });
});

export default app;
