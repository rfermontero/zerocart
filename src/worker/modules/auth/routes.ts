import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppEnv, Env } from "../../env";
import { requireAdmin } from "../../lib/require-admin";
import { clearSessionCookie, createSession, destroySession, setSessionCookie, SESSION_COOKIE } from "../../lib/session";
import { authorizeUrl, b64uDecode, b64uEncode, exchangeCode, pkceChallenge, randomToken, verifyIdToken } from "./google";

const OIDC_COOKIE = "__Host-zc_oidc";
const OIDC_TTL_SECONDS = 600;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

type OidcState = { state: string; nonce: string; verifier: string };

async function hmacKey(env: Env): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    Uint8Array.from(atob(env.ZC_SECRET_KEY), (ch) => ch.charCodeAt(0)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function sealState(env: Env, value: OidcState): Promise<string> {
  const body = b64uEncode(encoder.encode(JSON.stringify(value)));
  const mac = await crypto.subtle.sign("HMAC", await hmacKey(env), encoder.encode(body));
  return `${body}.${b64uEncode(new Uint8Array(mac))}`;
}

async function openState(env: Env, sealed: string): Promise<OidcState | null> {
  try {
    const [body, mac] = sealed.split(".");
    const valid = await crypto.subtle.verify("HMAC", await hmacKey(env), b64uDecode(mac), encoder.encode(body));
    return valid ? (JSON.parse(decoder.decode(b64uDecode(body))) as OidcState) : null;
  } catch {
    return null;
  }
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();
const isEmail = (email: string) => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

async function bootstrapAdmins(env: Env): Promise<void> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM admins").first<{ n: number }>();
  if (row?.n) return;
  const emails = env.ADMIN_EMAILS.split(",").map(normalizeEmail).filter(Boolean);
  if (emails.length)
    await env.DB.batch(
      emails.map((email) => env.DB.prepare("INSERT OR IGNORE INTO admins (email, created_at) VALUES (?, ?)").bind(email, Date.now())),
    );
}

const app = new Hono<AppEnv>();

app.get("/login/google", async (c) => {
  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken();
  setCookie(c, OIDC_COOKIE, await sealState(c.env, { state, nonce, verifier }), {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: OIDC_TTL_SECONDS,
  });
  const redirectUri = `${new URL(c.req.url).origin}/api/auth/callback/google`;
  return c.redirect(authorizeUrl(c.env, { redirectUri, state, nonce, challenge: await pkceChallenge(verifier) }));
});

app.get("/callback/google", async (c) => {
  const sealed = getCookie(c, OIDC_COOKIE);
  deleteCookie(c, OIDC_COOKIE, { path: "/", secure: true });
  const oidc = sealed ? await openState(c.env, sealed) : null;
  const { code, state, error } = c.req.query();
  if (!oidc || error || !code || state !== oidc.state) return c.redirect("/admin/?error=sign_in_failed");

  let email: string;
  try {
    const redirectUri = `${new URL(c.req.url).origin}/api/auth/callback/google`;
    const idToken = await exchangeCode(c.env, { code, verifier: oidc.verifier, redirectUri });
    email = await verifyIdToken(c.env, idToken, oidc.nonce);
  } catch {
    return c.redirect("/admin/?error=sign_in_failed");
  }

  await bootstrapAdmins(c.env);
  const allowed = await c.env.DB.prepare("SELECT 1 FROM admins WHERE email = ?").bind(email).first();
  if (!allowed) return c.redirect("/admin/?error=not_allowed");
  setSessionCookie(c, await createSession(c.env.DB, email));
  return c.redirect("/admin/");
});

app.get("/me", requireAdmin, (c) => c.json({ email: c.var.admin.email }));

app.post("/logout", requireAdmin, async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await destroySession(c.env.DB, token);
  clearSessionCookie(c);
  return c.json({ ok: true });
});

app.get("/admins", requireAdmin, async (c) => {
  const { results } = await c.env.DB.prepare("SELECT email, created_at FROM admins ORDER BY created_at, email").all();
  return c.json(results);
});

app.post("/admins", requireAdmin, async (c) => {
  const body = await c.req.json<{ email?: unknown }>().catch(() => null);
  const email = typeof body?.email === "string" ? normalizeEmail(body.email) : "";
  if (!isEmail(email)) return c.json({ error: "invalid_email" }, 400);
  const res = await c.env.DB.prepare("INSERT OR IGNORE INTO admins (email, created_at) VALUES (?, ?)").bind(email, Date.now()).run();
  if (!res.meta.changes) return c.json({ error: "already_admin" }, 409);
  return c.json({ email }, 201);
});

app.delete("/admins/:email", requireAdmin, async (c) => {
  const email = normalizeEmail(c.req.param("email"));
  if (email === c.var.admin.email) return c.json({ error: "cannot_remove_self" }, 409);
  // The count check is in the same statement so two admins removing each other cannot empty the list.
  const res = await c.env.DB.prepare("DELETE FROM admins WHERE email = ? AND (SELECT COUNT(*) FROM admins) > 1").bind(email).run();
  if (res.meta.changes) return c.json({ ok: true });
  const exists = await c.env.DB.prepare("SELECT 1 FROM admins WHERE email = ?").bind(email).first();
  return exists ? c.json({ error: "cannot_remove_last_admin" }, 409) : c.json({ error: "not_found" }, 404);
});

export default app;
