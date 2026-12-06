import { ResourceSubmissionLineClosure, ResourceSubmissionLineStatus } from './submission-category';

/** API representation of a line closure: lower case, matching the merge-patch body `{ "closure": "dismissed" }`. */
export const submissionLineClosureValues = ['dismissed', 'retried'] as const;
export type SubmissionLineClosureValue = typeof submissionLineClosureValues[number];

/** SQL predicate (over alias `line`) for an open failure: a definitive failure without closure (ADR-028). */
export const openFailurePredicate = `line.status = '${ResourceSubmissionLineStatus.Failed}' AND line.closure IS NULL`;

/** Closure columns of a batch line, from the entity or from a raw row of `resource_submission_lines`. */
export interface ClosureSource {
  version: number;
  closure: ResourceSubmissionLineClosure | null;
  closedAt: Date | null;
  retriedByLineId: string | null;
  retryOfLineId?: string | null;
  /** Batch that first received the retrying line, when the query joined it. */
  retriedInSubmissionId?: string | null;
  retriedInSubmissionReceivedAt?: Date | null;
}

function toIsoTimestamp(value: Date | string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  return (value instanceof Date ? value : new Date(String(value))).toISOString();
}

/** Closure and version fields shared by every batch line representation. */
export function submissionLineClosureFields(source: ClosureSource) {
  const closure = source.closure ? source.closure.toLowerCase() as SubmissionLineClosureValue : undefined;
  const closedAt = toIsoTimestamp(source.closedAt);
  const retriedInReceivedAt = toIsoTimestamp(source.retriedInSubmissionReceivedAt);
  return {
    version: source.version,
    ...(closure ? { closure } : {}),
    ...(closedAt ? { closedAt } : {}),
    ...(source.retriedByLineId ? { retriedByLineId: source.retriedByLineId } : {}),
    ...(source.retriedByLineId && source.retriedInSubmissionId && retriedInReceivedAt
      ? { retriedIn: { submissionId: source.retriedInSubmissionId, receivedAt: retriedInReceivedAt } }
      : {}),
    ...(source.retryOfLineId ? { retryOfLineId: source.retryOfLineId } : {}),
  };
}

export function toStoredClosure(value: SubmissionLineClosureValue): ResourceSubmissionLineClosure {
  return value === 'dismissed' ? ResourceSubmissionLineClosure.Dismissed : ResourceSubmissionLineClosure.Retried;
}
