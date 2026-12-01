/**
 * Hide requests and error reports: storage, the staff inbox and decisions.
 * Every function runs inside the caller's tenant transaction. Audit rows carry
 * the grave code, decision and verification only: never contact data, reason,
 * message or staff note (docs/implementation-plan.md, section 4).
 */
import { record } from '../audit/audit.js';
import { canonicalCode, setGraveStatus } from '../graves/service.js';
import { HttpError } from '../middleware/errors.js';

const LIST_LIMIT = 200;

/** Status filters the inbox accepts. `closed` means accepted or declined. */
export const HIDE_FILTERS = ['open', 'accepted', 'declined', 'closed', 'all'];
export const ERROR_FILTERS = ['open', 'closed', 'all'];

/**
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, input: { grave_code: string, reason: string, contact_email: string, contact_phone?: string } }} args
 * @returns {Promise<string>} the new request id
 */
export async function createHideRequest(client, { tenantId, graveyardId, input }) {
  const { rows } = await client.query(
    `INSERT INTO hide_requests
       (tenant_id, graveyard_id, grave_code, reason, contact_email, contact_phone)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [
      tenantId,
      graveyardId,
      input.grave_code,
      input.reason,
      input.contact_email,
      input.contact_phone ?? null,
    ],
  );
  return rows[0].id;
}

/**
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, input: { grave_code?: string, location?: { x: number, y: number } | null, message: string, contact_email?: string } }} args
 * @returns {Promise<string>}
 */
export async function createErrorReport(client, { tenantId, graveyardId, input }) {
  const { rows } = await client.query(
    `INSERT INTO error_reports
       (tenant_id, graveyard_id, grave_code, location, message, contact_email)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [
      tenantId,
      graveyardId,
      input.grave_code ?? null,
      input.location ? JSON.stringify(input.location) : null,
      input.message,
      input.contact_email ?? null,
    ],
  );
  return rows[0].id;
}

const HIDE_COLUMNS = `id, grave_code, reason, contact_email, contact_phone, status, verification,
  staff_note, handled_by, handled_at, contact_cleared_at, created_at`;
const ERROR_COLUMNS = `id, grave_code, location, message, contact_email, status,
  staff_note, handled_by, handled_at, contact_cleared_at, created_at`;

/**
 * SQL condition for a hide-request filter. Only values in HIDE_FILTERS are
 * accepted, so the text below is never built from input.
 *
 * @param {string} filter
 * @returns {string} a condition, or '' for all rows
 */
function hideStatusClause(filter) {
  if (!HIDE_FILTERS.includes(filter)) throw new HttpError(400, 'unknown status filter');
  if (filter === 'all') return '';
  if (filter === 'closed') return "AND status IN ('accepted', 'declined')";
  return `AND status = '${filter}'`;
}

/**
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} filter one of HIDE_FILTERS
 */
export async function listHideRequests(client, graveyardId, filter) {
  const clause = hideStatusClause(filter);
  const { rows } = await client.query(
    `SELECT ${HIDE_COLUMNS} FROM hide_requests
      WHERE graveyard_id = $1 ${clause}
      ORDER BY created_at DESC, id LIMIT ${LIST_LIMIT}`,
    [graveyardId],
  );
  return rows;
}

/**
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} filter one of ERROR_FILTERS
 */
export async function listErrorReports(client, graveyardId, filter) {
  const clause =
    filter === 'all' ? '' : `AND status = '${filter === 'closed' ? 'closed' : 'open'}'`;
  const { rows } = await client.query(
    `SELECT ${ERROR_COLUMNS} FROM error_reports
      WHERE graveyard_id = $1 ${clause}
      ORDER BY created_at DESC, id LIMIT ${LIST_LIMIT}`,
    [graveyardId],
  );
  return rows;
}

/**
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} id
 */
export async function getHideRequest(client, graveyardId, id) {
  const { rows } = await client.query(
    `SELECT ${HIDE_COLUMNS} FROM hide_requests WHERE id = $1 AND graveyard_id = $2`,
    [id, graveyardId],
  );
  if (!rows[0]) throw new HttpError(404, 'Request not found');
  return rows[0];
}

