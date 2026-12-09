import type { Env } from "../../env";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = ["accounts.google.com", "https://accounts.google.com"];
const SKEW_SECONDS = 60;
const FETCH_TIMEOUT_MS = 5000;
const encoder = new TextEncoder();

type Jwk = JsonWebKey & { kid?: string };

export function b64uEncode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64uDecode(value: string): Uint8Array {
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
}

export const randomToken = () => b64uEncode(crypto.getRandomValues(new Uint8Array(32)));

export async function pkceChallenge(verifier: string): Promise<string> {
  return b64uEncode(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(verifier))));
}

export function authorizeUrl(env: Env, p: { redirectUri: string; state: string; nonce: string; challenge: string }): string {
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: p.redirectUri,
    response_type: "code",
    scope: "openid email",
    state: p.state,
    nonce: p.nonce,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
  });
  return `${AUTH_URL}?${params}`;
}

export async function exchangeCode(env: Env, p: { code: string; verifier: string; redirectUri: string }): Promise<string> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      code: p.code,
      code_verifier: p.verifier,
      grant_type: "authorization_code",
      redirect_uri: p.redirectUri,
    }),
  });
  if (!res.ok) throw new Error(`token exchange failed: ${res.status}`);
  return ((await res.json()) as { id_token: string }).id_token;
}

async function googleKeys(fresh: boolean): Promise<Jwk[]> {
  const cached = fresh ? null : await caches.default.match(JWKS_URL);
  if (cached) return ((await cached.json()) as { keys: Jwk[] }).keys;
  const res = await fetch(JWKS_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`jwks failed: ${res.status}`);
  const body = await res.text();
  const maxAge = /max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? "3600";
  await caches.default.put(JWKS_URL, new Response(body, { headers: { "cache-control": `public, max-age=${maxAge}` } }));
  return (JSON.parse(body) as { keys: Jwk[] }).keys;
}

export async function verifyIdToken(env: Env, idToken: string, nonce: string): Promise<string> {
  const [header, payload, signature] = idToken.split(".");
  if (!header || !payload || !signature) throw new Error("malformed id_token");
  const { alg, kid } = JSON.parse(new TextDecoder().decode(b64uDecode(header))) as { alg?: string; kid?: string };
  if (alg !== "RS256" || !kid) throw new Error("unsupported id_token header");
  const jwk = (await googleKeys(false)).find((k) => k.kid === kid) ?? (await googleKeys(true)).find((k) => k.kid === kid);
  if (!jwk) throw new Error("unknown signing key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64uDecode(signature),
    encoder.encode(`${header}.${payload}`),
  );
  if (!valid) throw new Error("bad id_token signature");

  const claims = JSON.parse(new TextDecoder().decode(b64uDecode(payload))) as Record<string, unknown>;
  const now = Math.floor(Date.now() / 1000);
  if (!ISSUERS.includes(claims.iss as string)) throw new Error("bad iss");
  if (claims.aud !== env.GOOGLE_CLIENT_ID) throw new Error("bad aud");
  if (typeof claims.exp !== "number" || claims.exp < now - SKEW_SECONDS) throw new Error("expired id_token");
  if (typeof claims.iat !== "number" || claims.iat > now + SKEW_SECONDS) throw new Error("bad iat");
  if (claims.nonce !== nonce) throw new Error("bad nonce");
  if (claims.email_verified !== true || typeof claims.email !== "string") throw new Error("email not verified");
  return claims.email.trim().toLowerCase();
}
