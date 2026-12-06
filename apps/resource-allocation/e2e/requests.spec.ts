import { expect, test, type Page, type Route } from '@playwright/test';

const apiRoot = '**/api/resource-allocation/v1';
const profileStorageKey = 'pmo-hub.local-user-id';
const requestId = 'd1500c9d-76a2-4668-882a-0d32c4de1c61';
const userId = 'profile-requester';
const initiativeId = 'ff5d471a-a57f-4bfd-924e-fb1eeaa8d4f1';
const groupId = '361988f3-fbbf-48ac-9d70-86070f69fc9d';
const profileId = '229ed3e8-cc69-4982-9b2b-e786270bd9f4';
const emptyPage = { nextCursor: null, limit: 100 };

const user = {
  id: 'd9831c13-9062-4244-95ef-5ff76e261fe4',
  localUserId: userId,
  displayName: 'Taylor Requester',
  role: 'ALLOCATION_USER',
  groupId: null,
  coveredGroupIds: [],
};

function record(version = 1, comment = 'Original scope.'): Record<string, unknown> {
  return {
    id: requestId,
    requesterSnapshot: { personId: user.id, displayName: user.displayName, role: user.role },
    requestedConditions: {
      initiativeId,
      initiativeCode: 'ITDM-61',
      initiativeName: 'Resource planning',
      category: 'EXECUTION_PROJECT',
      groupId,
      groupName: 'Platform Engineering',
      resourceProfileId: profileId,
      resourceProfileName: 'API Engineering',
      startDate: '2027-01-05',
      endDate: '2027-01-28',
      weeklyHours: 12,
      comment,
    },
    decisionState: 'WAITING_FOR_PRESENTATION',
    receivedAt: '2026-11-20T12:00:00.000Z',
    stageEnteredAt: '2026-11-20T12:00:00.000Z',
    expirationDueAt: '2026-12-11T12:00:00.000Z',
    version,
  };
}

async function installAccessAndSelections(page: Page, profile = user) {
  await page.route(`${apiRoot}/access`, async (route) => route.fulfill({ json: { person: profile } }));
  await page.route(`${apiRoot}/initiatives**`, async (route) => route.fulfill({
    json: { items: [{ id: initiativeId, code: 'ITDM-61', name: 'Resource planning' }], page: emptyPage },
  }));
  await page.route(`${apiRoot}/groups**`, async (route) => route.fulfill({
    json: { items: [{ id: groupId, name: 'Platform Engineering' }], page: emptyPage },
  }));
  await page.route(`${apiRoot}/resource-profiles**`, async (route) => route.fulfill({
    json: { items: [{ id: profileId, name: 'API Engineering', groupId }], page: emptyPage },
  }));
  await page.route(`${apiRoot}/submissions**`, async (route) => route.fulfill({
    json: { items: [], page: { nextCursor: null, limit: 50 } },
  }));
  await page.route(`${apiRoot}/submissions/open-failures`, async (route) => route.fulfill({ json: { openFailures: 0 } }));
  await page.route(`${apiRoot}/notifications**`, async (route) => route.fulfill({
    json: { items: [], page: { nextCursor: null, limit: 50 } },
  }));
  await page.addInitScript(({ key, value }) => window.localStorage.setItem(key, value), {
    key: profileStorageKey,
    value: profile.localUserId,
  });
}

