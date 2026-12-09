// Shared by the Worker (page slugs, redirects, menus) and the Node build.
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

// Targets a theme may link to: an absolute http(s) URL or a single-slash path (never //host or /\\host).
export const isSafeTarget = (value: string): boolean => /^https?:\/\/\S+$/.test(value) || /^\/(?![/\\])\S*$/.test(value);
