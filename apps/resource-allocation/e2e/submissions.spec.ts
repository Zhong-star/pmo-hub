import { expect, test, type Page } from '@playwright/test';

const apiRoot = '**/api/resource-allocation/v1';
const accessPath = `${apiRoot}/access`;
const profileStorageKey = 'pmo-hub.local-user-id';

const user = {
  id: 'person-user',
  localUserId: 'profile-user',
  displayName: 'Taylor User',
  role: 'ALLOCATION_USER',
  coveredGroupIds: [],
};

const initiative = { id: 'initiative-1', code: 'ITDM-9', name: 'Client platform rollout' };
const group = { id: 'group-1', name: 'Platform Engineering' };
const profile = { id: 'profile-1', name: 'API Engineering', groupId: group.id };

const emptyPage = { nextCursor: null, limit: 100 };

async function openAsUser(page: Page, openDrawer = true) {
  await page.addInitScript(({ key }) => window.localStorage.setItem(key, 'profile-user'), {
    key: profileStorageKey,
  });
  await page.goto('/resource-allocation/?page=requests');
  if (openDrawer) {
    await page.getByRole('button', { name: 'New request' }).click();
  }
}

async function openBatchesTab(page: Page) {
  const batchesTab = page.getByRole('tab', { name: 'Batches' });
  await batchesTab.click();
  await expect(batchesTab).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/[?&]tab=batches(&|$)/);
}

/** Opens a batch from the Batches tab list; its lines show in the batch drawer. */
async function openBatchDrawer(page: Page, index = 0) {
  await page.getByRole('tabpanel', { name: 'Batches' }).getByRole('button', { name: /Request batch/ }).nth(index).click();
  const drawer = page.getByRole('dialog', { name: 'Request batch', exact: true });
  await expect(drawer).toBeVisible();
  await expect(page).toHaveURL(/[?&]batchId=/);
  return drawer;
}

async function installSelectionFixtures(page: Page) {
  await page.route(accessPath, async (route) => route.fulfill({ json: { person: user } }));
  await page.route(`${apiRoot}/initiatives**`, async (route) => route.fulfill({
    json: { items: [initiative], page: emptyPage },
  }));
  await page.route(`${apiRoot}/groups**`, async (route) => route.fulfill({
    json: { items: [group], page: emptyPage },
  }));
  await page.route(`${apiRoot}/resource-profiles**`, async (route) => route.fulfill({
    json: { items: [profile], page: emptyPage },
  }));
  await page.route(`${apiRoot}/requests**`, async (route) => route.fulfill({
    json: { items: [], page: { nextCursor: null, limit: 50 } },
  }));
  await page.route(`${apiRoot}/notifications**`, async (route) => route.fulfill({
    json: { items: [], page: { nextCursor: null, limit: 50 } },
  }));
  // Registered first, so a test's own submissions handler answers it unless that handler falls back.
  await page.route(`${apiRoot}/submissions/open-failures`, async (route) => route.fulfill({ json: { openFailures: 0 } }));
}

