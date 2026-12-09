import { DEFAULT_ROUTES } from "../../../shared/routes";
import { fail, int, isObject, optText, text } from "../catalog/validate";
import { ADMIN_PATHS } from "./urls";

export type Store = {
  name: string;
  url: string | null;
  currency: string;
  legal_name: string | null;
  registry: string | null;
  tax_id: string | null;
  address: string | null;
  email: string | null;
  phone: string | null;
  age_notice: string | null;
  age_gate: boolean;
  min_age: number;
};
export type Hours = { open: string; close: string; tz: string };

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const PATTERN = /^\/(?:[a-z0-9-]+|:slug)(?:\/(?:[a-z0-9-]+|:slug))*$/;
const DYNAMIC_ROUTES = ["product", "category", "page"];

export function parseStore(input: unknown): Store {
  if (!isObject(input)) fail("store must be an object");
  const rawUrl = optText(input.url, "url", 200);
  let url: string | null = null;
  if (rawUrl !== null) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      fail("url must be a valid https URL");
    }
    if (parsed.protocol !== "https:" || parsed.pathname !== "/" || parsed.search || parsed.hash) fail("url must be an https origin, without a path");
    url = parsed.origin;
  }
  const currency = input.currency ?? "EUR";
  if (typeof currency !== "string" || !Intl.supportedValuesOf("currency").includes(currency)) fail("currency must be an ISO 4217 code");
  const email = optText(input.email, "email", 254);
  if (email !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("email must be an email address");
  if (input.age_gate != null && typeof input.age_gate !== "boolean") fail("age_gate must be true or false");
  return {
    name: text(input.name, "name", 200),
    url,
    currency,
    legal_name: optText(input.legal_name, "legal_name", 200),
    registry: optText(input.registry, "registry", 300),
    tax_id: optText(input.tax_id, "tax_id", 30),
    address: optText(input.address, "address", 500),
    email,
    phone: optText(input.phone, "phone", 40),
    age_notice: optText(input.age_notice, "age_notice", 500),
    age_gate: input.age_gate === true,
    min_age: input.min_age == null ? 18 : int(input.min_age, "min_age", 0, 99),
  };
}

// Overrides only: keys not sent keep their default. A route pattern has :slug exactly once when it names an item.
export function parseRoutes(input: unknown): Record<string, string> {
  if (!isObject(input)) fail("routes must be an object");
  const routes: Record<string, string> = {};
  for (const [name, pattern] of Object.entries(input)) {
    if (!(name in DEFAULT_ROUTES)) fail(`${name} is not a route`);
    if (typeof pattern !== "string" || pattern.length > 200 || !PATTERN.test(pattern)) {
      fail(`${name} must be a path of lowercase segments, with :slug where the item goes`);
    }
    const placeholders = pattern.split("/").filter((s) => s === ":slug").length;
    if (placeholders !== (DYNAMIC_ROUTES.includes(name) ? 1 : 0)) fail(`${name} must have :slug ${DYNAMIC_ROUTES.includes(name) ? "once" : "nowhere"}`);
    const first = pattern.split("/")[1];
    if (ADMIN_PATHS.includes(first)) fail(`${name} cannot start with ${first}`);
    routes[name] = pattern;
  }
  const merged = { ...DEFAULT_ROUTES, ...routes };
  if (new Set(Object.values(merged)).size !== Object.keys(merged).length) fail("two routes cannot share a pattern");
  return routes;
}

export function parseHours(input: unknown): Hours | null {
  if (input == null) return null;
  if (!isObject(input)) fail("hours must be an object");
  const open = text(input.open, "open", 5);
  const close = text(input.close, "close", 5);
  if (!HHMM.test(open) || !HHMM.test(close)) fail("open and close must be HH:MM");
  const tz = text(input.tz, "tz", 64);
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
  } catch {
    fail("tz must be an IANA time zone");
  }
  return { open, close, tz };
}
