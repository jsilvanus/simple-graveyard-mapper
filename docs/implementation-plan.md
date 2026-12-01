# Sigma (simple-graveyard-mapper): implementation plan

Status: v2, 2026-12-01. Input: the agreed requirements (v16). This document is the
build order for coding threads. Each phase is sized for one implementation thread
and ends in one pull request (or one PR per parallel lane). A phase is done when
its acceptance criteria hold and its **local** checks pass (see the
verification rule below).

This plan is generic. It names no organisation, domain or hosting setup.
Deployment specifics live outside this repository.

---

## 1. Overview

Sigma lets staff trace a graveyard's raster plan into an SVG map, publish
versioned maps, and lets the public find a deceased person's grave line on an
embeddable map.

- Phases P1 to P14 (with P12b to P12e added later), grouped in 4 milestones.
- **Parallel coding threads are possible at 4 points** (marked `∥` below). At
  most 3 threads run at once.
- **Critical path:** P1 → P2 → P4 → P6 → P7 → P9 → P11 → P12 → P12c → P12e → P13.
- **Highest risk, placed early:** the SVG-as-source-of-truth model (sanitiser,
  attribute schema, validator, derived index), and Row-Level Security for
  tenant isolation. Both are in Milestone A.

```
Milestone A: foundation          Milestone B: maps          Milestone C: graves          Milestone D: finish
P1 ─┬─ P2 (SVG core) ──┐
    └─ P3 (auth, audit)┴─ P4 (map API) ─┬─ P5 (public viewer, embed) ─┐
                                        └─ P6 (editor I) ── P7 (editor II)
                                                         P8 (grave records, import) ─┐   (P8 may start after P4)
                                                                    P9 (search, locate) ─┬─ P10 (requests)
                                                                                         └─ P11 (hardening, E2E) ── P12 (TDM) ── P12c (MCP) ── P13 (release)
```

### Parallel lanes and sync points (summary)

| When     | Parallel threads               | Sync point before the next phase                                                                                                                                                        |
| -------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| After P1 | **P2 ∥ P3** (2 threads)        | S1: both merged; local checks pass on `main`.                                                                                                                                           |
| After P4 | **P5 ∥ P6 ∥ P8** (3 threads)   | S2: P5 and P6 merged (needed by P7 and P9). P8 may land later but before P9. **Verification gate:** a Sonnet agent makes CI green on `main` (see below) while the next phases continue. |
| After P6 | **P7** runs while P5/P8 finish | S3: P7, P5 and P8 merged before P9 starts.                                                                                                                                              |
| After P9 | **P10 ∥ P11** (2 threads)      | S4: both merged, full E2E green, then P12 (TDM notices), then P13.                                                                                                                      |

Rules for parallel threads:

- Each lane owns its own directories (listed per phase). A lane must not edit
  another lane's directories. Shared files (`package.json`, `migrations/`,
  `src/server/app.js` route mounting, CI workflow) are touched with **additive,
  one-line changes only**; the second lane to merge rebases and resolves.
- Migrations: each parallel lane gets a **reserved migration number** (given in
  the phase), so two lanes never create the same prefix.
- A lane never changes a public contract owned by an earlier phase (the SVG
  attribute schema of P2, the API shapes of P4). If it must, it stops and asks
  for a planner review.

---

## 2. Fixed technical decisions

These are settled. Coding threads follow them and do not reopen them.

| Area           | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime        | Node.js 24, ESM only (`"type": "module"`), single `package.json` (no workspaces).                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Licence        | EUPL-1.2 (`LICENSE`, `"license": "EUPL-1.2"`). Every new dependency must have an EUPL-compatible licence (MIT, ISC, BSD, Apache-2.0, MPL-2.0 and similar); check before adding one.                                                                                                                                                                                                                                                                                                                           |
| Server         | Express 5, `pg`, `pino` + `pino-http`, `helmet`, `cors`, `prom-client`, `openid-client` v6, `zod` for input validation.                                                                                                                                                                                                                                                                                                                                                                                       |
| DB             | PostgreSQL 16, **no extensions required** (no PostGIS, no pg_trgm), so it runs on a shared managed instance. Sequential SQL migrations `migrations/NNN_name.sql`, idempotent, run by `npm run db:migrate`.                                                                                                                                                                                                                                                                                                    |
| Tenancy        | Every tenant-owned table has `tenant_id`; graveyard-owned tables also `graveyard_id`. Postgres RLS (`ENABLE` + `FORCE ROW LEVEL SECURITY`) on all of them, policy `tenant_id = current_setting('app.tenant_id')::uuid`. The app sets it with `SET LOCAL` inside a transaction per request (`withTenant(tenantId, fn)`). Only `tenants` and `graveyards` (public slugs and names) are readable without tenant context, through a `SECURITY DEFINER` function `resolve_graveyard(tenant_slug, graveyard_slug)`. |
| IDs            | UUIDs (`gen_random_uuid()`, built into PG 13+).                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Frontend       | Plain ES modules + SVG, built with Vite into three entry points: `admin` (editor), `public` (viewer and search page), `embed` (IIFE bundle). No UI framework.                                                                                                                                                                                                                                                                                                                                                 |
| SVG parsing    | `@xmldom/xmldom` on server and in the browser, wrapped by the isomorphic core in `src/shared/svg/`.                                                                                                                                                                                                                                                                                                                                                                                                           |
| Storage        | `STORAGE_DRIVER=local                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | s3`. One interface (`put`, `get`, `delete`, `head`); routes never call `fs`directly. S3 driver uses`@aws-sdk/client-s3`with`forcePathStyle` configurable. Buckets are private; the app serves assets through its own routes with cache headers. |
| Auth           | `AUTH_MODE=oidc                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | local                                                                                                                                                                                                                                           | both | dev`. `oidc`: OpenID Connect login, rights from groups. `local`: a single break-glass platform admin with `ADMIN_PASSWORD`. `dev`: fixed test users, refused when `NODE_ENV=production`. Server-side sessions in a `sessions`table; the cookie holds a random id (stored hashed), signed with`SESSION_SECRET`. |
| Tests          | `node:test` for unit and integration tests, Playwright for browser tests. One runner per kind, no Jest/Vitest.                                                                                                                                                                                                                                                                                                                                                                                                |
| Lint           | ESLint flat config + Prettier check.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Base path      | The app must work under a path prefix (a proxy strips it). All links and asset URLs are built from `BASE_URL`; Vite `base` is relative (`./`).                                                                                                                                                                                                                                                                                                                                                                |
| Health/metrics | `GET /healthz` (DB ping), `GET /metrics` Prometheus format, bearer-gated by `METRICS_BEARER_TOKEN`; refused (404) if the token is unset in production.                                                                                                                                                                                                                                                                                                                                                        |
| Image          | **Only in P13** (no Docker work before the final version). Multi-stage `Dockerfile` on `node:24-alpine`, non-root user, `HEALTHCHECK` on `/healthz`, published to GHCR by a workflow on `main` and `v*` tags. Until then CI runs Node only.                                                                                                                                                                                                                                                                   |

