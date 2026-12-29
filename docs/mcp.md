# Public MCP server (P12c)

Sigma offers grave search to AI agents through a public MCP server at
`${BASE_URL}/mcp` (Streamable HTTP, stateless). It answers only questions that
the public map already answers: names, dates and grave codes, plus a map link
for each grave. Hidden, denied and inactive graves are never returned.

Signed-in mappers can also [suggest grave rows](#mapping) over the same server.

## Enabling a tenant

In the admin UI (**MCP-haku** page, `src/web/admin/pages/mcp.js`), or via `PATCH /api/admin/t/:tenant/settings`, a tenant admin sets:

- `mcp_enabled`: `true` lets MCP clients search this tenant. Default `false`.
- `public_base_url`: optional `https://` origin, with an optional path, on which
  the tenant's own map is served (for example `https://kartta.example.fi`). The
  host must be unique across tenants and is lower case, without a port. When it
  is set, map links use `<public_base_url>/m/<graveyard>?code=<code>`; the host
  route `GET /m/<graveyard>` finds the tenant from the request host. Otherwise
  links use `<BASE_URL>/m/<tenant>/<graveyard>?code=<code>`.

The same **MCP-haku** page lists accepted client grants (`GET /api/admin/t/:tenant/mcp/grants`) with 30-day call counts and a per-tenant **Block / Unblock** toggle (`PUT`/`DELETE /api/admin/t/:tenant/mcp/grants/:grantId/block`). Platform admins also see all grants across tenants (`GET /api/admin/mcp/grants`) with a global **Revoke** action (`POST /api/admin/mcp/grants/:grantId/revoke`).

A tenant that is disabled, or a graveyard without a published map, gives the
same error as an unknown one.

## Connecting a client

1. The client discovers the protected resource from `/.well-known/oauth-protected-resource/mcp`
   (sent in the `WWW-Authenticate` challenge of a `401` from `/mcp`).
2. It identifies itself either with a **CIMD** client id (an `https://` URL to a
   metadata document) or by **dynamic registration** at `POST /oauth/register`
   (public clients, `token_endpoint_auth_method: none`, redirect URIs on `https://`
   or `http://localhost` / `http://127.0.0.1`).
3. The user sees the consent page, reads the terms and accepts them. With the built-in
   OAuth server there are no user accounts. The acceptance creates a _grant_.
4. The client exchanges the code with PKCE (S256 is required) at `POST /oauth/token`.
   Access tokens last one hour, refresh tokens 30 days and rotate on every use.

Using the service requires the client to store its access and refresh tokens.
Re-using an old refresh token revokes the whole grant. A client revokes its
tokens at `POST /oauth/revoke`.

## Tools and resources

Every tool and resource description begins with the reservation: grave data is
for personal use only; text and data mining and commercial use are forbidden.
Clients must repeat that notice when they share results.

| Tool              | Arguments                                                                                                    | Result                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `list_tenants`    | none                                                                                                         | tenants with MCP enabled, not blocked for the grant                                                                |
| `list_graveyards` | `tenant`                                                                                                     | graveyards with a published map                                                                                    |
| `search_graves`   | `tenant`, `graveyard`, `name` (3+ characters), optional `birth`, `death` (year or date), `section`, `cursor` | 10 results per page: `name`, `birth`, `death`, `grave_code`, `map_url`; plus `next_cursor` and the tenant `notice` |

Resources: `sigma://tenants` and `sigma://tenants/{tenant}/graveyards`, with the
same content as the two list tools.

An empty list carries a `note` that says what to switch on. It never tells
whether a particular parish exists.

Tool errors come back as `isError: true` with a short message. They never
include a stack trace.

## Mapping

A person with the `map` right on a graveyard, or their agent, can read its map
images through an AI app and suggest grave rows. A person accepts or rejects the
suggestions in the map editor; no tool changes a map. See `docs/ai-mapping.md`.

It needs an external OIDC issuer (`AUTH_MODE` `oidc` or `both`, and
`MCP_OAUTH_ISSUER` unset or equal to `OIDC_ISSUER`). The server then advertises
the scopes `openid groups mcp`. Tokens of the built-in OAuth server have no
person behind them and never map. Every call checks all of these:

- the token is verified, is not anonymous, and has the groups claim as an array;
  `account_type` is absent (a person) or `agent`;
- the `map` right on the graveyard, by the editor's rule (groups and, for a
  person, `graveyard_grants`). An agent goes only by the groups in its own token:
  neither database grants nor its owner's rights count;
- the parish has `mcp_enabled` on and has not blocked the grant, and has
  `ai_mapping_enabled` on.

A right removed at the issuer keeps working until the access token ends.

