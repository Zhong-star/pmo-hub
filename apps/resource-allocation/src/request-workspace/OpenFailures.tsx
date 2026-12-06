import { useQuery } from '@tanstack/react-query';
import { getOpenSubmissionFailures, openSubmissionFailuresQueryKey } from '../submissionApi';
import { POLLING_QUERY_OPTIONS } from './shared';

/**
 * Open failures of the current requester across all batches (ADR-028). Polls with the batch list;
 * dismissals and new batches invalidate SUBMISSIONS_QUERY_ROOT, which refreshes it without a reload.
 * A failed load shows nothing: the Batches tab still lists every failed line.
 */
export function useOpenFailureCount(localUserId: string): number {
  const query = useQuery({
    queryKey: openSubmissionFailuresQueryKey(localUserId),
    queryFn: () => getOpenSubmissionFailures(localUserId),
    ...POLLING_QUERY_OPTIONS,
  });
  return query.data?.openFailures ?? 0;
}

function lineCount(count: number) {
  return count === 1 ? '1 batch line failed and needs' : `${count} batch lines failed and need`;
}

/** `1 open failure`, `3 open failures`: the batch row badge and the Batches tab name. */
export function openFailuresLabel(count: number): string {
  return `${count} open ${count === 1 ? 'failure' : 'failures'}`;
}

export function openFailuresTabLabel(count: number): string {
  return `Batches, ${openFailuresLabel(count)}`;
}

interface OpenFailuresNoticeProps {
  count: number;
  onReview: () => void;
}

export function OpenFailuresNotice({ count, onReview }: OpenFailuresNoticeProps) {
  if (count <= 0) return null;
  return (
    <div className="inline-warning open-failures-notice" role="status">
      <p>{lineCount(count)} your attention.</p>
      <button type="button" className="secondary-button open-failures-notice__action" onClick={onReview}>
        Review batches
      </button>
    </div>
  );
}
