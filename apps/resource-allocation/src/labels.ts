import type { SubmissionLine, SubmissionLineStatus } from './submissionApi';

const preservedTokens = new Set(['ITDM', 'PMO', 'N1', 'N2', 'N3']);

// The API keeps its original enum names; the screens speak of groups, not teams.
const labelOverrides: Record<string, string> = {
  PENDING_TEAM_DECISION: 'Waiting for group decision',
};

/** Turns an API enum such as `WAITING_FOR_PRESENTATION` into `Waiting for presentation`. */
export function enumLabel(value: string): string {
  if (labelOverrides[value]) return labelOverrides[value];
  const words = value.split('_').filter(Boolean).map((word) => (preservedTokens.has(word) ? word : word.toLowerCase()));
  if (words.length === 0) return value;
  const [first, ...rest] = words;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...rest].join(' ');
}

// Decision states keep the labels the request list badge has always shown.
export const REQUEST_DECISION_STATE_LABELS = {
  WAITING_FOR_PRESENTATION: 'Waiting for presentation',
  PENDING_TEAM_DECISION: 'Pending team decision',
  APPROVED_WITH_CHANGES: 'Approved with changes',
  APPROVED: 'Approved',
  DENIED: 'Denied',
  PRE_N3: 'Pre N3',
  ESCALATION: 'Escalation',
  REQUIRES_REVALIDATION: 'Requires revalidation',
  CANCELLED: 'Cancelled',
} as const;

/** Readable label for a request decision state; unknown values fall back to `enumLabel`. */
export function decisionStateLabel(value: string): string {
  return (REQUEST_DECISION_STATE_LABELS as Record<string, string>)[value] ?? enumLabel(value);
}

/** Turns a module role such as `ALLOCATION_ADMIN` into `Admin`. */
export function roleLabel(role: string): string {
  return enumLabel(role.replace(/^ALLOCATION_/, ''));
}

// Removal actions of a request taken out of operation (WITHDRAWN, ADMIN_REMOVED, EXPIRED).
export const REQUEST_REMOVAL_ACTION_LABELS = {
  WITHDRAWN: 'Withdrawn by requester',
  ADMIN_REMOVED: 'Removed by an administrator',
  EXPIRED: 'Presentation deadline expired',
} as const;

/** Readable label for a request removal action; unknown values fall back to `enumLabel`. */
export function removalActionLabel(value: string): string {
  return (REQUEST_REMOVAL_ACTION_LABELS as Record<string, string>)[value] ?? enumLabel(value);
}

// Processing state of a request batch line.
export const SUBMISSION_LINE_STATUS_LABELS = {
  RECEIVED: 'Processing',
  PROCESSING: 'Processing',
  SUCCEEDED: 'Succeeded',
  FAILED: 'Failed',
} as const satisfies Record<SubmissionLineStatus, string>;

/** Readable label for a batch line status; received and processing lines both read as processing. */
export function lineStatusLabel(status: SubmissionLineStatus): string {
  return SUBMISSION_LINE_STATUS_LABELS[status];
}

// Closure of a definitive batch line failure (ADR-028).
export const SUBMISSION_LINE_CLOSURE_LABELS = {
  dismissed: 'Dismissed',
  retried: 'Retried',
} as const satisfies Record<NonNullable<SubmissionLine['closure']>, string>;

/** Visible state of a closed failure; null while the failure is open. */
export function lineClosureLabel(closure: SubmissionLine['closure']): string | null {
  return closure ? SUBMISSION_LINE_CLOSURE_LABELS[closure] : null;
}
