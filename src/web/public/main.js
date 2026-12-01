// Public map page. The server renders the shell (/m/:tenant/:graveyard) with
// the slugs and the API base in data attributes; this module draws the map.
// Deep links: ?section=II highlights a section, ?section=II&line=12 a line.
import { mountMapView } from '../shared/mapView.js';

const host = document.getElementById('sigma-public');

if (host) {
  const { tenant, graveyard, apiBase, name } = host.dataset;
  const params = new URLSearchParams(window.location.search);
  const section = params.get('section');
  const line = params.get('line');
  const highlight = section ? { section, line: line ?? undefined } : null;

  mountMapView(host, { apiBase, tenant, graveyard, highlight, title: name }).then(() => {
    host.dataset.ready = 'true';
  });
}
