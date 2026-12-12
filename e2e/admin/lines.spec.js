import { expect, test } from '@playwright/test';
import {
  closeOwnerPool,
  ownerPool,
  resetDatabase,
  seedGraveyard,
  seedTenant,
} from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';

const MAP = '/admin/#/t/example/g/main/map';

/** Reads rows as the tenant (the owner role is still subject to row-level security). */
async function tenantRows(tenantId, sql, params = []) {
  const client = await ownerPool().connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const { rows } = await client.query(sql, params);
    await client.query('COMMIT');
    return rows;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

test.describe.serial('editor: lines, grave points and features (P7)', () => {
  let tenantId;

  test.beforeAll(async () => {
    await resetDatabase();
    tenantId = (await seedTenant()).id;
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('draw a pair, split, count, flip, place a grave, add a building, publish', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
    const click = (fx, fy) => page.mouse.click(at(fx, fy).x, at(fx, fy).y);

    // Section II covers the middle of the map.
    await page.getByRole('button', { name: 'Piirrä osasto (S)' }).click();
    for (const [fx, fy] of [
      [0.2, 0.2],
      [0.8, 0.2],
      [0.8, 0.8],
      [0.2, 0.8],
    ]) {
      await click(fx, fy);
    }
    await click(0.2, 0.2);
    await page.getByLabel('Osaston nimi (esim. II)').fill('II');
    await page.getByRole('button', { name: 'Lisää', exact: true }).click();

    // A pair of rows, drawn as one polygon and split in two.
    await page.getByRole('button', { name: 'Rivipari', exact: true }).click();
    for (const [fx, fy] of [
      [0.3, 0.5],
      [0.7, 0.5],
      [0.7, 0.56],
      [0.3, 0.56],
    ]) {
      await click(fx, fy);
    }
    await click(0.3, 0.5);
    await expect(page.getByRole('textbox', { name: 'Osasto', exact: true })).toHaveValue('II');
    await page.getByLabel('Rivin numero').fill('12');
    await page.getByRole('button', { name: 'Lisää rivipari' }).click();
    await expect(page.locator('.layers [id="l-II-12-a"]')).toHaveCount(1);
    await expect(page.locator('.layers [id="l-II-12-b"]')).toHaveCount(1);

    // Count and flip on side a.
    await expect(page.getByLabel('Hautapaikkoja riviin')).toBeVisible();
    await page.getByLabel('Hautapaikkoja riviin').fill('10');
    await page.getByLabel('Hautapaikkoja riviin').press('Tab');
    await page.getByRole('button', { name: 'Vaihda suunta' }).click();
    await expect(page.locator('.overlay .tick-label').first()).toBeAttached();

    // Grave point inside side a, place 7, no slot.
    await page.getByRole('button', { name: 'Hauta', exact: true }).click();
    await click(0.4, 0.53);
    await page.getByLabel('Paikka', { exact: true }).fill('7');
    await page.getByRole('button', { name: 'Lisää hautapaikka' }).click();
    await expect(page.locator('.layers [id="g-II-12-7"]')).toHaveCount(1);

    // A building: a polygon in the top-left corner, named.
    await page.getByRole('button', { name: 'Kohde', exact: true }).click();
    for (const [fx, fy] of [
      [0.05, 0.05],
      [0.15, 0.05],
      [0.15, 0.12],
    ]) {
      await click(fx, fy);
    }
    await click(0.05, 0.05);
    await page.getByLabel('Nimi', { exact: true }).fill('Kappeli');
    await page.getByRole('button', { name: 'Lisää kohde' }).click();
    await expect(page.locator('.layers [data-kind="building"]')).toHaveCount(1);

    await expect(page.locator('.statusbar')).toContainText('Tallennettu', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Julkaise', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Julkaise' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Versio julkaistu' })).toBeVisible();

    // The published index holds both rows with their start and end, the count and the grave point.
    const lines = await tenantRows(
      tenantId,
      `SELECT l.id, l.side, l.start_index, l.end_index, l.grave_count, l.midline
         FROM idx_lines l JOIN graveyards g ON g.id = l.graveyard_id
        WHERE g.slug = 'main' AND l.section = 'II' AND l.line = 12
        ORDER BY l.side`,
    );
    expect(lines.map((r) => r.id)).toEqual(['l-II-12-a', 'l-II-12-b']);
    expect(lines[0].grave_count).toBe(10);
    expect(lines[0].start_index).not.toBe(lines[0].end_index);
    expect(lines[0].midline).toBeTruthy();

    const points = await tenantRows(
      tenantId,
      `SELECT p.id FROM idx_grave_points p JOIN graveyards g ON g.id = p.graveyard_id
        WHERE g.slug = 'main' AND p.id = 'g-II-12-7'`,
    );
    expect(points).toHaveLength(1);

    const features = await tenantRows(
      tenantId,
      `SELECT f.name FROM idx_features f JOIN graveyards g ON g.id = f.graveyard_id
        WHERE g.slug = 'main' AND f.kind = 'building'`,
    );
    expect(features.map((r) => r.name)).toEqual(['Kappeli']);
  });
});
