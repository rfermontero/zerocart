// Shared by the Worker (validates the admin's brand and the theme's `email` block) and the Node build.
export const HEADER_STYLES = ["logo", "logo+name"] as const;
export const COLOR_KEYS = ["background", "surface", "text", "muted", "accent", "accent_text", "border"] as const;
export const FONT_KEYS = ["heading", "body"] as const;
const BRAND_KEYS = ["logo_image_id", "logo_url", "logo_width", "colors", "fonts", "radius", "header_style", "footer_md"];
const GENERIC_FAMILIES = ["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-serif", "ui-sans-serif", "ui-monospace"];

export type HeaderStyle = (typeof HEADER_STYLES)[number];
export type Colors = Record<(typeof COLOR_KEYS)[number], string>;
export type Fonts = Record<(typeof FONT_KEYS)[number], string>;
export type Brand = {
  logo_image_id: number | null;
  logo_url: string | null;
  logo_width: number;
  colors: Colors;
  fonts: Fonts;
  radius: number;
  header_style: HeaderStyle;
  footer_md: string;
};
// A partial brand: what the admin or a theme sets. Absent tokens fall back in resolveBrand.
export type BrandInput = Partial<{
  logo_image_id: number | null;
  logo_url: string | null;
  logo_width: number;
  colors: Partial<Colors>;
  fonts: Partial<Fonts>;
  radius: number;
  header_style: HeaderStyle;
  footer_md: string;
}>;

// Neutral on purpose: a store that sets nothing gets a plain black-and-white layout.
export const DEFAULT_BRAND: Brand = {
  logo_image_id: null,
  logo_url: null,
  logo_width: 160,
  colors: { background: "#f4f4f4", surface: "#ffffff", text: "#1a1a1a", muted: "#6b6b6b", accent: "#1a1a1a", accent_text: "#ffffff", border: "#e5e5e5" },
  fonts: { heading: "Georgia, 'Times New Roman', serif", body: "Arial, Helvetica, sans-serif" },
  radius: 6,
  header_style: "logo+name",
  footer_md: "",
};

export class BrandError extends Error {}

const fail = (message: string): never => {
  throw new BrandError(message);
};
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const COLOR = /^#[0-9a-fA-F]{6}$/;
// Letters, digits, spaces, commas, quotes and hyphens only: no ; { } < > ( ) or url().
const FONT_CHARS = /^[A-Za-z0-9 ,'"-]{1,200}$/;

function int(value: unknown, min: number, max: number, name: string): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) fail(`${name} must be an integer from ${min} to ${max}`);
  return value as number;
}

function fontStack(value: unknown, name: string): string {
  if (typeof value !== "string" || !FONT_CHARS.test(value)) fail(`${name} must be a font stack of letters, digits, commas, quotes and hyphens`);
  const last = value.split(",").at(-1)!.trim().replace(/^["']|["']$/g, "").toLowerCase();
  if (!GENERIC_FAMILIES.includes(last)) fail(`${name} must end with a generic fallback such as serif or sans-serif`);
  return value;
}

function logoUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 2048 || /[\s"'<>]/.test(value)) fail("logo_url must be an absolute https URL");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail("logo_url must be an absolute https URL");
  }
  if (url.protocol !== "https:") fail("logo_url must be an absolute https URL");
  return value;
}

function tokens<K extends string>(value: unknown, keys: readonly K[], name: string, check: (v: unknown, n: string) => string): Partial<Record<K, string>> {
  if (!isObject(value)) fail(`${name} must be an object`);
  const out: Partial<Record<K, string>> = {};
  for (const [key, token] of Object.entries(value)) {
    if (!keys.includes(key as K)) fail(`${name}.${key} is not a brand token`);
    out[key as K] = check(token, `${name}.${key}`);
  }
  return out;
}

export function parseBrand(input: unknown): BrandInput {
  if (input === undefined || input === null) return {};
  if (!isObject(input)) fail("brand must be an object");
  for (const key of Object.keys(input)) if (!BRAND_KEYS.includes(key)) fail(`brand.${key} is not a brand token`);
  const out: BrandInput = {};
  if ("logo_image_id" in input) out.logo_image_id = input.logo_image_id === null ? null : int(input.logo_image_id, 1, 2147483647, "logo_image_id");
  if ("logo_url" in input) out.logo_url = input.logo_url === null ? null : logoUrl(input.logo_url);
  if ("logo_width" in input) out.logo_width = int(input.logo_width, 16, 600, "logo_width");
  if ("colors" in input) out.colors = tokens(input.colors, COLOR_KEYS, "colors", (v, n) => (typeof v === "string" && COLOR.test(v) ? v : fail(`${n} must be a #rrggbb colour`)));
  if ("fonts" in input) out.fonts = tokens(input.fonts, FONT_KEYS, "fonts", fontStack);
  if ("radius" in input) out.radius = int(input.radius, 0, 32, "radius");
  if ("header_style" in input) {
    if (!HEADER_STYLES.includes(input.header_style as HeaderStyle)) fail("header_style must be logo or logo+name");
    out.header_style = input.header_style as HeaderStyle;
  }
  if ("footer_md" in input) {
    if (typeof input.footer_md !== "string" || input.footer_md.length > 2000) fail("footer_md must be text up to 2000 characters");
    out.footer_md = input.footer_md;
  }
  return out;
}

// Precedence: framework defaults < theme (theme.json `email`) < admin. A logo set by the admin (image or URL,
// null meaning none) replaces the theme's logo as a whole.
export function resolveBrand(theme: BrandInput, admin: BrandInput): Brand {
  const logo = "logo_image_id" in admin || "logo_url" in admin ? admin : theme;
  return {
    logo_image_id: logo.logo_image_id ?? null,
    logo_url: logo.logo_url ?? null,
    logo_width: admin.logo_width ?? theme.logo_width ?? DEFAULT_BRAND.logo_width,
    colors: { ...DEFAULT_BRAND.colors, ...theme.colors, ...admin.colors },
    fonts: { ...DEFAULT_BRAND.fonts, ...theme.fonts, ...admin.fonts },
    radius: admin.radius ?? theme.radius ?? DEFAULT_BRAND.radius,
    header_style: admin.header_style ?? theme.header_style ?? DEFAULT_BRAND.header_style,
    footer_md: admin.footer_md ?? theme.footer_md ?? DEFAULT_BRAND.footer_md,
  };
}
