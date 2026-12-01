import { denyKeysSql } from '../graves/denied.js';
import { SEARCH_PAGE_SIZE, encodeSearchCursor } from './query.js';

/**
 * Public name search over the graves of one graveyard. Only active graves
 * whose code is not on the deny list are returned. The deny rule is applied in
 * SQL through `denyKeysSql`, the SQL form of `denyKeysFor` in graves/denied.js,
 * so a grave is excluded when one of its keys is an entry (wildcards included).
 *
 * Word matching: every query word must be a prefix of some word of the stored
 * name. Words are runs of letters or digits, lowercased, the same split as
 * `queryWords` in query.js.
 */

/**
 * @param {import('pg').PoolClient} client a transaction with the tenant set
 * @param {string} graveyardId
 * @param {ReturnType<import('./query.js').parseSearchQuery>} query
 * @param {{ section?: string | null, pageSize?: number }} [options] section: exact match
 *   on the section code (MCP filter); pageSize defaults to SEARCH_PAGE_SIZE
 * @returns {Promise<{ results: Array<{ name: string, birth: string | null, death: string | null, grave_code: string }>, next_cursor: string | null }>}
 */
export async function searchGraves(
  client,
  graveyardId,
  query,
  { section = null, pageSize = SEARCH_PAGE_SIZE } = {},
) {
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
             AND d.grave_code = ANY(${denyKeysSql('g')}))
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
        AND ($11::text IS NULL OR g.section = $11)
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
      pageSize + 1,
      section,
    ],
  );

  const hasMore = rows.length > pageSize;
  const page = hasMore ? rows.slice(0, pageSize) : rows;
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
