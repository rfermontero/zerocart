// Storefront behaviour on top of /_zc/zc.js (window.zc): cart drawer, variants, checkout, order status.
interface Entry { id: number; name: string; url: string; options: Record<string, string>; price: number; minAge: number | null }
interface Line { variantId: number; qty: number }
interface Method { id: string; name: string; surcharge_cents: number }
interface Rate { id: string; name: string; countries: string[]; price_cents: number; free_over_cents?: number; min_subtotal_cents?: number; max_subtotal_cents?: number }
interface Config { methods: Method[]; shipping_rates: Rate[]; terms_page_slug: string | null; turnstile_site_key: string | null }
interface ZcApi {
  cart: { items: Line[]; add(variantId: number, qty?: number): void; setQty(variantId: number, qty: number): void; remove(variantId: number): void };
  checkout(form: HTMLFormElement): Promise<{ ok: boolean; status: number; data: any }>;
}

const zc = (window as unknown as { zc: ZcApi }).zc;
const catalog = new Map<number, Entry>();
for (const entry of JSON.parse(document.getElementById("zc-catalog")?.textContent ?? "[]") as Entry[]) catalog.set(entry.id, entry);
const money = new Intl.NumberFormat(document.documentElement.lang || "en", { style: "currency", currency: document.documentElement.dataset.currency || "EUR" });
const eur = (cents: number) => money.format(cents / 100);
const optionsLabel = (entry: Entry) => Object.values(entry.options).join(" / ");

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

const drawer = document.querySelector<HTMLDialogElement>("[data-zc-drawer]");
const openDrawer = () => {
  if (drawer && !drawer.open) drawer.showModal();
};

// Cart lines
function renderCart() {
  const lines = zc.cart.items.filter((line) => catalog.has(line.variantId));
  for (const list of document.querySelectorAll<HTMLElement>("[data-zc-cart-lines]")) {
    if (lines.length === 0) {
      list.replaceChildren(el("p", "Your cart is empty."));
      continue;
    }
    const items = lines.map((line) => {
      const entry = catalog.get(line.variantId)!;
      const item = el("li");
      const qty = el("input", "", { type: "number", min: "1", max: "99", value: String(line.qty), "aria-label": `Quantity of ${entry.name}`, "data-zc-qty": String(line.variantId) });
      const remove = el("button", "Remove", { type: "button", "data-zc-remove": String(line.variantId) });
      const link = el("a", entry.name, { href: entry.url });
      item.append(link, el("span", eur(entry.price * line.qty / 100)), el("span", optionsLabel(entry), { class: "meta" }), qty, remove);
      return item;
    });
    const subtotal = lines.reduce((sum, line) => sum + catalog.get(line.variantId)!.price * line.qty, 0);
    list.replaceChildren(el("ul", "", { class: "lines" }), el("p", `Subtotal: ${eur(subtotal)}`));
    list.querySelector("ul")!.append(...items);
  }
}

document.addEventListener("change", (e) => {
  const input = e.target instanceof HTMLInputElement && e.target.dataset.zcQty ? e.target : null;
  if (!input) return;
  const qty = Math.min(99, Math.max(1, Math.trunc(Number(input.value)) || 1));
  zc.cart.setQty(Number(input.dataset.zcQty), qty);
});

document.addEventListener("click", (e) => {
  const target = e.target instanceof Element ? e.target : null;
  if (target?.closest("[data-zc-remove]")) zc.cart.remove(Number(target.closest<HTMLElement>("[data-zc-remove]")!.dataset.zcRemove));
  if (target?.closest("[data-zc-cart-toggle]") && drawer) {
    e.preventDefault();
    openDrawer();
  }
  if (target?.closest("[data-zc-close]")) drawer?.close();
});

document.addEventListener("zc:cart-add", openDrawer);
document.addEventListener("zc:cart-change", () => {
  renderCart();
  checkout?.refresh();
});
renderCart();

// Product variants: one select drives the price, stock badge and add button
const variant = document.querySelector<HTMLSelectElement>("[data-zc-variant]");
const addButton = document.querySelector<HTMLElement>("[data-zc-variant-add]");
function selectVariant() {
  if (!variant) return;
  for (const node of document.querySelectorAll<HTMLElement>("[data-variant]")) node.hidden = node.dataset.variant !== variant.value;
  if (addButton) addButton.dataset.zcAdd = variant.value;
}
variant?.addEventListener("change", selectVariant);
selectVariant();

// Checkout: only here does the Turnstile script load
const form = document.querySelector<HTMLFormElement>("[data-zc-checkout]");
const checkout = form && initCheckout(form);

