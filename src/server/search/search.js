import { SEARCH_PAGE_SIZE, encodeSearchCursor } from './query.js';

/**
 * Public name search over the graves of one graveyard. Only active graves
 * whose code is not on the deny list are returned. The deny rule is applied in
 * SQL with the same meaning as `isDenied` in graves/denied.js: a slotless
 * denied code also covers slots a and b, a slotted one covers only itself.
 *
 * Word matching: every query word must be a prefix of some word of the stored
 * name. Words are runs of letters or digits, lowercased, the same split as
 * `queryWords` in query.js.
 */

/**
 * @param {import('pg').PoolClient} client a transaction with the tenant set
 * @param {string} graveyardId
 * @param {ReturnType<import('./query.js').parseSearchQuery>} query
 * @returns {Promise<{ results: Array<{ name: string, birth: string | null, death: string | null, grave_code: string }>, next_cursor: string | null }>}
 */
export async function searchGraves(client, graveyardId, query) {
  const { rows } = await client.query(
    `SELECT g.id, g.name, lower(g.name) AS sort_name, g.grave_code,
            to_char(g.birth_date, 'YYYY-MM-DD') AS birth_date, g.birth_year,
            to_char(g.death_date, 'YYYY-MM-DD') AS death_date, g.death_year
       FROM graves g
      WHERE g.graveyard_id = $1
        AND g.status = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM denied_codes d
           WHERE d.graveyard_id = g.graveyard_id
             AND d.grave_code IN (
               g.grave_code,
               CASE WHEN g.slot IS NULL THEN g.grave_code ELSE left(g.grave_code, -2) END))
        AND NOT EXISTS (
          SELECT 1 FROM unnest($2::text[]) AS q(word)
           WHERE NOT EXISTS (
             SELECT 1 FROM regexp_split_to_table(lower(g.name), '[^[:alnum:]]+') AS nw(word)
              WHERE nw.word LIKE q.word || '%'))
        AND ($3::int IS NULL OR g.birth_year = $3 OR EXTRACT(YEAR FROM g.birth_date)::int = $3)
        AND ($4::date IS NULL OR g.birth_date = $4)
        AND ($5::int IS NULL OR g.death_year = $5 OR EXTRACT(YEAR FROM g.death_date)::int = $5)
        AND ($6::date IS NULL OR g.death_date = $6)
        AND ($7::text IS NULL OR (lower(g.name), g.grave_code, g.id) > ($7::text, $8::text, $9::uuid))
      ORDER BY lower(g.name), g.grave_code, g.id
      LIMIT $10`,
    [
      graveyardId,
      query.words,
      query.birth?.kind === 'year' ? query.birth.year : null,
      query.birth?.kind === 'date' ? query.birth.date : null,
      query.death?.kind === 'year' ? query.death.year : null,
      query.death?.kind === 'date' ? query.death.date : null,
      query.cursor?.n ?? null,
      query.cursor?.c ?? null,
      query.cursor?.i ?? null,
      SEARCH_PAGE_SIZE + 1,
    ],
  );

  const hasMore = rows.length > SEARCH_PAGE_SIZE;
  const page = hasMore ? rows.slice(0, SEARCH_PAGE_SIZE) : rows;
  const last = page[page.length - 1];
  return {
    results: page.map((row) => ({
      name: row.name,
      birth: row.birth_date ?? (row.birth_year != null ? String(row.birth_year) : null),
      death: row.death_date ?? (row.death_year != null ? String(row.death_year) : null),
      grave_code: row.grave_code,
    })),
    next_cursor:
      hasMore && last
        ? encodeSearchCursor({ n: last.sort_name, c: last.grave_code, i: last.id })
        : null,
  };
}
