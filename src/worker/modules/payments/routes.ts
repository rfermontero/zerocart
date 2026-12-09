import { Hono } from "hono";
import { requireAdmin } from "../../lib/require-admin";
import { getSetting, setSetting } from "../../lib/settings";
import type { AppEnv } from "../../env";
import { DEFAULT_OPTIONS, parseCheckoutOptions, parseShippingRates } from "../checkout/settings";
import { onInvalid } from "../checkout/validate";
import { parseManualMethods } from "./manual";

const payments = new Hono<AppEnv>();
payments.use("*", requireAdmin);
payments.onError(onInvalid);

async function body(req: { json: () => Promise<unknown> }): Promise<Record<string, unknown>> {
  return ((await req.json()) ?? {}) as Record<string, unknown>;
}

payments.get("/manual", async (c) => c.json({ methods: await getSetting(c.env.DB, "payments.manual", []) }));
payments.put("/manual", async (c) => {
  const methods = parseManualMethods((await body(c.req)).methods);
  await setSetting(c.env.DB, "payments.manual", methods);
  return c.json({ methods });
});

payments.get("/shipping", async (c) => c.json({ rates: await getSetting(c.env.DB, "shipping.rates", []) }));
payments.put("/shipping", async (c) => {
  const rates = parseShippingRates((await body(c.req)).rates);
  await setSetting(c.env.DB, "shipping.rates", rates);
  return c.json({ rates });
});

payments.get("/options", async (c) => c.json({ options: await getSetting(c.env.DB, "checkout.options", DEFAULT_OPTIONS) }));
payments.put("/options", async (c) => {
  const options = parseCheckoutOptions((await body(c.req)).options);
  await setSetting(c.env.DB, "checkout.options", options);
  return c.json({ options });
});

export default payments;