test('opens a linked request, edits it, confirms withdrawal, and shows its retained audit', async ({ page }) => {
  await installAccessAndSelections(page);
  let currentRequest = record();
  let withdrawn = false;
  let patchHeaders: Record<string, string> | undefined;
  let patchBody: Record<string, unknown> | undefined;
  let withdrawalHeaders: Record<string, string> | undefined;
  let withdrawalBody: Record<string, unknown> | undefined;
  const withdrawalKeys: string[] = [];
  let withdrawalCount = 0;
  const audit = {
    id: '4c519a83-ed1b-4b16-84c3-121643613baf',
    requestId,
    action: 'WITHDRAWN',
    requesterSnapshot: { personId: user.id, displayName: user.displayName, role: user.role },
    actorSnapshot: { personId: user.id, displayName: user.displayName, role: user.role },
    requestSnapshot: { requestedConditions: currentRequest.requestedConditions },
    reason: 'The plan was changed.',
    occurredAt: '2026-11-20T13:00:00.000Z',
    correlationId: '71963598-2fc6-467a-89f5-6c14633e2d9f',
  };
  await page.route(`${apiRoot}/requests**`, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname.endsWith('/requests')) {
      await route.fulfill({ json: { items: withdrawn ? [] : [currentRequest], page: { nextCursor: null, limit: 50 } } });
      return;
    }
    if (request.method() === 'GET' && url.pathname.endsWith(`/requests/${requestId}`)) {
      if (withdrawn) {
        await route.fulfill({ status: 404, contentType: 'application/problem+json', json: { status: 404, code: 'RESOURCE_NOT_FOUND', detail: 'Request was not found.' } });
        return;
      }
      await route.fulfill({ headers: { etag: `"${currentRequest.version}"` }, json: currentRequest });
      return;
    }
    if (request.method() === 'PATCH' && url.pathname.endsWith(`/requests/${requestId}`)) {
      patchHeaders = request.headers();
      patchBody = request.postDataJSON() as Record<string, unknown>;
      currentRequest = {
        ...currentRequest,
        requestedConditions: { ...(currentRequest.requestedConditions as Record<string, unknown>), ...patchBody },
        version: Number(currentRequest.version) + 1,
      };
      await route.fulfill({ headers: { etag: `"${currentRequest.version}"` }, json: currentRequest });
      return;
    }
    if (request.method() === 'POST' && url.pathname.endsWith(`/requests/${requestId}/withdrawals`)) {
      withdrawalCount += 1;
      withdrawalHeaders = request.headers();
      withdrawalKeys.push(withdrawalHeaders['idempotency-key']);
      withdrawalBody = request.postDataJSON() as Record<string, unknown>;
      if (withdrawalCount === 1) {
        // The server committed the first request, but its response was lost.
        withdrawn = true;
        await route.abort('connectionreset');
        return;
      }
      withdrawn = true;
      await route.fulfill({ json: audit });
      return;
    }
    await route.fallback();
  });
  await page.route(`${apiRoot}/request-audits/${requestId}`, async (route) => route.fulfill({ json: { requestId, events: [audit] } }));

  await page.goto(`/resource-allocation/?requestId=${requestId}`);
  await expect(page.getByRole('heading', { name: 'My requests' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'ITDM-61' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`requestId=${requestId}`));
  await page.getByRole('button', { name: 'Close detail' }).click();
  await expect(page).not.toHaveURL(/requestId=/);
  await page.getByRole('button', { name: /ITDM-61 · Resource planning/ }).click();
  await expect(page).toHaveURL(new RegExp(`requestId=${requestId}`));
  const detail = page.getByRole('dialog', { name: 'ITDM-61' });
  await expect(detail.getByRole('region', { name: 'Requested conditions' })).toContainText('Original scope.');
  const editButton = detail.getByRole('button', { name: 'Edit request' });
  await editButton.click();
  const editDialog = page.getByRole('dialog', { name: 'Edit request' });
  await expect(editDialog.getByLabel(/Resource profile/)).toHaveValue(profileId);

  const comment = editDialog.getByRole('textbox', { name: /Comment \(optional\)/ });
  await expect(comment).toBeEnabled();
  await expect(comment).toHaveValue('Original scope.');
  await comment.fill('Updated scope before withdrawal.');
  await editDialog.getByRole('button', { name: 'Save request changes' }).click();
  await expect(page.getByText(/original request date and expiry date were preserved/i)).toBeVisible();
  await expect(editDialog).toHaveCount(0);
  await expect(editButton).toBeFocused();
  expect(patchHeaders?.['if-match']).toBe('"1"');
  expect(patchHeaders?.['content-type']).toContain('application/merge-patch+json');
  expect(patchBody).toEqual({ comment: 'Updated scope before withdrawal.' });

  await page.getByRole('button', { name: 'Withdraw request' }).click();
  const dialog = page.getByRole('dialog', { name: 'Withdraw this request?' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('operational lists');
  await dialog.getByLabel('Reason for withdrawal').fill('The plan was changed.');
  await dialog.getByRole('button', { name: 'Confirm withdrawal' }).click();
  await expect(dialog.getByRole('alert')).toContainText('could not be reached');
  await expect(dialog.getByLabel('Reason for withdrawal')).toHaveValue('The plan was changed.');
  await dialog.getByRole('button', { name: 'Confirm withdrawal' }).click();

  await expect(page.getByRole('heading', { name: 'Request audit' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'ITDM-61' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Request audit' })).toBeFocused();
  await expect(page.locator('.request-audit-event')).toContainText('The plan was changed.');
  await expect(page.getByRole('heading', { name: 'My requests' })).toBeVisible();
  await expect(page.getByText('No operational requests match these filters.')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`auditId=${requestId}`));
  expect(withdrawalHeaders?.['if-match']).toBe('"2"');
  expect(withdrawalHeaders?.['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/i);
  expect(withdrawalKeys).toHaveLength(2);
  expect(withdrawalKeys[1]).toBe(withdrawalKeys[0]);
  expect(withdrawalBody).toEqual({ reason: 'The plan was changed.' });
});

test('opens request detail in a drawer over the list and returns focus to the originating row', async ({ page }) => {
  await installAccessAndSelections(page);
  const missingId = '0f0e8a4e-5d0c-4c1e-9d43-1b1f0c3f7e11';
  await page.route(`${apiRoot}/requests**`, async (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/requests')) {
      await route.fulfill({ json: { items: [record()], page: { nextCursor: null, limit: 50 } } });
      return;
    }
    if (url.pathname.endsWith(`/requests/${requestId}`)) {
      await route.fulfill({ headers: { etag: '"1"' }, json: record() });
      return;
    }
    await route.fulfill({ status: 404, contentType: 'application/problem+json', json: { status: 404, code: 'RESOURCE_NOT_FOUND' } });
  });

  // An unknown or inaccessible request link shows a notice and drops the parameter; a request link wins over tab=batches.
  await page.goto(`/resource-allocation/?page=requests&tab=batches&requestId=${missingId}`);
  await expect(page.getByRole('tab', { name: 'Requests' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('alert')).toContainText('That request could not be opened. It no longer exists or you do not have access to it.');
  await expect(page).not.toHaveURL(/requestId=/);
  await expect(page).not.toHaveURL(/tab=batches/);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const row = page.getByRole('button', { name: /ITDM-61 · Resource planning/ });
  const list = page.locator('.request-list');
  const widthBefore = await list.evaluate((element) => element.getBoundingClientRect().width);
  const drawer = page.getByRole('dialog', { name: 'ITDM-61' });

  // Close button
  await row.click();
  await expect(drawer).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await list.evaluate((element) => element.getBoundingClientRect().width)).toBe(widthBefore);
  await drawer.getByRole('button', { name: 'Close detail' }).click();
  await expect(drawer).toHaveCount(0);
  await expect(row).toBeFocused();
  await expect(page).not.toHaveURL(/requestId=/);

  // Escape
  await row.click();
  await expect(drawer).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(row).toBeFocused();

  // Click outside the drawer, on the dimmed list
  await row.click();
  await expect(drawer).toBeVisible();
  const box = await drawer.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.click(Math.max(10, box!.x - 200), box!.y + 300);
  await expect(drawer).toHaveCount(0);
  await expect(row).toBeFocused();

  // An operation opens its modal over the drawer; Escape closes only the modal and focus returns into the drawer.
  await row.click();
  const withdraw = drawer.getByRole('button', { name: 'Withdraw request' });
  await withdraw.click();
  const withdrawDialog = page.getByRole('dialog', { name: 'Withdraw this request?' });
  await expect(withdrawDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(withdrawDialog).toHaveCount(0);
  await expect(drawer).toBeVisible();
  await expect(withdraw).toBeFocused();
  await withdraw.click();
  await withdrawDialog.getByRole('button', { name: 'Keep request' }).click();
  await expect(withdrawDialog).toHaveCount(0);
  await expect(withdraw).toBeFocused();

  // A reload keeps the drawer open from the URL.
  await expect(page).toHaveURL(new RegExp(`requestId=${requestId}`));
  await page.reload();
  await expect(drawer).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(row).toBeFocused();
});

test('shows requested conditions, corrected approval conditions, and the resulting allocation in request detail', async ({ page }) => {
  await installAccessAndSelections(page);
  const approvedRequest = {
    ...record(),
    decisionState: 'APPROVED',
    approvedConditions: {
      personId: 'person-resource',
      personName: 'Alex Resource',
      resourceProfileId: 'profile-corrected',
      resourceProfileName: 'Platform Integration',
      groupId,
      groupName: 'Platform Engineering',
      initiativeId,
      initiativeCode: 'ITDM-61',
      initiativeName: 'Resource planning',
      startDate: '2027-01-05',
      endDate: '2027-01-28',
      weeklyHours: 12,
      explanation: 'The corrected profile best matches the work.',
    },
    allocation: {
      id: 'allocation-1',
      person: { personId: 'person-resource', displayName: 'Alex Resource' },
      group: { id: groupId, name: 'Platform Engineering' },
      initiative: { id: initiativeId, code: 'ITDM-61', name: 'Resource planning' },
      resourceProfile: { id: 'profile-corrected', name: 'Platform Integration' },
      startDate: '2027-01-05',
      endDate: '2027-01-28',
      weeklyHours: 12,
      state: 'NOT_STARTED',
      approvedAt: '2026-11-21T12:00:00.000Z',
      version: 1,
    },
  };
  await page.route(`${apiRoot}/requests**`, async (route: Route) => {
    const url = new URL(route.request().url());
    await route.fulfill({
      headers: { etag: '"2"' },
      json: url.pathname.endsWith(`/requests/${requestId}`)
        ? approvedRequest
        : { items: [approvedRequest], page: emptyPage },
    });
  });

  await page.goto(`/resource-allocation/?requestId=${requestId}`);
  const detail = page.getByRole('dialog', { name: 'ITDM-61' });
  await expect(detail.getByRole('region', { name: 'Requested conditions' }).getByText('API Engineering')).toBeVisible();
  const approved = detail.getByRole('region', { name: 'Approved conditions' });
  await expect(approved.getByText('Platform Integration')).toBeVisible();
  await expect(approved.getByText('Alex Resource')).toBeVisible();
  await expect(approved.getByText('The corrected profile best matches the work.')).toBeVisible();
  const allocation = detail.getByRole('region', { name: 'Approved allocation' });
  await expect(allocation.getByText('Alex Resource')).toBeVisible();
  await expect(allocation.getByText('Jan 5, 2027 – Jan 28, 2027')).toBeVisible();
  await expect(allocation.getByText('12 hours per week')).toBeVisible();
});

test('shows a pending proposal and accepts it only through the versioned acceptance action', async ({ page }) => {
  await installAccessAndSelections(page);
  const proposal = {
    ...record(),
    decisionState: 'APPROVED_WITH_CHANGES',
    availableActions: ['ACCEPT'],
    dueAt: '2026-11-24T15:00:00.000Z',
    confirmationSource: null,
    approvedConditions: {
      personId: 'person-resource',
      personName: 'Alex Resource',
      resourceProfileId: profileId,
      resourceProfileName: 'API Engineering',
      groupId,
      groupName: 'Platform Engineering',
      initiativeId,
      initiativeCode: 'ITDM-61',
      initiativeName: 'Resource planning',
      startDate: '2027-01-12',
      endDate: '2027-02-04',
      weeklyHours: 18,
      explanation: 'The team can start later and provide additional weekly capacity.',
    },
    allocation: null,
  };
  const accepted = {
    ...proposal,
    decisionState: 'APPROVED',
    availableActions: [],
    confirmationSource: 'REQUESTER_ACCEPTANCE',
    version: 2,
    allocation: {
      id: 'allocation-1',
      person: { personId: 'person-resource', displayName: 'Alex Resource' },
      group: { id: groupId, name: 'Platform Engineering' },
      initiative: { id: initiativeId, code: 'ITDM-61', name: 'Resource planning' },
      resourceProfile: { id: profileId, name: 'API Engineering' },
      startDate: '2027-01-12',
      endDate: '2027-02-04',
      weeklyHours: 18,
      state: 'NOT_STARTED',
      approvedAt: '2026-11-21T12:00:00.000Z',
      version: 1,
    },
  };
  let currentRequest: Record<string, unknown> = proposal;
  const acceptanceBodies: Array<Record<string, unknown>> = [];
  const acceptanceHeaders: Array<Record<string, string>> = [];
  let acceptanceCount = 0;
  await page.route(`${apiRoot}/requests**`, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname.endsWith('/requests')) {
      await route.fulfill({ json: { items: [currentRequest], page: emptyPage } });
      return;
    }
    if (request.method() === 'GET' && url.pathname.endsWith(`/requests/${requestId}`)) {
      await route.fulfill({ headers: { etag: `"${String(currentRequest.version)}"` }, json: currentRequest });
      return;
    }
    if (request.method() === 'POST' && url.pathname.endsWith(`/requests/${requestId}/acceptances`)) {
      acceptanceCount += 1;
      acceptanceBodies.push(request.postDataJSON() as Record<string, unknown>);
      acceptanceHeaders.push(request.headers());
      if (acceptanceCount === 1) {
        // The server commits the acceptance, but the response is lost.
        currentRequest = accepted;
        await route.abort('connectionreset');
        return;
      }
      await route.fulfill({ headers: { etag: '"2"' }, json: currentRequest });
      return;
    }
    await route.fallback();
  });

  await page.goto(`/resource-allocation/?requestId=${requestId}`);
  const detail = page.getByRole('dialog', { name: 'ITDM-61' });
  await expect(detail.getByRole('region', { name: 'Requested conditions' })).toContainText('Jan 5, 2027 – Jan 28, 2027');
  const proposed = detail.getByRole('region', { name: 'Proposed conditions' });
  await expect(proposed).toContainText('Jan 12, 2027 – Feb 4, 2027');
  await expect(proposed).toContainText('18 hours per week');
  await expect(proposed).toContainText('The team can start later and provide additional weekly capacity.');
  await expect(detail.getByText('Response deadline')).toBeVisible();
  await expect(detail.getByRole('region', { name: 'Approved allocation' })).toHaveCount(0);

  const acceptButton = detail.getByRole('button', { name: 'Accept proposed conditions' });
  await expect(acceptButton).toBeEnabled();
  await acceptButton.click();
  await expect(detail.getByRole('alert')).toContainText('could not be reached');
  await expect(acceptButton).toBeEnabled();
  await acceptButton.click();

  await expect(page.getByText('You accepted the proposed conditions.')).toBeVisible();
  await expect(detail.getByText('Accepted by requester')).toBeVisible();
  await expect(detail.getByRole('region', { name: 'Approved allocation' })).toBeVisible();
  expect(acceptanceBodies).toEqual([{}, {}]);
  expect(acceptanceHeaders[0]['if-match']).toBe('"1"');
  expect(acceptanceHeaders[0]['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/i);
  expect(acceptanceHeaders[1]['if-match']).toBe('"1"');
  expect(acceptanceHeaders[1]['idempotency-key']).toBe(acceptanceHeaders[0]['idempotency-key']);
  expect(acceptanceHeaders[0]['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/i);
});

test('does not offer acceptance when the API has closed the window', async ({ page }) => {
  await installAccessAndSelections(page);
  const pendingWithoutAcceptance = {
    ...record(),
    decisionState: 'APPROVED_WITH_CHANGES',
    availableActions: [],
    dueAt: '2026-11-20T15:00:00.000Z',
    approvedConditions: {
      personId: 'person-resource',
      personName: 'Alex Resource',
      resourceProfileId: profileId,
      resourceProfileName: 'API Engineering',
      groupId,
      groupName: 'Platform Engineering',
      initiativeId,
      initiativeCode: 'ITDM-61',
      initiativeName: 'Resource planning',
      startDate: '2027-01-05',
      endDate: '2027-01-28',
      weeklyHours: 12,
      explanation: 'The approved conditions changed.',
    },
    allocation: null,
  };
  await page.route(`${apiRoot}/requests**`, async (route: Route) => {
    const url = new URL(route.request().url());
    await route.fulfill({
      json: url.pathname.endsWith(`/requests/${requestId}`)
        ? pendingWithoutAcceptance
        : { items: [pendingWithoutAcceptance], page: emptyPage },
    });
  });

  await page.goto(`/resource-allocation/?requestId=${requestId}`);
  const detail = page.getByRole('dialog', { name: 'ITDM-61' });
  await expect(detail.getByRole('button', { name: 'Accept proposed conditions' })).toHaveCount(0);
  await expect(detail.getByText(/acceptance is unavailable/i)).toBeVisible();
  await expect(detail).toContainText('The system confirms eligible proposals automatically when the 72-hour response deadline is reached.');
});

test('reports automatic confirmation when the acceptance reaches the deadline', async ({ page }) => {
  await installAccessAndSelections(page);
  const proposal = {
    ...record(),
    decisionState: 'APPROVED_WITH_CHANGES',
    availableActions: ['ACCEPT'],
    dueAt: '2026-11-24T15:00:00.000Z',
    confirmationSource: null,
    approvedConditions: {
      personId: 'person-resource',
      personName: 'Alex Resource',
      resourceProfileId: profileId,
      resourceProfileName: 'API Engineering',
      groupId,
      groupName: 'Platform Engineering',
      initiativeId,
      initiativeCode: 'ITDM-61',
      initiativeName: 'Resource planning',
      startDate: '2027-01-12',
      endDate: '2027-02-04',
      weeklyHours: 18,
      explanation: 'The approved conditions changed.',
    },
    allocation: null,
  };
  const automaticConfirmation = {
    ...proposal,
    decisionState: 'APPROVED',
    availableActions: [],
    confirmationSource: 'SYSTEM_DEADLINE',
    version: 2,
    allocation: {
      id: 'allocation-1',
      person: { personId: 'person-resource', displayName: 'Alex Resource' },
      group: { id: groupId, name: 'Platform Engineering' },
      initiative: { id: initiativeId, code: 'ITDM-61', name: 'Resource planning' },
      resourceProfile: { id: profileId, name: 'API Engineering' },
      startDate: '2027-01-12',
      endDate: '2027-02-04',
      weeklyHours: 18,
      state: 'NOT_STARTED',
      approvedAt: '2026-11-24T15:00:00.000Z',
      version: 1,
    },
  };
  let currentRequest: Record<string, unknown> = proposal;
  await page.route(`${apiRoot}/requests**`, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname.endsWith('/requests')) {
      await route.fulfill({ json: { items: [currentRequest], page: emptyPage } });
      return;
    }
    if (request.method() === 'GET' && url.pathname.endsWith(`/requests/${requestId}`)) {
      await route.fulfill({ headers: { etag: `"${String(currentRequest.version)}"` }, json: currentRequest });
      return;
    }
    if (request.method() === 'POST' && url.pathname.endsWith(`/requests/${requestId}/acceptances`)) {
      currentRequest = automaticConfirmation;
      await route.fulfill({ json: {
        id: requestId,
        decisionState: 'APPROVED',
        version: 2,
        confirmationSource: 'SYSTEM_DEADLINE',
      } });
      return;
    }
    await route.fallback();
  });

  await page.goto(`/resource-allocation/?requestId=${requestId}`);
  const detail = page.getByRole('dialog', { name: 'ITDM-61' });
  await detail.getByRole('button', { name: 'Accept proposed conditions' }).click();

  await expect(page.getByText('The proposal was automatically confirmed when the 72-hour response deadline was reached.')).toBeVisible();
  await expect(page.getByText('You accepted the proposed conditions.')).toHaveCount(0);
  await expect(detail.getByText('Automatically confirmed at deadline')).toBeVisible();
});

test('explains that a proposal in revalidation cannot be accepted', async ({ page }) => {
  await installAccessAndSelections(page);
  const revalidation = {
    ...record(),
    decisionState: 'REQUIRES_REVALIDATION',
    availableActions: [],
    dueAt: null,
    approvedConditions: {
      personId: 'person-resource',
      personName: 'Alex Resource',
      resourceProfileId: profileId,
      resourceProfileName: 'API Engineering',
      groupId,
      groupName: 'Platform Engineering',
      initiativeId,
      initiativeCode: 'ITDM-61',
      initiativeName: 'Resource planning',
      startDate: '2027-01-05',
      endDate: '2027-01-28',
      weeklyHours: 12,
      explanation: 'The originally selected person is no longer eligible.',
    },
    allocation: null,
  };
  await page.route(`${apiRoot}/requests**`, async (route: Route) => {
    const url = new URL(route.request().url());
    await route.fulfill({
      json: url.pathname.endsWith(`/requests/${requestId}`)
        ? revalidation
        : { items: [revalidation], page: emptyPage },
    });
  });

  await page.goto(`/resource-allocation/?requestId=${requestId}`);
  const detail = page.getByRole('dialog', { name: 'ITDM-61' });
  await expect(detail.getByRole('button', { name: 'Accept proposed conditions' })).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Cancel request' })).toHaveCount(0);
  await expect(detail.getByRole('heading', { name: 'Requires revalidation' })).toBeVisible();
  await expect(detail).toContainText('The previous proposal cannot be accepted.');
});

test('lets a requester cancel revalidation with a reason and sends the current version', async ({ page }) => {
  await installAccessAndSelections(page);
  let currentRequest = {
    ...record(4),
    decisionState: 'REQUIRES_REVALIDATION',
    dueAt: null,
    availableActions: ['CANCEL'],
    revalidation: {
      originState: 'PENDING_TEAM_DECISION',
      impediments: ['PROFILE_INACTIVE'],
      nextResponsible: [{ personId: 'manager-id', displayName: 'Morgan Manager', role: 'ALLOCATION_MANAGER' }],
    },
    approvedConditions: {
      personId: 'inactive-person',
      personName: 'Alex Resource',
      resourceProfileId: profileId,
      resourceProfileName: 'API Engineering',
      groupId,
      groupName: 'Platform Engineering',
      initiativeId,
      initiativeCode: 'ITDM-61',
      initiativeName: 'Resource planning',
      startDate: '2027-01-05',
      endDate: '2027-01-28',
      weeklyHours: 12,
      explanation: 'The previous proposal needs a current resource profile.',
    },
  };
  let cancellation: { body: Record<string, string>; headers: Record<string, string> } | null = null;
  await page.route(`${apiRoot}/requests**`, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname.endsWith('/history')) {
      await route.fulfill({ json: { items: [], page: emptyPage } });
      return;
    }
    if (request.method() === 'GET' && url.pathname.endsWith('/requests')) {
      await route.fulfill({ json: { items: [currentRequest], page: emptyPage } });
      return;
    }
    if (request.method() === 'GET' && url.pathname.endsWith(`/requests/${requestId}`)) {
      await route.fulfill({ headers: { etag: `"${currentRequest.version}"` }, json: currentRequest });
      return;
    }
    if (request.method() === 'POST' && url.pathname.endsWith(`/requests/${requestId}/cancellations`)) {
      cancellation = {
        body: request.postDataJSON() as Record<string, string>,
        headers: request.headers(),
      };
      currentRequest = { ...currentRequest, decisionState: 'CANCELLED', version: 5, availableActions: [] };
      await route.fulfill({ headers: { etag: '"5"' }, json: currentRequest });
      return;
    }
    await route.fulfill({ status: 404, contentType: 'application/problem+json', json: { status: 404, code: 'RESOURCE_NOT_FOUND' } });
  });

  await page.goto(`/resource-allocation/?requestId=${requestId}`);
  const detail = page.getByRole('dialog', { name: 'ITDM-61' });
  await expect(detail.getByRole('heading', { name: 'Requires revalidation' })).toBeVisible();
  await expect(detail.getByText('Origin: Pending group decision')).toBeVisible();
  await expect(detail.getByText('The requested resource profile is inactive.')).toBeVisible();
  await expect(detail.getByText('Next responsible: Morgan Manager (MANAGER)')).toBeVisible();
  await expect(detail.getByRole('heading', { name: 'Previous proposal' })).toBeVisible();
  await expect(detail.getByText('The previous proposal needs a current resource profile.')).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Accept proposed conditions' })).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Cancel request' })).toBeVisible();
  await expect(detail.getByText(/Revalidation does not expire automatically/)).toBeVisible();
  await detail.getByRole('button', { name: 'Cancel request' }).click();
  await detail.getByLabel('Reason for cancellation').fill('The initiative is no longer active.');
  await detail.getByRole('button', { name: 'Confirm cancellation' }).click();

  await expect(detail).toContainText('Cancelled');
  expect(cancellation?.body).toEqual({ reason: 'The initiative is no longer active.' });
  expect(cancellation?.headers['if-match']).toBe('"4"');
  expect(cancellation?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/i);
});

test('preserves edited text after temporary and version-conflict failures until the user reloads', async ({ page }) => {
  await installAccessAndSelections(page);
  let currentRequest = record();
  let patchCount = 0;
  await page.route(`${apiRoot}/requests**`, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname.endsWith('/requests')) {
      await route.fulfill({ json: { items: [currentRequest], page: { nextCursor: null, limit: 50 } } });
      return;
    }
    if (request.method() === 'GET' && url.pathname.endsWith(`/requests/${requestId}`)) {
      await route.fulfill({ headers: { etag: `"${currentRequest.version}"` }, json: currentRequest });
      return;
    }
    if (request.method() === 'PATCH' && url.pathname.endsWith(`/requests/${requestId}`)) {
      patchCount += 1;
      if (patchCount === 1) {
        await route.fulfill({ status: 503, contentType: 'application/problem+json', json: { status: 503, code: 'DEPENDENCY_UNAVAILABLE', detail: 'The database is temporarily unavailable.' } });
        return;
      }
      currentRequest = record(2, 'A newer saved scope.');
      await route.fulfill({ status: 412, contentType: 'application/problem+json', json: { status: 412, code: 'PRECONDITION_FAILED', detail: 'The request changed.' } });
      return;
    }
    await route.fallback();
  });

  await page.goto(`/resource-allocation/?requestId=${requestId}`);
  const detail = page.getByRole('dialog', { name: 'ITDM-61' });
  await expect(detail).toBeVisible();
  await detail.getByRole('button', { name: 'Edit request' }).click();
  await expect(detail.getByLabel(/Resource profile/)).toHaveValue(profileId);
  const comment = page.getByRole('textbox', { name: /Comment \(optional\)/ });
  await expect(comment).toBeEnabled();
  await comment.fill('Unsaved text must stay visible.');
  await page.getByRole('button', { name: 'Save request changes' }).click();
  await expect(detail.getByRole('alert')).toContainText('The database is temporarily unavailable.');
  await expect(comment).toHaveValue('Unsaved text must stay visible.');

  await page.getByRole('button', { name: 'Save request changes' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'This request changed while' })).toContainText('Your text is preserved');
  await expect(page.getByText('A newer version is available.')).toBeVisible();
  await expect(comment).toHaveValue('Unsaved text must stay visible.');
  await page.getByRole('button', { name: 'Load current request' }).click();
  await expect(comment).toHaveValue('A newer saved scope.');
  expect(patchCount).toBe(2);
});

