// The mapping tools of the MCP server: a signed-in person, or their agent, with the
// `map` right on a graveyard reads the map images and suggests grave rows. Every call
// checks the right again. Nothing here changes a map.
import { z } from 'zod';
import { rightsFor } from '../auth/middleware.js';
import { resolveGraveyard, withPlatformAdmin, withUserSub } from '../auth/db.js';
import { withTenant } from '../db/withTenant.js';
import { DEFAULT_LANG, t } from '../../web/shared/i18n/index.js';
import { HttpError } from '../middleware/errors.js';
import { SLUG_PATTERN } from '../services/tenancy.js';
import {
  AGENT_KEY_TTL_MS,
  hashAgentKey,
  knownRowsForCrop,
  newAgentKey,
  progressOf,
} from '../ai/agent.js';
import {
  AI_OFF_MESSAGE,
  createAgentRun,
  requireAiSwitch,
  RUN_NOT_FOUND_MESSAGE,
  storeCropAnswer,
  withOwnAgentRun,
} from '../ai/agentRuns.js';
import { BackgroundMissingError, loadSource, renderCrop } from '../ai/crops.js';
import { stagedSummary } from '../ai/stagedRun.js';
import { MCP_INSTRUCTIONS } from '../ai/mcpInstructions.js';
import { renderOverview } from '../ai/overview.js';
import {
  encodeCropImage,
  inkCellsOfSection,
  mappingAreas,
  mcpCropSize,
  MCP_MAX_CROPS,
  MCP_MAX_IMAGE_PX,
  sectionArea,
} from '../ai/mcpRun.js';
import { answerSchema, checkRows, MAX_ROWS_PER_CROP } from '../ai/prompt.js';
import { cancelRunRecord, expireStaleRuns } from '../ai/runs.js';
import { enabledTenant, recordMcpUse } from './access.js';

/**
 * @typedef {{ sub: string, agent: boolean, groupRights: Record<string, string[]>,
 *   graveyardGroupRights: Record<string, Record<string, string[]>> }} Mapper
 */

// One sentence for every reason, so it tells nothing about what exists.
export const NOT_MAPPABLE =
  'This graveyard is not available for mapping. Use the tenant and graveyard ids that ' +
  'mapping_list_areas without arguments returns (lowercase, not the display name); a graveyard ' +
  'missing there needs MCP on for the parish and the map right for this account.';
export const NO_GROUPS =
  "This connection's sign-in carries no group memberships, which mapping needs. Disconnect Sigma " +
  'in the AI app, connect it again and accept "groups" at sign-in. An anonymous sign-in cannot map.';
// Why a list is empty. It must not tell whether a particular parish exists.
const NOTHING_TO_MAP =
  'No graveyard is open for mapping to this account. Mapping needs MCP switched on for the parish ' +
  '(admin page "MCP-haku"), this connection not blocked there, and the map right on the graveyard ' +
  '(group sigma-map, or a grant). New group memberships need a new sign-in.';
const label = (key) => t(key, undefined, DEFAULT_LANG);
const AI_OFF_NOTE =
  'AI mapping is switched off for these parishes. A Sigma admin switches it on in the admin UI, ' +
  `page "${label('aiMapping.admin.title')}" ("${label('aiMapping.admin.enabled')}").`;
/** Most characters of the text beside an image. */
const MAX_IMAGE_TEXT = 20_000;

const TOO_LARGE_IMAGES =
  "This run was started in the map editor with larger images, so it can't be read here. " +
  'Continue it there, or cancel it with mapping_cancel_run and start a new one.';

/** A plain sentence for the person, the only kind of error text a tool passes on. */
class MappingError extends Error {}

/**
 * Whether the mapper has the `map` right on some graveyard: by any group, or, for a
 * person, by a database grant.
 *
 * @param {import('pg').Pool} pool
 * @param {Mapper | null | undefined} mapper
 */
