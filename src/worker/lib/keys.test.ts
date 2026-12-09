import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { deriveKey } from "./keys";

const mac = async (key: CryptoKey) =>
  new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("same message")));

describe("deriveKey", () => {
  it("derives the same key for the same purpose", async () => {
    const a = await mac(await deriveKey(env, "oidc-state", ["sign", "verify"], "HMAC"));
    const b = await mac(await deriveKey(env, "oidc-state", ["sign", "verify"], "HMAC"));
    expect(a).toEqual(b);
  });

  it("derives different keys for different purposes", async () => {
    const state = await mac(await deriveKey(env, "oidc-state", ["sign", "verify"], "HMAC"));
    const secrets = await mac(await deriveKey(env, "secrets", ["sign", "verify"], "HMAC"));
    expect(state).not.toEqual(secrets);
  });
});
