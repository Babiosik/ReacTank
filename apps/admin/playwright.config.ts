import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from '@playwright/test';
import { ADMIN_URL, E2E, e2eDbFile } from './e2e/fixture';
import { seedDemo } from './e2e/seed';

// First load (the runner, before the web servers start): a fresh, seeded DB for this run.
// Workers load this file again with E2E_DB inherited and skip it.
if (!process.env.E2E_DB) {
  const dir = path.join(import.meta.dirname, 'data');
  for (const f of readdirSync(dir, { withFileTypes: true }).filter((d) => /^e2e(-\d+)?\.db/.test(d.name))) {
    try {
      rmSync(path.join(dir, f.name));
    } catch {
      // still open somewhere (Windows): next run
    }
  }
  process.env.E2E_DB = `data/e2e-${Date.now()}.db`;
  await seedDemo();
}

const env = {
  DATABASE_URL: `file:./${e2eDbFile()}`,
  ADMIN_LOGIN: E2E.admin.login,
  ADMIN_PASSWORD: E2E.admin.password,
  AUTH_SECRET: E2E.authSecret,
  ADMIN_TOKEN: E2E.token,
  GAME_SERVER_URL: `http://127.0.0.1:${E2E.serverPort}`,
  ADMIN_URL,
  PORT: String(E2E.serverPort),
  HOST: '127.0.0.1',
  NEXT_DIST_DIR: '.next-e2e',
};

/**
 * End-to-end: the admin panel (next dev) and the game server, wired to each
 * other on their own ports with a throwaway DB. `pnpm --filter @tanks/admin
 * e2e`; `SCREENSHOTS=1` also refreshes docs/screenshots.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  workers: 1,
  reporter: 'line',
  use: { baseURL: ADMIN_URL, viewport: { width: 1440, height: 900 }, colorScheme: 'dark' },
  webServer: [
    {
      command: `pnpm exec next dev --port ${E2E.adminPort}`,
      url: `${ADMIN_URL}/login`,
      env,
      timeout: 120_000,
      reuseExistingServer: false,
    },
    {
      command: 'pnpm --filter @tanks/server start',
      url: `http://127.0.0.1:${E2E.serverPort}/api/config`,
      env,
      timeout: 60_000,
      reuseExistingServer: false,
    },
  ],
});
