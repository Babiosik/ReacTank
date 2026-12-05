/**
 * Test-only accounts and ports of the e2e run (never real credentials: every
 * run gets a fresh database, apps/admin/data/e2e-<time>.db).
 */
export const E2E = {
  adminPort: 3100,
  serverPort: 2610,
  token: 'e2e-server-token',
  authSecret: 'e2e-auth-secret-0123456789',
  admin: { login: 'admin', password: 'e2e-admin-pass' },
  player: { login: 'friend', name: 'Друг', password: 'e2e-friend-pass' },
} as const;

export const ADMIN_URL = `http://127.0.0.1:${E2E.adminPort}`;
export const SERVER_URL = `http://127.0.0.1:${E2E.serverPort}`;

/** This run's database file (relative to apps/admin), fixed by playwright.config.ts for every process of the run. */
export function e2eDbFile(): string {
  return process.env.E2E_DB ?? 'data/e2e.db';
}