### Environment contract (app side)

`NODE_ENV`, `PORT`, `BASE_URL`, `LOG_LEVEL`, `DATABASE_URL` (or `DB_HOST`,
`DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`), `SESSION_SECRET`,
`AUTH_MODE`, `ADMIN_PASSWORD`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`,
`OIDC_CLIENT_SECRET`, `OIDC_GROUPS_CLAIM` (default `groups`),
`OIDC_GROUP_PREFIX` (default `parish/`), `OIDC_PLATFORM_ADMIN_GROUP`,
`STORAGE_DRIVER`, `STORAGE_LOCAL_DIR`, `S3_ENDPOINT`, `S3_REGION`,
`S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`,
`S3_FORCE_PATH_STYLE`, `CORS_ORIGINS` (comma list, exact origins),
`METRICS_BEARER_TOKEN`, `CONTACT_RETENTION_DAYS` (default `30`),
`MAIL_RELAY_URL`, `MAIL_RELAY_TOKEN`, `STAFF_NOTIFY_EMAIL` (all three
optional; off when unset). `config.js` validates them at startup and fails fast
in production when a required one is missing. Documented in `.env.example`.

### Rights model

Six rights per user, per tenant, optionally per graveyard:

| Right      | Group suffix     | Allows                                                                        |
| ---------- | ---------------- | ----------------------------------------------------------------------------- |
| `view`     | `sigma-view`     | See working copies, versions, staff lists.                                    |
| `map`      | `sigma-map`      | Edit the working copy, publish, roll back, upload background.                 |
| `import`   | `sigma-import`   | Run grave imports.                                                            |
| `graves`   | `sigma-graves`   | Edit grave records, hide/unhide, deny list.                                   |
| `requests` | `sigma-requests` | See and handle hide requests and error reports, including owner contact data. |
| `admin`    | `sigma-admin`    | Manage graveyards and per-graveyard grants in the tenant.                     |

Group format: `<OIDC_GROUP_PREFIX><tenant-slug>/<suffix>`, for example
`parish/example/sigma-map`. Groups grant the right on **all** graveyards of the
tenant. The `graveyard_grants` table adds rights for one graveyard to one user
(by OIDC `sub`), managed by `admin`. Rights are additive. `admin` implies all
others. Platform admin (local break-glass or `OIDC_PLATFORM_ADMIN_GROUP`)
creates tenants.

---

## 3. The SVG map model (contract owned by P2)

The published SVG is the map. Database rows about geometry are a **derived
index**, rebuilt from the SVG on publish, never edited directly. Grave records
(name, dates, code, status) are the exception: they come from imports and live
in their own table, keyed by grave code.

### Allowed content

Elements: `svg`, `g`, `polygon`, `polyline`, `path`, `circle`, `title`,
`desc`. Attributes: `id`, `points`, `d`, `cx`, `cy`, `r`, `class`, `viewBox`,
`width`, `height`, `xmlns`, and the `data-*` attributes below. Everything else
(scripts, `foreignObject`, `style`, event handlers, `href`, external
references, `transform` on drawn elements) is **rejected** on save and
**stripped with a report** on legacy import. Numbers are rounded to 2 decimals.

### Structure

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

- Fixed layer kinds: `background`, `sections`, `lines`, `graves`, `buildings`,
  `trees`, `statues`, `paths`, `areas`. Each layer is one `<g data-layer>` with
  `data-name`, `data-visible-default`, `data-sort`.
- `background` holds no drawing. It names the image asset and its placement
  **relative to the vector coordinates** (`dx`, `dy`, `scale`) and opacity.
  Keeping it in the SVG means a rollback restores the matching alignment. The
  renderer inserts the `<image>` at display time.
- Every drawn element has a stable `id` (used by diff and by the editor).
- Feature text and photos live in the DB (`features`, `feature_photos`),
  linked by `data-feature`. The SVG holds geometry and the name only.

### Line rows (requirements 0d, 0i, 0j)

- `data-side`: `a` or `b` for the two rows of a split pair, `single` for a
  one-row polygon.
- `data-start` / `data-end`: indices of the two polygon **edges** (edge `i`
  runs from point `i` to point `i+1`) that are the row's start and end. The
  editor proposes the two shortest edges and has a "flip direction" action.
- Row centre line: from the midpoint of the start edge to the midpoint of the
  end edge.
- `data-grave-count`: optional. Without it there is never an estimated point.
- `data-midline` (split pairs only): the shared middle line, written by the
  editor's split tool on both children.
- Optional `data-place-from` / `data-place-to` on a split child: which places
  belong to that side. Set after the real-graveyard survey (see open
  questions); without them a code on a split pair resolves to the pair.

### Validator rules (on save and publish)

1. Only allowed elements/attributes; `data-sigma-schema="1"` present.
2. Each layer kind at most once; each drawn element inside a layer group whose
   kind matches its `data-kind`.
3. Unique `id`s.
4. A `(section, line)` pair occurs either once with `side=single`, or exactly
   twice with sides `a` and `b`. Nothing else.
5. Line polygons have ≥ 3 points; `data-start`/`data-end` are valid, distinct
   edge indices; `data-grave-count` if present is an integer ≥ 1.
6. A grave point names an existing `(section, line)`; `data-grave` integer
   ≥ 1; `data-slot` `a` or `b` if present.
7. Save (working copy) reports violations as warnings; **publish refuses** on
   any violation.

### Estimated position (pure function in P2)

`estimatePlace(row, p)`: with count `n`, `t = (p - 1) / (n - 1)` (`t = 0.5`
when `n = 1`), point = `lerp(startMid, endMid, t)`. `p > n` or `p < 1` →
`null` with reason `out_of_range`. A manual grave point for the same
`section.line.place` always wins and is returned with `kind: "manual"`;
otherwise `kind: "estimated"`. Split pair without place ranges: use
`data-midline` and the side `a` count (else side `b`); none → no point, the
pair is highlighted.

### Readings settled in P2 (part of the contract)

- Split pair with place ranges: the child whose `data-place-from`..`data-place-to`
  holds the place is used; local place is `p - placeFrom + 1`; count is the
  child's `data-grave-count`, else the range length.
- Split pair without ranges: centre line is `data-midline`, count is side
  `a`'s, else side `b`'s; missing count or midline gives no point (reason
  `no_count` / `no_midline`).
- Manual points match on section, line and place; a requested slot wins,
  otherwise the first match.
- `splitPolygon`: the half left of the long axis is `a`, the right half `b`;
  the midline runs from the lower to the higher end of that axis.
- `publicView` keeps `data-grave-count` (a count, not personal data).
- Legacy-imported sections stay `<path>` elements (curves stay exact). The
  validator accepts sections as `path` or `polygon`; only `polygon` sections
  are vertex-editable in the editor (P6 offers "convert to polygon").
- Grave code slots: lowercase `a`/`b` only.

### Grave codes

Canonical form `section.line.place[.slot]`, for example `II.12.7.a`. Section:
Roman numeral or the imported legacy label (`[A-Za-z0-9]+`). Line, place:
positive integers. Slot: `a` (upper) or `b` (lower) place in a multi-burial
grave. How the source system writes the slot is not known yet, so each import
adapter maps its own slot notation to `a`/`b` through adapter config (for
example a suffix pattern); the core only sees the canonical form. Codes come
from an external system: Sigma parses and displays them, never edits or
generates them.

---

## 4. Data model (tables)

Owned by the phase that creates them. All have `created_at`; tenant tables have
RLS.

| Table                                                           | Phase | Columns (main)                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tenants`                                                       | P1    | id, slug (unique), name                                                                                                                                                                                                                                                        |
| `graveyards`                                                    | P1    | id, tenant_id, slug (unique per tenant), name, sort                                                                                                                                                                                                                            |
| `sessions`                                                      | P3    | id_hash, user_sub, tenant claims JSON, rights JSON, expires_at                                                                                                                                                                                                                 |
| `graveyard_grants`                                              | P3    | tenant_id, graveyard_id, user_sub, rights text[]                                                                                                                                                                                                                               |
| `audit_events`                                                  | P3    | id, tenant_id, graveyard_id NULL, actor_sub, action, target, before JSON, after JSON, correlation_id, at                                                                                                                                                                       |
| `assets`                                                        | P4    | id, tenant_id, graveyard_id, kind (`background`\|`photo`), storage_key, mime, bytes, sha256, width, height                                                                                                                                                                     |
| `map_working_copies`                                            | P4    | graveyard_id (PK), tenant_id, svg TEXT, lock_version, base_version_no, updated_by, updated_at                                                                                                                                                                                  |
| `map_versions`                                                  | P4    | id, tenant_id, graveyard_id, version_no (unique per graveyard), svg TEXT, sha256, note, created_by, created_at                                                                                                                                                                 |
| `idx_sections`, `idx_lines`, `idx_grave_points`, `idx_features` | P4    | derived from the latest published version, rebuilt in the publish transaction                                                                                                                                                                                                  |
| `features`, `feature_photos`                                    | P7    | feature: id, tenant_id, graveyard_id, kind, name, description, url, temporary, valid_from, valid_to; photo: feature_id, asset_id, caption, sort                                                                                                                                |
| `graves`                                                        | P8    | id, tenant_id, graveyard_id, grave_code, section, line, place, slot NULL (`a`\|`b`), name, birth_date NULL, death_date NULL, birth_year NULL, death_year NULL (when only a year is known), status (`active`\|`hidden`), import_run_id; unique (graveyard_id, grave_code, name) |
| `denied_codes`                                                  | P8    | tenant_id, graveyard_id, grave_code, reason, created_by                                                                                                                                                                                                                        |
| `import_adapter_config`                                         | P8    | tenant_id, graveyard_id, adapter, config JSON (column numbers, slot mapping)                                                                                                                                                                                                   |
| `import_runs`, `import_rows`                                    | P8    | run: id, adapter, type (`additive`\|`replacing`), status (`dry_run`\|`committed`\|`discarded`), counts JSON; rows: run_id, row JSON, outcome                                                                                                                                   |
| `hide_requests`                                                 | P10   | id, tenant_id, graveyard_id, grave_code, reason, contact_email NULL, contact_phone NULL, status (`open`\|`accepted`\|`declined`), verification (`verified_in_person`\|`verified_by_phone`\|`not_verified`) NULL, handled_by, handled_at, contact_cleared_at                    |
| `error_reports`                                                 | P10   | id, tenant_id, graveyard_id, grave_code NULL, location JSON NULL, message, contact_email NULL, status (`open`\|`closed`), handled_by, handled_at, contact_cleared_at                                                                                                           |

