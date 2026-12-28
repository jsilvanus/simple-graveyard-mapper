// The MCP server of one request: resources and tools over the public grave
// data. Built per request (stateless transport); the grant comes from the
// verified bearer token, never from tool arguments.
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { withPlatformAdmin } from '../auth/db.js';
import { resolveGraveyard } from '../auth/db.js';
import { withTenant } from '../db/withTenant.js';
import { resolveNotice } from '../tdm/notice.js';
import { DEFAULT_LANG, SUPPORTED, t } from '../../web/shared/i18n/index.js';
import { loadTenantRights } from '../tdm/service.js';
import { searchGraves } from '../search/search.js';
import { parseSearchQuery } from '../search/query.js';
import { HttpError } from '../middleware/errors.js';
import { enabledTenant, recordMcpUse } from './access.js';
import { buildMapLink } from './links.js';
import { registerMappingTools } from './mappingTools.js';
import { MCP_PAGE_SIZE, RESERVATION } from './terms.js';

const SERVER_INFO = { name: 'sigma-grave-search', version: '0.1.0' };
const NOT_AVAILABLE = 'This tenant or graveyard is not available over MCP.';
const SECTION_PATTERN = /^[A-Za-z0-9]+$/;

// Why a list is empty. Neither text may tell whether a particular parish exists.
/** A label as the admin UI shows it, so a person can find it. */
const label = (key) => t(key, undefined, DEFAULT_LANG);
const NO_TENANTS =
  'No parish is available over MCP to this connection. A Sigma admin of the parish switches it ' +
  `on in the admin UI, page "${label('mcp.admin.title')}" ("${label('mcp.admin.enabled')}"), and ` +
  'can also block or unblock a connection there.';
const NO_PUBLISHED_MAPS =
  'No graveyard of this parish has a published map yet. A mapper publishes it in the map editor.';

/**
 * @typedef {{ pool: import('pg').Pool, baseUrl: string, grantId: string | null,
 *   limiter: { take: (id: string) => { allowed: boolean, retryAfter: number } },
 *   mapper?: import('./mappingTools.js').Mapper | null, listMappingTools?: boolean,
 *   storage?: { get: (key: string) => Promise<{ body: Buffer } | null> },
 *   ai?: { cropPx: number, cropOverlapPx: number } }} McpContext
 */

/** @param {McpContext} ctx @returns {Promise<Array<{ tenant: string, name: string, graveyards_uri: string }>>} */
async function listTenants(ctx) {
  const { rows } = await withPlatformAdmin(ctx.pool, (client) =>
    client.query(
      `SELECT t.slug, t.name FROM tenants t
        WHERE t.mcp_enabled
          AND NOT EXISTS (SELECT 1 FROM mcp_tenant_blocks b
                           WHERE b.tenant_id = t.id AND b.grant_id = $1)
        ORDER BY t.slug`,
      [ctx.grantId],
    ),
  );
  return rows.map((row) => ({
    tenant: row.slug,
    name: row.name,
    graveyards_uri: `sigma://tenants/${row.slug}/graveyards`,
  }));
}

/**
 * Graveyards of a tenant that have a published map.
 * @param {McpContext} ctx
 * @param {string} slug
 */
async function listGraveyards(ctx, slug) {
  const tenant = await enabledTenant(ctx, slug);
  if (!tenant) return null;
  const { rows } = await withTenant(ctx.pool, tenant.id, (client) =>
    client.query(
      `SELECT g.slug, g.name FROM graveyards g
        WHERE EXISTS (SELECT 1 FROM map_versions mv WHERE mv.graveyard_id = g.id)
        ORDER BY g.sort, g.slug`,
    ),
  );
  return rows.map((row) => ({ tenant: slug, graveyard: row.slug, name: row.name }));
}

/**
 * One page of name search. Usage is counted in the same transaction.
 * @param {McpContext} ctx
 * @param {{ tenant: string, graveyard: string, name: string, birth?: string,
 *   death?: string, section?: string, cursor?: string }} args
 */
async function searchTool(ctx, args) {
  const tenant = await enabledTenant(ctx, args.tenant);
  if (!tenant) throw new McpError(ErrorCode.InvalidParams, NOT_AVAILABLE);
  const graveyard = await resolveGraveyard(ctx.pool, args.tenant, args.graveyard);
  if (!graveyard) throw new McpError(ErrorCode.InvalidParams, NOT_AVAILABLE);

  const query = parseSearchQuery({
    name: args.name,
    birth: args.birth,
    death: args.death,
    cursor: args.cursor,
  });
  const section = args.section ?? null;
  const lang = args.lang ?? DEFAULT_LANG;
  if (section !== null && !SECTION_PATTERN.test(section)) {
    throw new HttpError(400, 'section must contain only letters and digits');
  }

  const page = await withTenant(ctx.pool, tenant.id, async (client) => {
    const published = await client.query(
      'SELECT EXISTS (SELECT 1 FROM map_versions WHERE graveyard_id = $1) AS published',
      [graveyard.graveyardId],
    );
    if (!published.rows[0].published) return null;
    const result = await searchGraves(client, graveyard.graveyardId, query, {
      section,
      pageSize: MCP_PAGE_SIZE,
    });
    await recordMcpUse(client, tenant.id, ctx.grantId);
    return result;
  });
  if (!page) throw new McpError(ErrorCode.InvalidParams, NOT_AVAILABLE);

  const rights = await loadTenantRights(ctx.pool, tenant.slug);
  return {
    results: page.results.map((row) => ({
      name: row.name,
      birth: row.birth,
      death: row.death,
      grave_code: row.grave_code,
      map_url: buildMapLink({
        baseUrl: ctx.baseUrl,
        tenant: tenant.slug,
        graveyard: args.graveyard,
        code: row.grave_code,
        publicBaseUrl: tenant.public_base_url,
        lang,
      }),
    })),
    next_cursor: page.next_cursor,
    notice: resolveNotice({ baseUrl: ctx.baseUrl, tenant: tenant.slug, rights, lang }),
  };
}

