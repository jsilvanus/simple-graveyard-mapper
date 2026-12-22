# SVG map schema (version 1)

This is the standalone reference for the SVG that Sigma stores and publishes.
It is the contract between the editor, the publish validator, the public viewer
and the import tools. The text here matches section 3 of the implementation
plan; when the two disagree, fix both in the same change.

A complete, valid example is in
[`test/fixtures/svg/valid-map.svg`](../test/fixtures/svg/valid-map.svg). It is
used by the unit tests.

## Principles

- The SVG holds geometry, layer structure and the names of drawn items. It holds
  no personal data and no grave records.
- Database rows about geometry are rebuilt from the SVG on publish; they are
  never edited by hand.
- Unknown elements and attributes are refused on save and on publish. On legacy
  import they are stripped and reported.
- Numbers are rounded to 2 decimals, so a parsed document is in canonical form.

## Allowed content

Elements: `svg`, `g`, `polygon`, `polyline`, `path`, `circle`, `title`, `desc`.

Attributes: `id`, `points`, `d`, `cx`, `cy`, `r`, `class`, `viewBox`, `width`,
`height`, `xmlns`, and the `data-*` attributes below.

Refused: scripts, `foreignObject`, `style`, event handlers (`on*`), `href` and
`xlink:href`, external references, `transform` on drawn elements, DOCTYPE and
ENTITY declarations, and anything nested deeper than 32 levels.

Input limits: 5 MB in UTF-8 bytes. The fuzz tests in
`test/unit/svg/fuzz.test.js` check that every hostile input either becomes a
sanitised document or throws `SvgError`.

## Structure

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 W H" data-sigma-schema="1">
  <g data-layer="background" data-asset="<uuid>" data-dx="0" data-dy="0"
     data-scale="1" data-opacity="0.6" data-visible-default="false"/>
  <g data-layer="sections" data-name="Sections" data-visible-default="true">
    <polygon id="s-II" data-kind="section" data-section="II" points="..."/>
  </g>
  <g data-layer="lines" ...>
    <polygon id="l-II-12-a" data-kind="line" data-section="II" data-line="12"
             data-side="a" data-start="0" data-end="2" data-grave-count="24"
             data-midline="x1,y1 x2,y2" points="..."/>
  </g>
  <g data-layer="graves" ...>   <!-- staff only, never public -->
    <circle id="g-II-12-7" data-kind="grave" data-section="II" data-line="12"
            data-grave="7" data-slot="a" cx=".." cy=".." r="1"/>
  </g>
  <g data-layer="buildings|trees|statues|paths|areas" ...>
    <polygon|polyline|circle data-kind="building|tree|statue|path|area"
             data-feature="<uuid>" data-name="..." .../>
  </g>
