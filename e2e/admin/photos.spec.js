import { expect, test } from '@playwright/test';
import { loginAs } from '../helpers/auth.js';
import { BASE_URL } from '../helpers/env.js';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { fixtureMapSvg, publishMap } from '../helpers/maps.js';

const API = '/api/admin/t/example/g/main';
const MAP = '/admin/#/t/example/g/main/map';
const WRITE = { Origin: BASE_URL };
const FIXTURE_FEATURE = '00000000-0000-4000-8000-000000000002';
/** 1 x 1 transparent PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

test.describe.serial('editor: photo order in the feature panel (P11)', () => {
  test.beforeAll(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('move a photo down and up; the saved order follows', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    const created = await page.request.post(`${API}/features`, {
      headers: WRITE,
      data: { kind: 'building', name: 'Kappeli' },
    });
    expect(created.status()).toBe(201);
    const { feature } = await created.json();

    for (const caption of ['Eka', 'Toka']) {
      const upload = await page.request.post(`${API}/assets`, {
        headers: WRITE,
        multipart: {
          file: { name: `${caption}.png`, mimeType: 'image/png', buffer: PNG },
          kind: 'photo',
        },
      });
      expect(upload.status()).toBe(201);
      const { asset } = await upload.json();
      const photo = await page.request.post(`${API}/features/${feature.id}/photos`, {
        headers: WRITE,
        data: { asset_id: asset.id, caption },
      });
      expect(photo.status()).toBe(201);
    }

    // Put the building on the map, under the fixture's church position.
    const svg = fixtureMapSvg().replace(FIXTURE_FEATURE, feature.id);
    await publishMap(page.request, { svg, note: 'photos e2e' });

    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    // Wait for the church to be drawn, then click the shape itself. A click at a fixed
    // spot of the canvas raced the first render of the map.
    const church = canvas.locator(`[data-feature="${feature.id}"]`);
    await expect(church).toBeVisible();
    await church.click();

    const photos = page.locator('ul.photos li');
    await expect(photos).toHaveCount(2);
    await expect(photos.nth(0).getByRole('textbox', { name: 'Kuvateksti' })).toHaveValue('Eka');

    // Keyboard-operable: the move button is a real button; focus it and press Enter.
    const down = page.getByRole('button', { name: 'Siirrä alas: Eka' });
    await down.focus();
    await page.keyboard.press('Enter');
    await expect(photos.nth(0).getByRole('textbox', { name: 'Kuvateksti' })).toHaveValue('Toka', {
      timeout: 10_000,
    });

    const after = await page.request.get(`${API}/features`, { headers: WRITE });
    const { features } = await after.json();
    const saved = features.find((f) => f.id === feature.id);
    expect(saved.photos.map((p) => p.caption)).toEqual(['Toka', 'Eka']);

    // Moving the first photo up is not possible any more.
    await expect(page.getByRole('button', { name: 'Siirrä ylös: Toka' })).toBeDisabled();
  });
});