Personal data rules (enforced by tests): grave rows hold only name, birth date,
death date, code and status. Owner contact data exists only on
`hide_requests` / `error_reports`, is never returned by a public endpoint or
written to `audit_events`, and is cleared `CONTACT_RETENTION_DAYS` after the
request is closed.

---

## 5. Phases

Each phase lists: lane ownership (directories), what to build, tests, and
acceptance criteria. "Local checks" means `npm run lint`, `npm test`,
`npm run test:integration` (against a local Postgres 16) and `npm run build`,
plus `npm run test:e2e` once Playwright exists, all run by the coding thread
before it merges.

---

### Milestone A: foundation

#### P1: Skeleton, CI, database, tenancy

**Mode:** single thread. **Depends on:** nothing. **Migrations:** `001`.

Build:

1. Repo layout:
   ```
   src/server/        index.js, app.js (buildApp), config.js, db/, routes/, middleware/, services/
   src/shared/svg/    (empty, owned by P2)
   src/web/           admin/, public/, embed/ (Vite entry stubs)
   migrations/
   test/unit/  test/integration/  e2e/
   ```
2. `package.json` scripts: `dev`, `start`, `build` (Vite), `lint`,
   `format`, `test` (unit), `test:integration`, `test:e2e`, `db:migrate`.
3. `config.js` with the environment contract and fail-fast validation.
4. Migration runner (`schema_migrations` table, files in order, each in a
   transaction). `001_init.sql`: `tenants`, `graveyards`, RLS helper
   (`app.tenant_id` setting), `resolve_graveyard()` function, RLS on
   `graveyards`.
5. `db/withTenant.js`: transaction + `SET LOCAL app.tenant_id`.
6. `/healthz`, `/metrics` (bearer), pino-http logging, helmet, error handler
   returning `{ error }` JSON.
7. CLI `npm run tenant:create -- --slug x --name "X"` and
   `graveyard:create` for bootstrap.
8. `.env.example`. Local Postgres for development is documented in the
   README (any local Postgres 16); no Docker files in this phase.
9. GitHub Actions:
   - `ci.yml` on `pull_request` and push to `main`: lint + format → unit
     tests → integration tests against a `postgres:16` service container →
     Vite build. No Docker steps (added in P13).
10. README: what it is, dev setup, scripts.

Tests: config validation; migration runner applies twice without error;
**RLS test**: two tenants, a query under tenant A's context never sees tenant
B's graveyards, and a query without context sees none; `/healthz` 200;
`/metrics` 401 without token, 200 with.

Acceptance: `npm ci && npm run lint && npm test && npm run test:integration && npm run build` pass locally; RLS test green. (CI is added but need not be green until S2.)

---

#### P2 ∥ P3 (two parallel threads after P1)

#### P2: SVG core library (lane: `src/shared/svg/`, `test/unit/svg/`)

**Mode:** parallel lane A. **Depends on:** P1. **Migrations:** none.

Pure, isomorphic ES modules, no DB, no Express. This is the contract in
section 3.

Build:

- `parse(svgText) → doc`, `serialize(doc) → svgText` (stable attribute order,
  2-decimal rounding).
