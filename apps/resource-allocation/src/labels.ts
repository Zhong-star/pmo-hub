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
