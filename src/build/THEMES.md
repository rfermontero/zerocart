# Theme contract

A theme is a folder in the store repo, built with `zerocart build`.

```sh
zerocart build --theme ./theme --out dist/site --source https://shop.example   # BUILD_TOKEN set
zerocart build --theme ./theme --out dist/site --data export.json              # offline
```

The build never deletes `dist/site/admin`. It pushes `theme.json`'s settings, sections and product fields to the store (for the admin form) before reading the catalog.

## theme.json

```json
{
  "name": "my-theme",
  "settings": [{ "key": "accent", "type": "color", "label": "Accent", "default": "#c9a227" }],
  "product_fields": [{ "key": "material", "type": "text", "label": "Material" }],
  "sections": [{ "type": "hero", "label": "Hero", "settings": [{ "key": "title", "type": "text", "label": "Title" }] }],
  "budget": { "page_js_kb": 200, "page_total_kb": 1024 }
}
```

Field types: `text`, `textarea`, `url` (http(s) or `/path`), `color` (hex), `number`, `checkbox`, `select` (with `options`), `image` (an image id; in `product.custom` it becomes the image object). Keys are lowercase snake_case. A field's `default` is optional.

Budgets are warnings, never failures.

## Layout of the theme folder

```
theme.json
templates/   layout.liquid, index, products, product, category, cart, checkout, page, page.<name>, 404  (.liquid)
sections/    <type>.liquid           rendered by {% section type %}
snippets/    <name>.liquid           rendered by {% include 'snippets/<name>' %} (it shares the page's variables; `render` isolates them)
assets/      *.js *.ts *.css         bundled entry points (esbuild, hashed)
             svg/<name>.svg          inlined with {% svg 'name' %}
             anything else           copied with a hashed name
```

- `layout.liquid` wraps every page; the page body is `{{ content_for_layout | raw }}`.
- `index.liquid` usually renders the home sections: `{% for section in home_sections %}{% section section.type %}{% endfor %}`. Inside a section, `section.settings` holds that section's values and `settings` the theme settings.
- `checkout.liquid` serves `/checkout`, `/checkout/success` and `/checkout/cancel`; `checkout_status` is `null`, `"success"` or `"cancel"`.
- `page.liquid` renders the body with `{{ page.body_md | markdown }}`. Legal pages seeded by the admin use the template `legal`.
- `page.liquid` serves static pages; a page whose template is `legal` uses `page.legal.liquid`.

## Liquid

Output is HTML-escaped. Use `| raw` only for trusted theme data.

| Name | What it is |
|---|---|
| `store` | store settings: `name`, `url`, `currency` (default `EUR`), `legal_name`, `tax_id`, `address`, `email`, `phone`, `age_notice`, `age_gate`, `min_age` (default 18) |
| `settings` | theme setting values, defaults applied; `image` settings are image objects (`settings.hero \| image_url: 960`), like `product.custom` |
| `home_sections` | `[{type, settings}]` from the admin |
| `menus.<handle>` | `[{label, url}]` |
| `routes` | route patterns (see below) |
| `products` / `product` | `url`, `name`, `description`, `price_cents`, `variants`, `images`, `custom`, `categories` |
| `categories` / `category` | `url`, `name`, `description`, `products` |
| `page` | `url`, `title`, `body_md` (Markdown source; render it with the `markdown` filter) |
| `request.path` | the current URL path |
| `canonical_url` | the store URL plus the path (the path alone when `store.url` is unset) |
| `seo_title`, `seo_description` | the page's, product's or category's SEO fields; `null` when unset |

Filters: `markdown` (renders the safe Markdown subset: headings, lists, bold, italic, http(s), mailto and single-slash links, rules; raw HTML is escaped, output is not escaped again), `money` (cents to `€`, es-ES format), `asset_url` (`{{ 'app.ts' | asset_url }}`, hashed path), `image_url: 960` (smallest size at least that wide), `image_srcset`, `json_script` (JSON for JSON-LD: `<script type="application/ld+json">{{ product.name | json_script }}</script>`; `<`, `>` and `&` are escaped so no value can end the script, and the output is not HTML-escaped again).

Images: `{{ image | image_url: 960 }}` and `srcset="{{ image | image_srcset }}"`.

## Menus

Stored in settings `menus` as `{ "header": [{ "label": "...", "type": "url|page|category|product", "value": "..." }] }`. `value` is a URL for `url`, otherwise a slug. The build resolves it to a URL.

## Routes

Settings `routes` may override: `product` (`/products/:slug`), `category` (`/categories/:slug`), `page` (`/:slug`), `products` (`/products`), `cart` (`/cart`), `checkout` (`/checkout`), `checkout_success`, `checkout_cancel`.

## Age gate

Opt-in: set `store.age_gate` to true and set `min_age` and `age_notice`. The build then marks the html element with `data-zc-age-gate="1" data-zc-min-age="18"`, and `zc.js` does the rest:

- Elements inside `body` with `data-zc-age-gate` start with the `hidden` attribute. They are shown until the visitor confirms, then they stay hidden on that browser (confirmation is stored in `localStorage` as `zc_age_ok`).
- A button with `data-zc-age-confirm` confirms and hides the gate.
- A button with `data-zc-age-deny` leaves the site. Its value is the URL to go to (`data-zc-age-deny="https://www.example.org/"`), or `/` when missing or unsafe.

```html
<div data-zc-age-gate hidden>
  <p>{{ store.age_notice }}</p>
  <button data-zc-age-confirm>Tengo {{ store.min_age }} años o más</button>
  <a data-zc-age-deny="https://www.example.org/">Salir</a>
</div>
```

## Scripts and CSP

Every page ships a Content-Security-Policy. Inline `<script>` blocks are allowed: the build hashes each one into the page's policy. Inline event handlers (`onclick="…"`) and `javascript:` URLs are blocked, so use `addEventListener` in a bundled entry instead. Styles may be inline. Scripts and fonts load from the same origin only; Turnstile is allowed on the checkout form.
