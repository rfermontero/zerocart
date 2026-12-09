import { describe, expect, it } from "vitest";
import { addLine, count, MAX_QTY, parseLines, setLine } from "./cart";

describe("cart lines", () => {
  it("adds to an existing line instead of duplicating it, capped at 99", () => {
    expect(addLine([{ variantId: 1, qty: 2 }], 1, 3)).toEqual([{ variantId: 1, qty: 5 }]);
    expect(addLine([{ variantId: 1, qty: 98 }], 1, 5)).toEqual([{ variantId: 1, qty: MAX_QTY }]);
  });

  it("keeps line order and appends new variants", () => {
    expect(addLine([{ variantId: 1, qty: 1 }], 2, 1)).toEqual([{ variantId: 1, qty: 1 }, { variantId: 2, qty: 1 }]);
  });

  it("setLine with 0 removes the line", () => {
    expect(setLine([{ variantId: 1, qty: 2 }, { variantId: 2, qty: 1 }], 1, 0)).toEqual([{ variantId: 2, qty: 1 }]);
  });

  it("counts units, not lines", () => {
    expect(count([{ variantId: 1, qty: 2 }, { variantId: 2, qty: 3 }])).toBe(5);
    expect(count([])).toBe(0);
  });
});

describe("parseLines", () => {
  it("returns an empty cart for missing or corrupt storage", () => {
    expect(parseLines(null)).toEqual([]);
    expect(parseLines("{not json")).toEqual([]);
    expect(parseLines('{"a":1}')).toEqual([]);
  });

  it("drops entries that are not valid lines", () => {
    const raw = JSON.stringify([
      { variantId: 1, qty: 2 },
      { variantId: "2", qty: 1 },
      { variantId: 3, qty: 0 },
      { variantId: 4, qty: 100 },
      null,
    ]);
    expect(parseLines(raw)).toEqual([{ variantId: 1, qty: 2 }]);
  });
});
