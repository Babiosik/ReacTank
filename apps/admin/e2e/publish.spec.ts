import { expect, type Page, test } from '@playwright/test';
import { E2E, SERVER_URL } from './fixture';

async function signIn(page: Page, who: { login: string; password: string }) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Login' }).fill(who.login);
  await page.getByRole('textbox', { name: 'Password' }).fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}

async function serverStatus() {
  const res = await fetch(`${SERVER_URL}/api/status`, { headers: { authorization: `Bearer ${E2E.token}` } });
  expect(res.ok).toBe(true);
  return (await res.json()) as { configVersion: number };
}

test('admin: sign in → change damage → publish → the game server runs the new version', async ({ page }) => {
  await signIn(page, E2E.admin);
  await page.getByRole('link', { name: 'Balance' }).click();
  await expect(page.getByRole('heading', { name: 'Balance' })).toBeVisible();

  // Damage of the first turret's first on-hit effect (its input is labelled "amount").
  const damage = page.getByLabel('amount', { exact: true }).first();
  const before = Number(await damage.inputValue());
  // Retried until the editor has hydrated and counts the change.
  await expect(async () => {
    await damage.fill(String(before + 3));
    await expect(page.getByText(/^[1-9]\d* changes? vs active/)).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Review & publish' }).click();
  await page.getByPlaceholder(/What changed/).fill('e2e: +3 damage');
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText(/Published v\d+/)).toBeVisible({ timeout: 20_000 });
  const published = Number((await page.getByText(/Published v\d+/).first().textContent())!.match(/v(\d+)/)![1]);

  await expect.poll(async () => (await serverStatus()).configVersion, { timeout: 15_000 }).toBe(published);
});

test('player: sees matches and stats, cannot open the balance', async ({ page }) => {
  await signIn(page, E2E.player);
  await expect(page.getByRole('link', { name: 'Balance' })).toHaveCount(0);
  await page.goto('/balance');
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/matches');
  await expect(page.getByRole('heading', { name: 'Matches' })).toBeVisible();
  await expect(page.getByRole('row')).not.toHaveCount(1);
  await page.goto('/stats');
  await expect(page.getByText('Turret efficiency by balance version')).toBeVisible();
});
