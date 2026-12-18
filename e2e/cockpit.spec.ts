import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect, createNote, editor, enableFeature, serverNotes, uid } from './helpers';

const axe = async (page: Page) => (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);

/** Picks a widget type (source or layout) in the editor's type menu */
/** Picks the view (list, table, …) in the editor's view menu */
const pickView = async (page: Page, scope: ReturnType<Page['locator']>, label: string) => {
  await scope.getByRole('combobox', { name: 'View' }).click();
  await page.getByRole('option', { name: label, exact: true }).click();
};

const pickType = async (page: Page, scope: ReturnType<Page['locator']>, kind: string) => {
  await scope.getByRole('combobox', { name: 'Type' }).click();
  await page.locator(`[role="listbox"] [data-value="${kind}"]`).click();
};

// Development cockpit (opt-in): dashboards of live GitLab/Jira widgets. The test server has no GitLab or Jira, so the
// widgets explain what is missing; the data paths are covered by packages/server/tests/cockpit.test.ts.

test('switching the cockpit on creates "My day", widgets travel as JSON and work inside notes', async ({ page }) => {
  await enableFeature(page, 'cockpit');

  // The first dashboard is a hidden note at the top of the space
  await expect
    .poll(async () => (await serverNotes(page.request)).filter((n) => /^_dashboard-[0-9a-f-]+\.md$/.test(n.path) && n.content.includes('type: dashboard')).length)
    // Other tests of the shared account may have made theirs already
    .toBeGreaterThanOrEqual(1);

  await page.goto('/cockpit');
  await expect(page.getByRole('heading', { name: 'My day', level: 1 })).toBeVisible();
  const grid = page.locator('[data-cockpit-grid]');
  await expect(grid.locator('[data-cockpit-widget]')).toHaveCount(5);
  // Without connections every widget says so and the page offers to connect
  await expect(page.locator('[data-cockpit-connect-hint]')).toBeVisible();
  await expect(grid.locator('[data-cockpit-problem="not_connected"]').first()).toBeVisible();

  // A widget from a colleague: pasted as JSON, added to the dashboard
  const title = `Sprint ${uid()}`;
  const shared = JSON.stringify({ kladde: 'cockpit-widget', v: 1, title, source: { kind: 'jira.issues', params: { jql: 'sprint in openSprints()' } }, view: 'board', groupBy: 'status' });
  await page.getByRole('button', { name: 'Dashboard actions' }).click();
  await page.getByRole('menuitem', { name: 'Paste from JSON' }).click();
  await page.locator('[data-cockpit-paste]').fill(shared);
  await expect(page.getByText('1 widget(s) will be added to this dashboard.')).toBeVisible();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(grid.locator('[data-cockpit-widget]')).toHaveCount(6);
  await expect(grid.getByRole('region', { name: title })).toBeVisible();
  await expect.poll(async () => (await serverNotes(page.request)).some((n) => n.path.startsWith('_dashboard-') && n.content.includes(title))).toBe(true);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(400);
  expect(await axe(page)).toEqual([]);

  // The editor builds a widget from the source's description and shows its JSON
  await page.locator('[data-cockpit-add]').click();
  const dialog = page.locator('[data-cockpit-editor]');
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(400);
  expect(await axe(page)).toEqual([]);
  // "From JSON" takes over a pasted widget or block
  await dialog.locator('[data-cockpit-from-json-toggle]').click();
  await dialog.locator('[data-cockpit-paste-widget]').fill('```cockpit\nsource: jira.issues\ntitle: From a block\n```');
  await dialog.locator('[data-cockpit-apply-json]').click();
  await expect(dialog.locator('[data-cockpit-title]')).toHaveValue('From a block');
  await expect(dialog.locator('[data-cockpit-kind]')).toHaveAttribute('data-cockpit-kind', 'jira.issues');
  await expect(dialog.locator('[data-cockpit-from-json]')).toBeHidden();
  await pickType(page, dialog, 'gitlab.jobs');
  await dialog.locator('[data-cockpit-title]').fill('Red deploys');
  await dialog.locator('[data-cockpit-save]').click();
  await expect(dialog).toBeHidden();
  await expect(grid.getByRole('region', { name: 'Red deploys' })).toBeVisible();

  // A release comparison as a status tile: missing commits counted, 0 green, more red
  await page.locator('[data-cockpit-add]').click();
  await pickType(page, dialog, 'gitlab.compare');
  await dialog.getByRole('textbox', { name: 'Repository' }).fill('team/repo-a');
  await dialog.getByRole('textbox', { name: 'Source (branch or tag)' }).fill('10.100');
  await dialog.getByRole('textbox', { name: 'Target (branch or tag)' }).fill('10.101');
  await dialog.locator('[data-cockpit-title]').fill('Repo A 10.100 → 10.101');
  await pickView(page, dialog, 'Count');
  await dialog.locator('[data-cockpit-traffic-light]').click();
  await expect(dialog.locator('[data-cockpit-state-rule]')).toHaveCount(2);
  await page.waitForTimeout(400);
  expect(await axe(page)).toEqual([]);
  await dialog.locator('[data-cockpit-save]').click();
  await expect(grid.getByRole('region', { name: 'Repo A 10.100 → 10.101' })).toBeVisible();
  await expect.poll(async () => (await serverNotes(page.request)).some((n) => n.path.startsWith('_dashboard-') && n.content.includes('"kind": "gitlab.compare"') && n.content.includes('"tone": "green"'))).toBe(true);

  // The grid takes more columns
  await page.getByRole('button', { name: 'Dashboard actions' }).click();
  await page.getByRole('menuitem', { name: 'Edit dashboard' }).click();
  await page.locator('[data-cockpit-columns="4"]').click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(grid).toHaveAttribute('data-cockpit-grid', '4');
  await expect.poll(async () => (await serverNotes(page.request)).some((n) => n.path.startsWith('_dashboard-') && n.content.includes('"columns": 4'))).toBe(true);

  // Dashboards stay out of the note list and the search
  await page.goto('/notes');
  await expect(page.getByText(/_dashboard-/)).toHaveCount(0);

  // A ```cockpit block in an ordinary note becomes the widget
  await createNote(page, `Ticket ${uid()}`);
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText('\n```cockpit\nsource: gitlab.mrs\ntitle: MRs for the ticket\nsearch: {{this.jira|PAY-1}}\n```\n\nAfter');
  await expect(page.locator('[data-cockpit-block]').getByRole('region', { name: 'MRs for the ticket' })).toBeVisible();
  await expect(page.locator('[data-cockpit-block] [data-cockpit-problem="not_connected"]')).toBeVisible();

  // /cockpit opens the widget editor and puts its widget into the note as a block; the block's settings edit it
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText('\n\n');
  await page.keyboard.type('/cockpit');
  await page.locator('.cm-tooltip-autocomplete').getByText('Cockpit widget').click();
  const blockEditor = page.locator('[data-cockpit-editor]');
  await expect(blockEditor).toBeVisible();
  await pickType(page, blockEditor, 'jira.issues');
  await blockEditor.locator('[data-cockpit-title]').fill('Jira in the note');
  await blockEditor.locator('[data-cockpit-save]').click();
  await expect(blockEditor).toBeHidden();
  const jiraBlock = page.locator('[data-cockpit-block]').filter({ has: page.getByRole('region', { name: 'Jira in the note' }) });
  await expect(jiraBlock).toBeVisible();
  await jiraBlock.locator('[data-cockpit-configure]').click();
  await expect(blockEditor.locator('[data-cockpit-title]')).toHaveValue('Jira in the note');
  await blockEditor.locator('[data-cockpit-title]').fill('Jira renamed');
  await blockEditor.locator('[data-cockpit-save]').click();
  await expect(page.locator('[data-cockpit-block]').getByRole('region', { name: 'Jira renamed' })).toBeVisible();
  await expect(page.locator('[data-cockpit-block]').getByRole('region', { name: 'Jira in the note' })).toHaveCount(0);
});

