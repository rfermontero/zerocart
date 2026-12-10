# Default theme

The theme Zerocart ships with. Copy it to start your own:

```sh
npx zerocart new-theme theme
npx zerocart dev --theme ./theme
```

- `theme.json` declares the settings and sections the admin edits (colours, font, hero, product grid, text and image blocks).
- `templates/` has one file per route; `layout.liquid` wraps them all. `checkout.liquid` serves the checkout, its success and cancel pages.
- `sections/` and `snippets/` are reusable pieces. `assets/theme.ts` is the storefront script (cart drawer, variants, checkout form), bundled with `theme.css`.
- The checkout form posts the fields `POST /api/checkout` expects. Turnstile loads only on the checkout page.
- Page bodies are Markdown: `{{ page.body_md | markdown }}` renders them safely.

## Email branding

`theme.json` may carry an optional `email` block. The store's customer emails inherit it, and the admin's
**Emails → Brand** panel overrides single tokens on top of it:

```json
"email": {
  "logo": "logo.png",
  "logo_width": 160,
  "colors": { "background": "#f4f4f4", "surface": "#ffffff", "text": "#1a1a1a", "muted": "#6b6b6b", "accent": "#2a6f4f", "accent_text": "#ffffff", "border": "#e5e5e5" },
  "fonts": { "heading": "Georgia, serif", "body": "Arial, Helvetica, sans-serif" },
  "radius": 6,
  "header_style": "logo+name",
  "footer_md": "Bodega Ejemplo S.L. · NIF B00000000"
}
```

- `logo` is a **file path under `assets/`** (`logo.png`, not an URL). The build copies it with its content
  hash and the email links to the absolute URL on the store, because mail clients fetch the image; publish
  again to make a new logo visible to customers.
- Colours are `#rrggbb`, fonts are CSS stacks that must end in a generic family (`serif`, `sans-serif`…),
  `header_style` is `logo` or `logo+name`, `radius` is 0–32.
- Everything is optional: a theme without an `email` block gives plain black-on-white messages.
- The admin's preview and the real send use the same renderer, so what the preview shows is what the
  customer receives.
