import { expect, type Page, test } from '@playwright/test';
import { E2E } from './fixture';

async function signIn(page: Page, who: { login: string; password: string }) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Login' }).fill(who.login);
  await page.getByRole('textbox', { name: 'Password' }).fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}

test('admin: economy tab lists the ranks; a player page gives crystals and shows the journal', async ({ page }) => {
  await signIn(page, E2E.admin);
  await page.goto('/balance');
  await page.getByRole('tab', { name: 'Economy' }).click();
  await expect(page.getByText('Garage unlocks')).toBeVisible();
  await expect(page.locator('input[value="Гетьман"]')).toBeVisible();

  await page.goto('/accounts');
  await page.getByRole('link', { name: E2E.player.name }).first().click();
  await expect(page.getByText(/rank 1 of 32/)).toBeVisible();
  await page.getByPlaceholder('±crystals').fill('120');
  await page.getByPlaceholder('note (journal)').fill('e2e gift');
  await page.getByRole('button', { name: 'Give' }).click();
  await expect(page.getByText('Balance: 120 crystals')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'e2e gift' })).toBeVisible();
});
