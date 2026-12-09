import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../env";
import { hashToken, SESSION_COOKIE } from "./session";

export const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  const unsafe = c.req.method !== "GET" && c.req.method !== "HEAD";
  if (unsafe && c.req.header("origin") !== new URL(c.req.url).origin) return c.json({ error: "forbidden" }, 403);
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
