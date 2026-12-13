import type { Env } from "../../env";
import { decryptSecret, encryptSecret } from "../../lib/secrets";
import { getSetting } from "../../lib/settings";
import { array, bool, fail, text } from "../checkout/validate";
import { stripeRequest } from "./stripe";

export const WEBHOOK_PATH = "/api/payments/stripe/webhook";
export const WEBHOOK_EVENTS = ["checkout.session.completed", "checkout.session.expired", "charge.refunded"];

export type StripeSettings = {
  mode: "test" | "live";
  enabled: boolean;
  allowed_countries: string[];
  collect_phone: boolean;
  allow_promotion_codes: boolean;
  statement_descriptor: string | null;
  payment_methods: string[];
  age_consent_text?: string | null; // {min_age} is replaced; the Spanish default applies when unset
  secret_key?: string; // encrypted, v1:…
  secret_key_hint?: string; // sk_live_…4f2a, the only form the admin ever shows
  webhook_endpoint_id?: string;
};

// Conservative Checkout allowed_payment_method_types (Stripe removed payment_method_types for Sessions in 2026-09); Apple/Google Pay render through `card`, so they are not listed.
export const STRIPE_PAYMENT_METHODS: readonly string[] = ["card", "bizum", "bancontact", "ideal", "sepa_debit", "klarna", "link"];

export const DEFAULT_STRIPE: StripeSettings = {
  mode: "test",
  enabled: false,
  allowed_countries: ["ES"],
  collect_phone: false,
  allow_promotion_codes: false,
  statement_descriptor: null,
  payment_methods: ["card"],
};

// Existing stores predate payment_methods, so stored settings are merged over the defaults.
export const loadStripe = async (db: D1Database) => ({ ...DEFAULT_STRIPE, ...(await getSetting<StripeSettings>(db, "payments.stripe", DEFAULT_STRIPE)) });

export const stripeReady = (s: StripeSettings) => s.enabled && !!s.secret_key && !!s.webhook_endpoint_id;

export const publicView = (s: StripeSettings) => ({
  mode: s.mode,
  enabled: s.enabled,
  allowed_countries: s.allowed_countries,
  collect_phone: s.collect_phone,
  allow_promotion_codes: s.allow_promotion_codes,
  statement_descriptor: s.statement_descriptor,
  payment_methods: s.payment_methods,
  age_consent_text: s.age_consent_text ?? null,
  secret_key: s.secret_key_hint ?? null,
});

export async function stripeSecretKey(env: Env): Promise<string | null> {
  const s = await loadStripe(env.DB);
  return s.secret_key ? decryptSecret(env, s.secret_key) : null;
}

export function parseStripeInput(input: unknown) {
  const o = (input ?? {}) as Record<string, unknown>;
  if (o.mode !== "test" && o.mode !== "live") fail("mode must be test or live");
  const mode: StripeSettings["mode"] = o.mode;
  const countries = array(o.allowed_countries, 250, "allowed_countries").map((c) => {
    if (typeof c !== "string" || !/^[A-Z]{2}$/.test(c)) fail("allowed_countries must be ISO 3166-1 alpha-2 codes");
    return c;
  });
  if (countries.length === 0) fail("allowed_countries must not be empty");
  // Stripe's rules: at least one letter, and none of < > \ ' " *
  const descriptor = o.statement_descriptor == null || o.statement_descriptor === "" ? null : text(o.statement_descriptor, 1, 22, "statement_descriptor");
  if (descriptor !== null && !/^(?=.*[A-Za-z])[^<>\\'"*]+$/.test(descriptor)) fail("statement_descriptor needs a letter and cannot contain < > \\ ' \" *");
  const secretKey = o.secret_key == null || o.secret_key === "" ? undefined : text(o.secret_key, 1, 200, "secret_key");
  if (secretKey !== undefined && !new RegExp(`^(sk|rk)_${mode}_`).test(secretKey)) fail(`secret_key must be an sk_${mode}_ or rk_${mode}_ key`);
  const paymentMethods = array(o.payment_methods, 8, "payment_methods").map((m) => {
    if (typeof m !== "string" || !STRIPE_PAYMENT_METHODS.includes(m)) fail(`payment_methods must be one of ${STRIPE_PAYMENT_METHODS.join(", ")}`);
    return m;
  });
  if (paymentMethods.length === 0) fail("payment_methods must not be empty");
  return {
    mode,
    enabled: bool(o.enabled, "enabled"),
    allowed_countries: countries,
    collect_phone: bool(o.collect_phone, "collect_phone"),
    allow_promotion_codes: bool(o.allow_promotion_codes, "allow_promotion_codes"),
    statement_descriptor: descriptor,
    payment_methods: paymentMethods,
    age_consent_text: o.age_consent_text == null || o.age_consent_text === "" ? null : text(o.age_consent_text, 1, 300, "age_consent_text"),
    secret_key: secretKey,
  };
}

// The webhook secret is returned only at creation, so it is stored encrypted at once. The new settings and
// secret are written in one batch; the old endpoint is deleted last, so a failure earlier keeps the old one working.
export async function saveStripe(env: Env, input: ReturnType<typeof parseStripeInput>, webhookUrl: string): Promise<StripeSettings> {
  const current = await loadStripe(env.DB);
  if (input.mode !== current.mode && !input.secret_key && current.secret_key) fail("secret_key is required when switching mode");
  if (input.enabled && !input.secret_key && !current.secret_key) fail("save a secret key before enabling Stripe");
  if (input.payment_methods.includes("bizum")) {
    const store = await getSetting<{ currency?: string }>(env.DB, "store", {});
    if ((store.currency ?? "EUR").toUpperCase() !== "EUR") fail("bizum requires the store currency to be EUR");
  }
  const { secret_key: key, ...fields } = input;
  let next: StripeSettings = { ...current, ...fields };
  const writes = [];
  if (key) {
    const endpoint = await stripeRequest<{ id: string; secret: string }>(key, "POST", "/webhook_endpoints", {
      url: webhookUrl,
      enabled_events: WEBHOOK_EVENTS,
    });
    next = { ...next, secret_key: await encryptSecret(env, key), secret_key_hint: maskKey(key), webhook_endpoint_id: endpoint.id };
    writes.push(upsert(env.DB, "payments.stripe.webhook_secret", await encryptSecret(env, endpoint.secret)));
  }
  await env.DB.batch([upsert(env.DB, "payments.stripe", next), ...writes]);
  if (key && current.secret_key && current.webhook_endpoint_id) {
    const old = await decryptSecret(env, current.secret_key);
    await stripeRequest(old, "DELETE", `/webhook_endpoints/${current.webhook_endpoint_id}`).catch(() => {}); // old key may be revoked already
  }
  return next;
}

const upsert = (db: D1Database, key: string, value: unknown) =>
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(key, JSON.stringify(value));

export const maskKey = (key: string) => key.replace(/^((?:sk|rk)_(?:test|live)_)[\s\S]*(.{4})$/, "$1…$2");
