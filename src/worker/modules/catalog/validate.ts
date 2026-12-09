export class InvalidInput extends Error {}

export type FieldDef = {
  key: string;
  type: "text" | "textarea" | "color" | "image" | "select";
  options?: string[];
  required?: boolean;
};

const MAX_CUSTOM_BYTES = 16 * 1024;
const MAX_LENGTH: Record<"text" | "textarea", number> = { text: 500, textarea: 5000 };

export function fail(message: string): never {
  throw new InvalidInput(message);
}

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function int(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) {
    fail(`${field} must be an integer from ${min} to ${max}`);
  }
  return v;
}

export function oneOf<T extends string>(v: unknown, field: string, values: readonly T[]): T {
  if (!values.includes(v as T)) fail(`${field} must be one of ${values.join(", ")}`);
  return v as T;
}

export function optText(v: unknown, field: string, max: number): string | null {
  if (v == null) return null;
  if (typeof v !== "string") fail(`${field} must be a string`);
  const s = v.trim();
  if (s.length > max) fail(`${field} must be at most ${max} characters`);
  return s || null;
}

export function text(v: unknown, field: string, max: number): string {
  const s = optText(v, field, max);
  if (!s) fail(`${field} is required`);
  return s;
}

export function slug(v: unknown): string {
  const s = text(v, "slug", 100);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s)) fail("slug must be lowercase letters, digits and single dashes");
  return s;
}

export function options(v: unknown): Record<string, string> {
  if (v == null) return {};
  if (!isObject(v) || Object.entries(v).some(([k, x]) => k.length > 50 || typeof x !== "string" || x.length > 100)) {
    fail("options must be an object of short strings");
  }
  return v as Record<string, string>;
}

// Without a theme schema any flat object is accepted; with one, only its declared fields.
export function customFields(input: unknown, schema: FieldDef[] | null): Record<string, string | number | boolean> {
  if (input != null && !isObject(input)) fail("custom must be an object");
  const values = (input ?? {}) as Record<string, unknown>;
  const out: Record<string, string | number | boolean> = {};
  if (schema) {
    for (const key of Object.keys(values)) {
      if (!schema.some((f) => f.key === key)) fail(`custom.${key} is not a field of this theme`);
    }
    for (const f of schema) {
      const v = values[f.key];
      if (v == null || v === "") {
        if (f.required) fail(`custom.${f.key} is required`);
        continue;
      }
      // an image is the id of an image row (existence is checked when saving); never a URL, so no script or data: URL reaches the theme
      const valid =
        f.type === "image"
          ? typeof v === "number" && Number.isSafeInteger(v) && v > 0
          : typeof v === "string" &&
            (f.type === "color" ? /^#[0-9a-fA-F]{6}$/.test(v) : f.type === "select" ? !!f.options?.includes(v) : v.length <= MAX_LENGTH[f.type]);
      if (!valid) fail(`custom.${f.key} is not a valid ${f.type}`);
      out[f.key] = v as string | number;
    }
  } else {
    for (const [key, v] of Object.entries(values)) {
      if (v == null) continue;
      const valid = typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));
      if (!valid) fail(`custom.${key} must be a string, number or boolean`);
      out[key] = v as string | number | boolean;
    }
  }
  if (new TextEncoder().encode(JSON.stringify(out)).length > MAX_CUSTOM_BYTES) fail("custom must be at most 16 KB");
  return out;
}
