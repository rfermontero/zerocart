export type Line = { variantId: number; qty: number };

export const MAX_QTY = 99;

export function parseLines(raw: string | null): Line[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter(
      (l): l is Line => Number.isInteger(l?.variantId) && Number.isInteger(l?.qty) && l.qty > 0 && l.qty <= MAX_QTY,
    );
  } catch {
    return [];
  }
}

export function setLine(lines: Line[], variantId: number, qty: number): Line[] {
  const q = Math.min(qty, MAX_QTY);
  if (q <= 0) return lines.filter((l) => l.variantId !== variantId);
  return lines.some((l) => l.variantId === variantId)
    ? lines.map((l) => (l.variantId === variantId ? { variantId, qty: q } : l))
    : [...lines, { variantId, qty: q }];
}

export function addLine(lines: Line[], variantId: number, qty: number): Line[] {
  return setLine(lines, variantId, (lines.find((l) => l.variantId === variantId)?.qty ?? 0) + qty);
}

// Whether a line can be stored: a positive safe-integer variant and an integer quantity of at least `min`.
export const validLine = (variantId: number, qty: number, min: number) =>
  Number.isSafeInteger(variantId) && variantId > 0 && Number.isInteger(qty) && qty >= min;

export function assertLine(variantId: number, qty: number, min: number): void {
  if (!validLine(variantId, qty, min)) throw new RangeError(`invalid cart line: variantId ${variantId}, qty ${qty}`);
}

export const count = (lines: Line[]) => lines.reduce((sum, l) => sum + l.qty, 0);
