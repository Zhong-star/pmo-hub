import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { PageHeader } from '../../shared-ui/src/PageHeader';
import { PlusIcon } from '../../shared-ui/src/Icons';
import type { ResourceAllocationRole } from './accessApi';
import type { RequestAuditEvent, RequestScope, ResourceRequestCollection } from './requestApi';
import type { SubmissionLine, SubmissionReceipt, SubmissionSummary } from './submissionApi';
import { readNewRequestDrawerOpen, readRequestWorkspaceTab, type RequestWorkspaceTab } from './navigation';
import { handleTabListKeyDown } from './tabNavigation';
import { useNavigationProtection } from './NavigationProtection';
import { readOutbox } from './submissionOutbox';
import { NewRequestDrawer, type RetryLineDraft } from './request-workspace/NewRequestDrawer';
import { RequestAudit } from './request-workspace/RequestAudit';
import { RequestCollection } from './request-workspace/RequestCollection';
import { RequestDetail } from './request-workspace/RequestDetail';
import { batchRow, SubmissionHistory } from './request-workspace/SubmissionHistory';
import { BatchDrawer } from './request-workspace/BatchDrawer';
import { OpenFailuresNotice, openFailuresTabLabel, useOpenFailureCount } from './request-workspace/OpenFailures';

interface RequestWorkspaceProps {
  localUserId: string;
  personId: string;
  role: ResourceAllocationRole;
  onAccessDenied: () => void;
}

/** Request open in the Requests tab drawer. A `requestId` next to `batchId` belongs to the batch drawer instead. */
function querySelectedRequestId(): string | null {
  const params = new URLSearchParams(window.location.search);
  return params.has('queue') || params.has('batchId') ? null : params.get('requestId');
}

function querySelectedBatchId(): string | null {
  return new URLSearchParams(window.location.search).get('batchId');
}

/** Request opened from a batch line, shown in the batch drawer with Back to the batch. */
function queryBatchRequestId(): string | null {
  const params = new URLSearchParams(window.location.search);
  return params.has('batchId') && !params.has('queue') ? params.get('requestId') : null;
}

