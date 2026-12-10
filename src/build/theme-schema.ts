import { type BrandInput, parseBrand } from "../shared/email-brand";
// Shared by the Worker (validates what the build and the admin send) and the Node build.
// image values are image ids (product custom fields resolve them to the image in the Liquid context)
export const FIELD_TYPES = ["text", "textarea", "url", "color", "number", "checkbox", "select", "image"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface Field {
  key: string;
  type: FieldType;
  label: string;
  default?: string | number | boolean;
  options?: string[];
}

export interface SectionSchema {
  type: string;
  label: string;
  settings: Field[];
}

export interface ThemeSchema {
  settings: Field[];
  sections: SectionSchema[];
  product_fields: Field[];
  email: BrandInput;
}

export interface HomeSection {
  type: string;
  settings: Record<string, unknown>;
}

export class InvalidInput extends Error {}

const KEY = /^[a-z][a-z0-9_]{0,63}$/;
const COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const URL_VALUE = /^(https?:\/\/|\/(?!\/))[^\s"'<>]*$/i;
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
function fail(message: string): never {
  throw new InvalidInput(message);
}

export function fieldError(field: Field, value: unknown): string | null {
  switch (field.type) {
    case "text":
      return typeof value === "string" && value.length <= 2000 ? null : "must be text up to 2000 characters";
    case "textarea":
      return typeof value === "string" && value.length <= 10000 ? null : "must be text up to 10000 characters";
    case "url":
      return typeof value === "string" && URL_VALUE.test(value) ? null : "must be an http(s) or site-relative URL";
    case "color":
      return typeof value === "string" && COLOR.test(value) ? null : "must be a hex colour";
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? null : "must be a number";
    case "checkbox":
      return typeof value === "boolean" ? null : "must be true or false";
    case "select":
      return typeof value === "string" && (field.options ?? []).includes(value) ? null : "must be one of the options";
    case "image":
      return Number.isInteger(value) && (value as number) > 0 ? null : "must be an image id";
  }
}

function parseField(input: unknown, where: string): Field {
  if (!isObject(input) || typeof input.key !== "string" || !KEY.test(input.key)) fail(`${where}.key is invalid`);
  if (!FIELD_TYPES.includes(input.type as FieldType)) fail(`${where}.type is not a supported field type`);
  if (typeof input.label !== "string" || input.label.length > 200) fail(`${where}.label must be text up to 200 characters`);
  const field: Field = { key: input.key, type: input.type as FieldType, label: input.label };
  if (field.type === "select") {
    const options = input.options;
    if (!Array.isArray(options) || options.length === 0 || !options.every((o) => typeof o === "string" && o.length <= 200))
      fail(`${where}.options must be a non-empty list of text`);
    field.options = options as string[];
  }
  if (input.default !== undefined) {
    const error = fieldError(field, input.default);
    if (error) fail(`${where}.default ${error}`);
    field.default = input.default as Field["default"];
  }
  return field;
}

function parseFields(input: unknown, where: string): Field[] {
  if (!Array.isArray(input)) fail(`${where} must be an array`);
  const fields = input.map((f, i) => parseField(f, `${where}[${i}]`));
  if (new Set(fields.map((f) => f.key)).size !== fields.length) fail(`${where} has duplicate keys`);
  return fields;
}

export function parseSchema(input: unknown): ThemeSchema {
  if (!isObject(input)) fail("theme schema must be an object");
  const sections = input.sections ?? [];
  if (!Array.isArray(sections)) fail("sections must be an array");
  return {
    email: parseEmail(input.email),
    settings: parseFields(input.settings ?? [], "settings"),
    product_fields: parseFields(input.product_fields ?? [], "product_fields"),
    sections: sections.map((s, i) => {
      if (!isObject(s) || typeof s.type !== "string" || !KEY.test(s.type)) fail(`sections[${i}].type is invalid`);
      if (typeof s.label !== "string" || s.label.length > 200) fail(`sections[${i}].label must be text`);
      return { type: s.type as string, label: s.label as string, settings: parseFields(s.settings ?? [], `sections[${i}].settings`) };
    }),
  };
}

function parseEmail(input: unknown): BrandInput {
  try {
    return parseBrand(input);
  } catch (err) {
    return fail(err instanceof Error ? err.message : "email is invalid");
  }
}

function parseValues(fields: Field[], input: unknown, where: string): Record<string, unknown> {
  if (!isObject(input ?? {})) fail(`${where} must be an object`);
  const values: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input ?? {})) {
    const field = fields.find((f) => f.key === key) ?? fail(`${where}.${key} is not in the theme schema`);
    const error = fieldError(field, value);
    if (error) fail(`${where}.${key} ${error}`);
    values[key] = value;
  }
  return values;
}

// Validates the admin's theme form against the schema the build pushed.
export function parseThemeValues(
  schema: ThemeSchema,
  input: unknown,
): { settings: Record<string, unknown>; home_sections: HomeSection[] } {
  if (!isObject(input)) fail("body must be an object");
  if (!Array.isArray(input.home_sections)) fail("home_sections must be an array");
  return {
    settings: parseValues(schema.settings, input.settings, "settings"),
    home_sections: input.home_sections.map((s, i) => {
      const section = isObject(s) ? schema.sections.find((x) => x.type === s.type) : undefined;
      if (!section) fail(`home_sections[${i}].type is not a theme section`);
      return { type: section.type, settings: parseValues(section.settings, (s as Record<string, unknown>).settings, `home_sections[${i}].settings`) };
    }),
  };
}