- `sanitize(doc, { mode: 'strict' | 'import' }) → { doc, removed[] }`.
- `validate(doc) → { errors[], warnings[] }` with the rules in section 3.
- `index(doc) → { sections[], lines[], gravePoints[], features[], layers[] }`
  (the derived index rows, plain objects).
- `geometry.js`: polygon edges, edge midpoints, centre line, `estimatePlace`,
  point-in-polygon, bounding boxes, `splitPolygon(polygon)` along the long
  axis → two child polygons + midline.
- `graveCode.js`: `parseGraveCode`, `formatGraveCode` (canonical form, slot `a`/`b`), with errors as values.
- `diff(docA, docB) → { added[], removed[], changed[{ id, attrs }] }` by
  element `id`.
- `legacyImport(svgText)`: converts a legacy section SVG (paths with
  `data-osasto="<label>"`, possibly wrong `viewBox`) to schema 1: layer
  `sections`, `data-kind="section"`, `data-section=<label>`, a `viewBox`
  computed from the real coordinate bounds, and a report of anything stripped.
- `publicView(doc, { layers })`: removes the `graves` layer always, removes
  hidden layers, keeps `background` metadata only if requested.

Tests (fixtures in `test/fixtures/svg/`, synthetic, no real graveyard data):
round trip parse/serialize is stable; sanitizer removes `<script>`,
`onload`, `href`, `foreignObject`, `style`; every validator rule has a
passing and a failing case; `estimatePlace` for n = 1, first, last, middle,
out of range, reversed start/end, manual point wins, split pair midline
fallback; `splitPolygon` on a rectangle and a slightly rotated quad;
legacy import of a 3-section fixture with a wrong `viewBox`; diff detects
added/removed/changed.

Acceptance: 100% of section 3's rules covered by tests; library imports only
`@xmldom/xmldom`; runs in Node and in a browser bundle (Vite build includes it
without Node built-ins).

#### P3: Auth, rights, sessions, audit (lane: `src/server/auth/`, `src/server/audit/`, `test/*/auth*`)

**Mode:** parallel lane B. **Depends on:** P1. **Migrations:** `002`.

Build:

- `002_auth_audit.sql`: `sessions`, `graveyard_grants`, `audit_events`, RLS.
- Session middleware (server-side sessions, hashed id, `SESSION_SECRET`,
  `Secure`, `HttpOnly`, `SameSite=Lax`, idle and absolute expiry).
- `AUTH_MODE` handling:
  - `oidc`: `/auth/login`, `/auth/callback` (PKCE + state + nonce),
    `/auth/logout` (RP-initiated logout when the issuer supports it).
  - `local`: `/auth/local` with `ADMIN_PASSWORD` (constant-time compare,
    rate limited), platform admin only.
  - `both`: both routes. `dev`: `/auth/dev?user=` with fixed users from a
    fixture, refused in production.
- Group parser: `<prefix><tenant>/sigma-<right>` → `{ tenantSlug: rights[] }`;
  unknown groups ignored.
- `requireAuth`, `requireRight(right, { graveyardParam })` (resolves tenant +
  graveyard, merges group rights and `graveyard_grants`, sets tenant
  context), `requirePlatformAdmin`.
- `audit.record(tx, { action, target, before, after, correlationId })` with a
  scrubber that drops any key named `contact_email`, `contact_phone`,
  `email`, `phone`.
- Admin API: `GET /api/admin/me`, tenant `admin` CRUD for graveyards and
  `graveyard_grants`, platform admin CRUD for tenants. Every mutation audited.
- CSRF: `SameSite=Lax` plus an `Origin`/`Referer` check on state-changing
  admin requests.

Tests: group parsing table; rights merge (group only, grant only, both,
other tenant ignored); `dev` mode refused in production config; local login
lockout after N failures; OIDC callback with a mocked issuer (`openid-client`
against a local stub issuer in the test); audit scrubber; RLS on
`audit_events` and `graveyard_grants`.

Acceptance: a user with `parish/a/sigma-view` cannot read tenant `b` through
any admin route (integration test); every admin mutation writes one audit row.

**Sync point S1:** P2 and P3 merged; local checks pass on `main`. P4 starts from that `main`.

---

### Milestone B: maps

#### P4: Map storage API (versions, publish, assets, index)

**Mode:** single thread. **Depends on:** S1. **Migrations:** `003`.

Build:

- `003_maps.sql`: `assets`, `map_working_copies`, `map_versions`, `idx_*`.
- Storage driver (`local`, `s3`) behind one interface; tests use `local`,
  plus an S3 driver unit test against a mocked client.
- Admin API (all under `/api/admin/t/:tenant/g/:graveyard/`, rights in
  brackets):
  - `GET  map/working` [view] → svg, lock_version, validation report.
  - `PUT  map/working` [map] body `{ svg, lock_version }` → sanitize
    (strict), validate (warnings allowed), save; `409` on stale
    `lock_version`.
  - `POST map/publish` [map] `{ note }` → validate (errors refuse with `422`
    and the list), create `map_versions` row, rebuild `idx_*` in the same
    transaction.
  - `GET  map/versions` [view], `GET map/versions/:no` [view],
    `GET map/diff?from=&to=` [view] (uses P2 `diff`).
  - `POST map/rollback` [map] `{ version_no }` → copies that version into the
    working copy (new `lock_version`), never deletes versions.
  - `POST map/import-legacy` [map] (multipart SVG) → P2 `legacyImport` into
    the working copy, returns the report.
  - `POST assets` [map] (multipart; png/jpeg/webp, size limit, sha256, image
    dimensions read from the header), `GET assets/:id` [view].
- Public asset route: `GET /api/public/:tenant/:graveyard/assets/:id` only
  for assets referenced by the latest published version (background, feature
  photos), with `Cache-Control` and `ETag`.
- All mutations audited (store version numbers and sha256 in the audit row,
  not the SVG text).

Tests: save → publish → version 1; stale save `409`; publish with a
validator error `422` and no new version; rollback creates a working copy
equal to version 1 and leaves versions intact; index rebuilt and matches P2
`index()`; legacy import fixture; asset upload rejects SVG/HTML disguised as
png; cross-tenant access `403/404`.

Acceptance: the full map life cycle works via API in integration tests;
`idx_*` always reflects the latest published version.

---

#### P5 ∥ P6 ∥ P8 (three parallel threads after P4)

#### P5: Public viewer, embed widget, CORS (lane: `src/web/public/`, `src/web/embed/`, `src/server/routes/public*`, `e2e/public/`)

**Mode:** parallel lane A. **Depends on:** P4. **Migrations:** none.

Build:

- Public API:
  - `GET /api/public/:tenant/:graveyard/map?layers=` → P2 `publicView` of the
    latest published SVG, with `ETag` and `Cache-Control`.
  - `GET /api/public/:tenant/:graveyard/meta` → name, layers, version_no.
  - `GET /api/public/:tenant` → graveyard list.
