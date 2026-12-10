import type { Line } from "./cart";

const GROUPS = ["customer", "address"];
const TOP_LEVEL = ["method_id", "shipping_rate_id"];

// Stock is fetched for at most 50 distinct variant ids per request.
export function stockIds(values: (string | undefined)[]): string[] {
  const ids = [...new Set(values)].filter((v): v is string => v !== undefined && /^[1-9]\d*$/.test(v) && Number.isSafeInteger(Number(v)));
  return ids.slice(0, 50);
}

export function checkoutBody(entries: [string, string][], items: Line[]): Record<string, unknown> {
  const body: Record<string, any> = {
    items,
    customer: {},
    address: {},
    accept_terms: entries.some(([k]) => k === "accept_terms"),
    age_confirmed: entries.some(([k]) => k === "age_confirmed"),
  };
  // No widget means no key: the worker rejects a null token.
  const token = entries.find(([k]) => k === "cf-turnstile-response")?.[1];
  if (token) body.turnstile_token = token;
  for (const [key, value] of entries) {
    const dot = key.indexOf(".");
    const group = dot > 0 ? key.slice(0, dot) : "";
    if (Object.hasOwn(body, group) && GROUPS.includes(group)) body[group][key.slice(dot + 1)] = value;
    else if (TOP_LEVEL.includes(key)) body[key] = value;
  }
  return body;
}

// Only a Stripe-hosted URL is followed; anything else the server returns is ignored.
export function stripeRedirect(data: unknown): string | null {
  const url = (data as { redirect_url?: unknown } | null)?.redirect_url;
  if (typeof url !== "string") return null;
  try {
    return new URL(url).origin === "https://checkout.stripe.com" ? url : null;
  } catch {
    return null;
  }
}

// The static host serves dir/index.html, so the browser may arrive with a trailing slash.
const trimSlash = (path: string) => path.replace(/\/$/, "");
export const isOrderSuccess = (pathname: string, search: string, successRoute = "/checkout/success") =>
  trimSlash(pathname) === trimSlash(successRoute) && new URLSearchParams(search).has("order");
