import { ResourceSubmissionLineClosure } from './submission-category';

/** API representation of a line closure: lower case, matching the merge-patch body `{ "closure": "dismissed" }`. */
export const submissionLineClosureValues = ['dismissed', 'retried'] as const;
export type SubmissionLineClosureValue = typeof submissionLineClosureValues[number];

/** SQL predicate (over alias `line`) for an open failure: a definitive failure without closure (ADR-028). */
export const openFailurePredicate = "line.status = 'FAILED' AND line.closure IS NULL";

interface ClosureSource {
  version: unknown;
  closure: unknown;
  closedAt: unknown;
  retriedByLineId: unknown;
  retryOfLineId?: unknown;
  /** Batch that first received the retrying line, when the query joined it. */
  retriedInSubmissionId?: unknown;
  retriedInSubmissionReceivedAt?: unknown;
}

function toIsoTimestamp(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  return (value instanceof Date ? value : new Date(String(value))).toISOString();
}

/** Closure and version fields shared by every batch line representation. */
export function submissionLineClosureFields(source: ClosureSource) {
  const closure = source.closure === null || source.closure === undefined
    ? undefined
    : String(source.closure).toLowerCase() as SubmissionLineClosureValue;
  const closedAt = toIsoTimestamp(source.closedAt);
  const retriedInReceivedAt = toIsoTimestamp(source.retriedInSubmissionReceivedAt);
  return {
    version: Number(source.version),
    ...(closure ? { closure } : {}),
    ...(closedAt ? { closedAt } : {}),
    ...(source.retriedByLineId ? { retriedByLineId: String(source.retriedByLineId) } : {}),
    ...(source.retriedByLineId && source.retriedInSubmissionId && retriedInReceivedAt
      ? { retriedIn: { submissionId: String(source.retriedInSubmissionId), receivedAt: retriedInReceivedAt } }
      : {}),
    ...(source.retryOfLineId ? { retryOfLineId: String(source.retryOfLineId) } : {}),
  };
}

export function toStoredClosure(value: SubmissionLineClosureValue): ResourceSubmissionLineClosure {
  return value === 'dismissed' ? ResourceSubmissionLineClosure.Dismissed : ResourceSubmissionLineClosure.Retried;
}
