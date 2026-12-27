import { test, expect, createNote, editor, uid } from './helpers';

// The `nav:` layout switch: rail/sidebar with a mouse from 768 px, the bottom bar on phones and on tablets in portrait
test('shows the navigation that fits the device', async ({ page }, testInfo) => {
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Navigation' });
  await expect(nav).toBeVisible();
  const destinations = nav.getByRole('button');
  const box = await nav.boundingBox();
  const viewport = page.viewportSize()!;

  if (testInfo.project.name === 'desktop' || testInfo.project.name === 'online') {
    // Rail on the left; the side panel has the new-note button
    expect(box!.x).toBeLessThan(10);
    expect(box!.height).toBeGreaterThan(viewport.height / 2);
    await expect(page.getByRole('button', { name: 'New note', exact: true }).first()).toBeVisible();
  } else {
    // Bottom bar across the width
    expect(box!.y + box!.height).toBeGreaterThan(viewport.height - 4);
    expect(box!.width).toBeGreaterThan(viewport.width * 0.9);
    await expect(page.getByRole('banner')).toBeVisible();
    const labels = await destinations.allInnerTexts();
    if (testInfo.project.name === 'phone') {
      // Phones: only the five main destinations (2.10.0 fixed a regression here)
      expect(await destinations.count()).toBe(5);
    } else {
      expect(labels.join(' ')).toMatch(/Search/);
      expect(await destinations.count()).toBeGreaterThan(5);
    }
  }
  // Nothing scrolls sideways
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

// Playwright has no on-screen keyboard. Android shrinks the layout, iOS only the visual viewport
for (const platform of ['Android', 'iOS']) {
  test(`the open keyboard leaves the caret and the formatting bar in view (${platform})`, async ({ page }, testInfo) => {
    test.skip(!testInfo.project.use.hasTouch, 'touch devices only');
    const { width, height } = page.viewportSize()!;
    const visible = height - 344;
    await createNote(page, `Keyboard ${uid()}`);
    await editor(page).click();
    await page.keyboard.insertText(Array.from({ length: 60 }, (_, i) => `Line ${i + 1}`).join('\n') + '\n');
    const nav = page.getByRole('navigation', { name: 'Navigation' });
    await expect(nav).toBeVisible();

    const setHeight = async (h: number) => {
      if (platform === 'Android') return page.setViewportSize({ width, height: h });
      await page.evaluate((v) => {
        Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => v });
        window.visualViewport!.dispatchEvent(new Event('resize'));
      }, h);
    };
    await setHeight(visible);
    await expect(nav).toBeHidden();
    const bar = page.locator('.note-toolbar');
    const expectInView = async () => {
      await expect
        .poll(async () => {
          const box = (await bar.boundingBox())!;
          const line = (await page.locator('.cm-line').last().boundingBox())!;
          return { barAtKeyboard: Math.abs(visible - box.y - box.height) <= 8, lineAboveBar: line.y > 0 && line.y + line.height <= box.y };
        })
        .toEqual({ barAtKeyboard: true, lineAboveBar: true });
    };
    // The caret sits on the empty last line, then moves down with the text
    await expectInView();
    await page.keyboard.type('one');
    await page.keyboard.press('Enter');
    await page.keyboard.type('two');
    await expectInView();

    if (platform === 'Android') {
      // Turning the device keeps the keyboard open
      const turned = { width: height, height: width - 180 };
      await page.setViewportSize(turned);
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(turned.width);
      await page.waitForTimeout(200);
      await expect(page.locator('html')).toHaveClass(/keyboard-open/);
      // Keyboard closed, field left: the real height (browser bars take their part) replaces the estimate
      await page.setViewportSize({ width: height, height: width - 110 });
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      await expect(page.locator('html')).not.toHaveClass(/keyboard-open/);
      await page.waitForTimeout(200);
      await editor(page).focus();
      await page.waitForTimeout(200);
      await expect(page.locator('html')).not.toHaveClass(/keyboard-open/);
      await page.setViewportSize({ width: height, height: width - 260 });
      await expect(page.locator('html')).toHaveClass(/keyboard-open/);
      await page.setViewportSize({ width, height: visible });
      await page.waitForTimeout(200);
      await expect(nav).toBeHidden();
    }

    await setHeight(height);
    await expect(nav).toBeVisible();
  });
}