- Public page `GET /m/:tenant/:graveyard` (server-rendered HTML shell with
  Open Graph tags + the `public` bundle): pan/zoom (pointer and wheel,
  pinch), layer toggles, section highlight with a section dropdown,
  `?section=II&line=12` deep link highlighting.
- `embed.js` served at `/embed/v1.js` (immutable, long cache) and
  `/embed.js` (short cache, latest): finds
  `[data-sigma-map="tenant/graveyard"]`, renders inside Shadow DOM, options
  `data-sigma-layers`, `data-sigma-height`, `data-sigma-search` (P9 fills
  this in). No global CSS leakage.
- CORS: public API allows only `CORS_ORIGINS` (exact match), `GET` only, no
  credentials. Admin API never sends CORS headers.
- CSP for the public page; rate limit on public API.
- Playwright set up in CI (`e2e` job after build, with Postgres service and
  the app started by Playwright's `webServer`).

Tests: public endpoints never contain the `graves` layer or `data-grave`
(integration test greps the response); CORS allowed/denied origin; E2E:
open the public page of a seeded map, zoom, toggle a layer, highlight a
section; E2E: a static test page on a second origin embeds the map.

Acceptance: a seeded published map is viewable and embeddable from an
allowed origin; disallowed origins get no CORS headers.

#### P6: Editor I: shell, precision tools, sections, versions UI (lane: `src/web/admin/`, `e2e/admin/`)

**Mode:** parallel lane B. **Depends on:** P4. **Migrations:** none.

Build:

- Admin app at `/admin` (login via P3, graveyard picker from `/api/admin/me`).
- Canvas: SVG viewport with pan/zoom from 10% to at least 4000% of vector
  units; coordinates shown under the cursor; crisp strokes at any zoom
  (`vector-effect: non-scaling-stroke`).
- Background: upload, show/hide, opacity, and a **align tool** (drag to
  move, handles to scale, numeric dx/dy/scale) writing the `background`
  layer attributes.
- Layers panel: show/hide, lock, order.
- Section tool: draw polygon by clicking, close on first point, edit
  vertices (drag, insert on edge, delete), move whole polygon, delete;
  label (`data-section`) prompt.
- Precision: snap to existing vertices and edges (toggle, radius in screen
  px), grid snap (toggle, size), numeric x/y entry for the selected vertex,
  arrow keys nudge (Shift = ×10).
- Undo/redo (command stack, at least 100 steps), keyboard shortcuts.
- Autosave of the working copy (debounced) with `lock_version`; on `409`
  show "someone else saved" with reload / keep mine (keep mine re-reads and
  overwrites only after confirmation).
- Validation panel (warnings from save), Publish dialog (note, shows errors
  that block publish).
- Versions panel: list, open read-only, diff two versions (list of
  changes + highlight on canvas), roll back.
- Legacy import button (P4 endpoint).

All geometry operations go through P2 functions; the editor holds a P2 `doc`
and serialises it on save.

Tests: unit tests for the command stack and snapping math (node:test on the
pure modules); E2E: log in (dev mode), upload background, draw a section at
4000% zoom with numeric entry, undo/redo, save, publish, open the version
list, roll back.

Acceptance: a section drawn with numeric entry round-trips exactly
(save → reload → same points); publish/rollback work from the UI.

#### P8: Grave records, import adapters, deny list (lane: `src/server/graves/`, `src/server/import/`, `src/web/admin/graves/`, `test/*/graves*`)

**Mode:** parallel lane C. **Depends on:** P4 (rights, audit, tenancy).
**Migrations:** reserved `005`. (P7 uses `004`.)

Build:

- `005_graves.sql`: `graves`, `denied_codes`, `import_adapter_config`,
  `import_runs`, `import_rows`, RLS.
- Adapter interface `src/server/import/adapters/<name>.js`:
  `{ name, parse(buffer) → rawRows, normalise(rawRow) → { name, grave_code, birth_date?, death_date?, extras } | { error }, clientFilter }`.
  The core importer only sees normalised rows.
- Adapter config (`import_adapter_config` JSON per graveyard, edited by
  `admin`, defaults in the adapter file): column numbers and slot mapping.
- First adapter `hauta-prime`: CSV (`;` or `,` auto-detected, UTF-8 with or
  without BOM). Default columns: 1 `name`, 2 `grave_code`, 3 `legacy_grave`,
  4 removal column. **Birth and death date columns are configurable** (column
  numbers not known yet; unset means no dates). Date formats accepted:
  `d.m.yyyy`, `yyyy-mm-dd`, `yyyy`. **Slot mapping is configurable** (regex
  on the raw code → canonical `a`/`b`; default: a trailing `.a`/`.b` or
  `a`/`b` letter).
- Client-side pre-filter (admin UI, before upload): drop rows where column 3
  (`legacy_grave`) or column 4 has any value; show counts; column 4's value
  is never sent.
- Import flow API [import]: `POST imports` (file + adapter + type) → dry run:
  parse, normalise, check code format, check line exists in the latest
  published index (warning, not error), drop denied codes, report counts
  (`received`, `removed_client` from the client header, `invalid`, `denied`,
  `duplicates`, `to_insert`, `to_replace`); `POST imports/:id/commit`;
  `POST imports/:id/discard`. Additive: insert, never overwrite existing
  codes. Replacing: per `(section, line)` present in the file, replace that
  line's graves (hidden graves and denied codes stay excluded). One audit
  row per run with the counts only.
- Graves API [graves]: list/search staff-side (all fields, cursor
  pagination), set `status` hidden/active, deny list CRUD (adding a denied
  code hides an existing grave with that code).
- Admin UI pages: import wizard (choose adapter, pick file, preview table
  with flagged rows, dry run report, commit), graves list, deny list.

Tests: adapter parse with BOM, `;`/`,`, quoted fields; client filter
module (pure, unit tested); additive vs replacing; denied code blocks import
and is reported; invalid codes reported, never "fixed"; hidden status
survives a replacing import; audit row has counts and no names.

Acceptance: a fixture file goes through dry run → commit with exact expected
counts; nothing personal appears in `audit_events`.

**Sync point S2 (verification gate):** P5 and P6 merged. A **Sonnet
verification agent** checks out `main`, runs every local check and the full CI
workflow, fixes what is red (tests, lint, CI config, real bugs found), reviews
the merged phases against their acceptance criteria and this plan, and merges
its fixes when CI is green. P7 and P8 continue in parallel and are not paused;
they rebase on the gate's fixes when it merges. P9 waits for S3.

---

#### P7: Editor II: lines, grave points, features, photos

**Mode:** single thread (runs while P5/P8 may still be finishing).
**Depends on:** P6. **Migrations:** reserved `004`.

Build:

- `004_features.sql`: `features`, `feature_photos`, RLS.
- Line tools in the editor:
  - Single row: draw polygon → `data-side="single"`, prompts section (pre-
    filled from the section under the cursor) and line number.
  - Pair: draw polygon → "split into two rows" (P2 `splitPolygon`) → two
    children `a`/`b` with shared `data-midline`.
  - Start/end edge: proposed automatically, shown as an arrow, "flip
    direction" action; optional `data-grave-count` per row; optional place
    ranges for split children.
  - Estimated places preview: when a count exists, ticks along the centre
    line labelled 1..n.
- Grave point tool: click inside a row → `data-grave`, optional slot; drag to
  move.
- Feature tools: statue/tree (point), building/area (polygon), path
  (polyline, `temporary` flag, valid from/to). Side panel edits name,
  description, URL (building), photos (upload via P4 assets, caption, order).
  Feature rows saved via `PUT /api/admin/.../features/:id` [map]; geometry
  stays in the SVG.
- Public viewer (P5) shows feature popups with name, description, photos
  (touch only `src/web/public/features.js` and add one import in the viewer).

Tests: E2E: draw a pair, split, set count 10, flip direction, place a grave
point, publish, then `idx_lines` holds two rows with correct start/end;
validator blocks a duplicate `(section, line)`; feature with photo appears
in the public popup.

Acceptance: lines, grave points and features can be drawn, edited, published
and seen (except graves) on the public map.

**Sync point S3:** P5, P7 and P8 merged; local checks pass on `main`.

---

### Milestone C: graves

#### P9: Public search, locate, highlight

**Mode:** single thread. **Depends on:** S3. **Migrations:** none (indexes in
`006` if needed: `lower(name) text_pattern_ops`).

Build:

- `GET /api/public/:tenant/:graveyard/graves/search?name=&birth=&death=&cursor=`
  - `name` required (≥ 3 chars, case-insensitive prefix match on any word).
  - `birth` / `death` optional filters; each a year (`1931`) or a full date
    (`1931-04-12`).
  - Only `status = active` and codes not on the deny list.
  - Returns exactly `{ name, birth_date, death_date, grave_code }` per row,
    max 20 per page, cursor pagination. Rate limited.
- `GET /api/public/:tenant/:graveyard/locate/:code` → parse code, find the
  row(s) in `idx_lines`, the manual point or the estimate (P2
  `estimatePlace`), return `{ section, line, side, place, slot, point,
pointKind: manual|estimated|none, rowIds[] }`. A hidden or denied code
  returns 404, the same as an unknown code. A code whose line has no polygon
  returns 404 with `reason: "line_not_on_map"` only to staff (public sees a
  plain 404).
- Viewer and embed: search box (`data-sigma-search`) → results list → click
  → highlight the row polygon(s), marker on the point labelled
  "arvioitu" when estimated, text "Tämä rivi, katso hauta N" (UI strings in
  `src/web/i18n/fi.js` so other languages can be added). When several slots
  exist at the place (`a` upper, `b` lower): "N haudattua tässä".
- Standalone search page `GET /s/:tenant/:graveyard`.
- Staff view: same locate with `line_not_on_map` reasons, and a report of
  grave codes whose line is missing from the published map.

Tests: name shorter than 3 chars `400`; date filters narrow results; response keys are
exactly the four fields (schema test); hidden and denied graves never
returned; year vs full date; cursor pagination stable; locate manual vs
estimated vs out of range; E2E search → highlight in the public page and in
the embed.

Acceptance: searching a seeded name (with or without a date) highlights the correct
row and estimated point on the public map and in an embed.

---

#### P10 ∥ P11 (two parallel threads after P9)

#### P10: Hide requests, error reports, staff inbox (lane: `src/server/requests/`, `src/web/admin/requests/`, `src/web/public/requests.js`)

**Mode:** parallel lane A. **Depends on:** P9. **Migrations:** reserved `007`.

Build:

- `007_requests.sql`: `hide_requests`, `error_reports`, RLS.
- Public endpoints (rate limited, CORS as P5, honeypot field):
  - `POST /api/public/:tenant/:graveyard/hide-requests` `{ grave_code, reason, contact_email, contact_phone? }`
    (email required: staff must reach the owner to verify).
  - `POST /api/public/:tenant/:graveyard/error-reports` `{ grave_code?, location?, message, contact_email? }`.
  - Both answer `202` with no echo of the data, and send **no email to the
    requester**.
- Buttons in the public viewer/embed result card: "Ilmoita virheestä",
  "Pyydä piilottamaan hauta", opening small forms.
- Staff inbox [requests]: list, open, record verification method and outcome,
  accept (sets grave `hidden` via the P8 service) or decline, close error
  reports. All actions audited without contact data.
- Optional staff notification: when `MAIL_RELAY_URL` and
  `STAFF_NOTIFY_EMAIL` are set, send "new request in graveyard X" with a link,
  **no contact data or reason in the mail**.
- Retention job: daily in-process timer (and `npm run job:retention`)
  clears contact fields on requests closed more than `CONTACT_RETENTION_DAYS`
  ago, sets `contact_cleared_at`.

Tests: public POST validation; contact data never in any public response nor
in `audit_events`; only `requests` right can read contact fields (others get
the row without them); accept hides the grave and it vanishes from search;
retention job clears after the period (clock injected).

Acceptance: a request goes from public form to accepted/declined in the
inbox, and its contact data is gone after the retention period.

#### P11: Hardening and full E2E (lane: `e2e/`, `src/server/middleware/`, docs)

**Mode:** parallel lane B. **Depends on:** P9.

Build:

- Security pass: CSP on all pages (no inline scripts), `helmet` settings,
  rate limits on login and all public endpoints, upload limits, request
  size limits, SVG sanitiser fuzz tests (malformed XML, huge files, deep
  nesting, entity expansion refused).
- Performance: public map response cached by `version_no` (`ETag`), check a
  map with 5 000 elements renders and pans smoothly (Playwright trace budget).
- Accessibility: keyboard use of the search and result list, labels,
  contrast; the map has a text alternative (the result card).
- Full E2E journey in one spec: platform admin creates tenant → tenant admin
  creates graveyard → map editor imports legacy SVG, aligns background,
  draws a line pair, publishes → importer imports graves → public search →
  highlight.
- Docs: `docs/architecture.md`, `docs/svg-schema.md` (section 3),
  `docs/operations.md` (env vars, migrations, backups of the DB are the only
  state besides the bucket, metrics), `docs/import-adapters.md` (how to add
  an adapter).

Acceptance: full E2E green in CI; sanitiser fuzz tests green; docs present.

**Sync point S4:** P10 and P11 merged; local checks pass, including E2E.

---

### Milestone D: rights notices and release

#### P12: TDM reservation notices

**Mode:** single thread. **Depends on:** S4 (after hardening, per the
requirement).

Every public surface that exposes grave data reserves text and data mining
(TDM) rights, machine-readably (W3C TDMRep) and for people:

- Tenant settings (migration `008`), edited by the tenant admin: rights
  holder name and email, optional policy URL, the notice text and the
  grave-data request text. Generic Finnish defaults when empty; no instance
  fallback. The machine-readable reservation is always on.
- Machine-readable: `/.well-known/tdmrep.json` (generated, covering the
  public paths under `BASE_URL`), HTTP headers `tdm-reservation: 1` and
  `tdm-policy` on every public response, `<meta name="tdm-reservation">` /
  `<meta name="tdm-policy">` in public HTML, and a generated ODRL policy per
  tenant.
- Human-readable: the tenant's notice and request texts (default: personal use
  only, all text and data mining forbidden, request grave data from the rights
  holder). Shown wherever grave
  data is readable: search results, locate card, `/m/`, `/s/`, the embed, the
  staff grave list, and the API docs; also as a `notice` object in public
  search and locate JSON.

