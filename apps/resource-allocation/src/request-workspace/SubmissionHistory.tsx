import { useEffect, useMemo } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { formatBusinessTimestamp } from '../timeAndHours';
import {
  getSubmissionCollection,
  SUBMISSIONS_QUERY_ROOT,
  type SubmissionSummary,
} from '../submissionApi';
import { hasSubmissionAccessError } from '../submissionOutbox';
import { rowsFromPages } from './shared';

interface SubmissionHistoryProps {
  localUserId: string;
  /** Batch whose drawer is open, marked in the list. */
  selectedSubmissionId: string | null;
  /** Opens the batch drawer. */
  onOpenSubmission: (submission: SubmissionSummary) => void;
  notice: string;
  onAccessDenied: () => void;
}

export function openFailuresLabel(count: number): string {
  return `${count} open ${count === 1 ? 'failure' : 'failures'}`;
}

/** List row of a request batch, so focus can go back to it when its drawer closes. */
export function batchRow(batchId: string | null): HTMLElement | null {
  if (!batchId) return null;
  return document.querySelector<HTMLElement>(`.submission-list-item[data-batch-id="${CSS.escape(batchId)}"]`);
}

export function SubmissionHistory({
  localUserId,
  selectedSubmissionId,
  onOpenSubmission,
  notice,
  onAccessDenied,
}: SubmissionHistoryProps) {
  const submissionsQuery = useInfiniteQuery({
    queryKey: [...SUBMISSIONS_QUERY_ROOT, localUserId],
    queryFn: ({ pageParam }) => getSubmissionCollection(localUserId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.page.nextCursor ?? undefined,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const submissions = useMemo(() => rowsFromPages<SubmissionSummary>(submissionsQuery.data), [submissionsQuery.data]);

  const accessLost = hasSubmissionAccessError(submissionsQuery.error);

  useEffect(() => {
    if (accessLost) onAccessDenied();
  }, [accessLost, onAccessDenied]);

  return (
    <div className="submission-panel submission-history-panel">

      {notice && <p className="inline-success" role="status">{notice}</p>}
      {submissionsQuery.isPending && <p role="status">Loading your request batches…</p>}
      {submissionsQuery.isError && !submissionsQuery.isFetchNextPageError && !hasSubmissionAccessError(submissionsQuery.error) && (
        <div className="form-error" role="alert">
          <p>Request batches could not be loaded. You can retry without losing the current form.</p>
          <button
            type="button"
            className="text-button"
            onClick={() => void submissionsQuery.refetch()}
            disabled={submissionsQuery.isFetching}
          >
            Try again
          </button>
        </div>
      )}
      {submissionsQuery.isSuccess && submissions.length === 0 && (
        <p className="empty-state">No request batches have been sent yet.</p>
      )}
      {submissions.length > 0 && (
        <>
          <div className="submission-list" aria-label="Request batches">
            {submissions.map((submission) => (
              <button
                key={submission.id}
                type="button"
                className={`submission-list-item${selectedSubmissionId === submission.id ? ' submission-list-item-selected' : ''}${submission.openFailures > 0 ? ' submission-list-item--open-failures' : ''}`}
                aria-pressed={selectedSubmissionId === submission.id}
                aria-haspopup="dialog"
                data-batch-id={submission.id}
                onClick={() => onOpenSubmission(submission)}
              >
                <span className="submission-list-title">
                  <strong>Request batch</strong>
                  <small>{submission.counts.received + submission.counts.processing + submission.counts.succeeded + submission.counts.failed} lines</small>
                  {submission.openFailures > 0 && (
                    <span className="status-badge status-badge-failed submission-open-failures">
                      {openFailuresLabel(submission.openFailures)}
                    </span>
                  )}
                </span>
                <span>{formatBusinessTimestamp(submission.receivedAt)}</span>
                <span>{submission.counts.succeeded} succeeded · {submission.counts.failed} failed</span>
                <span>{submission.counts.received + submission.counts.processing} processing</span>
              </button>
            ))}
          </div>
          {submissionsQuery.hasNextPage && (
            <button
              type="button"
              className="secondary-button load-submissions-button"
              onClick={() => void submissionsQuery.fetchNextPage()}
              disabled={submissionsQuery.isFetching || (submissionsQuery.isError && !submissionsQuery.isFetchNextPageError)}
            >
              {submissionsQuery.isFetchingNextPage ? 'Loading…' : 'Load more request batches'}
            </button>
          )}
          {submissionsQuery.isFetchNextPageError && (
            <div className="form-error load-more-error" role="alert">
              <p>More request batches could not be loaded. Loaded batches are still available.</p>
              <button
                type="button"
                className="text-button"
                onClick={() => void submissionsQuery.fetchNextPage()}
                disabled={submissionsQuery.isFetching || (submissionsQuery.isError && !submissionsQuery.isFetchNextPageError)}
              >
                Try again
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
