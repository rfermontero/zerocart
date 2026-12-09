import { env } from "cloudflare:test";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { AppEnv } from "../env";
import { requireAdmin } from "./require-admin";
import { createSession, SESSION_COOKIE } from "./session";

const admin = "owner@example.com";
const app = new Hono<AppEnv>();
app.get("/protected", requireAdmin, (c) => c.json({ email: c.var.admin.email }));
app.post("/protected", requireAdmin, (c) => c.json({ ok: true }));

const request = (token?: string) =>
  app.request("/protected", { headers: token ? { cookie: `${SESSION_COOKIE}=${token}` } : {} }, env);

const addAdmin = () =>
  env.DB.prepare("INSERT INTO admins (email, created_at) VALUES (?, ?)").bind(admin, Date.now()).run();

describe("requireAdmin", () => {
  it("lets through a valid session and exposes the admin email", async () => {
    await addAdmin();
    const token = await createSession(env.DB, admin);
    const res = await request(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ email: admin });
  });

  it("rejects an expired session with 401", async () => {
    await addAdmin();
    const token = await createSession(env.DB, admin);
    await env.DB.prepare("UPDATE sessions SET expires_at = 0").run();
    expect((await request(token)).status).toBe(401);
  });

  it("rejects a request without the session cookie with 401", async () => {
    expect((await request()).status).toBe(401);
  });

  it("rejects a session whose email is no longer in the admin allowlist with 401", async () => {
    await addAdmin();
    const token = await createSession(env.DB, admin);
    await env.DB.prepare("DELETE FROM admins WHERE email = ?").bind(admin).run();
    expect((await request(token)).status).toBe(401);
  });

  it("rejects a tampered token with 401", async () => {
    await addAdmin();
    const token = await createSession(env.DB, admin);
    const tampered = (token[0] === "A" ? "B" : "A") + token.slice(1);
    expect((await request(tampered)).status).toBe(401);
  });

  it("rejects a state-changing request without an Origin header with 403", async () => {
    await addAdmin();
    const token = await createSession(env.DB, admin);
    const res = await app.request("/protected", { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${token}` } }, env);
    expect(res.status).toBe(403);
  });

  it("rejects a state-changing request from another origin with 403", async () => {
    await addAdmin();
    const token = await createSession(env.DB, admin);
    const res = await app.request(
      "/protected",
      { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: "https://evil.example" } },
      env,
    );
    expect(res.status).toBe(403);
  });

  it("accepts a state-changing request whose Origin is the request's own origin", async () => {
    await addAdmin();
    const token = await createSession(env.DB, admin);
    const res = await app.request(
      "/protected",
      { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: "http://localhost" } },
      env,
    );
    expect(res.status).toBe(200);
  });
});
