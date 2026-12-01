// Guard: Finnish text with å, ä or ö must not be written inline in the web or
// server code. It belongs in the catalogues (src/web/shared/i18n/), where every
// language has its own text. Comments are not checked. The allow-list names the
// files that still hold inline Finnish; each one is a follow-up listed in
// docs/i18n.md and must shrink, never grow.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** Files that may hold inline Finnish for now (see docs/i18n.md, "Follow-ups"). */
const ALLOWED = new Set([
  'src/server/notify/mailRelay.js', // staff notification emails stay Finnish (brief P12e)
  'src/web/admin/core/editOps.js', // undo-history labels
  'src/web/admin/core/lineOps.js', // undo-history labels
  'src/web/admin/editor/canvas.js', // canvas aria-label
  'src/web/admin/editor/editor.js', // editor button and undo labels
  'src/web/admin/graves/config.js', // import settings form labels
  'src/web/shared/langSwitch.js', // the switch's aria-label names every language
]);

/** @param {string} dir @returns {string[]} */
function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (path.includes(`${sep}i18n${sep}`) || entry === 'i18n') continue;
      out.push(...sourceFiles(path));
    } else if (path.endsWith('.js')) {
      out.push(path);
    }
  }
  return out;
}

describe('no inline Finnish outside the catalogues', () => {
  it('code under src/web and src/server keeps its text in i18n/', () => {
    const offenders = [];
    for (const base of ['src/web', 'src/server']) {
      for (const file of sourceFiles(join(ROOT, base))) {
        const rel = relative(ROOT, file).split(sep).join('/');
        if (ALLOWED.has(rel)) continue;
        readFileSync(file, 'utf8')
          .split('\n')
          .forEach((line, index) => {
            const code = line.trim();
            if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return;
            if (/[åäöÅÄÖ]/.test(code)) offenders.push(`${rel}:${index + 1}`);
          });
      }
    }
    assert.deepEqual(offenders, []);
  });

  it('the allow-list names files that exist', () => {
    for (const rel of ALLOWED) {
      assert.ok(statSync(join(ROOT, rel)).isFile(), rel);
    }
  });
});
