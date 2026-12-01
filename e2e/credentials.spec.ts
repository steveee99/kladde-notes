import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect, uid } from './helpers';

const axe = async (page: Page) => (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);

test('admins configure Atlassian servers and users select them centrally under Settings → Credentials', async ({ page, openAs }) => {
  const name = `Acme ${uid()}`;
  const host = `https://acme-${uid().toLowerCase()}.atlassian.net`;

  await page.goto('/settings/admin/atlassian');
  await expect(page.locator('[data-admin-section="atlassian"]')).toBeVisible();
  await page.locator('[data-atlassian-add]').click();
  const form = page.locator('[data-atlassian-server-form]');
  await expect(form).toBeVisible();
  await form.getByLabel('Name (optional)').fill(name);
  await form.getByLabel('Atlassian Cloud address').fill(host);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  await expect(page.locator(`[data-atlassian-instance="${name}"]`)).toBeVisible();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(300);
  expect(await axe(page)).toEqual([]);

  // A normal user sees the configured Atlassian server under Settings → Credentials without typing a URL
  const ben = await openAs('ben');
  await ben.goto('/settings/credentials');
  const creds = ben.locator('[data-credentials-settings]');
  await expect(creds).toBeVisible();
  await expect(creds.locator('[data-cockpit-connection="gitlab"]')).toBeVisible();
  await expect(creds.locator('[data-cockpit-connection="jenkins"]')).toBeVisible();
  const atlassian = creds.locator('[data-credential="atlassian"]');
  await expect(atlassian).toBeVisible();
  await expect(atlassian.getByRole('combobox', { name: /Server/ })).toContainText(`${name} (Cloud)`);
  await expect(atlassian.locator('[data-atlassian-url]')).toHaveCount(0);
  await expect(atlassian.getByText(`${host} (Cloud · Jira & Confluence)`)).toBeVisible();

  await ben.emulateMedia({ reducedMotion: 'reduce' });
  await ben.waitForTimeout(300);
  expect(await axe(ben)).toEqual([]);

  // Clean up the admin entry
  await page.on('dialog', (d) => d.accept());
  await page.getByRole('button', { name: `Delete: ${name}` }).click();
  await expect(page.locator(`[data-atlassian-instance="${name}"]`)).toHaveCount(0);
});
