/**
 * Finnish strings shown to users. Keys are dotted; values may contain
 * {name} placeholders filled by t(). Add keys here, never inline text in
 * components.
 */
export const strings = {
  'app.title': 'Sigma',
  'map.loading': 'Ladataan karttaa…',
  'map.noScript': 'Kartan näyttäminen vaatii selaimen JavaScriptin.',
  'map.label': 'Hautausmaan kartta',
  'map.notPublished': 'Karttaa ei ole vielä julkaistu.',
  'map.loadFailed': 'Karttaa ei voitu ladata.',
  'map.zoomIn': 'Lähennä',
  'map.zoomOut': 'Loitonna',
  'map.fit': 'Sovita näkymään',
  'map.layers': 'Kerrokset',
  'map.background': 'Taustakuva',
  'map.sections': 'Osasto',
  'map.sectionsPlaceholder': 'Valitse osasto',
  'map.clearHighlight': 'Poista korostus',
  'map.highlighted': 'Korostettu: {target}',
  'map.section': 'Osasto {section}',
  'map.line': 'Rivi {line}',
  'map.sectionLine': 'Osasto {section}, rivi {line}',
  'map.notFound': 'Kohdetta {target} ei löytynyt kartalta.',
  'layer.sections': 'Osastot',
  'layer.lines': 'Rivit',
  'layer.buildings': 'Rakennukset',
  'layer.trees': 'Puut',
  'layer.statues': 'Patsaat',
  'layer.paths': 'Polut',
  'layer.areas': 'Alueet',
  'error.network': 'Yhteys palvelimeen epäonnistui.',
  'error.notFound': 'Sivua ei löytynyt.',
  'error.generic': 'Palvelussa tapahtui virhe.',
};

/**
 * @param {string} key
 * @param {Record<string, string | number>} [vars]
 * @returns {string}
 */
export function t(key, vars) {
  const template = Object.prototype.hasOwnProperty.call(strings, key) ? strings[key] : key;
  return template.replace(/\{(\w+)\}/g, (match, name) =>
    vars && Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
  );
}