function initCheckout(form: HTMLFormElement) {
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const rates = form.querySelector<HTMLSelectElement>("[data-zc-rates]")!;
  const ageBox = form.querySelector<HTMLElement>("[data-zc-age]")!;
  const terms = form.querySelector<HTMLAnchorElement>("[data-zc-terms]")!;
  const result = form.querySelector<HTMLElement>("[data-zc-result]")!;
  let config: Config = { methods: [], shipping_rates: [], terms_page_slug: null, turnstile_site_key: null };

  const subtotal = () => zc.cart.items.reduce((sum, line) => sum + (catalog.get(line.variantId)?.price ?? 0) * line.qty, 0);

  function renderRates() {
    const country = field("address.country").value.trim().toUpperCase();
    const total = subtotal();
    const eligible = config.shipping_rates.filter(
      (r) =>
        r.countries.includes(country) &&
        (r.min_subtotal_cents === undefined || total >= r.min_subtotal_cents) &&
        (r.max_subtotal_cents === undefined || total <= r.max_subtotal_cents),
    );
    const previous = rates.value;
    rates.replaceChildren(
      ...eligible.map((r) => {
        const cost = r.free_over_cents !== undefined && total >= r.free_over_cents ? 0 : r.price_cents;
        return el("option", `${r.name}: ${eur(cost)}`, { value: r.id });
      }),
    );
    if (eligible.some((r) => r.id === previous)) rates.value = previous;
  }

  function renderAge() {
    const minAges = zc.cart.items.map((line) => catalog.get(line.variantId)?.minAge).filter((age): age is number => age != null);
    ageBox.hidden = minAges.length === 0;
    // A hidden box must not send age_confirmed, or the server accepts a confirmation nobody gave.
    if (ageBox.hidden) (ageBox.querySelector("input") as HTMLInputElement).checked = false;
    ageBox.querySelector("[data-zc-age-text]")!.textContent = `I confirm I am ${Math.max(0, ...minAges)} or older`;
  }

  function showResult(outcome: { ok: boolean; status: number; data: any }) {
    result.replaceChildren();
    if (!outcome.ok) {
      const unavailable = outcome.data?.error === "out_of_stock" || outcome.data?.error === "unavailable";
      result.append(el("p", unavailable ? "Some items are no longer available. Review your cart." : `The order could not be placed (${outcome.status}). Check the form and try again.`));
      return;
    }
    form.hidden = true;
    const instructions = el("div");
    instructions.innerHTML = outcome.data.instructions_html ?? ""; // sanitised by the server
    const success = form.dataset.zcSuccessRoute ?? "/checkout/success";
    const link = el("a", "View your order", { href: `${success}?order=${outcome.data.public_token}` });
    result.append(instructions, link);
  }

  async function load() {
    config = await fetch("/api/checkout/config").then((r) => r.json());
    const methods = form.querySelector("[data-zc-methods]")!;
    methods.append(
      ...config.methods.map((m, i) => {
        const input = el("input", "", { type: "radio", name: "method_id", value: m.id });
        input.required = true;
        input.checked = i === 0;
        const label = el("label");
        label.append(input, ` ${m.name}${m.surcharge_cents ? ` (+${eur(m.surcharge_cents)})` : ""}`);
        return label;
      }),
    );
    const route = form.dataset.zcTermsRoute ?? "/:slug";
    if (config.terms_page_slug) terms.href = route.replace(":slug", encodeURIComponent(config.terms_page_slug));
    else terms.hidden = true;
    if (config.turnstile_site_key) {
      form.querySelector("[data-zc-turnstile]")!.append(el("div", "", { class: "cf-turnstile", "data-sitekey": config.turnstile_site_key }));
      const script = el("script", "", { src: "https://challenges.cloudflare.com/turnstile/v0/api.js", async: "", defer: "" });
      document.head.append(script);
    }
    renderRates();
    renderAge();
  }

  field("address.country").addEventListener("input", renderRates);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const button = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
    field("address.country").value = field("address.country").value.trim().toUpperCase();
    button.disabled = true;
    showResult(await zc.checkout(form));
    button.disabled = false;
  });
  load();
  return { refresh: () => { renderRates(); renderAge(); } };
}

// Order status page
const order = document.querySelector<HTMLElement>("[data-zc-order]");
const token = new URLSearchParams(location.search).get("order");
if (order && token && /^[A-Za-z0-9_-]{32}$/.test(token)) {
  fetch(`/api/checkout/orders/${token}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((data: any) => {
      if (!data) return;
      order.querySelector("[data-zc-order-status]")!.textContent = `Order ${data.number}: ${data.status}`;
      const items = el("ul", "", { class: "order-items" });
      for (const item of data.items) items.append(el("li", `${item.quantity} × ${item.name}`));
      order.append(items);
      if (data.instructions_html) {
        const instructions = el("div");
        instructions.innerHTML = data.instructions_html; // sanitised by the server
        order.append(instructions);
      }
    });
}
