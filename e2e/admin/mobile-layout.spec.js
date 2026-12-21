import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';

const MAP = '/admin/#/t/example/g/main/map';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test.describe.serial('admin editor on a phone', () => {
  test.beforeAll(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('the map has real size, drawers start closed and the edge tabs do not overlap', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();

    const box = await canvas.boundingBox();
    expect(box.width).toBeGreaterThan(200);
    expect(box.height).toBeGreaterThan(150);

    await expect(page.locator('.drawer-edge-toggle.left')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(page.locator('.drawer-edge-toggle.right')).toHaveAttribute(
      'aria-expanded',
      'false',
    );

    const left = await page.locator('.drawer-edge-toggle.left').boundingBox();
    const right = await page.locator('.drawer-edge-toggle.right').boundingBox();
    const overlap = left.x < right.x + right.width && right.x < left.x + left.width;
    expect(overlap).toBe(false);
  });

  test('the Active Users box stays compact, even after its title is dragged', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const panel = page.locator('.collaborative-indicator');
    await expect(panel).toBeVisible();
    const title = panel.locator('> *').first();
    const start = await title.boundingBox();
    await page.mouse.move(start.x + 5, start.y + 5);
    await page.mouse.down();
    await page.mouse.move(start.x + 8, start.y + 9);
    await page.mouse.up();
    const box = await panel.boundingBox();
    expect(box.height).toBeLessThan(260);
  });
});