Acceptance: every public route sends the headers; `tdmrep.json` validates
against the TDMRep shape; the notice is visible next to every grave-data
view; tests cover a tenant with and without its own texts.

#### P12c: Public MCP server (grave search for AI agents)

**Mode:** single thread. **Depends on:** P12 and P12b merged.

- MCP over Streamable HTTP at `/mcp` (official MCP TypeScript SDK, ESM).
  Tools `search_graves` (name, optional birth/death date, optional section,
  required graveyard id `<tenant>/<graveyard>`; 10 results per page with a
  cursor; each result the four public fields plus a map link that opens the
  map focused on the grave) and `list_graveyards`; resource
  `sigma://graveyards`. Same data and deny/hidden rules as public search.
- MCP is enabled per tenant (`tenants.mcp_enabled`, default off). One endpoint
  serves every enabled tenant.
- TDM: the reservation is in the tool descriptions and in a `notice` on every
  response (tenant texts from P12).
- Auth: Sigma is the OAuth 2.1 authorization server for its own MCP resource
  (metadata, dynamic client registration, PKCE). No user accounts: the
  consent page states the terms (no TDM, no commercial use, the token is
  stored, rate limits apply) and issues a token on acceptance. Stored: hashed
  tokens, timestamps, accepted terms version, client name and redirect URIs.
  No IP addresses or other personal data. Per-token rate limits; platform
  admin revokes a token, tenant admin blocks a token for its tenant or turns
  MCP off.
