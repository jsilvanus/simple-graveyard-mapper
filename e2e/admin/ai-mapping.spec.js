/* global document */
import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { loginAs } from '../helpers/auth.js';
import { BASE_URL } from '../helpers/env.js';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { fixtureMapSvg, publishMap } from '../helpers/maps.js';

// The ai-mapping API is faked with page.route: no server change and no real calls to Claude.
const API = '/api/admin/t/example/g/main';
const AI = `${API}/ai-mapping`;
const MAP = '/admin/#/t/example/g/main/map';
const WRITE = { Origin: BASE_URL };
const FIXTURE_BG = '00000000-0000-4000-8000-000000000001';
const CELLS = 20;
const SHOTS = '/tmp/ai-shots';
const RUN_ID = '11111111-1111-4111-8111-111111111111';
/** The asset id of the fixture background, set by publishFixture; the fake run is made from it. */
let assetId = null;

/** A synthetic grave row (as in row-detect.spec.js): outer lines, dividers, a dark mark per cell. */
async function rowImage() {
  const cell = 46;
  const x0 = 40;
  const top = 60;
  const bottom = 220;
  const width = x0 * 2 + cell * CELLS;
  let shapes = `<rect x="${x0}" y="${top}" width="${cell * CELLS}" height="${bottom - top}" fill="none" stroke="black" stroke-width="3"/>`;
  for (let i = 1; i < CELLS; i++) {
    const x = x0 + i * cell;
    shapes += `<line x1="${x}" y1="${top}" x2="${x}" y2="${bottom}" stroke="black" stroke-width="3"/>`;
  }
  for (let i = 0; i < CELLS; i++) {
    const x = x0 + i * cell + cell / 2 - 4;
    shapes += `<rect x="${x}" y="${top + 60}" width="8" height="14" fill="black"/>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="300"><rect width="${width}" height="300" fill="white"/>${shapes}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/**
 * A row of four graves with uneven widths (20, 20, 40 and 20 % of 800 pixels, from the left),
 * dark dividers between them and a dark mark in each grave. Count 4, so the widths can be read.
 */
async function unevenRowImage() {
  const x0 = 40;
  const top = 60;
  const bottom = 220;
  const total = 800;
  const cuts = [160, 320, 640];
  const width = x0 * 2 + total;
  let shapes = `<rect x="${x0}" y="${top}" width="${total}" height="${bottom - top}" fill="none" stroke="black" stroke-width="3"/>`;
  for (const c of cuts) {
    const x = x0 + c;
    shapes += `<line x1="${x}" y1="${top}" x2="${x}" y2="${bottom}" stroke="black" stroke-width="3"/>`;
  }
  const edges = [0, ...cuts, total];
  edges.slice(0, -1).forEach((e, i) => {
    const x = x0 + (e + edges[i + 1]) / 2 - 4;
    shapes += `<rect x="${x}" y="${top + 60}" width="8" height="14" fill="black"/>`;
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="300"><rect width="${width}" height="300" fill="white"/>${shapes}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/**
 * Publishes the fixture with the row picture as background and the given lines layer
 * (no rows by default, so suggestions are not on an existing row).
 */
async function publishFixture(page, lines = '', picture = null) {
  const upload = await page.request.post(`${API}/assets`, {
    headers: WRITE,
    multipart: {
      file: { name: 'row.png', mimeType: 'image/png', buffer: picture ?? (await rowImage()) },
      kind: 'background',
    },
  });
  expect(upload.status()).toBe(201);
  const { asset } = await upload.json();
  assetId = asset.id;
  const svg = fixtureMapSvg()
    .replace(`data-asset="${FIXTURE_BG}"`, `data-asset="${asset.id}"`)
    .replace('data-visible-default="false"', 'data-visible-default="true"')
    .replace('data-opacity="0.6"', 'data-opacity="1"')
    .replace('data-scale="1"', 'data-scale="0.2"')
    .replace(/<g data-layer="lines"[\s\S]*?<\/g>/, linesGroup(lines))
    // The fixture's grave points name the row that is removed here: they go too.
    .replace(
      /<g data-layer="graves"[\s\S]*?<\/g>/,
      '<g data-layer="graves" data-name="Graves" data-visible-default="false" data-sort="2"></g>',
    );
  await publishMap(page.request, { svg, note: 'ai mapping e2e' });
  return asset.id;
}

function linesGroup(inner) {
  return `<g data-layer="lines" data-name="Lines" data-visible-default="true" data-sort="1">${inner}</g>`;
}

/** The suggestion the fake server returns: the synthetic row, in background pixels. */
const GOOD = {
  id: 'r1',
  rect: { x0: 40, y0: 60, x1: 960, y1: 220 },
  angle_deg: 0,
  graves: CELLS,
  label: '90',
  number_low: 1,
  number_high: CELLS,
  first_grave: 'left',
  certainty: 'high',
  cut_off: false,
};
/** The uneven row of unevenRowImage, its first grave on the right, four graves, label 91. */
const UNEVEN_RIGHT = {
  id: 'r4',
  rect: { x0: 40, y0: 60, x1: 840, y1: 220 },
  angle_deg: 0,
  graves: 4,
  label: '91',
  number_low: 1,
  number_high: 4,
  first_grave: 'right',
  certainty: 'high',
  cut_off: false,
};
/** A row on empty paper, unsure in every way: always marked for checking. */
const DOUBTFUL = {
  id: 'r2',
  rect: { x0: 40, y0: 5, x1: 960, y1: 45 },
  angle_deg: 0,
  graves: 7,
  label: null,
  number_low: null,
  number_high: null,
  first_grave: 'unknown',
  certainty: 'low',
  cut_off: true,
};

/**
 * Fakes the ai-mapping API for one test. `state` is read and changed by the test: the
 * suggestions of the finished run, whether the server has a run going, and the requests seen.
 */
async function fakeAi(page, state) {
  const seen = { estimate: null, runs: [], cancels: 0 };
  await page.route(`**${AI}**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() === 'GET' && path === AI) {
      return json({
        available: true,
        enabled: state.enabled,
        provider: 'Anthropic',
        model: 'claude-opus-5-6',
        max_run_usd: 2,
        monthly_usd: 20,
        month_spent_usd: 0,
        active_run_id: state.running ? RUN_ID : null,
      });
    }
    if (req.method() === 'POST' && path === `${AI}/estimate`) {
      seen.estimate = req.postDataJSON();
      return json({
        crops: 1,
        estimated_usd: 0.14,
        highest_usd: 0.34,
        max_run_usd: 2,
        month_left_usd: 19.86,
        allowed: true,
        reason: null,
      });
    }
    if (req.method() === 'POST' && path === `${AI}/runs`) {
      seen.runs.push(req.postDataJSON());
      state.running = true;
      return json({ run: runOf({ status: 'running', crops_done: 0, crops_total: 1 }) }, 201);
    }
    if (req.method() === 'GET' && path === `${AI}/runs/${RUN_ID}`) {
      return json({ run: runOf(state.run) });
    }
    if (req.method() === 'POST' && path === `${AI}/runs/${RUN_ID}/cancel`) {
      seen.cancels += 1;
      return json({ run: runOf({ status: 'cancelled' }) });
    }
    return route.fallback();
  });
  return seen;
}