test('vertical heatmap renders last runs as status bars and table cells link projects and keys', async ({ page }) => {
  await enableFeature(page, 'cockpit');

  const now = Date.now();
  await page.route('**/api/cockpit/connections', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        gitlab: { instanceId: 'env-gitlab', url: 'https://git.example.com', username: 'anna', name: 'Anna', updatedAt: now },
        jira: { url: 'https://jira.example.com', kind: 'cloud', email: 'anna@example.com', accountName: 'Anna', updatedAt: now },
        jenkins: { url: 'https://jenkins.example.com', username: 'anna', displayName: 'Anna CI', updatedAt: now },
        instances: [{ id: 'env-gitlab', url: 'https://git.example.com' }],
      }),
    })
  );

  await page.route('**/api/cockpit/query', async (route) => {
    const body = route.request().postDataJSON() as { widget?: { source?: { kind?: string } } };
    const kind = body.widget?.source?.kind;
    if (kind === 'jenkins.builds') {
      const runs = Array.from({ length: 10 }, (_, i) => ({
        id: `jenkins:team/api-deploy#${i + 1}`,
        url: `https://jenkins.example.com/job/team/job/api-deploy/${i + 1}/`,
        links: { number: `https://jenkins.example.com/job/team/job/api-deploy/${i + 1}/`, job: 'https://jenkins.example.com/job/team/job/api-deploy/' },
        values: { job: 'team/api-deploy', number: `#${i + 1}`, title: `#${i + 1}`, status: i === 7 ? 'failed' : 'success', parameters: ['ENV=prod', `BUILD=${i + 1}`], finished: now - (10 - i) * 60_000 },
      }));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rows: runs, total: runs.length, fetchedAt: now }) });
    }
    if (kind === 'gitlab.mrs') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          rows: [
            {
              id: 'mr:1!12',
              url: 'https://git.example.com/team/api/-/merge_requests/12',
              links: { iid: 'https://git.example.com/team/api/-/merge_requests/12', title: 'https://git.example.com/team/api/-/merge_requests/12', project: 'https://git.example.com/team/api' },
              values: { iid: '!12', title: 'PAY-412 Billing fix', project: 'team/api', jira: 'PAY-412', status: 'mergeable', updated: now },
            },
          ],
          total: 1,
          fetchedAt: now,
        }),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rows: [], total: 0, fetchedAt: now }) });
  });

  await page.goto('/cockpit');
  await expect(page.getByRole('heading', { name: 'My day', level: 1 })).toBeVisible();

  // Watched module (table view) has clickable project link and cross-linked Jira ticket key
  const watched = page.locator('[data-cockpit-widget]').filter({ hasText: 'Watched module' });
  await expect(watched.locator('[data-cockpit-cell-link="jira"]')).toHaveAttribute('href', 'https://jira.example.com/browse/PAY-412');
  await expect(watched.locator('[data-cockpit-cell-link="iid"]')).toHaveAttribute('href', 'https://git.example.com/team/api/-/merge_requests/12');

  // Add a Jenkins Builds widget in Vertical Heatmap view
  await page.locator('[data-cockpit-add]').click();
  const dialog = page.locator('[data-cockpit-editor]');
  await pickType(page, dialog, 'jenkins.builds');
  await dialog.locator('[data-cockpit-title]').fill('Jenkins History');
  await pickView(page, dialog, 'Heatmap');
  await dialog.locator('[data-cockpit-save]').click();
  await expect(dialog).toBeHidden();

  const heatmapWidget = page.locator('[data-cockpit-grid]').getByRole('region', { name: 'Jenkins History' });
  await expect(heatmapWidget.locator('[data-cockpit-heatmap]')).toBeVisible();
  await expect(heatmapWidget.locator('[data-heatmap-row="team/api-deploy"]')).toBeVisible();
  await expect(heatmapWidget.locator('[data-heatmap-run]')).toHaveCount(10);
  await expect(heatmapWidget.getByText('9/10 OK')).toBeVisible();

  // Add a Jenkins Table widget with header action icon & parameters column, then enter TV mode
  await page.locator('[data-cockpit-add]').click();
  await pickType(page, dialog, 'jenkins.builds');
  await dialog.locator('[data-cockpit-title]').fill('Jenkins Builds');
  await pickView(page, dialog, 'Table');
  await dialog.locator('[data-cockpit-builtin-pos="header"]').click();
  await dialog.locator('[data-cockpit-add-action]').click();
  await dialog.getByLabel('Label').fill('Logs');
  await dialog.getByLabel('Target URL').fill('https://logs.example.com');
  await dialog.getByRole('combobox', { name: 'Position' }).click();
  await page.getByRole('option', { name: 'Title bar (icon)' }).click();
  await dialog.locator('[data-cockpit-save]').click();
  await expect(dialog).toBeHidden();

  const jenkinsTable = page.locator('[data-cockpit-grid]').getByRole('region', { name: 'Jenkins Builds' });
  await expect(jenkinsTable.getByText('ENV=prod').first()).toBeVisible();
  await expect(jenkinsTable.locator('[data-cockpit-cell-link="job"]').first()).toHaveAttribute('href', 'https://jenkins.example.com/job/team/job/api-deploy/');
  await expect(jenkinsTable.locator('[data-cockpit-action-pos="header"]')).toHaveCount(2);
  await expect(jenkinsTable.locator('[data-cockpit-actions]')).toHaveCount(0);

  // TV mode from the three-dots dashboard menu hides chrome, header & scrolling and fits the viewport
  await page.getByRole('button', { name: 'Dashboard actions' }).click();
  await page.locator('[data-cockpit-tv-toggle]').click();
  await expect(page.locator('[data-cockpit-tv]')).toBeVisible();
  // Only a slim title bar with the dashboard's name and the exit button remains
  await expect(page.locator('[data-cockpit-tv-bar]').getByRole('heading', { name: 'My day', level: 1 })).toBeVisible();
  await expect(page.locator('[data-cockpit-add]')).toHaveCount(0);
  const fits = await page.evaluate(() => ({
    noScrollX: document.documentElement.scrollWidth <= window.innerWidth,
    noScrollY: document.documentElement.scrollHeight <= window.innerHeight,
  }));
  expect(fits).toEqual({ noScrollX: true, noScrollY: true });

  await page.keyboard.press('Escape');
  await expect(page.locator('[data-cockpit-tv]')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'My day', level: 1 })).toBeVisible();
});

