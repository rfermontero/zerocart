import { describe, expect, it } from "vitest";
import { checkoutBody, isOrderSuccess, stockIds, stripeRedirect } from "./request";

describe("stockIds", () => {
  it("keeps distinct positive safe integers only", () => {
    expect(stockIds(["1", "2", "2", "0", "1.5", "1e3", "-4", "abc", undefined, "9007199254740993"])).toEqual(["1", "2"]);
  });

  it("caps the lookup at 50 ids", () => {
    const ids = stockIds(Array.from({ length: 80 }, (_, i) => String(i + 1)));
    expect(ids).toHaveLength(50);
    expect(ids[0]).toBe("1");
  });
});

describe("checkoutBody", () => {
  it("nests customer and address fields and copies the Turnstile token", () => {
    const body = checkoutBody(
      [
        ["customer.name", "Ana"],
        ["customer.email", "ana@example.com"],
        ["address.country", "ES"],
        ["method_id", "transfer"],
        ["shipping_rate_id", "std"],
        ["accept_terms", "on"],
        ["cf-turnstile-response", "tok"],
      ],
      [{ variantId: 1, qty: 2 }],
    );
    expect(body).toEqual({
      items: [{ variantId: 1, qty: 2 }],
      customer: { name: "Ana", email: "ana@example.com" },
      address: { country: "ES" },
      method_id: "transfer",
      shipping_rate_id: "std",
      accept_terms: true,
      age_confirmed: false,
      turnstile_token: "tok",
    });
  });

  it("ignores fields it does not own, including prototype keys and attempts to overwrite items", () => {
    const body = checkoutBody(
      [
        ["items", "evil"],
        ["__proto__.polluted", "yes"],
        ["constructor.prototype.x", "y"],
        ["customer.name", "Ana"],
        ["unknown", "x"],
      ],
      [{ variantId: 1, qty: 1 }],
    );
    expect(body.items).toEqual([{ variantId: 1, qty: 1 }]);
    expect(Object.keys(body)).not.toContain("unknown");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(body).not.toHaveProperty("turnstile_token");
  });

  it("omits the Turnstile token when there is no widget, so the worker never sees null", () => {
    const body = checkoutBody([["customer.name", "Ana"], ["accept_terms", "on"]], [{ variantId: 1, qty: 1 }]);
    expect(body).not.toHaveProperty("turnstile_token");
  });
});

describe("stripeRedirect", () => {
  it("follows a checkout.stripe.com URL", () => {
    expect(stripeRedirect({ redirect_url: "https://checkout.stripe.com/c/pay/cs_test_1" })).toBe("https://checkout.stripe.com/c/pay/cs_test_1");
  });

  it.each([
    ["another host", "https://evil.example/pay"],
    ["a lookalike host", "https://checkout.stripe.com.evil.example/pay"],
    ["plain http", "http://checkout.stripe.com/c/pay/cs_1"],
    ["a javascript URL", "javascript:alert(1)"],
    ["a relative path", "/checkout/success"],
  ])("ignores %s", (_, url) => {
    expect(stripeRedirect({ redirect_url: url })).toBeNull();
  });

  it("ignores a response without redirect_url", () => {
    expect(stripeRedirect({ number: "Z-1" })).toBeNull();
    expect(stripeRedirect(null)).toBeNull();
  });
});

describe("isOrderSuccess", () => {
  it("matches the success page with an order token", () => {
    expect(isOrderSuccess("/checkout/success", "?order=abc")).toBe(true);
  });

  it("matches the success page when the static host adds a trailing slash", () => {
    expect(isOrderSuccess("/checkout/success/", "?order=abc")).toBe(true);
  });

  it("matches a customised success route instead of the default", () => {
    expect(isOrderSuccess("/gracias/", "?order=abc", "/gracias")).toBe(true);
    expect(isOrderSuccess("/checkout/success", "?order=abc", "/gracias")).toBe(false);
  });

  it.each([
    ["/checkout/success", ""],
    ["/checkout/cancel", "?order=abc"],
    ["/products", "?order=abc"],
  ])("does not match %s %s", (path, search) => {
    expect(isOrderSuccess(path, search)).toBe(false);
  });
});
