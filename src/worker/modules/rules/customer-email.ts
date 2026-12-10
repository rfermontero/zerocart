import { type Brand, type BrandInput, BrandError, parseBrand, resolveBrand } from "../../../shared/email-brand";
import { escapeHtml, renderMarkdown } from "../../../shared/markdown";
import type { Env } from "../../env";
import { getSetting } from "../../lib/settings";
import { currentRoutes } from "../pages/urls";
import type { ManualMethod } from "../payments/manual";
import { type OrderView, PermanentError, senderAddress, sendResend } from "./actions";
import { line, money, RuleInputError, text } from "./config";

export const CUSTOMER_EVENTS = ["order.awaiting_payment", "order.paid", "order.needs_review", "order.shipped", "order.cancelled", "order.refunded"] as const;
export type CustomerEvent = (typeof CUSTOMER_EVENTS)[number];
export const LOCALES = ["es", "en"] as const;
export type Locale = (typeof LOCALES)[number];
export type Template = { enabled: boolean; subject: string; body_md: string };
export type CustomerSettings = { locale: Locale; brand: BrandInput; events: Partial<Record<CustomerEvent, Template>> };

export type RenderInput = {
  locale: Locale;
  brand: Brand;
  store_name: string;
  logo_url: string | null;
  order: OrderView;
  order_url: string;
  invoice_url: string | null;
  instructions_md: string | null;
};

const COPY: Record<Locale, Record<CustomerEvent, { subject: string; body_md: string }>> = {
  es: {
    "order.awaiting_payment": {
      subject: "Pedido {{ order.number }} pendiente de pago",
      body_md: "Hola {{ customer.name }},\n\nTu pedido **{{ order.number }}** en {{ store.name }} está pendiente de pago.\n\n{{ order.instructions }}\n\n{{ order.items }}\n\nTotal: **{{ order.total }}**\n\nVer tu pedido: {{ order.url }}",
    },
    "order.paid": {
      subject: "Pago recibido: pedido {{ order.number }}",
      body_md: "Hola {{ customer.name }},\n\nHemos recibido el pago de tu pedido **{{ order.number }}**. Lo preparamos en breve.\n\n{{ order.items }}\n\nEnvío: {{ order.shipping }}\nTotal: **{{ order.total }}**\n\nFactura: {{ order.invoice_url }}\n\nVer tu pedido: {{ order.url }}",
    },
    "order.needs_review": {
      subject: "Pedido {{ order.number }} en revisión",
      body_md: "Hola {{ customer.name }},\n\nHemos recibido el pago de tu pedido **{{ order.number }}** en {{ store.name }} y lo estamos revisando. Te escribimos en cuanto quede confirmado.\n\nVer tu pedido: {{ order.url }}",
    },
    "order.shipped": {
      subject: "Tu pedido {{ order.number }} está en camino",
      body_md: "Hola {{ customer.name }},\n\nTu pedido **{{ order.number }}** ya ha salido.\n\nSeguimiento: {{ order.tracking }}\n\nVer tu pedido: {{ order.url }}",
    },
    "order.cancelled": {
      subject: "Pedido {{ order.number }} cancelado",
      body_md: "Hola {{ customer.name }},\n\nTu pedido **{{ order.number }}** en {{ store.name }} ha sido cancelado. Si tienes preguntas, contacta con nosotros.\n\nVer tu pedido: {{ order.url }}",
    },
    "order.refunded": {
      subject: "Reembolso del pedido {{ order.number }}",
      body_md: "Hola {{ customer.name }},\n\nHemos reembolsado {{ order.total }} de tu pedido **{{ order.number }}**. Puede tardar unos días en aparecer en tu cuenta.\n\nVer tu pedido: {{ order.url }}",
    },
  },
  en: {
    "order.awaiting_payment": {
      subject: "Order {{ order.number }} awaiting payment",
      body_md: "Hi {{ customer.name }},\n\nYour order **{{ order.number }}** at {{ store.name }} is awaiting payment.\n\n{{ order.instructions }}\n\n{{ order.items }}\n\nTotal: **{{ order.total }}**\n\nView your order: {{ order.url }}",
    },
    "order.paid": {
      subject: "Payment received: order {{ order.number }}",
      body_md: "Hi {{ customer.name }},\n\nWe have received payment for your order **{{ order.number }}**. We will prepare it shortly.\n\n{{ order.items }}\n\nShipping: {{ order.shipping }}\nTotal: **{{ order.total }}**\n\nInvoice: {{ order.invoice_url }}\n\nView your order: {{ order.url }}",
    },
    "order.needs_review": {
      subject: "Order {{ order.number }} under review",
      body_md: "Hi {{ customer.name }},\n\nWe have received payment for your order **{{ order.number }}** at {{ store.name }} and are reviewing it. We will write to you as soon as it is confirmed.\n\nView your order: {{ order.url }}",
    },
    "order.shipped": {
      subject: "Your order {{ order.number }} is on its way",
      body_md: "Hi {{ customer.name }},\n\nYour order **{{ order.number }}** has been shipped.\n\nTracking: {{ order.tracking }}\n\nView your order: {{ order.url }}",
    },
    "order.cancelled": {
      subject: "Order {{ order.number }} cancelled",
      body_md: "Hi {{ customer.name }},\n\nYour order **{{ order.number }}** at {{ store.name }} has been cancelled. If you have any questions, please contact us.\n\nView your order: {{ order.url }}",
    },
    "order.refunded": {
      subject: "Refund for order {{ order.number }}",
      body_md: "Hi {{ customer.name }},\n\nWe have refunded {{ order.total }} for your order **{{ order.number }}**. It may take a few days to appear in your account.\n\nView your order: {{ order.url }}",
    },
  },
};

