/**
 * Styles of the map viewer. They are adopted as a constructed stylesheet on the
 * root the viewer is mounted in (the document, or a Shadow DOM root for the
 * embed). Constructed stylesheets are not blocked by the page's CSP, and no
 * global CSS leaks into or out of an embed.
 */
export const MAP_VIEW_CSS = `
:host, .sm-root {
  display: block;
  font: 16px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  color: var(--fg, #1d1d1b);
}
.sm-root { display: flex; flex-direction: column; gap: 0.5rem; }
.sm-toolbar { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
.sm-btn, .sm-select {
  min-height: 44px;
  min-width: 44px;
  padding: 0 0.75rem;
  border: 1px solid var(--muted, #6b6b66);
  border-radius: 6px;
  background: var(--panel, #fff);
  color: inherit;
  font: inherit;
}
.sm-btn { cursor: pointer; }
.sm-layers { display: flex; flex-wrap: wrap; gap: 0 0.75rem; margin: 0; padding: 0; border: 0; }
.sm-layers label { display: inline-flex; align-items: center; gap: 0.35rem; min-height: 44px; }
.sm-toolbar label.sm-select-label { display: inline-flex; align-items: center; gap: 0.35rem; }
.sm-btn:focus-visible, .sm-select:focus-visible, .sm-layers input:focus-visible,
.sm-viewport:focus-visible {
  outline: 3px solid var(--accent, #1a5fb4);
  outline-offset: 2px;
}
.sm-viewport {
  box-sizing: border-box;
  position: relative;
  height: 480px;
  min-height: 240px;
  overflow: hidden;
  background: #f4f3ef;
  border: 1px solid #c9c8c2;
  border-radius: 6px;
  touch-action: none;
}
.sm-svg { display: block; width: 100%; height: 100%; cursor: grab; user-select: none; }
.sm-svg.sm-dragging { cursor: grabbing; }
.sm-svg polygon, .sm-svg polyline, .sm-svg path, .sm-svg circle {
  fill: none;
  stroke: #55554f;
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
}
.sm-svg [data-kind="section"] { fill: rgba(0, 0, 0, 0.03); stroke: #8a8a84; }
.sm-svg [data-kind="line"] { fill: rgba(26, 95, 180, 0.05); stroke: #5b7f9e; }
.sm-svg [data-kind="area"] { fill: rgba(95, 127, 82, 0.22); stroke: #4f6f52; }
.sm-svg [data-area-kind="parkingLot"],
.sm-svg [data-area-kind="asphalt"] { fill: rgba(105, 110, 116, 0.28); stroke: #676b70; }
.sm-svg [data-area-kind="gravel"] { fill: rgba(185, 172, 132, 0.34); stroke: #77715e; }
.sm-svg [data-area-kind="rock"] { fill: rgba(126, 119, 111, 0.3); stroke: #55514c; }
.sm-svg [data-area-kind="grass"] { fill: rgba(100, 149, 82, 0.28); stroke: #477548; }
.sm-svg [data-area-kind="bush"] { fill: rgba(70, 118, 61, 0.35); stroke: #315d36; }
.sm-svg [data-area-kind="wall"] { fill: rgba(124, 113, 103, 0.34); stroke: #4f4944; }
.sm-svg [data-derived-role="surface"][data-kind="road"] {
  fill: rgba(184, 168, 138, 0.7);
  stroke: #75684f;
}
.sm-svg [data-derived-role="surface"][data-kind="pathway"] {
  fill: rgba(203, 191, 176, 0.7);
  stroke: #8d8171;
}
.sm-svg .sm-row-label {
  fill: #173f5f;
  stroke: #ffffff;
  stroke-width: 0.35px;
  paint-order: stroke fill;
  font-weight: 700;
  text-anchor: middle;
  dominant-baseline: central;
  pointer-events: none;
}
.sm-svg .sm-hl {
  fill: rgba(192, 57, 43, 0.22) !important;
  stroke: #c0392b !important;
  stroke-width: 3px !important;
  /* Halo: a white outline around the highlight keeps it visible over a dark background image. */
  filter: drop-shadow(0 0 1.5px #ffffff) drop-shadow(0 0 1.5px #ffffff);
}
/* Highlight colours by level. Blue and orange stay apart for colour-blind readers; the grave
   stays red and is drawn as a marker. */
.sm-svg .sm-hl-section {
  fill: var(--sm-hl-section, #0072b2) !important;
  fill-opacity: 0.26 !important;
  stroke: var(--sm-hl-section, #0072b2) !important;
}
.sm-svg .sm-hl-line {
  fill: var(--sm-hl-line, #e69f00) !important;
  fill-opacity: 0.42 !important;
  stroke: var(--sm-hl-line, #e69f00) !important;
}
.sm-colors { display: grid; gap: 0.5rem; padding: 0.75rem; border: 1px solid var(--muted, #6b6b66); border-radius: 6px; background: var(--panel, #fff); }
.sm-colors[hidden] { display: none; }
.sm-colors label { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; }
.sm-colors input[type="color"] { width: 44px; height: 44px; padding: 0; border: 0; background: none; }
.sm-svg .sm-background { pointer-events: none; }
/* Derived grave shapes are published with the map but stay invisible until the located grave
   is highlighted. The grave colour is the same as the marker's. */
.sm-svg [data-kind="grave-shape"] { fill: none; stroke: none; pointer-events: none; }
.sm-svg .sm-hl-grave-shape {
  fill: var(--sm-hl-grave, #b3261e) !important;
  fill-opacity: 0.55;
  stroke: #7a1710 !important;
  stroke-width: 0.6px;
}
/* Features are drawn without a fill, so only their stroke would take a click.
   Let the whole shape take the pointer, so a feature popup opens anywhere on it. */
.sm-svg [data-feature] { pointer-events: all; cursor: pointer; }
.sm-status { min-height: 1.5rem; font-size: 0.95rem; }
.sm-status[data-tone="error"] { color: var(--danger, #8b1e12); }
/* The grave marker's stroke width is set in the drawing code, relative to its size. These rules
   carry the .sm-svg prefix: the generic .sm-svg circle rule sets fill to none and would win otherwise. */
.sm-svg .sm-grave-marker { fill: var(--sm-hl-grave, #b3261e); stroke: #ffffff; }
.sm-svg .sm-grave-estimated { fill: #ffffff; stroke: #b3261e; }
.sm-svg .sm-grave-label { fill: #1c1b1f; paint-order: stroke; stroke: #ffffff; stroke-width: 0.5px; }
/* Stepped mode: the grave is shown but not yet picked out, and the simple map hides the lines. */
.sm-svg .sm-grave-pending { fill: #ffffff; stroke: #1c1b1f; }
.sm-svg.sm-simple [data-kind="line"], .sm-svg.sm-simple [data-kind="row"] { display: none; }
.sm-svg .sm-section-number { fill: #1c1b1f; text-anchor: middle; dominant-baseline: central; paint-order: stroke; stroke: #ffffff; pointer-events: none; }
.sm-search { display: grid; gap: 0.75rem; margin-bottom: 1rem; }
.sm-search form { display: grid; gap: 0.5rem; }
.sm-search label { display: grid; gap: 0.25rem; font-size: 0.9rem; }
.sm-search input, .sm-search button { font: inherit; min-height: 2.5rem; padding: 0.4rem 0.7rem; }
.sm-search input { color: inherit; background: var(--panel, #fff); border: 1px solid var(--muted, #6b6b66); border-radius: 6px; }
.sm-search-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; }
.sm-search-results { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.35rem; }
.sm-search-results button { width: 100%; text-align: left; }
.sm-search-years { color: var(--muted, #5b5760); }
.sm-card { border: 1px solid var(--line, #c9c4d0); border-radius: 0.5rem; padding: 0.75rem; }
.sm-card[hidden], .sm-search [hidden] { display: none; }
.sm-card-lines { margin: 0; padding-left: 1.1rem; }
.sm-card-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; margin-top: 0.5rem; }
.sm-tdm { font-size: 0.8rem; line-height: 1.4; color: var(--muted, #3f3b44); border-top: 1px solid var(--line, #c9c4d0); padding-top: 0.5rem; }
.sm-tdm p { margin: 0.25rem 0; }
.sm-tdm a { color: var(--accent, #1a5fb4); }
.sm-card-notice .sm-tdm { border-top: 0; padding-top: 0; margin-top: 0.5rem; }
.sm-search-notice .sm-tdm { margin-top: 0.5rem; }
@media (min-width: 40rem) {
  .sm-search form { grid-template-columns: 2fr 1fr 1fr auto; align-items: end; }
}
`;
