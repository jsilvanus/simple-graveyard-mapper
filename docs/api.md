# API reference

Sigma has four HTTP surfaces. Paths below are relative to the app's
`BASE_URL`. Every request and response is JSON unless the route serves a page,
an asset or a file.

Errors use one shape: `{ "error": "<message>" }`, with a 4xx or 5xx status. A
validation error may add `"details"`. Server errors show `Internal server error`
in production.

The public routes here are the contract for the embed and for other sites. The
admin routes are for the staff bundle. For the exact request and response
fields, read the route file named in each section; the tests in
`test/integration/` and `test/unit/` exercise them.

## Pages

| Path                        | Response                                                   |
| --------------------------- | ---------------------------------------------------------- |
| `GET /admin/`               | Admin single-page app. `no-store`. Framing is not allowed. |
| `GET /m/:tenant/:graveyard` | Public map page (HTML shell). Framable from any origin.    |
| `GET /s/:tenant/:graveyard` | Public map page with search above the map.                 |
| `GET /assets/<file>`        | Built bundles, hashed names, long immutable cache.         |
| `GET /embed/v1.js`          | Embed script (IIFE).                                       |

Every HTML response carries a Content-Security-Policy with no `'unsafe-inline'`.
Admin pages set `frame-ancestors 'none'`; public pages set `frame-ancestors *`.

## Public API

Mounted at `/api/public`. Read-only, unauthenticated, CORS-restricted to
`CORS_ORIGINS`, 120 requests per minute per IP. Only the latest published version
is served. Working copies, hidden graves, denied codes and personal data are never
returned.

| Method and path                                                     | Returns                                                                                                                                                                                   |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /:tenant`                                                      | `{ tenant: { slug, name }, graveyards: [{ slug, name }] }`. Only graveyards with a publish.                                                                                               |
| `GET /:tenant/:graveyard/meta`                                      | Name, layer list (`kind`, `name`, `visible_default`), background placement and size, and the version number. `ETag` and `Cache-Control: public, max-age=300`.                             |
| `GET /:tenant/:graveyard/map`                                       | The published SVG as `image/svg+xml`, without staff-only layers. `ETag` from the version number.                                                                                          |
| `GET /:tenant/:graveyard/assets/:id`                                | A background image or photo, with its cache headers.                                                                                                                                      |
| `GET /:tenant/:graveyard/features/:id`                              | A public feature (name, description, link, photos). Temporary features outside their dates answer 404.                                                                                    |
| `GET /:tenant/:graveyard/graves/search?name=&birth=&death=&cursor=` | `{ results: [{ name, birth, death, grave_code }], next_cursor }`. Twenty per page. Names are returned here by design. `Cache-Control: no-store`.                                          |
| `GET /:tenant/:graveyard/locate/:code`                              | Where a grave code is on the map: the point (`kind: manual` or `estimated`) or the highlighted line. No name. Unknown, hidden or denied codes are a plain 404. `Cache-Control: no-store`. |

## Auth

| Method and path       | Purpose                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /auth/login`     | Starts OIDC sign-in (`oidc`, `both`). Rate limited.                                                                                  |
| `GET /auth/callback`  | OIDC callback. Rate limited.                                                                                                         |
| `POST /auth/local`    | Break-glass password sign-in (`local`, `both`). Same-origin only, rate limited, locks an IP after 5 failures. Body `{ "password" }`. |
| `GET /auth/dev?user=` | Test users (`dev` only).                                                                                                             |
| `POST /auth/logout`   | Ends the session. Same-origin only.                                                                                                  |

## Admin API

Mounted at `/api/admin`. Requires a session. Each route checks a right for the
graveyard in its path; a missing right answers `403`. Write routes require a
same-origin request. Upload routes are rate limited per user.

| Right      | Covers                                                                             |
| ---------- | ---------------------------------------------------------------------------------- |
| `view`     | Read the working copy, versions, grave lists, staff map views.                     |
| `map`      | Edit the working copy, publish, roll back, upload background and photos, features. |
| `import`   | Dry runs and commits of grave imports.                                             |
| `graves`   | Grave records, hiding, the deny list.                                              |
| `requests` | Hide requests and error reports (P10).                                             |
| `admin`    | Graveyards, grants, import configuration.                                          |

Platform admin routes (`/tenants`) need the platform admin role.

