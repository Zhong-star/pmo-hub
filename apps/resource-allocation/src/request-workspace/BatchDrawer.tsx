import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftIcon } from '../../../shared-ui/src/Icons';
import { ModalDialog } from '../../../shared-ui/src/ModalDialog';
import { useNavigationFormProtection } from '../NavigationProtection';
import { formatBusinessTimestamp, formatDateRange } from '../timeAndHours';
import {
  dismissSubmissionLine,
  getSubmission,
  getSubmissionLines,
  SubmissionRequestError,
  SUBMISSIONS_QUERY_ROOT,
  type SelectionItem,
  type SubmissionLine,
  type SubmissionLineCollection,
  type SubmissionSummary,
} from '../submissionApi';
import { hasSubmissionAccessError } from '../submissionOutbox';
import { decisionStateLabel } from '../labels';
import { DetailDrawer } from './DetailDrawer';
import { RequestDetailBody, requestDetailTitle, useRequestDetailQuery } from './RequestDetail';
import { rowsFromPages, useRequestSelectionQuery } from './shared';

const REQUEST_UNAVAILABLE_NOTICE = 'That request could not be opened. It no longer exists or you do not have access to it.';

function lineStatusLabel(status: SubmissionLine['status']) {
  if (status === 'SUCCEEDED') return 'Succeeded';
  if (status === 'FAILED') return 'Failed';
  return 'Processing';
}

function lineFailureMessage(problem: SubmissionLine['problem']): string {
  return problem?.message?.trim()
    || problem?.detail?.trim()
    || problem?.title?.trim()
    || 'This request line failed and can be corrected.';
}

/** Readable status of the request a line created; the API reports the request's current decision state. */
function requestStatusLabel(outcome: SubmissionLine['requestOutcome']): string | null {
  if (!outcome) return null;
  if (typeof outcome === 'string') return decisionStateLabel(outcome);
  if (outcome.status === 'REMOVED') {
    return `Removed from operation${outcome.action ? ` · ${outcome.action.toLowerCase().replaceAll('_', ' ')}` : ''}`;
  }
  if (outcome.decisionState) return decisionStateLabel(outcome.decisionState);
  return outcome.status ? decisionStateLabel(outcome.status) : null;
}

/** Visible state of a closed failure (ADR-028); null while the failure is open. */
function lineClosureLabel(closure: SubmissionLine['closure']): string | null {
  if (closure === 'dismissed') return 'Dismissed';
  if (closure === 'retried') return 'Retried';
  return null;
}

/** Link to another request batch, such as the one holding the newer attempt of a retried line. */
export function batchHref(batchId: string): string {
  const params = new URLSearchParams({ page: 'requests', tab: 'batches', batchId });
  return `/resource-allocation/?${params.toString()}`;
}

function dismissErrorMessage(error: unknown): string {
  if (error instanceof SubmissionRequestError && error.status === 412) {
    return 'This batch line changed before it could be dismissed. The latest result is loaded; check it and try again.';
  }
  if (error instanceof SubmissionRequestError && error.status === 422) {
    return 'This batch line can no longer be dismissed. The latest result is loaded.';
  }
  if (error instanceof SubmissionRequestError && error.status === 404) {
    return 'This batch line is no longer available.';
  }
  return 'The batch line could not be dismissed. Try again.';
}

function isRemoved(outcome: SubmissionLine['requestOutcome']): boolean {
  return typeof outcome === 'object' && outcome?.status === 'REMOVED';
}

/** Link to a request opened from a batch line: the same drawer, with Back to the batch. */
export function batchRequestHref(batchId: string, requestId: string): string {
  const params = new URLSearchParams({ page: 'requests', tab: 'batches', batchId, requestId });
  return `/resource-allocation/?${params.toString()}`;
}