function runOf(extra) {
  return {
    id: RUN_ID,
    status: 'done',
    crops_total: 1,
    crops_done: 1,
    estimated_usd: 0.14,
    cost_usd: 0.12,
    error_code: null,
    source: { kind: 'asset', id: assetId },
    rect: { x: 0, y: 0, width: 1000, height: 300 },
    suggestions: [GOOD, DOUBTFUL],
    created_at: '2026-12-22T10:00:00Z',
    ...extra,
  };
}

/** The background element's box on the page, for drawing at fractions of the picture. */
async function backgroundBox(page) {
  return page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-role="bg"]')];
    const area = (el) => el.getBoundingClientRect().width * el.getBoundingClientRect().height;
    const r = els.sort((a, b) => area(b) - area(a))[0].getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
}

/** Draw an area over the whole picture with the AI area tool. */
async function drawArea(page) {
  await page.getByRole('button', { name: 'Piirrä alue kartalle', exact: true }).click();
  const bg = await backgroundBox(page);
  const at = (fx, fy) => ({ x: bg.x + bg.width * fx, y: bg.y + bg.height * fy });
  const a = at(0.02, 0.02);
  const b = at(0.98, 0.98);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
}

/** Open the panel, draw the area, estimate and start; the fake run is already finished. */
async function runToResults(page) {
  await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
  await drawArea(page);
  await page.getByRole('button', { name: 'Laske arvio', exact: true }).click();
  await expect(page.getByText('Lähetettäviä kuvia')).toBeVisible();
  await shot(page, `estimate-${page.viewportSize().width}`);
  await page.getByRole('button', { name: 'Käynnistä', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Ehdotetut rivit' })).toBeVisible();
}

/** The corners of a polygon's points attribute, as a sorted list, so the order they are stored in does not matter. */
function parsePoints(attr) {
  return attr
    .trim()
    .split(/\s+/)
    .map((p) => p.split(',').map(Number))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

function samePoints(a, b) {
  return (
    a.length === b.length &&
    a.every((p, i) => Math.abs(p[0] - b[i][0]) < 0.5 && Math.abs(p[1] - b[i][1]) < 0.5)
  );
}

const rowsOnMap = (page) => page.locator('.layers [data-kind="line"]');
const items = (page) => page.locator('[data-ai-item]');

async function shot(page, name) {
  mkdirSync(SHOTS, { recursive: true });
  // The Active Users box is hidden in the picture only; the app itself is unchanged.
  await page.screenshot({
    path: `${SHOTS}/${name}.png`,
    fullPage: false,
    style: '.collaborative-indicator { visibility: hidden !important; }',
  });
}

/**
 * The panel's text never shows a JavaScript null or undefined. Plain substrings, not word
 * boundaries: "null" printed next to a capital letter (as in "nullKäynnistä") is still a leak.
 */
async function expectNoRawValues(page) {
  const text = await page.locator('.ai-panel').textContent();
  expect(text).not.toContain('null');
  expect(text).not.toContain('undefined');
}

/** The Finnish reason for a count that differs from the dividers. */
const COUNT_DIFFERS = 'Tekoälyn määrä ja viivojen määrä eroavat.';

/** One suggestion whose AI count (18) differs from the 20 dividers; its numbers agree with 18. */
const COUNT_OFF = { ...GOOD, id: 'r3', graves: 18, number_high: 18 };

test.describe.serial('editor: AI row suggestions', () => {
  test.beforeAll(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('the button is hidden when the tool is off on the server', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await fakeAi(page, { enabled: false, running: false, run: null });
    await page.goto(MAP);
    await expect(page.locator('svg.canvas')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }),
    ).toHaveCount(0);
  });

  test('estimate, start, suggestions; nothing is in the saved map before accepting', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    const assetId = await publishFixture(page);
    const state = { enabled: true, running: false, run: runOf({}) };
    const seen = await fakeAi(page, state);
    await page.goto(MAP);
    await expect(page.locator('svg.canvas')).toBeVisible();
    await page.waitForSelector('[data-role="bg"]');

    await runToResults(page);
    // The estimate request carried the picture's asset and a whole-pixel rectangle.
    expect(seen.estimate.source).toEqual({ kind: 'asset', id: assetId });
    expect(Number.isInteger(seen.estimate.rect.width)).toBe(true);
    expect(seen.runs[0].confirmed_usd).toBe(0.14);

    // The clear row is offered; the doubtful one is marked for checking.
    await expect(items(page)).toHaveCount(2);
    await expect(items(page).nth(0)).toHaveClass(/is-ok/);
    await expect(items(page).nth(1)).toHaveClass(/is-check/);
    await expect(page.getByText('Rivi 90')).toBeVisible();

    // Dashed outlines live in the overlay only.
    await expect(page.locator('svg.canvas [data-ai-id]').first()).toBeVisible();
    await expect(page.locator('.layers [id^="l-A-90-single-"]')).toHaveCount(0);
    await shot(page, 'results-desktop');
  });

  test('accept one puts the row on the map, undo takes it off', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await fakeAi(page, { enabled: true, running: false, run: runOf({}) });
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await runToResults(page);

    const before = await rowsOnMap(page).count();
    await items(page).nth(0).getByRole('button', { name: 'Hyväksy', exact: true }).click();
    const row = page.locator('.layers [id^="l-A-90-single-"]');
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute('data-grave-count', String(CELLS));
    await expect(row).toHaveAttribute('data-start', '3');
    await expect(row).toHaveAttribute('data-end', '1');
    await expect(row).toHaveAttribute('data-ends', 'manual');
    await expect(items(page)).toHaveCount(1);
    await expect(rowsOnMap(page)).toHaveCount(before + 1);

    // Undo by keyboard, as the other editor specs do (the toolbar is partly covered by the collaboration indicator).
    await page.keyboard.press('Control+z');
    await expect(row).toHaveCount(0);
  });

  test('a corner dragged by hand is measured again, and accepting takes the dragged corners', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await fakeAi(page, { enabled: true, running: false, run: runOf({}) });
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await runToResults(page);

    const first = items(page).nth(0);
    const accept = first.getByRole('button', { name: 'Hyväksy', exact: true });
    const outline = page.locator('svg.canvas polygon[data-ai-id="r1"]');
    const before = parsePoints(await outline.getAttribute('points'));

    await first.getByRole('button', { name: 'Muokkaa kulmia', exact: true }).click();
    // The top-left corner: the top-right one can sit under the open panel.
    const handle = page.locator('svg.canvas circle.ai-handle[data-ai-handle="0"]');
    const box = await handle.boundingBox();
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 10, from.y + 8, { steps: 8 });
    await page.mouse.up();

    // The dragged corner is measured again; accept waits for that.
    await expect(accept).toBeEnabled();
    const dragged = parsePoints(await outline.getAttribute('points'));
    expect(samePoints(dragged, before)).toBe(false);

    await accept.click();
    const row = page.locator('.layers [id^="l-A-90-single-"]');
    await expect(row).toHaveCount(1);
    expect(samePoints(parsePoints(await row.getAttribute('points')), dragged)).toBe(true);
    await expect(row).toHaveAttribute('data-grave-count', String(CELLS));
  });

  test('accept all takes only the unmarked suggestions', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await fakeAi(page, { enabled: true, running: false, run: runOf({}) });
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await runToResults(page);

    const accept = page.getByRole('button', { name: /Hyväksy kaikki, joissa ei ole huomautuksia/ });
    await expect(accept).toHaveText('Hyväksy kaikki, joissa ei ole huomautuksia (1)');
    await accept.click();
    await expect(page.locator('.layers [id^="l-A-90-single-"]')).toHaveCount(1);
    // The marked suggestion is still waiting in the list.
    await expect(items(page)).toHaveCount(1);
    await expect(items(page).nth(0)).toHaveClass(/is-check/);
  });

  test('a suggestion on an existing row is not offered', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    const existing =
      '<polygon id="l-A-80-single" data-kind="line" data-section="A" data-line="80" data-side="single" data-start="3" data-end="1" data-grave-count="20" points="8,12 192,12 192,44 8,44"/>';
    await publishFixture(page, existing);
    await fakeAi(page, { enabled: true, running: false, run: runOf({}) });
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await runToResults(page);

    await expect(page.getByText(/1 on jo kartalla/)).toBeVisible();
    await expect(items(page)).toHaveCount(1);
    await expect(items(page).nth(0)).not.toContainText('Rivi 90');
  });

  test('first grave on the right with uneven widths: the stored widths run from the start', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page, '', await unevenRowImage());
    await fakeAi(page, {
      enabled: true,
      running: false,
      run: runOf({ suggestions: [UNEVEN_RIGHT] }),
    });
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await runToResults(page);
    await items(page).nth(0).getByRole('button', { name: 'Hyväksy', exact: true }).click();

    const row = page.locator('.layers [id^="l-A-91-single-"]');
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute('data-start', '3');
    await expect(row).toHaveAttribute('data-end', '1');
    // Physical from the left: 20, 20, 40, 20 %. The start is on the right, so the stored
    // widths (start to end) read 20, 40, 20, 20 %, in units of the count times 2.1.
    const widths = (await row.getAttribute('data-grave-widths')).split(',').map(Number);
    const expected = [1.68, 3.36, 1.68, 1.68];
    expect(widths).toHaveLength(4);
    widths.forEach((w, i) => expect(Math.abs(w - expected[i])).toBeLessThan(0.2));
  });

  test('reloading during a run finds the run again', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    const state = {
      enabled: true,
      running: false,
      run: runOf({ status: 'running', crops_done: 0, crops_total: 1 }),
    };
    await fakeAi(page, state);
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    await drawArea(page);
    await page.getByRole('button', { name: 'Laske arvio', exact: true }).click();
    await page.getByRole('button', { name: 'Käynnistä', exact: true }).click();
    await expect(page.getByText('Käsitellään kuvia: 0 / 1')).toBeVisible();

    // The server now reports the run as active; a fresh page picks it up.
    state.run = runOf({ status: 'running', crops_done: 0, crops_total: 1 });
    await page.reload();
    await page.waitForSelector('[data-role="bg"]');
    await expect(page.getByText('Käsitellään kuvia: 0 / 1')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Peru ajo', exact: true })).toBeVisible();
    // The run ends; the suggestions appear.
    state.run = runOf({ status: 'done', crops_done: 1, crops_total: 1 });
    state.running = false;
    await expect(items(page)).toHaveCount(2, { timeout: 15_000 });
  });

  test('clicking the count field keeps focus; the typed count is used', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await fakeAi(page, { enabled: true, running: false, run: runOf({}) });
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await runToResults(page);

    const count = items(page).nth(0).locator('input[type="number"]');
    await count.click();
    await expect(count).toBeFocused();
    await count.fill('12');
    await count.press('Tab');
    await expect(count).toHaveValue('12');
    // Still the same row in the list, and the rest of the list kept its place.
    await expect(items(page)).toHaveCount(2);
  });

  test('a run someone else started does not open the panel', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    const state = {
      enabled: true,
      running: true,
      run: runOf({ status: 'running', crops_done: 0, crops_total: 1 }),
    };
    await fakeAi(page, state);
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await expect(page.locator('.ai-panel')).toBeHidden();

    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    await expect(page.getByText('Käsitellään kuvia: 0 / 1')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Peru ajo', exact: true })).toBeVisible();
  });

  test('the panel never shows null or undefined in its views', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    const state = {
      enabled: true,
      running: false,
      run: runOf({ status: 'running', crops_done: 0, crops_total: 1 }),
    };
    await fakeAi(page, state);
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');

    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Laske arvio', exact: true })).toBeVisible();
    await expectNoRawValues(page);

    await drawArea(page);
    await page.getByRole('button', { name: 'Laske arvio', exact: true }).click();
    await expect(page.getByText('Lähetettäviä kuvia')).toBeVisible();
    await expectNoRawValues(page);

    await page.getByRole('button', { name: 'Käynnistä', exact: true }).click();
    await expect(page.getByText('Käsitellään kuvia: 0 / 1')).toBeVisible();
    await expectNoRawValues(page);

    state.run = runOf({});
    await expect(items(page)).toHaveCount(2, { timeout: 15_000 });
    await expectNoRawValues(page);
  });

  test('a count that differs from the dividers is marked until a count is typed', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await fakeAi(page, { enabled: true, running: false, run: runOf({ suggestions: [COUNT_OFF] }) });
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await runToResults(page);

    const row = items(page).nth(0);
    await expect(items(page)).toHaveCount(1);
    await expect(row).toHaveClass(/is-check/);
    await expect(row).toContainText(COUNT_DIFFERS);
    const accept = page.getByRole('button', { name: /Hyväksy kaikki, joissa ei ole huomautuksia/ });
    await expect(accept).toHaveText('Hyväksy kaikki, joissa ei ole huomautuksia (0)');

    // A typed count confirms the count: the reason goes, and the row is offered by "accept all".
    const count = row.locator('input[type="number"]');
    await count.fill('20');
    await count.press('Tab');
    await expect(row).toHaveClass(/is-ok/);
    await expect(row).not.toContainText(COUNT_DIFFERS);
    await expect(accept).toHaveText('Hyväksy kaikki, joissa ei ole huomautuksia (1)');

    // Emptying the field gives the count back to the reading, and the reason returns.
    await count.fill('');
    await count.press('Tab');
    await expect(row).toHaveClass(/is-check/);
    await expect(row).toContainText(COUNT_DIFFERS);
    await expect(accept).toHaveText('Hyväksy kaikki, joissa ei ole huomautuksia (0)');
  });

  for (const [name, size] of [
    ['desktop', { width: 1280, height: 900 }],
    ['phone', { width: 390, height: 844 }],
  ]) {
    test(`results fit the ${name} width and leave the map usable`, async ({ page }) => {
      await page.setViewportSize(size);
      await loginAs(page, 'dev-admin');
      await publishFixture(page);
      await fakeAi(page, { enabled: true, running: false, run: runOf({}) });
      await page.goto(MAP);
      await page.waitForSelector('[data-role="bg"]');
      await runToResults(page);

      const panel = await page.locator('.ai-panel').boundingBox();
      const stage = await page.locator('.stage').boundingBox();
      expect(panel.x + panel.width).toBeLessThanOrEqual(size.width);
      // The list covers at most about half of the map.
      expect(panel.height).toBeLessThanOrEqual(stage.height * 0.6);
      await shot(page, `results-${name}`);
    });
  }
});

