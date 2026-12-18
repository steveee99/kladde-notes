import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect, newContextAs, uid } from './helpers';

const tiles = (page: Page) => page.getByRole('region', { name: 'Quick links' });

const axe = async (page: Page, selector: string) => (await new AxeBuilder({ page })
  .include(selector)
  .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
  .analyze()).violations.map((violation) => ({ id: violation.id, targets: violation.nodes.map((node) => node.target) }));

async function addLink(page: Page, name: string, href: string, source = 'Personal') {
  const section = page.locator('section').filter({ has: page.getByRole('heading', { name: source, exact: true }) }).filter({ hasNot: page.getByRole('heading', { name: 'Quick links', exact: true }) });
  await section.getByRole('button', { name: 'Add link' }).click();
  await section.getByRole('textbox', { name: 'Label' }).fill(name);
  await section.getByRole('textbox', { name: 'App route or web URL' }).fill(href);
  await section.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(section.getByRole('switch', { name: `Show ${name} (${source})` })).toBeVisible();
}

test('personal quick links, width, sync and keyboard access', async ({ isolatedPage: page, browser }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/settings/home');
  await addLink(page, 'Task queue', '/tasks');
  await addLink(page, 'Team handbook', 'https://example.org/handbook');
  await page.getByRole('button', { name: 'Edit Team handbook' }).click();
  await page.getByRole('textbox', { name: 'Label' }).fill('Handbook');
  await page.getByRole('combobox', { name: 'Icon' }).selectOption('FileText');
  expect(await axe(page, 'section[aria-labelledby="quick-links-settings"]')).toEqual([]);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Move Handbook up' }).click();
  await page.getByRole('button', { name: 'Full width for Tasks' }).click();
  await expect(page.getByRole('button', { name: 'Full width for Tasks' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await (await page.request.get('/api/sync')).json()).notes.some((note: { content?: string }) => note.content?.includes('"wide":["tasks"]') && note.content.includes('"Handbook"'))).toBe(true);
  await page.goto('/');
  const links = tiles(page).getByRole('link');
  await expect(links).toHaveText([/Handbook/, 'Task queue']);
  await expect(links.first()).toHaveAttribute('target', '_blank');
  await expect(links.first()).toHaveAttribute('rel', 'noopener noreferrer');
  const tasksBox = page.getByRole('region', { name: 'Tasks', exact: true });
  const calendarBox = page.getByRole('heading', { name: 'This week', exact: true }).locator('xpath=ancestor::section[1]');
  if (testInfo.project.name !== 'phone') {
    expect((await tasksBox.boundingBox())!.width).toBeGreaterThan((await calendarBox.boundingBox())!.width);
    await links.last().click({ modifiers: ['ControlOrMeta'] });
    await expect(page.locator('[data-pane="side"]').getByRole('heading', { name: /tasks/i }).first()).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    await page.locator('[data-pane="side"]').getByRole('button', { name: 'Close second note' }).click();
  }
  expect(await axe(page, 'section[aria-labelledby="home-quick-links-heading"]')).toEqual([]);

  const second = await newContextAs(browser, testInfo);
  try {
    await second.addCookies(await page.context().cookies());
    await second.addInitScript(() => localStorage.setItem('kladde_lang', 'en'));
    const device = await second.newPage();
    await device.goto('/');
    await expect(tiles(device).getByRole('link')).toHaveText([/Handbook/, 'Task queue']);
  } finally {
    await second.close();
  }

  await links.last().focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/tasks$/);
  await page.goto('/settings/home');
  await page.getByRole('switch', { name: 'Show Task queue (Personal)' }).click();
  await page.getByRole('switch', { name: 'Show links from Personal' }).click();
  await page.goto('/');
  await expect(tiles(page).getByRole('link')).toHaveCount(0);
  await page.goto('/settings/home');
  await page.getByRole('switch', { name: 'Show links from Personal' }).click();
  await page.getByRole('button', { name: 'Remove Handbook' }).click();
  await expect(page.getByRole('switch', { name: 'Show Handbook (Personal)' })).toHaveCount(0);
  await expect(page.getByRole('switch', { name: 'Show Task queue (Personal)' })).toHaveAttribute('aria-checked', 'false');
  await page.locator('[data-home-box="quick-links"]').getByRole('switch').click();
  await page.goto('/');
  await expect(tiles(page)).toHaveCount(0);
});

test('owners publish group links to members, who hide them for themselves', async ({ isolatedPage: owner, openAs }) => {
  const team = `Release team ${uid()}`;
  const created = await owner.request.post('/api/groups', { data: { name: team } });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  expect((await owner.request.put(`/api/groups/${id}/members`, { data: { username: 'ben', role: 'reader' } })).ok()).toBe(true);
  await owner.goto('/settings/home');
  await addLink(owner, 'Release board', 'https://example.org/releases', team);
  const member = await openAs('ben');
  await member.goto('/');
  await expect(tiles(member).getByRole('link', { name: /Release board/ })).toContainText(team);
  expect((await member.request.put(`/api/groups/${id}/quick-links`, { data: { version: 1, links: [] } })).status()).toBe(403);
  const outsider = await openAs('cara');
  const pull = await (await outsider.request.get('/api/sync')).json();
  expect(pull.groups.some((group: { id: string }) => group.id === id)).toBe(false);
  await member.goto('/settings/home');
  await member.getByRole('switch', { name: `Show Release board (${team})` }).click();
  await member.goto('/');
  await expect(tiles(member).getByRole('link', { name: /Release board/ })).toHaveCount(0);
  await owner.goto('/');
  await expect(tiles(owner).getByRole('link', { name: /Release board/ })).toBeVisible();
});

test('a tile opens an existing saved search', async ({ isolatedPage: page }) => {
  await page.goto('/');
  await page.keyboard.press('ControlOrMeta+k');
  const dialog = page.locator('[data-command-palette]');
  await dialog.locator('[data-search-dialog-input]').fill('Kladde');
  page.once('dialog', (prompt) => void prompt.accept('Kladde notes'));
  await dialog.locator('[data-save-search]').click();
  await expect(dialog.locator('[data-save-search]')).toHaveText(/Saved/);
  await page.keyboard.press('Escape');
  await page.goto('/settings/home');
  await page.getByRole('button', { name: 'Add link', exact: true }).click();
  await page.getByRole('textbox', { name: 'Label' }).fill('Find Kladde notes');
  await page.getByRole('combobox', { name: 'Destination' }).selectOption('saved');
  await page.getByRole('combobox', { name: 'Saved search' }).selectOption({ label: 'Kladde notes' });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Show Find Kladde notes (Personal)' })).toBeVisible();
  await page.goto('/');
  await tiles(page).getByRole('link', { name: 'Find Kladde notes' }).click();
  await expect(page).toHaveURL(/\/search\?saved=/);
  await expect(page.getByRole('main').getByRole('textbox')).toHaveValue('Kladde');
});
