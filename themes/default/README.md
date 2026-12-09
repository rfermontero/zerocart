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
- The Markdown page body is shown as plain text until the Markdown filter lands.