const CTA: Record<Locale, string> = { es: "Ver mi pedido", en: "View my order" };

const fail = (message: string): never => {
  throw new RuleInputError(message);
};
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

export function defaultTemplate(locale: Locale, event: CustomerEvent): Template {
  return { enabled: true, ...COPY[locale][event] };
}

export function templateFor(settings: CustomerSettings, event: CustomerEvent): Template {
  return settings.events[event] ?? defaultTemplate(settings.locale, event);
}

// The built-in copy of every event, so the admin can switch language without losing its own edits.
export function customerDefaults(locale: Locale): Record<CustomerEvent, Template> {
  return Object.fromEntries(CUSTOMER_EVENTS.map((event) => [event, defaultTemplate(locale, event)])) as Record<CustomerEvent, Template>;
}

export function parseCustomerSettings(input: unknown): CustomerSettings {
  if (!isObject(input)) fail("body must be an object");
  const locale = input.locale ?? "es";
  if (!LOCALES.includes(locale as Locale)) fail("locale must be es or en");
  let brand: BrandInput;
  try {
    brand = parseBrand(input.brand);
  } catch (err) {
    fail(err instanceof BrandError ? err.message : "brand is invalid");
  }
  const events: CustomerSettings["events"] = {};
  if (!isObject(input.events ?? {})) fail("events must be an object");
  for (const [event, raw] of Object.entries(input.events ?? {})) {
    if (!CUSTOMER_EVENTS.includes(event as CustomerEvent)) fail(`${event} is not a customer email event`);
    if (!isObject(raw) || typeof raw.enabled !== "boolean") fail(`${event}.enabled must be true or false`);
    events[event as CustomerEvent] = {
      enabled: raw.enabled as boolean,
      subject: line(raw.subject, 200, `${event}.subject`),
      body_md: text(raw.body_md, 10240, `${event}.body_md`),
    };
  }
  return { locale: locale as Locale, brand, events };
}

const PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g;
const ITEMS_LINE = /^[ \t]*\{\{\s*order\.items\s*\}\}[ \t]*$/m;

// Replaces values into a plain string. Unknown placeholders are left as written.
function fill(s: string, vars: Record<string, string>): string {
  return s.replace(PLACEHOLDER, (match, key: string) => (key in vars ? vars[key] : match));
}