- Map links use the tenant's own public URL when set (`tenants.public_base_url`,
  host-based routing `/m/<graveyard>`), else `BASE_URL/m/<tenant>/<graveyard>`,
  with `?code=<grave code>`.

Acceptance: an MCP client completes the OAuth flow, lists graveyards, searches
and pages results, and the map link opens the highlighted grave; disabled
tenants and blocked or revoked tokens are refused; no personal data beyond
the listed fields is stored.

#### P12d: Missing graves on import (staff decides per grave)

**Mode:** single thread, parallel with P12c. **Depends on:** P8. **Migration:** `010`.

- Graves leave the source register when their lease ends. An import that
  lacks graves present in the database lists them as missing, and staff
  choose per grave: keep, hide or remove (with bulk choices). Nothing is
  changed automatically: the `replacing` import no longer deletes graves.
- Import types: `additive` (unchanged, info count only), `replacing` (scope:
  the lines in the file) and `full` (scope: the whole graveyard). Matching
  `(grave_code, name)` rows keep their id and status; a code that reappears
  with another name is flagged as a possible change.
- Commit is refused until every missing grave has a decision; audit holds
  counts only.

Acceptance: an upload with missing graves cannot be committed until each is
decided; keep, hide and remove are applied exactly; no grave is deleted
without a decision.

#### P12e: Finnish, Swedish and English

**Mode:** single thread. **Depends on:** P12c and P12d merged. **Migration:** `011`.

- Catalogues `fi` (default), `sv`, `en` for public pages, embed, admin,
  notices, the MCP consent page and MCP notices. Detection: `?lang=`, stored
  choice (cookie), embed `lang` attribute or host page, `Accept-Language`,
  then `fi`. A language switch on every page except the embed.
- Tenant notice and request texts per language, falling back to the
  tenant's Finnish text, then the default in that language.
- Names and grave data are not translated.

Acceptance: key and placeholder parity tests; each page renders in all three
languages with the right `lang` attribute; axe passes in all three.

#### P13: Docker image and release 0.1.0

**Mode:** single thread. **Depends on:** P12, P12b, P12c, P12d and P12e.

- `Dockerfile` (multi-stage, `node:24-alpine`, non-root user, `HEALTHCHECK`
  on `/healthz`), `.dockerignore`, and an optional dev `docker-compose.yml`
  with a Postgres service.
- `publish-image.yml` on push to `main`, `v*` tags and manual dispatch:
  build and push `ghcr.io/<owner>/<repo>` with tags `latest` (main), semver,
  `sha-<short>`. Add `docker build` to `ci.yml`.
- Version `0.1.0` in `package.json`, `CHANGELOG.md`, tag `v0.1.0` → the
  publish workflow builds the image with semver tags.
- Verify the published image starts with only the documented env vars
  (`docker run` smoke in CI with a Postgres service: `/healthz` 200,
  migrations applied on start or by `npm run db:migrate`, as documented).
- Close out: list of known gaps and the open questions below in the
  release notes.

Acceptance: image `:0.1.0` exists and passes the smoke job.

Deployment is not part of this repository. Running deployments are handled in
a separate deployment repository, which consumes the published image and the
environment contract in section 2. A first non-production deployment can
happen once P13 has published the first image, and is repeated after later
releases.

#### P14: Demo seed and screenshots

**Mode:** single thread. **Depends on:** P13.

- `npm run demo:seed`: a generic demo tenant ("Example Parish") with a
  small map, mock graves (invented names only), a deny list and a request,
  in a fresh database. Never run against a real tenant.
- A Playwright script captures screenshots of the public map, search,
  embed, editor, import (including the missing-graves step), deny list and
  MCP consent page, in Finnish, into an output folder (not committed).
- These feed the final report (made outside the repo).

---

## 5a. Verification status (S2 gate)

Verified at S2 on Node 24 with Postgres 16: `lint`, `format`, `test` (320 unit),
`test:integration` (143), `build` and `test:e2e` (14) all pass, and CI is green
on `main`. Phases P1 to P6 and P8 were checked against their acceptance
criteria; P7 was not part of this gate.

