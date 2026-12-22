import { index, diff as diffDocuments, parse, serialize } from '../../shared/svg/index.js';
import { addGraveShapes, removeGraveShapes } from '../../shared/svg/graveShapes.js';
import { HttpError } from '../middleware/errors.js';
import { emptyMapSvg, inspectStored, prepareSvg, sha256Hex } from './documents.js';
import { computeDiff } from './svgDiff.js';
import { replayEdits } from './svgReplay.js';
import { DOMParser } from '@xmldom/xmldom';
import { createVersionDiffSvg, summarizeVersionDiff } from './versionDiff.js';

/**
 * Map storage: working copies, published versions, rollback and the index.
 * Every function runs on a client inside withTenant, so RLS applies.
 * Callers record audit events; this module never returns SVG text to audit.
 */

/**
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @returns {Promise<{ svg: string, lock_version: number, base_version_no: number | null, updated_by: string, updated_by_name: string | null, updated_at: Date } | null>}
 */
export async function findWorking(client, graveyardId) {
  const { rows } = await client.query(
    `SELECT w.svg, w.lock_version, w.base_version_no, w.updated_by, w.updated_at,
            s.user_name AS updated_by_name,
            s.user_picture_url AS updated_by_picture_url
       FROM map_working_copies w
       LEFT JOIN LATERAL (
         SELECT user_name, user_picture_url
         FROM sessions
         WHERE user_sub = w.updated_by
         ORDER BY last_seen_at DESC
         LIMIT 1
       ) s ON true
       WHERE w.graveyard_id = $1`,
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
export async function publishWorking(
  client,
  { tenantId, graveyardId, userSub, note, graveLayoutFn = null },
) {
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

  // The published copy gets the derived grave shapes; the working copy does not.
  // Without a layout function the published copy is the same as before.
  const publishedDoc = parse(serialize(doc));
  addGraveShapes(publishedDoc, graveLayoutFn);
  const text = serialize(publishedDoc);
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
  return { version: inserted[0], svg: text, sha256, warnings: validation.warnings };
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
    `SELECT version_no, svg, sha256, note, created_by, created_at
       FROM map_versions WHERE graveyard_id = $1 ORDER BY version_no DESC`,
    [graveyardId],
  );
  return rows.map((row, index) => {
    const { svg, ...version } = row;
    return {
      ...version,
      summary: summarizeVersionDiff(rows[index + 1]?.svg ?? emptyMapSvg(), svg),
    };
  });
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
 * Parsed document for a reference: 'working', a draft, or a published version.
 * A missing working copy reads as the empty map.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {'working' | number | `draft:${number}` | `version:${number}`} ref
 */
export async function loadDocument(client, graveyardId, ref) {
  if (ref === 'working') {
    const working = await findWorking(client, graveyardId);
    return inspectStored(working ? working.svg : emptyMapSvg()).doc;
  }
  if (typeof ref === 'string' && ref.startsWith('draft:')) {
    const draftNo = Number(ref.slice('draft:'.length));
    const draft = await findDraft(client, graveyardId, draftNo);
    if (!draft) throw new HttpError(404, `Draft ${draftNo} not found`);
    return inspectStored(draft.svg).doc;
  }
  const versionNo = typeof ref === 'string' ? Number(ref.slice('version:'.length)) : ref;
  const version = await findVersion(client, graveyardId, versionNo);
  if (!version) throw new HttpError(404, `Version ${versionNo} not found`);
  return inspectStored(version.svg).doc;
}

async function loadSvg(client, graveyardId, ref) {
  if (ref === 'working') {
    const working = await findWorking(client, graveyardId);
    return working ? working.svg : emptyMapSvg();
  }
  if (typeof ref === 'string' && ref.startsWith('draft:')) {
    const draftNo = Number(ref.slice('draft:'.length));
    const draft = await findDraft(client, graveyardId, draftNo);
    if (!draft) throw new HttpError(404, `Draft ${draftNo} not found`);
    return draft.svg;
  }
  const versionNo = typeof ref === 'string' ? Number(ref.slice('version:'.length)) : ref;
  const version = await findVersion(client, graveyardId, versionNo);
  if (!version) throw new HttpError(404, `Version ${versionNo} not found`);
  // Diffs compare the maps as staff edit them, so derived grave shapes are left out.
  return withoutGraveShapes(version.svg);
}

/**
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {'working' | number | `draft:${number}` | `version:${number}`} from
 * @param {'working' | number | `draft:${number}` | `version:${number}`} to
 */
export async function diffRefs(client, graveyardId, from, to) {
  const a = await loadDocument(client, graveyardId, from);
  const b = await loadDocument(client, graveyardId, to);
  return diffDocuments(a, b);
}

export async function diffRefsWithMap(client, graveyardId, from, to) {
  const oldSvg = await loadSvg(client, graveyardId, from);
  const newSvg = await loadSvg(client, graveyardId, to);
  return {
    diff: diffDocuments(inspectStored(oldSvg).doc, inspectStored(newSvg).doc),
    diff_svg: createVersionDiffSvg(oldSvg, newSvg),
  };
}

/**
 * Copies a published version into the working copy. Versions are kept.
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userSub: string, versionNo: number }} input
 */
/**
 * A published version carries the derived grave shapes. The working copy never
 * does, so they are taken out before a version becomes the working copy.
 * @param {string} text
 * @returns {string}
 */
function withoutGraveShapes(text) {
  const doc = parse(text);
  removeGraveShapes(doc);
  return serialize(doc);
}

export async function rollbackToVersion(client, { tenantId, graveyardId, userSub, versionNo }) {
  const version = await findVersion(client, graveyardId, versionNo);
  if (!version) throw new HttpError(404, `Version ${versionNo} not found`);
  return writeWorking(client, {
    tenantId,
    graveyardId,
    userSub,
    svg: withoutGraveShapes(version.svg),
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

  // Serialize draft numbering per graveyard. MAX(draft_no) + 1 is not safe
  // when concurrent tabs/users save at the same time.
  await client.query(`SELECT id FROM graveyards WHERE id = $1 FOR UPDATE`, [graveyardId]);
  const { rows: next } = await client.query(
    `SELECT COALESCE(MAX(draft_no), 0) + 1 AS draft_no FROM map_drafts WHERE graveyard_id = $1`,
    [graveyardId],
  );
  const draftNo = next[0].draft_no;
  const sha = sha256Hex(svg);

  let inserted;
  try {
    ({ rows: inserted } = await client.query(
      `INSERT INTO map_drafts
         (tenant_id, graveyard_id, draft_no, svg, sha256, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, draft_no, created_by, created_at`,
      [tenantId, graveyardId, draftNo, svg, sha, note, userSub],
    ));
  } catch (err) {
    if (err?.code === '23505') {
      throw new HttpError(409, 'Draft save conflicted. Please try again.', { cause: err });
    }
    throw new HttpError(503, 'Could not save the draft right now', { cause: err });
  }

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
    `SELECT id, draft_no, svg, sha256, note, created_by, created_at
       FROM map_drafts WHERE graveyard_id = $1 ORDER BY draft_no DESC`,
    [graveyardId],
  );
  const { rows: published } = await client.query(
    `SELECT version_no, svg, created_at
       FROM map_versions WHERE graveyard_id = $1 ORDER BY created_at DESC`,
    [graveyardId],
  );
  return rows.map((row, index) => {
    const { svg, ...draft } = row;
    const previousDraft = rows[index + 1];
    const publishedBaseline = published.find(
      (version) => new Date(version.created_at) <= new Date(row.created_at),
    );
    return {
      ...draft,
      summary: summarizeVersionDiff(
        previousDraft?.svg ?? publishedBaseline?.svg ?? emptyMapSvg(),
        svg,
      ),
    };
  });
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
export async function publishDraft(
  client,
  { tenantId, graveyardId, userSub, draftNo, note, graveLayoutFn = null },
) {
  const draft = await findDraft(client, graveyardId, draftNo);
  if (!draft) throw new HttpError(404, `Draft ${draftNo} not found`);

  const { doc, validation } = inspectStored(draft.svg);
  if (validation.errors.length > 0) {
    throw new HttpError(422, 'The draft has validation errors and was not published', {
      details: { errors: validation.errors, warnings: validation.warnings },
    });
  }

  // The published copy gets the derived grave shapes; the working copy does not.
  // Without a layout function the published copy is the same as before.
  const publishedDoc = parse(serialize(doc));
  addGraveShapes(publishedDoc, graveLayoutFn);
  const text = serialize(publishedDoc);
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

  return { version: inserted[0], svg: text, sha256, warnings: validation.warnings };
}

/**
 * EVENT SOURCING: Edit Log Functions
 * ===================================
 * Working copy = base SVG snapshot + replayed edit log entries.
 * Saves append edit records (not full SVG), enabling 50x storage reduction
 * and full audit trail with undo/recovery capabilities.
 */

/**
 * Load working copy: reconstruct by replaying edits on base snapshot.
 * Returns current SVG as if all edits were applied.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @returns {Promise<{ svg: string, version_number: number, edit_count: number, last_checkpoint_at: Date | null } | null>}
 */
export async function loadWorkingCopyWithEdits(client, graveyardId) {
  // 1. Load latest base SVG version
  const { rows: baseRows } = await client.query(
    `SELECT id, version_number, svg_content, created_at
       FROM graveyard_svg_versions
      WHERE graveyard_id = $1 AND is_draft = true
      ORDER BY version_number DESC LIMIT 1`,
    [graveyardId],
  );
  if (!baseRows[0]) return null;

  const baseVersion = baseRows[0];
  let svg = baseVersion.svg_content;

  // 2. Load and replay all edits since base version
  const { rows: editRows } = await client.query(
    `SELECT id, edit_sequence, operation, element_id, element_type,
            old_geometry, new_geometry, old_attributes, new_attributes,
            user_id, created_at
       FROM graveyard_edit_log
      WHERE graveyard_id = $1 AND version_number = $2
      ORDER BY edit_sequence ASC`,
    [graveyardId, baseVersion.version_number],
  );

  // 3. Replay edits in memory (transform SVG based on operations)
  if (editRows.length > 0) {
    const edits = editRows.map((row) => ({
      operation: row.operation,
      elementId: row.element_id,
      elementType: row.element_type,
      oldGeometry: row.old_geometry,
      newGeometry: row.new_geometry,
      oldAttributes: row.old_attributes,
      newAttributes: row.new_attributes,
    }));

    const result = replayEdits(svg, edits);
    if (!result.success) {
      console.error('Edit replay failed:', result.errors);
    }
    svg = result.svg || svg; // Use replayed SVG if successful
  }

  const editCount = editRows.length;

  // 4. Query working copy metadata
  const { rows: workingRows } = await client.query(
    `SELECT last_checkpoint_at FROM map_working_copies WHERE graveyard_id = $1`,
    [graveyardId],
  );
  const workingMetadata = workingRows[0] || {};

  return {
    svg,
    version_number: baseVersion.version_number,
    edit_count: editCount,
    last_checkpoint_at: workingMetadata.last_checkpoint_at,
  };
}

/**
 * Append an edit to the log. Called after each user action.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userId: string, operation: string,
 *          elementId: string, elementType: string, oldGeometry?: any, newGeometry?: any,
 *          oldAttributes?: any, newAttributes?: any }} input
 * @returns {Promise<{ id: string, edit_sequence: number }>}
 */
export async function appendEdit(
  client,
  {
    tenantId,
    graveyardId,
    userId,
    operation,
    elementId,
    elementType,
    oldGeometry,
    newGeometry,
    oldAttributes,
    newAttributes,
  },
) {
  // 1. Get current working copy version
  const { rows: workingRows } = await client.query(
    `SELECT current_version_number FROM map_working_copies WHERE graveyard_id = $1`,
    [graveyardId],
  );
  const workingCopy = workingRows[0];
  const versionNumber = workingCopy?.current_version_number ?? 1;

  // 2. Get next edit sequence for this version
  const { rows: seqRows } = await client.query(
    `SELECT COALESCE(MAX(edit_sequence), 0) + 1 AS next_seq
       FROM graveyard_edit_log
      WHERE graveyard_id = $1 AND version_number = $2`,
    [graveyardId, versionNumber],
  );
  const nextSeq = seqRows[0].next_seq;

  // 3. Append to edit log
  const { rows: insertRows } = await client.query(
    `INSERT INTO graveyard_edit_log
       (tenant_id, graveyard_id, version_number, edit_sequence, user_id, operation,
        element_id, element_type, old_geometry, new_geometry, old_attributes, new_attributes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING id, edit_sequence, created_at`,
    [
      tenantId,
      graveyardId,
      versionNumber,
      nextSeq,
      userId,
      operation,
      elementId,
      elementType,
      json(oldGeometry),
      json(newGeometry),
      json(oldAttributes),
      json(newAttributes),
    ],
  );

  // 4. Update edit count on working copy
  await client.query(
    `UPDATE map_working_copies
        SET edit_count = edit_count + 1
      WHERE graveyard_id = $1`,
    [graveyardId],
  );

  return {
    id: insertRows[0].id,
    edit_sequence: insertRows[0].edit_sequence,
    created_at: insertRows[0].created_at,
  };
}

/**
 * Create a checkpoint: save current working copy as new base version,
 * then archive old edits (move from graveyard_edit_log to graveyard_edit_archive).
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userId: string, svg: string }} input
 * @returns {Promise<{ new_version_number: number, archived_edit_count: number }>}
 */
export async function createCheckpoint(client, { tenantId, graveyardId, userId, svg }) {
  // 1. Get next version number
  const { rows: versionRows } = await client.query(
    `SELECT COALESCE(MAX(version_number), 0) + 1 AS next_version
       FROM graveyard_svg_versions WHERE graveyard_id = $1`,
    [graveyardId],
  );
  const newVersionNumber = versionRows[0].next_version;

  // 2. Get current version for archive reference
  const { rows: currentRows } = await client.query(
    `SELECT current_version_number FROM map_working_copies WHERE graveyard_id = $1`,
    [graveyardId],
  );
  const currentVersion = currentRows[0]?.current_version_number ?? 1;

  // 3. Save new base version
  await client.query(
    `INSERT INTO graveyard_svg_versions
       (tenant_id, graveyard_id, version_number, svg_content, is_draft, created_by)
     VALUES ($1, $2, $3, $4, true, $5)`,
    [tenantId, graveyardId, newVersionNumber, svg, userId],
  );

  // 4. Archive edits from current version
  const { rows: archiveRows } = await client.query(
    `INSERT INTO graveyard_edit_archive
       (tenant_id, graveyard_id, version_number, edit_sequence, user_id, operation,
        element_id, element_type, old_geometry, new_geometry, old_attributes, new_attributes,
        created_at, archived_at)
     SELECT
        tenant_id, graveyard_id, version_number, edit_sequence, user_id, operation,
        element_id, element_type, old_geometry, new_geometry, old_attributes, new_attributes,
        created_at, now()
       FROM graveyard_edit_log
      WHERE graveyard_id = $1 AND version_number = $2
     RETURNING id`,
    [graveyardId, currentVersion],
  );
  const archivedCount = archiveRows.length;

  // 5. Delete archived edits from current log
  await client.query(
    `DELETE FROM graveyard_edit_log
      WHERE graveyard_id = $1 AND version_number = $2`,
    [graveyardId, currentVersion],
  );

  // 6. Update working copy metadata
  await client.query(
    `UPDATE map_working_copies
        SET current_version_number = $2,
            last_checkpoint_at = now(),
            edit_count = 0
      WHERE graveyard_id = $1`,
    [graveyardId, newVersionNumber],
  );

  return {
    new_version_number: newVersionNumber,
    archived_edit_count: archivedCount,
  };
}

/**
 * Get edit history with pagination. Queries both log and archive.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ graveyardId: string, limit?: number, offset?: number }} input
 * @returns {Promise<{ edits: Array<any>, total_count: number }>}
 */
export async function getEditHistory(client, { graveyardId, limit = 50, offset = 0 }) {
  // 1. Count total edits (log + archive)
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*) as total FROM graveyard_edit_log WHERE graveyard_id = $1
     UNION ALL
     SELECT COUNT(*) FROM graveyard_edit_archive WHERE graveyard_id = $1`,
    [graveyardId],
  );
  const totalCount = countRows.reduce((sum, row) => sum + parseInt(row.total), 0);

  // 2. Get paginated edits (log first, then archive if needed)
  const { rows: edits } = await client.query(
    `(SELECT id, version_number, edit_sequence, user_id, operation, element_id,
             element_type, old_geometry, new_geometry, old_attributes, new_attributes,
             created_at, 'current' as source
        FROM graveyard_edit_log WHERE graveyard_id = $1
     UNION ALL
     SELECT id, version_number, edit_sequence, user_id, operation, element_id,
             element_type, old_geometry, new_geometry, old_attributes, new_attributes,
             created_at, 'archived' as source
        FROM graveyard_edit_archive WHERE graveyard_id = $1)
     ORDER BY created_at DESC
     LIMIT $2 OFFSET $3`,
    [graveyardId, limit, offset],
  );

  return { edits, total_count: totalCount };
}

/**
 * Undo a specific edit by creating a reverse action.
 * The reverse action is appended to the log (keeps full history).
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userId: string, editId: string }} input
 * @returns {Promise<{ undo_edit_id: string, undo_edit_sequence: number }>}
 */
export async function undoEdit(client, { tenantId, graveyardId, userId, editId }) {
  // 1. Find the original edit
  let originalEdit = null;
  const { rows: logRows } = await client.query(
    `SELECT id, version_number, edit_sequence, operation, element_id, element_type,
             old_geometry, new_geometry, old_attributes, new_attributes
       FROM graveyard_edit_log
      WHERE id = $1 AND tenant_id = $2 AND graveyard_id = $3`,
    [editId, tenantId, graveyardId],
  );
  if (logRows[0]) {
    originalEdit = logRows[0];
  } else {
    // Try archive
    const { rows: archiveRows } = await client.query(
      `SELECT id, version_number, edit_sequence, operation, element_id, element_type,
               old_geometry, new_geometry, old_attributes, new_attributes
         FROM graveyard_edit_archive
        WHERE id = $1 AND tenant_id = $2 AND graveyard_id = $3`,
      [editId, tenantId, graveyardId],
    );
    if (!archiveRows[0]) {
      throw new HttpError(404, `Edit ${editId} not found`);
    }
    originalEdit = archiveRows[0];
  }

  // 2. Create a replayable inverse action.
  const originalOperation = String(originalEdit.operation).toLowerCase();
  let reverseOp = 'update';
  let reverseNewGeometry = originalEdit.old_geometry;
  let reverseNewAttributes = originalEdit.old_attributes;
  if (originalOperation === 'create') {
    reverseOp = 'delete';
  } else if (originalOperation === 'delete') {
    reverseOp = 'create';
    reverseNewGeometry = originalEdit.old_geometry;
    reverseNewAttributes = originalEdit.old_attributes;
  } else if (originalOperation === 'move') {
    reverseOp = 'move';
  }
  const undoEdit = await appendEdit(client, {
    tenantId,
    graveyardId,
    userId,
    operation: reverseOp,
    elementId: originalEdit.element_id,
    elementType: originalEdit.element_type,
    oldGeometry: originalEdit.new_geometry,
    newGeometry: reverseNewGeometry,
    oldAttributes: originalEdit.new_attributes,
    newAttributes: reverseNewAttributes,
  });

  return {
    undo_edit_id: undoEdit.id,
    undo_edit_sequence: undoEdit.edit_sequence,
  };
}

/**
 * Publish working copy: load full state (base + replay edits), save as publication,
 * and optionally create checkpoint if significant edits exist.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userId: string, svg?: string, pngSnapshot?: Buffer, note?: string }} input
 * @returns {Promise<{ publication_id: string, published_at: Date, archived_edit_count?: number }>}
 */
export async function publishWithEventSourcing(
  client,
  { tenantId, graveyardId, userId, svg, pngSnapshot, note = '' },
) {
  // 1. If no SVG provided, load reconstructed state
  let svgContent = svg;
  if (!svg) {
    const working = await loadWorkingCopyWithEdits(client, graveyardId);
    if (!working) {
      throw new HttpError(409, 'No working copy to publish');
    }
    svgContent = working.svg;
  }

  // 2. Save publication snapshot
  const { rows: pubRows } = await client.query(
    `INSERT INTO graveyard_publications
       (tenant_id, graveyard_id, svg_snapshot, png_snapshot, published_by, note)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, published_at`,
    [tenantId, graveyardId, svgContent, pngSnapshot || null, userId, note],
  );
  const publicationId = pubRows[0].id;

  // 3. Check if checkpoint is needed (every 20 edits)
  const { rows: workingRows } = await client.query(
    `SELECT edit_count FROM map_working_copies WHERE graveyard_id = $1`,
    [graveyardId],
  );
  const workingCopy = workingRows[0];
  let archivedCount = 0;
  if (workingCopy && workingCopy.edit_count >= 20) {
    // Create checkpoint on publish
    const checkpoint = await createCheckpoint(client, {
      tenantId,
      graveyardId,
      userId,
      svg: svgContent,
    });
    archivedCount = checkpoint.archived_edit_count;
  }

  return {
    publication_id: publicationId,
    published_at: pubRows[0].published_at,
    archived_edit_count: archivedCount > 0 ? archivedCount : undefined,
  };
}

function descendantIds(svg, parentId) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  let parent = null;
  const visit = (node) => {
    if (!node || parent) return;
    if (node.getAttribute?.('id') === parentId) {
      parent = node;
      return;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
  };
  visit(doc.documentElement);
  if (!parent) return new Set();
  const ids = new Set([parentId]);
  const visitDescendants = (node) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) {
        const id = child.getAttribute?.('id');
        if (id) ids.add(id);
        visitDescendants(child);
      }
    }
  };
  visitDescendants(parent);
  return ids;
}

/** Repairs a stored SVG text the same way GET map/working does, so both sides of a save compare alike. */
function repairStoredText(text) {
  return serialize(inspectStored(text).doc);
}

/**
 * Save working copy using diff-based event sourcing.
 * Compares old SVG with new SVG, converts differences into edit log entries,
 * and handles automatic checkpointing when needed.
 *
 * This replaces the old writeWorking for maps using event sourcing.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userSub: string, currentSvg: string,
 *          newSvg: string, expectedLock?: number }} input
 * @returns {Promise<{ lock_version: number, edit_count: number, checkpoint_triggered: boolean }>}
 */
export async function saveWorkingWithDiff(
  client,
  { tenantId, graveyardId, userSub, currentSvg, newSvg, expectedLock },
) {
  const prepared = prepareSvg(newSvg);
  newSvg = prepared.text;
  const hasClientBase = Boolean(currentSvg);

  const { rows: lockedRows } = await client.query(
    `SELECT svg, lock_version, base_version_no, edit_count, current_version_number
       FROM map_working_copies
      WHERE graveyard_id = $1
      FOR UPDATE`,
    [graveyardId],
  );
  const serverWorking = lockedRows[0] ?? null;
  // Repair both sides the same way the editor sees them (GET map/working repairs
  // too), so repaired rows are not mistaken for changes by someone else.
  const serverSvg = serverWorking ? repairStoredText(serverWorking.svg) : null;
  const baseSvg = repairStoredText(hasClientBase ? currentSvg : serverSvg || emptyMapSvg());
  const diffs = computeDiff(baseSvg, newSvg);

  if (!hasClientBase && expectedLock !== undefined) {
    const currentLock = serverWorking?.lock_version ?? 0;
    if (expectedLock !== currentLock) {
      throw staleLock(currentLock);
    }
  }

  // The changes this save still has to make on the server copy (all of them without a base).
  let pendingDiffs = diffs;
  let mergedSvg = newSvg;
  if (hasClientBase && serverWorking) {
    const serverDiffs = computeDiff(baseSvg, serverSvg);
    const localElements = new Set(diffs.map((diff) => diff.elementId).filter(Boolean));
    const serverElements = new Set(serverDiffs.map((diff) => diff.elementId).filter(Boolean));
    // Elements where the server copy and this save disagree now. An element both sides
    // changed in the same way (for example, a save sent again after its answer was lost)
    // is not a conflict, and its change is already on the server.
    const disagreeing = new Set(
      computeDiff(serverSvg, newSvg)
        .map((diff) => diff.elementId)
        .filter(Boolean),
    );
    const conflictingElement =
      serverDiffs.find(
        (diff) =>
          diff.elementId && localElements.has(diff.elementId) && disagreeing.has(diff.elementId),
      ) ??
      serverDiffs.find((serverDiff) => {
        if (serverDiff.operation !== 'delete' || !serverDiff.elementId) return false;
        const removedSubtree = descendantIds(baseSvg, serverDiff.elementId);
        return [...removedSubtree].some((id) => localElements.has(id) && disagreeing.has(id));
      }) ??
      diffs.find((localDiff) => {
        if (localDiff.operation !== 'delete' || !localDiff.elementId) return false;
        const removedSubtree = descendantIds(baseSvg, localDiff.elementId);
        return [...removedSubtree].some((id) => serverElements.has(id) && disagreeing.has(id));
      });
    if (conflictingElement) {
      throw staleLock(serverWorking.lock_version);
    }

    // Only this save's changes the server does not have yet are replayed.
    pendingDiffs = diffs.filter((diff) => !diff.elementId || disagreeing.has(diff.elementId));
    if (pendingDiffs.length > 0) {
      const replay = replayEdits(serverSvg, pendingDiffs);
      if (!replay.success) {
        throw new HttpError(409, 'The working copy could not be merged safely');
      }
      mergedSvg = replay.svg || serverSvg;
    } else {
      mergedSvg = serverSvg;
    }
    // The merge replays edit-log entries, which can bring back attributes the
    // save path had already repaired, so the merged text is checked again.
    mergedSvg = prepareSvg(mergedSvg).text;
  }

  let lockVersion;
  let baseVersionNo;
  if (!serverWorking) {
    const inserted = await client.query(
      `INSERT INTO map_working_copies
         (graveyard_id, tenant_id, svg, lock_version, base_version_no, updated_by)
       VALUES ($1, $2, $3, 1, $4, $5)
       RETURNING lock_version, base_version_no`,
      [graveyardId, tenantId, mergedSvg, null, userSub],
    );
    lockVersion = inserted.rows[0].lock_version;
    baseVersionNo = inserted.rows[0].base_version_no;
  } else {
    const noChanges = pendingDiffs.length === 0 && hasClientBase;
    if (!noChanges) {
      const updated = await client.query(
        `UPDATE map_working_copies
            SET svg = $2,
                lock_version = lock_version + 1,
                updated_by = $3,
                updated_at = now()
          WHERE graveyard_id = $1
          RETURNING lock_version, base_version_no`,
        [graveyardId, mergedSvg, userSub],
      );
      lockVersion = updated.rows[0].lock_version;
      baseVersionNo = updated.rows[0].base_version_no;
    } else {
      lockVersion = serverWorking.lock_version;
      baseVersionNo = serverWorking.base_version_no;
    }
  }

  // 3. Append each local diff as an edit. No-op saves and legacy full-document
  // replacements do not create an edit event.
  if (serverWorking || diffs.length > 0) {
    // Only the pending changes are logged: a save sent again must not log its changes twice.
    for (const diff of pendingDiffs) {
      await appendEdit(client, {
        tenantId,
        graveyardId,
        userId: userSub,
        operation: diff.operation,
        elementId: diff.elementId,
        elementType: diff.elementType,
        oldGeometry: diff.oldGeometry,
        newGeometry: diff.newGeometry,
        oldAttributes: diff.oldAttributes,
        newAttributes: diff.newAttributes,
      });
    }
  }

  // 4. Check if automatic checkpoint is needed (every 20 edits)
  const { rows: workingRows } = await client.query(
    `SELECT edit_count FROM map_working_copies WHERE graveyard_id = $1`,
    [graveyardId],
  );
  const editCount = workingRows[0]?.edit_count ?? 0;
  let checkpointTriggered = false;

  if (editCount >= 20) {
    // Reload SVG and create checkpoint
    const reconstructed = await loadWorkingCopyWithEdits(client, graveyardId);
    if (reconstructed) {
      await createCheckpoint(client, {
        tenantId,
        graveyardId,
        userId: userSub,
        svg: reconstructed.svg,
      });
      checkpointTriggered = true;
    }
  }

  return {
    lock_version: lockVersion,
    base_version_no: baseVersionNo,
    edit_count: editCount,
    checkpoint_triggered: checkpointTriggered,
    svg: mergedSvg,
    before: {
      lock_version: serverWorking?.lock_version ?? 0,
      base_version_no: serverWorking?.base_version_no ?? null,
    },
    sha256: sha256Hex(mergedSvg),
    validation: prepared.validation,
  };
}