// Lines whose optional value is absent are dropped; the instructions block is inserted as Markdown, so it renders like the body.
function prepare(md: string, input: RenderInput, nullable: Record<string, string | null>): string {
  return md
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .flatMap((ln) => {
      const keys = [...ln.matchAll(PLACEHOLDER)].map((m) => m[1]);
      if (keys.some((k) => k in nullable && nullable[k] === null)) return [];
      return [ln.replace(/\{\{\s*order\.instructions\s*\}\}/g, input.instructions_md ?? "")];
    })
    .join("\n");
}

function itemsHtml(order: OrderView, brand: Brand): string {
  const rows = order.items.map((i) => {
    const options = Object.entries(i.options).map(([k, v]) => `${k}: ${v}`).join(", ");
    return `<tr><td style="padding:8px 0;border-bottom:1px solid ${brand.colors.border};font-family:${brand.fonts.body};font-size:14px;color:${brand.colors.text};">${escapeHtml(i.name)}${options ? `<br><span style="color:${brand.colors.muted};">${escapeHtml(options)}</span>` : ""}</td><td style="padding:8px 8px;border-bottom:1px solid ${brand.colors.border};font-family:${brand.fonts.body};font-size:14px;color:${brand.colors.text};" align="center">${i.quantity} ×</td><td style="padding:8px 0;border-bottom:1px solid ${brand.colors.border};font-family:${brand.fonts.body};font-size:14px;color:${brand.colors.text};" align="right">${escapeHtml(money(i.unit_price_cents * i.quantity, order.currency))}</td></tr>`;
  });
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:16px 0;">${rows.join("")}</table>`;
}

function itemsText(order: OrderView): string {
  return order.items
    .map((i) => {
      const options = Object.entries(i.options).map(([k, v]) => `${k}: ${v}`).join(", ");
      return `- ${i.quantity} × ${i.name}${options ? ` (${options})` : ""} — ${money(i.unit_price_cents * i.quantity, order.currency)}`;
    })
    .join("\n");
}

