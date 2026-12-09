import { fieldError, type Field, type FieldType, type HomeSection, type ThemeSchema } from "./theme-schema";

export interface ExportData {
  settings: Record<string, unknown>;
  categories: { id: number; slug: string; name: string; description: string | null; parent_id: number | null; position: number; seo_title: string | null; seo_description: string | null }[];
  product_categories: { product_id: number; category_id: number }[];
  products: { id: number; slug: string; name: string; description: string | null; kind: string; vat_rate_bp: number; min_age: number | null; custom: Record<string, unknown>; seo_title: string | null; seo_description: string | null }[];
  variants: { id: number; product_id: number; sku: string | null; options: Record<string, string>; price_cents: number; stock: number | null; position: number }[];
  images: { id: number; product_id: number; variant_id: number | null; alt: string | null; position: number }[];
  image_files: { image_id: number; kind: string; mime: string; width: number; height: number; sha256: string }[];
  pages: { slug: string; title: string; body_md: string; template: string | null; seo_title: string | null; seo_description: string | null }[];
  redirects: { from_path: string; to_path: string }[];
}

export interface ImageFile {
  kind: string;
  mime: string;
  width: number;
  height: number;
  url: string;
}

export interface MediaFile {
  id: number;
  kind: string;
  sha256: string;
  url: string;
}

export interface Site {
  store: { currency: string; url?: string; name?: string; [key: string]: unknown };
  settings: Record<string, unknown>;
  routes: Record<string, string>;
  menus: Record<string, { label: string; url: string }[]>;
  home_sections: HomeSection[];
  products: Product[];
  categories: Category[];
  pages: Page[];
  redirects: { from: string; to: string }[];
  media: MediaFile[];
}

export interface Product {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  kind: string;
  min_age: number | null;
  custom: Record<string, unknown>;
  seo_title: string | null;
  seo_description: string | null;
  url: string;
  price_cents: number | null;
  variants: { id: number; sku: string | null; options: Record<string, string>; price_cents: number; stock: number | null }[];
  images: { id: number; alt: string | null; files: ImageFile[] }[];
  categories: Category[];
}

export interface Category {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  seo_title: string | null;
  seo_description: string | null;
  url: string;
  products: Product[];
}

export interface Page {
  slug: string;
  title: string;
  body_md: string;
  template: string | null;
  seo_title: string | null;
  seo_description: string | null;
  url: string;
}

export const DEFAULT_ROUTES: Record<string, string> = {
  product: "/products/:slug",
  category: "/categories/:slug",
  page: "/:slug",
  cart: "/cart",
  checkout: "/checkout",
  checkout_success: "/checkout/success",
  checkout_cancel: "/checkout/cancel",
  products: "/products",
};

const EMPTY: Record<FieldType, string | number | boolean> = { text: "", textarea: "", url: "", color: "#000000", number: 0, checkbox: false, select: "", image: 0 };
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

// Stored theme values that no longer match the schema fall back to the default.
export function themeValues(fields: Field[], stored: unknown): Record<string, unknown> {
  const values: Record<string, unknown> = Object.fromEntries(fields.map((f) => [f.key, f.default ?? f.options?.[0] ?? EMPTY[f.type]]));
  for (const [key, value] of Object.entries(isObject(stored) ? stored : {})) {
    const field = fields.find((f) => f.key === key);
    if (field && !fieldError(field, value)) values[key] = value;
  }
  return values;
}

// Image custom fields hold an image id; the template gets the image itself (null when missing).
function customValues(custom: Record<string, unknown>, fields: Field[], images: Map<number, unknown>): Record<string, unknown> {
  const values = { ...custom };
  for (const field of fields) if (field.type === "image") values[field.key] = images.get(values[field.key] as number) ?? null;
  return values;
}

const fill = (route: string, slug: string) => route.replace(":slug", encodeURIComponent(slug));
const extOf = (mime: string) => mime.split("/")[1].split("+")[0].replace("jpeg", "jpg");

// Targets a theme may link to: an absolute http(s) URL or a single-slash path (never //host or /\\host).
export const isSafeTarget = (value: string): boolean => /^https?:\/\/\S+$/.test(value) || /^\/(?![/\\])\S*$/.test(value);

