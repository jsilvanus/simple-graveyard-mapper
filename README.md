# Sigma (simple-graveyard-mapper)

Sigma lets staff trace a graveyard's raster plan into an SVG map, publish versioned maps,
and lets the public find a deceased person's grave line on an embeddable map.

The build order and contracts live in [docs/implementation-plan.md](docs/implementation-plan.md).

## Terms of use (Käyttöehdot)

The data on a Sigma map is for personal use only. Text and data mining of grave
data is reserved and forbidden. The reservation is machine-readable (W3C TDMRep,
`/.well-known/tdmrep.json`, `tdm-reservation` headers) and shown to people next to
the data. Grave data is available on request from the rights holder, whose name and
contact each tenant sets in its settings. See `docs/operations.md`, "TDM reservation".

## Documentation

- [Architecture](docs/architecture.md): components, request flow, tenancy and row-level security, SVG as source of truth
- [SVG map schema](docs/svg-schema.md): the allowed SVG, layers, line rows, validator rules, grave codes
- [Operations](docs/operations.md): environment variables, migrations, backups, metrics, path prefix
- [Import adapters](docs/import-adapters.md): the adapter interface, config, how to add one
- [API reference](docs/api.md): pages, public API, auth, admin API
- [Public MCP server (AI search)](docs/mcp.md): how AI assistants connect via `/mcp` after enabling `mcp_enabled` in settings, OAuth flow, tools, and code map
- [Languages](docs/i18n.md): Finnish (default), Swedish and English; how to add a key and how the language is chosen

## Requirements

- Node.js 24 (see `.nvmrc`)
- PostgreSQL 16

## Development setup

```bash
npm ci
cp .env.example .env          # adjust if needed
# Start a PostgreSQL 16 instance on port 5433 (or point DATABASE_URL at your own)
npm run db:migrate            # applies migrations/ in order, safe to repeat
npm run tenant:create -- --slug example --name "Example tenant"
npm run graveyard:create -- --tenant example --slug north --name "North"
npm run dev                   # http://localhost:3000/healthz
```

## Scripts

| Script                     | What it does                                                                       |
| -------------------------- | ---------------------------------------------------------------------------------- |
| `npm run dev`              | Starts the server with reload, reading `.env` if present                           |
| `npm start`                | Starts the server without reload                                                   |
| `npm run build`            | Builds the four frontend entries (`home`, `admin`, `public`, `embed`) into `dist/` |
| `npm run test:e2e`         | Playwright end-to-end tests (starts the app; needs Chromium, see CI)               |
| `npm run lint`             | ESLint (flat config)                                                               |
| `npm run format`           | Prettier check (`format:write` to fix)                                             |
| `npm test`                 | Unit tests (`node:test`, no database needed)                                       |
| `npm run test:integration` | Integration tests against `DATABASE_URL` (migrates first)                          |
| `npm run test:local`       | Unit, then integration, then E2E, one after another (never in parallel)            |
| `npm run db:migrate`       | Applies pending SQL migrations                                                     |
| `npm run tenant:create`    | Creates a tenant (`--slug`, `--name`)                                              |
| `npm run graveyard:create` | Creates a graveyard under a tenant (`--tenant`, `--slug`, `--name`, `--sort`)      |
| `npm run job:retention`    | Clears expired contact data from closed requests, plus expired OAuth/session rows  |
| `npm run demo:seed`        | Seeds the invented demo tenant (`--fresh` to reset; refused in production)         |
| `npm run demo:screenshots` | Captures demo screenshots via `scripts/refresh-demo-screenshots.sh`                |

## Configuration

Most variables are listed in `.env.example` (plus `MCP_OAUTH_ISSUER`; see
[docs/operations.md](docs/operations.md) and [docs/mcp.md](docs/mcp.md)). `src/server/config.js`
validates them at start-up and reports every problem at once. In production it refuses to start
when a required value is missing, and it refuses `AUTH_MODE=dev`.

