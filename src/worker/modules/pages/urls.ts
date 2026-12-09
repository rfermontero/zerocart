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

// A URL that goes live again: a manual redirect there refuses it, and an automatic one is dropped.
export async function claimUrl(db: D1Database, url: string): Promise<D1PreparedStatement[]> {
  if (await db.prepare("SELECT 1 FROM redirects WHERE from_path = ? AND source = 'manual'").bind(url).first()) fail(`a redirect starts at ${url}`);
  return [db.prepare("DELETE FROM redirects WHERE from_path = ? AND source = 'auto'").bind(url)];
}

// The old URL redirects to the new one. Redirects that pointed at the old URL follow it, so no chain or loop forms.
export function movedRedirects(db: D1Database, from: string, to: string): D1PreparedStatement[] {
  if (from === to) return [];
  return [
    db.prepare("DELETE FROM redirects WHERE from_path = ? AND source = 'auto'").bind(to),
    db.prepare("UPDATE redirects SET to_path = ? WHERE to_path = ? AND source = 'auto'").bind(to, from),
    db
      .prepare(
        "INSERT INTO redirects (from_path, to_path, source, created_at) VALUES (?, ?, 'auto', ?) ON CONFLICT (from_path) DO UPDATE SET to_path = excluded.to_path WHERE redirects.source = 'auto'",
      )
      .bind(from, to, Date.now()),
  ];
}

// URLs the storefront serves now: no redirect may start at one of them.
export async function liveUrls(db: D1Database): Promise<Set<string>> {
  const routes = await currentRoutes(db);
  const [pages, products, categories] = await db.batch([
    db.prepare("SELECT slug FROM pages WHERE status = 'published'"),
    db.prepare("SELECT slug FROM products WHERE status = 'active'"),
    db.prepare("SELECT slug FROM categories"),
  ]);
  const urls = [
    ...(pages.results as { slug: string }[]).map((r) => routeUrl(routes.page, r.slug)),
    ...(products.results as { slug: string }[]).map((r) => routeUrl(routes.product, r.slug)),
    ...(categories.results as { slug: string }[]).map((r) => routeUrl(routes.category, r.slug)),
    ...Object.values(routes).filter((r) => !r.includes(":slug")),
  ];
  return new Set(urls);
}

export function parseRedirect(body: Record<string, unknown>): { from: string; to: string } {
  const from = text(body.from, "from", 300);
  const to = text(body.to, "to", 300);
  if (!from.startsWith("/") || /[*:]|\/\/|\s/.test(from) || ADMIN_PATHS.includes(from.split("/")[1])) {
    fail("from must be a single-slash path without wildcards, placeholders or reserved prefixes");
  }
  if (!isSafeTarget(to) || /\s/.test(to)) fail("to must be an http(s) URL or a single-slash path");
  if (from === to) fail("from and to must differ");
  return { from, to };
}
