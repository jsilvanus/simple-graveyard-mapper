# Embed example: a parish page with a Sigma map

`index.html` is a static page that shows how a parish site can embed a Sigma map,
with a search box and layer filters. It has no build step and no dependencies.

## Run it

1. Start Sigma with the demo data (`npm run db:migrate`, `npm run demo:seed -- --fresh`,
   `npm run build`, `npm start`). Sigma listens on port 3000 by default.
2. Serve this folder with any static server, for example `npx serve examples/embed-site`.
3. Open the page. If Sigma runs somewhere else, change `SIGMA_ORIGIN` at the bottom of
   `index.html`.

## How the filters work

The embed reads `data-sigma-layers` once, when it mounts. The page therefore replaces
the map host element when a checkbox changes, and dispatches `sigma:mount` so the
embed draws the new element. See `src/web/embed/main.js`.

## Theme

All colours are CSS custom properties on `:root` (light and dark). Change them to match
the parish site. The map keeps its own shadow DOM, so page CSS does not reach it.

All names and data in the demo are invented.
