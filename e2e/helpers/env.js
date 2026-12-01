/**
 * Settings shared by the Playwright config (which starts the app) and the
 * helpers (which seed the database and call the API). Every value can be
 * overridden from the environment; the defaults match the local setup in
 * README.md and the CI service container.
 */
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);
export const BASE_URL = `http://127.0.0.1:${E2E_PORT}`;
/** Origin of the static test page that embeds the widget from another origin (P5). */
export const EMBED_TEST_PORT = Number(process.env.E2E_EMBED_PORT ?? 4580);
export const EMBED_TEST_ORIGIN = `http://127.0.0.1:${EMBED_TEST_PORT}`;
export const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://sigma:sigma_dev_password@localhost:5432/sigma_e2e';
