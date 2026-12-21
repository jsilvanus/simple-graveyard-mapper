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

  test('one finger pans the map and two fingers pinch-zoom it', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    const world = page.locator('svg.canvas g.world');
    const readTransform = async () =>
      (await world.getAttribute('transform'))
        .match(/matrix\(([^)]+)\)/)[1]
        .split(/\s+/)
        .map(Number);
    const box = await canvas.boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, points) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });

    const scrollBefore = await page.evaluate(() => [globalThis.scrollX, globalThis.scrollY]);
    const before = await readTransform();
    const x0 = box.x + 30;
    const y0 = box.y + 30;
    await touch('touchStart', [{ x: x0, y: y0, id: 1 }]);
    for (let i = 1; i <= 10; i++)
      await touch('touchMove', [{ x: x0 + i * 6, y: y0 + i * 4, id: 1 }]);
    await touch('touchEnd', []);
    const afterPan = await readTransform();
    expect(Math.abs(afterPan[4] - before[4])).toBeGreaterThan(20);
    expect(await page.evaluate(() => [globalThis.scrollX, globalThis.scrollY])).toEqual(
      scrollBefore,
    );

    await canvas.scrollIntoViewIfNeeded();
    const box2 = await canvas.boundingBox();
    const cx = box2.x + box2.width / 2;
    const cy = box2.y + box2.height / 2;
    await touch('touchStart', [
      { x: cx - 30, y: cy, id: 1 },
      { x: cx + 30, y: cy, id: 2 },
    ]);
    for (let i = 1; i <= 10; i++) {
      await touch('touchMove', [
        { x: cx - 30 - i * 5, y: cy, id: 1 },
        { x: cx + 30 + i * 5, y: cy, id: 2 },
      ]);
    }
    await touch('touchEnd', []);
    const afterPinch = await readTransform();
    expect(afterPinch[0]).toBeGreaterThan(afterPan[0] * 1.5);
  });
});
