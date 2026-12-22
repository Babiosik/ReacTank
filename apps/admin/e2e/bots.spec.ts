import { expect, type Page, test } from '@playwright/test';
import { E2E } from './fixture';

async function signIn(page: Page, who: { login: string; password: string }) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Login' }).fill(who.login);
  await page.getByRole('textbox', { name: 'Password' }).fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}

test('admin: bot skill page edits the draft and runs the difficulty benchmark in workers', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, E2E.admin);
  await page.goto('/bots');
  await expect(page.getByText('Features by rank')).toBeVisible();
  await expect(page.getByText('Fighting distance', { exact: true })).toBeVisible();
  // an edit shows up as a change of the draft
  const reset = page.getByLabel('Reset on unlock');
  await reset.fill('0.4');
  await expect(page.getByText(/1 change/).first()).toBeVisible();
  // a short benchmark: every rank gets a point, the summary appears
  await page.getByLabel('Battles per rank').fill(process.env.BOTS_SHOT ? '8' : '2');
  await page.getByRole('button', { name: 'Calculate' }).click();
  await expect(page.getByText('Worst drop')).toBeVisible({ timeout: 150_000 });
  await expect(page.getByRole('button', { name: 'Recalculate' })).toBeEnabled();
  const shot = process.env.SCREENSHOTS ? '../../docs/screenshots/admin-bots.png' : process.env.BOTS_SHOT;
  if (shot) await page.screenshot({ path: shot, fullPage: true });
});
