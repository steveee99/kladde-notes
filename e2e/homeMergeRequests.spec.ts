import { test, expect, enableFeature } from './helpers';

// Start page: merge requests the connected GitLab account has to act on (cockpit with a GitLab connection)

test('the start page lists the merge requests to review, to merge, to rework and without a reviewer', async ({ page }) => {
  await enableFeature(page, 'cockpit');
  const now = Date.now();
  await page.route('**/api/cockpit/connections', (route) =>
    route.fulfill({
      json: { gitlab: { instanceId: 'env-gitlab', url: 'https://git.example.com', username: 'anna', name: 'Anna', updatedAt: now }, jira: null, instances: [{ id: 'env-gitlab', url: 'https://git.example.com' }] },
    })
  );
  const mr = (iid: number, title: string, values: Record<string, unknown>) => ({
    id: `mr:1!${iid}`,
    url: `https://git.example.com/team/api/-/merge_requests/${iid}`,
    values: { iid: `!${iid}`, title, project: 'team/api', state: 'opened', draft: false, reviewers: ['ben'], updated: now - iid * 3_600_000, ...values },
  });
  await page.route('**/api/cockpit/query', async (route) => {
    const body = route.request().postDataJSON() as { widget: { source: { params: { scope?: string } } } };
    const rows =
      body.widget.source.params.scope === 'review_requested'
        ? [mr(3, 'Faster checkout pages', { author: 'ben', reviewers: ['anna'], myReview: 'unreviewed' }), mr(4, 'Already approved by me', { reviewers: ['anna'], myReview: 'approved' })]
        : [
            mr(12, 'PAY-412 Invoice numbers per tenant', { reviewState: 'approved' }),
            mr(14, 'PAY-418 Validate SEPA debits', { reviewState: 'requested_changes' }),
            mr(15, 'PAY-421 Export as CSV', { reviewers: [] }),
            mr(16, 'PAY-430 Waiting for Ben', { reviewState: 'unreviewed' }),
          ];
    await route.fulfill({ json: { rows, total: rows.length, fetchedAt: now } });
  });

  await page.goto('/');
  const box = page.locator('[data-home-mrs]');
  await expect(box).toBeVisible();
  await expect(box.locator('[data-mr-todo="review"]')).toContainText('Faster checkout pages');
  await expect(box.locator('[data-mr-todo="merge"]')).toContainText('PAY-412');
  await expect(box.locator('[data-mr-todo="changes"]')).toContainText('PAY-418');
  await expect(box.locator('[data-mr-todo="reviewer"]')).toContainText('PAY-421');
  // Nothing to do: reviewed by me already, or waiting for the reviewer
  await expect(box).not.toContainText('Already approved by me');
  await expect(box).not.toContainText('PAY-430');
  await expect(box.getByRole('link', { name: /PAY-412/ })).toHaveAttribute('href', 'https://git.example.com/team/api/-/merge_requests/12');
  if (process.env.HOME_SHOTS) await page.screenshot({ path: `${process.env.HOME_SHOTS}/home-${test.info().project.name}.png`, fullPage: true });
});
