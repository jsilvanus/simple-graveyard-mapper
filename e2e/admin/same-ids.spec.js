import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';

const MAP = '/admin/#/t/example/g/main/map';
const WORKING = '/api/admin/t/example/g/main/map/working';
const WORKING_GLOB = '**/api/admin/t/example/g/main/map/working';

// One section A in the top-left quarter of the map, with no rows yet.
const SEED = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
  <g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 500,0 500,500 0,500"/></g>
  <g data-layer="lines" data-visible-default="true" data-sort="2"/>
  <g data-layer="graves" data-visible-default="false" data-sort="3"/>
  <g data-layer="buildings" data-visible-default="true" data-sort="4"/>
  <g data-layer="statues" data-visible-default="true" data-sort="5"/>
  <g data-layer="paths" data-visible-default="true" data-sort="6"/>
  <g data-layer="trees" data-visible-default="true" data-sort="7"/>
</svg>`;

/** Clicks a rectangle given as fractions (0..1) of section A's on-screen box. */
async function clickRect(page, [x0, y0, x1, y1]) {
  const box = await page.locator('.layers [id="s-A"]').boundingBox();
  const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
  for (const [fx, fy] of [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
    [x0, y0],
  ]) {
    await page.mouse.click(at(fx, fy).x, at(fx, fy).y);
  }
}

/** Draws a grave row with the given number inside section A. */
async function drawRow(page, number, rect) {
  await page.getByRole('button', { name: 'Hautarivi', exact: true }).click();
  await clickRect(page, rect);
  await page.getByLabel('Rivin numero').fill(String(number));
  await page.getByRole('button', { name: 'Lisää rivi', exact: true }).click();
  await expect(page.locator('.layers [data-line="' + number + '"]')).toHaveCount(1);
}

/** Puts a tree inside section A: the Kohde tool, kind Puu, a click on the map, then Lisää kohde. */
async function drawTree(page, fx, fy, name) {
  await page.getByRole('button', { name: 'Kohde', exact: true }).click();
  await page.getByLabel('Kohteen tyyppi').selectOption('tree');
  const box = await page.locator('.layers [id="s-A"]').boundingBox();
  await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  await page.getByLabel('Nimi', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Lisää kohde', exact: true }).click();
  await expect(page.locator('.layers [data-kind="tree"]')).toHaveCount(1);
}

/** The stored working copy, as the server holds it now. */
async function storedSvg(page) {
  return (await (await page.request.get(WORKING)).json()).svg;
}

test.describe('two editors who draw at the same moment', () => {
  test.beforeEach(async ({ page }) => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const status = await page.evaluate(
      async ({ url, svg }) => {
        const cur = await (await fetch(url)).json();
        const r = await fetch(url, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ svg, lock_version: cur.lock_version, base_svg: cur.svg }),
        });
        return r.status;
      },
      { url: WORKING, svg: SEED },
    );
    expect(status).toBe(200);
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  /**
   * Both editors draw, each before the other has saved. Their saves are held and then sent
   * together, so they reach the server at the same moment.
   */
  async function drawTogetherAndSubmit(browser, drawA, drawB) {
    const contextA = await browser.newContext({ locale: 'fi-FI' });
    const contextB = await browser.newContext({ locale: 'fi-FI' });
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    await loginAs(pageA, 'dev-admin');
    await loginAs(pageB, 'dev-admin');
    await pageA.goto(MAP);
    await pageB.goto(MAP);
    await expect(pageA.locator('.layers [id="s-A"]')).toHaveCount(1);
    await expect(pageB.locator('.layers [id="s-A"]')).toHaveCount(1);

    const held = [];
    for (const page of [pageA, pageB]) {
      await page.route(WORKING_GLOB, async (route) => {
        if (route.request().method() !== 'PUT') return route.continue();
        held.push(route);
        return undefined;
      });
    }
    await drawA(pageA);
    await drawB(pageB);
    await expect.poll(() => held.length).toBeGreaterThanOrEqual(2, { timeout: 20000 });
    const toSend = held.splice(0);
    await Promise.all(toSend.map((route) => route.continue()));
    for (const page of [pageA, pageB]) await page.unroute(WORKING_GLOB);
    return { contextA, contextB, pageA, pageB };
  }

  test('two rows with number 5 are both kept, the later one becomes 6', async ({ browser }) => {
    const { contextA, contextB, pageA, pageB } = await drawTogetherAndSubmit(
      browser,
      (page) => drawRow(page, 5, [0.1, 0.1, 0.9, 0.2]),
      (page) => drawRow(page, 5, [0.1, 0.5, 0.9, 0.6]),
    );

    for (const page of [pageA, pageB]) {
      await expect(page.getByText('Joku muu on tallentanut kartan.')).toHaveCount(0);
    }
    // B's client moves its own row to 6 after its save, and that second save lands within a few seconds.
    await expect
      .poll(async () => ((await storedSvg(pageA)).match(/data-line="\d+"/g) ?? []).sort(), {
        timeout: 20000,
      })
      .toEqual(['data-line="5"', 'data-line="6"']);

    for (const page of [pageA, pageB]) {
      await expect(page.locator('.layers [data-line]')).toHaveCount(2);
      await page.reload();
      await expect(page.locator('.layers [data-line]')).toHaveCount(2);
    }
    await contextA.close();
    await contextB.close();
  });

  test('two trees drawn at the same moment are both kept', async ({ browser }) => {
    const { contextA, contextB, pageA, pageB } = await drawTogetherAndSubmit(
      browser,
      (page) => drawTree(page, 0.2, 0.3, 'Puu A'),
      (page) => drawTree(page, 0.6, 0.7, 'Puu B'),
    );

    for (const page of [pageA, pageB]) {
      await expect(page.getByText('Joku muu on tallentanut kartan.')).toHaveCount(0);
    }
    await expect
      .poll(async () => ((await storedSvg(pageA)).match(/data-kind="tree"/g) ?? []).length)
      .toBe(2);
    for (const page of [pageA, pageB]) {
      await page.reload();
      await expect(page.locator('.layers [data-kind="tree"]')).toHaveCount(2);
    }
    await contextA.close();
    await contextB.close();
  });
});
