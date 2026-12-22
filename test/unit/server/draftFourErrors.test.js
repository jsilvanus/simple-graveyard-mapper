import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize, validate } from '../../../src/shared/svg/index.js';
import { repairDocument } from '../../../src/shared/svg/repair.js';
import { removeElementCommand, resolve } from '../../../src/web/admin/core/editOps.js';
import { createHistory } from '../../../src/web/admin/core/commands.js';
import { publishDraft } from '../../../src/server/maps/service.js';

// A draft with the four kinds of error from the check page, plus duplicate row numbers.
const DRAFT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="sections" data-name="Sections" data-visible-default="true" data-sort="0"/>
  <g data-layer="lines" data-name="Lines" data-visible-default="true" data-sort="2">
    <g transform="translate(10 5)">
      <polygon id="l-1-1-single" data-kind="line" data-section="1" data-line="1" data-side="single" data-start="0" data-end="2" points="0,0 10,0 10,10 0,10"/>
    </g>
    <polygon id="l-1-2-single" data-kind="line" data-section="1" data-line="2" data-side="single" data-start="0" data-end="7" points="0,20 10,20 10,30 0,30"/>
    <polygon id="l-1-13-single" data-kind="line" data-section="1" data-line="13" data-line-label="13" data-side="single" data-start="0" data-end="2" points="40,0 50,0 50,10 40,10"/>
    <polygon id="l-1-14-single" data-kind="line" data-section="1" data-line="14" data-line-label="13" data-side="single" data-start="0" data-end="2" points="60,0 70,0 70,10 60,10"/>
  </g>
  <path d="M1 1 L2 2 Z"/>
  <path id="stray" d="M3 3 L4 4 Z"/>
</svg>`;

const errorsOf = (doc) => validate(doc).errors;

test('a draft with all four check-page errors can be repaired, cleaned and published', async () => {
  const doc = parse(DRAFT);

  // Before: transform on a group, bad data-end, and two paths outside a layer.
  const before = errorsOf(doc).map((e) => e.rule);
  assert.ok(before.includes(1), 'transform on <g> is an error');
  assert.ok(before.includes(5), 'data-end out of range is an error');
  assert.equal(before.filter((r) => r === 2).length, 2, 'two paths outside any layer group');

  const { changes } = repairDocument(doc);
  assert.ok(changes.some((c) => /moved into its shapes/.test(c.message)));
  assert.equal(resolve(doc, 'l-1-1-single').getAttribute('points'), '10,5 20,5 20,15 10,15');

  // After repair: only the two stray paths are still errors.
  const remaining = errorsOf(doc);
  assert.equal(remaining.length, 2);
  assert.ok(remaining.every((e) => e.rule === 2 && e.id));
  // Duplicate row numbers are warnings, and both rows are named.
  const warn = validate(doc).warnings.find((w) => w.rule === 'duplicate-line-number');
  assert.deepEqual(warn.ids, ['l-1-13-single', 'l-1-14-single']);

  // Removing each stray path (undoable) clears the last errors.
  const history = createHistory();
  for (const e of remaining) history.execute(removeElementCommand(doc, e.id), doc);
  assert.equal(errorsOf(doc).length, 0);
  history.undo(doc);
  history.undo(doc);
  assert.equal(errorsOf(doc).length, 2, 'undo brings the paths back');
  for (const e of remaining) history.execute(removeElementCommand(doc, e.id), doc);

  // Publish the cleaned draft through the real publish path, with a stub database.
  const svg = serialize(doc);
  const rows = { draft: { id: 'd1', svg, draft_no: 1 } };
  const client = {
    async query(sql) {
      if (sql.includes('FROM map_drafts')) return { rows: [rows.draft] };
      if (sql.includes('MAX(version_no)')) return { rows: [{ version_no: 1 }] };
      if (sql.includes('INSERT INTO map_versions')) {
        return {
          rows: [
            {
              id: 'v1',
              version_no: 1,
              sha256: 'x',
              note: '',
              created_by: 'u',
              created_at: new Date(),
            },
          ],
        };
      }
      return { rows: [] };
    },
  };
  const result = await publishDraft(client, {
    tenantId: 't',
    graveyardId: 'g',
    userSub: 'u',
    draftNo: 1,
    note: 'test',
  });
  assert.equal(result.version.version_no, 1);
});

test('a stored transform on a background group no longer blocks a save and keeps the picture', async () => {
  const { prepareSvg } = await import('../../../src/server/maps/documents.js');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="sections" data-name="Sections" data-visible-default="true" data-sort="1">
    <g transform="translate(10 20) scale(2)">
      <path id="bg-1" data-kind="section" data-section="1" d="M0 0 L50 0 L50 40 L0 40 Z"/>
    </g>
  </g>
  <g data-layer="lines" data-name="Lines" data-visible-default="true" data-sort="2" transform=""/>
</svg>`;
  // Before the fix this threw "disallowed content" from the strict allowlist.
  const prepared = prepareSvg(svg);
  assert.equal(prepared.validation.errors.length, 0);
  const bg = prepared.doc.getElementsByTagName('path')[0];
  assert.equal(bg.getAttribute('d'), 'M 10 20 L 110 20 L 110 100 L 10 100 Z');
  assert.equal(prepared.text.includes('transform'), false);
});
