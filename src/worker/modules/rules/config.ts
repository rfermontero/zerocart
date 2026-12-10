export const ORDER_EVENTS = [
  "order.awaiting_payment",
  "order.paid",
  "order.needs_review",
  "order.shipped",
  "order.cancelled",
  "order.refunded",
] as const;
export const RULE_ACTIONS = ["email", "webhook", "customer_email"] as const;

export type OrderEvent = (typeof ORDER_EVENTS)[number];
export type RuleAction = (typeof RULE_ACTIONS)[number];
export type RuleInput = {
  event: OrderEvent;
  action: RuleAction;
  config: Record<string, unknown>;
  respect_hours: boolean;
  enabled: boolean;
};

export class RuleInputError extends Error {}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function text(value: unknown, max: number, name: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new RuleInputError(`${name} must be 1-${max} characters`);
  }
  return value;
}

export function line(value: unknown, max: number, name: string): string {
  const s = text(value, max, name);
  if (/[\r\n]/.test(s)) throw new RuleInputError(`${name} must be a single line`);
  return s;
}

function parseConfig(action: RuleAction, raw: Record<string, unknown>): Record<string, unknown> {
  switch (action) {
    case "email": {
      const to = raw.to;
      if (!Array.isArray(to) || to.length < 1 || to.length > 10 || !to.every((a) => typeof a === "string" && a.length <= 254 && EMAIL.test(a))) {
        throw new RuleInputError("to must be 1-10 valid email addresses");
      }
      return { to };
    }
    case "webhook": {
      const parsed = new URL(text(raw.url, 2048, "url").trim());
      if (parsed.protocol !== "https:") throw new RuleInputError("url must use https");
      if (parsed.hostname === "localhost" || parsed.hostname.endsWith(".localhost") || parsed.hostname.startsWith("[") || /^\d+(\.\d+){3}$/.test(parsed.hostname)) {
        throw new RuleInputError("url must point to a public host");
      }
      return { url: parsed.href };
    }
    case "customer_email":
      return {
        subject_template: line(raw.subject_template, 200, "subject_template"),
        body_template: text(raw.body_template, 5000, "body_template"),
      };
  }
}

export function parseRuleInput(body: unknown): RuleInput {
  if (!body || typeof body !== "object") throw new RuleInputError("body must be an object");
  const b = body as Record<string, unknown>;
  if (!ORDER_EVENTS.includes(b.event as OrderEvent)) throw new RuleInputError("unknown event");
  if (!RULE_ACTIONS.includes(b.action as RuleAction)) throw new RuleInputError("unknown action");
  const config = b.config && typeof b.config === "object" ? (b.config as Record<string, unknown>) : {};
  try {
    return {
      event: b.event as OrderEvent,
      action: b.action as RuleAction,
      config: parseConfig(b.action as RuleAction, config),
      respect_hours: b.respect_hours === true,
      enabled: b.enabled !== false,
    };
  } catch (err) {
    if (err instanceof RuleInputError) throw err;
    throw new RuleInputError("invalid config");
  }
}

export const money = (cents: number, currency: string) => `${(cents / 100).toFixed(2)} ${currency}`;

export function renderTemplate(
  template: string,
  order: { number: string; total_cents: number; currency: string; tracking: string | null },
): string {
  const values: Record<string, string> = {
    number: order.number,
    total: money(order.total_cents, order.currency),
    tracking: order.tracking ?? "",
  };
  for (const key of Object.keys(values)) values[key] = values[key].replace(/[\r\n]+/g, " ");
  return template.replace(/\{\{\s*order\.(\w+)\s*\}\}/g, (_, key: string) => values[key] ?? "");
}
