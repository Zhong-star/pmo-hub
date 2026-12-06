import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RequestApiError, getRequest, REQUESTS_QUERY_ROOT, type RequestAuditEvent, type RequestConfirmationSource, type ResourceRequestCollection, type ResourceRequestItem } from '../requestApi';
import { DeniedRequestResponse } from '../DeniedRequestResponse';
import { invalidateRequestSurfaces } from '../requestSurfaces';
import { DetailDrawer } from './DetailDrawer';
import { hasAccessError } from './shared';
import { ProposalResponse } from './ProposalResponse';
import { RequestEditWithdrawal } from './RequestEditWithdrawal';
import { RequestMetadata, RequestOutcomeDetails, RequestRevalidationStatus } from './RequestOutcomeSummary';

type RequestSummaryItem = ResourceRequestCollection['items'][number];

/** Live detail of one request, kept fresh while it is open. Not found and lost access are reported once, here. */
export function useRequestDetailQuery({
  localUserId,
  requestId,
  onDetailNotFound,
  onAccessDenied,
}: {
  localUserId: string;
  requestId: string | null;
  onDetailNotFound: () => void;
  onAccessDenied: () => void;
}) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: [...REQUESTS_QUERY_ROOT, localUserId, 'detail', requestId],
    queryFn: () => getRequest(localUserId, requestId!),
    enabled: requestId !== null,
    refetchInterval: requestId ? 30_000 : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const isNotFound = query.error instanceof RequestApiError && query.error.status === 404;

  useEffect(() => {
    if (hasAccessError(query.error)) {
      queryClient.removeQueries({ queryKey: REQUESTS_QUERY_ROOT });
      onAccessDenied();
    }
  }, [onAccessDenied, queryClient, query.error]);

  useEffect(() => {
    if (query.isError && isNotFound) onDetailNotFound();
  }, [isNotFound, onDetailNotFound, query.isError]);

  return { query, isNotFound };
}

export type RequestDetailQuery = ReturnType<typeof useRequestDetailQuery>['query'];

/** Drawer heading for a request: initiative code and name, from the live detail or the list row that opened it. */
export function requestDetailTitle(item: ResourceRequestItem | undefined, summaryItem: RequestSummaryItem | null): string {
  const conditions = item?.requestedConditions ?? summaryItem?.requestedConditions;
  if (!conditions) return 'Selected request';
  return conditions.initiativeName ? `${conditions.initiativeCode} · ${conditions.initiativeName}` : conditions.initiativeCode;
}

interface RequestDetailBodyProps {
  localUserId: string;
  personId: string;
  /** The live detail from `useRequestDetailQuery`. */
  selectedRequest: RequestDetailQuery;
  listRefreshFailed: boolean;
  onAccessDenied: () => void;
  onNotice: (notice: string) => void;
  onWithdrawn: (event: RequestAuditEvent) => void;
  /** Confirmation from an action taken in the drawer, shown at its top while it is open. */
  notice?: string;
}

/** Request drawer for the Requests tab. */
export function RequestDetail({
  localUserId,
  personId,
  requestId,
  listRefreshFailed,
  summaryItem,
  onClose,
  onDetailNotFound,
  onAccessDenied,
  onNotice,
  onWithdrawn,
  returnFocus,
  notice = '',
}: {
  localUserId: string;
  personId: string;
  requestId: string | null;
  listRefreshFailed: boolean;
  summaryItem: RequestSummaryItem | null;
  onClose: () => void;
  onDetailNotFound: () => void;
  onAccessDenied: () => void;
  onNotice: (notice: string) => void;
  onWithdrawn: (event: RequestAuditEvent) => void;
  /** Element to focus when the drawer closes (the row that opened it). */
  returnFocus?: () => HTMLElement | null;
  /** Confirmation from an action taken in the drawer, shown at its top while it is open. */
  notice?: string;
}) {
  const { query, isNotFound } = useRequestDetailQuery({ localUserId, requestId, onDetailNotFound, onAccessDenied });
  if (!requestId || isNotFound) return null;

  return (
    <DetailDrawer
      title={requestDetailTitle(query.data, summaryItem)}
      titleId="request-detail-title"
      closeLabel="Close detail"
      className="request-detail-drawer"
      onRequestClose={onClose}
      returnFocus={returnFocus}
    >
      <RequestDetailBody
        key={requestId}
        localUserId={localUserId}
        personId={personId}
        selectedRequest={query}
        listRefreshFailed={listRefreshFailed}
        onAccessDenied={onAccessDenied}
        onNotice={onNotice}
        onWithdrawn={onWithdrawn}
        notice={notice}
      />
    </DetailDrawer>
  );
}

