import { describe, expect, it } from "vitest";
import { BrandError, DEFAULT_BRAND, parseBrand, resolveBrand } from "./email-brand";

const rejects = (input: unknown) => expect(() => parseBrand(input)).toThrow(BrandError);

describe("parseBrand", () => {
  it("keeps only the tokens it is given", () => {
    expect(parseBrand({ colors: { accent: "#c9a227" }, radius: 12 })).toEqual({ colors: { accent: "#c9a227" }, radius: 12 });
    expect(parseBrand(undefined)).toEqual({});
  });

  it("accepts a font stack that ends in a generic family", () => {
    expect(parseBrand({ fonts: { heading: "'Cormorant Garamond', Georgia, serif" } })).toEqual({ fonts: { heading: "'Cormorant Garamond', Georgia, serif" } });
  });

  it("refuses CSS and markup injection and stacks without a fallback", () => {
    rejects({ fonts: { body: "Arial; background: url(http://evil.example/x)" } });
    rejects({ fonts: { body: "Arial } <script>" } });
    rejects({ fonts: { body: "'Cormorant Garamond'" } });
    rejects({ fonts: { body: "" } });
  });

  it("requires six-digit hex colours and known colour tokens only", () => {
    rejects({ colors: { accent: "red" } });
    rejects({ colors: { accent: "#fff" } });
    rejects({ colors: { shadow: "#000000" } });
  });

  it("checks ranges, enums and lengths", () => {
    rejects({ radius: 33 });
    rejects({ logo_width: 10 });
    rejects({ header_style: "name" });
    rejects({ footer_md: "x".repeat(2001) });
    rejects({ unknown_token: true });
  });

  it("accepts only absolute https logo URLs without quotes or markup", () => {
    expect(parseBrand({ logo_url: "https://shop.example.com/logo.png" })).toEqual({ logo_url: "https://shop.example.com/logo.png" });
    rejects({ logo_url: "http://shop.example.com/logo.png" });
    rejects({ logo_url: "/logo.png" });
    rejects({ logo_url: 'https://shop.example.com/a"b.png' });
  });
});

describe("resolveBrand", () => {
  it("falls back to the neutral framework defaults", () => {
    expect(resolveBrand({}, {})).toEqual(DEFAULT_BRAND);
  });

  it("lets the theme override the defaults and the admin override the theme, token by token", () => {
    const brand = resolveBrand({ colors: { accent: "#111111", border: "#222222" }, radius: 12 }, { colors: { accent: "#333333" } });
    expect(brand.colors).toMatchObject({ accent: "#333333", border: "#222222", text: DEFAULT_BRAND.colors.text });
    expect(brand.radius).toBe(12);
  });

  it("uses the admin logo when the admin set one, including an explicit no-logo", () => {
    expect(resolveBrand({ logo_url: "https://shop.example.com/theme.png" }, {}).logo_url).toBe("https://shop.example.com/theme.png");
    expect(resolveBrand({ logo_url: "https://shop.example.com/theme.png" }, { logo_image_id: 7, logo_url: null })).toMatchObject({ logo_image_id: 7, logo_url: null });
    expect(resolveBrand({ logo_url: "https://shop.example.com/theme.png" }, { logo_image_id: null, logo_url: null }).logo_url).toBeNull();
  });
});