test('filters suggest variables after {{ and a pasted dashboard asks for its missing variable values', async ({ page }) => {
  await enableFeature(page, 'cockpit');
  await page.goto('/cockpit');
  await expect(page.getByRole('heading', { name: 'My day', level: 1 })).toBeVisible();
  const grid = page.locator('[data-cockpit-grid]');

  // A dashboard from a colleague without values: the wizard asks for them before it is created
  const title = `Release ${uid()}`;
  const shared = JSON.stringify({
    kladde: 'cockpit-dashboard',
    v: 1,
    title,
    vars: { team: '', repo: 'team/api' },
    widgets: [{ title: 'Branch MRs', source: { kind: 'gitlab.mrs', params: { scope: 'all', project: '{{var:repo}}' } }, filters: [{ field: 'target', op: 'eq', value: '{{var:branch}}' }] }],
  });
  await page.getByRole('button', { name: 'Dashboard actions' }).click();
  await page.getByRole('menuitem', { name: 'Paste from JSON' }).click();
  await page.locator('[data-cockpit-paste]').fill(shared);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  const wizard = page.locator('[data-cockpit-paste-vars]');
  await expect(wizard.locator('[data-cockpit-var]')).toHaveCount(3);
  await expect(wizard.locator('[data-cockpit-var="repo"] input')).toHaveValue('team/api');
  await expect(wizard.locator('[data-cockpit-var="branch"]')).toContainText('Used by: Branch MRs');
  await wizard.locator('[data-cockpit-var="branch"] input').fill('release/1.2');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
  await expect
    .poll(async () => (await serverNotes(page.request)).find((n) => n.path.startsWith('_dashboard-') && n.content.includes(title))?.content ?? '')
    .toContain('"branch": "release/1.2"');

  // The filter value field offers the dashboard's variables after {{
  await grid.getByRole('button', { name: 'Actions for "Branch MRs"' }).click();
  await page.getByRole('menuitem', { name: 'Edit widget' }).click();
  const dialog = page.locator('[data-cockpit-editor]');
  const value = dialog.locator('[data-cockpit-filter]').first().getByRole('textbox', { name: 'Value' });
  await value.fill('{{re');
  const list = dialog.locator('[data-placeholder-list]');
  await expect(list.getByRole('option')).toHaveText(['{{var:repo}}']);
  await value.press('Enter');
  await expect(value).toHaveValue('{{var:repo}}');
  await expect(list).toBeHidden();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await value.fill('x {{');
  await expect(list.getByRole('option').first()).toBeVisible();
  expect(await axe(page)).toEqual([]);
});

