import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';
import { BASE_URL } from '../helpers/env.js';

const MAP = '/admin/#/t/example/g/main/map';
const WORKING = '/api/admin/t/example/g/main/map/working';
const HEADERS = { Origin: BASE_URL, 'Content-Type': 'application/json' };

// A small map with the background item (a g with an id inside the background layer).
const SEED = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
  <g data-layer="background" data-visible-default="true" data-sort="0"><g id="bg" data-tileset="tiles.sigma" data-dx="0" data-dy="0" data-scale="1" data-opacity="1" data-name="Map"/></g>
  <g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 500,0 500,500 0,500"/></g>
  <g data-layer="lines" data-visible-default="true" data-sort="2"/>
  <g data-layer="graves" data-visible-default="false" data-sort="3"/>
  <g data-layer="buildings" data-visible-default="true" data-sort="4"/>
  <g data-layer="statues" data-visible-default="true" data-sort="5"/>
  <g data-layer="paths" data-visible-default="true" data-sort="6"/>
</svg>`;

/** Draws a section with corners at the given fractions of the canvas, then names it. */
async function drawSection(page, name, [x0, y0, x1, y1]) {
  const canvas = page.locator('svg.canvas');
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
  await page.getByRole('button', { name: 'Piirrä osasto (S)' }).click();
  for (const [fx, fy] of [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ]) {
    await page.mouse.click(at(fx, fy).x, at(fx, fy).y);
  }
  await page.mouse.click(at(x0, y0).x, at(x0, y0).y);
  await page.getByLabel('Osaston nimi (esim. II)').fill(name);
  await page.getByRole('button', { name: 'Lisää', exact: true }).click();
  await expect(page.locator(`.layers [id^="s-${name}"]`)).toHaveCount(1);
}

/** The working copy as the server holds it now. */
async function workingSvg(page) {
  const res = await page.request.get(WORKING);
  return (await res.json()).svg;
}

/** Waits until the working copy holds every section id in `names`. */
async function expectSaved(page, names) {
  await expect
    .poll(async () => {
      const svg = await workingSvg(page);
      return names.every((name) => new RegExp(`id="s-${name}(-[a-z0-9]{8})?"`).test(svg));
    })
    .toBe(true);
}

test.describe('two editors on one map', () => {
  test.beforeEach(async ({ page }) => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
    await loginAs(page, 'dev-admin');
    const current = await page.request.get(WORKING);
    const { lock_version: lockVersion } = await current.json();
    const saved = await page.request.put(WORKING, {
      headers: HEADERS,
      data: { svg: SEED, lock_version: lockVersion },
    });
    expect(saved.status()).toBe(200);
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('both editors\u2019 sections and the background survive a second save and a reload', async ({
    browser,
  }) => {
    const contextA = await browser.newContext({ locale: 'fi-FI' });
    const contextB = await browser.newContext({ locale: 'fi-FI' });
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    await loginAs(pageA, 'dev-admin');
    await loginAs(pageB, 'dev-mapper');
    await pageA.goto(MAP);
    await pageB.goto(MAP);
    // Wait until both editors have loaded the seed map, before any answer is held.
    await expect(pageA.locator('.layers [id^="s-A"]')).toHaveCount(1);
    await expect(pageB.locator('.layers [id^="s-A"]')).toHaveCount(1);

    // Hold B's answers to the periodic check, so B saves without syncing: the window in which
    // the second save of B used to delete A's section. One held answer is released afterwards
    // (an older answer arriving after the saves), which must be ignored.
    const held = [];
    let holding = true;
    await pageB.route('**/api/admin/t/example/g/main/map/working', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      if (!holding) return route.fulfill({ response });
      held.push({ route, response });
      return undefined;
    });

    // A draws Z, B (who still has the old map) draws Y, then B saves a second time.
    await drawSection(pageA, 'Z', [0.1, 0.1, 0.3, 0.3]);
    await expectSaved(pageA, ['Z']);
    await drawSection(pageB, 'Y', [0.6, 0.1, 0.8, 0.3]);
    await expectSaved(pageB, ['Z', 'Y']);
    await expect(pageB.locator('.layers [id^="s-Z"]')).toHaveCount(1);
    await drawSection(pageB, 'X', [0.1, 0.6, 0.3, 0.8]);
    await expectSaved(pageB, ['Z', 'Y', 'X']);

    holding = false;
    for (const { route, response } of held) await route.fulfill({ response });

    // After a reload both editors see all three sections and the background.
    for (const page of [pageA, pageB]) {
      await page.reload();
      await expect(page.locator('svg.canvas')).toBeVisible();
      for (const name of ['Z', 'Y', 'X']) {
        await expect(page.locator(`.layers [id^="s-${name}"]`)).toHaveCount(1);
      }
      // The background item is not drawn as a .layers element, so check what the server holds.
      await expect.poll(async () => (await workingSvg(page)).includes('id="bg"')).toBe(true);
    }
    await contextA.close();
    await contextB.close();
  });

  test('undo after a merge removes only this editor\u2019s own section', async ({ browser }) => {
    const contextA = await browser.newContext({ locale: 'fi-FI' });
    const contextB = await browser.newContext({ locale: 'fi-FI' });
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    await loginAs(pageA, 'dev-admin');
    await loginAs(pageB, 'dev-mapper');
    await pageA.goto(MAP);
    await pageB.goto(MAP);

    await drawSection(pageA, 'Z', [0.1, 0.1, 0.3, 0.3]);
    await expectSaved(pageA, ['Z']);
    await drawSection(pageB, 'Y', [0.6, 0.1, 0.8, 0.3]);
    await expectSaved(pageB, ['Z', 'Y']);

    // A draws X; A's save brings in B's Y, which must appear in A's document.
    await drawSection(pageA, 'X', [0.1, 0.6, 0.3, 0.8]);
    await expectSaved(pageA, ['Z', 'Y', 'X']);
    await expect(pageA.locator('.layers [id^="s-Y"]')).toHaveCount(1);

    // Undo removes only X: Y and Z stay on A's canvas and in the working copy.
    await pageA.locator('svg.canvas').click({ position: { x: 5, y: 5 } });
    await pageA.keyboard.press('Control+z');
    await expect(pageA.locator('.layers [id^="s-X"]')).toHaveCount(0);
    await expect(pageA.locator('.layers [id^="s-Y"]')).toHaveCount(1);
    await expect
      .poll(async () => {
        const svg = await workingSvg(pageA);
        const has = (n) => new RegExp(`id="s-${n}(-[a-z0-9]{8})?"`).test(svg);
        return has('Y') && has('Z') && !has('X');
      })
      .toBe(true);
    await contextA.close();
    await contextB.close();
  });
  test('a section saved by another editor while this editor has unsaved work survives two saves', async ({
    browser,
  }) => {
    const contextA = await browser.newContext({ locale: 'fi-FI' });
    const contextB = await browser.newContext({ locale: 'fi-FI' });
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    await loginAs(pageA, 'dev-admin');
    await loginAs(pageB, 'dev-mapper');
    await pageA.goto(MAP);
    await pageB.goto(MAP);
    await expect(pageA.locator('.layers [id^="s-A"]')).toHaveCount(1);
    await expect(pageB.locator('.layers [id^="s-A"]')).toHaveCount(1);

    // B draws Y, which is not saved yet when A's section Z is saved through the API.
    await drawSection(pageB, 'Y', [0.6, 0.1, 0.8, 0.3]);
    const current = await (await pageA.request.get(WORKING)).json();
    const withZ = current.svg.replace(
      /(<g[^>]*data-layer="sections"[^>]*>)/,
      '$1<polygon id="s-Z" data-kind="section" data-section="Z" points="600,600 700,600 700,700 600,700"/>',
    );
    const put = await pageA.request.put(WORKING, {
      headers: HEADERS,
      data: { svg: withZ, base_svg: current.svg, lock_version: current.lock_version },
    });
    expect(put.status()).toBe(200);

    // B's next save brings Z in, and the save after it must not delete Z.
    await expectSaved(pageB, ['Y']);
    await drawSection(pageB, 'X', [0.1, 0.6, 0.3, 0.8]);
    await expectSaved(pageB, ['Z', 'Y', 'X']);

    for (const page of [pageA, pageB]) {
      await page.reload();
      await expect(page.locator('svg.canvas')).toBeVisible();
      for (const name of ['Z', 'Y', 'X']) {
        await expect(page.locator(`.layers [id^="s-${name}"]`)).toHaveCount(1);
      }
      await expect.poll(async () => (await workingSvg(page)).includes('id="bg"')).toBe(true);
    }
    await contextA.close();
    await contextB.close();
  });
});