/** Wraps a tool body: rate limit, then the payload as text and structured content. */
function toolResult(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function toolError(message) {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

/**
 * @param {McpContext} ctx
 * @param {(args: any) => Promise<any>} body
 */
function guarded(ctx, body) {
  return async (args) => {
    if (!ctx.grantId) {
      return toolError('Authentication required.');
    }
    const limit = ctx.limiter.take(ctx.grantId);
    if (!limit.allowed) {
      return toolError(`Rate limit exceeded. Retry after ${limit.retryAfter} seconds.`);
    }
    try {
      return toolResult(await body(args));
    } catch (err) {
      if (err instanceof McpError) return toolError(err.message);
      if (err instanceof HttpError && err.status === 400) return toolError(err.message);
      return toolError('The request could not be completed.');
    }
  };
}

const tenantsOutput = z.object({
  tenants: z.array(z.object({ tenant: z.string(), name: z.string(), graveyards_uri: z.string() })),
  note: z.string().optional(),
});
const graveyardsOutput = z.object({
  graveyards: z.array(z.object({ tenant: z.string(), graveyard: z.string(), name: z.string() })),
  note: z.string().optional(),
});
const searchOutput = z.object({
  results: z.array(
    z.object({
      name: z.string(),
      birth: z.string().nullable(),
      death: z.string().nullable(),
      grave_code: z.string(),
      map_url: z.string(),
    }),
  ),
  next_cursor: z.string().nullable(),
  notice: z.object({
    tdm_reservation: z.number(),
    tdm_policy: z.string(),
    text: z.string(),
    request: z.string().nullable(),
    email: z.string().nullable(),
    lang: z.enum(SUPPORTED),
  }),
});

/**
 * @param {McpContext} ctx
 * @returns {McpServer}
 */
export function createMcpServer(ctx) {
  const server = new McpServer(SERVER_INFO, { capabilities: { resources: {}, tools: {} } });
  const annotations = { readOnlyHint: true, openWorldHint: false };

  const guardedResource = (body) => async (uri, variables) => {
    if (!ctx.grantId) {
      throw new McpError(ErrorCode.InvalidRequest, 'Authentication required.');
    }
    const limit = ctx.limiter.take(ctx.grantId);
    if (!limit.allowed) {
      throw new McpError(
        ErrorCode.InvalidRequest,
        `Rate limit exceeded. Retry after ${limit.retryAfter} seconds.`,
      );
    }
    return {
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(await body(variables)),
        },
      ],
    };
  };

  server.registerResource(
    'tenants',
    'sigma://tenants',
    {
      title: 'Tenants with grave search',
      description: `${RESERVATION} Lists the tenants that enable MCP access for this client.`,
      mimeType: 'application/json',
    },
    guardedResource(async () => ({ tenants: await listTenants(ctx) })),
  );

  server.registerResource(
    'tenant-graveyards',
    new ResourceTemplate('sigma://tenants/{tenant}/graveyards', { list: undefined }),
    {
      title: 'Graveyards of a tenant',
      description: `${RESERVATION} Lists the graveyards with a published map.`,
      mimeType: 'application/json',
    },
    guardedResource(async ({ tenant }) => {
      const graveyards = await listGraveyards(ctx, String(tenant));
      if (!graveyards) throw new McpError(ErrorCode.InvalidParams, NOT_AVAILABLE);
      return { graveyards };
    }),
  );

  server.registerTool(
    'list_tenants',
    {
      title: 'List tenants',
      description: `${RESERVATION} Lists the tenants with MCP access enabled.`,
      inputSchema: {},
      outputSchema: tenantsOutput,
      annotations,
    },
    guarded(ctx, async () => {
      const tenants = await listTenants(ctx);
      return tenants.length ? { tenants } : { tenants, note: NO_TENANTS };
    }),
  );

  server.registerTool(
    'list_graveyards',
    {
      title: 'List graveyards',
      description: `${RESERVATION} Lists the graveyards of one tenant that have a published map.`,
      inputSchema: { tenant: z.string().max(63) },
      outputSchema: graveyardsOutput,
      annotations,
    },
    guarded(ctx, async ({ tenant }) => {
      const graveyards = await listGraveyards(ctx, tenant);
      if (!graveyards) throw new McpError(ErrorCode.InvalidParams, NOT_AVAILABLE);
      return graveyards.length ? { graveyards } : { graveyards, note: NO_PUBLISHED_MAPS };
    }),
  );

  server.registerTool(
    'search_graves',
    {
      title: 'Search graves by name',
      description:
        `${RESERVATION} Searches active graves of one graveyard by name (at least 3 characters). ` +
        `Optional birth and death as a year or a full date, a section code, and a cursor from the ` +
        `previous page. Returns ${MCP_PAGE_SIZE} results per page with a map link for each grave.`,
      inputSchema: {
        tenant: z.string().max(63),
        graveyard: z.string().max(63),
        name: z.string().max(200),
        birth: z.string().max(10).optional(),
        death: z.string().max(10).optional(),
        section: z.string().max(20).optional(),
        cursor: z.string().max(2000).optional(),
        lang: z
          .enum(SUPPORTED)
          .optional()
          .describe('Language of the notice and the map links: fi (default), sv or en.'),
      },
      outputSchema: searchOutput,
      annotations,
    },
    guarded(ctx, (args) => searchTool(ctx, args)),
  );

  if (ctx.listMappingTools) registerMappingTools(server, ctx);

  return server;
}

export { SERVER_INFO };
