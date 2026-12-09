export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
  if (!res.ok) {
    // The server's error code (e.g. a Stripe message) goes into the thrown message so screens can show it.
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(`${init.method ?? "GET"} ${path} failed: ${res.status}${body.error ? ` (${body.error})` : ""}`);
  }
  return res.json() as Promise<T>;
}
