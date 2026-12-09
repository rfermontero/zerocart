import { describe, expect, it } from "vitest";
import { AGE_KEY, denyTarget, gateRequired, rememberAge, storedAge } from "./age";

describe("gateRequired", () => {
  it("shows the gate when the store has it on and this browser has not confirmed", () => {
    expect(gateRequired("1", null)).toBe(true);
  });

  it("hides the gate once confirmed, or when the store has it off", () => {
    expect(gateRequired("1", "1")).toBe(false);
    expect(gateRequired("0", null)).toBe(false);
    expect(gateRequired(undefined, null)).toBe(false);
  });

  it("uses a stable storage key", () => {
    expect(AGE_KEY).toBe("zc_age_ok");
  });
});

describe("denyTarget", () => {
  it("keeps https and single-slash targets", () => {
    expect(denyTarget("https://www.example.org/")).toBe("https://www.example.org/");
    expect(denyTarget("/sin-alcohol")).toBe("/sin-alcohol");
  });

  it.each([undefined, "", "javascript:alert(1)", "//evil.example", "/\\evil.example"])("falls back to / for %s", (value) => {
    expect(denyTarget(value)).toBe("/");
  });
});

describe("age storage", () => {
  const working = () => {
    const data = new Map<string, string>();
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) } as unknown as Storage;
  };
  const blocked = () => {
    throw new DOMException("denied", "SecurityError");
  };

  it("remembers a confirmation and reads it back", () => {
    const storage = working();
    rememberAge(() => storage);
    expect(storedAge(() => storage)).toBe("1");
  });

  it("treats blocked storage as not confirmed, and never throws", () => {
    expect(storedAge(blocked)).toBeNull();
    expect(() => rememberAge(blocked)).not.toThrow();
  });
});
