import { expect, test } from '@playwright/test';
import { readBuildManifest } from '../helpers/manifest.js';

test.describe('infrastructure', () => {
  test('health check answers', async ({ request }) => {
    const response = await request.get('/healthz');
    expect(response.status()).toBe(200);
  });

  test('a hashed public bundle is served from /assets with an immutable cache', async ({
    request,
  }) => {
    const entry = readBuildManifest()['public/main.js'];
    expect(entry, 'public/main.js is in the build manifest').toBeTruthy();

    const file = entry.file.replace(/^assets\//, '');
    const response = await request.get(`/assets/${file}`);
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toContain('immutable');
    expect(response.headers()['cross-origin-resource-policy']).toBe('cross-origin');
  });
});