function dateAfter(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

test('does not flag the resource profile as missing after the user picks one', async ({ page }) => {
  await installSelectionFixtures(page);
  await page.route(`${apiRoot}/submissions**`, async (route) => route.fulfill({ json: { items: [], page: emptyPage } }));

  await openAsUser(page);

  await expect(page.getByRole('heading', { name: 'New request batch' })).toBeVisible();
  const profileSelect = page.getByLabel('Resource profile for line 1');
  await page.getByLabel('Group for line 1').selectOption(group.id);
  await expect(page.getByText('Choose a resource profile.')).toHaveCount(0);
  await expect(profileSelect).not.toHaveAttribute('aria-invalid', 'true');

  await profileSelect.selectOption(profile.id);
  await expect(profileSelect).toHaveValue(profile.id);
  await expect(page.getByText('Choose a resource profile.')).toHaveCount(0);
  await expect(profileSelect).not.toHaveAttribute('aria-invalid', 'true');
});

test('clears the missing profile error as soon as a profile is picked after a failed add', async ({ page }) => {
  await installSelectionFixtures(page);
  await page.route(`${apiRoot}/submissions**`, async (route) => route.fulfill({ json: { items: [], page: emptyPage } }));

  await openAsUser(page);

  const profileSelect = page.getByLabel('Resource profile for line 1');
  await page.getByLabel('Group for line 1').selectOption(group.id);
  await page.getByRole('button', { name: 'Add request line' }).click();
  await expect(page.getByText('Choose a resource profile.')).toBeVisible();

  await profileSelect.selectOption(profile.id);
  await expect(page.getByText('Choose a resource profile.')).toHaveCount(0);
  await expect(profileSelect).not.toHaveAttribute('aria-invalid', 'true');
});

test('reviews a batch, normalizes decimal commas, and rejects invalid hours before sending', async ({ page }) => {
  await installSelectionFixtures(page);
  let postedBody: Record<string, unknown> | undefined;
  let postedHeaders: Record<string, string> | undefined;
  await page.route(`${apiRoot}/submissions**`, async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      postedBody = request.postDataJSON() as Record<string, unknown>;
      postedHeaders = request.headers();
      await route.fulfill({
        status: 202,
        headers: { location: '/api/resource-allocation/v1/submissions/submission-1' },
        json: { id: 'submission-1', receivedAt: '2026-11-20T12:00:00Z', lineCount: 1, counts: { received: 1, processing: 0, succeeded: 0, failed: 0 } },
      });
      return;
    }
    if (new URL(request.url()).pathname.endsWith('/submissions')) {
      await route.fulfill({ json: { items: [], page: emptyPage } });
      return;
    }
    if (new URL(request.url()).pathname.endsWith('/submissions/submission-1')) {
      await route.fulfill({ json: { id: 'submission-1', receivedAt: '2026-11-20T12:00:00Z', lineCount: 1, counts: { received: 1, processing: 0, succeeded: 0, failed: 0 } } });
      return;
    }
    if (new URL(request.url()).pathname.endsWith('/submissions/submission-1/lines')) {
      await route.fulfill({ json: { items: [], page: emptyPage } });
      return;
    }
    await route.fallback();
  });

  await openAsUser(page);

  await expect(page.getByRole('heading', { name: 'New request batch' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Initiative', exact: true }).selectOption(initiative.id);
  await page.getByLabel('Category').selectOption('EXECUTION_PROJECT');
  await page.getByLabel('Group for line 1').selectOption(group.id);
  await page.getByLabel('Resource profile for line 1').selectOption(profile.id);
  await page.getByLabel('Start date for line 1').fill(dateAfter(2));
  await page.getByLabel('End date for line 1').fill(dateAfter(9));
  await page.getByLabel('Weekly hours for line 1').fill('0,04');
  await page.getByRole('button', { name: 'Add request line' }).click();
  await expect(page.getByText(/round to at least 0\.1 hours/i)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Review your requests' })).toHaveCount(0);

  await page.getByLabel('Weekly hours for line 1').fill('40.04');
  await page.getByRole('button', { name: 'Add request line' }).click();
  await expect(page.getByText(/cannot exceed 40 hours/i)).toBeVisible();

  await page.getByLabel('Weekly hours for line 1').fill('1,25');
  await page.getByRole('button', { name: 'Add request line' }).click();
  const firstLine = page.getByRole('article', { name: 'Request line 1', exact: true });
  await expect(firstLine.getByText(/1\.3 hours per week/)).toBeVisible();
  const editLineButton = firstLine.getByRole('button', { name: 'Edit line 1' });
  const removeLineButton = firstLine.getByRole('button', { name: 'Remove line 1' });
  for (const iconButton of [editLineButton, removeLineButton]) {
    await expect(iconButton.locator('svg')).toBeVisible();
    await expect(iconButton).toHaveText('');
    await expect(iconButton).toHaveAttribute('title', /line 1$/);
    const box = (await iconButton.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  await editLineButton.click();
  await expect(page.getByLabel('Resource profile for line 1')).toHaveValue(profile.id);
  await page.getByLabel('Comment for line 1').fill('Updated before review');
  await expect(page.getByRole('button', { name: 'Review submission' })).toBeDisabled();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(firstLine.getByText('Updated before review')).toBeVisible();

  await page.getByLabel('Group for line 2').selectOption(group.id);
  await page.getByLabel('Resource profile for line 2').selectOption(profile.id);
  await page.getByLabel('Start date for line 2').fill(dateAfter(3));
  await page.getByLabel('End date for line 2').fill(dateAfter(7));
  await page.getByLabel('Weekly hours for line 2').fill('8');
  await page.getByRole('button', { name: 'Add request line' }).click();
  await expect(page.getByText('2 requests added', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Remove line 2' }).click();
  await expect(page.getByRole('article', { name: 'Request line 2', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Review submission' }).click();
  await expect(page.getByRole('heading', { name: 'Review your requests' })).toBeVisible();
  await expect(page.getByText('1.3 hours per week')).toBeVisible();
  await page.getByRole('button', { name: 'Send 1 request' }).click();

  await expect(page.getByText('Request batch received. Lines keep processing if you close this page.')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Batches' })).toHaveAttribute('aria-selected', 'true');
  expect(postedHeaders?.['x-pmo-local-user-id']).toBe('profile-user');
  expect(postedHeaders?.['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/i);
  expect(postedBody).toMatchObject({
    initiativeId: initiative.id,
    category: 'EXECUTION_PROJECT',
    lines: [{ groupId: group.id, resourceProfileId: profile.id, weeklyHours: 1.3, comment: 'Updated before review' }],
  });
  expect((postedBody?.lines as Array<Record<string, unknown>>)[0]?.attemptKey).toMatch(/^[0-9a-f-]{36}$/i);
});

test('opens the new batch drawer after sending and follows its lines from Processing to the result without reloading', async ({ page }) => {
  await installSelectionFixtures(page);
  await page.clock.install();
  const receipt = { id: 'submission-new', receivedAt: '2026-11-20T12:00:00Z', lineCount: 1, counts: { received: 1, processing: 0, succeeded: 0, failed: 0 } };
  const finished = { ...receipt, counts: { received: 0, processing: 0, succeeded: 1, failed: 0 } };
  let sent = false;
  let processed = false;
  let lineRequests = 0;
  const line = (status: 'PROCESSING' | 'SUCCEEDED') => ({
    id: 'line-new',
    attemptKey: 'attempt-new',
    submittedConditions: { initiativeId: initiative.id, category: 'EXECUTION_PROJECT', groupId: group.id, resourceProfileId: profile.id, startDate: dateAfter(2), endDate: dateAfter(9), weeklyHours: 6 },
    status,
    ...(status === 'SUCCEEDED' ? { requestId: 'request-new', requestOutcome: { decisionState: 'WAITING_FOR_PRESENTATION' } } : {}),
  });
  await page.route(`${apiRoot}/submissions**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST') {
      sent = true;
      await route.fulfill({ status: 202, headers: { location: `/api/resource-allocation/v1/submissions/${receipt.id}` }, json: receipt });
      return;
    }
    if (path.endsWith(`/submissions/${receipt.id}/lines`)) {
      lineRequests += 1;
      await route.fulfill({ json: { items: [line(processed ? 'SUCCEEDED' : 'PROCESSING')], page: emptyPage } });
      return;
    }
    if (path.endsWith(`/submissions/${receipt.id}`)) {
      await route.fulfill({ json: processed ? finished : receipt });
      return;
    }
    await route.fulfill({ json: { items: sent ? [processed ? finished : receipt] : [], page: emptyPage } });
  });

  await openAsUser(page);
  await page.getByRole('combobox', { name: 'Initiative', exact: true }).selectOption(initiative.id);
  await page.getByLabel('Category').selectOption('EXECUTION_PROJECT');
  await page.getByLabel('Group for line 1').selectOption(group.id);
  await page.getByLabel('Resource profile for line 1').selectOption(profile.id);
  await page.getByLabel('Start date for line 1').fill(dateAfter(2));
  await page.getByLabel('End date for line 1').fill(dateAfter(9));
  await page.getByLabel('Weekly hours for line 1').fill('6');
  await page.getByRole('button', { name: 'Add request line' }).click();
  await page.getByRole('button', { name: 'Review submission' }).click();
  await page.getByRole('button', { name: 'Send 1 request' }).click();

  // New request closes, the Batches tab is active, and the new batch is open in its drawer.
  await expect(page.getByRole('dialog', { name: 'New request batch' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Batches' })).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/[?&]batchId=submission-new(&|$)/);
  await expect(page).not.toHaveURL(/newRequest=/);
  const drawer = page.getByRole('dialog', { name: 'Request batch', exact: true });
  await expect(drawer).toBeVisible();
  const notice = drawer.getByRole('status').filter({ hasText: 'Request batch received. Lines keep processing if you close this page.' });
  await expect(notice).toBeVisible();
  await expect(notice).not.toContainText(receipt.id);
  await expect(page.getByText(receipt.id)).toHaveCount(0);
  await expect.poll(() => drawer.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);

  const batchLine = drawer.getByRole('article', { name: 'Batch line 1' });
  await expect(batchLine.getByText('Processing', { exact: true })).toBeVisible();
  processed = true;
  const requestsBeforePoll = lineRequests;
  await page.clock.fastForward(30_000);
  await expect.poll(() => lineRequests).toBeGreaterThan(requestsBeforePoll);
  await expect(batchLine.getByText('Succeeded', { exact: true })).toBeVisible();
  await expect(batchLine.getByText('Request created · Current status: Waiting for presentation')).toBeVisible();

  // Closing the drawer returns focus to the new batch's row in the list.
  await drawer.getByRole('button', { name: 'Close batch' }).click();
  await expect(drawer).toHaveCount(0);
  await expect(page.locator('.submission-list-item[data-batch-id="submission-new"]')).toBeFocused();
  await expect(page.getByText('Request batch received. Lines keep processing if you close this page.')).toHaveCount(0);
});

test('blocks area changes until the submission receipt and does not resend accepted requests', async ({ page }) => {
  await installSelectionFixtures(page);
  let releasePost: () => void = () => {};
  let releaseRefresh: () => void = () => {};
  let signalPostStarted: () => void = () => {};
  const postStarted = new Promise<void>((resolve) => { signalPostStarted = resolve; });
  let postCount = 0;
  let postResponded = false;
  await page.route(`${apiRoot}/submissions**`, async (route) => {
    if (route.request().method() === 'POST') {
      postCount += 1;
      signalPostStarted();
      await new Promise<void>((resolve) => { releasePost = resolve; });
      postResponded = true;
      await route.fulfill({
        status: 202,
        headers: { location: '/api/resource-allocation/v1/submissions/submission-pending' },
        json: { id: 'submission-pending', receivedAt: '2026-11-20T12:00:00Z', lineCount: 1, counts: { received: 1, processing: 0, succeeded: 0, failed: 0 } },
      });
      return;
    }
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/submissions/submission-pending')) {
      await route.fulfill({ json: { id: 'submission-pending', receivedAt: '2026-11-20T12:00:00Z', lineCount: 1, counts: { received: 1, processing: 0, succeeded: 0, failed: 0 } } });
      return;
    }
    if (path.endsWith('/submissions/submission-pending/lines')) {
      await route.fulfill({ json: { items: [], page: emptyPage } });
      return;
    }
    if (postResponded) await new Promise<void>((resolve) => { releaseRefresh = resolve; });
    await route.fulfill({ json: { items: [], page: { nextCursor: null, limit: 50 } } });
  });

  await openAsUser(page);
  await page.getByRole('combobox', { name: 'Initiative', exact: true }).selectOption(initiative.id);
  await page.getByLabel('Category').selectOption('EXECUTION_PROJECT');
  await page.getByLabel('Group for line 1').selectOption(group.id);
  await page.getByLabel('Resource profile for line 1').selectOption(profile.id);
  await page.getByLabel('Start date for line 1').fill(dateAfter(2));
  await page.getByLabel('End date for line 1').fill(dateAfter(9));
  await page.getByLabel('Weekly hours for line 1').fill('4');
  await page.getByRole('button', { name: 'Add request line' }).click();
  await page.getByRole('button', { name: 'Review submission' }).click();
  await page.getByRole('button', { name: 'Send 1 request' }).click();
  await postStarted;
  await expect(page.getByRole('heading', { name: 'Receipt not confirmed' })).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\?page=requests&newRequest=1$/);
  const drawer = page.getByRole('dialog', { name: 'New request batch' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('A save is in progress. Navigation will be available when it finishes.')).toBeVisible();

  releasePost();
  const batchDrawer = page.getByRole('dialog', { name: 'Request batch', exact: true });
  await expect(batchDrawer.getByText('Request batch received. Lines keep processing if you close this page.')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Batches' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('dialog', { name: 'New request batch' })).toHaveCount(0);
  await batchDrawer.getByRole('button', { name: 'Close batch' }).click();
  await expect(batchDrawer).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Tech Resource Allocation' }).getByRole('link', { name: 'Allocations' }).click();
  await expect(page).toHaveURL(/\?page=allocations$/);
  releaseRefresh();
  expect(postCount).toBe(1);
});

test('recovers a durable submission after reload and offers correction only for failed lines', async ({ page }) => {
  await installSelectionFixtures(page);
  const original = {
    id: 'submission-original',
    receivedAt: '2026-11-20T12:00:00Z',
    lineCount: 3,
    counts: { received: 0, processing: 1, succeeded: 1, failed: 1 },
  };
  let createdBody: Record<string, unknown> | undefined;
  let createdHeaders: Record<string, string> | undefined;
  await page.route(`${apiRoot}/submissions**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST') {
      createdBody = request.postDataJSON() as Record<string, unknown>;
      createdHeaders = request.headers();
      await route.fulfill({
        status: 202,
        headers: { location: '/api/resource-allocation/v1/submissions/submission-retry' },
        json: { id: 'submission-retry', receivedAt: '2026-11-20T13:00:00Z', lineCount: 1, counts: { received: 1, processing: 0, succeeded: 0, failed: 0 } },
      });
      return;
    }
    if (url.pathname.endsWith('/submissions')) {
      await route.fulfill({ json: { items: [original], page: emptyPage } });
      return;
    }
    if (url.pathname.endsWith('/submissions/submission-original/lines')) {
      await route.fulfill({
        json: {
          items: [
            { id: 'line-success', attemptKey: 'attempt-success', submittedConditions: { initiativeId: initiative.id, category: 'EXECUTION_PROJECT', attemptKey: 'attempt-success', groupId: group.id, resourceProfileId: profile.id, startDate: dateAfter(2), endDate: dateAfter(9), weeklyHours: 1.25 }, status: 'SUCCEEDED', requestId: 'request-1', requestOutcome: { decisionState: 'WAITING_FOR_PRESENTATION', requestedConditions: { weeklyHours: 1.3 } } },
            { id: 'line-pending', attemptKey: 'attempt-pending', submittedConditions: { initiativeId: initiative.id, category: 'EXECUTION_PROJECT', attemptKey: 'attempt-pending', groupId: group.id, resourceProfileId: profile.id, startDate: dateAfter(2), endDate: dateAfter(9), weeklyHours: 4 }, status: 'PROCESSING' },
            { id: 'line-failed', attemptKey: 'attempt-failed', submittedConditions: { initiativeId: initiative.id, category: 'EXECUTION_PROJECT', attemptKey: 'attempt-failed', groupId: group.id, resourceProfileId: profile.id, startDate: dateAfter(2), endDate: dateAfter(9), weeklyHours: 0.04, comment: 'Original comment' }, status: 'FAILED', problem: { code: 'INVALID_HOURS', message: 'Weekly hours are invalid.', detail: 'Weekly hours are invalid.' } },
          ],
          page: emptyPage,
        },
      });
      return;
    }
    if (url.pathname.endsWith('/submissions/submission-original')) {
      await route.fulfill({ json: original });
      return;
    }
    if (url.pathname.endsWith('/submissions/submission-retry')) {
      await route.fulfill({ json: { id: 'submission-retry', receivedAt: '2026-11-20T13:00:00Z', lineCount: 1, counts: { received: 1, processing: 0, succeeded: 0, failed: 0 } } });
      return;
    }
    await route.fulfill({ json: { items: [], page: emptyPage } });
  });

  await openAsUser(page, false);
  await openBatchesTab(page);
  const drawer = await openBatchDrawer(page);
  const succeeded = drawer.getByRole('article', { name: 'Batch line 1' });
  const pending = drawer.getByRole('article', { name: 'Batch line 2' });
  const failed = drawer.getByRole('article', { name: 'Batch line 3' });
  await expect(succeeded.getByText('Succeeded', { exact: true })).toBeVisible();
  await expect(succeeded.getByText('Request created · Current status: Waiting for presentation')).toBeVisible();
  await expect(succeeded.getByText(/1\.3 hours per week/)).toBeVisible();
  await expect(pending.getByText('Processing', { exact: true })).toBeVisible();
  await expect(failed.getByText('Failed', { exact: true })).toBeVisible();
  await expect(drawer.getByRole('button', { name: /Edit and retry/ })).toHaveCount(1);
  await expect(failed.getByRole('button', { name: 'Edit and retry batch line 3' })).toBeVisible();
  await expect(pending.getByRole('button', { name: /Edit and retry/ })).toHaveCount(0);
  await expect(succeeded.getByRole('button', { name: /Edit and retry/ })).toHaveCount(0);

  await failed.getByRole('button', { name: 'Edit and retry batch line 3' }).click();
  await expect(drawer).toHaveCount(0);
  await expect(page).not.toHaveURL(/batchId=/);
  await expect(page.getByRole('heading', { name: 'New request batch' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Initiative', exact: true })).toHaveValue(initiative.id);
  await expect(page.getByLabel('Category')).toHaveValue('EXECUTION_PROJECT');
  await expect(page.getByLabel('Weekly hours for line 1')).toHaveValue('0.04');
  await page.getByLabel('Weekly hours for line 1').fill('4,5');
  await page.getByRole('button', { name: 'Add request line' }).click();
  await page.getByRole('button', { name: 'Review submission' }).click();
  await page.getByRole('button', { name: 'Send 1 request' }).click();
  await expect(page.getByRole('dialog', { name: 'Request batch', exact: true }).getByText('Request batch received. Lines keep processing if you close this page.')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Batches' })).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/[?&]batchId=submission-retry(&|$)/);

  expect(createdBody).toMatchObject({ initiativeId: initiative.id, category: 'EXECUTION_PROJECT' });
  expect((createdBody?.lines as Array<Record<string, unknown>>)).toHaveLength(1);
  expect((createdBody?.lines as Array<Record<string, unknown>>)[0]).toMatchObject({
    groupId: group.id,
    resourceProfileId: profile.id,
    weeklyHours: 4.5,
    comment: 'Original comment',
  });
  expect(createdHeaders?.['idempotency-key']).not.toBe('');
  expect((createdBody?.lines as Array<Record<string, unknown>>)[0]?.attemptKey).not.toBe('attempt-failed');
  // The corrected attempt names the failed line it retries, so the API closes that line.
  expect((createdBody?.lines as Array<Record<string, unknown>>)[0]?.retryOfLineId).toBe('line-failed');
});

test('recovers a submitted request that later expired and opens its retained audit without retrying it', async ({ page }) => {
  await installSelectionFixtures(page);
  const submission = {
    id: 'submission-expired',
    initiativeId: initiative.id,
    category: 'EXECUTION_PROJECT',
    receivedAt: '2026-10-20T12:00:00Z',
    lineCount: 1,
    counts: { received: 0, processing: 0, succeeded: 1, failed: 0 },
  };
  const requestId = 'request-expired';
  let submissionAttempts = 0;
  await page.route(`${apiRoot}/submissions**`, async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'POST') {
      submissionAttempts += 1;
      await route.fulfill({ status: 202, json: submission });
      return;
    }
    if (url.pathname.endsWith('/submissions')) {
      await route.fulfill({ json: { items: [submission], page: emptyPage } });
      return;
    }
    if (url.pathname.endsWith(`/submissions/${submission.id}/lines`)) {
      await route.fulfill({ json: {
        items: [{
          id: 'line-expired',
          attemptKey: 'attempt-expired',
          submittedConditions: {
            initiativeId: initiative.id,
            category: 'EXECUTION_PROJECT',
            groupId: group.id,
            resourceProfileId: profile.id,
            startDate: dateAfter(2),
            endDate: dateAfter(9),
            weeklyHours: 8,
          },
          status: 'SUCCEEDED',
          requestId,
          receivedAt: submission.receivedAt,
          requestOutcome: {
            status: 'REMOVED',
            action: 'EXPIRED',
            reason: 'Automatically expired after more than 21 days waiting for presentation.',
            removedAt: '2026-11-10T12:00:00Z',
          },
        }],
        page: emptyPage,
      } });
      return;
    }
    if (url.pathname.endsWith(`/submissions/${submission.id}`)) {
      await route.fulfill({ json: submission });
      return;
    }
    await route.fallback();
  });
  await page.route(`${apiRoot}/request-audits/${requestId}`, async (route) => route.fulfill({ json: {
    requestId,
    events: [{
      id: 'audit-expired',
      requestId,
      action: 'EXPIRED',
      requesterSnapshot: { displayName: user.displayName },
      actorSnapshot: { displayName: 'Resource Allocation deadline worker' },
      requestSnapshot: { requestedConditions: { initiativeCode: 'ITDM-9', groupName: group.name, resourceProfileName: profile.name } },
      reason: 'Automatically expired after more than 21 days waiting for presentation.',
      occurredAt: '2026-11-10T12:00:00Z',
      correlationId: '7b944011-f8d1-483a-8a7f-784f996b4b24',
    }],
  } }));

  await openAsUser(page, false);
  await openBatchesTab(page);
  const drawer = await openBatchDrawer(page);
  await expect(drawer.getByText('Request created · Current status: Removed from operation · Presentation deadline expired')).toHaveAttribute('data-request-id', requestId);
  await expect(drawer.getByRole('button', { name: /Edit and retry/ })).toHaveCount(0);
  // A removed request has no drawer of its own any more: only its retained audit is offered.
  await expect(drawer.getByRole('link', { name: /Open request/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open retained audit record' })).toHaveAttribute('href', `/resource-allocation/?page=requests&auditId=${requestId}`);
  expect(submissionAttempts).toBe(0);

  await page.getByRole('link', { name: 'Open retained audit record' }).click();
  await expect(page.getByRole('heading', { name: 'Request audit' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'EXPIRED' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Request audit' }).getByText(/more than 21 days waiting for presentation/)).toBeVisible();
  expect(submissionAttempts).toBe(0);
});

test('retries an unconfirmed envelope after reload with the same durable keys and contents', async ({ page }) => {
  await installSelectionFixtures(page);
  let requestCount = 0;
  const requestBodies: Array<Record<string, unknown>> = [];
  const idempotencyKeys: string[] = [];
  await page.route(`${apiRoot}/submissions**`, async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      requestCount += 1;
      requestBodies.push(request.postDataJSON() as Record<string, unknown>);
      idempotencyKeys.push(request.headers()['idempotency-key'] ?? '');
      if (requestCount === 1) {
        await route.abort('failed');
        return;
      }
      await route.fulfill({
        status: 202,
        headers: { location: '/api/resource-allocation/v1/submissions/submission-recovered' },
        json: { id: 'submission-recovered', receivedAt: '2026-11-20T14:00:00Z', lineCount: 1, counts: { received: 1, processing: 0, succeeded: 0, failed: 0 } },
      });
      return;
    }
    if (new URL(request.url()).pathname.endsWith('/submissions/submission-recovered')) {
      await route.fulfill({ json: { id: 'submission-recovered', receivedAt: '2026-11-20T14:00:00Z', lineCount: 1, counts: { received: 1, processing: 0, succeeded: 0, failed: 0 } } });
      return;
    }
    await route.fulfill({ json: { items: [], page: emptyPage } });
  });

  await openAsUser(page);
  await page.getByRole('combobox', { name: 'Initiative', exact: true }).selectOption(initiative.id);
  await page.getByLabel('Category').selectOption('EXECUTION_PROJECT');
  await page.getByLabel('Group for line 1').selectOption(group.id);
  await page.getByLabel('Resource profile for line 1').selectOption(profile.id);
  await page.getByLabel('Start date for line 1').fill(dateAfter(2));
  await page.getByLabel('End date for line 1').fill(dateAfter(9));
  await page.getByLabel('Weekly hours for line 1').fill('8');
  await page.getByRole('button', { name: 'Add request line' }).click();
  await page.getByRole('button', { name: 'Review submission' }).click();
  await page.getByRole('button', { name: 'Send 1 request' }).click();
  await expect(page.getByText(/receipt could not be confirmed/i)).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Recover unconfirmed submission' })).toBeVisible();
  await page.getByRole('button', { name: 'Recover unconfirmed submission' }).click();

  await expect(page.getByRole('dialog', { name: 'Request batch', exact: true }).getByText('Request batch received. Lines keep processing if you close this page.')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Batches' })).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/[?&]batchId=submission-recovered(&|$)/);
  expect(requestCount).toBe(2);
  expect(idempotencyKeys[1]).toBe(idempotencyKeys[0]);
  expect(requestBodies[1]).toEqual(requestBodies[0]);
});

test('displays the real worker failure reason from problem.message, problem.detail, or problem.title on failed lines', async ({ page }) => {
  await installSelectionFixtures(page);
  const submission = {
    id: 'submission-problems',
    initiativeId: initiative.id,
    category: 'EXECUTION_PROJECT',
    receivedAt: '2026-11-20T12:00:00Z',
    lineCount: 3,
    counts: { received: 0, processing: 0, succeeded: 0, failed: 3 },
  };
  await page.route(`${apiRoot}/submissions**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/submissions')) {
      await route.fulfill({ json: { items: [submission], page: emptyPage } });
      return;
    }
    if (url.pathname.endsWith(`/submissions/${submission.id}/lines`)) {
      await route.fulfill({
        json: {
          items: [
            {
              id: 'line-message',
              attemptKey: 'attempt-message',
              submittedConditions: { groupId: group.id, resourceProfileId: profile.id, startDate: dateAfter(-1), endDate: dateAfter(5), weeklyHours: 12 },
              status: 'FAILED',
              problem: { code: 'INVALID_BUSINESS_DATE', message: 'The request dates must start today or later.' },
            },
            {
              id: 'line-detail',
              attemptKey: 'attempt-detail',
              submittedConditions: { groupId: group.id, resourceProfileId: profile.id, startDate: dateAfter(2), endDate: dateAfter(5), weeklyHours: 0.04 },
              status: 'FAILED',
              problem: { code: 'INVALID_WEEKLY_HOURS', detail: 'Weekly hours must round to at least 0.1.' },
            },
            {
              id: 'line-title',
              attemptKey: 'attempt-title',
              submittedConditions: { groupId: group.id, resourceProfileId: profile.id, startDate: dateAfter(2), endDate: dateAfter(5), weeklyHours: 10 },
              status: 'FAILED',
              problem: { code: 'INELIGIBLE_REFERENCE', title: 'Selected profile is inactive.' },
            },
          ],
          page: emptyPage,
        },
      });
      return;
    }
    if (url.pathname.endsWith(`/submissions/${submission.id}`)) {
      await route.fulfill({ json: submission });
      return;
    }
    await route.fallback();
  });

  await openAsUser(page, false);
  await openBatchesTab(page);
  await openBatchDrawer(page);
  await expect(page.getByText('The request dates must start today or later.')).toBeVisible();
  await expect(page.getByText('Weekly hours must round to at least 0.1.')).toBeVisible();
  await expect(page.getByText('Selected profile is inactive.')).toBeVisible();
  await expect(page.getByText('This request line failed and can be corrected.')).toHaveCount(0);
});

test('splits My requests into Requests and Batches tabs kept in the URL, without refresh buttons or submission wording', async ({ page }) => {
  await installSelectionFixtures(page);
  const batch = {
    id: 'batch-tabs',
    receivedAt: '2026-11-20T12:00:00Z',
    lineCount: 1,
    counts: { received: 0, processing: 0, succeeded: 1, failed: 0 },
  };
  let lineAttempts = 0;
  await page.route(`${apiRoot}/submissions**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/submissions')) {
      await route.fulfill({ json: { items: [batch], page: emptyPage } });
      return;
    }
    if (url.pathname.endsWith(`/submissions/${batch.id}/lines`)) {
      lineAttempts += 1;
      if (lineAttempts === 1) {
        await route.fulfill({ status: 500, contentType: 'application/problem+json', json: { status: 500, code: 'INTERNAL', detail: 'Unavailable.' } });
        return;
      }
      await route.fulfill({
        json: {
          items: [{
            id: 'line-ok',
            attemptKey: 'attempt-ok',
            submittedConditions: { initiativeId: initiative.id, category: 'EXECUTION_PROJECT', attemptKey: 'attempt-ok', groupId: group.id, resourceProfileId: profile.id, startDate: dateAfter(2), endDate: dateAfter(9), weeklyHours: 6 },
            status: 'SUCCEEDED',
            requestId: 'request-ok',
            requestOutcome: { decisionState: 'PENDING_TEAM_DECISION' },
          }],
          page: emptyPage,
        },
      });
      return;
    }
    if (url.pathname.endsWith(`/submissions/${batch.id}`)) {
      await route.fulfill({ json: batch });
      return;
    }
    await route.fallback();
  });

  await openAsUser(page, false);
  const tabs = page.getByRole('tablist', { name: 'My requests views' });
  const requestsTab = tabs.getByRole('tab', { name: 'Requests' });
  const batchesTab = tabs.getByRole('tab', { name: 'Batches' });
  await expect(requestsTab).toHaveAttribute('aria-selected', 'true');
  await expect(batchesTab).toHaveAttribute('aria-selected', 'false');
  await expect(page.getByRole('tabpanel', { name: 'Requests' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Request batch/ })).toHaveCount(0);
  for (const tab of [requestsTab, batchesTab]) {
    const box = (await tab.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
  }

  await requestsTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(batchesTab).toBeFocused();
  await expect(batchesTab).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/[?&]tab=batches(&|$)/);
  const batchesPanel = page.getByRole('tabpanel', { name: 'Batches' });
  await expect(batchesPanel.getByRole('button', { name: /Request batch/ })).toBeVisible();
  // The list stands alone: no batch is picked for you and no lines are stacked below it.
  await expect(batchesPanel.getByRole('article')).toHaveCount(0);
  expect(lineAttempts).toBe(0);
  const drawer = await openBatchDrawer(page);
  await expect(drawer.getByText('Batch lines could not be loaded. The request batch remains saved.')).toBeVisible();
  await drawer.getByRole('button', { name: 'Try again' }).click();
  await expect(drawer.getByRole('article', { name: 'Batch line 1' })).toBeVisible();
  await expect(drawer.getByText('Request created · Current status: Pending team decision')).toBeVisible();
  await expect(page.getByRole('button', { name: /Refresh/ })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/submission/i);

  await page.reload();
  await expect(page.getByRole('tab', { name: 'Batches' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('dialog', { name: 'Request batch', exact: true }).getByRole('article', { name: 'Batch line 1' })).toBeVisible();
  await expect(page.getByRole('tabpanel', { name: 'Requests' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close batch' }).click();
  await expect(page.getByRole('dialog', { name: 'Request batch', exact: true })).toHaveCount(0);
  await expect(page).not.toHaveURL(/batchId=/);
  await expect(batchesPanel.getByRole('button', { name: /Request batch/ })).toBeFocused();

  await page.getByRole('tab', { name: 'Batches' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { name: 'Requests' })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Requests' })).toHaveAttribute('aria-selected', 'true');
  await expect(page).not.toHaveURL(/tab=/);
  await expect(page.getByRole('article', { name: 'Batch line 1' })).toHaveCount(0);
});

test('opens a batch in the drawer, reopens it from the URL, and swaps to a created request with Back', async ({ page }) => {
  await installSelectionFixtures(page);
  const missingBatchId = '6c3e1f9a-7d0b-4bb1-8f43-2f1b4a7e9d10';
  const createdRequestId = 'request-created';
  const batches = [
    { id: 'batch-latest', receivedAt: '2026-11-21T12:00:00Z', lineCount: 3, counts: { received: 1, processing: 0, succeeded: 1, failed: 1 } },
    { id: 'batch-older', receivedAt: '2026-11-19T12:00:00Z', lineCount: 1, counts: { received: 0, processing: 0, succeeded: 1, failed: 0 } },
  ];
  const conditions = { initiativeId: initiative.id, category: 'EXECUTION_PROJECT', groupId: group.id, resourceProfileId: profile.id, startDate: dateAfter(2), endDate: dateAfter(9) };
  await page.route(`${apiRoot}/submissions**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/submissions')) {
      await route.fulfill({ json: { items: batches, page: emptyPage } });
      return;
    }
    if (url.pathname.endsWith('/submissions/batch-latest/lines')) {
      await route.fulfill({ json: {
        items: [
          { id: 'line-created', attemptKey: 'attempt-created', submittedConditions: { ...conditions, weeklyHours: 6 }, status: 'SUCCEEDED', requestId: createdRequestId, requestOutcome: { decisionState: 'APPROVED_WITH_CHANGES', requestedConditions: { weeklyHours: 6 } } },
          { id: 'line-processing', attemptKey: 'attempt-processing', submittedConditions: { ...conditions, weeklyHours: 4 }, status: 'RECEIVED' },
          { id: 'line-failed', attemptKey: 'attempt-failed', submittedConditions: { ...conditions, weeklyHours: 0.04 }, status: 'FAILED', problem: { code: 'INVALID_WEEKLY_HOURS', message: 'Weekly hours must round to at least 0.1.' } },
        ],
        page: emptyPage,
      } });
      return;
    }
    if (url.pathname.endsWith('/submissions/batch-older/lines')) {
      await route.fulfill({ json: { items: [], page: emptyPage } });
      return;
    }
    const batch = batches.find((item) => url.pathname.endsWith(`/submissions/${item.id}`));
    if (batch) {
      await route.fulfill({ json: batch });
      return;
    }
    await route.fulfill({ status: 404, contentType: 'application/problem+json', json: { status: 404, code: 'RESOURCE_NOT_FOUND', detail: 'Submission was not found.' } });
  });
  await page.route(`${apiRoot}/requests/${createdRequestId}`, async (route) => route.fulfill({
    headers: { etag: '"3"' },
    json: {
      id: createdRequestId,
      requesterSnapshot: { personId: user.id, displayName: user.displayName, role: user.role },
      requestedConditions: {
        ...conditions,
        initiativeCode: initiative.code,
        initiativeName: initiative.name,
        groupName: group.name,
        resourceProfileName: profile.name,
        weeklyHours: 6,
      },
      decisionState: 'PENDING_TEAM_DECISION',
      receivedAt: '2026-11-21T12:00:00.000Z',
      stageEnteredAt: '2026-11-21T12:00:00.000Z',
      expirationDueAt: '2026-12-12T12:00:00.000Z',
      version: 3,
    },
  }));
  await page.addInitScript(({ key }) => window.localStorage.setItem(key, 'profile-user'), { key: profileStorageKey });

  // An unknown or inaccessible batch link shows a notice and drops the parameter.
  await page.goto(`/resource-allocation/?page=requests&batchId=${missingBatchId}`);
  await expect(page.getByRole('tab', { name: 'Batches' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('alert')).toContainText('That request batch could not be opened. It no longer exists or you do not have access to it.');
  await expect(page).not.toHaveURL(/batchId=/);
  await expect(page).toHaveURL(/[?&]tab=batches(&|$)/);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const panel = page.getByRole('tabpanel', { name: 'Batches' });
  const rows = panel.getByRole('button', { name: /Request batch/ });
  await expect(rows).toHaveCount(2);
  await expect(panel.getByRole('article')).toHaveCount(0);
  await expect(rows.first()).toHaveAttribute('aria-haspopup', 'dialog');
  for (const row of await rows.all()) {
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }

  const drawer = await openBatchDrawer(page);
  await expect(page).toHaveURL(/[?&]batchId=batch-latest(&|$)/);
  await expect(drawer).toContainText('1 succeeded · 1 failed · 1 processing');
  await expect(page.getByRole('alert').filter({ hasText: 'could not be opened' })).toHaveCount(0);
  const created = drawer.getByRole('article', { name: 'Batch line 1' });
  await expect(created.getByText('Request created · Current status: Approved with changes')).toBeVisible();
  await expect(drawer.getByRole('article', { name: 'Batch line 2' }).getByText('Processing', { exact: true })).toBeVisible();
  await expect(drawer.getByRole('article', { name: 'Batch line 3' }).getByRole('button', { name: 'Edit and retry batch line 3' })).toBeVisible();
  await expect(drawer).not.toContainText(/APPROVED_WITH_CHANGES|RECEIVED/);

  const openRequest = created.getByRole('link', { name: 'Open request from batch line 1' });
  await expect(openRequest).toHaveAttribute('href', `/resource-allocation/?page=requests&tab=batches&batchId=batch-latest&requestId=${createdRequestId}`);
  expect((await openRequest.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await openRequest.click();

  // The same drawer now shows the request, with its live status and a Back button.
  const requestDrawer = page.getByRole('dialog', { name: 'ITDM-9 · Client platform rollout' });
  await expect(requestDrawer).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(requestDrawer.getByText('Waiting for group decision').or(requestDrawer.getByText('Pending team decision')).first()).toBeVisible();
  const back = requestDrawer.getByRole('button', { name: 'Back' });
  await expect(back).toBeFocused();
  expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(page).toHaveURL(new RegExp(`batchId=batch-latest&requestId=${createdRequestId}`));
  await expect(page.getByRole('tab', { name: 'Batches' })).toHaveAttribute('aria-selected', 'true');

  // Reloading keeps the request open over its batch.
  await page.reload();
  await expect(page.getByRole('dialog', { name: 'ITDM-9 · Client platform rollout' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Batches' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('dialog', { name: 'Request batch', exact: true })).toBeVisible();
  await expect(page).not.toHaveURL(/requestId=/);
  await expect(page).toHaveURL(/[?&]batchId=batch-latest(&|$)/);
  await expect(page.getByRole('link', { name: 'Open request from batch line 1' })).toBeFocused();

  // Escape closes the drawer and focus goes back to the batch row that opened it.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).not.toHaveURL(/batchId=/);
  await expect(rows.first()).toBeFocused();

  // Reopening another batch works from the list too.
  await rows.nth(1).click();
  await expect(page).toHaveURL(/[?&]batchId=batch-older(&|$)/);
  await expect(page.getByRole('dialog', { name: 'Request batch', exact: true }).getByText('No batch lines are available yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Close batch' }).click();
  await expect(rows.nth(1)).toBeFocused();
});

test('dismisses a failed batch line after a confirmation stacked over the drawer and keeps Edit and retry', async ({ page }) => {
  await installSelectionFixtures(page);
  const conditions = { initiativeId: initiative.id, category: 'EXECUTION_PROJECT', groupId: group.id, resourceProfileId: profile.id, startDate: dateAfter(2), endDate: dateAfter(9) };
  const lines = [
    { id: 'line-first-failure', attemptKey: 'attempt-1', submittedConditions: { ...conditions, weeklyHours: 0.04 }, status: 'FAILED', version: 2, problem: { code: 'INVALID_WEEKLY_HOURS', message: 'Weekly hours must round to at least 0.1.' } } as Record<string, unknown>,
    { id: 'line-second-failure', attemptKey: 'attempt-2', submittedConditions: { ...conditions, weeklyHours: 40.04 }, status: 'FAILED', version: 2, problem: { code: 'INVALID_WEEKLY_HOURS', message: 'Weekly hours must be 40 or less.' } } as Record<string, unknown>,
    { id: 'line-processing', attemptKey: 'attempt-3', submittedConditions: { ...conditions, weeklyHours: 8 }, status: 'PROCESSING', version: 1 } as Record<string, unknown>,
  ];
  const openFailures = () => lines.filter((line) => line.status === 'FAILED' && !line.closure).length;
  const failingBatch = () => ({ id: 'batch-failing', receivedAt: '2026-11-21T12:00:00Z', lineCount: 3, counts: { received: 0, processing: 1, succeeded: 0, failed: 2 }, openFailures: openFailures() });
  const cleanBatch = { id: 'batch-clean', receivedAt: '2026-11-19T12:00:00Z', lineCount: 1, counts: { received: 0, processing: 0, succeeded: 1, failed: 0 }, openFailures: 0 };
  const patches: Array<{ path: string; ifMatch?: string; contentType?: string; body: unknown }> = [];
  let staleNext = false;
  await page.route(`${apiRoot}/submissions**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'PATCH') {
      patches.push({ path: url.pathname, ifMatch: request.headers()['if-match'], contentType: request.headers()['content-type'], body: request.postDataJSON() });
      const line = lines.find((item) => url.pathname.endsWith(`/submissions/batch-failing/lines/${String(item.id)}`))!;
      if (staleNext) {
        staleNext = false;
        line.version = Number(line.version) + 1;
        await route.fulfill({ status: 412, contentType: 'application/problem+json', json: { status: 412, code: 'PRECONDITION_FAILED', detail: 'The batch line changed.' } });
        return;
      }
      Object.assign(line, { closure: 'dismissed', closedAt: '2026-11-22T10:00:00Z', version: Number(line.version) + 1 });
      await route.fulfill({ headers: { etag: `"${String(line.version)}"` }, json: line });
      return;
    }
    if (url.pathname.endsWith('/submissions')) {
      await route.fulfill({ json: { items: [failingBatch(), cleanBatch], page: emptyPage } });
      return;
    }
    if (url.pathname.endsWith('/submissions/open-failures')) {
      await route.fulfill({ json: { openFailures: openFailures() } });
      return;
    }
    if (url.pathname.endsWith('/submissions/batch-failing/lines')) {
      await route.fulfill({ json: { items: lines, page: emptyPage } });
      return;
    }
    if (url.pathname.endsWith('/submissions/batch-failing')) {
      await route.fulfill({ json: failingBatch() });
      return;
    }
    await route.fulfill({ json: cleanBatch });
  });

  await openAsUser(page, false);
  await openBatchesTab(page);
  const panel = page.getByRole('tabpanel', { name: 'Batches' });
  const rows = panel.getByRole('button', { name: /Request batch/ });
  await expect(rows.first()).toContainText('2 open failures');
  await expect(rows.nth(1)).not.toContainText('open failure');

  const drawer = await openBatchDrawer(page);
  const first = drawer.getByRole('article', { name: 'Batch line 1' });
  const second = drawer.getByRole('article', { name: 'Batch line 2' });
  const processing = drawer.getByRole('article', { name: 'Batch line 3' });
  const dismissFirst = first.getByRole('button', { name: 'Dismiss batch line 1' });
  await expect(first.getByRole('button', { name: 'Edit and retry batch line 1' })).toBeVisible();
  await expect(dismissFirst).toBeVisible();
  await expect(processing.getByRole('button', { name: /Dismiss/ })).toHaveCount(0);
  expect((await dismissFirst.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // Keyboard focus is visible, the confirmation stacks over the drawer, and keeping the line changes nothing.
  await dismissFirst.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(dismissFirst).toBeFocused();
  expect(Number.parseFloat(await dismissFirst.evaluate((button) => getComputedStyle(button).outlineWidth))).toBeGreaterThanOrEqual(2);
  await page.keyboard.press('Enter');
  const confirm = page.getByRole('dialog', { name: 'Dismiss batch line 1?' });
  await expect(confirm).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(2);
  await expect(confirm).toContainText("can't be undone");
  await expect(confirm.getByRole('textbox')).toHaveCount(0);
  for (const button of await confirm.getByRole('button', { name: /Keep line|Dismiss line/ }).all()) {
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await page.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  await expect(drawer).toBeVisible();
  await expect(dismissFirst).toBeFocused();
  await dismissFirst.click();
  await confirm.getByRole('button', { name: 'Keep line' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(drawer).toBeVisible();
  expect(patches).toHaveLength(0);

  // Confirming sends a merge patch with the line version and shows Dismissed while keeping Edit and retry.
  await dismissFirst.click();
  await confirm.getByRole('button', { name: 'Dismiss line' }).click();
  await expect(confirm).toHaveCount(0);
  expect(patches).toEqual([{
    path: '/api/resource-allocation/v1/submissions/batch-failing/lines/line-first-failure',
    ifMatch: '"2"',
    contentType: 'application/merge-patch+json',
    body: { closure: 'dismissed' },
  }]);
  await expect(drawer.getByRole('status').filter({ hasText: 'Batch line 1 was dismissed.' })).toBeVisible();
  await expect(first.getByText('Dismissed', { exact: true })).toBeVisible();
  await expect(first.getByText('Failed', { exact: true })).toBeVisible();
  await expect(first.getByRole('button', { name: /Dismiss/ })).toHaveCount(0);
  await expect(first.getByRole('button', { name: 'Edit and retry batch line 1' })).toBeFocused();
  await expect(second.getByRole('button', { name: 'Dismiss batch line 2' })).toBeVisible();

  // A stale version keeps the confirmation open with an explanation and reloads the line.
  staleNext = true;
  await second.getByRole('button', { name: 'Dismiss batch line 2' }).click();
  const confirmSecond = page.getByRole('dialog', { name: 'Dismiss batch line 2?' });
  await confirmSecond.getByRole('button', { name: 'Dismiss line' }).click();
  await expect(confirmSecond.getByRole('alert')).toContainText('This batch line changed before it could be dismissed.');
  await expect(second.getByText('Dismissed', { exact: true })).toHaveCount(0);
  await confirmSecond.getByRole('button', { name: 'Keep line' }).click();
  await expect(confirmSecond).toHaveCount(0);

  // The batch list counts the remaining open failure after the drawer closes.
  await page.getByRole('button', { name: 'Close batch' }).click();
  await expect(rows.first()).toContainText('1 open failure');
  await expect(rows.first()).not.toContainText('1 open failures');

  // The closed failure keeps readable contrast in the dark theme.
  await page.evaluate(() => sessionStorage.setItem('pmo-hub.theme', 'dark'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const darkDrawer = await openBatchDrawer(page);
  const closed = darkDrawer.getByRole('article', { name: 'Batch line 1' }).locator('.submission-failure-detail--closed');
  await expect(closed.getByText('Dismissed', { exact: true })).toBeVisible();
  const colors = await closed.evaluate((element) => ({ color: getComputedStyle(element).color, background: getComputedStyle(element).backgroundColor }));
  expect(colors.color).not.toBe(colors.background);
});

test('closes a retried line with a link to the batch of the newer attempt, which is the only open failure', async ({ page }) => {
  await installSelectionFixtures(page);
  const conditions = { initiativeId: initiative.id, category: 'EXECUTION_PROJECT', groupId: group.id, resourceProfileId: profile.id, startDate: dateAfter(2), endDate: dateAfter(9) };
  const retryReceivedAt = '2026-11-22T09:30:00Z';
  const origin: Record<string, unknown> = {
    id: 'line-origin', attemptKey: 'attempt-origin', submittedConditions: { ...conditions, attemptKey: 'attempt-origin', weeklyHours: 0.04 },
    status: 'FAILED', version: 3, closure: 'dismissed', closedAt: '2026-11-21T13:00:00Z',
    problem: { code: 'INVALID_WEEKLY_HOURS', message: 'Weekly hours must round to at least 0.1.' },
  };
  let retryLine: Record<string, unknown> | null = null;
  const openFailures = (lines: Array<Record<string, unknown>>) => lines.filter((line) => line.status === 'FAILED' && !line.closure).length;
  const originBatch = () => ({ id: 'batch-origin', receivedAt: '2026-11-21T12:00:00Z', lineCount: 1, counts: { received: 0, processing: 0, succeeded: 0, failed: 1 }, openFailures: openFailures([origin]) });
  const retryBatch = () => ({ id: 'batch-retry', receivedAt: retryReceivedAt, lineCount: 1, counts: { received: 0, processing: 0, succeeded: 0, failed: 1 }, openFailures: openFailures(retryLine ? [retryLine] : []) });
  let createdBody: { lines: Array<Record<string, unknown>> } | undefined;
  await page.route(`${apiRoot}/submissions**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST') {
      createdBody = request.postDataJSON() as { lines: Array<Record<string, unknown>> };
      const sent = createdBody.lines[0];
      // The new attempt is received and fails again; its origin is closed as retried by it.
      retryLine = {
        id: 'line-retry', attemptKey: sent.attemptKey, submittedConditions: { ...conditions, attemptKey: sent.attemptKey, weeklyHours: sent.weeklyHours },
        status: 'FAILED', version: 1, retryOfLineId: 'line-origin',
        problem: { code: 'CAPACITY_UNAVAILABLE', message: 'The resource profile is no longer available.' },
      };
      Object.assign(origin, {
        closure: 'retried', closedAt: retryReceivedAt, version: 4, retriedByLineId: 'line-retry',
        retriedIn: { submissionId: 'batch-retry', receivedAt: retryReceivedAt },
      });
      await route.fulfill({ status: 202, headers: { location: '/api/resource-allocation/v1/submissions/batch-retry' }, json: retryBatch() });
      return;
    }
    if (url.pathname.endsWith('/submissions')) {
      await route.fulfill({ json: { items: retryLine ? [retryBatch(), originBatch()] : [originBatch()], page: emptyPage } });
      return;
    }
    if (url.pathname.endsWith('/submissions/batch-origin/lines')) {
      await route.fulfill({ json: { items: [origin], page: emptyPage } });
      return;
    }
    if (url.pathname.endsWith('/submissions/batch-retry/lines')) {
      await route.fulfill({ json: { items: retryLine ? [retryLine] : [], page: emptyPage } });
      return;
    }
    if (url.pathname.endsWith('/submissions/batch-retry')) {
      await route.fulfill({ json: retryBatch() });
      return;
    }
    await route.fulfill({ json: originBatch() });
  });

  await openAsUser(page, false);
  await openBatchesTab(page);
  const panel = page.getByRole('tabpanel', { name: 'Batches' });
  const rows = panel.getByRole('button', { name: /Request batch/ });
  const drawer = await openBatchDrawer(page);
  const originLine = drawer.getByRole('article', { name: 'Batch line 1' });

  // A dismissed line still offers Edit and retry; the retry carries the origin line.
  await expect(originLine.getByText('Dismissed', { exact: true })).toBeVisible();
  await originLine.getByRole('button', { name: 'Edit and retry batch line 1' }).click();
  await expect(page.getByRole('heading', { name: 'New request batch' })).toBeVisible();
  await page.getByLabel('Weekly hours for line 1').fill('30');
  await page.getByRole('button', { name: 'Add request line' }).click();
  await page.getByRole('button', { name: 'Review submission' }).click();
  await page.getByRole('button', { name: 'Send 1 request' }).click();
  await expect(page).toHaveURL(/[?&]batchId=batch-retry(&|$)/);
  expect(createdBody?.lines).toHaveLength(1);
  expect(createdBody?.lines[0]).toMatchObject({ retryOfLineId: 'line-origin', weeklyHours: 30 });

  // The newer attempt failed too: it is the open failure to act on.
  const newDrawer = page.getByRole('dialog', { name: 'Request batch', exact: true });
  const newLine = newDrawer.getByRole('article', { name: 'Batch line 1' });
  await expect(newLine.getByText('The resource profile is no longer available.')).toBeVisible();
  await expect(newLine.getByRole('button', { name: 'Edit and retry batch line 1' })).toBeVisible();
  await expect(newLine.getByRole('button', { name: 'Dismiss batch line 1' })).toBeVisible();
  const receivedLine = await newDrawer.locator('#batch-drawer-title-description').textContent();
  const retryReceivedLabel = /^Received (.+?) ·/.exec(receivedLine ?? '')?.[1];
  expect(retryReceivedLabel).toBeTruthy();

  // The chain counts once: only the newest attempt is an open failure.
  await page.getByRole('button', { name: 'Close batch' }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('1 open failure');
  await expect(rows.nth(1)).not.toContainText('open failure');

  // The origin shows where it was retried, without actions, and its link swaps the drawer to that batch.
  await rows.nth(1).click();
  await expect(page).toHaveURL(/[?&]batchId=batch-origin(&|$)/);
  const retriedLink = originLine.getByRole('link', { name: `Retried in batch ${retryReceivedLabel}` });
  await expect(retriedLink).toBeVisible();
  await expect(retriedLink).toHaveAttribute('href', /[?&]batchId=batch-retry(&|$)/);
  await expect(originLine.getByText('Failed', { exact: true })).toBeVisible();
  await expect(originLine.getByText('Dismissed', { exact: true })).toHaveCount(0);
  await expect(originLine.getByRole('button')).toHaveCount(0);
  expect((await retriedLink.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await retriedLink.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(retriedLink).toBeFocused();
  expect(Number.parseFloat(await retriedLink.evaluate((link) => getComputedStyle(link).outlineWidth))).toBeGreaterThanOrEqual(2);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/[?&]batchId=batch-retry(&|$)/);
  await expect(newDrawer).toBeVisible();
  await expect(newLine.getByRole('button', { name: 'Edit and retry batch line 1' })).toBeVisible();

  // Reloading the origin batch keeps the link readable in the dark theme.
  await page.evaluate(() => sessionStorage.setItem('pmo-hub.theme', 'dark'));
  await page.goto('/resource-allocation/?page=requests&tab=batches&batchId=batch-origin');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const darkLink = page.getByRole('dialog', { name: 'Request batch', exact: true }).getByRole('link', { name: /^Retried in batch / });
  await expect(darkLink).toBeVisible();
  const colors = await darkLink.evaluate((element) => ({
    color: getComputedStyle(element).color,
    background: getComputedStyle(element.closest('.submission-failure-detail')!).backgroundColor,
  }));
  expect(colors.color).not.toBe(colors.background);
});

test('warns about open failures on the Requests tab, counts them on the Batches tab, and updates after Dismiss', async ({ page }) => {
  await installSelectionFixtures(page);
  const conditions = { initiativeId: initiative.id, category: 'EXECUTION_PROJECT', groupId: group.id, resourceProfileId: profile.id, startDate: dateAfter(2), endDate: dateAfter(9) };
  const lines: Array<Record<string, unknown>> = [
    { id: 'line-open-1', attemptKey: 'attempt-open-1', submittedConditions: { ...conditions, weeklyHours: 0.04 }, status: 'FAILED', version: 2, problem: { code: 'INVALID_WEEKLY_HOURS', message: 'Weekly hours must round to at least 0.1.' } },
    { id: 'line-open-2', attemptKey: 'attempt-open-2', submittedConditions: { ...conditions, weeklyHours: 40.04 }, status: 'FAILED', version: 2, problem: { code: 'INVALID_WEEKLY_HOURS', message: 'Weekly hours must be 40 or less.' } },
    { id: 'line-received', attemptKey: 'attempt-received', submittedConditions: { ...conditions, weeklyHours: 4 }, status: 'RECEIVED', version: 1 },
    { id: 'line-processing', attemptKey: 'attempt-processing', submittedConditions: { ...conditions, weeklyHours: 8 }, status: 'PROCESSING', version: 1 },
  ];
  // The server counts only definitive failures without closure; received and processing lines never count.
  const openFailures = () => lines.filter((line) => line.status === 'FAILED' && !line.closure).length;
  const batch = () => ({ id: 'batch-open', receivedAt: '2026-11-21T12:00:00Z', lineCount: 4, counts: { received: 1, processing: 1, succeeded: 0, failed: 2 }, openFailures: openFailures() });
  let totalRequests = 0;
  await page.route(`${apiRoot}/submissions**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'PATCH') {
      const line = lines.find((item) => url.pathname.endsWith(`/lines/${String(item.id)}`))!;
      Object.assign(line, { closure: 'dismissed', closedAt: '2026-11-22T10:00:00Z', version: Number(line.version) + 1 });
      await route.fulfill({ headers: { etag: `"${String(line.version)}"` }, json: line });
      return;
    }
    if (url.pathname.endsWith('/submissions/open-failures')) {
      totalRequests += 1;
      await route.fulfill({ json: { openFailures: openFailures() } });
      return;
    }
    if (url.pathname.endsWith('/submissions/batch-open/lines')) {
      await route.fulfill({ json: { items: lines, page: emptyPage } });
      return;
    }
    if (url.pathname.endsWith('/submissions/batch-open')) {
      await route.fulfill({ json: batch() });
      return;
    }
    await route.fulfill({ json: { items: [batch()], page: emptyPage } });
  });

  await openAsUser(page, false);
  const requestsPanel = page.getByRole('tabpanel', { name: 'Requests' });
  const notice = requestsPanel.getByRole('status').filter({ hasText: 'need your attention' });
  await expect(notice).toHaveText(/^2 batch lines failed and need your attention\./);
  const batchesTab = page.getByRole('tab', { name: 'Batches, 2 open failures', exact: true });
  await expect(batchesTab).toBeVisible();
  await expect(batchesTab).toHaveAttribute('aria-selected', 'false');
  await expect(batchesTab).toContainText('2');

  // The action is a 44 px target with a visible keyboard focus ring, and opens the Batches tab.
  const review = notice.getByRole('button', { name: 'Review batches' });
  expect((await review.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await review.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(review).toBeFocused();
  expect(Number.parseFloat(await review.evaluate((button) => getComputedStyle(button).outlineWidth))).toBeGreaterThanOrEqual(2);
  await page.keyboard.press('Enter');
  await expect(batchesTab).toHaveAttribute('aria-selected', 'true');
  await expect(batchesTab).toBeFocused();
  await expect(page).toHaveURL(/[?&]tab=batches(&|$)/);
  await expect(page.getByRole('status').filter({ hasText: 'need your attention' })).toHaveCount(0);

  // Dismissing a line lowers the count without a reload; the last one removes the count.
  const drawer = await openBatchDrawer(page);
  const requestsBeforeDismiss = totalRequests;
  await drawer.getByRole('button', { name: 'Dismiss batch line 1' }).click();
  await page.getByRole('dialog', { name: 'Dismiss batch line 1?' }).getByRole('button', { name: 'Dismiss line' }).click();
  await expect(page.getByRole('tab', { name: 'Batches, 1 open failure', exact: true })).toBeVisible();
  expect(totalRequests).toBeGreaterThan(requestsBeforeDismiss);
  await drawer.getByRole('button', { name: 'Dismiss batch line 2' }).click();
  await page.getByRole('dialog', { name: 'Dismiss batch line 2?' }).getByRole('button', { name: 'Dismiss line' }).click();
  await expect(page.getByRole('tab', { name: 'Batches', exact: true })).toBeVisible();
  await expect(page.locator('.request-workspace-tab-count')).toHaveCount(0);

  // Without open failures the Requests tab shows no notice.
  await page.getByRole('button', { name: 'Close batch' }).click();
  await page.getByRole('tab', { name: 'Requests', exact: true }).click();
  await expect(requestsPanel).toBeVisible();
  await expect(page.getByText(/need(s)? your attention/)).toHaveCount(0);
});
