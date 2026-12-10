// Plain fetch instead of the stripe SDK: a few endpoints, and the SDK would not save code in a Worker.
const API = "https://api.stripe.com/v1";
const TOLERANCE_SECONDS = 300;
const encoder = new TextEncoder();

// `status` separates a refusal from an outage: a 4xx will not work on a retry, a 5xx or a timeout may.
// `code` is Stripe's machine-readable reason (e.g. charge_already_captured); the message is for the humans.
export class StripeError extends Error {
  constructor(message: string, readonly status = 0, readonly code: string | null = null) {
    super(message);
  }
}

// Nested objects and arrays become Stripe's bracket notation: line_items[0][price_data][currency]=eur.
export function formEncode(params: object): string {
  const out = new URLSearchParams();
  const walk = (key: string, value: unknown) => {
    if (value === undefined || value === null) return;
    if (typeof value === "object") for (const [k, v] of Object.entries(value)) walk(`${key}[${k}]`, v);
    else out.append(key, String(value));
  };
  for (const [k, v] of Object.entries(params)) walk(k, v);
  return out.toString();
}

export async function stripeRequest<T>(
  secretKey: string,
  method: "GET" | "POST" | "DELETE",
  path: string,
  params?: object,
  idempotencyKey?: string,
): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${secretKey}`,
      ...(params ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    body: params ? formEncode(params) : undefined,
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: string } };
  if (!res.ok) {
    const message = data.error?.message ?? `Stripe returned ${res.status}`;
    console.error("stripe request failed", method, path, res.status, message);
    throw new StripeError(message, res.status, data.error?.code ?? null);
  }
  return data as T;
}

// Stripe-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">[,v1=…]. WebCrypto's verify is constant-time.
export async function verifyStripeSignature(secret: string, header: string | null, body: string, now = Date.now()): Promise<boolean> {
  if (!header) return false;
  const parts = header.split(",").map((p) => p.split("=") as [string, string]);
  const timestamp = parts.find(([k]) => k === "t")?.[1];
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!timestamp || !/^\d+$/.test(timestamp) || signatures.length === 0) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const data = encoder.encode(`${timestamp}.${body}`);
  const verdicts = await Promise.all(signatures.map((hex) => crypto.subtle.verify("HMAC", key, hexBytes(hex), data)));
  return verdicts.some(Boolean);
}

const hexBytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));