/**
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} id
 */
export async function getErrorReport(client, graveyardId, id) {
  const { rows } = await client.query(
    `SELECT ${ERROR_COLUMNS} FROM error_reports WHERE id = $1 AND graveyard_id = $2`,
    [id, graveyardId],
  );
  if (!rows[0]) throw new HttpError(404, 'Report not found');
  return rows[0];
}

/**
 * Graves a request for `code` covers. A code with a slot covers that slot only;
 * a code without a slot covers the place's a and b slots too (the rule of the
 * deny list, graves/denied.js).
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} code canonical code
 * @returns {Promise<{ id: string }[]>} active graves to hide
 */
async function gravesCoveredBy(client, graveyardId, code) {
  const hasSlot = code.split('.').length === 4;
  const { rows } = await client.query(
    `SELECT id FROM graves
      WHERE graveyard_id = $1 AND status = 'active'
        AND (grave_code = $2 OR ($3::boolean AND starts_with(grave_code, $2 || '.')))`,
    [graveyardId, code, !hasSlot],
  );
  return rows;
}

/**
 * Accepts or declines an open hide request. Accepting hides the covered active
 * graves through the graves service in the same transaction. Closed requests
 * cannot be decided again.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, id: string, actorSub: string, decision: 'accept' | 'decline', verification?: string | null, note?: string }} input
 * @returns {Promise<{ request: object, hidden: number }>}
 */
export async function decideHideRequest(client, input) {
  const current = await client.query(
    `SELECT id, grave_code, status FROM hide_requests
      WHERE id = $1 AND graveyard_id = $2 FOR UPDATE`,
    [input.id, input.graveyardId],
  );
  const found = current.rows[0];
  if (!found) throw new HttpError(404, 'Request not found');
  if (found.status !== 'open') throw new HttpError(409, 'This request is already closed');

  const code = canonicalCode(found.grave_code);
  let hidden = 0;
  if (input.decision === 'accept') {
    for (const grave of await gravesCoveredBy(client, input.graveyardId, code)) {
      await setGraveStatus(client, input.graveyardId, grave.id, 'hidden');
      hidden += 1;
    }
  }
  const status = input.decision === 'accept' ? 'accepted' : 'declined';
  const { rows } = await client.query(
    `UPDATE hide_requests
        SET status = $2, verification = $3, staff_note = $4, handled_by = $5, handled_at = now()
      WHERE id = $1
      RETURNING ${HIDE_COLUMNS}`,
    [input.id, status, input.verification ?? null, input.note ?? null, input.actorSub],
  );
  await record(client, {
    tenantId: input.tenantId,
    graveyardId: input.graveyardId,
    actorSub: input.actorSub,
    action: input.decision === 'accept' ? 'request.hide_accept' : 'request.hide_decline',
    target: `hide-request:${input.id}`,
    before: { status: 'open' },
    after: {
      code,
      decision: input.decision,
      verification: input.verification ?? null,
      hidden,
    },
  });
  return { request: rows[0], hidden };
}

/**
 * Closes an open error report. Closed reports cannot be reopened.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, id: string, actorSub: string, note?: string }} input
 */
export async function closeErrorReport(client, input) {
  const current = await client.query(
    `SELECT id, grave_code, status FROM error_reports
      WHERE id = $1 AND graveyard_id = $2 FOR UPDATE`,
    [input.id, input.graveyardId],
  );
  const found = current.rows[0];
  if (!found) throw new HttpError(404, 'Report not found');
  if (found.status !== 'open') throw new HttpError(409, 'This report is already closed');

  const { rows } = await client.query(
    `UPDATE error_reports
        SET status = 'closed', staff_note = $2, handled_by = $3, handled_at = now()
      WHERE id = $1
      RETURNING ${ERROR_COLUMNS}`,
    [input.id, input.note ?? null, input.actorSub],
  );
  await record(client, {
    tenantId: input.tenantId,
    graveyardId: input.graveyardId,
    actorSub: input.actorSub,
    action: 'request.error_close',
    target: `error-report:${input.id}`,
    before: { status: 'open' },
    after: { status: 'closed', code: found.grave_code ?? null },
  });
  return rows[0];
}
