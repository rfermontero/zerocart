# build

Static site build (M4): reads D1, renders Liquid, writes the storefront into `dist/site`.

It must never delete `dist/site/admin`, and it must not overwrite `dist/site/_headers` written from `public/`.