function updateBatchUrl(batchId: string | null, requestId: string | null = null) {
  const url = new URL(window.location.href);
  url.searchParams.set('page', 'requests');
  if (batchId) {
    url.searchParams.set('tab', 'batches');
    url.searchParams.set('batchId', batchId);
  } else {
    url.searchParams.delete('batchId');
  }
  if (batchId && requestId) {
    url.searchParams.delete('queue');
    url.searchParams.set('requestId', requestId);
  } else {
    url.searchParams.delete('requestId');
  }
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

function querySelectedAuditId(): string | null {
  return new URLSearchParams(window.location.search).get('auditId');
}

function updateRequestUrl(requestId: string | null) {
  const url = new URL(window.location.href);
  url.searchParams.set('page', 'requests');
  if (requestId) {
    url.searchParams.delete('queue');
    url.searchParams.set('requestId', requestId);
  } else {
    url.searchParams.delete('requestId');
  }
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

function updateAuditUrl(requestId: string | null) {
  const url = new URL(window.location.href);
  url.searchParams.set('page', 'requests');
  if (requestId) url.searchParams.set('auditId', requestId);
  else url.searchParams.delete('auditId');
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

function updateTabUrl(tab: RequestWorkspaceTab) {
  const url = new URL(window.location.href);
  url.searchParams.set('page', 'requests');
  if (tab === 'batches') url.searchParams.set('tab', 'batches');
  else url.searchParams.delete('tab');
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

/** The list row that opened a request drawer, so focus can go back to it when the drawer closes. */
function requestRow(requestId: string | null): HTMLElement | null {
  if (!requestId) return null;
  return document.querySelector<HTMLElement>(`.request-list-item[data-request-id="${CSS.escape(requestId)}"]`);
}

/**
 * A batch link always lands on the Batches tab and a request link on the Requests tab, whatever
 * `tab` says. A request opened from a batch line keeps `batchId`, so it stays on Batches.
 */
function queryWorkspaceTab(): RequestWorkspaceTab {
  if (querySelectedBatchId()) return 'batches';
  return querySelectedRequestId() ? 'requests' : readRequestWorkspaceTab(window.location.search);
}

const DETAIL_UNAVAILABLE_NOTICE = 'That request could not be opened. It no longer exists or you do not have access to it.';
const BATCH_UNAVAILABLE_NOTICE = 'That request batch could not be opened. It no longer exists or you do not have access to it.';
const BATCH_RECEIVED_NOTICE = 'Request batch received. Lines keep processing if you close this page.';

const workspaceTabs: Array<{ id: RequestWorkspaceTab; label: string }> = [
  { id: 'requests', label: 'Requests' },
  { id: 'batches', label: 'Batches' },
];

function updateNewRequestUrl(open: boolean) {
  const url = new URL(window.location.href);
  url.searchParams.set('page', 'requests');
  if (open) url.searchParams.set('newRequest', '1');
  else url.searchParams.delete('newRequest');
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

export function RequestWorkspace({ localUserId, personId, role, onAccessDenied }: RequestWorkspaceProps) {
  const { guardNavigation } = useNavigationProtection();
  const newRequestButtonRef = useRef<HTMLButtonElement>(null);
  const [activeTab, setActiveTab] = useState<RequestWorkspaceTab>(() => queryWorkspaceTab());
  const [requestScope, setRequestScope] = useState<RequestScope>('mine');
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(() => querySelectedRequestId());
  const [selectedSummaryItem, setSelectedSummaryItem] = useState<ResourceRequestCollection['items'][number] | null>(null);
  const [auditRequestId, setAuditRequestId] = useState<string | null>(() => querySelectedAuditId());
  const [isNewRequestOpen, setIsNewRequestOpen] = useState<boolean>(() => readNewRequestDrawerOpen(window.location.search));
  const [retryDraft, setRetryDraft] = useState<RetryLineDraft | null>(null);
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(() => querySelectedBatchId());
  const [batchRequestId, setBatchRequestId] = useState<string | null>(() => queryBatchRequestId());
  const [selectedBatchSummary, setSelectedBatchSummary] = useState<SubmissionSummary | null>(null);
  const [batchUnavailable, setBatchUnavailable] = useState(false);
  const [submissionNotice, setSubmissionNotice] = useState('');
  const [hasUnconfirmedOutbox, setHasUnconfirmedOutbox] = useState<boolean>(() => Boolean(readOutbox(localUserId)));
  const [notice, setNotice] = useState('');
  const [detailUnavailable, setDetailUnavailable] = useState(false);
  const [listRefreshFailed, setListRefreshFailed] = useState(false);
  const openFailureCount = useOpenFailureCount(localUserId);
  /** Where focus goes when the request drawer closes: the originating row, or the audit after a withdrawal. */
  const drawerReturnTarget = useRef<{ requestId: string | null; toAudit: boolean }>({ requestId: selectedRequestId, toAudit: false });
  const handleDetailNotFound = useCallback(() => {
    setSelectedRequestId(null);
    setSelectedSummaryItem(null);
    setDetailUnavailable(true);
    updateRequestUrl(null);
  }, []);
  const drawerReturnFocus = useCallback(() => {
    const target = drawerReturnTarget.current;
    if (target.toAudit) return document.getElementById('request-audit-title')?.closest<HTMLElement>('.request-audit') ?? null;
    return requestRow(target.requestId) ?? document.getElementById('my-requests-title');
  }, []);
  const handleRetryDraftConsumed = useCallback(() => setRetryDraft(null), []);
  /** Where focus goes when the batch drawer closes: the batch row that opened it. */
  const batchReturnTarget = useRef<string | null>(selectedBatchId);
  const batchDrawerReturnFocus = useCallback(
    () => batchRow(batchReturnTarget.current) ?? document.getElementById('my-requests-title'),
    [],
  );
  const handleBatchNotFound = useCallback(() => {
    setSelectedBatchId(null);
    setBatchRequestId(null);
    setSelectedBatchSummary(null);
    setBatchUnavailable(true);
    updateBatchUrl(null);
  }, []);
  const openBatchRequest = useCallback((requestId: string) => {
    guardNavigation(() => {
      setBatchRequestId(requestId);
      updateBatchUrl(querySelectedBatchId(), requestId);
    });
  }, [guardNavigation]);
  /** Swaps the batch drawer to another batch, such as the batch of a newer attempt of a retried line. */
  const openLinkedBatch = useCallback((batchId: string) => {
    guardNavigation(() => {
      batchReturnTarget.current = batchId;
      setSelectedBatchId(batchId);
      setSelectedBatchSummary(null);
      setBatchRequestId(null);
      setBatchUnavailable(false);
      setSubmissionNotice('');
      updateBatchUrl(batchId);
    });
  }, [guardNavigation]);
  const backToBatch = useCallback(() => {
    guardNavigation(() => {
      setBatchRequestId(null);
      updateBatchUrl(querySelectedBatchId());
    });
  }, [guardNavigation]);

  useEffect(() => {
    // Keep the URL honest: a batch link means the Batches tab, and a request link wins over a stale `tab=batches`.
    const tab = readRequestWorkspaceTab(window.location.search);
    if (querySelectedBatchId() && tab !== 'batches') updateTabUrl('batches');
    else if (querySelectedRequestId() && tab !== 'requests') updateTabUrl('requests');
  }, []);

  useEffect(() => {
    function onPopState() {
      setActiveTab(queryWorkspaceTab());
      drawerReturnTarget.current = { requestId: querySelectedRequestId(), toAudit: false };
      setSelectedRequestId(querySelectedRequestId());
      setSelectedSummaryItem(null);
      batchReturnTarget.current = querySelectedBatchId();
      setSelectedBatchId(querySelectedBatchId());
      setBatchRequestId(queryBatchRequestId());
      setSelectedBatchSummary(null);
      setAuditRequestId(querySelectedAuditId());
      setIsNewRequestOpen(readNewRequestDrawerOpen(window.location.search));
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const canSwitchRequestScope = role !== 'ALLOCATION_USER';
  const effectiveRequestScope: RequestScope = canSwitchRequestScope ? requestScope : 'mine';
  const visibleScopeLabel = role === 'ALLOCATION_ADMIN' ? 'All requests' : 'Requests in my scope';
  const scopeTitle = effectiveRequestScope === 'visible' ? visibleScopeLabel : 'My requests';
  const pageTitle = activeTab === 'requests' ? scopeTitle : 'My requests';

  function selectTab(tab: RequestWorkspaceTab) {
    if (tab === activeTab) return;
    guardNavigation(() => {
      setActiveTab(tab);
      setDetailUnavailable(false);
      setBatchUnavailable(false);
      updateTabUrl(tab);
    });
  }

  function reviewOpenFailures() {
    guardNavigation(() => {
      // The notice unmounts with the Requests panel, so focus moves to the tab that now shows the failures.
      flushSync(() => {
        setActiveTab('batches');
        setDetailUnavailable(false);
        setBatchUnavailable(false);
      });
      updateTabUrl('batches');
      document.getElementById('request-workspace-tab-batches')?.focus();
    });
  }

  function openBatch(summary: SubmissionSummary) {
    if (summary.id === selectedBatchId) return;
    guardNavigation(() => {
      batchReturnTarget.current = summary.id;
      setSelectedBatchId(summary.id);
      setSelectedBatchSummary(summary);
      setBatchRequestId(null);
      setBatchUnavailable(false);
      setSubmissionNotice('');
      updateBatchUrl(summary.id);
    });
  }

  function closeBatch() {
    guardNavigation(() => {
      setSelectedBatchId(null);
      setBatchRequestId(null);
      setSelectedBatchSummary(null);
      setSubmissionNotice('');
      updateBatchUrl(null);
    });
  }

  function openRequest(item: ResourceRequestCollection['items'][number]) {
    if (item.id === selectedRequestId) return;
    guardNavigation(() => {
      drawerReturnTarget.current = { requestId: item.id, toAudit: false };
      setSelectedRequestId(item.id);
      setSelectedSummaryItem(item);
      setAuditRequestId(null);
      setDetailUnavailable(false);
      setNotice('');
      updateRequestUrl(item.id);
      updateAuditUrl(null);
    });
  }

  function closeRequest() {
    guardNavigation(() => {
      setSelectedRequestId(null);
      setSelectedSummaryItem(null);
      setNotice('');
      updateRequestUrl(null);
    });
  }

  function changeRequestScope(scope: RequestScope) {
    if (scope === requestScope) return;
    guardNavigation(() => {
      setRequestScope(scope);
      setSelectedRequestId(null);
      setSelectedSummaryItem(null);
      updateRequestUrl(null);
    });
  }

  function onWithdrawn(event: RequestAuditEvent) {
    drawerReturnTarget.current = { requestId: null, toAudit: true };
    setAuditRequestId(event.requestId);
    setSelectedRequestId(null);
    setSelectedSummaryItem(null);
    updateRequestUrl(null);
    updateAuditUrl(event.requestId);
  }

  function closeAudit() {
    setAuditRequestId(null);
    updateAuditUrl(null);
  }

  function openNewRequest() {
    setSubmissionNotice('');
    setIsNewRequestOpen(true);
    updateNewRequestUrl(true);
  }

  function closeNewRequest() {
    setIsNewRequestOpen(false);
    setRetryDraft(null);
    updateNewRequestUrl(false);
  }

  function handleRetryLine(_submission: SubmissionSummary, line: SubmissionLine) {
    const initiativeId = line.submittedConditions.initiativeId;
    const category = line.submittedConditions.category;
    // Only the newest attempt of a retry chain can be retried; a retried line points to it instead.
    if (hasUnconfirmedOutbox || line.status !== 'FAILED' || line.closure === 'retried' || !initiativeId || !category) return;
    setSubmissionNotice('');
    // The New request drawer is not a top-layer dialog, so the batch drawer closes before it opens.
    setSelectedBatchId(null);
    setBatchRequestId(null);
    setSelectedBatchSummary(null);
    updateBatchUrl(null);
    setRetryDraft({
      key: `${line.id}:${Date.now()}`,
      initiativeId,
      category,
      line: {
        groupId: line.submittedConditions.groupId,
        resourceProfileId: line.submittedConditions.resourceProfileId,
        startDate: line.submittedConditions.startDate,
        endDate: line.submittedConditions.endDate,
        weeklyHours: String(line.submittedConditions.weeklyHours),
        comment: line.submittedConditions.comment ?? '',
        retryOfLineId: line.id,
      },
    });
    setIsNewRequestOpen(true);
    updateNewRequestUrl(true);
  }

  function handleSubmitted(receipt: SubmissionReceipt) {
    // Close New request first: its focus return to the New request button runs during this commit,
    // so the batch drawer's showModal, mounted next, keeps focus inside the batch drawer.
    flushSync(() => {
      setRetryDraft(null);
      setIsNewRequestOpen(false);
    });
    updateNewRequestUrl(false);
    batchReturnTarget.current = receipt.id;
    setActiveTab('batches');
    setDetailUnavailable(false);
    setBatchUnavailable(false);
    setSelectedBatchId(receipt.id);
    setSelectedBatchSummary(receipt);
    setBatchRequestId(null);
    setSubmissionNotice(BATCH_RECEIVED_NOTICE);
    updateBatchUrl(receipt.id);
  }

  return (
    <section className="request-workspace" aria-labelledby="my-requests-title">
      <PageHeader
        titleId="my-requests-title"
        title={pageTitle}
        description={activeTab === 'batches'
          ? 'Each request batch you send is kept here. Review its batch lines and retry failed lines.'
          : effectiveRequestScope === 'visible'
            ? 'Consult operational requests in the groups currently visible to your role. Other requesters’ records are read-only.'
            : 'Review your requests, update a request that is waiting for presentation, or withdraw it with a reason.'}
        actions={(
          <div className="request-panel-heading__actions">
            <button
              ref={newRequestButtonRef}
              type="button"
              className="primary-button ui-inline-btn request-new-button"
              onClick={openNewRequest}
            >
              <PlusIcon size={15} />
              <span>New request</span>
            </button>
          </div>
        )}
      />
      {!isNewRequestOpen && hasUnconfirmedOutbox && (
        <div className="unknown-receipt" role="alert">
          <div>
            <h3>Unconfirmed request batch</h3>
            <p>A previous submission receipt was not confirmed. Open the request batch drawer to recover it safely.</p>
          </div>
          <button type="button" className="primary-button" onClick={openNewRequest}>
            Open New request
          </button>
        </div>
      )}
      <div className="request-workspace-tabs request-queue-tabs" role="tablist" aria-label="My requests views">
        {workspaceTabs.map((tab) => (
          <button
            type="button"
            role="tab"
            key={tab.id}
            id={`request-workspace-tab-${tab.id}`}
            aria-selected={activeTab === tab.id}
            aria-controls={`request-workspace-panel-${tab.id}`}
            tabIndex={activeTab === tab.id ? 0 : -1}
            onKeyDown={handleTabListKeyDown}
            onClick={() => selectTab(tab.id)}
            aria-label={tab.id === 'batches' && openFailureCount > 0 ? openFailuresTabLabel(openFailureCount) : undefined}
          >
            {tab.label}
            {tab.id === 'batches' && openFailureCount > 0 && (
              <span className="request-workspace-tab-count" aria-hidden="true">{openFailureCount}</span>
            )}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id="request-workspace-panel-requests"
        aria-labelledby="request-workspace-tab-requests"
        className="request-workspace-panel"
        hidden={activeTab !== 'requests'}
      >
        {activeTab === 'requests' && (
          <>
            <OpenFailuresNotice count={openFailureCount} onReview={reviewOpenFailures} />
            {detailUnavailable && (
              <p className="inline-warning" role="alert">{DETAIL_UNAVAILABLE_NOTICE}</p>
            )}
            <div className="request-browse">
              <RequestCollection
                localUserId={localUserId}
                requestScope={effectiveRequestScope}
                listLabel={scopeTitle}
                scopeSwitch={canSwitchRequestScope ? {
                  value: requestScope,
                  visibleLabel: visibleScopeLabel,
                  onChange: changeRequestScope,
                } : undefined}
                selectedRequestId={selectedRequestId}
                notice={selectedRequestId ? '' : notice}
                onOpenRequest={openRequest}
                onAccessDenied={onAccessDenied}
                onRefreshStateChange={setListRefreshFailed}
              />
              <RequestDetail
                localUserId={localUserId}
                personId={personId}
                requestId={selectedRequestId}
                listRefreshFailed={listRefreshFailed}
                summaryItem={selectedSummaryItem}
                onClose={closeRequest}
                onDetailNotFound={handleDetailNotFound}
                onAccessDenied={onAccessDenied}
                onNotice={setNotice}
                onWithdrawn={onWithdrawn}
                returnFocus={drawerReturnFocus}
                notice={notice}
              />
            </div>
            <RequestAudit localUserId={localUserId} requestId={auditRequestId} onClose={closeAudit} onAccessDenied={onAccessDenied} />
          </>
        )}
      </div>
      <div
        role="tabpanel"
        id="request-workspace-panel-batches"
        aria-labelledby="request-workspace-tab-batches"
        className="request-workspace-panel"
        hidden={activeTab !== 'batches'}
      >
        {activeTab === 'batches' && (
          <>
            {batchUnavailable && (
              <p className="inline-warning" role="alert">{BATCH_UNAVAILABLE_NOTICE}</p>
            )}
            <SubmissionHistory
              localUserId={localUserId}
              selectedSubmissionId={selectedBatchId}
              onOpenSubmission={openBatch}
              onAccessDenied={onAccessDenied}
            />
            {selectedBatchId && (
              <BatchDrawer
                key={selectedBatchId}
                localUserId={localUserId}
                personId={personId}
                batchId={selectedBatchId}
                requestId={batchRequestId}
                summary={selectedBatchSummary}
                receiptNotice={submissionNotice}
                onOpenRequest={openBatchRequest}
                onOpenBatch={openLinkedBatch}
                onBackToBatch={backToBatch}
                onClose={closeBatch}
                onBatchNotFound={handleBatchNotFound}
                onRetryLine={handleRetryLine}
                onAccessDenied={onAccessDenied}
                returnFocus={batchDrawerReturnFocus}
              />
            )}
          </>
        )}
      </div>
      <NewRequestDrawer
        open={isNewRequestOpen}
        localUserId={localUserId}
        retryDraft={retryDraft}
        onRetryDraftConsumed={handleRetryDraftConsumed}
        onClose={closeNewRequest}
        onSubmitted={handleSubmitted}
        onOutboxChange={setHasUnconfirmedOutbox}
        onAccessDenied={onAccessDenied}
        returnFocusRef={newRequestButtonRef}
      />
    </section>
  );
}
