import { expect, test } from '@playwright/test';
import { loginAs } from '../helpers/auth.js';
import { BASE_URL } from '../helpers/env.js';
import { closeOwnerPool } from '../helpers/db.js';
import { fixtureMapSvg, publishMap } from '../helpers/maps.js';
import { seedPublishedMap } from '../helpers/publicSetup.js';

const API = `/api/admin/t/example/g/main`;
const WRITE = { Origin: BASE_URL };
/** The fixture's building feature id: replaced by a real feature id in these tests. */
const FIXTURE_FEATURE = '00000000-0000-4000-8000-000000000002';
/** 1 x 1 transparent PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/** Creates a feature and returns its id. */
async function createFeature(request, body) {
  const res = await request.post(`${API}/features`, { headers: WRITE, data: body });
  expect(res.status()).toBe(201);
  const feature = await res.json();
  return feature.id ?? feature.feature?.id;
}

/** Publishes the fixture with its building pointed at the given feature ids. */
async function publishWithBuildings(request, ids) {
  // The fixture's lines cover the whole drawing area, so the features sit below
  // them in a taller viewBox where a click reaches the feature.
  let svg = fixtureMapSvg()
    .replace('viewBox="0 0 200 120"', 'viewBox="0 0 200 200"')
    .replace(FIXTURE_FEATURE, ids[0])
    .replace('points="150,10 190,10 190,40 150,40"', 'points="20,130 60,130 60,170 20,170"');
  const extra = ids
    .slice(1)
    .map(
      (id, i) =>
        `<polygon id="f-extra-${i}" data-kind="building" data-feature="${id}" data-name="Extra ${i}" points="${70 + i * 40},130 ${100 + i * 40},130 ${100 + i * 40},170 ${70 + i * 40},170"/>`,
    );
  svg = svg.replace('</g>\n</svg>', `${extra.join('\n')}\n</g>\n</svg>`);
  await publishMap(request, { svg, note: 'features e2e' });
}

test.describe('public feature popups (P11)', () => {
  test.beforeEach(async ({ page }) => {
    await seedPublishedMap(page);
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('a click on a feature with a photo opens its name, description, link and photo', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    const id = await createFeature(page.request, {
      kind: 'building',
      name: 'Kappeli',
      description: 'Pieni kappeli metsän reunalla.',
      url: 'https://example.org/kappeli',
    });
    const upload = await page.request.post(`${API}/assets`, {
      headers: WRITE,
      multipart: {
        file: { name: 'kappeli.png', mimeType: 'image/png', buffer: PNG },
        kind: 'photo',
      },
    });
    expect(upload.status()).toBe(201);
    const { asset } = await upload.json();
    const photo = await page.request.post(`${API}/features/${id}/photos`, {
      headers: WRITE,
      data: { asset_id: asset.id, caption: 'Etuseinä' },
    });
    expect(photo.status()).toBe(201);
    await publishWithBuildings(page.request, [id]);

    await page.goto('/m/example/main');
    const drawn = page.locator(`.sm-svg [data-feature="${id}"]`);
    await expect(drawn).toHaveCount(1);
    await drawn.click();

    const dialog = page.locator('dialog.feature-popup');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('h2')).toHaveText('Kappeli');
    await expect(dialog).toContainText('Pieni kappeli metsän reunalla.');
    await expect(dialog.getByRole('link')).toHaveAttribute('href', 'https://example.org/kappeli');
    await expect(dialog.locator('img')).toHaveAttribute('alt', 'Etuseinä');

    await dialog.getByRole('button', { name: 'Sulje' }).click();
    await expect(page.locator('dialog.feature-popup')).toHaveCount(0);
  });

  test('an expired temporary feature does not open a popup', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    const id = await createFeature(page.request, {
      kind: 'building',
      name: 'Tilapäinen teltta',
      temporary: true,
      valid_from: '2020-01-01',
      valid_to: '2020-02-01',
    });
    await publishWithBuildings(page.request, [id]);

    await page.goto('/m/example/main');
    const drawn = page.locator(`.sm-svg [data-feature="${id}"]`);
    await expect(drawn).toHaveCount(1);
    const response = page.waitForResponse((res) => res.url().includes(`/features/${id}`));
    await drawn.click();
    expect((await response).status()).toBe(404);
    await expect(page.locator('dialog.feature-popup')).toHaveCount(0);
  });
});
