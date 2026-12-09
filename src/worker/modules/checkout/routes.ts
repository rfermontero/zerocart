import { Hono } from "hono";
import type { AppEnv } from "../../env";
import { getSetting } from "../../lib/settings";
import type { ManualMethod } from "../payments/manual";
import { DEFAULT_OPTIONS, type CheckoutOptions, type ShippingRate } from "./settings";
import { fail, onInvalid } from "./validate";

const checkout = new Hono<AppEnv>();
checkout.onError(onInvalid);

checkout.get("/config", async (c) => {
  const db = c.env.DB;
  const [methods, rates, options] = await Promise.all([
    getSetting<ManualMethod[]>(db, "payments.manual", []),
    getSetting<ShippingRate[]>(db, "shipping.rates", []),
    getSetting<CheckoutOptions>(db, "checkout.options", DEFAULT_OPTIONS),
  ]);
  return c.json({
    methods: methods.filter((m) => m.enabled).map(({ id, name, surcharge_cents }) => ({ id, name, surcharge_cents })),
    shipping_rates: rates,
    terms_page_slug: options.terms_page_slug,
    turnstile_site_key: c.env.TURNSTILE_SITE_KEY ?? null,
  });
});

checkout.get("/stock", async (c) => {
  const raw = c.req.query("ids") ?? "";
  const ids = raw ? raw.split(",") : [];
  if (ids.length > 50 || !ids.every((id) => /^[1-9]\d{0,11}$/.test(id))) fail("ids must be up to 50 variant ids");
  c.header("Cache-Control", "max-age=30");
  if (ids.length === 0) return c.json({});
  const { results } = await c.env.DB.prepare(
    `SELECT v.id, v.stock FROM variants v JOIN products p ON p.id = v.product_id
     WHERE p.status = 'active' AND v.id IN (${ids.map(() => "?").join(",")})`,
  )
    .bind(...ids)
    .all<{ id: number; stock: number | null }>();
  return c.json(Object.fromEntries(results.map((r) => [r.id, r.stock])));
});

export default checkout;
