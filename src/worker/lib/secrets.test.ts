import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { deriveKey } from "./keys";
import { decryptSecret, encryptSecret } from "./secrets";

const bytes = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));

describe("encryptSecret / decryptSecret", () => {
  it("round-trips a value", async () => {
    expect(await decryptSecret(env, await encryptSecret(env, "sk_test_123"))).toBe("sk_test_123");
  });

  it("uses a fresh IV, so the same value encrypts differently", async () => {
    expect(await encryptSecret(env, "same")).not.toBe(await encryptSecret(env, "same"));
  });

  it("stores v1:<iv>:<ciphertext> in base64 without the plaintext", async () => {
    const stored = await encryptSecret(env, "sk_live_secret");
    expect(stored).toMatch(/^v1:[A-Za-z0-9+/]+=*:[A-Za-z0-9+/]+=*$/);
    expect(stored).not.toContain("sk_live_secret");
    expect(bytes(stored.split(":")[1]).length).toBe(12);
  });

  it("detects a tampered ciphertext", async () => {
    const [v, iv, ct] = (await encryptSecret(env, "sk_test_123")).split(":");
    const data = bytes(ct);
    data[0] ^= 1;
    await expect(decryptSecret(env, `${v}:${iv}:${btoa(String.fromCharCode(...data))}`)).rejects.toThrow();
  });

  it("cannot be decrypted with the key of another purpose", async () => {
    const [, iv, ct] = (await encryptSecret(env, "sk_test_123")).split(":");
    const other = await deriveKey(env, "oidc-state", ["encrypt", "decrypt"], "AES-GCM");
    await expect(crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(iv) }, other, bytes(ct))).rejects.toThrow();
  });

  it("rejects a value that is not in the v1 format", async () => {
    await expect(decryptSecret(env, "sk_test_plain")).rejects.toThrow("unrecognised secret format");
  });
});
