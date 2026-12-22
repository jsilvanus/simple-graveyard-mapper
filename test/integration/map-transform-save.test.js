import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

// The check-page errors from a real draft: a transform on a group, an edge index
// out of range, two shapes outside any layer group, and duplicate row numbers.
const BAD_DRAFT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="background" data-visible-default="false" data-sort="0"/>
  <g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>
  <g data-layer="lines" data-visible-default="true" data-sort="2">
    <g transform="translate(10 5)">
      <polygon id="l-A-1" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="0" data-end="2" points="0,0 10,0 10,10 0,10"/>
    </g>
    <polygon id="l-A-2" data-kind="line" data-section="A" data-line="2" data-side="single" data-start="0" data-end="7" points="0,20 10,20 10,30 0,30"/>
    <polygon id="l-A-13" data-kind="line" data-section="A" data-line="13" data-line-label="13" data-side="single" data-start="0" data-end="2" points="40,0 50,0 50,10 40,10"/>
    <polygon id="l-A-14" data-kind="line" data-section="A" data-line="14" data-line-label="13" data-side="single" data-start="0" data-end="2" points="60,0 70,0 70,10 60,10"/>
  </g>
  <g data-layer="graves" data-visible-default="false" data-sort="3"/>
  <path d="M1 1 L2 2 Z"/>
  <path id="stray" d="M3 3 L4 4 Z"/>
</svg>`;

const CLEANED = BAD_DRAFT.replace(/\s*<path[^>]*\/>/g, '');

describe('saving and publishing a draft with check-page errors', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const tenant = `transform-${s}`;
  const graveyard = 'north';
  let cookie;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    await makeTenant(app.pool, tenant, [graveyard]);
    cookie = await cookieFor(app.config, app.pool, {
      sub: `mapper-${s}`,
      groupRights: { [tenant]: ['view', 'map'] },
    });
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  const mapPath = `/api/admin/t/${tenant}/g/${graveyard}/map`;

  function call(method, path, json) {
    const headers = { cookie, origin: app.base };
    let body;
    if (json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(json);
    }
    return fetch(`${app.base}${path}`, { method, headers, body, redirect: 'manual' });
  }

  it('a save with a transform on a group is accepted (it used to fail with "disallowed content")', async () => {
    const res = await call('PUT', `${mapPath}/working`, { svg: BAD_DRAFT, lock_version: 0 });
    assert.equal(res.status, 200, await res.clone().text());
    const body = await res.json();
    assert.ok(body.lock_version >= 1);
    // The shapes are still there, moved into place, and the attribute is gone.
    assert.doesNotMatch(body.svg, /transform=/);
    assert.match(body.svg, /points="10,5 20,5 20,15 10,15"/);
  });

  it('the stored working copy keeps the background-safe repaired geometry and only the stray paths are left', async () => {
    const res = await call('GET', `${mapPath}/working`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.doesNotMatch(body.svg, /transform=/);
    assert.equal(body.validation.errors.length, 2);
    assert.ok(body.validation.errors.every((e) => e.rule === 2 && e.id));
  });

  it('after removing the two stray paths, the draft saves and publishes as version 1', async () => {
    const current = await (await call('GET', `${mapPath}/working`)).json();
    const save = await call('PUT', `${mapPath}/working`, {
      svg: CLEANED,
      lock_version: current.lock_version,
    });
    assert.equal(save.status, 200, await save.clone().text());

    const draft = await call('POST', `${mapPath}/draft`, { svg: CLEANED, note: 'cleaned' });
    assert.equal(draft.status, 201, await draft.clone().text());
    const { draft_no: draftNo } = await draft.json();

    const published = await call('POST', `${mapPath}/publish`, {});
    assert.ok(published.status === 200 || published.status === 201, await published.clone().text());
    const version = await published.json();
    assert.equal(version.version?.version_no ?? version.version_no, 1);
    void draftNo;
  });
});