const plain = (md: string) =>
  md
    .replace(/\[([^\]\n]+)\]\(([^\s)]+)\)/g, "$1 ($2)")
    .replace(/^#{1,3} /gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(.+?)\*/g, "$1");

export function renderCustomerEmail(template: Template, input: RenderInput): { subject: string; html: string; text: string } {
  const { order, brand } = input;
  const vars: Record<string, string> = {
    "store.name": input.store_name,
    "customer.name": order.customer_name ?? "",
    "order.number": order.number,
    "order.status": order.status,
    "order.total": money(order.total_cents, order.currency),
    "order.subtotal": money(order.subtotal_cents, order.currency),
    "order.shipping": money(order.shipping_cents, order.currency),
    "order.tracking": order.tracking ?? "",
    "order.url": input.order_url,
    "order.invoice_url": input.invoice_url ?? "",
  };
  const nullable = { "order.tracking": order.tracking, "order.invoice_url": input.invoice_url, "order.instructions": input.instructions_md || null };
  const body = prepare(template.body_md, input, nullable);
  const parts = body.split(ITEMS_LINE);
  const html = parts.map((p) => renderMarkdown(p, vars)).join(itemsHtml(order, brand));
  const bodyText = parts.map((p) => plain(fill(p, vars))).join(itemsText(order));
  const footer = renderMarkdown(brand.footer_md, vars);
  const logo = input.logo_url
    ? `<img src="${escapeHtml(input.logo_url)}" width="${brand.logo_width}" alt="${escapeHtml(input.store_name)}" style="display:block;border:0;max-width:100%;height:auto;">`
    : "";
  const name =
    brand.header_style === "logo+name" || !logo
      ? `<div style="font-family:${brand.fonts.heading};font-size:20px;color:${brand.colors.text};${logo ? "margin-top:8px;" : ""}">${escapeHtml(input.store_name)}</div>`
      : "";
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:${brand.colors.background};">`;
  const layout = [
    `${page}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${brand.colors.background};"><tr><td align="center" style="padding:24px 12px;">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:${brand.colors.surface};border:1px solid ${brand.colors.border};border-radius:${brand.radius}px;">`,
    `<tr><td style="padding:24px 32px;border-bottom:1px solid ${brand.colors.border};">${logo}${name}</td></tr>`,
    `<tr><td style="padding:24px 32px;font-family:${brand.fonts.body};font-size:16px;line-height:1.5;color:${brand.colors.text};">${html}`,
    `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0 8px;"><tr><td style="background:${brand.colors.accent};border-radius:${brand.radius}px;padding:12px 24px;"><a href="${escapeHtml(input.order_url)}" style="font-family:${brand.fonts.body};font-size:16px;font-weight:bold;color:${brand.colors.accent_text};text-decoration:none;">${CTA[input.locale]}</a></td></tr></table>`,
    `</td></tr>`,
    `<tr><td style="padding:16px 32px;border-top:1px solid ${brand.colors.border};font-family:${brand.fonts.body};font-size:12px;color:${brand.colors.muted};">${footer}</td></tr>`,
    `</table></td></tr></table></body></html>`,
  ];
  const footerText = plain(fill(brand.footer_md, vars));
  return {
    subject: fill(template.subject, vars).replace(/[\r\n]+/g, " "),
    html: layout.join(""),
    text: [bodyText, footerText].filter(Boolean).join("\n\n"),
  };
}

export async function loadCustomerSettings(db: D1Database): Promise<CustomerSettings> {
  return parseCustomerSettings(await getSetting(db, "email.customer", {}));
}

// An order event queues a customer email when it is a customer event, the order has an address and the template is enabled.
export async function queuesCustomerEmail(db: D1Database, event: string, orderId: number): Promise<boolean> {
  if (!CUSTOMER_EVENTS.includes(event as CustomerEvent)) return false;
  const order = await db.prepare("SELECT email FROM orders WHERE id = ?").bind(orderId).first<{ email: string | null }>();
  if (!order?.email) return false;
  return templateFor(await loadCustomerSettings(db), event as CustomerEvent).enabled;
}

// Links are built on the store URL; a sample (preview) may leave it unset.
export async function customerMessage(
  db: D1Database,
  settings: CustomerSettings,
  template: Template,
  order: OrderView,
  extra: { invoice: boolean; instructions: string | null; sample?: boolean },
): Promise<{ subject: string; html: string; text: string }> {
  const store = await getSetting<{ name?: string; url?: string }>(db, "store", {});
  const base = (store.url ?? "").replace(/\/$/, "");
  if (!base && !extra.sample) throw new PermanentError("set store.url so customer emails can link to the order");
  const brand = resolveBrand(await getSetting<BrandInput>(db, "theme.email_brand", {}), settings.brand);
  const routes = await currentRoutes(db);
  const token = order.public_token ?? "";
  return renderCustomerEmail(template, {
    locale: settings.locale,
    brand,
    store_name: store.name ?? "",
    logo_url: brand.logo_url,
    order,
    order_url: `${base}${routes.checkout_success}?order=${encodeURIComponent(token)}`,
    invoice_url: extra.invoice ? `${base}/api/checkout/orders/${encodeURIComponent(token)}/invoice` : null,
    instructions_md: extra.instructions,
  });
}

export async function sendCustomerEmail(env: Env, event: CustomerEvent, order: OrderView): Promise<void> {
  if (!env.RESEND_API_KEY) throw new PermanentError("customer emails need RESEND_API_KEY");
  if (!order.email) throw new PermanentError("order has no customer email");
  const settings = await loadCustomerSettings(env.DB);
  const template = templateFor(settings, event);
  if (!template.enabled) throw new PermanentError("this customer email is disabled");
  const manual = (await getSetting<ManualMethod[]>(env.DB, "payments.manual", [])).find((m) => m.id === order.payment_method);
  const invoice = await env.DB.prepare("SELECT 1 FROM invoices WHERE order_id = ?").bind(order.id).first();
  const message = await customerMessage(env.DB, settings, template, order, { invoice: invoice !== null, instructions: manual?.instructions_md || null });
  await sendResend(env, { from: await senderAddress(env), to: [order.email], ...message });
}