| Phase | Acceptance                                                                                           | Result           | Evidence                                                                                                                                                                                                                         |
| ----- | ---------------------------------------------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1    | Local checks and the RLS test pass                                                                   | Met              | `test/integration/rls.test.js`, `migrations.test.js` (applies twice), `test/unit/app.test.js` (`/healthz`, `/metrics` token), `test/unit/config.test.js`. Verified at S2.                                                        |
| P2    | Section 3 rules tested; only `@xmldom/xmldom` imported; runs in a browser bundle                     | Met              | `test/unit/svg/*` (one test per validator rule, sanitiser, legacy import, diff, `publicView`); the only external import in `src/shared/svg` is `@xmldom/xmldom`; the Vite build has no Node built-ins. Verified at S2.           |
| P3    | A `view` user cannot read another tenant; every admin mutation writes one audit row                  | Met              | `test/integration/audit-admin.test.js` (one row per mutation, none on a refused one), `auth-flow.test.js`, `auth-rls.test.js`. Verified at S2.                                                                                   |
| P4    | Full map life cycle via API; `idx_*` reflects the latest published version                           | Met              | `test/integration/maps.test.js` (save, 409, publish, 422, rollback, diff, legacy import, asset type checks, cross-tenant 403, audit has no SVG text). Verified at S2.                                                            |
| P5    | Published map viewable and embeddable from an allowed origin; disallowed origins get no CORS headers | Met              | `test/integration/public-api.test.js`, `test/unit/server/publicCors.test.js`, `e2e/public/*` (viewer, embed on a second origin, disallowed origin). Verified at S2.                                                              |
| P6    | A section drawn with numeric entry round-trips exactly; publish and rollback work from the UI        | Met after S2 fix | The existing E2E covered draw, undo, publish and the versions list. S2 added `e2e/admin/editor-precision.spec.js`: numeric vertex entry at 4000% or more, save, reload gives the same SVG, publish twice, roll back from the UI. |
| P7    | (not part of the S2 gate)                                                                            | Merged (#16)     | Merged after the S2 checks started; verify at S3. The admin `api.js` and `i18n.js` now sit on the shared `src/web/shared` modules.                                                                                               |
| P8    | A fixture file goes through dry run and commit with exact counts; nothing personal in `audit_events` | Met              | `test/integration/graves-import.test.js` (exact counts, additive and replacing, audit trail has counts only). Runs in CI. Deny-list slot rule added at S2 (see below). Verified at S2.                                           |

Cross-cutting checks added at S2:

- `test/integration/rls-all-tables.test.js`: every table with a `tenant_id`
  column has RLS enabled and forced and at least one policy. Each tenant-owned
  table of migrations 001 to 005 has a row-level isolation test (own rows only,
  no rows without context, no insert for another tenant). A later migration
  that adds a table without RLS fails the catalog test.
- `test/integration/public-no-personal-data.test.js`: no `/api/public/*`
  response or public page, including headers, contains `data-grave`,
  `data-slot`, the graves layer, grave names (including hidden and denied
  graves) or contact field names.
- The test helper `appPool()` sets the role as a connection startup parameter,
  so the first query can no longer run as the table owner.
- Deny list: a denied code without a slot (`II.12.7`) also blocks and hides
  `II.12.7.a` and `II.12.7.b`; a slotted code blocks only that slot. The rule
  is in `src/server/graves/denied.js` and used by the importer and the grave
  service. P9 public search must use `isDenied` from that module.

Accepted and unchanged: arcs in legacy `path` sections are approximated on
"convert to polygon" (the UI says so). `tenants_insert` is `WITH CHECK (true)`;
platform-only tenant creation is enforced in the app (comment added in
`001_init.sql`).

---

## 6. Critical path

P1 → P2 → P4 → P6 → P7 → P9 → P11 → P12 → P12c → P12e → P13.

P3 runs beside P2; P5 and P8 run beside P6/P7; P10 runs beside P11. A delay in
P2 (the SVG contract) delays everything after it, so P2 gets the first review.

## 7. Risk register

| Risk                                                                              | Mitigation                                                                                                                                                 |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SVG contract changes after the editor is built (costly rework).                   | P2 is reviewed by the planner before merge; later phases may not change it without a planner review. Schema has a version attribute (`data-sigma-schema`). |
| Row rules (split pairs, start/end, place ranges) do not match the real graveyard. | Optional attributes (`data-place-from/-to`, count) keep the model open. The survey (open question 2) should happen before P7 merges.                       |
| RLS bypass through the owner role.                                                | `FORCE ROW LEVEL SECURITY` + an integration test per tenant table, run in CI from P1.                                                                      |
| SVG upload used for XSS.                                                          | Strict allowlist sanitiser in P2, publish rejects, public output re-serialised from the parsed doc, CSP, fuzz tests in P11.                                |
| Precision loss at high zoom.                                                      | Coordinates in vector units with 2 decimals; round-trip tests in P2 and P6.                                                                                |
| Parallel lanes conflict.                                                          | Lane-owned directories, reserved migration numbers, additive-only edits to shared files, sync points S1–S4.                                                |

## 8. Decisions and open questions

Decided (2026-12-01):

- Dates are in the Hauta-Prime CSV; the column number is confirmed later, so
  it is adapter config. A date is **optional** in public search.
- Slots are `a` (upper) and `b` (lower). The source notation is mapped by
  adapter config.
- Owner contact data is kept 30 days after the request closes
  (`CONTACT_RETENTION_DAYS=30`).

Open (do not block the start):

1. Hauta-Prime date column numbers and slot notation in the grave code. Set
   in adapter config when known; no code change needed.
2. **Real-graveyard survey** of place and grave codes: is a pair always split
   along the long axis, and how are places numbered across sides `a`/`b`?
   Needed before P7 merges (affects only defaults, not the schema).

## 9. How coding threads use this plan

- One thread per phase (or per lane). The thread reads this file and
  section 3 first, implements only its phase, adds the tests listed, runs the
  local checks, opens a PR titled `P<n>: <name>`, and merges when the local
  checks pass and the acceptance criteria hold. It reports which checks it ran.
- **Verification rule (this project only):** coding threads do not wait for
  CI and are not blocked by red CI. CI must be green only at the S2
  verification gate, where a Sonnet agent makes it green. CI runs on every PR
  for information.
- A thread that finds the plan wrong stops and reports instead of
  improvising a contract change.
- After each merge, update the status table below.

| Phase | Status                                                                                                                                                                        | PR            |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| P1    | done                                                                                                                                                                          | #2            |
| P2    | done                                                                                                                                                                          | #6            |
| P3    | done                                                                                                                                                                          | #5            |
| P4    | done                                                                                                                                                                          | #9            |
| P5    | done                                                                                                                                                                          | #14           |
| P6    | done                                                                                                                                                                          | #13           |
| P7    | done                                                                                                                                                                          | #16           |
| P8    | done                                                                                                                                                                          | #12           |
| P9    | done (#18)                                                                                                                                                                    |               |
| P10   | done (#25)                                                                                                                                                                    | #25           |
| P11   | partly done: P11a (#20), P11b (#22), P11c (#21) merged. Open: keyboard-only search test, feature popup E2E, photo reorder UI, asset reference cache, highlight contrast check | #20, #21, #22 |
| P12   | done: migration 008, TDMRep, ODRL policy, notice in JSON and UI, tenant settings (PR #34)                                                                                     |               |
| P12c  | not started (public MCP server)                                                                                                                                               |               |
| P12d  | not started (missing graves on import)                                                                                                                                        |               |
| P12e  | not started (fi, sv, en)                                                                                                                                                      |               |
| P13   | not started (Docker image, release)                                                                                                                                           |               |
| P14   | not started (demo seed and screenshots)                                                                                                                                       |               |
| P12b  | done: deny-list wildcards (`II.*`, `II.12.*`, `II.12.7.*`), local tests                                                                                                       | this PR       |
