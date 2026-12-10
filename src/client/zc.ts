import { denyTarget, gateRequired, rememberAge, storedAge } from "./age";
import { addLine, assertLine, count, parseLines, setLine, validLine, type Line } from "./cart";
import { checkoutBody, isOrderSuccess, stockIds, stripeRedirect } from "./request";

const KEY = "zc_cart";

const read = (): Line[] => parseLines(localStorage.getItem(KEY));

function write(lines: Line[]) {
  localStorage.setItem(KEY, JSON.stringify(lines));
  document.dispatchEvent(new CustomEvent("zc:cart-change", { detail: { items: lines } }));
  paint();
}

function paint() {
  const n = String(count(read()));
  document.querySelectorAll("[data-zc-count]").forEach((el) => (el.textContent = n));
}

async function loadStock() {
  const els = [...document.querySelectorAll<HTMLElement>("[data-zc-stock]")];
  const ids = stockIds(els.map((el) => el.dataset.zcStock));
  if (ids.length === 0) return;
  const res = await fetch(`/api/checkout/stock?ids=${ids.join(",")}`);
  if (!res.ok) return;
  const stock: Record<string, number | null> = await res.json();
  for (const el of els) {
    const v = stock[el.dataset.zcStock ?? ""];
    el.textContent = v == null ? "" : String(v);
  }
}

const cart = {
  get items(): Line[] {
    return read();
  },
  get count(): number {
    return count(read());
  },
  add(variantId: number, qty = 1, sourceElement?: Element) {
    assertLine(variantId, qty, 1);
    write(addLine(read(), variantId, qty));
    document.dispatchEvent(new CustomEvent("zc:cart-add", { detail: { variantId, qty, sourceElement } }));
  },
  setQty(variantId: number, qty: number) {
    assertLine(variantId, qty, 0);
    write(setLine(read(), variantId, qty));
  },
  remove(variantId: number) {
    write(setLine(read(), variantId, 0));
  },
  clear() {
    write([]);
  },
};

async function checkout(form: HTMLFormElement) {
  const body = checkoutBody([...new FormData(form)].map(([k, v]) => [k, String(v)]), read());
  const res = await fetch("/api/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  const redirect = res.ok ? stripeRedirect(data) : null;
  // Card orders keep the cart until the success page, so a cancelled Stripe payment keeps it.
  if (res.ok && !redirect) cart.clear();
  if (redirect) location.assign(redirect);
  return { ok: res.ok, status: res.status, data };
}

document.addEventListener("click", (e) => {
  const el = e.target instanceof Element ? e.target : null;
  if (el?.closest("[data-zc-age-confirm]")) {
    rememberAge(() => localStorage);
    gates().forEach((g) => (g.hidden = true));
  }
  const deny = el?.closest<HTMLElement>("[data-zc-age-deny]");
  if (deny) location.href = denyTarget(deny.dataset.zcAgeDeny);
});

// Invalid data-attributes are ignored here; the cart API itself throws on bad input.
document.addEventListener("click", (e) => {
  const el = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-zc-add]") : null;
  if (!el) return;
  const id = Number(el.dataset.zcAdd);
  const qty = el.dataset.zcQty === undefined ? 1 : Number(el.dataset.zcQty);
  if (validLine(id, qty, 1)) cart.add(id, qty, el);
});

const gates = () => document.querySelectorAll<HTMLElement>("body [data-zc-age-gate]");

function ageGate() {
  if (gateRequired(document.documentElement.dataset.zcAgeGate, storedAge(() => localStorage))) gates().forEach((el) => el.removeAttribute("hidden"));
}

function init() {
  paint();
  loadStock();
  if (isOrderSuccess(location.pathname, location.search, document.documentElement.dataset.zcSuccess)) cart.clear();
  ageGate();
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();

Object.assign(window, { zc: { cart, checkout } });
