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

  test('the Active Users box fits its content, on load and after its title is dragged', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const panel = page.locator('.collaborative-indicator');
    await expect(panel).toBeVisible();
    // Empty space below the content: box height minus the span of its children.
    const slack = () =>
      panel.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const kids = [...el.children].map((k) => k.getBoundingClientRect());
        const top = Math.min(...kids.map((k) => k.top));
        const bottom = Math.max(...kids.map((k) => k.bottom));
        return { height: box.height, content: bottom - top, slack: box.height - (bottom - top) };
      });
    const loaded = await slack();
    expect(loaded.slack).toBeLessThan(24);

    const title = panel.locator('> *').first();
    const start = await title.boundingBox();
    await page.mouse.move(start.x + 5, start.y + 5);
    await page.mouse.down();
    await page.mouse.move(start.x + 8, start.y + 9);
    await page.mouse.up();
    const dragged = await slack();
    expect(dragged.slack).toBeLessThan(24);
  });

  test('two fingers pan and pinch-zoom the map; one finger leaves the map alone', async ({
    page,
  }) => {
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
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, points) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });

    await canvas.scrollIntoViewIfNeeded();
    let box = await canvas.boundingBox();
    const scrollBefore = await page.evaluate(() => [globalThis.scrollX, globalThis.scrollY]);
    const start = await readTransform();

    // One finger: the map must not move (taps and drags go to items).
    const x0 = box.x + 30;
    const y0 = box.y + 30;
    await touch('touchStart', [{ x: x0, y: y0, id: 1 }]);
    for (let i = 1; i <= 10; i++)
      await touch('touchMove', [{ x: x0 + i * 6, y: y0 + i * 4, id: 1 }]);
    await touch('touchEnd', []);
    expect(await readTransform()).toEqual(start);

    // Two fingers moving together: pan, same zoom, no page scroll.
    box = await canvas.boundingBox();
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await touch('touchStart', [
      { x: cx - 30, y: cy, id: 1 },
      { x: cx + 30, y: cy, id: 2 },
    ]);
    for (let i = 1; i <= 10; i++) {
      await touch('touchMove', [
        { x: cx - 30 + i * 6, y: cy, id: 1 },
        { x: cx + 30 + i * 6, y: cy, id: 2 },
      ]);
    }
    await touch('touchEnd', []);
    const panned = await readTransform();
    expect(Math.abs(panned[4] - start[4])).toBeGreaterThan(20);
    expect(panned[0]).toBeCloseTo(start[0], 6);
    expect(await page.evaluate(() => [globalThis.scrollX, globalThis.scrollY])).toEqual(
      scrollBefore,
    );

    // Two fingers spreading apart: zoom in.
    box = await canvas.boundingBox();
    const nx = box.x + box.width / 2;
    const ny = box.y + box.height / 2;
    await touch('touchStart', [
      { x: nx - 30, y: ny, id: 1 },
      { x: nx + 30, y: ny, id: 2 },
    ]);
    for (let i = 1; i <= 10; i++) {
      await touch('touchMove', [
        { x: nx - 30 - i * 5, y: ny, id: 1 },
        { x: nx + 30 + i * 5, y: ny, id: 2 },
      ]);
    }
    await touch('touchEnd', []);
    expect((await readTransform())[0]).toBeGreaterThan(panned[0] * 1.5);
  });
});