</svg>
```

### Layers

- Fixed layer kinds: `background`, `sections`, `lines`, `graves`, `buildings`,
  `trees`, `statues`, `paths`, `areas`. Each layer is one `<g data-layer>` with
  `data-name`, `data-visible-default` and `data-sort`.
- Each layer kind appears at most once.
- `background` draws nothing. It names the image asset and places it relative to
  the vector coordinates (`data-dx`, `data-dy`, `data-scale`) with
  `data-opacity`. The renderer inserts the `<image>` at display time, so a
  rollback restores the matching alignment.
- `graves` is staff only. Public output removes it (`publicView`).
- Every drawn element has a stable `id`, used by diff and by the editor.
- Feature text and photos live in the database (`features`, `feature_photos`),
  linked by `data-feature`. The SVG holds only geometry and the name.

### Line rows

- `data-side`: `a` or `b` for the two rows of a split pair, `single` for a
  one-row polygon.
- `data-start` and `data-end`: indices of the two polygon **edges** that bound the
  row (edge `i` runs from point `i` to point `i+1`). For four-vertex rows the
  editor prefers opposite parallel edges; it retains the shortest-opposite-edge
  fallback for geometrically ambiguous rows and offers "flip direction".
- The row's centre line runs from the midpoint of the start edge to the midpoint
  of the end edge.
- `data-grave-count` is optional. Without it there is never an estimated point.
- `data-grave-widths` is an optional comma-separated list of relative widths,
  one per grave. Missing values use the default width. Derived grave polygons
  interpolate both longitudinal boundaries at the cumulative width positions,
  so equal widths, unequal widths, rotated parallelograms, and trapezoids share
  exact adjacent boundaries without changing the row polygon.
- `data-midline` (split pairs only) is the shared middle line, written by the
  editor's split tool on both children.
- `data-place-from` (optional) is the first place a row or piece numbers; without
  it, numbering starts at 1. `data-grave-count` gives the places: from
  `data-place-from`, count `n` places `from..from+n-1`. A count wins over a stale
  `data-place-to`; `data-place-to` alone (with a valid `data-place-from`) gives
  the range when there is no count. Index-level reads are in `placeRange()`.
- One grave row may be drawn as several single pieces (same section and line),
  each with its own `data-place-from` and count, for example places 1..6 and
  7..10. Each piece numbers its graves from its own first place.
- Pieces are `single` rows. A legacy split pair (`a`/`b`) keeps its own rule
  (see Estimated position).

### Cubic geometry and map areas

- Curved polygon edges use `<path>` with canonical anchor points in
  `data-shape-points` and one cubic entry per edge in `data-curve-edges`. Each
  curved entry contains `c1` and `c2` point objects; straight edges use `null`.
- The `d` attribute is the rendered equivalent of the two metadata attributes.
  This preserves editable anchors and cubic controls through save and publish.
- Road centerlines remain canonical `<path>` elements. Their variable-width
  surface is derived for public display, while each left and right side can
  independently use a cubic or straight edge through
  `data-road-edge-curves`.
- `data-area-kind` further classifies a feature whose `data-kind="area"`. Valid
  values are `parkingLot`, `gravel`, `rock`, `asphalt`, `grass`, `bush`, and
  `wall`.

## Validator rules

Applied on save (as warnings) and on publish (publish refuses on any violation).

1. Only allowed elements and attributes; `data-sigma-schema="1"` is present.
2. Each layer kind at most once; each drawn element sits in a layer whose kind
   matches its `data-kind`.
3. Unique `id`s.
4. A `(section, line)` pair occurs either once with `side=single`, or exactly
   twice with sides `a` and `b`. Nothing else.
5. Line polygons have at least 3 points. `data-start` and `data-end` are valid,
   distinct edge indices. `data-grave-count`, when present, is an integer of at
   least 1.
6. A grave point names an existing `(section, line)`. `data-grave` is an integer
   of at least 1. `data-slot`, when present, is `a` or `b`.
7. Curved shape metadata contains finite points and one cubic edge entry per
   anchor. Road edge metadata contains finite cubic arrays for both sides, and
   `data-area-kind` is one of the supported map-area types.

## Estimated position

`estimatePlace(row, p)`: with count `n`, `t = (p - 1) / (n - 1)` (`t = 0.5` when
`n = 1`), and the point is `lerp(startMid, endMid, t)`. For a single row the
local place is `p - from + 1` (`from` is `data-place-from`, 1 when absent).

- `p > n` or `p < 1` gives `null` with reason `out_of_range`. For a single row,
  a place below `from` or above its range is `out_of_range` too.
- Several single rows of one line (pieces): the first piece with a stored
  `data-place-from` whose range holds `p`, else the first other piece whose range
  holds it. Nothing holds it: `out_of_range`. No piece has a range: `no_count`.
- A manual grave point for the same `section.line.place` always wins and is
  returned with `kind: "manual"`. Otherwise the result has `kind: "estimated"`.
- A split pair without place ranges uses `data-midline` and side `a`'s count
  (else side `b`'s). No count or no midline gives no point (`no_count` or
  `no_midline`); the pair is highlighted instead.

### Numbering and direction

- Each grave of a row is numbered from the row's first place: `formatPlaceFrom`
  gives `String(first + index)`. The grave panel, the overlay labels and the
  start icon (which shows the first place) all read the same numbers.
- `rowGraves(row)` gives a saved row's graves with its own count, widths and
  place numbers; it is `[]` when the row has no count.
- The numbered start is a stored pair (`data-start`, `data-end`). A usable
  stored pair always wins. A missing or non-integer value is not 0; it means
  "no stored pair" and the ends come from the shape.
- A new row, or a row made by a split, starts at its left end (its top end when
  upright), whichever corner the drawing began at. Its end is the opposite edge.
- Flip, rotating the start by side, and choosing a new start edge turn the
  stored widths round when the numbering now runs the other way across the row
  (`runsForward`), so each divider stays where it is.

### Readings settled in P2

- Split pair with place ranges: the child whose `data-place-from`..`data-place-to`
  holds the place is used. The local place is `p - placeFrom + 1`. The count is
  the child's `data-grave-count`, else the length of the range.
- Split pair without ranges: centre line `data-midline`, count from side `a`,
  else side `b`.
- Manual points match on section, line and place only. The slot is ignored:
  all depths of one place share one point;
  otherwise the first match.
- `splitPolygon`: the half left of the long axis is `a`, the right half is `b`.
  The midline runs from the lower to the higher end of that axis.
- `publicView` keeps `data-grave-count`. It is a count, not personal data.
- Legacy sections stay `<path>` elements so curves stay exact. The validator
  accepts sections as `path` or `polygon`; editor-created cubic paths are
  anchor- and control-point editable when they carry `data-shape-points`.
- Grave-code slots are lowercase `a` and `b` only.

## Grave codes

Canonical form: `section.line.place[.slot]`, for example `II.12.7.a`.

- Section: a Roman numeral, or the imported legacy label (`[A-Za-z0-9]+`).
- Line and place: positive integers.
- Slot (depth letter): `a` (upper) or `b` (lower) grave in the same place. It is
  burial depth, not a side, and does not change the map point.

The source system's own slot notation is not known in advance. Each import
adapter maps it to `a` and `b` through its config (for example a suffix
pattern), so the core only sees the canonical form. Codes come from an external
system: Sigma parses and displays them, and never generates them.
