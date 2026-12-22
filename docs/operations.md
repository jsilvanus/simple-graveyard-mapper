# Operations

This document covers what an operator needs to run Sigma: the environment
variables, migrations, backups, metrics and health, and running behind a path
prefix. The environment variables are read in `src/server/config.js`, which
validates them all at start-up and reports every problem at once. `.env.example`
lists the same names; keep the two in sync when a variable changes.

## State

Sigma keeps state in exactly two places:

1. **PostgreSQL 16.** Everything: tenants, graveyards, working copies, published
   versions, grave records, sessions, grants, audit events, import runs.
2. **The asset bucket** (or `STORAGE_LOCAL_DIR`). Background images and photos.
   Their metadata (sha256, size, mime) is in the database, so the bucket can be
   checked against it.

Nothing else is persistent. The in-memory rate-limit buckets and the local-login
lockout counter reset on restart; that is accepted.

## Environment variables

### Core

| Variable           | Required          | Default                 | Notes                                                                                                                             |
| ------------------ | ----------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`         | no                | `development`           | `development`, `test` or `production`. Production enables fail-fast checks, secure cookies, HSTS and hides server-error messages. |
| `PORT`             | no                | `3000`                  | Listen port, 1 to 65535.                                                                                                          |
| `BASE_URL`         | yes in production | `http://localhost:3000` | Public URL, without a trailing slash. Used for links, asset URLs and the cookie path.                                             |
| `LOG_LEVEL`        | no                | `info`                  | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`.                                                                   |
| `TRUST_PROXY_HOPS` | no                | `0`                     | Reverse proxies in front of the app. Sets which client address the rate limits use. Leave `0` when the app is reached directly.   |

### Database

| Variable       | Required                                 | Default     | Notes                                      |
| -------------- | ---------------------------------------- | ----------- | ------------------------------------------ |
| `DATABASE_URL` | one of this or `DB_USER` + `DB_PASSWORD` | none        | `postgres://user:password@host:port/name`. |
| `DB_HOST`      | no                                       | `localhost` | Used with `DB_USER` and `DB_PASSWORD`.     |
| `DB_PORT`      | no                                       | `5432`      |                                            |
| `DB_USER`      | with `DB_PASSWORD`                       | none        |                                            |
| `DB_PASSWORD`  | with `DB_USER`                           | none        |                                            |
| `DB_NAME`      | no                                       | `sigma`     |                                            |

The application role must not own the tables or bypass row-level security
(`BYPASSRLS`). Migrations run as the owner role.

### Sessions and authentication

| Variable                    | Required               | Default                  | Notes                                                                                                                  |
| --------------------------- | ---------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `SESSION_SECRET`            | yes in production      | development value        | At least 32 characters in production. Signs the session and login-transaction cookies. Rotating it signs everyone out. |
| `AUTH_MODE`                 | yes in production      | `dev` outside production | `oidc`, `local`, `both` or `dev`. `dev` is refused in production.                                                      |
| `ADMIN_PASSWORD`            | with `local` or `both` | none                     | Break-glass platform admin password. At least 12 characters in production.                                             |
| `OIDC_ISSUER`               | with `oidc` or `both`  | none                     | `https` in production.                                                                                                 |
| `OIDC_CLIENT_ID`            | with `oidc` or `both`  | none                     |                                                                                                                        |
| `OIDC_CLIENT_SECRET`        | with `oidc` or `both`  | none                     |                                                                                                                        |
| `OIDC_GROUPS_CLAIM`         | no                     | `groups`                 | Claim that carries the group names.                                                                                    |
| `OIDC_GROUP_PREFIX`         | no                     | `parish/`                | Groups are `<prefix><tenant-slug>/<right-suffix>`.                                                                     |
| `OIDC_PLATFORM_ADMIN_GROUP` | no                     | none                     | Members become platform admins.                                                                                        |

Register the callback as `${BASE_URL}/auth/callback`.

### Storage