// ---- Claude Code (agent) runs: the real server answers; the test is the agent ----------------

const AGENT_SHOTS = '/mnt/project-files/plans/sigma/ai-mapping/shots';
/** A key of the right shape that is not a real key, for the screenshots only. */
const SHOT_KEY = `sgm_${'EXAMPLE'.repeat(6)}X`;

/** Turns the AI tool on for the example parish, as the admin page does. No server key needed. */
async function switchOn(page) {
  const res = await page.request.patch('/api/admin/t/example/settings', {
    headers: WRITE,
    data: { ai_mapping_enabled: true },
  });
  expect(res.status()).toBe(200);
}

/** The text in the agent view's field. */
const agentField = (page) => page.locator('textarea.ai-agent-text');

/** The run address and the key, as the text gives them. */
function addressOf(text) {
  return {
    url: text.match(/Run address: (\S+)/)[1],
    key: text.match(/sgm_[A-Za-z0-9_-]{43}/)[0],
  };
}

/** Screenshot for the deliverables: deviceScaleFactor 2, the Active Users box hidden. */
async function agentShot(page, name) {
  mkdirSync(AGENT_SHOTS, { recursive: true });
  await page.screenshot({
    path: `${AGENT_SHOTS}/agent-${name}.png`,
    style: '.collaborative-indicator { visibility: hidden !important; }',
  });
}

