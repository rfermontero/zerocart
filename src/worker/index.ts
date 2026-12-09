import { Hono } from "hono";
import auth from "./modules/auth/routes";
import build from "./modules/build/routes";
import catalog from "./modules/catalog/routes";
import checkout from "./modules/checkout/routes";
import invoices from "./modules/invoices/routes";
import orders from "./modules/orders/routes";
import { runOrderCron } from "./modules/orders/cron";
import pages from "./modules/pages/routes";
import payments from "./modules/payments/routes";
import { stripeWebhook } from "./modules/payments/stripe-webhook";
import rules from "./modules/rules/routes";
import { handleRuleQueue } from "./modules/rules/queue";
import type { AppEnv, Env } from "./env";
import { purgeExpiredSessions } from "./lib/session";

const app = new Hono<AppEnv>();

app.get("/api/health", (c) => c.json({ ok: true }));
app.route("/api/auth", auth);
app.route("/api/catalog", catalog);
app.route("/api/build", build);
app.route("/api/checkout", checkout);
app.route("/api/orders", orders);
app.route("/api/rules", rules);
app.route("/api/pages", pages);
// Before the payments router, which requires an admin session; Stripe sends no session or Origin.
app.post("/api/payments/stripe/webhook", stripeWebhook);
app.route("/api/payments", payments);
app.route("/api/invoices", invoices);

export default {
  fetch: app.fetch,
  scheduled: async (_controller, env, ctx) => {
    await Promise.all([runOrderCron(env, ctx), purgeExpiredSessions(env.DB)]);
  },
  queue: (batch, env) => handleRuleQueue(batch, env),
} satisfies ExportedHandler<Env>;