## Health and metrics endpoints

- `GET /healthz`: 200 `{"status":"ok"}` when the database answers, otherwise 503 `{"status":"unavailable"}`.
- `GET /metrics`: Prometheus text format. Requires `Authorization: Bearer <METRICS_BEARER_TOKEN>`
  when `METRICS_BEARER_TOKEN` is configured; returns 404 in production when unset (open in
  non-production environments when unset).

Errors are JSON: `{ "error": "..." }`.

## Public map API, pages and embed

Public, read-only routes under `/api/public` serve only the latest published version of a map.
Working copies are never served.

- `GET /`: the public root search page.
- `GET /api/public/catalog`: tenants and graveyards with a published map.
- `GET /api/public/:tenant`: graveyards with a published map.
- `GET /api/public/:tenant/:graveyard/meta`: name, version, layers and background placement.
- `GET /api/public/:tenant/:graveyard/map?layers=a,b&background=1`: SVG with the requested layers.
  Graves are never included. Responses carry an ETag and `Cache-Control: public, max-age=60`
  (or `private, no-store` when the tenant public gate is enabled).
- Additional public endpoints (`/assets/:id`, `/features/:id`, `/graves/search`, `/locate/:code`,
  `/:tenant/tdm-policy.json`, `POST /:tenant/gate`, and public requests) are documented in
  [docs/api.md](docs/api.md).
