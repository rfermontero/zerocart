import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, parse, resolve, sep } from "node:path";
import { buildAssets, hashedName } from "./assets";
import type { BrandInput } from "../shared/email-brand";
import { isSafeTarget } from "../shared/routes";
import { prepare, type ExportData, type MediaFile, type Site } from "./data";
import { createEngine } from "./liquid";
import { parseSchema, type ThemeSchema } from "./theme-schema";

export interface Source {
  url: string;
  token: string;
}

export interface BuildOptions {
  themeDir: string;
  outDir: string;
  publicDir?: string;
  source?: Source;
  // A store that has no export yet (first deploy) or is unreachable builds an empty catalog, with a warning.
  allowEmptySource?: boolean;
  // Offline export file; images are read from an images/ folder next to it.
  data?: string;
  // The zerocart package (store repos): its prebuilt admin, _zc and admin headers are copied in.
  packageDir?: string;
}

export interface BuildReport {
  pages: number;
  assets: number;
  media: number;
  warnings: string[];
}

interface Target {
  url: string;
  template: string;
  ctx: Record<string, unknown>;
  sitemap: boolean;
}

const hashOf = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
const INLINE_SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;

// Every inline script needs a hash in the page's CSP; data blocks get one too, which is harmless.
export function inlineScripts(html: string): string[] {
  return [...html.matchAll(INLINE_SCRIPT)].filter(([, attrs]) => !/(^|\s)src\s*=/i.test(attrs)).map(([, , body]) => body);
}

export function contentSecurityPolicy(scripts: string[]): string {
  return [
    "default-src 'self'",
    ["script-src 'self'", ...scripts.map(hashOf), "https://challenges.cloudflare.com"].join(" "),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "frame-src https://challenges.cloudflare.com",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
  ].join("; ");
}

// Clean URLs: /products/x → products/x/index.html; .html URLs are files as they are.
function fileOf(url: string): string {
  const file = url.endsWith(".html") ? url.slice(1) : url === "/" ? "index.html" : `${url.slice(1).replace(/\/$/, "")}/index.html`;
  if (file.split("/").includes("..")) throw new Error(`invalid route ${url}`);
  return file;
}

// The CSP goes in a meta tag so every page carries its own hashes without a _headers rule per page.
export function withCsp(html: string): string {
  if (!/<head\b[^>]*>/i.test(html)) throw new Error("the layout has no <head>");
  const meta = `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(inlineScripts(html))}">`;
  return html.replace(/<head\b[^>]*>/i, (open) => open + meta);
}
// The attributes tell zc.js to show the theme's age gate; the gate markup itself is the theme's.
export function withAgeGate(html: string, store: Record<string, unknown>): string {
  if (store.age_gate !== true) return html;
  if (!/<html\b[^>]*>/i.test(html)) throw new Error("the layout has no <html>");
  const minAge = Number(store.min_age ?? 18);
  return html.replace(/<html\b([^>]*)>/i, (_, attrs: string) => `<html${attrs} data-zc-age-gate="1" data-zc-min-age="${minAge}">`);
}

