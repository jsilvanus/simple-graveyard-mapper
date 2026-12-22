import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';
import { publishMap } from '../helpers/maps.js';

const MAP = '/admin/#/t/example/g/main/map';

test.describe.serial('grave row corner editing and entry/headstone line visibility', () => {
  test.beforeEach(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('grave row entry and headstone lines are visible in the editor', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });

    // Create a section first
    await page.getByRole('button', { name: 'Piirrä osasto (S)' }).click();
    for (const [fx, fy] of [
      [0.2, 0.2],
      [0.8, 0.2],
      [0.8, 0.8],
      [0.2, 0.8],
    ]) {
      await page.mouse.click(at(fx, fy).x, at(fx, fy).y);
    }
    await page.mouse.click(at(0.2, 0.2).x, at(0.2, 0.2).y);
    await page.getByLabel('Osaston nimi (esim. II)').fill('A');
    await page.getByRole('button', { name: 'Lisää' }).click();
    await expect(page.locator('.layers [id^="s-A"]')).toHaveCount(1);

    // Create a grave row
    await page.getByRole('button', { name: 'Hautarivi', exact: true }).click();
    for (const [fx, fy] of [
      [0.3, 0.3],
      [0.7, 0.3],
      [0.7, 0.5],
      [0.3, 0.5],
    ]) {
      await page.mouse.click(at(fx, fy).x, at(fx, fy).y);
    }
    await page.mouse.click(at(0.3, 0.3).x, at(0.3, 0.3).y);

    // Fill in row details
    await page.getByLabel('Rivin numero').fill('1');
    await page.getByRole('button', { name: 'Lisää' }).click();
    await expect(page.locator('.layers [id*="l-A-1"]')).toHaveCount(1);

    // Switch to select tool
    await page.getByRole('button', { name: 'Valitse (V)' }).click();

    // The entry and headstone lines should be visible (green and orange)
    const rowEdgeLines = page.locator('.overlay .row-edge-line');
    await expect(rowEdgeLines).toHaveCount(2); // Entry and headstone lines
  });

  test('grave row details remain editable after selecting a triangular row', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });

    // Create a section
    await page.getByRole('button', { name: 'Piirrä osasto (S)' }).click();
    for (const [fx, fy] of [
      [0.2, 0.2],
      [0.8, 0.2],
      [0.8, 0.8],
      [0.2, 0.8],
    ]) {
      await page.mouse.click(at(fx, fy).x, at(fx, fy).y);
    }
    await page.mouse.click(at(0.2, 0.2).x, at(0.2, 0.2).y);
    await page.getByLabel('Osaston nimi (esim. II)').fill('B');
    await page.getByRole('button', { name: 'Lisää' }).click();

    // Create a triangular grave row
    await page.getByRole('button', { name: 'Hautarivi', exact: true }).click();
    for (const [fx, fy] of [
      [0.3, 0.3],
      [0.7, 0.3],
      [0.5, 0.6],
    ]) {
      await page.mouse.click(at(fx, fy).x, at(fx, fy).y);
    }
    await page.mouse.click(at(0.3, 0.3).x, at(0.3, 0.3).y);

    await page.getByLabel('Rivin numero').fill('1');
    await page.getByRole('button', { name: 'Lisää' }).click();
    await expect(page.locator('.layers [id*="l-B-1"]')).toHaveCount(1);

    // Switch to select tool and select the row.
    await page.getByRole('button', { name: 'Valitse (V)' }).click();
    await page.mouse.click(at(0.5, 0.58).x, at(0.5, 0.58).y);

    const panel = page.getByRole('complementary', { name: 'Valittu' });
    await expect(panel).toContainText('l-B-1');
    await panel.getByLabel('Rivin numero').fill('2');
    await panel.getByLabel('Rivin numero').press('Tab');
  });
  test('a row with two pieces numbers each piece from its own first place', async ({ page }) => {
    // Two pieces of one line: the first numbers 1..6, the second starts at place 7.
    const twoPieces = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120" data-sigma-schema="1">
  <title>Two pieces of one line</title>
  <g data-layer="sections" data-name="Sections" data-visible-default="true" data-sort="0">
    <polygon id="s-A" data-kind="section" data-section="A" points="0,0 200,0 200,120 0,120"/>
  </g>
  <g data-layer="lines" data-name="Lines" data-visible-default="true" data-sort="1">
    <polygon id="l-A-1-single" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="3" data-end="1" data-grave-count="6" points="0,0 60,0 60,10 0,10"/>
    <polygon id="l-A-1-second" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="3" data-end="1" data-place-from="7" data-grave-count="4" points="100,0 140,0 140,10 100,10"/>
  </g>
  <g data-layer="graves" data-name="Graves" data-visible-default="false" data-sort="2"/>
</svg>`;
    await loginAs(page, 'dev-admin');
    // The advanced row mode shows the pieces section of the row panel.
    await page.addInitScript(() => localStorage.setItem('sigma-row-mode', 'advanced'));
    await publishMap(page.context().request, { svg: twoPieces, note: 'two pieces e2e' });

    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    await page.getByRole('button', { name: 'Valitse (V)' }).click();

    // Select the second piece by clicking its middle.
    const second = page.locator('.layers [id="l-A-1-second"]');
    await expect(second).toHaveCount(1);
    const box = await second.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

    const panel = page.getByRole('complementary', { name: 'Valittu' });
    await expect(panel).toContainText('l-A-1-second');
    // Its own numbers: the overlay labels and the grave panel both read 7..10.
    await expect(page.locator('.overlay .grave-number')).toHaveText(['7', '8', '9', '10']);
    await expect(panel.locator('.grave-item label')).toHaveCount(4);
    await expect(panel.locator('.grave-item label').first()).toContainText('Paikka 7:');
    // One start icon per edge of the row, each showing the row's first place.
    await expect(page.locator('.overlay [data-grave-start-side] text')).toHaveText([
      '7',
      '7',
      '7',
      '7',
    ]);

    // Changing its first place moves its numbers.
    const current = panel.locator('.row-piece.current');
    await current.getByLabel('Paikat alkaen').fill('12');
    await current.getByLabel('Paikat alkaen').press('Tab');
    await expect(page.locator('.overlay .grave-number')).toHaveText(['12', '13', '14', '15']);
    await expect(panel.locator('.grave-item label').first()).toContainText('Paikka 12:');
    await expect(page.locator('.overlay [data-grave-start-side] text')).toHaveText([
      '12',
      '12',
      '12',
      '12',
    ]);
  });
});
