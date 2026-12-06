import { useQuery } from '@tanstack/react-query';
import { getOpenSubmissionFailures, openSubmissionFailuresQueryKey } from '../submissionApi';

/**
 * Open failures of the current requester across all batches (ADR-028). Polls with the batch list;
 * dismissals and new batches invalidate SUBMISSIONS_QUERY_ROOT, which refreshes it without a reload.
 * A failed load shows nothing: the Batches tab still lists every failed line.
 */
export function useOpenFailureCount(localUserId: string): number {
  const query = useQuery({
    queryKey: openSubmissionFailuresQueryKey(localUserId),
    queryFn: () => getOpenSubmissionFailures(localUserId),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
  return query.data?.openFailures ?? 0;
}

function lineCount(count: number) {
  return count === 1 ? '1 batch line failed and needs' : `${count} batch lines failed and need`;
}

export function openFailuresTabLabel(count: number) {
  return `Batches, ${count} open ${count === 1 ? 'failure' : 'failures'}`;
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