| Tool                  | Arguments                                        | Result                                                       |
| --------------------- | ------------------------------------------------ | ------------------------------------------------------------ |
| `mapping_list_areas`  | optional `tenant`, `graveyard`                   | graveyards you may map; or sections, background, running run |
| `mapping_start_run`   | `tenant`, `graveyard`, `section`                 | run id, number of images, instructions, numbered overview    |
| `mapping_get_image`   | `tenant`, `graveyard`, `run_id`, `image`         | the image and its known rows; without `image`, the overview  |
| `mapping_submit_rows` | `tenant`, `graveyard`, `run_id`, `image`, `rows` | rows kept and dropped, next image, editor link when finished |
| `mapping_run_status`  | `tenant`, `graveyard`, `run_id`                  | progress and instructions                                    |
| `mapping_cancel_run`  | `tenant`, `graveyard`, `run_id`                  | end state; suggestions found stay                            |

A run belongs to the `sub` that started it: nobody else can read or change it
over MCP, and an agent's runs are separate from its owner's. A run uses the first
background of the saved working copy and lasts 24 hours. The section is cut into
images of at most 640 px that share 220 px, at most 150 of them, each at most
90 000 bytes. What is more than 60 px outside the section is white, and images that
show nothing of it are left out. The mapping tools are listed to a caller without a
token, so that a gateway can index them, and to a caller who may map somewhere.

Unlike the search, mapping stores the person's `sub`: as `created_by` of the run
and in the audit log, as in the editor. Groups are used for one request and are
not stored or logged.

## Limits

- 30 calls a minute and 1 000 a day per grant, kept in memory per process.
  A call over the limit gets a tool error with the seconds to wait.
- `/oauth/*` is limited to 30 requests a minute per client IP (in memory).
- Each grant may be blocked for one tenant by that tenant's admin. The block
  affects that tenant only.

## What is stored

| Table                          | Holds                                                            |
| ------------------------------ | ---------------------------------------------------------------- |
| `mcp_clients`                  | client id, name, redirect URIs, kind (`cimd` or `dcr`)           |
| `mcp_grants`                   | client, terms version, acceptance and last-use times, revocation |
| `mcp_tokens`, `mcp_auth_codes` | SHA-256 hashes only, with expiry                                 |
| `mcp_tenant_blocks`            | grant and tenant, for a block                                    |
| `mcp_usage`                    | calls per grant, tenant and day (counts only)                    |

No IP address, user agent or other personal data is stored in any of these
tables or in the audit log. The client IP is used only in the in-memory `/oauth`
limiter. Expired codes and tokens are removed by the daily retention job.

## Consent terms

The consent text lives in `src/web/shared/i18n/fi.js` (`mcp.consent.*`). The
terms version is `MCP_TERMS_VERSION` in `src/server/mcp/terms.js`; a grant
records the version it was accepted under.

## Operations

- `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`
  and `/mcp` must reach the app at the host root (see `docs/operations.md`).
- `BASE_URL` is the issuer and the resource origin. Tokens are bound to
  `${BASE_URL}/mcp`.
- The consent page sends `form-action` for the client's redirect origin, or the
  browser does not follow the redirect after approving.

## Agent code map

| Area                        | File                                                                 | Purpose                                                                                        |
| --------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Admin UI ("MCP-haku")       | `src/web/admin/pages/mcp.js`                                         | Toggle `mcp_enabled`, set `public_base_url`, view/block/revoke grants                          |
| Settings validation & DB    | `src/server/tdm/settings.js`                                         | Zod schema (`tdmSettingsPatchSchema`) and `readSettings` for `mcp_enabled` / `public_base_url` |
| Router & auth wiring        | `src/server/routes/mcp.js`                                           | Mounts discovery, built-in OAuth (when no external `oauthIssuer`), and `/mcp`                  |
| HTTP transport              | `src/server/mcp/http.js`                                             | Stateless `POST /mcp` (`StreamableHTTPServerTransport`), bearer/Tunnus token verification      |
| Tools & resources           | `src/server/mcp/tools.js`                                            | `list_tenants`, `list_graveyards`, `search_graves`, `sigma://` resources, `mcp_usage` tracking |
| Constants & limits          | `src/server/mcp/terms.js`, `src/server/mcp/rateLimits.js`            | `MCP_SCOPE`, `MCP_PAGE_SIZE`, `RESERVATION`, per-grant rate limits                             |
| OAuth & discovery           | `src/server/oauth/metadata.js`, `router.js`, `store.js`, `tunnus.js` | RFC 9728/8414 metadata, PKCE OAuth server, Tunnus JWT verification                             |
| UI copy (AI assistant hint) | `src/web/shared/i18n/{fi,sv,en}.js`                                  | `mcp.admin.*` and `mcp.consent.*` translation keys                                             |
