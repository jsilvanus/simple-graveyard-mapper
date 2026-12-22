import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';

const BASE = '/api/admin/t/example/g/main';
const MAP = '/admin/#/t/example/g/main/map';

/** @param {import('@playwright/test').Page} page */
async function workingSvg(page) {
  const res = await page.request.get(`${BASE}/map/working`);
  expect(res.status()).toBe(200);
  return (await res.json()).svg;
}

/** @param {import('@playwright/test').Page} page */
async function saved(page) {
  await expect(page.locator('.statusbar')).toContainText('Tallennettu', { timeout: 10_000 });
}

/**
 * Sets the selected vertex through the numeric inputs.
 * @param {import('@playwright/test').Page} page
 * @param {string} x
 * @param {string} y
 */
async function setVertex(page, x, y) {
  const panel = page.getByRole('complementary', { name: 'Valittu' });
  await panel.getByLabel('x', { exact: true }).fill(x);
  await panel.getByLabel('x', { exact: true }).press('Tab');
  await panel.getByLabel('y', { exact: true }).fill(y);
  await panel.getByLabel('y', { exact: true }).press('Tab');
}

test.describe.serial('editor precision and rollback', () => {
  test.beforeAll(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('a vertex set by numeric entry at high zoom survives save and reload exactly; a version can be rolled back', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();

    // Draw a triangle section.
    await page.getByRole('button', { name: 'Piirrä osasto (S)' }).click();
    const box = await canvas.boundingBox();
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
    for (const [fx, fy] of [
      [0.35, 0.35],
      [0.65, 0.35],
      [0.65, 0.65],
      [0.35, 0.35],
    ]) {
      await page.mouse.click(at(fx, fy).x, at(fx, fy).y);
    }
    await page.getByLabel('Osaston nimi (esim. II)').fill('III');
    await page.getByRole('button', { name: 'Lisää' }).click();
    await expect(page.locator('.layers [id^="s-III"]')).toHaveCount(1);

    // Select the section, then one of its vertices.
    await page.getByRole('button', { name: 'Valitse (V)' }).click();
    await page.locator('.layers [id^="s-III"]').click({ force: true });
    await page.locator('.handle').nth(1).click({ force: true });

    // Zoom in to at least 4000% before typing exact numbers.
    const zoomIn = page.getByRole('button', { name: 'Lähennä (+)' });
    let zoomPercent = 0;
    for (let i = 0; i < 40 && zoomPercent < 4000; i += 1) {
      await zoomIn.click();
      const zoomText = await page.locator('.statusbar').innerText();
      zoomPercent = Number(/(\d[\d\s]*)\s*%/.exec(zoomText)?.[1].replace(/\s/g, ''));
    }
    expect(zoomPercent).toBeGreaterThanOrEqual(4000);

    await setVertex(page, '123.45', '67.89');
    await saved(page);

    const first = await workingSvg(page);
    expect(first).toMatch(/123\.45[ ,]67\.89/);

    // Reload: the same points come back from the server.
    await page.reload();
    await expect(page.locator('.layers [id^="s-III"]')).toHaveCount(1);
    expect(await workingSvg(page)).toBe(first);

    // Publish version 1.
    await page.getByRole('button', { name: 'Julkaise' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Julkaise' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Versio julkaistu' })).toBeVisible();

    // Change the vertex and publish version 2.
    await page.getByRole('button', { name: 'Valitse (V)' }).click();
    await page.locator('.layers [id^="s-III"]').click({ force: true });
    await page.locator('.handle').nth(1).click({ force: true });
    await setVertex(page, '200.5', '80.25');
    await saved(page);
    expect(await workingSvg(page)).toMatch(/200\.5[ ,]80\.25/);
    // Wait for the server to commit version 2 before leaving the page. The
    // "Versio julkaistu" status from version 1 is still on screen, so it cannot
    // be the signal here.
    const published = page.waitForResponse(
      (r) => r.url().includes('/map/publish') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Julkaise' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Julkaise' }).click();
    expect((await published).status()).toBe(201);

    // Roll back to version 1 from the versions page.
    await page.goto('/admin/#/t/example/g/main/versions');
    await expect(page.getByText(/Versio 2 ·/).first()).toBeVisible();
    page.once('dialog', (dialog) => dialog.accept());
    const row = page
      .locator('li, tr')
      .filter({ hasText: /Versio 1\b/ })
      .first();
    await row.getByRole('button', { name: 'Palauta tämä versio' }).click();
    await expect(page.getByText('Versio palautettu työkopioksi.')).toBeVisible();

    const restored = await workingSvg(page);
    expect(restored).toMatch(/123\.45[ ,]67\.89/);
    expect(restored).not.toMatch(/200\.5[ ,]80\.25/);
    // Both versions still exist.
    const versions = await (await page.request.get(`${BASE}/map/versions`)).json();
    expect(versions.versions.length).toBe(2);
  });
});