test('lets leadership switch to visible requests and consult denied or changed decisions without requester actions', async ({ page }) => {
  const supervisor = {
    ...user,
    id: '987ad5bc-1c84-4fb7-a39c-7ee24189b197',
    localUserId: 'profile-supervisor',
    role: 'ALLOCATION_SUPERVISOR',
    coveredGroupIds: [groupId],
  };
  await installAccessAndSelections(page, supervisor);
  const owner = { personId: '51d06fed-25a0-4d31-9c9f-892f530e8bdc', displayName: 'Morgan Owner', role: 'ALLOCATION_USER' };
  const deniedId = 'a03d478f-144d-4a4d-9799-4041e27823ad';
  const changedId = 'd02b47b0-60b8-472a-9c14-cde7ec5c7c01';
  const observed = [
    { ...record(), id: deniedId, requesterSnapshot: owner, decisionState: 'DENIED', availableActions: [] },
    {
      ...record(), id: changedId, requesterSnapshot: owner, decisionState: 'APPROVED_WITH_CHANGES', availableActions: [],
      dueAt: '2026-11-25T12:00:00.000Z',
      approvedConditions: {
        personId: '4cc62240-f5fa-4b60-a973-caa7910612b6', personName: 'Jordan Resource',
        resourceProfileId: profileId, resourceProfileName: 'API Engineering', groupId, groupName: 'Platform Engineering',
        initiativeId, initiativeCode: 'ITDM-61', initiativeName: 'Resource planning', startDate: '2027-01-06',
        endDate: '2027-01-29', weeklyHours: 10, explanation: 'The start date was moved.',
      },
    },
  ];
  const histories = new Map([
    [deniedId, { action: 'DENIED', reason: 'The requested capacity is unavailable.' }],
    [changedId, { action: 'APPROVED_WITH_CHANGES', reason: 'The start date was moved.' }],
  ]);
  await page.route(`${apiRoot}/requests**`, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const historyId = url.pathname.match(/\/requests\/([^/]+)\/history$/)?.[1];
    const detailId = url.pathname.match(/\/requests\/([^/]+)$/)?.[1];
    if (request.method() === 'GET' && historyId) {
      const event = histories.get(historyId);
      await route.fulfill({ json: {
        items: [{ id: `event-${historyId}`, action: event?.action ?? 'SUBMITTED', actorSnapshot: { displayName: 'Casey Lead' }, before: {}, after: {}, reason: event?.reason ?? null, occurredAt: '2026-11-21T12:00:00.000Z', correlationId: 'ed190827-3ba4-415f-960f-4581c9d8f2d1' }],
        page: { nextCursor: null, limit: 50 }, latestDenial: null, latestResponse: null,
      } });
      return;
    }
    if (request.method() === 'GET' && detailId && observed.some((item) => item.id === detailId)) {
      await route.fulfill({ json: observed.find((item) => item.id === detailId) });
      return;
    }
    if (request.method() === 'GET' && url.pathname.endsWith('/requests')) {
      await route.fulfill({ json: { items: url.searchParams.get('scope') === 'visible' ? observed : [], page: { nextCursor: null, limit: 50 } } });
      return;
    }
    await route.fallback();
  });

  await page.goto('/resource-allocation/');
  await expect(page.getByRole('heading', { name: 'My requests' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Request view' })).toHaveCount(0);
  const scopeSwitch = page.getByRole('group', { name: 'Request scope' });
  const mineOption = scopeSwitch.getByRole('button', { name: 'My requests' });
  const visibleOption = scopeSwitch.getByRole('button', { name: 'Requests in my scope' });
  await expect(mineOption).toHaveAttribute('aria-pressed', 'true');
  await expect(visibleOption).toHaveAttribute('aria-pressed', 'false');
  expect((await visibleOption.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await visibleOption.click();
  await expect(page.getByRole('heading', { name: 'Requests in my scope' })).toBeVisible();
  await expect(visibleOption).toHaveAttribute('aria-pressed', 'true');
  await expect(mineOption).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: /ITDM-61.*Denied/s }).click();
  const deniedDetail = page.getByRole('dialog', { name: 'ITDM-61' });
  await expect(deniedDetail.getByText('Consultation only.')).toBeVisible();
  await expect(deniedDetail.getByText('The requested capacity is unavailable.')).toBeVisible();
  await expect(deniedDetail.getByRole('button', { name: /Contest denial|Cancel request|Save request changes|Withdraw request/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close detail' }).click();
  await page.getByRole('button', { name: /ITDM-61.*Approved with changes/s }).click();
  const changedDetail = page.getByRole('dialog', { name: 'ITDM-61' });
  await expect(changedDetail.getByText('Consultation only.')).toBeVisible();
  await expect(changedDetail).toContainText('The start date was moved.');
  await expect(changedDetail.getByRole('button', { name: /Accept proposed conditions|Contest proposed changes|Cancel request|Save request changes|Withdraw request/ })).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`requestId=${changedId}`));

  // The detail drawer is modal, so it closes before the scope can change.
  await page.keyboard.press('Escape');
  await expect(changedDetail).toHaveCount(0);
  await expect(page).not.toHaveURL(/requestId=/);
  await mineOption.click();
  await expect(page.getByRole('heading', { name: 'My requests' })).toBeVisible();
  await expect(mineOption).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /ITDM-61/ })).toHaveCount(0);

  // The scope switch belongs to the Requests tab only.
  await page.getByRole('tab', { name: /Batches/ }).click();
  await expect(scopeSwitch).toHaveCount(0);
  await page.getByRole('tab', { name: 'Requests' }).click();
  await expect(scopeSwitch).toBeVisible();
});