export function prepare(exp: ExportData, schema: ThemeSchema, warnings: string[] = []): Site {
  const setting = <T>(key: string, fallback: T): T => (exp.settings[key] ?? fallback) as T;
  const routes = { ...DEFAULT_ROUTES };
  for (const [name, route] of Object.entries(setting<Record<string, unknown>>("routes", {}))) {
    if (name in routes && typeof route === "string" && route.startsWith("/")) routes[name] = route;
  }

  const media: MediaFile[] = [];
  const filesByImage = new Map<number, ImageFile[]>();
  for (const f of exp.image_files) {
    if (!/^[a-z0-9]+$/.test(f.kind) || !/^[0-9a-f]{64}$/.test(f.sha256) || !/^image\/[a-z0-9.+-]+$/.test(f.mime)) {
      throw new Error(`image ${f.image_id} has an invalid file record (${f.kind})`);
    }
    const url = `/media/${f.sha256.slice(0, 12)}/${f.image_id}-${f.kind}.${extOf(f.mime)}`;
    media.push({ id: f.image_id, kind: f.kind, sha256: f.sha256, url });
    filesByImage.set(f.image_id, [...(filesByImage.get(f.image_id) ?? []), { kind: f.kind, mime: f.mime, width: f.width, height: f.height, url }]);
  }

  const variantsByProduct = Map.groupBy(exp.variants, (v) => v.product_id);
  const imagesByProduct = Map.groupBy(exp.images, (i) => i.product_id);
  const imageById = new Map(exp.images.map((i) => [i.id, { id: i.id, alt: i.alt, files: filesByImage.get(i.id) ?? [] }]));
  const products: Product[] = exp.products.map((p) => {
    const variants = (variantsByProduct.get(p.id) ?? []).map((v) => ({ id: v.id, sku: v.sku, options: v.options, price_cents: v.price_cents, stock: v.stock }));
    const prices = variants.map((v) => v.price_cents);
    return {
      id: p.id,
      slug: p.slug,
      name: p.name,
      description: p.description,
      kind: p.kind,
      min_age: p.min_age,
      custom: customValues(p.custom, schema.product_fields, imageById),
      seo_title: p.seo_title,
      seo_description: p.seo_description,
      url: fill(routes.product, p.slug),
      price_cents: prices.length ? Math.min(...prices) : null,
      variants,
      images: (imagesByProduct.get(p.id) ?? []).map((i) => imageById.get(i.id)!),
      categories: [],
    };
  });
  const productsById = new Map(products.map((p) => [p.id, p]));

  const categories: Category[] = exp.categories.map((c) => ({
    id: c.id,
    slug: c.slug,
    name: c.name,
    description: c.description,
    seo_title: c.seo_title,
    seo_description: c.seo_description,
    url: fill(routes.category, c.slug),
    products: [],
  }));
  const categoriesById = new Map(categories.map((c) => [c.id, c]));
  for (const link of exp.product_categories) {
    const product = productsById.get(link.product_id);
    const category = categoriesById.get(link.category_id);
    if (product && category) {
      product.categories.push(category);
      category.products.push(product);
    }
  }

  const menuUrl: Record<string, (value: string) => string> = {
    url: (value) => value,
    page: (value) => fill(routes.page, value),
    category: (value) => fill(routes.category, value),
    product: (value) => fill(routes.product, value),
  };
  const menus = Object.fromEntries(
    Object.entries(setting<Record<string, unknown>>("menus", {})).map(([handle, items]) => [
      handle,
      (Array.isArray(items) ? items : [])
        .filter((item) => isObject(item) && typeof item.type === "string" && item.type in menuUrl)
        .map((item) => ({ label: String(item.label), url: menuUrl[item.type as string](String(item.value)) }))
        .filter((item) => {
          if (!isSafeTarget(item.url)) warnings.push(`menu ${handle}: dropped the unsafe link ${item.url}`);
          return isSafeTarget(item.url);
        }),
    ]),
  );

  const sectionSchemas = new Map(schema.sections.map((s) => [s.type, s]));
  const home_sections = (setting<unknown[]>("theme.home_sections", []) as unknown[])
    .filter(isObject)
    .filter((s) => typeof s.type === "string" && sectionSchemas.has(s.type))
    .map((s) => {
      const fields = sectionSchemas.get(s.type as string)!.settings;
      return { type: s.type as string, settings: customValues(themeValues(fields, s.settings), fields, imageById) };
    });

  return {
    store: { currency: "EUR", ...setting<Record<string, string>>("store", {}) },
    settings: customValues(themeValues(schema.settings, exp.settings["theme.settings"]), schema.settings, imageById),
    routes,
    menus,
    home_sections,
    products,
    categories,
    pages: exp.pages.map((p) => ({ ...p, url: fill(routes.page, p.slug) })),
    redirects: exp.redirects.map((r) => ({ from: r.from_path, to: r.to_path })),
    media,
  };
}