| Variable               | Required  | Default         | Notes                                                                            |
| ---------------------- | --------- | --------------- | -------------------------------------------------------------------------------- |
| `STORAGE_DRIVER`       | no        | `local`         | `local` or `s3`.                                                                 |
| `STORAGE_LOCAL_DIR`    | no        | `./data/assets` | Directory for `local`. Back it up with the database.                             |
| `S3_BUCKET`            | with `s3` | none            |                                                                                  |
| `S3_REGION`            | with `s3` | none            |                                                                                  |
| `S3_ENDPOINT`          | no        | AWS default     | Set for S3-compatible services.                                                  |
| `S3_ACCESS_KEY_ID`     | no        | none            | Set together with the secret, or neither (the SDK's default chain then applies). |
| `S3_SECRET_ACCESS_KEY` | no        | none            |                                                                                  |
| `S3_FORCE_PATH_STYLE`  | no        | `false`         | `true` for most self-hosted S3 services.                                         |

Buckets stay private. The app serves files itself.

### Public API and mail

| Variable                 | Required                | Default | Notes                                                                                                                    |
| ------------------------ | ----------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------ |
| `CORS_ORIGINS`           | no                      | empty   | Comma-separated exact origins allowed to call `/api/public` from a browser (for example the embed host). No wildcards.   |
| `CONTACT_RETENTION_DAYS` | no                      | `30`    | Days after a hide request or error report is closed before its contact data is cleared. The clearing job lands with P10. |
| `MAIL_RELAY_URL`         | with `MAIL_RELAY_TOKEN` | off     | HTTP mail relay. Set both or neither.                                                                                    |
| `MAIL_RELAY_TOKEN`       | with `MAIL_RELAY_URL`   | off     |                                                                                                                          |
| `STAFF_NOTIFY_EMAIL`     | no                      | off     | Address that gets a notice for new requests.                                                                             |

### Metrics

| Variable               | Required | Default | Notes                                                                                                                                      |
| ---------------------- | -------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `METRICS_BEARER_TOKEN` | no       | unset   | At least 16 characters. When set, `GET /metrics` needs `Authorization: Bearer <token>`. In production, unset means `/metrics` answers 404. |

### AI grave mapping

Off unless `ANTHROPIC_API_KEY` is set and a parish switches the tool on. See
[AI grave mapping](ai-mapping.md) for what is sent and the limits.

| Variable                                    | Default           | Meaning                                                     |
| ------------------------------------------- | ----------------- | ----------------------------------------------------------- |
| `ANTHROPIC_API_KEY`                         | unset             | Key of the provider. Never logged or returned.              |
| `AI_MODEL`                                  | `claude-opus-5-6` | Must be in the price table, or set the price overrides.     |
| `AI_EFFORT`                                 | `medium`          | `low`, `medium`, `high`, `xhigh` or `max`.                  |
| `AI_CROP_PX`                                | `1400`            | Crop side in pixels, 600..1900.                             |
| `AI_CROP_OVERLAP_PX`                        | `350`             | Overlap, 0..600, below half of `AI_CROP_PX`.                |
| `AI_MAX_RUN_USD`                            | `2`               | One run is refused or stopped above this.                   |
| `AI_MONTHLY_USD`                            | `20`              | All runs of one parish in one UTC month.                    |
| `AI_PRICE_INPUT_USD`, `AI_PRICE_OUTPUT_USD` | unset             | Set both together, only for a model not in the price table. |

The daily retention job also clears the suggestions of AI runs older than 90 days.

## TDM reservation

Sigma reserves its data against text and data mining (TDM), machine-readably
(W3C TDMRep) and for people. Nothing needs configuring for the reservation itself:
`tdm-reservation: 1` and the generated policy are always served. What a tenant
sets is the wording and the contact, in the admin under "Tietojen käyttö" (or
through `PATCH /api/admin/t/:tenant/settings`, see `docs/api.md`).

The file `/.well-known/tdmrep.json` **must be reachable at the host root**, which
TDMRep requires. When Sigma runs under a path prefix (see "Running behind a path
prefix"), the reverse proxy must route `/.well-known/tdmrep.json` to the app as
well, or the file is not found there. Without it, the headers and meta tags still
carry the reservation alone.

Tenants may point `tdm-policy` at their own policy page (`tdm_policy_url`, https).
The generated policy at `/api/public/:tenant/tdm-policy.json` stays served either way.

## Grave import: modes and missing graves

Three import types (the file is always a CSV from the register):

| Type        | Scope                                                                       | Use it when                                                                                                            |
| ----------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `additive`  | Nothing is changed. New rows are inserted, existing rows are never touched. | Adding new graves from a partial list.                                                                                 |
| `replacing` | Graves on the `(section, line)` pairs that appear in the file.              | The file covers some lines completely. A line whose graves were all removed is not in the file, so it is out of scope. |
| `full`      | The whole graveyard.                                                        | The file is the complete register. Every grave missing from it is reported.                                            |

Existing rows that match on code and name keep their id and status. Their dates are updated only when the file gives a date.

Nothing is deleted or hidden automatically. A dry run lists every grave in scope that the file does not contain, including hidden graves and graves removed from the register (end of lease). Each one is shown with its code, name, dates and status. If the file gives the same code another name, the row shows "Tiedostossa: ..." as a possible change. For each grave choose:

- **Säilytä (keep)**: nothing changes.
- **Piilota (hide)**: the grave stays in the database with status `hidden`. It is excluded from search and the map, and can be shown again later.
- **Poista (remove)**: the grave row is deleted. Its search hits and map pin go with it. This cannot be undone without a backup.

Bulk buttons apply one choice to all missing graves or to the selected rows. Commit stays disabled until every missing grave has a decision. If the graveyard changes between the dry run and the commit (a grave added or removed by someone else), the commit is refused and the file must be uploaded again. Decisions and the missing list are deleted with the run, on commit, discard or after the run expires (one day). The audit log records counts only.

## Migrations

Migrations are SQL files in `migrations/`, numbered and applied in filename order.
Each is idempotent and recorded once.

```bash
npm run db:migrate      # applies pending migrations, reports which ran
```

Run migrations before starting a new version. The app does not run them itself.
Migration `006` is not used. `008_tdm.sql` adds the tenant TDM settings. The next free file is `009_…`.

## Backups and restore

- Back up the database with your usual PostgreSQL tooling (`pg_dump` or
  continuous archiving). It holds the whole state except binary assets.
- Back up the bucket (or `STORAGE_LOCAL_DIR`) on the same schedule. A restored
  database whose asset rows point to missing files shows a broken background or
  photo, and nothing else.
- Restore the database first, then the bucket, then start the app. Run
  `npm run db:migrate` to bring an older backup up to the running version.
- Published maps are versioned, so a restore never needs a separate map export.

## Health and metrics

- `GET /healthz` answers `200` with `{ "status": "ok" }` when the database
  answers a query, and `503` with `{ "status": "unavailable" }` when it does not.
  Health requests are not written to the request log.
- `GET /metrics` exposes Prometheus metrics, including
  `sigma_http_requests_total` and `sigma_http_request_duration_seconds`, plus
  the default Node.js metrics. Protect it with `METRICS_BEARER_TOKEN`.

## Running behind a path prefix

Sigma works under a path prefix such as `https://example.org/sigma`, provided the
proxy strips the prefix before it reaches the app:

- Set `BASE_URL` to the full public URL, including the prefix. Cookies use its
  path, and every link and asset URL is built from it.
- The admin page uses relative URLs (`../api/admin/...`), so it works under any
  prefix without rebuilding.
- Set `TRUST_PROXY_HOPS` to the number of proxies in front of the app, so rate
  limits see the client address.

Example nginx location:

```nginx
location /sigma/ {
    proxy_pass http://127.0.0.1:3000/;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 8m;
}
```

Note the trailing slash on `proxy_pass`, which strips `/sigma/`.

## Logs

Logs are JSON lines from Pino. Request logs carry the method, path, status and
timing. Audit events are in the database (`audit_events`), not in the logs, and
they never contain personal data.

## MCP discovery paths (P12c)

`/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp`
and `/.well-known/oauth-authorization-server` must be served from the host root,
the same as `/.well-known/tdmrep.json`, even when the app runs under a path
prefix. Forward `/mcp` and `/oauth/` to the app as well. See `docs/mcp.md`.
