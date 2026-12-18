import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parse } from '../../src/shared/svg/index.js';
import { findSyncConflicts, mergeRemoteMap } from '../../src/web/admin/editor/collaborationSync.js';

function mapWithElements(elements) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${elements}</svg>`;
}

describe('collaboration sync merge', () => {
  it('detects overlapping local and remote element edits', () => {
    const acknowledged = parse(mapWithElements('<polygon id="a" points="0,0 10,10"/>'));
    const local = parse(mapWithElements('<polygon id="a" points="0,0 20,20"/>'));
    const remote = parse(mapWithElements('<polygon id="a" points="0,0 30,30"/>'));

    const result = findSyncConflicts(acknowledged, local, remote);

    assert.deepEqual([...result.conflicts], ['a']);
  });

  it('merges remote changes on a different element', () => {
    const acknowledged = mapWithElements(
      '<polygon id="a" points="0,0 10,10"/><polygon id="b" points="20,20 30,30"/>',
    );
    const local = mapWithElements(
      '<polygon id="a" points="0,0 15,15"/><polygon id="b" points="20,20 30,30"/>',
    );
    const remote = mapWithElements(
      '<polygon id="a" points="0,0 10,10"/><polygon id="b" points="20,20 40,40"/>',
    );

    const result = mergeRemoteMap({
      acknowledgedSvg: acknowledged,
      localSvg: local,
      remoteSvg: remote,
    });

    assert.deepEqual(result.conflicts, []);
    assert.match(result.svg, /id="a" points="0,0 15,15"/);
    assert.match(result.svg, /id="b" points="20,20 40,40"/);
  });

  it('returns a conflict without replacing local work', () => {
    const acknowledged = mapWithElements('<polygon id="a" points="0,0 10,10"/>');
    const local = mapWithElements('<polygon id="a" points="0,0 15,15"/>');
    const remote = mapWithElements('<polygon id="a" points="0,0 20,20"/>');

    const result = mergeRemoteMap({
      acknowledgedSvg: acknowledged,
      localSvg: local,
      remoteSvg: remote,
    });

    assert.deepEqual(result.conflicts, ['a']);
    assert.equal(result.svg, local);
  });

  it('treats remote element type changes as conflicts', () => {
    const acknowledged = mapWithElements('<polygon id="a" points="0,0 10,10"/>');
    const local = mapWithElements('<polygon id="a" points="0,0 10,10"/>');
    const remote = mapWithElements('<circle id="a" cx="5" cy="5" r="5"/>');

    const result = mergeRemoteMap({
      acknowledgedSvg: acknowledged,
      localSvg: local,
      remoteSvg: remote,
    });

    assert.deepEqual(result.conflicts, ['a']);
  });

  it('treats parent deletion plus descendant edit as a conflict', () => {
    const acknowledged = mapWithElements(
      '<g id="parent"><polygon id="child" points="0,0 10,10"/></g>',
    );
    const local = mapWithElements('<g id="parent"><polygon id="child" points="0,0 15,15"/></g>');
    const remote = mapWithElements('<svg/>');

    const result = mergeRemoteMap({
      acknowledgedSvg: acknowledged,
      localSvg: local,
      remoteSvg: remote,
    });

    assert.ok(result.conflicts.includes('parent'));
  });
});
