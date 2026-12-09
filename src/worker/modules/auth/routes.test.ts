import { env, SELF } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession } from "../../lib/session";

const ORIGIN = "https://example.com";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const owner = "owner@example.com";
const encoder = new TextEncoder();

let privateKey: CryptoKey;
let publicJwk: Record<string, unknown>;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  privateKey = pair.privateKey;
  publicJwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "test-key", alg: "RS256", use: "sig" };
});

beforeEach(async () => {
  await caches.default.delete(JWKS_URL);
  vi.restoreAllMocks();
});

const b64u = (data: ArrayBuffer | string) => {
  const bytes = typeof data === "string" ? encoder.encode(data) : new Uint8Array(data);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const now = () => Math.floor(Date.now() / 1000);

async function signJwt(claims: Record<string, unknown>, key = privateKey, kid = "test-key"): Promise<string> {
  const signingInput = `${b64u(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }))}.${b64u(JSON.stringify(claims))}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(signingInput));
  return `${signingInput}.${b64u(sig)}`;
}

type Login = { state: string; nonce: string; challenge: string; cookie: string };

async function startLogin(): Promise<Login> {
  const res = await SELF.fetch(`${ORIGIN}/api/auth/login/google`, { redirect: "manual" });
  const url = new URL(res.headers.get("location")!);
  return {
    state: url.searchParams.get("state")!,
    nonce: url.searchParams.get("nonce")!,
    challenge: url.searchParams.get("code_challenge")!,
    cookie: res.headers.get("set-cookie")!.split(";")[0],
  };
}

describe("GET /api/auth/login/google", () => {
  it("redirects to Google with PKCE S256, state, nonce and the callback of the request origin", async () => {
    const res = await SELF.fetch(`${ORIGIN}/api/auth/login/google`, { redirect: "manual" });
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get("location")!);
    expect(`${url.origin}${url.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("test-client-id");
    expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback/google`);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("openid email");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get("nonce")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("stores the state, nonce and PKCE verifier in a 10-minute HttpOnly SameSite=Lax cookie", async () => {
    const res = await SELF.fetch(`${ORIGIN}/api/auth/login/google`, { redirect: "manual" });
    const header = res.headers.get("set-cookie") ?? "";
    expect(header).toMatch(/^__Host-zc_oidc=[^;]+;/);
    expect(header).toContain("Max-Age=600");
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain("Path=/");
  });
});

function mockGoogle(idToken: string, challenge: string) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url === TOKEN_URL) {
      const form = new URLSearchParams(String(init?.body));
      const digest = await crypto.subtle.digest("SHA-256", encoder.encode(form.get("code_verifier")!));
      const pkceOk = b64u(digest) === challenge;
      const redirectOk = form.get("redirect_uri") === `${ORIGIN}/api/auth/callback/google`;
      if (!pkceOk || !redirectOk) return new Response("invalid_grant", { status: 400 });
      return Response.json({ id_token: idToken });
    }
    if (url === JWKS_URL) return Response.json({ keys: [publicJwk] });
    throw new Error(`unexpected fetch ${url}`);
  });
}

async function callback(login: Login, claims: Record<string, unknown> = {}, state = login.state) {
  const idToken = await signJwt({
    iss: "https://accounts.google.com",
    aud: "test-client-id",
    email: owner,
    email_verified: true,
    iat: now(),
    exp: now() + 300,
    nonce: login.nonce,
    ...claims,
  });
  const spy = mockGoogle(idToken, login.challenge);
  const res = await SELF.fetch(`${ORIGIN}/api/auth/callback/google?code=code-1&state=${state}`, {
    headers: { cookie: login.cookie },
    redirect: "manual",
  });
  return { res, spy };
}

const sessionCookie = (res: Response) => /__Host-zc_session=[^;]+/.exec(res.headers.get("set-cookie") ?? "")?.[0];
const clearedOidc = (res: Response) => /__Host-zc_oidc=;[^]*Max-Age=0/.test(res.headers.get("set-cookie") ?? "");

describe("GET /api/auth/callback/google", () => {
  beforeEach(async () => {
    await env.DB.prepare("INSERT INTO admins (email, created_at) VALUES (?, ?)").bind(owner, Date.now()).run();
  });

  it("signs in an allowlisted admin: sets the session cookie, clears the state cookie and redirects to /admin/", async () => {
    const login = await startLogin();
    const { res } = await callback(login);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/admin/");
    expect(sessionCookie(res)).toBeDefined();
    expect(clearedOidc(res)).toBe(true);
    const row = await env.DB.prepare("SELECT email FROM sessions").first<{ email: string }>();
    expect(row?.email).toBe(owner);
  });

  it("rejects a state that does not match the cookie without exchanging the code", async () => {
    const login = await startLogin();
    const { res, spy } = await callback(login, {}, "forged");
    expect(res.headers.get("location")).toBe("/admin/?error=sign_in_failed");
    expect(sessionCookie(res)).toBeUndefined();
    expect(clearedOidc(res)).toBe(true);
    expect(spy).not.toHaveBeenCalledWith(TOKEN_URL, expect.anything());
  });

  it("rejects a callback without the state cookie", async () => {
    const login = await startLogin();
    const res = await SELF.fetch(`${ORIGIN}/api/auth/callback/google?code=code-1&state=${login.state}`, { redirect: "manual" });
    expect(res.headers.get("location")).toBe("/admin/?error=sign_in_failed");
    expect(sessionCookie(res)).toBeUndefined();
  });

  it("rejects when Google returns an error instead of a code", async () => {
    const login = await startLogin();
    const res = await SELF.fetch(`${ORIGIN}/api/auth/callback/google?error=access_denied&state=${login.state}`, {
      headers: { cookie: login.cookie },
      redirect: "manual",
    });
    expect(res.headers.get("location")).toBe("/admin/?error=sign_in_failed");
    expect(sessionCookie(res)).toBeUndefined();
  });

  it.each([
    ["a nonce mismatch", { nonce: "replayed" }],
    ["a wrong audience", { aud: "someone-else" }],
    ["an expired token", { exp: now() - 3600 }],
    ["a token issued in the future", { iat: now() + 3600 }],
    ["an unknown issuer", { iss: "https://evil.example" }],
    ["an unverified email", { email_verified: false }],
    ["a missing exp", { exp: undefined }],
    ["a non-numeric exp", { exp: "soon" }],
    ["a missing iat", { iat: undefined }],
    ["a non-numeric iat", { iat: "now" }],
    ["a missing email", { email: undefined }],
  ])("rejects an id_token with %s", async (_name, claims) => {
    const login = await startLogin();
    const { res } = await callback(login, claims);
    expect(res.headers.get("location")).toBe("/admin/?error=sign_in_failed");
    expect(sessionCookie(res)).toBeUndefined();
    expect(clearedOidc(res)).toBe(true);
  });

  it("rejects an id_token whose payload was altered after signing", async () => {
    const login = await startLogin();
    const real = await signJwt({ iss: "https://accounts.google.com", aud: "test-client-id", email: "stranger@example.com", email_verified: true, iat: now(), exp: now() + 300, nonce: login.nonce });
    const [header, , signature] = real.split(".");
    const forged = b64u(JSON.stringify({ iss: "https://accounts.google.com", aud: "test-client-id", email: owner, email_verified: true, iat: now(), exp: now() + 300, nonce: login.nonce }));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input) === JWKS_URL) return Response.json({ keys: [publicJwk] });
      return Response.json({ id_token: `${header}.${forged}.${signature}` });
    });
    const res = await SELF.fetch(`${ORIGIN}/api/auth/callback/google?code=code-1&state=${login.state}`, {
      headers: { cookie: login.cookie },
      redirect: "manual",
    });
    expect(res.headers.get("location")).toBe("/admin/?error=sign_in_failed");
    expect(sessionCookie(res)).toBeUndefined();
  });

  it("calls Google with a timeout signal", async () => {
    const login = await startLogin();
    const { spy } = await callback(login);
    expect(spy.mock.calls.length).toBeGreaterThan(0);
    expect(spy.mock.calls.every(([, init]) => init?.signal instanceof AbortSignal)).toBe(true);
  });

  it("signs in when Google returns the email in another case", async () => {
    const login = await startLogin();
    const { res } = await callback(login, { email: "Owner@Example.com" });
    expect(res.headers.get("location")).toBe("/admin/");
    expect(sessionCookie(res)).toBeDefined();
  });
});

describe("admin allowlist", () => {
  it("rejects a verified email that is not in the admins table", async () => {
    await env.DB.prepare("INSERT INTO admins (email, created_at) VALUES (?, ?)").bind(owner, Date.now()).run();
    const login = await startLogin();
    const { res } = await callback(login, { email: "stranger@example.com" });
    expect(res.headers.get("location")).toBe("/admin/?error=not_allowed");
    expect(sessionCookie(res)).toBeUndefined();
  });

  it("seeds the admins table from ADMIN_EMAILS on the first sign-in, normalised", async () => {
    const login = await startLogin();
    const { res } = await callback(login, { email: "owner@example.com" });
    expect(res.headers.get("location")).toBe("/admin/");
    const { results } = await env.DB.prepare("SELECT email FROM admins ORDER BY email").all<{ email: string }>();
    expect(results.map((r) => r.email)).toEqual(["owner@example.com", "second@example.com"]);
  });

  it("does not seed ADMIN_EMAILS once the admins table has someone", async () => {
    await env.DB.prepare("INSERT INTO admins (email, created_at) VALUES (?, ?)").bind("boss@example.com", Date.now()).run();
    const login = await startLogin();
    const { res } = await callback(login, { email: owner });
    expect(res.headers.get("location")).toBe("/admin/?error=not_allowed");
    const { results } = await env.DB.prepare("SELECT email FROM admins").all<{ email: string }>();
    expect(results.map((r) => r.email)).toEqual(["boss@example.com"]);
  });
});

async function signedInCookie(email = owner): Promise<string> {
  await env.DB.prepare("INSERT OR IGNORE INTO admins (email, created_at) VALUES (?, ?)").bind(email, Date.now()).run();
  return `__Host-zc_session=${await createSession(env.DB, email)}`;
}

describe("GET /api/auth/me", () => {
  it("returns 401 without a session", async () => {
    expect((await SELF.fetch(`${ORIGIN}/api/auth/me`)).status).toBe(401);
  });

  it("returns the signed-in admin's email", async () => {
    const res = await SELF.fetch(`${ORIGIN}/api/auth/me`, { headers: { cookie: await signedInCookie() } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ email: owner });
  });
});

describe("POST /api/auth/logout", () => {
  it("destroys the session and clears the session cookie", async () => {
    const cookie = await signedInCookie();
    const res = await SELF.fetch(`${ORIGIN}/api/auth/logout`, {
      method: "POST",
      headers: { cookie, origin: ORIGIN },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/__Host-zc_session=;[^]*Max-Age=0/);
    expect((await SELF.fetch(`${ORIGIN}/api/auth/me`, { headers: { cookie } })).status).toBe(401);
  });

  it("clears the cookie even when the session is expired", async () => {
    const cookie = await signedInCookie();
    await env.DB.prepare("UPDATE sessions SET expires_at = 0").run();
    const res = await SELF.fetch(`${ORIGIN}/api/auth/logout`, { method: "POST", headers: { cookie, origin: ORIGIN } });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/__Host-zc_session=;[^]*Max-Age=0/);
  });

  it("clears the cookie even when there is no session cookie", async () => {
    const res = await SELF.fetch(`${ORIGIN}/api/auth/logout`, { method: "POST", headers: { origin: ORIGIN } });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/__Host-zc_session=;[^]*Max-Age=0/);
  });

  it("refuses a cross-origin logout", async () => {
    const cookie = await signedInCookie();
    const res = await SELF.fetch(`${ORIGIN}/api/auth/logout`, {
      method: "POST",
      headers: { cookie, origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
    expect((await SELF.fetch(`${ORIGIN}/api/auth/me`, { headers: { cookie } })).status).toBe(200);
  });
});

describe("admins API", () => {
  const adminRows = async () =>
    (await env.DB.prepare("SELECT email FROM admins ORDER BY email").all<{ email: string }>()).results.map((r) => r.email);
  const api = (path: string, init: RequestInit & { cookie?: string } = {}) =>
    SELF.fetch(`${ORIGIN}${path}`, {
      ...init,
      headers: { origin: ORIGIN, ...(init.cookie ? { cookie: init.cookie } : {}), ...(init.body ? { "content-type": "application/json" } : {}) },
    });

  it("requires a session for every method", async () => {
    expect((await api("/api/auth/admins")).status).toBe(401);
    expect((await api("/api/auth/admins", { method: "POST", body: JSON.stringify({ email: "a@example.com" }) })).status).toBe(401);
    expect((await api("/api/auth/admins/a%40example.com", { method: "DELETE" })).status).toBe(401);
  });

  it("lists the admins", async () => {
    const cookie = await signedInCookie();
    await env.DB.prepare("INSERT INTO admins (email, created_at) VALUES (?, ?)").bind("second@example.com", Date.now()).run();
    const res = await api("/api/auth/admins", { cookie });
    expect((await res.json() as { email: string }[]).map((a) => a.email)).toEqual([owner, "second@example.com"]);
  });

  it("adds a normalised email and returns 201", async () => {
    const cookie = await signedInCookie();
    const res = await api("/api/auth/admins", { method: "POST", cookie, body: JSON.stringify({ email: " New@Example.com " }) });
    expect(res.status).toBe(201);
    expect(await adminRows()).toEqual(["new@example.com", owner]);
  });

  it.each([
    ["a malformed email", { email: "not-an-email" }],
    ["a missing email", {}],
    ["a non-string email", { email: 42 }],
  ])("rejects %s with 400", async (_name, body) => {
    const cookie = await signedInCookie();
    const res = await api("/api/auth/admins", { method: "POST", cookie, body: JSON.stringify(body) });
    expect(res.status).toBe(400);
  });

  it("returns 409 when the email is already an admin", async () => {
    const cookie = await signedInCookie();
    const res = await api("/api/auth/admins", { method: "POST", cookie, body: JSON.stringify({ email: owner.toUpperCase() }) });
    expect(res.status).toBe(409);
  });

  it("removes another admin, whose session stops working", async () => {
    const cookie = await signedInCookie();
    const otherCookie = await signedInCookie("second@example.com");
    const res = await api(`/api/auth/admins/${encodeURIComponent("second@example.com")}`, { method: "DELETE", cookie });
    expect(res.status).toBe(200);
    expect(await adminRows()).toEqual([owner]);
    expect((await api("/api/auth/me", { cookie: otherCookie })).status).toBe(401);
  });

  it("refuses to remove yourself", async () => {
    const cookie = await signedInCookie();
    const res = await api(`/api/auth/admins/${encodeURIComponent(owner)}`, { method: "DELETE", cookie });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "cannot_remove_self" });
    expect(await adminRows()).toEqual([owner]);
  });

  it("returns 404 when removing an email that is not an admin", async () => {
    const cookie = await signedInCookie();
    const res = await api(`/api/auth/admins/${encodeURIComponent("ghost@example.com")}`, { method: "DELETE", cookie });
    expect(res.status).toBe(404);
  });

  it("never leaves the allowlist empty when two admins remove each other at once", async () => {
    const cookie = await signedInCookie();
    const otherCookie = await signedInCookie("second@example.com");
    await Promise.all([
      api(`/api/auth/admins/${encodeURIComponent("second@example.com")}`, { method: "DELETE", cookie }),
      api(`/api/auth/admins/${encodeURIComponent(owner)}`, { method: "DELETE", cookie: otherCookie }),
    ]);
    expect((await adminRows()).length).toBeGreaterThanOrEqual(1);
  });
});

describe("OIDC state lifetime", () => {
  beforeEach(async () => {
    await env.DB.prepare("INSERT INTO admins (email, created_at) VALUES (?, ?)").bind(owner, Date.now()).run();
  });
  afterEach(() => vi.useRealTimers());

  it("rejects a state older than 10 minutes even if the cookie is still sent", async () => {
    const login = await startLogin();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 1000);
    const { res } = await callback(login);
    expect(res.headers.get("location")).toBe("/admin/?error=sign_in_failed");
    expect(sessionCookie(res)).toBeUndefined();
  });

  it("accepts a state younger than 10 minutes", async () => {
    const login = await startLogin();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 9 * 60 * 1000);
    const { res } = await callback(login);
    expect(res.headers.get("location")).toBe("/admin/");
  });
});

describe("id_token and state integrity", () => {
  beforeEach(async () => {
    await env.DB.prepare("INSERT INTO admins (email, created_at) VALUES (?, ?)").bind(owner, Date.now()).run();
  });

  const claimsFor = (login: Login, overrides: Record<string, unknown> = {}) => ({
    iss: "https://accounts.google.com",
    aud: "test-client-id",
    email: owner,
    email_verified: true,
    iat: now(),
    exp: now() + 300,
    nonce: login.nonce,
    ...overrides,
  });

  const runWith = (login: Login, idToken: string, cookie = login.cookie) => {
    const spy = mockGoogle(idToken, login.challenge);
    return SELF.fetch(`${ORIGIN}/api/auth/callback/google?code=code-1&state=${login.state}`, {
      headers: { cookie },
      redirect: "manual",
    }).then((res) => ({ res, spy }));
  };

  const jwksCalls = (spy: ReturnType<typeof mockGoogle>) => spy.mock.calls.filter(([url]) => String(url) === JWKS_URL).length;

  it.each([
    ["alg none", { alg: "none" }],
    ["alg HS256", { alg: "HS256" }],
  ])("rejects an unsigned or HMAC-signed id_token with %s", async (_name, header) => {
    const login = await startLogin();
    const body = `${b64u(JSON.stringify({ ...header, kid: "test-key" }))}.${b64u(JSON.stringify(claimsFor(login)))}`;
    const hmac = await crypto.subtle.importKey("raw", encoder.encode("public-key-bytes"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = header.alg === "HS256" ? b64u(await crypto.subtle.sign("HMAC", hmac, encoder.encode(body))) : "";
    const { res } = await runWith(login, `${body}.${sig}`);
    expect(res.headers.get("location")).toBe("/admin/?error=sign_in_failed");
    expect(sessionCookie(res)).toBeUndefined();
  });

  it("rejects an id_token signed with a different key that carries the expected kid", async () => {
    const login = await startLogin();
    const other = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const { res } = await runWith(login, await signJwt(claimsFor(login), other.privateKey));
    expect(res.headers.get("location")).toBe("/admin/?error=sign_in_failed");
  });

  it("rejects a state cookie whose MAC does not match its body", async () => {
    const login = await startLogin();
    const [, mac] = login.cookie.split("=")[1].split(".");
    const forged = { ...login, cookie: `__Host-zc_oidc=${login.cookie.split("=")[1].split(".")[0]}.${mac.slice(0, -2)}AA` };
    const { res } = await runWith(forged, await signJwt(claimsFor(login)));
    expect(res.headers.get("location")).toBe("/admin/?error=sign_in_failed");
  });

  it("rejects a state body swapped in from another login, keeping the first login's MAC", async () => {
    const first = await startLogin();
    const second = await startLogin();
    const [secondBody] = second.cookie.split("=")[1].split(".");
    const [, firstMac] = first.cookie.split("=")[1].split(".");
    const swapped = { ...second, cookie: `__Host-zc_oidc=${secondBody}.${firstMac}` };
    const { res } = await runWith(swapped, await signJwt(claimsFor(second)));
    expect(res.headers.get("location")).toBe("/admin/?error=sign_in_failed");
  });

  it("refreshes the JWKS once on an unknown kid and fails when the key is still absent", async () => {
    const login = await startLogin();
    const { res, spy } = await runWith(login, await signJwt(claimsFor(login), privateKey, "rotated"));
    expect(res.headers.get("location")).toBe("/admin/?error=sign_in_failed");
    expect(jwksCalls(spy)).toBe(2);
  });

  it("accepts a key that appears on the forced refresh", async () => {
    let calls = 0;
    const login = await startLogin();
    const idToken = await signJwt(claimsFor(login));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === JWKS_URL) return Response.json({ keys: calls++ === 0 ? [] : [publicJwk] });
      const digest = await crypto.subtle.digest("SHA-256", encoder.encode(new URLSearchParams(String(init?.body)).get("code_verifier")!));
      if (b64u(digest) !== login.challenge) return new Response("invalid_grant", { status: 400 });
      return Response.json({ id_token: idToken });
    });
    const res = await SELF.fetch(`${ORIGIN}/api/auth/callback/google?code=code-1&state=${login.state}`, {
      headers: { cookie: login.cookie },
      redirect: "manual",
    });
    expect(res.headers.get("location")).toBe("/admin/");
  });

  it("fetches the JWKS once and serves the next login from the cache", async () => {
    const first = await startLogin();
    const { spy } = await runWith(first, await signJwt(claimsFor(first)));
    expect(jwksCalls(spy)).toBe(1);
    spy.mockClear();
    const second = await startLogin();
    const { res } = await runWith(second, await signJwt(claimsFor(second)));
    expect(res.headers.get("location")).toBe("/admin/");
    expect(jwksCalls(spy)).toBe(0);
  });

  it("stores no admins and rejects sign-in when ADMIN_EMAILS is empty", async () => {
    await env.DB.prepare("DELETE FROM admins").run();
    const original = env.ADMIN_EMAILS;
    env.ADMIN_EMAILS = "";
    try {
      const login = await startLogin();
      const { res } = await runWith(login, await signJwt(claimsFor(login)));
      expect(res.headers.get("location")).toBe("/admin/?error=not_allowed");
      const { results } = await env.DB.prepare("SELECT email FROM admins").all();
      expect(results).toEqual([]);
    } finally {
      env.ADMIN_EMAILS = original;
    }
  });
});
