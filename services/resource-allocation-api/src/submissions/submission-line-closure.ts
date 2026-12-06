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
}

/** Closure and version fields shared by every batch line representation. */
export function submissionLineClosureFields(source: ClosureSource) {
  const closure = source.closure === null || source.closure === undefined
    ? undefined
    : String(source.closure).toLowerCase() as SubmissionLineClosureValue;
  const closedAt = source.closedAt === null || source.closedAt === undefined
    ? undefined
    : (source.closedAt instanceof Date ? source.closedAt : new Date(String(source.closedAt))).toISOString();
  return {
    version: Number(source.version),
    ...(closure ? { closure } : {}),
    ...(closedAt ? { closedAt } : {}),
    ...(source.retriedByLineId ? { retriedByLineId: String(source.retriedByLineId) } : {}),
  };
}

export function toStoredClosure(value: SubmissionLineClosureValue): ResourceSubmissionLineClosure {
  return value === 'dismissed' ? ResourceSubmissionLineClosure.Dismissed : ResourceSubmissionLineClosure.Retried;
}
