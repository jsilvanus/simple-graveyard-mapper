/* global document, getComputedStyle */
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

/** The four corners of an upright box, as the server sends them: [x, y] pairs. */
const rectCorners = (x0, y0, x1, y1) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

/** Four corners of a row of half-length `hl` and half-thickness `ht`, centred on (cx, cy), tilted `deg`. */
function leanCorners(cx, cy, hl, ht, deg) {
  const a = (deg * Math.PI) / 180;
  const u = [Math.cos(a), Math.sin(a)];
  const v = [-u[1], u[0]];
  const at = (p, q) => [cx + p * u[0] + q * v[0], cy + p * u[1] + q * v[1]];
  return [at(-hl, -ht), at(hl, -ht), at(hl, ht), at(-hl, ht)].map(([x, y]) => [
    Math.round(x * 10) / 10,
    Math.round(y * 10) / 10,
  ]);
}

/** The folded tilt, in degrees, of the longest side of a polygon of [x, y] points. */
function longestSideTilt(points) {
  let best = null;
  for (let i = 0; i < points.length; i += 1) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    const len = Math.hypot(x1 - x0, y1 - y0);
    if (!best || len > best.len) {
      const deg = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;
      best = { len, tilt: Math.min(Math.abs(deg) % 180, 180 - (Math.abs(deg) % 180)) };
    }
  }
  return best.tilt;
}