// zc.js clears the cart on this route after a paid order.
export function withSuccessRoute(html: string, route: string): string {
  if (!/<html\b[^>]*>/i.test(html)) throw new Error("the layout has no <html>");
  const value = xml(route).replace(/"/g, "&quot;");
  return html.replace(/<html\b([^>]*)>/i, (_, attrs: string) => `<html${attrs} data-zc-success="${value}">`);
}

const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Paths that belong to the Worker, the admin or the storefront's own assets.
const RESERVED = ["admin", "api", "_zc", "assets", "media"];
function assertNotReserved(url: string): void {
  if (RESERVED.includes(url.split("/")[1])) throw new Error(`route ${url} is reserved (admin, api, _zc, assets, media)`);
}

// A page template name only picks page.<name>.liquid from the theme; anything else falls back to page.liquid.
function pageTemplate(name: string | null, themeDir: string, warnings: string[]): string {
  if (!name) return "page";
  if (/^[a-z0-9_-]+$/.test(name) && existsSync(join(themeDir, "templates", `page.${name}.liquid`))) return `page.${name}`;
  warnings.push(`page template "${name}" is not in the theme: using page.liquid`);
  return "page";
}

function targetsOf(site: Site, themeDir: string, warnings: string[]): Target[] {
  const { routes } = site;
  return [
    { url: "/", template: "index", ctx: {}, sitemap: true },
    { url: routes.products, template: "products", ctx: {}, sitemap: true },
    { url: routes.cart, template: "cart", ctx: {}, sitemap: false },
    { url: routes.checkout, template: "checkout", ctx: { checkout_status: null }, sitemap: false },
    { url: routes.checkout_success, template: "checkout", ctx: { checkout_status: "success" }, sitemap: false },
    { url: routes.checkout_cancel, template: "checkout", ctx: { checkout_status: "cancel" }, sitemap: false },
    ...site.products.map((product) => ({ url: product.url, template: "product", ctx: { product }, sitemap: true })),
    ...site.categories.map((category) => ({ url: category.url, template: "category", ctx: { category }, sitemap: true })),
    ...site.pages.map((page) => ({ url: page.url, template: pageTemplate(page.template, themeDir, warnings), ctx: { page }, sitemap: true })),
    { url: "/404.html", template: "404", ctx: {}, sitemap: false },
  ];
}

export async function readTheme(themeDir: string): Promise<{ schema: ThemeSchema; emailLogo: string | null; budget: { page_js_kb: number; page_total_kb: number } }> {
  const path = join(themeDir, "theme.json");
  if (!existsSync(path)) throw new Error(`theme.json not found in ${themeDir}`);
  const raw = JSON.parse(await readFile(path, "utf8"));
  const { logo, ...email } = raw.email ?? {};
  if (logo !== undefined && (typeof logo !== "string" || !/^[\w.-]+(\/[\w.-]+)*$/.test(logo) || logo.split("/").some((p) => p === "." || p === ".."))) throw new Error("email.logo must be a file path under assets/");
  return { schema: parseSchema({ ...raw, email }), emailLogo: logo ?? null, budget: { page_js_kb: 200, page_total_kb: 1024, ...raw.budget } };
}

// The email logo is a theme asset; mail clients fetch it, so it goes out as the absolute URL of its hashed copy on the store.
export async function emailBrand(theme: { schema: ThemeSchema; emailLogo: string | null }, themeDir: string, storeUrl: string): Promise<BrandInput> {
  if (!theme.emailLogo) return theme.schema.email;
  const path = join(themeDir, "assets", theme.emailLogo);
  if (!existsSync(path)) throw new Error(`email.logo ${theme.emailLogo} is not in assets/`);
  const hashed = hashedName(theme.emailLogo, await readFile(path));
  return { ...theme.schema.email, logo_url: `${storeUrl.replace(/\/$/, "")}/assets/${hashed}` };
}

class SourceMissing extends Error {}

async function request(source: Source, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = { authorization: `Bearer ${source.token}`, ...init.headers };
  const res = await fetch(`${source.url}${path}`, { ...init, headers }).catch((error: Error) => {
    throw new SourceMissing(`${init.method ?? "GET"} ${path} unreachable: ${error.message}`);
  });
  if (!res.ok) {
    // A 404 that is not a Zerocart JSON error means nothing answers at the store's URL yet.
    const body = await res.text().catch(() => "");
    const missing = res.status === 404 && !isZerocartError(body);
    throw (missing ? new SourceMissing(`${init.method ?? "GET"} ${path} failed: 404`) : new Error(`${init.method ?? "GET"} ${path} failed: ${res.status}`));
  }
  return res;
}

function isZerocartError(body: string): boolean {
  try {
    return typeof (JSON.parse(body) as { error?: unknown } | null)?.error === "string";
  } catch {
    return false;
  }
}

const EMPTY_EXPORT: ExportData = {
  settings: {},
  categories: [],
  product_categories: [],
  products: [],
  variants: [],
  images: [],
  image_files: [],
  pages: [],
  redirects: [],
};

// Returns the package's own _headers rules (the admin ones).
async function copyPackage(packageDir: string, outDir: string, publicDir: string): Promise<string> {
  const site = join(packageDir, "dist", "site");
  if (!existsSync(join(site, "admin", "index.html"))) {
    throw new Error(`the zerocart admin is not built (${join(site, "admin")} is missing): run npm run build:admin in the zerocart package`);
  }
  // Inside the zerocart repo the package and the output can be the same folder.
  if (resolve(site) !== resolve(outDir)) {
    await rm(join(outDir, "admin"), { recursive: true, force: true });
    await cp(join(site, "admin"), join(outDir, "admin"), { recursive: true });
    if (existsSync(join(site, "_zc"))) await cp(join(site, "_zc"), join(outDir, "_zc"), { recursive: true });
  }
  const headers = join(packageDir, "public", "_headers");
  if (resolve(join(packageDir, "public")) === resolve(publicDir) || !existsSync(headers)) return "";
  return readFile(headers, "utf8");
}

async function prepareOut(outDir: string, protectedDirs: string[]): Promise<void> {
  const out = resolve(outDir);
  if (out === parse(out).root || out === homedir() || [process.cwd(), ...protectedDirs].some((d) => d === out || d.startsWith(out + sep))) {
    throw new Error(`refusing to build into ${outDir}`);
  }
  await mkdir(out, { recursive: true });
  for (const entry of await readdir(out)) {
    if (entry !== "admin") await rm(join(out, entry), { recursive: true, force: true });
  }
}

export async function buildSite(opts: BuildOptions): Promise<BuildReport> {
  if (!opts.source && !opts.data) throw new Error("pass a source URL or an export file (--data)");
  const warnings: string[] = [];
  const theme = await readTheme(opts.themeDir);
  const outDir = resolve(opts.outDir);
  const publicDir = resolve(opts.publicDir ?? "public");

  let exp: ExportData;
  let fetchImage: (m: MediaFile) => Promise<Uint8Array>;
  if (opts.source) {
    const source = opts.source;
    const schema = {
      settings: theme.schema.settings,
      sections: theme.schema.sections,
      product_fields: theme.schema.product_fields,
      email: await emailBrand(theme, opts.themeDir, source.url),
    };
    try {
      await request(source, "/api/build/theme-schema", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(schema),
      });
      exp = (await (await request(source, "/api/build/export")).json()) as ExportData;
    } catch (error) {
      if (!opts.allowEmptySource || !(error instanceof SourceMissing)) throw error;
      warnings.push(`${source.url} has no catalog export yet (${error.message}): building an empty catalog`);
      exp = EMPTY_EXPORT;
    }
    fetchImage = async (m) => new Uint8Array(await (await request(source, `/api/build/export/images/${m.id}/${m.kind}`)).arrayBuffer());
  } else {
    const dataFile = resolve(opts.data!);
    exp = JSON.parse(await readFile(dataFile, "utf8"));
    fetchImage = (m) => readFile(join(dirname(dataFile), "images", `${m.id}-${m.kind}`));
  }
  const site = prepare(exp, theme.schema, warnings);

  await prepareOut(outDir, [resolve(opts.themeDir), publicDir]);
  const publicHeaders = existsSync(join(publicDir, "_headers")) ? await readFile(join(publicDir, "_headers"), "utf8") : "";
  if (existsSync(publicDir)) await cp(publicDir, outDir, { recursive: true, filter: (src) => src !== join(publicDir, "_headers") });

  const packageHeaders = opts.packageDir ? await copyPackage(opts.packageDir, outDir, publicDir) : "";
  const assets = await buildAssets(opts.themeDir, outDir);
  // Verify a batch before writing any of it, so a failure leaves no writes in flight.
  for (let i = 0; i < site.media.length; i += 8) {
    const batch = await Promise.all(
      site.media.slice(i, i + 8).map(async (m) => {
        const bytes = await fetchImage(m);
        if (createHash("sha256").update(bytes).digest("hex") !== m.sha256) throw new Error(`image ${m.id} ${m.kind}: checksum mismatch`);
        return { m, bytes };
      }),
    );
    await Promise.all(
      batch.map(async ({ m, bytes }) => {
        await mkdir(dirname(join(outDir, m.url)), { recursive: true });
        await writeFile(join(outDir, m.url), bytes);
      }),
    );
  }

  const engine = createEngine({ themeDir: opts.themeDir, assets, currency: site.store.currency });
  const base = site.store.url?.replace(/\/$/, "");
  const seen = new Set<string>();
  const sitemap: string[] = [];
  for (const items of Object.values(site.menus)) for (const item of items) if (item.url.startsWith("/")) assertNotReserved(item.url);
  for (const target of targetsOf(site, opts.themeDir, warnings)) {
    assertNotReserved(target.url);
    if (seen.has(target.url)) throw new Error(`two pages share the route ${target.url}`);
    seen.add(target.url);
    const entity = (target.ctx.product ?? target.ctx.category ?? target.ctx.page) as { seo_title: string | null; seo_description: string | null } | undefined;
    const ctx = {
      canonical_url: `${base ?? ""}${target.url}`,
      seo_title: entity?.seo_title ?? null,
      seo_description: entity?.seo_description ?? null,
      store: site.store,
      settings: site.settings,
      menus: site.menus,
      home_sections: site.home_sections,
      routes: site.routes,
      products: site.products,
      categories: site.categories,
      pages: site.pages,
      ...target.ctx,
      request: { path: target.url },
    };
    const content = await engine.renderFile(`templates/${target.template}`, ctx);
    const html = await engine.renderFile("templates/layout", { ...ctx, content_for_layout: content });

    const page = withCsp(withSuccessRoute(withAgeGate(html, site.store), site.routes.checkout_success));
    const file = join(outDir, fileOf(target.url));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, page);
    if (target.sitemap && base) sitemap.push(`<url><loc>${xml(base + target.url)}</loc></url>`);
    checkBudget(target.url, page, outDir, theme.budget, warnings);
  }

  if (base) {
    await writeFile(join(outDir, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemap.join("\n")}\n</urlset>\n`);
  } else {
    warnings.push("store.url is not set: no sitemap.xml");
  }
  await writeFile(
    join(outDir, "robots.txt"),
    `User-agent: *\nDisallow: /admin/\n${base ? `Sitemap: ${base}/sitemap.xml\n` : ""}`,
  );

  for (const { from } of site.redirects) if (from.startsWith("/")) assertNotReserved(from);
  // _redirects has no wildcards, placeholders or protocol-relative targets, and fails past 2000 lines.
  const redirects = site.redirects.filter(({ from, to }) => {
    const valid = from.startsWith("/") && !/[*:]|\/\/|\s/.test(from) && isSafeTarget(to) && !/\s/.test(to);
    if (!valid) warnings.push(`dropped redirect ${from} → ${to}: unsupported source or target`);
    return valid;
  });
  if (redirects.length > 2000) warnings.push(`${redirects.length} redirects: Cloudflare reads at most 2000 from _redirects`);
  await writeFile(join(outDir, "_redirects"), redirects.map((r) => `${r.from} ${r.to} 301\n`).join(""));
  const immutable = "  Cache-Control: public, max-age=31536000, immutable";
  const global = [
    "/*",
    "  Content-Security-Policy: frame-ancestors 'none'",
    "  X-Content-Type-Options: nosniff",
    "  Referrer-Policy: strict-origin-when-cross-origin",
  ];
  await writeFile(
    join(outDir, "_headers"),
    [packageHeaders.trimEnd(), publicHeaders.trimEnd(), global.join("\n"), `/assets/*\n${immutable}`, `/media/*\n${immutable}`]
      .filter(Boolean)
      .join("\n\n") + "\n",
  );

  return { pages: seen.size, assets: assets.size, media: site.media.length, warnings };
}

// Warns (never fails) when a page is over the theme's budget. Counts the page and the assets it references.
function checkBudget(url: string, html: string, outDir: string, budget: { page_js_kb: number; page_total_kb: number }, warnings: string[]): void {
  const refs = [...new Set(html.match(/\/(?:assets|media)\/[^\s,"'<>)]+/g) ?? [])];
  const size = (ref: string) => (existsSync(join(outDir, ref)) ? statSync(join(outDir, ref)).size : 0);
  const inlineJs = inlineScripts(html).reduce((sum, body) => sum + Buffer.byteLength(body), 0);
  const js = inlineJs + refs.filter((r) => r.endsWith(".js")).reduce((sum, r) => sum + size(r), 0);
  const total = Buffer.byteLength(html) + refs.reduce((sum, r) => sum + size(r), 0);
  if (js > budget.page_js_kb * 1024) warnings.push(`${url}: JavaScript is ${(js / 1024).toFixed(0)} KB, budget ${budget.page_js_kb} KB`);
  if (total > budget.page_total_kb * 1024) warnings.push(`${url}: page weighs ${(total / 1024).toFixed(0)} KB, budget ${budget.page_total_kb} KB`);
}
