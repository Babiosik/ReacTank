import { expect, type Page, test } from '@playwright/test';
import type { VersionedMap } from '@tanks/shared';
import { E2E, SERVER_URL } from './fixture';

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Login' }).fill(E2E.admin.login);
  await page.getByRole('textbox', { name: 'Password' }).fill(E2E.admin.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}

const serverMaps = async () => ((await (await fetch(`${SERVER_URL}/api/maps`)).json()) as { maps: VersionedMap[] }).maps;

test('maps: new map → draw → autosave → undo → publish → the game server lists it', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Maps' }).click();
  await expect(page.getByRole('link', { name: 'Пісочниця (5×5)' })).toBeVisible();

  await page.getByRole('button', { name: 'New map' }).click();
  await page.getByLabel(/^Id/).fill('e2e-valley');
  await page.getByLabel('Name').fill('Долина e2e');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page).toHaveURL(/\/maps\/e2e-valley$/);
  await expect(page.getByText('Editing the draft')).toBeVisible();

  // Paint a plateau with the height brush (level 1 is selected by default).
  const canvas = page.locator('canvas');
  const box = (await canvas.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await expect(async () => {
    await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } });
    await expect(page.getByText(/Draft saved|Unsaved changes/)).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await page.keyboard.press('KeyW');
  await page.mouse.move(cx - 60, cy + 80);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy + 80, { steps: 10 });
  await page.mouse.up();
  await expect(page.getByText(/Draft saved \d/)).toBeVisible({ timeout: 10_000 });

  // Stage 14: a hole stroke and a procedural house (drag a rectangle), then «Another variant».
  await page.keyboard.press('KeyH');
  await page.mouse.move(cx - 30, cy - 90);
  await page.mouse.down();
  await page.mouse.move(cx + 30, cy - 90, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.press('KeyU');
  await page.mouse.move(cx - 70, cy - 40);
  await page.mouse.down();
  await page.mouse.move(cx - 10, cy + 20, { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Another variant' }).click();
  await expect(page.getByText(/Draft saved \d/)).toBeVisible({ timeout: 10_000 });

  // Undo / redo keep the map valid; the wall stroke comes back.
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+y');
  await expect(page.getByText(/Draft saved \d/)).toBeVisible({ timeout: 10_000 });

  // Stage 13b: live checks (a raised plateau is only a warning) and the test drive buttons.
  await expect(page.getByText('Checks', { exact: true })).toBeVisible();
  await expect(page.getByText(/publishing blocked/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Test drive' })).toBeEnabled();

  await page.getByPlaceholder('What changed').fill('e2e: first version');
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText(/Published e2e-valley v\d+/)).toBeVisible({ timeout: 20_000 });
  const v = Number((await page.getByText(/Published e2e-valley v\d+/).textContent())!.match(/v(\d+)/)![1]);

  // MAP_SHOT=<file>: a picture of the editor (manual look, not a check).
  if (process.env.MAP_SHOT) {
    await page.goto('/maps/e2e-valley');
    await page.waitForTimeout(1500);
    await page.screenshot({ path: process.env.MAP_SHOT });
  }

  await expect.poll(async () => (await serverMaps()).find((m) => m.map.id === 'e2e-valley')?.version, { timeout: 15_000 }).toBe(v);
  const map = (await serverMaps()).find((m) => m.map.id === 'e2e-valley')!.map;
  expect(map.terrain.some((row) => row.includes('1'))).toBe(true);
  expect(map.walls.slice(1, -1).some((row) => row.slice(1, -1).includes('#'))).toBe(true);
  expect(map.walls[0]).toMatch(/^\^+$/); // a cliff ring
  expect(map.walls.some((row) => row.includes('o'))).toBe(true);
  expect(map.houses).toHaveLength(1);
});