function isPlainClick(event: MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

export interface BatchDrawerProps {
  localUserId: string;
  personId: string;
  batchId: string;
  /** Request opened from one of the batch's lines; null shows the batch lines. */
  requestId: string | null;
  /** Summary row the batch was opened from, shown while the batch itself loads. */
  summary: SubmissionSummary | null;
  /** Confirmation shown over the batch lines, such as the receipt of a batch just sent. */
  receiptNotice?: string;
  onOpenRequest: (requestId: string) => void;
  /** Swaps the drawer to another batch, such as the batch of a newer attempt. */
  onOpenBatch: (batchId: string) => void;
  onBackToBatch: () => void;
  onClose: () => void;
  onBatchNotFound: () => void;
  onRetryLine: (submission: SubmissionSummary, line: SubmissionLine) => void;
  onAccessDenied: () => void;
  /** Element to focus when the drawer closes (the batch row that opened it). */
  returnFocus: () => HTMLElement | null;
}

/**
 * One drawer for a request batch and for the requests its lines created. It stays mounted while its
 * content swaps between the batch lines and a request (with Back), so focus never leaves it.
 */
export function BatchDrawer({
  localUserId,
  personId,
  batchId,
  requestId,
  summary,
  receiptNotice = '',
  onOpenRequest,
  onOpenBatch,
  onBackToBatch,
  onClose,
  onBatchNotFound,
  onRetryLine,
  onAccessDenied,
  returnFocus,
}: BatchDrawerProps) {
  const [requestNotice, setRequestNotice] = useState('');
  const [batchNotice, setBatchNotice] = useState('');
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const linesRef = useRef<HTMLDivElement>(null);
  /** Request whose link should get focus back when the drawer returns to the batch. */
  const returnToRequestId = useRef<string | null>(requestId);
  const previousRequestId = useRef<string | null>(requestId);

  const detailQuery = useQuery({
    queryKey: [...SUBMISSIONS_QUERY_ROOT, localUserId, batchId],
    queryFn: () => getSubmission(localUserId, batchId),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const batchNotFound = detailQuery.error instanceof SubmissionRequestError && detailQuery.error.status === 404;

  useEffect(() => {
    if (hasSubmissionAccessError(detailQuery.error)) onAccessDenied();
  }, [detailQuery.error, onAccessDenied]);

  useEffect(() => {
    if (batchNotFound) onBatchNotFound();
  }, [batchNotFound, onBatchNotFound]);

  const handleRequestNotFound = useCallback(() => {
    setBatchNotice(REQUEST_UNAVAILABLE_NOTICE);
    onBackToBatch();
  }, [onBackToBatch]);
  const { query: requestQuery, isNotFound: requestNotFound } = useRequestDetailQuery({
    localUserId,
    requestId,
    onDetailNotFound: handleRequestNotFound,
    onAccessDenied,
  });
  const showingRequest = requestId !== null && !requestNotFound;

  // Moving between the batch and a request keeps focus inside the drawer: on Back when a request
  // opens, and on that request's link when the drawer returns to the batch.
  useEffect(() => {
    const previous = previousRequestId.current;
    previousRequestId.current = requestId;
    if (previous === requestId) return;
    if (requestId) {
      returnToRequestId.current = requestId;
      backButtonRef.current?.focus();
    }
  }, [requestId]);

  const batch = detailQuery.data ?? summary;
  const pending = batch ? batch.counts.received + batch.counts.processing : 0;
  const batchDescription = batch
    ? `Received ${formatBusinessTimestamp(batch.receivedAt)} · ${batch.counts.succeeded} succeeded · ${batch.counts.failed} failed · ${pending} processing`
    : undefined;

  function openRequest(id: string) {
    setRequestNotice('');
    setBatchNotice('');
    onOpenRequest(id);
  }

  function backToBatch() {
    setRequestNotice('');
    onBackToBatch();
  }

  function onWithdrawn() {
    // The request left the operation and its line now links to the retained audit, so go back to the
    // batch. The withdrawal confirmation (requestNotice) stays visible there.
    onBackToBatch();
  }

  return (
    <DetailDrawer
      title={showingRequest ? requestDetailTitle(requestQuery.data, null) : 'Request batch'}
      titleId="batch-drawer-title"
      description={showingRequest ? 'Request created from this batch' : batchDescription}
      closeLabel={showingRequest ? 'Close detail' : 'Close batch'}
      className="batch-drawer"
      onRequestClose={onClose}
      returnFocus={returnFocus}
      headerStart={showingRequest ? (
        <button ref={backButtonRef} type="button" className="secondary-button ui-inline-btn batch-drawer__back" onClick={backToBatch}>
          <ArrowLeftIcon size={15} />
          <span>Back</span>
        </button>
      ) : undefined}
    >
      {showingRequest ? (
        <RequestDetailBody
          key={requestId}
          localUserId={localUserId}
          personId={personId}
          selectedRequest={requestQuery}
          listRefreshFailed={false}
          onAccessDenied={onAccessDenied}
          onNotice={setRequestNotice}
          onWithdrawn={onWithdrawn}
          notice={requestNotice}
        />
      ) : (
        <BatchLines
          localUserId={localUserId}
          batch={detailQuery.data ?? null}
          batchId={batchId}
          batchLoading={detailQuery.isPending}
          batchError={detailQuery.isError && !batchNotFound}
          onRetryBatch={() => void detailQuery.refetch()}
          retryingBatch={detailQuery.isFetching}
          notice={batchNotice}
          receiptNotice={receiptNotice}
          confirmation={requestNotice}
          linesRef={linesRef}
          focusRequestIdRef={returnToRequestId}
          onOpenRequest={openRequest}
          onOpenBatch={onOpenBatch}
          onRetryLine={onRetryLine}
          onBatchNotFound={onBatchNotFound}
          onAccessDenied={onAccessDenied}
        />
      )}
    </DetailDrawer>
  );
}

function BatchLines({
  localUserId,
  batch,
  batchId,
  batchLoading,
  batchError,
  onRetryBatch,
  retryingBatch,
  notice,
  receiptNotice,
  confirmation,
  linesRef,
  focusRequestIdRef,
  onOpenRequest,
  onOpenBatch,
  onRetryLine,
  onBatchNotFound,
  onAccessDenied,
}: {
  localUserId: string;
  batch: SubmissionSummary | null;
  batchId: string;
  batchLoading: boolean;
  batchError: boolean;
  onRetryBatch: () => void;
  retryingBatch: boolean;
  notice: string;
  receiptNotice: string;
  confirmation: string;
  linesRef: RefObject<HTMLDivElement | null>;
  focusRequestIdRef: RefObject<string | null>;
  onOpenRequest: (requestId: string) => void;
  onOpenBatch: (batchId: string) => void;
  onRetryLine: (submission: SubmissionSummary, line: SubmissionLine) => void;
  onBatchNotFound: () => void;
  onAccessDenied: () => void;
}) {
  const groupsQuery = useRequestSelectionQuery(localUserId, 'groups');
  const profilesQuery = useRequestSelectionQuery(localUserId, 'resource-profiles');
  const groups = useMemo(() => rowsFromPages<SelectionItem<'groups'>>(groupsQuery.data), [groupsQuery.data]);
  const profiles = useMemo(() => rowsFromPages<SelectionItem<'resource-profiles'>>(profilesQuery.data), [profilesQuery.data]);
  const linesQuery = useQuery({
    queryKey: [...SUBMISSIONS_QUERY_ROOT, localUserId, batchId, 'lines'],
    queryFn: () => getSubmissionLines(localUserId, batchId),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const lines = linesQuery.data?.items ?? [];
  const queryClient = useQueryClient();
  const [dismissTarget, setDismissTarget] = useState<{ line: SubmissionLine; lineNumber: number } | null>(null);
  const [dismissError, setDismissError] = useState('');
  const [dismissNotice, setDismissNotice] = useState('');
  const dismissMutation = useMutation({
    mutationFn: (line: SubmissionLine) => dismissSubmissionLine(localUserId, batchId, line),
  });
  useNavigationFormProtection('batch line dismissal', false, dismissMutation.isPending);

  function openDismiss(line: SubmissionLine, lineNumber: number) {
    setDismissError('');
    setDismissNotice('');
    setDismissTarget({ line, lineNumber });
  }

  function closeDismiss() {
    if (dismissMutation.isPending) return;
    setDismissTarget(null);
    setDismissError('');
  }

  async function confirmDismiss() {
    if (!dismissTarget || dismissMutation.isPending) return;
    setDismissError('');
    try {
      const dismissed = await dismissMutation.mutateAsync(dismissTarget.line);
      queryClient.setQueryData<SubmissionLineCollection>(
        [...SUBMISSIONS_QUERY_ROOT, localUserId, batchId, 'lines'],
        (current) => current && { ...current, items: current.items.map((item) => (item.id === dismissed.id ? dismissed : item)) },
      );
      setDismissNotice(`Batch line ${dismissTarget.lineNumber} was dismissed.`);
      setDismissTarget(null);
      // The line may belong to other batches too, and every batch summary counts open failures.
      void queryClient.invalidateQueries({ queryKey: SUBMISSIONS_QUERY_ROOT });
    } catch (error) {
      if (hasSubmissionAccessError(error)) {
        setDismissTarget(null);
        onAccessDenied();
        return;
      }
      setDismissError(dismissErrorMessage(error));
      void queryClient.invalidateQueries({ queryKey: SUBMISSIONS_QUERY_ROOT });
    }
  }

  const linesNotFound = linesQuery.error instanceof SubmissionRequestError && linesQuery.error.status === 404;

  useEffect(() => {
    if (hasSubmissionAccessError(linesQuery.error)
      || hasSubmissionAccessError(groupsQuery.error)
      || hasSubmissionAccessError(profilesQuery.error)) onAccessDenied();
  }, [groupsQuery.error, linesQuery.error, onAccessDenied, profilesQuery.error]);

  useEffect(() => {
    if (linesNotFound) onBatchNotFound();
  }, [linesNotFound, onBatchNotFound]);

  // Back from a request: put focus on the link that opened it, once the lines are on screen.
  useEffect(() => {
    const target = focusRequestIdRef.current;
    if (!target || !linesQuery.isSuccess) return;
    focusRequestIdRef.current = null;
    linesRef.current
      ?.querySelector<HTMLElement>(`.batch-line-request-link[data-request-id="${CSS.escape(target)}"]`)
      ?.focus();
  }, [focusRequestIdRef, linesQuery.isSuccess, linesRef]);

  return (
    <div className="batch-drawer__content">
      {receiptNotice && <p className="inline-success" role="status">{receiptNotice}</p>}
      {notice && <p className="inline-warning" role="alert">{notice}</p>}
      {confirmation && <p className="inline-success" role="status">{confirmation}</p>}
      {dismissNotice && <p className="inline-success" role="status">{dismissNotice}</p>}
      {batchLoading && <p role="status">Loading request batch…</p>}
      {batchError && (
        <div className="form-error" role="alert">
          <p>The request batch could not be loaded.</p>
          <button type="button" className="text-button" onClick={onRetryBatch} disabled={retryingBatch}>Try again</button>
        </div>
      )}
      {linesQuery.isPending && <p role="status">Loading batch lines…</p>}
      {linesQuery.isError && !linesNotFound && (
        <div className="form-error" role="alert">
          <p>Batch lines could not be loaded. The request batch remains saved.</p>
          <button type="button" className="text-button" onClick={() => void linesQuery.refetch()} disabled={linesQuery.isFetching}>Try again</button>
        </div>
      )}
      {linesQuery.isSuccess && lines.length === 0 && <p className="empty-state">No batch lines are available yet.</p>}
      {linesQuery.isSuccess && lines.length > 0 && (
        <div className="submission-line-results" ref={linesRef}>
          {lines.map((line, index) => {
            const lineNumber = index + 1;
            const statusLabel = requestStatusLabel(line.requestOutcome);
            const removed = isRemoved(line.requestOutcome);
            const closureLabel = line.status === 'FAILED' ? lineClosureLabel(line.closure) : null;
            // The newest attempt of a retry chain is the one to act on, so a retried line only links to it.
            const retried = line.status === 'FAILED' && line.closure === 'retried';
            const retriedIn = retried ? line.retriedIn : undefined;
            const outcomeConditions = typeof line.requestOutcome === 'object' ? line.requestOutcome.requestedConditions : undefined;
            const displayedHours = outcomeConditions?.weeklyHours ?? line.submittedConditions.weeklyHours;
            const groupName = groups.find((group) => group.id === line.submittedConditions.groupId)?.name
              ?? line.submittedConditions.groupId;
            const profileName = profiles.find((profile) => profile.id === line.submittedConditions.resourceProfileId)?.name
              ?? line.submittedConditions.resourceProfileId;
            return (
              <article className="submission-result-row" key={line.id} aria-labelledby={`batch-line-${line.id}`}>
                <div className="submission-result-topline">
                  <h3 id={`batch-line-${line.id}`}>Batch line {lineNumber}</h3>
                  <span className={`status-badge status-badge-${line.status.toLowerCase()}`}>
                    {lineStatusLabel(line.status)}
                  </span>
                </div>
                <p className="submission-result-conditions">
                  <strong>{groupName}</strong> · {profileName} · {formatDateRange(line.submittedConditions.startDate, line.submittedConditions.endDate)}
                  {' '}· {displayedHours} hours per week
                </p>
                {line.submittedConditions.comment && <p className="submission-result-comment">{line.submittedConditions.comment}</p>}
                {line.status === 'SUCCEEDED' && line.requestId && (
                  <div className="batch-line-outcome">
                    <p className="submission-result-detail" data-request-id={line.requestId}>
                      Request created{statusLabel && <> · Current status: <strong>{statusLabel}</strong></>}
                    </p>
                    {!removed && (
                      <a
                        className="batch-line-request-link"
                        data-request-id={line.requestId}
                        href={batchRequestHref(batchId, line.requestId)}
                        aria-label={`Open request from batch line ${lineNumber}`}
                        onClick={(event) => {
                          if (!isPlainClick(event)) return;
                          event.preventDefault();
                          onOpenRequest(line.requestId!);
                        }}
                      >
                        Open request
                      </a>
                    )}
                  </div>
                )}
                {removed && line.requestId && typeof line.requestOutcome === 'object' && (
                  <>
                    {line.requestOutcome.reason && <p className="submission-result-detail">Removal reason: {line.requestOutcome.reason}</p>}
                    <p className="submission-result-detail"><a href={`/resource-allocation/?page=requests&auditId=${encodeURIComponent(line.requestId)}`}>Open retained audit record</a></p>
                  </>
                )}
                {line.status === 'FAILED' && (
                  <div className={`submission-failure-detail${closureLabel ? ' submission-failure-detail--closed' : ''}`}>
                    <div className="batch-line-failure-text">
                      <p>{lineFailureMessage(line.problem)}</p>
                      {retriedIn ? (
                        <p className="batch-line-closure">
                          <a
                            className="batch-line-retry-link"
                            data-batch-id={retriedIn.submissionId}
                            href={batchHref(retriedIn.submissionId)}
                            onClick={(event) => {
                              if (!isPlainClick(event)) return;
                              event.preventDefault();
                              onOpenBatch(retriedIn.submissionId);
                            }}
                          >
                            Retried in batch {formatBusinessTimestamp(retriedIn.receivedAt)}
                          </a>
                        </p>
                      ) : closureLabel && <p className="batch-line-closure"><strong>{closureLabel}</strong></p>}
                    </div>
                    {!retried && (
                      <div className="batch-line-failure-actions" data-line-id={line.id}>
                        <button
                          type="button"
                          className="secondary-button"
                          aria-label={`Edit and retry batch line ${lineNumber}`}
                          disabled={!batch}
                          onClick={() => batch && onRetryLine(batch, line)}
                        >
                          Edit and retry
                        </button>
                        {!line.closure && (
                          <button
                            type="button"
                            className="secondary-button batch-line-dismiss"
                            aria-label={`Dismiss batch line ${lineNumber}`}
                            aria-haspopup="dialog"
                            onClick={() => openDismiss(line, lineNumber)}
                          >
                            Dismiss
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
      {dismissTarget && (
        <ModalDialog
          title={`Dismiss batch line ${dismissTarget.lineNumber}?`}
          description="The failure stays in this batch's history and no longer counts as an open failure. You can still edit and retry the line. Dismissing can't be undone."
          onRequestClose={closeDismiss}
          closeDisabled={dismissMutation.isPending}
          focusFirstField={false}
          returnFocus={() => {
            // Back to Dismiss when the line is still open, otherwise to its Edit and retry.
            const actions = linesRef.current?.querySelector<HTMLElement>(
              `.batch-line-failure-actions[data-line-id="${CSS.escape(dismissTarget.line.id)}"]`,
            );
            return actions?.querySelector<HTMLElement>('.batch-line-dismiss') ?? actions?.querySelector<HTMLElement>('button') ?? null;
          }}
        >
          {dismissError && <div className="form-error" role="alert"><p>{dismissError}</p></div>}
          <div className="form-actions request-actions">
            <button type="button" className="secondary-button" onClick={closeDismiss} disabled={dismissMutation.isPending}>Keep line</button>
            <button type="button" className="danger-solid-button" onClick={() => void confirmDismiss()} disabled={dismissMutation.isPending}>
              {dismissMutation.isPending ? 'Dismissing…' : 'Dismiss line'}
            </button>
          </div>
        </ModalDialog>
      )}
    </div>
  );
}
