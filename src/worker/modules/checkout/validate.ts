import type { Context } from "hono";

export class ValidationError extends Error {}

export function fail(message: string): never {
  throw new ValidationError(message);
}

export function text(v: unknown, min: number, max: number, field: string): string {
  if (typeof v !== "string") fail(`${field} must be a string`);
  const s = v.trim();
  if (s.length < min || s.length > max) fail(`${field} must be ${min}-${max} characters`);
  return s;
}

export function int(v: unknown, min: number, max: number, field: string): number {
  if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) fail(`${field} must be an integer from ${min} to ${max}`);
  return v as number;
}

export function bool(v: unknown, field: string): boolean {
  if (typeof v !== "boolean") fail(`${field} must be a boolean`);
  return v;
}

export function array(v: unknown, max: number, field: string): unknown[] {
  if (!Array.isArray(v) || v.length > max) fail(`${field} must be an array of at most ${max} items`);
  return v;
}

export function onInvalid(err: Error, c: Context) {
  if (err instanceof ValidationError || err instanceof SyntaxError) return c.json({ error: err.message }, 400);
  throw err;
}
