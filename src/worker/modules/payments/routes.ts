import { Hono } from "hono";
import { requireAdmin } from "../../lib/require-admin";
import { getSetting, setSetting } from "../../lib/settings";
import type { AppEnv } from "../../env";
import { DEFAULT_OPTIONS, parseCheckoutOptions, parseShippingRates } from "../checkout/settings";
import { onInvalid } from "../checkout/validate";
import { parseManualMethods } from "./manual";
import { stripeRequest, StripeError } from "./stripe";
import { loadStripe, parseStripeInput, publicView, saveStripe, WEBHOOK_PATH } from "./stripe-settings";
import { decryptSecret } from "../../lib/secrets";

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

payments.get("/stripe", async (c) => c.json(publicView(await loadStripe(c.env.DB))));
payments.put("/stripe", async (c) => {
  try {
    const s = await saveStripe(c.env, parseStripeInput(await body(c.req)), new URL(WEBHOOK_PATH, c.req.url).href);
    return c.json(publicView(s));
  } catch (err) {
    if (err instanceof StripeError) return c.json({ error: err.message }, 400);
    throw err;
  }
});
payments.post("/stripe/test", async (c) => {
  const s = await loadStripe(c.env.DB);
  if (!s.secret_key) return c.json({ error: "no_key" }, 409);
  try {
    const balance = await stripeRequest<{ livemode: boolean }>(await decryptSecret(c.env, s.secret_key), "GET", "/balance");
    return c.json(balance.livemode === (s.mode === "live") ? { ok: true } : { ok: false, error: "key does not match the selected mode" });
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

export default payments;
