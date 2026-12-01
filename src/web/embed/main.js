// Embed widget. Built as one IIFE file (vite.embed.config.js) and served at
// /embed/v1.js and /embed.js. It finds every [data-sigma-map="tenant/graveyard"]
// element and draws the map inside the element's Shadow DOM, so no page CSS
// reaches the map and the map's CSS does not reach the page.
//
// Options (attributes on the element):
//   data-sigma-map     required, "tenant/graveyard"
//   data-sigma-layers  optional, comma-separated layer kinds (default: visible ones)
//   data-sigma-height  optional, pixels (default 480)
//   data-sigma-search  optional, present: name search above the map
// To add or change maps later, dispatch document.dispatchEvent(new Event('sigma:mount')).
import { mountMapView } from '../shared/mapView.js';
import { mountSearch } from '../shared/search.js';
import { apiBaseFromScriptUrl, SLUG_PATTERN } from '../shared/apiBase.js';
import { resolveLang, setLang } from '../shared/i18n/index.js';

const DEFAULT_HEIGHT = 480;

const script = document.currentScript ?? document.querySelector('script[src*="/embed"]');
const apiBase = script?.src ? apiBaseFromScriptUrl(script.src) : null;

/** @param {Element} host */
function mountHost(host) {
  if (host.dataset.sigmaReady === 'true') return;
  const [tenant, graveyard, extra] = (host.getAttribute('data-sigma-map') ?? '').split('/');
  if (!tenant || !graveyard || extra !== undefined) {
    console.warn('sigma: data-sigma-map must be "tenant/graveyard"');
    return;
  }
  if (!SLUG_PATTERN.test(tenant) || !SLUG_PATTERN.test(graveyard)) {
    console.warn('sigma: invalid tenant or graveyard slug');
    return;
  }
  host.dataset.sigmaReady = 'true';
  // The embed has no switch: its language comes from the element's lang, else the host page's.
  setLang(
    resolveLang({
      embedLang: host.getAttribute('lang') ?? document.documentElement.lang,
      acceptLanguage: (navigator.languages ?? []).join(','),
    }),
  );

  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  const heightValue = Number(host.getAttribute('data-sigma-height'));
  const height = `${Number.isFinite(heightValue) && heightValue > 0 ? heightValue : DEFAULT_HEIGHT}px`;
  const layersAttr = host.getAttribute('data-sigma-layers');
  const layers =
    layersAttr === null
      ? undefined
      : layersAttr
          .split(',')
          .map((value) => value.trim())
          .filter((value) => value.length > 0);

  if (host.hasAttribute('data-sigma-search')) {
    // Search and map are two blocks in the same shadow root; the map is mounted
    // into its own block so that it does not replace the search.
    const searchHost = shadow.ownerDocument.createElement('div');
    const mapHost = shadow.ownerDocument.createElement('div');
    shadow.replaceChildren(searchHost, mapHost);
    mountMapView(mapHost, { apiBase, tenant, graveyard, layers, height })
      .then((view) => {
        mountSearch(searchHost, {
          apiBase,
          tenant,
          graveyard,
          onLocate: (locate) => view.highlightGrave(locate),
          onClear: () => view.clearGrave(),
          getLocation: () => view.lastClick(),
        });
      })
      .catch(() => {});
    return;
  }
  mountMapView(shadow, { apiBase, tenant, graveyard, layers, height }).catch(() => {});
}

function start() {
  if (!apiBase) {
    console.warn('sigma: could not find the embed script URL');
    return;
  }
  for (const host of document.querySelectorAll('[data-sigma-map]')) mountHost(host);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start, { once: true });
} else {
  start();
}

// A host page that adds or changes [data-sigma-map] elements later (for example
// to apply a layer filter) dispatches "sigma:mount" on the document. Hosts that
// are already drawn are skipped, so a changed host must be a new element.
document.addEventListener('sigma:mount', start);
