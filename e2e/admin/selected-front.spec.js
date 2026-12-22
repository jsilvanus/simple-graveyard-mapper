import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';

const MAP = '/admin/#/t/example/g/main/map';

test.describe('selected element is drawn on top', () => {
  test.beforeEach(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('the selected section moves to the end of its layer in the view only', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });

    // Two sections; the second is drawn last, so it starts on top.
    for (const [name, [x0, y0]] of [
      ['P', [0.2, 0.2]],
      ['Q', [0.25, 0.25]],
    ]) {
      await page.getByRole('button', { name: 'Piirrä osasto (S)' }).click();
      for (const [dx, dy] of [
        [0, 0],
        [0.4, 0],
        [0.4, 0.4],
        [0, 0.4],
      ]) {
        await page.mouse.click(at(x0 + dx, y0 + dy).x, at(x0 + dx, y0 + dy).y);
      }
      await page.mouse.click(at(x0, y0).x, at(x0, y0).y);
      await page.getByLabel('Osaston nimi (esim. II)').fill(name);
      await page.getByRole('button', { name: 'Lisää', exact: true }).click();
      await expect(page.locator(`.layers [id^="s-${name}"]`)).toHaveCount(1);
    }

    await page.getByRole('button', { name: 'Valitse (V)' }).click();
    // Select P (underneath Q) by clicking where only P is.
    await page.mouse.click(at(0.22, 0.22).x, at(0.22, 0.22).y);
    const order = () =>
      page.evaluate(() =>
        // eslint-disable-next-line no-undef -- runs in the browser
        [...document.querySelectorAll('svg.canvas .layers [data-layer="sections"] > [id]')].map(
          (n) => n.id,
        ),
      );
    expect((await order()).at(-1)).toMatch(/^s-P(-[a-z0-9]{8})?$/);
  });
});
