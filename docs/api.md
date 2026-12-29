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
| `GET /:tenant/tdm-policy.json`                                      | The tenant's TDM policy (ODRL, `application/ld+json`). See TDM reservation.                                                                                                               |
| `GET /:tenant/:graveyard/locate/:code`                              | Where a grave code is on the map: the point (`kind: manual` or `estimated`) or the highlighted line. No name. Unknown, hidden or denied codes are a plain 404. `Cache-Control: no-store`. |

Every JSON response below also carries a top-level `notice` object (see
[TDM reservation](#tdm-reservation-text-and-data-mining)).

## TDM reservation (text and data mining)

Every grave-data response says that text and data mining (TDM) is reserved. This
is always on and does not depend on tenant settings; a tenant can change only the
texts and the contact (see [Tenant TDM settings](#tenant-tdm-settings) and
`docs/operations.md`).

- **Headers.** Every response carries `tdm-reservation: 1`. A response on a path
  that names a tenant (`/api/public/:tenant/…`, `/m/:tenant/…`, `/s/:tenant/…`)
  also carries `tdm-policy: <url>`: the tenant's own policy URL when it set one,
  otherwise `…/api/public/:tenant/tdm-policy.json`.
- **Policy.** `GET /api/public/:tenant/tdm-policy.json` returns an ODRL policy
  (`application/ld+json`) with the TDMRep profile, no permission, and the
  prohibition `tdm:mine`. The policy names the tenant as assigner, or the rights
  holder when one is set; the rights holder's address is a `vcard:hasEmail`.
  Unknown tenants answer 404.
- **Well-known.** `GET /.well-known/tdmrep.json` (host root, `Cache-Control:
public, max-age=3600`) is an array in TDMRep form: per tenant, `api/public`,
  `m` and `s` entries with `location`, `tdm-reservation` and `tdm-policy`, then a
  catch-all `{ "location": "<prefix>/*", "tdm-reservation": 1 }` last.
- **Meta tags.** The `/m/` and `/s/` pages and the admin shell carry
  `<meta name="tdm-reservation" content="1">`; `/m/` and `/s/` also carry
  `<meta name="tdm-policy">`.
- **Notice.** `meta`, `graves/search`, `locate` and `features` gain a top-level
  `notice` object: `{ tdm_reservation, tdm_policy, text, request, email }`. `text`
  is the tenant's notice (or the generic one), `request` the sentence on how to
  request grave data (or `null` when the tenant set no contact and no request
  text), and `email` the rights holder's address, when set, so a client can make
  it a mailto link. The search result objects themselves still have exactly four
  keys: `name`, `birth`, `death`, `grave_code`.

## Tenant TDM settings

Edited by a tenant admin, or a platform admin, through the admin API below. A
blank field means the generic default. Texts are plain text: clients must set them
with `textContent`, never as HTML.

| Field                 | Limits                                 | Meaning                                                                                                                                             |
| --------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rights_holder_name`  | up to 200 characters                   | Who holds the rights, for the policy and the request sentence.                                                                                      |
| `rights_holder_email` | an email address, up to 254 characters | Contact for grave-data requests; shown as a mailto link.                                                                                            |
| `tdm_policy_url`      | an `https://` URL, up to 2000          | Own policy page. When set, `tdm-policy` headers point there; the generated policy stays.                                                            |
| `grave_data_notice`   | up to 1000 characters                  | The human-readable notice. Default: "Hautatiedot ovat vain henkilökohtaiseen käyttöön. Kaikenlainen teksti- ja tiedonlouhinta on kielletty."        |
| `grave_data_request`  | up to 1000 characters                  | How to request grave data. `{name}` and `{email}` are filled in. Default: "Hautatietoja voi pyytää: {name} ({email})." when a name or email is set. |

Admin endpoints (all need the admin right on the tenant, or platform admin):

| Method and path             | Returns                                                                                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /t/:tenant/settings`   | `{ settings, ai_mapping, notice }`. `ai_mapping` is `{ available, provider, model, max_run_usd, monthly_usd }` and never holds the key.                                                                             |
| `PATCH /t/:tenant/settings` | Changes any subset of the fields (`null` clears one); `400` names the invalid field. Writes one `tenant.settings_update` audit event naming the changed fields, never their values. Returns `{ settings, notice }`. |
| `GET /t/:tenant/tdm-notice` | `{ notice }` for staff pages (view right): the graves list and the import preview.                                                                                                                                  |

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

| Method and path                                               | Right       | Notes                                                                                                                                              |
| ------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /me`                                                     | any session | Signed-in user and platform admin flag.                                                                                                            |
| `GET /tenants`                                                | platform    |                                                                                                                                                    |
| `POST /tenants`                                               | platform    | Create a tenant.                                                                                                                                   |
| `PATCH /tenants/:tenant`                                      | platform    |                                                                                                                                                    |
| `GET /t/:tenant/graveyards`                                   | `view`      |                                                                                                                                                    |
| `POST /t/:tenant/graveyards`                                  | `admin`     |                                                                                                                                                    |
| `PATCH /t/:tenant/graveyards/:graveyard`                      | `admin`     |                                                                                                                                                    |
| `DELETE /t/:tenant/graveyards/:graveyard`                     | `admin`     |                                                                                                                                                    |
| `GET /t/:tenant/g/:graveyard/grants`                          | `admin`     | Per-graveyard grants.                                                                                                                              |
| `PUT /t/:tenant/g/:graveyard/grants/:sub`                     | `admin`     | Sets the rights for one user.                                                                                                                      |
| `DELETE /t/:tenant/g/:graveyard/grants/:sub`                  | `admin`     |                                                                                                                                                    |
| `GET /t/:tenant/g/:graveyard/map/working`                     | `view`      | Working copy and lock version.                                                                                                                     |
| `PUT /t/:tenant/g/:graveyard/map/working`                     | `map`       | Save the working copy (6 MB limit). Warnings from validation.                                                                                      |
| `GET /t/:tenant/g/:graveyard/map/versions`                    | `view`      | Version list.                                                                                                                                      |
| `GET /t/:tenant/g/:graveyard/map/versions/:no`                | `view`      | One version.                                                                                                                                       |
| `GET /t/:tenant/g/:graveyard/map/diff?from=&to=`              | `view`      | Diff between two versions.                                                                                                                         |
| `POST /t/:tenant/g/:graveyard/map/publish`                    | `map`       | Validates; refuses on any violation.                                                                                                               |
| `POST /t/:tenant/g/:graveyard/map/rollback`                   | `map`       | Copies an older version forward as a new one.                                                                                                      |
| `POST /t/:tenant/g/:graveyard/map/import-legacy`              | `map`       | Legacy SVG upload (multipart `file`). Reports stripped elements.                                                                                   |
| `POST /t/:tenant/g/:graveyard/assets`                         | `map`       | Background or photo upload (multipart `file`). Per-user limit.                                                                                     |
| `GET /t/:tenant/g/:graveyard/assets/:id`                      | `view`      |                                                                                                                                                    |
| `POST /t/:tenant/g/:graveyard/features`                       | `map`       | Create a feature.                                                                                                                                  |
| `PATCH /t/:tenant/g/:graveyard/features/:id`                  | `map`       |                                                                                                                                                    |
| `DELETE /t/:tenant/g/:graveyard/features/:id`                 | `map`       |                                                                                                                                                    |
| `POST /t/:tenant/g/:graveyard/features/:id/photos`            | `map`       | Attach an uploaded photo.                                                                                                                          |
| `PATCH /t/:tenant/g/:graveyard/features/:id/photos/:photoId`  | `map`       | Caption and `sort`.                                                                                                                                |
| `DELETE /t/:tenant/g/:graveyard/features/:id/photos/:photoId` | `map`       |                                                                                                                                                    |
| `GET /t/:tenant/g/:graveyard/graves`                          | `view`      | Staff grave list.                                                                                                                                  |
| `GET /t/:tenant/g/:graveyard/graves/missing-lines`            | `view`      | Grave codes whose line is not on the map.                                                                                                          |
| `PATCH /t/:tenant/g/:graveyard/graves/:id`                    | `graves`    | Hide or edit a grave.                                                                                                                              |
| `GET /t/:tenant/g/:graveyard/locate/:code`                    | `view`      | Staff locate: includes hidden state.                                                                                                               |
| `POST /t/:tenant/g/:graveyard/imports`                        | `import`    | Dry run (multipart `file`). Returns counts and examples.                                                                                           |
| `GET /t/:tenant/g/:graveyard/imports/:id`                     | `import`    | Run status and counts.                                                                                                                             |
| `POST /t/:tenant/g/:graveyard/imports/:id/commit`             | `import`    | Commits a dry run. 409 `missing_undecided` while a missing grave has no decision; 409 `graves_changed` if the graveyard changed since the dry run. |
| `POST /t/:tenant/g/:graveyard/imports/:id/discard`            | `import`    | Drops a dry run and its rows.                                                                                                                      |
| `GET /t/:tenant/g/:graveyard/imports/:id/missing`             | `import`    | Missing graves of a dry run (50 per page). `?filter=undecided\|all`, `?cursor=`. Returns `{ items, next_cursor }`.                                 |
| `POST /t/:tenant/g/:graveyard/imports/:id/missing/decisions`  | `import`    | Sets `keep`, `hide` or `remove` per grave: `{ decisions: [{ grave_id, decision }] }` (max 1000) or `{ all: true, decision, filter? }`.             |
| `GET /t/:tenant/g/:graveyard/import-config/:adapter`          | `admin`     | Stored or default adapter config.                                                                                                                  |
| `PUT /t/:tenant/g/:graveyard/import-config/:adapter`          | `admin`     | Save the adapter config, checked by the adapter's schema (20 kB limit).                                                                            |
| `GET /t/:tenant/g/:graveyard/denied-codes`                    | `graves`    | Deny list.                                                                                                                                         |
| `POST /t/:tenant/g/:graveyard/denied-codes`                   | `graves`    | Add a code.                                                                                                                                        |
| `DELETE /t/:tenant/g/:graveyard/denied-codes/:code`           | `graves`    |                                                                                                                                                    |

### Deny list

A deny entry is a grave code or a wildcard. Entries are normalised before they
are stored, so `II.12.7.*` is stored as `II.12.7` and duplicates are refused.

| Entry       | Covers                                      |
| ----------- | ------------------------------------------- |
| `II.12.7.a` | that depth only                             |
| `II.12.7`   | the place and both of its depths (`a`, `b`) |
| `II.12.7.*` | the same as `II.12.7`                       |
| `II.12.*`   | every grave on line 12 of section II        |
| `II.*`      | every grave in section II                   |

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

## AI grave mapping

Base path `/api/admin/t/:tenant/g/:graveyard/ai-mapping`. Every route needs the
`map` right. `403` when the parish switch is off, `503` when the server has no key.
Details and limits are in [AI grave mapping](ai-mapping.md).

| Route                                                                                                 | Returns                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`                                                                                                 | `{ available, enabled, provider, model, max_run_usd, monthly_usd, month_spent_usd, active_run_id }`                                                                  |
| `POST /estimate` body `{ source: { kind: 'tileset' \| 'asset', id }, rect: { x, y, width, height } }` | `{ crops, estimated_usd, highest_usd, max_run_usd, month_left_usd, allowed, reason }`. `reason`: `null`, `run_limit`, `month_limit`, `too_many_crops`.               |
| `POST /runs` same body plus `confirmed_usd`                                                           | `201 { run }`. `422` with `details.reason` when a limit refuses it; `409` when the estimate changed or a run is active.                                              |
| `GET /runs/:id`                                                                                       | `{ run: { id, status, crops_total, crops_done, estimated_usd, cost_usd, error_code, source, rect, suggestions, created_at } }`. `404` across graveyards and tenants. |
| `POST /runs/:id/cancel`                                                                               | `{ run }` with status `cancelled`. `409` when the run is not running.                                                                                                |
| `GET /runs/:id/decisions`                                                                             | `{ decisions: { [suggestionId]: 'accepted' \| 'rejected' } }`. Undecided ids are absent. `404` across graveyards and tenants.                                        |
| `PUT /runs/:id/decisions` body `{ decisions: { [suggestionId]: 'accepted' \| 'rejected' \| null } }`  | `{ decisions }` after the change; `null` clears one. `400` for an unknown id or value, `409` while the run is running.                                               |

Suggestions: `{ id, corners: [[x, y], [x, y], [x, y], [x, y]], angle_deg, graves, label, number_low, number_high, first_grave, certainty, cut_off }`, in pixels of the background image. The corners run around the row (either way, any start); `angle_deg` is the tilt of its long sides.

## Operations

| Path           | Auth                   | Returns                                                     |
| -------------- | ---------------------- | ----------------------------------------------------------- |
| `GET /healthz` | none                   | `{ "status": "ok" }`, or `503 { "status": "unavailable" }`. |
| `GET /metrics` | `METRICS_BEARER_TOKEN` | Prometheus text. 404 in production when the token is unset. |

## Public MCP server (P12c)

`POST /mcp` (Streamable HTTP), the OAuth endpoints `/oauth/authorize`,
`/oauth/token`, `/oauth/revoke`, `/oauth/register`, and the discovery documents
are described in `docs/mcp.md`. Tenant settings `mcp_enabled` and
`public_base_url` are part of `PATCH /api/admin/t/:tenant/settings`.