test('a repository dashboard shows merges per day, open merge requests by phase and the review column', async ({ page }) => {
  await enableFeature(page, 'cockpit');
  const now = Date.now();
  const DAY = 86_400_000;
  await page.route('**/api/cockpit/connections', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        gitlab: { instanceId: 'env-gitlab', url: 'https://git.example.com', username: 'anna', name: 'Anna', updatedAt: now },
        jira: null,
        instances: [{ id: 'env-gitlab', url: 'https://git.example.com' }],
      }),
    })
  );
  const phases = ['draft', 'review', 'review', 'reviewed', 'ready', 'ready', 'ready'];
  await page.route('**/api/cockpit/query', async (route) => {
    const body = route.request().postDataJSON() as { widget: { source: { kind: string; params: Record<string, unknown> } } };
    const { kind, params } = body.widget.source;
    let rows: unknown[] = [];
    if (kind === 'gitlab.mrs' && params.state === 'merged') {
      rows = Array.from({ length: 40 }, (_, i) => ({ id: `mr:1!${300 + i}`, values: { iid: `!${300 + i}`, title: `Change ${i}`, state: 'merged', merged: now - ((i * 7) % 25) * DAY } }));
    } else if (kind === 'gitlab.mrs') {
      rows = phases.map((phase, i) => ({
        id: `mr:1!${20 + i}`,
        url: `https://git.example.com/team/api/-/merge_requests/${20 + i}`,
        values: { iid: `!${20 + i}`, title: `Feature ${i}`, author: 'ben', reviewers: ['anna'], reviewed: phase === 'reviewed' || phase === 'ready', phase, conflicts: false, updated: now - i * DAY, created: now - i * i * DAY },
      }));
    } else if (kind === 'gitlab.tags') {
      rows = [{ id: 'tag:1', values: { name: 'v2.0.0', commit: 'chore: release', created: now - DAY } }];
    } else if (kind === 'gitlab.registry') {
      rows = [{ id: 'image:1', values: { image: 'team/api', tag: 'latest', size: 142.3, created: now - DAY } }];
    } else if (kind === 'gitlab.packages') {
      rows = [{ id: 'package:1', values: { name: '@team/client', version: '2.0.0', type: 'npm', created: now - DAY } }];
    } else if (kind === 'gitlab.jobs') {
      const runs = ['success', 'failed', 'success', 'success', 'failed', 'success'];
      rows = ['build', 'test', 'deploy'].flatMap((name, j) =>
        runs.map((status, i) => ({ id: `job:${name}:${i}`, values: { name, status: j === 2 || i % 2 ? status : 'success', ref: i % 2 ? '10.100' : 'main', duration: 200 + i * 40 + j * 10, finished: now - i * 3_600_000 } }))
      );
    } else if (kind === 'gitlab.compare') {
      rows = [
        { id: 'c1', values: { sha: 'aaaa1111', title: 'PAY-1 Fix rounding', from: '10.100', to: 'main' } },
        { id: 'c2', values: { sha: 'bbbb2222', title: 'Fix login', from: '10.100', to: 'main' } },
      ];
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rows, total: rows.length, fetchedAt: now }) });
  });

  await page.goto('/cockpit');
  await page.getByRole('button', { name: 'Dashboard actions' }).click();
  await page.getByRole('menuitem', { name: 'New dashboard' }).click();
  const sheet = page.getByRole('dialog', { name: 'New dashboard' });
  await expect(sheet.locator('[data-cockpit-template]')).toHaveCount(5);
  await sheet.locator('[data-cockpit-template="repo"]').click();
  await sheet.getByRole('button', { name: 'Create' }).click();
  await expect(sheet.getByText('Please fill this in.')).toBeVisible();
  await sheet.locator('[data-cockpit-repo]').fill('team/api');
  await sheet.locator('[data-template-param="job"]').fill('deploy');
  await sheet.locator('[data-template-param="branches"]').fill('10.100, main');
  if (process.env.COCKPIT_SHOTS) await page.screenshot({ path: `${process.env.COCKPIT_SHOTS}/gallery-${test.info().project.name}.png` });
  await sheet.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: 'Repo · api', level: 1 })).toBeVisible();

  const grid = page.locator('[data-cockpit-grid]');
  const timeline = grid.getByRole('region', { name: 'Merges per day' });
  await expect(timeline.locator('[data-timeline-bar]')).toHaveCount(30);
  await expect(timeline.locator('[data-cockpit-timeline]').getByText('40', { exact: true })).toBeVisible();
  const pie = grid.getByRole('region', { name: 'Open MRs by phase' });
  await expect(pie.locator('[data-pie-slice]')).toHaveCount(4);
  await expect(pie.locator('[data-pie-legend="ready"]')).toContainText('Ready to merge');
  await expect(pie.locator('[data-pie-legend="ready"]')).toContainText('3');
  const table = grid.locator('[data-cockpit-widget]').filter({ has: page.getByRole('columnheader', { name: 'Reviewed' }) });
  await expect(table).toHaveCount(1);
  await expect(grid.getByRole('region', { name: 'Latest tags' })).toContainText('v2.0.0');
  await expect(grid.getByRole('region', { name: 'Container images' })).toContainText('latest');
  await expect(grid.getByRole('region', { name: 'Packages' })).toContainText('@team/client');
  // The new chart views
  await expect(grid.getByRole('region', { name: 'Merged per week' }).locator('[data-cockpit-trend]')).toBeVisible();
  const aging = grid.getByRole('region', { name: 'Waiting for review' });
  await expect(aging.locator('[data-aging-class]')).toHaveCount(4);
  const load = grid.getByRole('region', { name: 'Review load per person' });
  await expect(load.locator('[data-bar-group="anna"]')).toBeVisible();
  await load.locator('[data-bar-group="anna"] button').first().click();
  await expect(load.locator('[data-cockpit-drill]')).toBeVisible();
  const matrix = grid.getByRole('region', { name: 'Pipelines per branch' });
  await expect(matrix.locator('tbody tr')).toHaveCount(3);
  await expect(matrix.locator('[data-matrix-cell="failed"]').first()).toBeVisible();
  await expect(grid.getByRole('region', { name: 'Build duration · deploy' }).locator('[data-cockpit-line]')).toBeVisible();
  const chain = grid.getByRole('region', { name: 'Branch comparison' });
  await expect(chain.locator('[data-chain-pair="10.100..main"]')).toHaveAttribute('data-count', '2');
  await expect(chain.locator('[data-cockpit-drill]')).toContainText('PAY-1 Fix rounding');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(400);
  expect(await axe(page)).toEqual([]);
  if (process.env.COCKPIT_SHOTS) {
    await page.setViewportSize({ width: 1440, height: 2600 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${process.env.COCKPIT_SHOTS}/repo-${test.info().project.name}.png` });
  }
});

test('the gallery builds a Jira dashboard with release progress, a due calendar and bug ages', async ({ page }) => {
  await enableFeature(page, 'cockpit');
  const now = Date.now();
  const DAY = 86_400_000;
  await page.route('**/api/cockpit/connections', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ gitlab: null, jira: { url: 'https://jira.example.com', kind: 'cloud', email: 'x', accountName: 'Anna', updatedAt: now }, instances: [] }),
    })
  );
  const jqls: string[] = [];
  await page.route('**/api/cockpit/query', async (route) => {
    const body = route.request().postDataJSON() as { widget: { source: { kind: string; params: Record<string, unknown> } }; vars?: Record<string, string> };
    const jql = String(body.widget.source.params.jql ?? '');
    if (jql.includes('{{var:project}}')) jqls.push(jql.replace('{{var:project}}', body.vars?.project ?? ''));
    const cats = ['done', 'done', 'active', 'open', 'done', 'active'];
    const rows = cats.map((category, i) => ({
      id: `PAY-${i + 1}`,
      url: `https://jira.example.com/browse/PAY-${i + 1}`,
      values: {
        key: `PAY-${i + 1}`,
        title: `Issue ${i + 1}`,
        status: category === 'done' ? 'Done' : category === 'active' ? 'In Progress' : 'To Do',
        category,
        assignee: i % 2 ? 'Ben' : 'Cara',
        fixVersions: [i < 4 ? '2.1' : '2.2'],
        due: now + (i - 1) * DAY,
        created: now - i * 2 * DAY,
        resolved: category === 'done' ? now - i * DAY : null,
      },
    }));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rows, total: rows.length, fetchedAt: now }) });
  });

  await page.goto('/cockpit');
  await page.getByRole('button', { name: 'Dashboard actions' }).click();
  await page.getByRole('menuitem', { name: 'New dashboard' }).click();
  const sheet = page.getByRole('dialog', { name: 'New dashboard' });
  await expect(sheet.locator('[data-cockpit-template="repo"]')).toContainText('Needs a connection to GitLab');
  await sheet.locator('[data-cockpit-template="jira"]').click();
  await sheet.locator('[data-template-param="project"]').fill('pay');
  await sheet.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: 'Jira · PAY', level: 1 })).toBeVisible();

  const grid = page.locator('[data-cockpit-grid]');
  const progress = grid.getByRole('region', { name: 'Release progress' });
  await expect(progress.locator('[data-bar-group="2.1"]')).toContainText('2 of 4 done');
  const calendar = grid.getByRole('region', { name: 'Due in the next 14 days' });
  await expect(calendar.locator('[data-calendar-day]').first()).toBeVisible();
  await expect(calendar.locator('[data-calendar-day="overdue"]')).toContainText('1');
  await calendar.locator('[data-calendar-day="overdue"]').click();
  await expect(calendar.locator('[data-cockpit-drill]')).toContainText('Issue 1');
  await expect(grid.getByRole('region', { name: 'Age of open bugs' }).locator('[data-aging-class]')).toHaveCount(4);
  await expect(grid.getByRole('region', { name: 'Load per assignee' }).locator('[data-bar-group]')).toHaveCount(2);
  expect(jqls.length).toBeGreaterThan(5);
  expect(jqls.filter((q) => !q.startsWith('project = PAY '))).toEqual([]);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(400);
  expect(await axe(page)).toEqual([]);
  if (process.env.COCKPIT_SHOTS) {
    await page.setViewportSize({ width: 1440, height: 2600 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${process.env.COCKPIT_SHOTS}/jira-${test.info().project.name}.png` });
  }
});

test('a quick filter sets variables while the dashboard is open and only the widgets that use them ask again', async ({ page }) => {
  await enableFeature(page, 'cockpit');
  const now = Date.now();
  await page.route('**/api/cockpit/connections', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ gitlab: { instanceId: 'env-gitlab', url: 'https://git.example.com', username: 'anna', name: 'Anna', updatedAt: now }, jira: null, instances: [{ id: 'env-gitlab', url: 'https://git.example.com' }] }),
    })
  );
  /** What each request asked for: source kind and the variables it was sent */
  const asked: { kind: string; vars: Record<string, string> }[] = [];
  await page.route('**/api/cockpit/query', async (route) => {
    const body = route.request().postDataJSON() as { widget: { source: { kind: string } }; vars?: Record<string, string> };
    const vars = body.vars ?? {};
    asked.push({ kind: body.widget.source.kind, vars });
    let rows: unknown[] = [];
    if (body.widget.source.kind === 'gitlab.projects') {
      const group = vars.gruppe === 'team/shop' ? ['team/shop/web'] : ['team/kern/api', 'team/kern/web'];
      rows = group.map((path) => ({ id: path, values: { path, name: path.split('/').pop() } }));
    } else if (body.widget.source.kind === 'gitlab.tags') {
      rows = (vars.repos ?? '').split(',').filter(Boolean).map((r) => ({ id: `tag:${r}`, values: { name: `${r}@v1` } }));
    } else if (body.widget.source.kind === 'gitlab.branches') {
      rows = [{ id: 'b:main', values: { name: 'main' } }];
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rows, total: rows.length, fetchedAt: now }) });
  });

  await page.goto('/cockpit');
  await expect(page.getByRole('heading', { name: 'My day', level: 1 })).toBeVisible();
  const title = `Filter ${uid()}`;
  const shared = JSON.stringify({
    kladde: 'cockpit-dashboard',
    v: 1,
    title,
    vars: {},
    computed: [{ name: 'gruppe', from: 'map', input: 'bereich', map: [{ key: 'kern', value: 'team/kern' }, { key: 'shop', value: 'team/shop' }] }],
    widgets: [
      {
        kind: 'filter',
        title: 'Quick filter',
        fields: [
          { label: 'Area', var: 'bereich', type: 'select', options: [{ value: 'kern', label: 'Core' }, { value: 'shop', label: 'Shop' }], default: 'kern' },
          { label: 'Repos', var: 'repos', type: 'multi', source: { kind: 'gitlab.projects', params: { group: '{{var:gruppe}}' }, value: 'path', label: 'name' }, default: '*' },
        ],
      },
      { title: 'Tags', source: { kind: 'gitlab.tags', params: { project: '{{var:repos}}' } } },
      { title: 'Branches', source: { kind: 'gitlab.branches', params: { project: 'team/kern/api' } } },
    ],
  });
  await page.getByRole('button', { name: 'Dashboard actions' }).click();
  await page.getByRole('menuitem', { name: 'Paste from JSON' }).click();
  await page.locator('[data-cockpit-paste]').fill(shared);
  // The filter's and the dynamic variables are not asked for
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();

  const filter = page.locator('[data-cockpit-quickfilter]');
  const grid = page.locator('[data-cockpit-grid]');
  const tags = grid.getByRole('region', { name: 'Tags' });
  // Defaults apply on open: area "Core", all of its repositories
  await expect(filter.locator('[data-filter-field="bereich"] [data-filter-option="kern"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(filter.locator('[data-filter-field="repos"] [data-filter-option]')).toHaveCount(2);
  await expect(tags).toContainText('team/kern/api@v1');
  await expect(tags).toContainText('team/kern/web@v1');
  await expect(grid.getByRole('region', { name: 'Branches' })).toContainText('main');
  const branchReads = () => asked.filter((a) => a.kind === 'gitlab.branches').length;
  const before = branchReads();

  // Leaving out one repository asks only the widget that uses it again
  await filter.locator('[data-filter-option="team/kern/web"]').click();
  await expect(tags).not.toContainText('team/kern/web@v1');
  await expect(tags).toContainText('team/kern/api@v1');
  // Another area reads its repositories (a cascade); the old choice drops out
  await filter.locator('[data-filter-option="shop"]').click();
  await expect(filter.locator('[data-filter-option="team/shop/web"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(tags).not.toContainText('team/kern/api@v1');
  expect(branchReads()).toBe(before);

  // Back to default
  await filter.locator('[data-filter-reset]').click();
  await expect(tags).toContainText('team/kern/web@v1');

  // The choice is never written to the note; "save as default" writes the defaults
  await filter.locator('[data-filter-option="team/kern/web"]').click();
  const note = async () => (await serverNotes(page.request)).find((n) => n.path.startsWith('_dashboard-') && n.content.includes(title))?.content ?? '';
  await expect.poll(note).toContain('"default": "*"');
  await filter.locator('[data-filter-save-defaults]').click();
  await expect.poll(note).toContain('"default": "team/kern/api"');
  await page.reload();
  await expect(page.locator('[data-cockpit-quickfilter] [data-filter-option="team/kern/web"]')).toHaveAttribute('aria-pressed', 'false');

  // The editor lists the fields with where their options come from; its preview is a working filter
  await page.locator('[data-cockpit-quickfilter]').getByRole('button', { name: 'Actions for "Quick filter"' }).click();
  await page.getByRole('menuitem', { name: 'Edit widget' }).click();
  const editorDialog = page.locator('[data-cockpit-editor]');
  await expect(editorDialog.locator('[data-filter-field-editor]')).toHaveCount(2);
  await expect(editorDialog.locator('[data-filter-field-editor="repos"] [data-source-params]')).toHaveValue(/"group":"{{var:gruppe}}"/);
  await expect(editorDialog.locator('[data-cockpit-quickfilter] [data-filter-option="shop"]')).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await axe(page)).toEqual([]);
  await page.keyboard.press('Escape');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(400);
  expect(await axe(page)).toEqual([]);
  if (process.env.COCKPIT_SHOTS) await page.screenshot({ path: `${process.env.COCKPIT_SHOTS}/filter-${test.info().project.name}.png`, fullPage: true });
});

test('the segments view splits the width by the sum of a field', async ({ page }) => {
  await enableFeature(page, 'cockpit');
  const now = Date.now();
  await page.route('**/api/cockpit/connections', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        gitlab: { instanceId: 'env-gitlab', url: 'https://git.example.com', username: 'anna', name: 'Anna', updatedAt: now },
        jira: null,
        instances: [{ id: 'env-gitlab', url: 'https://git.example.com' }],
      }),
    })
  );
  await page.route('**/api/cockpit/query', (route) => {
    const sizes: [string, string, number][] = [
      ['api', 'latest', 120],
      ['api', '2.40.0', 80],
      ['web', 'latest', 60],
      ['web', '2.40.0', 40],
      ['worker', 'latest', 50],
      ['docs', 'latest', 30],
    ];
    const rows = sizes.map(([image, tag, size], i) => ({ id: `image:${i}`, values: { image, tag, size, created: now - i * 3_600_000 } }));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rows, total: rows.length, fetchedAt: now }) });
  });

  await page.goto('/cockpit');
  const shared = JSON.stringify({
    kladde: 'cockpit-widget',
    v: 1,
    title: 'Registry size',
    source: { kind: 'gitlab.registry', params: { project: 'team/api' } },
    view: 'segments',
    groupBy: 'image',
    valueField: 'size',
    mainField: 'image',
    fields: ['image', 'size', 'tag'],
    highlight: [{ when: { field: 'image', op: 'eq', value: 'docs' }, tone: 'red' }],
  });
  await page.getByRole('button', { name: 'Dashboard actions' }).click();
  await page.getByRole('menuitem', { name: 'Paste from JSON' }).click();
  await page.locator('[data-cockpit-paste]').fill(shared);
  await page.getByRole('button', { name: 'Add', exact: true }).click();

  const widget = page.locator('[data-cockpit-grid]').getByRole('region', { name: 'Registry size' });
  await expect(widget.locator('[data-segment]')).toHaveCount(4);
  const api = widget.locator('[data-segment="api"]');
  await expect(api).toHaveAttribute('data-share', '52.6');
  await expect(api).toContainText('api');
  // measure both boxes in one go and retry: the grid may still settle its width right after pasting
  await expect
    .poll(async () => {
      const [strip, seg] = await widget.locator('[data-segment]').evaluateAll((els) => [
        els[0].parentElement!.getBoundingClientRect().width,
        els.find((e) => e.getAttribute('data-segment') === 'api')!.getBoundingClientRect().width,
      ]);
      return Math.abs(seg / strip - 200 / 380);
    })
    .toBeLessThan(0.01);

  await page.locator('[data-cockpit-grid]').getByRole('button', { name: 'Actions for "Registry size"' }).click();
  await page.getByRole('menuitem', { name: 'Edit widget' }).click();
  const editor = page.locator('[data-cockpit-editor]');
  const options = editor.locator('[data-cockpit-segment-options]');
  await expect(options.getByRole('combobox')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(editor).toBeHidden();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(400);
  // only the segments widget: the other widgets of "My day" run on this test's mocked rows and are covered elsewhere
  const violations = (await new AxeBuilder({ page }).include('[aria-label="Registry size"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations;
  expect(violations.map((v) => v.id)).toEqual([]);
  if (process.env.COCKPIT_SHOTS) {
    await page.setViewportSize({ width: 1440, height: 1200 });
    await page.waitForTimeout(300);
    await widget.screenshot({ path: `${process.env.COCKPIT_SHOTS}/segments-widget-${test.info().project.name}.png` });
    await page.screenshot({ path: `${process.env.COCKPIT_SHOTS}/segments-${test.info().project.name}.png` });
  }
});

test('navigation buttons follow filters, work in note blocks and TV mode, and meet contrast requirements', async ({ isolatedPage: page }) => {
  await enableFeature(page, 'cockpit');
  const noteTitle = 'Release handbook';
  const noteId = `${uid()}${uid()}`;
  const content = [
    '---', 'job: release/verify', '---', '',
    '```cockpit',
    JSON.stringify({ kind: 'nav', title: 'Build tools', buttons: [{ label: 'Job {{this.job}}', destination: 'https://ci.example.com/job/{{this.job}}' }] }),
    '```',
  ].join('\n');
  const now = Date.now();
  const seed = await page.request.post('/api/sync', {
    data: { changes: [{ id: noteId, path: `${noteTitle}.md`, baseVersion: 0, content, createdAt: now, updatedAt: now, deleted: false }] },
  });
  expect(seed.ok()).toBe(true);
  const notePath = `/n/${noteId}`;
  await page.goto(notePath);
  const block = page.locator('[data-cockpit-block]');
  await expect(block.getByRole('link', { name: 'Job release/verify' })).toHaveAttribute('href', 'https://ci.example.com/job/release%2Fverify');

  await page.keyboard.press('ControlOrMeta+k');
  const search = page.locator('[data-command-palette]');
  await search.locator('[data-search-dialog-input]').fill(noteTitle);
  page.once('dialog', (dialog) => void dialog.accept('Release notes'));
  await search.locator('[data-save-search]').click();
  await expect(search.locator('[data-save-search]')).toHaveText(/Saved/);
  await page.keyboard.press('Escape');
  await page.goto('/cockpit');
  await expect(page.getByRole('heading', { name: 'My day', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Dashboard actions' }).click();
  await page.getByRole('menuitem', { name: 'Paste from JSON' }).click();
  await page.locator('[data-cockpit-paste]').fill(JSON.stringify({
    kladde: 'cockpit-dashboard',
    title: 'Release operations',
    columns: 3,
    vars: {},
    computed: [{ name: 'branch', from: 'map', input: 'area', map: [{ key: 'core', value: 'main' }, { key: 'web', value: 'release/web & QA' }] }],
    widgets: [
      { kind: 'filter', title: 'Release scope', fields: [{ label: 'Team', type: 'select', var: 'area', options: [{ value: 'core', label: 'Core' }, { value: 'web', label: 'Web' }], default: 'core' }] },
      { kind: 'nav', title: 'Release shortcuts', size: 'large', buttons: [
        { label: 'Merge requests · {{var:area}}', destination: 'https://gitlab.example.com/team/app/-/merge_requests?target_branch={{var:branch}}', color: 'accent', style: 'filled', icon: 'mr', hideWhenEmpty: true },
        { label: 'Read release handbook', destination: '[[Release handbook]]', color: '#8877aa', style: 'filled', icon: 'doc' },
        { label: 'Tasks · {{var:release}}', destination: '/tasks', color: 'green', style: 'tonal', icon: 'check' },
        { label: 'Jira board', destination: 'https://jira.example.com/board', color: 'amber', style: 'outlined', icon: 'jira' },
        { label: 'Search release notes', destination: '/search?saved=Release%20notes', color: 'violet', icon: 'bookmark' },
      ] },
    ],
  }));
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.locator('[data-cockpit-var="release"] input').fill('2.43');
  await page.getByRole('button', { name: 'Add', exact: true }).click();

  const nav = page.getByRole('navigation', { name: 'Release shortcuts' });
  await expect(nav.getByRole('link', { name: 'Merge requests · core' })).toHaveAttribute('href', /target_branch=main$/);
  await page.locator('[data-filter-option="web"]').click();
  const external = nav.getByRole('link', { name: 'Merge requests · web' });
  await expect(external).toHaveAttribute('href', /target_branch=release%2Fweb%20%26%20QA$/);
  await expect(external).toHaveAttribute('target', '_blank');
  await expect(external).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(nav.getByRole('link', { name: 'Read release handbook' })).toHaveAttribute('href', notePath);

  await nav.getByRole('button', { name: 'Actions for "Release shortcuts"' }).click();
  await page.getByRole('menuitem', { name: 'Edit widget' }).click();
  const dialog = page.locator('[data-cockpit-editor]');
  const fields = dialog.getByRole('group', { name: 'Button 4', exact: true });
  const label = fields.getByRole('textbox', { name: 'Label', exact: true });
  await label.fill('Jira board {{var:rel');
  await expect(dialog.getByRole('option', { name: '{{var:release}}' })).toBeVisible();
  await label.press('Enter');
  await expect(label).toHaveValue('Jira board {{var:release}}');
  await fields.getByRole('button', { name: 'Move forward' }).click();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(nav.getByRole('link').nth(2)).toHaveText('Jira board 2.43');

  await nav.getByRole('link', { name: 'Search release notes' }).click();
  await expect(search.locator('[data-search-dialog-input]')).toHaveValue(noteTitle);
  await page.keyboard.press('Escape');

  for (const scheme of ['dark', 'light', 'mocha']) {
    await page.evaluate((choice) => {
      document.documentElement.dataset.scheme = choice === 'light' ? 'light' : 'dark';
      if (choice === 'mocha') document.documentElement.dataset.palette = 'mocha';
      else delete document.documentElement.dataset.palette;
    }, scheme);
    const { violations } = await new AxeBuilder({ page }).include('[data-cockpit-layout="nav"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(violations.map((v) => v.id), scheme).toEqual([]);
  }

  const dashPath = new URL(page.url()).pathname;
  await page.goto(`${dashPath}?tv=1`);
  await expect(page.locator('[data-cockpit-tv]').getByRole('link', { name: 'Tasks · 2.43' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(nav.getByRole('link')).toHaveCount(5);
  expect(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await nav.getByRole('link', { name: 'Read release handbook' }).press('Enter');
  await expect(page).toHaveURL(new RegExp(`${notePath}$`));

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(dashPath);
  await page.locator('[data-filter-option="web"]').click();
  await nav.getByRole('link', { name: 'Read release handbook' }).click({ modifiers: ['Control'] });
  await expect(page.locator('[data-pane="side"]').locator('textarea.note-title')).toHaveValue(noteTitle);
  await expect(nav.getByRole('link', { name: 'Merge requests · web' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${dashPath}$`));
});
