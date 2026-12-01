# Sigma (simple-graveyard-mapper)

Sigma lets staff trace a graveyard's raster plan into an SVG map, publish versioned maps,
and lets the public find a deceased person's grave line on an embeddable map.

The build order and contracts live in [docs/implementation-plan.md](docs/implementation-plan.md).
This README covers the skeleton delivered in P1: layout, configuration, database with
row-level security, health and metrics endpoints, and CI.

## Requirements

- Node.js 24 (see `.nvmrc`)
- PostgreSQL 16 (the dev compose file provides one)
- Docker, optional, for the dev database and image builds

## Development setup

```bash
npm ci
cp .env.example .env          # adjust if needed
docker compose up -d          # dev Postgres on port 5433 (optional if you have your own)
npm run db:migrate            # applies migrations/ in order, safe to repeat
npm run tenant:create -- --slug example --name "Example tenant"
npm run graveyard:create -- --tenant example --slug north --name "North"
npm run dev                   # http://localhost:3000/healthz
```

## Scripts

| Script                     | What it does                                                                  |
| -------------------------- | ----------------------------------------------------------------------------- |
| `npm run dev`              | Starts the server with reload, reading `.env` if present                      |
| `npm start`                | Starts the server without reload                                              |
| `npm run build`            | Builds the three frontend entries (admin, public, embed) into `dist/`         |
| `npm run lint`             | ESLint (flat config)                                                          |
| `npm run format`           | Prettier check (`format:write` to fix)                                        |
| `npm test`                 | Unit tests (`node:test`, no database needed)                                  |
| `npm run test:integration` | Integration tests against `DATABASE_URL` (migrates first)                     |
| `npm run db:migrate`       | Applies pending SQL migrations                                                |
| `npm run tenant:create`    | Creates a tenant (`--slug`, `--name`)                                         |
| `npm run graveyard:create` | Creates a graveyard under a tenant (`--tenant`, `--slug`, `--name`, `--sort`) |

## Configuration

All variables are listed in `.env.example`. `src/server/config.js` validates them at start-up
and reports every problem at once. In production it refuses to start when a required value is
missing, and it refuses `AUTH_MODE=dev`.

## Endpoints (P1)

- `GET /healthz`: 200 `{"status":"ok"}` when the database answers, otherwise 503.
- `GET /metrics`: Prometheus text format. Requires `Authorization: Bearer <METRICS_BEARER_TOKEN>`.
  Returns 404 in production when the token is not configured.

Errors are JSON: `{ "error": "..." }`.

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

## Container image

```bash
docker build -t sigma .
docker run --rm -p 3000:3000 --env-file .env sigma
```

The image runs as a non-root user and checks `/healthz`. Migrations are a separate step:
run `node src/server/db/migrate.js` with the production environment before starting new code.

Images are published to GHCR by `.github/workflows/publish-image.yml` on pushes to `main`,
on `v*` tags, and on manual dispatch.
