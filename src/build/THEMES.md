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
- Markdown is not rendered yet: `page.body_md` arrives as plain text until M7 adds the Markdown filter.
- `page.liquid` serves static pages; a page whose template is `legal` uses `page.legal.liquid`.

## Liquid

Output is HTML-escaped. Use `| raw` only for trusted theme data.

| Name | What it is |
|---|---|
| `store` | store settings: `name`, `currency` (default `EUR`), `url` |
| `settings` | theme setting values, defaults applied; `image` settings are image objects (`settings.hero \| image_url: 960`), like `product.custom` |
| `home_sections` | `[{type, settings}]` from the admin |
| `menus.<handle>` | `[{label, url}]` |
| `routes` | route patterns (see below) |
| `products` / `product` | `url`, `name`, `description`, `price_cents`, `variants`, `images`, `custom`, `categories` |
| `categories` / `category` | `url`, `name`, `description`, `products` |
| `page` | `url`, `title`, `body_md` (Markdown rendering arrives with M7) |
| `request.path` | the current URL path |
| `canonical_url` | the store URL plus the path (the path alone when `store.url` is unset) |
| `seo_title`, `seo_description` | the page's, product's or category's SEO fields; `null` when unset |

Filters: `money` (cents to `€`, es-ES format), `asset_url` (`{{ 'app.ts' | asset_url }}`, hashed path), `image_url: 960` (smallest size at least that wide), `image_srcset`, `json_script` (JSON for JSON-LD: `<script type="application/ld+json">{{ product.name | json_script }}</script>`; `<`, `>` and `&` are escaped so no value can end the script, and the output is not HTML-escaped again).

Images: `{{ image | image_url: 960 }}` and `srcset="{{ image | image_srcset }}"`.

## Menus

Stored in settings `menus` as `{ "header": [{ "label": "...", "type": "url|page|category|product", "value": "..." }] }`. `value` is a URL for `url`, otherwise a slug. The build resolves it to a URL.

## Routes

Settings `routes` may override: `product` (`/products/:slug`), `category` (`/categories/:slug`), `page` (`/:slug`), `products` (`/products`), `cart` (`/cart`), `checkout` (`/checkout`), `checkout_success`, `checkout_cancel`.

## Scripts and CSP

Every page ships a Content-Security-Policy. Inline `<script>` blocks are allowed: the build hashes each one into the page's policy. Inline event handlers (`onclick="…"`) and `javascript:` URLs are blocked, so use `addEventListener` in a bundled entry instead. Styles may be inline. Scripts and fonts load from the same origin only; Turnstile is allowed on the checkout form.
