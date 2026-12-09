import { array, fail, int, text } from "./validate";

export type ShippingRate = {
  id: string;
  name: string;
  countries: string[];
  min_subtotal_cents?: number;
  max_subtotal_cents?: number;
  price_cents: number;
  free_over_cents?: number;
};

export type CheckoutOptions = { expiry_days: number; terms_page_slug: string | null };

export const DEFAULT_OPTIONS: CheckoutOptions = { expiry_days: 3, terms_page_slug: null };

const optionalCents = (v: unknown, field: string) => (v == null ? undefined : int(v, 0, 100000000, field));

export function parseShippingRates(input: unknown): ShippingRate[] {
  const rates = array(input, 50, "rates").map((r) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const countries = array(o.countries, 250, "countries").map((c) => {
      if (typeof c !== "string" || !/^[A-Z]{2}$/.test(c)) fail("countries must be ISO 3166-1 alpha-2 codes");
      return c;
    });
    if (countries.length === 0) fail("countries must not be empty");
    const rate: ShippingRate = {
      id: text(o.id, 1, 40, "id"),
      name: text(o.name, 1, 80, "name"),
      countries,
      price_cents: int(o.price_cents, 0, 100000000, "price_cents"),
    };
    const min = optionalCents(o.min_subtotal_cents, "min_subtotal_cents");
    const max = optionalCents(o.max_subtotal_cents, "max_subtotal_cents");
    if (min !== undefined) rate.min_subtotal_cents = min;
    if (max !== undefined) rate.max_subtotal_cents = max;
    if (min !== undefined && max !== undefined && min > max) fail("min_subtotal_cents must not exceed max_subtotal_cents");
    const freeOver = optionalCents(o.free_over_cents, "free_over_cents");
    if (freeOver !== undefined) rate.free_over_cents = freeOver;
    return rate;
  });
  if (new Set(rates.map((r) => r.id)).size !== rates.length) fail("rate ids must be unique");
  return rates;
}

export function parseCheckoutOptions(input: unknown): CheckoutOptions {
  const o = (input ?? {}) as Record<string, unknown>;
  const slug = o.terms_page_slug ?? null;
  if (slug !== null && (typeof slug !== "string" || !/^[a-z0-9-]{1,100}$/.test(slug))) fail("terms_page_slug must be a page slug or null");
  return { expiry_days: int(o.expiry_days, 1, 30, "expiry_days"), terms_page_slug: slug };
}

export function selectShippingRate(rates: ShippingRate[], id: string, country: string, subtotal: number): ShippingRate | undefined {
  return rates.find(
    (r) =>
      r.id === id &&
      r.countries.includes(country) &&
      (r.min_subtotal_cents === undefined || subtotal >= r.min_subtotal_cents) &&
      (r.max_subtotal_cents === undefined || subtotal <= r.max_subtotal_cents),
  );
}

export function shippingCents(rate: ShippingRate, subtotal: number): number {
  return rate.free_over_cents !== undefined && subtotal >= rate.free_over_cents ? 0 : rate.price_cents;
}