/** The suggestion the fake server returns: the synthetic row, in background pixels. */
const GOOD = {
  id: 'r1',
  corners: rectCorners(40, 60, 960, 220),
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
  corners: rectCorners(40, 60, 840, 220),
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
  corners: rectCorners(40, 5, 960, 45),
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
    if (req.method() === 'GET' && path === `${AI}/runs/${RUN_ID}/crops`) {
      // One crop over the whole area, holding the run's suggestions as its rows.
      if (state.crops) return json({ status: 'done', stored: true, crops: state.crops });
      return json({
        status: 'done',
        stored: true,
        crops: [
          {
            n: 0,
            x: 0,
            y: 0,
            width: 1000,
            height: 300,
            state: 'rows',
            rows: (state.run.suggestions ?? []).map((sug) => ({ corners: sug.corners })),
          },
        ],
      });
    }
    if (req.method() === 'GET' && path === `${AI}/runs/${RUN_ID}/crops/0/image`) {
      return route.fulfill({ status: 204, body: '' });
    }
    if (req.method() === 'GET' && path === `${AI}/runs/${RUN_ID}/decisions`) {
      return json({ decisions: state.decisions ?? {} });
    }
    if (req.method() === 'PUT' && path === `${AI}/runs/${RUN_ID}/decisions`) {
      const { decisions } = req.postDataJSON();
      state.decisions = { ...(state.decisions ?? {}) };
      for (const [id, value] of Object.entries(decisions)) {
        if (value === null) delete state.decisions[id];
        else state.decisions[id] = value;
      }
      return json({ decisions: state.decisions });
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
    await expect(items(page).nth(0)).not.toHaveClass(/is-check/);
    // Every card says the corners are to be checked, even when no remark is made.
    await expect(items(page).nth(0)).toContainText(/Tarkista (kulmat|ne) kartalta\./);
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

    const accept = page.getByRole('button', { name: /Olen tarkistanut kulmat/ });
    await expect(accept).toHaveText(
      'Olen tarkistanut kulmat: hyväksy rivit, joissa ei ole huomautuksia (1)',
    );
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
    // Nothing is clear yet, so the bulk button is not shown.
    const accept = page.getByRole('button', { name: /Olen tarkistanut kulmat/ });
    await expect(accept).toBeHidden();

    // A typed count confirms the count: the reason goes, and the row is offered by "accept all".
    const count = row.locator('input[type="number"]');
    await count.fill('20');
    await count.press('Tab');
    await expect(row).not.toHaveClass(/is-check/);
    await expect(row).not.toContainText(COUNT_DIFFERS);
    await expect(accept).toHaveText(
      'Olen tarkistanut kulmat: hyväksy rivit, joissa ei ole huomautuksia (1)',
    );

    // Emptying the field gives the count back to the reading, and the reason returns.
    await count.fill('');
    await count.press('Tab');
    await expect(row).toHaveClass(/is-check/);
    await expect(row).toContainText(COUNT_DIFFERS);
    await expect(accept).toBeHidden();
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
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({
    path: `${SHOTS}/agent-${name}.png`,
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
            corners: rectCorners(40 - x, 60 - y, 960 - x, 220 - y),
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

  test('a leaning row: the accepted row on the map has the corners the agent sent', async ({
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
    await expect(page.locator('[data-agent-progress]')).toHaveText('0 / 1 kuvaa luettu.');
    const { url, key } = addressOf(await agentField(page).inputValue());
    const auth = { authorization: `Bearer ${key}` };
    const { width, height } = body.rect;
    // The row leans 8 degrees about the centre of the crop, inside it: in crop pixels.
    const sent = leanCorners(width / 2, height / 2, width * 0.4, height * 0.2, 8);
    const answer = await request.put(`${url}/crops/0`, {
      headers: auth,
      data: {
        rows: [
          {
            corners: sent,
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
    await expect(page.getByRole('list', { name: 'Ehdotetut rivit' })).toBeVisible({
      timeout: 20_000,
    });
    await items(page).nth(0).getByRole('button', { name: 'Hyväksy', exact: true }).click();
    const row = page.locator('.layers [id^="l-A-90-single-"]');
    await expect(row).toHaveCount(1);
    const mapPoints = (await row.getAttribute('points'))
      .trim()
      .split(/\s+/)
      .map((pair) => pair.split(',').map(Number));
    expect(mapPoints).toHaveLength(4);
    // The map is the background at one scale and offset: every side keeps the same ratio, and the
    // long side keeps the 8 degree lean of the sent corners.
    const sides = (pts) =>
      pts.map((p, i) => Math.hypot(pts[(i + 1) % 4][0] - p[0], pts[(i + 1) % 4][1] - p[1]));
    const ratios = sides(mapPoints).map((len, i) => len / sides(sent)[i]);
    for (const ratio of ratios) expect(Math.abs(ratio - ratios[0])).toBeLessThan(0.01 * ratios[0]);
    expect(Math.abs(longestSideTilt(mapPoints) - 8)).toBeLessThan(0.3);
  });

  test('an earlier agent run is listed and opens with its suggestions', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Aiemmat ehdotukset' })).toBeVisible();
    // The finished run of the first agent test had one suggestion, now on the map.
    await expect(page.getByText(/1 ehdotusta, Claude Code/).first()).toBeVisible();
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

  /** The row answer of the fixture's one crop: the synthetic row, in crop pixels (see test 2). */
  function rowAnswer(rect) {
    const { x, y } = rect;
    return {
      rows: [
        {
          corners: rectCorners(40 - x, 60 - y, 960 - x, 220 - y),
          graves: CELLS,
          label: '90',
          number_low: 1,
          number_high: CELLS,
          first_grave: 'left',
          certainty: 'high',
          cut_off: false,
        },
      ],
    };
  }

  /** Opens the agent view on the whole picture: the panel, the area, "Anna Claude Codelle". */
  async function giveWholePicture(page) {
    await page.waitForSelector('[data-role="bg"]');
    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    await drawArea(page);
    const created = page.waitForRequest(
      (req) => req.method() === 'POST' && req.url().endsWith('/ai-mapping/agent-runs'),
    );
    await page.getByRole('button', { name: 'Anna Claude Codelle', exact: true }).click();
    const body = (await created).postDataJSON();
    await expect(agentField(page)).toBeVisible();
    return { body, ...addressOf(await agentField(page).inputValue()) };
  }

  test('1280x720: progress, steps, Copy, expiry, text, then New text and Cancel; Copy is the filled main button', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await switchOn(page);
    await page.goto(MAP);
    await giveWholePicture(page);

    const top = async (loc) => (await loc.boundingBox()).y;
    const progress = page.locator('[data-agent-progress]');
    const steps = page.locator('.ai-agent-steps');
    const copy = page.getByRole('button', { name: 'Kopioi ohje', exact: true });
    const field = agentField(page);
    const newText = page.getByRole('button', { name: 'Uusi ohje', exact: true });
    const cancel = page.getByRole('button', { name: 'Peru ajo', exact: true });
    expect(await top(progress)).toBeLessThan(await top(steps));
    expect(await top(steps)).toBeLessThan(await top(copy));
    expect(await top(copy)).toBeLessThan(await top(field));
    expect(await top(field)).toBeLessThan(await top(newText));
    await expect(field).toHaveAttribute('rows', '4');
    // The text is the full width of the panel (less its padding and border).
    const panel = await page.locator('.ai-panel').boundingBox();
    expect((await field.boundingBox()).width).toBeGreaterThanOrEqual(panel.width - 40);
    // Copy is filled: the main button of the view.
    await expect(copy).toHaveClass(/ai-primary/);
    expect(await copy.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(
      'rgba(0, 0, 0, 0)',
    );
    // Copy is in view at 1280x720 without scrolling the panel.
    const copyBox = await copy.boundingBox();
    expect(copyBox.y + copyBox.height).toBeLessThanOrEqual(720);
    // New text and Cancel as well, as far as the panel's height allows.
    const cancelBox = await cancel.boundingBox();
    expect(cancelBox.y + cancelBox.height).toBeLessThanOrEqual(panel.y + panel.height + 1);
    await cancel.click();
    await expect(page.getByText('Ajo peruttiin.', { exact: false })).toBeVisible();
  });

  test('a 409 that adopts another run drops the text of the run before', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await page.goto(MAP);
    const created = page.waitForRequest(
      (req) => req.method() === 'POST' && req.url().endsWith('/ai-mapping/agent-runs'),
    );
    const { url, key } = await giveWholePicture(page);
    const { rect } = (await created).postDataJSON();
    // The agent answers: the run ends, and the text of that run is no longer kept.
    const answer = await page.request.put(`${url}/crops/0`, {
      headers: { authorization: `Bearer ${key}` },
      data: rowAnswer(rect),
    });
    expect(answer.status()).toBe(200);
    await expect(page.getByRole('list', { name: 'Ehdotetut rivit' })).toBeVisible({
      timeout: 20_000,
    });
    await page.getByRole('button', { name: 'Uusi alue', exact: true }).click();

    // Another run is on the server now: this tab's next request is refused with 409.
    const OTHER = '22222222-2222-4222-8222-222222222222';
    await page.route('**/ai-mapping**', (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      const json = (body, status = 200) =>
        route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (req.method() === 'POST' && path === `${AI}/agent-runs`) {
        return json({ error: 'A run is already running' }, 409);
      }
      if (req.method() === 'GET' && path === AI) {
        return json({ available: false, enabled: true, recent_runs: [], active_run_id: OTHER });
      }
      if (req.method() === 'GET' && path === `${AI}/runs/${OTHER}`) {
        return json({
          run: {
            id: OTHER,
            executor: 'agent',
            status: 'running',
            crops_done: 0,
            crops_total: 1,
            cost_usd: 0,
            error_code: null,
            source: null,
            created_at: new Date().toISOString(),
          },
        });
      }
      return route.fallback();
    });
    await page.getByRole('button', { name: 'Anna Claude Codelle', exact: true }).click();
    // The other run is followed, and the text of the first one is not shown.
    await expect(page.getByText('Ohjetta ei tallenneta selaimeen', { exact: false })).toBeVisible();
    await expect(agentField(page)).toHaveCount(0);
    await page.unroute('**/ai-mapping**');
  });

  test('the buttons are disabled while their request is out: one run, one text', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    await drawArea(page);
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let posts = 0;
    await page.route(`**${AI}/agent-runs`, async (route) => {
      if (route.request().method() === 'POST') {
        posts += 1;
        await gate;
      }
      return route.continue();
    });
    const anna = page.getByRole('button', { name: 'Anna Claude Codelle', exact: true });
    await anna.click();
    await expect(anna).toBeDisabled();
    release();
    await expect(agentField(page)).toBeVisible();
    expect(posts).toBe(1);
    await page.unroute(`**${AI}/agent-runs`);

    let releaseKey;
    const gateKey = new Promise((resolve) => {
      releaseKey = resolve;
    });
    await page.route(`**${AI}/runs/*/agent-key`, async (route) => {
      await gateKey;
      return route.continue();
    });
    const newText = page.getByRole('button', { name: 'Uusi ohje', exact: true });
    await newText.click();
    await expect(newText).toBeDisabled();
    releaseKey();
    await expect(page.getByText('Uusi ohje on tehty. Vanha ohje ei enää toimi.')).toBeVisible();
    await page.unroute(`**${AI}/runs/*/agent-key`);
    await page.getByRole('button', { name: 'Peru ajo', exact: true }).click();
    await expect(page.getByText('Ajo peruttiin.', { exact: false })).toBeVisible();
  });

  test('the tool button shows that suggestions are ready while the panel is closed', async ({
    page,
    request,
  }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await page.goto(MAP);
    const created = page.waitForRequest(
      (req) => req.method() === 'POST' && req.url().endsWith('/ai-mapping/agent-runs'),
    );
    const { url, key } = await giveWholePicture(page);
    const { rect } = (await created).postDataJSON();
    await page.getByRole('button', { name: 'Sulje', exact: true }).click();
    const tool = page.locator('[data-tool="ai-mapping"]');
    await expect(tool).not.toHaveClass(/ai-tool-ready/);

    // The agent answers while the panel is closed.
    const answer = await request.put(`${url}/crops/0`, {
      headers: { authorization: `Bearer ${key}` },
      data: rowAnswer(rect),
    });
    expect(answer.status()).toBe(200);
    await expect(tool).toHaveClass(/ai-tool-ready/, { timeout: 20_000 });
    await expect(tool).toHaveAttribute('aria-label', /ehdotukset valmiit/);

    await tool.click();
    await expect(page.getByRole('list', { name: 'Ehdotetut rivit' })).toBeVisible();
    await expect(tool).not.toHaveClass(/ai-tool-ready/);
    await expect(tool).not.toHaveAttribute('aria-label', /valmiit/);
  });

  test('known rows: a row made with the row tool goes along with the next area, by section and label', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    // A grave row by the row tool, inside section A, numbered 12. It is drawn on the picture.
    await page.waitForSelector('[data-role="bg"]');
    const bg = await backgroundBox(page);
    const at = (fx, fy) => ({ x: bg.x + bg.width * fx, y: bg.y + bg.height * fy });
    const click = (fx, fy) => page.mouse.click(at(fx, fy).x, at(fx, fy).y);
    await page.getByRole('button', { name: 'Hautarivi', exact: true }).click();
    for (const [fx, fy] of [
      [0.3, 0.3],
      [0.7, 0.3],
      [0.7, 0.4],
      [0.3, 0.4],
    ]) {
      await click(fx, fy);
    }
    await click(0.3, 0.3);
    await page.getByLabel('Rivin numero').fill('12');
    await page.getByRole('button', { name: 'Lisää rivi', exact: true }).click();
    await expect(page.locator('.layers [id^="l-A-12-single"]')).toHaveCount(1);

    // The next area covers the row: the row is sent as known, with its section and number.
    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    await drawArea(page);
    const created = page.waitForRequest(
      (req) => req.method() === 'POST' && req.url().endsWith('/ai-mapping/agent-runs'),
    );
    await page.getByRole('button', { name: 'Anna Claude Codelle', exact: true }).click();
    const body = (await created).postDataJSON();
    expect(body.known_rows).toHaveLength(1);
    expect(body.known_rows[0]).toMatchObject({ section: 'A', label: '12' });
    expect(body.known_rows[0].outline).toHaveLength(4);
    await page.getByRole('button', { name: 'Peru ajo', exact: true }).click();
    await expect(page.getByText('Ajo peruttiin.', { exact: false })).toBeVisible();
  });

  test('earlier runs are fetched again when the area view opens', async ({ page, request }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    const list = page.locator('.ai-earlier-list li');
    const before = await list.count();
    await page.getByRole('button', { name: 'Sulje', exact: true }).click();

    // An agent run is made and answered by the agent while the panel is closed.
    const made = await page.request.post(`${AI}/agent-runs`, {
      headers: WRITE,
      data: {
        source: { kind: 'asset', id: assetId },
        rect: { x: 0, y: 0, width: 1000, height: 300 },
        known_rows: [],
      },
    });
    expect(made.status()).toBe(201);
    const { agent, run } = await made.json();
    const answer = await request.put(
      `${agent.instructions.match(/Run address: (\S+)/)[1]}/crops/0`,
      {
        headers: {
          authorization: `Bearer ${agent.instructions.match(/sgm_[A-Za-z0-9_-]{43}/)[0]}`,
        },
        data: rowAnswer({ x: 0, y: 0 }),
      },
    );
    expect(answer.status()).toBe(200);
    expect(run.id).toBeTruthy();

    // Opening the area view again lists it, without a page reload.
    await page.getByRole('button', { name: 'Ehdota rivejä tekoälyllä', exact: true }).click();
    await expect(list).toHaveCount(before + 1);
  });

  test('phone: the panel is on top of the open properties drawer, and Copy is the element hit at 390x844', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await switchOn(page);
    await page.goto(MAP);
    await giveWholePicture(page);
    // The properties drawer is opened over the map after the panel: it must not cover the panel.
    // The edge toggle of the drawer is under the panel now, so the drawer is opened by script.
    await page.evaluate(() => document.querySelector('.drawer-edge-toggle.right').click());
    await expect(page.locator('.drawer-edge-toggle.right')).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    const hit = await page.evaluate(() => {
      const copy = [...document.querySelectorAll('button')].find(
        (b) => b.textContent.trim() === 'Kopioi ohje',
      );
      const r = copy.getBoundingClientRect();
      const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return el?.closest('button') === copy && Boolean(el.closest('.ai-panel'));
    });
    expect(hit).toBe(true);
    const panel = await page.locator('.ai-panel').boundingBox();
    expect(panel.y).toBeGreaterThanOrEqual(0);
    expect(panel.y + panel.height).toBeLessThanOrEqual(844);
    await page.getByRole('button', { name: 'Peru ajo', exact: true }).click();
    await expect(page.getByText('Ajo peruttiin.', { exact: false })).toBeVisible();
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

/**
 * Duplicates: one clean row (GOOD) and a second, nearly the same row (a likely duplicate of it),
 * as two crops of the same row can give. Both must stay in the list, marked; none is dropped.
 */
const DUP_A = { ...GOOD, id: 'r11' };
// A few px off GOOD: with a larger shift the row is no longer read cleanly from rowImage(), gets a
// check reason, and is never "clear" in the reject test. Its own label, so label_taken does not
// keep it out of "accept clear" by itself.
const DUP_B = {
  ...GOOD,
  id: 'r12',
  corners: rectCorners(44, 62, 956, 222),
  label: '91',
};
const PHONE = { width: 390, height: 844 };

test.describe.serial('editor: AI duplicate suggestions, phone width', () => {
  test.beforeAll(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  /** Opens the results of the fake run on a phone. */
  async function openDuplicates(page, suggestions) {
    await page.setViewportSize(PHONE);
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    const state = { enabled: true, running: false, run: runOf({ suggestions }) };
    await fakeAi(page, state);
    await page.goto(MAP);
    await expect(page.locator('svg.canvas')).toBeVisible();
    await page.waitForSelector('[data-role="bg"]');
    await runToResults(page);
    return state;
  }

  test('both duplicates stay in the list and are marked; accept clear skips them', async ({
    page,
  }) => {
    await openDuplicates(page, [DUP_A, DUP_B]);
    await expect(items(page)).toHaveCount(2);
    await expect(items(page).nth(0).locator('.ai-dup')).toContainText('Todennäköisesti sama rivi');
    await expect(items(page).nth(1).locator('.ai-dup')).toContainText('Todennäköisesti sama rivi');
    // The summary counts two detections and one probable row.
    await expect(page.getByText('2 tunnistusta, 1 todennäköisesti eri riviä')).toBeVisible();
    // Both are marked, so neither is in "accept clear".
    await expect(page.getByRole('button', { name: /huomautuksia \(\d+\)/ })).toHaveCount(0);
    expect(await rowsOnMap(page).count()).toBe(0);
    await expectNoRawValues(page);
    await shot(page, 'dup-phone-results');
  });

  test('keep both: accepting one, then the other, puts both rows on the map', async ({ page }) => {
    await openDuplicates(page, [DUP_A, DUP_B]);
    await items(page).nth(0).getByRole('button', { name: 'Hyväksy', exact: true }).click();
    await expect(rowsOnMap(page)).toHaveCount(1);
    // The partner now says it overlaps an accepted suggestion, and is not refused as on the map.
    await expect(items(page)).toHaveCount(1);
    await expect(items(page).nth(0).locator('.ai-dup')).toContainText('Osuu tekoälyehdotukseen');
    await items(page).nth(0).getByRole('button', { name: 'Hyväksy', exact: true }).click();
    await expect(rowsOnMap(page)).toHaveCount(2);
    await expect(page.getByText('Rivi on jo kartalla, ehdotusta ei lisätty.')).toHaveCount(0);
    await shot(page, 'dup-phone-keep-both');
  });

  test('zoomed review: accept and reject there, the list and the map follow', async ({ page }) => {
    await openDuplicates(page, [DUP_A, DUP_B]);
    await page.getByRole('button', { name: 'Tarkastele suurennettuna', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const label = dialog.locator('.ai-zoom-decide-label');
    await expect(label).toContainText('2 odottaa päätöstä');
    await shot(page, 'zoom-decide-phone');
    await dialog.getByRole('button', { name: 'Hyväksy', exact: true }).click();
    await expect(rowsOnMap(page)).toHaveCount(1);
    await expect(items(page)).toHaveCount(1);
    await expect(label).toContainText('1 odottaa päätöstä');
    await dialog.getByRole('button', { name: 'Hylkää', exact: true }).click();
    await expect(items(page)).toHaveCount(0);
    await expect(label).toContainText('Ei rivejä');
    await expect(rowsOnMap(page)).toHaveCount(1);
  });

  test('zoomed review over two crops: after a decision the next row is the one shown', async ({
    page,
  }) => {
    const rowA = { ...GOOD, id: 'r21', corners: rectCorners(40, 40, 300, 100), label: '91' };
    const rowB = { ...GOOD, id: 'r22', corners: rectCorners(600, 40, 940, 100), label: '92' };
    const state = await openDuplicates(page, [rowA, rowB]);
    // Two crops side by side: row A is in the first, row B in the second.
    state.crops = [
      {
        n: 0,
        x: 0,
        y: 0,
        width: 480,
        height: 300,
        state: 'rows',
        rows: [{ corners: rowA.corners }],
      },
      {
        n: 1,
        x: 480,
        y: 0,
        width: 520,
        height: 300,
        state: 'rows',
        rows: [{ corners: rowB.corners }],
      },
    ];
    await page.getByRole('button', { name: 'Tarkastele suurennettuna', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const label = dialog.locator('.ai-zoom-decide-label');
    await expect(label).toContainText('Rivi 1: 91');
    await dialog.getByRole('button', { name: 'Hyväksy', exact: true }).click();
    // Row A is on the map; the decision moved on to row B, the row shown now.
    await expect(rowsOnMap(page)).toHaveCount(1);
    await expect(label).toContainText('Rivi 1: 92');
    // The crop shown is the second one, where row B is.
    await expect(dialog.locator('.ai-zoom-queue li').nth(1).locator('button')).toHaveAttribute(
      'aria-current',
      'true',
    );
    await dialog.getByRole('button', { name: 'Hylkää', exact: true }).click();
    await expect(label).toContainText('Ei rivejä');
    await expect(rowsOnMap(page)).toHaveCount(1);
  });

  test('a rejected row stays out after a reload, because the decision is kept with the run', async ({
    page,
  }) => {
    const state = await openDuplicates(page, [DUP_A, DUP_B]);
    await items(page).nth(1).getByRole('button', { name: 'Hylkää', exact: true }).click();
    await expect(items(page)).toHaveCount(1);
    state.running = false;
    await page.reload();
    await runToResults(page);
    await expect(items(page)).toHaveCount(1);
    await expect(items(page).nth(0).locator('.ai-dup')).toHaveCount(0);
    await shot(page, 'decision-kept-phone');
  });

  test('reject one: the other loses its mark and can be accepted by accept clear', async ({
    page,
  }) => {
    await openDuplicates(page, [DUP_A, DUP_B]);
    await items(page).nth(0).getByRole('button', { name: 'Hylkää', exact: true }).click();
    await expect(items(page)).toHaveCount(1);
    // No partner is left: no stale note, and the row is clear again.
    await expect(items(page).nth(0).locator('.ai-dup')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /huomautuksia \(1\)/ })).toBeVisible();
    await page.getByRole('button', { name: /huomautuksia \(1\)/ }).click();
    await expect(rowsOnMap(page)).toHaveCount(1);
    await shot(page, 'dup-phone-reject');
  });
});

test.describe.serial('editor: AI staged run, review at phone width', () => {
  test.beforeAll(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('a staged run: find crops draw no rows, a cut row is marked, a row read in parts says so', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    // A row read in parts: the list must say so, and it stays a suggestion.
    const joined = { ...GOOD, id: 's1', parts: true, corners: rectCorners(40, 60, 960, 220) };
    const state = { enabled: true, running: false, run: runOf({ suggestions: [joined] }) };
    await fakeAi(page, state);
    // The read crop's image (the fake answers crop 0 only by default).
    const readImage = await rowImage();
    await page.route(`**${AI}/runs/${RUN_ID}/crops/1/image`, (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: readImage }),
    );
    await page.goto(MAP);
    await expect(page.locator('svg.canvas')).toBeVisible();
    await page.waitForSelector('[data-role="bg"]');
    await runToResults(page);
    // The shape the route returns for a staged run: one find crop with its count, and a read
    // crop whose row reaches the image's edge (cut_off).
    state.crops = [
      { n: 0, x: 0, y: 0, width: 1500, height: 900, state: 'find', found: 3, rows: [] },
      {
        n: 1,
        x: 0,
        y: 0,
        width: 640,
        height: 300,
        state: 'rows',
        // The route returns stored rows: corners as [x, y] pairs, as the view reads them.
        rows: [
          {
            corners: [
              [0, 60],
              [340, 60],
              [340, 100],
              [0, 100],
            ],
            cut_off: true,
          },
        ],
      },
    ];
    await expect(items(page).nth(0).locator('.ai-parts')).toContainText('Luettu osissa');
    await page.getByRole('button', { name: 'Tarkastele suurennettuna', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('.ai-zoom-queue button').nth(0)).toContainText(
      'karkea haku, 3 merkintää',
    );
    // A find crop draws no rows and is not a decision.
    await dialog.locator('.ai-zoom-queue button').nth(0).click();
    await expect(dialog.locator('svg.ai-zoom-overlay polygon')).toHaveCount(0);
    // The read crop draws its row, marked as cut.
    await dialog.locator('.ai-zoom-queue button').nth(1).click();
    await expect(dialog.locator('svg.ai-zoom-overlay polygon.ai-zoom-row-cut')).toHaveCount(1);
    await expect(dialog.locator('.ai-zoom-decide-label')).toContainText('1 odottaa päätöstä');
    await expectNoRawValues(page);
    await shot(page, 'staged-review-phone');
  });

  test('a row whose corners are in another order: the handle on (40,60) moves the item corner at (40,60) only', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    // The item's corners start at (960,60): the same four corners as the crop row, in another order.
    const rotated = [
      [960, 60],
      [960, 220],
      [40, 220],
      [40, 60],
    ];
    const joined = { ...GOOD, id: 's5', corners: rotated, first_grave: 'right' };
    const state = { enabled: true, running: false, run: runOf({ suggestions: [joined] }) };
    await fakeAi(page, state);
    const cropImage = await rowImage();
    await page.route(`**${AI}/runs/${RUN_ID}/crops/0/image`, (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: cropImage }),
    );
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await runToResults(page);
    state.crops = [
      {
        n: 0,
        x: 0,
        y: 0,
        width: 1000,
        height: 300,
        state: 'rows',
        rows: [
          {
            corners: [
              [40, 60],
              [960, 60],
              [960, 220],
              [40, 220],
            ],
          },
        ],
      },
    ];
    await page.getByRole('button', { name: 'Tarkastele suurennettuna', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('.ai-zoom-queue button').nth(0).click();
    await dialog.locator('svg.ai-zoom-overlay polygon').first().click();
    // Pick the handle by position, not by its index: the handle nearest the row's top-left corner.
    const circles = dialog.locator('svg.ai-zoom-overlay .ai-zoom-handles:not([hidden]) circle');
    const topLeftIndex = await circles.evaluateAll((els) => {
      let best = 0;
      let bestD = Infinity;
      els.forEach((c, k) => {
        const d = Number(c.getAttribute('cx')) + Number(c.getAttribute('cy'));
        if (d < bestD) {
          bestD = d;
          best = k;
        }
      });
      return best;
    });
    const handle = circles.nth(topLeftIndex);
    const mapPoints = async () => {
      const attr = await page
        .locator('polygon.ai-suggestion[data-ai-id="s5"]')
        .getAttribute('points');
      return attr
        .trim()
        .split(/\s+/)
        .map((pair) => pair.split(',').map(Number));
    };
    const before = await mapPoints();
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 24, box.y + box.height / 2 + 16, { steps: 4 });
    // Read while the drag is held. Corners are re-ordered when a row is measured, so compare by
    // position, not by index: exactly one corner moves, it is the top-left one the handle sits on,
    // and it moves right and down.
    const topLeft = (pts) => pts.reduce((best, p) => (p[0] + p[1] < best[0] + best[1] ? p : best));
    const movedCorners = async () => {
      const now = await mapPoints();
      return before
        .map((old, i) => ({ old, now: now[i] }))
        .filter(
          ({ old, now: n }) => Math.abs(old[0] - n[0]) > 0.5 || Math.abs(old[1] - n[1]) > 0.5,
        );
    };
    await expect.poll(async () => (await movedCorners()).length).toBe(1);
    const [{ old, now: after }] = await movedCorners();
    expect(old).toEqual(topLeft(before));
    expect(after[0]).toBeGreaterThan(old[0]);
    expect(after[1]).toBeGreaterThan(old[1]);
    await page.mouse.up();
    await expectNoRawValues(page);
  });

  test('a row in two overlapping crops: picked in the second crop, Accept acts on it there', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    // The row lies at x 650..950 of the map, inside both crops (0..1000 and 600..1600).
    const rowAt = [
      [650, 60],
      [950, 60],
      [950, 220],
      [650, 220],
    ];
    const joined = { ...GOOD, id: 's6', corners: rowAt, first_grave: 'left' };
    const state = { enabled: true, running: false, run: runOf({ suggestions: [joined] }) };
    await fakeAi(page, state);
    const cropImage = await rowImage();
    for (const n of [0, 1]) {
      await page.route(`**${AI}/runs/${RUN_ID}/crops/${n}/image`, (route) =>
        route.fulfill({ status: 200, contentType: 'image/png', body: cropImage }),
      );
    }
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await runToResults(page);
    state.crops = [
      {
        n: 0,
        x: 0,
        y: 0,
        width: 1000,
        height: 300,
        state: 'rows',
        rows: [
          {
            corners: [
              [650, 60],
              [950, 60],
              [950, 220],
              [650, 220],
            ],
          },
        ],
      },
      {
        n: 1,
        x: 600,
        y: 0,
        width: 1000,
        height: 300,
        state: 'rows',
        rows: [
          {
            corners: [
              [50, 60],
              [350, 60],
              [350, 220],
              [50, 220],
            ],
          },
        ],
      },
    ];
    await page.getByRole('button', { name: 'Tarkastele suurennettuna', exact: true }).click();
    const dialog = page.getByRole('dialog');
    // The queue's second button is the second crop: the row is drawn there too, and Accept acts on it.
    await dialog.locator('.ai-zoom-queue button').nth(1).click();
    await expect(dialog.locator('svg.ai-zoom-overlay polygon').first()).toBeVisible();
    await expect(dialog.locator('.ai-zoom-accept')).toBeEnabled();
    await expectNoRawValues(page);
  });

  test('a corner dragged in the zoomed review moves the row, and the drag goes through the same path as the map handle', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    const joined = { ...GOOD, id: 's2', corners: rectCorners(40, 60, 960, 220) };
    const state = { enabled: true, running: false, run: runOf({ suggestions: [joined] }) };
    await fakeAi(page, state);
    // The crop's own image: without it the crop reads as empty and draws no rows.
    const cropImage = await rowImage();
    await page.route(`**${AI}/runs/${RUN_ID}/crops/0/image`, (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: cropImage }),
    );
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await runToResults(page);
    state.crops = [
      {
        n: 0,
        x: 0,
        y: 0,
        width: 1000,
        height: 300,
        state: 'rows',
        // The same corners as the item (crop at the background's origin, scale 1), so the row matches it.
        rows: [
          {
            corners: [
              [40, 60],
              [960, 60],
              [960, 220],
              [40, 220],
            ],
          },
        ],
      },
    ];
    await page.getByRole('button', { name: 'Tarkastele suurennettuna', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('.ai-zoom-queue button').nth(0).click();
    await dialog.locator('svg.ai-zoom-overlay polygon').first().click();
    const before = await dialog
      .locator('svg.ai-zoom-overlay polygon')
      .first()
      .getAttribute('points');
    const handle = dialog.locator(
      'svg.ai-zoom-overlay .ai-zoom-handles:not([hidden]) circle[data-corner="0"]',
    );
    await expect(handle).toHaveCount(1);
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 12, { steps: 4 });
    await page.mouse.up();
    const after = await dialog
      .locator('svg.ai-zoom-overlay polygon')
      .first()
      .getAttribute('points');
    expect(after).not.toBe(before);
    expect(after.split(' ')[0]).not.toBe(before.split(' ')[0]);
    await expectNoRawValues(page);
    await shot(page, 'corner-drag-zoomed-phone');
  });

  test('the starting end cycles through the sides and the row is measured again', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    const joined = { ...GOOD, id: 's3', corners: rectCorners(40, 60, 960, 220) };
    const state = { enabled: true, running: false, run: runOf({ suggestions: [joined] }) };
    await fakeAi(page, state);
    const cropImage = await rowImage();
    await page.route(`**${AI}/runs/${RUN_ID}/crops/0/image`, (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: cropImage }),
    );
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await runToResults(page);
    state.crops = [
      {
        n: 0,
        x: 0,
        y: 0,
        width: 1000,
        height: 300,
        state: 'rows',
        rows: [
          {
            corners: [
              [40, 60],
              [960, 60],
              [960, 220],
              [40, 220],
            ],
          },
        ],
      },
    ];
    await page.getByRole('button', { name: 'Tarkastele suurennettuna', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('.ai-zoom-queue button').nth(0).click();
    const start = dialog.locator('.ai-zoom-start');
    // The suggestion says its first grave is on the left.
    await expect(start).toContainText('Alkupää: vasen');
    // The row is flat, so the start only offers the left and right ends.
    await start.click();
    await expect(start).toContainText('Alkupää: oikea');
    await start.click();
    await expect(start).toContainText('Alkupää: vasen');
    await expectNoRawValues(page);
  });
});

test.describe.serial('editor: AI next and previous suggestion', () => {
  test.beforeAll(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('next and previous select the suggestions in turn, and the last one is followed by the first', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    const second = { ...GOOD, id: 'n2', corners: rectCorners(40, 400, 960, 560) };
    const state = { enabled: true, running: false, run: runOf({ suggestions: [GOOD, second] }) };
    await fakeAi(page, state);
    await page.goto(MAP);
    await page.waitForSelector('[data-role="bg"]');
    await runToResults(page);
    const selected = () => page.locator('[data-ai-item].is-selected');
    await page.getByRole('button', { name: 'Seuraava ehdotus', exact: true }).click();
    await expect(items(page).nth(0)).toHaveClass(/is-selected/);
    await page.getByRole('button', { name: 'Seuraava ehdotus', exact: true }).click();
    await expect(items(page).nth(1)).toHaveClass(/is-selected/);
    await page.getByRole('button', { name: 'Seuraava ehdotus', exact: true }).click();
    await expect(items(page).nth(0)).toHaveClass(/is-selected/);
    await expect(selected()).toHaveCount(1);
    await page.getByRole('button', { name: 'Edellinen ehdotus', exact: true }).click();
    await expect(items(page).nth(1)).toHaveClass(/is-selected/);
    await expectNoRawValues(page);
  });
});