test.describe.serial('editor: AI grave mapping by Claude Code (agent)', () => {
  test.use({ deviceScaleFactor: 2 });

  test.beforeAll(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test('without a server key the tool is shown with the switch, and Estimate is not offered', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await switchOn(page);
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    await drawArea(page);
    await expect(
      page.getByRole('button', { name: 'Anna Claude Codelle', exact: true }),
    ).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Laske arvio', exact: true })).toHaveCount(0);
    await expect(page.getByText('Kartalla näkyvät nimet menevät mukana.')).toBeVisible();
    await agentShot(page, 'area-desktop');
  });

  test('give to Claude Code: the agent reads the crop and answers; the row is offered and accepted', async ({
    page,
    request,
  }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await switchOn(page);
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    await drawArea(page);
    const created = page.waitForRequest(
      (req) => req.method() === 'POST' && req.url().endsWith('/ai-mapping/agent-runs'),
    );
    await page.getByRole('button', { name: 'Anna Claude Codelle', exact: true }).click();
    const body = (await created).postDataJSON();
    // Nothing is on the map yet, so no known rows go with the area.
    expect(body.known_rows).toEqual([]);

    await expect(page.locator('[data-agent-progress]')).toHaveText('0 / 1 kuvaa luettu.');
    const text = await agentField(page).inputValue();
    expect(text).toContain('Authorization: Bearer');
    const { url, key } = addressOf(text);

    // The agent: status, crop, known rows, answer. The crop starts at the rectangle's corner.
    const auth = { authorization: `Bearer ${key}` };
    const status = await request.get(url, { headers: auth });
    expect(status.status()).toBe(200);
    expect(await status.json()).toMatchObject({
      crops_total: 1,
      crops_done: 0,
      next: 0,
      finished: false,
    });
    const crop = await request.get(`${url}/crops/0`, { headers: auth });
    expect(crop.status()).toBe(200);
    expect(crop.headers()['content-type']).toContain('image/png');
    const known = await request.get(`${url}/crops/0/known`, { headers: auth });
    expect((await known.json()).rows).toEqual([]);
    const { x, y } = body.rect;
    const answer = await request.put(`${url}/crops/0`, {
      headers: auth,
      data: {
        rows: [
          {
            box: [40 - x, 60 - y, 960 - x, 220 - y],
            angle_deg: 0,
            graves: CELLS,
            label: '90',
            number_low: 1,
            number_high: CELLS,
            first_grave: 'left',
            certainty: 'high',
            cut_off: false,
          },
        ],
      },
    });
    expect(answer.status()).toBe(200);
    expect(await answer.json()).toMatchObject({ accepted: 1, finished: true, next: null });

    // The editor follows the run and shows the suggestion for review.
    await expect(page.getByRole('list', { name: 'Ehdotetut rivit' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(items(page)).toHaveCount(1);
    await expect(page.getByText('Rivi 90')).toBeVisible();
    await items(page).nth(0).getByRole('button', { name: 'Hyväksy', exact: true }).click();
    await expect(page.locator('.layers [id^="l-A-90-single-"]')).toHaveCount(1);

    // The key is still valid for the finished run, which says so; a repeat is refused with 409.
    const finished = await request.get(url, { headers: auth });
    expect(await finished.json()).toMatchObject({ finished: true });
    const repeat = await request.put(`${url}/crops/0`, { headers: auth, data: { rows: [] } });
    expect(repeat.status()).toBe(409);
  });

  test('an earlier agent run is listed and opens with its suggestions', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Aiemmat ehdotukset' })).toBeVisible();
    // The finished run of the first agent test had one suggestion, now on the map.
    await expect(page.getByText(/1 ehdotusta, Claude Code/)).toBeVisible();
    await page.getByRole('button', { name: 'Avaa', exact: true }).first().click();
    await expect(page.getByText(/on jo kartalla/)).toBeVisible();
  });

  test('a reload during an agent run shows its progress and a new text; the old text is not kept', async ({
    page,
    request,
  }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    await drawArea(page);
    await page.getByRole('button', { name: 'Anna Claude Codelle', exact: true }).click();
    const { url, key } = addressOf(await agentField(page).inputValue());

    await page.reload();
    await page.waitForSelector('[data-role="bg"]');
    await expect(page.locator('[data-agent-progress]')).toHaveText('0 / 1 kuvaa luettu.');
    // The text is not in storage: the view offers a new one instead.
    await expect(agentField(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Uusi ohje', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Uusi ohje', exact: true }).click();
    await expect(page.getByText('Uusi ohje on tehty. Vanha ohje ei enää toimi.')).toBeVisible();
    const fresh = addressOf(await agentField(page).inputValue());
    expect(fresh.key).not.toBe(key);
    expect(fresh.url).toBe(url);
    // The old key is refused at once; the new one reads the run.
    expect((await request.get(url, { headers: { authorization: `Bearer ${key}` } })).status()).toBe(
      401,
    );
    expect(
      (await request.get(url, { headers: { authorization: `Bearer ${fresh.key}` } })).status(),
    ).toBe(200);
    // Ends the run, so the next test can start one.
    await page.getByRole('button', { name: 'Peru ajo', exact: true }).click();
    await expect(page.getByText('Ajo peruttiin.', { exact: false })).toBeVisible();
  });

  test('copy, cancel: a cancelled agent run refuses its key and keeps what was found', async ({
    page,
    request,
  }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    await drawArea(page);
    await page.getByRole('button', { name: 'Anna Claude Codelle', exact: true }).click();
    const { url, key } = addressOf(await agentField(page).inputValue());

    await page.getByRole('button', { name: 'Kopioi ohje', exact: true }).click();
    await expect(page.locator('.ai-message')).toHaveText(
      /Ohje on kopioitu\.|Kopiointi ei onnistunut/,
    );

    await page.getByRole('button', { name: 'Peru ajo', exact: true }).click();
    await expect(
      page.getByText('Ajo peruttiin. Näytetään ne ehdotukset, jotka ehdittiin lukea.'),
    ).toBeVisible();
    expect((await request.get(url, { headers: { authorization: `Bearer ${key}` } })).status()).toBe(
      401,
    );
  });

  test('screenshots: the agent view with its text, and the phone width', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    await drawArea(page);
    await page.getByRole('button', { name: 'Anna Claude Codelle', exact: true }).click();
    // The text is shown with a fake key only.
    await agentField(page).evaluate((field, fake) => {
      field.value = field.value.replace(/sgm_[A-Za-z0-9_-]{43}/, fake);
    }, SHOT_KEY);
    await agentShot(page, 'text-desktop');

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('.ai-panel')).toBeVisible();
    await agentShot(page, 'text-phone');
  });

  test('the admin page: the switch saves without a server key, and says how suggestions are made', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await switchOn(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/admin/#/t/example/g/main/ai-mapping');
    await expect(
      page.getByRole('heading', { name: 'Tekoälykartoitus', exact: true }),
    ).toBeVisible();
    const toggle = page.getByLabel('Salli tekoälykartoitus tälle seurakunnalle');
    await expect(toggle).toBeEnabled();
    await expect(toggle).toBeChecked();
    await expect(
      page.getByText('Palvelimella ei ole tekoälyavainta.', { exact: false }),
    ).toBeVisible();
    await expect(page.getByText('Claude Code -ajosta', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'Tallenna', exact: true }).click();
    await expect(page.getByText('Tallennettu.', { exact: true })).toBeVisible();
    await agentShot(page, 'admin-desktop');
  });
});