| Method and path                                               | Right       | Notes                                                                   |
| ------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------- |
| `GET /me`                                                     | any session | Signed-in user and platform admin flag.                                 |
| `GET /tenants`                                                | platform    |                                                                         |
| `POST /tenants`                                               | platform    | Create a tenant.                                                        |
| `PATCH /tenants/:tenant`                                      | platform    |                                                                         |
| `GET /t/:tenant/graveyards`                                   | `view`      |                                                                         |
| `POST /t/:tenant/graveyards`                                  | `admin`     |                                                                         |
| `PATCH /t/:tenant/graveyards/:graveyard`                      | `admin`     |                                                                         |
| `DELETE /t/:tenant/graveyards/:graveyard`                     | `admin`     |                                                                         |
| `GET /t/:tenant/g/:graveyard/grants`                          | `admin`     | Per-graveyard grants.                                                   |
| `PUT /t/:tenant/g/:graveyard/grants/:sub`                     | `admin`     | Sets the rights for one user.                                           |
| `DELETE /t/:tenant/g/:graveyard/grants/:sub`                  | `admin`     |                                                                         |
| `GET /t/:tenant/g/:graveyard/map/working`                     | `view`      | Working copy and lock version.                                          |
| `PUT /t/:tenant/g/:graveyard/map/working`                     | `map`       | Save the working copy (6 MB limit). Warnings from validation.           |
| `GET /t/:tenant/g/:graveyard/map/versions`                    | `view`      | Version list.                                                           |
| `GET /t/:tenant/g/:graveyard/map/versions/:no`                | `view`      | One version.                                                            |
| `GET /t/:tenant/g/:graveyard/map/diff?from=&to=`              | `view`      | Diff between two versions.                                              |
| `POST /t/:tenant/g/:graveyard/map/publish`                    | `map`       | Validates; refuses on any violation.                                    |
| `POST /t/:tenant/g/:graveyard/map/rollback`                   | `map`       | Copies an older version forward as a new one.                           |
| `POST /t/:tenant/g/:graveyard/map/import-legacy`              | `map`       | Legacy SVG upload (multipart `file`). Reports stripped elements.        |
| `POST /t/:tenant/g/:graveyard/assets`                         | `map`       | Background or photo upload (multipart `file`). Per-user limit.          |
| `GET /t/:tenant/g/:graveyard/assets/:id`                      | `view`      |                                                                         |
| `POST /t/:tenant/g/:graveyard/features`                       | `map`       | Create a feature.                                                       |
| `PATCH /t/:tenant/g/:graveyard/features/:id`                  | `map`       |                                                                         |
| `DELETE /t/:tenant/g/:graveyard/features/:id`                 | `map`       |                                                                         |
| `POST /t/:tenant/g/:graveyard/features/:id/photos`            | `map`       | Attach an uploaded photo.                                               |
| `PATCH /t/:tenant/g/:graveyard/features/:id/photos/:photoId`  | `map`       | Caption and `sort`.                                                     |
| `DELETE /t/:tenant/g/:graveyard/features/:id/photos/:photoId` | `map`       |                                                                         |
| `GET /t/:tenant/g/:graveyard/graves`                          | `view`      | Staff grave list.                                                       |
| `GET /t/:tenant/g/:graveyard/graves/missing-lines`            | `view`      | Grave codes whose line is not on the map.                               |
| `PATCH /t/:tenant/g/:graveyard/graves/:id`                    | `graves`    | Hide or edit a grave.                                                   |
| `GET /t/:tenant/g/:graveyard/locate/:code`                    | `view`      | Staff locate: includes hidden state.                                    |
| `POST /t/:tenant/g/:graveyard/imports`                        | `import`    | Dry run (multipart `file`). Returns counts and examples.                |
| `GET /t/:tenant/g/:graveyard/imports/:id`                     | `import`    | Run status and counts.                                                  |
| `POST /t/:tenant/g/:graveyard/imports/:id/commit`             | `import`    | Commits a dry run.                                                      |
| `POST /t/:tenant/g/:graveyard/imports/:id/discard`            | `import`    | Drops a dry run and its rows.                                           |
| `GET /t/:tenant/g/:graveyard/import-config/:adapter`          | `admin`     | Stored or default adapter config.                                       |
| `PUT /t/:tenant/g/:graveyard/import-config/:adapter`          | `admin`     | Save the adapter config, checked by the adapter's schema (20 kB limit). |
| `GET /t/:tenant/g/:graveyard/denied-codes`                    | `graves`    | Deny list.                                                              |
| `POST /t/:tenant/g/:graveyard/denied-codes`                   | `graves`    | Add a code.                                                             |
| `DELETE /t/:tenant/g/:graveyard/denied-codes/:code`           | `graves`    |                                                                         |

### Deny list

A deny entry is a grave code or a wildcard. Entries are normalised before they
are stored, so `II.12.7.*` is stored as `II.12.7` and duplicates are refused.

| Entry       | Covers                                     |
| ----------- | ------------------------------------------ |
| `II.12.7.a` | that slot only                             |
| `II.12.7`   | the place and both of its slots (`a`, `b`) |
| `II.12.7.*` | the same as `II.12.7`                      |
| `II.12.*`   | every grave on line 12 of section II       |
| `II.*`      | every grave in section II                  |

`*` is allowed only as the last segment, after at least the section. `*`, `*.12.*`,
`II.1*`, `II.*.7` and `II.12.7.a.*` are refused with `400`.

- `POST` adds an entry and hides the active graves it covers in the same
  transaction. The response is `201` with `hidden` (the number of graves hidden).
  A duplicate is `409`.
- `GET ?with_counts=1` adds `covered_count` to each entry: how many graves its
  pattern covers, of any status.
- `DELETE` removes an entry. It does not unhide graves: hidden status stays a
  staff decision.
- Public search and locate exclude graves covered by any entry. Import counts
  covered rows as `denied`.

## Operations

| Path           | Auth                   | Returns                                                     |
| -------------- | ---------------------- | ----------------------------------------------------------- |
| `GET /healthz` | none                   | `{ "status": "ok" }`, or `503 { "status": "unavailable" }`. |
| `GET /metrics` | `METRICS_BEARER_TOKEN` | Prometheus text. 404 in production when the token is unset. |