test('keeps filters collapsed by default, counts active filters, and offers no scope switch to requesters', async ({ page }) => {
  await installAccessAndSelections(page);
  const requestQueries: URLSearchParams[] = [];
  await page.route(`${apiRoot}/requests**`, async (route: Route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'GET' && url.pathname.endsWith('/requests')) {
      requestQueries.push(url.searchParams);
      await route.fulfill({ json: { items: [record()], page: { nextCursor: null, limit: 50 } } });
      return;
    }
    await route.fallback();
  });

  await page.goto('/resource-allocation/?page=requests');
  await expect(page.getByRole('heading', { name: 'My requests' })).toBeVisible();
  await expect(page.getByRole('button', { name: /ITDM-61/ })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Request scope' })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Request view' })).toHaveCount(0);

  const filtersButton = page.getByRole('button', { name: /^Filters/ });
  await expect(filtersButton).toHaveAccessibleName('Filters');
  await expect(filtersButton).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByLabel('Decision')).toBeHidden();
  expect((await filtersButton.boundingBox())?.height).toBeGreaterThanOrEqual(44);

  await filtersButton.click();
  await expect(filtersButton).toHaveAttribute('aria-expanded', 'true');
  await page.getByLabel('Decision').selectOption('DENIED');
  await expect(filtersButton).toHaveAccessibleName('Filters, 1 active');
  await page.getByLabel('Group').selectOption(groupId);
  await expect(filtersButton).toHaveAccessibleName('Filters, 2 active');
  await expect(filtersButton.locator('.collection-filter-badge')).toHaveText('2');
  await expect.poll(() => requestQueries.some((query) => query.get('decisionState') === 'DENIED' && query.get('groupId') === groupId)).toBe(true);

  await filtersButton.click();
  await expect(filtersButton).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByLabel('Decision')).toBeHidden();
  await expect(filtersButton).toHaveAccessibleName('Filters, 2 active');

  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(filtersButton).toHaveAccessibleName('Filters');
  await expect(filtersButton.locator('.collection-filter-badge')).toHaveCount(0);
});
