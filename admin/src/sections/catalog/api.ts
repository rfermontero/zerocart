export type Category = {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  parent_id: number | null;
  position: number;
  seo_title: string | null;
  seo_description: string | null;
};

export type Variant = { id: number; sku: string | null; options: Record<string, string>; price_cents: number; stock: number | null };

export type Image = { id: number; alt: string | null; position: number; variant_id: number | null; kinds: string[] };

export type Product = {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  status: "draft" | "active" | "archived";
  kind: "simple" | "bundle";
  vat_rate_bp: number;
  min_age: number | null;
  custom: Record<string, string | number | boolean>;
  seo_title: string | null;
  seo_description: string | null;
  category_ids: number[];
  variants: Variant[];
  images: Image[];
  components: { variant_id: number; quantity: number }[];
};

export type ComponentOption = { variant_id: number; name: string; options: Record<string, string>; stock: number | null };

export type FieldDef = {
  key: string;
  type: "text" | "textarea" | "color" | "image" | "select";
  options?: string[];
  required?: boolean;
};

export async function parse<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data.error ? [data.error, data.field].filter(Boolean).join(": ") : `HTTP ${res.status}`;
    throw new Error(message);
  }
  return data as T;
}

export function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  return fetch(`/api/catalog${path}`, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((res) => parse<T>(res));
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