/** Content of a request drawer: metadata, responses and the requester's Edit and Withdraw actions. */
export function RequestDetailBody({
  localUserId,
  personId,
  selectedRequest,
  listRefreshFailed,
  onAccessDenied,
  onNotice,
  onWithdrawn,
  notice = '',
}: RequestDetailBodyProps) {
  const queryClient = useQueryClient();
  const [formVersion, setFormVersion] = useState<number | null>(null);
  const [lastConfirmation, setLastConfirmation] = useState<{ requestId: string; source: RequestConfirmationSource | null } | null>(null);
  const lastFormRequestId = useRef<string | null>(null);
  const currentItem = selectedRequest.data;
  const isRequester = currentItem?.requesterSnapshot.personId === personId;
  const formVersionChanged = currentItem !== undefined && formVersion !== null && currentItem.version !== formVersion;
  const canAcceptProposal = currentItem?.decisionState === 'APPROVED_WITH_CHANGES'
    && isRequester
    && currentItem.availableActions?.includes('ACCEPT') === true
    && currentItem.dueAt !== null
    && currentItem.dueAt !== undefined;
  const acceptDisabled = !canAcceptProposal
    || formVersion === null
    || formVersionChanged
    || selectedRequest.isFetching
    || selectedRequest.isError
    || listRefreshFailed;
  const canEdit = currentItem?.decisionState === 'WAITING_FOR_PRESENTATION'
    && isRequester
    && !selectedRequest.isFetching
    && !selectedRequest.isError
    && !listRefreshFailed;
  const confirmationSource = lastConfirmation?.requestId === currentItem?.id ? lastConfirmation?.source ?? null : null;
  const confirmationLabel = confirmationSource === 'SYSTEM_DEADLINE'
    ? 'Automatically confirmed at deadline'
    : confirmationSource === 'REQUESTER_ACCEPTANCE' ? 'Accepted by requester' : null;

  useEffect(() => {
    if (!currentItem || lastFormRequestId.current === currentItem.id) return;
    setFormVersion(currentItem.version);
    lastFormRequestId.current = currentItem.id;
  }, [currentItem]);

  async function refreshLatest(): Promise<ResourceRequestItem | undefined> {
    const result = await selectedRequest.refetch();
    return result.data;
  }

  async function reloadLatest(): Promise<ResourceRequestItem | undefined> {
    const latest = await refreshLatest();
    if (latest) setFormVersion(latest.version);
    return latest;
  }

  return (
      <div className="request-detail">
        {notice && <p className="inline-success" role="status">{notice}</p>}
        {selectedRequest.isPending && <p role="status">Loading request detail…</p>}
        {selectedRequest.isError && (
          <div className="form-error" role="alert">
            <p>The latest request detail could not be loaded. Your unsaved text remains here and changes are paused.</p>
            <button type="button" className="secondary-button" onClick={() => void selectedRequest.refetch()} disabled={selectedRequest.isFetching}>Try again</button>
          </div>
        )}
        {currentItem && (
          <>
            <RequestMetadata item={currentItem} confirmationLabel={confirmationLabel} />
            {isRequester && currentItem.decisionState === 'APPROVED_WITH_CHANGES' && (
              <ProposalResponse
                key={currentItem.id}
                localUserId={localUserId}
                item={currentItem}
                canAccept={canAcceptProposal}
                disabled={acceptDisabled}
                onRefresh={refreshLatest}
                onAccessDenied={onAccessDenied}
                onAccepted={(version, source) => {
                  setLastConfirmation({ requestId: currentItem.id, source });
                  setFormVersion(version);
                }}
                onNotice={onNotice}
              />
            )}
            <RequestRevalidationStatus item={currentItem} />
            {((isRequester && (currentItem.decisionState === 'DENIED' || currentItem.decisionState === 'PRE_N3' || currentItem.decisionState === 'CANCELLED'
              || currentItem.decisionState === 'REQUIRES_REVALIDATION'
              || (currentItem.decisionState === 'APPROVED_WITH_CHANGES' && currentItem.availableActions?.includes('CONTEST') === true)))
              || !isRequester) && (
              <DeniedRequestResponse
                localUserId={localUserId}
                item={currentItem}
                readOnly={!isRequester}
                disabled={selectedRequest.isFetching || listRefreshFailed || formVersionChanged}
                onChanged={(updated) => {
                  setFormVersion(updated.version);
                  void selectedRequest.refetch();
                  void invalidateRequestSurfaces(queryClient, { localUserId, requestId: updated.id, preserveDetail: true });
                }}
                onAccessDenied={onAccessDenied}
              />
            )}
            <RequestOutcomeDetails item={currentItem} />
            {isRequester && currentItem.decisionState !== 'WAITING_FOR_PRESENTATION' && (
              <p className="field-help request-readonly-message">This request can no longer be edited or withdrawn because it has left the presentation-waiting stage.</p>
            )}
            {!isRequester && <p className="field-help request-readonly-message">Consultation only. Mutations and requester response actions are available only to the request owner.</p>}
            {isRequester && (
              <RequestEditWithdrawal
                key={currentItem.id}
                localUserId={localUserId}
                item={currentItem}
                formVersion={formVersion}
                formVersionChanged={formVersionChanged}
                canEdit={canEdit}
                listRefreshFailed={listRefreshFailed}
                onVersionChange={setFormVersion}
                onNotice={onNotice}
                onAccessDenied={onAccessDenied}
                onRefreshLatest={() => { void selectedRequest.refetch(); }}
                onReloadLatest={reloadLatest}
                onWithdrawn={onWithdrawn}
              />
            )}
          </>
        )}
      </div>
  );
}
