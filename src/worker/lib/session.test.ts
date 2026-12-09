import { env } from "cloudflare:test";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createSession, destroySession, hashToken, setSessionCookie, SESSION_COOKIE } from "./session";

const admin = "owner@example.com";
const addAdmin = () =>
  env.DB.prepare("INSERT INTO admins (email, created_at) VALUES (?, ?)").bind(admin, Date.now()).run();

describe("createSession", () => {
  it("returns a 32-byte base64url token and stores only its SHA-256 hash for 7 days", async () => {
    await addAdmin();
    const token = await createSession(env.DB, admin);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const row = await env.DB.prepare("SELECT * FROM sessions").first<{
      token_hash: string;
      email: string;
      created_at: number;
      expires_at: number;
    }>();
    expect(row?.token_hash).toBe(await hashToken(token));
    expect(row?.token_hash).not.toBe(token);
    expect(row?.email).toBe(admin);
    expect(row!.expires_at - row!.created_at).toBe(7 * 24 * 60 * 60 * 1000);
  });
});

describe("destroySession", () => {
  it("deletes only the session for the given token", async () => {
    await addAdmin();
    const destroyed = await createSession(env.DB, admin);
    const kept = await createSession(env.DB, admin);
    await destroySession(env.DB, destroyed);
    const { results } = await env.DB.prepare("SELECT token_hash FROM sessions").all<{ token_hash: string }>();
    expect(results.map((r) => r.token_hash)).toEqual([await hashToken(kept)]);
  });
});

describe("setSessionCookie", () => {
  it("sets the cookie with HttpOnly; Secure; SameSite=Strict; Path=/", async () => {
    const app = new Hono();
    app.get("/", (c) => {
      setSessionCookie(c, "abc");
      return c.text("ok");
    });
    const res = await app.request("/");
    const header = res.headers.get("set-cookie") ?? "";
    expect(header).toContain(`${SESSION_COOKIE}=abc`);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
    expect(header).toContain("SameSite=Strict");
    expect(header).toContain("Path=/");
  });
});
