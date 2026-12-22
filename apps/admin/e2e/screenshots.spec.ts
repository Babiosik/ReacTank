import path from 'node:path';
import { expect, test } from '@playwright/test';
import { E2E } from './fixture';

const OUT = path.resolve(import.meta.dirname, '../../../docs/screenshots');

/** Refreshes the docs screenshots (docs/admin.md) from the seeded demo history: `SCREENSHOTS=1 pnpm --filter @tanks/admin e2e`. */
test.skip(!process.env.SCREENSHOTS, 'set SCREENSHOTS=1 to refresh docs/screenshots');

test('screenshots of the admin pages', async ({ page }) => {
  // The Next dev badge is not part of the pages.
  await page.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      const s = document.createElement('style');
      s.textContent = 'nextjs-portal { display: none !important; }';
      document.head.append(s);
    });
  });
  await page.goto('/login');
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: path.join(OUT, 'login.png') });
  await page.getByRole('textbox', { name: 'Login' }).fill(E2E.admin.login);
  await page.getByRole('textbox', { name: 'Password' }).fill(E2E.admin.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();

  const shot = async (url: string, name: string, ready: string) => {
    await page.goto(url);
    await expect(page.getByText(ready).first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(600); // charts settle
    await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
  };
  await shot('/matches', 'matches', 'Every finished round');
  await page.getByRole('link').filter({ hasText: /\d{2}:\d{2}/ }).first().click();
  await expect(page.getByText('Seed', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(OUT, 'match.png'), fullPage: true });
  await shot('/stats', 'stats', 'Turret efficiency by balance version');
  await shot('/profile', 'profile', 'Recent matches');
  await shot('/accounts', 'accounts', 'New account');
  await shot('/balance', 'balance', 'Turrets, hulls and rules');
});
