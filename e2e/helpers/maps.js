import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { BASE_URL } from './env.js';

/** The map fixture used by most specs: sections A, lines 1 and 2, graves, one background. */
export const FIXTURE_MAP_URL = new URL('../../test/fixtures/svg/valid-map.svg', import.meta.url);

/** @returns {string} the valid map fixture as text */
export function fixtureMapSvg() {
  return readFileSync(FIXTURE_MAP_URL, 'utf8');
}

/**
 * Saves the working copy and publishes it through the admin API, as an
 * already signed-in user. The request needs the same Origin as BASE_URL
 * because admin writes check it.
 *
 * @param {import('@playwright/test').APIRequestContext} request a context signed in with loginAs
 * @param {{ tenant?: string, graveyard?: string, svg: string, note?: string }} options
 * @returns {Promise<{ version_no: number }>}
 */
export async function publishMap(
  request,
  { tenant = 'example', graveyard = 'main', svg, note = 'e2e' },
) {
  const base = `/api/admin/t/${tenant}/g/${graveyard}/map`;
  const headers = { Origin: BASE_URL, 'Content-Type': 'application/json' };

  const current = await request.get(`${base}/working`, { headers });
  expect(current.status()).toBe(200);
  const { lock_version: lockVersion } = await current.json();

  const saved = await request.put(`${base}/working`, {
    headers,
    data: { svg, lock_version: lockVersion },
  });
  expect(saved.status()).toBe(200);

  const published = await request.post(`${base}/publish`, { headers, data: { note } });
  expect(published.status()).toBe(201);
  const body = await published.json();
  return body.version;
}
