# Architecture

Sigma traces a graveyard plan into a versioned SVG map, publishes it, and lets
the public find a grave on that map. This document describes the parts, how a
request flows through them, and where the data lives. The build order and the
contracts are in [implementation-plan.md](implementation-plan.md); the SVG
format is in [svg-schema.md](svg-schema.md).

## Components

```
            +-------------------+        +------------------+
 browser -> | Express app       |  SQL   | PostgreSQL 16    |
 (admin,    |  /admin/  (SPA)   |------->|  RLS per tenant  |
  public,   |  /m/ /s/ (shells)|        +------------------+
  embed)    |  /api/admin       |
            |  /api/public      |  S3 API +------------------+
            |  /auth/*          |-------->| bucket or local  |
            |  /healthz /metrics|         | directory (assets)|
            +-------------------+         +------------------+
```

- **Express app** (`src/server/app.js`, built by `buildApp`). One process,
  stateless apart from in-memory rate-limit buckets and the local-login lockout
  counter. Several instances are possible; each keeps its own counters.
- **Browser bundles** (`src/web/`, built by Vite into `dist/`): `admin` (the
  editor, staff pages and the import UI), `public` (viewer and search), and
  `embed` (an IIFE script that renders the public map inside another site).
  Plain ES modules and SVG, no UI framework.
- **Shared core** (`src/shared/`): the SVG model (parse, sanitise, validate,
  index, estimate positions, serialise), grave-code parsing and the Hauta-Prime
  CSV rules. The same code runs on the server and in the browser, so the admin
  preview and the server agree.
- **PostgreSQL 16** holds all state: tenants, graveyards, working copies,
  published versions, derived indexes, grave records, sessions, grants and the
  audit log.
- **Storage** holds uploaded binary assets (background images, photos). Either a
  local directory (`STORAGE_DRIVER=local`) or an S3-compatible bucket
  (`STORAGE_DRIVER=s3`). Buckets are private; the app serves files through its
  own routes.

## Request flow

1. **Public read.** `GET /m/<tenant>/<graveyard>` returns the HTML shell with
   same-origin asset links. The `public` bundle then calls
   `/api/public/<tenant>/<graveyard>/map` (latest published version only) and
   `/graves/search` or `/locate/:code`. Public routes are CORS-restricted to
   `CORS_ORIGINS`, rate-limited per IP, and never return the working copy,
   hidden graves, denied codes or any personal data beyond a grave's name and
   dates.
2. **Admin.** `/admin/` serves the single-page app. Its API calls go to
   `/api/admin/...`. Every request carries the session cookie; every
   tenant-scoped route checks a _right_ for the graveyard in the URL before it
   touches data (see the rights table in the implementation plan, section 2).
3. **Login.** `AUTH_MODE` selects OpenID Connect (`oidc`), the break-glass local
   admin (`local`), both, or fixed dev users (`dev`, refused in production). A
   successful login creates a server-side session row; the cookie holds a random
   id, signed with `SESSION_SECRET`, and only its hash is stored.
4. **Write.** Map edits go to the _working copy_ (`map_working_copies`). Publish
   validates the SVG, writes a new `map_versions` row, and rebuilds the derived
   index in the same transaction (`publicationService`). Rollback copies an
   older version forward as a new version, so history is never rewritten.

## Tenancy and row-level security

Every tenant-owned table has `tenant_id`; graveyard-owned tables also have
`graveyard_id`. Each of these tables has `ENABLE` and `FORCE ROW LEVEL SECURITY`
with the policy `tenant_id = current_setting('app.tenant_id')::uuid`.

The application sets the tenant with `SET LOCAL` inside a transaction per request
(`withTenant` in `src/server/db/withTenant.js`). A query that forgets its
`WHERE tenant_id = ...` therefore returns nothing instead of another tenant's
rows. Only `tenants` and `graveyards` (public slugs and names) are readable
without a tenant context, through the `SECURITY DEFINER` function
`resolve_graveyard(tenant_slug, graveyard_slug)`.

`test/integration/rls-all-tables.test.js` seeds every tenant table and checks that
a second tenant sees none of them. Add new tables to its `SEEDS` list.

## SVG as the source of truth

The published SVG is the map. The rows in `idx_sections`, `idx_lines`,
`idx_grave_points` and `idx_features` are a **derived index**, rebuilt from the
SVG on every publish and never edited directly. This keeps a rollback exact: the
old SVG brings back its geometry, its background alignment and its line
definitions together.

Grave records (name, dates, code, status) are the one exception. They come from
imports and live in `graves`, keyed by grave code, because they change without
a map change.

## Data that is personal

- Grave rows hold name, birth and death date (or year), code and status.
- Owner contact data (hide requests and error reports, from P10) is never
  returned by a public endpoint, never written to `audit_events`, and is cleared
  `CONTACT_RETENTION_DAYS` after the request is closed.
- Audit payloads are scrubbed (`src/server/audit/scrub.js`) and carry counts,
  not names.
- Import rows exist only between a dry run and its commit or discard.

## Failure and limits

- Request bodies: JSON 100 kB, the map save route 6 MB, uploads by multipart
  file limits per route. Server timeouts: 20 s for headers, 60 s per request.
- Rate limits: `/api/public/*` 120 requests per minute per IP; sign-in routes
  30 per minute per IP plus a lockout after five failed local logins; uploads
  20 per minute per signed-in user.
- Errors: validation errors are returned as 4xx with a message. Server errors
  return `Internal server error` in production; the stack goes to the log only.
