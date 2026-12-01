// Public map page. The server renders the shell (/m/:tenant/:graveyard) with
// the slugs and the API base in data attributes; this module draws the map.
// Deep links: ?section=II highlights a section, ?section=II&line=12 a line,
// ?code=II.1.1 a grave (the locate result is fetched and highlighted).
import { mountMapView } from '../shared/mapView.js';
import { mountSearch } from '../shared/search.js';

const host = document.getElementById('sigma-public');

if (host) {
  const { tenant, graveyard, apiBase, name } = host.dataset;
  const params = new URLSearchParams(window.location.search);
  const section = params.get('section');
  const line = params.get('line');
  const highlight = section ? { section, line: line ?? undefined } : null;

  mountMapView(host, { apiBase, tenant, graveyard, highlight, title: name }).then((view) => {
    host.dataset.ready = 'true';
    // ?code=<grave code>: highlight the grave, as choosing a search result does (MCP map links).
    const code = params.get('code');
    if (code) {
      const locateUrl = `${apiBase}/${encodeURIComponent(tenant)}/${encodeURIComponent(graveyard)}/locate/${encodeURIComponent(code)}`;
      fetch(locateUrl, { headers: { accept: 'application/json' } })
        .then((response) => (response.ok ? response.json() : null))
        .then((locate) => {
          if (locate) view.highlightGrave(locate);
        })
        .catch(() => {});
    }
    if (host.dataset.search === 'true') {
      // The search sits above the map, outside the host the map replaces.
      const searchHost = document.createElement('section');
      host.before(searchHost);
      mountSearch(searchHost, {
        apiBase,
        tenant,
        graveyard,
        onLocate: (locate) => view.highlightGrave(locate),
        onClear: () => view.clearGrave(),
        getLocation: () => view.lastClick(),
      });
    }
  });
}
