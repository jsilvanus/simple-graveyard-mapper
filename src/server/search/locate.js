import { estimatePlace, pairRows, placeRange } from '../../shared/svg/index.js';
import { denyKeysFor, isDenied } from '../graves/denied.js';

/**
 * Locate a grave code on the published map. Reads the derived index
 * (idx_lines, idx_grave_points) and the grave rows of that place.
 *
 * Public callers get null (a plain 404) when the code is hidden, denied, has no
 * active grave, or its line is not on the map. Staff get the same shape plus
 * `reason` and the grave rows, names included.
 */

/**
 * @typedef {{ section: string, line: number, place: number, slot: 'a' | 'b' | null }} Code
 */

/**
 * @param {import('pg').PoolClient} client a transaction with the tenant set
 * @param {string} graveyardId
 * @param {Code} code parsed canonical code
 * @param {{ staff?: boolean }} [options]
 * @returns {Promise<Record<string, unknown> | null>}
 */
export async function locateGrave(client, graveyardId, code, { staff = false } = {}) {
  const { section, line, place, slot } = code;

  const lineResult = await client.query(
    `SELECT id, section, line, side, points, start_index, end_index, grave_count, midline,
            place_from, place_to
       FROM idx_lines WHERE graveyard_id = $1 AND section = $2 AND line = $3`,
    [graveyardId, section, line],
  );
  const pointResult = await client.query(
    `SELECT section, line, place, slot, x, y FROM idx_grave_points
      WHERE graveyard_id = $1 AND section = $2 AND line = $3 AND place = $4`,
    [graveyardId, section, line, place],
  );
  const graveResult = await client.query(
    `SELECT id, grave_code, slot, name, status,
            to_char(birth_date, 'YYYY-MM-DD') AS birth_date, birth_year,
            to_char(death_date, 'YYYY-MM-DD') AS death_date, death_year
       FROM graves WHERE graveyard_id = $1 AND section = $2 AND line = $3 AND place = $4
      ORDER BY grave_code, id`,
    [graveyardId, section, line, place],
  );
  const keys = [...new Set(graveResult.rows.flatMap((row) => denyKeysFor(row.grave_code)))];
  const deniedResult = await client.query(
    `SELECT grave_code FROM denied_codes WHERE graveyard_id = $1 AND grave_code = ANY($2::text[])`,
    [graveyardId, keys],
  );
  const denied = new Set(deniedResult.rows.map((row) => row.grave_code));

  const graves = graveResult.rows.map((row) => ({
    ...row,
    denied: isDenied(denied, row.grave_code),
  }));
  const countable = graves.filter((g) => g.status === 'active' && !g.denied);
  const matching = graves.filter((g) => slot === null || g.slot === slot);
  const visible = matching.filter((g) => g.status === 'active' && !g.denied);

  const lines = lineResult.rows.map((r) => ({
    id: r.id,
    section: r.section,
    line: r.line,
    side: r.side,
    points: r.points,
    start: r.start_index,
    end: r.end_index,
    count: r.grave_count,
    midline: r.midline,
    placeFrom: r.place_from,
    placeTo: r.place_to,
  }));
  const pair = lines.length > 0 ? pairRows(lines, section, line) : null;

  let reason = null;
  if (!pair) {
    reason = 'line_not_on_map';
  } else if (visible.length === 0) {
    reason = matching.some((g) => g.status === 'hidden') ? 'hidden' : 'denied';
    if (matching.length === 0) reason = 'no_grave';
  }

  const publicMissing = !pair || visible.length === 0;
  if (publicMissing && !staff) return null;

  // Single rows (pieces) keep the ones whose own range holds the place. When none
  // does, every row of the line is kept. Pair rows keep the old place-range filter.
  const holdsPlace = (r) =>
    r.placeFrom == null || r.placeTo == null || (place >= r.placeFrom && place <= r.placeTo);
  const singles = lines.filter((r) => r.side === 'single');
  const singleHolds = (r) => {
    const range = placeRange(r);
    return range !== null && place >= range.from && place <= range.to;
  };
  const noSingleHolds = singles.length > 0 && !singles.some(singleHolds);
  const rowsForPlace = noSingleHolds
    ? lines
    : lines.filter((r) => (r.side === 'single' ? singleHolds(r) : holdsPlace(r)));
  const sideOrder = { a: 0, b: 1, single: 2 };
  const sides = [...new Set(rowsForPlace.map((r) => r.side).filter(Boolean))].sort(
    (x, y) => (sideOrder[x] ?? 3) - (sideOrder[y] ?? 3),
  );

  let estimate = { kind: null, point: null, reason: null };
  if (pair) {
    const manualPoints = pointResult.rows.map((r) => ({
      section: r.section,
      line: r.line,
      place: r.place,
      slot: r.slot,
      x: r.x,
      y: r.y,
    }));
    // The slot is a burial depth and does not move the point: all depths share one position.
    estimate = estimatePlace(pair, place, { manualPoints });
  }
  if (!reason && estimate.reason) reason = estimate.reason;

  const body = {
    section,
    line,
    place,
    slot,
    sides,
    row_ids: rowsForPlace.map((r) => r.id).filter(Boolean),
    point: estimate.point ? { x: estimate.point.x, y: estimate.point.y } : null,
    point_kind: estimate.kind ?? 'none',
    burials_at_place: countable.length,
  };
  if (!staff) return body;
  return {
    ...body,
    reason,
    graves: graves.map((g) => ({
      id: g.id,
      grave_code: g.grave_code,
      slot: g.slot,
      name: g.name,
      status: g.status,
      denied: g.denied,
      birth: g.birth_date ?? (g.birth_year != null ? String(g.birth_year) : null),
      death: g.death_date ?? (g.death_year != null ? String(g.death_year) : null),
    })),
  };
}

/**
 * Graves whose line is not in the published index, grouped by line.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @returns {Promise<Array<{ section: string, line: number, grave_count: number }>>}
 */
export async function missingLines(client, graveyardId) {
  const { rows } = await client.query(
    `SELECT g.section, g.line, count(*)::int AS grave_count
       FROM graves g
      WHERE g.graveyard_id = $1
        AND g.status = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM idx_lines l
           WHERE l.graveyard_id = g.graveyard_id AND l.section = g.section AND l.line = g.line)
      GROUP BY g.section, g.line
      ORDER BY g.section, g.line`,
    [graveyardId],
  );
  return rows;
}