export async function canMapSomewhere(pool, mapper) {
  if (!mapper) return false;
  const byGroup = [
    ...Object.values(mapper.groupRights),
    ...Object.values(mapper.graveyardGroupRights).flatMap((byYard) => Object.values(byYard)),
  ];
  if (byGroup.some((rights) => rights.includes('map'))) return true;
  if (mapper.agent) return false;
  const { rows } = await withUserSub(pool, mapper.sub, (client) =>
    client.query('SELECT rights FROM graveyard_grants'),
  );
  return rows.some((row) => row.rights.includes('map') || row.rights.includes('admin'));
}

/**
 * The tenant and graveyard when the caller may map them now, or the one refusal: the
 * tenant has MCP on and has not blocked the grant, and the caller has `map`.
 */
async function openGraveyard(ctx, tenantSlug, graveyardSlug) {
  const refuse = () => new MappingError(NOT_MAPPABLE);
  const tenant = await enabledTenant(ctx, tenantSlug);
  if (!tenant) throw refuse();
  if (typeof graveyardSlug !== 'string' || !SLUG_PATTERN.test(graveyardSlug)) throw refuse();
  const resolved = await resolveGraveyard(ctx.pool, tenantSlug, graveyardSlug);
  if (!resolved) throw refuse();
  const graveyard = { id: resolved.graveyardId, slug: graveyardSlug };
  const rights = await rightsFor(ctx.pool, ctx.mapper, tenantSlug, graveyard, {
    grants: !ctx.mapper.agent,
  });
  if (!rights.includes('map')) throw refuse();
  await withTenant(ctx.pool, tenant.id, (client) => recordMcpUse(client, tenant.id, ctx.grantId));
  return { tenant, graveyard };
}

/**
 * A run started in the map editor may use larger images than a model can read at full
 * size: it would shrink them and every corner would shift. Such a run is only cancelled
 * here. Called after the ownership check.
 */
function requireReadableHere(run) {
  if (run.crop_px > MCP_MAX_IMAGE_PX) throw new MappingError(TOO_LARGE_IMAGES);
}

/** The address of the map editor, where the suggestions are reviewed. */
function editorUrl(ctx, tenant, graveyard) {
  return `${ctx.baseUrl.replace(/\/+$/, '')}/admin/#/t/${tenant}/g/${graveyard}/map`;
}

