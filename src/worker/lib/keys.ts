import type { Env } from "../env";

export type KeyPurpose = "oidc-state" | "secrets";

// HKDF-SHA256 over ZC_SECRET_KEY: one derived key per purpose, so a key used for cookies never equals one used for encryption.
export async function deriveKey(
  env: Env,
  purpose: KeyPurpose,
  usage: ("sign" | "verify" | "encrypt" | "decrypt")[],
  algorithm: "HMAC" | "AES-GCM",
): Promise<CryptoKey> {
  const master = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(atob(env.ZC_SECRET_KEY), (ch) => ch.charCodeAt(0)),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: new TextEncoder().encode(purpose) },
    master,
    { name: algorithm, hash: "SHA-256", length: 256 },
    false,
    usage,
  );
}