- `GET /m/:tenant/:graveyard` (or `GET /m/:graveyard` on a tenant's custom `public_base_url` host):
  the public page (pan, zoom, layers, sections, `?section=II&line=12`).
- `GET /s/:tenant/:graveyard`: standalone public page with name search above the map.
- `GET /embed/v1.js` (immutable) and `GET /embed.js` (latest, 5-minute cache): the embed widget.

Embed on another site:

```html
<div data-sigma-map="parish/main" data-sigma-height="480" data-sigma-layers="sections,lines"></div>
<script src="https://maps.example.org/embed/v1.js"></script>
```

The widget draws the map in a Shadow DOM. Its options are `data-sigma-map` (required),
`data-sigma-layers`, `data-sigma-height` and `data-sigma-search`.

CORS applies to `/api/public` only, and only to the exact origins in `CORS_ORIGINS`
(comma-separated, for example `https://www.example.org`). Admin routes never send CORS headers.
The public API allows 120 requests per minute per client IP.

## Authentication and admin API

`AUTH_MODE` selects the sign-in method. Sessions are server-side rows in `sessions`. The cookie
`sigma_sid` holds a random id signed with `SESSION_SECRET`, and only its SHA-256 is stored. The
cookie is `HttpOnly`, `SameSite=Lax`, `Secure` in production, and its path comes from `BASE_URL`.
Sessions expire after 8 hours idle and 24 hours absolute.

- `oidc` or `both`: `GET /auth/login` and `GET /auth/callback` (authorization code, PKCE, state and
  nonce). `POST /auth/logout` ends the session and redirects to the issuer's end-session endpoint
  when it has one.
- `local` or `both`: `POST /auth/local` with `{"password"}`, checked against `ADMIN_PASSWORD` in
  constant time. Five failures lock an address for 15 minutes. This login is platform admin only.
- `dev`: `GET /auth/dev?user=<id>` signs in a user from `test/fixtures/auth/dev-users.json`.
  Refused in production.

Rights come from tenant-wide groups `<OIDC_GROUP_PREFIX><tenant>/sigma-<right>` (for example
`parish/example/sigma-map`) or per-graveyard groups
`<OIDC_GROUP_PREFIX><tenant>/sigma-<graveyard>:<right>`, with rights `view`, `map`, `import`,
`graves`, `requests` and `admin`. Group rights apply to every graveyard of the tenant (or the
named graveyard for colon-scoped groups). `graveyard_grants` adds rights for one graveyard.
`admin` implies all rights. Group rights are read at sign-in, so a change takes effect at the next
sign-in.

Admin API (`/api/admin`, signed-in users only):

| Route                                                  | Needs                                                                 |
| ------------------------------------------------------ | --------------------------------------------------------------------- |
| `GET /me`                                              | any signed-in user; lists the tenants and graveyards the user can see |
| `GET/POST /tenants`, `PATCH /tenants/:tenant`          | platform admin                                                        |
| `GET /t/:tenant/graveyards`                            | tenant `view` (group rights)                                          |
| `POST/PATCH/DELETE /t/:tenant/graveyards[/:graveyard]` | tenant `admin` (group rights)                                         |
| `GET/PUT/DELETE /t/:tenant/g/:graveyard/grants[/:sub]` | `admin` on that graveyard (group or grant)                            |

See [docs/api.md](docs/api.md) for the full admin API (maps, versions, assets, features, graves,
imports, hide/error requests, TDM settings, public gate, and MCP grants).

Every mutation writes exactly one row to `audit_events` in the same transaction. Contact fields
(`contact_email`, `contact_phone`, `email`, `phone`) are removed from audit payloads at any depth.
State-changing requests must send an `Origin` (or `Referer`) header matching `BASE_URL`.

## Tenancy and row-level security

Every tenant-owned table has `tenant_id`. Row-level security is enabled and forced on each of
them, with a policy on `app.tenant_id`. The app sets that value per transaction with
`withTenant(pool, tenantId, fn)`. Queries without a tenant context see no rows.

Public lookups go through `resolve_graveyard(tenant_slug, graveyard_slug)`, a `SECURITY DEFINER`
function that returns only public identifiers and names.

The app must connect as a role that is **not** the table owner and is **not** a superuser,
otherwise RLS does not apply.

## Integration tests

Integration tests need a PostgreSQL database that the test user owns, and a group role that the
tests switch to so RLS applies. Create the group role once as a superuser:

```sql
CREATE ROLE sigma_rls_test NOLOGIN;
GRANT sigma_rls_test TO sigma;   -- the user in DATABASE_URL
```

Then run:

```bash
DATABASE_URL=postgres://sigma:sigma_dev_password@localhost:5433/sigma_dev npm run test:integration
```

Use one database per suite: a separate one for integration (for example `sigma_test`) and one for
E2E (`sigma_e2e`, the default in `e2e/helpers/env.js`). Do not run integration and E2E at the same
time against the same database: the tests share its rows and fail intermittently. Run
`npm run test:local` to run all suites in sequence.

## Container and CI

- **Docker (`Dockerfile`, `docker-entrypoint.sh`)**: multi-stage `node:24-alpine` image that builds
  the frontend bundles, listens on port `3000`, defaults `STORAGE_DRIVER=local` and
  `STORAGE_LOCAL_DIR=/app/data/assets` (`VOLUME ["/app/data"]`), runs `node src/server/db/migrate.js`
  on start-up before `node src/server/index.js`, and defines a `HEALTHCHECK` against `/healthz`.
- **CI (`.github/workflows/ci.yml`)**: runs on pull requests and pushes to `main` with
  PostgreSQL 16 service containers (`lint`, `format`, `test`, `build`, `test:integration`,
  `test:e2e`, and `docker build`).
- **Image publish (`.github/workflows/publish-image.yml`)**: pushes the container image to
  `ghcr.io/<github.repository>` on pushes to `main`, `v*` tags, or manual dispatch.

## License

Licensed under the European Union Public Licence v. 1.2 (EUPL-1.2), see [LICENSE](LICENSE).
New dependencies must have a licence compatible with EUPL-1.2 (for example MIT, ISC, BSD,
Apache-2.0 or MPL-2.0). Note that this licence covers the code only; grave data served by the
application is governed by each tenant's terms (see the TDM reservation notices).
