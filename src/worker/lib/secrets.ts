import type { Env } from "../env";
import { deriveKey } from "./keys";

// Stored as v1:<iv>:<ciphertext>, both base64. A new random IV per value; GCM's tag detects tampering.
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (value: string) => Uint8Array.from(atob(value), (ch) => ch.charCodeAt(0));

export async function encryptSecret(env: Env, plaintext: string): Promise<string> {
  const key = await deriveKey(env, "secrets", ["encrypt", "decrypt"], "AES-GCM");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plaintext));
  return `v1:${toBase64(iv)}:${toBase64(new Uint8Array(ciphertext))}`;
}

export async function decryptSecret(env: Env, stored: string): Promise<string> {
  const [version, iv, ciphertext] = stored.split(":");
  if (version !== "v1" || !iv || !ciphertext) throw new Error("unrecognised secret format");
  const key = await deriveKey(env, "secrets", ["encrypt", "decrypt"], "AES-GCM");
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv) }, key, fromBase64(ciphertext));
  return new TextDecoder().decode(plaintext);
}
