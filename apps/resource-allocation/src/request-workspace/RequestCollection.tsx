import { useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import {
  ChevronDownIcon,
  SlidersIcon,
  XIcon,
} from '../../../shared-ui/src/Icons';
import { REQUESTS_QUERY_ROOT, getRequestCollection, type RequestDecisionState, type RequestFilters, type RequestScope, type ResourceRequestCollection } from '../requestApi';
import { REQUEST_DECISION_STATE_LABELS, decisionStateLabel } from '../labels';
import { useRequestSelectionQuery, rowsFromPages, hasAccessError } from './shared';
import { formatDateRange } from '../timeAndHours';

const decisionStates = Object.entries(REQUEST_DECISION_STATE_LABELS).map(([value, label]) => ({ value, label }));

function decisionStatusBadgeClass(state: RequestDecisionState): string {
  if (state === 'APPROVED') return 'status-badge status-badge-active';
  if (state === 'DENIED') return 'status-badge status-badge-failed';
  if (state === 'PRE_N3' || state === 'ESCALATION' || state === 'REQUIRES_REVALIDATION') return 'status-badge status-badge-processing';
  if (state === 'WAITING_FOR_PRESENTATION' || state === 'PENDING_TEAM_DECISION' || state === 'APPROVED_WITH_CHANGES') return 'status-badge status-badge-info';
  return 'status-badge';
}

export interface RequestScopeSwitch {
  /** Scope the person picked; only roles that can see more than their own requests get the switch. */
  value: RequestScope;
  /** Label of the wider scope: "All requests" (Admin) or "Requests in my scope". */
  visibleLabel: string;
  onChange: (scope: RequestScope) => void;
}

interface RequestCollectionProps {
  localUserId: string;
  /** Effective scope of the list; the workspace header owns the scope control. */
  requestScope: RequestScope;
  /** Accessible name of the list, matching the page title for the scope. */
  listLabel: string;
  /** Present only when the role can see more than its own requests. */
  scopeSwitch?: RequestScopeSwitch;
  selectedRequestId: string | null;
  notice: string;
  onOpenRequest: (item: ResourceRequestCollection['items'][number]) => void;
  onAccessDenied: () => void;
  onRefreshStateChange: (failed: boolean) => void;
}

export function RequestCollection({
  localUserId,
  requestScope: effectiveRequestScope,
  listLabel,
  scopeSwitch,
  selectedRequestId,
  notice,
  onOpenRequest,
  onAccessDenied,
  onRefreshStateChange,
}: RequestCollectionProps) {
  const [filters, setFilters] = useState<RequestFilters>({});
  const [filtersOpen, setFiltersOpen] = useState(false);
  const requestsQuery = useInfiniteQuery({
    queryKey: [...REQUESTS_QUERY_ROOT, localUserId, effectiveRequestScope, filters],
    queryFn: ({ pageParam }) => getRequestCollection(localUserId, filters, pageParam, effectiveRequestScope),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.page.nextCursor ?? undefined,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const requests = useMemo(() => rowsFromPages<ResourceRequestCollection['items'][number]>(requestsQuery.data), [requestsQuery.data]);
  const groupsQuery = useRequestSelectionQuery(localUserId, 'groups');
  const profilesQuery = useRequestSelectionQuery(localUserId, 'resource-profiles');
  const initiativesQuery = useRequestSelectionQuery(localUserId, 'initiatives');
  const groups = useMemo(() => rowsFromPages(groupsQuery.data), [groupsQuery.data]);
  const profiles = useMemo(() => rowsFromPages(profilesQuery.data), [profilesQuery.data]);
  const initiatives = useMemo(() => rowsFromPages(initiativesQuery.data), [initiativesQuery.data]);
  const refreshFailed = requestsQuery.isError && !requestsQuery.isFetchNextPageError;
  const activeFilterCount = [
    filters.initiativeId,
    filters.decisionState,
    filters.groupId,
    filters.resourceProfileId,
  ].filter(Boolean).length;

  useEffect(() => {
    onRefreshStateChange(refreshFailed);
  }, [onRefreshStateChange, refreshFailed]);

  useEffect(() => {
    const accessLost = hasAccessError(requestsQuery.error)
      || hasAccessError(groupsQuery.error)
      || hasAccessError(profilesQuery.error)
      || hasAccessError(initiativesQuery.error);
    if (accessLost) onAccessDenied();
  }, [groupsQuery.error, initiativesQuery.error, onAccessDenied, profilesQuery.error, requestsQuery.error]);

  function setFilter(name: keyof RequestFilters, value: string) {
    setFilters((current) => ({ ...current, [name]: value || undefined }));
  }

  return (
    <div className="request-panel">
      {notice && <p className="inline-success" role="status">{notice}</p>}

      {scopeSwitch && (
        <div className="segmented-toggle request-scope-toggle" role="group" aria-label="Request scope">
          {([
            { value: 'mine', label: 'My requests' },
            { value: 'visible', label: scopeSwitch.visibleLabel },
          ] as const).map((option) => (
            <button
              type="button"
              key={option.value}
              aria-pressed={scopeSwitch.value === option.value}
              onClick={() => scopeSwitch.onChange(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}

      <div className="collection-surface">
        <div className="collection-toolbar">
          <div className="collection-toolbar__bar">
            <button
              type="button"
              className="collection-toolbar__toggle request-filters-toggle"
              aria-expanded={filtersOpen}
              aria-controls="request-filter-controls"
              aria-label={activeFilterCount > 0 ? `Filters, ${activeFilterCount} active` : 'Filters'}
              onClick={() => setFiltersOpen((open) => !open)}
            >
              <SlidersIcon size={15} />
              <span>Filters</span>
              {activeFilterCount > 0 && (
                <span className="collection-filter-badge" aria-hidden="true">
                  {activeFilterCount}
                </span>
              )}
              <ChevronDownIcon size={14} />
            </button>
            <div className="collection-toolbar__actions">
              {activeFilterCount > 0 && (
                <button type="button" className="collection-toolbar__clear" onClick={() => setFilters({})}>
                  <XIcon size={13} />
                  <span>Clear filters</span>
                </button>
              )}
            </div>
          </div>

          <div
            id="request-filter-controls"
            className="request-filters collection-toolbar__controls"
            aria-label="Filter requests"
            hidden={!filtersOpen}
          >
            <label className="collection-filter-field">
              <span>ITDM</span>
              <select value={filters.initiativeId ?? ''} onChange={(event) => setFilter('initiativeId', event.target.value)}>
                <option value="">All ITDMs</option>
                {initiatives.map((initiative) => <option key={initiative.id} value={initiative.id}>{initiative.code} · {initiative.name}</option>)}
              </select>
            </label>
            <label className="collection-filter-field">
              <span>Decision</span>
              <select value={filters.decisionState ?? ''} onChange={(event) => setFilter('decisionState', event.target.value)}>
                <option value="">All decisions</option>
                {decisionStates.map((state) => <option key={state.value} value={state.value}>{state.label}</option>)}
              </select>
            </label>
            <label className="collection-filter-field">
              <span>Group</span>
              <select value={filters.groupId ?? ''} onChange={(event) => setFilter('groupId', event.target.value)}>
                <option value="">All groups</option>
                {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
              </select>
            </label>
            <label className="collection-filter-field">
              <span>Resource profile</span>
              <select value={filters.resourceProfileId ?? ''} onChange={(event) => setFilter('resourceProfileId', event.target.value)}>
                <option value="">All profiles</option>
                {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
              </select>
            </label>
          </div>
        </div>

        {requestsQuery.isPending && <p className="collection-surface__body-note" role="status">Loading {effectiveRequestScope === 'mine' ? 'your' : 'visible'} requests…</p>}
        {refreshFailed && (
          <div className="form-error collection-surface__error" role="alert">
            <p>The request list could not be refreshed. Loaded requests and form values are still available; actions that need the current version are paused.</p>
            <button type="button" className="secondary-button" onClick={() => void requestsQuery.refetch()} disabled={requestsQuery.isFetching}>Try again</button>
          </div>
        )}
        {!requestsQuery.isPending && requests.length === 0 && !requestsQuery.isError && (
          <p className="collection-surface__empty">No operational requests match these filters.</p>
        )}
        {requests.length > 0 && (
          <>
            <div className="collection-list-header request-list-header" aria-hidden="true">
              <span>Initiative</span>
              <span>Group &amp; profile</span>
              <span>Period</span>
              <span>Decision</span>
            </div>
            <div className="request-list request-list--flush" aria-label={listLabel}>
              {requests.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className={`request-list-item${selectedRequestId === item.id ? ' request-list-item-selected' : ''}`}
                  aria-pressed={selectedRequestId === item.id}
                  data-request-id={item.id}
                  onClick={() => onOpenRequest(item)}
                >
                  <span className="request-list-heading"><strong className="request-list-title">{item.requestedConditions.initiativeCode} · {item.requestedConditions.initiativeName}</strong></span>
                  <span>{item.requestedConditions.groupName} · {item.requestedConditions.resourceProfileName}</span>
                  <span className="tabular-cell">{formatDateRange(item.requestedConditions.startDate, item.requestedConditions.endDate)}</span>
                  <span className={decisionStatusBadgeClass(item.decisionState)}>{decisionStateLabel(item.decisionState)}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {requestsQuery.hasNextPage && (
        <button
          type="button"
          className="secondary-button request-load-more"
          onClick={() => void requestsQuery.fetchNextPage()}
          disabled={requestsQuery.isFetching || (requestsQuery.isError && !requestsQuery.isFetchNextPageError)}
        >
          {requestsQuery.isFetchingNextPage ? 'Loading…' : 'Load more requests'}
        </button>
      )}
      {requestsQuery.isFetchNextPageError && (
        <div className="form-error request-load-more-error" role="alert">
          <p>More requests could not be loaded. Previously loaded requests remain available.</p>
          <button
            type="button"
            className="text-button"
            onClick={() => void requestsQuery.fetchNextPage()}
            disabled={requestsQuery.isFetching || (requestsQuery.isError && !requestsQuery.isFetchNextPageError)}
          >
            Try again
          </button>
        </div>
      )}
    </div>
  );
}
