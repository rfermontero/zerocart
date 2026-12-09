import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { Env } from "../env";
import { hashToken, SESSION_COOKIE } from "./session";

export type AdminEnv = { Bindings: Env; Variables: { admin: { email: string } } };

export const requireAdmin = createMiddleware<AdminEnv>(async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  const row = token
    ? await c.env.DB.prepare(
        "SELECT s.email FROM sessions s JOIN admins a ON a.email = s.email WHERE s.token_hash = ? AND s.expires_at > ?",
      )
        .bind(await hashToken(token), Date.now())
        .first<{ email: string }>()
    : null;
  if (!row) return c.json({ error: "unauthorized" }, 401);
  c.set("admin", { email: row.email });
  await next();
});
