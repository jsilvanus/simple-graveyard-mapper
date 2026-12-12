import { index, diff as diffDocuments, serialize } from '../../shared/svg/index.js';
import { HttpError } from '../middleware/errors.js';
import { emptyMapSvg, inspectStored, prepareSvg, sha256Hex } from './documents.js';

/**
 * Map storage: working copies, published versions, rollback and the index.
 * Every function runs on a client inside withTenant, so RLS applies.
 * Callers record audit events; this module never returns SVG text to audit.
 */

/**
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @returns {Promise<{ svg: string, lock_version: number, base_version_no: number | null, updated_by: string, updated_at: Date } | null>}
 */
export async function findWorking(client, graveyardId) {
  const { rows } = await client.query(
    `SELECT svg, lock_version, base_version_no, updated_by, updated_at
       FROM map_working_copies WHERE graveyard_id = $1`,
    [graveyardId],
  );
  return rows[0] ?? null;
}

/**
 * Writes the working copy. With `expectedLock` set, a mismatch is a 409
 * (another save came first). Each write bumps lock_version.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userSub: string, svg: string,
 *   expectedLock?: number, baseVersionNo?: number }} input
 * @returns {Promise<{ lock_version: number, base_version_no: number | null, before: { lock_version: number, base_version_no: number | null } }>}
 */
export async function writeWorking(
  client,
  { tenantId, graveyardId, userSub, svg, expectedLock, baseVersionNo },
) {
  // SYNCHRONIZATION: Optimistic Locking
  // ===================================
  // Multiple users can edit the same working copy simultaneously.
  // We use optimistic locking (no pessimistic locks) to detect conflicts:
  //
  // 1. User A loads working copy: lock_version = 5
  // 2. User B loads working copy: lock_version = 5
  // 3. User A saves: expectedLock=5 matches current → succeeds, lock_version becomes 6
  // 4. User B saves: expectedLock=5 doesn't match current (now 6) → 409 conflict
  // 5. User B must choose: reload (get A's version) or keep mine (overwrite A's)
  //
  // Benefits:
  // - No database locks held (scales to many concurrent editors)
  // - Conflicts are rare (usually single editor per map)
  // - Explicit conflict resolution (users know if changes were overwritten)

  // BACKWARDS COMPATIBILITY: User Tracking
  // ======================================
  // The updated_by field tracks who made each save.
  // - Existing working copies may have NULL or old values (pre-implementation)
  // - New saves always capture current user (req.user.sub)
  // - Older records remain unchanged (no migration needed)
  // - Audit trail grows progressively as users make edits
  // - Display of "last edited by" handles NULL gracefully

  const { rows } = await client.query(
    `SELECT lock_version, base_version_no, updated_by, updated_at 
     FROM map_working_copies
      WHERE graveyard_id = $1 FOR UPDATE`,
    [graveyardId],
  );
  const current = rows[0] ?? null;
  const currentLock = current ? current.lock_version : 0;
  if (expectedLock !== undefined && expectedLock !== currentLock) {
    throw staleLock(currentLock);
  }

  if (!current) {
    const inserted = await client
      .query(
        `INSERT INTO map_working_copies
           (graveyard_id, tenant_id, svg, lock_version, base_version_no, updated_by)
         VALUES ($1, $2, $3, 1, $4, $5)
         RETURNING lock_version, base_version_no`,
        [graveyardId, tenantId, svg, baseVersionNo ?? null, userSub],
      )
      .catch((err) => {
        // A concurrent first save won the insert.
        if (err && err.code === '23505') throw staleLock(1);
        throw err;
      });
    return {
      lock_version: inserted.rows[0].lock_version,
      base_version_no: inserted.rows[0].base_version_no,
      before: { lock_version: 0, base_version_no: null },
    };
  }

  const { rows: updated } = await client.query(
    `UPDATE map_working_copies
        SET svg = $2,
            lock_version = lock_version + 1,
            base_version_no = COALESCE($3, base_version_no),
            updated_by = $4,
            updated_at = now()
      WHERE graveyard_id = $1
      RETURNING lock_version, base_version_no`,
    [graveyardId, svg, baseVersionNo ?? null, userSub],
  );
  return {
    lock_version: updated[0].lock_version,
    base_version_no: updated[0].base_version_no,
    before: { lock_version: current.lock_version, base_version_no: current.base_version_no },
  };
}

/** @param {number} currentLock */
function staleLock(currentLock) {
  return new HttpError(409, 'The working copy changed since you loaded it', {
    details: { lock_version: currentLock },
  });
}

/**
 * Publishes the working copy as the next version. Validation errors refuse the
 * publish with 422 and write nothing. Otherwise the version row and the index
 * are written in the caller's transaction.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userSub: string, note: string }} input
 */
