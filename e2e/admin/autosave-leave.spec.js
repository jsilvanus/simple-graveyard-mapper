import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';

const MAP = '/admin/#/t/example/g/main/map';
const WORKING = '/api/admin/t/example/g/main/map/working';

/** The canvas shows before the map has arrived, and a click made then draws nothing. */
async function mapLoaded(page) {
  await expect(page.locator('svg.canvas .layers > g').first()).toBeAttached();
}

test.describe('leaving the editor keeps work', () => {
  test.beforeEach(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('a change made just before navigating away reaches the working copy', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    await mapLoaded(page);
    const box = await canvas.boundingBox();
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });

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
    await page.getByLabel('Osaston nimi (esim. II)').fill('Z');
    await page.getByRole('button', { name: 'Lisää', exact: true }).click();
    await expect(page.locator('.layers [id^="s-Z"]')).toHaveCount(1);

    // Leave well inside the 2 s autosave debounce.
    await page.goto('/admin/#/t/example/g/main/versions');
    await expect
      .poll(async () => {
        const res = await page.request.get(WORKING);
        const body = await res.json();
        return /id="s-Z(-[a-z0-9]{8})?"/.test(body.svg);
      })
      .toBe(true);
  });

  test('an unfinished drawing comes back after leaving and returning', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    await mapLoaded(page);
    const box = await canvas.boundingBox();
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });

    await page.getByRole('button', { name: 'Piirrä osasto (S)' }).click();
    await page.mouse.click(at(0.2, 0.2).x, at(0.2, 0.2).y);
    await page.mouse.click(at(0.8, 0.2).x, at(0.8, 0.2).y);
    await page.mouse.click(at(0.8, 0.8).x, at(0.8, 0.8).y);

    await page.goto('/admin/#/t/example/g/main/versions');
    await page.goto(MAP);
    await expect(page.locator('svg.canvas')).toBeVisible();
    await expect(page.getByText('Keskeneräinen piirto palautettu.')).toBeVisible();
    await expect(page.locator('.overlay polyline.draft')).toHaveCount(1);
  });
});
