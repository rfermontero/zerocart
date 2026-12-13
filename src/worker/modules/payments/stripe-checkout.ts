import type { Env } from "../../env";
import { decryptSecret } from "../../lib/secrets";
import type { ShippingRate } from "../checkout/settings";
import type { ManualMethod } from "./manual";
import { stripeRequest } from "./stripe";
import type { StripeSettings } from "./stripe-settings";

export const DEFAULT_AGE_CONSENT = "Declaro ser mayor de {min_age} años y acepto las condiciones de venta.";

export const STRIPE_METHOD: ManualMethod = { id: "stripe", name: "Card", instructions_md: "", surcharge_cents: 0, enabled: true };
// The order outlives its Checkout Session by 5 minutes, so the expired webhook cancels it, not the cron.
export const STRIPE_SESSION_MS = 31 * 60e3; // Stripe rejects sessions expiring in under 30 min by the time it receives them
export const STRIPE_EXPIRY_MS = STRIPE_SESSION_MS + 5 * 60e3;

export type StripeLine = { name: string; options: string; unit: number; qty: number; minAge: number | null };

// Only countries where the chosen rate ships, so the address Stripe collects matches the shipping charged.
export const stripeCountries = (allowed: string[], rate: ShippingRate) => allowed.filter((c) => rate.countries.includes(c));

const label = (l: StripeLine) => {
  const variant = Object.values(JSON.parse(l.options) as Record<string, string>).join(" / ");
  return variant ? `${l.name} (${variant})` : l.name;
};

export async function createStripeSession(
  env: Env,
  p: {
    stripe: StripeSettings;
    origin: string;
    orderId: number;
    number: string;
    token: string;
    currency: string;
    email: string;
    lines: StripeLine[];
    rate: ShippingRate;
    shippingCents: number;
    termsPage: boolean;
    manualCapture: boolean;
  },
): Promise<{ id: string; url: string }> {
  const key = await decryptSecret(env, p.stripe.secret_key!);
  const currency = p.currency.toLowerCase();
  const minAge = Math.max(0, ...p.lines.map((l) => l.minAge ?? 0));
  const consent = minAge > 0 && p.termsPage;
  return stripeRequest(key, "POST", "/checkout/sessions", {
    mode: "payment",
    allowed_payment_method_types: p.stripe.payment_methods,
    client_reference_id: p.number,
    customer_email: p.email,
    metadata: { order_id: p.orderId },
    line_items: p.lines.map((l) => ({
      quantity: l.qty,
      price_data: { currency, unit_amount: l.unit, product_data: { name: label(l) } },
    })),
    shipping_options: [
      { shipping_rate_data: { type: "fixed_amount", display_name: p.rate.name, fixed_amount: { amount: p.shippingCents, currency } } },
    ],
    shipping_address_collection: { allowed_countries: stripeCountries(p.stripe.allowed_countries, p.rate) },
    phone_number_collection: { enabled: p.stripe.collect_phone },
    allow_promotion_codes: p.stripe.allow_promotion_codes,
    consent_collection: consent ? { terms_of_service: "required" } : undefined,
    custom_text: consent ? { terms_of_service_acceptance: { message: (p.stripe.age_consent_text ?? DEFAULT_AGE_CONSENT).replaceAll("{min_age}", String(minAge)) } } : undefined,
    // Manual capture outside the handling hours: Stripe authorizes now and the cron captures when the shop opens.
    payment_intent_data: {
      statement_descriptor: p.stripe.statement_descriptor ?? undefined,
      capture_method: p.manualCapture ? "manual" : undefined,
    },
    success_url: `${p.origin}/checkout/success?order=${p.token}`,
    cancel_url: `${p.origin}/checkout/cancel`,
    expires_at: Math.floor((Date.now() + STRIPE_SESSION_MS) / 1000),
  }, `checkout-${p.orderId}`);
}
