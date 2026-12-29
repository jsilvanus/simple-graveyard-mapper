import { defineConfig, devices } from '@playwright/test';
import { BASE_URL, DATABASE_URL, E2E_PORT, EMBED_TEST_ORIGIN } from './e2e/helpers/env.js';

// The spec helpers read DATABASE_URL from the test process, so set it here too.
process.env.DATABASE_URL = DATABASE_URL;

// Set PW_CHROMIUM_PATH only when the installed browser does not match the
// Playwright version (see the cloud environment notes).
const chromiumPath = process.env.PW_CHROMIUM_PATH;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.js',
  // One app, one database: the specs share state and run in order.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['github'], ['list']] : [['list']],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // Traces are off locally unless asked for (PW_TRACE=on npm run test:e2e); in CI they are kept for failed tests.
  use: {
    baseURL: BASE_URL,
    // Finnish is the default language (P12e): the browser locale is pinned so tests see it.
    locale: 'fi-FI',
    trace: process.env.PW_TRACE === 'on' ? 'on' : process.env.CI ? 'retain-on-failure' : 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: chromiumPath ? { executablePath: chromiumPath } : {},
      },
    },
  ],
  webServer: {
    // Builds the browser bundles, applies migrations and starts the app.
    command: 'npm run build && npm run db:migrate && npm start',
    url: `${BASE_URL}/healthz`,
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
    stdout: 'ignore',
    stderr: 'pipe',
    env: {
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      PORT: String(E2E_PORT),
      BASE_URL,
      DATABASE_URL,
      SESSION_SECRET: 'e2e-session-secret-0123456789abcdef',
      STORAGE_DRIVER: 'local',
      STORAGE_LOCAL_DIR: './data/e2e-assets',
      CORS_ORIGINS: EMBED_TEST_ORIGIN,
      LOG_LEVEL: 'warn',
    },
  },
});
