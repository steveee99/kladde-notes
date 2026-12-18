import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect, enableFeature, serverNotes } from './helpers';

// Plugin API 1.6: a home box and a cockpit view of the example plugin (needs a build with it: CI runs
// `npm run plugins -- --file examples/kladde.plugins.json --skip-install` before the build; without it the tests skip)

const axe = async (page: Page) => (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);

async function hasLogbook(page: Page): Promise<boolean> {
  const res = await page.request.get('/api/plugins');
  if (!res.ok()) return false;
  const list = (await res.json()) as { id: string; allowed?: boolean }[];
  return list.some((p) => p.id === 'logbook' && p.allowed !== false);
}

async function setLogbook(page: Page, on: boolean) {
  await page.goto('/settings');
  await page.locator('[data-open-features]').click();
  const dialog = page.locator('[data-features-dialog]');
  await expect(dialog).toBeVisible();
  if (on) {
    await enableFeature(page, 'plugin:logbook');
    return;
  }
  await dialog.getByRole('tab', { name: /Active features/ }).click();
  await dialog.locator('[data-feature="plugin:logbook"] button').first().click();
  await dialog.locator('[data-deactivate="plugin:logbook"]').click();
  await page.keyboard.press('Escape');
}

test('a plugin home box can be hidden under Settings → Home screen, and a plugin view falls back to a table', async ({ page }) => {
  test.skip(!(await hasLogbook(page)), 'the build has no example plugin');
  test.slow();
  await enableFeature(page, 'cockpit');
  await setLogbook(page, true);

  // The box sits on the home screen with the plugin's name
  await page.goto('/');
  const box = page.getByRole('region', { name: 'Logbook' });
  await expect(box).toBeVisible({ timeout: 15_000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(400);
  expect(await axe(page)).toEqual([]);

  const quickLinks = page.getByRole('region', { name: 'Quick links' });
  await expect(quickLinks.getByRole('link', { name: /Logbook/ })).toHaveAttribute('href', '/p/logbook');
  await page.goto('/settings/home');
  const wide = page.getByRole('button', { name: 'Full width for Logbook', exact: true });
  await expect(wide).toHaveAttribute('aria-pressed', 'true');
  await wide.click();
  await expect(wide).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('switch', { name: 'Show links from Logbook' }).click();
  await page.goto('/');
  await expect(quickLinks.getByRole('link', { name: /Logbook/ })).toHaveCount(0);
  await expect(box).toBeVisible();

  // Hide it, then show it again
  await page.goto('/settings/home');
  const row = page.locator('[data-home-box="plugin:logbook:today"]');
  await expect(row).toBeVisible();
  await row.getByRole('switch').click();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Recently edited' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Logbook' })).toHaveCount(0);
  await page.goto('/settings/home');
  await page.locator('[data-home-box="plugin:logbook:today"]').getByRole('switch').click();
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Logbook' })).toBeVisible();

  // A dashboard widget with the plugin's gauge view
  await page.goto('/cockpit');
  const widget = JSON.stringify({ kladde: 'cockpit-widget', v: 1, title: 'Moods', source: { kind: 'plugin:logbook:entries', params: {} }, view: 'plugin:logbook:gauge', groupBy: 'mood', viewOptions: { value: 'good' } });
  await page.getByRole('button', { name: 'Dashboard actions' }).click();
  await page.getByRole('menuitem', { name: 'Paste from JSON' }).click();
  await page.locator('[data-cockpit-paste]').fill(widget);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const moods = page.locator('[data-cockpit-grid]').getByRole('region', { name: 'Moods' });
  await expect(moods.locator('[data-cockpit-plugin-view="plugin:logbook:gauge"]')).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(400);
  expect(await axe(page)).toEqual([]);

  // Switched off: the same widget is a table with a note, and the stored widget keeps its view
  await setLogbook(page, false);
  await page.goto('/cockpit');
  await expect(moods.locator('[data-cockpit-plugin-missing]')).toBeVisible({ timeout: 15_000 });
  await expect(moods.locator('[data-cockpit-plugin-view]')).toHaveCount(0);
  await expect.poll(async () => (await serverNotes(page.request)).some((n) => n.path.startsWith('_dashboard-') && n.content.includes('plugin:logbook:gauge'))).toBe(true);
  await setLogbook(page, true);
});
