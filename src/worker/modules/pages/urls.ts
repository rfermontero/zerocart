import { DEFAULT_ROUTES, isSafeTarget } from "../../../shared/routes";
import { getSetting } from "../../lib/settings";
import { fail, text } from "../catalog/validate";

// Paths the Worker, the admin and the storefront's own assets use. The build refuses pages, redirects and menu links under them.
export const ADMIN_PATHS = ["admin", "api", "_zc", "assets", "media"];

export async function currentRoutes(db: D1Database): Promise<Record<string, string>> {
  return { ...DEFAULT_ROUTES, ...(await getSetting<Record<string, string>>(db, "routes", {})) };
}

// A page slug may not be a path another route or the Worker already owns.
export function reservedSlugs(routes: Record<string, string>): Set<string> {
  const prefixes = Object.values(routes).map((r) => r.split("/")[1]).filter((s) => s && !s.startsWith(":"));
  return new Set([...ADMIN_PATHS, ...prefixes]);
}

export const routeUrl = (pattern: string, slug: string) => pattern.replace(":slug", slug);

// A changed slug keeps the old URL working. Upserting makes the latest change win over an older row at the same path.
export function movedRedirect(db: D1Database, from: string, to: string): D1PreparedStatement {
  return db
    .prepare(
      "INSERT INTO redirects (from_path, to_path, source, created_at) VALUES (?, ?, 'auto', ?) ON CONFLICT (from_path) DO UPDATE SET to_path = excluded.to_path, source = 'auto'",
    )
    .bind(from, to, Date.now());
}

// A redirect wins over the page at the same path in Cloudflare, so a page cannot take such a URL.
export async function assertNoRedirectAt(db: D1Database, url: string): Promise<void> {
  if (await db.prepare("SELECT 1 FROM redirects WHERE from_path = ?").bind(url).first()) fail(`a redirect starts at ${url}`);
}

export function parseRedirect(body: Record<string, unknown>): { from: string; to: string } {
  const from = text(body.from, "from", 300);
  const to = text(body.to, "to", 300);
  if (!from.startsWith("/") || /[*:]|\/\/|\s/.test(from) || ADMIN_PATHS.includes(from.split("/")[1])) {
    fail("from must be a single-slash path without wildcards, placeholders or reserved prefixes");
  }
  if (!isSafeTarget(to) || /\s/.test(to)) fail("to must be an http(s) URL or a single-slash path");
  return { from, to };
}
