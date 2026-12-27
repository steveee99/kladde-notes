import { test, expect, createNote, editor, expectOnServer, noteIdOf, noteTitle, serverNote, typeInEditor, uid } from './helpers';

test('creates and edits a note, and renaming it rewrites the links to it', async ({ page }) => {
  const id = uid();
  const target = `Target ${id}`;
  const renamed = `Renamed ${id}`;

  const targetId = await createNote(page, target, 'The note others link to.');
  await expectOnServer(page.request, targetId, 'The note others link to.');

  const sourceId = await createNote(page, `Source ${id}`);
  await typeInEditor(page, `See [[${target}]] for details.`);
  await expectOnServer(page.request, sourceId, `[[${target}]]`);

  await page.goto(`/n/${targetId}`);
  const title = noteTitle(page);
  await title.fill(renamed);
  await title.press('Enter');
  await expect.poll(async () => (await serverNote(page.request, targetId))?.path ?? '').toMatch(new RegExp(`${renamed}\\.md$`));
  await expectOnServer(page.request, sourceId, `[[${renamed}]]`);

  // The link still leads to the note (a plain click; Ctrl/⌘+click opens it next to this one, #88)
  await page.goto(`/n/${sourceId}`);
  await editor(page).getByText(renamed).click();
  await expect.poll(() => noteIdOf(page)).toBe(targetId);
});

test('/table inserts a rendered table and leaves the cursor below it', async ({ page }) => {
  const id = await createNote(page, `Table ${uid()}`, 'Intro');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/table');
  await expect(page.locator('.cm-tooltip-autocomplete li').first()).toContainText('3 × 2');
  // CodeMirror ignores Enter for a moment after the menu opened (interactionDelay)
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
  await expect(page.locator('.wz-table-editable')).toBeVisible();
  await page.keyboard.type('Below');
  await expect(page.locator('.wz-table-editable')).toBeVisible();
  await expectOnServer(page.request, id, /Intro\n\| Column 1 [^]*\|\n\nBelow/);
});
