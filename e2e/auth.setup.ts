import { test as setup, expect } from '@playwright/test';
import { E2E_PASSWORD, E2E_USERS } from './accounts.mjs';
import { authFile } from './helpers';

// Signs every test account in once and stores its session (and the English UI) for the other projects;
// signing in per test would run into the password rate limit
for (const user of E2E_USERS) {
  setup(`sign in ${user}`, async ({ browser, baseURL }, testInfo) => {
    const context = await browser.newContext({ baseURL });
    const res = await context.request.post('/api/auth/password/login', { data: { username: user, password: E2E_PASSWORD } });
    expect(res.ok()).toBe(true);
    // The perf server holds a huge seeded vault: loading the page here would start a full sync, so the state is written directly
    if (process.env.KLADDE_PERF === '1') {
      const storage = await context.storageState();
      storage.origins.push({ origin: new URL(baseURL!).origin, localStorage: [{ name: 'kladde_lang', value: 'en' }] });
      const { writeFile, mkdir } = await import('node:fs/promises');
      const { dirname } = await import('node:path');
      const file = authFile(user, testInfo.project.name === 'setup-online');
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(storage));
      await context.close();
      return;
    }
    const page = await context.newPage();
    await page.goto('/');
    await page.evaluate(() => localStorage.setItem('kladde_lang', 'en'));
    await context.storageState({ path: authFile(user, testInfo.project.name === 'setup-online') });
    await context.close();
  });
}