/** @param {unknown} payload @returns {{ content: object[] }} */
function textResult(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

function toolError(message) {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

/** Rate limit, sign-in and error texts around a tool body that returns a whole result. */
function guarded(ctx, body) {
  return async (args) => {
    if (!ctx.grantId) return toolError('Authentication required.');
    if (!ctx.mapper) return toolError(NO_GROUPS);
    const limit = ctx.limiter.take(ctx.grantId);
    if (!limit.allowed) {
      return toolError(`Rate limit exceeded. Retry after ${limit.retryAfter} seconds.`);
    }
    try {
      return await body(args);
    } catch (err) {
      if (err instanceof MappingError) return toolError(err.message);
      if (
        err instanceof HttpError &&
        [AI_OFF_MESSAGE, RUN_NOT_FOUND_MESSAGE].includes(err.message)
      ) {
        return toolError(err.message);
      }
      return toolError('The request could not be completed.');
    }
  };
}

/** The graveyards the caller may map. */
async function myGraveyards(ctx, onlyTenant) {
  const { rows: tenants } = await withPlatformAdmin(ctx.pool, (client) =>
    client.query(
      `SELECT t.id, t.slug, t.ai_mapping_enabled FROM tenants t
        WHERE t.mcp_enabled
          AND NOT EXISTS (SELECT 1 FROM mcp_tenant_blocks b
                           WHERE b.tenant_id = t.id AND b.grant_id = $1)
        ORDER BY t.slug`,
      [ctx.grantId],
    ),
  );
  const out = [];
  for (const tenant of tenants) {
    if (onlyTenant && tenant.slug !== onlyTenant) continue;
    const { rows } = await withTenant(ctx.pool, tenant.id, (client) =>
      client.query('SELECT id, slug, name FROM graveyards ORDER BY sort, slug'),
    );
    for (const graveyard of rows) {
      const rights = await rightsFor(ctx.pool, ctx.mapper, tenant.slug, graveyard, {
        grants: !ctx.mapper.agent,
      });
      if (!rights.includes('map')) continue;
      out.push({
        tenant: tenant.slug,
        graveyard: graveyard.slug,
        name: graveyard.name,
        ai_mapping_enabled: tenant.ai_mapping_enabled === true,
      });
    }
  }
  return out;
}

/** Sharp's largest side is 32767 px; keep a margin. */
const MAX_PICTURE_PX = 30000;

const ADD_BACKGROUND =
  ` Add a background in the map editor: page "${label('navMap')}", "${label('background')}", ` +
  `"${label('uploadBackground')}". Importing a map does not bring one.`;

/** What is missing when the map of a graveyard has nothing to read. */
function areasNote({ sections, background }) {
  const missing = [!background && 'background image', !sections.length && 'section'].filter(
    Boolean,
  );
  if (!missing.length) return {};
  const note = `This map has no ${missing.join(' and no ')}.`;
  return {
    note: note + (background ? ' Add that in the map editor first.' : ADD_BACKGROUND),
  };
}

async function listAreas(ctx, { tenant, graveyard }) {
  if (!tenant || !graveyard) {
    const graveyards = await myGraveyards(ctx, tenant);
    if (!graveyards.length) return textResult({ graveyards, note: NOTHING_TO_MAP });
    if (graveyards.every((g) => !g.ai_mapping_enabled)) {
      return textResult({ graveyards, note: AI_OFF_NOTE });
    }
    return textResult({ graveyards });
  }
  const open = await openGraveyard(ctx, tenant, graveyard);
  return textResult(
    await withTenant(ctx.pool, open.tenant.id, async (client) => {
      await requireAiSwitch(client, open.tenant.id);
      await expireStaleRuns(client, { tenantId: open.tenant.id });
      const areas = await mappingAreas(client, open.graveyard.id);
      const { rows } = await client.query(
        `SELECT id, created_by, executor, crops_done, crops_total FROM ai_mapping_runs
          WHERE graveyard_id = $1 AND status = 'running' LIMIT 1`,
        [open.graveyard.id],
      );
      const run = rows[0];
      return {
        ...areas,
        ...areasNote(areas),
        running_run: run
          ? {
              id: run.id,
              yours: run.created_by === ctx.mapper.sub && run.executor === 'agent',
              crops_done: run.crops_done,
              crops_total: run.crops_total,
            }
          : null,
      };
    }),
  );
}

/** The refusal of a run that is already going, with its id when the caller can continue it. */
async function activeRunError(ctx, open) {
  const { rows } = await withTenant(ctx.pool, open.tenant.id, (client) =>
    client.query(
      `SELECT id, crop_px FROM ai_mapping_runs
        WHERE graveyard_id = $1 AND status = 'running' AND executor = 'agent' AND created_by = $2`,
      [open.graveyard.id, ctx.mapper.sub],
    ),
  );
  const run = rows[0];
  if (!run) {
    return new MappingError(
      'A run is already active for this graveyard. Try again when it has ended.',
    );
  }
  const how =
    run.crop_px > MCP_MAX_IMAGE_PX
      ? `It was started in the map editor with larger images: continue it there, or cancel it with mapping_cancel_run, run_id ${run.id}, and start again.`
      : `Continue it with mapping_run_status, run_id ${run.id}.`;
  return new MappingError(`A run is already active for this graveyard. It is yours. ${how}`);
}

async function startRun(ctx, { tenant, graveyard, section }) {
  const open = await openGraveyard(ctx, tenant, graveyard);
  const tenantId = open.tenant.id;
  const expiresAt = new Date(Date.now() + AGENT_KEY_TTL_MS);
  // The section and its background are read first. The ink is counted outside any
  // transaction, and stored with the run, so no answer ever renders.
  const area = await withTenant(ctx.pool, tenantId, async (client) => {
    await requireAiSwitch(client, tenantId);
    const found = await sectionArea(client, { graveyardId: open.graveyard.id, section });
    if (found.problem === 'no_background') {
      throw new MappingError(`This map has no background image.${ADD_BACKGROUND}`);
    }
    if (found.problem) {
      throw new MappingError('There is no section with that label. See mapping_list_areas.');
    }
    const loaded = await loadSource(client, {
      graveyardId: open.graveyard.id,
      source: found.source,
    });
    // The overview draws the whole picture in one image; Sharp refuses anything past 32767 px.
    if (loaded.width > MAX_PICTURE_PX || loaded.height > MAX_PICTURE_PX) {
      throw new MappingError(
        'This map picture is too large for an MCP run. Use "Give to Claude Code" in the map editor instead.',
      );
    }
    return { ...found, loaded };
  });
  let inkCells;
  try {
    inkCells = await inkCellsOfSection({
      source: area.loaded,
      rect: area.rect,
      clip: area.clip,
      storage: ctx.storage,
    });
  } catch (err) {
    if (err instanceof BackgroundMissingError) {
      throw new MappingError(
        `The background image of this section is missing on the server, so no run can start. Ask the person to add the background again under Taustakuvat (upload the map image), then start the run.${ADD_BACKGROUND}`,
      );
    }
    throw err;
  }
  let row;
  try {
    row = await withTenant(ctx.pool, tenantId, async (client) => {
      await requireAiSwitch(client, tenantId);
      const started = await createAgentRun(client, {
        tenantId,
        graveyard: open.graveyard,
        actorSub: ctx.mapper.sub,
        source: area.source,
        rect: area.rect,
        knownRows: area.knownRows,
        clip: area.clip,
        keyHash: hashAgentKey(newAgentKey()),
        expiresAt,
        ...mcpCropSize(ctx.ai),
        prices: { input: 0, output: 0 },
        via: 'mcp',
        byAgent: ctx.mapper.agent,
        maxCrops: MCP_MAX_CROPS,
        staged: {
          picture: { width: area.loaded.width, height: area.loaded.height },
          inkCells,
        },
      });
      return started.row;
    });
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    if (err.status === 409) throw await activeRunError(ctx, open);
    if (err.details?.reason === 'too_many_crops') {
      throw new MappingError(
        'This section is too large for one run: map it in smaller parts, in separate runs (a smaller area in the map editor, with "Give to Claude Code").',
      );
    }
    if (err.status === 400) throw new MappingError(err.message);
    throw err;
  }
  // A staged run tells the total only as an estimate; the run is finished when an answer says so.
  const answer = {
    run_id: row.id,
    ...stagedSummary({ plan: row.plan_state, crops: row.crops, answers: {}, finished: false }),
    expires_at: expiresAt.toISOString(),
    instructions: MCP_INSTRUCTIONS,
  };
  // The run stands whether or not its overview can be drawn now.
  let overview = [];
  try {
    const source = await withTenant(ctx.pool, tenantId, (client) =>
      loadSource(client, {
        graveyardId: open.graveyard.id,
        source: { kind: row.source_kind, id: row.source_id },
      }),
    );
    overview = await overviewContent(ctx, row, source);
  } catch (err) {
    if (!(err instanceof BackgroundMissingError)) throw err;
  }
  const result = textResult(answer);
  result.content.push(...overview);
  return result;
}

/** The overview of a run as tool content: one line about it and the picture. */
async function overviewContent(ctx, run, source) {
  const rendered = await renderOverview({
    source,
    rect: run.rect,
    clip: run.rect.clip,
    crops: run.crops,
    storage: ctx.storage,
  });
  const encoded = await encodeCropImage(rendered);
  if (!encoded) return [];
  return [
    {
      type: 'text',
      text: 'Overview of the section, shrunk. The numbers are the images to ask for one at a time with mapping_get_image; each image also shows a margin beyond its box. Do not take coordinates from the overview.',
    },
    { type: 'image', data: encoded.data.toString('base64'), mimeType: encoded.mimeType },
  ];
}

/** The crop of a run by its number. */
function cropOf(run, image) {
  if (image >= run.crops.length) throw new MappingError('There is no image with that number.');
  return run.crops[image];
}

async function getImage(ctx, { tenant, graveyard, run_id: runId, image }) {
  const open = await openGraveyard(ctx, tenant, graveyard);
  const address = {
    tenantId: open.tenant.id,
    graveyardId: open.graveyard.id,
    runId,
    sub: ctx.mapper.sub,
  };
  const picked = await withOwnAgentRun(ctx.pool, address, async (client, { run }) => {
    requireReadableHere(run);
    return {
      run,
      crop: image === undefined ? null : cropOf(run, image),
      knownRows: run.known_rows,
      source: await loadSource(client, {
        graveyardId: open.graveyard.id,
        source: { kind: run.source_kind, id: run.source_id },
      }),
    };
  });
  // Rendering reads stored tiles, so it runs outside any transaction.
  let rendered;
  try {
    if (!picked.crop) {
      const content = await overviewContent(ctx, picked.run, picked.source);
      return { content };
    }
    rendered = await renderCrop({
      source: picked.source,
      crop: picked.crop,
      clip: picked.run.rect.clip,
      storage: ctx.storage,
    });
  } catch (err) {
    if (err instanceof BackgroundMissingError) {
      throw new MappingError(
        'The map image of this area is missing on the server, so the run cannot be finished. Stop, tell the person, and cancel the run with mapping_cancel_run.',
      );
    }
    throw err;
  }
  if (rendered.blank) {
    const stored = await withOwnAgentRun(ctx.pool, { ...address, lock: true }, (client, agentCtx) =>
      storeCropAnswer(client, {
        ...agentCtx,
        graveyardSlug: open.graveyard.slug,
        n: image,
        rows: [],
      }),
    );
    return textResult({
      blank: true,
      image,
      ...stored,
      ...(stored.finished ? { editor_url: editorUrl(ctx, tenant, graveyard) } : {}),
    });
  }
  const encoded = await encodeCropImage(rendered);
  if (!encoded) {
    throw new MappingError(
      'This image is too large to send here. Cancel the run and use "Give to Claude Code" in the map editor.',
    );
  }
  const known = knownRowsForCrop(picked.knownRows, picked.crop);
  const info = { image, width: rendered.width, height: rendered.height, known_rows: known };
  let text = JSON.stringify(info);
  while (text.length > MAX_IMAGE_TEXT && known.length > 0) {
    known.pop();
    text = JSON.stringify({ ...info, known_rows_truncated: true });
  }
  return {
    content: [
      { type: 'text', text },
      { type: 'image', data: encoded.data.toString('base64'), mimeType: encoded.mimeType },
    ],
  };
}

async function submitRows(ctx, { tenant, graveyard, run_id: runId, image, rows }) {
  const open = await openGraveyard(ctx, tenant, graveyard);
  const parsed = answerSchema.safeParse({ rows });
  if (!parsed.success)
    throw new MappingError('The rows do not match the shape in the instructions.');
  const outcome = await withOwnAgentRun(
    ctx.pool,
    {
      tenantId: open.tenant.id,
      graveyardId: open.graveyard.id,
      runId,
      sub: ctx.mapper.sub,
      lock: true,
      allowFinished: true,
    },
    async (client, agentCtx) => {
      requireReadableHere(agentCtx.run);
      const crop = cropOf(agentCtx.run, image);
      // Rows are checked against the size the image was sent at (crop size times its scale).
      const scale = crop.scale ?? 1;
      const sent = {
        width: Math.max(1, Math.round(crop.width * scale)),
        height: Math.max(1, Math.round(crop.height * scale)),
      };
      const checked = checkRows(parsed.data, sent);
      const stored = await storeCropAnswer(client, {
        ...agentCtx,
        graveyardSlug: open.graveyard.slug,
        n: image,
        rows: checked.rows,
      });
      return { accepted: checked.rows.length, dropped: checked.dropped, ...stored };
    },
  );
  return textResult({
    ...outcome,
    ...(outcome.finished ? { editor_url: editorUrl(ctx, tenant, graveyard) } : {}),
  });
}

async function runStatus(ctx, { tenant, graveyard, run_id: runId }) {
  const open = await openGraveyard(ctx, tenant, graveyard);
  return withOwnAgentRun(
    ctx.pool,
    {
      tenantId: open.tenant.id,
      graveyardId: open.graveyard.id,
      runId,
      sub: ctx.mapper.sub,
      allowFinished: true,
    },
    async (_client, { run }) => {
      requireReadableHere(run);
      return textResult({
        ...progressOf(run),
        instructions: MCP_INSTRUCTIONS,
        ...(run.status === 'done' ? { editor_url: editorUrl(ctx, tenant, graveyard) } : {}),
      });
    },
  );
}

async function cancelRun(ctx, { tenant, graveyard, run_id: runId }) {
  const open = await openGraveyard(ctx, tenant, graveyard);
  const address = {
    tenantId: open.tenant.id,
    graveyardId: open.graveyard.id,
    runId,
    sub: ctx.mapper.sub,
  };
  // The ownership check and the cancel are one transaction, with the run row locked.
  const row = await withOwnAgentRun(ctx.pool, { ...address, lock: true }, (client) =>
    cancelRunRecord(client, {
      tenantId: open.tenant.id,
      graveyardId: open.graveyard.id,
      graveyardSlug: open.graveyard.slug,
      runId,
      actorSub: ctx.mapper.sub,
    }),
  );
  return textResult({
    status: row.status,
    crops_done: row.crops_done,
    crops_total: row.crops_total,
    suggestions: row.suggestions.length,
  });
}

const slug = z.string().max(63);
const runId = z.string().max(36);
const image = z.number().int().min(0).max(1000);
// Arrays with a fixed length, not tuples: a gateway's validator cannot compile a tuple.
const corner = z.array(z.number()).length(2);
const rowShape = z.object({
  corners: z.array(corner).length(4),
  graves: z.number(),
  label: z.string().max(20).nullable(),
  number_low: z.number().nullable(),
  number_high: z.number().nullable(),
  first_grave: z.enum(['left', 'right', 'top', 'bottom', 'unknown']),
  certainty: z.enum(['high', 'medium', 'low']),
  cut_off: z.boolean(),
});

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const where = { tenant: slug, graveyard: slug };

/**
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} server
 * @param {import('./tools.js').McpContext} ctx
 */
export function registerMappingTools(server, ctx) {
  const tool = (name, title, description, inputSchema, annotations, body) =>
    server.registerTool(
      name,
      { title, description, inputSchema, annotations },
      guarded(ctx, (args) => body(ctx, args)),
    );

  tool(
    'mapping_list_areas',
    'List areas to map',
    'For mappers who are signed in. Without arguments: the graveyards you may map. With tenant and graveyard: the sections of the map that can be read, whether it has a background image, and the run that is going on. Start here when asked to map grave rows.',
    { tenant: slug.optional(), graveyard: slug.optional() },
    READ,
    listAreas,
  );
  tool(
    'mapping_start_run',
    'Start reading a section',
    'Starts a run that reads the grave rows of one section of the map. The section is cut into small overlapping numbered images. Returns the run id, an overview picture with the numbers on it, and the instructions: follow them, one image at a time until finished. You only suggest rows; a person accepts them in the map editor.',
    { ...where, section: z.string().max(20) },
    WRITE,
    startRun,
  );
  tool(
    'mapping_get_image',
    'Get one image of a run',
    'Returns one image of a run (numbered from 0) in the result itself, with its size and the rows already on the map. Ask for one at a time, starting from the number mapping_start_run gave, and send its rows before the next. Without image: the overview that shows where each number lies. No file or other tool is needed. A blank image is recorded and reported as blank.',
    { ...where, run_id: runId, image: image.optional() },
    WRITE,
    getImage,
  );
  tool(
    'mapping_submit_rows',
    'Submit the rows of an image',
    "Sends the grave rows you see in one image of a run, in that image's pixels; an empty list when it has none. A staged run keeps the first answer for an image: sending it again changes nothing. Returns what was kept and the next image.",
    { ...where, run_id: runId, image, rows: z.array(rowShape).max(MAX_ROWS_PER_CROP) },
    WRITE,
    submitRows,
  );
  tool(
    'mapping_run_status',
    'Status of a run',
    'The progress of a run you started, with the instructions, so that a new chat can continue it.',
    { ...where, run_id: runId },
    READ,
    runStatus,
  );
  tool(
    'mapping_cancel_run',
    'Cancel a run',
    'Ends a running run you started. The rows suggested so far stay for review in the map editor.',
    { ...where, run_id: runId },
    WRITE,
    cancelRun,
  );
}
