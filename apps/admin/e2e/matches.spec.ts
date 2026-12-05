import { expect, test, type Page } from '@playwright/test';
import { E2E } from './fixture';

/** Whole word: "ScorePlayers" in a table header must not match. */
const REPLAY = /\breplay\b/i;

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Login' }).fill(E2E.admin.login);
  await page.getByRole('textbox', { name: 'Password' }).fill(E2E.admin.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}

test('match page: seed is shown as data, there is no replay button / link', async ({ page }) => {
  await signIn(page);
  await page.goto('/matches');
  await expect(page.getByText(REPLAY)).toHaveCount(0);
  await page.getByRole('link').filter({ hasText: /\d{2}:\d{2}/ }).first().click();
  await expect(page.getByText('Seed', { exact: true })).toBeVisible();
  await expect(page.getByText(REPLAY)).toHaveCount(0);
  await expect(page.locator('a[href*="seed="]')).toHaveCount(0);
});

test('match page: Score and K/D columns, ranked by score; a round recorded before scoring shows "—"', async ({ page }) => {
  await signIn(page);
  await page.goto('/matches');
  await page.getByRole('link').filter({ hasText: /\d{2}:\d{2}/ }).first().click();
  const table = page.getByRole('table').first();
  await expect(table.getByRole('columnheader', { name: 'Score', exact: true })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'K/D', exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: /^\d+\.\d \(\d+\/\d+\)$/ }).first()).toBeVisible();
  // Score is the 3rd column; rows go from the highest score down.
  const scores = (await table.locator('tbody tr td:nth-child(3)').allInnerTexts()).map(Number);
  expect(scores.length).toBeGreaterThan(1);
  expect(scores).toEqual([...scores].sort((a, b) => b - a));

  // The seed stores one legacy round first (id 1): no score field at all.
  await page.goto('/matches/1');
  const legacy = await page.getByRole('table').first().locator('tbody tr td:nth-child(3)').allInnerTexts();
  expect(legacy.length).toBeGreaterThan(0);
  expect(legacy.every((s) => s.trim() === '—')).toBe(true);
});