export async function publishWorking(client, { tenantId, graveyardId, userSub, note }) {
  const { rows } = await client.query(
    'SELECT svg, lock_version FROM map_working_copies WHERE graveyard_id = $1 FOR UPDATE',
    [graveyardId],
  );
  if (!rows[0]) throw new HttpError(409, 'There is no working copy to publish');

  const { doc, validation } = inspectStored(rows[0].svg);
  if (validation.errors.length > 0) {
    throw new HttpError(422, 'The map has validation errors and was not published', {
      details: { errors: validation.errors, warnings: validation.warnings },
    });
  }

  const text = serialize(doc);
  const sha256 = sha256Hex(text);
  const { rows: next } = await client.query(
    `SELECT COALESCE(MAX(version_no), 0) + 1 AS version_no FROM map_versions WHERE graveyard_id = $1`,
    [graveyardId],
  );
  const versionNo = next[0].version_no;
  const { rows: inserted } = await client.query(
    `INSERT INTO map_versions
       (tenant_id, graveyard_id, version_no, svg, sha256, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, version_no, sha256, note, created_by, created_at`,
    [tenantId, graveyardId, versionNo, text, sha256, note, userSub],
  );
  await rebuildIndex(client, { tenantId, graveyardId, versionNo, doc });
  await client.query('UPDATE map_working_copies SET base_version_no = $2 WHERE graveyard_id = $1', [
    graveyardId,
    versionNo,
  ]);
  return { version: inserted[0], sha256, warnings: validation.warnings };
}

/**
 * Replaces the index rows of the graveyard with the rows of `doc`.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, versionNo: number, doc: any }} input
 */
export async function rebuildIndex(client, { tenantId, graveyardId, versionNo, doc }) {
  const rows = index(doc);
  for (const table of ['idx_sections', 'idx_lines', 'idx_grave_points', 'idx_features']) {
    await client.query(`DELETE FROM ${table} WHERE graveyard_id = $1`, [graveyardId]);
  }
  const base = [tenantId, graveyardId, versionNo];

  for (const s of rows.sections) {
    await client.query(
      `INSERT INTO idx_sections (tenant_id, graveyard_id, version_no, id, section, tag, points, d, bbox)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [...base, s.id, s.section, s.tag, json(s.points), s.d, json(s.bbox)],
    );
  }
  for (const l of rows.lines) {
    await client.query(
      `INSERT INTO idx_lines (tenant_id, graveyard_id, version_no, id, section, line, side, points,
                              start_index, end_index, grave_count, midline, place_from, place_to)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        ...base,
        l.id,
        l.section,
        l.line,
        l.side,
        json(l.points),
        l.start,
        l.end,
        l.count,
        json(l.midline),
        l.placeFrom,
        l.placeTo,
      ],
    );
  }
  for (const g of rows.gravePoints) {
    await client.query(
      `INSERT INTO idx_grave_points (tenant_id, graveyard_id, version_no, id, section, line, place, slot, x, y)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [...base, g.id, g.section, g.line, g.place, g.slot, g.x, g.y],
    );
  }
  for (const f of rows.features) {
    await client.query(
      `INSERT INTO idx_features (tenant_id, graveyard_id, version_no, id, layer, kind, feature, name,
                                 tag, points, d, cx, cy, r)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        ...base,
        f.id,
        f.layer,
        f.kind,
        f.feature,
        f.name,
        f.tag,
        json(f.points),
        f.d,
        f.cx,
        f.cy,
        f.r,
      ],
    );
  }
}

/** @param {unknown} value @returns {string | null} */
function json(value) {
  return value === null || value === undefined ? null : JSON.stringify(value);
}

/**
 * Lists versions, newest first, without their SVG.
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 */
export async function listVersions(client, graveyardId) {
  const { rows } = await client.query(
    `SELECT version_no, sha256, note, created_by, created_at
       FROM map_versions WHERE graveyard_id = $1 ORDER BY version_no DESC`,
    [graveyardId],
  );
  return rows;
}

/**
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {number} versionNo
 */
export async function findVersion(client, graveyardId, versionNo) {
  const { rows } = await client.query(
    `SELECT version_no, svg, sha256, note, created_by, created_at
       FROM map_versions WHERE graveyard_id = $1 AND version_no = $2`,
    [graveyardId, versionNo],
  );
  return rows[0] ?? null;
}

/**
 * Parsed document for a reference: 'working' or a version number. A missing
 * working copy reads as the empty map.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {'working' | number} ref
 */
export async function loadDocument(client, graveyardId, ref) {
  if (ref === 'working') {
    const working = await findWorking(client, graveyardId);
    return inspectStored(working ? working.svg : emptyMapSvg()).doc;
  }
  const version = await findVersion(client, graveyardId, ref);
  if (!version) throw new HttpError(404, `Version ${ref} not found`);
  return inspectStored(version.svg).doc;
}

/**
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {'working' | number} from
 * @param {'working' | number} to
 */
export async function diffRefs(client, graveyardId, from, to) {
  const a = await loadDocument(client, graveyardId, from);
  const b = await loadDocument(client, graveyardId, to);
  return diffDocuments(a, b);
}

