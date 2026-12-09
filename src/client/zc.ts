import { addLine, count, parseLines, setLine, type Line } from "./cart";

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
  const ids = [...new Set(els.map((el) => el.dataset.zcStock ?? ""))].filter((id) => /^\d+$/.test(id));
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
    write(addLine(read(), variantId, qty));
    document.dispatchEvent(new CustomEvent("zc:cart-add", { detail: { variantId, qty, sourceElement } }));
  },
  setQty(variantId: number, qty: number) {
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
  const fd = new FormData(form);
  const flags = ["accept_terms", "age_confirmed", "cf-turnstile-response"];
  const body: Record<string, any> = {
    items: read(),
    customer: {},
    address: {},
    accept_terms: fd.has("accept_terms"),
    age_confirmed: fd.has("age_confirmed"),
    turnstile_token: fd.get("cf-turnstile-response"),
  };
  for (const [key, value] of fd) {
    const [group, field] = key.split(".");
    if (field && group in body) body[group][field] = value;
    else if (!field && !flags.includes(key)) body[key] = value;
  }
  const res = await fetch("/api/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (res.ok) cart.clear();
  return { ok: res.ok, status: res.status, data };
}

document.addEventListener("click", (e) => {
  const el = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-zc-add]") : null;
  const id = Number(el?.dataset.zcAdd);
  if (el && Number.isInteger(id)) cart.add(id, Number(el.dataset.zcQty) || 1, el);
});

function init() {
  paint();
  loadStock();
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();

Object.assign(window, { zc: { cart, checkout } });
