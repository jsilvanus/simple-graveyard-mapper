/**
 * Grave records for staff: listing with cursor pagination, hide and unhide,
 * and the deny list. Each change runs inside the caller's tenant transaction.
 */
import { HttpError } from '../middleware/errors.js';
import { formatGraveCode, parseGraveCode } from '../../shared/svg/graveCode.js';
import { denyKeysFor, denyKeysSql } from './denied.js';

export const PAGE_SIZE = 50;

/**
 * Cursor is the last (grave_code, id) of the previous page, base64url JSON.
 *
 * @param {string | undefined} value
 * @returns {{ grave_code: string, id: string } | null}
 */
export function decodeCursor(value) {
  if (value === undefined || value === '') return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (
      typeof parsed?.grave_code === 'string' &&
      parsed.grave_code.length <= 60 &&
      /^[0-9a-f-]{36}$/i.test(parsed.id)
    ) {
      return parsed;
    }
  } catch {
    // fall through
  }
  throw new HttpError(400, 'cursor is not valid');
}

/** @param {{ grave_code: string, id: string }} last */
export function encodeCursor(last) {
  return Buffer.from(JSON.stringify({ grave_code: last.grave_code, id: last.id })).toString(
    'base64url',
  );
}

/** Escapes LIKE wildcards so user text matches literally. */
function likePrefix(text) {
  return `${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}`;
}

/**
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {{ q?: string, section?: string, line?: number, status?: string, cursor?: string }} filters
 */
export async function listGraves(client, graveyardId, filters) {
  const cursor = decodeCursor(filters.cursor);
  const { rows } = await client.query(
    `SELECT id, grave_code, section, line, place, slot, name,
            birth_date, death_date, birth_year, death_year, status, import_run_id, created_at
       FROM graves
      WHERE graveyard_id = $1
        AND ($2::text IS NULL OR section = $2)
        AND ($3::int IS NULL OR line = $3)
        AND ($4::text IS NULL OR status = $4)
        AND ($5::text IS NULL OR lower(name) LIKE lower($5) || '%' OR grave_code LIKE $5 || '%')
        AND ($6::text IS NULL OR (grave_code, id) > ($6::text, $7::uuid))
      ORDER BY grave_code, id
      LIMIT $8`,
    [
      graveyardId,
      filters.section ?? null,
      filters.line ?? null,
      filters.status ?? null,
      filters.q ? likePrefix(filters.q) : null,
      cursor?.grave_code ?? null,
      cursor?.id ?? null,
      PAGE_SIZE + 1,
    ],
  );
  const hasMore = rows.length > PAGE_SIZE;
  const graves = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const last = graves[graves.length - 1];
  return {
    graves,
    next_cursor: hasMore && last ? encodeCursor(last) : null,
  };
}

/**
 * Sets a grave hidden or active. A grave whose code is denied stays hidden.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} graveId
 * @param {'active' | 'hidden'} status
 */
export async function setGraveStatus(client, graveyardId, graveId, status) {
  const { rows } = await client.query(
    'SELECT id, status, grave_code FROM graves WHERE id = $1 AND graveyard_id = $2 FOR UPDATE',
    [graveId, graveyardId],
  );
  const before = rows[0];
  if (!before) throw new HttpError(404, 'Grave not found');
  if (status === 'active') {
    const denied = await client.query(
      'SELECT 1 FROM denied_codes WHERE graveyard_id = $1 AND grave_code = ANY($2::text[])',
      [graveyardId, denyKeysFor(before.grave_code)],
    );
    if (denied.rowCount > 0) {
      throw new HttpError(409, 'This grave code is on the deny list');
    }
  }
  await client.query('UPDATE graves SET status = $2 WHERE id = $1', [graveId, status]);
  return { before: before.status, after: status };
}

/**
 * Deny entries of a graveyard. With `withCounts`, each entry carries
 * `covered_count`: how many graves (of any status) its pattern covers.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {{ withCounts?: boolean }} [options]
 */
export async function listDeniedCodes(client, graveyardId, { withCounts = false } = {}) {
  const countColumn = withCounts
    ? `, (SELECT count(*)::int FROM graves g
           WHERE g.graveyard_id = d.graveyard_id AND d.grave_code = ANY(${denyKeysSql('g')})
         ) AS covered_count`
    : '';
  const { rows } = await client.query(
    `SELECT d.id, d.grave_code, d.reason, d.created_at${countColumn}
       FROM denied_codes d
      WHERE d.graveyard_id = $1 ORDER BY d.grave_code`,
    [graveyardId],
  );
  return rows;
}

/**
 * Canonical grave code from user input, or 400.
 *
 * @param {unknown} input
 * @returns {string}
 */
export function canonicalCode(input) {
  const parsed = parseGraveCode(input);
  if (!parsed.ok) throw new HttpError(400, `grave_code: ${parsed.message}`);
  return formatGraveCode(parsed.value).value;
}

/**
 * Adds an entry to the deny list and hides the active graves it covers in the
 * same transaction. The entry is already normalised (see parseDenyEntry).
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, code: string, reason: string, userSub: string }} input
 */
export async function addDeniedCode(client, input) {
  const inserted = await client.query(
    `INSERT INTO denied_codes (tenant_id, graveyard_id, grave_code, reason, created_by)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (graveyard_id, grave_code) DO NOTHING
     RETURNING id, grave_code, reason, created_at`,
    [input.tenantId, input.graveyardId, input.code, input.reason, input.userSub],
  );
  if (inserted.rowCount === 0) throw new HttpError(409, 'This code is already on the deny list');
  const hidden = await client.query(
    `UPDATE graves SET status = 'hidden'
      WHERE graveyard_id = $1 AND status = 'active' AND $2::text = ANY(${denyKeysSql('graves')})`,
    [input.graveyardId, input.code],
  );
  return { denied: inserted.rows[0], hidden: hidden.rowCount };
}

/**
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} code
 */
export async function removeDeniedCode(client, graveyardId, code) {
  const { rowCount } = await client.query(
    'DELETE FROM denied_codes WHERE graveyard_id = $1 AND grave_code = $2',
    [graveyardId, code],
  );
  if (rowCount === 0) throw new HttpError(404, 'Denied code not found');
}