/**
 * Copies a published version into the working copy. Versions are kept.
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userSub: string, versionNo: number }} input
 */
export async function rollbackToVersion(client, { tenantId, graveyardId, userSub, versionNo }) {
  const version = await findVersion(client, graveyardId, versionNo);
  if (!version) throw new HttpError(404, `Version ${versionNo} not found`);
  return writeWorking(client, {
    tenantId,
    graveyardId,
    userSub,
    svg: version.svg,
    baseVersionNo: versionNo,
  });
}

/**
 * Stores a prepared SVG (parsed, sanitized and serialized) as the working copy.
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userSub: string, svgText: string, expectedLock?: number }} input
 */
export async function saveWorkingText(
  client,
  { tenantId, graveyardId, userSub, svgText, expectedLock },
) {
  const prepared = prepareSvg(svgText);
  const saved = await writeWorking(client, {
    tenantId,
    graveyardId,
    userSub,
    svg: prepared.text,
    expectedLock,
  });
  return { ...saved, sha256: sha256Hex(prepared.text), validation: prepared.validation };
}

/**
 * Save working copy as a draft snapshot.
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userSub: string, svgText?: string, note?: string }} input
 * @returns {Promise<{ id: string, draft_no: number, sha256: string, validation: any }>}
 */
export async function saveDraft(client, { tenantId, graveyardId, userSub, svgText, note = '' }) {
  let svg;
  let validation;
  if (svgText) {
    const prepared = prepareSvg(svgText);
    svg = prepared.text;
    validation = prepared.validation;
  } else {
    // Use current working copy
    const working = await findWorking(client, graveyardId);
    if (!working) throw new HttpError(409, 'No working copy to save as draft');
    svg = working.svg;
    const { validation: v } = inspectStored(svg);
    validation = v;
  }

  const { rows: next } = await client.query(
    `SELECT COALESCE(MAX(draft_no), 0) + 1 AS draft_no FROM map_drafts WHERE graveyard_id = $1`,
    [graveyardId],
  );
  const draftNo = next[0].draft_no;
  const sha = sha256Hex(svg);

  const { rows: inserted } = await client.query(
    `INSERT INTO map_drafts
       (tenant_id, graveyard_id, draft_no, svg, sha256, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, draft_no, created_by, created_at`,
    [tenantId, graveyardId, draftNo, svg, sha, note, userSub],
  );

  return { ...inserted[0], sha256: sha, validation };
}

/**
 * List all draft versions for a graveyard.
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @returns {Promise<Array<{ id: string, draft_no: number, sha256: string, note: string, created_by: string, created_at: Date }>>}
 */
export async function listDrafts(client, graveyardId) {
  const { rows } = await client.query(
    `SELECT id, draft_no, sha256, note, created_by, created_at
       FROM map_drafts WHERE graveyard_id = $1 ORDER BY draft_no DESC`,
    [graveyardId],
  );
  return rows;
}

/**
 * Get a specific draft.
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {number} draftNo
 * @returns {Promise<{ id: string, svg: string, draft_no: number, sha256: string, note: string, created_by: string, created_at: Date } | null>}
 */
export async function findDraft(client, graveyardId, draftNo) {
  const { rows } = await client.query(
    `SELECT id, svg, draft_no, sha256, note, created_by, created_at
       FROM map_drafts WHERE graveyard_id = $1 AND draft_no = $2`,
    [graveyardId, draftNo],
  );
  return rows[0] || null;
}

/**
 * Publish a draft version (creates a published version from the draft).
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userSub: string, draftNo: number, note: string }} input
 */
export async function publishDraft(client, { tenantId, graveyardId, userSub, draftNo, note }) {
  const draft = await findDraft(client, graveyardId, draftNo);
  if (!draft) throw new HttpError(404, `Draft ${draftNo} not found`);

  const { doc, validation } = inspectStored(draft.svg);
  if (validation.errors.length > 0) {
    throw new HttpError(422, 'The draft has validation errors and was not published', {
      details: { errors: validation.errors, warnings: validation.warnings },
    });
  }

  const text = serialize(doc);
  const sha256 = sha256Hex(text);
  const { rows: next } = await client.query(
    `SELECT COALESCE(MAX(version_no), 0) + 1 AS version_no FROM map_versions WHERE graveyard_id = $1`,
    [graveyardId],
  );
  const versionNo = next[0].version_no;

  const { rows: inserted } = await client.query(
    `INSERT INTO map_versions
       (tenant_id, graveyard_id, version_no, svg, sha256, note, created_by, published_from_draft_no)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, version_no, sha256, note, created_by, created_at`,
    [tenantId, graveyardId, versionNo, text, sha256, note, userSub, draftNo],
  );

  await rebuildIndex(client, { tenantId, graveyardId, versionNo, doc });
  await client.query('UPDATE map_working_copies SET base_version_no = $2 WHERE graveyard_id = $1', [
    graveyardId,
    versionNo,
  ]);

  return { version: inserted[0], sha256, warnings: validation.warnings };
}
